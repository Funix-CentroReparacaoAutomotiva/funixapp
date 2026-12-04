// Read-only public contract for the operator's import preview. An observed
// source value is never a native price, quantity of work, or approval.
export const CILIA_UPLOAD_MAX_BYTES=512*1024
export type CiliaFormat='xml'|'pdf'
export type CiliaSteering='left'|'right'|'unknown'
export type CiliaPreviewCapabilities={enabled:boolean;maxBytes:number;canWrite:false}
export type CiliaPreviewRow={
 id:string;name:string;code:string|null;quantity:string;scope:string|null;area:string|null
 sourceType:string|null;typeKind:string;removalKind:string|null;replacement:boolean;supply:string;supplyKind:string
 grossPrice:string|null;netPrice:string|null;discount:{raw:string;value:string|null;unit:'percent'|'unspecified'}
 revisionMarker:string|null;page:number|null;line:number|null
 issues:string[];piece:{state:'candidate'|'review'|'unmapped';candidates:{pieceId:string;code:string;name:string}[];issues:string[]}
 operations:{sourceId:string;kind:'T'|'RI'|'R'|'P'|'manual';hours:string|null;rate:string|null;amount:string|null;issues:string[];
  candidates:{serviceId:string;name:string;dimensions:{dimensionId:string;name:string}[]}[]}[]
}
export type CiliaPreview={
 format:CiliaFormat;evidenceSha256:string;attendance:{id:string;plate:string;revision:number};plateComparison:'match'|'mismatch'|'unknown'
 identity:{number:string;revision:string;plate:string|null;issuerName:string;status:string}|null
 financialIntegrity:'verified'|'review'|'not-verified'
 reportedTotals:{global:string;workshopNet:string;labor:string;workshopParts:string;deductible:string;deduction:string}|null
 rows:CiliaPreviewRow[];unresolved:{page:number;line:number;scope:string|null;area:string|null;rawLines:string[];issues:string[]}[]
 issues:string[];requiresOperatorReview:true;canWrite:false
}
