import {auditedDiscardValues,auditedAtendimentoDecisions,auditedContactTexts,type AuditedAtendimentoDecisions,type AuditedContactTexts} from './v49-audited-discard.ts'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {backupDatabase} from './database.ts'
import {migrate} from './migrations.ts'

async function sha256(path:string) {
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path))hash.update(chunk)
  return hash.digest('hex')
}

async function rehearsal(source:string,destination:string,expected:string) {
  if(await sha256(source)!==expected)throw Error('O SHA-256 da origem diverge do manifesto.')
  const original=new DatabaseSync(source,{readOnly:true})
  let discard:ReadonlyMap<string,string>
  let decisions:AuditedAtendimentoDecisions
  let contactTexts:AuditedContactTexts
  try {
    if(original.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n!==48)
      throw Error('O ensaio exige uma origem V48.')
    discard=auditedDiscardValues(original,expected)
    decisions=auditedAtendimentoDecisions(original,expected)
    contactTexts=auditedContactTexts(original,expected)
    await backupDatabase(original,destination)
  } finally { original.close() }
  const candidate=new DatabaseSync(destination)
  try {
    candidate.exec('PRAGMA foreign_keys=ON')
    if(await sha256(source)!==expected)throw Error('O SHA-256 da origem mudou durante a cópia.')
    const result=migrate(candidate,49,discard,decisions,contactTexts)
    const check=candidate.prepare('PRAGMA integrity_check').get()?.integrity_check
    const violations=candidate.prepare('PRAGMA foreign_key_check').all().length
    if(check!=='ok'||violations)throw Error('Falha na validação da cópia de trabalho.')
    return {migration:result,integrity:check,foreignKeyViolations:violations}
  } finally {
    candidate.close()
    if(await sha256(source)!==expected)throw Error('O SHA-256 da origem mudou durante o ensaio.')
  }
}

const [source,destination,expected]=process.argv.slice(2)
if(!source||!destination||!expected||!/^[a-f0-9]{64}$/.test(expected)||process.argv.length!==5){
  process.stderr.write('Uso: node server/rehearse-contact-phone-v49.ts ORIGEM_V48 NOVA_COPIA SHA256\n')
  process.exitCode=1
}else{
  try{
    console.log(JSON.stringify(await rehearsal(source,destination,expected)))
  }catch(error){
    console.error(error instanceof Error?error.message:'Falha durante o ensaio V49.')
    process.exitCode=1
  }
}
