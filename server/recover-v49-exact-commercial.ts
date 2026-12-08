import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {bindV49ProvisionalOwner} from './bind-v49-provisional-owner.ts'
import {normalizeKnownContactPhone} from './phone.ts'
import {normalizeWithLinkedPhone} from './exact-linked-phone.ts'

/** The audited cases have one exact PN on their own active association. Reconfirm on the copy. */
export function recoverV49ExactCommercial(db:DatabaseSync, approved?:ReadonlySet<string>) {
  const identities=new ConversationIdentities(db)
  const cases=db.prepare(`SELECT a.id,a.phone,a.phone_normalized FROM atendimentos a
    JOIN atendimento_numbers n ON n.atendimento_id=a.id WHERE ${approved?"1=1":"n.number IN (116,139,141,159)"}`).all()
  let recovered=0
  for(const at of cases){
    if(approved&&!approved.has(String(at.id)))continue
    const links=db.prepare(`SELECT v.remote_jid FROM v20_associations l
      JOIN v20_conversations v ON v.id=l.conversation_id
      WHERE l.atendimento_id=? AND l.unlinked_at IS NULL AND v.instance='funix_comercial'`).all(at.id!)
    if(links.length!==1)continue
    const members=identities.identityJids(String(links[0]!.remote_jid))
    const pn=members?.find(jid=>jid.endsWith('@s.whatsapp.net'))
    if(!members||!pn)continue
    const phone='+'+pn.split('@')[0]
    if(normalizeKnownContactPhone(phone)!==phone)continue
    const refs=db.prepare(`SELECT kind,position,contact_id,entity_id,unresolved_id,json_extract(data,'$.text') AS text
      FROM atendimento_reference_links WHERE atendimento_id=? AND kind IN ('person','contact','payer')`).all(at.id!)
    const people=refs.filter(r=>r.kind==='person')
    const contacts=refs.filter(r=>r.kind==='contact')
    if(people.length>1||contacts.length>1||refs.some(r=>r.unresolved_id||r.contact_id||r.kind==='payer'))continue
    const values=[at.phone,at.phone_normalized,...contacts.map(r=>r.text)].map(v=>String(v??'').trim()).filter(Boolean)
    if(!values.length||values.some(v=>normalizeWithLinkedPhone(v,phone)!==phone))continue
    const scope=members.map(()=>'?').join(',')
    const rivals=db.prepare(`SELECT 1 FROM contacts c LEFT JOIN chat_provider_conversations p ON p.id=c.conversation_id
      WHERE c.phone_normalized=? OR c.historical_phone_normalized=?
      OR funix_known_contact_phone(json_extract(c.data,'$.text'))=?
      OR funix_known_contact_phone(json_extract(c.data,'$.historicalText'))=?
      OR (p.instance='funix_comercial' AND p.remote_jid IN (${scope}))
      UNION ALL SELECT 1 FROM v20_associations l JOIN v20_conversations v ON v.id=l.conversation_id
      WHERE v.instance='funix_comercial' AND v.remote_jid IN (${scope}) AND l.atendimento_id<>? AND l.unlinked_at IS NULL
      UNION ALL SELECT 1 FROM atendimentos WHERE id<>? AND
      (funix_known_contact_phone(phone)=? OR funix_known_contact_phone(phone_normalized)=?)
      UNION ALL SELECT 1 FROM atendimento_reference_links WHERE atendimento_id<>? AND kind='contact'
      AND funix_known_contact_phone(json_extract(data,'$.text'))=? LIMIT 1`)
      .get(phone,phone,phone,phone,...members,...members,at.id!,at.id!,phone,phone,at.id!,phone)
    if(rivals)continue
    const provider=db.prepare("SELECT id FROM chat_provider_conversations WHERE instance='funix_comercial' AND remote_jid=?")
      .get(links[0]!.remote_jid!)
    if(!provider)continue
    const owner=people[0]?.entity_id??bindV49ProvisionalOwner(db,String(at.id))
    const id=randomUUID()
    // Existing associations are preserved. A new cadastral link grants no permission to send.
    db.prepare(`INSERT OR IGNORE INTO chat_local_context_holds(conversation_id,reason)
      SELECT id,'autonomous_contact_conflict' FROM chat_provider_conversations
      WHERE instance='funix_comercial' AND remote_jid IN (${scope})`).run(...members)
    db.prepare("INSERT INTO contacts(id,data,entity_id,owner_entity_id,phone_normalized,conversation_id) VALUES(?,'{}',?,?,?,?)")
      .run(id,owner,owner,phone,provider.id!)
    db.prepare(`INSERT INTO atendimento_reference_links(atendimento_id,kind,position,contact_id,data)
      VALUES(?,'contact',?,?,'{}') ON CONFLICT(atendimento_id,kind,position)
      DO UPDATE SET contact_id=excluded.contact_id,data=json_remove(atendimento_reference_links.data,'$.id','$.text')`)
      .run(at.id!,Number(contacts[0]?.position??0),id)
    recovered++
  }
  return recovered
}
