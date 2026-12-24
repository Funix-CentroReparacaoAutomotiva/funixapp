export const workshopPhases = [
  { id: 'scheduled', label: 'Agendado', commercial: 'Agendado', tone: 'neutral' },
  { id: 'entry-inspection', label: 'Inspeção de entrada', commercial: 'Inspeção', tone: 'blue' },
  { id: 'disassembly', label: 'Desmontagem', commercial: 'Produção', tone: 'yellow' },
  { id: 'bodywork', label: 'Funilaria', commercial: 'Produção', tone: 'yellow' },
  { id: 'preparation', label: 'Preparação', commercial: 'Produção', tone: 'yellow' },
  { id: 'paint', label: 'Pintura', commercial: 'Produção', tone: 'yellow' },
  { id: 'technical-services', label: 'Serviços técnicos', commercial: 'Produção', tone: 'yellow' },
  { id: 'detailing', label: 'Estética', commercial: 'Produção', tone: 'yellow' },
  { id: 'cleaning', label: 'Limpeza', commercial: 'Acabamento', tone: 'orange' },
  { id: 'exit-inspection', label: 'Vistoria final', commercial: 'Acabamento', tone: 'orange' },
  { id: 'finished', label: 'Aguardando entrega', commercial: 'Finalizado', tone: 'green' },
  { id: 'departed', label: 'Entregue', commercial: 'Fechamento', tone: 'purple' },
] as const

export type WorkshopPhase = typeof workshopPhases[number]['id']
export type DeliveryPlan = {
  reason:'authorization'|'entry'|'date'|'points'|'mapping'|'interval'|'consolidation'|'remaining'|null
  phases:{phase:WorkshopPhase;points:string|null;due:string;time?:string}[]
  manual?:boolean
  start:string|null;totalPoints:string|null;phase:WorkshopPhase|null;overdue:boolean
  replanned?:boolean
  scopePhases?:WorkshopPhase[]
}
export type WorkshopVehicle = {
  experienceId: string
  atendimentoId: string
  model: string
  plate: string
  customer: string
  payer: string
  scheduledEntry: string
  entryPurpose: import('./entry-inspection.ts').EntryPurpose|null
  deliveryDate: string | null
  phase: WorkshopPhase
  cancelled?:boolean
  hasIssuedBudget?:boolean
  phaseProjected?:boolean
  observedAt?:string
  awaitingStart?:boolean
  returnWithoutWorkEligible?:boolean
  returnedWithoutWork?:boolean
  deliveryRequiresReview?:boolean
  present: boolean
  blocked: boolean
  departedAt: string | null
  yardExitRecordedAt?: string
  yardDeliveryConfirmed?: boolean
  yardDeliveryEligible?: boolean
  commercialClosedAt: string | null
}
