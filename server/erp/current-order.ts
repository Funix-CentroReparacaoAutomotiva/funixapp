import type { DatabaseSync } from 'node:sqlite'
import type { WorkOrderScope } from '../../shared/work-order.ts'

/** Commercial consent/financial scope remains per OR. The workshop uses only a
 * document that covers exactly the still-authorized ORs. Historical documents
 * are never rewritten, and a cancelled supplement cannot silently revive one. */
export function authorizedOrderSources(db: DatabaseSync, experienceId: string) {
  return db.prepare(`SELECT w.id,COALESCE(json_extract(w.scope_json,'$.orderIdentity.serial'),w.serial) serial,w.budget_version_id,w.atendimento_id,w.authorized_at,
    COALESCE((SELECT scope_json FROM work_order_revisions r WHERE r.work_order_id=w.id ORDER BY revision DESC LIMIT 1),w.scope_json) AS scope_json,b.snapshot
    FROM work_orders w JOIN budget_versions b ON b.id=w.budget_version_id
    WHERE w.experience_id=? AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=w.budget_version_id)
    ORDER BY w.serial`).all(experienceId).map(row=>({
      id:String(row.id),serial:Number(row.serial),budgetId:String(row.budget_version_id),atendimentoId:String(row.atendimento_id),
      authorizedAt:String(row.authorized_at),scope:JSON.parse(String(row.scope_json)) as WorkOrderScope,snapshot:String(row.snapshot),
    }))
}

export function currentOrder(db:DatabaseSync,experienceId:string) {
  const sources=authorizedOrderSources(db,experienceId)
  const last=sources.at(-1)
  if(!last)return {order:null,sources,requiresConsolidation:false}
  const included=new Set(last.scope.sourceBudgetIds??[last.budgetId])
  const latest=db.prepare('SELECT id FROM work_orders WHERE experience_id=? ORDER BY serial DESC LIMIT 1').get(experienceId)
  const valid=latest?.id===last.id&&included.size===sources.length&&sources.every(source=>included.has(source.budgetId))
  return {order:valid?last:null,sources,requiresConsolidation:!valid}
}
