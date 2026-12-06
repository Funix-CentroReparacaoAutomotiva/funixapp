import {planKnownContactPhones} from './recover-known-contact-phones.ts'
import {normalizeWithLinkedPhone} from './exact-linked-phone.ts'
import {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {normalizeKnownContactPhone} from './phone.ts'
import {isLegacyPhonePlaceholder,planProvisionalAtendimentoOwners} from './plan-provisional-atendimento-owners.ts'

const filename=process.argv[2]
if(!filename||process.argv.length!==3)throw Error('Informe somente a cópia isolada V48.')
const db=new DatabaseSync(filename,{readOnly:true})
db.exec('PRAGMA query_only=ON; BEGIN')
try {
  if(db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v!==48)throw Error('A cópia precisa estar em V48.')
  db.function('funix_known_contact_phone',value=>typeof value==='string'?normalizeKnownContactPhone(value):null)
  const all=(sql:string)=>db.prepare(sql).all()
  const identities=new ConversationIdentities(db)
  const provisional=planProvisionalAtendimentoOwners(db)
  const canal=planKnownContactPhones(db)
  const linkedEmpty=new Map<string,Set<string>>()
  const rejectedPending=new Map<string,Set<string>>()
  const addPending=(atendimento:string,source:string)=>{
    if(!rejectedPending.has(atendimento))rejectedPending.set(atendimento,new Set())
    rejectedPending.get(atendimento)!.add(source)
  }
  const counts=new Map<string,number>()
  const tally=(group:string,facts:unknown)=>{
    const key=JSON.stringify({group,facts})
    counts.set(key,(counts.get(key)??0)+1)
  }
  for(const row of all(`WITH source_rows AS (
    SELECT id AS atendimento,'atendimento.phone' AS source,phone AS value,NULL AS contact_id FROM atendimentos
    UNION ALL SELECT id,'atendimento.phone_normalized',phone_normalized,NULL FROM atendimentos
    UNION ALL SELECT atendimento_id,'referencia.text',json_extract(data,'$.text'),contact_id
      FROM atendimento_reference_links WHERE kind='contact'
  ) SELECT s.*,n.number FROM source_rows s
    LEFT JOIN atendimento_numbers n ON n.atendimento_id=s.atendimento`)){
    const raw=String(row.value??'').trim()
    if(!raw)continue
    if(isLegacyPhonePlaceholder(raw)){tally('marcador descartável',{source:row.source});continue}
    if(normalizeKnownContactPhone(raw))continue
    const bound=db.prepare(`SELECT c.id,c.phone_normalized,c.ownership_ended_at,c.owner_entity_id
      FROM atendimento_reference_links r JOIN contacts c ON c.id=r.contact_id
      WHERE r.kind='contact' AND r.atendimento_id=?`).all(row.atendimento!)
    const owners=db.prepare(`SELECT DISTINCT entity_id FROM atendimento_reference_links
      WHERE kind='person' AND atendimento_id=? AND entity_id IS NOT NULL`).all(row.atendimento!)
    const linked=row.contact_id?bound.find(c=>c.id===row.contact_id):bound.length===1?bound[0]:undefined
    const expected=linked&&!linked.ownership_ended_at&&owners.length===1&&owners[0]!.entity_id===linked.owner_entity_id
      ?canal.recoverable.get(String(linked.id))??(linked.phone_normalized as string|null):null
    if(normalizeWithLinkedPhone(raw,expected)){
      tally('valor rejeitado equivalente a telefone vinculado',{source:row.source})
      continue
    }
    addPending(String(row.number??row.atendimento),String(row.source))
    const format=raw.replace(/\d+/g,segment=>'#'.repeat(segment.length))
    // Publish only shape categories, never the masked text or spelling.
    tally('valor rejeitado',{
      source:row.source,digits:raw.replace(/\D/g,'').length,
      letters:/\p{L}/u.test(format),prefix00:raw.startsWith('00'),
      leadingPlus:raw.startsWith('+'),extensionMarker:/(?:ramal|ext\.?|x)\s*\d+$/i.test(raw),
      foreignFormatting:/[^\d+\s().-]/.test(raw)
    })
  }
  for(const row of all(`SELECT s.observed_phone,s.registered_phone,c.phone_normalized,p.instance,p.remote_jid
    FROM chat_confirmed_short_numbers s
    JOIN contacts c ON c.id=s.contact_id JOIN chat_provider_conversations p ON p.id=s.conversation_id`)){
    const observed=String(row.observed_phone)
    const jid=observed.slice(1)+'@s.whatsapp.net'
    const members=row.instance==='funix_comercial'?identities.identityJids(String(row.remote_jid)):null
    tally('recibo',{
      cadastralCoincide:row.registered_phone===row.phone_normalized,
      observadoFormatoPN:/^\+[1-9]\d{7,14}$/.test(observed),
      instanciaEsperada:row.instance==='funix_comercial',
      observadoDireto:jid===row.remote_jid,
      identidadeUnivoca:Boolean(members),observadoNaIdentidade:Boolean(members?.includes(jid))
    })
  }
  for(const row of all(`SELECT a.id,n.number,c.id AS contact_id,c.data,p.instance,p.remote_jid,a.phone,a.phone_normalized,
      json_extract(r.data,'$.text') AS reference_phone
    FROM atendimentos a JOIN atendimento_reference_links r ON r.atendimento_id=a.id AND r.kind='contact'
    JOIN contacts c ON c.id=r.contact_id LEFT JOIN chat_provider_conversations p ON p.id=c.conversation_id
    LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id
    WHERE c.phone_normalized IS NULL AND c.ownership_ended_at IS NULL AND EXISTS(
      SELECT 1 FROM atendimento_reference_links o WHERE o.atendimento_id=a.id
        AND o.kind='person' AND o.entity_id=c.owner_entity_id
    )`)){
    const id=String(row.contact_id)
    if(!linkedEmpty.has(id))linkedEmpty.set(id,new Set())
    linkedEmpty.get(id)!.add(String(row.number??row.id))
    const own=normalizeKnownContactPhone(String(JSON.parse(String(row.data)).text??''))
    const members=row.instance==='funix_comercial'?identities.identityJids(String(row.remote_jid)):null
    const pn=members?.find(jid=>jid.endsWith('@s.whatsapp.net'))?.split('@')[0]
    const phone=pn?'+'+pn:null
    const evidence=[row.phone,row.phone_normalized,row.reference_phone].map(v=>String(v??'').trim())
      .filter(v=>!isLegacyPhonePlaceholder(v)).map(normalizeKnownContactPhone)
    tally('contato tipado vazio com titular coincidente',{
      atendimento332:Number(row.number)===332,
      proprioTextoCoincideComPN:Boolean(own&&phone===own),
      evidenciaDaFicha:evidence.length,
      todaEvidenciaDaFichaCoincideComPN:Boolean(phone&&evidence.length&&evidence.every(v=>v===phone)),
      canalUnivoco:Boolean(members),pnExato:Boolean(phone)
    })
  }
  console.log(JSON.stringify({
    version:48,fichasElegiveisParaEntidadeProvisoria:provisional.plans.size,
    fichasSemDecisaoAutomatica:provisional.review,
    contatosTipadosVaziosDistintos:linkedEmpty.size,
    recuperaveisPorPNEntreContatosTipadosVazios:[...linkedEmpty.keys()].filter(id=>canal.recoverable.has(id)).length,
    contatoVazioSemDecisaoAutomatica:[...linkedEmpty].filter(([id])=>!canal.recoverable.has(id))
      .map(([id,atendimentos])=>({atendimentos:[...atendimentos],decisao:canal.pending.get(id)??'confirmar elegibilidade cadastral e titularidade'})),
    valoresRejeitadosSemEquivalencia:[...rejectedPending].map(([atendimento,origens])=>({
      atendimento,origens:[...origens],decisao:'confirmar o telefone por evidência vinculada ou autorizar descarte comprovado'
    })),
    grupos:[...counts].map(([key,total])=>({...JSON.parse(key),total}))
  },null,2))
} finally {db.close()}
