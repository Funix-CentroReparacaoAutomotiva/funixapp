import type {DatabaseSync} from 'node:sqlite'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {assertContactPhoneV49Lineage} from './contact-phone-v49.ts'

const ident=(name:string)=>'"'+name.replaceAll('"','""')+'"'
const targets=['customer_records','contacts','entity_registry','vehicles','customer_catalog','atendimento_reference_links',
  'atendimento_references','chat_conversations','chat_provider_conversations','v20_conversations',
  'v20_associations','contact_conversations','atendimento_conversation_links'] as const

/** Schema and aggregate evidence only. Never serialize rows, values, or individual IDs.
 * Caller owns a read transaction; do not run migrations or repair schema here. */
export function inventoryV51Schema(db:DatabaseSync){
  if(!db.isTransaction)throw Error('O inventário exige uma transação de leitura.')
  registerCustomerPhoneFunction(db)
  const versions=db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  if(versions.length!==51||versions.some((r,i)=>r.version!==i+1))throw Error('Histórico V51 incompatível.')
  assertContactPhoneV49Lineage(db)
  const objects=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()
    .map(r=>({type:String(r.type),name:String(r.name),table:String(r.tbl_name),definition:typeof r.sql==='string'?r.sql:null}))
  if(!objects.some(o=>o.type==='view'&&o.name==='atendimento_principal_identity'))throw Error('Projeção V51 ausente.')
  const tables=objects.filter(o=>o.type==='table').map(o=>{
    const columns=db.prepare('SELECT * FROM pragma_table_xinfo(?) ORDER BY cid').all(o.name)
    const foreignKeys=db.prepare('SELECT * FROM pragma_foreign_key_list(?) ORDER BY id,seq').all(o.name)
    const indexes=db.prepare('SELECT * FROM pragma_index_list(?) ORDER BY name').all(o.name).map(i=>({
      ...i,name:String(i.name),columns:db.prepare('SELECT * FROM pragma_index_xinfo(?) ORDER BY seqno').all(String(i.name))
    }))
    const rows=Number(db.prepare('SELECT count(*) AS n FROM '+ident(o.name)).get()?.n)
    return {name:o.name,internal:o.name.startsWith('sqlite_'),rows,columns,foreignKeys,indexes}
  })
  const views=objects.filter(o=>o.type==='view').map(o=>{
    try{return {name:o.name,resolved:true,columns:db.prepare('SELECT * FROM pragma_table_xinfo(?) ORDER BY cid').all(o.name)}}
    catch{return {name:o.name,resolved:false,columns:[]}}
  })
  const foreignKeyEdges=tables.flatMap(t=>t.foreignKeys.map(f=>({
    from:t.name,to:String(f.table),fromColumn:f.from,toColumn:f.to,onUpdate:f.on_update,onDelete:f.on_delete,
    constraint:f.id,position:f.seq
  })))
  const candidates=[...new Set([...targets,...objects.filter(o=>/coda/i.test(o.name)).map(o=>o.name)])]
  // Textual matches are leads, not a SQL parser or proof that an object is unused.
  const dependencies=candidates.map(name=>({
    object:name,
    exists:objects.some(o=>o.name===name),
    incomingForeignKeys:foreignKeyEdges.filter(e=>e.to.toLowerCase()===name.toLowerCase()),
    schemaMentions:objects.filter(o=>o.name!==name&&o.definition&&
      (o.table===name||o.definition.toLowerCase().split(/[^a-z0-9_]+/).includes(name.toLowerCase())))
      .map(o=>({name:o.name,type:o.type}))
  }))
  const principal=db.prepare(`SELECT count(*) AS total,count(entity_id) AS withEntity,
    count(contact_id) AS withContact,count(phone_normalized) AS withPhone,
    count(*) FILTER(WHERE contact_id IS NOT NULL AND phone_normalized IS NULL) AS contactWithoutPhone,
    count(*) FILTER(WHERE contact_id IS NULL) AS withoutContact,
    count(*) FILTER(WHERE needs_entity) AS needsEntity FROM atendimento_principal_identity`).get()
  const cadastral=db.prepare(`SELECT count(*) AS total,
    count(*) FILTER(WHERE ownership_ended_at IS NULL) AS active,
    count(*) FILTER(WHERE entity_id IS NOT owner_entity_id) AS divergentOwnerPointers,
    count(*) FILTER(WHERE phone_normalized IS NULL) AS withoutPhone,
    count(*) FILTER(WHERE conversation_id IS NOT NULL AND phone_normalized IS NULL) AS channelWithoutPhone
    FROM contacts`).get()
  const anchors=db.prepare(`SELECT count(*) AS total,
    count(*) FILTER(WHERE data<>'{}' OR revision<>1 OR conversation_id IS NOT NULL OR entity_id IS NOT NULL) AS nonempty
    FROM customer_records`).get()
  const links=db.prepare(`SELECT count(*) AS total,
    count(association_id) AS legacy,
    count(*) FILTER(WHERE association_id IS NULL) AS native FROM atendimento_conversation_links`).get()
  const integrity=db.prepare('PRAGMA integrity_check').all()
  const integrityOk=integrity.length===1&&integrity[0]?.integrity_check==='ok'
  const foreignKeyViolations=db.prepare('PRAGMA foreign_key_check').all().length
  return {version:51,integrityOk,foreignKeyViolations,objects,tables,views,foreignKeyEdges,dependencies,
    metrics:{principal,cadastral,anchors,links},
    codaTables:tables.filter(t=>/coda/i.test(t.name)).map(t=>({name:t.name,rows:t.rows}))}
}
