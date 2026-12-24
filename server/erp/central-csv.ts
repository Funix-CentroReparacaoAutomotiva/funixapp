import type {DatabaseSync} from 'node:sqlite'
import {datasets} from '../../shared/central-csv.ts'
import {ServiceError} from '../errors.ts'
import {lifecycle} from './lifecycle.ts'

const lines=(kind:'service'|'component')=>`SELECT e.id experience_id,b.id budget_version_id,
  json_extract(l.value,'$.id') line_id,json_extract(l.value,'$.pieceId') piece_id,
  json_extract(l.value,'$.name') item,json_extract(l.value,'$.quantity') quantity,
  json_extract(l.value,'$.included') included,json_extract(l.value,'$.total') estimated_total
  FROM budget_versions b LEFT JOIN production_experiences e ON e.atendimento_id=b.atendimento_id,
  json_each(b.snapshot,'$.calculation.lines') l WHERE json_extract(l.value,'$.kind')='${kind}' ORDER BY b.id,l.key`
const queries:Record<keyof typeof datasets,string>={
  experiencias:`SELECT e.id experience_id,e.atendimento_id,o.previous_experience_id,e.created_at,
    e.scheduled_entry expected_entry,a.delivery_date expected_delivery,
    (SELECT entered_at FROM erp_workshop_events WHERE experience_id=e.id AND action='entry' ORDER BY sequence LIMIT 1) entered_at,
    COALESCE(d.delivered_at,(SELECT departed_at FROM erp_workshop_events WHERE experience_id=e.id AND phase='departed' ORDER BY sequence LIMIT 1)) delivered_at,
    d.recorded_at delivery_recorded_at,x.recorded_at cancelled_at,c.mode,c.amount fixed_amount_cents,
    f.total_cents delivery_total_cents,NULL management_status
    FROM production_experiences e JOIN atendimentos a ON a.id=e.atendimento_id
    LEFT JOIN erp_experience_origin o ON o.atendimento_id=e.atendimento_id
    LEFT JOIN erp_experience_cancellations x ON x.experience_id=e.id LEFT JOIN erp_deliveries d ON d.experience_id=e.id
    LEFT JOIN current_commercial c ON c.experience_id=e.id LEFT JOIN financial_closures f ON f.experience_id=e.id ORDER BY e.id`,
  orcamentos:`SELECT b.id budget_version_id,b.atendimento_id,e.id experience_id,b.sequence,b.created_at,
    json_extract(b.snapshot,'$.replacement.originalBudgetId') previous_budget_id,
    json_extract(b.snapshot,'$.replacement.rootBudgetId') root_budget_id,
    json_extract(b.snapshot,'$.calculation.total') estimated_total,
    json_extract(b.snapshot,'$.calculation.discount') discount,
    COALESCE(json_extract(w.scope_json,'$.orderIdentity.id'),w.id) order_id,w.id order_document_id,
    CASE WHEN w.id IS NOT NULL THEN COALESCE(json_extract(w.scope_json,'$.orderIdentity.revision'),1) END order_revision
    FROM budget_versions b LEFT JOIN production_experiences e ON e.atendimento_id=b.atendimento_id
    LEFT JOIN work_orders w ON w.budget_version_id=b.id ORDER BY b.atendimento_id,b.sequence`,
  decisoes:`SELECT id,atendimento_id,budget_version_id,previous_state,state,origin,occurred_at,
    CASE WHEN state='consented' THEN COALESCE(reason='Concordância interna FUNIX',0) END internal_consent
    FROM production_budget_transitions ORDER BY id`,
  servicos:lines('service'),componentes:lines('component'),
  estagios:`SELECT id,sequence,experience_id,action,phase,blocked paused,happened_at recorded_at,
    json_extract(request_json,'$[#-1].completedPhase') completed_phase,
    CASE WHEN action='entry' THEN entered_at WHEN phase='departed' THEN departed_at
    WHEN action IN ('observe','phase','block','unblock','awaiting-start') THEN happened_at END effective_at
    FROM erp_workshop_events WHERE action IN ('entry','reentry','departure','return-without-work','confirm-yard-delivery','yard-exit',
      'observe','phase','awaiting-start','block','unblock') ORDER BY sequence`,
  programacao:`SELECT w.id plan_id,w.experience_id,w.happened_at recorded_at,json_extract(p.value,'$.phase') phase,
    json_extract(p.value,'$.due') expected_date,json_extract(p.value,'$.time') expected_time,json_extract(p.value,'$.points') estimated_points
    FROM erp_workshop_events w,json_each(w.request_json,'$.plan.phases') p WHERE w.action='plan-snapshot' ORDER BY w.sequence,p.key`,
  aquisicoes:`SELECT sequence,experience_id,budget_version_id,line_id,CASE WHEN manual_tracking THEN 'track' ELSE action END action,
    COALESCE(workflow_status,status) status,status_updated_at,arrival_date expected_date,received_at,provider,supplier,actual_cost_cents,recorded_at
    FROM erp_component_events ORDER BY sequence`,
  custeio:'SELECT sequence,experience_id,budget_version_id,line_id,payer,recorded_at FROM erp_component_payer_events ORDER BY sequence',
  titulos:`SELECT id title_id,experience_id,kind,amount_cents,due_date,competence_date,expected_payment_method
    FROM financial_titles WHERE experience_id IS NOT NULL ORDER BY id`,
  recebimentos:`SELECT s.id settlement_id,t.experience_id,s.title_id,c.stage,s.date effective_date,c.recorded_at,
    s.amount_cents settled_cents,s.discount_cents,s.withheld_iss_cents,
    s.amount_cents-s.discount_cents-s.withheld_iss_cents net_customer_cents,s.payment_method,s.installments,s.reversed_at
    FROM financial_settlements s JOIN financial_titles t ON t.id=s.title_id
    LEFT JOIN financial_receipt_context c ON c.settlement_id=s.id
    WHERE t.experience_id IS NOT NULL AND t.kind='receivable' ORDER BY s.id`,
  repasses:`SELECT p.id,p.settlement_id,p.amount_cents gross_cents,p.net_cents,p.date effective_date,p.recorded_at,p.reversed_at
    FROM financial_card_payouts p ORDER BY p.id`
}
function cell(value:unknown){
  if(value==null)return ''
  const text=String(value)
  const guard=typeof value==='string'&&/^(?:\s*[=+@-]|[\t\r\n])/.test(text)?"'":''
  return '"'+guard+text.replaceAll('"','""')+'"'
}
export function centralCsv(db:DatabaseSync,name:string){
  if(!Object.hasOwn(queries,name))throw new ServiceError(404,'CSV_NOT_FOUND','Conjunto indisponível.')
  const statement=db.prepare(queries[name as keyof typeof datasets])
  const keys=statement.columns().map(c=>c.name)
  const rows=[keys.join(',')]
  for(const row of statement.iterate()){
    if(name==='experiencias')row.management_status=lifecycle(db,String(row.experience_id),String(row.atendimento_id)).status
    rows.push(keys.map(k=>cell(row[k])).join(','))
  }
  return '\ufeff'+rows.join('\r\n')+'\r\n'
}
