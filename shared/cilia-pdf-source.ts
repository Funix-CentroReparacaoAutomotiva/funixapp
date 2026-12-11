import type {CiliaPdfHourlyRates} from './cilia-hourly.ts'

export type CiliaPdfEvidence={page:number;line:number;value:string}
export type CiliaPdfVisualAmount={value:string;raw:string;color:string;struck:boolean;x:number;y:number}
export type CiliaPdfRevisionEvidence={
 page:number;line:number;previousLine?:number;column?:number;rawLines:string[]
 previous:CiliaPdfVisualAmount;current:CiliaPdfVisualAmount
}
export type CiliaPdfRevisionReview={
 page:number;reason:'REVISION_VISUAL_AMBIGUOUS'|'REVISION_VISUAL_UNPAIRED'|'REVISION_LAYOUT_AMBIGUOUS'
 amounts:CiliaPdfVisualAmount[]
}
export type CiliaPdfIdentityField='vehicle'|'model'|'plate'|'chassis'|'color'|'partner'|'event'|'number'|'revision'|'status'
export type CiliaPdfTotalField='current'|'previous'|'difference'|'net'|'general'|'hours'|'labor'|'hourly'|'fixed'|'workshopParts'|'partnerGross'|'partnerNet'|'partnerDiscount'|'partnerIncluded'|'uncovered'|'deduction'
export type CiliaPdfSource={
 version:1
 identity:Partial<Record<CiliaPdfIdentityField,CiliaPdfEvidence>>
 authorization:{state:'authorized'|'not-authorized'|'pending'|'unknown';evidence:CiliaPdfEvidence|null;conclusions?:CiliaPdfEvidence[];repairDenied?:true}
 revision:{kind:'complement'|'revision'|'standard';state:'read'|'reconciled'|'review';history:'unavailable'|'verified'|'review'}
 revisions:CiliaPdfRevisionEvidence[]
 revisionReview?:CiliaPdfRevisionReview[]
 totals:Record<CiliaPdfTotalField,string|null>
 totalEvidence:Partial<Record<CiliaPdfTotalField,CiliaPdfEvidence[]>>
 reconciliation:{state:'reconciled'|'review'|'unavailable';total:string|null;difference:string|null;hours:string|null;knownHours:string|null;hoursState:'complete'|'partial'|'unavailable';undisclosedOperations:number;undisclosedCharge:'verified-zero'|'review'|'not-applicable';hourly:string|null;fixed:string|null;workshopParts:string|null}
 contributions:{
  covered:{rowIds:string[];hourly:string|null;fixed:string|null;workshopParts:string|null;partnerParts:string|null;total:string|null}
  uncovered:{rowIds:string[];hourly:string|null;fixed:string|null;parts:string|null;total:string|null}
  labor:{policy:'per-operation'|'per-category'|null;evidence:CiliaPdfTotalField|null;byOperation:string|null;byCategory:string|null}
  partnerDiscount:{gross:string;net:string;discount:string;rowIds:string[]}|null
 }
 rates:CiliaPdfHourlyRates
 items:{
  id:string;title:string;code:string|null;quantity:string;scope:string|null;area:string|null;page:number;line:number
  supplier:string;type:'part'|'service'|'unknown';revisionMarker:string|null
  amount:string|null;fixed:string|null;hours:string|null
  continuation?:{headerPage:number;headerLine:number;anchors:number}
  price:{gross:string|null;net:string|null;discount:{raw:string;value:string|null;unit:'percent'|'unspecified'}}
  operations:{kind:'T'|'RI'|'R'|'P';hours:string|null;rate:string|null;amount:string|null}[]
  issues:string[]
 }[]
 parts:{rowId:string;title:string;code:string|null;quantity:string;supplier:string;responsibility:'partner'|'workshop'|'unknown';gross:string|null;net:string|null}[]
 issues:string[]
}

/** Financial reconciliation and commercial eligibility are independent. */
export function requiresCiliaPdfCommercialReview(source:CiliaPdfSource|undefined):boolean{
 return !!source&&(source.revision.kind!=='standard'||source.authorization.repairDenied||!!source.contributions?.uncovered.rowIds.length||source.items.some(row=>row.type==='service'||row.fixed!==null))
}

/** Recognize only explicit DNC labels. These rows are outside a covered proposal. */
export function isCiliaUncovered(scope:string|null):boolean{
 return /^(?:SEM COBERTURA(?: \(DNC\))?|DNC)$/.test(scope?.trim().toUpperCase()??'')
}
