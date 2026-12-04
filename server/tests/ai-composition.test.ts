import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin, aiToolsPath, aiToolsTokenHeader, initAiTools,authenticateAiTool,executeAiTool} from '../ai-tools.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {createApp} from '../app.ts'
import {openDatabase} from '../database.ts'
import {CommercialRepository} from '../commercial.ts'
import {ScenarioRepository,transaction} from '../scenarios.ts'
import {ComponentRepository} from '../components.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'

test('Operador IA compõe e calcula orçamento com revisão, recibo atômico e preservação do histórico', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'funix-ai-composition-'))
  const database = join(dir, 'synthetic.sqlite')
  const token = randomBytes(32).toString('base64url'), legacy = randomBytes(32).toString('base64url')
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  writeFileSync(join(dir, 'ai-tools.credentials.json'), JSON.stringify([
    {actor: 'qa-compose', sha256: hash(token), scopes: ['read','operate-read','operate-write','delegate'],
      delegation:{id:'qa-composition',operations:['componente.adicionar', 'diagnostico.editar', 'operacoes.listar', 'orcamento.previa', 'peca.adicionar', 'recomendacoes.consultar', 'servico.adicionar', 'servico.editar', 'cenario.criar', 'cenario.editar']}},
    {actor: 'qa-compose-supervisor', sha256: hash(legacy), scopes: ['read','operate-read','operate-write','supervise']},
  ]), {mode: 0o600})
  const db = openDatabase(database)
  const f = commercialFixture(db), at = f.at.id
  const commercial = new CommercialRepository(db), scenarios = new ScenarioRepository(db), components = new ComponentRepository(db)
  const budgets = new BudgetRepository(db)
  const credentials = initAiTools(db, aiToolsHmlOrigin, database, {mode: 'hml'})
  const app = createApp({atendimentos: f.atendimentos, password: 'synthetic-only-password', origin: aiToolsHmlOrigin, aiToolCredentials: credentials})
  try {
    const initial = {scenarioId: f.scenario.id, negotiation: {mode: 'none'}}
    const preview = budgets.preview(at, initial)
    const issued = await budgets.emit(at, {...initial, previewToken: preview.token, idempotencyKey: randomUUID()})
    const originalPdf = budgets.pdf(at, issued.id)
    const oldLine = f.item.services[0]!
    const originalScenario = f.scenario.id
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address === 'object')
    const call = (operation: string, args: unknown, key?: string, credential = token) => fetch(
      'http://127.0.0.1:' + address.port + aiToolsPath,
      {method: 'POST', headers: {'Content-Type': 'application/json', [aiToolsTokenHeader]: credential},
        body: JSON.stringify({operation, arguments: args, idempotencyKey: key})})
    // Exercise the approved worker branch for composition operations outside the routine grant.
    const workerOperations = ['componente.editar','recomendacoes.aplicar','peca.substituir']
    const services={atendimentos:f.atendimentos,production:new ProductionRepository(db),finance:new FinanceRepository(db)}
    const supervisor=authenticateAiTool(legacy,credentials!)
    const success = async (operation: string, args: unknown, key?: string) => {
      if(workerOperations.includes(operation))return transaction(db,()=>executeAiTool(services,supervisor,{operation,arguments:args,idempotencyKey:key},randomUUID(),Date.now,true))
      const res = await call(operation, args, key)
      assert.equal(res.status, 200, operation + ': ' + (res.status !== 200 ? await res.text() : ''))
      return res.json()
    }
    const scope = (scenarioId = originalScenario) => ({atendimentoId: at, scenarioId,
      scenarioRevision: scenarios.list(at).find(s => s.id === scenarioId)!.revision})
    const snapshot = () => ({items: commercial.list(at), scenarios: scenarios.list(at), components: components.list(at)})
    const receipts = () => db.prepare('SELECT * FROM ai_tool_mutations ORDER BY occurred_at, idempotency_key').all()

    const operations = (await success('operacoes.listar', {})).data.operations
    assert.ok(operations.includes('servico.adicionar') && operations.includes('orcamento.previa'))
    for (const op of ['servico.editar','cenario.criar','cenario.editar']) assert.ok(operations.includes(op),op)
    assert.ok(!operations.includes('orcamento.emitir') && !operations.includes('peca.excluir'))
    const before = snapshot()
    assert.equal((await call('peca.adicionar', {...scope(), pieceCodes: ['para_choque_dianteiro']}, randomUUID(), legacy)).status, 403)
    assert.equal((await call('peca.excluir', {atendimentoId: at, id: f.item.id}, randomUUID())).status, 404)
    assert.equal((await call('peca.adicionar', {...scope(), scenarioRevision: 0, pieceCodes: ['para_choque_dianteiro']}, randomUUID())).status, 400)
    assert.deepEqual(snapshot(), before)
    assert.equal(receipts().length, 0)

    const createKey = randomUUID(), args = {...scope(), pieceCodes: ['para_choque_dianteiro']}
    await success('peca.adicionar', args, createKey)
    assert.equal((await success('peca.adicionar', args, createKey)).replayed, true)
    assert.equal(receipts().length, 1)
    const newPiece = commercial.list(at).find(p => p.id !== f.item.id && p.pieceId === commercial.catalogs().items.find(c => c.code === 'para_choque_dianteiro')!.id)!
    assert.ok(newPiece)
    const diagnosis = commercial.saveCatalog({kind: 'diagnostico', name: 'Diagnóstico QA', status: 'validado'})
    const diagnosticArgs = {...scope(), id: newPiece.id, revision: newPiece.revision, fields: {diagnosisId: diagnosis.id, intensity: 'leve', notes: 'QA'}}
    await success('diagnostico.editar', diagnosticArgs, randomUUID())
    let piece = commercial.list(at).find(p => p.id === newPiece.id)!
    assert.equal(piece.diagnosisId, diagnosis.id)
    assert.equal(piece.notes, 'QA')
    assert.equal((await call('diagnostico.editar', {...diagnosticArgs, ...scope()}, randomUUID())).status, 409)
    const unchanged = snapshot()
    assert.equal((await call('diagnostico.editar', {...scope(), id: piece.id, revision: piece.revision, fields: {services: []}}, randomUUID())).status, 400)
    assert.deepEqual(snapshot(), unchanged)

    await success('servico.adicionar', {...scope(), id: piece.id, revision: piece.revision,
      fields: {serviceId: f.service.id, dimensionId: f.dimension.id, quantity: '1'}}, randomUUID())
    piece = commercial.list(at).find(p => p.id === newPiece.id)!
    const line = piece.services[0]!
    const secondService = commercial.saveCatalog({kind: 'servico', name: 'Outro serviço QA', status: 'validado'})
    await success('servico.adicionar', {...scope(), id: piece.id, revision: piece.revision,
      fields: {serviceId: secondService.id, enabled: false, notes: 'Opcional'}}, randomUUID())
    piece = commercial.list(at).find(p => p.id === newPiece.id)!
    const untouched = piece.services.find(s => s.id !== line.id)!
    await success('servico.editar', {...scope(), id: piece.id, revision: piece.revision,
      fields: {id: line.id, quantity: '2'}}, randomUUID())
    piece = commercial.list(at).find(p => p.id === newPiece.id)!
    assert.equal(piece.services.find(s => s.id === line.id)!.quantity, '2')
    assert.deepEqual(piece.services.find(s => s.id === untouched.id), untouched)
    assert.deepEqual(commercial.list(at).find(p => p.id === f.item.id)!.services[0], oldLine)
    const duplicate = {...scope(), id: piece.id, revision: piece.revision, fields: {serviceId: f.service.id, dimensionId: f.dimension.id}}
    assert.equal((await call('servico.adicionar', duplicate, randomUUID())).status, 409)

    const component = (await success('componente.adicionar', {...scope(), fields: {pieceId: piece.id, name: 'Componente QA', manualPrice: '10'}}, randomUUID())).data.item
    await success('componente.editar', {...scope(), id: component.id, revision: component.revision, fields: {quantity: '2'}}, randomUUID())
    const savedComponent = components.list(at).find(c => c.id === component.id)!
    assert.equal(savedComponent.quantity, '2')
    assert.equal(savedComponent.manualPrice, '10')

    const current = scenarios.list(at).find(s => s.id === originalScenario)!
    const alternative = (await success('cenario.criar', {atendimentoId: at, compositionRevision: f.pricing.settings(at).revision,
      name: 'Alternativa QA', duplicateFrom: current.id, sourceRevision: current.revision}, randomUUID())).data
    const beforeSharedEdit = snapshot(), beforeSharedReceipts = receipts().length
    const sharedEdit = {...scope(alternative.id), id: piece.id, revision: piece.revision, fields: {id: line.id, quantity: '3'}}
    const rejectedShared = await call('servico.editar', sharedEdit, randomUUID())
    assert.equal(rejectedShared.status,409)
    assert.equal((await rejectedShared.json()).error.code,'AI_COMPOSITION_REVIEW_REQUIRED')
    assert.deepEqual(snapshot(),beforeSharedEdit)
    assert.equal(receipts().length,beforeSharedReceipts)
    await success('cenario.editar', {atendimentoId: at, id: alternative.id, revision: alternative.revision,
      fields: {serviceFlags: {[line.id]: false}, componentFlags: {[component.id]: false}}}, randomUUID())
    assert.equal(scenarios.list(at).find(s => s.id === alternative.id)!.serviceFlags[line.id], false)
    assert.equal(scenarios.list(at).find(s => s.id === current.id)!.serviceFlags[line.id], true)
    assert.equal(components.list(at).length, 1)
    assert.equal(commercial.list(at).find(p => p.id === newPiece.id)!.services.length, 2)

    const beforePreview = snapshot(), beforeReceipts = receipts().length
    const simulated = (await success('orcamento.previa', {atendimentoId: at, scenarioId: originalScenario})).data
    assert.deepEqual(simulated, budgets.preview(at, initial))
    assert.equal(simulated.snapshot.calculation.total, '540.25')
    assert.deepEqual(snapshot(), beforePreview)
    assert.equal(receipts().length, beforeReceipts)
    assert.deepEqual(budgets.get(at, issued.id), issued)
    assert.deepEqual(budgets.pdf(at, issued.id), originalPdf)

    // Recommendations remain explicitly selected and use the approved rule engine.
    const secondDimension = commercial.saveCatalog({kind: 'dimensao', name: 'Dimensão QA', serviceId: secondService.id, status: 'validado'})
    const thirdService = commercial.saveCatalog({kind: 'servico', name: 'Recomendado QA', status: 'validado'})
    const thirdDimension = commercial.saveCatalog({kind: 'dimensao', name: 'Dimensão recomendada QA', serviceId: thirdService.id, status: 'validado'})
    const rule = randomUUID()
    db.prepare(`INSERT INTO diagnosis_recommendations
      (id,source_table,source_row_id,diagnosis_id,intensity,service_id,dimension_id,selected_by_default,status)
      VALUES (?,?,?,?,?,?,?,0,'valid')`).run(rule,'synthetic',rule,diagnosis.id,'leve',thirdService.id,thirdDimension.id)
    assert.ok(secondDimension.id)
    assert.equal((await success('recomendacoes.consultar', {diagnosisId: diagnosis.id, intensity: 'leve'})).data.items[0].id, rule)
    const recommendation = {...scope(), id: piece.id, revision: piece.revision, ruleIds: [rule]}
    const recommended = (await success('recomendacoes.aplicar', recommendation, randomUUID())).data
    assert.equal(recommended.created.length, 1)
    assert.equal(recommended.item.services.length, 3)
    const replacement = commercial.catalogs().items.find(c => c.code === 'para_choque_traseiro')!
    const originalServices = recommended.item.services
    await success('peca.substituir', {atendimentoId: at, id: piece.id, revision: recommended.item.revision, pieceId: replacement.id,
      compositionRevision: f.pricing.settings(at).revision, scenarios: scenarios.list(at).map(s => ({id: s.id, revision: s.revision}))}, randomUUID())
    const replaced = commercial.list(at).find(p => p.id === piece.id)!
    assert.equal(replaced.pieceId, replacement.id)
    assert.deepEqual(replaced.services, originalServices)
    assert.equal(components.list(at).find(c => c.id === component.id)!.pieceId, piece.id)
    assert.deepEqual(budgets.get(at, issued.id), issued)
    assert.deepEqual(budgets.pdf(at, issued.id), originalPdf)

    // If inserting the audit receipt fails after mutation, the underlying repository writes must roll back.
    db.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON ai_tool_mutations BEGIN SELECT RAISE(ABORT, 'synthetic'); END")
    const beforeFailure = snapshot(), receiptsBeforeFailure = receipts().length
    await assert.rejects(success('componente.editar', {...scope(), id: savedComponent.id, revision: savedComponent.revision,
      fields: {quantity: '3'}}, randomUUID()))
    assert.deepEqual(snapshot(), beforeFailure)
    assert.equal(receipts().length, receiptsBeforeFailure)
    db.exec('DROP TRIGGER synthetic_audit_failure')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.ok(receipts().every(row => row.actor === (workerOperations.includes(String(row.operation)) ? 'qa-compose-supervisor' : 'qa-compose')))
    const entry = receipts().find(row => row.operation === 'servico.editar')!
    const receipt = JSON.parse(String(entry.change_json))
    assert.equal(receipt.delegationId,'qa-composition')
    const audit = receipt.change
    assert.ok(audit.items.some((item: {id: string}) => item.id === piece.id))
    assert.ok(audit.scenarios.length > 0)

    const party = JSON.stringify({id: null, text: 'Sintético'})
    db.prepare(`INSERT INTO production_experiences (id, atendimento_id, customer_json, vehicle_json, payer_json, scheduled_entry, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(randomUUID(),at,party,party,party,'2027-01-06','2027-01-01','2027-01-01')
    const protectedState = snapshot(), protectedReceipts = receipts().length
    await assert.rejects(success('componente.editar', {...scope(), id: savedComponent.id, revision: savedComponent.revision, fields: {quantity: '4'}}, randomUUID()),{status:409})
    assert.deepEqual(snapshot(), protectedState)
    assert.equal(receipts().length, protectedReceipts)
  } finally {
    if (app.listening) {app.close(); await once(app, 'close')}
    db.close()
    rmSync(dir, {recursive: true, force: true})
  }
})
