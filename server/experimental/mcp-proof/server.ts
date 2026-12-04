import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {z} from 'zod'
import {aiToolsHmlOrigin, authenticateAiTool, executeAiTool, initAiTools} from '../../ai-tools.ts'
import type {proofOAuth} from './oauth.ts'
import type {Credential} from '../../ai-tools.ts'
import {AtendimentoRepository} from '../../atendimentos.ts'
import {openDatabase} from '../../database.ts'
import {ServiceError} from '../../errors.ts'
import {FinanceRepository} from '../../finance.ts'
import {ProductionRepository} from '../../production.ts'

const initialReason = 'Rascunho sintético'
const reasons = {initial: initialReason, reviewed: 'Rascunho sintético revisado'}
const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)

function result(data: Record<string, unknown>, isError = false) {
  return {content: [{type: 'text' as const, text: JSON.stringify(data)}], structuredContent: data, isError}
}

function registerTools(credential: Credential, fixtureId: string, services: Parameters<typeof executeAiTool>[0], stillGranted: () => boolean) {
  const mcp = new McpServer({name: 'funixerp-mcp-proof', version: '0.1.0'})
  const guard = (operation: () => Record<string, unknown>) => {
    if (!stillGranted()) return result({code: 'PROOF_REVOKED', message: 'A concessão foi revogada.'}, true)
    try { return result(operation()) }
    catch (error) {
      if (error instanceof ServiceError && error.code === 'VERSION_CONFLICT') {
        return result({code: error.code, message: 'Consulte a revisão atual da fixture.'}, true)
      }
      if (error instanceof ServiceError && error.code === 'AI_IDEMPOTENCY_CONFLICT') {
        return result({code: error.code, message: 'Reutilize a chave somente para o mesmo comando.'}, true)
      }
      return result({code: 'PROOF_FAILED', message: 'Consulte a fixture antes de tentar novamente.'}, true)
    }
  }
  const checkFixture = (id: string) => id === fixtureId
  const unavailable = () => result({code: 'FIXTURE_UNAVAILABLE', message: 'Use o ID da fixture da sua concessão.'}, true)

  mcp.registerTool('funix_desafio', {
    description: 'Ecoa um desafio sintético e informa o ID da fixture concedida.',
    inputSchema: z.strictObject({challenge: z.string().regex(/^FUNIX-QA-[A-Z0-9]{12}$/)}),
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, ({challenge}) => guard(() => ({challenge, fixtureId})))

  mcp.registerTool('funix_rascunho_consultar', {
    description: 'Consulta a revisão e o estado do rascunho sintético concedido.',
    inputSchema: z.strictObject({id: uuid}),
    annotations: {readOnlyHint: true, openWorldHint: false},
  }, ({id}) => checkFixture(id) ? guard(() => {
    const response = executeAiTool(services, credential, {operation: 'atendimento.consultar', arguments: {id}}, randomUUID(), Date.now)
    const data = response.data as {revision: number, reason: string}
    return {id, revision: data.revision, state: data.reason === initialReason ? 'initial' : 'reviewed'}
  }) : unavailable())

  if (credential.scopes.includes('operate-write')) {
    mcp.registerTool('funix_rascunho_alterar', {
      description: 'Altera ou restaura o motivo do rascunho sintético. Requer a revisão atual e uma chave de idempotência.',
      inputSchema: z.strictObject({id: uuid, revision: z.number().int().min(1), state: z.enum(['initial', 'reviewed']), idempotencyKey: uuid}),
      annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false},
    }, ({id, revision, state, idempotencyKey}) => checkFixture(id) ? guard(() => {
      const response = executeAiTool(services, credential, {
        operation: 'atendimento.editar', arguments: {id, revision, fields: {reason: reasons[state]}}, idempotencyKey,
      }, randomUUID(), Date.now)
      if (!('persisted' in response) || response.persisted !== true ||
          !('replayed' in response) || typeof response.replayed !== 'boolean' ||
          !('mutationRequestId' in response) || typeof response.mutationRequestId !== 'string') {
        throw new Error('Recibo inválido')
      }
      return {id, persisted: true, replayed: response.replayed, mutationRequestId: response.mutationRequestId}
    }) : unavailable())
  }
  return mcp
}

