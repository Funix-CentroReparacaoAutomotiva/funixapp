import {createHash} from 'node:crypto'
import {createReadStream,existsSync,lstatSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {backupDatabase,openDatabase} from './database.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {assertContactOwnerV52Preflight} from './contact-owner-v52-preflight.ts'

const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"'
const version=(db:DatabaseSync)=>Number(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v)
const objects=(db:DatabaseSync)=>db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()
const encode=(value:unknown)=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?{integer:v.toString()}:v instanceof Uint8Array?{blob:Buffer.from(v).toString('hex')}:v)
async function sha(file:string){
 const hash=createHash('sha256')
 for await(const chunk of createReadStream(file))hash.update(chunk)
 return hash.digest('hex')
}
function assertHealthy(db:DatabaseSync){
 if(db.prepare('PRAGMA foreign_key_check').all().length||!db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok'))throw Error('Ensaio: integridade ou FK inválida.')
}
// Compare every persisted table, including SQLite sequences, except the
// appended receipt and the one legacy column explicitly removed by V52.
// Sort on all columns for deterministic streaming without accumulating rows.
function fingerprints(db:DatabaseSync,legacyProjection:boolean,includeCilia:boolean){
 const list=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>String(r.name))
 return Object.fromEntries(list.filter(n=>n!=='schema_migrations'&&(includeCilia||!n.startsWith('cilia_'))).map(n=>{
  const columns=db.prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid').all(n).map(r=>String(r.name)).filter(c=>!(legacyProjection&&n==='contacts'&&c==='entity_id'))
  if(!columns.length)throw Error('Ensaio: tabela sem colunas.')
  const names=columns.map(quote).join(',')
  const stmt=db.prepare('SELECT '+names+' FROM '+quote(n)+' ORDER BY '+columns.map(c=>quote(c)+' COLLATE BINARY').join(','))
  stmt.setReadBigInts(true)
  const hash=createHash('sha256');let rows=0
  for(const row of stmt.iterate()){hash.update(encode(row)).update('\n');rows++}
  return [n,{rows,sha256:hash.digest('hex')}]
 }))
}
function projections(db:DatabaseSync){
 // Stable cadastral projections used by the ownership cutover, not views
 // whose results intentionally depend on the current operational clock.
 return Object.fromEntries(['customer_catalog','customer_channel_contacts','atendimento_principal_identity','eligible_atendimento_contacts'].map(n=>{
  const stmt=db.prepare('SELECT * FROM '+quote(n));stmt.setReadBigInts(true)
  const serialized=stmt.all().map(encode).sort()
  return [n,createHash('sha256').update(JSON.stringify(serialized)).digest('hex')]
 }))
}
const v52Changes=new Set(['contacts','contacts_entity','customer_catalog','customer_channel_contacts',
 'customer_active_channel_update','customer_contact_owner_transfer','customer_ended_contact_immutable','contact_history_owner_update',
 'contact_catalog_owner_insert','contact_catalog_owner_update','contact_catalog_owner_guard'])
const ciliaNames=new Set(['cilia_dictionary_events','cilia_dictionary_signature','cilia_dictionary_immutable_update','cilia_dictionary_immutable_delete',
 'cilia_import_receipts','cilia_import_attendance','cilia_import_immutable_update','cilia_import_immutable_delete','sqlite_autoindex_cilia_import_receipts_1',
 'sqlite_autoindex_cilia_import_receipts_2','sqlite_autoindex_cilia_import_receipts_3','sqlite_autoindex_cilia_import_receipts_4'])
