import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

type Node = {name:string; type:string; parameters:Record<string, any>; credentials?:unknown}
type Workflow = {active:boolean; settings:Record<string,unknown>; nodes:Node[]; connections:Record<string, any>}
const template = (name:string):Workflow => JSON.parse(readFileSync(new URL('../../docs/integracoes/'+name,import.meta.url),'utf8'))
const operator=template('operador-ia-n8n-supervisionado.hml.json')
const expiry=template('operador-ia-n8n-expiracao.hml.json')
const proof=template('operador-ia-mcp-prova.hml.json')
const get=(workflow:Workflow,name:string) => {
  const node=workflow.nodes.find(n=>n.name===name)
  assert.ok(node,'missing node '+name)
  return node
}
const evaluate=(code:string,context:Record<string,unknown>) => JSON.parse(JSON.stringify(runInNewContext('(function(){'+code+'\n})()',context,{timeout:1000})))
const input=(data:unknown)=>({first:()=>({json:data}),all:()=>[{json:data}]})
const validator=get(operator,'Validar consulta HML').parameters.jsCode as string
const syntheticId='00000000-0000-4000-8000-000000000001'
const syntheticOther='00000000-0000-4000-8000-000000000002'
const requestId='00000000-0000-4000-8000-000000000003'
const configured=validator.replace('FIXTURE_PROVENANCE_VERIFIED=false','FIXTURE_PROVENANCE_VERIFIED=true').replaceAll('HML_FIXTURE_ATENDIMENTO_A_ID',syntheticId).replaceAll('HML_FIXTURE_ATENDIMENTO_B_ID',syntheticOther)
const guard=(operation:string,args:unknown={},extra:Record<string,unknown>={},code=configured,mode='manual')=>evaluate(code,{$execution:{mode},$input:input({formMode:'mcp',operation,arguments_json:JSON.stringify(args),...extra})})
const projection=get(operator,'Resumir resultado sem dados pessoais').parameters.jsCode as string
const project=(operation:string,data:unknown,statusCode=200,additionalBody:Record<string,unknown>={})=>evaluate(projection,{$execution:{id:'100000000001'},$input:input({statusCode,body:{ok:true,operation,requestId,data,...additionalBody}}),$:()=>({first:()=>({json:{operation}})})})[0].json

test('n8n HML templates are inert, sanitized and not execution logs',()=>{
  for(const w of [operator,expiry,proof]){
    assert.equal(w.active,false)
    for(const k of ['availableInMCP','saveManualExecutions','saveExecutionProgress'])assert.equal(w.settings[k],false)
    assert.equal(w.settings.saveDataSuccessExecution,'none')
    assert.equal(w.settings.saveDataErrorExecution,'none')
    assert.equal(w.settings.callerPolicy,'none')
    assert.ok(w.nodes.every(n=>!n.credentials))
  }
  assert.equal(operator.nodes.length,8)
  assert.equal(expiry.nodes.length,3)
  assert.equal(proof.nodes.length,2)
  const request=get(operator,'Consultar ERP HML').parameters
  assert.equal(request.url,'https://hml.funix.com.br/api/integrations/ai-tools/v1')
  assert.equal(request.method,'POST')
  assert.equal(request.authentication,'genericCredentialType')
  assert.equal(JSON.stringify(operator).includes('https://app.funix.com.br'),false)
  assert.deepEqual(Object.keys(get(operator,'Registrar recibo agregado').parameters.columns.value).sort(),['environment','evidence','execution_id'])
  assert.equal(get(operator,'Registrar recibo agregado').parameters.dataTableId.value,'HML_RECEIPT_TABLE_ID')
  const temp=get(operator,'Guardar resultado temporário HML').parameters
  assert.equal(temp.dataTableId.value,'HML_TEMP_RESULT_TABLE_ID')
  assert.deepEqual(Object.keys(temp.columns.value).sort(),['execution_id','expiresAt','payload'])
  const cleanup=get(expiry,'Remover somente resultados vencidos HML').parameters
  assert.equal(cleanup.dataTableId.value,'HML_TEMP_RESULT_TABLE_ID')
  assert.equal(cleanup.operation,'deleteRows')
  assert.deepEqual(cleanup.filters.conditions,[{keyName:'expiresAt',condition:'lt',keyValue:'={{ $now.toISO() }}'}])
  assert.equal(get(expiry,'A cada minuto').parameters.rule.interval[0].minutesInterval,1)
  const operations=operator.nodes[0]!.parameters.formFields.values.find((x:{fieldLabel:string})=>x.fieldLabel==='operation').fieldOptions.values.map((x:{option:string})=>x.option)
  const args=validator.match(/const reads=(\{.*?\}),writes=(\{.*?\}),fields=/)
  assert.ok(args)
  const reads=Object.keys(JSON.parse(args[1]!)),writes=Object.keys(JSON.parse(args[2]!))
  assert.equal(reads.length,32)
  assert.equal(writes.length,20)
  assert.deepEqual([...operations].sort(),[...reads,...writes,'resultado.remover','resultado.expirar'].sort())
  assert.equal(operator.connections['É limpeza temporária?'].main[0][0].node,'Remover apenas resultados temporários HML')
  assert.equal(operator.connections['É limpeza temporária?'].main[1][0].node,'Consultar ERP HML')
  assert.equal(operator.connections['Remover apenas resultados temporários HML'],undefined)
  assert.equal(request.options.redirect.redirect.followRedirects,false)
  const catalog=project('operacoes.listar',{contracts:[...reads.map(name=>({name,mode:'read'})),...writes.map(name=>({name,mode:'write'})),{name:'conversas.enviar',mode:'write'}]})
  assert.equal(JSON.parse(catalog.payload).data.count,52)
})

