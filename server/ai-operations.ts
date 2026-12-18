import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {aiPilotCapabilities,observableWorkshopPhases} from './ai-contracts.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {handleWorkshop, listWorkshopVehicles} from './erp/workshop.ts'
import {handleExperiences} from './erp/experiences.ts'
import {AtendimentoRepository} from './atendimentos.ts'
import type {ProductionRepository} from './production.ts'
import type {ErpRequest} from './erp/contracts.ts'

export const operationalReadOps = [
  'experiencia.listar','experiencia.detalhar','diario.consultar','oficina.patio',
  'oficina.veiculo','oficina.historico','oficina.planejamento','oficina.planejamento.historico',
] as const
export const operationalWriteOps = [
  'diario.adicionar','experiencia.reagendar','oficina.impedir','oficina.qualidade.registrar',
  'oficina.solicitar_comercial','oficina.previsao.alterar','oficina.planejamento.programar',
] as const

const invalid = (message: string): never => {throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const missing = (): never => {throw new ServiceError(404,'NOT_FOUND','Experiência ou registro não encontrado.')}
const conflict = (): never => {throw new ServiceError(409,'VERSION_CONFLICT','Consulte a revisão atual antes de editar.')}
function text(value: unknown,max: number): string {
  if(typeof value !== 'string' || !value.trim() || value.length > max) return invalid('Informe texto válido de até '+max+' caracteres.')
  return value.trim()
}
function id(value: unknown): string {
  if(typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) return invalid('Identificador inválido.')
  return value
}
function integer(value: unknown,min: number,max: number): number {
  if(typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid('Número inteiro fora do intervalo permitido.')
  return value
}
function queryOf(raw: unknown, keys: string[]) {
  const args = inputObject(raw,keys), query = new URLSearchParams()
  for(const [key,value] of Object.entries(args)){
    if(value === undefined) continue
    query.set(key,String(key==='offset'?integer(value,0,1000000):key==='days'?integer(value,7,35):text(value,key==='sourceId'?500:150)))
  }
  return query
}
function getVehicle(db: DatabaseSync,experienceId: string,now:()=>number) {
  return listWorkshopVehicles(db,now()).find(vehicle=>vehicle.experienceId===experienceId) ?? missing()
}
function request(db: DatabaseSync,now:()=>number,method: ErpRequest['method'],path: string,query=new URLSearchParams(),body:unknown=undefined): ErpRequest {
  return {db,now,method,path,query,body,participate:method==='POST'}
}

export function executeOperationalRead(db: DatabaseSync,operation:string,raw:unknown,now:()=>number) {
  switch(operation){
    case 'experiencia.listar':
      return handleExperiences(request(db,now,'GET','/historico',queryOf(raw,['q','from','to','origin','status','offset'])))
    case 'experiencia.detalhar':
      return handleExperiences(request(db,now,'GET','/detalhe',new URLSearchParams({id:id(inputObject(raw,['id']).id)})))
    case 'diario.consultar': {
      const args=inputObject(raw,['atendimentoId','source','relatedId','offset'])
      const query=new URLSearchParams({atendimentoId:id(args.atendimentoId)})
      if(args.source!==undefined)query.set('source',text(args.source,30))
      if(args.relatedId!==undefined)query.set('relatedId',id(args.relatedId))
      const offset=args.offset===undefined?0:integer(args.offset,0,1000000)
      const data=handleExperiences(request(db,now,'GET','/diario',query)) as {
        items: {attachments: {name:string,type:string,data:string}[]; [key:string]:unknown}[];legacyNotes:unknown[]
      }
      // No base64 attachments in the operational context. Read only metadata.
      return {items:data.items.slice(offset,offset+50).map(({attachments,...entry})=>({...entry,attachments:attachments.map(({name,type})=>({name,type}))})),
        total:data.items.length,nextOffset:offset+50<data.items.length?offset+50:null,legacyNotes:data.legacyNotes}
    }
    case 'oficina.patio':
      inputObject(raw,Object.keys(aiPilotCapabilities[operation].arguments))
      return handleWorkshop(request(db,now,'GET','/yard'))
    case 'oficina.veiculo':
    case 'oficina.historico': {
      const experienceId=id(inputObject(raw,['experienceId']).experienceId)
      return handleWorkshop(request(db,now,'GET',operation==='oficina.veiculo'?'/vehicle':'/history',new URLSearchParams({experienceId})))
    }
    case 'oficina.planejamento':
      return handleWorkshop(request(db,now,'GET','/planning',queryOf(raw,['start','days'])))
    case 'oficina.planejamento.historico':
      return handleWorkshop(request(db,now,'GET','/planning/history',queryOf(raw,['sourceId'])))
    default:return invalid('Operação de leitura desconhecida.')
  }
}

export function executeOperationalWrite(db: DatabaseSync,production: ProductionRepository,operation:string,raw:unknown,actor:string,now:()=>number) {
  if(!db.isTransaction)throw new Error('A auditoria exige transação externa.')
  const operator='IA:'+actor
  if(operation==='diario.adicionar'){
    const args=inputObject(raw,['atendimentoId','source','relatedId','kind','body'])
    const at=id(args.atendimentoId),source=text(args.source,30)
    if(!['atendimento','commercial','diagnostico','orcamento','os','experiencia'].includes(source))invalid('Origem não autorizada.')
    const relatedId=id(args.relatedId)
    const data=handleExperiences(request(db,now,'POST','/diario',undefined,{
      atendimentoId:at,source,relatedId,kind:args.kind,body:args.body,author:actor,requestId:randomUUID(),
    })) as {record:{id:string}}
    return {id:data.record.id,data,change:{atendimentoId:at,source,relatedId,before:null,after:data.record}}
  }
  if(operation==='experiencia.reagendar'){
    const args=inputObject(raw,['atendimentoId','scheduledEntry','expectedAtendimentoRevision','expectedExperienceRevision'])
    const at=id(args.atendimentoId),current=production.get(at,true),before=current.experience
    if(!before)return missing()
    const vehicle=getVehicle(db,before.id,now)
    if(vehicle.present||vehicle.departedAt||vehicle.requiresClassification||vehicle.phase!=='scheduled')
      throw new ServiceError(409,'AI_EXPERIENCE_PROTECTED','Reagendamento exige experiência ainda não recebida e classificada.')
    if(new AtendimentoRepository(db).get(at).closedAt)throw new ServiceError(409,'AI_RECORD_CLOSED','Atendimento encerrado.')
    if(before.revision!==args.expectedExperienceRevision||current.atendimentoRevision!==args.expectedAtendimentoRevision)return conflict()
    const data=production.schedule(at,{budgetIds:[],scheduledEntry:args.scheduledEntry,deliveryDate:before.deliveryDate,
      expectedAtendimentoRevision:args.expectedAtendimentoRevision,expectedExperienceRevision:args.expectedExperienceRevision},true)
    return {id:before.id,data,change:{atendimentoId:at,before:before.scheduledEntry,after:data.experience!.scheduledEntry,
      beforeRevision:before.revision,afterRevision:data.experience!.revision}}
  }
  if(operation==='oficina.planejamento.programar'){
    const args=inputObject(raw,['sourceId','resourceId','start','end','priority','predecessor','revision'])
    const sourceId=text(args.sourceId,500)
    const before=db.prepare('SELECT * FROM erp_workshop_plan WHERE source_id=?').get(sourceId)??null
    if(before?.actual_start!=null||before?.actual_end!=null)
      throw new ServiceError(409,'AI_PLAN_STARTED','Etapa com execução real registrada exige tratamento humano.')
    const data=handleWorkshop(request(db,now,'POST','/planning/segment',undefined,{...args,sourceId}))
    const after=db.prepare('SELECT * FROM erp_workshop_plan WHERE source_id=?').get(sourceId)!
    const vehicle=getVehicle(db,String(after.experience_id),now)
    if(vehicle.departedAt||vehicle.yardExitRecordedAt||vehicle.commercialClosedAt||vehicle.requiresClassification)
      throw new ServiceError(409,'AI_EXPERIENCE_PROTECTED','Planejamento exige experiência aberta e classificada.')
    return {id:String(after.experience_id),data,change:{sourceId,before,after}}
  }
  const keys=operation==='oficina.saida_historica'?['experienceId','revision','executedAndDeliveredOn']:operation==='oficina.fase.registrar'?['experienceId','revision','phase','note']:
    operation==='oficina.previsao.alterar'?['experienceId','revision','deliveryDate','expectedDate']:
    operation==='oficina.solicitar_comercial'?['experienceId','revision','description']:['experienceId','revision','note']
  const args=inputObject(raw,keys)
  const xp=id(args.experienceId),before=getVehicle(db,xp,now)
  // Unknown/legacy status or departed vehicles must be classified by the responsible team.
  if(!before.present||before.departedAt||before.requiresClassification)
    throw new ServiceError(409,'AI_EXPERIENCE_PROTECTED','Operação exige presença já confirmada pela Oficina.')
  if(before.revision!==integer(args.revision,0,Number.MAX_SAFE_INTEGER))return conflict()
  let data:unknown
  switch(operation){
    case 'oficina.saida_historica': {
      if(typeof args.executedAndDeliveredOn!=='string')return invalid('Informe a saída confirmada.')
      data=handleWorkshop(request(db,now,'POST','/movement',undefined,{
        experienceId:xp,revision:before.revision,action:'departure',executedAndDeliveredOn:args.executedAndDeliveredOn,
        note:'Regularização de serviço executado e entregue.',operator,requestId:randomUUID()
      }))
      break
    }
    case 'oficina.fase.registrar': {
      const phase=observableWorkshopPhases.find(value=>value===args.phase)
      if(!phase)return invalid('Informe a fase operacional observada.')
      if(before.commercialClosedAt||before.phase==='finished')
        throw new ServiceError(409,'AI_RECORD_CLOSED','Experiência finalizada exige tratamento humano.')
      data=handleWorkshop(request(db,now,'POST','/movement',undefined,{
        experienceId:xp,revision:before.revision,action:'observe',phase,
        note:args.note===undefined?undefined:text(args.note,1000),operator,requestId:randomUUID(),
      }))
      break
    }
    case 'oficina.impedir':
    case 'oficina.qualidade.registrar':
      if(before.commercialClosedAt)throw new ServiceError(409,'AI_RECORD_CLOSED','Experiência encerrada.')
      data=handleWorkshop(request(db,now,'POST','/movement',undefined,{
        experienceId:xp,revision:before.revision,action:operation==='oficina.impedir'?'block':'quality',
        note:text(args.note,1000),operator,requestId:randomUUID(),
      }))
      break
    case 'oficina.solicitar_comercial':
      data=handleWorkshop(request(db,now,'POST','/request-commercial',undefined,{
        experienceId:xp,description:text(args.description,3000),operator,requestId:randomUUID(),
      }))
      break
    case 'oficina.previsao.alterar':
      if(args.expectedDate!==before.deliveryDate)return conflict()
      data=handleWorkshop(request(db,now,'POST','/delivery-date',undefined,{
        experienceId:xp,deliveryDate:args.deliveryDate,expectedDate:args.expectedDate,
      }))
      break
    default:return invalid('Operação de Oficina desconhecida.')
  }
  const after=getVehicle(db,xp,now)
  // Audit only operational fields, not customer identity.
  const status=(v:typeof before)=>({revision:v.revision,phase:v.phase,blocked:v.blocked,deliveryDate:v.deliveryDate,enteredAt:v.enteredAt,departedAt:v.departedAt})
  return {id:xp,data,change:{atendimentoId:before.atendimentoId,before:status(before),after:status(after),
    ...(operation==='oficina.solicitar_comercial'?{task:data,description:args.description}:operation==='oficina.previsao.alterar'?{}:{note:args.note})}}
}
