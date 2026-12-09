import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'

/** Additive candidate archive. Explicit provisioning only; not a migration
 * or a second dispatch ledger. These documents are NOT authorized evidence.
 * No public writer, credentials, SEFIN request or history-complete assertion.
 */
export function createFiscalHistorySchema(db:DatabaseSync){
  db.exec('BEGIN IMMEDIATE')
  try{
    db.exec(`
      CREATE TABLE IF NOT EXISTS fiscal_document_candidates (
        environment INTEGER NOT NULL CHECK(environment IN (1,2)),
        official_key TEXT NOT NULL CHECK(length(official_key)=50 AND official_key NOT GLOB '*[^0-9]*'),
        experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
        xml BLOB NOT NULL CHECK(length(xml) BETWEEN 1 AND 1048576),
        xml_sha256 TEXT NOT NULL CHECK(length(xml_sha256)=64),
        recorded_at TEXT NOT NULL,
        PRIMARY KEY(environment,official_key)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS fiscal_candidate_experience ON fiscal_document_candidates(experience_id,environment);
      CREATE TRIGGER IF NOT EXISTS fiscal_candidate_no_update BEFORE UPDATE ON fiscal_document_candidates
        BEGIN SELECT RAISE(ABORT,'Fiscal candidate is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS fiscal_candidate_no_delete BEFORE DELETE ON fiscal_document_candidates
        BEGIN SELECT RAISE(ABORT,'Fiscal candidate is immutable'); END;
    `)
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
}
export function hasFiscalHistorySchema(db:DatabaseSync){
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fiscal_document_candidates'").get())
}

// Future internal import of a historical v1.01 XML only. Declared key/environment
// are unverified claims until official validation. This does not parse XML.
// Preserve exact bytes; never expose XML in the general Experience overview.
export function recordFiscalCandidate(db:DatabaseSync,input:{environment:1|2;officialKey:string;experienceId:string;xml:Buffer},now:()=>number=Date.now){
  if(![1,2].includes(input.environment)||!/^[0-9]{50}$/.test(input.officialKey)||!Buffer.isBuffer(input.xml)||input.xml.length<1||input.xml.length>1048576||typeof input.experienceId!=='string'||!input.experienceId.trim()||input.experienceId.length>200)throw Error('INVALID_FISCAL_CANDIDATE')
  if(!hasFiscalHistorySchema(db))throw Error('FISCAL_HISTORY_NOT_PROVISIONED')
  if(Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys)!==1)throw Error('FOREIGN_KEYS_REQUIRED')
  const bytes=Buffer.from(input.xml),hash=createHash('sha256').update(bytes).digest('hex')
  db.exec('BEGIN IMMEDIATE')
  try{
    const old=db.prepare('SELECT experience_id,xml_sha256,xml FROM fiscal_document_candidates WHERE environment=? AND official_key=?').get(input.environment,input.officialKey)
    if(old){
      if(old.experience_id!==input.experienceId||old.xml_sha256!==hash||!Buffer.from(old.xml as Uint8Array).equals(bytes))throw Error('FISCAL_CANDIDATE_CONFLICT')
    }else db.prepare('INSERT INTO fiscal_document_candidates(environment,official_key,experience_id,xml,xml_sha256,recorded_at) VALUES(?,?,?,?,?,?)').run(input.environment,input.officialKey,input.experienceId,bytes,hash,new Date(now()).toISOString())
    db.exec('COMMIT')
    return {status:'pending-verification' as const}
  }catch(error){db.exec('ROLLBACK');throw error}
}
