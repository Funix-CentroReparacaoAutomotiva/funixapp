import type {CiliaHourlyCategory} from './cilia-hourly.ts'
import type {CiliaReviewContext} from './cilia-comparison.ts'
import type {CiliaFormat,CiliaPdfLaborReconciliation} from './cilia-preview.ts'

export const CILIA_COMMERCIAL_EVIDENCE_VERSION='cilia-commercial-evidence-v1'
export type CiliaCommercialPartner={id:string;name:string;type:'Associação'|'Seguradora'}
export type CiliaCommercialCategory={
 category:CiliaHourlyCategory;operationCount:number;amountCount:number;sourceGross:string|null;nativeLabor:string|null;
 state:'comparable'|'reference-only'|'unavailable';percent:string|null
}
export type CiliaCommercialComparison={
 source:{format:CiliaFormat;issuerName:string|null;state:'xml-verified'|'pdf-summary-verified'|'unverified';labor:string|null;workshopParts:string|null;workshopNet:string|null;global:string|null;pdfNetTotal:string|null;adjustment:string|null;adjustmentKind:string|null;deductible:string|null;deduction:string|null}
 native:{tableId:string|null;context:CiliaReviewContext;labor:string|null;components:string|null;total:string|null}
 categories:CiliaCommercialCategory[];
 laborPercent:string|null
 // Optional to preserve historical V1 receipts without rewriting them.
 laborBasis?:'xml-full'|'pdf-labor-only'|null
 pdfLabor?:CiliaPdfLaborReconciliation
}
export type CiliaCommercialEvidence=CiliaCommercialComparison&{version:typeof CILIA_COMMERCIAL_EVIDENCE_VERSION;partner:CiliaCommercialPartner|null;independentlyReviewed:boolean}
export type CiliaCommercialHistory={
 partner:CiliaCommercialPartner;tableId:string;cases:number;pdfCases:number;comparableCases:number;pdfComparableCases?:number;
 labor:{source:string;native:string;percent:string}|null;
 categories:{category:CiliaHourlyCategory;cases:number;source:string;native:string;percent:string}[]
}
