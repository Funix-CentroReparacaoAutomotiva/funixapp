// Run under the authorized ERP account against the installed file paths.
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'

const [databasePath,credentialsPath]=process.argv.slice(2)
if(!databasePath||!credentialsPath){
  console.error('Uso: node deploy/funix-ai-audit.mjs BANCO_SQLITE ARQUIVO_CREDENCIAIS')
  process.exit(2)
}
try {
  const entries=JSON.parse(readFileSync(credentialsPath,'utf8'))
  if(!Array.isArray(entries))throw new Error()
  const identities=entries.map(entry=>{
    const scopes=Array.isArray(entry?.scopes)?entry.scopes:[]
    const profiles=scopes.filter(scope=>scope==='delegate'||scope==='supervise')
    return {
      actor:typeof entry?.actor==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(entry.actor)?entry.actor:null,
      profile:profiles.length===1?profiles[0]:'revisar',
    }
  })
  const db=new DatabaseSync(databasePath,{readOnly:true})
  try{
    db.exec('BEGIN')
    const has=table=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
    const humanApprovals=has('ai_batch_human_approvals')
    const batches=has('ai_batches')?db.prepare(`
      SELECT b.actor, b.state, ${has('ai_batch_human_approvals')?
        `CASE WHEN h.batch_id IS NULL THEN 'sem-registro'
              WHEN h.plan_digest=b.plan_digest AND h.approved_at=b.approved_at
                AND h.session_digest IS NOT NULL AND h.request_id IS NOT NULL THEN 'aprovado'
              ELSE 'sem-aprovacao' END` : "'sem-registro'"} AS evidence,
        COUNT(*) AS batches,
        SUM((SELECT COUNT(*) FROM ai_batch_actions a WHERE a.batch_id=b.id AND a.state='pending')) AS pending,
        SUM((SELECT COUNT(*) FROM ai_batch_actions a WHERE a.batch_id=b.id AND a.state='applied')) AS applied,
        SUM((SELECT COUNT(*) FROM ai_batch_actions a WHERE a.batch_id=b.id AND a.state='pending' AND a.lease_expires > unixepoch()*1000)) AS leased
      FROM ai_batches b
      ${humanApprovals?'LEFT JOIN ai_batch_human_approvals h ON h.batch_id=b.id':''}
      WHERE b.state IN ('draft','queued','blocked')
      GROUP BY b.actor,b.state,evidence ORDER BY b.actor,b.state,evidence
    `).all():[]
    const mutations=has('ai_tool_mutations')?db.prepare(`
      SELECT actor,operation,COUNT(*) AS mutations,MAX(occurred_at) AS lastMutation
      FROM ai_tool_mutations GROUP BY actor,operation ORDER BY actor,operation
    `).all():[]
    console.log(JSON.stringify({identities,batches,mutations},null,2))
  }finally{db.close()}
}catch{
  console.error('Falha na auditoria de metadados. Confira caminhos, acesso de leitura e esquema no host.')
  process.exitCode=1
}
