import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {normalizeKnownContactPhone} from './phone.ts'

/** Complete only existing, consistently linked contacts with an exact incoming PN. */
export function recoverKnownContactPhones(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('A recuperação exige a transação da migração.')
  const candidates = db.prepare(`
    SELECT c.id,c.owner_entity_id,c.conversation_id,p.remote_jid,json_extract(c.data,'$.text') AS raw
      FROM contacts c JOIN chat_provider_conversations p ON p.id=c.conversation_id
      WHERE p.instance='funix_comercial' AND c.phone_normalized IS NULL
        AND c.owner_entity_id=c.entity_id AND c.ownership_ended_at IS NULL
        AND json_extract(c.data,'$.canonicalContactId') IS NULL
        AND json_extract(c.data,'$.retiredContact') IS NULL
        AND json_extract(c.data,'$.transferChannelReview') IS NULL
        AND json_extract(c.data,'$.civilRegularized') IS NULL
    ORDER BY c.id
  `).all()
  if(!candidates.length)return
  const identities = new ConversationIdentities(db)
  const hasIncoming = db.prepare(`SELECT 1 FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
    WHERE c.instance='funix_comercial' AND c.remote_jid=? AND m.from_me=0 LIMIT 1`)
  const sameNumber = db.prepare(`SELECT 1 FROM contacts WHERE id<>? AND
    (phone_normalized=? OR historical_phone_normalized=? OR
      funix_known_contact_phone(json_extract(data,'$.text'))=?
      OR funix_known_contact_phone(json_extract(data,'$.historicalText'))=?) LIMIT 1`)
  const linkedContact = db.prepare(`SELECT 1 FROM atendimento_reference_links r
    WHERE r.atendimento_id=? AND r.kind='contact' AND r.contact_id=?`)
  const linkedOwner = db.prepare(`SELECT 1 FROM atendimento_reference_links r
    WHERE r.atendimento_id=? AND r.kind='person' AND r.entity_id=?`)
  const fix = db.prepare(`UPDATE contacts
    SET phone_normalized=?,data=json_remove(data,'$.shortNumberReviewPending','$.text'),revision=revision+1
    WHERE id=?`)
  const guard = db.prepare(`SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='customer_active_channel_update'`).get()?.sql
  if(typeof guard!=='string')throw Error('Guarda de associação ativa ausente.')
  db.exec('DROP TRIGGER customer_active_channel_update')
  for(const candidate of candidates){
    const members = identities.identityJids(String(candidate.remote_jid))
    if(!members)continue
    const pn = members.find(member => member.endsWith('@s.whatsapp.net'))
    if(!pn)continue
    const phone = '+'+pn.split('@')[0]
    const raw=String(candidate.raw??'').trim()
    if(raw&&normalizeKnownContactPhone(raw)!==phone)continue
    if(normalizeKnownContactPhone(phone)!==phone || sameNumber.get(candidate.id!,phone,phone,phone,phone) ||
      !members.some(member => hasIncoming.get(member)))continue
    const scope = members.map(() => '?').join(',')
    const others = db.prepare(`SELECT 1 FROM contacts c
      JOIN chat_provider_conversations p ON p.id=c.conversation_id
      WHERE p.instance='funix_comercial' AND p.remote_jid IN (${scope}) AND c.id<>? LIMIT 1`).get(...members,candidate.id!)
    if(others)continue
    const held = db.prepare(`SELECT 1 FROM chat_local_context_holds h
      JOIN chat_provider_conversations p ON p.id=h.conversation_id
      WHERE p.instance='funix_comercial' AND p.remote_jid IN (${scope}) LIMIT 1`).get(...members)
    if(held)continue
    const previousReview = db.prepare(`SELECT 1 FROM chat_confirmed_short_numbers s
      JOIN chat_provider_conversations p ON p.id=s.conversation_id
      WHERE p.instance='funix_comercial' AND p.remote_jid IN (${scope}) LIMIT 1`).get(...members)
    if(previousReview)continue
    const links = db.prepare(`SELECT DISTINCT a.atendimento_id FROM v20_associations a
      JOIN v20_conversations v ON v.id=a.conversation_id
      WHERE v.instance='funix_comercial' AND v.remote_jid IN (${scope}) AND a.unlinked_at IS NULL`).all(...members)
    if(!links.length || links.some(({atendimento_id}) => !linkedContact.get(atendimento_id!,candidate.id!) ||
      !linkedOwner.get(atendimento_id!,candidate.owner_entity_id!)))continue
    const competing=db.prepare(`SELECT 1 FROM atendimentos a WHERE
      (funix_known_contact_phone(a.phone)=? OR funix_known_contact_phone(a.phone_normalized)=?
        OR EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id
          AND r.kind='contact' AND r.contact_id IS NULL AND funix_known_contact_phone(json_extract(r.data,'$.text'))=?))
      AND NOT EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id AND r.contact_id=?) LIMIT 1`)
      .get(phone,phone,phone,candidate.id!)
    if(!competing)fix.run(phone,candidate.id!)
  }
  db.exec(guard)
}
