import {fiscalAvailableBalance} from './fiscal-available-balance.ts'

type Scope=Parameters<typeof fiscalAvailableBalance>[2]
type Review=NonNullable<Parameters<typeof fiscalAvailableBalance>[3]>
type Entry=Review['entries'][number]
type Cancellation={eventCode:'101101'|'105104'|'305101';replacementKey:null}|{eventCode:'105102';replacementKey:string}
type Note={environment:1|2;experienceId:string;officialKey:string;dpsId:string|null;grossServiceCents:number}&(
  {status:'authorized';cancellation?:never}|{status:'cancelled';cancellation:Cancellation}
)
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
const validDps=(id:string)=>typeof id==='string'&&id.length===45&&/^DPS[0-9]{42}$/.test(id)
const validKey=(id:string)=>typeof id==='string'&&id.length===50&&/^[0-9]{50}$/.test(id)
const validCents=(n:number)=>Number.isSafeInteger(n)&&n>0

// Offline internal adapter, not an evidence verifier or an emission gate.
// Never construct Snapshot from browser input, candidate XML metadata,
// POC simulation outcomes, a successful HTTP status or a signature alone.
// No writes, dispatch, external requests or implicit release of a reservation.
export function reconcileFiscalBalance(experienceId:string,scopeRevision:string,environment:1|2,scope:Scope,snapshot:Snapshot|null){
  if(!snapshot||snapshot.historyComplete!==true)return fiscalAvailableBalance(experienceId,scopeRevision,scope,null)
  if(![1,2].includes(environment)||snapshot.environment!==environment||snapshot.experienceId!==experienceId||snapshot.scopeRevision!==scopeRevision||!Array.isArray(snapshot.notes)||!Array.isArray(snapshot.attempts))return blocked()
  const keys=new Map<string,Note>(),notesByDps=new Map<string,Note>(),attemptIds=new Set<string>()
  const replacements=new Map<string,string>(),replacementTargets=new Set<string>()
  const entries:Entry[]=[]
  for(const note of snapshot.notes){
    if(note.environment!==environment||note.experienceId!==experienceId||!validKey(note.officialKey)||keys.has(note.officialKey)||!validCents(note.grossServiceCents)||!['authorized','cancelled'].includes(note.status))return blocked()
    keys.set(note.officialKey,note)
    // A trusted status must retain the verified cancellation event semantics.
    // A request, denial or unknown cancellation cannot release a balance.
    if(note.status==='cancelled'){
      const event=note.cancellation
      if(!event)return blocked()
      if(event.eventCode==='105102'){
        if(!validKey(event.replacementKey)||event.replacementKey===note.officialKey||replacementTargets.has(event.replacementKey))return blocked()
        replacements.set(note.officialKey,event.replacementKey)
        replacementTargets.add(event.replacementKey)
      }else if(!['101101','105104','305101'].includes(event.eventCode)||event.replacementKey!==null)return blocked()
    }else if(note.cancellation!==undefined)return blocked()
    if(note.dpsId!==null){
      if(!validDps(note.dpsId)||notesByDps.has(note.dpsId))return blocked()
      notesByDps.set(note.dpsId,note)
    }
    entries.push({experienceId,dpsId:note.dpsId,officialKey:note.officialKey,grossServiceCents:note.grossServiceCents,status:note.status,evidence:'official-verified'})
  }
  // Every replacement must be part of the same complete verified XP history.
  // Traverse each chain once, rejecting missing links, branching and cycles.
  // Terminal notes are counted exactly once by the existing balance function.
  const visited=new Set<string>()
  for(const start of replacements.keys()){
    const path=new Set<string>()
    let cursor=start
    while(!visited.has(cursor)){
      if(path.has(cursor)||!keys.has(cursor))return blocked()
      path.add(cursor)
      const next=replacements.get(cursor)
      if(next===undefined)break
      cursor=next
    }
    for(const key of path)visited.add(key)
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
