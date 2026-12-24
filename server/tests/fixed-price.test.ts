import {createRequire} from 'node:module'
import {handleSales} from '../erp/sales.ts'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {initAiTools,aiToolsHmlOrigin} from '../ai-tools.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {scheduleInput,identifyForProduction,enterForProduction} from './fixtures/production.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ProductionRepository} from '../production.ts'
import {FinanceRepository} from '../finance.ts'
import {ComponentRepository} from '../components.ts'
import {ensureCommercialSchema,changeCommercial} from '../fixed-price.ts'
import {executeAiTool,type Credential} from '../ai-tools.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {handleWorkshop,listWorkshopVehicles} from '../erp/workshop.ts'

const now=()=>Date.parse('2026-11-22T15:00:00Z')
function fixture(){
 const db=openDatabase(':memory:')
 const {at:{id:at},scenario,item,commercial,service,dimension}=commercialFixture(db)
 const production=new ProductionRepository(db,now),finance=new FinanceRepository(db,now),atendimentos=new AtendimentoRepository(db)
 identifyForProduction(db,at)
 const state=production.schedule(at,scheduleInput(db,at,[]))
 const change=(revision:number,args:object)=>changeCommercial(db,at,{revision,requestId:randomUUID(),...args},'qa',now())
 return {db,at,scenario,item,commercial,service,dimension,production,finance,atendimentos,state,change}
}
const fixed={action:'switch',commercialMode:'fixed-price'}
const detailed={action:'switch',commercialMode:'detailed',confirmed:true}
const price={action:'formalize',amountCents:12003}
test('Exclusividade, histórico, títulos, saldo, concorrência e funil',()=>{
 const {db,at,scenario,production,finance,atendimentos,state,change}=fixture()
 try{
  assert.equal(state.commercial?.commercialMode,'detailed')
  assert.throws(()=>change(0,price))
  change(0,fixed)
  assert.throws(()=>change(0,price))
  db.prepare('UPDATE scenarios SET name=? WHERE id=?').run('Outro',scenario.id)
  change(1,{action:'switch',commercialMode:'detailed'})
  assert.equal(db.prepare('SELECT name FROM scenarios WHERE id=?').get(scenario.id)?.name,'Outro')
  change(2,fixed)
  assert.ok(atendimentos.list({funnel:true}).items.some(i=>i.id===at))
  change(3,price)
  assert.ok(!atendimentos.list({funnel:true}).items.some(i=>i.id===at))
  assert.throws(()=>change(4,{action:'switch',commercialMode:'detailed'}))
  assert.equal(finance.experience(at).untitledCents,12003)
  const invoice={action:'invoice',id:randomUUID(),invoiceNumber:'QA-102',amountCents:6000,date:'2026-11-21'}
  assert.equal(finance.experienceEntry(at,invoice).billedCents,6000)
  assert.equal(finance.experienceEntry(at,invoice).invoices?.length,1)
  assert.throws(()=>change(4,detailed),/faturamento registrado/)
  assert.equal(finance.experience(at).paidCents,0)
  assert.throws(()=>finance.experienceEntry(at,{...invoice,id:randomUUID(),invoiceNumber:'QA-103',amountCents:6004}))
  const receipt={id:randomUUID(),action:'receive',amountCents:3000,date:'2026-11-21',paymentMethod:'pix'}
  assert.equal(finance.experienceEntry(at,receipt).balanceCents,9003)
  assert.equal(finance.experienceEntry(at,receipt).paidCents,3000)
  assert.throws(()=>change(4,{action:'rectify',amountCents:2500}))
  change(4,{action:'rectify',amountCents:14000,notes:'Ajuste confirmado'})
  assert.equal(production.get(at).commercial?.history[3]?.amountCents,12003)
  const title={id:randomUUID(),action:'title',amountCents:11000,date:'2026-11-30'}
  assert.equal(finance.experienceEntry(at,title).titledCents,11000)
  assert.equal(finance.experienceEntry(at,title).openTitles.length,1)
  assert.throws(()=>finance.experienceEntry(at,{...title,id:randomUUID()}))
  assert.throws(()=>change(5,{action:'rectify',amountCents:13000}))
  assert.throws(()=>change(5,detailed),/recebimentos ativos.*títulos a receber/)
  finance.settle(title.id,{id:randomUUID(),amountCents:11000,date:'2026-11-22',paymentMethod:'pix'})
  assert.equal(finance.experience(at).balanceCents,0)
 }finally{db.close()}
})
test('Delegação explícita e replay não autorizam saída histórica por IA',()=>{
 const {db,at,production,finance,atendimentos}=fixture()
 try{
  const vehicle=enterForProduction(db,at,()=>now()-86400000)
  const dir=mkdtempSync("/tmp/funix-qa-")
  try{
   writeFileSync(dir+"/ai-tools.credentials.json","[]",{mode:0o600})
   assert.ok(initAiTools(db,aiToolsHmlOrigin,dir+"/synthetic.sqlite",{mode:"hml"}))
  }finally{rmSync(dir,{recursive:true})}
  const credential:Credential={environment:'hml',actor:'qa',sha256:'0'.repeat(64),scopes:['read','operate-read','operate-write','delegate'],delegation:{id:'qa',operations:['financeiro.faturamento.registrar','experiencia.comercial','oficina.saida_historica','operacoes.listar']}}
  const call=(operation:string,args:object,idempotencyKey:string|undefined,auth=credential)=>executeAiTool({production,finance,atendimentos},auth,{operation,arguments:args,idempotencyKey},randomUUID(),now)
  const {operatorInventory}=createRequire(import.meta.url)('../../scripts/operador-n8n/catalogo-integrado.mjs')
  const catalog=operatorInventory(call('operacoes.listar',{},undefined),{protectedTransportVerified:true})
  for(const op of credential.delegation!.operations)assert.equal(catalog.directTools.some((t:{name:string})=>t.name==='funix_'+op.replaceAll('.','_')),op!=='oficina.saida_historica')
  const switchArgs={atendimentoId:at,revision:0,...fixed}
  assert.throws(()=>call('experiencia.comercial',switchArgs,randomUUID(),{...credential,scopes:['read']}))
  const key=randomUUID()
  call('experiencia.comercial',switchArgs,key)
  call('experiencia.comercial',switchArgs,key)
  const exit={experienceId:vehicle.experienceId,revision:vehicle.revision,executedAndDeliveredOn:'2026-11-21'}
  assert.throws(()=>call('oficina.saida_historica',exit,randomUUID()))
  call('experiencia.comercial',{atendimentoId:at,revision:1,...price},randomUUID())
  assert.throws(()=>call('oficina.saida_historica',{...exit,executedAndDeliveredOn:'2026-11-20'},randomUUID()))
  assert.throws(()=>call('oficina.saida_historica',exit,randomUUID()),{status:403})
  assert.equal(listWorkshopVehicles(db,now())[0]?.present,true)
  call('financeiro.faturamento.registrar',{atendimentoId:at,date:'2026-11-21',invoiceNumber:'QA001',amountCents:9000},randomUUID())
  const dashboard=handleSales({db,method:'GET',path:'/dashboard',query:new URLSearchParams(),body:null,now}) as {approvedTotal:string,metrics:{label:string,value:string}[]}
  assert.equal(dashboard.approvedTotal,'120.03')
  assert.equal(dashboard.metrics.find(m=>m.label==='Valor fechado no faturamento')?.value,'100%')
  assert.equal(dashboard.metrics.find(m=>m.label==='Veículos entregues')?.value,'0')
  assert.equal(listWorkshopVehicles(db,now())[0]?.departedAt,null)
  assert.deepEqual(db.prepare('SELECT action FROM erp_workshop_events ORDER BY sequence').all().map(x=>x.action),['entry'])
  for(const t of ['production_budget_transitions','work_orders','financial_titles'])assert.equal(db.prepare('SELECT * FROM '+t).get(),undefined)
 }finally{db.close()}
})
test('Migração remove bloqueios antigos sem perder histórico, diagnóstico e componentes',()=>{
 const {db,at,change,commercial,item,service,dimension,production}=fixture()
 try{
  change(0,fixed)
  change(1,price)
  db.exec("CREATE TRIGGER fixed_component_items_INSERT BEFORE INSERT ON component_items BEGIN SELECT RAISE(ABORT,'legado'); END; CREATE TRIGGER fixed_diagnosis_services_DELETE BEFORE DELETE ON diagnosis_services BEGIN SELECT RAISE(ABORT,'legado'); END;")
  ensureCommercialSchema(db)
  ensureCommercialSchema(db)
  commercial.updateDiagnosis(at,item.id,{revision:item.revision,services:[{serviceId:service.id,dimensionId:dimension.id,quantity:'4'}]})
  new ComponentRepository(db).save(at,{pieceId:item.id,name:'Presilha QA',quantity:'2',manualPrice:'10',notes:''})
  assert.equal(production.get(at).commercial?.amountCents,12003)
  assert.throws(()=>db.exec('DELETE FROM experience_commercial_events'),/immutable/)
 }finally{db.close()}
})
test('OS técnica, troca confirmada e nova formalização sem cobrança duplicada',async()=>{
 const {db,at,scenario,change,production,finance}=fixture()
 try{
  const budgets=new BudgetRepository(db),input={scenarioId:scenario.id,negotiation:{mode:'none'} as const}
  const emit=(previewToken=budgets.preview(at,input).token)=>budgets.emit(at,{...input,previewToken,idempotencyKey:randomUUID()})
  const old=budgets.preview(at,input).token
  change(0,fixed)
  await assert.rejects(emit(old))
  await assert.rejects(emit(),/Formalize/)
  change(1,{...price,effectiveDate:'2026-11-20'})
  const version=await emit()
  assert.equal(version.snapshot.fixedPriceRevision,2)
  production.confirmCommercialConsent(at,version.id,{confirmed:true})
  enterForProduction(db,at,now)
  production.authorize(at,version.id,{confirmed:true,operator:'QA'})
  assert.equal(finance.experience(at).balanceCents,12003)
  const request={...detailed,requestId:randomUUID()}
  const result=change(2,request)
  assert.deepEqual(change(2,request),result)
  assert.equal(result.history[1]?.amountCents,12003)
  assert.equal(result.history[2]?.effectiveDate,null)
  assert.equal(finance.experience(at).balanceCents,0)
  assert.equal(production.get(at).budgets[0]?.state,'authorized')
  assert.equal(budgets.preview(at,input).snapshot.complementaryExperienceId,undefined)
  assert.equal(change(3,fixed).amountCents,null)
  change(4,{...price,amountCents:150000})
  assert.equal(finance.experience(at).balanceCents,150000)
 }finally{db.close()}
})
test('Proposta preservada exige modalidade compatível e aceite ativo impede a troca',async()=>{
 const {db,at,scenario,change,production}=fixture()
 try{
  const budgets=new BudgetRepository(db),input={scenarioId:scenario.id,negotiation:{mode:'none'} as const}
  const v=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  change(0,fixed)
  const accept=()=>production.confirmCommercialConsent(at,v.id,{confirmed:true})
  assert.throws(accept,/Emita outro/)
  change(1,detailed)
  accept()
  assert.throws(()=>change(2,fixed),/orçamento aprovado/)
  assert.equal(budgets.list(at).length,1)
 }finally{db.close()}
})
test('Custo a pagar não impede troca e estorno explícito libera recebimento direto',()=>{
 const {db,state,at,change,finance}=fixture()
 try{
  finance.create({id:randomUUID(),experienceId:state.experience!.id,kind:'payable',counterparty:'Fornecedor QA',description:'Componente',amountCents:800,dueDate:'2026-11-30'})
  change(0,fixed)
  change(1,price)
  const id=randomUUID()
  finance.experienceEntry(at,{id,action:'receive',amountCents:500,date:'2026-11-21',paymentMethod:'pix'})
  assert.throws(()=>change(2,detailed),/recebimentos ativos/)
  finance.reverse(id,id)
  change(2,detailed)
  assert.equal(finance.experience(at).balanceCents,0)
  assert.equal(db.prepare("SELECT count(*) n FROM financial_titles WHERE kind='payable'").get()?.n,1)
 }finally{db.close()}
})

