import type { DatabaseSync } from 'node:sqlite'
import { workshopPhases, type WorkshopPhase, type WorkshopVehicle } from '../../shared/erp.ts'
import {parseEntryPurpose} from './entry-purpose.ts'
import { deliveryPlan, latestObservation } from './delivery-plan.ts'
import { ServiceError } from '../errors.ts'
import {canReturnWithoutWork,canDeliverExecutedWork} from './workshop-departure.ts'

export const phaseIds = workshopPhases.map(phase => phase.id)
export function isWorkshopPhase(value: unknown): value is WorkshopPhase {
  return typeof value === 'string' && phaseIds.includes(value as WorkshopPhase)
}
export const workshopDay = (ms: number) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(ms)
export const departureDay=(value:string)=>value.length===10?value:workshopDay(Date.parse(value))
export const workshopError = (message: string, status = 422) => new ServiceError(status, 'WORKSHOP_VALIDATION', message)

type YardVehicle = WorkshopVehicle & { revision: number; enteredAt: string|null; year: string|null; requiresClassification: boolean }
export function listWorkshopVehicles(db: DatabaseSync, now=Date.now()): YardVehicle[] {
  return db.prepare(`
    SELECT e.id, e.atendimento_id, e.scheduled_entry, e.in_operation, a.delivery_date,p.purpose,
      COALESCE(NULLIF(json_extract(e.vehicle_json,'$.text'),''),NULLIF(a.vehicle,''),a.model) AS model,
      COALESCE(NULLIF(json_extract(e.vehicle_json,'$.plate'),''),a.plate) AS plate,
      json_extract(e.customer_json,'$.text') AS customer,
      json_extract(e.payer_json,'$.text') AS payer,
      json_extract(e.vehicle_json,'$.modelYear') AS year,
      EXISTS(SELECT 1 FROM budget_versions b WHERE b.atendimento_id=e.atendimento_id) AS has_budget,
      w.sequence,w.phase,w.blocked,w.entered_at,w.departed_at,w.commercial_closed_at,
      CASE WHEN physical.action='yard-exit' THEN physical.happened_at END AS yard_exit_recorded_at,
      CASE WHEN physical.action='yard-exit' THEN json_extract(physical.request_json,'$[#-1].departedOn') END AS yard_departed_on,
      EXISTS(SELECT 1 FROM erp_workshop_events x WHERE x.experience_id=e.id AND x.action='return-without-work') AS returned_without_work,
      EXISTS(SELECT 1 FROM work_orders legacy WHERE legacy.atendimento_id=e.atendimento_id AND legacy.experience_id IS NULL) AS legacy_order
    FROM production_experiences e JOIN atendimentos a ON a.id=e.atendimento_id
    LEFT JOIN erp_entry_purpose p ON p.experience_id=e.id
    LEFT JOIN erp_workshop_events w ON w.sequence=(
      SELECT sequence FROM erp_workshop_events WHERE experience_id=e.id ORDER BY sequence DESC LIMIT 1
    )
    LEFT JOIN erp_workshop_events physical ON w.departed_at IS NOT NULL AND physical.sequence=(
      SELECT sequence FROM erp_workshop_events WHERE experience_id=e.id
      AND action IN ('departure','return-without-work','yard-exit') ORDER BY sequence DESC LIMIT 1
    )
    ORDER BY e.scheduled_entry, e.id
  `).all().map(row => ({
    experienceId: String(row.id), atendimentoId: String(row.atendimento_id),
    scheduledEntry: String(row.scheduled_entry), deliveryDate: row.delivery_date as string|null,
    hasIssuedBudget:row.has_budget===1,
    entryPurpose:parseEntryPurpose(row.purpose??undefined)??null,
    model: String(row.model ?? ''), plate: String(row.plate ?? ''), customer: String(row.customer ?? ''),
    payer: String(row.payer ?? ''), phase: (row.phase ?? 'scheduled') as WorkshopPhase,
    present: row.entered_at !== null && row.departed_at === null, blocked: row.blocked === 1,
    departedAt: (row.yard_exit_recorded_at ? row.yard_departed_on : row.departed_at) as string|null,
    ...(row.yard_exit_recorded_at ? {yardExitRecordedAt:String(row.yard_exit_recorded_at)} : {}), enteredAt: row.entered_at as string|null,
    commercialClosedAt: row.commercial_closed_at as string|null,
    revision: Number(row.sequence ?? 0), year: row.year === null ? null : String(row.year),
    requiresClassification: (!row.plate && !String(row.model??"").trim()) || ((row.legacy_order === 1 || row.in_operation === 1) && row.sequence === null),
    ...(row.returned_without_work===1?{returnedWithoutWork:true}:{}),
  })).map(vehicle=>{
    if(vehicle.yardExitRecordedAt){
      if(vehicle.phase==='departed')return {...vehicle,yardDeliveryConfirmed:true}
      if(vehicle.phase==='finished'&&!vehicle.blocked&&!vehicle.requiresClassification){
        return canDeliverExecutedWork(db,vehicle.experienceId)
          ? {...vehicle,yardDeliveryEligible:true}
          : {...vehicle,deliveryRequiresReview:true}
      }
      return vehicle
    }
    if(!vehicle.present)return vehicle
    if(vehicle.phase==='finished')return canDeliverExecutedWork(db,vehicle.experienceId)?vehicle:{...vehicle,deliveryRequiresReview:true}
    if(vehicle.phase==='entry-inspection'&&!vehicle.blocked&&!vehicle.requiresClassification&&canReturnWithoutWork(db,vehicle.experienceId,vehicle.atendimentoId))
      return {...vehicle,returnWithoutWorkEligible:true}
    const observed=latestObservation(db,vehicle.experienceId)
    if(observed)return {...vehicle,observedAt:String(observed.happened_at),awaitingStart:observed.action==='awaiting-start'}
    if(vehicle.blocked)return vehicle
    const plan=deliveryPlan(db,vehicle.experienceId,vehicle.enteredAt,vehicle.deliveryDate,workshopDay(now))
    return plan.phase?{...vehicle,phase:plan.phase,phaseProjected:true}:vehicle
  })
}


const phaseTones = new Map(workshopPhases.map(item => [item.commercial,item.tone]))
export function listWorkshopPhases(db: DatabaseSync) {
  const overrides = new Map(db.prepare('SELECT phase,commercial FROM erp_workshop_phase_mapping').all()
    .map(row => [row.phase,row.commercial]))
  return workshopPhases.map(item => {
    const commercial = (overrides.get(item.id) ?? item.commercial) as typeof item.commercial
    return {...item,commercial,tone:phaseTones.get(commercial)!}
  })
}
