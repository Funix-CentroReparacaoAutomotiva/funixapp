import {DatabaseSync} from 'node:sqlite'
import {readFileSync,writeFileSync} from 'node:fs'
import {backupDatabase} from './database.ts'
import {planV51ContactPhones,applyV51ContactPhones} from './recover-v51-contact-phones.ts'

function report(db:DatabaseSync){
  const rows=planV51ContactPhones(db)
  const categories:Record<string,number>={}
  for(const row of rows)categories[row.reason]=(categories[row.reason]??0)+1
  return {contactsWithoutPhone:rows.length,categories,
    atendimentosWithoutPrincipalPhone:db.prepare('SELECT count(*) AS n FROM atendimento_principal_identity WHERE phone_normalized IS NULL').get()?.n}
}

async function main(){
  const [source,destination,approvalFile]=process.argv.slice(2)
  if(source&&destination==='--plan'&&approvalFile&&process.argv.length===5){
    const db=new DatabaseSync(source,{readOnly:true})
    try{
      writeFileSync(approvalFile,JSON.stringify(planV51ContactPhones(db),null,2)+'\n',{flag:'wx',mode:0o600})
      console.log(JSON.stringify({before:report(db),privatePlanWritten:true}))
    }finally{db.close()}
    return
  }
  if(!source||process.argv.length!==3&&process.argv.length!==5||destination&&!approvalFile)
    throw Error('Uso: node server/rehearse-v51-contact-phones.ts ORIGEM_V51 [NOVA_COPIA APROVACAO_JSON | --plan NOVO_ARQUIVO_PRIVADO]')
  const original=new DatabaseSync(source,{readOnly:true})
  let before:ReturnType<typeof report>
  try{
    before=report(original)
    if(destination)await backupDatabase(original,destination)
  }finally{original.close()}
  if(!destination){console.log(JSON.stringify({before}));return}
  const approved:unknown=JSON.parse(readFileSync(approvalFile!,'utf8'))
  if(!Array.isArray(approved)||approved.some(id=>typeof id!=='string')||new Set(approved).size!==approved.length)
    throw Error('A lista de IDs aprovados é inválida.')
  const copy=new DatabaseSync(destination)
  try{
    copy.exec('PRAGMA foreign_keys=ON')
    const applied=applyV51ContactPhones(copy,new Set<string>(approved))
    console.log(JSON.stringify({before,applied,after:report(copy)}))
  }finally{copy.close()}
}
try{await main()}catch{console.error('Ensaio V51 não concluído. Nenhum dado da origem foi escrito.');process.exitCode=1}
