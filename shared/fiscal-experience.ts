import type {ProductionOverview} from './production.ts'

// Read-only fiscal context. These references are evidence for the future
// backend review, not an authorization or a calculation of the tax base.
export function fiscalExperienceContext(overview:ProductionOverview,experienceId:string){
  const experience=overview.experience
  if(!experience||experience.id!==experienceId)throw new Error('O vínculo da Experiência mudou. Atualize a consulta.')
  return {
    experienceId:experience.id,
    experienceRevision:experience.revision,
    atendimentoRevision:overview.atendimentoRevision,
    customer:experience.customer,
    payer:experience.payer,
    scopeCandidates:overview.budgets.filter(b=>!b.legacyOrder&&b.workOrderStatus!=='superseded'&&b.workOrderStatus!=='review-required'&&(b.state==='authorized'||b.state==='executed')).map(b=>({
      id:b.id,label:b.documentNumber??b.label,commercialTotal:b.total,state:b.state,
    })),
    commercialScope:overview.fiscalCommercialScope??null,
    fiscalHistory:overview.fiscalHistory??null,
    fiscalReservations:overview.fiscalReservations??null,
    sourceLabels:Object.fromEntries(overview.budgets.map(b=>[b.id,b.documentNumber??b.label])),
    // Never derive fiscal availability from financial titles, payments or
    // gross budget totals. Historical invoices and service scope must be reconciled.
    availableServiceCents:null,
    priorInvoicesVerified:false,
    transmissionEnabled:false,
  } as const
}


export type FiscalRecipientChoice='customer'|'payer'|'other'

// Never infer tomador from payer type. A suggestion is a label only:
// the commercial references currently do not contain verified CPF/CNPJ.
export function fiscalRecipientSuggestion(context:ReturnType<typeof fiscalExperienceContext>,choice:FiscalRecipientChoice){
  const reference=choice==='customer'?context.customer:choice==='payer'?context.payer:null
  return {choice,name:reference?.text.trim()??'',document:''}
}

// Domestic numeric CPF/CNPJ only in the initial profile. This verifies digits,
// not ownership, registration status, fiscal eligibility or authorization.
export function fiscalRecipientDocument(value:string):'CPF'|'CNPJ'|null{
  if(!/^[0-9.\-\/\s]+$/.test(value)||value.length>24)return null
  const digits=value.replace(/[.\-\/\s]/g,'')
  if(!/^(?:\d{11}|\d{14})$/.test(digits)||/^(\d)\1+$/.test(digits))return null
  const n=[...digits].map(Number)
  if(n.length===11){
    const digit=(length:number)=>{const rem=n.slice(0,length).reduce((sum,v,i)=>sum+v*(length+1-i),0)%11;return rem<2?0:11-rem}
    return digit(9)===n[9]&&digit(10)===n[10]?'CPF':null
  }
  const digit=(weights:number[])=>{const rem=weights.reduce((sum,w,i)=>sum+w*n[i]!,0)%11;return rem<2?0:11-rem}
  return digit([5,4,3,2,9,8,7,6,5,4,3,2])===n[12]&&digit([6,5,4,3,2,9,8,7,6,5,4,3,2])===n[13]?'CNPJ':null
}
