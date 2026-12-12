import type {CiliaReviewCatalog,CiliaReviewContext} from './cilia-comparison.ts'
import type {CiliaHourlyLine} from './cilia-hourly.ts'
import type {CiliaPdfFinancial,CiliaPdfLaborReconciliation,CiliaPreview,CiliaPreviewRow,CiliaSteering} from './cilia-preview.ts'
import type {CiliaImportReceipt} from './cilia-import.ts'
import type {CiliaCommercialComparison} from './cilia-commercial-history.ts'

export const CILIA_WHOLE_VEHICLE='funix:peca:veiculo_completo'
export const CILIA_VALIDATION_MAX_FILES=12
export type CiliaComponentCost={quantity:string;manualCost:string}
export type CiliaValidationCorrections={pieces:Record<string,string>;services:Record<string,string>;components?:Record<string,CiliaComponentCost>}
export type CiliaValidationComponent={rowId:string;name:string;pieceId:string|null;supplyKind:CiliaPreviewRow['supplyKind'];sourceQuantity:string;sourceNet:string|null;selection?:CiliaComponentCost;nativeTotal:string|null}
export type CiliaValidationDimensions=Record<string,{dimensionId:string;quantity:string}>
export type CiliaValidationAmount={amount:string|null;priced:number;count:number;partial:boolean}
export type CiliaOriginNote={
 evidenceSha256:string;rowId:string;operationIds:string[];description:string;code:string|null;page:number|null;line:number|null
}
export function ciliaOriginNote(evidenceSha256:string,row:CiliaPreviewRow,operationIds:string[]):CiliaOriginNote{
 return {evidenceSha256,rowId:row.id,operationIds,description:row.name,code:row.code,page:row.page,line:row.line}
}
export type CiliaValidationOperation={
 id:string;kind:CiliaPreviewRow['operations'][number]['kind'];hours:string|null;rate:string|null;amount:string|null
 method:'explicit'|'hourly'|null;basis:'gross-labor'|'explicit-net'|null;eligibility:CiliaHourlyLine['reason']
}
export type CiliaValidationRow={
 note:CiliaOriginNote;scope:string|null;area:string|null;supply:string;quantity:string
 prices:{gross:string|null;net:string|null;discount:CiliaPreviewRow['discount']}|null
 operations:CiliaValidationOperation[]
}
export type CiliaValidationService={
 key:string;serviceId:string|null;name:string;rows:CiliaValidationRow[];source:CiliaValidationAmount;native:CiliaValidationAmount
 dimensionable:boolean
 selection?:{dimensionId:string;quantity:string;reason:string;origin:'estimated'|'operator'}
}
export type CiliaValidationPiece={
 key:string;pieceId:string|null;name:string;residual:boolean;services:CiliaValidationService[];source:CiliaValidationAmount;native:CiliaValidationAmount
}
export type CiliaValidationNegotiation={
 target:string|null;original:string|null;percent:string|null;adjustment:string|null;final:string|null;residual:string|null;state:'estimated'|'partial'|'unavailable';mode:'none'|'discount'|'increase';message?:string
}
export type CiliaValidation={
 components?:CiliaValidationComponent[];
 componentSubtotal?:string|null;
 scenarioTotal?:string|null;
 scenario?:{enabled:boolean;blockers:string[];receipt?:CiliaImportReceipt};
 attendance?:{id:string;revision:number;displayNumber?:string;plate:string;plateComparison:CiliaPreview['plateComparison']};
 dictionary?:{enabled:boolean;revision:number;steering:CiliaSteering;reused:number;canRemember?:boolean;learnableOperationIds?:string[];saved?:number};
 context:CiliaReviewContext;evidenceSha256:string;catalog:CiliaReviewCatalog;pieces:CiliaValidationPiece[]
 source:CiliaValidationAmount;native:CiliaValidationAmount;pdfSource?:CiliaPreview['pdfSource'];financial?:CiliaPdfFinancial;labor?:CiliaPdfLaborReconciliation
 comparison?:CiliaCommercialComparison;unresolved:CiliaPreview['unresolved'];issues:string[];duplicateCount:number
 needsResidualAcceptance:boolean;tableName:string|null;pricingErrors:string[];pricingAssumptions?:string[];negotiation:CiliaValidationNegotiation
}
