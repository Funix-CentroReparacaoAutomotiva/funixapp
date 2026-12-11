import type {DatabaseSync} from 'node:sqlite'
import {currentOrder} from './current-order.ts'

/** A return without execution is not an alternative authorization path.
 * Historical orders, technical authorizations and productive movements require
 * separate reconciliation; none may be silently erased or reclassified. */
export function canReturnWithoutWork(db:DatabaseSync,experienceId:string,atendimentoId:string) {
  return !!db.prepare(`SELECT 1
    WHERE EXISTS(SELECT 1 FROM production_budget_transitions WHERE atendimento_id=? AND state='consented')
    AND NOT EXISTS(SELECT 1 FROM work_orders WHERE atendimento_id=?)
    AND NOT EXISTS(SELECT 1 FROM production_budget_transitions WHERE atendimento_id=? AND state IN ('authorized','executed'))
    AND NOT EXISTS(SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action IN ('phase','observe')
      AND phase NOT IN ('scheduled','entry-inspection'))
    AND NOT EXISTS(SELECT 1 FROM budget_versions b
      WHERE b.atendimento_id=? AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=b.id)
      AND (SELECT t.state FROM production_budget_transitions t WHERE t.budget_version_id=b.id ORDER BY t.id DESC LIMIT 1)
        IN ('consented','authorized','executed'))`).get(atendimentoId,atendimentoId,atendimentoId,experienceId,atendimentoId)
}
export function canDeliverExecutedWork(db:DatabaseSync,experienceId:string) {
  return !!currentOrder(db,experienceId).order
}
