import type {CustomerReference, CustomerReferences} from './customer.ts'
import {deliveryDateLabel} from './delivery-date.ts'

export function scheduledEntryLabel(entry: string): string {
  const [date, time] = entry.split('T')
  return deliveryDateLabel(date) + (time ? ' às ' + time : ' · horário a combinar')
}

export type BudgetLifecycleState = 'negotiating' | 'consented' | 'authorized' | 'rejected' | 'executed' | 'cancelled'

export const budgetLifecycleLabels: Record<BudgetLifecycleState, string> = {
  negotiating: 'Negociando', consented: 'Consentido', authorized: 'Autorizado',
  rejected: 'Rejeitado', executed: 'Executado', cancelled: 'Cancelado',
}

export type BudgetTransition = {
  from: BudgetLifecycleState | null
  to: BudgetLifecycleState
  origin: 'commercial' | 'technical'
  occurredAt: string
  reason: string | null
  actorSource: 'authenticated-session-confirmation'
  operatorId: string|null
}

export type ExperienceParties = {customer: CustomerReference; vehicle: CustomerReference; payer: CustomerReference}
export type Experience = ExperienceParties & {
  id: string
  revision: number
  scheduledEntry: string
  deliveryDate: string | null
  inOperation: boolean
}

export type ExperienceInOperation = Pick<Experience, 'id' | 'customer' | 'vehicle' | 'scheduledEntry' | 'inOperation'> & {
  atendimentoId: string
}

export type ProductionBudget = {
  id: string
  label: string
  documentNumber?: string
  total: string
  state: BudgetLifecycleState | null
  legacyOrder: boolean
  scenarioId?:string
  complementary?:boolean
  workOrderNumber?: string
  workOrderStatus?: import('./work-order.ts').WorkOrder['operationalStatus']
  history: BudgetTransition[]
}

/** Commercial evidence only, not an approved tax base or available fiscal balance. */
export type FiscalCommercialScope =
  | {status:'no-authorized-order'|'requires-consolidation'|'incomplete'; sources:[]}
  | {status:'verified-commercial-scope'; sources:{budgetId:string;serviceNet:string;componentSubtotal:string;commercialTotal:string}[];serviceNet:string;componentSubtotal:string;commercialTotal:string}

/** Only evidence candidates, never official authorization or available balance. */
export type FiscalHistoryOverview = {
  status:'unreconciled'
  financialReferences:{number:string;settlementCount:number;hasReversedSettlement:boolean}[]
  candidates:{environment:1|2;keySuffix:string;recordedAt:string;status:'pending-verification'}[]
  archiveProvisioned:boolean
}

/** Local preparation records only; no assertion of official status or fiscal balance. */
export type FiscalReservationOverview = {
  environment:2
  reservedCount:number
  uncertaintyMarkedCount:number
}

export type ProductionOverview = {
  fiscalReservations?:FiscalReservationOverview
  fiscalHistory?:FiscalHistoryOverview
  fiscalCommercialScope?: FiscalCommercialScope
  experience: Experience | null
  atendimentoRevision: number
  deliveryDate: string | null
  references: Pick<CustomerReferences, 'person' | 'vehicle' | 'payer'>
  budgets: ProductionBudget[]
}
