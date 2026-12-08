import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'

/** Replace the observed number with its exact provider identity, retaining the receipt. */
export function reconcileShortNumberReceipts(db:DatabaseSync) {
  const identities=new ConversationIdentities(db)
  const conflicts=new Set<string>()
  const receipts=db.prepare(`SELECT s.conversation_id,s.atendimento_id,n.number,s.observed_phone,s.registered_phone,p.remote_jid,p.instance,c.phone_normalized
    FROM chat_confirmed_short_numbers s JOIN chat_provider_conversations p ON p.id=s.conversation_id
    JOIN contacts c ON c.id=s.contact_id LEFT JOIN atendimento_numbers n ON n.atendimento_id=s.atendimento_id`).all()
  const reconciled=receipts.flatMap(row=>{
    const members=row.instance==='funix_comercial'?identities.identityJids(String(row.remote_jid)):null
    const observed=String(row.observed_phone)
    const jid=observed.slice(1)+'@s.whatsapp.net'
    if(!/^\+[1-9]\d{7,14}$/.test(observed)||row.phone_normalized!==row.registered_phone||!members?.includes(jid)){
      conflicts.add(String(row.number??row.atendimento_id))
      return []
    }
    return [{conversationId:String(row.conversation_id),instance:String(row.instance),jid}]
  })
  if(conflicts.size)throw Error('Recibos de números curtos sem evidência técnica inequívoca: '+conflicts.size+' | Confirmar identidade técnica dos Atendimentos: '+[...conflicts].join(', '))

  const immutable=db.prepare("SELECT sql FROM sqlite_schema WHERE name='chat_short_number_receipt_update'").get()?.sql
  if(typeof immutable!=='string')throw Error('Guarda de imutabilidade de recibo ausente.')
  db.exec(`
    ALTER TABLE chat_confirmed_short_numbers ADD COLUMN observed_provider_conversation_id
      TEXT REFERENCES chat_provider_conversations(id);
    DROP TRIGGER chat_short_number_receipt_update;
  `)
  const lookup=db.prepare('SELECT id FROM chat_provider_conversations WHERE instance=? AND remote_jid=?')
  const insert=db.prepare('INSERT INTO chat_provider_conversations(id,instance,remote_jid) VALUES(?,?,?)')
  const fix=db.prepare('UPDATE chat_confirmed_short_numbers SET observed_provider_conversation_id=? WHERE conversation_id=?')
  for(const {conversationId,instance,jid} of reconciled){
    const existing=lookup.get(instance,jid)?.id
    const id=existing??randomUUID()
    if(!existing)insert.run(id,instance,jid)
    fix.run(id,conversationId)
  }
  db.exec(immutable)
  return reconciled.length
}
