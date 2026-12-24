import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { workshopPhases, type DeliveryPlan } from '../../shared/erp.ts'
import type { TrackingCard } from '../../shared/sales.ts'
import { AtendimentoRepository } from '../atendimentos.ts'
import { openDatabase } from '../database.ts'
import { handleSales } from '../erp/sales.ts'
import { handleWorkshop, listWorkshopVehicles, migrateWorkshop } from '../erp/workshop.ts'
import { ServiceError } from '../errors.ts'
import { BudgetCancellationRepository } from '../budget-cancellations.ts'
import { ProductionRepository } from '../production.ts'
import { BudgetRepository } from './fixtures/budget-renderer.ts'
import { commercialFixture } from './fixtures/commercial.ts'
import {enterForProduction, identifyForProduction, scheduleInput } from './fixtures/production.ts'

const instant = Date.parse('2026-11-27T12:00:00Z')
type Db = ReturnType<typeof openDatabase>
type Yard = {vehicles:ReturnType<typeof listWorkshopVehicles>;today:string}
type Plan = {sourceId:string;revision:number;actualStart:string|null;energy:string;sourceChanged:boolean}
type Planning = {
  days:{day:string;holiday:boolean;weekend:boolean}[]
  sources:{id:string;stageId:string;energy:string|null;phase:string|null}[]
  plans:Plan[]
  capacity:{days:{day:string;capacity:string;planned:string;overloaded:boolean;percent:string|null}[]}[]
}
const code = (status:number) => (error:unknown) => error instanceof ServiceError && error.status === status
function context(db:Db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_workshop_events'").get()) migrateWorkshop(db)
  return <T = unknown>(path:string, body?:unknown, now=instant): T => {
    const [route, search] = path.split('?')
    return handleWorkshop({db,actor:'Supervisor QA',path:route!,method:body===undefined ? 'GET' : 'POST',
      query:new URLSearchParams(search),body,now:()=>now}) as T
  }
}
function schedule(db:Db, plate:string, inOperation=false, text='Modelo sintético', vehicleId:string|null=null) {
  const at = new AtendimentoRepository(db).create({plate,name:'Cliente sintético'})
  const id = randomUUID()
  db.prepare(`INSERT INTO production_experiences
    (id,atendimento_id,customer_json,vehicle_json,payer_json,scheduled_entry,created_at,updated_at,in_operation)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(id,at.id,'{"text":"Cliente sintético"}',
      JSON.stringify({text,plate,id:vehicleId}),'{"text":"Pagador sintético"}',
      '2026-11-20T10:00','2026-11-19T00:00:00Z','2026-11-19T00:00:00Z',Number(inOperation))
  return id
}

async function scheduledOrderFixture(db:Db) {
  const fixture=commercialFixture(db),production=new ProductionRepository(db,()=>instant)
  identifyForProduction(db,fixture.at.id)
  const budgets=new BudgetRepository(db),input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'} as const}
  const issued=await budgets.emit(fixture.at.id,{...input,previewToken:budgets.preview(fixture.at.id,input).token,idempotencyKey:randomUUID()})
  const experience=production.schedule(fixture.at.id,scheduleInput(db,fixture.at.id,[issued.id])).experience!
  return {experienceId:experience.id,authorize:()=>production.authorize(fixture.at.id,issued.id,{confirmed:true,operator:'Supervisor QA'})}
}

test('Pátio separa agendamento, presença, impedimento, saída e fechamento financeiro/comercial', async () => {
  const db = openDatabase(':memory:')
  try {
    const call = context(db), legacyId = schedule(db,'QA00001',true)
    const {experienceId,authorize}=await scheduledOrderFixture(db)
    const original = call<Yard>('/yard').vehicles.find(item => item.experienceId===legacyId)!
    assert.equal(original.present,false)
    assert.equal(original.requiresClassification,true)
    assert.equal(original.phase,'scheduled')
    const send = (action:string, revision:number, fields:Record<string,unknown>={}) =>
      call<Yard['vehicles'][number]>('/movement',{experienceId,action,revision,operator:'Equipe sintética',requestId:randomUUID(),...fields})
    assert.throws(() => send('departure',0),code(422))
    assert.throws(() => send('commercial-close',0),code(422))
    const requestId = randomUUID()
    const entered = send('entry',0,{requestId})
    assert.equal(entered.present,true)
    assert.equal(entered.phase,'entry-inspection')
    assert.deepEqual(send('entry',0,{requestId}),entered)
    assert.throws(() => send('entry',0,{requestId,note:'Outra entrada'}),code(409))
    assert.throws(() => send('phase',0,{phase:'disassembly'}),code(409))
    assert.throws(()=>handleWorkshop({db,now:()=>instant,query:new URLSearchParams(),method:'POST',path:'/movement',
      body:{experienceId,action:'block',revision:entered.revision,operator:'Supervisor',requestId:randomUUID()}}),code(403))
    const blocked = send('block',entered.revision)
    assert.equal(blocked.phase,entered.phase)
    assert.equal(blocked.blocked,true)
    const moved=send('phase',blocked.revision,{phase:'disassembly'})
    assert.equal(moved.blocked,true)
    assert.equal(moved.phase,'disassembly')
    const quality = send('quality',moved.revision,{note:'Qualidade registrada'})
    const unblocked = send('unblock',quality.revision)
    assert.equal(unblocked.phase,moved.phase)
    assert.equal(unblocked.blocked,false)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM work_orders').get()?.n,0)
    authorize()
    const authorizedRevision=call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)!.revision
    const finished = send('phase',authorizedRevision,{phase:'finished',note:'Demais etapas não se aplicam ao serviço'})
    assert.equal(finished.present,true)
    const departed = send('departure',finished.revision)
    assert.equal(departed.present,false)
    assert.equal(departed.commercialClosedAt,null)
    assert.equal(departed.phase,'departed')
    assert.equal(call<Yard>('/yard',undefined,instant + 86400000).vehicles.some(vehicle => vehicle.experienceId===experienceId),false)
    db.prepare('INSERT INTO erp_sales_context VALUES(?,?,?,?,?,1)').run(departed.atendimentoId,'Vendedor sintético',null,'','')
    const detail=call<{vehicle:Yard['vehicles'][number];identity:{number:string;commercialOwner:string};phases:{id:string;tone:string}[];events:{action:string}[]}>('/vehicle?experienceId='+experienceId,undefined,instant+86400000)
    assert.deepEqual(detail.vehicle,departed)
    assert.match(detail.identity.number,/^AT\d{6,}$/)
    assert.equal(detail.identity.commercialOwner,'Vendedor sintético')
    assert.equal(detail.phases.length,12)
    assert.equal(detail.events[0]?.action,'departure')
    assert.throws(()=>call('/vehicle?experienceId='+randomUUID()),code(404))
    assert.throws(()=>call('/vehicle'),code(404))
    assert.equal(db.prepare('SELECT in_operation FROM production_experiences WHERE id=?').get(experienceId)!.in_operation,0)
    assert.ok(send('commercial-close',departed.revision).commercialClosedAt)
    const history = call<{events:{action:string}[]}>('/history?experienceId='+experienceId).events
    assert.deepEqual(history.map(event=>event.action),['commercial-close','departure','phase','unblock','quality','phase','block','entry'])
    assert.equal(workshopPhases.length,12)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})

test('Planejamento usa escopo autorizado, conserva energia, histórico e datas realizadas', async () => {
  const db = openDatabase(':memory:')
  try {
    const call = context(db), fixture = commercialFixture(db), production = new ProductionRepository(db,()=>instant)
    identifyForProduction(db,fixture.at.id)
    const budgets = new BudgetRepository(db)
    const input = {scenarioId:fixture.scenario.id,negotiation:{mode:'none'} as const}
    const issued = await budgets.emit(fixture.at.id,{...input,previewToken:budgets.preview(fixture.at.id,input).token,idempotencyKey:randomUUID()})
    // A complement must contain a distinct service line, not a copy of the authorized scope.
    const originalLine=fixture.item.services[0]!
    const changed=fixture.commercial.updateDiagnosis(fixture.at.id,fixture.item.id,{revision:fixture.item.revision,services:[
      {id:originalLine.id,serviceId:originalLine.serviceId,dimensionId:originalLine.dimensionId,quantity:originalLine.quantity},
      {serviceId:originalLine.serviceId,dimensionId:originalLine.dimensionId,quantity:originalLine.quantity}
    ]})
    const scenario=fixture.scenarios.list(fixture.at.id)[0]!
    const added=changed.services.find(line=>line.id!==originalLine.id)!
    fixture.scenarios.update(fixture.at.id,scenario.id,{revision:scenario.revision,serviceFlags:{[originalLine.id]:false,[added.id]:true}})
    const complement = await budgets.emit(fixture.at.id,{...input,previewToken:budgets.preview(fixture.at.id,input).token,idempotencyKey:randomUUID()})
    production.schedule(fixture.at.id,scheduleInput(db,fixture.at.id,[issued.id,complement.id]))
    assert.equal(call<Planning>('/planning').sources.length,0)
    enterForProduction(db,fixture.at.id,()=>instant)
    production.authorize(fixture.at.id,issued.id,{confirmed:true,operator:'Supervisor QA'})
    production.authorize(fixture.at.id,complement.id,{confirmed:true,operator:'Supervisor QA'})
    const configured = call<Planning>('/planning')
    const [first,second] = configured.sources
    assert.equal(first?.energy,'15')
    assert.equal(first?.phase,null)
    const start = '2026-11-23', end = '2026-11-25'
    const plan = {sourceId:first!.id,resourceId:'resource',start,end,priority:100,revision:0}
    assert.throws(() => call('/planning/segment',plan),code(422))
    call('/planning/setup',{action:'mapping',stageId:first!.stageId,phase:'preparation'})
    call('/planning/setup',{action:'resource',id:'resource',name:'Equipe sintética',dailyEnergy:'4',exclusive:false})
    call('/planning/setup',{action:'holiday',day:'2026-11-24',name:'Feriado sintético'})
    assert.throws(() => call('/planning/segment',{...plan,end:'2026-11-24'}),code(422))
    assert.equal(call<Plan>('/planning/segment',plan).revision,1)
    assert.throws(() => call('/planning/segment',{...plan,sourceId:second!.id,predecessor:first!.id}),code(422))
    const dependent = {...plan,sourceId:second!.id,predecessor:first!.id,start:'2026-11-26',end:'2026-11-26'}
    assert.equal(call<Plan>('/planning/segment',dependent).revision,1)
    assert.throws(() => call('/planning/segment',{...plan,revision:1,end:dependent.start}),code(422))
    const schedule = call<Planning>('/planning?start=2026-11-23&days=7')
    assert.equal(schedule.days[1]?.holiday,true)
    assert.equal(schedule.days[5]?.weekend,true)
    const days = schedule.capacity[0]!.days
    assert.deepEqual(days.slice(0,3).map(day=>[day.planned,day.capacity,day.percent,day.overloaded]),
      [['7.5','4','188',true],['0','0',null,false],['7.5','4','188',true]])
    assert.equal(call<Plan>('/planning/segment',{action:'actual',sourceId:first!.id,revision:1,actualStart:start}).actualStart,start)
    assert.equal(call<Plan>('/planning/segment',{...plan,revision:2,priority:1}).actualStart,start)
    assert.throws(() => call('/planning/segment',plan),code(409))
    const history = call<{events:{action:string}[]}>('/planning/history?sourceId='+encodeURIComponent(first!.id))
    assert.deepEqual(history.events.map(event=>event.action),['plan','actual','plan'])
    call('/planning/setup',{action:'resource',id:'resource',name:'Equipe sintética',dailyEnergy:'4',exclusive:true})
    assert.throws(() => call('/planning/segment',{...dependent,predecessor:null,revision:1,start,end}),code(409))
    new BudgetCancellationRepository(db,()=>instant).cancel(fixture.at.id,complement.id,{reason:'Cancelamento do complemento sintético'})
    assert.equal(call<Planning>('/planning').sources.length,0)
    assert.throws(()=>call('/planning/segment',{action:'actual',sourceId:first!.id,revision:3,actualStart:start}),code(409))
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})

test('Correspondências e cores são compartilhadas entre Pátio, Planejamento e Acompanhamento', () => {
  const db = openDatabase(':memory:')
  try {
    const call = context(db), experienceId = schedule(db,'QA00001')
    type Phase = {id:string;commercial:string;tone:string}
    const settings = call<{phases:Phase[];revision:string}>('/phase-mapping')
    const correspondences = settings.phases.filter(item => item.id !== 'scheduled' && item.id !== 'departed')
      .map(item => ({phase:item.id,commercial:item.id === 'entry-inspection' ? 'Acabamento' : item.commercial}))
    assert.throws(() => call('/phase-mapping',{revision:settings.revision,correspondences:[
      ...correspondences.slice(1),{phase:'scheduled',commercial:'Acabamento'},
    ]}),code(422))
    call('/phase-mapping',{revision:settings.revision,correspondences})
    assert.throws(() => call('/phase-mapping',{revision:settings.revision,correspondences}),code(409))
    call('/movement',{experienceId,requestId:randomUUID(),revision:0,action:'entry',entryPurpose:'repair',operator:'QA'})
    for (const route of ['/yard','/planning']) {
      const phase = call<{phases:Phase[]}>(route).phases.find(item => item.id === 'entry-inspection')!
      assert.equal(phase.commercial,'Acabamento')
      assert.equal(phase.tone,'orange')
    }
    const tracking = handleSales({db,path:'/tracking',method:'GET',query:new URLSearchParams(),body:undefined,
      now:()=>instant}) as {cards:TrackingCard[]}
    assert.equal(tracking.cards[0]?.commercialPhase,'Acabamento')
    assert.equal(tracking.cards[0]?.tone,'orange')
    assert.equal(tracking.cards[0]?.vehicle.phase,'entry-inspection')
  } finally {db.close()}
})

test('Entrada comercial grava previsão opcional junto ao evento e entrega exige conclusão registrada',async()=>{
  const db=openDatabase(':memory:')
  try{
    const call=context(db),{experienceId,authorize}=await scheduledOrderFixture(db)
    const vehicle=call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)!
    const repo=new AtendimentoRepository(db)
    // Simulate an existing, consented Experience created before the purpose field.
    db.prepare('DELETE FROM erp_entry_purpose WHERE experience_id=?').run(experienceId)
    const action={action:'entry',entryPurpose:'repair',experienceId,revision:vehicle.revision,requestId:randomUUID(),
      operator:'Comercial sintético',deliveryDate:'2026-12-02',expectedDeliveryDate:null}
    assert.throws(()=>call('/movement',{...action,deliveryDate:'2026-11-26'}),code(422))
    assert.throws(()=>call('/movement',{...action,expectedDeliveryDate:'2026-12-03'}),code(409))
    assert.equal(call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)?.enteredAt,null)
    assert.equal(repo.get(vehicle.atendimentoId).deliveryDate??null,null)

    const entered=call<typeof vehicle>('/movement',action)
    assert.equal(entered.deliveryDate,'2026-12-02')
    assert.equal(entered.entryPurpose,'repair')
    assert.equal(repo.get(vehicle.atendimentoId).deliveryDate,'2026-12-02')
    assert.deepEqual(call('/movement',action),entered)
    assert.throws(()=>call('/movement',{...action,deliveryDate:'2026-12-03'}),code(409))
    assert.equal(db.prepare('SELECT count(*) AS n FROM atendimento_delivery_date_history WHERE atendimento_id=?').get(vehicle.atendimentoId)?.n,1)
    const departure={action:'departure',experienceId,revision:entered.revision,requestId:randomUUID(),operator:'Comercial sintético'}
    assert.throws(()=>call('/movement',departure),code(422))
    authorize()
    const authorizedRevision=call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)!.revision
    const finished=call<typeof vehicle>('/movement',{action:'phase',phase:'finished',experienceId,revision:authorizedRevision,
      requestId:randomUUID(),operator:'Supervisão sintética',note:'Serviço concluído após a conferência técnica.'})
    assert.equal(finished.present,true)
    assert.equal(finished.departedAt,null)
    const delivered=call<typeof vehicle>('/movement',{...departure,revision:finished.revision})
    assert.ok(delivered.departedAt)
    assert.equal(delivered.present,false)
    assert.equal(delivered.commercialClosedAt,null)
  }finally{db.close()}
})

test('Acompanhamento facultativo permite observar, voltar e reconfirmar fase sem inventar conclusão',async()=>{
  const db=openDatabase(':memory:')
  try {
    const call=context(db),{experienceId,authorize}=await scheduledOrderFixture(db)
    const send=(action:string,revision:number,fields:Record<string,unknown>={},now=instant)=>
      call<Yard['vehicles'][number]>('/movement',{experienceId,action,revision,operator:'Equipe QA',requestId:randomUUID(),...fields},now)
    const entry=send('entry',0)
    const waiting=send('awaiting-start',entry.revision)
    assert.equal(waiting.awaitingStart,true)
    assert.ok(waiting.observedAt)
    const before=countEvents()
    function countEvents(){return db.prepare('SELECT COUNT(*) n FROM erp_workshop_events').get()!.n}
    assert.throws(()=>send('observe',waiting.revision,{phase:'scheduled'}),code(422))
    assert.throws(()=>send('phase',waiting.revision,{phase:'departed'}),code(422))
    assert.equal(countEvents(),before)
    assert.equal(call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)!.revision,waiting.revision)
    authorize()
    const authorizedRevision=call<Yard>('/yard').vehicles.find(item=>item.experienceId===experienceId)!.revision
    const requestId=randomUUID()
    const prep=send('observe',authorizedRevision,{phase:'preparation',requestId})
    assert.equal(prep.phase,'preparation')
    assert.equal(prep.awaitingStart,false)
    assert.deepEqual(send('observe',authorizedRevision,{phase:'preparation',requestId}),prep)
    const repeated=send('observe',prep.revision,{phase:'preparation'},instant+86400000)
    assert.notEqual(repeated.observedAt,prep.observedAt)
    const back=send('observe',repeated.revision,{phase:'disassembly'},instant+86400000)
    assert.equal(back.phase,'disassembly')
    assert.throws(()=>send('observe',back.revision,{phase:'finished'}),code(422))
    assert.throws(()=>send('departure',back.revision),code(422))
    const finished=send('phase',back.revision,{phase:'finished',note:'Conclusão técnica confirmada'},instant+86400000)
    const delivered=send('departure',finished.revision,{},instant+86400000)
    const closed=send('commercial-close',delivered.revision,{},instant+86400000)
    assert.ok(closed.commercialClosedAt)
    assert.equal(call<{planning:{closure:{status:string}}}>('/vehicle?experienceId='+experienceId).planning.closure.status,'unplanned-with-observations')
    assert.equal(call<{events:{action:string}[]}>('/history?experienceId='+experienceId).events.filter(item=>item.action==='observe').length,3)
  } finally {db.close()}
})

test('Previsão por energia mantém plano registrado, replaneja trabalho restante e classifica acompanhamento',async()=>{
  const db=openDatabase(':memory:')
  try{
    const call=context(db),fixture=commercialFixture(db),production=new ProductionRepository(db,()=>instant)
    identifyForProduction(db,fixture.at.id)
    const configured=fixture.pricing.get()
    const dim=configured.config.services[0]!.dimensions[0]!
    const first=dim.stages[0]!
    dim.stages.push({...first,id:'step-paint',name:'Pintura sintética',presentation:{stageId:null,stageDimensionId:null,clusterId:null,cluster:'Pintura e acabamento',order:null}})
    fixture.pricing.save({revision:configured.revision,config:configured.config})
    const budgets=new BudgetRepository(db),input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'} as const}
    const issued=await budgets.emit(fixture.at.id,{...input,previewToken:budgets.preview(fixture.at.id,input).token,idempotencyKey:randomUUID()})
    production.schedule(fixture.at.id,scheduleInput(db,fixture.at.id,[issued.id]))
    const experienceId=call<Yard>('/yard').vehicles.find(item=>item.atendimentoId===fixture.at.id)!.experienceId
    const monday=Date.parse('2026-11-30T12:00:00Z'),wednesday=monday+2*86400000,thursday=monday+3*86400000
    const send=(action:string,revision:number,now:number,fields:Record<string,unknown>={})=>
      call<Yard['vehicles'][number]>('/movement',{experienceId,action,revision,operator:'Equipe QA',requestId:randomUUID(),...fields},now)
    const detail=(now:number)=>call<{plan:DeliveryPlan;planning:{original:{plan:DeliveryPlan};revisions:unknown[];closure:{status:string}|null};vehicle:Yard['vehicles'][number]}>('/vehicle?experienceId='+experienceId,undefined,now)
    send('entry',0,monday,{deliveryDate:'2026-12-04',expectedDeliveryDate:null})
    new ProductionRepository(db,()=>monday).authorize(fixture.at.id,issued.id,{confirmed:true,operator:'Supervisor QA'})
    const initial=detail(monday)
    assert.deepEqual(initial.plan.phases.map(item=>[item.phase,item.due]),[['preparation','2026-12-02'],['paint','2026-12-04']])
    assert.equal(initial.plan.totalPoints,'30')
    assert.deepEqual(initial.planning.original.plan.phases,initial.plan.phases)
    const replan=(now:number)=>{
      const {vehicle}=detail(now)
      call('/stage-plan',{mode:'proportional',experienceId,revision:vehicle.revision,expectedDeliveryDate:vehicle.deliveryDate},now)
      return detail(now)
    }
    send('awaiting-start',initial.vehicle.revision,wednesday)
    assert.deepEqual(detail(wednesday).plan.phases,initial.plan.phases)
    const waiting=replan(wednesday)
    assert.deepEqual(waiting.plan.phases.map(item=>item.due),['2026-12-03','2026-12-04'])
    send('observe',waiting.vehicle.revision,wednesday,{phase:'paint'})
    const paint=replan(wednesday).vehicle
    assert.equal(detail(wednesday).plan.totalPoints,'15')
    assert.deepEqual(detail(wednesday).plan.phases.map(item=>item.phase),['paint'])
    send('observe',paint.revision,thursday,{phase:'preparation'})
    const replanned=replan(thursday)
    assert.equal(replanned.vehicle.phase,'preparation')
    assert.equal(replanned.plan.totalPoints,'30')
    assert.deepEqual(replanned.planning.original.plan.phases,initial.plan.phases)
    assert.ok(replanned.planning.revisions.length>=3)
    const finished=send('phase',replanned.vehicle.revision,thursday,{phase:'finished',note:'Conclusão técnica confirmada'})
    const departed=send('departure',finished.revision,thursday)
    send('commercial-close',departed.revision,thursday)
    assert.equal(detail(thursday).planning.closure?.status,'complete')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Gestão à Vista: projeção mínima de leitura, conserva veículos presentes e não grava eventos',()=>{
  const db=openDatabase(':memory:')
  try{
    const call=context(db),experienceId=schedule(db,'QA00009')
    const entered=call<Yard['vehicles'][number]>('/movement',{experienceId,action:'entry',entryPurpose:'repair',revision:0,operator:'Equipe sintética',requestId:randomUUID()})
    const before=db.prepare('SELECT COUNT(*) AS n FROM erp_workshop_events').get()?.n
    const result=call<import('../../shared/visual-management.ts').VisualBoard>('/visual-management')
    const row=result.vehicles.find(v=>v.id===experienceId)!
    assert.ok(entered.present);assert.equal(row.plate,'QA00009');assert.equal(result.days.length,7)
    assert.equal(row.cells[1]?.activities.some(item=>item.phase==='entry-inspection'&&item.observed),true)
    assert.equal(row.deadline,'unknown')
    assert.equal(JSON.stringify(result).includes('Cliente sintético'),false)
    assert.equal(JSON.stringify(result).includes('Pagador sintético'),false)
    assert.equal(JSON.stringify(result).includes('Equipe sintética'),false)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM erp_workshop_events').get()?.n,before)
    assert.throws(()=>call('/visual-management',{}),code(404))
  }finally{db.close()}
})

test('Devolução sem execução exige decisão resolvida, preserva presença e não inventa OS ou conclusão',async()=>{
  const db=openDatabase(':memory:')
  try{
    const call=context(db),f=commercialFixture(db),prod=new ProductionRepository(db,()=>instant)
    identifyForProduction(db,f.at.id)
    const budgets=new BudgetRepository(db),input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const budget=await budgets.emit(f.at.id,{...input,previewToken:budgets.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
    const xp=prod.schedule(f.at.id,scheduleInput(db,f.at.id,[budget.id])).experience!
    const move=(action:string,revision:number,note?:string)=>call<Yard['vehicles'][number]>('/movement',{experienceId:xp.id,action,revision,note,operator:'QA',requestId:randomUUID()})
    const entry=move('entry',0)
    assert.throws(()=>move('return-without-work',entry.revision,'Sem execução confirmada'),code(409))
    prod.reject(f.at.id,budget.id,'technical',{operator:'Supervisor QA',reason:'Escopo reprovado na vistoria'})
    const reviewed=call<Yard>('/yard').vehicles.find(v=>v.experienceId===xp.id)!
    assert.equal(reviewed.returnWithoutWorkEligible,true)
    assert.throws(()=>move('departure',reviewed.revision),code(422))
    assert.throws(()=>move('return-without-work',reviewed.revision),code(409))
    const returned=move('return-without-work',reviewed.revision,'Devolvido sem serviço executado')
    assert.equal(returned.present,false)
    assert.equal(returned.returnedWithoutWork,true)
    assert.equal(returned.commercialClosedAt,null)
    assert.equal(db.prepare('SELECT count(*) n FROM work_orders').get()!.n,0)
    assert.equal(db.prepare("SELECT count(*) n FROM erp_workshop_events WHERE phase='finished'").get()!.n,0)
    assert.equal(prod.get(f.at.id).budgets[0]!.state,'rejected')
    assert.ok(move('commercial-close',returned.revision).commercialClosedAt)
  }finally{db.close()}
})

test('Saída física com OS e impedimento preserva a produção e permite nova entrada', async () => {
  const db=openDatabase(':memory:')
  try {
    const call=context(db)
    const {experienceId,authorize}=await scheduledOrderFixture(db)
    const move=(action:string,revision:number,extra:Record<string,unknown>={})=>
      handleWorkshop({db,method:'POST',path:'/movement',query:new URLSearchParams(),now:()=>instant,
        actor:'Sessão Web sintética',body:{experienceId,action,revision,operator:'Nome enviado no corpo',
          requestId:randomUUID(),...extra}}) as Yard['vehicles'][number]
    move('entry',0)
    const order=authorize()
    const current=()=>listWorkshopVehicles(db,instant).find(v=>v.experienceId===experienceId)!
    const blocked=move('block',current().revision,{note:'Serviço pendente'})
    const before=db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id)
    assert.throws(()=>move('departure',blocked.revision),code(422))

    const requestId=randomUUID(), fields={requestId,departedOn:'2026-11-26',reason:'Retirada temporária',note:'Retorno combinado'}
    const exited=move('yard-exit',blocked.revision,fields)
    assert.equal(exited.present,false)
    assert.equal(exited.phase,'entry-inspection')
    assert.equal(exited.blocked,true)
    assert.equal(exited.departedAt,fields.departedOn)
    assert.equal(exited.yardExitRecordedAt,new Date(instant).toISOString())
    assert.equal(exited.commercialClosedAt,null)
    assert.equal(call<Yard>('/yard').vehicles.some(v=>v.experienceId===experienceId),false)
    assert.deepEqual(move('yard-exit',blocked.revision,fields),exited)
    assert.throws(()=>move('yard-exit',blocked.revision,{...fields,reason:'Conteúdo diferente'}),code(409))
    assert.throws(()=>move('yard-exit',blocked.revision,{departedOn:null}),code(409))
    assert.throws(()=>move('yard-exit',exited.revision,{departedOn:null}),code(409))
    assert.throws(()=>move('commercial-close',exited.revision),code(422))
    assert.throws(()=>move('confirm-yard-delivery',exited.revision),code(422))
    const history=()=>call<{events:Record<string,unknown>[]}>('/history?experienceId='+experienceId).events
    assert.deepEqual(history().filter(e=>e.action==='yard-exit').map(e=>({...e})),[{id:requestId,happenedAt:exited.yardExitRecordedAt,
      action:'yard-exit',note:fields.note,operator:'Sessão Web sintética',phase:'entry-inspection',
      departedOn:fields.departedOn,reason:fields.reason}])

    const reentered=move('reentry',exited.revision)
    assert.equal(reentered.present,true)
    assert.equal(reentered.blocked,true)
    assert.equal(reentered.departedAt,null)
    assert.equal(reentered.yardExitRecordedAt,undefined)
    assert.equal(db.prepare('SELECT in_operation FROM production_experiences WHERE id=?').get(experienceId)?.in_operation,1)
    assert.equal(history()[0]?.action,'reentry')
    assert.equal(history().filter(e=>e.action==='yard-exit').length,1)
    assert.deepEqual(db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id),before)
  } finally {db.close()}
})

test('Entrega após saída física é explícita e permite fechamento separado mesmo sem data conhecida', async () => {
  for (const {departedOn,cancelOrder} of [{departedOn:null},{departedOn:'2026-11-27'},{departedOn:null,cancelOrder:true}]) {
    const db=openDatabase(':memory:')
    try {
      const call=context(db), {experienceId,authorize}=await scheduledOrderFixture(db)
      const move=(action:string,revision:number,extra:Record<string,unknown>={})=>
        handleWorkshop({db,method:'POST',path:'/movement',query:new URLSearchParams(),now:()=>instant,
          actor:'Sessão QA',body:{experienceId,action,revision,operator:'Comercial QA',requestId:randomUUID(),...extra}}) as Yard['vehicles'][number]
      move('entry',0)
      const order=authorize()
      const current=listWorkshopVehicles(db,instant).find(v=>v.experienceId===experienceId)!
      const finished=move('phase',current.revision,{phase:'finished',note:'Conferência de conclusão'})
      const delivered=()=> (handleSales({db,method:'GET',path:'/dashboard',query:new URLSearchParams(),
        body:undefined,now:()=>instant}) as {metrics:{label:string;records:string[]}[]})
        .metrics.find(metric=>metric.label==='Veículos entregues')!.records
      const exited=move('yard-exit',finished.revision,{departedOn})
      assert.deepEqual(delivered(),[])
      assert.equal(exited.yardDeliveryEligible,true)
      assert.equal(exited.yardDeliveryConfirmed,undefined)
      assert.throws(()=>move('departure',exited.revision),code(422))
      assert.throws(()=>move('commercial-close',exited.revision),code(422))
      if(cancelOrder){
        new BudgetCancellationRepository(db,()=>instant).cancel(current.atendimentoId,order.budgetVersionId,{reason:'Cancelamento sintético'})
        const afterCancellation=listWorkshopVehicles(db,instant).find(v=>v.experienceId===experienceId)!
        assert.equal(afterCancellation.yardDeliveryEligible,undefined)
        assert.equal(afterCancellation.deliveryRequiresReview,true)
        assert.throws(()=>move('confirm-yard-delivery',afterCancellation.revision),code(409))
        continue
      }
      const confirmation={requestId:randomUUID()}
      const confirmed=move('confirm-yard-delivery',exited.revision,confirmation)
      assert.equal(confirmed.present,false)
      assert.equal(confirmed.yardDeliveryConfirmed,true)
      assert.equal(confirmed.departedAt,departedOn)
      assert.equal(confirmed.yardExitRecordedAt,exited.yardExitRecordedAt)
      assert.equal(confirmed.commercialClosedAt,null)
      assert.deepEqual(delivered(),departedOn?[current.atendimentoId]:[])
      assert.deepEqual(move('confirm-yard-delivery',exited.revision,confirmation),confirmed)
      assert.throws(()=>move('reentry',confirmed.revision),code(409))
      assert.throws(()=>move('confirm-yard-delivery',confirmed.revision),code(409))
      const closed=move('commercial-close',confirmed.revision)
      assert.equal(closed.yardDeliveryConfirmed,true)
      assert.equal(closed.departedAt,departedOn)
      assert.ok(closed.commercialClosedAt)
      const history=call<{events:{action:string}[]}>('/history?experienceId='+experienceId)
      assert.deepEqual(history.events.map(e=>e.action),['commercial-close','confirm-yard-delivery','yard-exit','phase','entry'])
      assert.equal(db.prepare('SELECT in_operation FROM production_experiences WHERE id=?').get(experienceId)?.in_operation,0)
      assert.equal(db.prepare('SELECT count(*) AS n FROM work_orders WHERE id=?').get(order.id)?.n,1)
    } finally {db.close()}
  }
})

test('Sem orçamento, a Oficina pode saltar, voltar e concluir sem criar OS',()=>{
  const db=openDatabase(':memory:')
  try {
    const call=context(db),experienceId=schedule(db,'QA12345')
    const move=(action:string,revision:number,phase?:string,requestId=randomUUID())=>
      call<Yard['vehicles'][number]>('/movement',{experienceId,action,revision,phase,requestId,
        operator:'Supervisor QA',...(action==='entry'?{entryPurpose:'repair'}:{})})
    assert.throws(()=>move('phase',0,'paint'),code(422))
    const entered=move('entry',0)
    const id=randomUUID()
    const paint=move('observe',entered.revision,'paint',id)
    assert.equal(paint.phase,'paint')
    assert.deepEqual(move('observe',entered.revision,'paint',id),paint)
    assert.throws(()=>move('phase',entered.revision,'preparation'),code(409))
    const back=move('phase',paint.revision,'disassembly')
    assert.equal(back.phase,'disassembly')
    const finished=move('phase',back.revision,'finished')
    assert.equal(finished.present,true)
    assert.deepEqual(db.prepare('SELECT phase FROM erp_workshop_events ORDER BY sequence').all().map(e=>e.phase),
      ['entry-inspection','paint','disassembly','finished'])
    assert.equal(db.prepare('SELECT count(*) n FROM work_orders').get()!.n,0)
  } finally { db.close() }
})

test('Entrada sem placa exige identificação e evita presença duplicada pelo cadastro',()=>{
  const db=openDatabase(':memory:')
  try {
    const call=context(db)
    const enter=(experienceId:string)=>call<Yard['vehicles'][number]>('/movement',{
      experienceId,revision:0,requestId:randomUUID(),action:'entry',operator:'QA',entryPurpose:'evaluation'})
    const create=(text:string,id:string|null)=>schedule(db,'',false,text,id)
    assert.throws(()=>enter(create('  ',null)),code(422))
    db.prepare("INSERT INTO customer_records(id,kind,data) VALUES('asset-a','vehicle','{}')").run()
    const first=enter(create('Bem A','asset-a'))
    assert.ok(first.present)
    assert.equal(first.requiresClassification,false)
    assert.throws(()=>enter(create('Outro nome','asset-a')),code(409))
    assert.ok(enter(create('Bem B',null)).present)
  } finally { db.close() }
})

test('Programação manual sem OS mantém horário, exige revisão e separa conclusão de salto e retorno',()=>{
  const db=openDatabase(':memory:')
  try{
    const call=context(db),experienceId=schedule(db,'QA12346')
    const detail=()=>call<{vehicle:Yard['vehicles'][number];plan:DeliveryPlan;events:{phase:string;completedPhase?:string}[]}>('/vehicle?experienceId='+experienceId)
    const scheduleBody={experienceId,mode:'manual',revision:0,expectedDeliveryDate:null,deadlines:{paint:'2026-11-30T14:25'}}
    assert.throws(()=>call('/stage-plan',{...scheduleBody,deadlines:{paint:'2026-11-30T24:00'}}),code(422))
    call('/stage-plan',scheduleBody)
    assert.throws(()=>call('/stage-plan',scheduleBody),code(409))
    const move=(action:string,phase?:string)=>call<Yard['vehicles'][number]>('/movement',{
      action,phase,experienceId,revision:detail().vehicle.revision,requestId:randomUUID(),operator:'Supervisor QA'})
    assert.equal(move('entry').entryPurpose,null)
    move('observe','paint')
    move('observe','preparation')
    move('phase','exit-inspection')
    move('phase','finished')
    move('observe','bodywork')
    const {events,plan,vehicle}=detail()
    assert.equal(vehicle.phase,'bodywork')
    assert.deepEqual(events.flatMap(event=>event.completedPhase??[]),['exit-inspection','preparation','entry-inspection'])
    assert.deepEqual(plan.phases,[{phase:'paint',due:'2026-11-30',time:'14:25',points:null}])
    call('/delivery-date',{experienceId,expectedDate:null,deliveryDate:'2026-12-10'})
    assert.deepEqual(detail().plan.phases,plan.phases)
    assert.equal(db.prepare("SELECT count(*) n FROM erp_workshop_events WHERE action='plan-snapshot'").get()?.n,1)
  } finally {db.close()}
})
