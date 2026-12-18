import {departureDay} from './workshop-read.ts'
import type {DatabaseSync} from 'node:sqlite'
import type {WorkshopPhase} from '../../shared/erp.ts'
import {addBoardDay,boardDeadline,boardPlannedCells,boardWindow,observeBoardPhase,type VisualBoard,type BoardVehicle} from '../../shared/visual-management.ts'
import {deliveryPlan,planningHistory} from './delivery-plan.ts'
import {isWorkshopPhase,listWorkshopPhases,listWorkshopVehicles,workshopDay} from './workshop-read.ts'

// Projection only, within the existing authenticated ERP handler. Do not return
// customer, payer, operator, costs, contact details or free-text event notes.
export function readVisualManagement(db:DatabaseSync,now:number):VisualBoard {
  const today=workshopDay(now),yesterday=addBoardDay(today,-1),end=addBoardDay(today,5)
  const holidays=new Set(db.prepare('SELECT day FROM erp_workshop_holiday').all().map(row=>String(row.day)))
  const days=boardWindow(today,holidays)
  const identity=db.prepare('SELECT brand,model FROM atendimentos WHERE id=?')
  const movements=db.prepare("SELECT happened_at,phase,action FROM erp_workshop_events WHERE experience_id=? AND action IN ('entry','observe','phase','departure') ORDER BY sequence")
  const rows:BoardVehicle[]=[]
  for(const v of listWorkshopVehicles(db,now)){
    if(v.yardExitRecordedAt&&(!v.yardDeliveryConfirmed||!v.departedAt))continue
    const departedDay=v.departedAt?departureDay(v.departedAt):null
    if(departedDay&&departedDay!==today)continue
    if(!v.present&&!departedDay&&!v.requiresClassification&&(!v.scheduledEntry||v.scheduledEntry.slice(0,10)>end))continue
    const record=identity.get(v.atendimentoId)
    const brand=String(record?.brand??'').trim(),model=String(record?.model??'').trim()
    const label=model?(brand&&!model.toLocaleLowerCase('pt-BR').startsWith(brand.toLocaleLowerCase('pt-BR')+' ')?brand+' '+model:model):v.model
    const plan=deliveryPlan(db,v.experienceId,v.enteredAt,v.deliveryDate,today)
    const released=v.phase==='finished'||!!departedDay
    const cells=boardPlannedCells(released?null:plan,days)
    // Yesterday uses only the last snapshot that actually existed yesterday.
    const historical=planningHistory(db,v.experienceId).revisions.filter(item=>workshopDay(Date.parse(item.recordedAt))<=yesterday).at(-1)
    cells[0]=boardPlannedCells(historical?.plan??null,days.slice(0,1))[0]!
    // Actual observations are not completions. Preserve the difference even if
    // a newer authorization causes the plan to be recomputed.
    for(const event of movements.all(v.experienceId)){
      const day=workshopDay(Date.parse(String(event.happened_at)))
      if(day<yesterday||day>today||!isWorkshopPhase(event.phase))continue
      observeBoardPhase(cells,day,event.phase as WorkshopPhase)
    }
    // A scheduled arrival is a planned milestone, not a physical reception.
    if(!v.present&&!departedDay){
      const cell=cells.find(item=>item.day===v.scheduledEntry.slice(0,10))
      if(cell&&!cell.activities.length)cell.activities.push({phase:'entry-inspection',observed:false})
    }
    rows.push({id:v.experienceId,model:label||'Veículo sem identificação',plate:v.plate,due:v.deliveryDate,
      deadline:boardDeadline({today,due:v.deliveryDate,departedDay,released,paused:v.blocked,plan}),
      paused:v.blocked,released,departed:!!departedDay,cells})
  }
  rows.sort((a,b)=>(a.due??'9999').localeCompare(b.due??'9999')||a.model.localeCompare(b.model,'pt-BR')||a.id.localeCompare(b.id))
  return {today,generatedAt:new Date(now).toISOString(),days,phases:listWorkshopPhases(db).map(({id,label,tone})=>({id,label,tone})),vehicles:rows}
}
