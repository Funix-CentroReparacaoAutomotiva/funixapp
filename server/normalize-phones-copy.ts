import {DatabaseSync} from 'node:sqlite'
import {existsSync,lstatSync} from 'node:fs'
import {resolve} from 'node:path'
import {backupDatabase} from './database.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {planHistoricalDialing,applyHistoricalDialing} from './historical-dialing.ts'

const [sourceArg,targetArg,...extra]=process.argv.slice(2)
if(!sourceArg||extra.length)throw Error('Uso: node server/normalize-phones-copy.ts COPIA_EXISTENTE [COPIA_NOVA]')
const source=resolve(sourceArg),target=targetArg?resolve(targetArg):null
if(!lstatSync(source).isFile()||target&&(target===source||existsSync(target)))throw Error('Use uma origem regular e um destino novo e diferente.')
function verify(db:DatabaseSync){
 const versions=db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row=>Number(row.version))
 const version=versions.length
 if(![25,47].includes(version)||versions.some((v,i)=>v!==i+1)||
   !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='customer_contact_owner_transfer'").get()||
   version===47&&(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_period_contexts'").get()||
     !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contacts'").get()||
     !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='customer_ended_contact_immutable'").get()))
   throw Error('Requer cópia da linhagem cadastral V25 ou V47, sem migração automática.')
 if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)
   throw Error('Cópia com falhas de integridade.')
}
const readOnly=new DatabaseSync(source,{readOnly:true})
try{
 registerCustomerPhoneFunction(readOnly)
 readOnly.exec('BEGIN')
 verify(readOnly)
 const plan=planHistoricalDialing(readOnly)
 if(!target){
   process.stdout.write(JSON.stringify({mode:'preview_only',contacts:plan.entries.length,
      atendimentos:plan.entries.reduce((n,e)=>n+e.atendimentos.length,0),deferred:plan.deferred})+'\n')
 }else{
   // SQLite online backup makes a consistent copy, including committed WAL data.
   // Source is never opened for writing. Do not permit an existing destination.
   await backupDatabase(readOnly,target)
   const db=new DatabaseSync(target)
   try{
     db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;')
     registerCustomerPhoneFunction(db)
     verify(db)
     const result=applyHistoricalDialing(db,plan)
     verify(db)
     process.stdout.write(JSON.stringify({mode:'copy_only',...result})+'\n')
   }finally{db.close()}
 }
}finally{readOnly.close()}
