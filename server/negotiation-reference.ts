import {readFileSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import type {DiagnosisItem} from '../shared/commercial.ts'
import type {Calculation} from '../shared/pricing.ts'
import {type EconomicReference,reais} from '../shared/negotiation-map.ts'
import {Q} from './exact.ts'

type Source={version:string;source:string;fees:number[];components:number[];groups:{name:string;services:string[];margins:number[]}[]}
function rates(v:number[],count:number){
  return Array.isArray(v)&&v.length===count&&v.every(n=>Number.isInteger(n)&&n>=0&&n<10000)
}
function margins(v:number[]){return rates(v,3)&&v[0]>=v[1]&&v[1]>=v[2]}
export function readReference(path:string){
  if(statSync(path).size>256*1024)throw Error('Referência muito grande.')
  const raw=readFileSync(path,'utf8'),data:Source=JSON.parse(raw)
  const ids=new Set<string>()
  if(!data.version||typeof data.version!=='string'||!data.source||typeof data.source!=='string'||
     !rates(data.fees,13)||data.fees[0]!==0||!margins(data.components)||!Array.isArray(data.groups))throw Error('Referência inválida.')
  for(const g of data.groups){
    if(!g.name||typeof g.name!=='string'||!margins(g.margins)||!Array.isArray(g.services))throw Error('Grupo inválido.')
    for(const id of g.services){
      if(!id||typeof id!=='string'||ids.has(id))throw Error('Identificador ausente ou duplicado.')
      ids.add(id)
    }
  }
  return {data,digest:createHash('sha256').update(raw).digest('hex')}
}
// Private file mounted read-only. A failed replacement degrades to an unclassified map.
export function referenceFor(calculation:Calculation|undefined,items:DiagnosisItem[],path=process.env.FUNIX_NEGOTIATION_FILE):EconomicReference|undefined{
  if(!path||!calculation)return
  try{
    const {data,digest}=readReference(path)
    const services=new Map(items.flatMap(item=>item.services.map(s=>[s.id,s.serviceId] as const)))
    const lines:EconomicReference['lines']=[]
    let cost=0n,healthy=0n,minimum=0n,complete=true
    const limit=(n:bigint,bps:number)=>new Q(n*10000n,BigInt(10000-bps)).ceil()
    for(const line of calculation.lines){
      if(!line.included||line.billing==='not_billed')continue
      const manual=line.kind==='component'
      const group=manual?{name:'Componentes',margins:data.components}:data.groups.find(g=>g.services.includes(services.get(line.id)!))
      if(!group||(!manual&&line.path!=='normal')){complete=false;continue}
      const quantity=Q.from(line.quantity)
      const neutral=manual?null:Q.from(line.factors.base).mul(Q.from(line.factors.FD)).mul(quantity)
      const amount=neutral?neutral.mul(new Q(BigInt(10000-group.margins[0]),10000n)):Q.from(line.factors.manualPrice).mul(quantity)
      const value=amount.mul(new Q(100n)).add(new Q(1n,2n)).floor()
      cost+=value
      healthy+=limit(value,group.margins[1])
      minimum+=limit(value,group.margins[2])
      lines.push({id:line.id,group:group.name,neutral:neutral?.toString()??null,cost:reais(value),basis:manual?'manual':'neutral',margins:group.margins})
    }
    const known=complete&&lines.length>0
    return {version:data.version,source:data.source,digest,fees:data.fees,lines,
      cost:known?reais(cost):null,healthy:known?reais(healthy):null,minimum:known?reais(minimum):null}
  } catch {return}
}
