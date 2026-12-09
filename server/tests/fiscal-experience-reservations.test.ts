import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createFiscalHistorySchema,recordFiscalCandidate} from '../fiscal-history-schema.ts'
import {readFiscalEvidenceInventory,balanceFromFiscalEvidence} from '../fiscal-evidence.ts'
import {createFiscalReservationSchema,readFiscalReservations,reserveFiscalExperience,registerRestrictedFiscalSeries,recordFiscalAttemptUncertainty,fiscalReservationOverview} from '../fiscal-experience-reservations.ts'
import {prepareConfirmation} from '../../scripts/fiscal/nfse-confirmation.mjs'
import {draftDps} from '../../scripts/fiscal/nfse-dps-draft.mjs'
import type {DpsDraftOptions} from '../../scripts/fiscal/nfse-dps-draft.mjs'
import type {FiscalCommercialScope} from '../../shared/production.ts'

const scope:FiscalCommercialScope={status:'verified-commercial-scope',sources:[],serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'}
type Input=Parameters<typeof reserveFiscalExperience>[1]
const dps=(n:number)=>'DPS'+'3118601'+'2'+'00000000000000'+'00123'+String(n).padStart(15,'0')
const draftOptions:Omit<DpsDraftOptions,'number'>={profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-04T12:00:00-03:00',recipientIsTomador:true}
const seriesReview={issuer:'00000000000000',series:'123',lastNumber:0,reviewRef:'synthetic-series-review'}
const hash=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex')
function setup(t:TestContext,filename=':memory:',provision=true){
 const db=new DatabaseSync(filename)
 t.after(()=>db.close())
 db.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE production_experiences(id TEXT PRIMARY KEY);
 INSERT INTO production_experiences VALUES('xp'),('other');
 CREATE TABLE financial_titles(id TEXT PRIMARY KEY,experience_id TEXT,kind TEXT);
 CREATE TABLE financial_settlements(id TEXT PRIMARY KEY,title_id TEXT,invoice_number TEXT,reversed_at TEXT);
 `)
 createFiscalHistorySchema(db)
 if(provision){createFiscalReservationSchema(db);registerRestrictedFiscalSeries(db,seriesReview)}
 return db
}
function current(db:DatabaseSync,xp='xp'){
 const inventory=readFiscalEvidenceInventory(db,xp,2)!
 return {scope,draftOptions,review:{experienceId:xp,environment:2 as const,scopeRevision:'rev1',historyComplete:true,reviewedServiceCents:90000,inventoryDigest:inventory.digest,notes:[]}}
}
function input(db:DatabaseSync,n=1,amount=30000,available=90000,xp='xp'):Input{
 const prepared=prepareConfirmation({experienceId:xp,sourceRevision:'rev1',profileRevision:'p1',availableCents:available},{competence:'2026-12-04',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Reparo e pintura - teste',serviceCents:amount,issRetention:'not_retained',issRateBps:null})
 const confirmationJson=JSON.stringify(prepared.snapshot)
 const expectedDraftDigest=hash(draftDps(prepared,{...draftOptions,number:String(n)}))
 return {requestId:'request-'+n,experienceId:xp,dpsId:dps(n),scopeRevision:'rev1',inventoryDigest:current(db,xp).review.inventoryDigest,confirmationJson,confirmationDigest:prepared.digest,expectedDraftDigest,grossServiceCents:amount}
}
const reserve=(db:DatabaseSync,i:Input)=>reserveFiscalExperience(db,i,()=>current(db,i.experienceId),()=>0)
const count=(db:DatabaseSync)=>Number(db.prepare('SELECT count(*) AS n FROM fiscal_experience_reservations').get()?.n)
test('explicit provisioning, durable local reservation and integration with evidence balance',t=>{
 const db=setup(t,':memory:',false)
 assert.equal(readFiscalReservations(db,'xp',2),null)
 assert.throws(()=>reserve(db,input(db)),/NOT_PROVISIONED/)
 createFiscalReservationSchema(db)
 createFiscalReservationSchema(db)
 registerRestrictedFiscalSeries(db,seriesReview)
 const i=input(db)
 assert.deepEqual(reserve(db,i),{status:'reserved',replayed:false,dpsId:dps(1)})
 const attempts=readFiscalReservations(db,'xp',2)!
 assert.deepEqual(attempts,[{experienceId:'xp',environment:2,dpsId:dps(1),grossServiceCents:30000,state:'reserved'}])
 assert.equal(balanceFromFiscalEvidence(db,'xp','rev1',2,scope,{...current(db).review,attempts}).availableCents,60000)
 assert.deepEqual(readFiscalReservations(db,'xp',1),[])
 assert.deepEqual(readFiscalReservations(db,'other',2),[])
})
test('exact replay does not reserve twice; conflicting identity and snapshot reject',t=>{
 const db=setup(t),i=input(db)
 reserve(db,i)
 assert.deepEqual(reserveFiscalExperience(db,i,()=>{throw Error('not called')}),{status:'reserved',replayed:true,dpsId:dps(1)})
 assert.throws(()=>reserve(db,{...i,dpsId:dps(2)}),/IDEMPOTENCY_CONFLICT/)
 assert.throws(()=>reserve(db,{...input(db,2,10000,60000),dpsId:i.dpsId}),/DPS_CONFLICT/)
 assert.throws(()=>reserve(db,{...input(db,3,10000,90000,'other'),dpsId:i.dpsId}),/DPS_CONFLICT/)
 assert.equal(count(db),1)
})
test('partial reservations consume balance atomically and stale confirmation cannot proceed',t=>{
 const db=setup(t)
 const stale=input(db,2,50000)
 reserve(db,input(db))
 assert.throws(()=>reserve(db,stale),/REVIEW_STALE/)
 assert.throws(()=>reserve(db,input(db,3,60001,60001)),/BALANCE_INSUFFICIENT/)
 reserve(db,input(db,2,60000,60000))
 assert.throws(()=>reserve(db,input(db,4,1,1)),/BALANCE_INSUFFICIENT/)
 assert.equal(count(db),2)
})
test('missing, incomplete or stale evidence never creates a reservation',t=>{
 const db=setup(t),i=input(db)
 assert.throws(()=>reserveFiscalExperience(db,i,()=>null),/REVIEW_STALE/)
 assert.throws(()=>reserveFiscalExperience(db,i,()=>({...current(db),review:{...current(db).review,historyComplete:false}})),/BALANCE_BLOCKED/)
 recordFiscalCandidate(db,{environment:2,officialKey:'1'.repeat(50),experienceId:'xp',xml:Buffer.from('<fixture/>')})
 assert.throws(()=>reserve(db,i),/REVIEW_STALE/)
 assert.throws(()=>reserve(db,input(db)),/BALANCE_BLOCKED/)
 assert.equal(count(db),0)
})
test('snapshot integrity and reservation immutability enforced',t=>{
 const db=setup(t),i=input(db)
 assert.throws(()=>reserve(db,{...i,confirmationDigest:'0'.repeat(64)}),/INVALID_FISCAL_RESERVATION/)
 assert.throws(()=>reserve(db,{...i,grossServiceCents:1}),/CONFIRMATION_MISMATCH/)
 reserve(db,i)
 assert.throws(()=>db.exec("UPDATE fiscal_experience_reservations SET gross_service_cents=1"),/immutable/)
 assert.throws(()=>db.exec("DELETE FROM fiscal_experience_reservations"),/immutable/)
 assert.equal(count(db),1)
})
test('writer lock prevents competing connection and subsequent stale reservation',t=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-fiscal-test-'))
 const filename=join(dir,'fixture.sqlite')
 const db=setup(t,filename)
 const other=new DatabaseSync(filename)
 t.after(()=>other.close())
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 other.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0')
 const competing=input(other,2,50000)
 reserveFiscalExperience(db,input(db),()=>{
   assert.throws(()=>reserve(other,competing),/locked|busy/i)
   return current(db)
 })
 assert.throws(()=>reserve(other,competing),/REVIEW_STALE/)
 assert.equal(count(other),1)
})
test('failed transaction rolls back; a fresh valid request can be persisted',t=>{
 const db=setup(t),i=input(db)
 assert.throws(()=>reserveFiscalExperience(db,i,()=>{throw Error('synthetic loader failure')}),/synthetic loader failure/)
 assert.equal(count(db),0)
 reserve(db,i)
 assert.equal(count(db),1)
})

test('exact unsigned DPS is persisted with the confirmed snapshot, never signed or dispatched',t=>{
 const db=setup(t),i=input(db)
 reserve(db,i)
 const row=db.prepare('SELECT draft_xml,draft_sha256,confirmation_json,state FROM fiscal_experience_reservations').get()!
 assert.equal(row.draft_sha256,i.expectedDraftDigest)
 assert.equal(hash(String(row.draft_xml)),i.expectedDraftDigest)
 assert.equal(row.confirmation_json,i.confirmationJson)
 assert.ok(String(row.draft_xml).includes('<infDPS Id="'+i.dpsId+'">'))
 assert.ok(String(row.draft_xml).includes('<tpAmb>2</tpAmb>'))
 assert.ok(!String(row.draft_xml).includes('<Signature'))
 assert.equal(row.state,'reserved')
})
test('rehashed forged derived values and incomplete confirmation reject',t=>{
 const db=setup(t),i=input(db)
 for(const confirmationJson of [JSON.stringify({...JSON.parse(i.confirmationJson),netAfterIssCents:1}),JSON.stringify({experienceId:'xp',sourceRevision:'rev1',serviceCents:30000,availableCents:90000})]){
   assert.throws(()=>reserve(db,{...i,confirmationJson,confirmationDigest:hash(confirmationJson)}),/CONFIRMATION_MISMATCH/)
 }
 assert.equal(count(db),0)
})
test('changed fiscal profile, address or unsigned draft digest blocks reservation',t=>{
 const db=setup(t),i=input(db)
 assert.throws(()=>reserveFiscalExperience(db,i,()=>({...current(db),draftOptions:{...draftOptions,profile:{...draftOptions.profile,revision:'p2'}}})),/profile/)
 assert.throws(()=>reserveFiscalExperience(db,i,()=>({...current(db),draftOptions:{...draftOptions,address:{...draftOptions.address,street:'Changed'}}})),/DRAFT_MISMATCH/)
 assert.throws(()=>reserve(db,{...i,expectedDraftDigest:'0'.repeat(64)}),/DRAFT_MISMATCH/)
 assert.throws(()=>reserve(db,{...i,dpsId:dps(2)}),/DRAFT_MISMATCH/)
 assert.equal(count(db),0)
})

test('series must be explicitly reviewed; numbers cannot be skipped or reset',t=>{
 const db=setup(t,':memory:',false)
 createFiscalReservationSchema(db)
 assert.throws(()=>reserve(db,input(db)),/SERIES_NOT_REVIEWED/)
 registerRestrictedFiscalSeries(db,seriesReview)
 registerRestrictedFiscalSeries(db,seriesReview)
 assert.throws(()=>registerRestrictedFiscalSeries(db,{...seriesReview,lastNumber:1}),/SERIES_CONFLICT/)
 assert.throws(()=>reserve(db,input(db,2)),/SEQUENCE_STALE/)
 reserve(db,input(db,1))
 reserve(db,input(db,2,10000,90000,'other'))
 assert.equal(count(db),2)
 assert.throws(()=>db.exec("UPDATE fiscal_experience_series SET initial_last_number=0"),/immutable/)
})
test('reviewed nonzero baseline is respected and sequence exhaustion blocks',t=>{
 const db=setup(t,':memory:',false)
 createFiscalReservationSchema(db)
 registerRestrictedFiscalSeries(db,{...seriesReview,lastNumber:20})
 assert.throws(()=>reserve(db,input(db,1)),/SEQUENCE_STALE/)
 reserve(db,input(db,21))
 const other=setup(t,':memory:',false)
 createFiscalReservationSchema(other)
 registerRestrictedFiscalSeries(other,{...seriesReview,lastNumber:999999999999999})
 assert.throws(()=>reserve(other,input(other)),/SEQUENCE_EXHAUSTED/)
 assert.equal(count(other),0)
})
test('uncertainty marker is durable, non-repeating and blocks new reservations',t=>{
 const db=setup(t),i=input(db)
 reserve(db,i)
 const marker={requestId:i.requestId,experienceId:i.experienceId,dpsId:i.dpsId,draftDigest:i.expectedDraftDigest}
 assert.throws(()=>recordFiscalAttemptUncertainty(db,{...marker,draftDigest:'0'.repeat(64)}),/ATTEMPT_MISMATCH/)
 assert.throws(()=>recordFiscalAttemptUncertainty(db,{...marker,experienceId:'other'}),/ATTEMPT_MISMATCH/)
 assert.deepEqual(recordFiscalAttemptUncertainty(db,marker,()=>0),{status:'reconciliation_required',retryAllowed:false,transmissionEnabled:false})
 assert.equal(readFiscalReservations(db,'xp',2)?.[0]?.state,'reconciliation_required')
 assert.throws(()=>recordFiscalAttemptUncertainty(db,marker),/ATTEMPT_ALREADY_RECORDED/)
 assert.throws(()=>reserve(db,i),/ATTEMPT_ALREADY_RECORDED/)
 assert.throws(()=>reserve(db,input(db,2,10000,60000)),/BALANCE_BLOCKED/)
 assert.throws(()=>db.exec("DELETE FROM fiscal_experience_uncertain_attempts"),/immutable/)
 assert.equal(count(db),1)
})

test('integrated restricted lifecycle across SQLite connections and synthetic reconciliation',t=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-fiscal-lifecycle-'))
 const filename=join(dir,'fixture.sqlite')
 const db=setup(t,filename)
 const first=input(db,1,30000,90000)
 reserve(db,first)
 const balance=(connection:DatabaseSync,review:Parameters<typeof balanceFromFiscalEvidence>[5])=>balanceFromFiscalEvidence(connection,'xp','rev1',2,scope,review)
 const local=()=>({...current(db).review,attempts:readFiscalReservations(db,'xp',2)!})
 assert.equal(balance(db,local()).availableCents,60000)
 recordFiscalAttemptUncertainty(db,{requestId:first.requestId,experienceId:first.experienceId,dpsId:first.dpsId,draftDigest:first.expectedDraftDigest},()=>0)
 assert.equal(balance(db,local()).status,'blocked')
 const other=new DatabaseSync(filename)
 t.after(()=>other.close())
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 other.exec('PRAGMA foreign_keys=ON')
 assert.equal(readFiscalReservations(other,'xp',2)?.[0]?.state,'reconciliation_required')
 const officialKey='1'.repeat(50)
 // Synthetic bytes and synthetic trusted review; NOT official authentication.
 recordFiscalCandidate(other,{environment:2,officialKey,experienceId:'xp',xml:Buffer.from('<synthetic-note/>')},()=>0)
 const inventory=readFiscalEvidenceInventory(other,'xp',2)!
 const base=current(other)
 const attempts=readFiscalReservations(other,'xp',2)!
 assert.equal(balance(other,{...base.review,attempts}).status,'blocked')
 const note={environment:2 as const,experienceId:'xp',officialKey,dpsId:first.dpsId,grossServiceCents:30000,status:'authorized' as const,officialNumber:'1',xmlSha256:inventory.documents[0]!.xmlSha256}
 const reviewed={...base,review:{...base.review,notes:[note]}}
 assert.equal(balance(other,{...reviewed.review,attempts}).availableCents,60000)
 assert.equal(balance(other,{...reviewed.review,notes:[{...note,grossServiceCents:29999}],attempts}).status,'blocked')
 const second=input(other,2,10000,60000)
 reserveFiscalExperience(other,second,()=>reviewed,()=>0)
 assert.equal(balance(other,{...reviewed.review,attempts:readFiscalReservations(other,'xp',2)!}).availableCents,50000)
 assert.equal(count(other),2)
 assert.equal(readFiscalReservations(other,'xp',1)?.length,0)
})

test('Experience projection counts only local restricted preparations and does not disclose payloads',t=>{
 const db=setup(t,':memory:',false)
 assert.equal(fiscalReservationOverview(db,'xp'),undefined)
 createFiscalReservationSchema(db)
 registerRestrictedFiscalSeries(db,seriesReview)
 assert.deepEqual(fiscalReservationOverview(db,'xp'),{environment:2,reservedCount:0,uncertaintyMarkedCount:0})
 const first=input(db)
 reserve(db,first)
 reserve(db,input(db,2,10000,60000))
 reserve(db,input(db,3,10000,90000,'other'))
 recordFiscalAttemptUncertainty(db,{requestId:first.requestId,experienceId:first.experienceId,dpsId:first.dpsId,draftDigest:first.expectedDraftDigest},()=>0)
 assert.deepEqual(fiscalReservationOverview(db,'xp'),{environment:2,reservedCount:1,uncertaintyMarkedCount:1})
 assert.deepEqual(fiscalReservationOverview(db,'other'),{environment:2,reservedCount:1,uncertaintyMarkedCount:0})
 assert.equal(count(db),3)
})
