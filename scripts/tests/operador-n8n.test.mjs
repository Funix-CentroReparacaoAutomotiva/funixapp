import assert from 'node:assert/strict'
import test from 'node:test'
import {operatorWorkflow,contractHash} from '../operador-n8n/gerar.mjs'

const fixture={credentialId:'credencial-fixture',credentialName:'Fixture sintética',receiptTableId:'tabela-fixture'}
const item=x=>({first:()=>({json:x}),all:()=>[{json:x}]})
const id='00000000-0000-4000-8000-000000000001'
test('HML e PROD compilam o mesmo contrato com parâmetros de ambiente e sem publicação',()=>{
  const h=operatorWorkflow('HML',fixture)
  const p=operatorWorkflow('PROD',fixture)
  assert.match(contractHash,/^[a-f0-9]{64}$/)
  assert.deepEqual(h.connections,p.connections)
  assert.deepEqual(h.nodes[0].parameters,p.nodes[0].parameters)
  assert.deepEqual(h.settings,p.settings)
  for(const i of [1,3]){
    assert.equal(h.nodes[i].parameters.jsCode.split('\n').slice(1).join('\n'),p.nodes[i].parameters.jsCode.split('\n').slice(1).join('\n'))
  }
  for(const flow of [h,p]){
    assert.equal(flow.active,false)
    assert.equal(flow.settings.saveManualExecutions,false)
    const validator=new Function('$input','$execution',flow.nodes[1].parameters.jsCode)
    const actions=Array.from({length:320},(_,i)=>({id:'a'+i,group:'v'+i,operation:'tarefas.criar',arguments:{fields:{title:'QA '+i}}}))
    const output=validator(item({formMode:'mcp',operation:'lote.preparar',arguments_json:JSON.stringify({id,actions})}),{mode:'manual'})[0].json
    assert.equal(output.payload.arguments.actions.length,320)
    assert.equal(output.endpoint,flow===h?'https://hml.funix.com.br/api/integrations/ai-tools/v1/lotes':'https://app.funix.com.br/api/integrations/ai-tools/v1/lotes')
    assert.throws(()=>validator(item({formMode:'mcp',operation:'lote.confirmar',arguments_json:JSON.stringify({id,digest:'a'.repeat(64)})}),{mode:'manual'}))
    assert.throws(()=>validator(item({operation:'operacoes.listar',arguments_json:'{}'}),{mode:'webhook'}))
  }
})
test('projeção operacional fica no resultado, enquanto recibo omite o conteúdo',()=>{
  const flow=operatorWorkflow('HML',fixture)
  const projector=new Function('$input','$','$execution',flow.nodes[3].parameters.jsCode)
  const [out]=projector(item({statusCode:200,body:{operation:'funil.listar',ok:true,requestId:id,data:{
    items:[{id,plate:'QAZ-1B23',model:'Veículo QA',stage:'em-negociacao',phoneNormalized:'+5511999999999',notes:'texto livre'}]
  }}}),()=>item({payload:{operation:'funil.listar'}}),{id:'42'})
  assert.deepEqual(out.json.result.items,[{id,plate:'QAZ1B23',model:'Veículo QA',stage:'em-negociacao'}])
  assert.equal(JSON.parse(out.json.evidence).data,undefined)
  assert.equal(JSON.parse(out.json.evidence).httpStatus,200)
})

test('entrega documental inclui somente o link temporário no recibo, com host do ambiente',()=>{
  for(const environment of ['HML','PROD']){
    const flow=operatorWorkflow(environment,fixture)
    const validate=new Function('$input','$execution',flow.nodes[1].parameters.jsCode)
    const entry={formMode:'mcp',operation:'documentos.entrega',arguments_json:JSON.stringify({format:'arquivo',filters:{plate:'QAZ1B23',kind:'orcamento'}})}
    const request=validate(item(entry),{mode:'manual'})[0].json
    assert.match(request.endpoint,/\/documentos$/)
    assert.throws(()=>validate(item({...entry,authorization:'user-confirmed'}),{mode:'manual'}))
    const project=new Function('$input','$','$execution',flow.nodes[3].parameters.jsCode)
    const data={path:'/api/documentos/entrega#'+'t'.repeat(43),expiresInSeconds:900,count:1,name:'fixture confidencial'}
    const projection=body=>JSON.parse(project(item({statusCode:200,body}),()=>item(request),{id:'42'})[0].json.evidence)
    const evidence=projection({ok:true,requestId:id,data})
    assert.equal(evidence.ok,true)
    assert.match(evidence.delivery.url,new RegExp('^https://'+(environment==='HML'?'hml':'app')+'\\.funix\\.com\\.br/api/documentos/entrega#'))
    assert.doesNotMatch(JSON.stringify(evidence),/QAZ1B23|fixture confidencial/)
    assert.equal(projection({ok:true,requestId:id,data:{...data,path:'https://example.invalid'}}).delivery,undefined)
  }
})
