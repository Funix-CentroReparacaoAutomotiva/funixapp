import type { DatabaseSync } from 'node:sqlite'
import type { BudgetSnapshot } from '../../shared/pricing.ts'
import { workshopPhases, type DeliveryPlan, type WorkshopPhase } from '../../shared/erp.ts'
import {Q,ZERO} from '../exact.ts'
import {currentOrder} from './current-order.ts'

const dateAt=(day:string)=>Date.parse(day+'T00:00:00Z')
const addDay=(day:string,n:number)=>new Date(dateAt(day)+n*86400000).toISOString().slice(0,10)
const validPhase=(phase:unknown):phase is WorkshopPhase=>workshopPhases.some(item=>item.id===phase)&&!['scheduled','entry-inspection','finished','departed'].includes(String(phase))
// Broad categories already frozen in the OR are a coarse fallback for the MVP.
// Explicit technical-stage mappings take precedence and can distinguish
// disassembly, cleaning and exit inspection without guessing names.
const clusterPhases:Record<string,WorkshopPhase>={
  'Preparação técnica':'preparation','Correção estrutural':'bodywork',
  'Pintura e acabamento':'paint','Estética e revitalização':'detailing',
  'Serviços complementares':'technical-services',
}
export function latestObservation(db:DatabaseSync,experienceId:string) {
  return db.prepare(`SELECT phase,happened_at,action FROM erp_workshop_events WHERE experience_id=?
    AND (action IN ('observe','awaiting-start') OR (action='phase' AND phase<>'finished'))
    ORDER BY sequence DESC LIMIT 1`).get(experienceId)
}

export function deliveryPlan(db:DatabaseSync,experienceId:string,enteredAt:string|null,deliveryDate:string|null,today:string):DeliveryPlan {
  const active=currentOrder(db,experienceId)
  const empty=(reason:DeliveryPlan['reason']):DeliveryPlan=>({reason,phases:[],start:null,totalPoints:'0',phase:null,overdue:!!deliveryDate&&today>deliveryDate})
  if(active.requiresConsolidation)return empty('consolidation')
  if(!active.order)return empty('authorization')
  if(!enteredAt)return empty('entry')
  if(!deliveryDate)return empty('date')
  const localDay=(iso:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso))
  const observation=latestObservation(db,experienceId)
  const originalStart=[localDay(enteredAt),localDay(active.sources[0]!.authorizedAt)].sort().at(-1)!
  const start=observation?[originalStart,localDay(String(observation.happened_at))].sort().at(-1)!:originalStart
  const diff=Math.round((dateAt(deliveryDate)-dateAt(start))/86400000)
  if(diff<0||diff>366)return empty('interval')
  const holidays=new Set(db.prepare('SELECT day FROM erp_workshop_holiday').all().map(row=>String(row.day)))
  const days=Array.from({length:diff+1},(_,n)=>addDay(start,n)).filter(day=>![0,6].includes(new Date(dateAt(day)).getUTCDay())&&!holidays.has(day))
  if(!days.length)return empty('interval')
  const mappings=new Map(db.prepare('SELECT stage_id,phase FROM erp_workshop_mapping').all().map(row=>[String(row.stage_id),String(row.phase)]))
  const points=new Map<WorkshopPhase,Q>()
  for(const source of active.sources){
    const snapshot=JSON.parse(source.snapshot) as BudgetSnapshot
    const own=new Map(source.scope.lines.filter(line=>(line.sourceBudgetId??source.budgetId)===source.budgetId).map(line=>[line.sourceLineId??line.id,line]))
    for(const line of snapshot.calculation.lines){
      if(line.kind!=='service'||!line.included||!own.has(line.id))continue
      if(line.energy===null||(!line.stages.length&&Q.from(line.energy).n>0n))return empty('points')
      for(const [index,stage] of line.stages.entries()){
        if(stage.baseEnergy===null||stage.dimensionEnergy===null)return empty('points')
        const energy=Q.from(stage.baseEnergy).add(Q.from(stage.dimensionEnergy)).mul(Q.from(line.quantity))
        if(!energy.n)continue
        const cluster=own.get(line.id)?.stages[index]?.cluster??stage.presentation?.cluster
        const phase=mappings.get(stage.id)??(cluster?clusterPhases[cluster]:undefined)
        if(!validPhase(phase))return empty('mapping')
        points.set(phase,(points.get(phase)??ZERO).add(energy))
      }
    }
  }
  const scopePhases=[...points.keys()]
  if(observation&&observation.action!=='awaiting-start') {
    const index=workshopPhases.findIndex(item=>item.id===observation.phase)
    for(const phase of points.keys()) if(workshopPhases.findIndex(item=>item.id===phase)<index)points.delete(phase)
  }
  const total=[...points.values()].reduce((sum,point)=>sum.add(point),ZERO)
  if(!total.n)return {...empty('points'),scopePhases,replanned:!!observation}
  let cumulative=ZERO
  const phases=workshopPhases.flatMap(({id})=>{
    const energy=points.get(id)
    if(!energy)return []
    cumulative=cumulative.add(energy)
    const index=Number(cumulative.mul(new Q(BigInt(days.length))).div(total).ceil())-1
    return [{phase:id,points:energy.toString(),due:days[index]!}]
  })
  // Deadlines are inclusive; phases sharing one date need no artificial hours.
  const phase=phases.find(item=>item.due>=today)?.phase??null
  return {reason:null,phases,start,totalPoints:total.toString(),phase,overdue:today>deliveryDate,scopePhases,replanned:!!observation}
}
