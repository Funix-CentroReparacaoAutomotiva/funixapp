import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import {openDatabase} from '../database.ts'
import {BudgetCancellationRepository} from '../budget-cancellations.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {enterForProduction} from './fixtures/production.ts'

const blocked={code:'BUDGET_FINANCIAL_RECONCILIATION_REQUIRED',status:409}
const instant=()=>Date.parse('2026-11-18T11:45:00Z')
type Db=ReturnType<typeof openDatabase>

async function setup(db:Db) {
  const customers=new CustomerRepository(db), records=new AtendimentoRepository(db)
  const customer=customers.save({kind:'entity',text:'Cliente QA #475'})
  const vehicle=customers.save({kind:'vehicle',text:'Veículo sintético QA',brand:'Montadora QA',model:'Modelo QA',plate:'QAF5A53',modelYear:'2026'})
  const record=records.create({references:{person:[{id:customer.id,text:customer.text}],contact:[{id:null,text:'11987654321'}],vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[]}},false,true)
  const f=commercialFixture(db,true,record.id), at=record.id
  const budgets=new BudgetRepository(db), production=new ProductionRepository(db,instant), finance=new FinanceRepository(db,instant), cancel=new BudgetCancellationRepository(db,instant)
  const emit=async(scenarioId:string)=>{
    const input={scenarioId,negotiation:{mode:'none'} as const}
    return budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  }
  const original=await emit(f.scenario.id)
  const current=records.get(at,true)
  production.schedule(at,{budgetIds:[original.id],scheduledEntry:'2026-11-20T10:30', entryPurpose:'repair',deliveryDate:null,expectedAtendimentoRevision:current.revision,expectedExperienceRevision:null})
  enterForProduction(db,at,instant)
  production.authorize(at,original.id,{confirmed:true,operator:'Supervisor QA'})
  assert.equal(finance.experience(at).totalCents,30015)
  return {f,at,budgets,production,finance,cancel,emit,original}
}

const receive=(amountCents:number)=>({id:randomUUID(),action:'receive',amountCents,date:'2026-11-20',paymentMethod:'pix'})
const title=(amountCents:number)=>({id:randomUUID(),action:'title',amountCents,date:'2026-11-30'})
const snapshot=(db:Db)=>Object.fromEntries(['budget_versions','budget_cancellations','production_budget_transitions','production_experiences','work_orders','financial_titles','financial_settlements'].map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]))
const integrity=(db:Db)=>{
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
}

for(const version of [52,53] as const){
  for(const kind of ['partial','full','title','adjustments','partial_and_title','title_settled','title_reversed'] as const){
    test(`#475 V${version}: cancellation cannot change finances (${kind})`,async()=>{
      const db=openDatabase(':memory:',version)
      try{
        const {at,budgets,production,finance,cancel,original}=await setup(db)
        if(kind==='partial'||kind==='partial_and_title')finance.experienceEntry(at,receive(10000))
        if(kind==='full')finance.experienceEntry(at,receive(30015))
        if(kind==='title')finance.experienceEntry(at,title(30015))
        if(kind==='adjustments')finance.experienceEntry(at,{...receive(25000),discountCents:3015,discountReason:'service_issue',withheldIssCents:2000,invoiceNumber:'000123'})
        if(kind==='partial_and_title')finance.experienceEntry(at,title(20015))
        if(kind==='title_settled'||kind==='title_reversed'){
          const t=title(30015)
          finance.experienceEntry(at,t)
          const s=finance.settle(t.id,{id:randomUUID(),amountCents:30015,date:'2026-11-21',paymentMethod:'pix'})
          if(kind==='title_reversed')finance.reverse(t.id,s.settlements[0]!.id)
        }
        const before=finance.experience(at),rows=snapshot(db),pdf=budgets.pdf(at,original.id)
        assert.throws(()=>cancel.cancel(at,original.id,{reason:'Correção QA'}),blocked)
        assert.deepEqual(finance.experience(at),before)
        assert.deepEqual(snapshot(db),rows)
        assert.deepEqual(budgets.pdf(at,original.id),pdf)
        assert.equal(production.get(at).budgets.find(b=>b.id===original.id)?.state,'authorized')
        integrity(db)
      }finally{db.close()}
    })
  }
  test(`#475 V${version}: cancellation without active effects and retry remain available`,async()=>{
    const db=openDatabase(':memory:',version)
    try{
      const {at,budgets,production,finance,cancel,original}=await setup(db)
      const r=receive(10000)
      finance.experienceEntry(at,r)
      finance.reverse(r.id,r.id)
      const before=finance.experience(at),pdf=budgets.pdf(at,original.id)
      assert.equal(before.paidCents,0)
      assert.equal(before.titledCents,0)
      const result=cancel.cancel(at,original.id,{reason:'Correção QA após estorno'})
      assert.deepEqual(cancel.cancel(at,original.id,{}),result)
      assert.equal(production.get(at).budgets.find(b=>b.id===original.id)?.state,'cancelled')
      assert.deepEqual(finance.experience(at).receipts,before.receipts)
      assert.deepEqual(budgets.pdf(at,original.id),pdf)
      integrity(db)
    }finally{db.close()}
  })
}

