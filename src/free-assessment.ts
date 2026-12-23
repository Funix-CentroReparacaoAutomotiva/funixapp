import type {DiagnosisItem, DiagnosisService} from '../shared/commercial.ts'
import {pieceSignature, validQuantity} from './calculation-state.ts'

// PATCH replaces the whole list. Keep incomplete edits local without deleting
// existing rows or blocking unrelated valid edits.
export function assessmentForSave(draft: DiagnosisItem, confirmed: DiagnosisItem): DiagnosisItem {
  const services = draft.services.flatMap(line => {
    if (line.serviceId && validQuantity(line.quantity)) return [line]
    if (line.id.startsWith('new:')) return []
    const previous = confirmed.services.find(item => item.id === line.id)
    if (!previous) throw new Error('Serviço sem versão confirmada. Confira a composição.')
    return [previous]
  })
  return {...draft, services}
}

export function serviceWrite({id, serviceId, dimensionId, quantity, enabled, notes, diagnosisId}: DiagnosisService) {
  return {id: id.startsWith('new:') ? undefined : id, serviceId, dimensionId,
    quantity: quantity.trim().replace(',', '.'), enabled, notes, diagnosisId}
}

// Only newly created rows may acquire an ID. Equal rows use insertion order.
export function acknowledgedServices(expected: DiagnosisItem, saved: DiagnosisItem) {
  if (expected.id !== saved.id || expected.atendimentoId !== saved.atendimentoId) return null
  const existing = new Set(expected.services.map(line => line.id))
  const added = saved.services.filter(line => !existing.has(line.id))
  const ids = new Map<string, string>()
  for (const line of expected.services) {
    if (!line.id.startsWith('new:')) continue
    const signature = (item: DiagnosisService) => pieceSignature({...expected, services:[item]}, false)
    const index = added.findIndex(item => signature(item) === signature(line))
    if (index < 0) return null
    ids.set(line.id, added.splice(index, 1)[0]!.id)
  }
  const services = expected.services.map(line => ({...line, id: ids.get(line.id) ?? line.id}))
  return pieceSignature({...expected, services}) === pieceSignature(saved) ? ids : null
}
