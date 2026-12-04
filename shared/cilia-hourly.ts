// Commercial time-based quotation, deliberately independent of native dimension
// pricing, equipment, technical stages and energy. Read-only; never approves work.
import type {CiliaPreview} from './cilia-preview.ts'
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
export function ciliaHourlyInput(raw:string):string|null{
 const v=raw.trim().replace(',','.')
 const n=micros(v)
 return n!==null?decimal(n,6):null
}
export function ciliaHourlyAmount(hours:string|null,rate:string|null):string|null{
 const h=micros(hours),r=micros(rate)
 return h!==null&&r!==null?decimal(h*r,12):null
}
export type CiliaHourlyLine={rowId:string;operationId:string;name:string;kind:string;category:CiliaHourlyCategory|null;hours:string|null;sourceRate:string|null;sourceAmount:string|null;funixRate:string|null;funixAmount:string|null;eligible:boolean;reason:'outside-impact'|'manual'|'unknown-time'|'zero-time'|'quantity-review'|null}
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
export function simulateCiliaHourly(preview:CiliaPreview,funix:CiliaHourlyRates){
 const lines:CiliaHourlyLine[]=[],totals=Object.fromEntries(ciliaHourlyCategories.map(k=>[k,{hours:0n,count:0,sourceCount:0,source:0n,funixCount:0,funix:0n,matchedCount:0,matchedSource:0n,matchedFunix:0n}])) as Record<CiliaHourlyCategory,{hours:bigint;count:number;sourceCount:number;source:bigint;funixCount:number;funix:bigint;matchedCount:number;matchedSource:bigint;matchedFunix:bigint}>
 for(const row of preview.rows)for(const op of row.operations){
  const category=ciliaHourlyCategory(op.kind),h=micros(op.hours),source=micros(op.rate),target=category?micros(funix[category]):null
  const reason=row.scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()!=='IMPACTO'?'outside-impact':category===null?'manual':h===null?'unknown-time':h===0n?'zero-time':micros(row.quantity)!==SCALE?'quantity-review':null
  const eligible=reason===null
  lines.push({rowId:row.id,operationId:op.sourceId,name:row.name,kind:op.kind,category,hours:op.hours,sourceRate:op.rate,sourceAmount:category?ciliaHourlyAmount(op.hours,op.rate):null,funixRate:category?funix[category]:null,funixAmount:eligible&&category?ciliaHourlyAmount(op.hours,funix[category]):null,eligible,reason})
  if(!eligible||!category||h===null)continue
  const t=totals[category];t.count++;t.hours+=h
  if(source!==null){t.sourceCount++;t.source+=h*source}
  if(target!==null){t.funixCount++;t.funix+=h*target}
  if(source!==null&&target!==null){t.matchedCount++;t.matchedSource+=h*source;t.matchedFunix+=h*target}
 }
 const categoryTotals=ciliaHourlyCategories.map(category=>{
  const t=totals[category]
  return {category,hours:decimal(t.hours,6),count:t.count,sourceCount:t.sourceCount,sourceAmount:t.sourceCount?decimal(t.source,12):null,funixCount:t.funixCount,funixAmount:t.funixCount?decimal(t.funix,12):null,matchedCount:t.matchedCount,matchedSource:t.matchedCount?decimal(t.matchedSource,12):null,matchedFunix:t.matchedCount?decimal(t.matchedFunix,12):null}
 })
 const values=Object.values(totals),sum=(f:(t:typeof values[number])=>bigint)=>values.reduce((n,t)=>n+f(t),0n),count=(f:(t:typeof values[number])=>number)=>values.reduce((n,t)=>n+f(t),0)
 const eligible=count(t=>t.count),sourceCount=count(t=>t.sourceCount),funixCount=count(t=>t.funixCount),matchedCount=count(t=>t.matchedCount)
 return {lines,categoryTotals,eligible,pending:lines.length-eligible,unresolvedBlocks:preview.unresolved.length,sourceCount,funixCount,matchedCount,hours:decimal(sum(t=>t.hours),6),sourceAmount:sourceCount?decimal(sum(t=>t.source),12):null,funixAmount:funixCount?decimal(sum(t=>t.funix),12):null,matchedSource:matchedCount?decimal(sum(t=>t.matchedSource),12):null,matchedFunix:matchedCount?decimal(sum(t=>t.matchedFunix),12):null,difference:matchedCount?decimal(sum(t=>t.matchedFunix-t.matchedSource),12):null}
}


