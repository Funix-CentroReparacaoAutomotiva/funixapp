import type {DatabaseSync} from 'node:sqlite'
import type {CustomerReferences} from '../shared/customer.ts'
import type {CiliaPreview} from '../shared/cilia-preview.ts'
import type {CiliaComparison,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import type {CiliaCommercialComparison,CiliaCommercialEvidence,CiliaCommercialHistory,CiliaCommercialPartner} from '../shared/cilia-commercial-history.ts'
import {CILIA_COMMERCIAL_EVIDENCE_VERSION} from '../shared/cilia-commercial-history.ts'
import {ciliaHourlyCategories,CILIA_HOURLY_NATIVE_SERVICES,summarizeCiliaHourlyReference} from '../shared/cilia-hourly.ts'
import {Q,sum} from './exact.ts'
import {reconcileCiliaPdfLabor} from './cilia-pdf-labor.ts'

const exact=(v:string)=>{const [w,f='']=v.split('.');return new Q(BigInt(w+f),10n**BigInt(f.length))}
const total=(vs:string[])=>sum(vs.map(exact)).toString()
const percent=(source:string,native:string)=>exact(native).n>0n&&exact(source).n>=0n?new Q(exact(source).div(exact(native)).mul(new Q(10000n)).add(new Q(1n,2n)).floor(),100n).toString():null
export function ciliaCommercialPartners(refs:CustomerReferences|undefined):CiliaCommercialPartner[]{
 const payers=refs?.payer??[]
 return payers.flatMap(p=>p.id&&p.text.trim()&&(p.payerType==='Seguradora'||p.payerType==='Associação')&&payers.filter(other=>other.id===p.id).length===1?[{id:p.id,name:p.text,type:p.payerType}]:[])
}

/** Observation only. Never changes native calculation or promotes PDF summary
 * arithmetic to proof of like-for-like financial scope. */
export function ciliaCommercialComparison(preview:CiliaPreview,review:CiliaScopeReview,comparison:Omit<CiliaComparison,'commercial'>,tableId:string|null):CiliaCommercialComparison{
 const xml=preview.reportedTotals,pdf=preview.pdfFinancial,calc=comparison.calculation
 const source:CiliaCommercialComparison['source']={
  format:preview.format,issuerName:preview.identity?.issuerName||null,state:xml&&preview.financialIntegrity==='verified'?'xml-verified':pdf?.state==='summary-verified'?'pdf-summary-verified':'unverified',
  labor:xml?.labor??pdf?.values.labor??null,workshopParts:xml?.workshopParts??pdf?.values.workshopParts??null,workshopNet:xml?.workshopNet??null,global:xml?.global??pdf?.values.generalTotal??null,
  pdfNetTotal:pdf?.values.netTotal??null,adjustment:pdf?.values.adjustment??null,adjustmentKind:pdf?.adjustmentKind??null,deductible:xml?.deductible??null,deduction:xml?.deduction??null}
 const native={tableId,context:comparison.context,labor:calc.originalServiceSubtotal,components:calc.componentSubtotal,total:calc.total}
 const hourly=summarizeCiliaHourlyReference(preview).lines,byOp=new Map(hourly.map(l=>[l.operationId,l]))
 const raw=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,o] as const)))
 const groups=review.groups.map((g,i)=>({g,line:calc.lines.find(l=>l.id===comparison.groups[i]?.lineId)}))
 const sourceAmounts=hourly.map(l=>l.eligible?(preview.format==='xml'?raw.get(l.operationId)?.amount??null:l.sourceAmount):null)
 const allMapped=groups.every(({g,line})=>line?.included&&line.kind==='service'&&line.billing!=='not_billed'&&line.total!==null&&g.operationIds.every(id=>{const c=byOp.get(id)?.category;return c&&CILIA_HOURLY_NATIVE_SERVICES[c]===g.serviceId}))
 // PDF comparison is strictly labor-only. A missing component quotation
 // does not invalidate reviewed labor; missing operations/identity do.
 const pdfLabor=preview.format==='pdf'?reconcileCiliaPdfLabor(preview):undefined
 const pdfComparable=pdfLabor?.state==='verified'&&preview.pdfVehicle?.state==='read'&&preview.plateComparison==='match'&&review.vehicleReviewed===true&&
  !comparison.pending.operationIds.length&&!comparison.pending.unclassifiedRowIds.length&&!comparison.pending.unresolvedBlocks&&!calc.errors.length&&calc.negotiation.mode==='none'
 const reconciled=!!((comparison.financial.state==='comparable'||pdfComparable)&&source.labor!==null&&native.labor!==null&&hourly.length&&sourceAmounts.every(v=>v!==null)&&exact(total(sourceAmounts as string[])).cmp(exact(source.labor))===0&&groups.length&&allMapped&&exact(total(groups.map(({line})=>line!.total!))).cmp(exact(native.labor))===0)
 const laborPercent=reconciled?percent(source.labor!,native.labor!):null
 const laborBasis=laborPercent===null?null:preview.format==='pdf'?'pdf-labor-only' as const:'xml-full' as const
 const categories=ciliaHourlyCategories.map(category=>{
  const entries=hourly.flatMap((l,i)=>l.category===category?[sourceAmounts[i]!]:[])
  const amountCount=entries.filter(v=>v!==null).length,sourceGross=entries.length&&amountCount===entries.length?total(entries as string[]):null
  const nativeGroups=groups.filter(({g})=>g.serviceId===CILIA_HOURLY_NATIVE_SERVICES[category])
  const nativeLabor=nativeGroups.length&&nativeGroups.every(({line})=>line?.included&&line.total!==null)?total(nativeGroups.map(({line})=>line!.total!)):null
  const ratio=reconciled&&sourceGross!==null&&nativeLabor!==null?percent(sourceGross,nativeLabor):null
  return {category,operationCount:entries.length,amountCount,sourceGross,nativeLabor,state:ratio!==null?'comparable' as const:sourceGross!==null||nativeLabor!==null?'reference-only' as const:'unavailable' as const,percent:ratio}
 })
 return {source,native,categories,laborPercent,laborBasis,...(pdfLabor?{pdfLabor}:{})}
}
export function ciliaCommercialEvidence(comparison:CiliaCommercialComparison,partner:CiliaCommercialPartner|null,review:CiliaScopeReview,independentAnchors:readonly string[]):CiliaCommercialEvidence{
 return {...comparison,version:CILIA_COMMERCIAL_EVIDENCE_VERSION,partner,independentlyReviewed:review.groups.length>0&&review.groups.every(g=>independentAnchors.includes(g.operationIds[0]!))}
}

