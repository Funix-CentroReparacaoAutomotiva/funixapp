import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import {BudgetCancellationRepository} from '../budget-cancellations.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {scheduleInput} from './fixtures/production.ts'

const now=()=>Date.parse('2026-12-01T12:00:00Z')
const blocked={code:'BUDGET_FINANCIAL_RECONCILIATION_REQUIRED',status:409}
type Db=ReturnType<typeof openDatabase>

function snapshot(db:Db) {
  return ['financial_titles','financial_settlements','financial_transactions','financial_transaction_allocations',
    'budget_cancellations','budget_versions','production_budget_transitions','production_experiences','work_orders']
    .map(t=>db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())
}
async function setup(db:Db) {
  const registry=new CustomerRepository(db),records=new AtendimentoRepository(db)
  const customer=registry.save({kind:'entity',text:'Cliente QA financeiro'})
  const vehicle=registry.save({kind:'vehicle',text:'Veículo sintético',brand:'Montadora QA',model:'Modelo QA',plate:'QAF5A53',modelYear:'2026'})
  const at=records.create({references:{person:[{id:customer.id,text:customer.text}],contact:[],vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[]}},false,true).id
  const f=commercialFixture(db,true,at),budgets=new BudgetRepository(db),production=new ProductionRepository(db,now)
  const finance=new FinanceRepository(db,now),cancel=new BudgetCancellationRepository(db,now)
  const emit=async (scenarioId:string)=>{
    const input={scenarioId,negotiation:{mode:'none'} as const}
    return budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  }
  const original=await emit(f.scenario.id)
  const experience=production.schedule(at,scheduleInput(db,at,[original.id])).experience!
  production.authorize(at,original.id,{confirmed:true})
  assert.equal(finance.experience(at).totalCents,30015)
  const replacement=async (base:string)=>{
    const pricing=f.pricing.get(),config=structuredClone(pricing.config)
    config.services[0]!.base=base
    f.pricing.save({revision:pricing.revision,config})
    const scenario=f.scenarios.create(at,{name:'Substituição QA',replacementOf:original.id})
    return emit(scenario.id)
  }
  const receipt=(amountCents:number)=>finance.experienceEntry(at,{id:randomUUID(),action:'receive',amountCents,date:'2026-12-01',paymentMethod:'pix'})
  const title=(amountCents:number)=>finance.experienceEntry(at,{id:randomUUID(),action:'title',amountCents,date:'2026-12-10'})
  return {at,experience,original,budgets,production,finance,cancel,replacement,receipt,title,emit,scenario:f.scenario}
}
function intact(db:Db,before:ReturnType<typeof snapshot>) {
  assert.deepEqual(snapshot(db),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
}

for(const [name,price] of [['mesmo valor','100.01'],['menor valor','50.00'],['maior valor','150.00']] as const){
  test('Issue 475: bloqueia cancelamento de OR com recebimento e título — '+name,async()=>{
    const db=openDatabase(':memory:',53)
    try{
      const f=await setup(db)
      f.receipt(10000);f.title(20015)
      const substitute=await f.replacement(price)
      const pdf=f.budgets.pdf(f.at,f.original.id),before=snapshot(db)
      assert.throws(()=>f.cancel.cancel(f.at,f.original.id,{reason:'Substituição QA'}),blocked)
      assert.throws(()=>f.production.confirmCommercialConsent(f.at,substitute.id,{confirmed:true}),{code:'REPLACEMENT_ORIGINAL_ACTIVE'})
      assert.equal(f.finance.experience(f.at).balanceCents,20015)
      assert.equal(f.finance.experience(f.at).titledCents,20015)
      assert.deepEqual(f.budgets.pdf(f.at,f.original.id),pdf)
      intact(db,before)
    }finally{db.close()}
  })
}

for(const kind of ['titulo','recebimento integral','desconto','ISS','titulo parcialmente baixado','titulo com estorno'] as const){
  test('Issue 475: protege efeito financeiro isolado — '+kind,async()=>{
    const db=openDatabase(':memory:',53)
    try{
      const f=await setup(db)
      if(kind==='titulo')f.title(30015)
      else if(kind==='recebimento integral')f.receipt(30015)
      else if(kind==='desconto')f.finance.experienceEntry(f.at,{id:randomUUID(),action:'receive',amountCents:0,discountCents:1000,discountReason:'service_issue',date:'2026-12-01'})
      else if(kind==='ISS')f.finance.experienceEntry(f.at,{id:randomUUID(),action:'receive',amountCents:0,withheldIssCents:1000,invoiceNumber:'QA-475',date:'2026-12-01'})
      else {
        const title=f.title(30015).openTitles[0]!
        const settlement=f.finance.settle(title.id,{id:randomUUID(),amountCents:10000,date:'2026-12-01',paymentMethod:'pix'}).settlements[0]!
        if(kind==='titulo com estorno')f.finance.reverse(title.id,settlement.id)
      }
      const before=snapshot(db)
      assert.throws(()=>f.cancel.cancel(f.at,f.original.id,{}),blocked)
      intact(db,before)
    }finally{db.close()}
  })
}

test('Issue 475: cancelamento sem exposição, recebimento direto estornado e título a pagar são permitidos; histórico preservado',async()=>{
  const db=openDatabase(':memory:',52)
  try{
    const f=await setup(db)
    const receipt=f.receipt(10000).receipts[0]!
    f.finance.reverse(receipt.titleId,receipt.id)
    const payable=f.finance.create({id:randomUUID(),kind:'payable',counterparty:'Fornecedor QA',description:'Despesa QA',amountCents:10000,dueDate:'2026-12-10',experienceId:f.experience.id})
    const before=f.finance.title(receipt.titleId)
    const substitute=await f.replacement('50.00')
    const original=f.cancel.cancel(f.at,f.original.id,{reason:'Substituição QA'})
    assert.deepEqual(f.cancel.cancel(f.at,f.original.id,{}),original)
    f.production.confirmCommercialConsent(f.at,substitute.id,{confirmed:true})
    f.production.authorize(f.at,substitute.id,{confirmed:true})
    assert.equal(f.finance.experience(f.at).totalCents,15000)
    assert.equal(f.finance.experience(f.at).paidCents,0)
    assert.deepEqual(f.finance.title(receipt.titleId),before)
    assert.deepEqual(f.finance.title(payable.id),payable)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Issue 475: cancelamento de OR negociando não diminui o total autorizado',async()=>{
  const db=openDatabase(':memory:',53)
  try{
    const f=await setup(db)
    f.receipt(10000)
    const draft=await f.emit(f.scenario.id),before=f.finance.experience(f.at)
    f.cancel.cancel(f.at,draft.id,{})
    assert.deepEqual(f.finance.experience(f.at),before)
  }finally{db.close()}
})

test('Issue 475: original cancelado por versão anterior com efeito financeiro — consentimento e agendamento não gravam',async()=>{
  const db=openDatabase(':memory:',53)
  try{
    const f=await setup(db),substitute=await f.replacement('50.00')
    f.receipt(10000);f.title(20015)
    // Synthetic pre-fix historical state: reproduce the old cancellation write, not a new supported path.
    db.prepare('INSERT INTO budget_cancellations(budget_version_id,atendimento_id,cancelled_at,reason) VALUES(?,?,?,?)')
      .run(f.original.id,f.at,new Date(now()).toISOString(),'Estado histórico QA')
    const before=snapshot(db)
    assert.throws(()=>f.production.confirmCommercialConsent(f.at,substitute.id,{confirmed:true}),blocked)
    assert.throws(()=>f.production.schedule(f.at,scheduleInput(db,f.at,[substitute.id])),blocked)
    intact(db,before)
  }finally{db.close()}
})

test('Issue 475: substituto consentido sem exposição não pode ser autorizado após novo título',async()=>{
  const db=openDatabase(':memory:',53)
  try{
    const f=await setup(db),substitute=await f.replacement('50.00')
    f.cancel.cancel(f.at,f.original.id,{})
    f.production.confirmCommercialConsent(f.at,substitute.id,{confirmed:true})
    f.finance.create({id:randomUUID(),kind:'receivable',counterparty:'Cliente QA',description:'Título QA',amountCents:20015,dueDate:'2026-12-10',experienceId:f.experience.id})
    const before=snapshot(db)
    assert.throws(()=>f.production.authorize(f.at,substitute.id,{confirmed:true}),blocked)
    intact(db,before)
  }finally{db.close()}
})
