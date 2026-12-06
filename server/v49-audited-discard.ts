import {randomUUID} from 'node:crypto'
import {normalizeKnownContactPhone} from './phone.ts'
import {normalizeWithLinkedPhone} from './exact-linked-phone.ts'
import {bindV49ProvisionalOwner} from './bind-v49-provisional-owner.ts'
import type {DatabaseSync} from 'node:sqlite'

/** Authorization applies to the exact V48 image rechecked by the offline runner. */
export const auditedV48Sha='be50f673915e21e3b4f8a321e9d2868314bd5497d107a46a375a1cec08f97884'

export function auditedDiscardValues(source:DatabaseSync,verifiedSha:string) {
  const values=new Map<string,string>()
  if(verifiedSha!==auditedV48Sha)return values
  const rows=source.prepare(`SELECT a.id,a.phone,a.phone_normalized FROM atendimentos a
    JOIN atendimento_numbers n ON n.atendimento_id=a.id
    WHERE n.number IN (2,3,8,19,37,46,85)`).all()
  if(rows.length!==7||rows.some(r=>!String(r.phone??'').trim()||String(r.phone_normalized??'').trim()))
    throw Error('Os sete escalares autorizados não correspondem ao manifesto da cópia auditada.')
  for(const row of rows)values.set(String(row.id),String(row.phone))
  return values
}

const preserveNumbers=[52,54,66,67,108,113,117,123,124,125,156,157]
const discardNumbers=[105,106,120,142,194]

function auditedRows(db:DatabaseSync,id:string) {
  const scalar=db.prepare('SELECT phone,phone_normalized FROM atendimentos WHERE id=?').get(id)
  const refs=db.prepare(`SELECT kind,position,entity_id,contact_id,unresolved_id,data
    FROM atendimento_reference_links WHERE atendimento_id=? AND kind IN ('contact','person','payer')
    ORDER BY kind,position`).all(id)
  return {scalar,refs}
}

export function auditedAtendimentoDecisions(source:DatabaseSync,verifiedSha:string) {
  if(verifiedSha!==auditedV48Sha)return []
  const rows=source.prepare(`SELECT atendimento_id,number FROM atendimento_numbers
    WHERE number IN (${[...preserveNumbers,...discardNumbers].map(()=>'?').join(',')}) ORDER BY number`)
    .all(...preserveNumbers,...discardNumbers)
  if(rows.length!==17)throw Error('O manifesto não encontrou as 17 fichas na cópia auditada.')
  return rows.map(row=>({
    id:String(row.atendimento_id),number:Number(row.number),
    preserve:preserveNumbers.includes(Number(row.number)),
    original:auditedRows(source,String(row.atendimento_id)),
  }))
}

export type AuditedAtendimentoDecisions=ReturnType<typeof auditedAtendimentoDecisions>

