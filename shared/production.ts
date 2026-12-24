import type {CustomerReference, CustomerReferences} from './customer.ts'
import {deliveryDateLabel} from './delivery-date.ts'

export function scheduledEntryLabel(entry: string): string {
  if(!entry)return 'Sem agendamento'
  const [date, time] = entry.split('T')
  return deliveryDateLabel(date) + (time ? ' às ' + time : ' · horário a combinar')
}

export type BudgetLifecycleState = 'negotiating' | 'consented' | 'authorized' | 'rejected' | 'executed' | 'cancelled'

export const budgetLifecycleLabels: Record<BudgetLifecycleState, string> = {
  negotiating: 'Negociando', consented: 'Consentido', authorized: 'Autorizado',
  rejected: 'Rejeitado', executed: 'Finalizado na entrega', cancelled: 'Cancelado',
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
  entryPurpose: import('./entry-inspection.ts').EntryPurpose | null
}

export type ExperienceInOperation = Pick<Experience, 'id' | 'customer' | 'vehicle' | 'scheduledEntry' | 'inOperation'> & {
  outsideWorkshop?: boolean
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
  fixedPriceRevision?:number
  complementary?:boolean
  replacementOf?:string
  workOrderNumber?: string
  workOrderStatus?: import('./work-order.ts').WorkOrder['operationalStatus']
  history: BudgetTransition[]
}

export type CommercialState = {
 commercialMode:'detailed'|'fixed-price'
 revision:number
 amountCents:number|null
 history:Array<{revision:number;commercialMode:'detailed'|'fixed-price';amountCents:number|null;effectiveDate:string|null;notes:string;actor:string;recordedAt:string}>
}
export type Lifecycle = {
  status:string; delivered:boolean; entered:boolean; financial:boolean; administrative:boolean; retry:boolean
  delivery?:{deliveredAt:string;recordedAt:string;operator:string;recipientId:string;recipient?:string;divergence:string|null}
}
export type ProductionOverview = {
  lifecycle?:Lifecycle
  commercial?:CommercialState
  experience: Experience | null
  atendimentoRevision: number
  deliveryDate: string | null
  references: Pick<CustomerReferences, 'person' | 'vehicle' | 'payer'>
  budgets: ProductionBudget[]
}
