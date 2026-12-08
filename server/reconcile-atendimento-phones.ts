import {normalizeWithLinkedPhone} from './exact-linked-phone.ts'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {normalizeKnownContactPhone} from './phone.ts'

import {isLegacyPhonePlaceholder as placeholder,planProvisionalAtendimentoOwners} from './plan-provisional-atendimento-owners.ts'

/** Only explicit ownership and exact number equality authorize a legacy binding. */
export function reconcileAtendimentoPhones(db:DatabaseSync,auditedDiscard:ReadonlyMap<string,string>=new Map(), productionDeferred?:ReadonlySet<string>) {
  const discard=db.prepare("UPDATE atendimentos SET phone='' WHERE id=? AND phone=? AND coalesce(trim(phone_normalized),'')=''")
  for(const [id,value] of auditedDiscard)
    if(discard.run(id,value).changes!==1)throw Error('Um escalar autorizado diverge da cópia auditada.')
  const refs=db.prepare(`SELECT r.position,r.contact_id,r.data,c.phone_normalized,c.owner_entity_id,c.conversation_id,c.ownership_ended_at
    FROM atendimento_reference_links r LEFT JOIN contacts c ON c.id=r.contact_id
    WHERE r.atendimento_id=? AND r.kind='contact' ORDER BY r.position`)
  const owners=db.prepare(`SELECT DISTINCT entity_id FROM atendimento_reference_links
    WHERE atendimento_id=? AND kind='person' AND entity_id IS NOT NULL`)
  const byPhone=db.prepare(`SELECT id,owner_entity_id,ownership_ended_at FROM contacts
    WHERE phone_normalized=? ORDER BY id`)
  const existingChannel=db.prepare(`SELECT 1 FROM contacts c
    JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE p.remote_jid=? OR EXISTS(SELECT 1 FROM chat_provider_alias_evidence a
      WHERE a.instance=p.instance AND a.pn=? AND a.lid=p.remote_jid) LIMIT 1`)
  const existingText=db.prepare(`SELECT 1 FROM contacts c
    WHERE c.phone_normalized IS NULL AND c.id IS NOT ?
      AND funix_known_contact_phone(json_extract(c.data,'$.text'))=? LIMIT 1`)
  const collides=(phone:string,contactId:string|null=null)=>{
    const jid=phone.slice(1)+'@s.whatsapp.net'
    return !!(existingChannel.get(jid,jid)||existingText.get(contactId,phone))
  }
  const insert=db.prepare(`INSERT INTO contacts(id,data,entity_id,owner_entity_id,phone_normalized)
    VALUES(?,'{}',?,?,?)`)
  const bind=db.prepare(`UPDATE atendimento_reference_links
    SET contact_id=?,unresolved_id=NULL,data=json_remove(data,'$.text','$.id')
    WHERE atendimento_id=? AND kind='contact' AND position=?`)
  const append=db.prepare(`INSERT INTO atendimento_reference_links(atendimento_id,kind,position,contact_id,data)
    VALUES(?,'contact',?,?,'{}')`)
  const conflicts=new Map<string,number>()
  const blocked=new Map<string,Set<string>>()
  const conflict=(atendimento:string,category:string,reason:string)=>{
    conflicts.set(category,(conflicts.get(category)??0)+1)
    if(!blocked.has(atendimento))blocked.set(atendimento,new Set())
    blocked.get(atendimento)!.add(reason)
  }
  const atendimentos=db.prepare('SELECT a.id,a.phone,a.phone_normalized,n.number FROM atendimentos a LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id ORDER BY a.id').all()
  const evidence=new Map<string,Set<string|null>>()
  const fill=db.prepare('UPDATE contacts SET phone_normalized=?,revision=revision+1 WHERE id=?')
  for(const at of atendimentos){
    if(productionDeferred?.has(String(at.id)))continue
    const rows=refs.all(at.id!)
    const typed=rows.filter(r=>r.contact_id)
    const ownerRows=owners.all(at.id!)
    for(const row of typed){
      if(row.phone_normalized||row.conversation_id||row.ownership_ended_at)continue
      const id=String(row.contact_id)
      const values=evidence.get(id)??new Set<string|null>()
      evidence.set(id,values)
      if(ownerRows.length!==1||ownerRows[0]!.entity_id!==row.owner_entity_id||!row.owner_entity_id)values.add(null)
      const raw=[String(JSON.parse(String(row.data)).text??'')]
      if(typed.length===1)raw.push(String(at.phone??''),String(at.phone_normalized??''))
      for(const value of raw)if(value.trim()&&!placeholder(value.trim()))values.add(normalizeKnownContactPhone(value))
    }
  }
  const possible=[...evidence].filter(([,values])=>values.size===1&&!values.has(null))
  for(const [id,values] of possible){
    const [phone]=values
    if(phone&&possible.filter(([,other])=>other.has(phone)).length===1&&!byPhone.get(phone)&&!collides(phone,id))
      fill.run(phone,id)
  }
  const {plans,review,pending}=planProvisionalAtendimentoOwners(db,!productionDeferred)
  const createEntity=db.prepare('INSERT INTO entity_registry(id,data) VALUES(?,?)')
  const bindOwner=db.prepare(`INSERT INTO atendimento_reference_links(atendimento_id,kind,position,entity_id,data)
    VALUES(?,'person',?,?,?)
    ON CONFLICT(atendimento_id,kind,position) DO UPDATE SET entity_id=excluded.entity_id`)
  const sharedOwners=new Map<string,string>()
  let provisionalOwners=0
  let removedPlaceholders=0
  for(const at of atendimentos){
    if(productionDeferred?.has(String(at.id)))continue
    const rows=refs.all(at.id!)
    const ownerRows=owners.all(at.id!)
    let owner=ownerRows.length===1?ownerRows[0]!.entity_id:null
    const identifier=at.number==null?String(at.id):String(at.number)
    const plan=plans.get(String(at.id))
    if(plan){
      const shared=plan.shareOwner?sharedOwners.get(plan.shareOwner):undefined
      owner=shared??randomUUID()
      if(!shared){
        createEntity.run(owner,JSON.stringify({text:plan.name,channelProvisional:1}))
        if(plan.shareOwner)sharedOwners.set(plan.shareOwner,owner)
        provisionalOwners++
      }
      bindOwner.run(at.id!,plan.position,owner,JSON.stringify({text:plan.name}))
    }
    const typed=rows.filter(row=>row.contact_id)
    const sole=typed.length===1?typed[0]:undefined
    const independentlyLinked=sole&&owner&&sole.owner_entity_id===owner&&!sole.ownership_ended_at
      ?String(sole.phone_normalized??'')||null:null
    const represented=new Set<string>()
    const resolve=(phone:string) => {
      if(!owner)return null
      const matches=byPhone.all(phone)
      if(matches.length)return matches.length===1&&matches[0]!.owner_entity_id===owner&&matches[0]!.ownership_ended_at===null
        ?String(matches[0]!.id):null
      if(collides(phone))return null
      const id=randomUUID()
      insert.run(id,owner,owner,phone)
      return id
    }
    for(const row of rows){
      let raw=String(JSON.parse(String(row.data)).text??'').trim()
      if(raw&&placeholder(raw)){removedPlaceholders++;raw=''}
      const bound=row.contact_id&&owner&&row.owner_entity_id===owner&&!row.ownership_ended_at
        ?String(row.phone_normalized??'')||null:null
      const phone=raw?normalizeWithLinkedPhone(raw,row.contact_id?bound:independentlyLinked):null
      if(row.contact_id){
        if(raw&&phone!==row.phone_normalized)conflict(identifier,'referência tipada divergente','confirmar o telefone do Contato tipado ou corrigir o vínculo da referência')
        else bind.run(row.contact_id,at.id!,row.position!)
        if(typeof row.phone_normalized==='string')represented.add(row.phone_normalized)
        continue
      }
      if(!raw){
        db.prepare(`UPDATE atendimento_reference_links SET data=json_remove(data,'$.text','$.id')
          WHERE atendimento_id=? AND kind='contact' AND position=?`).run(at.id!,row.position!)
        continue
      }
      const contact=phone?resolve(phone):null
      if(contact&&phone){bind.run(contact,at.id!,row.position!);represented.add(phone)}
      else conflict(identifier,'referência textual sem vínculo seguro','atribuir a referência textual a um Contato comprovado')
    }
    let raw=String(at.phone??'').trim()
    let key=String(at.phone_normalized??'').trim()
    if(raw&&placeholder(raw)){removedPlaceholders++;raw=''}
    if(key&&placeholder(key)){removedPlaceholders++;key=''}
    const rawPhone=raw?normalizeWithLinkedPhone(raw,independentlyLinked):null
    const keyPhone=key?normalizeWithLinkedPhone(key,independentlyLinked):null
    if(raw&&!rawPhone||key&&!keyPhone||rawPhone&&keyPhone&&rawPhone!==keyPhone){
      conflict(identifier,'campos legados inválidos ou divergentes','confirmar o telefone correto ou autorizar o descarte de dado comprovadamente inútil')
      continue
    }
    const phone=rawPhone??keyPhone
    if(!phone||represented.has(phone))continue
    // A scalar with an existing typed Contact is not authority to add another.
    const contact=rows.some(row=>row.contact_id)?null:resolve(phone)
    if(contact)append.run(at.id!,Number(rows.at(-1)?.position??-1)+1,contact)
    else conflict(identifier,'telefone de Atendimento sem vínculo seguro',pending.get(String(at.id))??'confirmar a titularidade do telefone da ficha')
  }
  if(conflicts.size)throw Error('Reconciliação de telefones pendente: '+[...conflicts].map(([reason,count])=>reason+'='+count).join(', ')
    +(Object.keys(review).length?' | Fichas sem vínculo seguro: '+JSON.stringify(review):'')+' | Decisões: '+JSON.stringify([...blocked].map(([atendimento,motivos])=>({atendimento,motivos:[...motivos]}))))
  return {removedPlaceholders,provisionalOwners,...(auditedDiscard.size?{removedAuditedScalars:auditedDiscard.size}:{}),criterion:'Marcadores explícitos de ausência de telefone ou somente pontuação.'}
}
