import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {chmod,mkdir,readFile,stat,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {backupDatabase} from './database.ts'
import {migrate} from './migrations.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {CodaEventSyncRepository} from './chat/coda-sync.ts'
import {LocalConversationAssociations} from './chat/local-associations.ts'

async function sha(file:string){
  const h=createHash('sha256')
  for await(const data of createReadStream(file))h.update(data)
  return h.digest('hex')
}
function open(file:string,readOnly=false){
  const db=new DatabaseSync(file,{readOnly})
  registerCustomerPhoneFunction(db)
  db.exec(readOnly?'PRAGMA query_only=ON':'PRAGMA foreign_keys=ON')
  return db
}
function integrity(db:DatabaseSync,version:number){
  assert.equal(db.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n,version)
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0)
}
const tables=['atendimento_numbers','budget_versions','budget_emission_attempts','work_orders','work_order_revisions',
  'work_order_pdf_cache','commercial_state','pricing_configuration','financial_titles','financial_transactions',
  'financial_settlements','chat_messages','chat_message_state','chat_message_mutations','chat_events',
  'v20_associations','coda_sync_receipts','coda_sync_atendimentos','coda_sync_conversation_links',
  'ai_tool_mutations','ai_batches','ai_batch_actions','ai_batch_human_approvals']
function fingerprint(db:DatabaseSync){
  return Object.fromEntries(tables.flatMap(table=>{
    const cols=db.prepare('SELECT name FROM pragma_table_info(?)').all(table)
    if(!cols.length)return []
    const columns=cols.map(r=>'"'+r.name+'"').join(',')
    const order=cols.map((_,i)=>i+1).join(',')
    const hash=createHash('sha256')
    let count=0
    for(const row of db.prepare(`SELECT ${columns} FROM "${table}" ORDER BY ${order}`).iterate()){
      count++
      hash.update(JSON.stringify(row)+'\n')
    }
    return [[table,{count,digest:hash.digest('hex')}]]
  }))
}
function verifyProviderRows(db:DatabaseSync,archived:DatabaseSync){
  const existing=archived.prepare('SELECT * FROM chat_provider_conversations')
  const migrated=db.prepare('SELECT * FROM chat_provider_conversations WHERE id=?')
  let preserved=0
  for(const row of existing.iterate()){
    assert(JSON.stringify(row)===JSON.stringify(migrated.get(row.id!)),'Identidade técnica original alterada.')
    preserved++
  }
  return {preserved,added:Number(db.prepare('SELECT count(*) AS n FROM chat_provider_conversations').get()?.n)-preserved}
}
function commercialBase(db:DatabaseSync){
  const h=createHash('sha256')
  const cols=db.prepare("SELECT name FROM pragma_table_info('atendimentos')").all()
    .map(c=>String(c.name)).filter(n=>!['phone','phone_normalized','search_text','primary_entity_id','primary_contact_id'].includes(n))
  for(const r of db.prepare(`SELECT ${cols.map(n=>'"'+n+'"').join(',')} FROM atendimentos ORDER BY id`).iterate())
    h.update(JSON.stringify(r)+'\n')
  return h.digest('hex')
}
type Plan={sourceSha256:string;exactCommercial:number[];approved:number[];deferred:number[]}
function checkPlan(plan:Plan){
  assert.match(plan.sourceSha256,/^[a-f0-9]{64}$/)
  assert(Array.isArray(plan.exactCommercial)&&Array.isArray(plan.approved)&&Array.isArray(plan.deferred))
  const all=[...plan.exactCommercial,...plan.approved,...plan.deferred]
  assert(all.every(n=>Number.isSafeInteger(n)&&n>0)&&new Set(all).size===all.length&&plan.deferred.length>0)
}
function ids(db:DatabaseSync,numbers:number[]){
  const find=db.prepare('SELECT atendimento_id FROM atendimento_numbers WHERE number=?')
  return new Set(numbers.map(n=>{
    const row=find.get(n)
    if(!row?.atendimento_id)throw new Error('Atendimento '+n+' não está na cópia de trabalho.')
    return String(row.atendimento_id)
  }))
}
function verifyCanonical(db:DatabaseSync,archived:DatabaseSync,plan:Plan){
  const identity=db.prepare(`SELECT p.entity_id,p.contact_id,p.phone_normalized
    FROM atendimento_numbers n JOIN atendimento_principal_identity p ON p.id=n.atendimento_id WHERE n.number=?`)
  for(const n of [...plan.exactCommercial,...plan.approved]){
    const p=identity.get(n)
    assert(p?.entity_id&&p.contact_id&&p.phone_normalized,'Atendimento aprovado sem referência canônica: '+n)
  }
  const contactRefs=(db:DatabaseSync,n:number)=>db.prepare(`SELECT r.position,r.contact_id,r.entity_id,r.vehicle_id,r.unresolved_id
    FROM atendimento_reference_links r JOIN atendimento_numbers a USING(atendimento_id)
    WHERE a.number=? AND r.kind='contact' ORDER BY r.position`).all(n)
  const participants=(db:DatabaseSync,n:number)=>db.prepare(`SELECT r.kind,r.position,r.entity_id,r.unresolved_id,r.data
    FROM atendimento_reference_links r JOIN atendimento_numbers a USING(atendimento_id)
    WHERE a.number=? AND r.kind IN ('person','payer') ORDER BY r.kind,r.position`).all(n)
  const scopes=db.prepare(`SELECT DISTINCT v.remote_jid FROM v20_associations l JOIN v20_conversations v ON v.id=l.conversation_id
    JOIN atendimento_numbers n ON n.atendimento_id=l.atendimento_id
    WHERE n.number=? AND l.unlinked_at IS NULL AND v.instance='funix_comercial'`)
  const nativeReactivation=db.prepare(`SELECT 1 FROM contact_conversations p
    JOIN contact_channel_reactivations r ON r.contact_conversation_id=p.id
    LEFT JOIN contact_channel_revocations x ON x.approval_id=r.id
    JOIN atendimento_numbers n ON n.number=?
    WHERE x.approval_id IS NULL AND (
      EXISTS(SELECT 1 FROM atendimento_reference_links l WHERE l.atendimento_id=n.atendimento_id AND l.contact_id=p.contact_id)
      OR EXISTS(SELECT 1 FROM atendimento_conversation_links l WHERE l.atendimento_id=n.atendimento_id
        AND l.contact_conversation_id=p.id AND l.unlinked_at IS NULL)) LIMIT 1`)
  let contexts=0
  const local=new LocalConversationAssociations(db,undefined,true)
  db.exec('BEGIN')
  try {
    for(const n of plan.deferred){
      assert(!nativeReactivation.get(n),'Há reativação nativa a revisar no Atendimento '+n)
      assert.deepEqual(contactRefs(db,n),contactRefs(archived,n),'Referência de Contato alterada: '+n)
      assert(JSON.stringify(participants(db,n))===JSON.stringify(participants(archived,n)),'Participante alterado: '+n)
      for(const row of scopes.all(n)){
        assert.equal(local.interaction(String(row.remote_jid)).blocked,true,'Contexto liberado: '+n)
        contexts++
      }
    }
  } finally {db.exec('ROLLBACK')}
  return contexts
}

