import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {createRequestHandler} from '../app.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ciliaBatchFixture} from './fixtures/cilia-batch.ts'
import {pdf,pdfReconciledLaborLines,pdfLaborOnlyLines,upload} from './fixtures/cilia-preview.ts'
import {createCiliaImportSchema} from '../cilia-import.ts'
import {CiliaDictionaryRepository,createCiliaDictionarySchema} from '../cilia-dictionary.ts'
import {consultCiliaPreview,readCiliaDocument} from '../cilia-preview.ts'
import {createCiliaCentral} from '../cilia-central.ts'
import {readCiliaReviewRequest} from '../cilia-validation.ts'
import {ciliaReviewContext} from '../cilia-comparison.ts'
import type {CiliaScopeReview} from '../../shared/cilia-comparison.ts'
import type {CiliaValidation} from '../../shared/cilia-validation.ts'

const password='synthetic-cilia-password-123'
const path='/api/central-validacao-cilia'
function harness(enabled:boolean,origin='https://hml.funix.com.br',dictionary=false,remember=false,scenario=false){
 const db=openDatabase(':memory:',52)
 const f=ciliaBatchFixture(db)
 if(dictionary)createCiliaDictionarySchema(db)
 if(scenario)createCiliaImportSchema(db)
 const handler=createRequestHandler({atendimentos:new AtendimentoRepository(db),password,origin,ciliaPreviewEnabled:enabled,ciliaDictionaryEnabled:dictionary,ciliaDictionaryRememberEnabled:remember,ciliaScenarioEnabled:scenario})
 async function request(url:string,method='GET',body?:unknown,cookie?:string,requestOrigin=origin){
  const req=Object.assign(Readable.from(body===undefined?[]:[JSON.stringify(body)]),{url,method,headers:{origin:requestOrigin,'content-type':'application/json',...(cookie?{cookie}:{})},socket:{remoteAddress:'127.0.0.1'}}) as unknown as IncomingMessage
  const headers=new Headers();let status=200,output=''
  await handler(req,{setHeader(name:string,value:string){headers.set(name,value)},writeHead(value:number){status=value},end(value:string){output=value}} as unknown as ServerResponse)
  return new Response(output,{status,headers})
 }
 async function login(){const r=await request('/api/session','POST',{password});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!}
 function fingerprint(){const hash=createHash('sha256');for(const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()){const name=String(row.name);hash.update(name);hash.update(JSON.stringify(db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all().map(row=>JSON.stringify(row)).sort()))}return hash.digest('hex')}
 return {db,f,request,login,fingerprint}
}
test('Central V52 authenticates, estimates, negotiates and recalculates without database writes',async()=>{
 const h=harness(true)
 try{
  const cookie=await h.login(),before=h.fingerprint(),file=upload('pdf',pdf(pdfReconciledLaborLines()))
  assert.equal((await h.request(path)).status,401)
  assert.equal((await h.request(path,'POST',file,cookie,'https://invalid.example')).status,403)
  const capability=await h.request(path,'GET',undefined,cookie)
  assert.equal(capability.status,200);assert.equal((await capability.json()).canWrite,false)
  assert.equal((await h.request(path,'POST',{},cookie)).status,422)
  const response=await h.request(path,'POST',file,cookie);assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation,group=result.pieces[0]!.services[0]!
  assert.equal(group.selection?.origin,'estimated');assert.equal(result.negotiation.original,'100.05');assert.equal(result.negotiation.final,'40')
  const body={...file,evidenceSha256:result.evidenceSha256,context:result.context,dimensions:{[group.key]:{dimensionId:h.f.batchDimension,quantity:'2'}}}
  const edited=await h.request(path,'POST',body,cookie);assert.equal(edited.status,200)
  const next=await edited.json() as CiliaValidation;assert.equal(next.negotiation.original,'200.1');assert.equal(next.negotiation.final,'40')
  assert.equal((await h.request(path,'POST',{...body,evidenceSha256:'0'.repeat(64)},cookie)).status,409)
  assert.equal((await h.request(path,'PATCH',body,cookie)).status,405)
  assert.equal(h.fingerprint(),before)
 }finally{h.db.close()}
})
test('Central gate stays disabled by default and rejects other origins even when requested',async()=>{
 for(const [enabled,origin] of [[false,'https://hml.funix.com.br'],[false,'https://app.funix.com.br'],[true,'https://funix.com.br'],[true,'https://other.example']] as const){
  const h=harness(enabled,origin)
  try{const cookie=await h.login();assert.equal((await (await h.request(path,'GET',undefined,cookie)).json()).enabled,false);assert.equal((await h.request(path,'POST',{},cookie)).status,403)}finally{h.db.close()}
 }
})

