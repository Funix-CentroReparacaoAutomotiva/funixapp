import type {DatabaseSync} from 'node:sqlite'
import {DIAGNOSIS_INTENSITIES,catalogItemUsable} from '../shared/commercial.ts'
import type {CatalogItem} from '../shared/commercial.ts'
import type {CiliaReviewCatalog} from '../shared/cilia-comparison.ts'
import type {CiliaDimensionReference} from '../shared/cilia-dimension-assistance.ts'
import {CILIA_HOURLY_NATIVE_SERVICES} from '../shared/cilia-hourly.ts'
import {recommendations} from './diagnosis-recommendations.ts'

/** Reuse rules already reviewed in the native ERP. Only return exact current
 * active relationships with configured dimensions for the three services. */
export function ciliaDimensionReference(db:DatabaseSync,catalog:readonly CatalogItem[],reviewCatalog:CiliaReviewCatalog):CiliaDimensionReference{
 const services=new Map(reviewCatalog.services.filter(s=>Object.values(CILIA_HOURLY_NATIVE_SERVICES).includes(s.id)).map(s=>[s.id,new Set(s.dimensions.filter(d=>!d.configurationIssue).map(d=>d.id))]))
 const idCounts=new Map<string,number>()
 for(const c of catalog)idCounts.set(c.id,(idCounts.get(c.id)??0)+1)
 const diagnoses=catalog.filter(c=>c.kind==='diagnostico'&&catalogItemUsable(c)&&c.id.trim()&&idCounts.get(c.id)===1)
 const sets=diagnoses.flatMap(d=>DIAGNOSIS_INTENSITIES.flatMap(intensity=>{
  const rules=recommendations(db,d.id,intensity).filter(r=>services.get(r.serviceId)?.has(r.dimensionId))
  return rules.length?[{diagnosisId:d.id,intensity,rules}]:[]
 }))
 return {diagnoses:diagnoses.filter(d=>sets.some(s=>s.diagnosisId===d.id)).map(d=>({id:d.id,name:d.name})),sets}
}
