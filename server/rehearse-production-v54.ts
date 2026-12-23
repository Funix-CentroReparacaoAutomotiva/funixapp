import {ensureR3} from './r3-schema.ts'
import {ensureR2} from './r2-schema.ts'
import {createHash} from 'node:crypto'
import {createReadStream,existsSync,lstatSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {backupDatabase,openDatabase} from './database.ts'
import {migrate} from './migrations.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'

const version=(db:DatabaseSync)=>Number(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v)
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"'
const encode=(value:unknown)=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?{integer:v.toString()}:v instanceof Uint8Array?{blob:Buffer.from(v).toString('hex')}:v)
async function sha(path:string){
 const hash=createHash('sha256')
 for await(const chunk of createReadStream(path))hash.update(chunk)
 return hash.digest('hex')
}
function healthy(db:DatabaseSync){
 if(db.prepare('PRAGMA foreign_key_check').all().length||!db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok'))
  throw Error('V54: integridade ou FK inválida.')
}
const removedTable='commercial_work_orders'
const addedGuards=new Set(['production_technical_physical_entry_guard','production_order_physical_entry_guard'])
function schema(db:DatabaseSync){
 return db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()
  .filter(r=>r.tbl_name!==removedTable&&!addedGuards.has(String(r.name)))
}
function fingerprints(db:DatabaseSync){
 return Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(r=>String(r.name)).filter(n=>n!==removedTable&&n!=='schema_migrations').map(n=>{
   const cols=db.prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid').all(n).map(r=>String(r.name))
   const where=n==='sqlite_sequence'?" WHERE name<>'commercial_work_orders'":""
   const stmt=db.prepare('SELECT '+cols.map(quote).join(',')+' FROM '+quote(n)+where+' ORDER BY '+cols.map(c=>quote(c)+' COLLATE BINARY').join(','))
   stmt.setReadBigInts(true)
   const hash=createHash('sha256');let rows=0
   for(const row of stmt.iterate()){hash.update(encode(row)).update('\n');rows++}
   return [n,{rows,sha256:hash.digest('hex')}]
  }))
}
function same(actual:unknown,expected:unknown,message:string){
 if(encode(actual)!==encode(expected))throw Error('V54: '+message)
}
/** Read-only source, disposable copy only. Never deploy or modify source. */
export async function rehearseProductionV54(source:string,expectedSha:string,expectedCount:number){
 const path=resolve(source)
 if(!/^[0-9a-f]{64}$/.test(expectedSha)||!Number.isSafeInteger(expectedCount)||expectedCount<0||
    !lstatSync(path).isFile()||lstatSync(path).isSymbolicLink()||
    ['-wal','-shm','-journal'].some(s=>existsSync(path+s))||await sha(path)!==expectedSha)
  throw Error('V54: exige snapshot V53 independente, SHA-256 e contagem explícita.')
 const dir=mkdtempSync(join(tmpdir(),'funix-v54-rehearsal-'))
 let original:DatabaseSync|undefined
 try{
  original=new DatabaseSync(path,{readOnly:true})
  registerCustomerPhoneFunction(original)
  original.exec('BEGIN')
  if(version(original)!==53)throw Error('V54: origem deve ser V53.')
  healthy(original)
  const count=Number(original.prepare('SELECT count(*) n FROM commercial_work_orders').get()!.n)
  if(count!==expectedCount)throw Error('V54: contagem de descarte divergente.')
  const before=fingerprints(original),baseSchema=schema(original)
  // Compare all existing objects plus the exact empty, additive R2 and R3 schemas.
  const preservedTables=Object.keys(before).length
  const additions=new DatabaseSync(':memory:')
  try{
   ensureR2(additions)
   ensureR3(additions)
   Object.assign(before,fingerprints(additions))
   baseSchema.push(...schema(additions))
  }finally{additions.close()}
  const ordered=(value:unknown)=>encode(Object.entries(value as object).sort(([a],[b])=>a.localeCompare(b)))
  const sorted=(rows:ReturnType<typeof schema>)=>rows.map(encode).sort()
  for(const round of [1,2]){
   const target=join(dir,'round-'+round+'.sqlite')
   await backupDatabase(original,target)
   let db=openDatabase(target,53)
   try{
    migrate(db,54,undefined,undefined,undefined,undefined,{expectedProvisionalCount:count})
    healthy(db)
    same(ordered(fingerprints(db)),ordered(before),'dados fora do escopo alterados.')
    same(sorted(schema(db)),sorted(baseSchema),'objetos fora do escopo alterados.')
   }finally{db.close()}
   db=openDatabase(target,'application')
   try{
    if(version(db)!==54||db.prepare("SELECT 1 FROM sqlite_schema WHERE name='commercial_work_orders'").get())throw Error('V54: reabertura não confirmou a retirada.')
    healthy(db)
    same(ordered(fingerprints(db)),ordered(before),'reabertura modificou dados.')
    same(sorted(schema(db)),sorted(baseSchema),'reabertura modificou esquema.')
   }finally{db.close()}
  }
  original.exec('COMMIT');original.close();original=undefined
  if(await sha(path)!==expectedSha)throw Error('V54: origem modificada.')
  return {sourceVersion:53,targetVersion:54,rounds:2,removedProvisionalCount:count,preservedTables,sourceUnchanged:true,integrityOk:true,foreignKeyViolations:0}
 }finally{original?.close();rmSync(dir,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [source,expected,count,...extra]=process.argv.slice(2)
 if(!source||!expected||count===undefined||!/^\d+$/.test(count)||extra.length){
  console.error('Uso: node server/rehearse-production-v54.ts SNAPSHOT_V53 SHA256 CONTAGEM_PROVISORIAS');process.exitCode=2
 }else try{console.log(JSON.stringify(await rehearseProductionV54(source,expected,Number(count))))}
 catch{console.error('Ensaio V54 bloqueado. Nenhuma alteração da origem foi autorizada.');process.exitCode=1}
}
