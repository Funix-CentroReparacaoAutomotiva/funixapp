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
const {operatorWorkflow}=createRequire(import.meta.url)('../../scripts/operador-n8n/gerar.mjs')

test('contrato n8n em HTTP: cadastro existente, histórico, alvo de 4500, PDF, baixa de 2000 e saldo de 2500',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-ia-comercial-')),filename=join(dir,'funix.sqlite')
  const db=openDatabase(filename),f=commercialFixture(db)
  const at=f.at.id,secret=randomBytes(32).toString('base64url'),now=()=>Date.parse('2026-12-03T11:00:00.000Z')
  const actor={actor:'qa-comercial',sha256:createHash('sha256').update(secret).digest('hex'),scopes:['read','operate-read','operate-write']}
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([actor]),{mode:0o600})
  const config=f.pricing.get()
  config.config.services[0]!.base='4772'
  f.pricing.save({revision:config.revision,config:config.config})
  const p=f.commercial.list(at,f.scenario.id)[0]!
  f.commercial.updateDiagnosis(at,p.id,{revision:p.revision,services:[{id:p.services[0]!.id,serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1'}]})
  new ComponentRepository(db).save(at,{pieceId:p.id,name:'Insumo sintético',quantity:'1',manualPrice:'400',notes:''})
  const app=createApp({atendimentos:f.atendimentos,origin:aiToolsHmlOrigin,password:'senha-somente-QA',now,budgetRenderer:syntheticRenderer,
    aiToolCredentials:initAiTools(db,aiToolsHmlOrigin,filename,{mode:'hml'})})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const addr=app.address()
  assert(addr&&typeof addr==='object')
  const base='http://127.0.0.1:'+addr.port,headers={'Content-Type':'application/json','X-Funix-AI-Token':secret}
  const cfg={credentialId:'fixture',credentialName:'Fixture',receiptTableId:'receipt',protectedResultTableId:'ciphertext'}
  const flow=operatorWorkflow('HML',cfg)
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
      const split=new Function('$input',flow.nodes.find((node:{name:string})=>node.name==='Dividir envelope cifrado').parameters.jsCode)
      const chunks=split(item(projected)).map((row:{json:{payload:string}})=>{
        assert.ok(row.json.payload.length<4096)
        return JSON.parse(row.json.payload)
      })
      assert.deepEqual(chunks.map((chunk:{index:number})=>chunk.index),Array.from({length:chunks.length},(_,i)=>i))
      const {httpStatus,...sealed}=JSON.parse(chunks.map((chunk:{part:string})=>chunk.part).join(''))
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
    assert.throws(()=>validateProd(item({formMode:'mcp',operation:'lote.preparar',arguments_json:JSON.stringify({id:randomUUID(),
      actions:[action('cadastro.salvar',{kind:'entity',fields:{text:'QA'}})]})}),{mode:'manual'}))
    const composition=(await run('composicao.consultar',{atendimentoId:at},{encrypted:true})).data
    assert.ok(composition.items.some((row:{id:string})=>row.id===p.id))
    assert.ok(composition.components.some((row:{name:string})=>row.name==='Insumo sintético'))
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
      action('experiencia.criar',{atendimentoId:at,expectedAtendimentoRevision:offer.snapshot.atendimento.revision,scheduledEntry:'2026-12-03',deliveryDate:null},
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
