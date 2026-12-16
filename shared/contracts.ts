import type {CustomerReferences} from './customer.ts'
export interface ApiError {
  error: { code: string; message: string; requestId: string }
}

export const ATENDIMENTO_STAGES = [
  { id: 'novo-lead', name: 'Novo lead' },
  { id: 'aguardando-dados', name: 'Aguardando dados' },
  { id: 'em-negociacao', name: 'Em negociação' },
  { id: 'morno', name: 'Morno' },
  { id: 'frio', name: 'Frio' },
  { id: 'rejeitados', name: 'Encerrados' },
] as const

export const administrativeDuplicatePrefix = 'Duplicidade administrativa. Atendimento principal: '

export function isAdministrativeDuplicate(record: Pick<Atendimento,'closedAt'|'explicitRefusal'|'rejectionReason'>) {
  return !!record.closedAt && !record.explicitRefusal && record.rejectionReason.startsWith(administrativeDuplicatePrefix)
}

// Administrative closures reuse closed_at; raw rejeitados is reserved for actual refusal.
export function isAdministrativeClosure(record: Pick<Atendimento,'closedAt'|'explicitRefusal'|'rejectionReason'>) {
  return !!record.closedAt && !record.explicitRefusal && !!record.rejectionReason.trim()
}
export function projectFunnelStage(record:Atendimento):Atendimento {
  return isAdministrativeClosure(record)?{...record,stage:'rejeitados'}:record
}

export type AtendimentoStage = typeof ATENDIMENTO_STAGES[number]['id']

export const ATENDIMENTO_PURPOSES = {
  unclassified: 'A classificar',
  non_commercial: 'Não comercial',
  commercial: 'Comercial',
} as const
export type AtendimentoPurpose = keyof typeof ATENDIMENTO_PURPOSES

export interface Atendimento {
  /** Identificação pública sequencial, independente do UUID técnico. */
  displayNumber?: string
  purpose?: AtendimentoPurpose
  channel?: string
  origin?: 'initial' | 'recurrence' | 'rework'
  chatIdentity?: {name:string;phone:string;conversationId:string;observedPhone?:string}
  closedAt?: string | null
  references?: CustomerReferences
  principalIdentity?: PrincipalIdentity
  lastContactAt?: string | null
  commercialValue?: {min: string; max: string} | null
  id: string
  phone: string
  phoneNormalized: string | null
  name: string
  vehicle: string
  brand: string
  model: string
  fabricationYear: string | null
  modelYear: string | null
  /** Current operational forecast, YYYY-MM-DD in local calendar; not the actual handover. */
  deliveryDate?: string | null
  plate: string
  reason: string
  notes: string
  stage: AtendimentoStage
  rejectionReason: string
  explicitRefusal: boolean
  createdAt: string
  updatedAt: string
  revision: number
}

/** Open manual-creation candidate; a match requests review, never a forced merge. */
export interface DuplicateAtendimento {
  id:string
  name:string
  vehicle:string
  plate:string
  stage:string
  revision:number
}

export interface AtendimentoList {
  items: Atendimento[]
  total: number
  nextOffset: number | null
  stages: typeof ATENDIMENTO_STAGES
}

export type AtendimentoInput = {confirmedPhones?:string[];closed?:boolean;deliveryDateReason?:string;acquisitionSource?:'manual'|'whatsapp'|'email'|'association'|'insurer'} & Partial<Pick<Atendimento, 'phone' | 'references' |
  'name' | 'channel' | 'vehicle' | 'brand' | 'model' | 'fabricationYear' | 'modelYear' | 'deliveryDate' | 'plate' | 'reason' | 'notes' | 'purpose' | 'stage' | 'rejectionReason' | 'explicitRefusal'>>

export type AtendimentoPatch = Partial<AtendimentoInput> & { revision: number }

export type PrincipalIdentity = {name:string;phone:string|null;needsPrimaryContact:boolean;entityId?:string|null;contactId?:string|null;needsPrimaryEntity?:boolean}
