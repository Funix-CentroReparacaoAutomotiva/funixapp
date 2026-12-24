import {handleVehiclePaint} from './vehicle-paint.ts'
import {normalizedPlate} from '../atendimentos.ts'
import {parseEntryPurpose,writeEntryPurpose} from './entry-purpose.ts'
import {handleEntryInspection} from './entry-inspection.ts'
import {paintCandidatesForExperience} from './paint-library.ts'
import type { DatabaseSync } from 'node:sqlite'
import { workshopPhases, type DeliveryPlan } from '../../shared/erp.ts'
import {validDeliveryDate} from '../../shared/delivery-date.ts'
import {writeDeliveryDate} from '../delivery-date.ts'
import {assertNoArchivedEntityReference} from '../registry-lifecycle.ts'
import {requestCommercialReview} from './technical-request.ts'
import {currentOrder} from './current-order.ts'
import {canReturnWithoutWork} from './workshop-departure.ts'
import {deliveryPlan,captureDeliveryPlan,capturePlanningClosure,planningHistory,recordStagePlan,replanStages} from './delivery-plan.ts'
import { readVisualManagement } from './visual-management.ts'
import { inputObject, transaction } from '../scenarios.ts'
import type { ErpRequest } from './contracts.ts'
import { migrateWorkshopPlanning, workshopPlanning } from './workshop-planning.ts'

import { isWorkshopPhase, listWorkshopPhases, listWorkshopVehicles, phaseIds, workshopDay, workshopError } from './workshop-read.ts'
export { listWorkshopPhases, listWorkshopVehicles, workshopDay } from './workshop-read.ts'

const editablePhaseIds = phaseIds.filter(id => id !== 'scheduled' && id !== 'departed')
const editableCommercial = [...new Set(workshopPhases
  .filter(item => editablePhaseIds.some(id => id === item.id)).map(item => item.commercial))]
const sqlValues = (items: readonly string[]) => items.map(item => "'" + item + "'").join(',')

