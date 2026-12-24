import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from '../errors.ts'
import {consolidateDeliveryFinance,financePending} from '../finance.ts'
import {inputObject,transaction} from '../scenarios.ts'
import {appendExperienceDiary} from './experiences.ts'
import type {ErpRequest} from './contracts.ts'

function conflict(message:string):never{throw new ServiceError(409,'EXPERIENCE_CONFLICT',message)}
function required(value:unknown,max=120){
  if(typeof value!=='string'||!value.trim()||value.trim().length>max)
    throw new ServiceError(422,'INVALID_DELIVERY','Confira os dados do registro.')
  return value.trim()
}
export function lifecycle(db:DatabaseSync,id:string,at:string){
  const cancelled=db.prepare('SELECT 1 FROM erp_experience_cancellations WHERE experience_id=?').get(id)
  const delivery=db.prepare(`SELECT delivered_at AS deliveredAt,recorded_at AS recordedAt,operator,recipient_entity_id AS recipientId,
    divergence,json_extract(r.data,'$.text') recipient FROM erp_deliveries d JOIN entity_registry r ON r.id=d.recipient_entity_id WHERE experience_id=?`).get(id)
  const event=db.prepare('SELECT phase,entered_at FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence DESC LIMIT 1').get(id)
  const delivered=!!delivery||event?.phase==='departed'
  const retry=!!db.prepare('SELECT 1 FROM erp_delivery_pending WHERE experience_id=?').get(id)
  const links=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_task_links'").get()
  const administrative=!!db.prepare(`SELECT 1 FROM erp_tasks t WHERE t.status NOT IN ('done','approved')
    AND (t.atendimento_id=? ${links?'OR EXISTS(SELECT 1 FROM erp_task_links l WHERE l.task_id=t.id AND l.atendimento_id=?)':''})
    UNION ALL SELECT 1 FROM erp_experience_sac WHERE experience_id=? AND resolved_at IS NULL LIMIT 1`).get(at,...(links?[at]:[]),id)
  const financial=delivered&&(retry||financePending(db,at))
  const status=cancelled?'Cancelada':delivered&&!financial&&!administrative?'Encerrada':'Aberta'
  return {status,delivered,entered:!!event?.entered_at,financial,administrative,retry,
    delivery:delivery as import('../../shared/production.ts').Lifecycle['delivery']}
}

function closeFinance(db:DatabaseSync,id:string,at:string,time:string,actor:string){
  db.exec('SAVEPOINT delivery_finance')
  try{
    consolidateDeliveryFinance(db,at,time,actor)
    db.prepare('DELETE FROM erp_delivery_pending WHERE experience_id=?').run(id)
    db.exec('RELEASE delivery_finance')
  }catch(error){
    if(!db.isTransaction)throw error
    db.exec('ROLLBACK TO delivery_finance; RELEASE delivery_finance')
    db.prepare('INSERT OR IGNORE INTO erp_delivery_pending VALUES(?,?,?)').run(id,time,error instanceof ServiceError?error.code:'FINANCE_REVIEW')
  }
}