// Entry point for the synthetic test harness only. The application never imports it.
export async function startMcpProof(options?: {enabled: boolean, environment: string, oauth?: ReturnType<typeof proofOAuth>, port?: number}) {
  if (!options?.enabled || options.environment !== 'hml' || process.env.NODE_ENV === 'production') {
    throw new Error('A prova exige habilitação explícita, HML e execução fora de produção.')
  }

  const {oauth} = options
  const directory = mkdtempSync(join(tmpdir(), 'funix-mcp-proof-'))
  const databasePath = join(directory, 'synthetic.sqlite')
  const credentialPath = join(directory, 'ai-tools.credentials.json')
  const db = openDatabase(databasePath)
  const atendimentos = new AtendimentoRepository(db)
  const services = {atendimentos, finance: new FinanceRepository(db), production: new ProductionRepository(db)}
  const grants = new Map<string, {fixtureId: string, credential: Credential}>()
  const saveGrants = () => writeFileSync(credentialPath, JSON.stringify([...grants.values()].map(grant => grant.credential)), {mode: 0o600})
  const grant = (actor: string, phone: string, scopes: Credential['scopes']) => {
    const token = randomBytes(32).toString('base64url')
    const fixtureId = atendimentos.create({phone, name: 'Fixture MCP', reason: initialReason}).id
    grants.set(actor, {fixtureId, credential: {actor, sha256: createHash('sha256').update(token).digest('hex'), scopes, environment: 'hml'}})
    return {token, fixtureId}
  }

  const app = createServer()
  const close = async () => {
    try {
      if (app.listening) await new Promise<void>((resolve, reject) => {
        app.close(error => error ? reject(error) : resolve())
        app.closeAllConnections()
      })
    } finally {
      db.close()
      rmSync(directory, {recursive: true, force: true})
    }
  }
  try {
    const writer = grant('proof-writer', '+5511000000001', ['read', 'operate-write'])
    const reader = grant('proof-reader', '+5511000000002', ['read'])
    oauth?.grants.forEach((entry, index) => {
      grant(entry.actor, '+55110000000' + String(index + 10), entry.write ? ['read', 'operate-write'] : ['read'])
    })
    saveGrants()
    const credentials = initAiTools(db, aiToolsHmlOrigin, databasePath, {mode: 'hml'})
    if (!credentials) throw new Error('Inicialização da credencial sintética falhou.')

    app.on('request', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      const address = app.address()
      if (!address || typeof address === 'string' || (req.headers.host !== `127.0.0.1:${address.port}` && (!oauth || req.headers.host !== oauth.host)) || req.headers.origin !== undefined) {
        res.writeHead(403).end()
        return
      }
      if (oauth && req.method === 'GET' && req.url === oauth.metadataPath) {
        res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(oauth.metadata))
        return
      }
      if (req.url !== '/mcp') {
        res.writeHead(404).end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, {Allow: 'POST'}).end()
        return
      }
      let actor: string | undefined
      try {
        const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(req.headers.authorization ?? '')?.[1]
        if (token) actor = oauth ? await oauth.actor(token) : authenticateAiTool(token, credentials).actor
        if (!actor || !grants.has(actor)) throw new Error('Credencial indisponível.')
      } catch {
        res.writeHead(401, {'WWW-Authenticate': oauth?.challenge ?? 'Bearer'}).end()
        return
      }
      const grant = grants.get(actor)
      if (!grant) {
        res.writeHead(403).end()
        return
      }
      const credential = grant.credential
      const mcp = registerTools(credential, grant.fixtureId, services, () => grants.has(credential.actor))
      const transport = new StreamableHTTPServerTransport({enableJsonResponse: true})
      res.once('close', () => { void mcp.close() })
      try {
        await mcp.connect(transport)
        await transport.handleRequest(req, res)
      } catch {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolve, reject) => {
      app.once('error', reject)
      app.listen(options.port ?? 0, '127.0.0.1', () => {
        app.off('error', reject)
        resolve()
      })
    })
    const address = app.address()
    if (!address || typeof address === 'string') throw new Error('Endereço de loopback indisponível.')
    return {
      url: new URL(`http://127.0.0.1:${address.port}/mcp`), writer, reader, close,
      revoke(actor: string) {
        grants.delete(actor)
        saveGrants()
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
