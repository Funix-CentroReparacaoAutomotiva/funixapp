import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'

export function migrateDeliveryFinance(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS financial_closures(
      experience_id TEXT PRIMARY KEY REFERENCES production_experiences(id),
      delivered_at TEXT NOT NULL, actor TEXT NOT NULL, total_cents INTEGER,
      sources_json TEXT NOT NULL CHECK(json_valid(sources_json))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS financial_receipt_context(
      settlement_id TEXT PRIMARY KEY REFERENCES financial_settlements(id),
      stage TEXT NOT NULL CHECK(stage IN ('advance','receipt','invoice')),
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS financial_card_payouts(
      id TEXT PRIMARY KEY, settlement_id TEXT NOT NULL REFERENCES financial_settlements(id),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0), net_cents INTEGER NOT NULL CHECK(net_cents BETWEEN 0 AND amount_cents),
      date TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL, reversed_at TEXT, reversed_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS financial_payout_source ON financial_card_payouts(settlement_id);
    CREATE TABLE IF NOT EXISTS financial_due_changes(
      id TEXT PRIMARY KEY,title_id TEXT NOT NULL REFERENCES financial_titles(id),
      previous_date TEXT NOT NULL,due_date TEXT NOT NULL,actor TEXT NOT NULL,recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS financial_no_charge(
      id TEXT PRIMARY KEY,experience_id TEXT NOT NULL UNIQUE REFERENCES production_experiences(id),
      reason TEXT NOT NULL,actor TEXT NOT NULL,recorded_at TEXT NOT NULL
    ) STRICT;
  `)
}

function cents(value:unknown) {
  const match=/^(\d+)(?:\.(\d+))?$/.exec(String(value))
  if(!match)return null
  const fraction=(match[2]??'').padEnd(3,'0')
  return Number(BigInt(match[1]!)*100n+BigInt(fraction.slice(0,2))+(Number(fraction[2])>=5?1n:0n))
}

// Read only the commercial sources. This projection also runs inside the
// management lifecycle, so it must never call back into production.overview.
export function financialScope(db:DatabaseSync,at:string) {
  const row=db.prepare(`SELECT e.id,json_extract(e.payer_json,'$.text') payer,c.mode,c.amount,c.revision,
    n.reason, f.delivered_at, EXISTS(SELECT 1 FROM erp_workshop_events w WHERE w.experience_id=e.id AND w.phase='departed') legacy_delivery
    FROM production_experiences e LEFT JOIN current_commercial c ON c.experience_id=e.id
    LEFT JOIN financial_closures f ON f.experience_id=e.id
    LEFT JOIN financial_no_charge n ON n.experience_id=e.id WHERE e.atendimento_id=?`).get(at)
  if(!row)throw new ServiceError(404,'FINANCE_EXPERIENCE_NOT_FOUND','Experiência não encontrada.')
  const fixed=row.mode==='fixed-price'
  const sources=db.prepare(`SELECT b.id,b.label,json_extract(b.snapshot,'$.calculation.total') value,
    json_extract(b.snapshot,'$.offer.payment') payment,
    EXISTS(SELECT 1 FROM production_budget_transitions t WHERE t.budget_version_id=b.id AND t.state='consented'
      AND t.reason='Concordância interna FUNIX') internal
    FROM budget_versions b WHERE b.atendimento_id=? AND json_extract(b.snapshot,'$.fixedPriceRevision') IS NULL
    AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=b.id)
    AND (SELECT state FROM production_budget_transitions WHERE budget_version_id=b.id ORDER BY id DESC LIMIT 1)
      IN ('authorized','executed') ORDER BY b.sequence`).all(at).map(b=>{
      const p=b.payment?JSON.parse(String(b.payment)):null
      return {id:String(b.id),label:String(b.label),internal:!!b.internal,amountCents:cents(b.value),
        ...(p?{installments:Number(p.installments),depositCents:cents(p.deposit)}:{})}
    })
  const known=fixed?row.amount!==null:sources.length?sources.every(s=>s.internal||s.amountCents!==null):!!row.reason
  const totalCents=fixed?Number(row.amount):sources.reduce((n,s)=>n+(s.internal?0:s.amountCents??0),0)
  return {id:String(row.id),payer:String(row.payer??'').trim(),fixed,revision:row.revision,
    delivered:!!row.delivered_at||!!row.legacy_delivery,known,totalCents,sources,
    noChargeReason:!fixed&&!sources.length&&row.reason?String(row.reason):undefined}
}