export function handleLifecycle({db,body,method,path,now,actor}:ErpRequest){
  if(!actor||method!=='POST')throw new ServiceError(403,'AUTH_REQUIRED','Sessão necessária.')
  const data=inputObject(body,['experienceId','revision','requestId','operator','deliveredAt','recipientId','divergence'])
  const id=required(data.experienceId)
  return transaction(db,()=>{
    const exp=db.prepare('SELECT atendimento_id,revision FROM production_experiences WHERE id=?').get(id)
    if(!exp)conflict('Experiência não encontrada.')
    const at=String(exp.atendimento_id)
    const event=db.prepare('SELECT * FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence DESC LIMIT 1').get(id)
    const recordedAt=new Date(now()).toISOString()
    const prior=db.prepare('SELECT * FROM erp_deliveries WHERE experience_id=?').get(id)
    const cancelled=db.prepare('SELECT 1 FROM erp_experience_cancellations WHERE experience_id=?').get(id)
    if(path==='/cancel'){
      if(cancelled)return {ok:true}
      if(db.prepare('SELECT 1 FROM production_experiences WHERE id=? AND in_operation=1').get(id)||event?.entered_at||prior||exp.revision!==data.revision||db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='entry'").get(id))
        conflict('Confira a revisão. O cancelamento só é permitido antes da entrada.')
      db.prepare('INSERT INTO erp_experience_cancellations VALUES(?,?,?)').run(id,recordedAt,actor)
      appendExperienceDiary(db,{atendimentoId:at,source:'experiencia',sourceId:'cancel-'+id,originType:id,
        kind:'event',body:'Experiência cancelada antes da entrada.',author:actor,occurredAt:recordedAt})
      return {ok:true}
    }
    if(path==='/retry'&&prior){
      if(db.prepare('SELECT 1 FROM erp_delivery_pending WHERE experience_id=?').get(id))
        closeFinance(db,id,at,String(prior.delivered_at),actor)
      return {ok:true}
    }
    if(path!=='/delivery'||cancelled)conflict('Operação indisponível.')
    const operator=required(data.operator),recipient=required(data.recipientId),request=required(data.requestId,100)
    const divergence=data.divergence?required(data.divergence,1000):null
    const time=required(data.deliveredAt)
    if(!/^[a-z0-9-]{8,100}$/i.test(request)||!Number.isFinite(Date.parse(time))||new Date(time).toISOString()!==time||time>recordedAt)
      throw new ServiceError(422,'INVALID_DELIVERY','Informe a data e hora efetivas da entrega, até agora.')
    if(prior){
      if(prior.request_id===request&&prior.operator===operator&&prior.recipient_entity_id===recipient&&prior.delivered_at===time&&prior.divergence===divergence)return {ok:true}
      conflict('Entrega já registrada. Atualize a consulta.')
    }
    if(!event?.entered_at||event.phase==='departed'||event.sequence!==data.revision||time<String(event.entered_at))
      conflict('Confira a entrada, o horário da entrega e a revisão da Experiência.')
    if(!db.prepare("SELECT 1 FROM entity_registry WHERE id=? AND json_extract(data,'$.registryInactiveAt') IS NULL").get(recipient))
      conflict('Selecione a entidade ativa que retirou o veículo ou bem.')
    if(db.prepare('SELECT 1 FROM erp_workshop_events WHERE id=?').get(request))conflict('Identificador de registro já utilizado.')
    db.prepare('INSERT INTO erp_deliveries VALUES(?,?,?,?,?,?,?,?)').run(id,time,recordedAt,actor,recipient,request,operator,divergence)
    db.prepare(`INSERT INTO erp_workshop_events
      (id,experience_id,happened_at,action,note,operator,phase,blocked,entered_at,departed_at,commercial_closed_at,request_json)
      VALUES(?,?,?,'departure',?,?,'departed',0,?,?,NULL,?)`).run(request,id,recordedAt,
      'Entrega efetiva '+time+' · entidade '+recipient+(divergence?' · '+divergence:''),operator,event.entered_at,time,JSON.stringify(data))
    db.prepare('UPDATE production_experiences SET in_operation=0,revision=revision+1,updated_at=? WHERE id=?').run(recordedAt,id)
    db.prepare(`INSERT INTO production_budget_transitions(atendimento_id,budget_version_id,previous_state,state,origin,occurred_at,reason,operator_id)
      SELECT ?,w.budget_version_id,'authorized','executed','technical',?,'Finalização conjunta na entrega, sem ateste individual de execução.',?
      FROM work_orders w WHERE w.experience_id=? AND (SELECT state FROM production_budget_transitions
      WHERE budget_version_id=w.budget_version_id ORDER BY id DESC LIMIT 1)='authorized'`).run(at,recordedAt,operator,id)
    closeFinance(db,id,at,time,actor)
    return {ok:true}
  })
}
