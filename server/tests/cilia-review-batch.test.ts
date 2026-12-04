import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {openDatabase} from '../database.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewCatalog,ciliaReviewContext,compareCiliaScope} from '../cilia-comparison.ts'
import {CiliaImportRepository,readCiliaApplyRequest} from '../cilia-import.ts'
import {ciliaInitialPieces,ciliaInitialOperations,ciliaReviewBatches,applyCiliaReviewBatch} from '../../shared/cilia-review-batch.ts'
import type {CiliaBatchSelection} from '../../shared/cilia-review-batch.ts'
import type {CiliaReviewPreview,CiliaScopeReview} from '../../shared/cilia-comparison.ts'
import type {CiliaDictionaryEntry} from '../../shared/cilia-dictionary.ts'
import {ciliaBatchFixture} from './fixtures/cilia-batch.ts'
import {pdf,pdfBatchLines,upload} from './fixtures/cilia-preview.ts'

const skip=!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')
async function fixture(db:ReturnType<typeof openDatabase>){
 const f=ciliaBatchFixture(db),catalog=f.commercial.catalogs().items,configuration=f.pricing.get(),state=f.pricing.settings(f.at.id),file=upload('pdf',pdf(pdfBatchLines()))
 const base=await consultCiliaPreview(file,catalog,{id:f.at.id,plate:f.at.plate,revision:f.at.revision})
 const preview:CiliaReviewPreview={...base,reviewCatalog:ciliaReviewCatalog(catalog),reviewContext:ciliaReviewContext(catalog,configuration.revision,state.revision),dictionary:{revision:0,matches:[],learnableOperationIds:[]}}
 assert.equal(preview.rows.length,2);assert.equal(preview.unresolved.length,0)
 return {f,catalog,configuration,state,preview,file}
}
function batchInput(p:CiliaReviewPreview){
 const pieces=ciliaInitialPieces(p),operations=ciliaInitialOperations(p),batches=ciliaReviewBatches(p,pieces,operations)
 assert.ok(batches.length)
 const batch=batches[0]!,service=batch.services[0]!
 const selection:CiliaBatchSelection={batchKey:batch.key,operationIds:batch.operations.map(o=>o.sourceId),serviceId:service.serviceId,dimensionId:service.dimensions[0]!.id,quantity:'1,25',reason:'Conferência técnica sintética',confirmed:true}
 return {pieces,operations,batches,batch,selection}
}
function review(p:CiliaReviewPreview,next:NonNullable<ReturnType<typeof applyCiliaReviewBatch>>):CiliaScopeReview{
 const rows=p.rows.filter(r=>r.operations.some(o=>next.operations[o.sourceId]?.enabled))
 return {evidenceSha256:p.evidenceSha256,attendanceRevision:p.attendance.revision,context:p.reviewContext,vehicleReviewed:true,assignments:rows.map(r=>({rowId:r.id,...next.pieces[r.id]!})),groups:rows.flatMap(r=>r.operations.filter(o=>next.operations[o.sourceId]?.enabled).map(o=>{const d=next.operations[o.sourceId]!;return {operationIds:[o.sourceId],serviceId:d.serviceId,dimensionId:d.dimensionId,quantity:d.quantity,reason:d.reason}})),components:[]}
}
test('synthetic PDF batch creates independent drafts, native simulation and isolated transactional scenario', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {f,catalog,configuration,state,preview,file}=await fixture(db),{pieces,operations,batches,selection}=batchInput(preview)
  assert.equal(batches.length,1);assert.equal(selection.operationIds.length,2)
  const before=JSON.stringify({pieces,operations}),old=f.scenarios.list(f.at.id)[0]!,budgetCount=db.prepare('SELECT COUNT(*) n FROM budget_versions').get()!.n
  assert.ok(Object.values(operations).every(o=>!o.enabled&&!o.quantity&&!o.dimensionId))
  const next=applyCiliaReviewBatch(preview,pieces,operations,selection)!
  assert.equal(next.count,2);assert.equal(JSON.stringify({pieces,operations}),before)
  assert.ok(Object.values(next.operations).every(o=>o.enabled&&o.quantity==='1.25'&&o.joinTo===''))
  assert.equal(ciliaReviewBatches(preview,next.pieces,next.operations).length,0)
  const r=review(preview,next),c=compareCiliaScope(preview,r,catalog,configuration,state)
  assert.deepEqual(c.calculation.errors,[]);assert.equal(c.scope,'recognized-complete');assert.equal(c.financial.state,'unverified')
  assert.equal(c.groups.length,2);assert.ok(c.groups.every(g=>g.operationIds.length===1))
  const imports=new CiliaImportRepository(db),req=readCiliaApplyRequest({...file,review:r,confirmed:true,externalServicesReviewed:false,exclusions:[]})
  const a=imports.apply(preview,req);assert.equal(a.receipt.serviceCount,2);assert.equal(a.receipt.originalTotal,c.calculation.total)
  assert.equal(a.receipt.scope,'complete');assert.equal(a.created,true);assert.equal(imports.apply(preview,req).created,false)
  const scen=f.scenarios.list(f.at.id);assert.equal(scen.length,2);assert.equal(scen[0]!.serviceFlags[f.item.services[0]!.id],old.serviceFlags[f.item.services[0]!.id])
  assert.equal(Object.values(scen[1]!.serviceFlags).filter(Boolean).length,2)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM budget_versions').get()!.n,budgetCount)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})
test('batch requires explicit valid selection, service, dimension, quantity and justification; no partial mutations', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {preview:p}=await fixture(db),{pieces,operations,selection}=batchInput(p)
  for(const patch of [{confirmed:false},{operationIds:[]},{operationIds:[selection.operationIds[0]!,selection.operationIds[0]!]},{operationIds:['unknown']},{serviceId:'wrong'},{dimensionId:'wrong'},{quantity:'0'},{quantity:'1e3'},{quantity:'0,0000001'},{reason:' '},{reason:'a'.repeat(301)},{batchKey:'old'}]){
   assert.equal(applyCiliaReviewBatch(p,pieces,operations,{...selection,...patch}),null)
  }
  const subset=applyCiliaReviewBatch(p,pieces,operations,{...selection,operationIds:[selection.operationIds[0]!]})!
  assert.equal(subset.count,1);assert.equal(subset.operations[selection.operationIds[1]!]!.enabled,false)
  assert.equal(applyCiliaReviewBatch(p,subset.pieces,subset.operations,selection),null)
 }finally{db.close()}
})
test('common service can be offered across different candidate sets; never selects an operation twice', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {preview:p,f}=await fixture(db)
  const alt=p.reviewCatalog.services.find(s=>s.id===f.service.id)!
  p.rows[0]!.operations[0]!.candidates.push({serviceId:alt.id,name:alt.name,dimensions:alt.dimensions.map(d=>({dimensionId:d.id,name:d.name}))})
  const a=batchInput(p);assert.equal(a.batch.operations.length,2);assert.equal(a.batch.services[0]!.serviceId,f.batchService)
  p.rows[1]!.operations[0]!.candidates.push({serviceId:alt.id,name:alt.name,dimensions:alt.dimensions.map(d=>({dimensionId:d.id,name:d.name}))})
  const b=batchInput(p);assert.equal(b.batches.length,2)
  const next=applyCiliaReviewBatch(p,b.pieces,b.operations,b.selection)!
  assert.equal(ciliaReviewBatches(p,next.pieces,next.operations).length,0)
  const other=b.batches[1]!
  assert.equal(applyCiliaReviewBatch(p,next.pieces,next.operations,{...b.selection,batchKey:other.key,serviceId:other.services[0]!.serviceId,dimensionId:other.services[0]!.dimensions[0]!.id}),null)
 }finally{db.close()}
})
test('ambiguous physical duplicates, zero or unknown time, out-of-coverage and high-risk methods stay individual', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {preview}=await fixture(db)
  for(const mutate of [
   (p:CiliaReviewPreview)=>{p.rows[1]!.piece.candidates=p.rows[0]!.piece.candidates},
   (p:CiliaReviewPreview)=>{p.rows[1]!.scope='SOB ANÁLISE'},
   (p:CiliaReviewPreview)=>{p.rows[1]!.operations[0]!.hours=null},
   (p:CiliaReviewPreview)=>{p.rows[1]!.operations[0]!.hours='0.00'},
   (p:CiliaReviewPreview)=>{p.rows[1]!.operations[0]!.issues.push('STRUCTURAL_METHOD_REVIEW')},
   (p:CiliaReviewPreview)=>{p.rows[1]!.piece.state='review'},
   (p:CiliaReviewPreview)=>{p.rows[1]!.operations[0]!.candidates[0]!.dimensions=[]},
   (p:CiliaReviewPreview)=>{p.rows[1]!.issues.push('REVISION_MARKER_REVIEW')}
  ]){const p=structuredClone(preview);mutate(p);assert.equal(ciliaReviewBatches(p,ciliaInitialPieces(p),ciliaInitialOperations(p)).length,0)}
  const {pieces,operations,selection}=batchInput(preview)
  const changed={...operations,[selection.operationIds[0]!]:{...operations[selection.operationIds[0]!]!,quantity:'2'}}
  assert.equal(applyCiliaReviewBatch(preview,pieces,changed,selection),null)
  const edited={...pieces,[preview.rows[0]!.id]:{...pieces[preview.rows[0]!.id]!,reason:'Revisão individual'}}
  assert.equal(applyCiliaReviewBatch(preview,edited,operations,selection),null)
  const joined={...operations,[selection.operationIds[0]!]:{...operations[selection.operationIds[0]!]!,joinTo:selection.operationIds[1]!}}
  assert.equal(applyCiliaReviewBatch(preview,pieces,joined,selection),null)
 }finally{db.close()}
})
test('active exact dictionary can be reused with explicit current justification; stale memory remains individual', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {preview:p,f}=await fixture(db),row=p.rows[0]!,op=row.operations[0]!,piece=row.piece.candidates[0]!
  row.piece.state='review';row.piece.candidates=[]
  const entry:CiliaDictionaryEntry={id:1,format:'pdf',steering:'left',kind:'P',fingerprint:'qa',pieceId:piece.pieceId,pieceName:piece.name,serviceId:f.batchService,serviceName:'Pintura QA',state:'active',savedAt:'QA'}
  p.dictionary.matches=[{operationId:op.sourceId,entry}]
  const b=batchInput(p),next=applyCiliaReviewBatch(p,b.pieces,b.operations,b.selection)!
  assert.equal(next.pieces[row.id]!.reason,b.selection.reason)
  assert.ok(b.batch.operations.find(x=>x.sourceId===op.sourceId)?.remembered)
  p.dictionary.matches[0]!.entry.state='stale'
  assert.equal(ciliaReviewBatches(p,ciliaInitialPieces(p),ciliaInitialOperations(p)).length,0)
 }finally{db.close()}
})
test('catalog-compatible but unconfigured dimension is rejected by native calculation and cannot create a scenario', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {f,preview:p,file}=await fixture(db)
  const unavailable=f.commercial.saveCatalog({kind:'dimensao',name:'Sem etapas QA',serviceId:f.batchService,status:'validado'})
  const catalog=f.commercial.catalogs().items,configuration=f.pricing.get(),state=f.pricing.settings(f.at.id)
  p.reviewCatalog=ciliaReviewCatalog(catalog);p.reviewContext=ciliaReviewContext(catalog,configuration.revision,state.revision)
  for(const row of p.rows)row.operations[0]!.candidates[0]!.dimensions.push({dimensionId:unavailable.id,name:unavailable.name})
  const {pieces,operations,selection}=batchInput(p)
  const next=applyCiliaReviewBatch(p,pieces,operations,{...selection,dimensionId:unavailable.id})!
  assert.equal(next.count,2)
  const r=review(p,next),out=compareCiliaScope(p,r,catalog,configuration,state)
  assert.ok(out.calculation.errors.length);assert.equal(out.calculation.total,null)
  const before=f.scenarios.list(f.at.id)
  assert.throws(()=>new CiliaImportRepository(db).apply(p,readCiliaApplyRequest({...file,review:r,confirmed:true,externalServicesReviewed:false,exclusions:[]})))
  assert.deepEqual(f.scenarios.list(f.at.id),before)
 }finally{db.close()}
})

