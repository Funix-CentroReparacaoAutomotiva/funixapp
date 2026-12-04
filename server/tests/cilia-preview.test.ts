import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {Readable} from 'node:stream'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {consultCiliaPreview,readCiliaPreviewUpload} from '../cilia-preview.ts'
import {extractCiliaPdfLayout} from '../cilia-pdf-extract.ts'
import {CILIA_UPLOAD_MAX_BYTES,CILIA_SPECIALTY_TITLE_REVIEW,ciliaInitialServiceId} from '../../shared/cilia-preview.ts'
import type {CatalogItem} from '../../shared/commercial.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {createRequestHandler} from '../app.ts'
import {pdf,pdfLines,pdfSummaryLines,xml,upload} from './fixtures/cilia-preview.ts'

const hasPoppler=existsSync('/usr/bin/pdfinfo')&&existsSync('/usr/bin/pdftotext')
const attendance={id:'qa-atendimento',plate:'ZZZ-0Z00',revision:1}
const assembly='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-vmJ3Org23i'
const painting='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-XDTMBmueos'
const item=(id:string,kind:CatalogItem['kind'],name:string,code:string|null=null,serviceId:string|null=null,active=true):CatalogItem=>({id,kind,name,code,serviceId,active,status:'validado',source:'operador',suggestion:false,side:'',revision:1,createdAt:'QA',updatedAt:'QA'})
const catalog=[
 item('qa-hood','peca','Capô','capo'),item(assembly,'servico','Montagem'),item(painting,'servico','Pintura'),
 item('qa-assembly','dimensao','Dimensão montagem',null,assembly),item('qa-paint','dimensao','Dimensão pintura',null,painting),
 item('qa-inactive','dimensao','Inativa',null,painting,false),item('qa-unlinked','dimensao','Não vinculada',null,'other')
]
test('preview upload accepts exactly the bounded canonical contract',()=>{
 assert.deepEqual(readCiliaPreviewUpload(upload('xml',xml())).bytes,xml())
 for(const e of [null,[],{}, {...upload('xml',xml()),canWrite:true},{...upload('xml',xml()),steering:'guess'},{...upload('xml',xml()),format:'txt'},
  {...upload('xml',xml()),fileBase64:'YWJj='},{...upload('xml',xml()),fileBase64:''},upload('pdf',Buffer.alloc(CILIA_UPLOAD_MAX_BYTES+1))]){
  assert.throws(()=>readCiliaPreviewUpload(e),{code:'CILIA_UPLOAD_INVALID'})
 }
})
test('XML preview uses exact source totals, matches plate only as evidence, and exposes linked native candidates',async()=>{
 const r=await consultCiliaPreview(upload('xml',xml()),catalog,attendance)
 assert.equal(r.canWrite,false);assert.equal(r.requiresOperatorReview,true);assert.equal(r.plateComparison,'match');assert.equal(r.financialIntegrity,'verified')
 assert.equal(r.reportedTotals?.global,'280');assert.equal(r.reportedTotals?.workshopNet,'80');assert.equal(r.rows.length,1)
 const row=r.rows[0]!
 assert.equal(row.supplyKind,'partner');assert.equal(row.netPrice,'200');assert.deepEqual(row.piece.candidates,[{pieceId:'qa-hood',code:'capo',name:'Capô'}])
 assert.deepEqual(row.operations.map(o=>[o.kind,o.hours,o.amount]),[['T','2','80']])
 assert.deepEqual(row.operations[0]!.candidates[0]?.dimensions,[{dimensionId:'qa-assembly',name:'Dimensão montagem'}])
 assert.equal((await consultCiliaPreview(upload('xml',xml()),catalog,{...attendance,plate:'ZZZ0Z01'})).plateComparison,'mismatch')
 assert.equal((await consultCiliaPreview(upload('xml',xml()),catalog,{...attendance,plate:''})).plateComparison,'unknown')
})
test('inactive and duplicate identities are not promoted to native candidates',async()=>{
 const r=await consultCiliaPreview(upload('xml',xml()),[...catalog,item('duplicate','peca','Duplicado','capo',null,false),item('qa-assembly','dimensao','Duplicada',null,assembly)],attendance)
 assert.equal(r.rows[0]!.piece.candidates.length,0)
 assert.equal(r.rows[0]!.operations[0]!.candidates[0]!.dimensions.length,0)
})
test('native PDF extraction and preview preserve missing price, hours, and unverified identity; only linked dimensions', {skip:!hasPoppler},async()=>{
 const r=await consultCiliaPreview(upload('pdf',pdf()),catalog,attendance)
 assert.equal(r.format,'pdf');assert.equal(r.plateComparison,'unknown');assert.equal(r.identity,null);assert.equal(r.financialIntegrity,'not-verified')
 assert.equal(r.reportedTotals,null);assert.equal(r.pdfFinancial?.state,'unavailable');assert.equal(r.rows.length,1);assert.equal(r.unresolved.length,0)
 const row=r.rows[0]!
 assert.equal(row.name,'CAPÔ');assert.equal(row.netPrice,null);assert.equal(row.grossPrice,null)
 assert.equal(row.operations[0]!.hours,'0.80');assert.equal(row.operations[0]!.amount,null)
 assert.deepEqual(row.operations[0]!.candidates[0]?.dimensions,[{dimensionId:'qa-paint',name:'Dimensão pintura'}])
 assert.equal(r.canWrite,false);assert.equal(r.evidenceSha256.length,64)
})
test('native PDF summary is independently reconciled without certifying rows, plate, or amounts', {skip:!hasPoppler},async()=>{
 const r=await consultCiliaPreview(upload('pdf',pdf([...pdfLines(),...pdfSummaryLines()])),catalog,attendance)
 assert.equal(r.pdfFinancial?.state,'summary-verified',JSON.stringify(r.pdfFinancial?.issues))
 assert.equal(r.pdfFinancial?.values.labor,'700.00');assert.equal(r.pdfFinancial?.values.netTotal,'800.00')
 assert.equal(r.reportedTotals,null);assert.equal(r.financialIntegrity,'not-verified');assert.equal(r.identity,null);assert.equal(r.plateComparison,'unknown')
 assert.equal(r.rows.length,1);assert.equal(r.rows[0]!.operations[0]!.amount,null);assert.equal(r.canWrite,false)
})
test('title hypotheses never preselect even a unique usable service in scope editor drafts',async()=>{
 const p=await consultCiliaPreview(upload('xml',xml()),catalog,attendance),op=p.rows[0]!.operations[0]!
 const services=[{id:assembly}]
 assert.equal(ciliaInitialServiceId(op,services),assembly)
 assert.equal(ciliaInitialServiceId({...op,issues:[CILIA_SPECIALTY_TITLE_REVIEW]},services),'')
 assert.equal(ciliaInitialServiceId(op,[]),'')
 assert.equal(ciliaInitialServiceId({...op,candidates:[...op.candidates,...op.candidates]},services),'')
})
test('native PDF T/R&I preview retains unknown specialty and proposes a service without preselection', {skip:!hasPoppler},async()=>{
 const file=pdf(pdfLines().map(l=>l.replace('P 0,80','T 0,80')))
 const r=await consultCiliaPreview(upload('pdf',file),catalog,attendance)
 const row=r.rows[0]!,operation=row.operations[0]!
 assert.equal(row.removalKind,null);assert.equal(operation.kind,'T');assert.equal(operation.hours,'0.80')
 assert.equal(operation.amount,null);assert.equal(operation.rate,null)
 assert.deepEqual(operation.candidates,[{serviceId:assembly,name:'Montagem',dimensions:[{dimensionId:'qa-assembly',name:'Dimensão montagem'}]}])
 assert.ok(operation.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW));assert.equal(ciliaInitialServiceId(operation,[{id:assembly}]),'')
 assert.equal(r.requiresOperatorReview,true);assert.equal(r.canWrite,false)
})
test('PDF rejects malformed, over-page-limit and textless input without source diagnostics', {skip:!hasPoppler},async()=>{
 await assert.rejects(()=>extractCiliaPdfLayout(Buffer.from('not PDF')),{code:'CILIA_PDF_INVALID'})
 await assert.rejects(()=>extractCiliaPdfLayout(Buffer.from('%PDF-1.4\nsecret synthetic content')),{code:'CILIA_PDF_INVALID'})
 await assert.rejects(()=>extractCiliaPdfLayout(pdf(undefined,31)),{code:'CILIA_PDF_INVALID'})
 await assert.rejects(()=>extractCiliaPdfLayout(pdf([])),{code:'CILIA_PDF_NO_TEXT'})
})
test('PDF extraction is bounded to one concurrent job and clears the gate after completion', {skip:!hasPoppler},async()=>{
 const pending=extractCiliaPdfLayout(pdf())
 await assert.rejects(()=>extractCiliaPdfLayout(pdf()),{code:'CILIA_PDF_BUSY'})
 assert.match(await pending,/OPERACOES/)
 assert.match(await extractCiliaPdfLayout(pdf()),/OPERACOES/)
})
const origin='http://localhost:5173',password='qa-cilia-preview-login'
function harness(enabled:boolean,applyEnabled=false){
 const db=openDatabase(':memory:'),repo=new AtendimentoRepository(db),at=repo.create({name:'QA Cilia',plate:'ZZZ0Z00'})
 const handler=createRequestHandler({atendimentos:repo,password,origin,ciliaPreviewEnabled:enabled,ciliaApplyEnabled:applyEnabled})
 const request=async(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>{
  const req=Object.assign(Readable.from(body===undefined?[]:[JSON.stringify(body)]),{url:path,method,headers:Object.fromEntries(new Headers(headers)),socket:{remoteAddress:'127.0.0.1'}}) as unknown as IncomingMessage
  let code=200,result='',responseHeaders=new Headers()
  const res={setHeader(k:string,v:string){responseHeaders.set(k,v)},writeHead(c:number){code=c},end(v:string){result=v}} as unknown as ServerResponse
  await handler(req,res)
  return {status:code,body:JSON.parse(result),headers:responseHeaders}
 }
 const login=async()=>{const r=await request('/api/session','POST',{Origin:origin,'Content-Type':'application/json'},{password});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!}
 const path='/api/atendimentos/'+at.id+'/importar-cilia'
 return {db,repo,at,request,login,path}
}
test('scenario application has an independent default-off gate and strict auth/origin, and is idempotent',async()=>{
 const disabled=harness(true),h=harness(true,true)
 try{
  const dCookie=await disabled.login();assert.equal((await disabled.request(disabled.path+'/aplicar','POST',{Cookie:dCookie,Origin:origin,'Content-Type':'application/json'},{})).body.error.code,'CILIA_APPLY_DISABLED')
  const {commercialFixture}=await import('./fixtures/commercial.ts'),f=commercialFixture(h.db)
  f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
  const path='/api/atendimentos/'+f.at.id+'/importar-cilia',Cookie=await h.login(),headers={Cookie,Origin:origin,'Content-Type':'application/json'}
  assert.equal((await h.request(path,'GET',{Cookie})).body.canApply,true)
  const file=upload('xml',xml()),p=(await h.request(path,'POST',headers,file)).body
  const req={...file,review:{evidenceSha256:p.evidenceSha256,attendanceRevision:p.attendance.revision,context:p.reviewContext,vehicleReviewed:true,assignments:[{rowId:p.rows[0].id,pieceId:p.rows[0].piece.candidates[0].pieceId,reason:'QA'}],groups:[{operationIds:[p.rows[0].operations[0].sourceId],serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',reason:'QA'}],components:[]},confirmed:true,externalServicesReviewed:false,exclusions:[]}
  assert.equal((await h.request(path+'/aplicar','POST',{},req)).status,401)
  assert.equal((await h.request(path+'/aplicar','POST',{...headers,Origin:'https://example.invalid'},req)).status,403)
  assert.equal((await h.request(path+'/aplicar','POST',headers,{...req,confirmed:false})).status,422)
  assert.equal((await h.request(path+'/recibos','GET',{Cookie})).body.length,0)
  const r=await h.request(path+'/aplicar','POST',headers,req);assert.equal(r.status,201,JSON.stringify(r.body));assert.equal(r.body.receipt.originalTotal,'100.05');assert.equal(r.body.created,true)
  const retry=await h.request(path+'/aplicar','POST',headers,req);assert.equal(retry.status,200);assert.deepEqual(retry.body,{receipt:r.body.receipt,created:false})
  assert.deepEqual((await h.request(path+'/recibos','GET',{Cookie})).body,[r.body.receipt])
  assert.equal((await h.request(path+'/aplicar','POST',headers,{...req,review:{...req.review,groups:[{...req.review.groups[0],quantity:'2'}]}})).status,409)
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM budget_versions').get()!.n,0)
  assert.equal(f.scenarios.list(f.at.id).length,2)
 }finally{disabled.db.close();h.db.close()}
})
test('operator route is authenticated, opt-in, same-origin, and never writes to the database',async()=>{
 const h=harness(true)
 try{
  assert.equal((await h.request(h.path)).status,401)
  const Cookie=await h.login(),headers={Cookie,Origin:origin,'Content-Type':'application/json'}
  const cap=await h.request(h.path,'GET',{Cookie})
  assert.deepEqual(cap.body,{enabled:true,maxBytes:CILIA_UPLOAD_MAX_BYTES,canWrite:false})
  assert.equal((await h.request(h.path,'POST',{...headers,Origin:'http://example.invalid'},upload('xml',xml()))).status,403)
  assert.equal((await h.request(h.path,'POST',{Cookie,Origin:origin},upload('xml',xml()))).status,415)
  assert.equal((await h.request(h.path,'PUT',headers,upload('xml',xml()))).status,405)
  assert.equal((await h.request(h.path+'?write=true','POST',headers,upload('xml',xml()))).status,400)
  assert.equal((await h.request('/api/atendimentos/not-found/importar-cilia','POST',headers,upload('xml',xml()))).status,404)
  const before=h.db.prepare('SELECT total_changes() AS n').get()!.n
  const r=await h.request(h.path,'POST',headers,upload('xml',xml()))
  assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.canWrite,false)
  assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.body.attendance.id,h.at.id)
  if(hasPoppler){const p=await h.request(h.path,'POST',headers,upload('pdf',pdf()));assert.equal(p.status,200);assert.equal(p.body.rows.length,1)}
  assert.equal(h.db.prepare('SELECT total_changes() AS n').get()!.n,before)
  assert.deepEqual(h.repo.get(h.at.id),h.at)
 }finally{h.db.close()}
})
test('authenticated preview carries current native dimension recommendation without mutating the attendance or catalog',async()=>{
 const h=harness(true)
 try{
  const {commercialFixture}=await import('./fixtures/commercial.ts'),f=commercialFixture(h.db)
  h.db.prepare("INSERT INTO catalog_items(id,kind,name,status,source,created_at,updated_at) VALUES(?,'servico','Montagem','validado','operador','qa','qa')").run(assembly)
  const dim=f.commercial.saveCatalog({kind:'dimensao',name:'M QA',serviceId:assembly,status:'validado'})
  const diag=f.commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico QA',status:'validado'})
  const config=f.pricing.get().config,copy=structuredClone(config.services[0]!)
  copy.serviceId=assembly;copy.dimensions[0]!.dimensionId=dim.id;config.services.push(copy)
  f.pricing.save({revision:f.pricing.get().revision,config})
  h.db.prepare("INSERT INTO diagnosis_recommendations(id,source_table,source_row_id,diagnosis_id,intensity,service_id,dimension_id,selected_by_default,status,reason) VALUES('qa-ref','qa','qa',?,'moderado',?,?,1,'valid',NULL)").run(diag.id,assembly,dim.id)
  const Cookie=await h.login(),headers={Cookie,Origin:origin,'Content-Type':'application/json'}
  const before=h.db.prepare('SELECT total_changes() n').get()!.n
  const r=await h.request(h.path,'POST',headers,upload('xml',xml()))
  assert.equal(r.status,200);assert.equal(r.body.canWrite,false)
  assert.deepEqual(r.body.dimensionReference.diagnoses,[{id:diag.id,name:diag.name}])
  assert.deepEqual(r.body.dimensionReference.sets,[{diagnosisId:diag.id,intensity:'moderado',rules:[{id:'qa-ref',sourceRowId:'qa',sourceTable:'qa',serviceId:assembly,dimensionId:dim.id,selectedByDefault:true}]}])
  assert.deepEqual(r.body.dimensionHistory,[])
  assert.equal(h.db.prepare('SELECT total_changes() n').get()!.n,before)
 }finally{h.db.close()}
})
test('disabled capability never accepts a file',async()=>{
 const h=harness(false)
 try{
  const Cookie=await h.login()
  assert.equal((await h.request(h.path,'GET',{Cookie})).body.enabled,false)
  const r=await h.request(h.path,'POST',{Cookie,Origin:origin,'Content-Type':'application/json'},upload('xml',xml()))
  assert.equal(r.status,403);assert.equal(r.body.error.code,'CILIA_PREVIEW_DISABLED')
 }finally{h.db.close()}
})

test('authenticated comparison re-reads original bytes and current pricing, never persists a scenario',async()=>{
 const h=harness(true)
 try{
  const {commercialFixture}=await import('./fixtures/commercial.ts')
  const f=commercialFixture(h.db);f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
  const path='/api/atendimentos/'+f.at.id+'/importar-cilia'
  const Cookie=await h.login(),headers={Cookie,Origin:origin,'Content-Type':'application/json'}
  const file=upload('xml',xml())
  const before=h.db.prepare('SELECT total_changes() AS n').get()!.n
  const p=await h.request(path,'POST',headers,file)
  assert.equal(p.status,200);const src=p.body
  const req={...file,review:{evidenceSha256:src.evidenceSha256,attendanceRevision:src.attendance.revision,context:src.reviewContext,vehicleReviewed:true,
   assignments:[{rowId:src.rows[0].id,pieceId:src.rows[0].piece.candidates[0].pieceId,reason:'Revisado'}],
   groups:[{operationIds:[src.rows[0].operations[0].sourceId],serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',reason:'Equivalência técnica sintética'}],components:[]}}
  assert.equal((await h.request(path+'/comparar','POST',{},req)).status,401)
  assert.equal((await h.request(path+'/comparar','POST',{...headers,Origin:'https://example.invalid'},req)).status,403)
  const r=await h.request(path+'/comparar','POST',headers,req)
  assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.calculation.total,'100.05');assert.equal(r.body.canWrite,false)
  const optimization={...req,alternativesReviewed:true,alternatives:[{groupIndex:0,options:[{serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'0.8',reason:'Equivalência QA'}]}]}
  assert.equal((await h.request(path+'/otimizar','POST',{},optimization)).status,401)
  assert.equal((await h.request(path+'/otimizar','POST',{...headers,Origin:'https://example.invalid'},optimization)).status,403)
  const optimized=await h.request(path+'/otimizar','POST',headers,optimization)
  assert.equal(optimized.status,410,JSON.stringify(optimized.body));assert.equal(optimized.body.error.code,'CILIA_OPTIMIZATION_RETIRED')
  assert.equal(h.db.prepare('SELECT total_changes() AS n').get()!.n,before)
  assert.equal((await h.request(path+'/comparar','POST',headers,{...req,review:{...req.review,evidenceSha256:'0'.repeat(64)}})).status,409)
  f.pricing.saveSettings(f.at.id,{revision:f.pricing.settings(f.at.id).revision,mrPercent:'5'})
  assert.equal((await h.request(path+'/comparar','POST',headers,req)).status,409)
  assert.equal((await h.request(path+'/otimizar','POST',headers,optimization)).status,410)
 }finally{h.db.close()}
})

test('dictionary memorize explicitly persists only verified mapping; next document reuses it, and revocation removes the suggestion',async()=>{
 const h=harness(true)
 try{
  const {commercialFixture}=await import('./fixtures/commercial.ts')
  const f=commercialFixture(h.db);f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
  const path='/api/atendimentos/'+f.at.id+'/importar-cilia'
  const Cookie=await h.login(),headers={Cookie,Origin:origin,'Content-Type':'application/json'}
  const file=upload('xml',xml()),p=(await h.request(path,'POST',headers,file)).body
  const op=p.rows[0].operations[0].sourceId
  assert.deepEqual(p.dictionary,{revision:0,learnableOperationIds:[op],matches:[]})
  const review={evidenceSha256:p.evidenceSha256,attendanceRevision:p.attendance.revision,context:p.reviewContext,vehicleReviewed:true,
   assignments:[{rowId:p.rows[0].id,pieceId:p.rows[0].piece.candidates[0].pieceId,reason:'Simulação sintética'}],
   groups:[{operationIds:[op],serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',reason:'Justificativa privada sintética'}],components:[]}
  const req={...file,review,rememberReviewed:true,dictionaryRevision:0,operationIds:[op]}
  const tables=['atendimentos','diagnosis_items','diagnosis_services','scenarios','budget_versions','pricing_configuration']
  const snapshot=()=>tables.map(t=>h.db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())
  const before=snapshot()
  for(const [invalidReq,status] of [[{...req,rememberReviewed:false},422],[{...req,operationIds:['absent']},422],[{...req,dictionaryRevision:3},409],[{...req,review:{...review,evidenceSha256:'0'.repeat(64)}},409],[{...req,price:'80'},422]] as const)
   assert.equal((await h.request(path+'/memorizar','POST',headers,invalidReq)).status,status)
  assert.equal((await h.request(path+'/memorizar','POST',{},req)).status,401)
  assert.equal((await h.request(path+'/memorizar','POST',{...headers,Origin:'http://example.invalid'},req)).status,403)
  const saved=await h.request(path+'/memorizar','POST',headers,req)
  assert.equal(saved.status,200,JSON.stringify(saved.body));assert.deepEqual(saved.body,{saved:1,unchanged:0,revision:1,canWriteBudget:false})
  const event=h.db.prepare('SELECT * FROM cilia_dictionary_events').get()!
  assert.equal(event.piece_id,review.assignments[0]!.pieceId);assert.equal(event.service_id,f.service.id)
  for(const secret of ['QA-CILIA','ZZZ0Z00','CAPÔ','QA-1','Justificativa privada sintética',f.dimension.id])assert.ok(!JSON.stringify(event).includes(secret))
  assert.equal((await h.request(path+'/memorizar','POST',headers,req)).status,409)
  assert.deepEqual((await h.request(path+'/memorizar','POST',headers,{...req,dictionaryRevision:1})).body,{saved:0,unchanged:1,revision:1,canWriteBudget:false})
  const file2=upload('xml',Buffer.from(xml().toString().replace('QA-CILIA','QA-NEW-CILIA')))
  const reused=(await h.request(path,'POST',headers,file2)).body
  assert.notEqual(reused.evidenceSha256,p.evidenceSha256);assert.equal(reused.dictionary.matches[0].entry.serviceId,f.service.id)
  assert.equal(reused.dictionary.matches[0].entry.state,'active');assert.equal(reused.rows[0].operations[0].candidates.length,p.rows[0].operations[0].candidates.length)
  assert.equal((await h.request(path,'POST',headers,{...file2,steering:'right'})).body.dictionary.matches.length,0)
  assert.equal((await h.request(path,'POST',headers,{...file2,steering:'unknown'})).body.dictionary.learnableOperationIds.length,0)
  const list=(await h.request(path+'/dicionario','GET',{Cookie})).body
  assert.equal(list.revision,1);assert.equal(list.entries.length,1)
  assert.equal((await h.request(path+'/revogar','POST',headers,{id:1,revision:1,confirmed:false})).status,422)
  assert.equal((await h.request(path+'/revogar','POST',headers,{id:1,revision:0,confirmed:true})).status,409)
  assert.equal((await h.request(path+'/revogar','POST',headers,{id:1,revision:1,confirmed:true})).status,200)
  assert.equal((await h.request(path,'POST',headers,file2)).body.dictionary.matches.length,0)
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM cilia_dictionary_events').get()!.n,2)
  assert.deepEqual(snapshot(),before)
 }finally{h.db.close()}
})

test('authenticated Cilia preview exposes only the scoped immutable issued groups for the matching vehicle',async()=>{
 const h=harness(true)
 try{
  const {commercialFixture}=await import('./fixtures/commercial.ts'),{BudgetRepository}=await import('./fixtures/budget-renderer.ts'),f=commercialFixture(h.db)
  const at=f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
  const budgets=new BudgetRepository(h.db),request={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
  const base=budgets.preview(at.id,request)
  await budgets.emit(at.id,{...request,previewToken:base.token,idempotencyKey:'qa-issued-scope-0001'})
  const snapshot=h.db.prepare('SELECT * FROM budget_versions').all()
  const path='/api/atendimentos/'+at.id+'/importar-cilia',headers={Cookie:await h.login(),Origin:origin,'Content-Type':'application/json'},file=upload('xml',xml())
  const r=await h.request(path,'POST',headers,file)
  assert.equal(r.status,200)
  assert.equal(r.body.issuedScopes.versions.length,1)
  const issued=r.body.issuedScopes.versions[0]
  assert.equal(issued.state,'read');assert.equal(issued.groups.length,1)
  assert.equal(issued.groups[0].pieceId,f.item.pieceId);assert.equal(issued.groups[0].serviceId,f.service.id)
  assert.deepEqual(Object.keys(issued.groups[0]).sort(),['lineCount','pieceId','pieceName','serviceId','serviceName'])
  const wrong=await h.request(path,'POST',headers,upload('xml',Buffer.from(xml().toString().replace('ZZZ0Z00','ZZZ0Z01'))))
  assert.equal(wrong.status,200);assert.equal(wrong.body.plateComparison,'mismatch');assert.equal(wrong.body.issuedScopes,undefined)
  assert.deepEqual(h.db.prepare('SELECT * FROM budget_versions').all(),snapshot)
 }finally{h.db.close()}
})
