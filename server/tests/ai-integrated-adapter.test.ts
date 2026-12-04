import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {aiHttpResponse} from '../ai-response-encryption.ts'
import {ServiceError} from '../errors.ts'

const requireModule=createRequire(import.meta.url)
const {integratedWorkflows,integratedBundle}=requireModule('../../scripts/operador-n8n/catalogo-integrado.mjs')
const config={parentId:'qa-parent',childId:'qa-child',credentialId:'qa-credential',credentialName:'QA',activationAuthorized:true}
const item=(json:unknown)=>({first:()=>({json})})
const cap=(name:string,protectedResponse=false,batch=false)=>({
  name,mode:batch?'write':'read',arguments:name==='cadastro.consultar'?{id:{type:'string'}}:{},
  schemaStatus:'fields',requiresIdempotencyKey:false,
  access:{environment:'production',direct:!batch,batch,directRequiresConfirmation:false,protectedResponse},
})
const discovery={ok:true,operation:'operacoes.listar',data:{
  operations:['operacoes.listar','cadastro.consultar'],
  batch:{path:'/api/integrations/ai-tools/v1/lotes',operations:['lote.preparar','lote.confirmar','lote.consultar'],writes:['orcamento.emitir']},
  inventory:{version:1,environment:'production',delegated:false,
    capabilities:[cap('operacoes.listar'),cap('cadastro.consultar',true),cap('orcamento.emitir',false,true)],
    documents:{path:'/api/integrations/ai-tools/v1/documentos',operations:['documentos.buscar','documentos.baixar','documentos.zip','documentos.entrega']}},
}}

test('MCP integrado: canais de documentos e rascunhos não geram confirmação ou download binário',()=>{
  const {plan,parent,child}=integratedWorkflows(discovery,config)
  const names=plan.directTools.map((x:{contract:{name:string}})=>x.contract.name)
  for(const name of ['operacoes.listar','documentos.buscar','documentos.entrega','lote.preparar','lote.consultar'])assert.ok(names.includes(name),name)
  for(const name of ['cadastro.consultar','lote.confirmar','orcamento.emitir','documentos.baixar','documentos.zip'])assert.ok(!names.includes(name),name)
  assert.equal(parent.active,false)
  assert.equal(child.settings.saveDataSuccessExecution,'none')
  const prepare=new Function('$input','require',child.nodes[1].parameters.jsCode)
  const project=new Function('$input','$','require',child.nodes[3].parameters.jsCode)
  const id=randomUUID(),actions=[{id:'a',group:'g',operation:'orcamento.emitir',arguments:{}}]
  const prepared=prepare(item({operation:'lote.preparar',arguments_json:JSON.stringify({id,actions})}),requireModule)[0].json
  assert.equal(prepared.route,'/lotes')
  assert.deepEqual(prepared.payload,{operation:'lote.preparar',arguments:{id,actions}})
  assert.throws(()=>prepare(item({operation:'lote.confirmar',arguments_json:'{}'}),requireModule))
  assert.throws(()=>prepare(item({operation:'lote.preparar',arguments_json:JSON.stringify({id,actions,confirmation:'user-confirmed'})}),requireModule))
  const batch=project(item({statusCode:200,body:{ok:true,requestId:id,data:{state:'draft'}}}),()=>item(prepared),requireModule)[0].json
  assert.equal(batch.data.state,'draft')
  const approvalPath='/api/ia/lotes/aprovacao#'+id
  const approval=project(item({statusCode:200,body:{ok:true,requestId:id,data:{id,state:'draft',approvalPath}}}),()=>item(prepared),requireModule)[0].json
  assert.equal(approval.data.approvalUrl,'https://app.funix.com.br'+approvalPath)
  assert.equal(project(item({statusCode:200,body:{ok:true,requestId:id,data:{id,state:'draft',approvalPath:'https://example.invalid'}}}),()=>item(prepared),requireModule)[0].json.ok,false)
  const doc=prepare(item({operation:'documentos.entrega',arguments_json:JSON.stringify({format:'arquivo',filters:{q:'QA'}})}),requireModule)[0].json
  const path='/api/documentos/entrega#'+'A'.repeat(43)
  const result=project(item({statusCode:200,body:{ok:true,requestId:id,data:{path,count:1}}}),()=>item(doc),requireModule)[0].json
  assert.equal(result.data.url,'https://app.funix.com.br'+path)
  assert.equal(project(item({statusCode:200,body:{ok:true,requestId:id,data:{path:'https://example.invalid'}}}),()=>item(doc),requireModule)[0].json.ok,false)
})

