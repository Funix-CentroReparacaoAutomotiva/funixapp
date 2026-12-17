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
import {changeCommercial} from '../fixed-price.ts'
import {executeAiTool,type Credential} from '../ai-tools.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {listWorkshopVehicles} from '../erp/workshop.ts'

const now=()=>Date.parse('2026-11-22T15:00:00Z')
function fixture(){
 const db=openDatabase(':memory:')
 const {at:{id:at},scenario}=commercialFixture(db)
 const production=new ProductionRepository(db,now),finance=new FinanceRepository(db,now),atendimentos=new AtendimentoRepository(db)
 identifyForProduction(db,at)
 const state=production.schedule(at,scheduleInput(db,at,[]))
 const change=(revision:number,args:object)=>changeCommercial(db,at,{revision,requestId:randomUUID(),...args},'qa',now())
 return {db,at,scenario,production,finance,atendimentos,state,change}
}
const fixed={action:'switch',commercialMode:'fixed-price'}
const price={action:'formalize',amountCents:12003}
test('Exclusividade, histórico, títulos, saldo, concorrência e funil',()=>{
 const {db,at,scenario,production,finance,atendimentos,state,change}=fixture()
 try{
  assert.equal(state.commercial?.commercialMode,'detailed')
  assert.throws(()=>change(0,price))
  change(0,fixed)
  assert.throws(()=>change(0,price))
  assert.throws(()=>db.prepare('UPDATE scenarios SET name=? WHERE id=?').run('Outro',scenario.id),/Valor fechado/)
  change(1,{action:'switch',commercialMode:'detailed'})
  assert.equal(db.prepare('SELECT name FROM scenarios WHERE id=?').get(scenario.id)?.name,scenario.name)
  change(2,fixed)
  assert.ok(atendimentos.list({funnel:true}).items.some(i=>i.id===at))
  change(3,price)
  assert.ok(!atendimentos.list({funnel:true}).items.some(i=>i.id===at))
  assert.throws(()=>change(4,{action:'switch',commercialMode:'detailed'}))
  assert.equal(finance.experience(at).untitledCents,12003)
  const invoice={action:'invoice',id:randomUUID(),invoiceNumber:'QA-102',amountCents:6000,date:'2026-11-21'}
  assert.equal(finance.experienceEntry(at,invoice).billedCents,6000)
  assert.equal(finance.experienceEntry(at,invoice).invoices?.length,1)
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
  finance.settle(title.id,{id:randomUUID(),amountCents:11000,date:'2026-11-22',paymentMethod:'pix'})
  assert.equal(finance.experience(at).balanceCents,0)
 }finally{db.close()}
})
test('Delegação explícita, replay e saída histórica sem OS ou evento técnico',()=>{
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
  for(const op of credential.delegation!.operations)assert.ok(catalog.directTools.some((t:{name:string})=>t.name==='funix_'+op.replaceAll('.','_')))
  const switchArgs={atendimentoId:at,revision:0,...fixed}
  assert.throws(()=>call('experiencia.comercial',switchArgs,randomUUID(),{...credential,scopes:['read']}))
  const key=randomUUID()
  call('experiencia.comercial',switchArgs,key)
  call('experiencia.comercial',switchArgs,key)
  const exit={experienceId:vehicle.experienceId,revision:vehicle.revision,executedAndDeliveredOn:'2026-11-21'}
  assert.throws(()=>call('oficina.saida_historica',exit,randomUUID()))
  call('experiencia.comercial',{atendimentoId:at,revision:1,...price},randomUUID())
  assert.throws(()=>call('oficina.saida_historica',{...exit,executedAndDeliveredOn:'2026-11-20'},randomUUID()))
  call('oficina.saida_historica',exit,randomUUID())
  call('financeiro.faturamento.registrar',{atendimentoId:at,date:'2026-11-21',invoiceNumber:'QA001',amountCents:9000},randomUUID())
  const dashboard=handleSales({db,method:'GET',path:'/dashboard',query:new URLSearchParams(),body:null,now}) as {approvedTotal:string,metrics:{label:string,value:string}[]}
  assert.equal(dashboard.approvedTotal,'120.03')
  assert.equal(dashboard.metrics.find(m=>m.label==='Valor fechado no faturamento')?.value,'100%')
  assert.equal(dashboard.metrics.find(m=>m.label==='Veículos entregues')?.value,'1')
  assert.equal(listWorkshopVehicles(db,now())[0]?.departedAt,exit.executedAndDeliveredOn)
  assert.deepEqual(db.prepare('SELECT action FROM erp_workshop_events ORDER BY sequence').all().map(x=>x.action),['entry','departure'])
  for(const t of ['production_budget_transitions','work_orders','financial_titles'])assert.equal(db.prepare('SELECT * FROM '+t).get(),undefined)
 }finally{db.close()}
})
test('Emissão e prévia bloqueadas mesmo com token obtido antes da troca',async()=>{
 const {db,at,scenario,change}=fixture()
 try{
  const budgets=new BudgetRepository(db),input={scenarioId:scenario.id,negotiation:{mode:'none'} as const}
  const previewToken=budgets.preview(at,input).token
  change(0,fixed)
  assert.throws(()=>budgets.preview(at,input),/Valor fechado/)
  await assert.rejects(budgets.emit(at,{...input,previewToken,idempotencyKey:randomUUID()}),/Valor fechado/)
  assert.equal(budgets.list(at).length,0)
 }finally{db.close()}
})
test('Documento emitido impede a troca',async()=>{
 const {db,at,scenario,change}=fixture()
 try{
  const budgets=new BudgetRepository(db),input={scenarioId:scenario.id,negotiation:{mode:'none'} as const}
  await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  assert.throws(()=>change(0,fixed),/documentos/)
  assert.equal(budgets.list(at).length,1)
 }finally{db.close()}
})
