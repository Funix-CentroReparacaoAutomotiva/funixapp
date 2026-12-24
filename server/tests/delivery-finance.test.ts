import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {enterForProduction,identifyForProduction,scheduleInput} from './fixtures/production.ts'
import {ProductionRepository} from '../production.ts'
import {FinanceRepository,consolidateDeliveryFinance,financePending} from '../finance.ts'
import {experienceReceivables,handleFinance} from '../erp/finance.ts'
import {changeCommercial} from '../fixed-price.ts'
import {transaction} from '../scenarios.ts'

const day='2026-11-23',instant=day+'T18:00:00.000Z',now=()=>Date.parse(instant)
function setup(){
  const db=openDatabase(':memory:')
  const {at:{id:at}}=commercialFixture(db)
  identifyForProduction(db,at)
  const exp=new ProductionRepository(db,now).schedule(at,scheduleInput(db,at,[])).experience!
  const finance=new FinanceRepository(db,now)
  const deliver=()=>transaction(db,()=>consolidateDeliveryFinance(db,at,instant,'QA'))
  const fixed=()=>{
    changeCommercial(db,at,{requestId:randomUUID(),revision:0,action:'switch',commercialMode:'fixed-price'},'QA',now())
    changeCommercial(db,at,{requestId:randomUUID(),revision:1,action:'formalize',amountCents:21000},'QA',now())
  }
  const post=(values:Record<string,unknown>)=>finance.experienceEntry(at,{id:randomUUID(),...values},'QA')
  return {db,at,exp,finance,deliver,fixed,post}
}

test('Entrega consolida adiantamento, retenção e desconto sem duplicar e sem presumir vencimento',()=>{
  const {db,at,exp,finance,deliver,fixed,post}=setup()
  try{
    fixed()
    const ad=post({action:'receive',date:day,paymentMethod:'pix',amountCents:2000,discountCents:1000,discountReason:'commercial'})
    assert.equal(ad.receipts[0]?.stage,'advance')
    const invoice={id:randomUUID(),action:'invoice',date:day,amountCents:20000,invoiceNumber:'QA-1',withheldIssCents:500}
    post(invoice)
    assert.equal(post(invoice).withheldIssCents,500)
    db.exec("CREATE TRIGGER fail_title BEFORE INSERT ON financial_titles BEGIN SELECT RAISE(ABORT,'failed'); END")
    assert.throws(deliver,/failed/)
    assert.equal(db.prepare('SELECT count(*) n FROM financial_closures').get()?.n,0)
    db.exec('DROP TRIGGER fail_title')
    deliver()
    deliver()
    const summary=finance.experience(at)
    assert.equal(summary.openTitles.length,1)
    const t=summary.openTitles[0]!
    assert.equal(t.balanceCents,17500)
    assert.equal(t.dueDate,'')
    assert.equal(experienceReceivables(db,exp.id)?.overdueCents,0)
    assert.throws(()=>post({action:'receive',date:day,amountCents:1}))
    assert.throws(()=>finance.create({id:randomUUID(),kind:'receivable',experienceId:exp.id,counterparty:'QA',
      description:'Duplicado',amountCents:1,dueDate:day}))
    assert.throws(()=>finance.settle(t.id,{id:randomUUID(),date:day,invoiceNumber:'QA-1',withheldIssCents:500}),/Retenção/)
    const due={id:randomUUID(),action:'due',titleId:t.id,date:'2026-11-30',previousDate:''}
    post(due)
    assert.equal(post(due).openTitles[0]?.dueDate,due.date)
    assert.throws(()=>post({...due,id:randomUUID()}))
    const id=randomUUID()
    finance.settle(t.id,{id,date:day,amountCents:17500,paymentMethod:'pix'})
    assert.equal(financePending(db,at),false)
    finance.reverse(t.id,id)
    assert.equal(financePending(db,at),true)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Cartão liquida cliente, apenas o repasse líquido afeta caixa e não há cobrança sem saldo',()=>{
  const {db,at,finance,post,fixed,deliver}=setup()
  try{
    const id=randomUUID()
    post({action:'receive',id,date:day,amountCents:21000,paymentMethod:'credit',installments:2})
    fixed()
    deliver()
    assert.equal(finance.experience(at).openTitles.length,0)
    assert.equal(financePending(db,at),true)
    const cash=()=>(handleFinance({db,now,body:undefined,method:'GET',path:'/cash',query:new URLSearchParams('month=2026-11')}) as {realized:string}).realized
    assert.equal(cash(),'0')
    const payout={action:'payout',id:randomUUID(),settlementId:id,date:day,amountCents:10500,netCents:10000}
    post(payout)
    assert.equal(post(payout).operatorPendingCents,10500)
    assert.equal(cash(),'10000')
    assert.throws(()=>post({...payout,id:randomUUID(),amountCents:10501}))
    post({...payout,id:randomUUID()})
    assert.equal(financePending(db,at),false)
    assert.equal(cash(),'20000')
    assert.throws(()=>finance.reverse(id,id))
    const reverse={action:'reverse-payout',payoutId:payout.id}
    post(reverse)
    assert.equal(post(reverse).operatorPendingCents,10500)
    assert.equal(cash(),'10000')
    assert.equal(financePending(db,at),true)
  }finally{db.close()}
})

test('Valor desconhecido permite adiantamento, ausência de cobrança exige registro explícito',()=>{
  const {db,at,finance,post,deliver}=setup()
  try{
    const id=randomUUID()
    post({action:'receive',id,date:day,amountCents:100,paymentMethod:'pix'})
    deliver()
    assert.equal(finance.experience(at).amountKnown,false)
    assert.equal(financePending(db,at),true)
    const noCharge={action:'no-charge',reason:'Avaliação sem custo'}
    assert.throws(()=>post(noCharge))
    finance.reverse(id,id)
    assert.equal(post(noCharge).amountKnown,true)
    assert.equal(financePending(db,at),false)
  }finally{db.close()}
})

test('Condição acordada distingue entrada Pix e saldo em cartão sem presumir parcelas da operadora',async()=>{
  const db=openDatabase(':memory:')
  try{
    const f=commercialFixture(db),at=f.at.id
    identifyForProduction(db,at)
    const production=new ProductionRepository(db,now),budgets=new BudgetRepository(db)
    const negotiationDraft={mode:'adjust',value:'100.00',payment:{deposit:'10.00',installments:3}}
    f.scenarios.update(at,f.scenario.id,{revision:f.scenario.revision,negotiationDraft})
    const input={scenarioId:f.scenario.id,negotiation:{mode:'adjust' as const,value:'100.00',valueIncludesComponents:true,acknowledgeResidual:false}}
    const issued=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
    production.schedule(at,scheduleInput(db,at,[issued.id]))
    const finance=new FinanceRepository(db,now)
    assert.equal(finance.experience(at).amountKnown,false)
    enterForProduction(db,at,now)
    production.authorize(at,issued.id,{confirmed:true,operator:'QA'})
    transaction(db,()=>consolidateDeliveryFinance(db,at,instant,'QA'))
    assert.deepEqual(finance.openTitles().map(t=>[t.expectedPaymentMethod,t.amountCents]).sort(),[['credit',9000],['pix',1000]])
    assert.equal(finance.experience(at).operatorPendingCents,0)
  }finally{db.close()}
})
