// External Cilia reference only. Hours and source prices never become native
// pricing, quantities, equipment, technical stages or energy.
import type {CiliaPreview,CiliaPreviewRow} from './cilia-preview.ts'
import type {CiliaReviewPreview} from './cilia-comparison.ts'
import {codaServiceId} from './commercial-curation.ts'
import {ciliaRememberedPiece} from './cilia-review-batch.ts'
export type CiliaHourlyCategory='assembly'|'repair'|'paint'
export const ciliaHourlyCategories=['assembly','repair','paint'] as const
export const ciliaHourlyLabels:Record<CiliaHourlyCategory,string>={assembly:'Montagem',repair:'Funilaria',paint:'Pintura'}
// Direction's explicit commercial translation: no specialty inference, no
// dimension, no new catalog item. These are the native service identities.
export const CILIA_HOURLY_NATIVE_SERVICES:Record<CiliaHourlyCategory,string>={assembly:codaServiceId('i-vmJ3Org23i'),repair:codaServiceId('i-q8IL0mnuIJ'),paint:codaServiceId('i-XDTMBmueos')}
export type CiliaHourlyRates=Record<CiliaHourlyCategory,string|null>
export type CiliaPdfHourlyRates={state:'read'|'review'|'unavailable';page:number|null;paintType:string|null;rates:CiliaHourlyRates;issues:string[]}
export const ciliaHourlyCategory=(kind:string):CiliaHourlyCategory|null=>kind==='T'||kind==='RI'?'assembly':kind==='R'?'repair':kind==='P'?'paint':null
// All operands have at most six decimals. Keep exact micro-units and
// product scale; no binary floating point or implicit cent rounding.
const SCALE=1_000_000n
function micros(v:string|null|undefined):bigint|null{
 if(v==null||!/^\d{1,12}(?:\.\d{1,6})?$/.test(v))return null
 const [w,f='']=v.split('.')
 return BigInt(w!)*SCALE+BigInt(f.padEnd(6,'0'))
}
const decimal=(v:bigint,places:number)=>{
 const sign=v<0n?'-':'',digits=(v<0n?-v:v).toString().padStart(places+1,'0')
 const fraction=digits.slice(-places).replace(/0+$/,'')
 return sign+digits.slice(0,-places)+(fraction?'.'+fraction:'')
}
export function ciliaHourlyAmount(hours:string|null,rate:string|null):string|null{
 const h=micros(hours),r=micros(rate)
 return h!==null&&r!==null?decimal(h*r,12):null
}
type CiliaTimeIssue='outside-impact'|'manual'|'unknown-time'|'zero-time'|'quantity-review'
export type CiliaHourlyLine={rowId:string;operationId:string;name:string;kind:string;category:CiliaHourlyCategory|null;hours:string|null;sourceRate:string|null;sourceAmount:string|null;eligible:boolean;reason:CiliaTimeIssue|null}
// Shared time eligibility for the commercial and technical reference. No price inputs.
export function ciliaSourceTime(row:Pick<CiliaPreviewRow,'scope'|'quantity'>,op:Pick<CiliaPreviewRow['operations'][number],'kind'|'hours'>):{microHours:bigint;reason:null}|{microHours:null;reason:CiliaTimeIssue}{
 const h=micros(op.hours),category=ciliaHourlyCategory(op.kind)
 const reason=row.scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()!=='IMPACTO'?'outside-impact':category===null?'manual':h===null?'unknown-time':h===0n?'zero-time':micros(row.quantity)!==SCALE?'quantity-review':null
 return reason===null?{microHours:h!,reason:null}:{microHours:null,reason}
}
export const formatCiliaReferenceHours=(microHours:bigint)=>decimal(microHours,6)
export function ciliaHourlyReferenceRates(preview:CiliaPreview):CiliaHourlyRates{
 if(preview.format==='pdf'&&preview.pdfHourlyRates?.state==='read')return {...preview.pdfHourlyRates.rates}
 return Object.fromEntries(ciliaHourlyCategories.map(k=>{
  const rates=new Set(preview.rows.flatMap(row=>row.operations).filter(o=>ciliaHourlyCategory(o.kind)===k).map(o=>o.rate).filter((r):r is string=>r!==null&&micros(r)!==null).map(r=>decimal(micros(r)!,6)))
  return [k,rates.size===1?[...rates][0]!:null]
 })) as CiliaHourlyRates
}
/** Positive hours, impact and unit item quantity only; no fabricated hours,
 * no multiplication by item count or specialty guesses, no fixed/manual
 * charges or adjustments. Full totals remain separate from this subset. */