/** Latest observation per partner and other Atendimento, regardless of format,
 * scope or table. No fallback to an older favorable revision; no averages of
 * ratios. Historical references are frozen, not repriced. */
export function ciliaCommercialHistory(db:DatabaseSync,attendanceId:string,partners:readonly CiliaCommercialPartner[],tableId:string|null):CiliaCommercialHistory[]{
 if(!tableId||!partners.length)return []
 const rows=db.prepare(`WITH observations AS (
  SELECT r.atendimento_id,r.scope,r.scenario_id,json_extract(r.audit_json,'$.commercialEvidence') evidence,
   json_extract(r.audit_json,'$.commercialEvidence.partner.id') partnerId,
   row_number() OVER(PARTITION BY r.atendimento_id,json_extract(r.audit_json,'$.commercialEvidence.partner.id') ORDER BY r.created_at DESC,r.rowid DESC) rank
  FROM cilia_import_receipts r
  WHERE r.atendimento_id<>? AND json_extract(r.audit_json,'$.commercialEvidence.version')=?
   AND json_extract(r.audit_json,'$.commercialEvidence.partner.id') IN (SELECT value FROM json_each(?))
 )
 SELECT o.* FROM observations o JOIN scenarios s ON s.id=o.scenario_id AND s.atendimento_id=o.atendimento_id
 WHERE rank=1 AND json_extract(evidence,'$.native.tableId')=? LIMIT 10001`).all(attendanceId,CILIA_COMMERCIAL_EVIDENCE_VERSION,JSON.stringify(partners.map(p=>p.id)),tableId)
 if(rows.length>10000)return [] // never report a truncated sample
 const aggregate=(values:{source:string;native:string}[])=>{
  if(!values.length)return null
  const source=total(values.map(v=>v.source)),native=total(values.map(v=>v.native)),ratio=percent(source,native)
  return ratio!==null?{source,native,percent:ratio}:null
 }
 return partners.flatMap(partner=>{
  const cases=rows.filter(r=>r.partnerId===partner.id).map(r=>({scope:r.scope,e:JSON.parse(String(r.evidence)) as CiliaCommercialEvidence}))
  if(!cases.length)return []
  const eligible=cases.filter(({scope,e})=>(e.source.format==='pdf'?e.laborBasis==='pdf-labor-only'&&e.pdfLabor?.state==='verified':scope==='complete')&&e.independentlyReviewed&&e.laborPercent!==null&&e.source.labor!==null&&e.native.labor!==null)
  const labor=aggregate(eligible.map(({e})=>({source:e.source.labor!,native:e.native.labor!})))
  const categories=ciliaHourlyCategories.flatMap(category=>{
   const matches=eligible.flatMap(({e})=>e.categories.filter(c=>c.category===category&&c.state==='comparable'&&c.sourceGross!==null&&c.nativeLabor!==null))
   const a=aggregate(matches.map(c=>({source:c.sourceGross!,native:c.nativeLabor!})))
   return a?[{category,cases:matches.length,...a}]:[]
  })
  return [{partner,tableId,cases:cases.length,pdfCases:cases.filter(({e})=>e.source.format==='pdf').length,comparableCases:eligible.length,pdfComparableCases:eligible.filter(({e})=>e.source.format==='pdf'&&e.laborBasis==='pdf-labor-only').length,labor,categories}]
 })
}