export function migrateWorkshop(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE erp_workshop_phase_mapping (
      phase TEXT PRIMARY KEY CHECK(phase IN (${sqlValues(editablePhaseIds)})),
      commercial TEXT NOT NULL CHECK(commercial IN (${sqlValues(editableCommercial)}))
    );
    CREATE TABLE erp_workshop_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
      happened_at TEXT NOT NULL,
      action TEXT NOT NULL,
      note TEXT,
      operator TEXT NOT NULL,
      phase TEXT NOT NULL CHECK(phase IN (${sqlValues(phaseIds)})),
      blocked INTEGER NOT NULL CHECK(blocked IN (0,1)),
      entered_at TEXT,
      departed_at TEXT,
      commercial_closed_at TEXT,
      request_json TEXT NOT NULL CHECK(json_valid(request_json))
    );
    CREATE INDEX erp_workshop_events_experience ON erp_workshop_events(experience_id,sequence DESC);
    CREATE TRIGGER erp_workshop_event_update BEFORE UPDATE ON erp_workshop_events
      BEGIN SELECT RAISE(ABORT,'Workshop events are immutable'); END;
    CREATE TRIGGER erp_workshop_event_delete BEFORE DELETE ON erp_workshop_events
      BEGIN SELECT RAISE(ABORT,'Workshop events are immutable'); END;
  `)
  migrateWorkshopPlanning(db)
}

export function parseYardExit(data:Record<string,unknown>, now:number) {
  const {departedOn,reason,note}=data
  if (departedOn !== null && (!validDeliveryDate(departedOn) || departedOn > workshopDay(now)))
    throw workshopError('Informe a data da saída ou indique que ela é desconhecida.')
  if ((reason !== undefined && (typeof reason !== 'string' || reason.length > 200)) ||
      (note !== undefined && (typeof note !== 'string' || note.length > 1000)))
    throw workshopError('Confira os limites do motivo e da observação.')
  return {departedOn,reason:typeof reason === 'string' ? reason.trim() || null : null}
}

function movement({ db, body, now, participate, actor }: ErpRequest) {
  const data = inputObject(body, ['experienceId','requestId','revision','action','phase','note','operator','deliveryDate','expectedDeliveryDate','entryPurpose','executedAndDeliveredOn','departedOn','reason'])
  const {experienceId, requestId, revision, action, phase} = data
  const physicalExit = action === 'yard-exit'
  const note = typeof data.note === 'string' ? data.note.trim() : ''
  const pause=action==='block'||action==='unblock'
  if(pause&&!actor)throw workshopError('A pausa exige o responsável operacional autenticado.',403)
  const operator = physicalExit || action === 'reentry' || pause ? actor ?? '' : typeof data.operator === 'string' ? data.operator.trim() : ''
  if (typeof experienceId !== 'string' || !experienceId || typeof requestId !== 'string' ||
      !/^[a-z0-9-]{8,100}$/i.test(requestId) || typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) || revision < 0 || note.length > 1000 ||
      !operator || operator.length > 120) throw workshopError('Informe uma movimentação válida e o responsável.')
  const exitDetails = physicalExit ? parseYardExit(data, now()) : null
  if (!physicalExit && (data.departedOn !== undefined || data.reason !== undefined))
    throw workshopError('Informe os dados de saída na movimentação física.')
  const historical=data.executedAndDeliveredOn
  if(historical!==undefined&&(action!=='departure'||!validDeliveryDate(historical)))throw workshopError('Confirme a data de saída.')
  const purpose=parseEntryPurpose(data.entryPurpose)
  if(purpose&&action!=='entry')throw workshopError('Informe a finalidade ao registrar a entrada.')
  const {deliveryDate,expectedDeliveryDate}=data
  const setsDeliveryDate=deliveryDate!==undefined
  if(setsDeliveryDate&&(action!=='entry'||!validDeliveryDate(deliveryDate)||
    !(expectedDeliveryDate===null||validDeliveryDate(expectedDeliveryDate))))
    throw workshopError('Informe uma previsão de entrega válida para a entrada.')
  if(!setsDeliveryDate&&expectedDeliveryDate!==undefined)
    throw workshopError('Informe a nova previsão de entrega.')
  const payload = JSON.stringify([experienceId, revision, action, phase, note, operator,...(historical?[historical]:[]),
    ...(setsDeliveryDate?[deliveryDate,expectedDeliveryDate]:[]),...(purpose?[purpose]:[]), ...(exitDetails?[exitDetails]:[])])
  return transaction(db, () => {
    const previousRequest = db.prepare(`SELECT CASE WHEN json_type(request_json,'$[#-1].supervisorSession') IS NOT NULL
      THEN json_remove(request_json,'$[#-1]') ELSE request_json END AS request_json FROM erp_workshop_events WHERE id=?`).get(requestId)
    const yard = listWorkshopVehicles(db,now())
    const current = yard.find(vehicle => vehicle.experienceId === experienceId)
    if (!current) throw workshopError('Experiência não encontrada.', 404)
    if (previousRequest) {
      if (previousRequest.request_json !== payload) throw workshopError('O identificador já foi usado em outra operação.', 409)
      return current
    }
    assertNoArchivedEntityReference(db,current.atendimentoId)
    if(current.cancelled||(action!=='commercial-close'&&(current.phase==='departed'||
       db.prepare('SELECT 1 FROM erp_deliveries WHERE experience_id=?').get(experienceId))))
      throw workshopError('A produção desta Experiência foi encerrada.',409)
    if (current.revision !== revision) throw workshopError('O veículo foi atualizado. Confira os dados antes de tentar novamente.', 409)
    const timestamp = new Date(now()).toISOString()
    let {phase: nextPhase, blocked, enteredAt, commercialClosedAt} = current
    let departedAt = current.yardExitRecordedAt ?? current.departedAt
    let eventAction = String(action)
    const requireOperationalOrder = () => {
      const active=currentOrder(db,experienceId)
      if(!active.order)
        throw workshopError(active.requiresConsolidation
          ? 'Consolide a OS vigente antes de avançar a operação.'
          : 'Autorize tecnicamente o orçamento e emita a OS oficial antes de avançar a operação.',409)
    }
    switch (action) {
      case 'reentry':
      case 'entry': {
        if (action === 'reentry' && (!current.yardExitRecordedAt || current.yardDeliveryConfirmed))
          throw workshopError('A nova entrada exige uma saída do pátio registrada.',409)
        const plate=normalizedPlate(current.plate)
        if ((!plate&&!current.model.trim()) || (action === 'entry' && (nextPhase !== 'scheduled' || enteredAt)))
          throw workshopError('Confira a situação da Experiência e a identificação do veículo ou bem.')
        if(plate&&yard.some(vehicle=>vehicle.experienceId!==experienceId&&vehicle.present&&normalizedPlate(vehicle.plate)===plate))
          throw workshopError('Já existe um veículo presente com esta placa em outra Experiência.',409)
        const duplicate=db.prepare(`SELECT 1 FROM production_experiences e
          JOIN production_experiences other ON other.id<>e.id
            AND other.vehicle_id=e.vehicle_id
          JOIN erp_workshop_events w ON w.sequence=(SELECT MAX(sequence) FROM erp_workshop_events WHERE experience_id=other.id)
          WHERE e.id=? AND w.entered_at IS NOT NULL AND w.departed_at IS NULL LIMIT 1`).get(experienceId)
        if(duplicate)throw workshopError('Este veículo ou bem já está presente em outra Experiência.',409)
        if (action === 'reentry') {
          enteredAt = timestamp
          departedAt = null
          break
        }
        if(purpose&&current.entryPurpose&&purpose!==current.entryPurpose)
          throw workshopError('Confira a finalidade já informada na Experiência antes de confirmar a entrada.',409)
        if(purpose&&!current.entryPurpose){
          writeEntryPurpose(db,experienceId,purpose)
          db.prepare('UPDATE production_experiences SET revision=revision+1 WHERE id=?').run(experienceId)
        }
        if(typeof deliveryDate==='string'){
          if(expectedDeliveryDate!==current.deliveryDate)
            throw workshopError('A previsão foi alterada. Confira a nova data antes de registrar a entrada.',409)
          if(deliveryDate!==current.deliveryDate&&deliveryDate<workshopDay(now()))
            throw workshopError('A nova previsão de entrega não pode ser anterior a hoje.')
          writeDeliveryDate(db,current.atendimentoId,current.deliveryDate,deliveryDate,
            'Previsão informada pelo Comercial na entrada do veículo',timestamp,true)
        }
        nextPhase = 'entry-inspection'
        enteredAt = timestamp
        break
      }
      case 'observe':
      case 'awaiting-start': {
        if (!current.present || (action==='observe' && (!isWorkshopPhase(phase) || ['scheduled','finished','departed'].includes(phase))))
          throw workshopError('Informe uma etapa de acompanhamento válida para um veículo presente.')
        if(participate&&!actor&&current.hasIssuedBudget&&action==='observe'&&phase!=='entry-inspection')requireOperationalOrder()
        nextPhase=action==='awaiting-start'?'entry-inspection':phase as typeof nextPhase
        break
      }
      case 'phase': {
        if (!current.present || !isWorkshopPhase(phase) || phase === 'scheduled' || phase === 'departed')
          throw workshopError('A mudança exige presença confirmada e uma fase válida.')
        if (phase===nextPhase) throw workshopError('Selecione outra fase.')
        nextPhase = phase
        break
      }
      case 'block':
      case 'unblock':
        if (!current.present || blocked === (action === 'block'))
          throw workshopError('Confira a presença e o estado da pausa.')
        blocked = action === 'block'
        break
      case 'quality':
        if (!current.present || note.length < 5) throw workshopError('Registre o problema de qualidade em um veículo presente.')
        break
      case 'yard-exit':
        if (!current.present) throw workshopError('A saída exige um veículo presente no pátio.',409)
        // Existing presence queries use departed_at. For this event it is a
        // recording marker only. The actual date is stored separately in request_json.
        departedAt = timestamp
        break
      case 'departure':
        if(historical){
          const matchesYardExit=!!current.yardExitRecordedAt&&!current.yardDeliveryConfirmed&&current.departedAt===historical
          if((!current.present&&!matchesYardExit)||blocked||!enteredAt||historical<workshopDay(Date.parse(enteredAt))||historical>workshopDay(now())||
            !db.prepare('SELECT 1 FROM current_commercial WHERE experience_id=? AND amount IS NOT NULL').get(experienceId)||
            db.prepare('SELECT 1 FROM work_orders WHERE atendimento_id=?').get(current.atendimentoId))
            throw workshopError('Confira a entrada, o valor formalizado e a saída efetivamente ocorrida.',409)
          nextPhase='departed'
          if(matchesYardExit)eventAction='confirm-yard-delivery'
          else departedAt=historical
          break
        }
        if (!current.present || nextPhase !== 'finished' || blocked)
          throw workshopError('A entrega exige veículo presente, serviço concluído pela Oficina e ausência de impedimentos.')
        requireOperationalOrder()
        nextPhase = 'departed'
        departedAt = timestamp
        break
      case 'return-without-work':
        if(db.prepare('SELECT 1 FROM current_commercial WHERE experience_id=? AND amount IS NOT NULL').get(experienceId))throw workshopError('Confira a contratação vigente.')
        if(!current.present||current.requiresClassification||blocked||nextPhase!=='entry-inspection'||note.length<5||
           !canReturnWithoutWork(db,experienceId,current.atendimentoId))
          throw workshopError('A devolução sem execução exige vistoria de entrada, decisões comerciais/técnicas resolvidas, ausência de OS ou produção, justificativa e veículo sem impedimentos.',409)
        nextPhase='departed'
        departedAt=timestamp
        break
      case 'confirm-yard-delivery':
        if (!current.yardExitRecordedAt || current.yardDeliveryConfirmed ||
            nextPhase !== 'finished' || blocked || current.requiresClassification)
          throw workshopError('A confirmação exige saída do pátio registrada, serviço concluído pela Oficina e ausência de impedimentos.')
        requireOperationalOrder()
        nextPhase = 'departed'
        break
      case 'commercial-close':
        if (!departedAt || (current.yardExitRecordedAt && !current.yardDeliveryConfirmed) || commercialClosedAt)
          throw workshopError('Confirme a entrega ou devolução antes de encerrar comercialmente.')
        commercialClosedAt = timestamp
        break
      default:
        throw workshopError('Movimentação desconhecida.')
    }
    // Only the phase actually left on a forward transition is completed.
    const completed=!!actor&&(action==='phase'||action==='observe')&&!current.awaitingStart&&
      phaseIds.indexOf(nextPhase)>phaseIds.indexOf(current.phase)
    const supervised=actor&&(action==='phase'||action==='observe'||action==='awaiting-start')
    const eventPayload=supervised?JSON.stringify([...JSON.parse(payload),{supervisorSession:actor,
      ...(completed?{completedPhase:current.phase}:{})}]):payload
    db.prepare(`INSERT INTO erp_workshop_events
      (id,experience_id,happened_at,action,note,operator,phase,blocked,entered_at,departed_at,commercial_closed_at,request_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(requestId, experienceId, timestamp, eventAction, note || null, operator,
      nextPhase, Number(blocked), enteredAt, departedAt, commercialClosedAt, eventPayload)
    if (['entry','reentry','yard-exit','departure','return-without-work'].includes(String(action)))
      db.prepare('UPDATE production_experiences SET in_operation=?,updated_at=? WHERE id=?')
        .run(Number(action === 'entry' || action === 'reentry'),timestamp,experienceId)
    if (action==='entry')
      captureDeliveryPlan(db,experienceId,timestamp,operator,String(action))
    if(action==='commercial-close')capturePlanningClosure(db,experienceId,timestamp,operator)
    return listWorkshopVehicles(db,now()).find(vehicle => vehicle.experienceId === experienceId)
  }, participate)
}

