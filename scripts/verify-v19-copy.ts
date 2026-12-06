/** Offline, read-only evidence. Never opens the application, migrates or reads environment files. */
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {canonicalPhoneCompactionPredicate} from '../server/contact-phone-storage.ts'
import {registerCustomerPhoneFunction} from '../server/customer-identity-schema.ts'

const quote=(name:string)=>'"'+name.replaceAll('"','""')+'"'
function requireCheck(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code)}
function healthy(db:DatabaseSync){
 requireCheck(db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok'),'V19_COPY_INTEGRITY')
 requireCheck(db.prepare('PRAGMA foreign_key_check').all().length===0,'V19_COPY_FOREIGN_KEYS')
 const versions=db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r=>Number(r.version))
 requireCheck(versions.length>0&&versions.every((v,i)=>v===i+1),'V19_COPY_VERSION_HISTORY')
 return versions.length
}
function fingerprints(db:DatabaseSync,table:string,columns:string[],compactExpected=false,separateExpected=false) {
 // Calculate the allowed physical transformation from the original snapshot.
 // Do not use the compatibility view to validate the new physical keys.
 const regularized="json_extract(data,'$.civilPhone') IS NOT NULL"
 const data=separateExpected?`WHEN ${regularized} THEN json_set(json_remove(data,'$.civilPhone','$.text'),'$.civilRegularized',1,'$.historicalText',coalesce(json_extract(data,'$.text'),phone_normalized,'')) `:''
 const compact=compactExpected?`WHEN ${canonicalPhoneCompactionPredicate()} THEN json_remove(data,'$.text') `:''
 const expected=data||compact?`CASE ${data}${compact}ELSE data END AS data`:null
 const projection=columns.map(c=>{
  if(c==='data'&&expected)return expected
  if(separateExpected&&c==='phone_normalized')return `CASE WHEN ${regularized} THEN json_extract(data,'$.civilPhone') ELSE phone_normalized END AS phone_normalized`
  if(separateExpected&&c==='historical_phone_normalized')return `CASE WHEN ${regularized} THEN phone_normalized ELSE NULL END AS historical_phone_normalized`
  return quote(c)
 })
 const rows=db.prepare(`SELECT ${projection.join(',')} FROM ${quote(table)}`);rows.setReadBigInts(true)
 const counts=new Map<string,number>()
 for(const row of rows.iterate()){
  const values=columns.map(c=>{const v=row[c];return v instanceof Uint8Array?['blob',Buffer.from(v).toString('hex')]:typeof v==='bigint'?['integer',String(v)]:[typeof v,v]})
  const hash=createHash('sha256').update(JSON.stringify(values)).digest('hex');counts.set(hash,(counts.get(hash)??0)+1)
 }
 return counts
}
/** Both inputs must be quiescent snapshots of the SAME dataset, before any new events/edits. */
export function verifyV19Copy(beforePath:string,afterPath:string){
 for(const p of [beforePath,afterPath])requireCheck(lstatSync(p).isFile()&&!lstatSync(p).isSymbolicLink(),'V19_COPY_REGULAR_FILES_REQUIRED')
 const a=realpathSync(beforePath),b=realpathSync(afterPath),sa=lstatSync(a),sb=lstatSync(b)
 requireCheck(a!==b&&!(sa.dev===sb.dev&&sa.ino===sb.ino),'V19_COPY_DISTINCT_FILES_REQUIRED')
 const before=new DatabaseSync(a,{readOnly:true})
 try{
  const after=new DatabaseSync(b,{readOnly:true})
  try{
   registerCustomerPhoneFunction(before);registerCustomerPhoneFunction(after)
   before.exec('BEGIN');after.exec('BEGIN')
   const beforeVersion=healthy(before),afterVersion=healthy(after)
   requireCheck([18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48].includes(beforeVersion)&&[19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48].includes(afterVersion)&&afterVersion>=beforeVersion,'V19_COPY_EXPECTED_SUPPORTED_VERSION')
   const compacted=(db:DatabaseSync)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='contact_canonical_text_insert'").get()
   const beforeCompacted=compacted(before),afterCompacted=compacted(after)
   requireCheck(!beforeCompacted||afterCompacted,'V19_COPY_COMPACTION_REGRESSION')
   const separated=(db:DatabaseSync)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='contact_channel_identity'").get()
   const beforeSeparated=separated(before),afterSeparated=separated(after)
   requireCheck(!beforeSeparated||afterSeparated,'V19_COPY_HISTORICAL_SEPARATION_REGRESSION')
   const separation=afterSeparated&&!beforeSeparated
   requireCheck(beforeVersion!==48||beforeSeparated&&beforeCompacted,'V19_COPY_INVALID_V48_SOURCE')
   requireCheck(afterVersion!==48||afterSeparated&&afterCompacted,'V19_COPY_INVALID_V48_DESTINATION')
   if(afterSeparated){
     requireCheck(afterCompacted&&(beforeVersion===47&&[47,48].includes(afterVersion)||beforeVersion===48&&afterVersion===48),'V19_COPY_HISTORICAL_SEPARATION_REQUIRES_SUPPORTED_PAIR')
     requireCheck(after.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='contact_historical_phone_immutable'").get(),'V19_COPY_HISTORICAL_GUARD_MISSING')
     requireCheck(after.prepare('PRAGMA table_info(contacts)').all().some(c=>c.name==='historical_phone_normalized'),'V19_COPY_HISTORICAL_COLUMN_MISSING')
     requireCheck(!after.prepare("SELECT 1 FROM contacts WHERE json_type(data,'$.civilPhone') IS NOT NULL LIMIT 1").get(),'V19_COPY_CIVIL_PHONE_REMAINS')
   }
   const regularizedContacts=separation?Number(before.prepare("SELECT count(*) AS n FROM contacts WHERE json_extract(data,'$.civilPhone') IS NOT NULL").get()!.n):0
   const compaction=afterCompacted&&!beforeCompacted
   if(compaction)requireCheck(beforeVersion===47&&[47,48].includes(afterVersion),'V19_COPY_COMPACTION_REQUIRES_V47_PAIR')
   if(afterCompacted){
     requireCheck(after.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='contact_canonical_text_update'").get(),'V19_COPY_COMPACTION_GUARD_MISSING')
     requireCheck(!after.prepare('SELECT 1 FROM contacts WHERE '+canonicalPhoneCompactionPredicate()+' LIMIT 1').get(),'V19_COPY_COMPACTION_INCOMPLETE')
   }
   const compactedContacts=compaction?Number(before.prepare('SELECT count(*) AS n FROM contacts WHERE '+canonicalPhoneCompactionPredicate()).get()!.n):0
   const growing=new Set(['schema_migrations','chat_provider_conversations','v20_conversations','v20_associations'])
   const tables=before.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
   const results=[]
   for(const row of tables){
    const table=String(row.name)
    requireCheck(after.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table','view') AND name=?").get(table),'V19_COPY_MISSING_TABLE:'+table)
    const oldColumns=before.prepare(`PRAGMA table_info(${quote(table)})`).all().map(c=>String(c.name)),newColumns=after.prepare(`PRAGMA table_info(${quote(table)})`).all().map(c=>String(c.name))
    requireCheck(oldColumns.every(c=>newColumns.includes(c)),'V19_COPY_MISSING_COLUMN:'+table)
    // V19 increments this revision only when promoting a previously explicit historical link.
    const columns=oldColumns.filter(c=>!(beforeVersion===18&&table==='v20_conversations'&&c==='revision')&&!(beforeVersion<25&&afterVersion>=25&&table==='customer_records'&&c==='phone_normalized'))
    // For the isolated V47 compaction, compare physical anchors exactly; the
    // separately checked contacts/entity_registry/vehicles carry all payloads.
    // Only the exact expected JSON removal is permitted on the contacts table.
    const physicalAnchors=afterCompacted&&beforeVersion>=41
    if(separation&&table==='contacts')columns.push('historical_phone_normalized')
    const oldRows=fingerprints(before,table==='customer_records'&&beforeVersion>=40&&!physicalAnchors?'customer_catalog':table,columns,compaction&&table==='contacts',separation&&table==='contacts'),newRows=fingerprints(after,table==='customer_records'&&afterVersion>=40&&!physicalAnchors?'customer_catalog':table,columns)
    for(const [hash,count]of oldRows)requireCheck((newRows.get(hash)??0)>=count,'V19_COPY_DATA_CHANGED:'+table)
    const oldCount=[...oldRows.values()].reduce((a,b)=>a+b,0),newCount=[...newRows.values()].reduce((a,b)=>a+b,0)
    requireCheck((table==='schema_migrations'||beforeVersion===18&&growing.has(table)||table==='contact_conversations'&&beforeVersion<44&&afterVersion>=44)?newCount>=oldCount:newCount===oldCount,'V19_COPY_UNEXPECTED_ROWS:'+table)
    if(beforeVersion===18&&table==='v20_conversations')for(const r of before.prepare('SELECT id,revision FROM v20_conversations').all())requireCheck(Number(after.prepare('SELECT revision FROM v20_conversations WHERE id=?').get(r.id!)?.revision)>=Number(r.revision),'V19_COPY_REVISION_REGRESSION')
    results.push({table,beforeRows:oldCount,afterRows:newCount,preserved:true})
   }
   for(const table of ['customer_records','atendimento_references','conversation_initialization','atendimento_contact_events','conversation_message_reads','conversation_read_state','chat_local_context_holds'])requireCheck(after.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table','view') AND name=?").get(table),'V19_COPY_MISSING_V19_TABLE:'+table)
   if(beforeVersion===18)for(const table of ['customer_records','atendimento_references','conversation_initialization','atendimento_contact_events','conversation_message_reads','conversation_read_state'])requireCheck(after.prepare(`SELECT COUNT(*) n FROM ${quote(table)}`).get()!.n===0,'V19_COPY_UNEXPECTED_BACKFILL:'+table)
   if(beforeVersion===18){
    requireCheck(!after.prepare('SELECT 1 FROM atendimentos WHERE closed_at IS NOT NULL LIMIT 1').get(),'V19_COPY_UNEXPECTED_CLOSURE')
    requireCheck(!after.prepare('SELECT 1 FROM v20_conversations WHERE context_revision!=0 LIMIT 1').get(),'V19_COPY_UNEXPECTED_CONTEXT_CHANGE')
   }
   if(afterVersion>=23&&beforeVersion<23)requireCheck(!after.prepare('SELECT 1 FROM atendimentos WHERE purpose IS NOT NULL LIMIT 1').get(),'V19_COPY_UNEXPECTED_PURPOSE_BACKFILL')
   if(afterVersion>=24&&beforeVersion<24){
    requireCheck(!after.prepare('SELECT 1 FROM work_orders WHERE experience_id IS NOT NULL LIMIT 1').get(),'V19_COPY_UNEXPECTED_EXPERIENCE_LINK')
    for(const table of ['production_experiences','production_budget_transitions'])
     requireCheck(after.prepare(`SELECT COUNT(*) n FROM ${quote(table)}`).get()!.n===0,'V19_COPY_UNEXPECTED_V24_BACKFILL:'+table)
   }
   if(afterVersion===21&&beforeVersion<21){
    requireCheck(!after.prepare('SELECT 1 FROM atendimentos WHERE delivery_date IS NOT NULL LIMIT 1').get(),'V19_COPY_UNEXPECTED_DELIVERY_BACKFILL')
    for(const table of ['atendimento_delivery_date_history','work_order_revisions','work_order_revision_pdf_cache'])requireCheck(after.prepare(`SELECT COUNT(*) n FROM ${quote(table)}`).get()!.n===0,'V19_COPY_UNEXPECTED_V21_BACKFILL:'+table)
   }
   if(afterVersion>=38&&beforeVersion<38){
    requireCheck(!after.prepare(`SELECT 1 FROM customer_records c LEFT JOIN entity_registry e ON e.id=c.id
      WHERE c.kind='entity' AND e.id IS NULL LIMIT 1`).get(),'V19_COPY_MISSING_V38_ENTITY')
    requireCheck(!after.prepare(`SELECT 1 FROM entity_registry e JOIN customer_records c ON c.id=e.id
      WHERE c.kind<>'entity' OR e.person_type IS NOT NULL OR e.tax_id IS NOT NULL LIMIT 1`).get(),'V19_COPY_UNEXPECTED_V38_REGISTRATION')
    requireCheck(!after.prepare('SELECT 1 FROM entity_roles LIMIT 1').get(),'V19_COPY_UNEXPECTED_V38_ROLE')
   }
   const attribution=afterVersion>=44?after.prepare(`SELECT
     (SELECT count(*) FROM contact_conversations) AS periods,
     (SELECT count(*) FROM chat_messages) AS technicalMessages,
     (SELECT count(*) FROM contact_conversation_messages) AS attributedMessages,
     (SELECT count(*) FROM chat_messages m WHERE NOT EXISTS(
       SELECT 1 FROM contact_conversation_messages a WHERE a.message_sequence=m.sequence)) AS unattributedMessages,
     (SELECT count(*) FROM contact_period_reviews) AS reviewedMessages,
     (SELECT count(*) FROM v20_associations) AS commercialLinks,
     (SELECT count(*) FROM contact_conversation_links) AS pinnedLinks,
     (SELECT count(*) FROM contact_conversation_links p JOIN v20_associations l ON l.id=p.association_id
       WHERE l.unlinked_at IS NOT NULL) AS pinnedUnlinked,
     (SELECT count(*) FROM chat_provider_alias_evidence a WHERE EXISTS(
       SELECT 1 FROM chat_provider_alias_evidence x WHERE x.instance=a.instance
         AND ((x.pn=a.pn AND x.lid<>a.lid) OR (x.lid=a.lid AND x.pn<>a.pn)))) AS conflictingAliasEdges`).get():undefined
   const canonicalLinks=afterVersion>=46?after.prepare(`SELECT
     (SELECT count(*) FROM atendimento_conversation_links WHERE association_id IS NULL) AS nativeLinks,
     (SELECT count(*) FROM atendimento_conversation_links WHERE association_id IS NULL AND unlinked_at IS NULL) AS nativeActive,
     (SELECT count(*) FROM atendimento_conversation_links WHERE association_id IS NULL AND unlinked_at IS NOT NULL) AS nativeRevoked,
     (SELECT count(*) FROM atendimento_conversation_links WHERE association_id IS NOT NULL) AS legacyPins`).get():undefined
   const nativeContexts=afterVersion>=47?after.prepare(`SELECT
     (SELECT count(*) FROM contact_period_contexts) AS selectedContexts,
     (SELECT count(*) FROM contact_period_send_contexts) AS sendContexts,
     (SELECT count(*) FROM contact_period_send_contexts x JOIN chat_send_operations o ON o.request_id=x.request_id WHERE o.state='accepted') AS acceptedSendContexts`).get():undefined
   if(afterVersion>=47&&beforeVersion<47)requireCheck(nativeContexts?.selectedContexts===0&&nativeContexts?.sendContexts===0,'V19_COPY_UNEXPECTED_NATIVE_CONTEXT')
   if(afterVersion>=46&&beforeVersion<46)requireCheck(canonicalLinks?.nativeLinks===0,'V19_COPY_UNEXPECTED_NATIVE_LINK')
   if(afterVersion>=47)requireCheck(!after.prepare(`SELECT 1 FROM contact_period_send_contexts x
     JOIN contact_period_sends s ON s.request_id=x.request_id JOIN atendimento_conversation_links l ON l.id=x.link_id
     WHERE l.association_id IS NOT NULL OR l.contact_conversation_id<>s.contact_conversation_id LIMIT 1`).get(),'V19_COPY_SEND_PERIOD_MISMATCH')
   return {readOnly:true,beforeVersion,afterVersion,integrity:true,foreignKeys:true,tables:results,...(compaction?{contactPhoneCompaction:{compactedContacts}}:{}),...(separation?{contactPhoneSeparation:{regularizedContacts}}:{}),...(canonicalLinks?{canonicalLinks}:{}),...(nativeContexts?{nativeContexts}:{}),...(attribution?{attribution}:{}),limitation:'Comparação de preservação; vínculos promovidos, ambiguidades e contratos externos exigem os casos do roteiro.'}
  }finally{after.close()}
 }finally{before.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  requireCheck(process.argv.length===4,'Uso: node scripts/verify-v19-copy.ts BACKUP_ANTERIOR SNAPSHOT_V19')
  console.log(JSON.stringify(verifyV19Copy(process.argv[2]!,process.argv[3]!),null,2))
 }catch(error){console.error(error instanceof Error&&/^(V19_COPY_|Uso:)/.test(error.message)?error.message:'V19_COPY_CHECK_FAILED');process.exitCode=1}
}
