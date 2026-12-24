import {handleExperiences} from '../erp/experiences.ts'
import {migrate} from '../migrations.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { AtendimentoRepository } from '../atendimentos.ts'
import { openDatabase } from '../database.ts'
import { handleSales, deadline } from '../erp/sales.ts'
import { recordConfirmedSalesContact,recordSalesReply } from '../erp/sales-events.ts'
import { FinanceRepository } from '../finance.ts'
import { handleWorkshop } from '../erp/workshop.ts'
import { ProductionRepository } from '../production.ts'
import { commercialFixture } from './fixtures/commercial.ts'
import { BudgetRepository } from './fixtures/budget-renderer.ts'
import type { FunnelCard, SalesMetric, TrackingCard } from '../../shared/sales.ts'

const start=Date.parse('2026-11-26T13:00:00.000Z')
const stamp=(minutes:number)=>new Date(start+minutes*60_000).toISOString()

function fixture() {
  const db=openDatabase(':memory:')
  const repo=new AtendimentoRepository(db)
  const request=(path:string,body?:unknown,minutes=0,query='')=>handleSales({db,path,method:body===undefined?'GET':'POST',query:new URLSearchParams(query),body,now:()=>start+minutes*60_000})
  const card=(id:string,minute=0)=> (request('/funnel',undefined,minute) as {cards:FunnelCard[]}).cards.find(c=>c.record.id===id)!
  return {db,repo,request,card}
}

test('Regras do Funil só usam atividade relevante e respeitam retorno programado',()=>{
  const {db,repo,request,card}=fixture()
  try {
    const record=repo.create({name:'Testador sintético',purpose:'commercial'})
    db.prepare('UPDATE atendimentos SET created_at=?,updated_at=? WHERE id=?').run(stamp(0),stamp(0),record.id)
    assert.equal(card(record.id,31).nextContactAt,stamp(30))
    assert.equal(card(record.id,31).overdue,true)
    repo.update(record.id,{name:'Nome revisado',revision:record.revision})
    assert.equal(card(record.id,31).lastActivityAt,stamp(0))
    // No receipt was recorded for failed sends, and an inbound legacy contact
    // event by itself cannot restart this clock.
    db.prepare('INSERT INTO chat_provider_conversations(id,instance,remote_jid) VALUES(?,?,?)').run('legacy-conversation','funix_comercial','5531999990101@s.whatsapp.net')
    db.prepare('INSERT INTO atendimento_contact_events VALUES(?,?,?,?)').run(record.id,'legacy-conversation','inbound',stamp(40))
    assert.equal(card(record.id,41).lastActivityAt,stamp(0))
    recordConfirmedSalesContact(db,record.id,'provider-out',stamp(42))
    recordConfirmedSalesContact(db,record.id,'provider-out',stamp(90))
    assert.equal(card(record.id,45).nextContactAt,stamp(72))
    db.prepare("UPDATE atendimentos SET stage='em-negociacao',updated_at=? WHERE id=?").run(stamp(50),record.id)
    assert.equal(card(record.id,51).nextContactAt,stamp(50+48*60))
    const route='/records/'+record.id
    const comment={requestId:'synthetic-comment',author:'Operador teste',comment:'Cliente pediu detalhes.'}
    request(route+'/comment',comment,55)
    request(route+'/comment',comment,60)
    assert.equal(card(record.id,60).lastActivityAt,stamp(55))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM erp_experience_diary').get()!.n,1)
    request(route+'/context',{owner:'Vendedor teste',channel:'WhatsApp',origin:'Indicação',nextContactAt:stamp(1440),nextAction:'Enviar atualização',additionalService:'',revision:0},60)
    assert.equal(card(record.id,90),undefined)
    const workday=(minute:number,filter='')=>(request('/funnel',undefined,minute,'view=workday'+filter) as {cards:{scheduledLater:boolean;dueToday:boolean;overdue:boolean}[]}).cards
    assert.equal(workday(839).length,0) // 23:59 in São Paulo
    assert.equal(workday(840,'&owner=Outra').length,0)
    assert.equal(workday(840)[0]?.scheduledLater,true)
    assert.equal(workday(840)[0]?.dueToday,true)
    assert.equal(workday(1440)[0]?.scheduledLater,false)
    assert.equal(workday(1440)[0]?.overdue,true)
    assert.equal(card(record.id,1441).overdue,true)
    assert.equal((request('/funnel',undefined,90,'owner=Outra') as {cards:FunnelCard[]}).cards.length,0)
    assert.equal((request('/funnel',undefined,1441,'owner=Vendedor+teste&channel=WhatsApp') as {cards:FunnelCard[]}).cards.length,1)
    assert.equal(deadline(stamp(0),null,null,start).nextContactAt,null)
  } finally {db.close()}
})

