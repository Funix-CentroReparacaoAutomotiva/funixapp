import {DatabaseSync} from 'node:sqlite'
import {readFileSync,writeFileSync} from 'node:fs'
import {backupDatabase} from './database.ts'
import {planV51Recovery,recoveryDigest,applyV51ContactPhones} from './recover-v51-contact-phones.ts'

type Plan=ReturnType<typeof planV51Recovery>
function report(plan:Plan){
  const categories=(rows:readonly Record<string,unknown>[])=>{
    const counts:Record<string,number>={}
    for(const {reason} of rows)counts[String(reason)]=(counts[String(reason)]??0)+1
    return counts
  }
  return {
    schema:plan.schema,
    contactsWithoutPhone:plan.contacts.length,
    entitiesWithoutActiveContact:plan.entities.length,
    atendimentosWithoutPrincipalPhone:plan.atendimentos.length,
    categories:{contacts:categories(plan.contacts),entities:categories(plan.entities),atendimentos:categories(plan.atendimentos)},
  }
}

function approvedIds(value:unknown){
  if(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!id)||new Set(value).size!==value.length)
    throw Error('A lista de IDs aprovados é inválida.')
  return new Set<string>(value)
}

async function main(){
  const [source,destination,file]=process.argv.slice(2)
  if(!source||process.argv.length!==3&&process.argv.length!==5||destination&&!file)
    throw Error('Uso: node server/rehearse-v51-contact-phones.ts ORIGEM_V51_OU_V52 [NOVA_COPIA APROVACAO_JSON | --plan NOVO_ARQUIVO_PRIVADO]')
  if(!destination||destination==='--plan'){
    const db=new DatabaseSync(source,{readOnly:true})
    try{
      db.exec('BEGIN')
      const plan=planV51Recovery(db)
      if(file)writeFileSync(file,JSON.stringify({digest:recoveryDigest(plan),plan},null,2)+'\n',{flag:'wx',mode:0o600})
      console.log(JSON.stringify({before:report(plan),privatePlanWritten:!!file}))
    }finally{db.close()}
    return
  }
  const {digest,contactIds,atendimentoIds}=JSON.parse(readFileSync(file!,'utf8'))
  if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw Error('Digest de aprovação inválido.')
  const contacts=approvedIds(contactIds),atendimentos=approvedIds(atendimentoIds)
  const original=new DatabaseSync(source,{readOnly:true})
  try{await backupDatabase(original,destination)}
  finally{original.close()}
  const copy=new DatabaseSync(destination)
  try{
    copy.exec('PRAGMA foreign_keys=ON')
    const before=report(planV51Recovery(copy))
    const applied=applyV51ContactPhones(copy,contacts,{digest,atendimentoIds:atendimentos})
    console.log(JSON.stringify({before,applied,after:report(planV51Recovery(copy))}))
  }finally{copy.close()}
}
try{await main()}catch{console.error('Ensaio V51/V52 não concluído. Confira schema, digest, IDs aprovados e destino. A origem foi aberta somente para leitura.');process.exitCode=1}
