import type {DatabaseSync} from 'node:sqlite'
import {type EntryPurpose,isEntryPurpose} from '../../shared/entry-inspection.ts'
import {ServiceError} from '../errors.ts'

export function ensureEntryPurposeSchema(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS erp_entry_purpose (
    experience_id TEXT PRIMARY KEY REFERENCES production_experiences(id) ON DELETE RESTRICT,
    purpose TEXT NOT NULL CHECK(purpose IN ('evaluation','repair'))
  )`)
}

export function parseEntryPurpose(value:unknown):EntryPurpose|undefined {
  if(value===undefined)return undefined
  if(!isEntryPurpose(value))throw new ServiceError(422,'INVALID_ENTRY_PURPOSE','Informe a finalidade da entrada: Avaliação ou Reparação.')
  return value
}

export function writeEntryPurpose(db:DatabaseSync,id:string,purpose:EntryPurpose) {
  db.prepare(`INSERT INTO erp_entry_purpose(experience_id,purpose) VALUES(?,?)
    ON CONFLICT(experience_id) DO UPDATE SET purpose=excluded.purpose`).run(id,purpose)
}