function phaseSettings(db: DatabaseSync) {
  const phases = listWorkshopPhases(db)
  return {phases,revision:JSON.stringify(phases.map(item => item.commercial)),options:editableCommercial}
}

function savePhaseSettings({db,body}: ErpRequest) {
  const data = inputObject(body,['revision','correspondences'])
  const editable = new Map<string,string>()
  if (!Array.isArray(data.correspondences) || data.correspondences.length !== editablePhaseIds.length)
    throw workshopError('Envie todas as correspondências de fases editáveis.')
  for (const entry of data.correspondences) {
    const {phase,commercial} = inputObject(entry,['phase','commercial'])
    if (!isWorkshopPhase(phase) || !editablePhaseIds.some(id => id === phase) || editable.has(phase) ||
        !editableCommercial.some(label => label === commercial))
      throw workshopError('A correspondência de fase não é válida.')
    editable.set(phase,String(commercial))
  }
  return transaction(db, () => {
    if (phaseSettings(db).revision !== data.revision)
      throw workshopError('A correspondência foi alterada. Atualize a consulta antes de salvar.',409)
    db.exec('DELETE FROM erp_workshop_phase_mapping')
    const insert = db.prepare('INSERT INTO erp_workshop_phase_mapping(phase,commercial) VALUES (?,?)')
    for (const phase of workshopPhases) {
      const commercial = editable.get(phase.id)
      if (commercial && commercial !== phase.commercial) insert.run(phase.id,commercial)
    }
    return phaseSettings(db)
  })
}

