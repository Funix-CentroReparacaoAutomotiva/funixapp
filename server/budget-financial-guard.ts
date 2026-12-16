import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'

// Finance is tracked by Experience, not allocated to individual budgets.
// A normal receivable title is either open or has financial settlements.
// A direct receipt is closed by design; only its unreversed settlements count.
// Reversed direct receipts retain their history but no longer block a cancellation.
// Authorization history survives the cancellation trigger, including legacy cancellations.
// Call within the same BEGIN IMMEDIATE transaction as the business transition.
export function assertBudgetFinanciallyClear(db:DatabaseSync,at:string,versionId:string) {
  // Finance linked to Experience was introduced in V26. Historical migration
  // fixtures may operate on V23–V25; no financial commitment can exist there.
  // Never catch missing-table errors on V26+: incomplete current schema must fail closed.
  const version=db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version
  if(typeof version==='number' && version>=1 && version<26 &&
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN ('financial_titles','financial_settlements') LIMIT 1").get())return
  const active=db.prepare(`
    SELECT 1 FROM production_experiences e
    JOIN financial_titles f ON f.experience_id=e.id AND f.kind='receivable'
    WHERE e.atendimento_id=?
      AND EXISTS (SELECT 1 FROM production_budget_transitions t
        WHERE t.atendimento_id=e.atendimento_id AND t.budget_version_id=?
          AND t.state IN ('authorized','executed'))
      AND (
        NOT EXISTS (SELECT 1 FROM financial_settlements s WHERE s.title_id=f.id AND s.id=f.id)
        OR EXISTS (SELECT 1 FROM financial_settlements s WHERE s.title_id=f.id AND s.reversed_at IS NULL)
      )
    LIMIT 1`).get(at,versionId)
  const billed=db.prepare(`SELECT 1 FROM financial_invoices i JOIN production_experiences e ON i.experience_id=e.id
    WHERE e.atendimento_id=? AND EXISTS(SELECT 1 FROM production_budget_transitions t WHERE t.budget_version_id=? AND t.state IN ('authorized','executed'))`).get(at,versionId)
  if(active||billed)throw new ServiceError(409,'BUDGET_FINANCIAL_RECONCILIATION_REQUIRED',
    'Este orçamento possui recebimentos, ajustes ou títulos financeiros vinculados à Experiência. Regularize as pendências financeiras antes de cancelar ou substituir o orçamento.')
}
