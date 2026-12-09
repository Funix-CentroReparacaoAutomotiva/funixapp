import type {PreparedConfirmation} from './nfse-confirmation.mjs'
export type DpsDraftOptions={
  profile:{revision:string;cnpj:string;totalTaxBps:number;nbs:string|null;federalGroup:'none'|'observed-cst00'}
  address:{municipality:string;cep:string;street:string;number:string;district:string;complement?:string}
  series:string;number:string;issuedAt:string;recipientIsTomador:boolean
}
export function draftDps(prepared:PreparedConfirmation,options:DpsDraftOptions):string
