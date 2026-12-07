import {createHash} from 'node:crypto'
import {createReadStream,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {backup,DatabaseSync} from 'node:sqlite'
import {pipeline} from 'node:stream/promises'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {migrate} from './migrations.ts'

const examples=[328,329,330,331,332,334,337]
const [source,destination,expected]=process.argv.slice(2)
if(!source||!destination||!expected||!/^[0-9a-f]{64}$/.test(expected)||
    resolve(source)===resolve(destination)||existsSync(destination)){
  console.error('Uso: node server/rehearse-primary-entity-v51.ts COPIA_V50 NOVA_COPIA_V51 SHA256_DA_COPIA_V50')
  process.exit(2)
}
async function sha(filename:string){
  const hash=createHash('sha256')
  await pipeline(createReadStream(filename),hash)
  return hash.digest('hex')
}
const version=(db:DatabaseSync)=>db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version
function fingerprints(db:DatabaseSync){
  const tables=['contacts','entity_registry','atendimento_reference_links','commercial_state','budget_versions',
    'budget_emission_attempts','work_orders','work_order_revisions','atendimento_numbers','chat_messages']
  return Object.fromEntries(tables.map(table=>{
    const hash=createHash('sha256')
    for(const row of db.prepare('SELECT * FROM '+table+' ORDER BY rowid').iterate())
      hash.update(JSON.stringify(row)).update('\n')
    return [table,hash.digest('hex')]
  }))
}
function attribution(db:DatabaseSync){
  return db.prepare(`SELECT n.number,c.contact_id,c.owner_entity_id,c.phone_normalized
    FROM atendimento_numbers n JOIN eligible_atendimento_contacts c USING(atendimento_id)
    WHERE n.number IN (${examples.map(()=>'?').join(',')}) AND c.phone_normalized IS NOT NULL
    ORDER BY n.number,c.contact_id`).all(...examples)
}
try{
  if(await sha(source)!==expected||existsSync(source+'-wal')||existsSync(source+'-journal'))
    throw new Error('A origem deve ser uma cópia V50 conferida, independente e sem journal ou WAL.')
  const original=new DatabaseSync(source,{readOnly:true})
  try{
    if(version(original)!==50)throw new Error('A origem deve estar na V50.')
    registerCustomerPhoneFunction(original)
    const beforeFingerprints=fingerprints(original)
    const oldCount=original.prepare('SELECT count(*) AS total FROM atendimentos WHERE primary_contact_id IS NOT NULL').get()?.total
    await backup(original,destination)
    const working=new DatabaseSync(destination)
    try{
      working.exec('PRAGMA foreign_keys=ON')
      migrate(working,51)
      const afterFingerprints=fingerprints(working)
      const preserved=Object.fromEntries(Object.entries(beforeFingerprints).map(([table,digest])=>[table,digest===afterFingerprints[table]]))
      if(Object.values(preserved).some(value=>!value)||await sha(source)!==expected)
        throw new Error('Falha na conferência de preservação.')
      const candidates=attribution(working)
      const projected=working.prepare(`SELECT n.number,p.contact_id,p.entity_id,p.phone_normalized,p.needs_entity
        FROM atendimento_numbers n JOIN atendimento_principal_identity p ON p.id=n.atendimento_id
        WHERE n.number IN (${examples.map(()=>'?').join(',')})`).all(...examples)
      const cases=examples.map(number=>{
        const chosen=projected.find(row=>row.number===number)
        return {atendimento:number,principalRecuperado:!!chosen?.phone_normalized&&candidates.some(c=>
          c.number===number&&c.contact_id===chosen.contact_id&&c.owner_entity_id===chosen.entity_id&&
          c.phone_normalized===chosen.phone_normalized),requerEscolha:!!chosen?.needs_entity}
      })
      const counts=working.prepare(`SELECT count(*) AS atendimentos,count(entity_id) AS entidadesPrincipais,
        count(contact_id) AS contatosPrincipais,count(phone_normalized) AS telefonesExibidos,
        coalesce(sum(needs_entity),0) AS aguardamEscolha FROM atendimento_principal_identity`).get()
      const affected=working.prepare(`WITH candidates AS (
        SELECT atendimento_id,count(*) AS total,
          sum(funix_customer_phone(phone_normalized) IS NULL) AS excluded
        FROM eligible_atendimento_contacts WHERE phone_normalized IS NOT NULL GROUP BY atendimento_id
      ) SELECT count(*) FILTER (WHERE total=1 AND excluded>0) AS unicosExcluidos,
        count(*) FILTER (WHERE total>1 AND excluded>0) AS multiplosAfetados FROM candidates`).get()
      const integrity=working.prepare('PRAGMA integrity_check').get()?.integrity_check
      const foreignKeyViolations=working.prepare('PRAGMA foreign_key_check').all().length
      const duplicatePhoneGroups=working.prepare(`SELECT count(*) AS total FROM
        (SELECT phone_normalized FROM contacts WHERE ownership_ended_at IS NULL AND phone_normalized IS NOT NULL GROUP BY phone_normalized HAVING count(*)>1)`).get()?.total
      console.log(JSON.stringify({before:50,after:version(working),oldCount,counts,affected,cases,preserved,integrity,foreignKeyViolations,duplicatePhoneGroups},null,2))
      if(integrity!=='ok'||foreignKeyViolations||duplicatePhoneGroups||cases.some(c=>!c.principalRecuperado))process.exitCode=1
    }finally{working.close()}
  }finally{original.close()}
}catch{
  // SQLite errors and diagnostics must not reveal contact values.
  console.error('Ensaio V51 interrompido. Confira a procedência e a integridade da cópia de origem.')
  process.exitCode=1
}
