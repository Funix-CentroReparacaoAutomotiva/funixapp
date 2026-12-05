import test from 'node:test'
import assert from 'node:assert/strict'
import {CustomerRepository} from '../customers.ts'
import {ciliaCommercialHistory,ciliaCommercialPartners} from '../cilia-commercial-history.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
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
import {existsSync} from 'node:fs'
import {xml,pdf,pdfReconciledLaborLines,upload} from './fixtures/cilia-preview.ts'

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

test('commercial history validates partner, preserves frozen independent reference, counts latest other attendance once and does not treat issued budget as paid',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),customers=new CustomerRepository(db),org=customers.save({kind:'entity',text:'ASSOCIACAO TESTE'})
  const other=customers.save({kind:'entity',text:'Outro parceiro QA'})
  const bind=(at:ReturnType<typeof f.newAt>)=>{
   const refs=customers.references(at.id)
   customers.saveReferences(at.id,customers.validate({...refs,payer:[{id:org.id,text:org.text,payerType:'Associação'},{id:other.id,text:other.text,payerType:'Particular'},{id:null,text:'Sem cadastro',payerType:'Seguradora'}]}))
   return at
  }
  const target=bind(f.newAt()),partners=ciliaCommercialPartners(customers.references(target.id))
  assert.deepEqual(partners,[{id:org.id,name:org.text,type:'Associação'}])
  const query=(table='table')=>ciliaCommercialHistory(db,target.id,partners,table)
  assert.deepEqual(query(),[])
  const a=bind(f.newAt()),p=await f.prepare(a,'commercial-1')
  const request=(partner=org.id,independent=true)=>readCiliaApplyRequest({...p.raw,commercialPartnerId:partner,independentGroupAnchors:independent?[p.op.sourceId]:[]})
  assert.throws(()=>f.imports.apply(p.preview,request(other.id)),{code:'CILIA_APPLY_INVALID'})
  assert.throws(()=>f.imports.apply(p.preview,request('not-linked')),{code:'CILIA_APPLY_INVALID'})
  assert.equal(f.imports.list(a.id).length,0)
  const first=f.imports.apply(p.preview,request()),saved=first.receipt.commercialEvidence!
  assert.equal(saved.version,'cilia-commercial-evidence-v1');assert.equal(saved.partner?.id,org.id);assert.equal(saved.independentlyReviewed,true);assert.equal(saved.laborPercent,'79.96')
  assert.equal(saved.native.labor,'100.05');assert.equal(saved.source.labor,'80')
  assert.deepEqual(f.imports.apply(p.preview,request()),{receipt:first.receipt,created:false})
  assert.throws(()=>f.imports.apply(p.preview,request(other.id)),{code:'CILIA_APPLY_CONFLICT'})
  const b=new BudgetRepository(db),negotiation={mode:'discount' as const,value:'10',acknowledgeResidual:false}
  const projected=b.preview(a.id,{scenarioId:first.receipt.scenarioId,negotiation})
  const issued=await b.emit(a.id,{scenarioId:first.receipt.scenarioId,negotiation,previewToken:projected.token,idempotencyKey:'qa-cilia-commercial-emission'})
  const receipt=f.imports.list(a.id)[0]!
  assert.deepEqual(receipt.commercialEvidence,saved);assert.equal(receipt.latestIssued?.id,issued.id);assert.equal(receipt.latestIssued?.total,'90.05')
  const second=await f.prepare(bind(f.newAt()),'commercial-2',f.dim.id,'2')
  f.imports.apply(second.preview,readCiliaApplyRequest({...second.raw,commercialPartnerId:org.id,independentGroupAnchors:[second.op.sourceId]}))
  const h=query()[0]!
  assert.equal(h.cases,2);assert.equal(h.comparableCases,2);assert.deepEqual(h.labor,{source:'160',native:'300.15',percent:'53.31'});assert.equal(h.categories[0]!.percent,'53.31')
  assert.deepEqual(query('other-table'),[])
  assert.equal(ciliaCommercialHistory(db,a.id,partners,'table')[0]!.cases,1)
  const revised=await f.prepare(a,'commercial-revised')
  f.imports.apply(revised.preview,readCiliaApplyRequest({...revised.raw,commercialPartnerId:org.id}))
  const latest=query()[0]!;assert.equal(latest.cases,2);assert.equal(latest.comparableCases,1);assert.equal(latest.labor!.native,'200.1')
  const n=db.prepare('SELECT total_changes() n').get()!.n;query();assert.equal(db.prepare('SELECT total_changes() n').get()!.n,n)
 }finally{db.close()}
})

test('PDF labor-only receipt can enter independent partner history when only component acquisition is pending; no total comparison', {skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=setup(db),customers=new CustomerRepository(db),org=customers.save({kind:'entity',text:'Seguradora QA'})
  const bind=(at:ReturnType<typeof f.newAt>)=>{
   const refs=customers.references(at.id)
   customers.saveReferences(at.id,customers.validate({...refs,payer:[{id:org.id,text:org.text,payerType:'Seguradora'}]}))
   return f.atendimentos.get(at.id)
  }
  const a=bind(f.newAt()),b=bind(f.newAt()),partners=ciliaCommercialPartners(customers.references(b.id))
  const file=upload('pdf',pdf(pdfReconciledLaborLines(a.plate,'T 2','80')))
  const catalog=f.commercial.catalogs().items,configuration=f.pricing.get(),state=f.pricing.settings(a.id)
  const p=await consultCiliaPreview(file,catalog,{id:a.id,plate:a.plate,revision:a.revision}),row=p.rows[0]!,op=row.operations[0]!
  const review:CiliaScopeReview={evidenceSha256:p.evidenceSha256,attendanceRevision:a.revision,context:ciliaReviewContext(catalog,configuration.revision,state.revision),vehicleReviewed:true,assignments:[{rowId:row.id,pieceId:row.piece.candidates[0]!.pieceId,reason:'QA'}],groups:[{operationIds:[op.sourceId],serviceId,dimensionId:f.dim.id,quantity:'1',reason:'QA'}],components:[]}
  const request=readCiliaApplyRequest({...file,review,confirmed:true,externalServicesReviewed:false,commercialPartnerId:org.id,independentGroupAnchors:[op.sourceId],exclusions:[{kind:'component',id:row.id,reason:'Cotação pendente'}]})
  const r=f.imports.apply(p,request),e=r.receipt.commercialEvidence!
  assert.equal(r.receipt.scope,'reviewed-partial');assert.equal(e.laborBasis,'pdf-labor-only');assert.equal(e.pdfLabor?.state,'verified');assert.equal(e.laborPercent,'79.96');assert.equal(e.source.workshopNet,null)
  assert.deepEqual(f.imports.apply(p,request),{receipt:r.receipt,created:false})
  const h=ciliaCommercialHistory(db,b.id,partners,'table')[0]!
  assert.equal(h.cases,1);assert.equal(h.comparableCases,1);assert.equal(h.pdfCases,1);assert.equal(h.pdfComparableCases,1);assert.equal(h.labor?.percent,'79.96')
  assert.equal(h.categories[0]!.source,'80')
 }finally{db.close()}
})
