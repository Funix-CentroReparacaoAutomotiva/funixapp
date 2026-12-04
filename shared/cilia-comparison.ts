import type {CiliaPreview} from './cilia-preview.ts'
import type {CiliaDictionaryPreview} from './cilia-dictionary.ts'
import type {Calculation} from './pricing.ts'

// Review inputs are choices of native catalog identities and explicit work
// quantities/costs. Source hours and sale prices are never native inputs.
export type CiliaReviewContext={catalogDigest:string;configurationRevision:number;settingsRevision:number}
// Only configuration conditions that invariably prevent a valid native
// scenario. The pricing engine still checks the complete selection.
export type CiliaDimensionConfigurationIssue='MISSING_STAGES'|'MISSING_STAGE_ENERGY'
export type CiliaReviewDimension={id:string;name:string;configurationIssue?:CiliaDimensionConfigurationIssue}
export const ciliaDimensionIssueLabel=(issue:CiliaDimensionConfigurationIssue)=>issue==='MISSING_STAGES'?'Sem etapas configuradas':'Energia técnica incompleta'
export type CiliaReviewCatalog={
 pieces:{id:string;name:string;code:string}[];
 services:{id:string;name:string;dimensions:CiliaReviewDimension[]}[]
}
export type CiliaReviewPreview=CiliaPreview&{reviewContext:CiliaReviewContext;reviewCatalog:CiliaReviewCatalog;dictionary:CiliaDictionaryPreview}
export type CiliaScopeReview={
 evidenceSha256:string;attendanceRevision:number;context:CiliaReviewContext;vehicleReviewed:true
 assignments:{rowId:string;pieceId:string;reason:string}[]
 groups:{operationIds:string[];serviceId:string;dimensionId:string;quantity:string;reason:string}[]
 components:{rowId:string;quantity:string;manualCost:string;reason:string}[]
}
export type CiliaComparison={
 calculation:Calculation
 context:CiliaReviewContext
 scope:'recognized-complete'|'partial'
 pending:{operationIds:string[];componentRowIds:string[];unclassifiedRowIds:string[];unresolvedBlocks:number}
 groups:{lineId:string;operationIds:string[];sourceAmount:string|null}[]
 components:{lineId:string;rowId:string}[]
 thirdParty:{rowId:string;name:string;supply:string;quantity:string;sourceNetPrice:string|null}[]
 financial:{state:'comparable'|'unverified';sourceLabor:string|null;sourceWorkshopParts:string|null;sourceWorkshopNet:string|null;
  laborDifference:string|null;componentsDifference:string|null;totalDifference:string|null;
  laborDiscount:{amount:string;serviceNet:string;total:string}|null}
 canWrite:false;requiresOperatorReview:true
}

// Explicitly approved alternatives replace only the native representation of
// an existing group. Source operation IDs, piece and components stay fixed.
export type CiliaAlternative=Omit<CiliaScopeReview['groups'][number],'operationIds'>
export type CiliaAlternativeGroup={groupIndex:number;options:CiliaAlternative[]}
export type CiliaOptimization={
 state:'matched'|'no-match'|'unverified'|'search-limit'|'native-conflict'
 combinations:number;tested:number
 selection:{groupIndex:number;option:CiliaAlternative;price:string}[]
 groupDeviation:string|null;comparison:CiliaComparison|null
 canWrite:false;requiresOperatorReview:true
}
