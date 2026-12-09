import type { DatabaseSync } from 'node:sqlite'
import { assertContactPhoneV49Lineage } from './contact-phone-v49.ts'

/** Read-only checks for the future V52 migration. The caller must own the
 * migration transaction; failures never select a new owner or repair records.
 * Report aggregate counts only, not personal information or identifiers. */
export function inspectContactOwnerV52Preflight(db: DatabaseSync) {
  if (!db.isTransaction) throw Error('V52: a pré-validação exige uma transação.')
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  if (versions.length !== 51 || versions.some((row, i) => row.version !== i + 1))
    throw Error('V52: histórico V51 incompatível.')
  assertContactPhoneV49Lineage(db)
  const count = (sql: string) => Number(db.prepare(sql).get()?.n)
  return {
    integrityOk: db.prepare('PRAGMA integrity_check').all().every(row => row.integrity_check === 'ok'),
    foreignKeyViolations: db.prepare('PRAGMA foreign_key_check').all().length,
    ownerDivergences: count(`SELECT count(*) AS n FROM contacts
      WHERE entity_id IS NOT owner_entity_id`),
    invalidOwners: count(`SELECT count(*) AS n FROM contacts c
      WHERE c.owner_entity_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM entity_registry e WHERE e.id=c.owner_entity_id)`),
    invalidLegacyOwners: count(`SELECT count(*) AS n FROM contacts c
      WHERE c.entity_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM customer_records e WHERE e.id=c.entity_id AND e.kind='entity')`),
    invalidPrincipalEntities: count(`SELECT count(*) AS n FROM atendimentos a
      WHERE a.primary_entity_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM atendimento_entities e
          WHERE e.atendimento_id=a.id AND e.entity_id=a.primary_entity_id)`),
    invalidContactChoices: count(`SELECT count(*) AS n FROM atendimento_contact_choices x
      WHERE NOT EXISTS (SELECT 1 FROM eligible_atendimento_contacts c
        WHERE c.atendimento_id=x.atendimento_id AND c.owner_entity_id=x.entity_id
          AND c.contact_id=x.contact_id)`),
    invalidActiveContexts: count(`SELECT count(*) AS n FROM contact_period_contexts x
      WHERE NOT EXISTS (
        SELECT 1 FROM atendimento_conversation_links l
        JOIN contact_conversations p ON p.id=l.contact_conversation_id
        JOIN contacts c ON c.id=p.contact_id
        JOIN atendimentos a ON a.id=l.atendimento_id
        WHERE l.id=x.link_id AND p.id=x.contact_conversation_id AND l.association_id IS NULL
          AND l.unlinked_at IS NULL AND c.ownership_ended_at IS NULL AND a.closed_at IS NULL
          AND a.revision=x.atendimento_revision
          AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)
          AND EXISTS(SELECT 1 FROM atendimento_reference_links r
            WHERE r.atendimento_id=a.id AND r.kind='contact' AND r.contact_id=c.id)
          AND EXISTS(SELECT 1 FROM atendimento_reference_links r
            WHERE r.atendimento_id=a.id AND r.kind='person' AND r.entity_id=c.owner_entity_id))`),
  }
}

export function assertContactOwnerV52Preflight(db: DatabaseSync) {
  const report = inspectContactOwnerV52Preflight(db)
  if (!report.integrityOk || report.foreignKeyViolations || report.ownerDivergences ||
      report.invalidOwners || report.invalidLegacyOwners || report.invalidPrincipalEntities ||
      report.invalidContactChoices || report.invalidActiveContexts)
    throw Error('V52: inconsistência cadastral; nenhuma titularidade será corrigida automaticamente. ' +
      JSON.stringify(report))
  return report
}
