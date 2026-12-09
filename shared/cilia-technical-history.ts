import type {CiliaGroupEvidence} from './cilia-dimension-assistance.ts'
import type {CiliaPreparedGroup} from './cilia-grouped-review.ts'
export const CILIA_TECHNICAL_EVIDENCE_VERSION='cilia-technical-evidence-v1'
export const CILIA_HISTORY_MIN_CASES=3
export type CiliaTechnicalObservation={
 pieceId:string;serviceId:string;dimensionId:string;quantity:string;nativeServiceLineId:string
 operationIds:string[];independentConfirmed:boolean
 evidence:Omit<CiliaGroupEvidence,'prompt'>
 sourceOperations:{operationId:string;kind:string;reportedHours:string|null;sourceQuantity:string;eligibleHours:string|null;timeIssue:string|null;scopeFingerprint:string}[]
 signature:string|null
 limitations:string[]
 catalogRevisions:{piece:number;service:number;dimension:number}
}
export type CiliaTechnicalEvidence={version:typeof CILIA_TECHNICAL_EVIDENCE_VERSION;groups:CiliaTechnicalObservation[]}
export type CiliaDimensionHistory={pieceId:string;serviceId:string;operationIds:string[];cases:number;state:'insufficient'|'divergent'|'consistent';dimensionId:string|null}
export function ciliaHistoryForGroup(history:readonly CiliaDimensionHistory[]|undefined,group:Pick<CiliaPreparedGroup,'pieceId'|'serviceId'|'operationIds'>){
 const ids=new Set(group.operationIds)
 if(ids.size!==group.operationIds.length)return null
 const matches=history?.filter(h=>h.pieceId===group.pieceId&&h.serviceId===group.serviceId&&h.operationIds.length===ids.size&&new Set(h.operationIds).size===ids.size&&h.operationIds.every(id=>ids.has(id)))??[]
 return matches.length===1?matches[0]!:null
}
