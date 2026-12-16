import {changeCommercial} from '../fixed-price.ts'
import {randomUUID} from 'node:crypto'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'
import {ProductionRepository} from '../production.ts'
import {WorkOrderRepository} from '../work-orders.ts'
import {handleWorkshop} from '../erp/workshop.ts'
import type {VehiclePaint} from '../../shared/vehicle-paint.ts'
import type {EntryInspection} from '../../shared/entry-inspection.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewContext,compareCiliaScope} from '../cilia-comparison.ts'
import {CiliaImportRepository,readCiliaApplyRequest,createCiliaImportSchema} from '../cilia-import.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {hasCiliaImportSchema} from '../cilia-schema.ts'
import {xml,pdf,pdfLines,pdfReconciledLaborLines,upload} from './fixtures/cilia-preview.ts'
import {calculate} from '../pricing-engine.ts'
import {ComponentRepository} from '../components.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import type {CiliaFormat} from '../../shared/cilia-preview.ts'
import type {CiliaExclusion} from '../../shared/cilia-import.ts'
import type {CustomerReference} from '../../shared/customer.ts'
const hasPoppler=existsSync('/usr/bin/pdfinfo')&&existsSync('/usr/bin/pdftotext')
function setup(db:ReturnType<typeof openDatabase>,schemaAlreadyMigrated=false,vehicle:CustomerReference={id:null,text:'Veículo QA',plate:'ZZZ0Z00'}){
 if(schemaAlreadyMigrated){
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  assert.equal(hasCiliaImportSchema(db),true)
 }else createCiliaImportSchema(db)
 const at=new AtendimentoRepository(db).create({references:{person:[{id:null,text:'QA Cilia'}],contact:[],vehicle:[vehicle],payer:[]},purpose:'commercial'},false,true)
 const f=commercialFixture(db,true,at.id)
 return {...f,at,imports:new CiliaImportRepository(db)}
}
async function prepared(f:ReturnType<typeof setup>,format:CiliaFormat='xml',bytes:Buffer=xml()){
 const file=upload(format,bytes),catalog=f.commercial.catalogs().items,configuration=f.pricing.get(),state=f.pricing.settings(f.at.id),at=f.atendimentos.get(f.at.id)
 const preview=await consultCiliaPreview(file,catalog,{id:at.id,plate:at.plate,revision:at.revision}),row=preview.rows[0]!
 const review={evidenceSha256:preview.evidenceSha256,attendanceRevision:at.revision,context:ciliaReviewContext(catalog,configuration.revision,state.revision),vehicleReviewed:true as const,assignments:[{rowId:row.id,pieceId:row.piece.candidates[0]!.pieceId,reason:'Peça QA revisada'}],groups:[{operationIds:[row.operations[0]!.sourceId],serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',reason:'Método QA revisado'}],components:[] as {rowId:string;quantity:string;manualCost:string;reason:string}[]}
 const raw={...file,review,confirmed:true,externalServicesReviewed:false,exclusions:[] as CiliaExclusion[]}
 return {preview,raw,request:()=>readCiliaApplyRequest(raw),catalog,configuration,state}
}
const tables=['atendimentos','diagnosis_items','diagnosis_services','component_items','scenarios','scenario_piece_flags','scenario_service_flags','scenario_component_flags','scenario_service_confirmations','commercial_state','pricing_configuration','budget_versions','cilia_import_receipts']
const snapshot=(db:ReturnType<typeof openDatabase>)=>tables.map(t=>db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())
test('V52 disposable rehearsal; creates isolated scenario, preserves issued budget and prior calculation, retry, tombstone, and provenance',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'qa-cilia-apply-')),path=join(dir,'qa.sqlite');let db=openDatabase(path,52)
 try{
  const f=setup(db),b=new BudgetRepository(db)
  const old=b.preview(f.at.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'}}),issued=await b.emit(f.at.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'},previewToken:old.token,idempotencyKey:'qa-cilia-previous-budget'})
  const budgetRows=db.prepare('SELECT * FROM budget_versions').all();assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()!.v,52)
  const p=await prepared(f),before=f.scenarios.list(f.at.id)[0]!,lineId=f.item.services[0]!.id
  const a=f.imports.apply(p.preview,p.request());assert.equal(a.created,true);assert.equal(a.receipt.scope,'complete');assert.equal(a.receipt.originalTotal,'100.05')
  const scen=f.scenarios.list(f.at.id),newScen=scen.find(s=>s.id===a.receipt.scenarioId)!,oldScen=scen[0]!
  assert.equal(oldScen.id,before.id);assert.equal(oldScen.serviceFlags[lineId],true);assert.equal(newScen.serviceFlags[lineId],false)
  const newId=Object.keys(newScen.serviceFlags).find(id=>newScen.serviceFlags[id])!;assert.notEqual(newId,lineId);assert.equal(oldScen.serviceFlags[newId],false)
  const calc=calculate(f.commercial.list(f.at.id,oldScen.id),new ComponentRepository(db).list(f.at.id),p.catalog,oldScen,p.configuration.config,p.state.settings)
  assert.equal(calc.total,old.snapshot.calculation.total);assert.deepEqual(db.prepare('SELECT * FROM budget_versions').all(),budgetRows);assert.ok(b.pdf(f.at.id,issued.id).length>0)
  const audit=JSON.parse(String(db.prepare('SELECT audit_json FROM cilia_import_receipts').get()!.audit_json));assert.equal(audit.serviceLinks[0].nativeServiceLineId,newId);assert.equal(audit.pieceLinks[0].nativePieceId,f.item.id)
  assert.ok(!JSON.stringify(audit).includes('QA-CILIA'));assert.deepEqual(f.imports.apply(p.preview,p.request()),{receipt:a.receipt,created:false})
  const another=f.atendimentos.create({name:'Outro atendimento QA'});assert.throws(()=>f.imports.apply({...p.preview,attendance:{id:another.id,plate:another.plate,revision:another.revision}},p.request()),{code:'CILIA_APPLY_CONFLICT'})
  const other=await prepared(f,'xml',Buffer.from(xml().toString().replace('<hora_remocao_instalacao>2<','<hora_remocao_instalacao>3<')));assert.throws(()=>f.imports.apply(other.preview,other.request()),{code:'CILIA_APPLY_CONFLICT'})
  const altered={...p.raw,review:{...p.raw.review,groups:[{...p.raw.review.groups[0]!,quantity:'2'}]}};assert.throws(()=>f.imports.apply(p.preview,readCiliaApplyRequest(altered)),{code:'CILIA_APPLY_CONFLICT'})
  assert.throws(()=>db.prepare('DELETE FROM cilia_import_receipts').run(),/immutable/);assert.throws(()=>db.prepare('UPDATE cilia_import_receipts SET scope=\'reviewed-partial\'').run(),/immutable/)
  const second=await prepared(f,'xml',Buffer.from(xml().toString().replace('<versao_orcamento>1<','<versao_orcamento>2<')));assert.equal(f.imports.apply(second.preview,second.request()).created,true)
  f.scenarios.remove(f.at.id,newScen.id,{revision:f.scenarios.list(f.at.id).find(s=>s.id===newScen.id)!.revision});assert.equal(f.imports.list(f.at.id).find(r=>r.id===a.receipt.id)!.available,false);assert.throws(()=>f.imports.apply(p.preview,p.request()),{code:'CILIA_APPLY_CONFLICT'})
  db.close();db=openDatabase(path,52);assert.equal(new CiliaImportRepository(db).list(f.at.id).length,2);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('scope, stale pricing and persisted-calculation failures rollback every table',async()=>{
 const db=openDatabase(':memory:',52);try{const f=setup(db),p=await prepared(f),before=snapshot(db)
  assert.throws(()=>f.imports.apply(p.preview,readCiliaApplyRequest({...p.raw,exclusions:[{kind:'operation',id:p.preview.rows[0]!.operations[0]!.sourceId,reason:'Não excluir incluído'}]})),{code:'CILIA_APPLY_INVALID'});assert.deepEqual(snapshot(db),before)
  assert.throws(()=>f.imports.apply({...p.preview,unresolved:[{page:1,line:1,scope:null,area:null,rawLines:['QA'],issues:['QA']}]},p.request()),{code:'CILIA_APPLY_INVALID'});assert.deepEqual(snapshot(db),before)
  db.exec("CREATE TRIGGER qa_mutation AFTER INSERT ON diagnosis_services BEGIN UPDATE diagnosis_services SET quantity='9' WHERE id=NEW.id; END;")
  assert.throws(()=>f.imports.apply(p.preview,p.request()),{code:'CILIA_APPLY_CONFLICT'});assert.deepEqual(snapshot(db),before);db.exec('DROP TRIGGER qa_mutation')
  f.pricing.saveSettings(f.at.id,{revision:f.pricing.settings(f.at.id).revision,mrPercent:'5'});const changed=snapshot(db);assert.throws(()=>f.imports.apply(p.preview,p.request()),{code:'CILIA_REVIEW_STALE'});assert.deepEqual(snapshot(db),changed)
 }finally{db.close()}
})
test('PDF reviewed partial excludes exactly every pending operation/component and never copies source value', {skip:!hasPoppler},async()=>{
 const db=openDatabase(':memory:',52);try{const f=setup(db),bytes=pdf(pdfLines().map(l=>l.startsWith('P 0,80')?'T 0,50 P 0,80'.padEnd(30)+l.slice(30):l)),p=await prepared(f,'pdf',bytes)
  const before=snapshot(db),c=compareCiliaScope(p.preview,p.raw.review,p.catalog,p.configuration,p.state);assert.equal(c.scope,'partial');assert.equal(c.pending.operationIds.length,1);assert.equal(c.pending.componentRowIds.length,1)
  assert.throws(()=>f.imports.apply(p.preview,p.request()),{code:'CILIA_APPLY_INVALID'});assert.deepEqual(snapshot(db),before)
  db.prepare('UPDATE diagnosis_items SET notes=? WHERE id=?').run('Observação técnica prévia QA',f.item.id)
  p.raw.exclusions=[{kind:'operation',id:c.pending.operationIds[0]!,reason:'Reparo fora da composição QA'},{kind:'component',id:c.pending.componentRowIds[0]!,reason:'Aquisição pendente QA'}]
  const a=f.imports.apply(p.preview,p.request());assert.equal(a.receipt.scope,'reviewed-partial');assert.equal(a.receipt.excludedCount,2);assert.equal(a.receipt.componentCount,0);assert.equal(a.receipt.originalTotal,'100.05');assert.equal(db.prepare('SELECT COUNT(*) n FROM component_items').get()!.n,0)
  const saved=f.commercial.list(f.at.id,a.receipt.scenarioId)[0]!
  assert.equal(saved.notes,'Observação técnica prévia QA')
  assert.match(saved.services.find(line=>line.enabled)!.notes!,/Origem Cilia · SHA-256 [0-9a-f]{64}\nCAPÔ/)
  const audit=JSON.parse(String(db.prepare('SELECT audit_json FROM cilia_import_receipts').get()!.audit_json))
  assert.deepEqual(audit.originNotes[0].operationIds,p.raw.review.groups[0]!.operationIds)
  assert.equal(audit.originNotes[0].evidenceSha256,p.preview.evidenceSha256)
 }finally{db.close()}
})
test('reviewed workshop component uses explicitly supplied native cost and quantity, with scenario flags isolated', {skip:!hasPoppler},async()=>{
 const db=openDatabase(':memory:',52);try{const f=setup(db),bytes=pdf(pdfLines().map(l=>l.startsWith('P 0,80')?'T 0,50'.padEnd(30)+l.slice(30):l)),p=await prepared(f,'pdf',bytes)
  const row=p.preview.rows[0]!;assert.equal(row.supplyKind,'workshop');assert.equal(row.netPrice,null)
  p.raw.review.components=[{rowId:row.id,quantity:'2',manualCost:'17',reason:'Custo cotado sintético'}]
  const expected=compareCiliaScope(p.preview,p.raw.review,p.catalog,p.configuration,p.state);assert.equal(expected.scope,'recognized-complete')
  const a=f.imports.apply(p.preview,p.request()),part=new ComponentRepository(db).list(f.at.id)[0]!
  assert.equal(part.quantity,'2');assert.equal(part.manualPrice,'17');assert.equal(a.receipt.originalTotal,expected.calculation.total);assert.equal(a.receipt.componentCount,1)
  const scenarios=f.scenarios.list(f.at.id);assert.equal(scenarios[0]!.componentFlags[part.id],false);assert.equal(scenarios[1]!.componentFlags[part.id],true)
 }finally{db.close()}
})

