import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {FiscalReservationOverview} from '../shared/production.ts'
import {balanceFromFiscalEvidence} from './fiscal-evidence.ts'
import {prepareConfirmation,confirmationMatches} from '../scripts/fiscal/nfse-confirmation.mjs'
import type {ConfirmationSnapshot,PreparedConfirmation} from '../scripts/fiscal/nfse-confirmation.mjs'
import {draftDps} from '../scripts/fiscal/nfse-dps-draft.mjs'
import type {DpsDraftOptions} from '../scripts/fiscal/nfse-dps-draft.mjs'

type Scope=Parameters<typeof balanceFromFiscalEvidence>[4]
type Review=NonNullable<Parameters<typeof balanceFromFiscalEvidence>[5]>
type Attempt=Review['attempts'][number]
type Current={scope:Scope;review:Omit<Review,'attempts'>;draftOptions:Omit<DpsDraftOptions,'number'>}
type Reservation={
  requestId:string
  experienceId:string
  dpsId:string
  scopeRevision:string
  inventoryDigest:string
  confirmationJson:string
  confirmationDigest:string
  expectedDraftDigest:string
  grossServiceCents:number
}
const sha=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex')
const digest=(s:string)=>typeof s==='string'&&s.length===64&&/^[a-f0-9]{64}$/.test(s)
const id=(s:string,max:number)=>typeof s==='string'&&s.length>0&&s.length<=max&&s.trim()===s
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0
const fail=(code:string):never=>{throw Error(code)}
function transaction<T>(db:DatabaseSync,work:()=>T):T{
  db.exec('BEGIN IMMEDIATE')
  try{const result=work();db.exec('COMMIT');return result}
  catch(error){db.exec('ROLLBACK');throw error}
}
function requireForeignKeys(db:DatabaseSync){
  if(Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys)!==1)fail('FOREIGN_KEYS_REQUIRED')
}
export function hasFiscalReservationSchema(db:DatabaseSync){
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fiscal_experience_reservations'").get())
}