test('Official production origin permits preview independently of dictionary and scenario flags',async()=>{
 const h=harness(true,'https://app.funix.com.br',false,false,false)
 try{
  const file=upload('pdf',pdf(laborOnlyLines())),cookie=await h.login(),before=h.fingerprint()
  assert.equal((await h.request(path)).status,401)
  assert.equal((await h.request(path,'POST',file)).status,401)
  assert.equal((await h.request(path,'POST',file,cookie,'https://invalid.example')).status,403)
  const capability=await h.request(path,'GET',undefined,cookie)
  assert.equal(capability.status,200)
  const cap=await capability.json()
  assert.equal(cap.enabled,true)
  for(const key of ['canWrite','dictionaryAvailable','dictionaryCanRemember','scenarioAvailable'])assert.equal(cap[key],false)
  const response=await h.request(path,'POST',{...file,attendanceId:h.f.at.id},cookie)
  assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation
  assert.equal(result.negotiation.original,'100.05')
  assert.equal(result.negotiation.final,'40')
  assert.equal(result.attendance?.plateComparison,'match')
  const body={...file,attendanceId:h.f.at.id,reviewAttendanceId:h.f.at.id,attendanceRevision:result.attendance!.revision,context:result.context,evidenceSha256:result.evidenceSha256,dictionaryRevision:0,reviewSteering:'left'}
  assert.equal((await h.request(path,'POST',{...body,createConfirmed:true},cookie)).status,422)
  assert.equal((await h.request(path+'/criar-cenario','POST',{...body,createConfirmed:true},cookie)).status,403)
  assert.equal((await h.request(path+'/memorizar','POST',{...body,rememberReviewed:true,rememberOperationIds:[result.pieces[0]!.services[0]!.rows[0]!.operations[0]!.id]},cookie)).status,403)
  assert.equal((await h.request(path,'PATCH',body,cookie)).status,405)
  assert.equal(h.fingerprint(),before)
 }finally{h.db.close()}
})

test('Production all capabilities are opt-in and retain authentication and origin checks',async()=>{
 for(const [enabled,origin,expected] of [[false,'https://app.funix.com.br',false],[true,'https://invalid.example',false],[true,'https://app.funix.com.br',true]] as const){
  const h=harness(enabled,origin,true,true,true)
  try{
   const cookie=await h.login(),before=h.fingerprint()
   const capability=await h.request(path,'GET',undefined,cookie)
   assert.equal(capability.status,200)
   const cap=await capability.json()
   for(const key of ['enabled','dictionaryAvailable','dictionaryCanRemember','scenarioAvailable'])assert.equal(cap[key],expected)
   assert.equal(cap.canWrite,false)
   for(const endpoint of [path,path+'/memorizar',path+'/criar-cenario']){
    assert.equal((await h.request(endpoint,'POST',{})).status,401)
    assert.equal((await h.request(endpoint,'POST',{},cookie,'https://external.example')).status,403)
    if(!expected)assert.equal((await h.request(endpoint,'POST',{},cookie)).status,403)
   }
   assert.equal(h.fingerprint(),before)
  }finally{h.db.close()}
 }
})