test('Cilia imports verified PDF labor negotiation as a native scenario draft without emitting or affecting another scenario',{skip:!hasPoppler},async()=>{
 const db=openDatabase(':memory:',52)
 try{
  const f=setup(db),p=await prepared(f,'pdf',pdf(pdfReconciledLaborLines()))
  const before=snapshot(db),prior=f.scenarios.list(f.at.id)[0]!
  const request=readCiliaApplyRequest({...p.raw,negotiateLabor:true})
  assert.equal(p.preview.plateComparison,'match')
  const a=f.imports.apply(p.preview,request)
  assert.equal(a.receipt.originalTotal,'100.05')
  assert.equal(a.receipt.negotiation?.target,'40.00')
  assert.equal(a.receipt.negotiation?.final,'40')
  assert.equal(a.receipt.negotiation?.draft.mode,'discount')
  const scenarios=f.scenarios.list(f.at.id)
  const saved=scenarios.find(s=>s.id===a.receipt.scenarioId)!
  assert.deepEqual(saved.negotiationDraft,a.receipt.negotiation?.draft)
  assert.deepEqual(scenarios.find(s=>s.id===prior.id)!.negotiationDraft,prior.negotiationDraft)
  assert.equal(db.prepare('SELECT count(*) n FROM budget_versions').get()!.n,0)
  assert.deepEqual(f.imports.apply(p.preview,request),{receipt:a.receipt,created:false})
  assert.notDeepEqual(snapshot(db),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})
test('Cilia rejects negotiated import with unverified source labor without modifying any commercial table',{skip:!hasPoppler},async()=>{
 const db=openDatabase(':memory:',52)
 try{
  const f=setup(db),p=await prepared(f,'pdf',pdf(pdfLines())),before=snapshot(db)
  assert.throws(()=>f.imports.apply(p.preview,readCiliaApplyRequest({...p.raw,negotiateLabor:true})),{code:'CILIA_APPLY_INVALID'})
  assert.deepEqual(snapshot(db),before)
 }finally{db.close()}
})

test('Integrated V53: existing Cilia receipt and issued OR survive Oficina extension, consent, inspection, paint and OS reopen',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'qa-cilia-oficina-v53-')),path=join(dir,'qa.sqlite')
 let db=openDatabase(path,53)
 const now=()=>Date.parse('2026-11-23T12:00:00Z')
 const extensionTables=['scenario_budget_replacements','erp_entry_inspection_events','erp_vehicle_paint_events']
 const persisted=(database:ReturnType<typeof openDatabase>)=>Object.fromEntries(database.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>{
  const name=String(r.name)
  const stmt=database.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"')
  stmt.setReadBigInts(true)
  const rows=stmt.all().map(row=>JSON.stringify(row,(_,v)=>typeof v==='bigint'?{integer:v.toString()}:v instanceof Uint8Array?{blob:Buffer.from(v).toString('hex')}:v)).sort()
  return [name,rows]
 }))
 try{
  // Register the complete synthetic vehicle once, using the normal manual path.
  const f=setup(db,true,{id:null,text:'Montadora QA Modelo QA',brand:'Montadora QA',model:'Modelo QA',plate:'ZZZ0Z00',modelYear:'2026'}),at=f.at.id
  assert.ok(new AtendimentoRepository(db).get(at,true).references?.vehicle[0]?.id)
  identifyForProduction(db,at)
  const b=new BudgetRepository(db)
  const originalInput={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const original=await b.emit(at,{...originalInput,previewToken:b.preview(at,originalInput).token,idempotencyKey:'qa-integrated-original'})
  const originalPdf=b.pdf(at,original.id)
  const p=await prepared(f),imported=f.imports.apply(p.preview,p.request())
  assert.equal(imported.created,true)
  assert.equal(imported.receipt.scope,'complete')
  // Reconstruct the relevant shape of the deployed Cilia-only V53.
  // These synthetic extension tables must be empty; no production data is used.
  for(const name of extensionTables){
   assert.equal(db.prepare('SELECT count(*) n FROM '+name).get()?.n,0)
   db.exec('DROP TABLE '+name)
  }
  const before=persisted(db)
  const objects=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()
  db.close();db=openDatabase(path,'application')
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  const after=persisted(db)
  for(const name of extensionTables)assert.deepEqual(after[name],[])
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([name])=>!extensionTables.includes(name))),before)
  assert.deepEqual(db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all().filter(r=>!extensionTables.includes(String(r.tbl_name))),objects)
  const budgets=new BudgetRepository(db),prod=new ProductionRepository(db,now)
  assert.deepEqual(budgets.get(at,original.id),original)
  assert.deepEqual(budgets.pdf(at,original.id),originalPdf)
  assert.deepEqual(new CiliaImportRepository(db).list(at).find(r=>r.id===imported.receipt.id)?.scenarioId,imported.receipt.scenarioId)
  const input={scenarioId:imported.receipt.scenarioId,negotiation:{mode:'none'} as const}
  const preview=budgets.preview(at,input)
  assert.equal(preview.canEmit,true)
  const issued=await budgets.emit(at,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
  const exp=prod.schedule(at,scheduleInput(db,at,[issued.id])).experience!
  const call=(route:string,body?:unknown)=>handleWorkshop({db,path:route,query:new URLSearchParams({experienceId:exp.id}),method:body===undefined?'GET':'POST',body,now})
  call('/movement',{experienceId:exp.id,revision:0,requestId:randomUUID(),action:'entry',operator:'Recepção QA'})
  call('/entry-inspection',{experienceId:exp.id,revision:0,action:'start',operator:'Supervisor QA',notes:''})
  const state=call('/vehicle-paint') as VehiclePaint
  assert.ok(state.vehicleId)
  const paint=call('/vehicle-paint',{experienceId:exp.id,vehicleId:state.vehicleId,vehicleRevision:state.vehicleRevision,expectedCurrentId:null,expectedEventId:null,status:'identified',source:'manual',code:'QA-01',name:'Cor sintética',finish:'Sólida',operator:'Supervisor QA',notes:''}) as VehiclePaint
  assert.equal(paint.current?.identification?.code,'QA-01')
  const order=prod.authorize(at,issued.id,{confirmed:true,operator:'Supervisor QA'})
  assert.deepEqual(order.scope.sourceBudgetIds,[issued.id])
  const inspection=call('/entry-inspection',{experienceId:exp.id,revision:1,action:'complete',operator:'Supervisor QA',notes:''}) as EntryInspection
  assert.equal(inspection.status,'completed')
  assert.deepEqual(inspection.history[1]?.budgetDecisions,[])
  assert.deepEqual(budgets.get(at,original.id),original)
  assert.deepEqual(budgets.pdf(at,original.id),originalPdf)
  const finalPaint=call('/vehicle-paint') as VehiclePaint
  assert.equal(finalPaint.inspectionStatus,'completed')
  assert.deepEqual(finalPaint.history,paint.history)
  const final=persisted(db)
  db.close();db=openDatabase(path,'application')
  assert.deepEqual(persisted(db),final)
  assert.deepEqual(call('/entry-inspection'),inspection)
  assert.deepEqual(call('/vehicle-paint'),finalPaint)
  assert.equal(new WorkOrderRepository(db).get(at,issued.id).id,order.id)
  assert.equal(new BudgetRepository(db).get(at,issued.id).id,issued.id)
  assert.equal(new CiliaImportRepository(db).list(at).length,1)
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('Valor fechado impede importação Cilia e preserva os cenários',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),at=f.at.id
  identifyForProduction(db,at)
  new ProductionRepository(db).schedule(at,scheduleInput(db,at,[]))
  const p=await prepared(f)
  changeCommercial(db,at,{action:'switch',revision:0,commercialMode:'fixed-price',requestId:randomUUID()},'qa',Date.now())
  const before=snapshot(db)
  assert.throws(()=>f.imports.apply(p.preview,p.request()),/Valor fechado/)
  assert.deepEqual(snapshot(db),before)
 }finally{db.close()}
})
