import {createHash} from 'node:crypto'
import {createReadStream,existsSync,lstatSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {inventoryV51Schema} from './v51-schema-inventory.ts'

async function sha(path:string){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path))hash.update(chunk)
  return hash.digest('hex')
}
function standalone(path:string){
  return lstatSync(path).isFile()&&!['-wal','-journal','-shm'].some(s=>existsSync(path+s))
}
async function main(){
  const [source,expected,report,...extra]=process.argv.slice(2)
  if(!source||!expected||!report||extra.length||!/^[a-f0-9]{64}$/.test(expected)||
    !standalone(source)||existsSync(report)||await sha(source)!==expected)
    throw Error('Use uma cópia regular V51, SHA256 conferido e relatório privado novo.')
  const db=new DatabaseSync(source,{readOnly:true})
  let result:ReturnType<typeof inventoryV51Schema>
  try{
    db.exec('PRAGMA query_only=ON; BEGIN')
    result=inventoryV51Schema(db)
    db.exec('COMMIT')
  }finally{db.close()}
  if(!standalone(source)||await sha(source)!==expected)throw Error('A origem mudou.')
  writeFileSync(report,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
  console.log(JSON.stringify({version:result.version,integrityOk:result.integrityOk,
    foreignKeyViolations:result.foreignKeyViolations,tables:result.tables.length,views:result.views.length,
    unresolvedViews:result.views.filter(v=>!v.resolved).length,
    triggers:result.objects.filter(o=>o.type==='trigger').length,
    indexes:result.objects.filter(o=>o.type==='index').length,foreignKeyColumns:result.foreignKeyEdges.length,
    metrics:result.metrics,codaTables:result.codaTables}))
  if(!result.integrityOk||result.foreignKeyViolations||result.views.some(v=>!v.resolved))process.exitCode=2
}
try{await main()}catch{console.error('Inventário V51 interrompido. Confira a origem, o SHA e o destino privado.');process.exitCode=1}
