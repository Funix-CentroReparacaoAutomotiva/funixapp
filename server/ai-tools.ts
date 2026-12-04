import {discoverAiDocuments} from './ai-documents.ts'
import {describeAiInventory} from './ai-inventory.ts'
import {validDelegation, delegatedInputAllowed, routineWrites, delegatedDocumentOperations, type Delegation} from './ai-delegation.ts'
import {executeAiYardWrite, reconcileAiYard, yardBatchOperations, yardBudgetEmission} from './ai-yard.ts'
import {createHash, randomUUID, timingSafeEqual} from 'node:crypto'
import {closeSync, constants, fstatSync, openSync, readSync} from 'node:fs'
import {dirname, join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {AtendimentoRepository} from './atendimentos.ts'
import type {FinanceRepository} from './finance.ts'
import type {ProductionRepository} from './production.ts'
import {ServiceError} from './errors.ts'
import {inputObject, transaction, ScenarioRepository, selectedScenario} from './scenarios.ts'
import {CommercialRepository} from './commercial.ts'
import {ComponentRepository} from './components.ts'
import {BudgetRepository} from './budgets.ts'
import {PricingConfigurationRepository} from './pricing-config.ts'
import {ATENDIMENTO_STAGES} from '../shared/contracts.ts'
import {compositionWriteOps, executeCompositionWrite} from './ai-composition.ts'
import {operationalReadOps, operationalWriteOps, executeOperationalRead, executeOperationalWrite} from './ai-operations.ts'
import {managementReadOps, managementWriteOps, executeManagementRead, executeManagementWrite} from './ai-management.ts'
import {recommendations} from './diagnosis-recommendations.ts'
import {conversationReadOps,executeConversationRead} from './ai-conversations.ts'
import {aiPilotCapabilities, describeAiOperation, pilotCapability} from './ai-contracts.ts'
import {commercialReads,commercialWrites,commercialRead,commercialWrite} from './ai-commercial.ts'
import {registryWrites,productionCommercialBatchWrites,productionReceiptBatchWrites} from '../shared/ai-commercial-contract.ts'
import type {ConversationRuntime} from './chat/conversation-runtime.ts'
import type {AtendimentoStage} from '../shared/contracts.ts'

export const aiToolsTokenHeader = 'x-funix-ai-token'
export const aiToolsPath = '/api/integrations/ai-tools/v1'
export const aiBatchPath = aiToolsPath + '/lotes'
export const aiToolsHmlOrigin = 'https://hml.funix.com.br'
// Legacy operate remains HML-only. New identities can receive independent scopes.
type Scope = 'read' | 'write' | 'operate' | 'operate-read' | 'operate-write' | 'delegate' | 'supervise'
export type Credential = {delegation?: Delegation, actor: string, sha256: string, scopes: Scope[], environment?: 'hml' | 'production', productionWriteEnabled?: boolean, productionRegistryEnabled?: boolean, productionCommercialEnabled?: boolean, productionReceiptsEnabled?: boolean}
type AiToolsConfig = {mode?: string, productionOrigin?: string, productionRegistryEnabled?: boolean, productionCommercialEnabled?: boolean, productionReceiptsEnabled?: boolean}

const readOps = ['atendimento.buscar', 'atendimento.consultar', 'experiencia.consultar', 'financeiro.consultar', 'titulo.consultar']
const writeOps = ['atendimento.criar', 'agendamento.alterar', 'titulo.criar']
// New operational capabilities require a separately provisioned scope. Existing credentials do not inherit them.
const operatorReadOps = ['operacoes.listar', 'catalogo.consultar', 'composicao.consultar', 'orcamento.listar', 'orcamento.consultar', 'orcamento.previa', 'recomendacoes.consultar', ...operationalReadOps, ...managementReadOps, ...conversationReadOps, ...commercialReads, 'funil.listar', 'oficina.conciliar_patio']
const operatorWriteOps: string[] = ['atendimento.editar', ...compositionWriteOps, ...operationalWriteOps, ...managementWriteOps]
// Freeze the productive MVP to the 20 write operations exercised through the HML interface.
// Adding a new handler does not automatically grant production authority.
const productionWriteOps = new Set([
  'atendimento.editar','peca.adicionar','diagnostico.editar','servico.adicionar','componente.adicionar',
  'diario.adicionar','experiencia.reagendar','oficina.impedir','oficina.qualidade.registrar',
  'oficina.solicitar_comercial','oficina.previsao.alterar','oficina.planejamento.programar',
  'financeiro.titulo.criar','compras.solicitar','compras.previsao.alterar','compras.anotar',
  'estoque.material.criar','estoque.material.editar','tarefas.criar','tarefas.editar',
])
const baseOperationAllowed = (credential: Credential, operation: string) => {
  if (credential.delegation !== undefined || credential.scopes.includes('delegate')) {
    if (!credential.scopes.includes('delegate') || !validDelegation(credential.delegation) ||
        !credential.delegation.operations.includes(operation) ||
        ![...readOps,...operatorReadOps,...routineWrites].includes(operation)) return false
  }
  const {scopes, environment} = credential
  const legacyOperate = environment !== 'production' && scopes.includes('operate')
  if (environment === 'production') {
    if(commercialReads.some(name=>name===operation))return credential.productionRegistryEnabled===true&&scopes.includes('read')&&scopes.includes('operate-read')
    // Allow linked, local conversation reads only in the explicitly supervised production mode.
    // The legacy production-read mode remains unchanged; no chat send/sync operation is introduced.
    if (writeOps.includes(operation) || (conversationReadOps.some(op => op === operation) && credential.productionWriteEnabled !== true)) return false
    if (operatorWriteOps.includes(operation))
      return credential.productionWriteEnabled === true && productionWriteOps.has(operation) && scopes.includes('operate-write')
  }
  return readOps.includes(operation) ? scopes.includes('read')
    : writeOps.includes(operation) ? scopes.includes('write')
    : operatorReadOps.includes(operation) ? scopes.includes('read') && (legacyOperate || scopes.includes('operate-read'))
    : operatorWriteOps.includes(operation) && (legacyOperate || scopes.includes('operate-write'))
}
export const operationAllowed = (credential: Credential, operation: string) =>
  !(credential.scopes.includes('supervise')&&(writeOps.includes(operation)||operatorWriteOps.includes(operation)))&&baseOperationAllowed(credential,operation)
const opaqueId = /^[a-zA-Z0-9_-]{1,100}$/
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const invalid = (message: string): never => { throw new ServiceError(400, 'AI_INPUT_INVALID', message) }

export function initAiTools(db: DatabaseSync, origin: string | undefined, databasePath: string, config: AiToolsConfig = {}) {
  // Fail closed by default, including HML. Never infer enablement from NODE_ENV or Origin.
  if (!databasePath || databasePath === ':memory:') return undefined
  const hml = config.mode === 'hml' && origin === aiToolsHmlOrigin
  let production = false
  const supervised = config.mode === 'production-supervised'
  if ((config.mode === 'production-read' || supervised) && origin && origin === config.productionOrigin && origin !== aiToolsHmlOrigin) {
    try {
      const parsed = new URL(origin)
      production = parsed.protocol === 'https:' && parsed.origin === origin && !parsed.port &&
        (parsed.hostname === 'funix.com.br' || parsed.hostname.endsWith('.funix.com.br'))
    } catch {return undefined}
  }
  if (!hml && !production) return undefined
  const file = join(dirname(databasePath), production ? 'ai-tools.production.credentials.json' : 'ai-tools.credentials.json')
  const credentials = (): unknown => {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stats = fstatSync(fd)
      if (!stats.isFile() || (stats.mode & 0o027) !== 0 || stats.size > 8192) throw new Error('Arquivo de credenciais inválido.')
      const buffer = Buffer.alloc(8193)
      const size = readSync(fd, buffer)
      if (size !== stats.size) throw new Error('Arquivo de credenciais alterado durante a leitura.')
      const entries: unknown = JSON.parse(buffer.toString('utf8', 0, size))
      if (!Array.isArray(entries) || entries.length > 32) throw new Error('Arquivo de credenciais inválido.')
      // Production is a separate identity store. Legacy scopes never grant production authority.
      // Supervised write permission is derived from runtime mode, never from the credential file.
      if (entries.some(entry => !entry || typeof entry !== 'object' || (production
        ? entry.environment !== 'production' || !Array.isArray(entry.scopes) ||
          !entry.scopes.every((scope: unknown) => scope === 'read' || scope === 'operate-read' || scope === 'delegate' || (supervised && (scope === 'operate-write' || scope === 'supervise')))
        : entry.environment !== undefined && entry.environment !== 'hml'))) throw new Error('Credenciais incompatíveis com o ambiente.')
      return entries.map(entry => ({...entry, environment: production ? 'production' : 'hml', productionWriteEnabled: production && supervised,
        productionRegistryEnabled: production && supervised && config.productionRegistryEnabled===true,
        productionCommercialEnabled: production && supervised && config.productionCommercialEnabled===true,
        productionReceiptsEnabled: production && supervised && config.productionReceiptsEnabled===true}))
    } finally {closeSync(fd)}
  }
  try {credentials()} catch {return undefined}
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_tool_mutations (
      actor TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      input_digest TEXT NOT NULL,
      operation TEXT NOT NULL,
      record_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      change_json TEXT NOT NULL,
      PRIMARY KEY (actor, idempotency_key)
    ) STRICT;
  `)
  // Read each time so replacing the mounted file revokes credentials without a restart.
  return credentials
}

export function authenticateAiTool(token: string | string[] | undefined, credentials: () => unknown) {
  const unauthorized = () => new ServiceError(401, 'AI_AUTH_REQUIRED', 'Credencial de integração inválida.')
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw unauthorized()
  return resolveAiCredential(digest(token), credentials)
}

export function resolveAiCredential(sha256: string, credentials: () => unknown) {
  const unauthorized = () => new ServiceError(401, 'AI_AUTH_REQUIRED', 'Credencial de integração inválida.')
  let entries: unknown
  try { entries = credentials() } catch { throw unauthorized() }
  if (!Array.isArray(entries) || entries.length > 32) throw unauthorized()
  const supplied = Buffer.from(sha256, 'hex')
  const accepted: Credential[] = []
  for (const entry of entries) {
    if (!entry || typeof entry.actor !== 'string' || !opaqueId.test(entry.actor) ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
        !Array.isArray(entry.scopes) || !entry.scopes.every((scope: unknown) => scope === 'read' || scope === 'write' || scope === 'operate' || scope === 'operate-read' || scope === 'operate-write' || scope === 'delegate' || scope === 'supervise')) {
      throw unauthorized()
    }
    if (entry.delegation !== undefined || entry.scopes.includes('delegate')) {
      if (!entry.scopes.includes('delegate') || !validDelegation(entry.delegation) ||
          !['hml','production'].includes(entry.environment) ||
          !entry.scopes.every((scope: unknown) => scope === 'read' || scope === 'operate-read' || scope === 'operate-write' || scope === 'delegate') ||
          entry.delegation.operations.some((op: string) => ![...readOps,...operatorReadOps,...routineWrites,...delegatedDocumentOperations].includes(op)) ||
          entries.some(other=>other!==entry && other?.actor===entry.actor)) throw unauthorized()
    }
    if (entry.scopes.includes('supervise') && (entry.delegation!==undefined || !entry.scopes.includes('operate-write') ||
        !['hml','production'].includes(entry.environment) ||
        !entry.scopes.every((scope:unknown)=>scope==='read'||scope==='operate-read'||scope==='operate-write'||scope==='supervise') ||
        entries.some(other=>other!==entry&&other?.actor===entry.actor))) throw unauthorized()
    if (timingSafeEqual(supplied, Buffer.from(entry.sha256, 'hex'))) accepted.push(entry)
  }
  if (accepted.length !== 1) throw unauthorized()
  return accepted[0]!
}

function identifier(value: unknown): string {
  if (typeof value === 'string' && /^[a-zA-Z0-9_:-]{1,100}$/.test(value)) return value
  return invalid('Informe o identificador do registro.')
}

export function canonical(value: unknown, depth = 0): string {
  if (depth > 12) return invalid('Estrutura JSON muito profunda.')
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : Number(a > b))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item, depth + 1)).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function canBatchWrite(credential: Credential, operation: string) {
  // Delegated credentials operate directly; existing supervised batch identities retain their gates.
  if (credential.delegation !== undefined || credential.scopes.includes('delegate')) return false
  if(credential.environment==='production'){
    const supervised=credential.productionWriteEnabled===true&&credential.scopes.includes('operate-write')
    if(registryWrites.some(name=>name===operation))return supervised&&credential.productionRegistryEnabled===true
    if(productionCommercialBatchWrites.some(name=>name===operation))return supervised&&credential.productionCommercialEnabled===true
    if(productionReceiptBatchWrites.some(name=>name===operation))return supervised&&credential.productionReceiptsEnabled===true
  }
  if(commercialWrites.some(op=>op===operation))return credential.environment==='hml'&&(credential.scopes.includes('operate')||credential.scopes.includes('operate-write'))
  if (operation===yardBudgetEmission || yardBatchOperations.some(op=>op===operation))
    return credential.environment==='production'
      ? credential.productionWriteEnabled===true&&credential.scopes.includes('operate-write')
      : credential.environment==='hml'&&(credential.scopes.includes('operate')||credential.scopes.includes('operate-write'))
  return (writeOps.includes(operation) || operatorWriteOps.includes(operation)) && baseOperationAllowed(credential, operation)
}

export function executeAiTool(
  services: {atendimentos: AtendimentoRepository, production: ProductionRepository, finance: FinanceRepository, conversationRuntime?: ConversationRuntime},
  credential: Credential, body: unknown, requestId: string, now: () => number, participate = false,
) {
  const {operation, arguments: raw, idempotencyKey, confirmation} = inputObject(body, ['operation', 'arguments', 'idempotencyKey', 'confirmation'])
  const yardWrite = participate && yardBatchOperations.some(op=>op===operation)
  const commercialBatchWrite=participate&&commercialWrites.some(op=>op===operation)
  const compositionBatchWrite=participate&&productionCommercialBatchWrites.some(op=>op===operation)
  const batchWrite=yardWrite||commercialBatchWrite||compositionBatchWrite
  if (typeof operation !== 'string' || !batchWrite && ![...readOps, ...writeOps, ...operatorReadOps, ...operatorWriteOps].includes(operation)) {
    throw new ServiceError(404, 'AI_OPERATION_UNKNOWN', 'Operação fora do catálogo de integração.')
  }
  const write = batchWrite || writeOps.includes(operation) || operatorWriteOps.includes(operation)
  const humanBatch=credential.scopes.includes('supervise')&&participate&&write
  if (!((batchWrite||humanBatch) ? canBatchWrite(credential,operation) : operationAllowed(credential, operation))) {
    throw new ServiceError(403, 'AI_SCOPE_REQUIRED', 'Credencial sem escopo para esta operação.')
  }
  if (credential.delegation !== undefined && (participate || (write && !delegatedInputAllowed(operation,raw)))) {
    throw new ServiceError(403,'AI_DELEGATION_REQUIRED','A operação ou seus campos excedem a competência delegada.')
  }
  if (credential.environment === 'production' && write && credential.delegation === undefined && !humanBatch && confirmation !== 'user-confirmed') {
    throw new ServiceError(403, 'AI_CONFIRMATION_REQUIRED', 'A escrita exige confirmação explícita da operação pelo usuário.')
  }
  if (confirmation !== undefined && (!write || credential.environment !== 'production' || credential.delegation !== undefined || credential.scopes.includes('supervise'))) invalid('Confirmação exclusiva de escrita produtiva supervisionada.')
  const {atendimentos, production, finance} = services
  const response = (data: unknown, id: string | null = null) => ({ok: true, requestId, operation, id, data})
  if (!write && idempotencyKey !== undefined) invalid('A chave de idempotência é exclusiva das escritas.')
  if (conversationReadOps.some(op => op === operation)) return response(executeConversationRead(atendimentos.db, services.conversationRuntime, operation, raw))
  if (operationalReadOps.some(op => op === operation)) return response(executeOperationalRead(atendimentos.db, operation, raw, now))
  if (managementReadOps.some(op => op === operation)) return response(executeManagementRead(atendimentos.db, finance, operation, raw, now))
  if (commercialReads.some(op => op === operation)) return response(commercialRead(atendimentos.db,operation,raw,identifier))
  switch (operation) {
    case 'operacoes.listar': {
      inputObject(raw, [])
      const operations = [...readOps, ...writeOps, ...operatorReadOps, ...operatorWriteOps].filter(op => operationAllowed(credential, op))
      const batchWrites=[...writeOps,...operatorWriteOps,...yardBatchOperations,yardBudgetEmission,...commercialWrites].filter(op=>canBatchWrite(credential,op))
      const contracts = operations.map(name => {
        const write = writeOps.includes(name) || operatorWriteOps.includes(name)
        return {name, mode:write ? 'write' : 'read', requiresIdempotencyKey:write, ...describeAiOperation(name,credential.delegation!==undefined),
          ...(pilotCapability(name) ? {access:{
            environment:credential.environment ?? 'hml', direct:true, batch:batchWrites.includes(name),
            scopeAlternatives: credential.delegation!==undefined ? [readOps.includes(name)?['read','delegate']:write?['operate-write','delegate']:['read','operate-read','delegate']]
              : readOps.includes(name) ? [['read']]
              : write ? credential.environment==='production' ? [['operate-write']] : [['operate-write'], ['operate']]
              : credential.environment==='production' ? [['read','operate-read']] : [['read','operate-read'], ['read','operate']],
            requiresConfirmation:credential.environment==='production' && write && credential.delegation===undefined,
          }} : {})}
      })
      const documents=discoverAiDocuments(credential)
      const batchAvailable=credential.delegation===undefined&&(credential.scopes.includes('operate-write')||credential.scopes.includes('operate'))
      const inventory=describeAiInventory(credential.environment??'hml',operations,
        batchAvailable?batchWrites:[],name=>writeOps.includes(name)||operatorWriteOps.includes(name),documents,credential.delegation!==undefined)
      return response({operations, documents, inventory, batch: batchAvailable ? {path:aiBatchPath, operations:credential.scopes.includes('supervise')?['lote.preparar','lote.consultar']:['lote.preparar','lote.confirmar','lote.consultar'], humanApprovalRequired:credential.scopes.includes('supervise'), writes:batchWrites,contracts:batchWrites.flatMap(name=>{const info=describeAiOperation(name);return Object.keys(info).length?[{name,...info}]:[]})} : undefined, contracts})
    }
    case 'oficina.conciliar_patio':
      return response(reconcileAiYard(atendimentos.db,production,raw,now()))
    case 'funil.listar': {
      const {q,stage,offset,limit} = inputObject(raw,['q','stage','offset','limit'])
      if(q!==undefined&&(typeof q!=='string'||q.length>150))return invalid('Busca inválida.')
      if(stage!==undefined&&!ATENDIMENTO_STAGES.some(item=>item.id===stage))return invalid('Etapa inválida.')
      if(offset!==undefined&&(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0||offset>1000000))return invalid('Página inválida.')
      if(limit!==undefined&&(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>50))return invalid('Limite de 1 a 50.')
      return response(atendimentos.list({q:typeof q==='string'?q:'',stage:stage as AtendimentoStage|undefined,offset:typeof offset==='number'?offset:0,limit:typeof limit==='number'?limit:50,funnel:true}))
    }
    case 'catalogo.consultar': {
      const {kind,q,offset=0,limit=50}=inputObject(raw,['kind','q','offset','limit'])
      const catalog=new CommercialRepository(atendimentos.db).catalogs()
      if(Object.keys(raw as object).length===0)return response(catalog)
      if(!Number.isSafeInteger(offset)||Number(offset)<0||!Number.isSafeInteger(limit)||Number(limit)<1||Number(limit)>100||
        kind!==undefined&&typeof kind!=='string'||q!==undefined&&(typeof q!=='string'||q.length>100))return invalid('Filtros ou paginação do catálogo inválidos.')
      const needle=typeof q==='string'?q.toLocaleLowerCase('pt-BR'):''
      const items=catalog.items.filter(item=>(kind===undefined||item.kind===kind)&&(!needle||item.name.toLocaleLowerCase('pt-BR').includes(needle)))
      const end=Number(offset)+Number(limit)
      return response({items:items.slice(Number(offset),end),nextOffset:end<items.length?end:null,total:items.length})
    }
    case 'composicao.consultar': {
      const {atendimentoId, scenarioId} = inputObject(raw, ['atendimentoId', 'scenarioId'])
      const at = identifier(atendimentoId), db = atendimentos.db
      atendimentos.get(at)
      const selectedId = selectedScenario(db, at, scenarioId === undefined ? undefined : identifier(scenarioId))
      return response({selectedId, scenarios: new ScenarioRepository(db).list(at), items: new CommercialRepository(db).list(at, selectedId), components: new ComponentRepository(db).list(at), pricing: new PricingConfigurationRepository(db).settings(at)}, at)
    }
    case 'recomendacoes.consultar': {
      const {diagnosisId, intensity} = inputObject(raw, ['diagnosisId', 'intensity'])
      return response({items: recommendations(atendimentos.db, diagnosisId, intensity)})
    }
    case 'orcamento.previa': {
      const {atendimentoId, scenarioId, negotiation} = inputObject(raw, ['atendimentoId', 'scenarioId', 'negotiation'])
      const at = identifier(atendimentoId)
      return response(new BudgetRepository(atendimentos.db).preview(at, {scenarioId: identifier(scenarioId), negotiation: negotiation ?? {mode: 'none'}}), at)
    }
    case 'orcamento.listar': {
      const at = identifier(inputObject(raw, ['atendimentoId']).atendimentoId)
      return response(new BudgetRepository(atendimentos.db).list(at), at)
    }
    case 'orcamento.consultar': {
      const {atendimentoId, id} = inputObject(raw, ['atendimentoId', 'id'])
      const budgetId = identifier(id)
      return response(new BudgetRepository(atendimentos.db).get(identifier(atendimentoId), budgetId), budgetId)
    }
    case 'atendimento.buscar': {
      const args = aiPilotCapabilities[operation].arguments
      const {q} = inputObject(raw, Object.keys(args))
      if (typeof q !== 'string' || !q.trim() || q.length > args.q.maxLength) return invalid('Informe um termo de busca de até 100 caracteres.')
      return response(atendimentos.list({q, limit: 20, offset: 0}))
    }
    case 'atendimento.consultar': {
      const id = identifier(inputObject(raw, Object.keys(aiPilotCapabilities[operation].arguments)).id)
      return response(atendimentos.get(id, true), id)
    }
    case 'experiencia.consultar': {
      const data = production.get(identifier(inputObject(raw, Object.keys(aiPilotCapabilities[operation].arguments)).atendimentoId))
      return response(data, data.experience?.id)
    }
    case 'titulo.consultar': {
      const id = identifier(inputObject(raw, ['id']).id)
      return response(finance.title(id), id)
    }
    case 'financeiro.consultar': {
      inputObject(raw, [])
      const pending = {receivable: 0n, payable: 0n}
      for (const title of finance.overview().titles) pending[title.kind] += BigInt(title.balanceCents)
      return response({pendingCents: {receivable: String(pending.receivable), payable: String(pending.payable)}})
    }
  }

  if (typeof idempotencyKey !== 'string' || !uuid.test(idempotencyKey)) {
    return invalid('Informe uma chave de idempotência UUID em minúsculas.')
  }
  const fingerprint = digest(canonical({operation, arguments: raw ?? null}))
  const {db} = atendimentos
  return transaction(db, () => {
    const receipt = db.prepare(`SELECT input_digest, record_id, request_id FROM ai_tool_mutations
      WHERE actor = ? AND idempotency_key = ?`).get(credential.actor, idempotencyKey)
    if (receipt) {
      if (receipt.input_digest !== fingerprint) {
        throw new ServiceError(409, 'AI_IDEMPOTENCY_CONFLICT', 'A chave já confirma uma operação com outros dados.')
      }
      return {...response(null, String(receipt.record_id)), persisted: true, replayed: true, mutationRequestId: receipt.request_id}
    }

    let id: string
    let data: unknown
    let change: unknown
    switch (operation) {
      case 'atendimento.editar': {
        const contract = aiPilotCapabilities[operation].arguments
        const args = inputObject(raw, Object.keys(contract))
        const at = identifier(args.id)
        const old = atendimentos.get(at, true)
        if (old.closedAt || old.stage === 'rejeitados') throw new ServiceError(409, 'AI_RECORD_CLOSED', 'Atendimento encerrado exige tratamento humano.')
        if (!Number.isSafeInteger(args.revision) || args.revision !== old.revision) throw new ServiceError(409, 'VERSION_CONFLICT', 'Consulte a revisão atual antes de editar.')
        const fields = inputObject(args.fields ?? {}, contract.fields.allowedFields)
        if (fields.stage !== undefined && !ATENDIMENTO_STAGES.some(s => s.id === fields.stage)) invalid('Etapa não autorizada para operação rotineira.')
        // Única exceção ao bloqueio de encerramento: recusa explícita, com motivo, na transição para rejeitados.
        if (fields.stage === 'rejeitados') {
          if (fields.explicitRefusal !== true || typeof fields.rejectionReason !== 'string' || !fields.rejectionReason.trim() || fields.rejectionReason.length > contract.fields.properties.rejectionReason.maxLength)
            invalid('Para marcar Rejeitados, confirme a recusa explícita e registre o motivo.')
        } else if (Object.hasOwn(fields, 'explicitRefusal') || Object.hasOwn(fields, 'rejectionReason')) {
          invalid('Campos de recusa são exclusivos da transição para Rejeitados.')
        }
        if ((fields.stage !== undefined && fields.stage !== old.stage || fields.purpose === 'non_commercial') && db.prepare('SELECT 1 FROM production_experiences WHERE atendimento_id=?').get(at))
          throw new ServiceError(409, 'AI_EXPERIENCE_PROTECTED', 'Altere a situação de uma Experiência agendada na operação.')
        const patch = {...fields}
        if (args.appendNote !== undefined) {
          if (typeof args.appendNote !== 'string' || !args.appendNote.trim() || args.appendNote.length > contract.appendNote.maxLength) invalid('Informe uma anotação de até 4000 caracteres.')
          patch.notes = [old.notes, String(args.appendNote).trim()].filter(Boolean).join('\n')
        }
        if (!Object.keys(patch).length) invalid('Informe os campos ou uma anotação para editar.')
        const saved = atendimentos.update(at, {...patch, revision: args.revision}, true, true, true)
        id = at
        data = saved
        const fieldsChanged = ['stage','purpose','reason','channel','notes','explicitRefusal','rejectionReason'] as const
        change = {beforeRevision: old.revision, afterRevision: saved.revision, fields: Object.fromEntries(fieldsChanged.filter(k => old[k] !== saved[k]).map(k => [k, {before: old[k] ?? null, after: saved[k] ?? null}]))}
        break
      }
      case 'atendimento.criar': {
        const saved = atendimentos.create(raw, true, true)
        id = saved.id
        data = saved
        change = {revision: saved.revision}
        break
      }
      case 'titulo.criar': {
        const args = inputObject(raw, ['kind', 'counterparty', 'description', 'amountCents', 'dueDate', 'experienceId'])
        const saved = finance.create({...args, id: randomUUID()}, true)
        id = saved.id
        data = saved
        change = {kind: saved.kind, amountCents: saved.amountCents, dueDate: saved.dueDate, experienceId: saved.experienceId}
        break
      }
      case 'agendamento.alterar': {
        const {atendimentoId, scheduledEntry, expectedAtendimentoRevision, expectedExperienceRevision} = inputObject(raw,
          ['atendimentoId', 'scheduledEntry', 'expectedAtendimentoRevision', 'expectedExperienceRevision'])
        const at = identifier(atendimentoId)
        const current = production.get(at, true)
        const before = current.experience
        if (!before) throw new ServiceError(404, 'EXPERIENCE_NOT_FOUND', 'Experiência agendada não encontrada.')
        if (before.revision !== expectedExperienceRevision || current.atendimentoRevision !== expectedAtendimentoRevision) {
          throw new ServiceError(409, 'SCHEDULE_CONFLICT', 'Consulte a revisão atual antes de reagendar.')
        }
        const result = production.schedule(at, {
          budgetIds: [], scheduledEntry, deliveryDate: before.deliveryDate, expectedAtendimentoRevision, expectedExperienceRevision,
        }, true)
        id = before.id
        data = result
        change = {atendimentoId: at, before: before.scheduledEntry, after: result.experience!.scheduledEntry,
          revision: result.experience!.revision}
        break
      }
      default: {
        const result = yardWrite ? executeAiYardWrite(db,production,operation,raw,credential.actor,now,requestId)
          : operation==='cenario.consolidar_orcamentos' ? executeCompositionWrite(db,operation,raw)
          : commercialBatchWrite ? commercialWrite(db,operation,raw,identifier,now,credential.actor)
          : compositionWriteOps.some(op => op === operation) ? executeCompositionWrite(db, operation, raw)
          : operationalWriteOps.some(op => op === operation) ? executeOperationalWrite(db, production, operation, raw, credential.actor, now)
          : managementWriteOps.some(op => op === operation) ? executeManagementWrite(db, operation, raw, credential.actor, now)
          : (() => {throw new Error('Operação de escrita sem implementação.')})()
        id = result.id
        data = result.data
        change = result.change
      }
    }
    db.prepare(`INSERT INTO ai_tool_mutations
      (actor, idempotency_key, input_digest, operation, record_id, request_id, occurred_at, change_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(credential.actor, idempotencyKey, fingerprint, operation, id, requestId,
      new Date(now()).toISOString(), JSON.stringify(credential.delegation===undefined?change:{delegationId:credential.delegation.id,change}))
    return {...response(data, id), persisted: true, replayed: false, mutationRequestId: requestId}
  }, participate)
}