/** Suggestions, not operator approval. Exact unique and single parent/variant
 * candidates can be grouped provisionally; multiple candidates remain blank.
 * Previously curated exact dictionary identity may be reused, independent of
 * its old specialty. Only currently usable catalog identities can appear. */
export function initialCiliaHourlyPieces(preview:CiliaReviewPreview):Record<string,string>{
 const native=new Set(preview.reviewCatalog.pieces.map(p=>p.id))
 return Object.fromEntries(preview.rows.map(r=>{
  const memories=preview.dictionary.matches.filter(m=>r.operations.some(o=>o.sourceId===m.operationId)).map(m=>m.entry)
  if(memories.some(e=>e.state==='stale')||new Set(memories.filter(e=>e.state==='active').map(e=>e.pieceId)).size>1)return [r.id,'']
  const remembered=ciliaRememberedPiece(preview,r)
  const ids=[...new Set(r.piece.candidates.map(c=>c.pieceId).filter(id=>native.has(id)))]
  return [r.id,remembered&&native.has(remembered)?remembered:ids.length===1?ids[0]!:'']
 }))
}
export type CiliaHourlyGroup={pieceId:string;pieceName:string;pieceCode:string;serviceId:string;category:CiliaHourlyCategory;hours:string;operationIds:string[];rowIds:string[];sourceAmount:string|null;sourceCount:number;funixAmount:string|null;funixCount:number;reviewRows:number}
export function groupCiliaHourly(preview:CiliaReviewPreview,rates:CiliaHourlyRates,assignments:Readonly<Record<string,string>>){
 const native=new Map(preview.reviewCatalog.pieces.map(p=>[p.id,p])),services=new Set(preview.reviewCatalog.services.map(s=>s.id)),rows=new Map(preview.rows.map(r=>[r.id,r]))
 const sim=simulateCiliaHourly(preview,rates)
 const accum=new Map<string,{group:CiliaHourlyGroup;hours:bigint;source:bigint;funix:bigint;review:Set<string>}>()
 const pending:{operationId:string;rowId:string;reason:'piece-unassigned'|'service-unavailable'}[]=[]
 for(const line of sim.lines){
  if(!line.eligible||!line.category)continue
  const row=rows.get(line.rowId)!,piece=native.get(assignments[row.id]??''),category=line.category,serviceId=CILIA_HOURLY_NATIVE_SERVICES[category]
  if(!piece){pending.push({operationId:line.operationId,rowId:row.id,reason:'piece-unassigned'});continue}
  if(!services.has(serviceId)){pending.push({operationId:line.operationId,rowId:row.id,reason:'service-unavailable'});continue}
  const key=JSON.stringify([piece.id,serviceId])
  let a=accum.get(key)
  if(!a){a={group:{pieceId:piece.id,pieceName:piece.name,pieceCode:piece.code,serviceId,category,hours:'0',operationIds:[],rowIds:[],sourceAmount:null,sourceCount:0,funixAmount:null,funixCount:0,reviewRows:0},hours:0n,source:0n,funix:0n,review:new Set()};accum.set(key,a)}
  const h=micros(line.hours)!
  a.hours+=h;a.group.operationIds.push(line.operationId)
  if(!a.group.rowIds.includes(row.id))a.group.rowIds.push(row.id)
  // A reviewed parent alias or human-chosen alternative is kept provisional.
  if(row.piece.state!=='candidate'||row.piece.candidates[0]?.pieceId!==piece.id||row.piece.candidates.length!==1)a.review.add(row.id)
  const source=micros(line.sourceRate),funix=micros(line.funixRate)
  if(source!==null){a.source+=h*source;a.group.sourceCount++}
  if(funix!==null){a.funix+=h*funix;a.group.funixCount++}
 }
 const groups=Array.from(accum.values(),a=>({...a.group,hours:decimal(a.hours,6),sourceAmount:a.group.sourceCount?decimal(a.source,12):null,funixAmount:a.group.funixCount?decimal(a.funix,12):null,reviewRows:a.review.size})).sort((a,b)=>a.pieceName.localeCompare(b.pieceName,'pt-BR')||ciliaHourlyCategories.indexOf(a.category)-ciliaHourlyCategories.indexOf(b.category))
 return {groups,pending,eligible:sim.eligible,grouped:groups.reduce((n,g)=>n+g.operationIds.length,0)}
}
