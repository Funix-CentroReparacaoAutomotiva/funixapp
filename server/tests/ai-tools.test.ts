import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin,authenticateAiTool,initAiTools} from '../ai-tools.ts'
import {openDatabase} from '../database.ts'

for (const environment of ['hml','production'] as const) test('Identidades MCP isoladas em arquivo misto: '+environment,()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-mcp-credentials-'))
  const database=join(dir,'synthetic.sqlite'),db=openDatabase(database)
  const prod=environment==='production'
  const origin=prod?'https://app.funix.com.br':aiToolsHmlOrigin
  const file=join(dir,prod?'ai-tools.production.credentials.json':'ai-tools.credentials.json')
  const config={mode:prod?'production-supervised':'hml',productionOrigin:origin}
  const make=(actor:string,scopes:string[],env:string=environment)=>{
    const token=randomBytes(32).toString('base64url')
    return {token,entry:{actor,scopes,environment:env,sha256:createHash('sha256').update(token).digest('hex')}}
  }
  const legacy=make('qa-rotina',['read','operate'])
  const oldProduction=make('qa-antigo',['read','operate-read','operate-write'])
  const routine=make('qa-rotina',['read','operate-read','delegate'])
  const supervisor=make('qa-supervisor',['read','operate-read','operate-write','supervise'])
  const wrongEnvironment=make('qa-supervisor',['operate-write','supervise'],prod?'hml':'production')
  const both=make('qa-misto',['read','operate-write','delegate','supervise'])
  const grant={...routine.entry,delegation:{id:'qa-grant',operations:['operacoes.listar']}}
  const entries=[null,legacy.entry,oldProduction.entry,grant,supervisor.entry,wrongEnvironment.entry,both.entry]
  const save=(values:unknown[])=>writeFileSync(file,JSON.stringify(values),{mode:0o600})
  try{
    save(entries)
    assert.equal(initAiTools(db,origin,database),undefined)
    assert.equal(initAiTools(db,'https://example.invalid',database,config),undefined)
    assert.equal(initAiTools(db,origin,database,{...config,mode:'production-read'}),undefined)
    const credentials=initAiTools(db,origin,database,config)
    assert.ok(credentials)
    assert.equal(authenticateAiTool(routine.token,credentials).actor,'qa-rotina')
    assert.equal(authenticateAiTool(supervisor.token,credentials).actor,'qa-supervisor')
    for (const identity of [legacy,oldProduction,wrongEnvironment,both])
      assert.throws(()=>authenticateAiTool(identity.token,credentials),{status:401})
    save([supervisor.entry])
    assert.throws(()=>authenticateAiTool(routine.token,credentials),{status:401})
    assert.equal(authenticateAiTool(supervisor.token,credentials).actor,'qa-supervisor')
    save([...entries,{...supervisor.entry,actor:'qa-outro'}])
    assert.throws(()=>authenticateAiTool(supervisor.token,credentials),{status:401})
    assert.equal(authenticateAiTool(routine.token,credentials).actor,'qa-rotina')
    save([...entries,{...grant,sha256:'0'.repeat(64)}])
    assert.throws(()=>authenticateAiTool(routine.token,credentials),{status:401})
    assert.equal(authenticateAiTool(supervisor.token,credentials).actor,'qa-supervisor')
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