function laborOnlyLines(){return pdfLaborOnlyLines()}
for(const origin of ['https://hml.funix.com.br','https://app.funix.com.br']){
test(`Central reuses confirmed dictionary entries only for the matching steering and revision (${origin})`,async()=>{
 const h=harness(true,origin,true)
 try{
  const file=upload('pdf',pdf(pdfReconciledLaborLines()))
  const catalog=h.f.commercial.catalogs().items,configuration=h.f.pricing.get()
  const preview=await consultCiliaPreview(file,catalog,{id:'cilia-validation',plate:'',revision:0})
  const row=preview.rows[0]!,op=row.operations[0]!,hood=catalog.find(p=>p.code==='capo')!
  const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:0,context:ciliaReviewContext(catalog,configuration.revision,0),vehicleReviewed:true,
   assignments:[{rowId:row.id,pieceId:hood.id,reason:'QA conferida'}],groups:[{operationIds:[op.sourceId],serviceId:h.f.service.id,dimensionId:h.f.dimension.id,quantity:'1',reason:'QA conferida'}],components:[]}
  const dictionary=new CiliaDictionaryRepository(h.db)
  assert.equal(dictionary.remember(preview,'left',review,[op.sourceId],0,catalog).saved,1)
  const cookie=await h.login(),before=h.fingerprint()
  const response=await h.request(path,'POST',file,cookie);assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation
  assert.equal(result.dictionary?.reused,1)
  assert.equal(result.pieces[0]!.services[0]!.serviceId,h.f.service.id)
  const other=await h.request(path,'POST',{...file,steering:'right'},cookie);assert.equal(other.status,200)
  assert.equal((await other.json()).dictionary.reused,0)
  assert.equal(h.fingerprint(),before)
  const edit={...file,context:result.context,evidenceSha256:result.evidenceSha256,dictionaryRevision:1,reviewSteering:'left'}
  assert.equal((await h.request(path,'POST',edit,cookie)).status,200)
  dictionary.revoke(1,1)
  assert.equal((await h.request(path,'POST',edit,cookie)).status,409)
 }finally{h.db.close()}
})

test(`Central learns only explicitly corrected and selected mappings with independent permission (${origin})`,async()=>{
 const h=harness(true,origin,true,true)
 try{
  const file=upload('pdf',pdf(pdfReconciledLaborLines())),cookie=await h.login()
  const initial=await (await h.request(path,'POST',file,cookie)).json() as CiliaValidation
  const op=initial.pieces[0]!.services[0]!.rows[0]!.operations[0]!
  const token={...file,context:initial.context,evidenceSha256:initial.evidenceSha256,dictionaryRevision:0,reviewSteering:'left'}
  const body={...token,corrections:{pieces:{},services:{[op.id]:h.f.service.id}}}
  const adjusted=await h.request(path,'POST',body,cookie);assert.equal(adjusted.status,200)
  assert.deepEqual((await adjusted.json()).dictionary.learnableOperationIds,[op.id])
  const dict=new CiliaDictionaryRepository(h.db)
  const intent={rememberReviewed:true,rememberOperationIds:[op.id]}
  assert.equal((await h.request(path+'/memorizar','POST',{...token,...intent},cookie)).status,422)
  assert.equal((await h.request(path,'POST',{...body,...intent},cookie)).status,422)
  assert.equal(dict.snapshot(h.f.commercial.catalogs().items).revision,0)
  const saved=await h.request(path+'/memorizar','POST',{...body,...intent},cookie)
  assert.equal(saved.status,200);assert.equal((await saved.json()).dictionary.saved,1)
  assert.equal(dict.snapshot(h.f.commercial.catalogs().items).entries.length,1)
  assert.equal((await h.request(path+'/memorizar','POST',{...body,...intent},cookie)).status,409)
  const next=await (await h.request(path,'POST',file,cookie)).json() as CiliaValidation
  assert.equal(next.dictionary?.reused,1)
  assert.equal(next.pieces[0]!.services[0]!.serviceId,h.f.service.id)
 }finally{h.db.close()}
 const blocked=harness(true,origin,true,false)
 try{const cookie=await blocked.login();assert.equal((await blocked.request(path+'/memorizar','POST',{},cookie)).status,403)}finally{blocked.db.close()}
})

