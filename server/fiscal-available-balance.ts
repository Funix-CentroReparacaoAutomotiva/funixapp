import type {FiscalCommercialScope} from '../shared/production.ts'

type Entry={
  experienceId:string
  dpsId:string|null
  officialKey:string|null
  grossServiceCents:number
  status:'authorized'|'cancelled'|'reserved'|'uncertain'|'rejected'
  evidence:'official-verified'|'durable-local'|'unverified'
}
type Review={
  experienceId:string
  scopeRevision:string
  historyComplete:boolean
  reviewedServiceCents:number
  entries:readonly Entry[]
}
type BlockedReason='scope-unavailable'|'scope-changed'|'history-unverified'|'fractional-cent'|'inconsistent-history'|'reconciliation-required'|'overallocated'
type Balance={status:'blocked';reason:BlockedReason;availableCents:null}|{status:'reviewed-balance';availableCents:number;authorizedCents:number;reservedCents:number;reviewedServiceCents:number}
const block=(reason:BlockedReason):Balance=>({status:'blocked',reason,availableCents:null})
const cents=(v:unknown):v is number=>Number.isSafeInteger(v)&&typeof v==='number'&&v>=0
const identity=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=200

// Internal backend calculation only: inputs must originate from a trusted,
// consistent snapshot of actual official evidence and the durable local ledger.
// A client assertion, boolean, reference or checksum is not fiscal evidence.
// This library does not authorize issuance, allocate scope or persist anything.
export function fiscalAvailableBalance(experienceId:string,scopeRevision:string,scope:FiscalCommercialScope|null,review:Review|null):Balance{
  if(scope?.status!=='verified-commercial-scope')return block('scope-unavailable')
  if(!review||review.historyComplete!==true)return block('history-unverified')
  if(!identity(scopeRevision)||review.scopeRevision!==scopeRevision||review.experienceId!==experienceId)return block('scope-changed')
  const match=/^(\d{1,24})(?:\.(\d{1,24}))?$/.exec(scope.serviceNet)
  if(!match)return block('inconsistent-history')
  const fraction=match[2]??''
  if(/[1-9]/.test(fraction.slice(2)))return block('fractional-cent')
  const maximum=BigInt(match[1]!)*100n+BigInt(fraction.padEnd(2,'0').slice(0,2))
  if(!cents(review.reviewedServiceCents)||BigInt(review.reviewedServiceCents)>maximum||!Array.isArray(review.entries))return block('inconsistent-history')
  const ids=new Set<string>(),keys=new Set<string>()
  let authorized=0n,reserved=0n
  for(const entry of review.entries){
    if(entry.experienceId!==experienceId||!cents(entry.grossServiceCents)||entry.grossServiceCents===0)return block('inconsistent-history')
    // One current record per fiscal identity. Reconciliation must collapse
    // the local attempt and official response before calculating availability.
    if(entry.dpsId!==null){
      if(!identity(entry.dpsId)||ids.has(entry.dpsId))return block('inconsistent-history')
      ids.add(entry.dpsId)
    }
    if(entry.officialKey!==null){
      if(!identity(entry.officialKey)||keys.has(entry.officialKey))return block('inconsistent-history')
      keys.add(entry.officialKey)
    }
    if(entry.status==='uncertain')return block('reconciliation-required')
    if(entry.status==='reserved'){
      if(entry.evidence!=='durable-local'||!entry.dpsId||entry.officialKey!==null)return block('history-unverified')
      reserved+=BigInt(entry.grossServiceCents)
    }else if(entry.status==='authorized'||entry.status==='cancelled'){
      if(entry.evidence!=='official-verified'||!entry.officialKey)return block('history-unverified')
      if(entry.status==='authorized')authorized+=BigInt(entry.grossServiceCents)
    }else if(entry.status==='rejected'){
      // No automatic reuse of a rejected identity or release of an unknown
      // attempt. The trusted reconciliation process must first close it.
      return block('reconciliation-required')
    }else return block('inconsistent-history')
  }
  const remaining=BigInt(review.reviewedServiceCents)-authorized-reserved
  if(remaining<0n)return block('overallocated')
  return {status:'reviewed-balance',availableCents:Number(remaining),authorizedCents:Number(authorized),reservedCents:Number(reserved),reviewedServiceCents:review.reviewedServiceCents}
}
