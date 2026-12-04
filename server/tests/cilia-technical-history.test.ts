import test from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewCatalog,ciliaReviewContext} from '../cilia-comparison.ts'
import {ciliaTechnicalEvidence,ciliaDimensionHistory} from '../cilia-technical-history.ts'
import {CiliaImportRepository,readCiliaApplyRequest} from '../cilia-import.ts'
import {CILIA_HOURLY_NATIVE_SERVICES} from '../../shared/cilia-hourly.ts'
import {ciliaHistoryForGroup} from '../../shared/cilia-technical-history.ts'
import type {CiliaTechnicalEvidence} from '../../shared/cilia-technical-history.ts'
import type {CiliaReviewPreview,CiliaScopeReview} from '../../shared/cilia-comparison.ts'
import {xml,upload} from './fixtures/cilia-preview.ts'

const serviceId=CILIA_HOURLY_NATIVE_SERVICES.assembly
function setup(db:ReturnType<typeof openDatabase>){
 const f=commercialFixture(db)
 db.prepare("INSERT INTO catalog_items(id,kind,name,status,source,created_at,updated_at) VALUES(?,'servico','Montagem','validado','operador','qa','qa')").run(serviceId)
 const dim=f.commercial.saveCatalog({kind:'dimensao',name:'M QA',serviceId,status:'validado'}),alt=f.commercial.saveCatalog({kind:'dimensao',name:'G QA',serviceId,status:'validado'})
 const config=f.pricing.get().config,copy=structuredClone(config.services[0]!)
 copy.serviceId=serviceId;copy.dimensions=[{...copy.dimensions[0]!,dimensionId:dim.id},{...copy.dimensions[0]!,dimensionId:alt.id}];config.services.push(copy)
 f.pricing.save({revision:f.pricing.get().revision,config})
 let seq=0
 const newAt=()=>{
  const at=f.atendimentos.create({name:'QA histórico '+(++seq),plate:'ZZZ0Z'+String(seq).padStart(2,'0')})
  f.pricing.saveSettings(at.id,{revision:f.pricing.settings(at.id).revision,tableId:'table',colorId:'color',riskId:'risk',mrId:'mr'})
  return at
 }
 const imports=new CiliaImportRepository(db)
 async function prepare(at:ReturnType<typeof newAt>,number:string,dimensionId=dim.id,quantity='1',hours='2'){
  const bytes=Buffer.from(xml().toString().replace('QA-CILIA','QA-HISTORY-'+number).replace('ZZZ0Z00',at.plate).replace('<hora_remocao_instalacao>2<','<hora_remocao_instalacao>'+hours+'<'))
  const file=upload('xml',bytes),catalog=f.commercial.catalogs().items,configuration=f.pricing.get(),state=f.pricing.settings(at.id),current=f.atendimentos.get(at.id)
  const rawPreview=await consultCiliaPreview(file,catalog,{id:at.id,plate:at.plate,revision:current.revision})
  const preview:CiliaReviewPreview={...rawPreview,reviewCatalog:ciliaReviewCatalog(catalog,configuration.config),reviewContext:ciliaReviewContext(catalog,configuration.revision,state.revision),dictionary:{revision:0,matches:[],learnableOperationIds:[]}}
  const row=preview.rows[0]!,op=row.operations[0]!,pieceId=row.piece.candidates[0]!.pieceId
  const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:current.revision,context:preview.reviewContext,vehicleReviewed:true,assignments:[{rowId:row.id,pieceId,reason:'QA revisão técnica'}],groups:[{operationIds:[op.sourceId],serviceId,dimensionId,quantity,reason:'QA avaliação própria'}],components:[]}
  const raw={...file,review,confirmed:true,externalServicesReviewed:false,exclusions:[]}
  return {preview,catalog,raw,review,row,op,pieceId,apply:(independent=true)=>imports.apply(preview,readCiliaApplyRequest(independent?{...raw,independentGroupAnchors:[op.sourceId]}:raw))}
 }
 const observation=(receiptId:string)=>JSON.parse(String(db.prepare('SELECT audit_json FROM cilia_import_receipts WHERE id=?').get(receiptId)!.audit_json)).technicalEvidence as CiliaTechnicalEvidence
 return {...f,dim,alt,imports,newAt,prepare,observation}
}

