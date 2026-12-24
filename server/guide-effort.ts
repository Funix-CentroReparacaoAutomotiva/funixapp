import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {guideRegions,type Sizing} from '../shared/guide-regions.ts'
import {DIAGNOSIS_INTENSITIES,type DiagnosisIntensity} from '../shared/commercial.ts'
import {codaServiceId} from '../shared/commercial-curation.ts'

type Rule = {code:string;serviceId:string;base:number;restricted:number;extraRegion:number;cap:number;
  scale:{points:number;dimensionId:string}[]}
type Source = {version:string; reference:string; weights:number[]; rules:Rule[]}
const operations=['i-vmJ3Org23i','i-q8IL0mnuIJ','i-XDTMBmueos'].map(codaServiceId)
function check(ok:unknown): asserts ok {
  if(!ok)throw Error('Referência técnica inválida.')
}
function exact(obj:object,keys:string){
  check(obj&&Object.keys(obj).sort().join(' ')===keys)
}
const positive=(n:number)=>Number.isInteger(n)&&n>0&&n<=1000

export function compileGuide(source:Source) {
  exact(source,'reference rules version weights')
  check(typeof source.version==='string'&&/^[a-zA-Z0-9_.-]{1,60}$/.test(source.version))
  check(typeof source.reference==='string'&&source.reference.trim().length>0&&source.reference.length<=500)
  check(Array.isArray(source.weights)&&source.weights.length===3&&source.weights.every((n,i)=>positive(n)&&(!i||source.weights[i-1]<=n)))
  check(Array.isArray(source.rules)&&source.rules.length>0&&source.rules.length<=guideRegions.size*operations.length)
  const keys=new Set<string>()
  const rules=source.rules.map(rule=>{
    exact(rule,'base cap code extraRegion restricted scale serviceId')
    const {code,serviceId,base,restricted,extraRegion,cap}=rule
    const key=code+':'+serviceId
    check(guideRegions.has(code)&&operations.includes(serviceId)&&!keys.has(key))
    keys.add(key)
    check(positive(base)&&positive(cap)&&[restricted,extraRegion].every(n=>n===0||positive(n)))
    check(Array.isArray(rule.scale)&&rule.scale.length>0&&rule.scale.length<=10)
    const ids=new Set<string>()
    const scale=rule.scale.map(({points,dimensionId},i)=>{
      exact(rule.scale[i],'dimensionId points')
      check(positive(points)&&(!i||points>rule.scale[i-1].points))
      check(typeof dimensionId==='string'&&/^coda:2zsjI-nqWr:grid-7521QzZOVd:i-[\w-]+$/.test(dimensionId)&&!ids.has(dimensionId))
      ids.add(dimensionId)
      return {points,dimensionId}
    })
    check(scale.at(-1)!.points===cap)
    return {code,serviceId,base,restricted,extraRegion,cap,scale}
  }).sort((a,b)=>a.code===b.code?operations.indexOf(a.serviceId)-operations.indexOf(b.serviceId):a.code<b.code?-1:1)
  const payload={version:source.version,reference:source.reference,weights:source.weights,rules}
  const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  return {payload,digest}
}

export function sizeGuide(compiled:ReturnType<typeof compileGuide>,code:string,intensity:DiagnosisIntensity,zones:string[],restricted:boolean):Sizing {
  const {payload,digest}=compiled
  const weight=payload.weights[DIAGNOSIS_INTENSITIES.indexOf(intensity)]
  check(weight&&zones.length>0&&zones.every(z=>guideRegions.get(code)?.includes(z)))
  const extra=new Set(zones).size-1
  return {version:payload.version,digest,results:payload.rules.filter(r=>r.code===code).map(rule=>{
    const raw=rule.base*weight+extra*rule.extraRegion+(restricted?rule.restricted:0)
    const limited=Math.min(raw,rule.cap)
    const {points:standard,dimensionId}=rule.scale.find(s=>limited<=s.points)!
    return {serviceId:rule.serviceId,raw,limited,standard,dimensionId}
  })}
}

// Independent, read-only store. No draft or synthetic fallback, no ERP migrations.
export function guidePreview(db:DatabaseSync,params:URLSearchParams,path=process.env.FUNIX_TECHNICAL_DB) {
  const keys=['code','intensity','zones','access']
  const code=params.get('code')??'', intensity=params.get('intensity') as DiagnosisIntensity
  const zones=(params.get('zones')??'').split(','), access=params.get('access')
  if(params.size!==4||keys.some(k=>!params.has(k))||!DIAGNOSIS_INTENSITIES.includes(intensity)
    ||!['restricted','free'].includes(access??'')||zones.length>3||zones.some(z=>!guideRegions.get(code)?.includes(z)))return null
  if(!path)return {sizing:null}
  const registry=new DatabaseSync(path,{readOnly:true})
  try{
    const row=registry.prepare('SELECT version,payload,digest FROM guide_releases WHERE active=1 AND length(trim(approval))>0').get()
    if(!row)return {sizing:null}
    const compiled=compileGuide(JSON.parse(String(row.payload)))
    check(compiled.digest===row.digest&&compiled.payload.version===row.version&&!/^(draft|synthetic)/i.test(compiled.payload.version))
    const sizing=sizeGuide(compiled,code,intensity,zones,access==='restricted')
    const compatible=db.prepare(`SELECT 1 FROM catalog_items d JOIN catalog_items s ON s.id=d.service_id
      WHERE d.kind='dimensao' AND d.active=1 AND d.id=? AND s.kind='servico' AND s.active=1 AND s.id=?`)
    sizing.results=sizing.results.filter(r=>compatible.get(r.dimensionId,r.serviceId))
    return {sizing}
  }finally{registry.close()}
}
