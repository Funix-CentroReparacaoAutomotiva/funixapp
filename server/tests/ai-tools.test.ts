import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin, aiToolsPath, aiToolsTokenHeader, initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {openDatabase} from '../database.ts'

test('Ferramentas IA HML preservam autorização, recibos e registros após reiniciar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'funix-ai-tools-'))
  const database = join(dir, 'synthetic.sqlite')
  const credentialsFile = join(dir, 'ai-tools.credentials.json')
  const readToken = randomBytes(32).toString('base64url')
  const writeToken = randomBytes(32).toString('base64url')
  const credential = (actor: string, token: string, scope: 'read' | 'write') =>
    ({actor, sha256: createHash('sha256').update(token).digest('hex'), scopes: [scope]})
  const operatorToken = randomBytes(32).toString('base64url')
  const operator = {...credential('qa-operator', operatorToken, 'read'), scopes: ['read', 'operate']}
  const editKey = randomUUID()
  const reader = credential('qa-read', readToken, 'read')
  const writer = credential('qa-write', writeToken, 'write')
  writeFileSync(credentialsFile, JSON.stringify([reader, writer, operator]), {mode: 0o600})
  const password = 'synthetic-operator-password'
  const id = randomUUID()
  const atKey = randomUUID()
  const titleKey = randomUUID()
  const scheduledEntry = '2027-01-06T10:30'
  const createInput = {phone: '+5511000000000', name: 'Atendimento sintético #362'}
  const titleInput = {kind: 'receivable', amountCents: 19991, counterparty: 'Cliente sintético', description: 'Teste #362', dueDate: '2027-01-18'}
  let atendimentoId = ''
  let titleId = ''
  let scheduledAt = ''

  async function run(phase: (request: typeof fetch, call: (token: string, operation: string, args: unknown, key?: string) => Promise<Response>) => Promise<void>, seed: boolean) {
    const db = openDatabase(database)
    const repo = new AtendimentoRepository(db)
    const app = createApp({atendimentos: repo, password, origin: aiToolsHmlOrigin, aiToolCredentials: initAiTools(db, aiToolsHmlOrigin, database, {mode: 'hml'})})
    try {
      if (seed) {
        assert.equal(initAiTools(db, 'https://app.funix.com.br', database), undefined)
        scheduledAt = repo.create({name: 'XP sintética', phone: '+5511000000001'}).id
        const party = JSON.stringify({id: null, text: 'Referência sintética'})
        db.prepare(`INSERT INTO production_experiences
          (id, atendimento_id, customer_json, vehicle_json, payer_json, scheduled_entry, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(id, scheduledAt, party, party, party, '2027-01-05', '2027-01-01', '2027-01-01')
      }
      app.listen(0, '127.0.0.1')
      await once(app, 'listening')
      const address = app.address()
      assert(address && typeof address === 'object')
      const request: typeof fetch = (path, init) => fetch('http://127.0.0.1:' + address.port + path, init)
      await phase(request, (token, operation, args, key) => request(aiToolsPath, {
        method: 'POST', headers: {'Content-Type': 'application/json', [aiToolsTokenHeader]: token},
        body: JSON.stringify({operation, arguments: args, idempotencyKey: key}),
      }))
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      if (app.listening) {
        app.close()
        await once(app, 'close')
      }
      db.close()
    }
  }

  try {
    await run(async (request, call) => {
      assert.equal((await call('', 'atendimento.consultar', {id: scheduledAt})).status, 401)
      assert.equal((await call(randomBytes(32).toString('base64url'), 'atendimento.consultar', {id: scheduledAt})).status, 401)
      assert.equal((await call(readToken, 'atendimento.criar', createInput, atKey)).status, 403)
      assert.equal((await call(writeToken, 'financeiro.consultar', {})).status, 403)
      assert.equal((await call(writeToken, 'titulo.pagar', {}, randomUUID())).status, 404)
      assert.equal((await call(writeToken, 'atendimento.criar', createInput)).status, 400)
      assert.equal((await request('/api/financeiro', {headers: {[aiToolsTokenHeader]: readToken}})).status, 401)
      assert.equal((await (await call(readToken, 'atendimento.consultar', {id: scheduledAt})).json()).id, scheduledAt)
      const experience = await (await call(readToken, 'experiencia.consultar', {atendimentoId: scheduledAt})).json()
      assert.equal(experience.id, id)

      const [first, second] = await Promise.all([
        call(writeToken, 'atendimento.criar', createInput, atKey),
        call(writeToken, 'atendimento.criar', {name: createInput.name, phone: createInput.phone}, atKey),
      ])
      const receipts = await Promise.all([first.json(), second.json()])
      atendimentoId = receipts[0].id
      assert.ok(atendimentoId)
      assert.equal(receipts[1].id, atendimentoId)
      assert.equal(receipts.filter(item => item.replayed).length, 1)
      assert.ok(receipts.every(item => item.persisted))
      assert.equal((await call(writeToken, 'atendimento.criar', {...createInput, name: 'Outro'}, atKey)).status, 409)

      // New operator is explicitly scoped; no automatic expansion of existing tokens.
      const beforeEdit = (await (await call(operatorToken, 'atendimento.consultar', {id: atendimentoId})).json()).data
      const edit = {id: atendimentoId, revision: beforeEdit.revision, fields: {purpose: 'commercial', stage: 'morno'}, appendNote: 'Anotação sintética'}
      assert.equal((await call(writeToken, 'atendimento.editar', edit, editKey)).status, 403)
      assert.equal((await call(readToken, 'composicao.consultar', {atendimentoId})).status, 403)
      const ops = (await (await call(operatorToken, 'operacoes.listar', {})).json()).data.operations
      assert.ok(ops.includes('atendimento.editar'))
      assert.ok(!ops.includes('titulo.criar'))
      assert.equal((await call(operatorToken, 'atendimento.excluir', {id: atendimentoId}, randomUUID())).status, 404)
      assert.equal((await call(operatorToken, 'atendimento.editar', {...edit, fields: {closed: true}}, randomUUID())).status, 400)
      assert.equal((await call(operatorToken, 'atendimento.editar', {...edit, fields: {stage: 'rejeitados'}}, randomUUID())).status, 400)
      const scheduledBefore = (await (await call(operatorToken, 'atendimento.consultar', {id: scheduledAt})).json()).data
      const blockedRejection = await call(operatorToken, 'atendimento.editar', {id: scheduledAt, revision: scheduledBefore.revision, fields: {stage: 'rejeitados', explicitRefusal: true, rejectionReason: 'Recusa sintética'}}, randomUUID())
      assert.equal(blockedRejection.status, 409)
      assert.equal((await blockedRejection.json()).error.code, 'AI_EXPERIENCE_PROTECTED')
      const edited = await (await call(operatorToken, 'atendimento.editar', edit, editKey)).json()
      assert.equal(edited.data.stage, 'morno')
      assert.equal(edited.data.notes, 'Anotação sintética')
      assert.equal(edited.data.revision, beforeEdit.revision + 1)
      assert.equal((await (await call(operatorToken, 'atendimento.editar', edit, editKey)).json()).replayed, true)
      assert.equal((await call(operatorToken, 'atendimento.editar', {...edit, appendNote: 'Outro'}, editKey)).status, 409)
      assert.equal((await call(operatorToken, 'atendimento.editar', edit, randomUUID())).status, 409)
      assert.equal((await call(operatorToken, 'catalogo.consultar', {})).status, 200)
      const composition = await (await call(operatorToken, 'composicao.consultar', {atendimentoId})).json()
      assert.ok(composition.data.scenarios.length > 0)
      assert.equal((await call(operatorToken, 'orcamento.listar', {atendimentoId})).status, 200)
      assert.equal((await call(operatorToken, 'orcamento.consultar', {atendimentoId, id: randomUUID()})).status, 404)

      const reschedule = {atendimentoId: scheduledAt, scheduledEntry, expectedAtendimentoRevision: experience.data.atendimentoRevision,
        expectedExperienceRevision: experience.data.experience.revision}
      assert.equal((await call(writeToken, 'agendamento.alterar', {...reschedule, expectedExperienceRevision: 0}, randomUUID())).status, 409)
      const scheduled = await (await call(writeToken, 'agendamento.alterar', reschedule, randomUUID())).json()
      assert.equal(scheduled.data.experience.scheduledEntry, scheduledEntry)
      assert.equal(scheduled.persisted, true)

      const before = await (await call(readToken, 'financeiro.consultar', {})).json()
      assert.equal(before.data.pendingCents.receivable, '0')
      assert.equal((await call(writeToken, 'titulo.criar', {...titleInput, amountCents: 0}, titleKey)).status, 400)
      assert.equal((await call(writeToken, 'titulo.criar', {...titleInput, experienceId: randomUUID()}, titleKey)).status, 404)
      const title = await (await call(writeToken, 'titulo.criar', titleInput, titleKey)).json()
      titleId = title.id
      assert.ok(titleId)
      assert.equal(title.persisted, true)
      const duplicate = await (await call(writeToken, 'titulo.criar', titleInput, titleKey)).json()
      assert.equal(duplicate.id, titleId)
      assert.equal(duplicate.replayed, true)

      writeFileSync(credentialsFile, JSON.stringify([reader]))
      assert.equal((await call(writeToken, 'titulo.criar', titleInput, randomUUID())).status, 401)
      writeFileSync(credentialsFile, JSON.stringify([reader, writer, operator]), {mode: 0o600})
    }, true)

    await run(async (request, call) => {
      const at = await (await call(readToken, 'atendimento.consultar', {id: atendimentoId})).json()
      assert.equal(at.data.name, createInput.name)
      assert.equal(at.data.stage, 'morno')
      assert.equal(at.data.notes, 'Anotação sintética')
      assert.equal((await (await call(readToken, 'atendimento.buscar', {q: createInput.name})).json()).data.total, 1)
      const xp = await (await call(readToken, 'experiencia.consultar', {atendimentoId: scheduledAt})).json()
      assert.equal(xp.data.experience.scheduledEntry, scheduledEntry)
      const title = await (await call(readToken, 'titulo.consultar', {id: titleId})).json()
      assert.equal(title.data.balanceCents, titleInput.amountCents)
      const after = await (await call(readToken, 'financeiro.consultar', {})).json()
      assert.deepEqual(after.data.pendingCents, {receivable: '19991', payable: '0'})
      assert.equal((await (await call(writeToken, 'atendimento.criar', createInput, atKey)).json()).replayed, true)

      const session = await request('/api/session', {method: 'POST',
        headers: {Origin: aiToolsHmlOrigin, 'Content-Type': 'application/json'}, body: JSON.stringify({password})})
      assert.equal(session.status, 200)
      const cookie = session.headers.get('set-cookie')!.split(';')[0]!
      const ui = (path: string) => request(path, {headers: {Cookie: cookie}})
      assert.equal((await (await ui('/api/atendimentos/' + atendimentoId)).json()).id, atendimentoId)
      assert.equal((await (await ui('/api/atendimentos/' + scheduledAt + '/experiencia')).json()).experience.scheduledEntry, scheduledEntry)
      assert.equal((await (await ui('/api/financeiro')).json()).titles[0].id, titleId)
    }, false)

    const db = openDatabase(database)
    try {
      const audit = db.prepare('SELECT actor, operation, record_id, change_json FROM ai_tool_mutations').all()
      assert.equal(audit.length, 4)
      assert.equal(audit.filter(row => row.actor === 'qa-write').length, 3)
      const editAudit = audit.find(row => row.actor === 'qa-operator')!
      assert.equal(editAudit.operation, 'atendimento.editar')
      assert.equal(editAudit.record_id, atendimentoId)
      assert.deepEqual(JSON.parse(String(editAudit.change_json)).fields.stage, {before: 'novo-lead', after: 'morno'})
      assert.deepEqual(JSON.parse(String(audit.find(row => row.record_id === id)!.change_json)),
        {atendimentoId: scheduledAt, before: '2027-01-05', after: scheduledEntry, revision: 2})
    } finally {db.close()}
  } finally {rmSync(dir, {recursive: true, force: true})}
})

test('Operador IA: ambientes explícitos e escopos independentes, produção somente leitura', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'funix-ai-env-'))
  const database = join(dir, 'synthetic.sqlite')
  const hmlFile = join(dir, 'ai-tools.credentials.json')
  const prodFile = join(dir, 'ai-tools.production.credentials.json')
  const prodOrigin = 'https://app.funix.com.br'
  const mk = (actor: string, scopes: string[], environment?: string) => {
    const token = randomBytes(32).toString('base64url')
    return {token, entry: {actor, sha256: createHash('sha256').update(token).digest('hex'), scopes, environment}}
  }
  const reader = mk('qa-reader', ['read','operate-read'], 'hml')
  const writer = mk('qa-writer', ['operate-write'], 'hml')
  const legacy = mk('qa-legacy', ['read','operate'])
  const prod = mk('qa-prod-reader', ['read','operate-read'], 'production')
  const supervised = mk('qa-prod-supervised', ['read','operate-read','operate-write'], 'production')
  const encryptedClient = encryptedTestClient()
  const save = (file: string, entries: unknown[]) => writeFileSync(file, JSON.stringify(entries), {mode: 0o600})
  save(hmlFile, [reader.entry, writer.entry, legacy.entry])
  save(prodFile, [prod.entry])
  const db = openDatabase(database)
  const repo = new AtendimentoRepository(db)
  try {
    assert.equal(initAiTools(db, aiToolsHmlOrigin, database), undefined)
    assert.equal(initAiTools(db, prodOrigin, database), undefined)
    assert.equal(initAiTools(db, prodOrigin, database, {mode:'hml'}), undefined)
    assert.equal(initAiTools(db, aiToolsHmlOrigin, database, {mode:'production-read',productionOrigin:aiToolsHmlOrigin}), undefined)
    assert.equal(initAiTools(db, prodOrigin, database, {mode:'production-read'}), undefined)
    assert.equal(initAiTools(db, prodOrigin, database, {mode:'production-write',productionOrigin:prodOrigin}), undefined)
    assert.equal(initAiTools(db, 'https://example.invalid', database, {mode:'production-read',productionOrigin:'https://example.invalid'}), undefined)
    assert.equal(initAiTools(db, prodOrigin, ':memory:', {mode:'production-read',productionOrigin:prodOrigin}), undefined)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='ai_tool_mutations'").get()?.n, 0)
    const at = repo.create({name:'Fixture sintética ambiente',phone:'+5511000000099'})
    const run = async (origin: string, credentials: ReturnType<typeof initAiTools>, phase: (call: (token:string, operation:string, args:unknown, key?:string, confirmation?:unknown, encrypt?:boolean)=>Promise<Response>)=>Promise<void>) => {
      const app = createApp({atendimentos:repo,password:'synthetic-operator-password',origin,aiToolCredentials:credentials})
      app.listen(0,'127.0.0.1')
      await once(app,'listening')
      try {
        const address = app.address()
        assert(address && typeof address === 'object')
        await phase((token,operation,args,key,confirmation,encrypt=token===supervised.token&&operation!=='operacoes.listar') => {
          const url='http://127.0.0.1:'+address.port+aiToolsPath
          const headers={'Content-Type':'application/json',[aiToolsTokenHeader]:token}
          const body={operation,arguments:args,idempotencyKey:key,confirmation}
          return encrypt?encryptedClient.send(url,headers,body):fetch(url,{method:'POST',headers,body:JSON.stringify(body)})
        })
      } finally {app.close(); await once(app,'close')}
    }
    const edit = {id:at.id,revision:at.revision,appendNote:'Anotação sintética de teste'}
    await run(aiToolsHmlOrigin,undefined,async call => {
      assert.equal((await call(reader.token,'operacoes.listar',{})).status,404)
    })
    await run(aiToolsHmlOrigin,initAiTools(db,aiToolsHmlOrigin,database,{mode:'hml'}),async call => {
      const catalog = await (await call(reader.token,'operacoes.listar',{})).json()
      assert.ok(catalog.data.contracts.length > 5)
      assert.ok(catalog.data.contracts.every((c:{mode:string})=>c.mode==='read'))
      assert.equal((await call(reader.token,'atendimento.editar',edit,randomUUID())).status,403)
      assert.equal((await call(writer.token,'catalogo.consultar',{})).status,403)
      assert.equal((await call(writer.token,'atendimento.criar',{},randomUUID())).status,403)
      const key = randomUUID()
      const first = await (await call(writer.token,'atendimento.editar',edit,key)).json()
      assert.equal(first.persisted,true)
      const replay = await (await call(writer.token,'atendimento.editar',edit,key)).json()
      assert.equal(replay.replayed,true)
      assert.equal(replay.mutationRequestId,first.mutationRequestId)
      assert.equal((await call(writer.token,'atendimento.editar',edit,randomUUID())).status,409)
      assert.equal((await call(legacy.token,'catalogo.consultar',{})).status,200)
      assert.equal((await call(prod.token,'catalogo.consultar',{})).status,401)
    })
    const count = db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n
    await run(prodOrigin,initAiTools(db,prodOrigin,database,{mode:'production-read',productionOrigin:prodOrigin}),async call => {
      const catalog = await (await call(prod.token,'operacoes.listar',{})).json()
      assert.ok(catalog.data.contracts.every((c:{mode:string,name:string})=>c.mode==='read'&&!c.name.startsWith('conversas.')))
      assert.ok(catalog.data.operations.includes('oficina.patio'))
      assert.equal((await call(prod.token,'oficina.patio',{})).status,200)
      assert.equal((await call(prod.token,'atendimento.editar',edit,randomUUID())).status,403)
      assert.equal((await call(prod.token,'titulo.criar',{},randomUUID())).status,403)
      assert.equal((await call(prod.token,'conversas.listar',{atendimentoId:at.id})).status,403)
      assert.equal((await call(legacy.token,'operacoes.listar',{})).status,401)
      save(prodFile,[{...prod.entry,scopes:['read','operate-read','operate-write']}])
      assert.equal((await call(prod.token,'operacoes.listar',{})).status,401)
      save(prodFile,[legacy.entry])
      assert.equal((await call(legacy.token,'operacoes.listar',{})).status,401)
      save(prodFile,[])
      assert.equal((await call(prod.token,'operacoes.listar',{})).status,401)
    })
    assert.equal(db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n,count)
    assert.equal(repo.get(at.id).notes,'Anotação sintética de teste')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    // Simulated production origin and file, isolated temporary database. No real data or integrations.
    save(prodFile,[supervised.entry])
    assert.equal(initAiTools(db,prodOrigin,database,{mode:'production-read',productionOrigin:prodOrigin}),undefined)
    assert.equal(initAiTools(db,aiToolsHmlOrigin,database,{mode:'production-supervised',productionOrigin:aiToolsHmlOrigin}),undefined)
    assert.equal(initAiTools(db,prodOrigin,database,{mode:'production-supervised'}),undefined)
    const config={mode:'production-supervised',productionOrigin:prodOrigin}
    await run(prodOrigin,initAiTools(db,prodOrigin,database,config),async call=>{
      const catalog=await (await call(supervised.token,'operacoes.listar',{})).json()
      assert.equal(catalog.data.contracts.filter((c:{mode:string})=>c.mode==='read').length,32)
      assert.equal(catalog.data.contracts.filter((c:{mode:string})=>c.mode==='write').length,20)
      assert.ok(catalog.data.operations.includes('tarefas.criar'))
      assert.ok(catalog.data.operations.includes('conversas.listar'))
      assert.ok(catalog.data.operations.includes('conversas.mensagens'))
      const funnelContract=catalog.data.contracts.find((c:{name:string})=>c.name==='funil.listar')
      assert.deepEqual(funnelContract.arguments.stage.enum,['novo-lead','aguardando-dados','em-negociacao','morno','frio','rejeitados'])
      assert.equal(funnelContract.arguments.limit.maximum,50)
      assert.deepEqual(catalog.data.contracts.find((c:{name:string})=>c.name==='conversas.mensagens').requiredArguments,['atendimentoId','conversationId'])
      assert.equal((await call(supervised.token,'atendimento.criar',{},randomUUID(),'user-confirmed')).status,403)
      assert.equal((await call(supervised.token,'peca.substituir',{},randomUUID(),'user-confirmed')).status,403)
      const unavailable=await call(supervised.token,'conversas.listar',{atendimentoId:at.id})
      assert.equal(unavailable.status,503)
      assert.equal((await unavailable.json()).error.code,'AI_CHAT_LOCAL_UNAVAILABLE')
      assert.equal((await call(supervised.token,'conversas.enviar',{atendimentoId:at.id})).status,404)
      assert.equal((await call(supervised.token,'oficina.patio',{})).status,200)
      assert.equal((await call(reader.token,'operacoes.listar',{})).status,401)
      const args={atendimentoId:at.id,fields:{title:'Tarefa sintética supervisão',sector:'Compras'}}
      const key=randomUUID()
      const beforeEncryption=db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n
      const missingEncryption=await call(supervised.token,'tarefas.criar',args,key,'user-confirmed',false)
      assert.equal(missingEncryption.status,400)
      assert.equal((await missingEncryption.json()).error.code,'AI_RESPONSE_ENCRYPTION_REQUIRED')
      assert.equal(db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n,beforeEncryption)
      const plaintextRead=await call(supervised.token,'atendimento.consultar',{id:at.id},undefined,undefined,false)
      assert.equal(plaintextRead.status,400)
      assert.equal((await plaintextRead.json()).error.code,'AI_RESPONSE_ENCRYPTION_REQUIRED')
      const denied=await call(supervised.token,'tarefas.criar',args,key)
      assert.equal(denied.status,403)
      assert.equal((await denied.json()).error.code,'AI_CONFIRMATION_REQUIRED')
      assert.equal((await call(supervised.token,'tarefas.criar',args,key,true)).status,403)
      assert.equal((await call(supervised.token,'tarefas.criar',args,undefined,'user-confirmed')).status,400)
      const first=await (await call(supervised.token,'tarefas.criar',args,key,'user-confirmed')).json()
      assert.equal(first.persisted,true)
      const replay=await (await call(supervised.token,'tarefas.criar',args,key,'user-confirmed')).json()
      assert.equal(replay.replayed,true)
      assert.equal(replay.mutationRequestId,first.mutationRequestId)
      assert.equal((await call(supervised.token,'tarefas.criar',{...args,fields:{title:'Outra tarefa'}},key,'user-confirmed')).status,409)
      const task=await (await call(supervised.token,'tarefas.consultar',{id:first.id})).json()
      assert.equal(task.data.id,first.id)
      assert.equal((await call(supervised.token,'tarefas.editar',{id:first.id,revision:task.data.revision,fields:{status:'approved'}},randomUUID(),'user-confirmed')).status,403)
      // A única nova permissão é a recusa explícita de um atendimento comercial aberto.
      const rejectedAt = repo.create({name:'Fixture recusa supervisionada',phone:'+5511000000088',purpose:'commercial'})
      const reject = {id:rejectedAt.id,revision:rejectedAt.revision,fields:{stage:'rejeitados',explicitRefusal:true,rejectionReason:'Cliente recusou o orçamento (fixture)'}}
      assert.equal((await call(supervised.token,'atendimento.editar',reject,randomUUID())).status,403)
      for (const fields of [
        {stage:'rejeitados'},
        {...reject.fields,explicitRefusal:false},
        {...reject.fields,rejectionReason:'   '},
        {...reject.fields,rejectionReason:'x'.repeat(2001)},
        {stage:'morno',explicitRefusal:true,rejectionReason:'Recusa'},
        {rejectionReason:'Recusa'},
        {closed:true},
      ]) assert.equal((await call(supervised.token,'atendimento.editar',{...reject,fields},randomUUID(),'user-confirmed')).status,400)
      assert.equal(repo.get(rejectedAt.id).revision,rejectedAt.revision)
      assert.equal((await call(supervised.token,'atendimento.editar',{...reject,revision:rejectedAt.revision+1},randomUUID(),'user-confirmed')).status,409)
      const rejectionKey = randomUUID()
      const rejected = await (await call(supervised.token,'atendimento.editar',reject,rejectionKey,'user-confirmed')).json()
      assert.equal(rejected.persisted,true)
      assert.equal(rejected.data.stage,'rejeitados')
      assert.equal(rejected.data.explicitRefusal,true)
      assert.equal(rejected.data.rejectionReason,reject.fields.rejectionReason)
      assert.equal(rejected.data.revision,rejectedAt.revision+1)
      assert.equal((await (await call(supervised.token,'atendimento.editar',reject,rejectionKey,'user-confirmed')).json()).replayed,true)
      const confirmed = await (await call(supervised.token,'atendimento.consultar',{id:rejectedAt.id})).json()
      assert.equal(confirmed.data.stage,'rejeitados')
      assert.equal(confirmed.data.revision,rejectedAt.revision+1)
      const reopening = await call(supervised.token,'atendimento.editar',{id:rejectedAt.id,revision:confirmed.data.revision,fields:{stage:'novo-lead'}},randomUUID(),'user-confirmed')
      assert.equal(reopening.status,409)
      assert.equal((await reopening.json()).error.code,'AI_RECORD_CLOSED')
      assert.equal((await call(supervised.token,'atendimento.editar',{id:rejectedAt.id,revision:confirmed.data.revision,appendNote:'Não permitido'},randomUUID(),'user-confirmed')).status,409)
      const rejectionAudit = db.prepare("SELECT change_json FROM ai_tool_mutations WHERE record_id=? AND operation='atendimento.editar'").get(rejectedAt.id)!
      const rejectionChanges = JSON.parse(String(rejectionAudit.change_json)).fields
      assert.equal(rejectionChanges.stage.after,'rejeitados')
      assert.deepEqual(rejectionChanges.explicitRefusal,{before:false,after:true})
      assert.equal(rejectionChanges.rejectionReason.after,reject.fields.rejectionReason)
      save(prodFile,[{...supervised.entry,scopes:['read','operate-read']}])
      assert.equal((await call(supervised.token,'tarefas.criar',args,randomUUID(),'user-confirmed')).status,403)
      assert.equal((await call(supervised.token,'oficina.patio',{})).status,200)
      save(prodFile,[{...supervised.entry,scopes:['read','operate']}])
      assert.equal((await call(supervised.token,'operacoes.listar',{})).status,401)
      save(prodFile,[])
      assert.equal((await call(supervised.token,'operacoes.listar',{})).status,401)
    })
    assert.equal(db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n,Number(count)+2)
    assert.equal(db.prepare("SELECT count(*) AS n FROM ai_tool_mutations WHERE actor='qa-prod-supervised' AND operation='tarefas.criar'").get()?.n,1)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  } finally {db.close();rmSync(dir,{recursive:true,force:true})}
})
