import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {fiscalHistoryOverview} from './fiscal-history.ts'
import {hasFiscalHistorySchema} from './fiscal-history-schema.ts'
import {reconcileFiscalBalance} from './fiscal-reconciliation.ts'

type Scope=Parameters<typeof reconcileFiscalBalance>[3]
type Snapshot=NonNullable<Parameters<typeof reconcileFiscalBalance>[4]>
type VerifiedNote=Snapshot['notes'][number]&{xmlSha256:string;officialNumber:string}
type EvidenceReview=Omit<Snapshot,'notes'>&{inventoryDigest:string;notes:readonly VerifiedNote[]}
const hash=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex')
const blocked=()=>({status:'blocked' as const,reason:'history-unverified' as const,availableCents:null})

// Read one consistent SQLite snapshot, with no network or writes. The digest
// binds the inventory, not the authenticity or completeness of fiscal evidence.
export function readFiscalEvidenceInventory(db:DatabaseSync,experienceId:string,environment:1|2){
  if(![1,2].includes(environment)||!experienceId.trim())return null
  // Savepoint also works inside the reservation writer's BEGIN IMMEDIATE.
  db.exec('SAVEPOINT fiscal_evidence_inventory')
  try{
    if(!hasFiscalHistorySchema(db)||!db.prepare('SELECT 1 FROM production_experiences WHERE id=?').get(experienceId))return null
    const references=fiscalHistoryOverview(db,experienceId).financialReferences
    const candidates=db.prepare('SELECT official_key,xml_sha256,xml FROM fiscal_document_candidates WHERE experience_id=? AND environment=? ORDER BY official_key').all(experienceId,environment)
    const documents:{officialKey:string;xmlSha256:string}[]=[]
    for(const row of candidates){
      const key=String(row.official_key),digest=String(row.xml_sha256)
      if(!/^[0-9]{50}$/.test(key)||!(row.xml instanceof Uint8Array)||hash(Buffer.from(row.xml))!==digest)return null
      documents.push({officialKey:key,xmlSha256:digest})
    }
    const inventory={experienceId,environment,references,documents}
    return {...inventory,digest:hash(JSON.stringify(inventory))}
  }finally{db.exec('RELEASE fiscal_evidence_inventory')}
}

// Internal future evidence-provider boundary only. The review must come from
// actual official status/event verification, issuer and XP association checks,
// and a complete durable ledger read, never from the client or archive alone.
// This function checks coverage of the local inventory, not portal completeness.
// No endpoint, verifier, ledger, persistent approval or emission authority here.
export function balanceFromFiscalEvidence(db:DatabaseSync,experienceId:string,scopeRevision:string,environment:1|2,scope:Scope,review:EvidenceReview|null){
  if(!review||review.historyComplete!==true||review.experienceId!==experienceId||review.environment!==environment||review.scopeRevision!==scopeRevision)return blocked()
  const inventory=readFiscalEvidenceInventory(db,experienceId,environment)
  if(!inventory||inventory.digest!==review.inventoryDigest||!Array.isArray(review.notes))return blocked()
  const documents=new Map(inventory.documents.map(d=>[d.officialKey,d.xmlSha256]))
  const numbers=new Map<string,number>()
  for(const note of review.notes){
    if(!documents.has(note.officialKey)||documents.get(note.officialKey)!==note.xmlSha256)return blocked()
    documents.delete(note.officialKey)
    if(typeof note.officialNumber!=='string'||!/^[0-9]{1,30}$/.test(note.officialNumber))return blocked()
    const number=note.officialNumber.replace(/^0+(?=\d)/,'')
    numbers.set(number,(numbers.get(number)??0)+1)
  }
  if(documents.size!==0)return blocked()
  // A financial reference is not a document identity. Require unambiguous
  // coverage rather than inferring that an unmatched reference can be ignored.
  for(const reference of inventory.references){
    if(!/^[0-9]{1,30}$/.test(reference.number)||numbers.get(reference.number.replace(/^0+(?=\d)/,''))!==1)return blocked()
  }
  return reconcileFiscalBalance(experienceId,scopeRevision,environment,scope,review)
}
