import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import type {VehiclePaint} from '../../shared/vehicle-paint.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'
import {ComponentRepository} from '../components.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {WorkOrderRepository} from '../work-orders.ts'
import {handleWorkshop,listWorkshopVehicles} from '../erp/workshop.ts'
import {listAcquisition,handleAcquisition} from '../erp/acquisition.ts'
import {currentOrder} from '../erp/current-order.ts'
import {BudgetCancellationRepository} from '../budget-cancellations.ts'
import {ServiceError} from '../errors.ts'
import {renderOrderV1} from '../os-template.ts'
import type {DeliveryPlan,WorkshopVehicle} from '../../shared/erp.ts'

const errorCode=(code:string)=>(e:unknown)=>e instanceof ServiceError&&e.code===code

test('Inspeção física, três decisões, tarefa de Vendas, prazo por pontos e OS consolidada sem perda de recebimento',async()=>{
  const db=openDatabase(':memory:')
  let today=Date.parse('2026-11-23T12:00:00Z') // Monday, Brazil
  const now=()=>today
  try{
    const f=commercialFixture(db)
    identifyForProduction(db,f.at.id)
    // 30 points in bodywork and 15 in preparation at quantity 3.
    f.config.services[0]!.dimensions[0]!.stages=[{
      id:'body',name:'Correção de teste',dimension:'Técnica',
      presentation:{stageId:null,stageDimensionId:null,clusterId:null,cluster:'Preparação técnica',order:null},baseEnergy:'4',dimensionEnergy:'6'
    },f.config.services[0]!.dimensions[0]!.stages[0]!]
    f.pricing.save({revision:2,config:f.config})
    const cr=new ComponentRepository(db)
    cr.save(f.at.id,{pieceId:f.item.id,name:'Farol QA',quantity:'1',manualPrice:'20',notes:''})
    const budgets=new BudgetRepository(db),prod=new ProductionRepository(db,now)
    const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const emit=()=>budgets.emit(f.at.id,{...input,previewToken:budgets.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
    const first=await emit(),rejected=await emit()
    const exp=prod.schedule(f.at.id,scheduleInput(db,f.at.id,[first.id,rejected.id])).experience!
    db.prepare('INSERT INTO erp_sales_context VALUES(?,?,?,?,?,1)').run(f.at.id,'Vendedor QA',null,'','')
    const call=<T=unknown>(path:string,body?:unknown):T=>{
      const [route,search]=path.split('?')
      return handleWorkshop({db,path:route!,query:new URLSearchParams(search),method:body===undefined?'GET':'POST',body,now}) as T
    }
    const approval={confirmed:true,operator:'Supervisor QA',reason:'Solicitar suporte adicional'}
    assert.throws(()=>prod.authorize(f.at.id,first.id,approval),errorCode('INSPECTION_ENTRY_REQUIRED'))
    const entry=call<WorkshopVehicle & {revision:number}>('/movement',{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'})
    assert.equal(entry.phase,'entry-inspection')
    const reject={reason:'Escopo não corresponde ao veículo',operator:'Supervisor QA'}
    prod.reject(f.at.id,rejected.id,'technical',reject)
    prod.reject(f.at.id,rejected.id,'technical',reject)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM work_orders').get()!.n,0)
    const order=prod.authorize(f.at.id,first.id,approval)
    assert.equal(order.operationalStatus,'current')
    assert.throws(()=>call('/movement',{experienceId:exp.id,revision:entry.revision,requestId:randomUUID(),
      action:'departure',operator:'Comercial QA'}),errorCode('WORKSHOP_VALIDATION'))
    assert.deepEqual(order.scope.sourceBudgetIds,[first.id])
    assert.equal(prod.authorize(f.at.id,first.id,approval).id,order.id)
    assert.throws(()=>prod.authorize(f.at.id,first.id,{confirmed:true,operator:'Outro'}),errorCode('INSPECTION_ALREADY_DECIDED'))
    const tasks=db.prepare('SELECT owner,sector,title,description FROM erp_tasks WHERE atendimento_id=?').all(f.at.id)
    assert.equal(tasks.length,2)
    assert.ok(tasks.every(row=>row.owner==='Vendedor QA'&&row.sector==='Vendas'&&String(row.title).includes('QA-000')))
    assert.ok(tasks.some(row=>String(row.description).includes('Aprovado com ressalvas')))
    assert.ok(tasks.some(row=>String(row.description).includes('Reprovado na inspeção')))
    call('/planning/setup',{action:'mapping',stageId:'body',phase:'bodywork'})
    call('/delivery-date',{experienceId:exp.id,deliveryDate:'2026-11-27',expectedDate:null})
    const detail=()=>call<{vehicle:WorkshopVehicle & {revision:number};plan:DeliveryPlan;identity:{supervisor:string}}>('/vehicle?experienceId='+exp.id)
    assert.equal(detail().identity.supervisor,'Supervisor QA')
    assert.equal(detail().plan.totalPoints,'45')
    assert.deepEqual(detail().plan.phases,[{phase:'bodywork',points:'30',due:'2026-11-26'},{phase:'preparation',points:'15',due:'2026-11-27'}])
    assert.equal(detail().vehicle.phase,'entry-inspection')
    assert.equal(detail().vehicle.phaseProjected,undefined)
    assert.equal(detail().plan.phase,'bodywork')
    today=Date.parse('2026-11-27T12:00:00Z')
    assert.equal(detail().vehicle.phase,'entry-inspection')
    assert.equal(detail().plan.phase,'preparation')
    assert.equal(db.prepare("SELECT COUNT(*) n FROM erp_workshop_events WHERE action NOT IN ('plan-snapshot','planning-close')").get()!.n,1)
    assert.equal(db.prepare("SELECT COUNT(*) n FROM erp_workshop_events WHERE action='plan-snapshot'").get()!.n,1)
    call('/delivery-date',{experienceId:exp.id,deliveryDate:'2026-12-01',expectedDate:'2026-11-27'})
    assert.equal(detail().plan.phases.at(-1)!.due,'2026-11-27')
    assert.equal(detail().plan.phases[0]!.due,'2026-11-26')
    assert.throws(()=>call('/delivery-date',{experienceId:exp.id,deliveryDate:'2026-12-02',expectedDate:null}),errorCode('WORKSHOP_VALIDATION'))
    assert.throws(()=>new WorkOrderRepository(db,now).reissue(f.at.id,first.id,{authorized:true,deliveryChoice:'with',expectedRevision:1}),errorCode('OS_NEW_BUDGET_REQUIRED'))

    const component=listAcquisition(db,exp.id).find(item=>item.budgetVersionId===first.id)!
    handleAcquisition({db,path:'/update',method:'POST',query:new URLSearchParams(),body:{experienceId:exp.id,budgetVersionId:first.id,lineId:component.lineId,revision:0,action:'receive',operator:'QA',origin:'Seguradora'},now})
    // A separate consented OR adds a new scope. Existing event identity is unchanged.
    cr.save(f.at.id,{pieceId:f.item.id,name:'Suporte QA',quantity:'1',manualPrice:'5',notes:''})
    const duplicated=await emit()
    prod.schedule(f.at.id,scheduleInput(db,f.at.id,[duplicated.id]))
    assert.throws(()=>prod.authorize(f.at.id,duplicated.id,{confirmed:true,operator:'Supervisor QA'}),errorCode('OS_SCOPE_OVERLAP'))
    new BudgetCancellationRepository(db,now).cancel(f.at.id,duplicated.id,{reason:'Orçamento inclui escopo anterior'})
    const scenario=f.scenarios.list(f.at.id)[0]!
    f.scenarios.update(f.at.id,scenario.id,{revision:scenario.revision,serviceFlags:Object.fromEntries(Object.keys(scenario.serviceFlags).map(id=>[id,false])),componentFlags:{[component.lineId]:false},deadline:{mode:'manual',manualDays:1}})
    const extra=await emit()
    const finance=new FinanceRepository(db)
    const billable=finance.experience(f.at.id).totalCents
    assert.ok(billable>0)
    const internal=prod.confirmCommercialConsent(f.at.id,extra.id,{confirmed:true,internal:true})
    assert.equal(internal.budgets.find(b=>b.id===extra.id)?.history.at(-1)?.reason,'Concordância interna FUNIX')
    assert.throws(()=>prod.confirmCommercialConsent(f.at.id,extra.id,{confirmed:true}),errorCode('CONSENT_CONFLICT'))
    const newOrder=prod.authorize(f.at.id,extra.id,{confirmed:true,operator:'Supervisor QA'})
    assert.equal(finance.experience(f.at.id).totalCents,billable)
    assert.equal(newOrder.number,order.number)
    assert.equal(newOrder.scope.orderIdentity?.id,order.id)
    assert.equal(newOrder.revision,2)
    assert.equal(order.revision,1)
    assert.equal(new WorkOrderRepository(db).get(f.at.id,extra.id,2).id,newOrder.id)
    assert.throws(()=>new WorkOrderRepository(db).get(f.at.id,extra.id,1),errorCode('OS_REVISION_NOT_FOUND'))
    assert.equal(prod.authorize(f.at.id,extra.id,{confirmed:true,operator:'Supervisor QA'}).id,newOrder.id)
    assert.deepEqual(new WorkOrderRepository(db).get(f.at.id,first.id).scope,order.scope)
    assert.match(renderOrderV1(newOrder).headerTemplate,/R02/)
    assert.deepEqual(newOrder.scope.sourceBudgetIds,[first.id,extra.id])
    assert.equal(currentOrder(db,exp.id).order?.id,newOrder.id)
    assert.equal(new WorkOrderRepository(db).get(f.at.id,first.id).operationalStatus,'superseded')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM work_orders').get()!.n,2)
    assert.equal(new Set(newOrder.scope.lines.map(line=>line.id)).size,newOrder.scope.lines.length)
    const acquired=listAcquisition(db,exp.id).filter(item=>!item.cancelled)
    const received=acquired.find(item=>item.budgetVersionId===first.id&&item.lineId===component.lineId)!
    assert.equal(received.status,'received');assert.equal(received.custody,'stored')
    assert.equal(acquired.length,2)
    assert.ok(acquired.every(item=>item.orderNumber===newOrder.number))
    for(const item of acquired)assert.ok(renderOrderV1(newOrder).content.includes('>'+item.code+'</div>'))
    const request={experienceId:exp.id,operator:'Supervisor QA',description:'Revisar presilhas de acabamento',requestId:randomUUID()}
    assert.deepEqual(call('/request-commercial',request),call('/request-commercial',request))
    assert.equal(db.prepare('SELECT COUNT(*) n FROM erp_tasks').get()!.n,3)
    // Cancellation cannot leave an obsolete combined OS executable, nor revive an earlier OS.
    new BudgetCancellationRepository(db,now).cancel(f.at.id,extra.id,{reason:'Cancelamento de teste'})
    assert.equal(currentOrder(db,exp.id).order,null)
    assert.equal(detail().plan.reason,'consolidation')
    const revision=detail().vehicle.revision
    call('/movement',{experienceId:exp.id,revision,requestId:randomUUID(),action:'observe',phase:'paint',operator:'Supervisor QA'})
    assert.equal(detail().vehicle.phase,'paint')
    assert.equal(currentOrder(db,exp.id).order,null)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Registro persistente de vistoria exige entrada e revisão atual, sem reescrever documentos',async()=>{
 const db=openDatabase(':memory:')
 const now=()=>Date.parse('2026-11-23T12:00:00Z')
 try{
  const f=commercialFixture(db),at=f.at.id
  identifyForProduction(db,at)
  const budgets=new BudgetRepository(db),prod=new ProductionRepository(db,now)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const budget=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  const exp=prod.schedule(at,scheduleInput(db,at,[budget.id])).experience!
  const call=(body?:unknown)=>handleWorkshop({db,path:'/entry-inspection',query:new URLSearchParams({experienceId:exp.id}),method:body===undefined?'GET':'POST',body,now}) as import('../../shared/entry-inspection.ts').EntryInspection
  const start={experienceId:exp.id,revision:0,action:'start',operator:'Supervisor QA',notes:'Entrada conferida'}
  assert.equal(call().status,'not-started')
  assert.throws(()=>call(start),errorCode('WORKSHOP_VALIDATION'))
  handleWorkshop({db,path:'/movement',query:new URLSearchParams(),method:'POST',body:{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'},now})
  assert.equal(call(start).status,'in-progress')
  assert.throws(()=>call(start),errorCode('WORKSHOP_VALIDATION'))
  const complete={...start,revision:1,action:'complete',notes:'Escopo conferido'}
  const result=call(complete)
  assert.equal(result.status,'completed')
  assert.deepEqual(result.history[1]!.budgetDecisions,[])
  assert.equal(result.pendingBudgetCount,1)
  assert.deepEqual(call(),result)
  assert.throws(()=>call(complete),errorCode('WORKSHOP_VALIDATION'))
  assert.throws(()=>db.prepare("UPDATE erp_entry_inspection_events SET notes='alterado' WHERE experience_id=?").run(exp.id),/immutable/)
  const order=prod.authorize(at,budget.id,{confirmed:true,operator:'Supervisor QA'})
  assert.equal(new WorkOrderRepository(db).get(at,budget.id).id,order.id)
  assert.deepEqual(budgets.get(at,budget.id),budget)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})

test('Pintura é vinculada ao veículo permanente e decisões por vistoria preservam a identificação anterior',async()=>{
 const db=openDatabase(':memory:')
 const now=()=>Date.parse('2026-11-23T12:00:00Z')
 try{
  const f=commercialFixture(db),at=f.at.id,records=new AtendimentoRepository(db)
  const initial=records.get(at,true)
  records.update(at,{revision:initial.revision,references:{...initial.references!,vehicle:[{id:null,text:'Montadora QA Modelo QA',brand:'Montadora QA',model:'Modelo QA',plate:'ABC1D23',modelYear:'2026'}]}},true,true)
  identifyForProduction(db,at)
  const budgets=new BudgetRepository(db),prod=new ProductionRepository(db,now)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const budget=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  const exp=prod.schedule(at,scheduleInput(db,at,[budget.id])).experience!
  const call=(path:string,body?:unknown)=>handleWorkshop({db,path,query:new URLSearchParams({experienceId:exp.id}),method:body===undefined?'GET':'POST',body,now})
  const read=()=>call('/vehicle-paint') as VehiclePaint
  const save=(body:Record<string,unknown>)=>{const state=read();return call('/vehicle-paint',{experienceId:exp.id,vehicleId:state.vehicleId,vehicleRevision:state.vehicleRevision,expectedCurrentId:state.current?.id??null,expectedEventId:state.history[0]?.id??null,operator:'Supervisor QA',notes:'',...body}) as VehiclePaint}
  assert.ok(read().vehicleId)
  assert.equal(read().editable,false)
  const manual={status:'identified',source:'manual',code:'00-A/2',name:'Cor sintética',finish:'Metálica'}
  assert.throws(()=>save(manual),errorCode('WORKSHOP_VALIDATION'))
  call('/movement',{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'})
  call('/entry-inspection',{experienceId:exp.id,revision:0,action:'start',operator:'Supervisor QA',notes:''})
  const first=save(manual)
  assert.equal(first.current?.identification?.code,'00-A/2')
  assert.equal(first.history.length,1)
  assert.throws(()=>save({...manual,expectedEventId:null}),errorCode('WORKSHOP_VALIDATION'))
  assert.throws(()=>save({...manual,vehicleId:'outro'}),errorCode('WORKSHOP_VALIDATION'))
  const pending=save({status:'pending'})
  assert.equal(pending.current?.id,first.current?.id)
  assert.equal(pending.history[0]?.status,'pending')
  const confirmed=save({status:'identified',source:'previous'})
  assert.deepEqual(confirmed.current?.identification,first.current?.identification)
  prod.authorize(at,budget.id,{confirmed:true,operator:'Supervisor QA'})
  call('/entry-inspection',{experienceId:exp.id,revision:1,action:'complete',operator:'Supervisor QA',notes:''})
  const corrected=save({...manual,code:'QA-2'})
  assert.equal(corrected.history[0]?.afterInspection,true)
  assert.equal(corrected.history[0]?.identification?.code,'QA-2')
  assert.equal(corrected.history.find(e=>e.id===first.current?.id)?.identification?.code,'00-A/2')
  assert.throws(()=>db.prepare("DELETE FROM erp_vehicle_paint_events WHERE vehicle_id=?").run(first.vehicleId),/immutable/)
  assert.deepEqual(budgets.get(at,budget.id),budget)
  // A distinct Atendimento and Experiência resolve the same permanent vehicle.
  const returning=records.create({phone:'11999991234',name:'Retorno sintético QA'})
  const returningBefore=records.get(returning.id,true)
  records.update(returning.id,{revision:returningBefore.revision,references:{...returningBefore.references!,vehicle:[{id:null,text:'Montadora QA Modelo QA',brand:'Montadora QA',model:'Modelo QA',plate:'ABC1D23',modelYear:'2026'}]}},true,true)
  identifyForProduction(db,returning.id)
  const p=f.commercial.add(returning.id,{pieceCodes:['capo']})[0]!
  f.commercial.updateDiagnosis(returning.id,p.id,{revision:p.revision,services:[{serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1'}]})
  f.pricing.saveSettings(returning.id,{revision:f.pricing.settings(returning.id).revision,tableId:'table',colorId:'color',riskId:'risk',mrId:'mr'})
  const nextInput={scenarioId:f.scenarios.list(returning.id)[0]!.id,negotiation:{mode:'none'} as const}
  const nextBudget=await budgets.emit(returning.id,{...nextInput,previewToken:budgets.preview(returning.id,nextInput).token,idempotencyKey:randomUUID()})
  const nextExp=prod.schedule(returning.id,scheduleInput(db,returning.id,[nextBudget.id])).experience!
  const visit=(path:string,body?:unknown)=>handleWorkshop({db,path,query:new URLSearchParams({experienceId:nextExp.id}),method:body===undefined?'GET':'POST',body,now})
  const restored=visit('/vehicle-paint') as VehiclePaint
  assert.equal(restored.vehicleId,first.vehicleId)
  assert.equal(restored.current?.identification?.code,'QA-2')
  assert.deepEqual(restored.history,[])
  assert.equal(restored.editable,false)
  const nextEntry={experienceId:nextExp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'}
  assert.throws(()=>visit('/movement',nextEntry),errorCode('WORKSHOP_VALIDATION'))
  const current=listWorkshopVehicles(db,now()).find(v=>v.experienceId===exp.id)!
  const finished=call('/movement',{experienceId:exp.id,revision:current.revision,requestId:randomUUID(),action:'phase',
    phase:'finished',operator:'Supervisor QA',note:'Conclusão sintética para o retorno'}) as typeof current
  call('/movement',{experienceId:exp.id,revision:finished.revision,requestId:randomUUID(),action:'departure',operator:'Recepção QA'})
  visit('/movement',nextEntry)
  visit('/entry-inspection',{experienceId:nextExp.id,revision:0,action:'start',operator:'Supervisor QA',notes:''})
  const reused=visit('/vehicle-paint',{experienceId:nextExp.id,vehicleId:restored.vehicleId,vehicleRevision:restored.vehicleRevision,expectedCurrentId:restored.current?.id,expectedEventId:null,status:'identified',source:'previous',operator:'Supervisor QA',notes:''}) as VehiclePaint
  assert.equal(reused.history.length,1)
  assert.equal(reused.history[0]?.experienceId,nextExp.id)
  assert.deepEqual(reused.current?.identification,corrected.current?.identification)
  assert.deepEqual(read().history,corrected.history)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})

// Defensive reproduction of a historical entity state left by the retired executor.
test('Oficina preserva consultas históricas e bloqueia novas decisões com entidade arquivada',async()=>{
 const db=openDatabase(':memory:')
 const now=()=>Date.parse('2026-12-01T12:00:00Z')
 try{
  const registry=new CustomerRepository(db),records=new AtendimentoRepository(db)
  const canonical=registry.save({kind:'entity',text:'Associação QA vigente'})
  const archived=registry.save({kind:'entity',text:'Associação QA histórica'})
  const client=registry.save({kind:'entity',text:'Cliente QA vistoria'})
  const vehicle=registry.save({kind:'vehicle',text:'Veículo QA vistoria',brand:'Montadora QA',model:'Modelo QA',plate:'QAZ1A99',modelYear:'2026'})
  const record=records.create({references:{person:[{id:client.id,text:client.text}],contact:[{id:null,text:'11999991235'}],vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[{id:archived.id,text:archived.text,payerType:'Associação'}]}},false,true)
  const f=commercialFixture(db,true,record.id),budgets=new BudgetRepository(db),prod=new ProductionRepository(db,now)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const budget=await budgets.emit(record.id,{...input,previewToken:budgets.preview(record.id,input).token,idempotencyKey:randomUUID()})
  const exp=prod.schedule(record.id,scheduleInput(db,record.id,[budget.id])).experience!
  const call=(path:string,body?:unknown)=>handleWorkshop({db,path,query:new URLSearchParams({experienceId:exp.id}),method:body===undefined?'GET':'POST',body,now})
  call('/movement',{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'})
  call('/entry-inspection',{experienceId:exp.id,revision:0,action:'start',operator:'Supervisor QA',notes:''})
  const state=call('/vehicle-paint') as VehiclePaint
  const paint={experienceId:exp.id,vehicleId:state.vehicleId,vehicleRevision:state.vehicleRevision,expectedCurrentId:null,expectedEventId:null,operator:'Supervisor QA',notes:'',status:'identified',source:'manual',code:'QA-01',name:'Cor QA',finish:'Sólida'}
  const saved=call('/vehicle-paint',paint) as VehiclePaint
  const draft=f.scenarios.create(record.id,{name:'Substituição QA',replacementOf:budget.id})
  prod.authorize(record.id,budget.id,{confirmed:true,operator:'Supervisor QA'})
  db.prepare("UPDATE entity_registry SET data=json_set(data,'$.registryInactiveAt',?,'$.registryCanonicalId',?),revision=revision+1 WHERE id=?").run(new Date(now()).toISOString(),canonical.id,archived.id)
  const tables=['erp_entry_inspection_events','erp_vehicle_paint_events','scenarios','scenario_budget_replacements','budget_versions','work_orders']
  const snapshot=()=>tables.map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
  const before=snapshot(),inspection=call('/entry-inspection')
  const historical=call('/vehicle-paint') as VehiclePaint
  assert.equal(historical.editable,false)
  assert.deepEqual(historical.history,saved.history)
  const denied=errorCode('AI_REGISTRY_REVIEW_REQUIRED')
  assert.throws(()=>call('/entry-inspection',{experienceId:exp.id,revision:1,action:'complete',operator:'Supervisor QA',notes:''}),denied)
  assert.throws(()=>call('/vehicle-paint',{...paint,expectedCurrentId:saved.current?.id,expectedEventId:saved.history[0]?.id}),denied)
  assert.throws(()=>f.scenarios.create(record.id,{name:'Substituição proibida',replacementOf:budget.id}),denied)
  assert.throws(()=>f.scenarios.create(record.id,{name:'Duplicação proibida',duplicateFrom:draft.id,sourceRevision:draft.revision}),denied)
  assert.deepEqual(call('/entry-inspection'),inspection)
  assert.deepEqual(snapshot(),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})
