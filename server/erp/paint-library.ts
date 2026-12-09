import {readFileSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {workshopError} from './workshop-read.ts'

import type {PaintCandidate} from '../../shared/vehicle-paint.ts'
export type {PaintCandidate} from '../../shared/vehicle-paint.ts'
type Library={schema:1;datasetVersion:string;sourceSha256:string;approvals:Record<string,string>;rows:PaintCandidate[]}
const norm=(s:string)=>s.trim().normalize('NFC').toLocaleLowerCase('pt-BR')
const text=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0
const strings=(x:unknown):x is string[]=>Array.isArray(x)&&x.every(text)
const key=(brand:string,model:string,year:number)=>JSON.stringify([norm(brand),norm(model),year])
let cached:{path:string;sha:string;index:Map<string,PaintCandidate[]>;version:string}|undefined

export function parsePaintLibrary(raw:Buffer,expectedSha:string){
 if(!/^[a-f0-9]{64}$/.test(expectedSha)||createHash('sha256').update(raw).digest('hex')!==expectedSha)throw Error('Integridade do catálogo não confirmada.')
 const data=JSON.parse(raw.toString('utf8')) as Library
 if(data.schema!==1||data.datasetVersion!=='V18'||!/^[a-f0-9]{64}$/.test(data.sourceSha256)||!data.approvals||typeof data.approvals!=='object'||Array.isArray(data.approvals)||!Array.isArray(data.rows)||!data.rows.length)throw Error('Manifesto de catálogo inválido.')
 const index=new Map<string,PaintCandidate[]>(),seen=new Set<string>()
 for(const row of data.rows){
  if(!row||!text(row.brand)||!text(row.model)||!Number.isInteger(row.year)||row.year<1900||row.year>2100||!text(row.code)||!strings(row.names)||!row.names.length||!strings(row.finishes)||!strings(row.alerts)||!text(row.status)||!strings(row.sources)||!row.sources.length||row.sources.some(s=>!s.startsWith('https://')||!Object.hasOwn(data.approvals,s)||!text(data.approvals[s])))throw Error('Aplicação ou autorização inválida.')
  const k=key(row.brand,row.model,row.year),id=JSON.stringify([k,row.code])
  if(seen.has(id))throw Error('Aplicação duplicada.')
  seen.add(id)
  const list=index.get(k)??[]
  list.push({brand:row.brand,model:row.model,year:row.year,code:row.code,names:row.names,finishes:row.finishes,alerts:row.alerts,status:row.status,sources:row.sources})
  index.set(k,list)
 }
 return {index,version:data.datasetVersion}
}
export function lookupPaintLibrary(brand:string,model:string,year:number,env:NodeJS.ProcessEnv=process.env){
 const path=env.FUNIX_PAINT_LIBRARY_PATH,sha=env.FUNIX_PAINT_LIBRARY_SHA256
 if(!path||!sha)return {status:'unconfigured' as const,candidates:[]}
 if(!cached||cached.path!==path||cached.sha!==sha){
  try{
   if(statSync(path).size>32*1024*1024)throw Error('Catálogo excede limite.')
   cached={path,sha,...parsePaintLibrary(readFileSync(path),sha)}
  }catch{throw workshopError('Biblioteca de cores indisponível ou sem integridade confirmada.',503)}
 }
 const candidates=cached.index.get(key(brand,model,year))??[]
 return {status:'ready' as const,datasetVersion:cached.version,candidates}
}
export function paintCandidatesForExperience(db:DatabaseSync,id:string){
 const row=db.prepare('SELECT json_extract(v.data,'$.brand') brand,json_extract(v.data,'$.model') model,json_extract(v.data,'$.modelYear') model_year FROM production_experiences e LEFT JOIN vehicles v ON v.id=json_extract(e.vehicle_json,'$.id') WHERE e.id=?').get(id)
 if(!row)throw workshopError('Experiência não encontrada.',404)
 const brand=String(row.brand??''),model=String(row.model??''),year=String(row.model_year??'')
 // Never infer a model year from manufacture year or expand a brand-wide interval.
 if(!brand.trim()||!model.trim()||!/^\d{4}$/.test(year))return {status:'vehicle-incomplete' as const,candidates:[]}
 return lookupPaintLibrary(brand,model,Number(year))
}