function assertEqual(actual:unknown,expected:unknown,message:string){
 // Do not print row values, paths, IDs or fingerprints in operational logs.
 if(encode(actual)!==encode(expected))throw Error('Ensaio: '+message)
}
export async function rehearseCiliaV53(source:string,expectedSha:string){
 const path=resolve(source)
 if(!/^[0-9a-f]{64}$/.test(expectedSha)||!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink()||
  ['-wal','-shm','-journal'].some(s=>existsSync(path+s))||await sha(path)!==expectedSha)
  throw Error('Ensaio: exige snapshot V51 independente, regular, sem sidecars e com SHA-256 conferido.')
 const dir=mkdtempSync(join(tmpdir(),'funix-cilia-v53-rehearsal-'))
 let original:DatabaseSync|undefined
 try{
  original=new DatabaseSync(path,{readOnly:true})
  registerCustomerPhoneFunction(original)
  original.exec('BEGIN')
  if(version(original)!==51)throw Error('Ensaio: origem deve ser V51.')
  assertContactOwnerV52Preflight(original)
  const baseline=fingerprints(original,true,false),baseViews=projections(original),baseSchema=objects(original)
  let previous:unknown
  for(const round of [1,2]){
   const target=join(dir,'round-'+round+'.sqlite')
   await backupDatabase(original,target)
   let db=openDatabase(target,'application')
   try{
    if(version(db)!==51)throw Error('Ensaio: startup avançou V51.')
   }finally{db.close()}
   db=openDatabase(target,52)
   let schema52:ReturnType<typeof objects>
   try{
    assertHealthy(db)
    assertEqual(fingerprints(db,false,false),baseline,'V52 alterou dados preservados.')
    assertEqual(projections(db),baseViews,'V52 alterou projeção cadastral.')
    schema52=objects(db)
    assertEqual(schema52.filter(o=>!v52Changes.has(String(o.name))),baseSchema.filter(o=>!v52Changes.has(String(o.name))),'V52 alterou objeto não previsto.')
   }finally{db.close()}
   db=openDatabase(target,'application')
   try{if(version(db)!==52)throw Error('Ensaio: startup avançou V52.')}finally{db.close()}
   db=openDatabase(target,53)
   try{
    assertHealthy(db)
    assertEqual(fingerprints(db,false,false),baseline,'V53 alterou tabela anterior.')
    assertEqual(projections(db),baseViews,'V53 alterou projeção cadastral.')
    assertEqual(objects(db).filter(o=>!ciliaNames.has(String(o.name))),schema52!,'V53 alterou objeto fora da Cilia.')
    if(version(db)!==53||db.prepare('SELECT count(*) n FROM cilia_dictionary_events').get()?.n!==0||db.prepare('SELECT count(*) n FROM cilia_import_receipts').get()?.n!==0)throw Error('Ensaio: estrutura V53 inesperada.')
    const current={data:fingerprints(db,false,true),schema:objects(db),views:projections(db)}
    if(previous)assertEqual(current,previous,'reexecução não reproduzível.')
    previous=current
   }finally{db.close()}
   db=openDatabase(target,'application')
   try{
    assertHealthy(db)
    if(version(db)!==53)throw Error('Ensaio: startup não abriu V53.')
    assertEqual({data:fingerprints(db,false,true),schema:objects(db),views:projections(db)},previous,'reabertura modificou dados.')
   }finally{db.close()}
  }
  original.exec('COMMIT')
  original.close();original=undefined
  if(await sha(path)!==expectedSha)throw Error('Ensaio: origem modificada.')
  return {sourceVersion:51,targetVersion:53,rounds:2,preservedTables:Object.keys(baseline).length,preservedProjections:Object.keys(baseViews).length,foreignKeyViolations:0,integrityOk:true,sourceUnchanged:true,repeatable:true,ciliaTablesEmpty:true}
 }finally{original?.close();rmSync(dir,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [source,expected,...extra]=process.argv.slice(2)
 if(!source||!expected||extra.length){console.error('Uso: node server/rehearse-cilia-v53.ts SNAPSHOT_V51 SHA256');process.exitCode=2}
 else try{console.log(JSON.stringify(await rehearseCiliaV53(source,expected)))}catch{console.error('Ensaio V53 bloqueado. Nenhuma migração da origem foi autorizada. Consulte diagnóstico em ambiente privado.');process.exitCode=1}
}