test('n8n HML validator is fail-closed and restricts access to fixture conversations',()=>{
  assert.throws(()=>guard('operacoes.listar',{}, {},validator),/Template inerte/)
  assert.throws(()=>guard('operacoes.listar',{}, {},configured,'production'),/Somente execução interna/)
  assert.throws(()=>guard('conversas.listar',{atendimentoId:'other'}),/Conversa fora das fixtures/)
  assert.throws(()=>guard('conversas.mensagens',{atendimentoId:syntheticId,conversationId:syntheticOther,sync:true}),/Campos não permitidos/)
  assert.throws(()=>guard('conversas.enviar',{atendimentoId:syntheticId}),/Operação não permitida/)
  assert.throws(()=>guard('funil.listar',{limit:51}),/Limite 1–50/)
  assert.equal(guard('funil.listar',{limit:50})[0].json.arguments.limit,50)
  assert.equal(guard('conversas.listar',{atendimentoId:syntheticId})[0].json.operation,'conversas.listar')
  const payload={id:syntheticId,revision:1,fields:{stage:'rejeitados',explicitRefusal:true,rejectionReason:'Recusa sintética'}}
  assert.throws(()=>guard('atendimento.editar',payload),/autorização explícita HML/)
  const auth={authorization:'HML_SINTETICO_AUTORIZADO',idempotency_key:requestId}
  assert.throws(()=>guard('atendimento.editar',{...payload,fields:{stage:'rejeitados'}},auth),/Recusa explícita/)
  assert.equal(guard('atendimento.editar',payload,auth)[0].json.idempotencyKey,requestId)
  assert.throws(()=>guard('resultado.remover',{execution_id:'123',other:true}),/ID de execução inválido/)
  assert.deepEqual(guard('resultado.remover',{execution_id:'123'})[0].json,{cleanup:true,keyName:'execution_id',condition:'eq',keyValue:'123'})
})

test('n8n projection separates synthetic business data from persistent receipt and expires payload',()=>{
  const marker='QA EXEMPLO INEXISTENTE'
  const result=project('atendimento.consultar',{id:syntheticId,name:marker,phone:'00000000000',plate:'QA00000',notes:'Nota inventada',stage:'morno'})
  const decoded=JSON.parse(result.payload)
  assert.equal(decoded.data.name,marker)
  assert.equal(decoded.data.phone,'00000000000')
  assert.equal(decoded.data.notes,'Nota inventada')
  assert.equal(typeof result.evidence,'string')
  const receipt=JSON.parse(result.evidence)
  assert.deepEqual(Object.keys(receipt).sort(),['httpStatus','ok','operation','requestId','truncated'])
  assert.equal(result.evidence.includes(marker),false)
  assert.equal(result.evidence.includes('00000000000"'),false)
  const ttl=Date.parse(result.expiresAt)-Date.now()
  assert.ok(ttl>290000&&ttl<=300000)
  const history=project('conversas.mensagens',{atendimentoId:syntheticId,conversationId:syntheticOther,items:[{messageId:'synthetic-message',text:'Mensagem inventada',remoteJid:'not-returned',hasMedia:false}]})
  assert.equal(JSON.parse(history.payload).data.contentTrust,'untrusted-customer-content')
  assert.equal(JSON.parse(history.payload).data.items[0].remoteJid,undefined)
  assert.equal(history.evidence.includes('Mensagem inventada'),false)
  assert.throws(()=>project('conversas.mensagens',{items:Array.from({length:50},()=>({text:'x'.repeat(4000)}))}),/Resultado excede limite/)
})

test('OAuth direct proof is limited to invented content and no ERP or storage node',()=>{
  const start=get(proof,'MCP OAuth - prova HML').parameters
  assert.equal(start.authentication,'n8nOAuth2')
  assert.equal(start.requireExecuteAccess,true)
  assert.equal(start.includeUserInOutput,false)
  assert.ok(proof.nodes.every(n=>['@n8n/n8n-nodes-langchain.mcpTrigger','@n8n/n8n-nodes-langchain.toolCode'].includes(n.type)))
  const code=get(proof,'prova_sintetica').parameters.jsCode as string
  const challenge='FUNIX-QA-0123456789AB'
  const reply=JSON.parse(evaluate(code,{query:challenge}))
  assert.equal(reply.challenge,challenge)
  assert.equal(reply.environment,'HML-SYNTHETIC')
  assert.equal(reply.noErpAccess,true)
  assert.deepEqual(JSON.parse(evaluate(code,{query:'invalid'})),{ok:false,error:'INVALID_SYNTHETIC_CHALLENGE'})
})
