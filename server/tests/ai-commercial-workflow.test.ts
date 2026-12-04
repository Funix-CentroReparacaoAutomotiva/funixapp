import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {aiToolsHmlOrigin,initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {ComponentRepository} from '../components.ts'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {syntheticRenderer} from './fixtures/budget-renderer.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'
import {canBatchWrite,operationAllowed} from '../ai-tools.ts'
import {productionCommercialBatchWrites,productionReceiptBatchWrites} from '../../shared/ai-commercial-contract.ts'
const {operatorWorkflow}=createRequire(import.meta.url)('../../scripts/operador-n8n/gerar.mjs')

test('ativação cadastral PROD exige escopos existentes e preserva as restrições financeiras',()=>{
  const base={actor:'qa',sha256:'0'.repeat(64),environment:'production' as const,productionWriteEnabled:true,scopes:['read','operate-read','operate-write'] as ('read'|'operate-read'|'operate-write')[]}
  assert.equal(operationAllowed(base,'cadastro.buscar'),false)
  assert.equal(canBatchWrite(base,'cadastro.atendimento.completar'),false)
  const registry={...base,productionRegistryEnabled:true}
  assert.equal(operationAllowed(registry,'cadastro.consultar'),true)
  assert.equal(canBatchWrite(registry,'cadastro.atendimento.completar'),true)
  assert.equal(operationAllowed({...registry,scopes:['read']},'cadastro.consultar'),false)
  assert.equal(canBatchWrite({...registry,scopes:['read','operate-read']},'cadastro.salvar'),false)
  assert.equal(canBatchWrite(registry,'financeiro.recebimento.registrar'),false)
  const commercial={...registry,productionCommercialEnabled:true}
  const receipts={...registry,productionReceiptsEnabled:true}
  for(const op of productionCommercialBatchWrites){
    assert.equal(canBatchWrite(registry,op),false)
    assert.equal(canBatchWrite(commercial,op),true)
    assert.equal(canBatchWrite(receipts,op),false)
    assert.equal(operationAllowed(commercial,op),false)
    assert.equal(canBatchWrite({...commercial,productionWriteEnabled:false},op),false)
    assert.equal(canBatchWrite({...commercial,scopes:['read','operate-read']},op),false)
  }
  for(const op of productionReceiptBatchWrites){
    assert.equal(canBatchWrite(commercial,op),false)
    assert.equal(canBatchWrite(receipts,op),true)
    assert.equal(operationAllowed(receipts,op),false)
    assert.equal(canBatchWrite({...receipts,productionWriteEnabled:false},op),false)
    assert.equal(canBatchWrite({...receipts,scopes:['read','operate-read']},op),false)
  }
})

for(const environment of ['HML','PROD'] as const) test('contrato n8n em HTTP '+environment+': cadastro existente, histórico, alvo de 4500, PDF, baixa de 2000 e saldo de 2500',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-ia-comercial-')),filename=join(dir,'funix.sqlite')
  const db=openDatabase(filename),f=commercialFixture(db)
  const at=f.at.id,secret=randomBytes(32).toString('base64url'),now=()=>Date.parse('2026-12-03T11:00:00.000Z')
  f.atendimentos.update(at,{revision:f.at.revision,name:'Cliente QA Comercial'})
  const prodMode=environment==='PROD',origin=prodMode?'https://app.funix.com.br':aiToolsHmlOrigin
  const actor={actor:'qa-comercial',sha256:createHash('sha256').update(secret).digest('hex'),scopes:['read','operate-read','operate-write'],...(prodMode?{environment:'production'}:{})}
  writeFileSync(join(dir,prodMode?'ai-tools.production.credentials.json':'ai-tools.credentials.json'),JSON.stringify([actor]),{mode:0o600})
  const config=f.pricing.get()
  config.config.services[0]!.base='4772'
  f.pricing.save({revision:config.revision,config:config.config})
  const p=f.commercial.list(at,f.scenario.id)[0]!
  f.commercial.updateDiagnosis(at,p.id,{revision:p.revision,services:[{id:p.services[0]!.id,serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1'}]})
  new ComponentRepository(db).save(at,{pieceId:p.id,name:'Insumo sintético',quantity:'1',manualPrice:'400',notes:''})
  const app=createApp({atendimentos:f.atendimentos,origin,password:'senha-somente-QA',now,budgetRenderer:syntheticRenderer,
    aiToolCredentials:initAiTools(db,origin,filename,prodMode?{mode:'production-supervised',productionOrigin:origin,productionRegistryEnabled:true,productionCommercialEnabled:true,productionReceiptsEnabled:true}:{mode:'hml'})})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const addr=app.address()
  assert(addr&&typeof addr==='object')
  const base='http://127.0.0.1:'+addr.port,headers={'Content-Type':'application/json','X-Funix-AI-Token':secret}
  const cfg={credentialId:'fixture',credentialName:'Fixture',receiptTableId:'receipt',protectedResultTableId:'ciphertext'}
  const flow=operatorWorkflow(environment,{...cfg,...(prodMode?{productionCommercialEnabled:true,productionReceiptsEnabled:true}:{})})
  const prod=operatorWorkflow('PROD',cfg)
  const validate=new Function('$input','$execution',flow.nodes[1].parameters.jsCode)
  const validateProd=new Function('$input','$execution',prod.nodes[1].parameters.jsCode)
  const project=new Function('$input','$','$execution',flow.nodes[3].parameters.jsCode)
  const item=(json:unknown)=>({first:()=>({json}),all:()=>[{json}]})
  const client=encryptedTestClient()
  let seq=0
  const run=async(operation:string,args:unknown,{encrypted=false,authorization=undefined}:{encrypted?:boolean,authorization?:string}={})=>{
    const key=encrypted?client.request():undefined
    const request=validate(item({formMode:'mcp',operation,arguments_json:JSON.stringify(args),authorization,
      ...(key?{response_encryption_json:JSON.stringify(key)}:{})}),{mode:'manual'})[0].json
    const response=await fetch(base+new URL(request.endpoint).pathname,{method:'POST',headers,body:JSON.stringify(request.payload)})
    const body=await response.json()
    const projected=project(item({statusCode:response.status,body}),()=>item(request),{id:String(++seq)})[0].json
    const receipt=JSON.parse(projected.evidence)
    assert.equal(receipt.httpStatus,response.status)
    assert.doesNotMatch(projected.evidence,/Cliente QA Comercial|5511980006106|previewToken|"snapshot"/)
    if(key){
      assert.equal(receipt.encrypted,true)
      const {httpStatus,...sealed}=JSON.parse(projected.payload)
      return client.decrypt(sealed,httpStatus,key,operation)
    }
    assert.equal(projected.payload,undefined)
    assert.equal(response.status,200,JSON.stringify(body))
    return receipt.batch??body.data
  }
  type Action={id:string,group:string,operation:string,arguments:object,recordFrom?:object}
  const action=(operation:string,args:object,id=operation.replaceAll('.','-'),recordFrom?:object):Action=>({id,group:'QA',operation,arguments:args,...(recordFrom?{recordFrom}:{})})
  const batch=async(actions:Action[],expected=actions.length)=>{
    const id=randomUUID()
    const draft=await run('lote.preparar',{id,actions})
    assert.equal(draft.state,'draft')
    await run('lote.confirmar',{id,digest:draft.digest},{authorization:'user-confirmed'})
    for(let i=0;i<100;i++){
      const state=await run('lote.consultar',{id})
      if(state.state==='complete'){
        assert.equal(state.counts.applied,expected,JSON.stringify(state))
        return {id,digest:draft.digest,...state}
      }
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    assert.fail('Lote sintético não concluiu.')
  }
  const target=(value:string)=>({mode:'adjust',value,valueIncludesComponents:true})
  const preview=(scenarioId:string,negotiation:object)=>run('orcamento.previa',{atendimentoId:at,scenarioId,negotiation},{encrypted:true})
  const prepareEmission=async(scenarioId:string,negotiation:object)=>{
    const read=(await preview(scenarioId,negotiation)).data
    assert.equal(read.canEmit,true,JSON.stringify(read.snapshot.calculation.errors))
    return {atendimentoId:at,scenarioId,negotiation,previewToken:read.token,expectedAtendimentoRevision:read.snapshot.atendimento.revision}
  }
  try{
    const old=(await run('atendimento.consultar',{id:at},{encrypted:true})).data
    const customer=await batch([action('cadastro.salvar',{kind:'entity',fields:{text:'Cliente QA Comercial'}})])
    const entityId=customer.actions[0].recordId
    const cadastro=await batch([
      action('cadastro.salvar',{kind:'contact',fields:{entityId,text:'+55 11 98000-6106'}},'phone'),
      action('cadastro.salvar',{kind:'vehicle',fields:{plate:'QAZ-1B23',brand:'Veículo',model:'QA',fabricationYear:'2025',modelYear:'2026'}},'vehicle'),
    ])
    const [phone,vehicle]=cadastro.actions
    await batch([action('cadastro.atendimento.completar',{id:at,revision:old.revision,references:{
      person:[{id:entityId,text:'Cliente QA Comercial',participantKey:'p1'}],
      contact:[{id:phone.recordId,text:'+55 11 98000-6106',participantKey:'p1'}],
      vehicle:[{id:vehicle.recordId,text:'Veículo QA',plate:'QAZ1B23'}],payer:[{id:entityId,text:'Cliente QA Comercial',payerType:'Particular'}]
    }})])
    const found=(await run('cadastro.buscar',{kind:'vehicle',q:'QAZ-1B23'},{encrypted:true})).data.items
    assert.equal(found[0].id,vehicle.recordId)
    assert.equal(f.atendimentos.get(at).modelYear,'2026')
    const registryPayload={formMode:'mcp',operation:'lote.preparar',arguments_json:JSON.stringify({id:randomUUID(),
      actions:[action('cadastro.salvar',{kind:'entity',fields:{text:'QA'}})]})}
    assert.equal(validateProd(item(registryPayload),{mode:'manual'})[0].json.payload.arguments.actions[0].operation,'cadastro.salvar')
    for(const op of [...productionCommercialBatchWrites,...productionReceiptBatchWrites]){
      const payload={formMode:'mcp',operation:'lote.preparar',arguments_json:JSON.stringify({id:randomUUID(),actions:[action(op,{})]})}
      assert.throws(()=>validateProd(item(payload),{mode:'manual'}))
    }
    assert.throws(()=>operatorWorkflow('PROD',{...cfg,protectedResultTableId:undefined,productionCommercialEnabled:true}))
    assert.throws(()=>operatorWorkflow('PROD',{...cfg,protectedResultTableId:undefined,productionReceiptsEnabled:true}))
    const unbound=operatorWorkflow('PROD',{...cfg,protectedResultTableId:undefined})
    assert.throws(()=>new Function('$input','$execution',unbound.nodes[1].parameters.jsCode)(item(registryPayload),{mode:'manual'}))
    const extra=await batch([action('cadastro.salvar',{kind:'entity',fields:{text:'Pagador adicional sintético'}})])
    const saved=(await run('atendimento.consultar',{id:at},{encrypted:true})).data
    const payer={id:extra.actions[0].recordId,payerType:'Terceiro'}
    const link={id:at,revision:saved.revision,references:{payer:[payer]}}
    const paymentLink=await batch([action('cadastro.atendimento.completar',link)])
    assert.equal((await run('lote.confirmar',{id:paymentLink.id,digest:paymentLink.digest},{authorization:'user-confirmed'})).counts.applied,1)
    const merged=(await run('atendimento.consultar',{id:at},{encrypted:true})).data
    for(const type of ['person','contact','vehicle'])assert.deepEqual(merged.references[type],saved.references[type])
    assert.deepEqual(merged.references.payer.map((r:{id:string})=>r.id),[entityId,payer.id])
    await batch([action('cadastro.atendimento.completar',link)],0)
    await batch([action('cadastro.atendimento.completar',{...link,revision:merged.revision})])
    assert.equal(f.atendimentos.get(at).revision,merged.revision)
    const foreign=await batch([action('cadastro.salvar',{kind:'contact',fields:{entityId:payer.id,text:'+5511980006197'}})])
    await batch([action('cadastro.atendimento.completar',{id:at,revision:merged.revision,references:{contact:[{
      id:foreign.actions[0].recordId,text:'+5511980006197'
    }]}})],0)
    const composition=(await run('composicao.consultar',{atendimentoId:at},{encrypted:true})).data
    assert.ok(composition.items.some((row:{id:string})=>row.id===p.id))
    assert.ok(composition.components.some((row:{name:string})=>row.name==='Insumo sintético'))
    const filtered=(await run('catalogo.consultar',{q:'QA',limit:10},{encrypted:true})).data
    assert.ok(Array.isArray(filtered.items))
    const created=await batch([action('cenario.criar',{atendimentoId:at,compositionRevision:composition.pricing.revision,name:'Cenário adicional QA'})])
    const newScene=created.actions[0].recordId
    const current=(await run('composicao.consultar',{atendimentoId:at,scenarioId:newScene},{encrypted:true})).data
    const scene=current.scenarios.find((v:{id:string})=>v.id===newScene)
    assert.ok(scene)
    await batch([action('cenario.editar',{atendimentoId:at,id:newScene,revision:scene.revision,fields:{name:'Cenário adicional revisado QA'}})])
    assert.ok((await run('composicao.consultar',{atendimentoId:at},{encrypted:true})).data.scenarios.some((v:{id:string,name:string})=>v.id===newScene&&v.name==='Cenário adicional revisado QA'))
    for(const negotiation of [{mode:'discount',value:'10'},{mode:'discount_percent',value:'2.5'}]){
      assert.notEqual((await preview(f.scenario.id,negotiation)).data.snapshot.calculation.discount,'0')
    }
    const previous=[]
    for(const value of ['1810','2926']){
      const result=await batch([action('orcamento.emitir',await prepareEmission(f.scenario.id,target(value)))])
      previous.push(result.actions[0].recordId)
    }
    const consolidated=await batch([action('cenario.consolidar_orcamentos',{atendimentoId:at,compositionRevision:f.pricing.settings(at).revision,
      name:'Consolidado QA',budgetIds:previous})])
    const scenario=consolidated.actions[0].recordId
    const offer=(await preview(scenario,target('4500'))).data
    assert.equal(offer.snapshot.calculation.originalServiceSubtotal,'4772')
    assert.equal(offer.snapshot.calculation.componentSubtotal,'800')
    assert.equal(offer.snapshot.calculation.total,'4500')
    assert.equal(offer.snapshot.calculation.discount,'1072')
    const result=await batch([
      action('orcamento.emitir',await prepareEmission(scenario,target('4500')),'budget'),
      action('orcamento.registrar_consentimento',{atendimentoId:at,expectedAtendimentoRevision:offer.snapshot.atendimento.revision,expectedTotal:'4500',
        commercialConfirmed:true,approvalSource:'Aceite sintético'},'consent',{budgetVersionId:'budget'}),
      action('experiencia.criar',{atendimentoId:at,expectedAtendimentoRevision:offer.snapshot.atendimento.revision,scheduledEntry:'2026-12-03',deliveryDate:null,
        parties:{customer:merged.references.person.find((ref:{id:string})=>ref.id===entityId),vehicle:merged.references.vehicle[0],payer:merged.references.payer[0]}},
        'experience',{budgetIds:'budget'})
    ])
    const [budget,,experience]=result.actions
    const historical=(await run('orcamento.listar',{atendimentoId:at},{encrypted:true})).data
    assert.equal(historical.length,3)
    for(const id of previous)assert.ok(historical.some((v:{id:string})=>v.id===id))
    const pdf=await fetch(base+'/api/integrations/ai-tools/v1/documentos',{method:'POST',headers,
      body:JSON.stringify({operation:'documentos.baixar',arguments:{ref:'orcamento:'+budget.recordId}})})
    assert.equal(pdf.status,200)
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-')
    const title=await batch([action('financeiro.titulo.criar',{kind:'receivable',counterparty:'Cliente QA Comercial',description:'Homologação sintética',
      amountCents:450000,dueDate:'2026-12-10',competenceDate:'2026-12-03',expectedPaymentMethod:'pix',experienceId:experience.recordId})])
    const titleId=title.actions[0].recordId
    await batch([action('financeiro.recebimento.pendencia',{atendimentoId:at,amountCents:200000,missing:['date','paymentMethod','account'],evidence:'Aviso sintético'})])
    assert.equal(db.prepare('SELECT count(*) AS n FROM financial_settlements').get()?.n,0)
    const receipt={titleId,expectedBalanceCents:450000,amountCents:200000,date:'2026-12-03',paymentMethod:'pix',account:'Conta QA',
      evidence:'Extrato sintético 001',receivedConfirmed:true}
    const settled=await batch([action('financeiro.recebimento.registrar',receipt)])
    assert.equal((await run('lote.confirmar',{id:settled.id,digest:settled.digest},{authorization:'user-confirmed'})).counts.applied,1)
    const duplicate=await batch([action('financeiro.recebimento.registrar',{...receipt,expectedBalanceCents:250000})],0)
    assert.equal(duplicate.actions[0].errorCode,'AI_COMMERCIAL_CONFLICT')
    const balance=(await run('titulo.consultar',{id:titleId},{encrypted:true})).data
    assert.equal(balance.balanceCents,250000)
    assert.equal(balance.settlements.length,1)
    assert.equal(balance.settlements[0].account,'Conta QA')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{app.close();await once(app,'close');db.close();rmSync(dir,{recursive:true,force:true})}
})