function workshopHistory(db: DatabaseSync,id: string) {
  return db.prepare(`SELECT id, happened_at AS happenedAt, action, note, operator, phase,
    json_extract(request_json,'$[#-1].completedPhase') AS completedPhase,
    CASE WHEN action='yard-exit' THEN json_extract(request_json,'$[#-1].departedOn') END AS departedOn,
    CASE WHEN action='yard-exit' THEN json_extract(request_json,'$[#-1].reason') END AS reason
    FROM erp_workshop_events
    WHERE experience_id=? AND action NOT IN ('plan-snapshot','planning-close') ORDER BY sequence DESC`).all(id)
    .map(({departedOn,reason,completedPhase,...event})=>event.action==='yard-exit'?{...event,departedOn,reason}:
      completedPhase?{...event,completedPhase}:event)
}

export function handleWorkshop(request: ErpRequest): unknown {
  const {db, method, path, query, now} = request
  if(path==='/vehicle-paint')return handleVehiclePaint(request)
  if(path==='/entry-inspection')return handleEntryInspection(request)
  if(method==='GET'&&path==='/paint-candidates'){
    const id=query.get('experienceId')
    if(!id)throw workshopError('Informe a experiência.')
    return paintCandidatesForExperience(db,id)
  }
  if (method === 'GET' && path === '/visual-management') return readVisualManagement(db,now())
  if (path === '/phase-mapping') return method === 'GET' ? phaseSettings(db) : savePhaseSettings(request)
  if (method === 'GET' && path === '/yard') {
    const today = workshopDay(now())
    const all = listWorkshopVehicles(db,now())
    const vehicles = all.filter(vehicle => !vehicle.cancelled && !vehicle.yardExitRecordedAt && !vehicle.departedAt)
    const unlinked = db.prepare(`SELECT DISTINCT w.atendimento_id AS atendimentoId FROM work_orders w
      WHERE w.experience_id IS NULL AND NOT EXISTS (SELECT 1 FROM production_experiences e WHERE e.atendimento_id=w.atendimento_id)
      ORDER BY w.atendimento_id`).all()
    return { today, phases:listWorkshopPhases(db), vehicles, unlinked }
  }
  if (method === 'GET' && path === '/vehicle') {
    const id = query.get('experienceId')
    const vehicle = id && listWorkshopVehicles(db,now()).find(item => item.experienceId === id)
    if (!vehicle) throw workshopError('Experiência não encontrada.', 404)
    const record=db.prepare(`SELECT a.brand,a.model,a.fabrication_year AS fabricationYear,a.model_year AS modelYear,
      n.number,s.owner FROM atendimentos a LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id
      LEFT JOIN erp_sales_context s ON s.atendimento_id=a.id WHERE a.id=?`).get(vehicle.atendimentoId)!
    const supervisor=db.prepare(`SELECT operator_id FROM production_budget_transitions WHERE atendimento_id=? AND origin='technical'
      AND operator_id IS NOT NULL ORDER BY id DESC LIMIT 1`).get(vehicle.atendimentoId)
    const identity={supervisor:String(supervisor?.operator_id??''),number:record.number==null?null:'AT'+String(record.number).padStart(6,'0'),
      brand:String(record.brand??''),model:String(record.model??''),fabricationYear:record.fabricationYear as string|null,
      modelYear:record.modelYear as string|null,commercialOwner:String(record.owner??'')}
    const plan=deliveryPlan(db,id!,vehicle.enteredAt,vehicle.deliveryDate,workshopDay(now()))
    const calendarStart=vehicle.enteredAt?workshopDay(Date.parse(vehicle.enteredAt)):vehicle.scheduledEntry.slice(0,10)
    const holidays=vehicle.deliveryDate?db.prepare('SELECT day,name FROM erp_workshop_holiday WHERE day>=? AND day<=? ORDER BY day').all(calendarStart,vehicle.deliveryDate):[]
    return { vehicle, identity, phases:listWorkshopPhases(db), events: workshopHistory(db,id!), plan, holidays, planning:planningHistory(db,id!) }
  }
  if (method === 'GET' && path === '/history') {
    const id = query.get('experienceId')
    if (!id || !db.prepare('SELECT 1 FROM production_experiences WHERE id=?').get(id))
      throw workshopError('Experiência não encontrada.', 404)
    return { events: workshopHistory(db,id) }
  }
  if(method==='POST'&&path==='/request-commercial'){
    const {experienceId,operator,description,requestId}=inputObject(request.body,['experienceId','operator','description','requestId'])
    if(typeof requestId!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(requestId)||typeof experienceId!=='string'||typeof operator!=='string'||!operator.trim()||operator.trim().length>120||
      typeof description!=='string'||description.trim().length<5||description.trim().length>3000)
      throw workshopError('Informe o supervisor e os serviços ou componentes adicionais necessários.')
    return transaction(db,()=>{
      const vehicle=listWorkshopVehicles(db,now()).find(item=>item.experienceId===experienceId)
      if(!vehicle||!vehicle.present)throw workshopError('A solicitação exige um veículo presente na Oficina.')
      return requestCommercialReview(db,vehicle.atendimentoId,description.trim(),new Date(now()).toISOString(),operator.trim(),undefined,requestId)
    }, request.participate)
  }
  if(method==='POST'&&path==='/delivery-date'){
    const {experienceId,deliveryDate,expectedDate}=inputObject(request.body,['experienceId','deliveryDate','expectedDate'])
    if(typeof experienceId!=='string'||!validDeliveryDate(deliveryDate))throw workshopError('Informe a data prevista de entrega.')
    return transaction(db,()=>{
      const vehicle=listWorkshopVehicles(db,now()).find(item=>item.experienceId===experienceId)
      if(!vehicle)throw workshopError('Experiência não encontrada.',404)
      if(!vehicle.present||vehicle.departedAt)throw workshopError('A previsão operacional é definida após a entrada do veículo.')
      if(expectedDate!==vehicle.deliveryDate)throw workshopError('A previsão foi alterada. Confira a nova data.',409)
      if(deliveryDate<workshopDay(now()))throw workshopError('A nova previsão de entrega não pode ser anterior a hoje.')
      writeDeliveryDate(db,vehicle.atendimentoId,vehicle.deliveryDate,deliveryDate,'Previsão de entrega atualizada na Experiência',new Date(now()).toISOString(),true)
      return {deliveryDate}
    }, request.participate)
  }
  if (method === 'POST' && path === '/stage-plan') return saveStagePlan(request)
  if (method === 'POST' && path === '/movement') return movement(request)
  return workshopPlanning(request)
}

