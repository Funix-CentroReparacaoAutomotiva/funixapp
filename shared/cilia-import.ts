import type {CiliaOriginNote} from './cilia-validation.ts'
import type {CiliaComparison,CiliaScopeReview} from './cilia-comparison.ts'
import type {CiliaFormat} from './cilia-preview.ts'
import type {CiliaCommercialEvidence} from './cilia-commercial-history.ts'
import type {CiliaTechnicalEvidence} from './cilia-technical-history.ts'
export type CiliaExclusionKind='operation'|'component'|'unclassified'
export type CiliaExclusion={kind:CiliaExclusionKind;id:string;reason:string}
export function ciliaPendingExclusions(p:CiliaComparison['pending']):Omit<CiliaExclusion,'reason'>[]{
 return [...p.operationIds.map(id=>({kind:'operation' as const,id})),...p.componentRowIds.map(id=>({kind:'component' as const,id})),...p.unclassifiedRowIds.map(id=>({kind:'unclassified' as const,id}))]
}
export type CiliaImportedNegotiation={target:string;original:string;final:string;adjustment:string;draft:{mode:'none'|'discount'|'discount_percent'|'adjust';value:string}}
export type CiliaImportReceipt={id:string;scenarioId:string;scenarioName:string;available:boolean;format:CiliaFormat;evidenceSha256:string;scope:'complete'|'reviewed-partial';createdAt:string;originalTotal:string;serviceCount:number;componentCount:number;excludedCount:number;commercialEvidence?:CiliaCommercialEvidence;negotiation?:CiliaImportedNegotiation;latestIssued?:{id:string;label:string;createdAt:string;total:string;cancelled:boolean}}
export type CiliaApplyResult={receipt:CiliaImportReceipt;created:boolean}
export type CiliaImportAudit={centralIntent?:string;review:CiliaScopeReview;exclusions:CiliaExclusion[];externalServicesReviewed:boolean;pieceLinks:{rowId:string;nativePieceId:string}[];serviceLinks:{operationIds:string[];nativeServiceLineId:string}[];componentLinks:{rowId:string;nativeComponentId:string}[];thirdPartyRows:string[];originNotes?:CiliaOriginNote[];technicalEvidence?:CiliaTechnicalEvidence;commercialEvidence?:CiliaCommercialEvidence;negotiation?:CiliaImportedNegotiation}