test(`Linked Cilia simulation uses the actual attendance settings, rejects mismatched plate and stale scope (${origin})`,async()=>{
 const h=harness(true,origin)
 try{
  const a=h.f.at,cookie=await h.login(),file=upload('pdf',pdf(pdfReconciledLaborLines()))
  const configuration=h.f.pricing.get()
  h.f.pricing.save({revision:configuration.revision,config:{...configuration.config,tables:[...configuration.config.tables,{id:'linked-qa',name:'Tabela vinculada QA',factor:'2'}]}})
  h.f.pricing.saveSettings(a.id,{revision:h.f.pricing.settings(a.id).revision,tableId:'linked-qa'})
  const before=h.fingerprint()
  const response=await h.request(path,'POST',{...file,attendanceId:a.id},cookie)
  assert.equal(response.status,200)
  const linked=await response.json() as CiliaValidation
  assert.equal(linked.attendance?.id,a.id)
  assert.equal(linked.attendance?.plateComparison,'match')
  assert.equal(linked.tableName,'Tabela vinculada QA')
  assert.equal(linked.negotiation.original,'200.05')
  assert.equal(linked.context.settingsRevision,h.f.pricing.settings(a.id).revision)
  assert.equal((await h.request(path,'POST',{...upload('pdf',pdf(pdfReconciledLaborLines('AAA-1A11'))),attendanceId:a.id},cookie)).status,422)
  const token={...file,attendanceId:a.id,reviewAttendanceId:a.id,attendanceRevision:linked.attendance!.revision,context:linked.context,evidenceSha256:linked.evidenceSha256}
  assert.equal((await h.request(path,'POST',token,cookie)).status,200)
  assert.equal(h.fingerprint(),before)
  h.f.pricing.saveSettings(a.id,{revision:h.f.pricing.settings(a.id).revision,tableId:'table'})
  const changed=h.fingerprint()
  assert.equal((await h.request(path,'POST',token,cookie)).status,409)
  assert.equal(h.fingerprint(),changed)
 }finally{h.db.close()}
})

// Same synthetic reconciled labor, with zero parts in the financial summary.
test(`Central creates a reviewed native labor scenario only when enabled, with replay and no emission (${origin})`,async()=>{
 const h=harness(true,origin,false,false,true)
 try{
  const a=h.f.at,cookie=await h.login(),file=upload('pdf',pdf(laborOnlyLines())),original=h.f.scenarios.list(a.id)
  const response=await h.request(path,'POST',{...file,attendanceId:a.id},cookie);assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation
  assert.deepEqual(result.scenario?.blockers,[])
  const body={...file,attendanceId:a.id,reviewAttendanceId:a.id,attendanceRevision:result.attendance!.revision,context:result.context,evidenceSha256:result.evidenceSha256,dictionaryRevision:0,reviewSteering:'left',createConfirmed:true}
  const before=h.fingerprint()
  assert.equal((await h.request(path,'POST',body,cookie)).status,422)
  assert.equal((await h.request(path+'/criar-cenario','POST',body,cookie,'https://invalid.example')).status,403)
  assert.equal(h.fingerprint(),before)
  const created=await h.request(path+'/criar-cenario','POST',body,cookie);assert.equal(created.status,201)
  const applied=await created.json();assert.equal(applied.receipt.negotiation.final,'40')
  const after=h.fingerprint(),retry=await h.request(path+'/criar-cenario','POST',body,cookie)
  assert.equal(retry.status,200);assert.equal((await retry.json()).created,false);assert.equal(h.fingerprint(),after)
  assert.equal(h.f.scenarios.list(a.id).length,original.length+1)
  assert.equal(h.db.prepare('SELECT count(*) n FROM budget_versions').get()!.n,0)
 }finally{h.db.close()}
})