test('Atividade e ajuste de cadência alteram a urgência sem gravar datas fictícias',()=>{
  const {db,repo,request}=fixture()
  try {
    const first=repo.create({name:'Apresentação',purpose:'commercial'})
    const second=repo.create({name:'Primeiro no quadro',purpose:'commercial'})
    db.prepare('UPDATE atendimentos SET created_at=? WHERE id=?').run(stamp(0),first.id)
    db.prepare('UPDATE atendimentos SET created_at=? WHERE id=?').run(stamp(5),second.id)
    recordConfirmedSalesContact(db,first.id,'valid',stamp(25))
    request('/stages',{id:'novo-lead',label:'Contato novo',minutes:45})
    const result=request('/funnel',undefined,55) as {cards:FunnelCard[]}
    assert.deepEqual(result.cards.map(c=>[c.record.id,c.overdue]),[[second.id,true],[first.id,false]])
  } finally {db.close()}
})

test('Consentimento qualifica aprovação e projeta veículo agendado sem presumir presença ou quitação',async()=>{
  const {db,repo,request}=fixture()
  try {
    const sales=commercialFixture(db),at=sales.at.id
    const repoBudget=new BudgetRepository(db)
    const input={scenarioId:sales.scenario.id,negotiation:{mode:'none'} as const}
    const preview=repoBudget.preview(at,input)
    const version=await repoBudget.emit(at,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
    const production=new ProductionRepository(db,()=>start)
    const current=repo.get(at)
    const {experience}=production.schedule(at,{
      budgetIds:[version.id],scheduledEntry:'2026-11-27', entryPurpose:'repair',deliveryDate:null,
      expectedAtendimentoRevision:current.revision,expectedExperienceRevision:null,
    })
    assert.ok(experience)
    const funnel=request('/funnel') as {cards:FunnelCard[]}
    assert.ok(!funnel.cards.some(c=>c.record.id===at))
    assert.throws(()=>repo.update(at,{revision:repo.get(at).revision,stage:'rejeitados',rejectionReason:'QA'}),{code:'AI_EXPERIENCE_PROTECTED'})
    const tracking=request('/tracking') as {cards:TrackingCard[]}
    const [card]=tracking.cards
    assert.equal(card?.commercialPhase,'Agendado')
    assert.equal(card?.vehicle.present,false)
    assert.equal(card?.receivables,null)
    assert.equal(card?.vehicle.commercialClosedAt,null)
    const dashboard=request('/dashboard') as {metrics:SalesMetric[];daily:{day:string;amount:string;vehicles:number}[];approvedTotal:string}
    assert.deepEqual(dashboard.metrics.find(metric=>metric.label==='Vendas aprovadas')?.records,[at])
    assert.equal(dashboard.metrics.find(metric=>metric.label==='Experiências encerradas')?.value,'0')
    assert.deepEqual(dashboard.daily,[{day:'2026-11-26',amount:dashboard.approvedTotal,vehicles:1}])
    const displayNumber=repo.get(at).displayNumber!
    assert.deepEqual((request('/tracking',undefined,0,'q='+displayNumber) as typeof tracking).cards.map(card=>card.vehicle.atendimentoId),[at])
    assert.equal((request('/tracking',undefined,0,'q=inexistente') as typeof tracking).cards.length,0)
    assert.deepEqual(request('/dashboard',undefined,0,'q='+displayNumber),dashboard)
    const unmatched=request('/dashboard',undefined,0,'q=inexistente') as typeof dashboard
    assert.equal(unmatched.approvedTotal,'0')
    assert.deepEqual(unmatched.daily,[])
    assert.ok(unmatched.metrics.every(metric=>metric.records.length===0))
    const complement=await repoBudget.emit(at,{...input,previewToken:repoBudget.preview(at,input).token,idempotencyKey:randomUUID()})
    assert.equal(complement.snapshot.complementaryExperienceId,experience.id)
    const opportunity=(request('/funnel') as {cards:FunnelCard[]}).cards.find(c=>c.record.id===at)!
    assert.equal(opportunity.lane,'em-negociacao')
    assert.deepEqual(opportunity.complementary?.budgetIds,[complement.id])
    assert.equal(opportunity.record.commercialValue?.min,complement.snapshot.calculation.total)
    assert.equal((request('/tracking') as {cards:TrackingCard[]}).cards[0]?.vehicle.experienceId,experience.id)
    production.schedule(at,{budgetIds:[complement.id],scheduledEntry:'2026-11-27', entryPurpose:'repair',deliveryDate:null,expectedAtendimentoRevision:repo.get(at).revision,expectedExperienceRevision:experience.revision})
    assert.ok(!(request('/funnel') as {cards:FunnelCard[]}).cards.some(c=>c.record.id===at))
    const refused=await repoBudget.emit(at,{...input,previewToken:repoBudget.preview(at,input).token,idempotencyKey:randomUUID()})
    assert.ok((request('/funnel') as {cards:FunnelCard[]}).cards.some(c=>c.record.id===at))
    production.reject(at,refused.id,'commercial',{reason:'Cliente recusou apenas o complemento.'})
    assert.ok(!(request('/funnel') as {cards:FunnelCard[]}).cards.some(c=>c.record.id===at))
    assert.notEqual(repo.get(at).stage,'rejeitados')
    assert.equal(production.get(at).experience?.id,experience.id)
    assert.equal(production.get(at).budgets.find(b=>b.id===refused.id)?.state,'rejected')
    const updated=request('/dashboard') as typeof dashboard
    assert.equal(updated.daily[0]?.vehicles,1)
    assert.equal(Number(updated.approvedTotal),Number(dashboard.approvedTotal)*2)
    assert.equal(updated.metrics.find(metric=>metric.label==='Serviços adicionais')?.value,'1')
    assert.equal(updated.metrics.find(metric=>metric.label==='Complementos recusados')?.value,'1')

    const finance=new FinanceRepository(db,()=>start)
    const title=randomUUID()
    finance.create({id:title,kind:'receivable',counterparty:'Cliente teste',description:'Serviço sintético',
      amountCents:2000,dueDate:'2026-11-30',experienceId:experience.id})
    finance.settle(title,{id:randomUUID(),amountCents:500,date:'2026-11-26'})
    let revision=card!.vehicle.revision
    for(const action of ['entry','phase','departure']) {
      const result=handleWorkshop({db,method:'POST',path:'/movement',query:new URLSearchParams(),now:()=>start,body:{
        action,experienceId:experience.id,requestId:randomUUID(),revision,operator:'Operador sintético',
        ...(action==='phase'?{phase:'finished',note:'Fases intermediárias dispensadas neste teste'}:{}),
      }}) as TrackingCard['vehicle']
      revision=result.revision
      if(action==='entry'){
        production.authorize(at,version.id,{confirmed:true,operator:'Supervisor QA'})
        revision=Number(db.prepare('SELECT MAX(sequence) n FROM erp_workshop_events WHERE experience_id=?').get(experience.id)!.n)
      }
    }
    const afterDeparture=(request('/tracking') as {cards:TrackingCard[]}).cards[0]
    assert.equal(afterDeparture?.commercialPhase,'Fechamento')
    assert.equal(afterDeparture.vehicle.present,false)
    assert.equal(afterDeparture.receivables?.outstandingCents,1500)
    assert.equal(afterDeparture.receivables?.settledCents,500)
    assert.equal(afterDeparture.vehicle.commercialClosedAt,null)
    handleWorkshop({db,method:'POST',path:'/movement',query:new URLSearchParams(),now:()=>start,body:{
      action:'commercial-close',experienceId:experience.id,requestId:randomUUID(),revision,operator:'Operador sintético'
    }})
    assert.equal((request('/tracking') as {cards:TrackingCard[]}).cards.length,0)
    const closed=(request('/records/'+afterDeparture.vehicle.atendimentoId+'/summary') as {tracking:TrackingCard|null}).tracking
    assert.ok(closed?.vehicle.commercialClosedAt)
    assert.equal(closed.vehicle.departedAt,afterDeparture.vehicle.departedAt)
    assert.equal((request('/dashboard') as {metrics:SalesMetric[]}).metrics.find(metric=>metric.label==='Experiências encerradas')?.value,'1')
    assert.equal(finance.overview().titles.find(row=>row.id===title)?.balanceCents,1500)
  } finally {db.close()}
})

test('Edição inline preserva campos legados, valida as duas revisões e grava atomicamente',()=>{
  const {db,repo,request}=fixture()
  try {
    const record=repo.create({name:'Cadastro QA',purpose:'commercial',channel:'Balcão'})
    const route='/records/'+record.id
    const nextContactAt='2026-11-27T14:30:29.123Z'
    request(route+'/context',{owner:'Vendedor histórico',channel:'Balcão',nextContactAt,nextAction:'Ação histórica',additionalService:'Adicional histórico',revision:0})
    const before=repo.get(record.id)
    const saved=request(route+'/data',{record:{revision:before.revision,notes:'Observação atualizada',stage:'em-negociacao',channel:'WhatsApp'},contextRevision:1}) as {record:ReturnType<typeof repo.get>;context:{revision:number;nextContactAt:string;owner:string;nextAction:string;additionalService:string}}
    assert.equal(saved.record.notes,'Observação atualizada')
    assert.equal(saved.record.stage,'em-negociacao')
    assert.equal(saved.context.nextContactAt,nextContactAt)
    assert.equal(saved.context.owner,'Vendedor histórico')
    assert.equal(saved.context.nextAction,'Ação histórica')
    assert.equal(saved.context.additionalService,'Adicional histórico')
    assert.throws(()=>request(route+'/data',{record:{revision:saved.record.revision,notes:'Não gravar'},contextRevision:1,nextContactAt:stamp(120)}),{code:'VERSION_CONFLICT'})
    assert.throws(()=>request(route+'/data',{record:{revision:before.revision,notes:'Não gravar'},contextRevision:saved.context.revision,nextContactAt:stamp(120)}),{code:'VERSION_CONFLICT'})
    assert.equal(repo.get(record.id).notes,'Observação atualizada')
    const updated=request(route+'/data',{record:{revision:saved.record.revision,notes:'Outra observação'},contextRevision:saved.context.revision,nextContactAt:stamp(500)}) as typeof saved
    assert.equal(updated.context.nextContactAt,stamp(500))
    assert.equal(updated.record.notes,'Outra observação')
  } finally {db.close()}
})

test('#487 contato não comercial conserva conversa e canal, sem perda ou duplicação',()=>{
  const {db,repo,request,card}=fixture()
  try{
    const at=repo.create({purpose:'unclassified',channel:'WhatsApp'})
    assert.equal(card(at.id).lane,'novo-lead')
    const edit=(reason:string)=>repo.update(at.id,{revision:1,stage:'rejeitados',rejectionReason:reason},true,true)
    for(const reason of ['Outros: dúvida','Preço\nCobrança','Preço\nMotivo não informado','Duplicidade\nBusca de emprego'])assert.throws(()=>edit(reason))
    const saved=edit('Cobrança\nAssunto administrativo')
    assert.equal(saved.closedAt,undefined)
    assert.equal(saved.stage,'rejeitados')
    assert.equal(saved.channel,'WhatsApp')
    assert.equal(card(at.id),undefined)
    const history=request('/funnel',undefined,0,'stage=rejeitados') as {cards:FunnelCard[]}
    assert.equal(history.cards.length,1)
    assert.equal(repo.update(at.id,{revision:2,stage:'em-negociacao'},true,true).stage,'em-negociacao')
  }finally{db.close()}
})

test('#487 régua requer recibo, ignora replay e suspende em retorno e opt-out',()=>{
  const {db,repo,request}=fixture()
  try{
    const at=repo.create({stage:'em-negociacao',purpose:'commercial'})
    const path='/records/'+at.id+'/followup'
    const step={messageId:'m1',revision:1,step:'em-negociacao'}
    assert.throws(()=>request(path,step))
    recordConfirmedSalesContact(db,at.id,'m1',stamp(0))
    const receipt=request(path,step) as {due:string;automatic:boolean}
    assert.equal(receipt.automatic,false)
    assert.equal(receipt.due,stamp(2880))
    assert.deepEqual(request(path,step),receipt)
    assert.throws(()=>request(path,{...step,step:'morno'}))
    assert.ok((request(path,{revision:1,optOut:true}) as {paused:boolean}).paused)
  }finally{db.close()}
})

test('#487 migração repetível preserva recusa e classificação legadas sem inventar eventos',()=>{
  const {db,repo}=fixture()
  try{
    const record=repo.create({stage:'rejeitados',explicitRefusal:true,rejectionReason:'Relato livre de 2025',purpose:'unclassified'})
    const before=db.prepare('SELECT * FROM erp_sales_stage_events').all()
    // Simulate the generated column and audit contract shipped in #485.
    db.exec(`DROP TRIGGER erp_sales_stage_activity;
      ALTER TABLE atendimentos DROP COLUMN funnel_stage;
      ALTER TABLE atendimentos DROP COLUMN sales_extension;
      ALTER TABLE atendimentos ADD COLUMN funnel_stage TEXT GENERATED ALWAYS AS
        (CASE WHEN closed_at IS NOT NULL THEN 'rejeitados' ELSE stage END) VIRTUAL;
      CREATE TRIGGER erp_sales_stage_activity AFTER UPDATE OF stage ON atendimentos
        BEGIN SELECT NEW.funnel_stage; END;
      UPDATE erp_sales_stages SET label='Orçamento rejeitado' WHERE id='rejeitados';
      DELETE FROM erp_sales_stages WHERE id='ultimo-contato';
      DROP TABLE erp_sales_followup;
      DROP INDEX erp_sales_one_step;
      ALTER TABLE erp_sales_contacts DROP COLUMN cadence_step;`)
    migrate(db)
    migrate(db)
    assert.deepEqual(repo.get(record.id),record)
    assert.deepEqual(db.prepare('SELECT * FROM erp_sales_stage_events').all(),before)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db.prepare('SELECT count(*) n FROM erp_sales_stages').get()?.n,7)
    assert.equal(db.prepare("SELECT label FROM erp_sales_stages WHERE id='rejeitados'").get()?.label,'Finalizado')
  }finally{db.close()}
})

