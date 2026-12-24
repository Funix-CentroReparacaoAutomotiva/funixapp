import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID,createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {scheduleInput} from './fixtures/production.ts'
import {ProductionRepository} from '../production.ts'
import {handleWorkshop} from '../erp/workshop.ts'
import {assertCiliaV53Lineage} from '../cilia-schema.ts'
import type {VehiclePaint} from '../../shared/vehicle-paint.ts'

test('QA conjunto: V52 para V53 preserva vistoria, pintura, OR substituto e OS; reabertura não altera histórico',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-oficina-cilia-qa-'))
 const path=join(dir,'synthetic.sqlite')
 let db:ReturnType<typeof openDatabase>|undefined
 const now=()=>Date.parse('2026-12-01T12:00:00Z')
 try{
  const initial=openDatabase(path,52);db=initial
  const registry=new CustomerRepository(initial),records=new AtendimentoRepository(initial)
  const customer=registry.save({kind:'entity',text:'Cliente QA Oficina Cilia'})
  const vehicle=registry.save({kind:'vehicle',text:'Veículo sintético',brand:'Montadora QA',model:'Modelo QA',plate:'QAV5A53',modelYear:'2026'})
  const record=records.create({references:{person:[{id:customer.id,text:customer.text}],contact:[{id:null,text:'11987654005',entityId:customer.id}],vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[]}},false,true)
  const f=commercialFixture(initial,true,record.id),budgets=new BudgetRepository(initial),prod=new ProductionRepository(initial,now)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'}} as const
  const budget=await budgets.emit(record.id,{...input,previewToken:budgets.preview(record.id,input).token,idempotencyKey:randomUUID()})
  const exp=prod.schedule(record.id,scheduleInput(initial,record.id,[budget.id])).experience!
  const call=(active:ReturnType<typeof openDatabase>,route:string,body?:unknown)=>handleWorkshop({db:active,path:route,query:new URLSearchParams({experienceId:exp.id}),method:body===undefined?'GET':'POST',body,now})
  call(initial,'/movement',{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'})
  call(initial,'/entry-inspection',{experienceId:exp.id,revision:0,action:'start',operator:'Supervisor QA',notes:''})
  const state=call(initial,'/vehicle-paint') as VehiclePaint
  assert.equal(state.vehicleId,vehicle.id)
  call(initial,'/vehicle-paint',{experienceId:exp.id,vehicleId:state.vehicleId,vehicleRevision:state.vehicleRevision,expectedCurrentId:null,expectedEventId:null,operator:'Supervisor QA',notes:'',status:'identified',source:'manual',code:'QA-53',name:'Cor sintética',finish:'Sólida'})
  const replacement=f.scenarios.create(record.id,{name:'Substituição QA',replacementOf:budget.id})
  const replacementInput={scenarioId:replacement.id,negotiation:{mode:'none'}} as const
  const next=await budgets.emit(record.id,{...replacementInput,previewToken:budgets.preview(record.id,replacementInput).token,idempotencyKey:randomUUID()})
  assert.throws(()=>prod.confirmCommercialConsent(record.id,next.id,{confirmed:true}),{code:'REPLACEMENT_ORIGINAL_ACTIVE'})
  prod.authorize(record.id,budget.id,{confirmed:true,operator:'Supervisor QA'})
  call(initial,'/entry-inspection',{experienceId:exp.id,revision:1,action:'complete',operator:'Supervisor QA',notes:'Escopo conferido'})
  const tables=['erp_entry_inspection_events','erp_vehicle_paint_events','scenario_budget_replacements','budget_versions','production_budget_transitions','work_orders','production_experiences']
  const snapshot=(active:ReturnType<typeof openDatabase>)=>tables.map(table=>active.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
  const before=snapshot(initial)
  assert.ok(before.every(rows=>rows.length>0))
  const inspection=call(initial,'/entry-inspection'),paint=call(initial,'/vehicle-paint')
  const originalPDF=createHash('sha256').update(budgets.pdf(record.id,budget.id)).digest('hex')
  initial.close();db=undefined
  db=openDatabase(path,'application')
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,52)
  assert.deepEqual(snapshot(db),before)
  db.close();db=undefined
  db=openDatabase(path,53)
  assertCiliaV53Lineage(db)
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  assert.equal(db.prepare('SELECT count(*) n FROM cilia_import_receipts').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM cilia_dictionary_events').get()?.n,0)
  assert.deepEqual(snapshot(db),before)
  assert.deepEqual(call(db,'/entry-inspection'),inspection)
  assert.deepEqual(call(db,'/vehicle-paint'),paint)
  assert.equal(createHash('sha256').update(new BudgetRepository(db).pdf(record.id,budget.id)).digest('hex'),originalPDF)
  assert.throws(()=>new ProductionRepository(db!,now).confirmCommercialConsent(record.id,next.id,{confirmed:true}),{code:'REPLACEMENT_ORIGINAL_ACTIVE'})
  assert.deepEqual(snapshot(db),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.ok(db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok'))
  db.close();db=undefined
  db=openDatabase(path,'application')
  assertCiliaV53Lineage(db)
  assert.deepEqual(snapshot(db),before)
  assert.deepEqual(call(db,'/vehicle-paint'),paint)
  console.log('OFICINA_CILIA_V53_QA: históricos preservados, reabertura e integridade verificadas')
 }finally{db?.close();rmSync(dir,{recursive:true,force:true})}
})
