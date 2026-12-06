/** Isolated rehearsal on a quiescent offline V47 copy. Never migrate the source. */
import {DatabaseSync} from 'node:sqlite'
import {existsSync,lstatSync,unlinkSync} from 'node:fs'
import {resolve} from 'node:path'
import {backupDatabase} from './database.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {canonicalPhoneCompactionInventory,compactCanonicalContactPhones} from './contact-phone-storage.ts'
import {verifyV19Copy} from '../scripts/verify-v19-copy.ts'
import {separateRegularizedContactPhones} from './contact-phone-regularization.ts'

const args=process.argv.slice(2),separate=args[0]==='--separate-history'
if(separate)args.shift()
const [sourceArg,targetArg,...extra]=args
if(!sourceArg||extra.length||sourceArg.startsWith('--')||targetArg?.startsWith('--'))throw Error('Uso: node server/compact-phones-copy.ts [--separate-history] COPIA_V47_EXISTENTE [COPIA_NOVA]')
const source=resolve(sourceArg),target=targetArg?resolve(targetArg):null
if(!lstatSync(source).isFile()||target&&(target===source||existsSync(target)))throw Error('Use uma origem regular e um destino novo.')
const db=new DatabaseSync(source,{readOnly:true})
let created=false
try{
 registerCustomerPhoneFunction(db)
 db.exec('BEGIN')
 if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)
   throw Error('Origem com falhas de integridade.')
 const inventory=canonicalPhoneCompactionInventory(db)
 if(!target){
   console.log(JSON.stringify({mode:'preview_only',...inventory,...(separate?{separateHistory:true}:{})}))
 }else{
   await backupDatabase(db,target)
   created=true
   const copy=new DatabaseSync(target)
   let compacted:number,regularized=0
   try{
     copy.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;')
     copy.exec('BEGIN IMMEDIATE')
     try{
       const actual=canonicalPhoneCompactionInventory(copy)
       if(JSON.stringify(actual)!==JSON.stringify(inventory))throw Error('Cópia diverge da simulação.')
       compacted=compactCanonicalContactPhones(copy).compacted
       if(compacted!==inventory.eligible)throw Error('Quantidade compactada divergente.')
       if(separate){
         regularized=separateRegularizedContactPhones(copy).regularized
         if(regularized!==inventory.civilRegularizations)throw Error('Quantidade regularizada divergente.')
       }
       copy.exec('COMMIT')
     }catch(error){if(copy.isTransaction)copy.exec('ROLLBACK');throw error}
   }finally{copy.close()}
   const proof=verifyV19Copy(source,target)
   if(proof.contactPhoneCompaction?.compactedContacts!==compacted)throw Error('Prova de preservação divergente.')
   if(separate&&proof.contactPhoneSeparation?.regularizedContacts!==regularized)throw Error('Prova de separação histórica divergente.')
   console.log(JSON.stringify({mode:'copy_only',...inventory,compacted,...(separate?{regularized,separateHistory:true}:{}),verified:true,version:proof.afterVersion}))
 }
}catch(error){
 if(created&&target)unlinkSync(target)
 throw error
}finally{db.close()}
