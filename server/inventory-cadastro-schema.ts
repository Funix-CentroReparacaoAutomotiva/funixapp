import {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {normalizeKnownContactPhone} from './phone.ts'

const quote = (name:unknown) => '"' + String(name).replaceAll('"','""') + '"'

function inspectAtendimento332(db:DatabaseSync) {
  const caseRow=db.prepare('SELECT atendimento_id FROM atendimento_numbers WHERE number=332').get()
  if(!caseRow)return {present:false}
  const linked=db.prepare(`SELECT c.id,c.owner_entity_id,c.phone_normalized,p.instance,p.remote_jid
    FROM atendimento_reference_links r JOIN contacts c ON c.id=r.contact_id
    LEFT JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE r.atendimento_id=? AND r.kind='contact'`).all(caseRow.atendimento_id!)
  const owners=db.prepare(`SELECT DISTINCT entity_id FROM atendimento_reference_links
    WHERE atendimento_id=? AND kind='person' AND entity_id IS NOT NULL`).all(caseRow.atendimento_id!)
  const contact=linked.length===1?linked[0]:undefined
  const aliasSet=contact?.instance==='funix_comercial'&&typeof contact.remote_jid==='string'
    ?new ConversationIdentities(db).identityJids(contact.remote_jid):undefined
  const pn=aliasSet?.find(member=>member.endsWith('@s.whatsapp.net'))
  const raw=pn?'+'+pn.split('@')[0]:''
  const exact=!!raw&&normalizeKnownContactPhone(raw)===raw
  const duplicate=exact&&!!db.prepare(`SELECT 1 FROM contacts
    WHERE id<>? AND phone_normalized=? LIMIT 1`).get(contact!.id!,raw)
  return {
    present:true,contactLinks:linked.length,entityLinks:owners.length,
    ownerMatches:!!contact&&owners.some(row=>row.entity_id===contact.owner_entity_id),
    cadastralPhonePresent:!!contact?.phone_normalized,aliasConflict:aliasSet===null,
    exactPnPresent:exact, pnHas12Digits:exact&&raw.length===13,
    cadastralValueMatchesPn:exact&&contact?.phone_normalized===raw,
    duplicateCadastralPhone:duplicate,
  }
}

function inventory(filename: string) {
  const db = new DatabaseSync(filename, {readOnly:true})
  try {
    const version = db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version
    const schema = db.prepare(`SELECT type,name,tbl_name AS parent FROM sqlite_schema
      WHERE type='table' OR name NOT LIKE 'sqlite_%' ORDER BY type,name`).all()
    const columnsFor = db.prepare('SELECT name,type,pk,hidden FROM pragma_table_xinfo(?) ORDER BY cid')
    const foreignKeysFor = db.prepare('SELECT "table","from","to",on_update,on_delete FROM pragma_foreign_key_list(?) ORDER BY id,seq')
    const tables = schema.filter(item => item.type === 'table').map(({name}) => ({
      name, columns:columnsFor.all(name!), foreignKeys:foreignKeysFor.all(name!),
    }))
    const physicalColumns = tables.flatMap(table => table.columns
      .filter(column => /phone|telefone|jid|^pn$|^lid$|^aliases$/i.test(String(column.name)))
      .map(column => {
        const field = quote(column.name)
        const populated = db.prepare(`SELECT count(*) AS n FROM ${quote(table.name)}
          WHERE ${field} IS NOT NULL AND trim(CAST(${field} AS TEXT)) <> ''`).get()?.n
        return {table:table.name,column:column.name,populated}
      }))
    const jsonPaths = {
      contacts: {data:['text','civilPhone','historicalText','shortNumberReviewPending','civilRegularized']},
      atendimento_reference_links: {data:['text']},
      conversation_initialization: {snapshot:['phone']},
      budget_emission_attempts: {snapshot:['atendimento.phone','atendimento.phoneNormalized']},
      budget_versions: {snapshot:['atendimento.phone','atendimento.phoneNormalized']},
    }
    const jsonFields = Object.entries(jsonPaths).flatMap(([table, fields]) => {
      if(!tables.some(item => item.name === table))return []
      return Object.entries(fields).flatMap(([field, paths]) => paths.map(path => {
        const present = db.prepare(`SELECT count(*) AS n FROM ${table}
          WHERE CASE WHEN json_valid(${field}) THEN json_type(${field},?) IS NOT NULL ELSE 0 END`).get('$.'+path)?.n
        return {table,field,path,present}
      }))
    })
    const nestedFields = tables.flatMap(table => table.columns.flatMap(column => {
      if(!/json|^data$|snapshot|payload|^body$|^result$|response|request/i.test(String(column.name)))return []
      const field = quote(column.name)
      return db.prepare(`SELECT lower(j.key) AS key,count(*) AS occurrences
          FROM ${quote(table.name)} AS row,json_tree(CASE WHEN json_valid(row.${field}) THEN row.${field} END) j
          WHERE lower(j.key) IN ('phone','phonenormalized','phonenumber','phonee164','telefone',
            'observedphone','registeredphone','civilphone','historicaltext','remotejid','remotejidalt','pn','lid')
          GROUP BY lower(j.key) ORDER BY lower(j.key)`).all()
        .map(item => ({table:table.name,column:column.name,...item}))
    }))
    const hasV48References = tables.some(item=>item.name==='atendimento_reference_links')
    const atendimento332 = hasV48References?inspectAtendimento332(db):undefined
    const objectCounts=Object.fromEntries(['table','view','index','trigger']
      .map(type=>[type,schema.filter(item=>item.type===type).length]))
    return {version,objectCounts,tables,schema,physicalColumns,jsonFields,nestedFields,atendimento332}
  } finally { db.close() }
}

function difference<T>(before: T[], after: T[], key: (item:T) => string) {
  const a = new Set(before.map(key)), b = new Set(after.map(key))
  return {
    removed:before.filter(item => !b.has(key(item))),
    added:after.filter(item => !a.has(key(item))),
    retained:after.filter(item => a.has(key(item))),
  }
}

const args = process.argv.slice(2)
if(args.length < 1 || args.length > 2 || args.includes(':memory:')) {
  throw Error('Informe um arquivo SQLite isolado, ou os arquivos isolados de origem e destino.')
}
const before = inventory(args[0]!)
if(args.length === 1) console.log(JSON.stringify(before,null,2))
else {
  const after = inventory(args[1]!)
  const columns = (state:typeof before) =>
    state.tables.flatMap(table => table.columns.map(column => [table.name,column.name].join('.')))
  console.log(JSON.stringify({
    schema: difference(before.schema,after.schema,item => [item.type,item.name].join('.')),
    columns: difference(columns(before),columns(after),item => item),
    before,
    after,
  },null,2))
}
