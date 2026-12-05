// Read only: compare native IDs in immutable issued versions belonging to the
// same attendance AND vehicle. Never reuse dimensions, quantities or prices.
import type {DatabaseSync} from 'node:sqlite'
import type {BudgetSnapshot} from '../shared/pricing.ts'
import type {CiliaPreview} from '../shared/cilia-preview.ts'
import type {CiliaIssuedGroup,CiliaIssuedScope,CiliaIssuedScopes} from '../shared/cilia-issued-scope.ts'
import {commercialNumber} from './budgets.ts'
const limit=10
const plate=(raw:unknown)=>typeof raw==='string'?raw.toUpperCase().replace(/[\s-]/g,''):''
type Evidence=Pick<BudgetSnapshot,'schema'|'atendimento'|'composition'|'calculation'>
export function projectCiliaIssuedScope(snapshot:Evidence,attendance:CiliaPreview['attendance'],metadata:Pick<CiliaIssuedScope,'documentNumber'|'createdAt'|'cancelled'>):CiliaIssuedScope{
 const empty:CiliaIssuedScope={...metadata,state:'unavailable',groups:[],components:0,unresolved:0}
 const normalized=plate(attendance.plate)
 if(snapshot?.schema!==1||!normalized||!(/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(normalized))||snapshot.atendimento?.id!==attendance.id||plate(snapshot.atendimento?.plate)!==normalized||!Array.isArray(snapshot.composition?.items)||!Array.isArray(snapshot.calculation?.lines))return empty
 if(snapshot.composition.items.some(p=>!p||typeof p.id!=='string'||!Array.isArray(p.services)))return empty
 const parents=new Map(snapshot.composition.items.map(p=>[p.id,p]))
 if(parents.size!==snapshot.composition.items.length)return empty
 const groups=new Map<string,CiliaIssuedGroup>(),lineIds=new Set<string>()
 let components=0,unresolved=0
 for(const line of snapshot.calculation.lines){
  if(!line||typeof line.included!=='boolean'){unresolved++;continue}
  if(!line.included)continue
  if(typeof line.id!=='string'||lineIds.has(line.id)){unresolved++;continue}
  lineIds.add(line.id)
  if(line.kind==='component'){components++;continue}
  const parent=parents.get(line.pieceId),matches=parent?.services?.filter(s=>s&&s.id===line.id)??[]
  const service=matches[0]
  if(line.kind!=='service'||typeof parent?.pieceId!=='string'||!parent.pieceId||matches.length!==1||typeof service?.serviceId!=='string'||!service.serviceId||typeof line.name!=='string'||!line.name||typeof line.pieceName!=='string'||!line.pieceName){unresolved++;continue}
  const k=JSON.stringify([parent.pieceId,service.serviceId]),existing=groups.get(k)
  if(existing)existing.lineCount++
  else groups.set(k,{pieceId:parent.pieceId,serviceId:service.serviceId,pieceName:line.pieceName,serviceName:line.name,lineCount:1})
 }
 return {...metadata,state:'read',groups:[...groups.values()],components,unresolved}
}
function parseArray(raw:unknown){
 try{const v=typeof raw==='string'?JSON.parse(raw):null;return Array.isArray(v)?v:null}catch{return null}
}
export function ciliaIssuedScopes(db:DatabaseSync,preview:CiliaPreview):CiliaIssuedScopes|undefined{
 if(preview.plateComparison!=='match')return undefined
 // Bound the result, and only select the fields required for the audit.
 const rows=db.prepare(`SELECT b.label,b.created_at,i.serial,c.cancelled_at,
  json_extract(b.snapshot,'$.schema') AS schema,
  json_extract(b.snapshot,'$.atendimento.id') AS attendanceId,
  json_extract(b.snapshot,'$.atendimento.plate') AS plate,
  json_extract(b.snapshot,'$.composition.items') AS items,
  json_extract(b.snapshot,'$.calculation.lines') AS lines
  FROM budget_versions b LEFT JOIN budget_document_identity i ON i.budget_version_id=b.id
  LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id
  WHERE b.atendimento_id=? ORDER BY b.sequence DESC LIMIT ?`).all(preview.attendance.id,limit+1)
 const versions=rows.slice(0,limit).map(r=>{
  const meta={documentNumber:r.serial==null?'Versão '+String(r.label):commercialNumber(Number(r.serial)),createdAt:String(r.created_at),cancelled:r.cancelled_at!=null}
  // Only the selected identity/line fields enter projection. Full snapshot,
  // prices, components' names and technical choices are not returned.
  const evidence={schema:r.schema,atendimento:{id:r.attendanceId,plate:r.plate},composition:{items:parseArray(r.items)},calculation:{lines:parseArray(r.lines)}} as Evidence
  return projectCiliaIssuedScope(evidence,preview.attendance,meta)
 })
 return {versions,truncated:rows.length>limit}
}