test('MCP integrado: criptografia existente, vinculação criptográfica da resposta e negação sem transporte verificado',()=>{
  const {child,plan}=integratedWorkflows(discovery,{...config,protectedTransportVerified:true})
  assert.ok(plan.directTools.some((x:{contract:{name:string}})=>x.contract.name==='cadastro.consultar'))
  const prepare=new Function('$input','require',child.nodes[1].parameters.jsCode)
  const project=new Function('$input','$','require',child.nodes[3].parameters.jsCode)
  const id=randomUUID(),operation='cadastro.consultar',recordId=randomUUID()
  const args={operation,arguments_json:JSON.stringify({id:recordId})}
  const prepared=prepare(item(args),requireModule)[0].json
  assert.equal(prepared.payload.responseEncryption.publicKey.kty,'RSA')
  assert.ok(!JSON.stringify(prepared.payload).includes('PRIVATE KEY'))
  const response=aiHttpResponse(prepared.payload,id,true,raw=>{
    assert.deepEqual(raw,{operation,arguments:{id:recordId}})
    return {ok:true,operation,requestId:id,id:recordId,data:{name:'Cliente sintético'}}
  })
  assert.ok(!JSON.stringify(response.body).includes('Cliente sintético'))
  const decode=(body:unknown,status=200,request=prepared)=>project(item({statusCode:status,body}),()=>item(request),requireModule)[0].json
  const result=decode(response.body)
  assert.equal(result.data.name,'Cliente sintético')
  assert.ok(!JSON.stringify(result).includes('PRIVATE KEY'))
  assert.equal(decode({...response.body as Record<string,unknown>,requestId:randomUUID()}).ok,false)
  assert.equal(decode(response.body,200,prepare(item(args),requireModule)[0].json).ok,false)
  assert.equal(decode({ok:true,operation,requestId:id,data:{name:'plaintext'}}).ok,false)
  const denied=aiHttpResponse(prepared.payload,id,true,()=>{throw new ServiceError(403,'AI_SCOPE_REQUIRED','Negado')})
  assert.equal(decode(denied.body,denied.status).code,'AI_SCOPE_REQUIRED')
  assert.throws(()=>prepare(item(args),()=>{throw Error('crypto unavailable')}))
})

test('MCP único usa dois adaptadores restritos e credenciais distintas',()=>{
  const routineWrite={...cap('tarefas.criar'),mode:'write',arguments:{fields:{type:'object'}},requiresIdempotencyKey:true,
    access:{...cap('tarefas.criar').access,delegated:true}}
  const routine={ok:true,operation:'operacoes.listar',data:{
    operations:['operacoes.listar','tarefas.criar'],inventory:{version:1,environment:'production',delegated:true,capabilities:[cap('operacoes.listar'),routineWrite]}}}
  const supervised={...discovery,data:{...discovery.data,batch:{...discovery.data.batch,humanApprovalRequired:true,
    operations:['lote.preparar','lote.consultar']}}}
  const pair={routine,supervised}
  const settings={parentId:'qa-parent',activationAuthorized:true,routine:{childId:'qa-routine',credentialId:'qa-routine-key',credentialName:'QA rotina'},
    supervised:{childId:'qa-supervised',credentialId:'qa-supervised-key',credentialName:'QA lote'}}
  const bundle=integratedBundle(pair,settings)
  const {parent,routineChild,supervisedChild}=bundle
  assert.equal(parent.active,false)
  assert.equal(routineChild.active,false)
  assert.equal(supervisedChild.active,false)
  assert.equal(parent.nodes.filter((n:{type:string})=>n.type.endsWith('mcpTrigger')).length,1)
  assert.equal(routineChild.nodes[2].credentials.httpHeaderAuth.id,'qa-routine-key')
  assert.equal(supervisedChild.nodes[2].credentials.httpHeaderAuth.id,'qa-supervised-key')
  assert.equal(routineChild.settings.callerIds,settings.parentId)
  assert.equal(supervisedChild.settings.callerIds,settings.parentId)
  const tool=(name:string)=>parent.nodes.find((n:{name:string})=>n.name===name)
  assert.equal(tool('funix_tarefas_criar').parameters.workflowId.value,'qa-routine')
  assert.equal(tool('funix_lote_preparar').parameters.workflowId.value,'qa-supervised')
  assert.equal(tool('funix_lote_capacidades').parameters.workflowInputs.value.operation,'operacoes.listar')
  assert.equal(tool('funix_lote_confirmar'),undefined)
  assert.equal(tool('funix_cadastro_consultar'),undefined)
  const routineGuard=new Function('$input','require',routineChild.nodes[1].parameters.jsCode)
  const batchGuard=new Function('$input','require',supervisedChild.nodes[1].parameters.jsCode)
  const input={operation:'tarefas.criar',arguments_json:'{"fields":{"title":"QA"}}',idempotencyKey:randomUUID()}
  assert.equal(routineGuard(item(input),requireModule)[0].json.payload.operation,'tarefas.criar')
  assert.throws(()=>batchGuard(item(input),requireModule),/OPERACAO_FORA_DO_CATALOGO/)
  assert.throws(()=>routineGuard(item({operation:'lote.preparar',arguments_json:'{}'}),requireModule),/OPERACAO_FORA_DO_CATALOGO/)
  assert.throws(()=>integratedBundle(pair,{...settings,supervised:{...settings.supervised,credentialId:settings.routine.credentialId}}),/distintos/)
  assert.throws(()=>integratedBundle({...pair,supervised:discovery},settings),/incompatíveis/)
  const off=integratedBundle(pair,{...settings,activationAuthorized:false})
  assert.throws(()=>new Function('$input','require',off.routineChild.nodes[1].parameters.jsCode)(item(input),requireModule),/ADAPTADOR_NAO_LIBERADO/)
})


test('MCP integrado: descrições fromAI não contêm delimitadores internos de expressão n8n',()=>{
  const {parent}=integratedWorkflows(discovery,config)
  for(const n of parent.nodes.slice(1)){
    const expr=n.parameters.workflowInputs.value.arguments_json
    if(expr==='{}')continue
    assert.ok(expr.startsWith('={{ $fromAI('))
    assert.ok(expr.endsWith(' }}'))
    assert.equal(expr.slice(3,-3).includes('}}'),false,n.name)
    assert.equal(expr.slice(3,-3).includes('{{'),false,n.name)
    assert.ok(n.parameters.description.includes('Contrato dos argumentos:'),n.name)
  }
})