// Explicit development provisioning only. No startup migration or production
// writer. Separate from the synthetic first-trial ledger; never import it.
export function createFiscalReservationSchema(db:DatabaseSync){
  requireForeignKeys(db)
  transaction(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS fiscal_experience_reservations (
      environment INTEGER NOT NULL CHECK(environment IN (1,2)),
      request_id TEXT NOT NULL,
      experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
      dps_id TEXT NOT NULL CHECK(length(dps_id)=45 AND substr(dps_id,1,3)='DPS' AND substr(dps_id,4) NOT GLOB '*[^0-9]*'),
      scope_revision TEXT NOT NULL,
      inventory_digest TEXT NOT NULL CHECK(length(inventory_digest)=64),
      confirmation_json TEXT NOT NULL CHECK(length(confirmation_json) BETWEEN 1 AND 65536),
      confirmation_digest TEXT NOT NULL CHECK(length(confirmation_digest)=64),
      draft_xml TEXT NOT NULL CHECK(length(draft_xml) BETWEEN 1 AND 65536),
      draft_sha256 TEXT NOT NULL CHECK(length(draft_sha256)=64),
      gross_service_cents INTEGER NOT NULL CHECK(gross_service_cents BETWEEN 1 AND 9007199254740991),
      state TEXT NOT NULL CHECK(state IN ('reserved','reconciliation_required')),
      created_at TEXT NOT NULL,
      PRIMARY KEY(environment,request_id),
      UNIQUE(environment,dps_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS fiscal_experience_series (
      environment INTEGER NOT NULL CHECK(environment=2),
      issuer TEXT NOT NULL CHECK(length(issuer)=14 AND issuer NOT GLOB '*[^0-9]*'),
      series TEXT NOT NULL CHECK(length(series)=5 AND series NOT GLOB '*[^0-9]*'),
      initial_last_number INTEGER NOT NULL CHECK(initial_last_number BETWEEN 0 AND 999999999999999),
      review_ref TEXT NOT NULL,
      PRIMARY KEY(environment,issuer,series)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS fiscal_series_no_update BEFORE UPDATE ON fiscal_experience_series
      BEGIN SELECT RAISE(ABORT,'Fiscal series is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS fiscal_series_no_delete BEFORE DELETE ON fiscal_experience_series
      BEGIN SELECT RAISE(ABORT,'Fiscal series is immutable'); END;
    CREATE TABLE IF NOT EXISTS fiscal_experience_uncertain_attempts (
      environment INTEGER NOT NULL CHECK(environment=2),
      request_id TEXT NOT NULL,
      draft_sha256 TEXT NOT NULL CHECK(length(draft_sha256)=64),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY(environment,request_id),
      FOREIGN KEY(environment,request_id) REFERENCES fiscal_experience_reservations(environment,request_id) ON DELETE RESTRICT
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS fiscal_uncertain_no_update BEFORE UPDATE ON fiscal_experience_uncertain_attempts
      BEGIN SELECT RAISE(ABORT,'Fiscal attempt is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS fiscal_uncertain_no_delete BEFORE DELETE ON fiscal_experience_uncertain_attempts
      BEGIN SELECT RAISE(ABORT,'Fiscal attempt is immutable'); END;
    CREATE INDEX IF NOT EXISTS fiscal_reservation_xp ON fiscal_experience_reservations(experience_id,environment);
    CREATE TRIGGER IF NOT EXISTS fiscal_reservation_no_update BEFORE UPDATE ON fiscal_experience_reservations
      BEGIN SELECT RAISE(ABORT,'Fiscal reservation is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS fiscal_reservation_no_delete BEFORE DELETE ON fiscal_experience_reservations
      BEGIN SELECT RAISE(ABORT,'Fiscal reservation is immutable'); END;
  `))
}

// No empty history assumption if the ledger has not been provisioned.
// Internal provisioning only after externally reviewing the exclusive series
// and its last used number. A review reference is not official evidence.
// No automatic initialization to zero, no production path, no series reset.
export function registerRestrictedFiscalSeries(db:DatabaseSync,input:{issuer:string;series:string;lastNumber:number;reviewRef:string}){
  requireForeignKeys(db)
  if(!hasFiscalReservationSchema(db))fail('FISCAL_RESERVATIONS_NOT_PROVISIONED')
  if(typeof input.issuer!=='string'||input.issuer.length!==14||!/^[0-9]{14}$/.test(input.issuer)||typeof input.series!=='string'||!/^[1-9][0-9]{0,4}$/.test(input.series)||Number(input.series)>89999||!Number.isSafeInteger(input.lastNumber)||input.lastNumber<0||input.lastNumber>999999999999999||!id(input.reviewRef,200))fail('INVALID_FISCAL_SERIES')
  const series=input.series.padStart(5,'0')
  return transaction(db,()=>{
    const old=db.prepare('SELECT initial_last_number,review_ref FROM fiscal_experience_series WHERE environment=2 AND issuer=? AND series=?').get(input.issuer,series)
    if(old){
      if(old.initial_last_number!==input.lastNumber||old.review_ref!==input.reviewRef)fail('FISCAL_SERIES_CONFLICT')
      return
    }
    db.prepare('INSERT INTO fiscal_experience_series(environment,issuer,series,initial_last_number,review_ref) VALUES(2,?,?,?,?)').run(input.issuer,series,input.lastNumber,input.reviewRef)
  })
}
function nextRestrictedNumber(db:DatabaseSync,dpsId:string){
  const issuer=dpsId.slice(11,25),series=dpsId.slice(25,30),prefix=dpsId.slice(0,30)
  const configured=db.prepare('SELECT initial_last_number FROM fiscal_experience_series WHERE environment=2 AND issuer=? AND series=?').get(issuer,series)
  if(!configured)throw Error('FISCAL_SERIES_NOT_REVIEWED')
  const row=db.prepare('SELECT max(substr(dps_id,31,15)) AS last_number FROM fiscal_experience_reservations WHERE environment=2 AND dps_id>=? AND dps_id<=?').get(prefix+'0'.repeat(15),prefix+'9'.repeat(15))
  const next=Math.max(Number(configured.initial_last_number),Number(row?.last_number??0))+1
  if(!Number.isSafeInteger(next)||next>999999999999999)fail('FISCAL_SEQUENCE_EXHAUSTED')
  return String(next)
}

// A durable uncertainty marker, NOT permission to dispatch. The future
// authenticated sender must independently validate the signed payload and
// authorization before using the ledger. This function makes no network call.
// A marker can never be removed; only verified reconciliation can account for it.
export function recordFiscalAttemptUncertainty(db:DatabaseSync,input:{requestId:string;experienceId:string;dpsId:string;draftDigest:string},now:()=>number=Date.now){
  requireForeignKeys(db)
  if(!hasFiscalReservationSchema(db))fail('FISCAL_RESERVATIONS_NOT_PROVISIONED')
  if(!id(input.requestId,100)||!id(input.experienceId,200)||!digest(input.draftDigest))fail('INVALID_FISCAL_ATTEMPT')
  return transaction(db,()=>{
    const row=db.prepare('SELECT * FROM fiscal_experience_reservations WHERE environment=2 AND request_id=?').get(input.requestId)
    if(!row||row.experience_id!==input.experienceId||row.dps_id!==input.dpsId||row.draft_sha256!==input.draftDigest||sha(String(row.draft_xml))!==input.draftDigest)fail('FISCAL_ATTEMPT_MISMATCH')
    if(db.prepare('SELECT 1 FROM fiscal_experience_uncertain_attempts WHERE environment=2 AND request_id=?').get(input.requestId))fail('FISCAL_ATTEMPT_ALREADY_RECORDED')
    db.prepare('INSERT INTO fiscal_experience_uncertain_attempts(environment,request_id,draft_sha256,recorded_at) VALUES(2,?,?,?)').run(input.requestId,input.draftDigest,new Date(now()).toISOString())
    return {status:'reconciliation_required' as const,retryAllowed:false,transmissionEnabled:false}
  })
}

export function readFiscalReservations(db:DatabaseSync,experienceId:string,environment:1|2):Attempt[]|null{
  if(!hasFiscalReservationSchema(db)||![1,2].includes(environment))return null
  return db.prepare("SELECT r.dps_id,r.gross_service_cents,CASE WHEN u.request_id IS NOT NULL THEN 'reconciliation_required' ELSE r.state END AS state FROM fiscal_experience_reservations r LEFT JOIN fiscal_experience_uncertain_attempts u ON u.environment=r.environment AND u.request_id=r.request_id WHERE r.environment=? AND r.experience_id=? ORDER BY r.dps_id").all(environment,experienceId).map(row=>({
    environment,experienceId,dpsId:String(row.dps_id),grossServiceCents:Number(row.gross_service_cents),state:row.state as Attempt['state']
  }))
}

// Internal preparation only, restricted environment fixed. The future
// authenticated service must obtain an unused DPS identity and construct
// confirmationJson through the reviewed fiscal confirmation contract.
// loadCurrent MUST synchronously read authoritative scope and official evidence
// from the same database transaction, with no network or mutations.
// There is intentionally no dispatch method or production reservation path.
export function reserveFiscalExperience(db:DatabaseSync,input:Reservation,loadCurrent:()=>Current|null,now:()=>number=Date.now){
  requireForeignKeys(db)
  if(!hasFiscalReservationSchema(db))fail('FISCAL_RESERVATIONS_NOT_PROVISIONED')
  if(!id(input.requestId,100)||!id(input.experienceId,200)||!id(input.scopeRevision,200)||typeof input.dpsId!=='string'||input.dpsId.length!==45||!/^DPS[0-9]{42}$/.test(input.dpsId)||!digest(input.inventoryDigest)||!digest(input.confirmationDigest)||!digest(input.expectedDraftDigest)||typeof input.confirmationJson!=='string'||Buffer.byteLength(input.confirmationJson)>65536||sha(input.confirmationJson)!==input.confirmationDigest||!positive(input.grossServiceCents))fail('INVALID_FISCAL_RESERVATION')
  let prepared:PreparedConfirmation
  try{
    const s=JSON.parse(input.confirmationJson) as ConfirmationSnapshot
    prepared=prepareConfirmation({experienceId:s.experienceId,sourceRevision:s.sourceRevision,profileRevision:s.profileRevision,availableCents:s.availableCents},{competence:s.competence,tomador:s.tomador,description:s.description,serviceCents:s.serviceCents,issRetention:s.issRetention,issRateBps:s.issRateBps})
    if(!confirmationMatches(prepared,input.confirmationDigest)||JSON.stringify(prepared.snapshot)!==input.confirmationJson)fail('FISCAL_CONFIRMATION_MISMATCH')
  }catch{throw Error('FISCAL_CONFIRMATION_MISMATCH')}
  const confirmation=prepared.snapshot
  if(confirmation.experienceId!==input.experienceId||confirmation.sourceRevision!==input.scopeRevision||confirmation.serviceCents!==input.grossServiceCents)fail('FISCAL_CONFIRMATION_MISMATCH')
  return transaction(db,()=>{
    const previous=db.prepare('SELECT * FROM fiscal_experience_reservations WHERE environment=2 AND request_id=?').get(input.requestId)
    if(previous){
      if(previous.experience_id!==input.experienceId||previous.dps_id!==input.dpsId||previous.scope_revision!==input.scopeRevision||previous.inventory_digest!==input.inventoryDigest||previous.confirmation_json!==input.confirmationJson||previous.confirmation_digest!==input.confirmationDigest||previous.draft_sha256!==input.expectedDraftDigest||sha(String(previous.draft_xml))!==input.expectedDraftDigest||previous.gross_service_cents!==input.grossServiceCents)fail('FISCAL_IDEMPOTENCY_CONFLICT')
      if(db.prepare('SELECT 1 FROM fiscal_experience_uncertain_attempts WHERE environment=2 AND request_id=?').get(input.requestId))fail('FISCAL_ATTEMPT_ALREADY_RECORDED')
      return {status:'reserved' as const,replayed:true,dpsId:input.dpsId}
    }
    if(db.prepare('SELECT 1 FROM fiscal_experience_reservations WHERE environment=2 AND dps_id=?').get(input.dpsId))fail('FISCAL_DPS_CONFLICT')
    const current=loadCurrent()
    if(!current||current.review.scopeRevision!==input.scopeRevision||current.review.inventoryDigest!==input.inventoryDigest)throw Error('FISCAL_REVIEW_STALE')
    const attempts=readFiscalReservations(db,input.experienceId,2)
    if(!attempts)throw Error('FISCAL_RESERVATIONS_NOT_PROVISIONED')
    // Never use attempts supplied by a caller; read the actual ledger under
    // the writer lock. The evidence inventory read uses a nested savepoint.
    const balance=balanceFromFiscalEvidence(db,input.experienceId,input.scopeRevision,2,current.scope,{...current.review,attempts})
    if(balance.status!=='reviewed-balance')throw Error('FISCAL_BALANCE_BLOCKED')
    if(current.review.notes.some(note=>note.dpsId===input.dpsId))fail('FISCAL_DPS_CONFLICT')
    if(input.grossServiceCents>balance.availableCents)fail('FISCAL_BALANCE_INSUFFICIENT')
    if(confirmation.availableCents!==balance.availableCents)fail('FISCAL_REVIEW_STALE')
    // Generate the exact XML again from the confirmed snapshot and current
    // server-side profile/address/identity. Never persist a caller-supplied XML.
    // Numbering is still supplied by the future authenticated allocator.
    const number=BigInt(input.dpsId.slice(-15)).toString()
    const xml=draftDps(prepared,{...current.draftOptions,number})
    if(!xml.includes('<infDPS Id="'+input.dpsId+'">')||sha(xml)!==input.expectedDraftDigest||Buffer.byteLength(xml)>65536)fail('FISCAL_DRAFT_MISMATCH')
    if(number!==nextRestrictedNumber(db,input.dpsId))fail('FISCAL_SEQUENCE_STALE')
    db.prepare("INSERT INTO fiscal_experience_reservations(environment,request_id,experience_id,dps_id,scope_revision,inventory_digest,confirmation_json,confirmation_digest,draft_xml,draft_sha256,gross_service_cents,state,created_at) VALUES(2,?,?,?,?,?,?,?,?,?,?,'reserved',?)").run(input.requestId,input.experienceId,input.dpsId,input.scopeRevision,input.inventoryDigest,input.confirmationJson,input.confirmationDigest,xml,input.expectedDraftDigest,input.grossServiceCents,new Date(now()).toISOString())
    return {status:'reserved' as const,replayed:false,dpsId:input.dpsId}
  })
}

/** A minimal projection of the restricted ledger, within the caller's XP read
 * snapshot. An uncertainty marker is permanent, not a current official status.
 * No identity, tax snapshot, XML, digest or fiscal availability is returned.
 */
export function fiscalReservationOverview(db:DatabaseSync,experienceId:string):FiscalReservationOverview|undefined{
  const attempts=readFiscalReservations(db,experienceId,2)
  if(attempts===null)return undefined
  return {environment:2,reservedCount:attempts.filter(a=>a.state==='reserved').length,
    uncertaintyMarkedCount:attempts.filter(a=>a.state==='reconciliation_required').length}
}