export function applyAuditedAtendimentoDecisions(db:DatabaseSync,decisions:AuditedAtendimentoDecisions) {
  if(!db.isTransaction)throw Error('Decisões auditadas exigem transação ativa.')
  const counts={preservedAuditedAtendimentos:0,discardedAuditedAtendimentos:0}
  for(const {id,number,preserve,original} of decisions){
    if(db.prepare('SELECT number FROM atendimento_numbers WHERE atendimento_id=?').get(id)?.number!==number
      ||JSON.stringify(auditedRows(db,id))!==JSON.stringify(original))
      throw Error('Evidência auditada diverge no Atendimento '+number)
    const refs=original.refs.filter(r=>r.kind==='contact')
    const untyped=refs.filter(r=>!r.contact_id)
    const text=(data:unknown)=>String(JSON.parse(String(data)).text??'').trim()
    const values=[original.scalar?.phone,original.scalar?.phone_normalized,...untyped.map(r=>text(r.data))]
      .map(v=>String(v??'').trim()).filter(Boolean)
    if(!values.length)throw Error('Evidência telefônica auditada ausente no Atendimento '+number)

    // Descartes retêm a ficha e todos os vínculos. Somente o texto telefônico não tipado sai do JSON.
    if(!preserve){
      const known=values.map(normalizeKnownContactPhone).find(v=>v!==null)??null
      const digits=new Set(values.map(v=>normalizeWithLinkedPhone(v,known)?.slice(1)??v.replace(/[\s().+-]/g,'')))
      if(digits.size!==1||!/^\d+$/.test([...digits][0]!))
        throw Error('Atribuições auditadas não equivalentes no Atendimento '+number)
      db.prepare("UPDATE atendimentos SET phone='',phone_normalized=NULL WHERE id=?").run(id)
      db.prepare(`UPDATE atendimento_reference_links SET data=json_remove(data,'$.text')
        WHERE atendimento_id=? AND kind='contact' AND contact_id IS NULL`).run(id)
      counts.discardedAuditedAtendimentos++
      continue
    }

    const phone=normalizeKnownContactPhone(values[0]!)
    if(!phone||values.some(v=>normalizeKnownContactPhone(v)!==phone)||refs.some(r=>r.contact_id||r.unresolved_id))
      throw Error('Telefone ou vínculo auditado divergente no Atendimento '+number)
    const jid=phone.slice(1)+'@s.whatsapp.net'
    if(db.prepare(`SELECT 1 FROM contacts WHERE phone_normalized=? OR historical_phone_normalized=?
      OR funix_known_contact_phone(json_extract(data,'$.text'))=?
      OR funix_known_contact_phone(json_extract(data,'$.historicalText'))=?
      UNION ALL SELECT 1 FROM chat_provider_conversations WHERE remote_jid=?
      UNION ALL SELECT 1 FROM chat_provider_alias_evidence WHERE pn=? LIMIT 1`).get(phone,phone,phone,phone,jid,jid))
      throw Error('Telefone auditado já reivindicado no Atendimento '+number)
    const owner=bindV49ProvisionalOwner(db,id)
    const contact=randomUUID()
    db.prepare("INSERT INTO contacts(id,data,entity_id,owner_entity_id,phone_normalized) VALUES(?,'{}',?,?,?)")
      .run(contact,owner,owner,phone)
    if(untyped.length){
      db.prepare(`UPDATE atendimento_reference_links SET contact_id=?,data=json_remove(data,'$.id','$.text')
        WHERE atendimento_id=? AND kind='contact' AND contact_id IS NULL`).run(contact,id)
    }else{
      db.prepare(`INSERT INTO atendimento_reference_links(atendimento_id,kind,position,contact_id,data)
        VALUES(?,'contact',0,?,'{}')`).run(id,contact)
    }
    // Keep the provider identity and links untouched. Prevent the existing context from granting send.
    db.prepare(`INSERT OR IGNORE INTO chat_local_context_holds(conversation_id,reason)
      SELECT p.id,'autonomous_contact_conflict' FROM v20_associations a
      JOIN v20_conversations v ON v.id=a.conversation_id
      JOIN chat_provider_conversations p ON p.instance=v.instance AND p.remote_jid=v.remote_jid
      WHERE a.atendimento_id=? AND a.unlinked_at IS NULL`).run(id)
    counts.preservedAuditedAtendimentos++
  }
  return counts
}

const residualContactCandidates=`SELECT c.id,c.owner_entity_id AS owner,
    json_extract(c.data,'$.text') AS text
  FROM contacts c
  WHERE c.owner_entity_id IS NOT NULL
    AND c.ownership_ended_at IS NULL AND c.conversation_id IS NULL
    AND coalesce(trim(c.phone_normalized),'')=''
    AND NOT EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.contact_id=c.id)`

export function auditedContactTexts(source:DatabaseSync,verifiedSha:string) {
  if(verifiedSha!==auditedV48Sha)return []
  const rows=source.prepare(residualContactCandidates+" ORDER BY c.id").all().flatMap(row=>{
    if(typeof row.text!=='string')return []
    const raw=row.text.trim(), digits=raw.replace(/\D/g,'')
    if(!/\d/.test(raw)||normalizeKnownContactPhone(raw))return []
    return [{id:String(row.id),owner:String(row.owner),text:row.text,digits}]
  })
  if(rows.length!==2||rows.map(r=>r.digits.length).sort().join(',')!=='6,7'||
    rows.some(r=>! /^(\d)\1*$/.test(r.digits)||/[\p{L}+]/u.test(r.text)||r.text.trim().startsWith('00')))
    throw Error('Os dois textos de Contato não correspondem à evidência auditada.')

  const known=source.prepare(`SELECT phone_normalized AS phone FROM contacts
    WHERE ownership_ended_at IS NULL AND phone_normalized IS NOT NULL`).all()
  if(rows.some(row=>known.some(c=>typeof c.phone==='string'&&normalizeWithLinkedPhone(row.text.trim(),c.phone)===c.phone)))
    throw Error('Um texto de Contato auditado tem equivalência cadastral.')
  return rows.map(({id,owner,text})=>({id,owner,text}))
}

export type AuditedContactTexts=ReturnType<typeof auditedContactTexts>

export function removeAuditedContactTexts(db:DatabaseSync,values:AuditedContactTexts) {
  if(!db.isTransaction)throw Error('Descarte auditado exige transação ativa.')
  const remove=db.prepare(`UPDATE contacts SET data=json_remove(data,'$.text')
    WHERE id IN (SELECT c.id FROM contacts c WHERE c.id=? AND c.owner_entity_id=?
      AND c.ownership_ended_at IS NULL AND c.conversation_id IS NULL
      AND coalesce(trim(c.phone_normalized),'')=''
      AND NOT EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.contact_id=c.id))
    AND json_type(data,'$.text')='text' AND json_extract(data,'$.text')=?`)
  for(const {id,owner,text} of values)
    if(remove.run(id,owner,text).changes!==1)throw Error('Um texto de Contato diverge da cópia auditada.')
  return values.length
}