test('#487 resposta posterior retoma fila uma vez e não perde o agendamento por replay antigo',()=>{
  const {db,repo,request,card}=fixture()
  try{
    const {id}=repo.create({purpose:'commercial'})
    request('/records/'+id+'/data',{record:{revision:1,notes:'Contato futuro'},contextRevision:0,nextContactAt:stamp(600)},30)
    recordSalesReply(db,id,stamp(25))
    assert.equal(card(id,35),undefined)
    recordSalesReply(db,id,stamp(36))
    recordSalesReply(db,id,stamp(36))
    assert.equal(card(id,38).context.nextContactAt,null)
    assert.equal(card(id,38).context.revision,2)
  }finally{db.close()}
})

test('#487 finalização direta conta a oportunidade uma vez e não deduz perda de texto legado',()=>{
  const {db,repo,request}=fixture()
  try{
    const create=()=>repo.create({purpose:'commercial'})
    const close=(reason:string)=>{
      const at=create()
      request('/records/'+at.id+'/stage',{stage:'rejeitados',reason,revision:at.revision})
      return at.id
    }
    const legacy=create()
    repo.update(legacy.id,{revision:legacy.revision,stage:'rejeitados',rejectionReason:'Preço'})
    close('Registro de teste')
    close('Cobrança')
    const known=close('Preço\nDistância'),unknown=close('Motivo não informado')
    const metrics=()=> (handleSales({db,method:'GET',path:'/dashboard',query:new URLSearchParams(),body:undefined,now:Date.now}) as {metrics:SalesMetric[]}).metrics
    const records=(label:string)=>metrics().find(m=>m.label===label)!.records
    assert.deepEqual(new Set(records('Perdas comerciais')),new Set([known,unknown]))
    assert.deepEqual(records('Perdas sem causa categorizada'),[unknown])
    assert.equal(records('Conversão').length,2)
    request('/records/'+known+'/stage',{stage:'ultimo-contato',revision:repo.get(known).revision})
    assert.deepEqual(records('Perdas comerciais'),[unknown])
    assert.equal(repo.get(known).rejectionReason,'')
    // A previously recorded pair of decisions remains readable without assigning a role.
    const prior=create()
    repo.update(prior.id,{revision:1,stage:'ultimo-contato',rejectionReason:'Prazo de execução'})
    assert.deepEqual(records('Perdas comerciais'),[unknown])
    repo.update(prior.id,{revision:2,stage:'rejeitados',rejectionReason:'Prazo de execução'})
    assert.deepEqual(new Set(records('Perdas comerciais')),new Set([unknown,prior.id]))
  }finally{db.close()}
})

