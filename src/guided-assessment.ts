import {catalogItemUsable, type CatalogItem, type DiagnosisItem, type DiagnosisIntensity,type DiagnosisRecommendation} from '../shared/commercial.ts'
import type {Sizing} from '../shared/guide-regions.ts'
import {compareRecommendations,newServiceSelectionIssue} from '../shared/commercial-curation.ts'

export function guideOptions(piece: DiagnosisItem, catalog: CatalogItem[]) {
  const usable = catalog.filter(catalogItemUsable)
  const dimensions = usable.filter(c => c.kind === 'dimensao')
  const sized = new Set(dimensions.map(d => d.serviceId))
  const used = new Set(piece.services.map(line => line.serviceId))
  const services = usable.filter(c => c.kind === 'servico' && sized.has(c.id)
    && !used.has(c.id) && !newServiceSelectionIssue(c.id))
  return {diagnoses:usable.filter(c => c.kind === 'diagnostico'), services, dimensions}
}

export function uniqueDimension(dimensions:CatalogItem[],serviceId:string) {
  const options=dimensions.filter(d=>d.serviceId===serviceId)
  return options.length===1?options[0].id:''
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
    || !['1','2'].includes(quantity) || !['leve','moderado','severo'].includes(intensity)) return null
  return {diagnosisId, intensity, services:[...piece.services,
    {id:'new:'+crypto.randomUUID(), serviceId, dimensionId, quantity, enabled:true}]}
}

// Prepare one ordinary editor change. A stale or duplicate line invalidates the
// complete review instead of silently saving a different set of services.
export function guidedComposition(piece:DiagnosisItem,catalog:CatalogItem[],proposals:Proposal[]) {
  if(!proposals.length||!piece.enabled||piece.pieceReviewPending)return null
  let draft=piece
  for(const proposal of proposals){
    const patch=guidedPatch(draft,catalog,proposal)
    if(!patch)return null
    draft={...draft,...patch}
  }
  return {diagnosisId:draft.diagnosisId,intensity:draft.intensity,services:draft.services}
}


// Conflicting dimensions require a human choice. Ordering of source rows cannot decide a charge.
export function reviewSuggestions(services:CatalogItem[],dimensions:CatalogItem[],rules:DiagnosisRecommendation[],sizing:Sizing|null) {
  const eligible=rules.filter(r=>services.some(s=>s.id===r.serviceId)
    &&dimensions.some(d=>d.serviceId===r.serviceId&&d.id===r.dimensionId)).sort(compareRecommendations)
  return [...new Set(eligible.map(r=>r.serviceId))].map(serviceId=>{
    const alternatives=eligible.filter(r=>r.serviceId===serviceId)
    const size=sizing?.results.find(r=>r.serviceId===serviceId&&dimensions.some(d=>d.serviceId===serviceId&&d.id===r.dimensionId))
    if(alternatives.length>1)return {serviceId,dimensionId:size?.dimensionId??'',selected:false,source:'Confira a dimensão entre as alternativas'}
    const rule=alternatives[0]
    return {serviceId,dimensionId:size?.dimensionId??rule.dimensionId,selected:rule.selectedByDefault,source:rule.selectedByDefault?'Recomendado':'Opcional'}
  })
}
