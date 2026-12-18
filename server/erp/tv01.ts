import {departureDay} from './workshop-read.ts'
import type {DatabaseSync} from 'node:sqlite'
import {listWorkshopVehicles,workshopDay} from './workshop-read.ts'
import {workshopPlanning} from './workshop-planning.ts'

type Plan = {sourceId:string;experienceId:string;phase:string;start:string;end:string;priority:number;sourceChanged:boolean;actualEnd:string|null}
type Day = {day:string;weekend:boolean;holiday:boolean}
type Yard = ReturnType<typeof listWorkshopVehicles>
const phaseMap:Record<string,string>={'disassembly':'des','bodywork':'fun','preparation':'pre','paint':'pin','technical-services':'tec','detailing':'est','cleaning':'lim'}
const groups:Record<string,string>={des:'mon',fun:'fun',pre:'pre',pin:'pin',mon:'mon',tec:'ext',est:'est',lim:'ger'}
const groupFor=(k:string|undefined)=>k?groups[k]??'done':'done'
const offset=(d:string,base:string)=>Math.round((Date.parse(d+'T00:00:00Z')-Date.parse(base+'T00:00:00Z'))/86400000)

// V22B projection at the server boundary; no raw plans, customer, payer,
// operational identifiers or resource details are returned.
export function projectTv01(today:string,yard:Yard,plan:{today:string;plans:Plan[];days:Day[]}){
  if(plan.today!==today||plan.days[0]?.day!==today)throw Error('Inconsistent TV01 planning window')
  const byVehicle=new Map<string,Plan[]>()
  for(const p of plan.plans){
    if(p.sourceChanged||p.actualEnd||!phaseMap[p.phase])continue
    const list=byVehicle.get(p.experienceId)??[];list.push(p);byVehicle.set(p.experienceId,list)
  }
  const vehicles=yard.filter(v=>v.present&&!v.departedAt).map(v=>{
    const released=v.phase==='finished'
    const inspection=!v.phaseProjected&&!v.awaitingStart&&['entry-inspection','exit-inspection'].includes(v.phase)
    const raw=(byVehicle.get(v.experienceId)??[]).sort((a,b)=>a.start.localeCompare(b.start)||a.priority-b.priority||a.sourceId.localeCompare(b.sourceId))
    const tasks:{k:string;d:number;e:number;s:string}[]=[],seen=new Set<string>()
    if(!released)for(const p of raw)for(const day of plan.days.slice(0,6)){
      if(day.weekend||day.holiday||day.day<p.start||day.day>p.end)continue
      const k=phaseMap[p.phase]!,d=offset(day.day,today),key=groupFor(k)+':'+d
      if(!seen.has(key)){seen.add(key);tasks.push({k,d,e:d,s:'p'})}
    }
    const actualGroup=!v.phaseProjected&&!v.awaitingStart?groupFor(phaseMap[v.phase]):'done'
    const group=released?'done':actualGroup!=='done'?actualGroup:tasks.length?groupFor(tasks[0]!.k):'done'
    return {name:v.model||'Veículo',plate:v.plate||'',due:v.deliveryDate?offset(v.deliveryDate,today):null,paused:v.blocked===true,released,inspection,tasks,group}
  })
  return {vehicles,deliveredToday:yard.filter(v=>(!v.yardExitRecordedAt||v.yardDeliveryConfirmed)&&v.departedAt&&departureDay(v.departedAt)===today).length,today}
}
export function readTv01(db:DatabaseSync,ms:number){
  const today=workshopDay(ms),now=()=>ms
  const yard=listWorkshopVehicles(db,ms)
  const plan=workshopPlanning({db,method:'GET',path:'/planning',query:new URLSearchParams({days:'7',start:today}),body:undefined,now}) as Parameters<typeof projectTv01>[2]
  return projectTv01(today,yard,plan)
}
