import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'

/** The offline runner has already archived and verified the complete V48 preimage. */
export type V49ProductionPreservation={
  exactCommercial:ReadonlySet<string>
  approved:ReadonlySet<string>
  deferred:ReadonlySet<string>
}

function holdHandles(db:DatabaseSync, seed:ReadonlySet<string>) {
  const identities=new ConversationIdentities(db)
  const scope=new Set(seed)
  const provider=db.prepare("SELECT id FROM chat_provider_conversations WHERE instance='funix_comercial' AND remote_jid=?")
  const technical=db.prepare("SELECT id FROM v20_conversations WHERE instance='funix_comercial' AND remote_jid=?")
  const jid=db.prepare("SELECT remote_jid FROM v20_conversations WHERE id=? AND instance='funix_comercial'")
  for(const handle of seed){
    const remote=identities.providerJid(handle)??jid.get(handle)?.remote_jid
    if(typeof remote!=='string')continue
    for(const member of identities.identityJids(remote)??[remote]){
      for(const entry of [provider.get(member),technical.get(member)])if(typeof entry?.id==='string')scope.add(entry.id)
    }
  }
  const hold=db.prepare(`INSERT INTO chat_local_context_holds(conversation_id,reason)
    SELECT id,'autonomous_contact_conflict' FROM v20_conversations WHERE id=?
    ON CONFLICT(conversation_id) DO UPDATE SET reason=excluded.reason
    WHERE chat_local_context_holds.reason IN
      ('legacy_cutover_context_review','confirmed_local_context_conflict','ambiguous_atendimento_candidates')`)
  for(const handle of scope)hold.run(handle)
  return scope.size
}

export function isolateDeferredReferences(db:DatabaseSync,ids:ReadonlySet<string>) {
  const technical=db.prepare(`SELECT conversation_id FROM v20_associations WHERE atendimento_id=? AND unlinked_at IS NULL
    UNION SELECT c.conversation_id FROM atendimento_reference_links r JOIN contacts c ON c.id=r.contact_id
      WHERE r.atendimento_id=? AND c.conversation_id IS NOT NULL`)
  const eraseProjection=db.prepare(`UPDATE atendimento_reference_links SET data=json_remove(data,'$.text')
    WHERE atendimento_id=? AND kind='contact' AND json_type(data,'$.text') IS NOT NULL`)
  const handles=new Set<string>()
  for(const id of ids){
    for(const row of technical.all(id,id))handles.add(String(row.conversation_id))
    eraseProjection.run(id)
  }
  return holdHandles(db,handles)
}

export function isolateArchivedContactTexts(db:DatabaseSync) {
  const residual=db.prepare("SELECT id,conversation_id FROM contacts WHERE json_type(data,'$.text') IS NOT NULL").all()
  holdHandles(db,new Set(residual.flatMap(row=>typeof row.conversation_id==='string'?[row.conversation_id]:[])))
  return db.prepare("UPDATE contacts SET data=json_remove(data,'$.text') WHERE json_type(data,'$.text') IS NOT NULL").run().changes
}
