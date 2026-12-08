import type {DatabaseSync} from 'node:sqlite'
import {normalizeKnownContactPhone} from './phone.ts'

export function isLegacyPhonePlaceholder(value:string) {
  return /^(?:[\s.()–—-]*|n\/?a|não informado|não cadastrado|sem telefone)$/iu.test(value)
}

const labelKey=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'')
  .toLocaleLowerCase('pt-BR').trim().replace(/\s+/g,' ')

/** Plan from V48 evidence without writing. A name never identifies an existing Entidade. */
export function planProvisionalAtendimentoOwners(db:DatabaseSync, useHmlDecisions=true) {
  const rows=db.prepare('SELECT a.id,a.name,a.phone,a.phone_normalized,n.number FROM atendimentos a LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id ORDER BY a.id').all()
  const references=db.prepare(`SELECT atendimento_id,kind,position,entity_id,contact_id,unresolved_id,
    json_extract(data,'$.text') AS text
    FROM atendimento_reference_links WHERE kind IN ('person','contact','payer')`).all()
  const claims=new Map<string,Set<string>>()
  const evidence=rows.map(row=>{
    const id=String(row.id), name=String(row.name??'').trim()
    const refs=references.filter(r=>r.atendimento_id===row.id)
    const people=refs.filter(r=>r.kind==='person')
    const phones=[row.phone,row.phone_normalized,...refs.filter(r=>r.kind==='contact').map(r=>r.text)]
      .map(value=>String(value??'').trim()).filter(value=>!isLegacyPhonePlaceholder(value))
      .map(normalizeKnownContactPhone)
    const names=new Map<string,string>()
    for(const label of [name,...people.map(p=>String(p.text??'').trim())]){
      const key=labelKey(label)
      if(/\p{L}{2}/u.test(key)&&!/^(?:sem nome|desconhecido|cliente|nao informado|nao cadastrado|n\/?a|teste|anonimo)$/.test(key))
        names.set(key,label)
    }
    for(const phone of phones){
      if(!phone)continue
      if(!claims.has(phone))claims.set(phone,new Set())
      claims.get(phone)!.add(id)
    }
    return {id,number:Number(row.number),refs,people,phones:new Set(phones),names}
  })
  const commercialTables=['chat_links','v20_associations','atendimento_conversation_links','coda_sync_atendimentos']
  const exists=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  const linked=commercialTables.filter(table=>exists.get(table))
    .map(table=>db.prepare(`SELECT 1 FROM ${table} WHERE atendimento_id=? LIMIT 1`))
  const claimed=db.prepare(`SELECT 1 FROM contacts WHERE phone_normalized=?
    OR historical_phone_normalized=?
    OR funix_known_contact_phone(json_extract(data,'$.text'))=?
    OR funix_known_contact_phone(json_extract(data,'$.historicalText'))=?
    UNION ALL SELECT 1 FROM chat_provider_conversations WHERE remote_jid=?
    UNION ALL SELECT 1 FROM chat_provider_alias_evidence WHERE pn=?
    UNION ALL SELECT 1 FROM chat_conversations WHERE remote_jid=?
    UNION ALL SELECT 1 FROM chat_confirmed_short_numbers WHERE observed_phone=? OR registered_phone=? LIMIT 1`)
  const plans=new Map<string,{name:string;phone:string;position:number;shareOwner?:string}>()
  const review:Record<string,number>={}
  const pending=new Map<string,string>()
  for(const {id,number,refs,people,phones,names} of evidence){
    if(!phones.size||refs.some(r=>r.kind==='contact'&&r.contact_id||r.kind==='person'&&r.entity_id))continue
    const [phone]=phones
    const other=useHmlDecisions&&(number===149||number===150)?evidence.find(item=>item.number===(number===149?150:149)):undefined
    const sameAuditedParty=Boolean(phone&&other&&claims.get(phone)?.size===2&&claims.get(phone)?.has(other.id)
      &&other.phones.size===1&&other.phones.has(phone)&&names.size===1&&other.names.size===1
      &&[...names.keys()][0]===[...other.names.keys()][0]&&other.people.length<=1
      &&other.refs.every(r=>!r.unresolved_id&&!r.contact_id&&!r.entity_id&&r.kind!=='payer')
      &&!linked.some(q=>q.get(other.id)))
    let reason:string|undefined
    if(!phone||phones.size!==1)reason='valor inválido ou candidatos divergentes'
    else if(names.size>1||people.length>1)reason='evidências de pessoa divergentes na própria ficha'
    else if(refs.some(r=>r.unresolved_id||r.kind==='payer'&&(!useHmlDecisions||number!==152||!r.entity_id))||linked.some(q=>q.get(id)))reason='vínculo comercial ou cadastral a esclarecer'
    else if(claims.get(phone)?.size!==1&&!sameAuditedParty)reason='telefone presente em outra ficha'
    else {
      const jid=phone.slice(1)+'@s.whatsapp.net'
      if(claimed.get(phone,phone,phone,phone,jid,jid,jid,phone,phone))reason='telefone já reivindicado por Contato ou canal'
      else plans.set(id,{name:[...names.values()][0]??'',phone,position:Number(people[0]?.position??0),...(sameAuditedParty?{shareOwner:phone}:{})})
    }
    if(reason){
      pending.set(id,reason)
      review[reason]=(review[reason]??0)+1
    }
  }
  return {plans,review,pending}
}
