import {identityView} from './r2-schema.ts'
import {hasPrincipalEntity} from './primary-entity-v51.ts'
import {formatPhoneDisplay} from '../shared/phone-display.ts'
import type {FunnelCard} from '../shared/sales.ts'
import type { DatabaseSync } from 'node:sqlite'
import { ServiceError } from './errors.ts'

export function supportsPrimaryContact(db:DatabaseSync) {
  return !!db.prepare('SELECT 1 FROM schema_migrations WHERE version=50').get()
}

// Keep an eligible selection. Otherwise select only a sole eligible contact.
function reconcile(where:string, preferred='primary_contact_id') {
  return `UPDATE atendimentos SET primary_contact_id=coalesce(
    (SELECT contact_id FROM eligible_atendimento_contacts
      WHERE atendimento_id=atendimentos.id AND contact_id=${preferred}),
    (SELECT CASE WHEN count(*)=1 THEN min(contact_id) END FROM eligible_atendimento_contacts
      WHERE atendimento_id=atendimentos.id))
    WHERE ${where}`
}

export function addPrimaryContact(db:DatabaseSync) {
  db.exec(`
    ALTER TABLE atendimentos ADD COLUMN primary_contact_id TEXT REFERENCES contacts(id);
    CREATE VIEW eligible_atendimento_contacts AS
      SELECT DISTINCT r.atendimento_id,c.id AS contact_id,c.owner_entity_id,c.phone_normalized
      FROM atendimento_reference_links r JOIN contacts c ON c.id=r.contact_id
      WHERE r.kind='contact' AND c.ownership_ended_at IS NULL
        AND json_extract(c.data,'$.retiredContact') IS NULL
        AND json_extract(c.data,'$.canonicalContactId') IS NULL
        AND funix_customer_phone(c.phone_normalized) IS NOT NULL
        AND EXISTS(SELECT 1 FROM atendimento_reference_links p
          WHERE p.atendimento_id=r.atendimento_id AND p.kind='person' AND p.entity_id=c.owner_entity_id
          AND (json_extract(r.data,'$.participantKey') IS NULL OR
            json_extract(r.data,'$.participantKey')=json_extract(p.data,'$.participantKey')));
    ${reconcile('true')};
    CREATE TRIGGER atendimento_primary_contact_guard BEFORE UPDATE OF primary_contact_id ON atendimentos
    WHEN NEW.primary_contact_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM eligible_atendimento_contacts WHERE atendimento_id=NEW.id AND contact_id=NEW.primary_contact_id)
    BEGIN SELECT raise(ABORT,'invalid primary contact'); END;
    CREATE TRIGGER atendimento_primary_contact_insert_guard BEFORE INSERT ON atendimentos
    WHEN NEW.primary_contact_id IS NOT NULL
    BEGIN SELECT raise(ABORT,'invalid primary contact'); END;
    CREATE TRIGGER atendimento_primary_contact_link_insert AFTER INSERT ON atendimento_reference_links
    WHEN NEW.kind IN ('person','contact')
    BEGIN ${reconcile('id=NEW.atendimento_id')}; END;
    CREATE TRIGGER atendimento_primary_contact_link_delete AFTER DELETE ON atendimento_reference_links
    WHEN OLD.kind IN ('person','contact')
    BEGIN ${reconcile('id=OLD.atendimento_id')}; END;
    CREATE TRIGGER atendimento_primary_contact_link_update AFTER UPDATE ON atendimento_reference_links
    WHEN OLD.kind IN ('person','contact') OR NEW.kind IN ('person','contact')
    BEGIN ${reconcile('id IN (OLD.atendimento_id,NEW.atendimento_id)')}; END;
    CREATE TRIGGER atendimento_primary_contact_catalog_update AFTER UPDATE OF phone_normalized,owner_entity_id,data ON contacts
    BEGIN ${reconcile('id IN (SELECT atendimento_id FROM atendimento_reference_links WHERE contact_id=NEW.id)')}; END;
  `)
}

export function finishPrimaryContactRewrite(db:DatabaseSync,atendimentoId:string,previous:string|null,selection?:string) {
  if(selection && !db.prepare('SELECT 1 FROM eligible_atendimento_contacts WHERE atendimento_id=? AND contact_id=?').get(atendimentoId,selection))
    throw new ServiceError(400,'INVALID_PRIMARY_CONTACT','Selecione um contato ativo, com telefone válido e titular vinculado ao Atendimento.')
  db.prepare(reconcile('id=?','?')).run(selection??previous,atendimentoId)
}


export function funnelIdentities(db:DatabaseSync,ids:string[]) {
  const identities=new Map<string,NonNullable<FunnelCard['identity']>>()
  if (!ids.length||!supportsPrimaryContact(db)) return identities
  if(hasPrincipalEntity(db)){
    const rows=db.prepare(`SELECT p.* FROM json_each(?) i
      JOIN ${identityView(db)} p ON p.id=i.value`).all(JSON.stringify(ids))
    for(const row of rows)identities.set(String(row.id),{
      entityId:row.entity_id as string|null,contactId:row.contact_id as string|null,
      name:String(row.name??''),phone:row.phone_normalized?formatPhoneDisplay(String(row.phone_normalized)):null,
      needsPrimaryEntity:!!row.needs_entity,needsPrimaryContact:false,
    })
    return identities
  }
  const query=db.prepare(`SELECT a.id, a.name, a.primary_contact_id,
    json_extract(e.data,'$.text') AS owner_name,c.phone_normalized,
    (SELECT count(*) FROM eligible_atendimento_contacts x WHERE x.atendimento_id=a.id) AS candidates,
    (SELECT coalesce(json_extract(e.data,'$.text'),json_extract(r.data,'$.text'))
      FROM atendimento_reference_links r LEFT JOIN entity_registry e ON e.id=r.entity_id
      WHERE r.atendimento_id=a.id AND r.kind='person'
        AND trim(coalesce(json_extract(e.data,'$.text'),json_extract(r.data,'$.text'),''))<>''
      ORDER BY r.position LIMIT 1) AS fallback_name
    FROM json_each(?) i JOIN atendimentos a ON a.id=i.value
    LEFT JOIN contacts c ON c.id=a.primary_contact_id
    LEFT JOIN entity_registry e ON e.id=c.owner_entity_id`)
  for (const row of query.all(JSON.stringify(ids))) identities.set(String(row.id),{
    name:String(row.primary_contact_id?(row.owner_name??''):(row.fallback_name??row.name)),
    phone:row.phone_normalized?formatPhoneDisplay(String(row.phone_normalized)):null,
    needsPrimaryContact:!row.primary_contact_id&&Number(row.candidates)>1,
  })
  return identities
}