test('Dois ciclos de pátio mantêm histórico, valor fechado a receber e ausência de OS',()=>{
 const {db,at,production,finance,atendimentos,change}=fixture()
 try{
  const entered=enterForProduction(db,at,()=>now()-86400000)
  change(0,fixed)
  change(1,price)
  finance.experienceEntry(at,{id:randomUUID(),action:'title',amountCents:12003,date:'2026-11-30'})
  const before=finance.experience(at),commercial=production.get(at).commercial,record=atendimentos.get(at)
  const current=listWorkshopVehicles(db,now()).find(v=>v.experienceId===entered.experienceId)!
  const request={db,now,method:'POST',path:'/movement',query:new URLSearchParams()} as const
  const body={experienceId:entered.experienceId,revision:current.revision,requestId:randomUUID(),action:'yard-exit',departedOn:null}
  assert.throws(()=>handleWorkshop({...request,body:{...body,operator:'Nome declarado'}}),{code:'WORKSHOP_VALIDATION'})
  assert.throws(()=>handleWorkshop({...request,actor:'QA',body:{...body,departedOn:'2026-11-23'}}),{code:'WORKSHOP_VALIDATION'})
  const after=handleWorkshop({...request,actor:'QA',body}) as typeof current
  assert.equal(after.present,false)
  assert.equal(after.departedAt,null)
  assert.equal(after.yardExitRecordedAt,new Date(now()).toISOString())
  assert.equal(production.get(at).experience?.inOperation,false)
  const confirmHistorical=(revision:number,day:string)=>handleWorkshop({...request,body:{
    experienceId:current.experienceId,revision,requestId:randomUUID(),action:'departure',
    executedAndDeliveredOn:day,operator:'Comercial QA'}}) as typeof current
  assert.throws(()=>confirmHistorical(after.revision,'2026-11-21'),{code:'WORKSHOP_VALIDATION'})
  assert.equal(production.listInOperation(true).find(v=>v.id===current.experienceId)?.outsideWorkshop,true)
  const reentered=handleWorkshop({...request,actor:'QA',body:{experienceId:current.experienceId,revision:after.revision,
    requestId:randomUUID(),action:'reentry'}}) as typeof current
  assert.equal(reentered.present,true)
  assert.equal(production.listInOperation()[0]?.id,current.experienceId)
  const second=handleWorkshop({...request,actor:'QA',body:{...body,revision:reentered.revision,
    requestId:randomUUID(),departedOn:'2026-11-22'}}) as typeof current
  assert.equal(second.present,false)
  assert.equal(second.departedAt,'2026-11-22')
  const history=handleWorkshop({...request,method:'GET',path:'/history',
    query:new URLSearchParams({experienceId:current.experienceId}),body:undefined}) as {events:{action:string;departedOn?:string|null}[]}
  assert.deepEqual(history.events.map(e=>[e.action,e.departedOn]),[
    ['yard-exit','2026-11-22'],['reentry',undefined],['yard-exit',null],['entry',undefined],
  ])
  assert.throws(()=>confirmHistorical(second.revision,'2026-11-21'),{code:'WORKSHOP_VALIDATION'})
  const delivered=confirmHistorical(second.revision,'2026-11-22')
  assert.equal(delivered.yardDeliveryConfirmed,true)
  assert.equal(delivered.departedAt,'2026-11-22')
  assert.equal(delivered.present,false)
  assert.equal(delivered.commercialClosedAt,null)
  assert.deepEqual(finance.experience(at),{...before,delivered:true})
  assert.deepEqual(production.get(at).commercial,commercial)
  assert.deepEqual(atendimentos.get(at),record)
  assert.equal(db.prepare('SELECT count(*) n FROM work_orders').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM budget_versions').get()?.n,0)
 }finally{db.close()}
})
