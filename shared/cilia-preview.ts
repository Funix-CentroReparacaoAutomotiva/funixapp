// Read-only public contract for the operator's import preview. An observed
// source value is never a native price, quantity of work, or approval.
import type {CiliaPdfSource} from './cilia-pdf-source.ts'
import type {CiliaPdfHourlyRates} from './cilia-hourly.ts'
export const CILIA_UPLOAD_MAX_BYTES=512*1024
export type CiliaFormat='xml'|'pdf'
export type CiliaSteering='left'|'right'|'unknown'
export type CiliaPreviewCapabilities={enabled:boolean;maxBytes:number;canWrite:false;canApply?:true;dictionaryAvailable?:boolean;dictionaryCanRemember?:boolean;scenarioAvailable?:boolean}
export type CiliaGroupingSuggestion={pieceId:string;code:string;name:string;reason:string;version:string;kind:'alias'|'context';anchorRowId?:string}
export type CiliaPreviewRow={
 id:string;name:string;code:string|null;quantity:string;scope:string|null;area:string|null
 sourceType:string|null;typeKind:string;removalKind:string|null;replacement:boolean;supply:string;supplyKind:string
 grossPrice:string|null;netPrice:string|null;discount:{raw:string;value:string|null;unit:'percent'|'unspecified'}
 revisionMarker:string|null;page:number|null;line:number|null
 grouping?:CiliaGroupingSuggestion
 issues:string[];piece:{state:'candidate'|'review'|'unmapped';candidates:{pieceId:string;code:string;name:string}[];issues:string[]}
 operations:{sourceId:string;kind:'T'|'RI'|'R'|'P'|'manual';hours:string|null;rate:string|null;amount:string|null;issues:string[];
  candidates:{serviceId:string;name:string;dimensions:{dimensionId:string;name:string}[]}[]}[]
}
/** Title-based specialty hypotheses must never be preselected. A previously
 * reviewed exact dictionary entry is handled separately by the operator UI. */
export const CILIA_SPECIALTY_TITLE_REVIEW='SPECIALTY_TITLE_REVIEW'
export function ciliaInitialServiceId(op:CiliaPreviewRow['operations'][number],services:readonly {id:string}[]):string{
 if(op.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW)||op.candidates.length!==1)return ''
 const id=op.candidates[0]!.serviceId
 return services.some(s=>s.id===id)?id:''
}
// PDF summary accounting is deliberately separate from the XML row-level
// financial integrity contract. The reported total may include non-workshop
// amounts; absent or dashed values are null, never inferred zero.
export type CiliaPdfFinancial={
 state:'summary-verified'|'review'|'unavailable';page:number|null
 values:{labor:string|null;workshopParts:string|null;partnerParts:string|null;workshopGross:string|null;workshopDiscount:string|null;partnerGross:string|null;partnerDiscount:string|null;generalTotal:string|null;netTotal:string|null;partnerIncluded:string|null;uncoveredIncluded:string|null;adjustment:string|null}
 adjustmentKind:'participation'|'uncovered'|'partner-parts'|null;issues:string[]
}
export type CiliaPdfVehicle={state:'read'|'review'|'unavailable';plate:string|null;page:number|null;line?:number;chassis?:string;color?:string}
export type CiliaPdfLaborReconciliation={
 state:'verified'|'partial-match'|'review'|'unavailable';operationCount:number;pricedCount:number;
 reportedLabor:string|null;knownLabor:string|null;difference:string|null;issues:string[]
}
export type CiliaPreview={
 format:CiliaFormat;evidenceSha256:string;attendance:{id:string;plate:string;revision:number};plateComparison:'match'|'mismatch'|'unknown'
 identity:{number:string;revision:string;plate:string|null;issuerName:string;status:string}|null
 financialIntegrity:'verified'|'review'|'not-verified'
 pdfSource?:CiliaPdfSource
 pdfFinancial?:CiliaPdfFinancial
 pdfHourlyRates?:CiliaPdfHourlyRates
 pdfVehicle?:CiliaPdfVehicle
 pdfLabor?:CiliaPdfLaborReconciliation
 reportedTotals:{global:string;workshopNet:string;labor:string;workshopParts:string;deductible:string;deduction:string}|null
 rows:CiliaPreviewRow[];unresolved:{page:number;line:number;scope:string|null;area:string|null;rawLines:string[];issues:string[]}[]
 issues:string[];requiresOperatorReview:true;canWrite:false
}