test(`Central refuses unpriced workshop parts and accepts explicit acquisition cost for recognized replacement (${origin})`,async()=>{
 const h=harness(true,origin,false,false,true)
 try{
  const a=h.f.at,cookie=await h.login()
  // Change the source row to a replacement operation with explicit workshop net value.
  const lines=pdfReconciledLaborLines('ZZZ-0Z00','T 1,00','40').map(line=>line.startsWith('T 1,00')?line.slice(0,130)+'R$ 100,00'.padEnd(20)+'0%'.padEnd(20)+'R$ 100,00':line)
  const file=upload('pdf',pdf(lines)),before=h.fingerprint()
  const response=await h.request(path,'POST',{...file,attendanceId:a.id},cookie);assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation
  const part=result.components?.find(c=>c.supplyKind==='workshop');assert.ok(part)
  assert.equal(part.nativeTotal,null)
  assert.ok(result.scenario?.blockers.some(b=>b.includes('custos de aquisição')))
  const token={...file,attendanceId:a.id,reviewAttendanceId:a.id,attendanceRevision:result.attendance!.revision,context:result.context,evidenceSha256:result.evidenceSha256}
  const body={...token,corrections:{pieces:{},services:{},components:{[part.rowId]:{quantity:'1',manualCost:'17'}}}}
  const edited=await h.request(path,'POST',body,cookie);assert.equal(edited.status,200)
  const priced=await edited.json() as CiliaValidation
  assert.equal(priced.components?.[0]?.selection?.manualCost,'17')
  assert.notEqual(priced.components?.[0]?.nativeTotal,null)
  assert.equal(h.fingerprint(),before)
  assert.equal((await h.request(path,'POST',{...token,corrections:{components:{[part.rowId]:{quantity:'1',manualCost:'0'}}}},cookie)).status,422)
 }finally{h.db.close()}
})

}

test('Central accepts native PDF bytes and reauthorizes before returning a review',async()=>{
 const h=harness(true)
 try{
  const bytes=pdf(pdfReconciledLaborLines())
  const document={format:'pdf',bytes,steering:'left'} as const
  const normalized=await readCiliaDocument(document)
  assert.equal(normalized.format,'pdf')
  if(normalized.format==='pdf')assert.ok(normalized.source.rows.length)
  const execute=createCiliaCentral({atendimentos:new AtendimentoRepository(h.db),commercial:h.f.commercial,pricing:h.f.pricing,
   capabilities:()=>({enabled:true,dictionaryAvailable:false,dictionaryCanRemember:false,scenarioAvailable:false})})
  const request=readCiliaReviewRequest(document,{attendanceId:h.f.at.id})
  const cookie=await h.login(),before=h.fingerprint()
  let authorizations=0
  const outcome=await execute('review',request,(operation,attendanceId)=>{
   assert.equal(operation,'review')
   assert.equal(attendanceId,h.f.at.id)
   authorizations+=1
   return true
  })
  assert.equal(authorizations,2)
  assert.equal(outcome.operation,'review')
  if(outcome.operation!=='review')throw new Error('Expected review')
  assert.equal(outcome.document.contractVersion,1)
  assert.equal(outcome.document.evidenceSha256,createHash('sha256').update(bytes).digest('hex'))
  const http=await h.request(path,'POST',{...upload('pdf',bytes),attendanceId:h.f.at.id},cookie)
  assert.equal(http.status,200)
  assert.deepEqual(await http.json(),JSON.parse(JSON.stringify(outcome.result)))
  let allowed=true
  await assert.rejects(execute('review',request,()=>{
   if(!allowed)throw new Error('access revoked')
   allowed=false
   return true
  }),/access revoked/)
  assert.equal(h.fingerprint(),before)
 }finally{h.db.close()}
})