export function summarizeCiliaHourlyReference(preview:CiliaPreview){
 const lines:CiliaHourlyLine[]=[]
 let hours=0n,source=0n,eligible=0,sourceCount=0
 for(const row of preview.rows)for(const op of row.operations){
  const category=ciliaHourlyCategory(op.kind),{microHours:h,reason}=ciliaSourceTime(row,op),rate=micros(op.rate)
  const included=reason===null
  lines.push({rowId:row.id,operationId:op.sourceId,name:row.name,kind:op.kind,category,hours:op.hours,sourceRate:op.rate,sourceAmount:included?ciliaHourlyAmount(op.hours,op.rate):null,eligible:included,reason})
  if(!included||h===null)continue
  eligible++;hours+=h
  if(rate!==null){sourceCount++;source+=h*rate}
 }
 return {lines,eligible,pending:lines.length-eligible,unresolvedBlocks:preview.unresolved.length,sourceCount,hours:eligible?decimal(hours,6):null,sourceAmount:sourceCount?decimal(source,12):null}
}

/** Suggestions, not operator approval. Exact unique and single parent/variant
 * candidates and explicit scope rules can be grouped provisionally; unresolved
 * multiple candidates remain blank.
 * Previously curated exact dictionary identity may be reused, independent of
 * its old specialty. Only currently usable catalog identities can appear. */
export function initialCiliaHourlyPieces(preview:CiliaReviewPreview):Record<string,string>{
 const native=new Set(preview.reviewCatalog.pieces.map(p=>p.id))
 return Object.fromEntries(preview.rows.map(r=>{
  const memories=preview.dictionary.matches.filter(m=>r.operations.some(o=>o.sourceId===m.operationId)).map(m=>m.entry)
  if(memories.some(e=>e.state==='stale')||new Set(memories.filter(e=>e.state==='active').map(e=>e.pieceId)).size>1)return [r.id,'']
  const remembered=ciliaRememberedPiece(preview,r)
  const ids=[...new Set(r.piece.candidates.map(c=>c.pieceId).filter(id=>native.has(id)))]
  const proposed=r.grouping?.pieceId
  return [r.id,remembered?(native.has(remembered)?remembered:''):r.piece.state==='candidate'&&ids.length===1?ids[0]!:proposed&&native.has(proposed)?proposed:ids.length===1?ids[0]!:'']
 }))
}
export type CiliaHourlyGroup={pieceId:string;pieceName:string;pieceCode:string;serviceId:string;category:CiliaHourlyCategory;hours:string|null;timeCount:number;operationIds:string[];rowIds:string[];sourceAmount:string|null;sourceCount:number;reviewRows:number}
export function groupCiliaHourly(preview:CiliaReviewPreview,assignments:Readonly<Record<string,string>>){
 const native=new Map(preview.reviewCatalog.pieces.map(p=>[p.id,p])),services=new Set(preview.reviewCatalog.services.map(s=>s.id)),rows=new Map(preview.rows.map(r=>[r.id,r]))
 const reference=summarizeCiliaHourlyReference(preview)
 const accum=new Map<string,{group:CiliaHourlyGroup;hours:bigint;source:bigint;review:Set<string>}>()
 const pending:{operationId:string;rowId:string;reason:'piece-unassigned'|'service-unavailable'}[]=[]
 // Translation of the scope does not require measurable hours or a price.
 // Unknown/ambiguous times remain in the group, but not in hourly subtotals.
 const candidates=reference.lines.filter(l=>l.category!==null&&l.reason!=='outside-impact')
 for(const line of candidates){
  const row=rows.get(line.rowId)!,piece=native.get(assignments[row.id]??''),category=line.category!,serviceId=CILIA_HOURLY_NATIVE_SERVICES[category]
  if(!piece){pending.push({operationId:line.operationId,rowId:row.id,reason:'piece-unassigned'});continue}
  if(!services.has(serviceId)){pending.push({operationId:line.operationId,rowId:row.id,reason:'service-unavailable'});continue}
  const key=JSON.stringify([piece.id,serviceId])
  let a=accum.get(key)
  if(!a){a={group:{pieceId:piece.id,pieceName:piece.name,pieceCode:piece.code,serviceId,category,hours:null,timeCount:0,operationIds:[],rowIds:[],sourceAmount:null,sourceCount:0,reviewRows:0},hours:0n,source:0n,review:new Set()};accum.set(key,a)}
  a.group.operationIds.push(line.operationId)
  if(!a.group.rowIds.includes(row.id))a.group.rowIds.push(row.id)
  if(!line.eligible||row.piece.state!=='candidate'||row.piece.candidates[0]?.pieceId!==piece.id||row.piece.candidates.length!==1)a.review.add(row.id)
  if(line.eligible){
   const h=micros(line.hours)!,source=micros(line.sourceRate)
   a.hours+=h;a.group.timeCount++
   if(source!==null){a.source+=h*source;a.group.sourceCount++}
  }
 }
 const groups=Array.from(accum.values(),a=>({...a.group,hours:a.group.timeCount?decimal(a.hours,6):null,sourceAmount:a.group.sourceCount?decimal(a.source,12):null,reviewRows:a.review.size})).sort((a,b)=>a.pieceName.localeCompare(b.pieceName,'pt-BR')||ciliaHourlyCategories.indexOf(a.category)-ciliaHourlyCategories.indexOf(b.category))
 return {groups,pending,eligible:candidates.length,grouped:groups.reduce((n,g)=>n+g.operationIds.length,0)}
}
