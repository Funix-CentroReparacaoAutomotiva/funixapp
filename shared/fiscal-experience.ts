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
    sourceLabels:Object.fromEntries(overview.budgets.map(b=>[b.id,b.documentNumber??b.label])),
    // Never derive fiscal availability from financial titles, payments or
    // gross budget totals. Historical invoices and service scope must be reconciled.
    availableServiceCents:null,
    priorInvoicesVerified:false,
    transmissionEnabled:false,
  } as const
}
