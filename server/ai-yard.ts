import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository, normalizedPlate} from './atendimentos.ts'
import {customerCatalog} from './customer-catalog.ts'
import {handleWorkshop, listWorkshopVehicles, parseYardExit} from './erp/workshop.ts'
import {workshopDay} from './erp/workshop.ts'
import {currentOrder} from './erp/current-order.ts'
import {ServiceError} from './errors.ts'
import type {ProductionRepository} from './production.ts'
import {inputObject} from './scenarios.ts'

const plateFormat = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/
const validPlateInput = /^[A-Z0-9 -]{7,12}$/i

export function reconcileAiYard(db: DatabaseSync, production: ProductionRepository, input: unknown, now: number) {
  const {plates} = inputObject(input,['plates'])
  if (!Array.isArray(plates) || !plates.length || plates.length>500 ||
      plates.some(p=>typeof p!=='string'||!validPlateInput.test(p)||!plateFormat.test(normalizedPlate(p))))
    throw new ServiceError(400,'AI_INPUT_INVALID','Informe de 1 a 500 placas válidas.')
  const physical = new Set((plates as string[]).map(normalizedPlate))
  const yard = listWorkshopVehicles(db,now)
  const atendimentos=new AtendimentoRepository(db)
  const casesByPlate = new Map<string,Array<{id:string,revision:number,stage:string,closed:boolean}>>()
  for (const row of yardCases(db)) {
    const plate = normalizedPlate(String(row.plate))
    if (!physical.has(plate)) continue
    const cases=casesByPlate.get(plate)??[]
    cases.push({id:String(row.id),revision:Number(row.revision),stage:String(row.stage),closed:row.closed_at!==null})
    casesByPlate.set(plate,cases)
  }
  for (const vehicle of yard) {
    const plate=normalizedPlate(vehicle.plate)
    if (!physical.has(plate) || casesByPlate.get(plate)?.some(item=>item.id===vehicle.atendimentoId)) continue
    const row=db.prepare('SELECT revision,funnel_stage AS stage,closed_at FROM atendimentos WHERE id=?').get(vehicle.atendimentoId)!
    const cases=casesByPlate.get(plate)??[]
    cases.push({id:vehicle.atendimentoId,revision:Number(row.revision),stage:String(row.stage),closed:row.closed_at!==null})
    casesByPlate.set(plate,cases)
  }
  return {
    items:[...physical].map(plate=>{
      const cases=casesByPlate.get(plate)??[]
      const candidates=cases.filter(item=>!item.closed&&item.stage!=='rejeitados')
      const matches=(candidates.length?candidates:cases).map(item=>{
        const v=yard.find(row=>row.atendimentoId===item.id)
        const overview=production.get(item.id)
        const record=atendimentos.get(item.id)
        const timing=v?db.prepare(`SELECT change_json FROM ai_tool_mutations WHERE record_id=?
          AND operation='experiencia.registrar_entrada' ORDER BY occurred_at DESC LIMIT 1`).get(v.experienceId):undefined
        const arrival=timing?JSON.parse(String(timing.change_json)) as Record<string,unknown>:null
        const departure=v?db.prepare(`SELECT change_json FROM ai_tool_mutations WHERE record_id=?
          AND operation='experiencia.registrar_saida' ORDER BY occurred_at DESC LIMIT 1`).get(v.experienceId):undefined
        const exit=departure?JSON.parse(String(departure.change_json)) as Record<string,unknown>:null
        const order=v?currentOrder(db,v.experienceId):null
        return {...item, displayNumber:record.displayNumber,brand:record.brand,model:record.model||record.vehicle,
          fabricationYear:record.fabricationYear,modelYear:record.modelYear,purpose:record.purpose,
          originalArrivalAt:arrival?.originalArrivalAt??null,presenceConfirmedAt:arrival?.presenceConfirmedAt??null,
          entryRecordedAt:v?.enteredAt??arrival?.recordedAt??null,experienceId:overview.experience?.id??null,experienceRevision:overview.experience?.revision??null,
          originalDepartureAt:v?.yardExitRecordedAt?(exit?.recordedAt===v.yardExitRecordedAt?exit?.originalDepartureAt:v.departedAt):v?.departedAt?exit?.originalDepartureAt??null:null,
          departureRecordedAt:v?.yardExitRecordedAt??(v?.departedAt?exit?.recordedAt??v.departedAt:null),
          yardExitRecordedAt:v?.yardExitRecordedAt??null,yardDeliveryConfirmed:!!v?.yardDeliveryConfirmed,
          movementRevision:v?.revision??null,present:v?.present??false,enteredAt:v?.enteredAt??null,departedAt:v?.departedAt??null,
          phase:v?.phase??null,blocked:v?.blocked??false,deliveryDate:overview.deliveryDate,
          entryPurpose:v?.entryPurpose??null,
          repairBlockers:v?[
            ...(!v.present?['presence-required']:[]),
            ...(!order?.order?[order?.requiresConsolidation?'work-order-consolidation-required':'technical-authorization-and-work-order-required']:[]),
            ...(v.blocked?['operational-hold']:[]),
          ]:[],
          budgets:overview.budgets.map(b=>({id:b.id,total:b.total,state:b.state,workOrderNumber:b.workOrderNumber,workOrderStatus:b.workOrderStatus}))}
      })
      const first=matches[0]
      const status=candidates.length>1?'duplicado':!first?'sem-atendimento':first.closed||first.stage==='rejeitados'?'atendimento-encerrado':
        !first.experienceId?'sem-experiencia':first.present?'presente':(first.departedAt||first.departureRecordedAt)?'saida-registrada':'entrada-pendente'
      const nextAction={duplicado:'conferir-vinculos','sem-atendimento':'cadastrar-atendimento','atendimento-encerrado':'revisar-comercialmente',
        'sem-experiencia':'criar-experiencia',presente:'conferir-os','saida-registrada':'verificar-movimentacao','entrada-pendente':'confirmar-presenca-e-entrada'}[status]
      const authorizedWithoutOrder=matches.flatMap(item=>item.budgets
        .filter(b=>['authorized','executed'].includes(b.state??'')&&!b.workOrderNumber).map(b=>b.id))
      return {plate,status,nextAction,authorizedWithoutOrder,candidates:matches,otherCandidates:cases.filter(item=>!matches.some(m=>m.id===item.id))}
    }),
    presentOnlyInSystem:yard.filter(v=>v.present&&!physical.has(normalizedPlate(v.plate)))
      .map(v=>({plate:v.plate,experienceId:v.experienceId,atendimentoId:v.atendimentoId,movementRevision:v.revision})),
  }
}

