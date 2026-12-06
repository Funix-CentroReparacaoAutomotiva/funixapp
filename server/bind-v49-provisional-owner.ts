import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'

/** Call only after verifying the phone, contact and active commercial context. */
export function bindV49ProvisionalOwner(db:DatabaseSync,atendimentoId:string) {
  const people=db.prepare(`SELECT position,entity_id,unresolved_id,json_extract(data,'$.text') AS name
    FROM atendimento_reference_links WHERE atendimento_id=? AND kind='person'`).all(atendimentoId)
  if(people.length>1||people.some(p=>p.entity_id||p.unresolved_id))
    throw Error('A ficha já tem evidência de titularidade que precisa ser preservada.')
  const row=db.prepare('SELECT name FROM atendimentos WHERE id=?').get(atendimentoId)
  if(!row)throw Error('Ficha ausente na reconciliação.')
  const name=String(people[0]?.name??row.name??'').trim()
  const id=randomUUID()
  db.prepare('INSERT INTO entity_registry(id,data) VALUES(?,?)')
    .run(id,JSON.stringify({text:name,channelProvisional:1}))
  db.prepare(`INSERT INTO atendimento_reference_links(atendimento_id,kind,position,entity_id,data)
    VALUES(?,'person',?,?,?) ON CONFLICT(atendimento_id,kind,position) DO UPDATE SET entity_id=excluded.entity_id`)
    .run(atendimentoId,Number(people[0]?.position??0),id,JSON.stringify({text:name}))
  return id
}
