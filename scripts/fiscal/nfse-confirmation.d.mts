// Declarations of the existing experimental JS contract; no second validator.
export const SERVICE_MUNICIPALITY: '3118601'
export type ConfirmationContext={experienceId:string;sourceRevision:string;profileRevision:string;availableCents:number}
export type ConfirmationValues={competence:string;tomador:{kind:'CPF'|'CNPJ';document:string;name:string};description:string;serviceCents:number;issRetention:'retained'|'not_retained';issRateBps:number|null}
export type ConfirmationSnapshot=Readonly<ConfirmationContext & ConfirmationValues & {municipality:'3118601';issRetainedCents:number;netAfterIssCents:number}>
export type PreparedConfirmation=Readonly<{snapshot:ConfirmationSnapshot;digest:string}>
export function prepareConfirmation(context:ConfirmationContext,values:ConfirmationValues):PreparedConfirmation
export function confirmationMatches(prepared:PreparedConfirmation,expectedDigest:string):boolean
