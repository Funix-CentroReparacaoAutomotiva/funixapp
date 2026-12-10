import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'

// Receivables are linked to the Experience, not individually to an OR.
// Until reconciliation rules exist, do not infer how much belongs to each OR.
// A reversed direct receipt has neither an open balance nor an effective settlement;
// ordinary receivable titles remain obligations even after reversing a settlement.
function assertNoReceivableExposure(db:DatabaseSync,at:string) {
  const exposure=db.prepare(`
    SELECT 1 FROM financial_titles t
    JOIN production_experiences e ON e.id=t.experience_id
    WHERE e.atendimento_id=? AND t.kind='receivable'
      AND (
        NOT EXISTS (SELECT 1 FROM financial_settlements s WHERE s.title_id=t.id AND s.id=t.id)
        OR EXISTS (SELECT 1 FROM financial_settlements s WHERE s.title_id=t.id AND s.reversed_at IS NULL)
      )
    LIMIT 1`).get(at)
  if(exposure)throw new ServiceError(409,'BUDGET_FINANCIAL_RECONCILIATION_REQUIRED',
    'A Experiência possui recebimentos, ajustes ou títulos a receber. O cancelamento ou a substituição está bloqueado até a conciliação financeira. Procure o Financeiro.')
}

// Called inside the same write transaction as cancellation, before the cancellation
// trigger can reduce the authorized total. Preserve idempotent existing cancellations.
export function assertBudgetCancellationFinanciallySafe(db:DatabaseSync,at:string,version:string) {
  // Historical migration fixtures before V26 did not have receivables.
  if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=26').get())return
  const state=db.prepare(`SELECT state FROM production_budget_transitions
    WHERE atendimento_id=? AND budget_version_id=? ORDER BY id DESC LIMIT 1`).get(at,version)?.state
  if(state==='authorized'||state==='executed')assertNoReceivableExposure(db,at)
}

// Also protect already prepared or historically cancelled replacement chains.
// Existing lifecycle checks still apply; do not mutate or reallocate financial records.
export function assertReplacementFinanciallySafe(db:DatabaseSync,at:string) {
  assertNoReceivableExposure(db,at)
}
