import {randomUUID} from 'node:crypto'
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

function proportionalPlan(db:DatabaseSync,experienceId:string,enteredAt:string|null,deliveryDate:string|null,today:string,replan=false):DeliveryPlan {
  const active=currentOrder(db,experienceId)
  const empty=(reason:DeliveryPlan['reason']):DeliveryPlan=>({reason,phases:[],start:null,totalPoints:'0',phase:null,overdue:!!deliveryDate&&today>deliveryDate})
  if(active.requiresConsolidation)return empty('consolidation')
  if(!active.order)return empty('authorization')
  if(!enteredAt)return empty('entry')
  if(!deliveryDate)return empty('date')
  const localDay=(iso:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso))
  const latest=latestObservation(db,experienceId)
  // A newly authorized supplement may add work before the last observed phase.
  // Keep all phases in the forecast until a fresh observation confirms the position.
  const observation=latest&&active.sources.every(source=>source.authorizedAt<=String(latest.happened_at))?latest:undefined
  const originalStart=[localDay(enteredAt),...active.sources.map(source=>localDay(source.authorizedAt))].sort().at(-1)!
  const start=[originalStart,observation?localDay(String(observation.happened_at)):'',replan?today:''].sort().at(-1)!
  const diff=Math.round((dateAt(deliveryDate)-dateAt(start))/86400000)
  const holidays=new Set(db.prepare('SELECT day FROM erp_workshop_holiday').all().map(row=>String(row.day)))
  const days=diff<0||diff>366?[]:Array.from({length:diff+1},(_,n)=>addDay(start,n)).filter(day=>![0,6].includes(new Date(dateAt(day)).getUTCDay())&&!holidays.has(day))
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
  if(!total.n)return {...empty(scopePhases.length?'remaining':'points'),scopePhases,replanned:!!observation}
  if(!days.length)return {...empty('interval'),scopePhases,start,totalPoints:total.toString(),replanned:!!observation}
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

// Plans and close classifications are immutable operational events, not actual
// phase observations. No schema bump, no writes on read, no legacy backfill.
type PlanRecord={recordedAt:string;operator:string;origin:string;deliveryDate:string|null;plan:DeliveryPlan}
type PlanningStatus='unplanned'|'unplanned-with-observations'|'planned-untracked'|'partial'|'complete'
type CloseRecord={recordedAt:string;status:PlanningStatus;observedPhases:WorkshopPhase[]}
function eventTable(db:DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='erp_workshop_events'").get()
}
function lastMovement(db:DatabaseSync,id:string) {
  return db.prepare('SELECT * FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence DESC LIMIT 1').get(id)
}
function appendPlanningEvent(db:DatabaseSync,id:string,action:string,timestamp:string,operator:string,payload:PlanRecord|CloseRecord) {
  const prior=lastMovement(db,id)??{phase:'scheduled',blocked:0,entered_at:null,departed_at:null,commercial_closed_at:null}
  db.prepare(`INSERT INTO erp_workshop_events
    (id,experience_id,happened_at,action,note,operator,phase,blocked,entered_at,departed_at,commercial_closed_at,request_json)
    VALUES (?,?,?,?,NULL,?,?,?,?,?,?,?)`).run(randomUUID(),id,timestamp,action,operator,
      prior.phase!,prior.blocked!,prior.entered_at??null,prior.departed_at??null,prior.commercial_closed_at??null,JSON.stringify(payload))
}
export function planningHistory(db:DatabaseSync,id:string) {
  const plans=db.prepare("SELECT request_json FROM erp_workshop_events WHERE experience_id=? AND action='plan-snapshot' ORDER BY sequence").all(id)
    .map(row=>JSON.parse(String(row.request_json)) as PlanRecord)
  const close=db.prepare("SELECT request_json FROM erp_workshop_events WHERE experience_id=? AND action='planning-close' ORDER BY sequence DESC LIMIT 1").get(id)
  return {original:plans.find(item=>!item.plan.reason)??null,revisions:plans,closure:close?JSON.parse(String(close.request_json)) as CloseRecord:null}
}
// A change of date, scope, calendar or observation never rewrites a saved forecast.
export function deliveryPlan(db:DatabaseSync,id:string,enteredAt:string|null,deliveryDate:string|null,today:string):DeliveryPlan {
  const last=db.prepare("SELECT request_json FROM erp_workshop_events WHERE experience_id=? AND action='plan-snapshot' ORDER BY sequence DESC LIMIT 1").get(id)
  if(!last)return proportionalPlan(db,id,enteredAt,deliveryDate,today)
  const {plan}=JSON.parse(String(last.request_json)) as PlanRecord
  const reason=!plan.manual&&currentOrder(db,id).requiresConsolidation?'consolidation':plan.reason
  return {...plan,reason,overdue:!!deliveryDate&&today>deliveryDate,phase:plan.phases.find(item=>item.due>=today)?.phase??null}
}
export function recordStagePlan(db:DatabaseSync,id:string,timestamp:string,operator:string,deliveryDate:string|null,plan:DeliveryPlan,origin:string) {
  appendPlanningEvent(db,id,'plan-snapshot',timestamp,operator,{recordedAt:timestamp,operator,origin,deliveryDate,plan})
}
export function replanStages(db:DatabaseSync,id:string,enteredAt:string|null,deliveryDate:string|null,today:string){
  return proportionalPlan(db,id,enteredAt,deliveryDate,today,true)
}
export function captureDeliveryPlan(db:DatabaseSync,id:string,timestamp:string,operator:string,origin:string) {
  if(!eventTable(db))return
  const prior=lastMovement(db,id)
  if(!prior?.entered_at||prior.departed_at||prior.phase==='finished')return
  if(db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='plan-snapshot'").get(id))return
  const xp=db.prepare(`SELECT a.delivery_date FROM production_experiences e JOIN atendimentos a ON a.id=e.atendimento_id WHERE e.id=?`).get(id)
  if(!xp)return
  const deliveryDate=xp.delivery_date as string|null
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(timestamp))
  const plan=proportionalPlan(db,id,String(prior.entered_at),deliveryDate,today)
  if(!plan.reason)recordStagePlan(db,id,timestamp,operator,deliveryDate,plan,origin)
}
export function capturePlansForAtendimento(db:DatabaseSync,at:string,timestamp:string,operator:string,origin:string) {
  if(!eventTable(db))return
  for(const row of db.prepare('SELECT id FROM production_experiences WHERE atendimento_id=?').all(at))
    captureDeliveryPlan(db,String(row.id),timestamp,operator,origin)
}
export function capturePlanningClosure(db:DatabaseSync,id:string,timestamp:string,operator:string) {
  const history=planningHistory(db,id)
  const rows=db.prepare(`SELECT DISTINCT phase FROM erp_workshop_events WHERE experience_id=?
    AND (action='observe' OR (action='phase' AND phase<>'finished'))`).all(id)
  const observedPhases=rows.map(row=>row.phase as WorkshopPhase)
  const waiting=!!db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='awaiting-start'").get(id)
  const observed=waiting||observedPhases.length>0
  const scope=history.revisions.at(-1)?.plan.scopePhases??[]
  const status:PlanningStatus=!history.original?(observed?'unplanned-with-observations':'unplanned'):
    !observed?'planned-untracked':scope.length&&scope.every(phase=>observedPhases.includes(phase))?'complete':'partial'
  appendPlanningEvent(db,id,'planning-close',timestamp,operator,{recordedAt:timestamp,status,observedPhases})
}