async function rehearse(source:string,planPath:string,dir:string){
  const plan=JSON.parse(await readFile(planPath,'utf8')) as Plan
  checkPlan(plan)
  assert.equal(await sha(source),plan.sourceSha256,'SHA-256 da origem não autorizado pelo plano')
  await mkdir(dir,{mode:0o700})
  const v48=join(dir,'archive-v48.sqlite'),v49=join(dir,'checkpoint-v49.sqlite'),v51=join(dir,'candidate-v51.sqlite')
  const original=open(source,true)
  integrity(original,37)
  const base=fingerprint(original),baseAtendimentos=commercialBase(original)
  await backupDatabase(original,v48)
  original.close()
  const working=open(v48)
  console.log('V48',JSON.stringify(migrate(working,48)))
  integrity(working,48)
  assert.deepEqual(fingerprint(working),base)
  assert.equal(commercialBase(working),baseAtendimentos)
  working.close()
  await chmod(v48,0o400)
  const archiveHash=await sha(v48)
  const archived=open(v48,true)
  const policy={
    exactCommercial:ids(archived,plan.exactCommercial),
    approved:ids(archived,plan.approved),
    deferred:ids(archived,plan.deferred),
  }
  await backupDatabase(archived,v49)
  const intermediate=open(v49)
  const report=migrate(intermediate,49,undefined,[],[],policy)
  integrity(intermediate,49)
  console.log('V49',JSON.stringify(report))
  await backupDatabase(intermediate,v51)
  intermediate.close()
  const candidate=open(v51)
  migrate(candidate,51)
  integrity(candidate,51)
  assert.deepEqual(fingerprint(candidate),base)
  assert.equal(commercialBase(candidate),baseAtendimentos)
  const providerConversations=verifyProviderRows(candidate,archived)
  const blockedContexts=verifyCanonical(candidate,archived,plan)
  const integrationCopy=join(dir,'integration-check.sqlite')
  await backupDatabase(candidate,integrationCopy)
  const integrations=open(integrationCopy)
  const coda=new CodaEventSyncRepository(integrations)
  assert.equal(coda.usesCanonicalCatalog(),true)
  const event={version:1,source:'coda',instance:'funix_comercial',eventId:'v51-production-rehearsal',
    codaRowId:'i-v51-production-rehearsal',remoteJid:'v51-production-rehearsal@lid',
    phoneE164:null,displayName:'Ensaio isolado',occurredAt:1800000000}
  const first=coda.sync(event)
  const repeat=coda.sync(event)
  assert(first.state==='created'&&repeat.state==='existing'&&first.atendimentoId===repeat.atendimentoId,
    'Coda não preservou a idempotência.')
  assert.throws(()=>coda.sync({...event,displayName:'Evento divergente'}),{code:'CODA_SYNC_CONFLICT'})
  integrity(integrations,51)
  integrations.close()
  const preservedTables=Object.fromEntries(Object.entries(base).map(([table,info])=>[table,info.count]))
  candidate.close()
  archived.close()
  assert.equal(await sha(v48),archiveHash)
  assert.equal(await sha(source),plan.sourceSha256)
  const summary={schema:51,integrity:'ok',foreignKeyViolations:0,automatic:plan.approved.length+plan.exactCommercial.length,
    deferred:plan.deferred.length,coda:'created/reused/conflict',blockedContexts,providerConversations,archiveSha256:archiveHash,preservedTables}
  await writeFile(join(dir,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx',mode:0o600})
  console.log('V51',JSON.stringify(summary))
}
const [source,plan,output]=process.argv.slice(2)
if(!source||!plan||!output||process.argv.length!==5){
  console.error('Uso: node server/rehearse-production-v51.ts SNAPSHOT_V37 PLANO_JSON NOVO_DIRETÓRIO')
  process.exitCode=2
}else{
  try{
    const input=await stat(source)
    assert(input.isFile()&&(input.mode&0o222)===0,'A origem deve ser um snapshot protegido contra gravação.')
    await rehearse(resolve(source),resolve(plan),resolve(output))
  }catch(error){
    console.error(error instanceof Error?error.message:'Ensaio interrompido.')
    process.exitCode=1
  }
}