export const yardBudgetEmission = 'orcamento.emitir'

export const yardBatchOperations = [
  'patio.atendimento.criar','orcamento.registrar_consentimento','experiencia.criar',
  'experiencia.registrar_entrada','experiencia.registrar_saida','experiencia.registrar_saida_patio','os.autorizar_tecnicamente',
] as const

const invalid = (message: string): never => {throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const conflict = (message: string): never => {throw new ServiceError(409,'AI_YARD_CONFLICT',message)}
const id = (value:unknown) => typeof value==='string'&&/^[a-zA-Z0-9_:-]{1,100}$/.test(value) ? value : invalid('Informe o identificador do registro.')
const plateOf = (value:unknown) => typeof value==='string'&&validPlateInput.test(value)&&plateFormat.test(normalizedPlate(value)) ? normalizedPlate(value) : invalid('Informe uma placa válida.')
function yardCases(db:DatabaseSync) {
  return db.prepare(`SELECT a.id,a.revision,a.funnel_stage AS stage,a.closed_at,
    coalesce(json_extract(v.data,'$.plate'),json_extract(r.data,'$.plate'),a.plate) AS plate
    FROM atendimentos a
    LEFT JOIN atendimento_references r ON r.atendimento_id=a.id AND r.kind='vehicle' AND r.position=0
    LEFT JOIN ${customerCatalog(db)} v ON v.id=r.record_id AND v.kind='vehicle'
    ORDER BY a.id`).all()
}

function activeCases(db:DatabaseSync,plate:string) {
  return yardCases(db).filter(row=>row.closed_at===null&&row.stage!=='rejeitados'&&normalizedPlate(String(row.plate))===plate)
}

export function reviewAiYardExit(db:DatabaseSync,args:Record<string,unknown>,now:number) {
  const experienceId=id(args.experienceId),plate=plateOf(args.plate)
  if (args.departureConfirmed!==true) return invalid('Confirme que o veículo saiu fisicamente.')
  parseYardExit(args,now)
  const yard=listWorkshopVehicles(db,now)
  const vehicle=yard.find(item=>item.experienceId===experienceId)
  if (!vehicle?.present || vehicle.revision!==args.revision || normalizedPlate(vehicle.plate)!==plate ||
      yard.some(item=>item.experienceId!==experienceId&&item.present&&normalizedPlate(item.plate)===plate))
    return conflict('Confira a presença, a placa e a revisão atual da Experiência.')
  return vehicle
}

export function executeAiYardWrite(db:DatabaseSync,production:ProductionRepository,operation:string,input:unknown,actor:string,now:()=>number,requestId:string) {
  const atendimentos=new AtendimentoRepository(db)
  if (operation==='atendimento.rejeitar_duplicado') {
    const args=inputObject(input,['id','revision','canonicalId','canonicalRevision','plate'])
    const plate=plateOf(args.plate)
    const duplicate=atendimentos.get(id(args.id),true)
    const canonical=atendimentos.get(id(args.canonicalId),true)
    if (duplicate.revision!==args.revision || canonical.revision!==args.canonicalRevision)
      throw new ServiceError(409,'VERSION_CONFLICT','Releia os dois Atendimentos antes de regularizar a duplicidade.')
    const active=activeCases(db,plate)
    if (duplicate.id===canonical.id || active.length!==2 ||
        !active.some(row=>row.id===duplicate.id) || !active.some(row=>row.id===canonical.id) ||
        (duplicate.purpose && duplicate.purpose!=='commercial') ||
        (canonical.purpose && canonical.purpose!=='commercial'))
      return conflict('A regularização exige dois Atendimentos comerciais ativos para a placa confirmada.')
    for (const kind of ['vehicle','person'] as const) {
      const left=duplicate.references?.[kind]??[],right=canonical.references?.[kind]??[]
      const same=left.length===right.length && left.every(ref=>ref.id && right.some(other=>other.id===ref.id))
      if (!same) return conflict('Os vínculos cadastrais divergem ou exigem conferência humana.')
    }
    if (db.prepare(`SELECT 1 FROM budget_versions WHERE atendimento_id=?
      UNION ALL SELECT 1 FROM budget_emission_attempts WHERE atendimento_id=? AND state='rendering'
      UNION ALL SELECT 1 FROM production_experiences WHERE atendimento_id=?
      UNION ALL SELECT 1 FROM work_orders WHERE atendimento_id=?`).get(duplicate.id,duplicate.id,duplicate.id,duplicate.id))
      return conflict('O Atendimento duplicado tem documento, emissão em andamento ou vínculo operacional e exige tratamento humano.')
    const data=atendimentos.rejectDuplicate(duplicate,canonical,new Date(now()).toISOString())
    return {id:duplicate.id,data,change:{kind:'administrative_duplicate',canonicalId:canonical.id,
      canonicalRevision:canonical.revision,before:{stage:duplicate.stage,closedAt:null,revision:duplicate.revision},
      after:{stage:data.stage,closedAt:data.closedAt,revision:data.revision,explicitRefusal:data.explicitRefusal}}}
  }
  if (operation==='patio.atendimento.criar') {
    const args=inputObject(input,['plate','name','vehicle','brand','model','fabricationYear','modelYear','reason','references'])
    const plate=plateOf(args.plate)
    if (activeCases(db,plate).length || listWorkshopVehicles(db,now()).some(v=>v.present&&normalizedPlate(v.plate)===plate))
      return conflict('Já existe um registro ativo para esta placa. Confira os vínculos antes de criar outro.')
    const record=atendimentos.create({...args,plate,purpose:'commercial'},true,true)
    if (normalizedPlate(record.plate)!==plate) return conflict('A placa cadastrada diverge da placa confirmada no plano.')
    return {id:record.id,data:record,change:{revision:record.revision,plate}}
  }
  if (operation==='experiencia.registrar_saida_patio') {
    const args=inputObject(input,['experienceId','revision','plate','departureConfirmed','departedOn','reason','note'])
    const vehicle=reviewAiYardExit(db,args,now())
    const {experienceId,revision}=vehicle
    const data=handleWorkshop({db,now,method:'POST',path:'/movement',query:new URLSearchParams(),participate:true,
      actor:'IA:'+actor,body:{experienceId,revision,requestId,action:'yard-exit',
        departedOn:args.departedOn,reason:args.reason,note:args.note}}) as typeof vehicle
    return {id:experienceId,data,change:{before:{present:true,revision},after:{present:false,revision:data.revision},
      departedOn:data.departedAt,recordedAt:data.yardExitRecordedAt,reason:args.reason??null,note:args.note??null}}
  }
  if (operation==='experiencia.registrar_saida') {
    const args=inputObject(input,['experienceId','revision','plate','departureEvidence','originalDepartureAt','departureMode'])
    const experienceId=id(args.experienceId),plate=plateOf(args.plate)
    const evidence=args.departureEvidence
    const mode=args.departureMode??'executed'
    if(mode!=='executed'&&mode!=='without-work')return invalid('Informe o tipo de saída: executed ou without-work.')
    if(typeof evidence!=='string'||evidence.trim().length<5||evidence.length>1000)
      return invalid('Informe a evidência da saída física confirmada para conferência do supervisor.')
    const clock=now(),recordedAt=new Date(clock).toISOString()
    const original=args.originalDepartureAt??null
    if(original!==null&&(typeof original!=='string'||!Number.isFinite(Date.parse(original))||
       new Date(original).toISOString()!==original||original>recordedAt))
      return invalid('Informe a data original conhecida em ISO 8601, ou deixe em branco quando desconhecida.')
    const yard=listWorkshopVehicles(db,clock),v=yard.find(item=>item.experienceId===experienceId)
    if(!v||normalizedPlate(v.plate)!==plate||v.requiresClassification||
       activeCases(db,plate).some(row=>row.id!==v.atendimentoId)||
       yard.some(item=>item.experienceId!==experienceId&&item.present&&normalizedPlate(item.plate)===plate))
      return conflict('O veículo tem vínculo conflitante ou classificação pendente.')
    if(!v.present||v.blocked||(mode==='without-work'?!v.returnWithoutWorkEligible:v.phase!=='finished'||v.deliveryRequiresReview))
      return conflict('Confira as condições da saída física.')
    // The legacy supervised operation has no recipient. Only record physical absence.
    const data=handleWorkshop({db,now:()=>clock,method:'POST',path:'/movement',query:new URLSearchParams(),participate:true,actor:'IA:'+actor,
      body:{experienceId,requestId,revision:args.revision,action:'yard-exit',departedOn:original?workshopDay(Date.parse(original)):null,note:evidence}})
    return {id:experienceId,data,change:{experienceId,before:{present:v.present,revision:v.revision,phase:v.phase},
      after:{present:false,phase:v.phase,departedAt:original},departureEvidence:evidence,departureMode:mode,originalDepartureAt:original,recordedAt}}
  }
  if (operation==='experiencia.registrar_entrada') {
    const args=inputObject(input,['experienceId','revision','plate','presenceConfirmed','originalArrivalAt','presenceConfirmedAt','note','entryPurpose'])
    const experienceId=id(args.experienceId),plate=plateOf(args.plate)
    if (args.presenceConfirmed!==true) return invalid('Confirme a presença física atual no plano.')
    const recordedAt=new Date(now()).toISOString()
    function timestamp(raw:unknown, fallback:string|null) {
      if(raw===undefined || raw===null)return fallback
      if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw) ||
        !Number.isFinite(Date.parse(raw)) || Date.parse(raw)>now() || new Date(raw).toISOString()!==raw)
        return invalid('Informe data ISO 8601 conhecida e anterior à regularização.')
      return raw
    }
    const originalArrivalAt=timestamp(args.originalArrivalAt,null)
    const presenceConfirmedAt=timestamp(args.presenceConfirmedAt,recordedAt)!
    if(originalArrivalAt&&originalArrivalAt>presenceConfirmedAt) return invalid('A chegada original não pode ser posterior à confirmação da presença.')
    const yard=listWorkshopVehicles(db,now())
    const v=yard.find(item=>item.experienceId===experienceId)
    if (!v || normalizedPlate(v.plate)!==plate || v.requiresClassification || activeCases(db,plate).some(row=>row.id!==v.atendimentoId) ||
        yard.some(item=>item.experienceId!==experienceId&&item.present&&normalizedPlate(item.plate)===plate))
      return conflict('O veículo tem vínculo conflitante ou classificação pendente.')
    const at=atendimentos.get(v.atendimentoId)
    if (v.yardExitRecordedAt && args.entryPurpose!==undefined && args.entryPurpose!==v.entryPurpose)
      return conflict('A nova entrada mantém a finalidade já registrada na Experiência.')
    if (!v.yardExitRecordedAt && (at.closedAt || at.stage==='rejeitados')) return conflict('O Atendimento está encerrado.')
    const data=handleWorkshop({db,now,method:'POST',path:'/movement',query:new URLSearchParams(),participate:true,
      actor:'IA:'+actor,body:{experienceId,requestId,revision:args.revision,action:v.yardExitRecordedAt?'reentry':'entry',operator:'IA:'+actor,note:args.note,...(!v.yardExitRecordedAt?{entryPurpose:args.entryPurpose}:{})}})
    return {id:experienceId,data,change:{experienceId,presenceConfirmedAt,originalArrivalAt,recordedAt,entryPurpose:args.entryPurpose??v.entryPurpose}}
  }
  if (operation==='experiencia.criar') {
    const args=inputObject(input,['atendimentoId','expectedAtendimentoRevision','budgetIds','parties','scheduledEntry','deliveryDate','entryPurpose'])
    const at=id(args.atendimentoId),record=atendimentos.get(at,true)
    const plate=plateOf(record.plate)
    if (record.closedAt || record.stage==='rejeitados' || activeCases(db,plate).some(row=>row.id!==at) ||
        listWorkshopVehicles(db,now()).some(v=>v.present&&normalizedPlate(v.plate)===plate))
      return conflict('O Atendimento está encerrado ou a placa possui vínculo conflitante.')
    const prior=production.get(at,true)
    if (prior.experience || prior.atendimentoRevision!==args.expectedAtendimentoRevision)
      return conflict('Confira a revisão e reutilize a Experiência existente.')
    if (args.budgetIds!==undefined&&(!Array.isArray(args.budgetIds) || args.budgetIds.some(b=>!prior.budgets.some(item=>item.id===b&&['consented','authorized','executed'].includes(item.state??'')))))
      return conflict('Registre o consentimento específico antes de agendar a Experiência.')
    const {atendimentoId:_,...schedule}=args
    const data=production.schedule(at,{...schedule,deliveryDate:schedule.deliveryDate===undefined?null:schedule.deliveryDate,expectedExperienceRevision:null},true)
    return {id:data.experience!.id,data,change:{atendimentoId:at,revision:data.experience!.revision,entryPurpose:data.experience!.entryPurpose}}
  }
  const args=inputObject(input,operation==='orcamento.registrar_consentimento'
    ? ['atendimentoId','budgetVersionId','expectedAtendimentoRevision','expectedTotal','commercialConfirmed','approvalSource']
    : ['atendimentoId','budgetVersionId','expectedAtendimentoRevision','expectedTotal','operator','reason','technicalConfirmed'])
  const at=id(args.atendimentoId),version=id(args.budgetVersionId)
  const record=atendimentos.get(at),current=production.get(at,true)
  const budget=current.budgets.find(item=>item.id===version)
  if (record.closedAt||record.stage==='rejeitados'||record.revision!==args.expectedAtendimentoRevision||!budget||budget.total!==args.expectedTotal)
    return conflict('Confira o Atendimento aberto, a revisão, a versão e o valor do orçamento.')
  if (operation==='orcamento.registrar_consentimento') {
    if (args.commercialConfirmed!==true||typeof args.approvalSource!=='string'||!args.approvalSource.trim()||args.approvalSource.length>200)
      return invalid('Registre a origem do aceite comercial específico da versão.')
    const data=production.confirmCommercialConsent(at,version,{confirmed:true},true)
    return {id:version,data,change:{atendimentoId:at,before:budget.state,after:'consented',approvalSource:args.approvalSource}}
  }
  if (args.technicalConfirmed!==true) return invalid('A emissão exige autorização técnica explícita do supervisor.')
  const data=production.authorize(at,version,{confirmed:true,operator:args.operator,...(args.reason===undefined?{}:{reason:args.reason})},true)
  return {id:data.id,data,change:{atendimentoId:at,budgetVersionId:version,operator:args.operator,orderNumber:data.number}}
}

export function prepareAiBudgetEmission(production:ProductionRepository,input:unknown,exists:boolean) {
  const args=inputObject(input,['atendimentoId','scenarioId','negotiation','previewToken','expectedAtendimentoRevision'])
  const at=id(args.atendimentoId)
  const now=production.get(at,true)
  if (!exists && (!Number.isSafeInteger(args.expectedAtendimentoRevision) || now.atendimentoRevision!==args.expectedAtendimentoRevision))
    return conflict('Confira a revisão atual do Atendimento antes de emitir o orçamento.')
  return {at,input:{scenarioId:args.scenarioId,negotiation:args.negotiation,previewToken:args.previewToken}}
}
