import {catalogItemUsable, type CatalogItem, type DiagnosisItem, type DiagnosisIntensity} from '../shared/commercial.ts'
import {newServiceSelectionIssue} from '../shared/commercial-curation.ts'

// Synthetic slots only. Catalog order has no technical significance.
export const samples = [
  {name:'Sinal Alfa', slot:0, intensity:'leve', quantity:'1'},
  {name:'Sinal Beta', slot:1, intensity:'moderado', quantity:'2'},
] as const

export function guideOptions(piece: DiagnosisItem, catalog: CatalogItem[]) {
  const usable = catalog.filter(catalogItemUsable)
  const dimensions = usable.filter(c => c.kind === 'dimensao')
  const sized = new Set(dimensions.map(d => d.serviceId))
  const used = new Set(piece.services.map(line => line.serviceId))
  const services = usable.filter(c => c.kind === 'servico' && sized.has(c.id)
    && !used.has(c.id) && !newServiceSelectionIssue(c.id))
  return {diagnoses:usable.filter(c => c.kind === 'diagnostico'), services, dimensions}
}

export type Proposal = {
  diagnosisId:string
  intensity:DiagnosisIntensity
  serviceId:string
  dimensionId:string
  quantity:string
}

export function guidedPatch(piece:DiagnosisItem, catalog:CatalogItem[], proposal:Proposal) {
  const {diagnoses, services, dimensions} = guideOptions(piece, catalog)
  const {diagnosisId, intensity, serviceId, dimensionId, quantity} = proposal
  if (piece.services.length >= 50 || !services.some(s => s.id === serviceId)
    || !dimensions.some(d => d.id === dimensionId && d.serviceId === serviceId)
    || !diagnoses.some(d => d.id === diagnosisId)
    || (piece.diagnosisId && piece.diagnosisId !== diagnosisId)
    || (piece.intensity && piece.intensity !== intensity)
    || !samples.some(s => s.quantity === quantity)) return null
  return {diagnosisId, intensity, services:[...piece.services,
    {id:'new:'+crypto.randomUUID(), serviceId, dimensionId, quantity, enabled:true}]}
}
