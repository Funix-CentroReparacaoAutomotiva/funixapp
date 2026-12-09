import type { DatabaseSync } from 'node:sqlite'
import { assertContactOwnerV52Preflight } from './contact-owner-v52-preflight.ts'

const guards = [
  'customer_active_channel_update',
  'customer_contact_owner_transfer',
  'customer_ended_contact_immutable',
  'contact_history_owner_update',
] as const
const redundant = [
  'contact_catalog_owner_insert',
  'contact_catalog_owner_update',
  'contact_catalog_owner_guard',
] as const

/** Reject a V52 receipt on a schema that still has the mirror or lacks a
 * required physical owner constraint. This is also used on reopen. */
export function assertContactOwnerV52Lineage(db: DatabaseSync) {
  const columns=db.prepare('PRAGMA table_xinfo(contacts)').all()
  const keys=db.prepare('PRAGMA foreign_key_list(contacts)').all()
  const index=db.prepare("PRAGMA index_info(contacts_entity)").all()
  const objects=db.prepare("SELECT name,type FROM sqlite_schema WHERE tbl_name='contacts' OR name IN ('customer_catalog','customer_channel_contacts')").all()
  const has=(name:string,type:string)=>objects.some(o=>o.name===name&&o.type===type)
  if(columns.some(c=>c.name==='entity_id') || !columns.some(c=>c.name==='owner_entity_id') ||
     keys.filter(k=>k.from==='owner_entity_id'&&k.table==='entity_registry'&&k.to==='id'&&k.on_delete==='RESTRICT').length!==1 ||
     keys.some(k=>k.from==='entity_id'||k.table==='customer_records') ||
     index.length!==1||index[0]?.name!=='owner_entity_id' ||
     redundant.some(name=>has(name,'trigger')) || guards.some(name=>!has(name,'trigger')) ||
     !has('customer_catalog','view')||!has('customer_channel_contacts','view') ||
     !db.prepare('PRAGMA table_info(customer_catalog)').all().some(c=>c.name==='entity_id'))
    throw Error('O esquema físico não corresponde à titularidade V52.')
}

/** Physical schema migration. Explicit target only; not a startup default.
 * Requires the caller's transaction and keeps FK enforcement enabled. */
export function applyContactOwnerV52(db: DatabaseSync) {
  if (!db.isTransaction || db.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 1)
    throw Error('V52: exige transação e chaves estrangeiras ativas.')
  assertContactOwnerV52Preflight(db)
  const definition = (type:string,name:string) => {
    const sql = db.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?').get(type,name)?.sql
    if (typeof sql !== 'string') throw Error('V52: objeto esperado ausente: '+name)
    return sql
  }
  // Target only the reviewed objects and references. In particular the two
  // later UNION branches use customer_records c, not contacts c.
  const catalog = definition('view','customer_catalog')
  const projection = 'c.revision,c.conversation_id,c.entity_id,c.phone_normalized FROM contacts c'
  if (!catalog.includes(projection)) throw Error('V52: projeção cadastral inesperada.')
  const newCatalog = catalog.replace(projection,
    'c.revision,c.conversation_id,c.owner_entity_id AS entity_id,c.phone_normalized FROM contacts c')
  const channels = definition('view','customer_channel_contacts')
  if (!channels.includes('c.entity_id')) throw Error('V52: projeção de canais inesperada.')
  const newChannels = channels.replaceAll('c.entity_id','c.owner_entity_id')
  const newGuards = guards.map(name => {
    const sql = definition('trigger',name)
    if (!/\bentity_id\b/.test(sql) || !/\bON contacts\b/i.test(sql))
      throw Error('V52: guarda cadastral inesperada: '+name)
    // These four trigger definitions address the removed column only through
    // UPDATE OF and OLD/NEW; no other table's entity_id is rewritten.
    const next = sql.replace(/\b(OLD|NEW)\.entity_id\b/g,'$1.owner_entity_id')
      .replace(/(UPDATE OF\s+[^\n]*?)\bentity_id\b/i,'$1owner_entity_id')
    if (/\bentity_id\b/.test(next)) throw Error('V52: guarda com dependência não mapeada: '+name)
    return next
  })
  for (const name of redundant) definition('trigger',name)
  const ownerIndex = definition('index','contacts_entity')
  if (!/ON contacts\s*\(entity_id\)/i.test(ownerIndex))
    throw Error('V52: índice cadastral inesperado.')
  db.exec('SAVEPOINT contact_owner_v52')
  try {
    for (const name of [...guards,...redundant]) db.exec('DROP TRIGGER '+name)
    db.exec('DROP INDEX contacts_entity; DROP VIEW customer_catalog; DROP VIEW customer_channel_contacts')
    db.exec(newCatalog)
    db.exec(newChannels)
    for (const sql of newGuards) db.exec(sql)
    db.exec('CREATE INDEX contacts_entity ON contacts(owner_entity_id)')
    // SQLite rewrites the table without DROP TABLE's cascades, while all
    // child FKs stay enabled. An unknown dependent object must abort this.
    db.exec('ALTER TABLE contacts DROP COLUMN entity_id')
    const keys = db.prepare('PRAGMA foreign_key_list(contacts)').all()
    if (keys.filter(k=>k.from==='owner_entity_id' && k.table==='entity_registry' && k.to==='id').length!==1 ||
        keys.some(k=>k.from==='entity_id' || k.table==='customer_records'))
      throw Error('V52: titularidade física inesperada.')
    if (db.prepare('PRAGMA table_xinfo(contacts)').all().some(c=>c.name==='entity_id') ||
        db.prepare('PRAGMA foreign_key_check').all().length ||
        !db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok') ||
        db.prepare('PRAGMA foreign_keys').get()?.foreign_keys!==1)
      throw Error('V52: falha de integridade após remoção.')
    // SQLite may ignore unrecognized columns in UPDATE OF clauses. Explicit
    // check prevents an unknown legacy trigger from silently becoming inert.
    for (const row of db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='contacts'").all()) {
      if (/UPDATE OF[^\n]*\bentity_id\b[^\n]*\bON contacts\b/i.test(String(row.sql)))
        throw Error('V52: guarda de atualização não migrada: '+String(row.name))
    }
    assertContactOwnerV52Lineage(db)
    db.exec('RELEASE contact_owner_v52')
  } catch (error) {
    db.exec('ROLLBACK TO contact_owner_v52; RELEASE contact_owner_v52')
    throw error
  }
}
