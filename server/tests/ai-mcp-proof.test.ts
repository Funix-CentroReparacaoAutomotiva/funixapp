import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport, StreamableHTTPError} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {startMcpProof} from '../experimental/mcp-proof/server.ts'

const hml = {enabled: true, environment: 'hml'}
const challenge = 'FUNIX-QA-ABC123DEF456'
const write = 'funix_rascunho_alterar'
const read = 'funix_rascunho_consultar'

async function connect(url: URL, token: string) {
  const client = new Client({name: 'funix-proof-test', version: '1.0.0'})
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: {headers: {Authorization: 'Bearer ' + token}},
  }))
  return client
}

test('MCP direto é opt-in e aceita apenas o ambiente sintético HML', async () => {
  await assert.rejects(startMcpProof(), /habilitação explícita/)
  await assert.rejects(startMcpProof({enabled: false, environment: 'hml'}), /habilitação explícita/)
  await assert.rejects(startMcpProof({enabled: true, environment: 'production'}), /habilitação explícita/)
})

test('MCP direto autentica, isola identidades, descobre capacidades e revoga acesso', async t => {
  const proof = await startMcpProof(hml)
  t.after(proof.close)
  for (const token of ['', randomBytes(32).toString('base64url')]) {
    const response = await fetch(proof.url, {method: 'POST', headers: token ? {Authorization: 'Bearer ' + token} : {}})
    assert.equal(response.status, 401)
    assert.equal(await response.text(), '')
  }
  assert.equal((await fetch(proof.url, {method: 'POST', headers: {Origin: 'https://app.funix.com.br'}})).status, 403)

  const reader = await connect(proof.url, proof.reader.token)
  const writer = await connect(proof.url, proof.writer.token)
  t.after(async () => { await reader.close(); await writer.close() })
  assert.deepEqual((await reader.listTools()).tools.map(tool => tool.name), ['funix_desafio', read])
  const tools = (await writer.listTools()).tools
  assert.deepEqual(tools.map(tool => tool.name), ['funix_desafio', read, write])
  assert.equal(tools.find(tool => tool.name === write)?.annotations?.readOnlyHint, false)
  assert.equal(tools.find(tool => tool.name === read)?.annotations?.readOnlyHint, true)
  const echo = await reader.callTool({name: 'funix_desafio', arguments: {challenge}})
  assert.deepEqual(echo.structuredContent, {challenge, fixtureId: proof.reader.fixtureId})
  assert.equal((await reader.callTool({name: 'funix_desafio', arguments: {challenge: 'texto não permitido'}})).isError, true)
  assert.equal((await reader.callTool({name: write, arguments: {}})).isError, true)
  assert.deepEqual((await reader.callTool({name: read, arguments: {id: proof.reader.fixtureId}})).structuredContent,
    {id: proof.reader.fixtureId, revision: 1, state: 'initial'})
  const crossed = await reader.callTool({name: read, arguments: {id: proof.writer.fixtureId}})
  const missing = await reader.callTool({name: read, arguments: {id: randomUUID()}})
  assert.deepEqual(crossed, missing)
  assert.equal((await writer.callTool({name: write, arguments: {
    id: proof.reader.fixtureId, revision: 1, state: 'reviewed', idempotencyKey: randomUUID(),
  }})).isError, true)

  const raw = await fetch(proof.url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + proof.reader.token,
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'funix_desafio', arguments: {challenge}}}),
  })
  assert.equal(raw.headers.get('cache-control'), 'no-store')
  assert.equal(raw.headers.has('mcp-session-id'), false)
  assert.deepEqual((await raw.json()).result.structuredContent, {challenge, fixtureId: proof.reader.fixtureId})
  proof.revoke('proof-reader')
  await assert.rejects(reader.listTools(), error => error instanceof StreamableHTTPError && error.code === 401)
  assert.equal((await writer.listTools()).tools.length, 3)
})

test('MCP direto reutiliza revisão, recibo e idempotência e restaura o rascunho', async t => {
  const proof = await startMcpProof(hml)
  t.after(proof.close)
  const firstClient = await connect(proof.url, proof.writer.token)
  const retryClient = await connect(proof.url, proof.writer.token)
  t.after(async () => { await firstClient.close(); await retryClient.close() })
  const id = proof.writer.fixtureId
  const readState = async () => (await retryClient.callTool({name: read, arguments: {id}})).structuredContent
  const initial = {id, revision: 1, state: 'initial'}
  assert.deepEqual(await readState(), initial)
  const args = {id, revision: 1, state: 'reviewed', idempotencyKey: randomUUID()}
  assert.equal((await firstClient.callTool({name: write, arguments: {...args, confirmation: 'user-confirmed'}})).isError, true)
  const stale = await firstClient.callTool({name: write, arguments: {...args, revision: 2}})
  assert.equal((stale.structuredContent as {code: string}).code, 'VERSION_CONFLICT')
  assert.deepEqual(await readState(), initial)

  // Discard the first HTTP result and repeat from an independent SDK client.
  const discarded = await fetch(proof.url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + proof.writer.token,
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: write, arguments: args}}),
  })
  assert.equal(discarded.status, 200)
  await discarded.body?.cancel()
  const retry = await retryClient.callTool({name: write, arguments: args})
  const receipt = retry.structuredContent as Record<string, unknown>
  assert.equal(receipt.id, id)
  assert.equal(receipt.persisted, true)
  assert.equal(receipt.replayed, true)
  assert.match(String(receipt.mutationRequestId), /^[a-f0-9-]{36}$/)
  const replay = await firstClient.callTool({name: write, arguments: args})
  assert.deepEqual(replay.structuredContent, retry.structuredContent)
  const conflict = await retryClient.callTool({name: write, arguments: {...args, state: 'initial'}})
  assert.equal((conflict.structuredContent as {code: string}).code, 'AI_IDEMPOTENCY_CONFLICT')
  assert.deepEqual(await readState(), {id, revision: 2, state: 'reviewed'})
  const undo = await retryClient.callTool({name: write, arguments: {...args, revision: 2, state: 'initial', idempotencyKey: randomUUID()}})
  assert.equal(undo.isError, false)
  assert.deepEqual(await readState(), {id, revision: 3, state: 'initial'})
})