test('#475: an unrelated negotiating budget remains cancellable with financial effects on the experience',async()=>{
  const db=openDatabase(':memory:',53)
  try{
    const {f,at,production,finance,cancel,emit,original}=await setup(db)
    finance.experienceEntry(at,receive(10000))
    const draft=await emit(f.scenario.id)
    const before=finance.experience(at)
    cancel.cancel(at,draft.id,{reason:'Alternativa descartada'})
    assert.equal(production.get(at).budgets.find(b=>b.id===draft.id)?.state,'cancelled')
    assert.equal(production.get(at).budgets.find(b=>b.id===original.id)?.state,'authorized')
    assert.deepEqual(finance.experience(at),before)
    integrity(db)
  }finally{db.close()}
})

for(const base of ['100.01','50.00','150.00'] as const){
  test(`#475: replacement (${base}) cannot bypass financial guard even with historical cancellation`,async()=>{
    const db=openDatabase(':memory:',53)
    try{
      const {f,at,budgets,production,finance,cancel,emit,original}=await setup(db)
      finance.experienceEntry(at,receive(10000))
      finance.experienceEntry(at,title(20015))
      const pricing=f.pricing.get(),config=structuredClone(pricing.config)
      config.services[0]!.base=base
      f.pricing.save({revision:pricing.revision,config})
      const scenario=f.scenarios.create(at,{name:'Substituição QA',replacementOf:original.id})
      const replacement=await emit(scenario.id),pdf=budgets.pdf(at,original.id)
      const expected=finance.experience(at),before=snapshot(db)
      assert.throws(()=>production.confirmCommercialConsent(at,replacement.id,{confirmed:true}),{code:'REPLACEMENT_ORIGINAL_ACTIVE'})
      assert.throws(()=>cancel.cancel(at,original.id,{reason:'Substituição QA'}),blocked)
      assert.deepEqual(snapshot(db),before)
      assert.deepEqual(finance.experience(at),expected)
      // Reproduce cancellation already recorded by the previous release, not a supported write path.
      db.prepare('INSERT INTO budget_cancellations(budget_version_id,atendimento_id,cancelled_at,reason) VALUES (?,?,?,?)').run(original.id,at,new Date(instant()).toISOString(),'Histórico sintético anterior')
      const legacy=snapshot(db),state=production.get(at)
      assert.throws(()=>production.confirmCommercialConsent(at,replacement.id,{confirmed:true}),blocked)
      assert.throws(()=>production.schedule(at,{budgetIds:[replacement.id],scheduledEntry:'2026-11-21T10:30', entryPurpose:'repair',deliveryDate:null,expectedAtendimentoRevision:state.atendimentoRevision,expectedExperienceRevision:state.experience!.revision}),blocked)
      assert.deepEqual(snapshot(db),legacy)
      // Reproduce a prior consent, then ensure technical authorization cannot bypass the guard.
      db.prepare('INSERT INTO production_budget_transitions(atendimento_id,budget_version_id,previous_state,state,origin,occurred_at,reason,operator_id) VALUES (?,?,?,?,?,?,?,?)').run(at,replacement.id,'negotiating','consented','commercial',new Date(instant()).toISOString(),null,null)
      const priorConsent=snapshot(db)
      assert.throws(()=>production.authorize(at,replacement.id,{confirmed:true,operator:'Supervisor QA'}),blocked)
      assert.deepEqual(snapshot(db),priorConsent)
      assert.deepEqual(budgets.pdf(at,original.id),pdf)
      integrity(db)
    }finally{db.close()}
  })
}
