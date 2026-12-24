import {changeCommercial} from './fixed-price.ts'
import {discoverAiDocuments} from './ai-documents.ts'
import {describeAiInventory} from './ai-inventory.ts'
import {validDelegation, delegatedInputAllowed, routineWrites, routineBatchWrites, delegatedDocumentOperations, type Delegation} from './ai-delegation.ts'
import {executeAiYardWrite, reconcileAiYard, yardBatchOperations, yardBudgetEmission} from './ai-yard.ts'
import {createHash, timingSafeEqual} from 'node:crypto'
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
import {ATENDIMENTO_STAGES, administrativeDuplicatePrefix} from '../shared/contracts.ts'
import {compositionWriteOps, executeCompositionWrite} from './ai-composition.ts'
import {operationalReadOps, operationalWriteOps, executeOperationalRead, executeOperationalWrite} from './ai-operations.ts'
import {managementReadOps, managementWriteOps, executeManagementRead, executeManagementWrite} from './ai-management.ts'
import {recommendations} from './diagnosis-recommendations.ts'
import {conversationReadOps,executeConversationRead} from './ai-conversations.ts'
import {aiPilotCapabilities, describeAiOperation, pilotCapability} from './ai-contracts.ts'
import {commercialReads,commercialWrites,commercialRead,commercialWrite} from './ai-commercial.ts'
import {registryWrites,registryLifecycleBatchWrites,productionCommercialBatchWrites,productionReceiptBatchWrites} from '../shared/ai-commercial-contract.ts'
import type {ConversationRuntime} from './chat/conversation-runtime.ts'
import {funnel} from './erp/sales.ts'
import {closureKind} from '../shared/closure.ts'

export const aiToolsTokenHeader = 'x-funix-ai-token'
export const aiToolsPath = '/api/integrations/ai-tools/v1'
export const aiBatchPath = aiToolsPath + '/lotes'
export const aiToolsHmlOrigin = 'https://hml.funix.com.br'
type Scope = 'read' | 'operate-read' | 'operate-write' | 'delegate' | 'supervise'
export type Credential = {delegation?: Delegation, actor: string, sha256: string, scopes: Scope[], environment: 'hml' | 'production', registryLifecycleEnabled?: boolean, productionRegistryEnabled?: boolean, productionCommercialEnabled?: boolean, productionReceiptsEnabled?: boolean}
type AiToolsConfig = {mode?: string, productionOrigin?: string, registryLifecycleEnabled?: boolean, productionRegistryEnabled?: boolean, productionCommercialEnabled?: boolean, productionReceiptsEnabled?: boolean}

const readOps = ['atendimento.buscar', 'atendimento.consultar', 'experiencia.consultar', 'financeiro.consultar', 'titulo.consultar']
// New operational capabilities require a separately provisioned scope. Existing credentials do not inherit them.
const operatorReadOps = ['operacoes.listar', 'catalogo.consultar', 'composicao.consultar', 'orcamento.listar', 'orcamento.consultar', 'orcamento.previa', 'recomendacoes.consultar', ...operationalReadOps, ...managementReadOps, ...conversationReadOps, ...commercialReads, 'funil.listar', 'oficina.conciliar_patio']
const operatorWriteOps: string[] = ['atendimento.editar', ...compositionWriteOps, ...operationalWriteOps, ...managementWriteOps]
// Direct expansion must never expand the independent supervisor fallback.
const directWriteOps = [...new Set([...operatorWriteOps,...routineWrites])]
export const operationAllowed = (credential: Credential, operation: string) => {
  // Legacy credentials remain readable, but these decisions require a human session.
  if(operation==='oficina.saida_historica'||operation==='oficina.impedir')return false
  const {scopes, delegation, environment} = credential
  if (delegation ? !delegation.operations.includes(operation) : !scopes.includes('supervise')) return false
  if(['cadastro.ciclo.previa','cadastro.unificacao.previa','cadastro.historico'].includes(operation)&&
    (environment!=='hml'||credential.registryLifecycleEnabled!==true))return false
  if (routineWrites.includes(operation)) {
    if(!delegation||!scopes.includes('operate-write'))return false
    if(environment==='production'){
      if(operation==='patio.atendimento.criar'||operation==='atendimento.rejeitar_duplicado'||registryWrites.some(op=>op===operation))return credential.productionRegistryEnabled===true
      if(['experiencia.comercial','oficina.saida_historica','peca.substituir','componente.editar','recomendacoes.aplicar','cenario.consolidar_orcamentos','orcamento.emitir'].includes(operation))return credential.productionCommercialEnabled===true
      if(operation==='financeiro.faturamento.registrar'||operation==='financeiro.recebimento.pendencia')return credential.productionReceiptsEnabled===true
    }
    return true
  }
  if (!scopes.includes('read')) return false
  if (readOps.includes(operation)) return true
  if (!scopes.includes('operate-read') || !operatorReadOps.includes(operation)) return false
  return environment !== 'production' || !commercialReads.some(name=>name===operation) || credential.productionRegistryEnabled===true
}
const opaqueId = /^[a-zA-Z0-9_-]{1,100}$/
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const invalid = (message: string): never => { throw new ServiceError(400, 'AI_INPUT_INVALID', message) }