test('capture is atomic, immutable, versioned and independent opt-in is backward compatible and strict',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),a=f.newAt(),p=await f.prepare(a,'1')
  for(const bad of [null,true,{},['missing'],[p.op.sourceId,p.op.sourceId]])assert.throws(()=>readCiliaApplyRequest({...p.raw,independentGroupAnchors:bad}),{code:'CILIA_APPLY_INVALID'})
  assert.throws(()=>readCiliaApplyRequest({...p.raw,independentGroupAnchors:[p.op.sourceId],extra:true}),{code:'CILIA_APPLY_INVALID'})
  db.exec("CREATE TRIGGER qa_fail BEFORE INSERT ON cilia_import_receipts BEGIN SELECT RAISE(ABORT,'QA fail'); END;")
  const before=f.scenarios.list(a.id);assert.throws(()=>p.apply(),/QA fail/);assert.deepEqual(f.scenarios.list(a.id),before)
  db.exec('DROP TRIGGER qa_fail')
  const result=p.apply(),data=f.observation(result.receipt.id),g=data.groups[0]!
  assert.equal(data.version,'cilia-technical-evidence-v1')
  assert.equal(g.independentConfirmed,true);assert.equal(g.pieceId,p.pieceId);assert.equal(g.serviceId,serviceId);assert.equal(g.dimensionId,f.dim.id);assert.equal(g.quantity,'1')
  assert.equal(g.evidence.hours,'2');assert.equal(g.evidence.timeCount,1);assert.equal(g.sourceOperations[0]!.reportedHours,'2');assert.equal(g.sourceOperations[0]!.sourceQuantity,'1');assert.equal(g.sourceOperations[0]!.eligibleHours,'2');assert.equal(g.sourceOperations[0]!.kind,'T')
  assert.match(g.signature!,/^[a-f0-9]{64}$/);assert.deepEqual(g.limitations,[])
  assert.ok(!/QA-HISTORY|ZZZ0Z|ASSOCIACAO TESTE|manualCost|grossPrice|"rate"|"amount"|QA avaliação própria/.test(JSON.stringify(data)))
  assert.deepEqual(p.apply(),{receipt:result.receipt,created:false})
  assert.throws(()=>p.apply(false),{code:'CILIA_APPLY_CONFLICT'})
  const q=await f.prepare(f.newAt(),'2'),unmarked=q.apply(false),u=f.observation(unmarked.receipt.id).groups[0]!
  assert.equal(u.independentConfirmed,false)
  assert.deepEqual(f.imports.apply(q.preview,readCiliaApplyRequest({...q.raw,independentGroupAnchors:[]})),{receipt:unmarked.receipt,created:false})
  assert.throws(()=>db.prepare('UPDATE cilia_import_receipts SET audit_json=?').run('{}'),/immutable/)
 }finally{db.close()}
})
test('technical signature ignores source money and operator notes, refuses incomplete scope or time and changed actual source',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),p=await f.prepare(f.newAt(),'1'),link=[{operationIds:[p.op.sourceId],nativeServiceLineId:'qa'}]
  const derive=(preview=p.preview,review=p.review,complete=true)=>ciliaTechnicalEvidence(preview,review,link,p.catalog,'left',complete,[p.op.sourceId]).groups[0]!
  const original=derive(),changed=structuredClone(p.preview)
  changed.rows[0]!.grossPrice='999';changed.rows[0]!.netPrice='999';changed.rows[0]!.operations[0]!.rate='777';changed.rows[0]!.operations[0]!.amount='888'
  assert.deepEqual(derive(changed,{...p.review,groups:p.review.groups.map(g=>({...g,reason:'Diferente'}))}),original)
  changed.rows[0]!.operations[0]!.hours='3';assert.notEqual(derive(changed).signature,original.signature)
  changed.rows[0]!.operations[0]!.hours=null;assert.equal(derive(changed).signature,null);assert.ok(derive(changed).limitations.includes('INCOMPLETE_TIME'))
  changed.rows[0]!.operations[0]!.hours='2';changed.rows[0]!.code=null;assert.ok(derive(changed).limitations.includes('SOURCE_CODE_MISSING'))
  changed.rows[0]!.code=p.row.code;changed.rows[0]!.piece.state='review';assert.ok(derive(changed).limitations.includes('NON_DIRECT_PART'))
  assert.ok(derive(p.preview,p.review,false).limitations.includes('PARTIAL_DOCUMENT'))
  const q={...p.review,groups:p.review.groups.map(g=>({...g,quantity:'2'}))};assert.ok(derive(p.preview,q).limitations.includes('NATIVE_QUANTITY_NOT_UNIT'))
  const omitted=structuredClone(p.preview);omitted.rows.push({...structuredClone(p.row),id:'other-row',operations:[{...p.op,sourceId:'other-op'}]});assert.ok(derive(omitted).limitations.includes('INCOMPLETE_NATIVE_GROUP'))
 }finally{db.close()}
})
test('history requires distinct independent live reviews, unanimous exact signatures, usable current identity and excludes current attendance',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),target=await f.prepare(f.newAt(),'target'),query=(preview=target.preview)=>ciliaDimensionHistory(db,preview,'left')
  const count=()=>db.prepare('SELECT total_changes() n').get()!.n
  assert.deepEqual(query(),[])
  const a=f.newAt(),one=await f.prepare(a,'one'),r1=one.apply(),n=count()
  const h1=query()[0]!;assert.equal(h1.cases,1);assert.equal(h1.state,'insufficient');assert.equal(h1.dimensionId,null);assert.equal(count(),n)
  const revision=await f.prepare(a,'one-revised');revision.apply();assert.equal(query()[0]!.cases,1)
  const unmarked=await f.prepare(f.newAt(),'unmarked');unmarked.apply(false);assert.equal(query()[0]!.cases,1)
  const multi=await f.prepare(f.newAt(),'nonunit',f.dim.id,'2');multi.apply();assert.equal(query()[0]!.cases,1)
  const second=await f.prepare(f.newAt(),'two'),r2=second.apply();assert.equal(query()[0]!.cases,2)
  const third=await f.prepare(f.newAt(),'three');third.apply()
  const stable=query()[0]!;assert.equal(stable.cases,3);assert.equal(stable.state,'consistent');assert.equal(stable.dimensionId,f.dim.id)
  assert.equal(ciliaHistoryForGroup([stable],{pieceId:target.pieceId,serviceId,operationIds:[target.op.sourceId]})?.dimensionId,f.dim.id)
  assert.equal(ciliaHistoryForGroup([stable],{pieceId:'other',serviceId,operationIds:[target.op.sourceId]}),null)
  assert.equal(ciliaHistoryForGroup([stable],{pieceId:target.pieceId,serviceId,operationIds:[target.op.sourceId,'other']}),null)
  assert.equal(query(one.preview)[0]!.cases,2) // both revisions of current attendance excluded
  const changed=structuredClone(target.preview);changed.rows[0]!.operations[0]!.hours='3';assert.deepEqual(query(changed),[])
  const divergent=await f.prepare(f.newAt(),'four',f.alt.id),r4=divergent.apply()
  assert.equal(query()[0]!.cases,4);assert.equal(query()[0]!.state,'divergent');assert.equal(query()[0]!.dimensionId,null)
  const line4=f.observation(r4.receipt.id).groups[0]!.nativeServiceLineId
  db.prepare('UPDATE scenario_service_flags SET enabled=0 WHERE scenario_id=? AND service_id=?').run(r4.receipt.scenarioId,line4)
  assert.equal(query()[0]!.state,'consistent')
  const line2=f.observation(r2.receipt.id).groups[0]!.nativeServiceLineId
  db.prepare("UPDATE diagnosis_services SET quantity='2' WHERE id=?").run(line2)
  assert.equal(query()[0]!.state,'insufficient')
  db.prepare("UPDATE diagnosis_services SET quantity='1' WHERE id=?").run(line2)
  const unavailable=structuredClone(target.preview);unavailable.reviewCatalog.services.find(s=>s.id===serviceId)!.dimensions.find(d=>d.id===f.dim.id)!.configurationIssue='MISSING_STAGES';assert.equal(query(unavailable)[0]!.dimensionId,null)
  const line1=f.observation(r1.receipt.id).groups[0]!.nativeServiceLineId
  assert.ok(line1)
  db.prepare('UPDATE catalog_items SET revision=revision+1 WHERE id=?').run(f.dim.id)
  assert.deepEqual(query(),[])
 }finally{db.close()}
})
