import type {DatabaseSync} from 'node:sqlite'
import type {FiscalHistoryOverview} from '../shared/production.ts'
import {hasFiscalHistorySchema} from './fiscal-history-schema.ts'

// Financial references are leads, not NFS-e identities or fiscal amounts.
// Even reversed receipts can refer to a valid note; retain the clue.
export function fiscalHistoryOverview(db:DatabaseSync,experienceId:string):FiscalHistoryOverview{
  const financialReferences=db.prepare(`
    SELECT trim(s.invoice_number) AS number, count(*) AS settlement_count,
      max(CASE WHEN s.reversed_at IS NOT NULL THEN 1 ELSE 0 END) AS reversed
    FROM financial_settlements s JOIN financial_titles t ON t.id=s.title_id
    WHERE t.experience_id=? AND t.kind='receivable'
      AND s.invoice_number IS NOT NULL AND trim(s.invoice_number)<>''
    GROUP BY trim(s.invoice_number) ORDER BY number
  `).all(experienceId).map(row=>({
    number:String(row.number),settlementCount:Number(row.settlement_count),hasReversedSettlement:row.reversed===1,
  }))
  const archiveProvisioned=hasFiscalHistorySchema(db)
  const candidates=archiveProvisioned?db.prepare(`
    SELECT environment,substr(official_key,-8) AS key_suffix,recorded_at
    FROM fiscal_document_candidates WHERE experience_id=?
    ORDER BY recorded_at DESC,environment,official_key
  `).all(experienceId).map(row=>({
    environment:row.environment as 1|2,keySuffix:String(row.key_suffix),recordedAt:String(row.recorded_at),status:'pending-verification' as const,
  })):[]
  return {status:'unreconciled',financialReferences,candidates,archiveProvisioned}
}
