import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createFiscalHistorySchema,recordFiscalCandidate,hasFiscalHistorySchema} from '../fiscal-history-schema.ts'
import {fiscalHistoryOverview} from '../fiscal-history.ts'

function setup(t:TestContext){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE production_experiences(id TEXT PRIMARY KEY);
    INSERT INTO production_experiences VALUES('xp'),('other');
    CREATE TABLE financial_titles(id TEXT PRIMARY KEY,experience_id TEXT,kind TEXT);
    CREATE TABLE financial_settlements(id TEXT PRIMARY KEY,title_id TEXT,invoice_number TEXT,reversed_at TEXT);
    INSERT INTO financial_titles VALUES('r','xp','receivable'),('p','xp','payable'),('o','other','receivable');
    INSERT INTO financial_settlements VALUES('a','r',' 17 ',NULL),('b','r','17','2026-12-05'),('c','r',' ',NULL),('d','p','supplier',NULL),('e','o','unrelated',NULL);
  `)
  return db
}
const fixture={environment:2 as const,officialKey:'1'.repeat(50),experienceId:'xp',xml:Buffer.from('<fixture>synthetic only</fixture>')}
test('financial references group repeated number, keep reversal clues and exclude other XP and payable',t=>{
  const db=setup(t)
  assert.deepEqual(fiscalHistoryOverview(db,'xp'),{status:'unreconciled',financialReferences:[{number:'17',settlementCount:2,hasReversedSettlement:true}],candidates:[],archiveProvisioned:false})
  assert.equal(hasFiscalHistorySchema(db),false)
  assert.throws(()=>recordFiscalCandidate(db,fixture),/NOT_PROVISIONED/)
  assert.equal(hasFiscalHistorySchema(db),false)
})
test('candidate archive preserves exact XML, refuses conflicting bytes or XP, and isolates environments',t=>{
  const db=setup(t)
  createFiscalHistorySchema(db);createFiscalHistorySchema(db)
  assert.deepEqual(recordFiscalCandidate(db,fixture,()=>0),{status:'pending-verification'})
  recordFiscalCandidate(db,fixture,()=>1000)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fiscal_document_candidates').get()?.n,1)
  assert.deepEqual(Buffer.from(db.prepare('SELECT xml FROM fiscal_document_candidates').get()!.xml as Uint8Array),fixture.xml)
  assert.throws(()=>recordFiscalCandidate(db,{...fixture,xml:Buffer.from('other')}),/CONFLICT/)
  assert.throws(()=>recordFiscalCandidate(db,{...fixture,experienceId:'other'}),/CONFLICT/)
  recordFiscalCandidate(db,{...fixture,environment:1,experienceId:'other'},()=>0)
  assert.deepEqual(fiscalHistoryOverview(db,'xp').candidates,[{environment:2,keySuffix:'11111111',recordedAt:'1970-01-01T00:00:00.000Z',status:'pending-verification'}])
  assert.equal(fiscalHistoryOverview(db,'other').candidates[0]?.environment,1)
  assert.equal(fiscalHistoryOverview(db,'xp').status,'unreconciled')
  assert.throws(()=>db.exec("UPDATE fiscal_document_candidates SET experience_id='other' WHERE environment=2"),/immutable/)
  assert.throws(()=>db.exec('DELETE FROM fiscal_document_candidates'),/immutable/)
})
test('invalid or missing XP and unsupported key formats fail without inserting',t=>{
  const db=setup(t);createFiscalHistorySchema(db)
  assert.throws(()=>recordFiscalCandidate(db,{...fixture,officialKey:'a'.repeat(50)}),/INVALID/)
  assert.throws(()=>recordFiscalCandidate(db,{...fixture,experienceId:'absent'}),/FOREIGN KEY/)
  assert.throws(()=>recordFiscalCandidate(db,{...fixture,xml:Buffer.alloc(0)}),/INVALID/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fiscal_document_candidates').get()?.n,0)
  assert.equal(fiscalHistoryOverview(db,'xp').status,'unreconciled')
})