export function initAiTools(db: DatabaseSync, origin: string | undefined, databasePath: string, config: AiToolsConfig = {}) {
  // Fail closed by default, including HML. Never infer enablement from NODE_ENV or Origin.
  if (!databasePath || databasePath === ':memory:') return undefined
  const hml = config.mode === 'hml' && origin === aiToolsHmlOrigin
  let production = false
  if (config.mode === 'production-supervised' && origin && origin === config.productionOrigin && origin !== aiToolsHmlOrigin) {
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
      const environment = production ? 'production' : 'hml'
      return entries.filter(entry => entry && (entry.environment === environment || (hml && entry.environment === undefined)))
        .map(entry => ({...entry, environment,
          registryLifecycleEnabled: hml && config.registryLifecycleEnabled===true,
          productionRegistryEnabled: production && config.productionRegistryEnabled===true,
          productionCommercialEnabled: production && config.productionCommercialEnabled===true,
          productionReceiptsEnabled: production && config.productionReceiptsEnabled===true}))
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
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw unauthorized()
  let entries: unknown
  try { entries = credentials() } catch { throw unauthorized() }
  if (!Array.isArray(entries) || entries.length > 32) throw unauthorized()
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw unauthorized()
  const supplied = Buffer.from(sha256, 'hex')
  const accepted = entries.filter(validCredential)
  const matches = accepted.filter(entry => timingSafeEqual(supplied, Buffer.from(entry.sha256, 'hex')))
  const match = matches[0]
  if (!match || matches.length !== 1 || accepted.some(other=>other!==match && other.actor===match.actor)) throw unauthorized()
  return match
}

const integrationScopes = new Set(['read','operate-read','operate-write','delegate','supervise'])
const delegatedOperations = new Set([...readOps,...operatorReadOps,...routineWrites,...delegatedDocumentOperations])

function validCredential(entry: Credential): entry is Credential {
  if (!entry || typeof entry.actor !== 'string' || !opaqueId.test(entry.actor) ||
      typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      (entry.environment !== 'hml' && entry.environment !== 'production') ||
      !Array.isArray(entry.scopes) || !entry.scopes.every(scope=>integrationScopes.has(scope))) return false
  const delegate = entry.scopes.includes('delegate')
  const supervise = entry.scopes.includes('supervise')
  if (delegate === supervise) return false
  return delegate
    ? validDelegation(entry.delegation) && entry.delegation.operations.every(op=>delegatedOperations.has(op))
    : entry.delegation === undefined && entry.scopes.includes('operate-write')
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
  // New direct grant is independent of the existing supervisor fallback.
  if(operation==='cadastro.editar'||operation==='cadastro.contato.vincular')return false
  if (!credential.scopes.includes('supervise') || !credential.scopes.includes('operate-write') || credential.delegation) return false
  if(registryLifecycleBatchWrites.some(op=>op===operation))return credential.environment==='hml'&&credential.registryLifecycleEnabled===true
  if(credential.environment==='production'){
    if(registryWrites.some(name=>name===operation))return credential.productionRegistryEnabled===true
    if(productionCommercialBatchWrites.some(name=>name===operation))return credential.productionCommercialEnabled===true
    if(productionReceiptBatchWrites.some(name=>name===operation))return credential.productionReceiptsEnabled===true
  }
  if(commercialWrites.some(op=>op===operation))return credential.environment==='hml'
  if(operation===yardBudgetEmission || yardBatchOperations.some(op=>op===operation))return true
  return credential.environment==='production' ? routineBatchWrites.includes(operation) : operatorWriteOps.includes(operation)
}

export function executeAiTool(
  services: {atendimentos: AtendimentoRepository, production: ProductionRepository, finance: FinanceRepository, conversationRuntime?: ConversationRuntime},
  credential: Credential, body: unknown, requestId: string, now: () => number, participate = false,
) {
  const {operation, arguments: raw, idempotencyKey} = inputObject(body, ['operation', 'arguments', 'idempotencyKey'])
  // The asynchronous document path has its own atomic receipt and reauthorization.
  if(operation===yardBudgetEmission)throw new ServiceError(404,'AI_OPERATION_UNKNOWN','Emissão utiliza o executor de documentos.')
  const yardWrite = operation==='atendimento.rejeitar_duplicado' ||
    (participate||routineWrites.includes(String(operation))) && yardBatchOperations.some(op=>op===operation)
  const commercialBatchWrite=(participate||routineWrites.includes(String(operation)))&&commercialWrites.some(op=>op===operation)
  const compositionBatchWrite=participate&&productionCommercialBatchWrites.some(op=>op===operation)
  const batchWrite=yardWrite||commercialBatchWrite||compositionBatchWrite
  if (typeof operation !== 'string' || !batchWrite && ![...readOps, ...operatorReadOps, ...directWriteOps].includes(operation)) {
    throw new ServiceError(404, 'AI_OPERATION_UNKNOWN', 'Operação fora do catálogo de integração.')
  }
  const write = batchWrite || directWriteOps.includes(operation)
  if (!(participate ? write && canBatchWrite(credential,operation) : operationAllowed(credential,operation))) {
    throw new ServiceError(403, 'AI_SCOPE_REQUIRED', 'Credencial sem escopo para esta operação.')
  }
  if (write && !participate && !delegatedInputAllowed(operation,raw)) {
    throw new ServiceError(403,'AI_DELEGATION_REQUIRED','A operação ou seus campos excedem a competência delegada.')
  }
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
      const operations = [...readOps, ...operatorReadOps, ...directWriteOps].filter(op => operationAllowed(credential, op))
      const batchWrites=[...operatorWriteOps,...yardBatchOperations,yardBudgetEmission,...commercialWrites].filter(op=>canBatchWrite(credential,op))
      const contracts = operations.map(name => {
        const write = directWriteOps.includes(name)
        return {name, mode:write ? 'write' : 'read', requiresIdempotencyKey:write, ...describeAiOperation(name,credential.delegation!==undefined),
          ...(pilotCapability(name) ? {access:{
            environment:credential.environment, direct:true, batch:batchWrites.includes(name),
            scopeAlternatives: [write ? ['operate-write','delegate']
              : [...(readOps.includes(name)?['read']:['read','operate-read']),credential.delegation?'delegate':'supervise']],
          }} : {})}
      })
      const documents=discoverAiDocuments(credential)
      const batchAvailable=credential.scopes.includes('supervise')
      const inventory=describeAiInventory(credential.environment,operations,
        batchWrites,name=>directWriteOps.includes(name),documents,credential.delegation!==undefined)
      return response({operations, documents, inventory, batch: batchAvailable ? {path:aiBatchPath, operations:['lote.preparar','lote.consultar'], humanApprovalRequired:true, writes:batchWrites,contracts:batchWrites.flatMap(name=>{const info=describeAiOperation(name);return Object.keys(info).length?[{name,...info}]:[]})} : undefined, contracts})
    }
    case 'oficina.conciliar_patio':
      return response(reconcileAiYard(atendimentos.db,production,raw,now()))
    case 'funil.listar': {
      const {q,stage,offset,limit} = inputObject(raw,['q','stage','offset','limit'])
      if(q!==undefined&&(typeof q!=='string'||q.length>150))return invalid('Busca inválida.')
      if(stage!==undefined&&!ATENDIMENTO_STAGES.some(item=>item.id===stage))return invalid('Etapa inválida.')
      if(offset!==undefined&&(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0||offset>1000000))return invalid('Página inválida.')
      if(limit!==undefined&&(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>50))return invalid('Limite de 1 a 50.')
      const query=new URLSearchParams()
      if(typeof q==='string')query.set('q',q)
      if(typeof stage==='string')query.set('stage',stage)
      const {cards}=funnel(atendimentos.db,query,now(),undefined,false)
      const start=Number(offset??0),end=start+Number(limit??50)
      const items=cards.slice(start,end).map(({record,lane,complementary})=>({...atendimentos.get(record.id),stage:lane,complementary}))
      return response({items,total:cards.length,nextOffset:end<cards.length?end:null,stages:ATENDIMENTO_STAGES})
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
      const result=atendimentos.list({q, limit: 20, offset: 0})
      return response(result)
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
      case 'financeiro.faturamento.registrar': {
        const {atendimentoId,...invoice}=inputObject(raw,['atendimentoId','date','invoiceNumber','amountCents'])
        id=identifier(atendimentoId)
        data=finance.registerInvoice(id,{...invoice,id:idempotencyKey},credential.actor,true)
        change={invoice}
        break
      }
      case 'experiencia.comercial': {
        const {atendimentoId,...args}=inputObject(raw,['atendimentoId','revision','action','commercialMode','confirmed','amountCents','effectiveDate','notes'])
        id=identifier(atendimentoId)
        const saved=changeCommercial(db,id,{...args,requestId:idempotencyKey},credential.actor,now(),true)
        data=saved
        change={revision:saved.revision,action:args.action}
        break
      }
      case 'atendimento.editar': {
        const contract = aiPilotCapabilities[operation].arguments
        const args = inputObject(raw, Object.keys(contract))
        const at = identifier(args.id)
        const old = atendimentos.get(at, true)
        if (!Number.isSafeInteger(args.revision) || args.revision !== old.revision) throw new ServiceError(409, 'VERSION_CONFLICT', 'Consulte a revisão atual antes de editar.')
        const fields = inputObject(args.fields ?? {}, contract.fields.allowedFields)
        if (fields.stage !== undefined && !ATENDIMENTO_STAGES.some(s => s.id === fields.stage)) invalid('Etapa não autorizada para operação rotineira.')
        if (fields.stage !== 'rejeitados' && (Object.hasOwn(fields, 'explicitRefusal') || Object.hasOwn(fields, 'rejectionReason')))
          invalid('Informe os motivos somente ao finalizar o atendimento.')
        if (fields.purpose==='non_commercial' && db.prepare('SELECT 1 FROM production_experiences WHERE atendimento_id=?').get(at))
          throw new ServiceError(409,'AI_EXPERIENCE_PROTECTED','A Experiência mantém sua classificação comercial.')
        const patch = {...fields}
        if (fields.stage === 'rejeitados') {
          const reason=fields.rejectionReason
          if (typeof reason !== 'string' || !reason.trim() || reason.length > contract.fields.properties.rejectionReason.maxLength || reason.trim().startsWith(administrativeDuplicatePrefix))
            return invalid('Informe um motivo de encerramento válido, de até 2000 caracteres.')
          if (fields.explicitRefusal !== undefined && typeof fields.explicitRefusal !== 'boolean') invalid('Recusa explícita deve ser verdadeira ou falsa.')
          if(closureKind(reason)==='conversation')throw new ServiceError(403,'FORBIDDEN','Classificação não comercial requer operador.')
          patch.rejectionReason=reason.trim()
          patch.explicitRefusal=fields.explicitRefusal===true
        }
        if (args.appendNote !== undefined) {
          if (typeof args.appendNote !== 'string' || !args.appendNote.trim() || args.appendNote.length > contract.appendNote.maxLength) invalid('Informe uma anotação de até 4000 caracteres.')
          patch.notes = [old.notes, String(args.appendNote).trim()].filter(Boolean).join('\n')
        }
        if (!Object.keys(patch).length) invalid('Informe os campos ou uma anotação para editar.')
        const saved = atendimentos.update(at, {...patch, revision: args.revision}, true, true, true)
        id = at
        const before=old, after=saved
        data = after
        const fieldsChanged = ['stage','closedAt','purpose','reason','channel','notes','explicitRefusal','rejectionReason'] as const
        change = {beforeRevision: old.revision, afterRevision: saved.revision, fields: Object.fromEntries(fieldsChanged.filter(k => before[k] !== after[k]).map(k => [k, {before: before[k] ?? null, after: after[k] ?? null}]))}
        break
      }
      default: {
        const result = yardWrite ? executeAiYardWrite(db,production,operation,raw,credential.actor,now,requestId)
          : operation==='cenario.consolidar_orcamentos' ? executeCompositionWrite(db,operation,raw,!participate)
          : commercialBatchWrite ? commercialWrite(db,operation,raw,identifier,now,credential.actor,!participate)
          : compositionWriteOps.some(op => op === operation) ? executeCompositionWrite(db, operation, raw, !participate)
          : (operation==='oficina.saida_historica'||operation==='oficina.fase.registrar'||operationalWriteOps.some(op => op === operation)) ? executeOperationalWrite(db, production, operation, raw, credential.actor, now)
          : managementWriteOps.some(op => op === operation) ? executeManagementWrite(db, operation, raw, credential.actor, now)
          : (() => {throw new Error('Operação de escrita sem implementação.')})()
        id = result.id
        data = result.data
        change = result.change
      }
    }
    if(operation==='atendimento.editar'||operation==='atendimento.rejeitar_duplicado'){
      db.prepare(`UPDATE erp_sales_stage_events SET actor=? WHERE atendimento_id=?
        AND record_revision=(SELECT revision FROM atendimentos WHERE id=?)`).run(credential.actor,id,id)
    }
    db.prepare(`INSERT INTO ai_tool_mutations
      (actor, idempotency_key, input_digest, operation, record_id, request_id, occurred_at, change_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(credential.actor, idempotencyKey, fingerprint, operation, id, requestId,
      new Date(now()).toISOString(), JSON.stringify(credential.delegation===undefined?change:{delegationId:credential.delegation.id,change}))
    return {...response(data, id), persisted: true, replayed: false, mutationRequestId: requestId}
  }, participate)
}
