import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {datasets} from '../../shared/central-csv.ts'
import {centralCsv} from '../erp/central-csv.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ProductionRepository} from '../production.ts'
import {receiveDirect} from '../erp/direct-entry.ts'
import {handleLifecycle} from '../erp/lifecycle.ts'
import {handleWorkshop,listWorkshopVehicles} from '../erp/workshop.ts'
import {FinanceRepository} from '../finance.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'

const timestamp='2026-12-24T14:23:00.000Z',now=()=>Date.parse(timestamp)
function setup(){
  const db=openDatabase(':memory:',54)
  const records=new AtendimentoRepository(db)
  const at=records.create({name:'Cliente sintético',vehicle:'Bem QA',phone:'11999999999'},false,true).id
  const recipientId=records.get(at,true).principalIdentity!.entityId!
  const production=new ProductionRepository(db,now)
  const schedule={scheduledEntry:null,deliveryDate:null,expectedExperienceRevision:null,expectedAtendimentoRevision:records.get(at).revision}
  const request={requestId:randomUUID(),operator:'Comercial QA',schedule}
  const entry=()=>receiveDirect(db,at,request,'QA',now).experience!
  const requestBase={db,now,actor:'Sessão QA',method:'POST' as const,query:new URLSearchParams()}
  const post=(path:string,body:unknown)=>handleLifecycle({...requestBase,path,body})
  const movement=(body:unknown)=>handleWorkshop({...requestBase,path:'/movement',body})
  const vehicle=()=>listWorkshopVehicles(db)[0]!
  const delivery=()=>({experienceId:vehicle().experienceId,requestId:randomUUID(),revision:vehicle().revision,
    operator:'QA',recipientId,deliveredAt:timestamp})
  return {db,at,entry,records,production,post,movement,vehicle,delivery,request,schedule}
}
test('Entrada direta é atômica, idempotente e mantém a identidade sem placa, finalidade, previsão ou OS',()=>{
  const {db,at,entry,records,production,post,request,vehicle,delivery,movement}=setup()
  try{
    const missing=records.create({name:'Sem contato',vehicle:'Bem QA'},false,true)
    assert.throws(()=>production.schedule(missing.id,{...request.schedule,expectedAtendimentoRevision:missing.revision}),{code:'PRIMARY_CONTACT_REQUIRED'})
    assert.throws(()=>receiveDirect(db,at,{...request,operator:''},'QA',now))
    assert.equal(production.get(at).experience,null)
    const exp=entry()
    assert.equal(entry().id,exp.id)
    assert.equal(exp.entryPurpose,null)
    assert.equal(vehicle().present,true)
    assert.equal(exp.scheduledEntry,'')
    assert.throws(()=>post('/cancel',{experienceId:exp.id,revision:exp.revision}))
    movement({action:'block',experienceId:exp.id,requestId:randomUUID(),revision:vehicle().revision})
    const body=delivery()
    assert.throws(()=>post('/delivery',{...body,recipientId:randomUUID()}))
    post('/delivery',body)
    post('/delivery',body)
    assert.throws(()=>post('/delivery',{...body,operator:'outro'}))
    assert.equal(vehicle().present,false)
    assert.equal(vehicle().phase,'departed')
    assert.throws(()=>movement({action:'reentry',revision:vehicle().revision,experienceId:exp.id,requestId:randomUUID()}))
    assert.equal(production.get(at).lifecycle?.financial,true)
    assert.equal(db.prepare('SELECT count(*) n FROM financial_titles').get()?.n,0)
    new FinanceRepository(db,now).experienceEntry(at,{id:randomUUID(),action:'no-charge',reason:'Avaliação sem cobrança'})
    assert.equal(production.get(at).lifecycle?.status,'Encerrada')
    db.prepare("INSERT INTO erp_experience_sac(id,experience_id,description,author,created_at,request_hash) VALUES(?,?,'Teste','QA',?,'QA')").run(randomUUID(),exp.id,timestamp)
    assert.equal(production.get(at).lifecycle?.status,'Aberta')
    assert.equal(vehicle().phase,'departed')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
test('Cancelamento preserva o agendamento e impede entrada posterior',()=>{
  const {db,production,at,schedule,post,movement}=setup()
  try{
    const exp=production.schedule(at,{...schedule,scheduledEntry:'2026-12-30'}).experience!
    post('/cancel',{experienceId:exp.id,revision:exp.revision})
    assert.equal(production.get(at).lifecycle?.status,'Cancelada')
    assert.throws(()=>movement({experienceId:exp.id,action:'entry',revision:0,operator:'QA',requestId:randomUUID()}))
    assert.equal(production.get(at).experience?.scheduledEntry,'2026-12-30')
  }finally{db.close()}
})
test('Entrega finaliza os autorizados, recupera falha parcial e exporta dados relacionáveis sem duplicar títulos',async()=>{
  const {db,at,production,entry,delivery,post,vehicle,movement}=setup()
  try{
    const exp=entry(),f=commercialFixture(db,true,at)
    const budgets=new BudgetRepository(db)
    const input={scenarioId:f.scenario.id,negotiation:{mode:'none' as const}}
    const issue=()=>budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
    const first=await issue(),second=await issue()
    const pdf=budgets.pdf(at,first.id)
    for(const b of [first,second])production.confirmCommercialConsent(at,b.id,{confirmed:true})
    production.authorize(at,first.id,{operator:'QA',confirmed:true})
    movement({experienceId:exp.id,operator:'QA',revision:vehicle().revision,action:'observe',phase:'paint',requestId:randomUUID()})
    const body=delivery()
    db.exec("CREATE TRIGGER qa_fail BEFORE INSERT ON financial_titles BEGIN SELECT RAISE(ABORT,'QA'); END")
    post('/delivery',body)
    assert.equal(vehicle().present,false)
    assert.equal(production.get(at).lifecycle?.retry,true)
    db.exec('DROP TRIGGER qa_fail')
    post('/retry',{experienceId:exp.id})
    post('/retry',{experienceId:exp.id})
    post('/delivery',body)
    const after=production.get(at)
    assert.equal(after.lifecycle?.retry,false)
    assert.equal(after.budgets.find(b=>b.id===first.id)?.state,'executed')
    assert.equal(after.budgets.find(b=>b.id===second.id)?.state,'consented')
    assert.deepEqual(budgets.pdf(at,first.id),pdf)
    const finance=new FinanceRepository(db,now)
    const [title]=finance.experience(at).openTitles
    assert.equal(finance.experience(at).openTitles.length,1)
    assert.equal(title!.balanceCents,Math.round(Number(first.snapshot.calculation.total)*100))
    finance.settle(title!.id,{id:randomUUID(),amountCents:title!.balanceCents,date:timestamp.slice(0,10),paymentMethod:'pix'})
    assert.equal(production.get(at).lifecycle?.status,'Encerrada')
    for(const name of Object.keys(datasets))assert.match(centralCsv(db,name),/^\ufeff\w+,/)
    assert.ok(centralCsv(db,'servicos').includes(first.id))
    assert.ok(centralCsv(db,'recebimentos').includes(title!.id))
    assert.ok(centralCsv(db,'estagios').includes('"entry-inspection"'))
    assert.ok(!centralCsv(db,'experiencias').includes('11999999999'))
    assert.throws(()=>centralCsv(db,'__proto__'))
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
