import {fiscalAvailableBalance} from './fiscal-available-balance.ts'

type Scope=Parameters<typeof fiscalAvailableBalance>[2]
type Review=NonNullable<Parameters<typeof fiscalAvailableBalance>[3]>
type Entry=Review['entries'][number]
type Note={environment:1|2;experienceId:string;officialKey:string;dpsId:string|null;grossServiceCents:number;status:'authorized'|'cancelled'}
type Attempt={environment:1|2;experienceId:string;dpsId:string;grossServiceCents:number;state:'reserved'|'reconciliation_required'}
type Snapshot={
  environment:1|2
  experienceId:string
  scopeRevision:string
  reviewedServiceCents:number
  // Only an internal trusted evidence provider may construct this snapshot.
  // Completeness covers earlier portal notes, candidate XMLs, financial clues,
  // current official events and the durable dispatch ledger at one revision.
  historyComplete:boolean
  notes:readonly Note[]
  attempts:readonly Attempt[]
}
const blocked=()=>({status:'blocked' as const,reason:'reconciliation-required' as const,availableCents:null})
const validDps=(id:string)=>typeof id==='string'&&/^DPS[0-9]{42}$/.test(id)
const validKey=(id:string)=>typeof id==='string'&&/^[0-9]{50}$/.test(id)
const validCents=(n:number)=>Number.isSafeInteger(n)&&n>0

// Offline internal adapter, not an evidence verifier or an emission gate.
// Never construct Snapshot from browser input, candidate XML metadata,
// POC simulation outcomes, a successful HTTP status or a signature alone.
// No writes, dispatch, external requests or implicit release of a reservation.
export function reconcileFiscalBalance(experienceId:string,scopeRevision:string,environment:1|2,scope:Scope,snapshot:Snapshot|null){
  if(!snapshot||snapshot.historyComplete!==true)return fiscalAvailableBalance(experienceId,scopeRevision,scope,null)
  if(![1,2].includes(environment)||snapshot.environment!==environment||snapshot.experienceId!==experienceId||snapshot.scopeRevision!==scopeRevision||!Array.isArray(snapshot.notes)||!Array.isArray(snapshot.attempts))return blocked()
  const keys=new Set<string>(),notesByDps=new Map<string,Note>(),attemptIds=new Set<string>()
  const entries:Entry[]=[]
  for(const note of snapshot.notes){
    if(note.environment!==environment||note.experienceId!==experienceId||!validKey(note.officialKey)||keys.has(note.officialKey)||!validCents(note.grossServiceCents)||!['authorized','cancelled'].includes(note.status))return blocked()
    keys.add(note.officialKey)
    if(note.dpsId!==null){
      if(!validDps(note.dpsId)||notesByDps.has(note.dpsId))return blocked()
      notesByDps.set(note.dpsId,note)
    }
    entries.push({experienceId,dpsId:note.dpsId,officialKey:note.officialKey,grossServiceCents:note.grossServiceCents,status:note.status,evidence:'official-verified'})
  }
  for(const attempt of snapshot.attempts){
    if(attempt.environment!==environment||attempt.experienceId!==experienceId||!validDps(attempt.dpsId)||attemptIds.has(attempt.dpsId)||!validCents(attempt.grossServiceCents)||!['reserved','reconciliation_required'].includes(attempt.state))return blocked()
    attemptIds.add(attempt.dpsId)
    const official=notesByDps.get(attempt.dpsId)
    if(official){
      // Only a dispatched attempt may reconcile with an official document.
      // A merely reserved identity appearing at SEFIN is a conflict.
      if(attempt.state!=='reconciliation_required'||attempt.grossServiceCents!==official.grossServiceCents)return blocked()
      continue
    }
    if(attempt.state==='reconciliation_required')return blocked()
    entries.push({experienceId,dpsId:attempt.dpsId,officialKey:null,grossServiceCents:attempt.grossServiceCents,status:'reserved',evidence:'durable-local'})
  }
  return fiscalAvailableBalance(experienceId,scopeRevision,scope,{experienceId,scopeRevision,historyComplete:true,reviewedServiceCents:snapshot.reviewedServiceCents,entries})
}