test('configured preview keeps unconfigured dimension visible but excludes it from batch selection', {skip},async()=>{
 const db=openDatabase(':memory:');try{
  const {f,preview:p}=await fixture(db)
  const unavailable=f.commercial.saveCatalog({kind:'dimensao',name:'Sem etapas QA',serviceId:f.batchService,status:'validado'})
  const catalog=f.commercial.catalogs().items,configuration=f.pricing.get()
  p.reviewCatalog=ciliaReviewCatalog(catalog,configuration.config)
  for(const row of p.rows)row.operations[0]!.candidates[0]!.dimensions.push({dimensionId:unavailable.id,name:unavailable.name})
  const {pieces,operations,batch,selection}=batchInput(p)
  assert.equal(p.reviewCatalog.services.find(s=>s.id===f.batchService)!.dimensions.find(d=>d.id===unavailable.id)!.configurationIssue,'MISSING_STAGES')
  assert.ok(!batch.services.flatMap(s=>s.dimensions).some(d=>d.id===unavailable.id))
  assert.equal(applyCiliaReviewBatch(p,pieces,operations,{...selection,dimensionId:unavailable.id}),null)
  assert.equal(applyCiliaReviewBatch(p,pieces,operations,selection)!.count,2)
  const blocked=structuredClone(configuration.config)
  blocked.services.find(s=>s.serviceId===f.batchService)!.dimensions[0]!.stages=[]
  p.reviewCatalog=ciliaReviewCatalog(catalog,blocked)
  assert.equal(ciliaReviewBatches(p,pieces,operations).length,0)
 }finally{db.close()}
})