test('R3 resumo suspende a régua até o instante do retorno sem alterar a etapa',t=>{
  const {db,repo,request,card}=fixture()
  t.after(()=>db.close())
  const {id}=repo.create({stage:'morno',purpose:'commercial'})
  const path='/records/'+id
  request(path+'/data',{record:{revision:1},contextRevision:0,nextContactAt:stamp(120)})
  const summary=(minute:number)=>(request(path+'/summary',undefined,minute) as {followup:{paused:boolean}}).followup
  assert.equal(repo.get(id).revision,1)
  assert.equal(db.prepare("SELECT count(*) n FROM erp_experience_diary WHERE atendimento_id=? AND kind='event'").get(id)?.n,1)
  assert.equal(summary(119).paused,true)
  assert.equal(card(id,119),undefined)
  assert.equal(summary(120).paused,false)
  assert.equal(card(id,120).lane,'morno')
})

test('R3 conserva nota e conversa na conversão, com isolamento e replay imutável',async t=>{
  const {db,repo,request}=fixture()
  t.after(()=>db.close())
  const sales=commercialFixture(db),id=sales.at.id
  const other=repo.create({name:'Outra jornada sintética'})
  const diary=(atendimentoId:string)=>(handleExperiences({db,path:'/diario',method:'GET',query:new URLSearchParams({atendimentoId}),body:null,now:()=>start}) as
    {items:{id:string;kind:string;author:string;body:string;relatedId:string;occurredAt:string}[]}).items.filter(item=>item.kind!=='event')
  const path='/records/'+id+'/comment'
  const note={requestId:randomUUID(),kind:'note',comment:'Instrução vigente',author:'Teste'}
  const saved=request(path,note)
  assert.deepEqual(request(path,note,2),saved)
  assert.throws(()=>request(path,{...note,comment:'Alteração'}),{status:409})
  assert.throws(()=>request(path,{...note,kind:'event'}))
  request(path,{requestId:randomUUID(),comment:'Mensagem interna'},1)
  const original=diary(id)
  assert.deepEqual(original.map(item=>item.kind),['comment','note'])
  assert.equal(original[1]?.author,'Teste')
  assert.equal(original[1]?.relatedId,id)
  assert.equal(original[1]?.occurredAt,stamp(0))
  const budgets=new BudgetRepository(db)
  const input={scenarioId:sales.scenario.id,negotiation:{mode:'none'} as const}
  const version=await budgets.emit(id,{...input,previewToken:budgets.preview(id,input).token,idempotencyKey:randomUUID()})
  new ProductionRepository(db,()=>start).schedule(id,{budgetIds:[version.id],scheduledEntry:'2026-11-27',entryPurpose:'repair',
    deliveryDate:null,expectedAtendimentoRevision:repo.get(id).revision,expectedExperienceRevision:null})
  assert.deepEqual(diary(id),original)
  assert.deepEqual(diary(other.id),[])
  assert.equal(db.prepare('SELECT count(*) n FROM production_experiences WHERE atendimento_id=?').get(id)?.n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM erp_tasks WHERE atendimento_id=?').get(id)?.n,0)
})
