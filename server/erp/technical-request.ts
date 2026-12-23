import {recordTechnicalTask} from './tasks.ts'
import {randomUUID} from 'node:crypto'
import {ServiceError} from '../errors.ts'
import type {DatabaseSync} from 'node:sqlite'

/** A durable linked To-do is the commercial handback; no WhatsApp or external
 * automation is needed. Called in the same transaction as the decision. */
export function requestCommercialReview(db:DatabaseSync,at:string,reason:string,now:string,operator:string,budgetNumber?:string,requestId?:string) {
  const row=db.prepare(`SELECT json_extract(e.vehicle_json,'$.plate') plate,a.plate fallback,s.owner
    FROM production_experiences e JOIN atendimentos a ON a.id=e.atendimento_id
    LEFT JOIN erp_sales_context s ON s.atendimento_id=a.id WHERE e.atendimento_id=?`).get(at)
  const plate=String(row?.plate||row?.fallback||'sem placa')
  const title='Veículo '+plate+' solicitou uma atualização'
  const description=(budgetNumber?'Orçamento '+budgetNumber+' · ':'')+(operator?'Supervisor: '+operator+'\n':'')+reason
  const id=requestId??randomUUID()
  const existing=db.prepare('SELECT atendimento_id,title,description FROM erp_tasks WHERE id=?').get(id)
  if(existing){
    if(existing.atendimento_id!==at||existing.title!==title||existing.description!==description)
      throw new ServiceError(409,'TASK_REQUEST_CONFLICT','A solicitação já foi registrada. Confira as tarefas.')
    return {id,title}
  }
  db.prepare(`INSERT INTO erp_tasks(id,revision,title,owner,sector,work,added_value,investment,reach,impact,confidence,effort,status,priority,position,due_date,description,created_at,updated_at,atendimento_id)
    VALUES(?,1,?,?,'Vendas','','','','','','','','not-started','Alta',NULL,'',?,?,?,?)`).run(id,title,String(row?.owner??''),description,now,now,at)
  recordTechnicalTask(db,id,operator,now)
  return {id,title}
}

export function requirePhysicalEntry(db:DatabaseSync,at:string) {
  return !!db.prepare(`SELECT 1 FROM production_experiences e JOIN erp_workshop_events w ON w.sequence=(SELECT MAX(sequence) FROM erp_workshop_events WHERE experience_id=e.id)
    WHERE e.atendimento_id=? AND w.entered_at IS NOT NULL AND w.departed_at IS NULL`).get(at)
}
