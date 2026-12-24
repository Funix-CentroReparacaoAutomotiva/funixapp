import {removeV38FixtureSchema} from './fixtures/pre-v38.ts'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {openDatabase} from '../database.ts'
import {handleAcquisition,listAcquisition} from '../erp/acquisition.ts'
import {handleWorkshop,listWorkshopVehicles} from '../erp/workshop.ts'
import {migrate} from '../migrations.ts'
import {ComponentRepository} from '../components.ts'
import {BudgetCancellationRepository} from '../budget-cancellations.ts'
import {ProductionRepository} from '../production.ts'
import {WorkOrderRepository} from '../work-orders.ts'
import {renderOrderV1} from '../os-template.ts'
import {ServiceError} from '../errors.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {enterForProduction,identifyForProduction,scheduleInput} from './fixtures/production.ts'
import type {AcquisitionComponent} from '../../shared/acquisition.ts'

test('Aquisição manual compartilha a referência e código da OS; saída física não muda recebimento',async()=>{
  const db=openDatabase(':memory:')
  try {
    const f=commercialFixture(db)
    const components=new ComponentRepository(db)
    components.save(f.at.id,{pieceId:f.item.id,name:'Presilha sintética',quantity:'2',manualPrice:'10',notes:''})
    components.save(f.at.id,{pieceId:f.item.id,name:'Suporte sintético',quantity:'1',manualPrice:'20',notes:''})
    identifyForProduction(db,f.at.id)
    let now=Date.parse('2026-11-25T12:00:00Z')
    const budgetRepo=new BudgetRepository(db)
    const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const issued=await budgetRepo.emit(f.at.id,{...input,previewToken:budgetRepo.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
    const unlinked=await budgetRepo.emit(f.at.id,{...input,previewToken:budgetRepo.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
    const production=new ProductionRepository(db,()=>now)
    assert.deepEqual(listAcquisition(db),[])
    production.schedule(f.at.id,scheduleInput(db,f.at.id,[issued.id]))
    assert.equal(listAcquisition(db).length,4)
    const active=()=>listAcquisition(db,null,issued.id)
    let items=active()
    assert.equal(items.length,2)
    assert.ok(items.every(item=>item.budgetVersionId===issued.id&&item.status==='identified'&&!item.custody))
    assert.deepEqual(items.map(item=>item.code),['A1','A2'])
    assert.ok(items.every(item=>item.orderNumber===null))
    const id=items[0]!
    const update=(item:AcquisitionComponent,changes:Record<string,unknown>)=>handleAcquisition({
      db,method:'POST',path:'/update',query:new URLSearchParams(),
      body:{experienceId:item.experienceId,budgetVersionId:item.budgetVersionId,lineId:item.lineId,revision:item.revision,operator:"QA",...changes},
      now:()=>now,
    }) as AcquisitionComponent
    const invalid=(error:unknown)=>error instanceof ServiceError&&error.status===422
    const early=listAcquisition(db,id.experienceId,unlinked.id)[0]!
    assert.throws(()=>update(early,{action:'track',status:'received',actualCostCents:-1}),invalid)
    const direct=update(early,{action:'track',status:'received',provider:'Oficina',supplier:'Peças QA',actualCostCents:0})
    assert.equal(direct.receivedAt,new Date(now).toISOString())
    assert.equal(direct.actualCostCents,0)
    assert.equal(direct.supplier,'Peças QA')
    assert.equal(direct.provider,'Oficina')
    assert.equal(direct.componentPayer,'')
    assert.equal(update(direct,{action:'track',status:'received'}).revision,direct.revision)
    const backwards=update(direct,{action:'track',status:'identified',actualCostCents:null})
    assert.equal(backwards.actualCostCents,null)
    assert.equal(backwards.receivedAt,direct.receivedAt)
    assert.equal(update(backwards,{action:'track',status:'resolved'}).status,'resolved')
    assert.throws(()=>update(id,{action:'stock-in'}),invalid)
    assert.equal(id.componentPayer,'')
    assert.equal(id.payerRevision,0)
    const assign=(item:AcquisitionComponent,payer:string)=>handleAcquisition({db,method:'POST',path:'/payer',query:new URLSearchParams(),now:()=>now,body:{experienceId:item.experienceId,budgetVersionId:item.budgetVersionId,lineId:item.lineId,payerRevision:item.payerRevision,payer,operator:'Vendas QA'}}) as AcquisitionComponent
    const responsibility=assign(id,'Cliente QA')
    assert.equal(responsibility.componentPayer,'Cliente QA')
    assert.equal(responsibility.origin,'')
    assert.equal(responsibility.revision,id.revision)
    assert.throws(()=>assign(id,'FUNIX'),error=>error instanceof ServiceError&&error.status===409)
    assert.equal(assign(responsibility,'Cliente QA').payerRevision,responsibility.payerRevision)
    const requested=update(id,{action:'request',origin:'Seguradora'})
    assert.equal(requested.componentPayer,'Cliente QA')
    assert.equal(requested.origin,'Seguradora')
    assert.equal(requested.status,'requested')
    assert.throws(()=>db.exec("UPDATE erp_component_payer_events SET payer='FUNIX'"),/imutável/)
    assert.equal(listAcquisition(db).find(x=>x.code==='A2')?.componentPayer,'')
    assert.equal(requested.custody,null)
    now+=86400000
    const approved=update(requested,{action:'approve'})
    assert.equal(approved.statusUpdatedAt,new Date(now).toISOString())
    assert.throws(()=>update(id,{action:'receive',origin:'Seguradora'}),error=>error instanceof ServiceError&&error.status===409)
    enterForProduction(db,f.at.id,()=>now)
    production.authorize(f.at.id,issued.id,{confirmed:true,operator:'Supervisor QA'})
    items=active()
    assert.deepEqual(items.map(item=>item.status),['approved','identified'])
    const order=new WorkOrderRepository(db).get(f.at.id,issued.id)
    const html=renderOrderV1(order).content
    for(const item of items) {
      assert.equal(item.orderId,order.id)
      assert.equal(item.orderNumber,order.number)
      assert.ok(html.includes('>'+item.code+'</div>'))
    }
    now+=86400000
    const ordered=update(items[0]!,{action:'order',arrivalDate:'2026-11-28'})
    assert.equal(ordered.status,'ordered');assert.equal(ordered.arrivalDate,'2026-11-28')
    const received=update(ordered,{action:'receive'})
    assert.equal(received.custody,'stored')
    assert.equal(received.statusUpdatedAt,new Date(now).toISOString())
    assert.equal(received.custodyUpdatedAt,received.statusUpdatedAt)
    // Physical vehicle departure is independent from component custody.
    const move=(action:string,extra:Record<string,unknown>={})=>handleWorkshop({db,method:'POST',path:'/movement',
      query:new URLSearchParams(),now:()=>now,body:{experienceId:id.experienceId,requestId:randomUUID(),action,
        revision:listWorkshopVehicles(db).find(vehicle=>vehicle.experienceId===id.experienceId)!.revision,operator:'QA',...extra}})
    move('phase',{phase:'finished',note:'Etapas sintéticas concluídas'});move('departure')
    assert.equal(listAcquisition(db).find(item=>item.lineId===received.lineId)?.custody,'stored')
    now+=86400000
    const resolved=update(received,{action:'validate'})
    assert.equal(resolved.status,'resolved');assert.equal(resolved.custody,'stored')
    const out=update(resolved,{action:'stock-out'})
    assert.equal(out.status,'resolved')
    assert.equal(out.statusUpdatedAt,resolved.statusUpdatedAt)
    assert.equal(out.custodyUpdatedAt,new Date(now).toISOString())
    assert.equal(listAcquisition(db).find(item=>item.lineId===out.lineId)?.custody,'out')
    assert.throws(()=>update(out,{action:'stock-out'}),invalid)
    const returned=update(out,{action:'stock-in'})
    assert.equal(returned.status,'resolved')
    assert.equal(returned.custody,'stored')
    assert.equal(listAcquisition(db,null,unlinked.id)[0]!.status,'resolved')
    const original=budgetRepo.get(f.at.id,issued.id).snapshot.composition.items.find(p=>p.id===returned.pieceId)!.notes
    const reopened=update(returned,{action:'reopen',note:'Componente incorreto QA'})
    assert.equal(reopened.status,'ordered');assert.equal(reopened.custody,'stored')
    assert.match(reopened.pieceNotes,/A1.*Componente incorreto QA/)
    assert.equal(budgetRepo.get(f.at.id,issued.id).snapshot.composition.items.find(p=>p.id===returned.pieceId)!.notes,original)
    const history=handleAcquisition({db,method:'GET',path:'/history',query:new URLSearchParams({experienceId:returned.experienceId,budgetVersionId:returned.budgetVersionId,lineId:returned.lineId}),now:()=>now,body:null}) as {history:{action:string;operator:string}[]}
    assert.equal(history.history[0]?.action,'reopen');assert.equal(history.history[0]?.operator,'QA')
    const replacement=update(reopened,{action:'receive'});assert.equal(update(replacement,{action:'validate'}).status,'resolved')
    const pending=update(items[1]!,{action:'request',origin:'Cliente'})
    new BudgetCancellationRepository(db,()=>now).cancel(f.at.id,issued.id,{reason:'Cancelamento sintético'})
    assert.equal(listAcquisition(db).find(item=>item.lineId===returned.lineId)?.custody,'stored')
    const late=listAcquisition(db).find(item=>item.lineId===pending.lineId)!
    assert.ok(late.cancelled)
    const arrival=update(late,{action:'receive'})
    assert.equal(arrival.custody,'stored')
    assert.equal(update(arrival,{action:'track',status:'requested'}).status,'requested')
    assert.throws(()=>db.exec("UPDATE erp_component_events SET origin='Cliente'"),/imutável/)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})

test('V33 é aditiva, idempotente e mantém atendimentos/OS V32',()=>{
  const db=openDatabase(':memory:')
  try {
    removeV38FixtureSchema(db)
    db.exec('DROP TABLE erp_component_payer_events; DROP TABLE commercial_work_orders; DROP TABLE erp_component_events; DELETE FROM schema_migrations WHERE version>=33;')
    commercialFixture(db)
    const old=db.prepare('SELECT * FROM atendimentos ORDER BY id').all()
    migrate(db);migrate(db)
    assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version,47)
    assert.deepEqual(db.prepare('SELECT * FROM atendimentos ORDER BY id').all(),old)
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  }finally{db.close()}
})

test('V35 preserva eventos V33 em banco V34, histórico, previsão opcional e vínculo com a peça',async()=>{
  const db=openDatabase(':memory:')
  try {
    removeV38FixtureSchema(db)
    db.exec('DROP TABLE erp_component_payer_events; ALTER TABLE erp_component_events DROP COLUMN action; ALTER TABLE erp_component_events DROP COLUMN operator; ALTER TABLE erp_component_events DROP COLUMN arrival_date; ALTER TABLE erp_component_events DROP COLUMN workflow_status; DELETE FROM schema_migrations WHERE version>=35;')
    const f=commercialFixture(db)
    new ComponentRepository(db).save(f.at.id,{pieceId:f.item.id,name:'Farol legado',quantity:'1',manualPrice:'10',notes:''})
    identifyForProduction(db,f.at.id)
    const now='2026-11-28T12:00:00.000Z',budgets=new BudgetRepository(db),production=new ProductionRepository(db,()=>Date.parse(now))
    const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const version=await budgets.emit(f.at.id,{...input,previewToken:budgets.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
    production.confirmCommercialConsent(f.at.id,version.id,{confirmed:true})
    const experience=production.schedule(f.at.id,scheduleInput(db,f.at.id,[version.id])).experience!
    const line=version.snapshot.calculation.lines.find(item=>item.kind==='component')!
    db.prepare('INSERT INTO erp_component_events(budget_version_id,line_id,experience_id,status,origin,status_updated_at,custody,custody_updated_at,recorded_at) VALUES(?,?,?,?,?,?,?,?,?)').run(version.id,line.id,experience.id,'received','FUNIX',now,'stored',now,now)
    const old=db.prepare('SELECT sequence,status,origin,custody,recorded_at FROM erp_component_events').all()
    migrate(db);migrate(db)
    assert.equal(production.get(f.at.id).budgets.find(item=>item.id===version.id)?.state,'consented')
    assert.deepEqual(db.prepare('SELECT sequence,status,origin,custody,recorded_at FROM erp_component_events').all(),old)
    const item=listAcquisition(db)[0]!
    assert.equal(item.status,'received');assert.equal(item.custody,'stored');assert.equal(item.arrivalDate,null)
    const resolved=handleAcquisition({db,method:'POST',path:'/update',query:new URLSearchParams(),now:()=>Date.parse(now),body:{experienceId:item.experienceId,budgetVersionId:item.budgetVersionId,lineId:item.lineId,revision:item.revision,action:'validate',operator:'Supervisor QA'}}) as AcquisitionComponent
    assert.equal(resolved.status,'resolved');assert.equal(resolved.custody,'stored')
    assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get()!.v,47)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close()}
})