function saveStagePlan({db,body,now,actor}:ErpRequest){
  if(!actor)throw workshopError('A programação exige o responsável operacional autenticado.',403)
  const {experienceId,revision,expectedDeliveryDate,mode,deadlines}=inputObject(body,['experienceId','revision','expectedDeliveryDate','mode','deadlines'])
  if(typeof experienceId!=='string'||(mode!=='manual'&&mode!=='proportional'))
    throw workshopError('Confira a Experiência e a forma de programação.')
  return transaction(db,()=>{
    const clock=now(),today=workshopDay(clock)
    const vehicle=listWorkshopVehicles(db,clock).find(v=>v.experienceId===experienceId)
    if(!vehicle||vehicle.cancelled||vehicle.departedAt||vehicle.yardExitRecordedAt||vehicle.phase==='finished'||
      db.prepare('SELECT 1 FROM erp_deliveries WHERE experience_id=?').get(experienceId))
      throw workshopError('A programação exige uma Experiência disponível para produção.',409)
    if(vehicle.revision!==revision||expectedDeliveryDate!==vehicle.deliveryDate)
      throw workshopError('A programação ou a entrega mudou. Atualize a Experiência.',409)
    assertNoArchivedEntityReference(db,vehicle.atendimentoId)
    let plan:DeliveryPlan
    if(mode==='proportional'){
      plan=replanStages(db,experienceId,vehicle.enteredAt,vehicle.deliveryDate,today)
      if(plan.reason)throw workshopError('Sem distribuição disponível. Confira a entrada, OS, pontos, calendário e previsão de entrega, ou programe manualmente.')
    }else{
      const phases:DeliveryPlan['phases']=[]
      const values=inputObject(deadlines,editablePhaseIds)
      for(const phase of editablePhaseIds){
        const value=values[phase]
        if(value===undefined)continue
        const [due,time,...rest]=typeof value==='string'?value.split('T'):[]
        if(!validDeliveryDate(due)||rest.length||(time!==undefined&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))
          throw workshopError('Confira a data e o horário de conclusão previstos.')
        phases.push({phase,due,...(time?{time}:{}),points:null})
      }
      plan={manual:true,phases,totalPoints:null,start:vehicle.enteredAt?workshopDay(Date.parse(vehicle.enteredAt)):null,
        phase:phases.find(item=>item.due>=today)?.phase??null,overdue:!!vehicle.deliveryDate&&vehicle.deliveryDate<today,reason:null}
    }
    recordStagePlan(db,experienceId,new Date(clock).toISOString(),actor,vehicle.deliveryDate,plan,
      mode==='manual'?'Programação manual':'Reprogramação por pontos')
    return {saved:true}
  })
}
