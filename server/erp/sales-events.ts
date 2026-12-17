import type { DatabaseSync } from 'node:sqlite'

export function recordConfirmedSalesContact(db: DatabaseSync, atendimentoId: string, messageId: string, occurredAt: string) {
  // Older fixtures and revisions can load chat independently of the ERP migration.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_sales_contacts' AND type='table'").get()) return
  db.prepare(`INSERT INTO erp_sales_contacts(atendimento_id,message_id,occurred_at)
    VALUES(?,?,?) ON CONFLICT(atendimento_id,message_id) DO NOTHING`).run(atendimentoId, messageId, occurredAt)
}

// A receipt can be associated with a cadence step only by explicit confirmation.
// Unrelated chat messages and manual stage changes never count as a step.
export const cadenceSteps=['em-negociacao','morno','frio','ultimo-contato'] as const

export function recordSalesReply(db:DatabaseSync,id:string,occurredAt:string){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_sales_followup'").get())return
  db.prepare(`INSERT INTO erp_sales_followup(atendimento_id,reply_at) VALUES(?,?)
    ON CONFLICT(atendimento_id) DO UPDATE SET reply_at=excluded.reply_at
    WHERE coalesce(reply_at,'')<excluded.reply_at`).run(id,occurredAt)
  db.prepare(`UPDATE erp_sales_context SET next_contact_at=NULL,revision=revision+1
    WHERE atendimento_id=? AND next_contact_at IS NOT NULL AND ? >=
    (SELECT scheduled_at FROM erp_sales_followup WHERE atendimento_id=?)`).run(id,occurredAt,id)
}

export function followup(db:DatabaseSync,id:string){
  const state=db.prepare('SELECT * FROM erp_sales_followup WHERE atendimento_id=?').get(id)
  const sent=db.prepare(`SELECT c.cadence_step,c.occurred_at,s.minutes FROM erp_sales_contacts c
    JOIN erp_sales_stages s ON s.id=c.cadence_step WHERE c.atendimento_id=? ORDER BY c.occurred_at`).all(id)
  const last=sent.at(-1)
  const step=cadenceSteps[sent.length]??null
  const due=last?new Date(Date.parse(String(last.occurred_at))+Number(last.minutes)*60000).toISOString():null
  const paused=Boolean(state?.opt_out||state?.reply_at&&(!last||String(state.reply_at)>=String(last.occurred_at)))
  return {step,due,paused,optOut:!!state?.opt_out,automatic:false}
}
