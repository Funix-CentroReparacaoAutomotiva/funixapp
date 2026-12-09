import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createFiscalHistorySchema,recordFiscalCandidate} from '../fiscal-history-schema.ts'
import {readFiscalEvidenceInventory,balanceFromFiscalEvidence} from '../fiscal-evidence.ts'
import type {FiscalCommercialScope} from '../../shared/production.ts'

const scope:FiscalCommercialScope={status:'verified-commercial-scope',sources:[],serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'}
type Review=NonNullable<Parameters<typeof balanceFromFiscalEvidence>[5]>
const fixture={environment:2 as const,officialKey:'1'.repeat(50),experienceId:'xp',xml:Buffer.from('<fixture/>')}
function setup(t:TestContext,provision=true){
 const db=new DatabaseSync(':memory:')
 t.after(()=>db.close())
 db.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE production_experiences(id TEXT PRIMARY KEY);
 INSERT INTO production_experiences VALUES('xp'),('other');
 CREATE TABLE financial_titles(id TEXT PRIMARY KEY,experience_id TEXT,kind TEXT);
 CREATE TABLE financial_settlements(id TEXT PRIMARY KEY,title_id TEXT,invoice_number TEXT,reversed_at TEXT);
 INSERT INTO financial_titles VALUES('r','xp','receivable'),('p','xp','payable'),('o','other','receivable');
 INSERT INTO financial_settlements VALUES('a','r','017',NULL),('b','r','017','2026-12-05'),('c','p','99',NULL),('d','o','99',NULL);
 `)
 if(provision){createFiscalHistorySchema(db);recordFiscalCandidate(db,fixture,()=>0)}
 return db
}
function review(db:DatabaseSync):Review{
 const inventory=readFiscalEvidenceInventory(db,'xp',2)!
 return {experienceId:'xp',scopeRevision:'rev1',environment:2,reviewedServiceCents:90000,historyComplete:true,inventoryDigest:inventory.digest,notes:[{environment:2,experienceId:'xp',officialKey:fixture.officialKey,dpsId:null,grossServiceCents:30000,status:'authorized',xmlSha256:inventory.documents[0]!.xmlSha256,officialNumber:'17'}],attempts:[]}
}
const calc=(db:DatabaseSync,r:Review|null)=>balanceFromFiscalEvidence(db,'xp','rev1',2,scope,r)
test('inventory binds exact archive bytes, includes reversed references, excludes other XP and payable',t=>{
 const db=setup(t)
 const inventory=readFiscalEvidenceInventory(db,'xp',2)!
 assert.deepEqual(inventory.references,[{number:'017',settlementCount:2,hasReversedSettlement:true}])
 assert.equal(inventory.documents.length,1)
 assert.equal(inventory.documents[0]?.officialKey,fixture.officialKey)
 assert.equal(readFiscalEvidenceInventory(db,'xp',2)?.digest,inventory.digest)
 assert.equal(readFiscalEvidenceInventory(db,'other',2)?.documents.length,0)
 assert.equal(readFiscalEvidenceInventory(db,'xp',1)?.documents.length,0)
 assert.equal(readFiscalEvidenceInventory(db,'missing',2),null)
 assert.equal(calc(db,null).status,'blocked')
})
test('synthetic trusted review with complete inventory coverage reaches existing calculation',t=>{
 const db=setup(t)
 assert.equal(calc(db,review(db)).availableCents,60000)
})
test('unprovisioned archive blocks even if trusted caller supplies empty history',t=>{
 const db=setup(t,false)
 assert.equal(readFiscalEvidenceInventory(db,'xp',2),null)
 assert.equal(calc(db,{experienceId:'xp',scopeRevision:'rev1',environment:2,reviewedServiceCents:90000,historyComplete:true,inventoryDigest:'0'.repeat(64),notes:[],attempts:[]}).status,'blocked')
})
test('new candidate or new reference invalidates previous inventory',t=>{
 const db=setup(t),r=review(db)
 recordFiscalCandidate(db,{...fixture,officialKey:'2'.repeat(50)},()=>1)
 assert.equal(calc(db,r).status,'blocked')
 const updated=review(db)
 assert.equal(calc(db,updated).status,'blocked')
 db.prepare('INSERT INTO financial_settlements VALUES(?,?,?,NULL)').run('new','r','18')
 assert.notEqual(readFiscalEvidenceInventory(db,'xp',2)?.digest,updated.inventoryDigest)
})
test('unmatched reference, missing note, incorrect bytes or stale review block',t=>{
 const db=setup(t),r=review(db),note=r.notes[0]!
 for(const next of [{...r,notes:[]},{...r,notes:[{...note,xmlSha256:'0'.repeat(64)}]},{...r,notes:[{...note,officialNumber:'18'}]},{...r,notes:[note,note]},{...r,historyComplete:false},{...r,scopeRevision:'old'},{...r,environment:1 as const}])assert.equal(calc(db,next).status,'blocked')
})
test('ambiguous official numbers cannot resolve a financial reference',t=>{
 const db=setup(t)
 recordFiscalCandidate(db,{...fixture,officialKey:'2'.repeat(50)},()=>1)
 const r=review(db),first=r.notes[0]!
 assert.equal(calc(db,{...r,notes:[first,{...first,officialKey:'2'.repeat(50),officialNumber:'0017'}]}).status,'blocked')
})
test('archive integrity mismatch blocks rather than trusting stored digest',t=>{
 const db=setup(t),r=review(db)
 db.exec('DROP TRIGGER fiscal_candidate_no_update')
 db.prepare('UPDATE fiscal_document_candidates SET xml=?').run(Buffer.from('<changed/>'))
 assert.equal(readFiscalEvidenceInventory(db,'xp',2),null)
 assert.equal(calc(db,r).status,'blocked')
})
test('historical clues still block even if no note exists in selected environment',t=>{
 const db=setup(t)
 const inventory=readFiscalEvidenceInventory(db,'xp',1)!
 assert.equal(balanceFromFiscalEvidence(db,'xp','rev1',1,scope,{experienceId:'xp',scopeRevision:'rev1',environment:1,reviewedServiceCents:90000,historyComplete:true,inventoryDigest:inventory.digest,notes:[],attempts:[]}).status,'blocked')
})

test('inventory-covered replacement is included in balance; missing archived successor blocks',t=>{
 const db=setup(t),original=review(db)
 const key='2'.repeat(50)
 const note=original.notes[0]!
 const replaced={...note,status:'cancelled' as const,cancellation:{eventCode:'105102' as const,replacementKey:key}}
 assert.equal(calc(db,{...original,notes:[replaced]}).status,'blocked')
 recordFiscalCandidate(db,{...fixture,officialKey:key,xml:Buffer.from('<replacement-fixture/>')},()=>1)
 const inventory=readFiscalEvidenceInventory(db,'xp',2)!
 const replacement=inventory.documents.find(d=>d.officialKey===key)!
 const current:Review={...original,inventoryDigest:inventory.digest,notes:[replaced,{...note,officialKey:key,xmlSha256:replacement.xmlSha256,officialNumber:'18',grossServiceCents:35000}]}
 assert.equal(calc(db,current).availableCents,55000)
 assert.equal(calc(db,{...current,notes:[replaced]}).status,'blocked')
})
