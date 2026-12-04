import {createHash, randomUUID} from 'node:crypto'
import {constants, closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {aiToolsHmlOrigin, aiToolsPath, initAiTools} from '../../server/ai-tools.ts'
import {createApp} from '../../server/app.ts'
import {openDatabase} from '../../server/database.ts'
import {ProductionRepository} from '../../server/production.ts'
import {BudgetRepository} from '../../server/tests/fixtures/budget-renderer.ts'
import {commercialFixture} from '../../server/tests/fixtures/commercial.ts'
import {identifyForProduction, scheduleInput} from '../../server/tests/fixtures/production.ts'

const [, , enable, tokenPath, portArgument] = process.argv
const port = Number(portArgument)
if (enable !== '--synthetic-only' || !tokenPath || !Number.isInteger(port) || port < 1024 || port > 65535 ||
    process.env.NODE_ENV === 'production' || process.env.FUNIX_DATABASE_PATH) {
  throw new Error('Uso em host de teste: piloto-erp.ts --synthetic-only ARQUIVO_PRIVADO PORTA')
}

const tokenFile = openSync(tokenPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
let token: string
try {
  const stats = fstatSync(tokenFile)
  if (!stats.isFile() || (stats.mode & 0o077) || stats.size > 48) throw new Error('Use arquivo privado para o token do piloto.')
  token = readFileSync(tokenFile,'utf8').trim()
} finally {
  closeSync(tokenFile)
}
if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Token dedicado inválido.')

const dir = mkdtempSync(join(tmpdir(),'funix-piloto-mcp-'))
const databasePath = join(dir,'synthetic.sqlite')
const db = openDatabase(databasePath)
try {
  const fixture = commercialFixture(db)
  const id = fixture.at.id
  fixture.atendimentos.update(id,{revision:fixture.at.revision,name:'FUNIX-PILOTO-SINTETICO'})
  identifyForProduction(db,id)
  const budgets = new BudgetRepository(db)
  const input = {scenarioId:fixture.scenario.id,negotiation:{mode:'none'} as const}
  const budget = await budgets.emit(id,{
    ...input,previewToken:budgets.preview(id,input).token,idempotencyKey:randomUUID(),
  })
  new ProductionRepository(db).schedule(id,scheduleInput(db,id,[budget.id]))
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([{
    actor:'qa-mcp-piloto',sha256:createHash('sha256').update(token).digest('hex'),scopes:['read','operate-read','operate-write'],
  }]),{mode:0o600})
  const credentials = initAiTools(db,aiToolsHmlOrigin,databasePath,{mode:'hml'})
  if (!credentials) throw new Error('Falha ao preparar a credencial sintética.')
  const app = createApp({atendimentos:fixture.atendimentos,origin:aiToolsHmlOrigin,aiToolCredentials:credentials,voiceProvider:null})
  const [handle] = app.listeners('request')
  app.removeAllListeners('request')
  app.on('request',(req,res)=>{
    if (req.method !== 'POST' || req.url !== aiToolsPath) {
      res.writeHead(404).end()
      return
    }
    handle?.call(app,req,res)
  })
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  const closed = once(app,'close')
  const stop = () => { app.close(); app.closeAllConnections() }
  const deadline = setTimeout(stop,30*60*1000)
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  console.log(JSON.stringify({environment:'HML-synthetic',fixture:'FUNIX-PILOTO-SINTETICO',freshDatabase:true,port}))
  try { await closed }
  finally {
    clearTimeout(deadline)
    process.off('SIGINT',stop)
    process.off('SIGTERM',stop)
  }
} finally {
  db.close()
  rmSync(dir,{recursive:true,force:true})
}
