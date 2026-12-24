import {centralCsv} from './erp/central-csv.ts'
import {receiveDirect} from './erp/direct-entry.ts'
import {knowledgeReview} from './knowledge-review.ts'
import {guidePreview} from './guide-effort.ts'
import {referenceFor} from './negotiation-reference.ts'
import {ATENDIMENTO_STAGES} from '../shared/contracts.ts'
import {changeCommercial} from './fixed-price.ts'
import {hasPrincipalEntity} from './primary-entity-v51.ts'
import {addEntityRole,listEntityRoles,listEntitySegments} from './entity-registry.ts'
import {manageSegment,preference,r2Ready,segmentCatalog} from "./r2-schema.ts"
import {aiDocumentCatalog,documentDeliveries,documentDeliveryPath,executeAiDocuments} from './ai-documents.ts'
import {documentPage,documentPagePolicy} from './document-delivery-page.ts'
import {prepareAiBudgetEmission} from './ai-yard.ts'
import {AiBatches,batchApprovalPath} from './ai-batches.ts'
import {batchApprovalPage,batchApprovalPolicy} from './ai-batch-approval-page.ts'
import {TvAccess,tvSessionSeconds} from './tv-access.ts'
import {readTv01} from './erp/tv01.ts'
import { erpHandlers } from './erp/index.ts'
import {createExperienceCopilot,openAIExperienceAdvisor,type ExperienceAdvisor} from './experience-copilot.ts'
import {conversationReadOps} from './ai-conversations.ts'
import {aiHttpResponse,aiHttpResponseAsync} from './ai-response-encryption.ts'
import {executeDelegatedBudgetEmission} from './ai-budget-emission.ts'
import {commercialReads} from './ai-commercial.ts'
import {protectedRoutineWrites} from './ai-delegation.ts'
import {aiBatchPath, aiToolsPath, aiToolsTokenHeader, authenticateAiTool, executeAiTool} from './ai-tools.ts'
import {SharedConversationIdentity} from './chat/shared-identity.ts'
import {ShortNumberReview,reviewedNumber} from './chat/short-number-review.ts'
import {ContactChannels} from './chat/contact-channels.ts'
import { CustomerRepository,pendingShortNumber } from './customers.ts'
import { funnel } from './erp/sales.ts'
import { funnelProjection } from './funnel.ts'
import { identifier as chatIdentifier } from './chat/events.ts'
import type { ConversationRuntime } from './chat/conversation-runtime.ts'
import { EvolutionReadError } from './experimental/evolution-read/client.ts'
import{createVoiceEndpoint}from'./voice-endpoint.ts'
import{openAIVoiceProvider}from'./voice-provider.ts'
import type{VoiceProvider}from'./voice-provider.ts'
import{applySuggestedServices}from'./apply-recommendations.ts'
import{recommendations}from'./diagnosis-recommendations.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { loginRateLimitIdentity, parseTrustedLoginProxies } from './login-rate-limit.ts'
import type { AtendimentoRepository } from './atendimentos.ts'
import {PossibleDuplicateAtendimentoError} from './atendimentos.ts'
import{InstallmentRepository}from'./budget-terms.ts'
import type{BudgetOptions}from'./budgets.ts'
import { BudgetRepository } from './budgets.ts'
import {ProductionRepository} from './production.ts'
import {FinanceRepository} from './finance.ts'
import { WorkOrderRepository } from './work-orders.ts'
import {BudgetCancellationRepository} from './budget-cancellations.ts'
import {cancelledPdf} from './cancelled-pdf.ts'
import { workOrderPdf } from './work-order-pdf.ts'
import {configuredOrderRenderer,renderOrderJsreport} from './os-jsreport.ts'
import {WorkOrderPdfCache} from './os-pdf-cache.ts'
import { PricingConfigurationRepository } from './pricing-config.ts'
import { ComponentRepository } from './components.ts'
import { calculate } from './pricing-engine.ts'
import {pieceFinancialSummary} from './piece-financial-summary.ts'
import { inputObject, ScenarioRepository, selectedScenario } from './scenarios.ts'
import { CommercialRepository } from './commercial.ts'
import { ServiceError } from './errors.ts'
import {resolveVoiceOption,reviseVoiceComponent} from './voice-resolution.ts'
import { applyVoiceBatch } from './voice-apply.ts'
import { ChatRepository } from './chat/repository.ts'
import { readMessages } from './chat/read.ts'
import type { EvolutionChatBridge } from './chat/evolution-bridge.ts'
import { validateMedia, type MediaKind, type MediaInput } from './chat/evolution-media.ts'
import type { V20AssociationRepository } from './chat/v20-associations.ts'
import { UpdatePackageRepository } from './update-packages.ts'
import { createUpdatePackageIngest } from './update-packages-ingest.ts'
import { hasUpdatePackageSchema } from './update-packages-schema.ts'
import { GmailIntakeRepository } from './gmail-intake.ts'
import type { GmailAnalysisService } from './gmail-analysis.ts'
import { GmailIntakeQueue } from './gmail-intake-queue.ts'
import { createGmailQueueEndpoint } from './gmail-intake-queue-endpoint.ts'
import { hasGmailIntakeQueueSchema } from './gmail-intake-queue-schema.ts'
import { hasGmailIntakeSchema } from './gmail-intake-schema.ts'
import { createGmailIntakeIngest, createGmailCandidateIngest } from './gmail-intake-ingest.ts'
import type { GmailIntakeDecisionInput } from '../shared/gmail-intake.ts'
import type { UpdatePackageDecision, UpdatePackageClarification } from '../shared/update-packages.ts'
import { createIngestEndpoint } from './chat/ingest.ts'
import type { IngestOptions } from './chat/ingest-config.ts'
import type{QuoteService}from'./component-quote-service.ts'
import{readQuoteContext}from'./component-quote-context.ts'
import{readSavedComponentQuoteContext}from'./component-quote-saved-context.ts'

import {consultCiliaPreview,readCiliaPreviewUpload} from './cilia-preview.ts'
import {CiliaDictionaryRepository,hasCiliaDictionarySchema} from './cilia-dictionary.ts'
import {CiliaImportRepository,hasCiliaImportSchema,readCiliaApplyRequest} from './cilia-import.ts'
import type {CiliaComparison,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {projectCiliaValidation,readCiliaValidationRequest,ciliaValidationLearning,ciliaValidationLearningReview,ciliaScenarioBlockers} from './cilia-validation.ts'
import {ciliaReviewContext,sameCiliaContext} from './cilia-comparison.ts'
import {CILIA_UPLOAD_MAX_BYTES} from '../shared/cilia-preview.ts'

export interface AppOptions {
  ciliaPreviewEnabled?:boolean // isolated test injection; no budget persistence
  ciliaDictionaryEnabled?:boolean // opt-in reads from explicitly prepared schema only
  ciliaScenarioEnabled?:boolean // independently gated scenario creation, never budget emission
  ciliaDictionaryRememberEnabled?:boolean // independent opt-in, never creates budgets
  aiToolCredentials?: () => unknown
  gmailAnalysis?: GmailAnalysisService
  conversationRuntime?: ConversationRuntime
  quotePilot?:QuoteService // explicit isolated harness injection only; no production factory
  evolutionChat?: EvolutionChatBridge // explicit opt-in injection; never auto-configured
  v20Associations?: V20AssociationRepository // independent opt-in: never read legacy chat_links
  whatsappIngest?: IngestOptions
  experienceAdvisor?:ExperienceAdvisor|null // isolated provider injection
  voiceProvider?:VoiceProvider|null
  voiceProcessingMs?:number // injectable timeout for deterministic local tests
  voiceContextMode?:'standard'|'omit_recommendations' // explicit synthetic QA override
  budgetRenderer?:BudgetOptions['render']
  cancelledPdfRenderer?:(pdf:Buffer)=>Promise<Buffer>
  osPdfRenderer?:(order:import('../shared/work-order.ts').WorkOrder)=>Promise<Buffer> // synthetic QA only
  atendimentos: AtendimentoRepository
  password?: string
  supervisorPassword?:string
  directorPassword?:string
  origin?: string
  revision?: string
  now?: () => number
  trustedLoginProxies?: ReadonlySet<string> // synthetic QA injection; production config is parsed strictly
}

export function createRequestHandler(options: AppOptions, startBatchWorker?: (tick: () => Promise<boolean>) => void) {
  const contactChannels=options.evolutionChat?.contacts??new ContactChannels(options.atendimentos.db,{checkNumber:async()=>{throw Error('disabled')},findMessages:async()=>{throw Error('disabled')}},'disabled',undefined,Date.now,undefined,options.conversationRuntime)
  const customerView=(id:string)=>{const r=contactChannels.customers.record(id);return r.kind==='entity'?{...contactChannels.entity(id),...preference(options.atendimentos.db,id)}:r.kind==='contact'?{...r,whatsapp:contactChannels.status(r.id)}:r}
  const commercial = new CommercialRepository(options.atendimentos.db)
  const chat = new ChatRepository(options.atendimentos.db)
  const updates = new UpdatePackageRepository(options.atendimentos.db)
  const gmailIntake = new GmailIntakeRepository(options.atendimentos.db)
  const gmailQueue = new GmailIntakeQueue(options.atendimentos.db,options.now)
  const gmailQueueEndpoint = createGmailQueueEndpoint(gmailQueue,process.env.FUNIX_GMAIL_QUEUE_SECRET,
    process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED==='true' &&
    process.env.FUNIX_GMAIL_QUEUE_STORAGE_ENABLED==='true' &&
    process.env.FUNIX_GMAIL_QUEUE_API_ENABLED==='true' &&
    hasGmailIntakeQueueSchema(options.atendimentos.db),options.now)
  const gmailIntakeIngest = createGmailIntakeIngest(gmailIntake,process.env.FUNIX_GMAIL_INTAKE_SECRET,
    process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED==='true' &&
    process.env.FUNIX_GMAIL_INTAKE_INGEST_ENABLED==='true',options.now)
  const gmailCandidateIngest = createGmailCandidateIngest(gmailIntake,process.env.FUNIX_GMAIL_INTAKE_SECRET,
    process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED==='true' &&
    process.env.FUNIX_GMAIL_INTAKE_INGEST_ENABLED==='true',options.now)
  const updatesIngest = createUpdatePackageIngest(updates,process.env.FUNIX_UPDATES_INGEST_SECRET,
    process.env.FUNIX_UPDATES_STORAGE_ENABLED==='true' && process.env.FUNIX_UPDATES_INGEST_ENABLED==='true',options.now)
  const scenarios = new ScenarioRepository(options.atendimentos.db)
  const pricing = new PricingConfigurationRepository(options.atendimentos.db)
  const components = new ComponentRepository(options.atendimentos.db)
  const budgets = new BudgetRepository(options.atendimentos.db,{render:options.budgetRenderer})
  const production = new ProductionRepository(options.atendimentos.db,options.now)
  const finance = new FinanceRepository(options.atendimentos.db, options.now)
  const workOrders = new WorkOrderRepository(options.atendimentos.db,options.now)
  // V21 revisions and new explicit issues freeze the first successfully rendered PDF.
  const osCache=new WorkOrderPdfCache(options.atendimentos.db)
  const cancellations = new BudgetCancellationRepository(options.atendimentos.db,options.now)
  const stampPdf=options.cancelledPdfRenderer??cancelledPdf
  // Both OS types share the same opt-in official renderer; the commercial
  // document has its own immutable scope and never enters the definitive cache.
  const officialOrderPdfEnabled=()=>Boolean(options.osPdfRenderer)||process.env.FUNIX_OS_JSREPORT_ENABLED==='true'
  const renderOfficialOrderPdf:NonNullable<AppOptions['osPdfRenderer']>=options.osPdfRenderer??
    (order=>renderOrderJsreport(order,configuredOrderRenderer()))
  const voiceContextMode=options.voiceContextMode??(process.env.FUNIX_VOICE_CONTEXT_MODE==='omit_recommendations'?'omit_recommendations':'standard')
  const voice=createVoiceEndpoint(options.atendimentos.db,options.voiceProvider===undefined?openAIVoiceProvider():options.voiceProvider??undefined,options.voiceProcessingMs,voiceContextMode)
  const now = options.now ?? Date.now
  const tvAccess = new TvAccess(options.atendimentos.db,now)
  const deliveries = documentDeliveries(options.atendimentos.db,osCache,now,options.aiToolCredentials)
  const aiServices = {atendimentos: options.atendimentos, production, finance, conversationRuntime: options.conversationRuntime}
  const batches = options.aiToolCredentials && new AiBatches(options.atendimentos.db, options.aiToolCredentials,
    (credential, body, requestId) => executeAiTool(aiServices, credential, body, requestId, now, true), now,
    (raw, key) => {
      const exists = Boolean(options.atendimentos.db.prepare('SELECT 1 FROM budget_versions WHERE idempotency_key=? LIMIT 1').get(key))
      const emission = prepareAiBudgetEmission(production,raw,exists)
      if(!exists&&emission.input.negotiation&&typeof emission.input.negotiation==='object'&&'valueIncludesComponents' in emission.input.negotiation){
        const {snapshot}=budgets.preview(emission.at,{scenarioId:emission.input.scenarioId,negotiation:emission.input.negotiation})
        if(snapshot.requestedTotal!==snapshot.calculation.total)
          throw new ServiceError(409,'AI_BUDGET_TARGET_UNREACHED','O motor não atingiu exatamente o total solicitado. Confira o valor e o resíduo na prévia oficial.')
      }
      return budgets.emit(emission.at,{...emission.input,idempotencyKey:key})
    })
  if (batches) startBatchWorker?.(() => batches.tick())
  const experienceCopilot=createExperienceCopilot(options.atendimentos.db,options.experienceAdvisor===undefined?openAIExperienceAdvisor():options.experienceAdvisor??undefined,now)
  const ingest = createIngestEndpoint(chat, options.whatsappIngest, now, options.conversationRuntime?.store, options.conversationRuntime?.providerIdentity)
  const origin = options.origin ?? 'http://127.0.0.1:5173'
  // Authorized origins only. Each Cilia capability retains its explicit opt-in,
  // authenticated session, review and separate confirmation requirements.
  const ciliaHomologationOrigin=origin==='https://hml.funix.com.br'||(process.env.NODE_ENV!=='production'&&['http://127.0.0.1:5173','http://localhost:5173'].includes(origin))
  const ciliaPreviewEnabled=(ciliaHomologationOrigin||origin==='https://app.funix.com.br')&&
    (options.ciliaPreviewEnabled??process.env.FUNIX_CILIA_PREVIEW_ENABLED==='true')
  const ciliaDictionaryAvailable=()=>ciliaPreviewEnabled&&(options.ciliaDictionaryEnabled??process.env.FUNIX_CILIA_DICTIONARY_ENABLED==='true')&&hasCiliaDictionarySchema(options.atendimentos.db)
  const ciliaDictionaryCanRemember=()=>ciliaDictionaryAvailable()&&(options.ciliaDictionaryRememberEnabled??process.env.FUNIX_CILIA_DICTIONARY_REMEMBER_ENABLED==='true')
  const ciliaDictionary=new CiliaDictionaryRepository(options.atendimentos.db)
  const ciliaScenarioAvailable=()=>ciliaPreviewEnabled&&(options.ciliaScenarioEnabled??process.env.FUNIX_CILIA_SCENARIO_ENABLED==='true')&&hasCiliaImportSchema(options.atendimentos.db)
  const ciliaImports=new CiliaImportRepository(options.atendimentos.db)
  let ciliaPreviewBusy=false
  const secure = new URL(origin).protocol === 'https:'
  const cookieName = 'funix_session'
  const configured = Boolean(options.password && options.password.length >= 12 && options.password.length <= 256)
  const salt = randomBytes(16)
  const expected = scryptSync(configured ? options.password! : randomBytes(32).toString('hex'), salt, 32)
  const review=knowledgeReview(origin,options.password,now)
  const sessions = new Map<string, number>()
  const roles=new Map<string,'supervisor'|'director'>()
  const roleHash=(value?:string)=>value&&value!==options.password&&value.length>=12&&value.length<=256
    ?scryptSync(value,salt,32):null
  const supervisor=roleHash(options.supervisorPassword)
  const director=options.directorPassword!==options.supervisorPassword?roleHash(options.directorPassword):null
  const attempts = new Map<string, { count: number; expires: number }>()
  const trustedLoginProxies = options.trustedLoginProxies ?? parseTrustedLoginProxies(process.env.FUNIX_LOGIN_TRUSTED_PROXY_IPS)
  const maxAttemptBuckets = 4096
  const duration = 8 * 60 * 60 * 1000
  const tvAttempts = new Map<string,{count:number;expires:number}>()

  return async (req: IncomingMessage, res: ServerResponse) => {
    const requestId = randomUUID()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Request-Id', requestId)
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    const send = (status: number, value: unknown) => { res.writeHead(status); res.end(JSON.stringify(value)) }
    const fail = (status: number, code: string, message: string) => send(status, { error: { code, message, requestId } })
    const sendDocument = (file:{bytes:Buffer,name:string,type:string,status:string}) => {
      const filename=encodeURIComponent(file.name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
      res.setHeader('Content-Type',file.type)
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+filename)
      res.setHeader('Content-Length',file.bytes.length)
      res.setHeader('X-Funix-Document-State',file.status)
      res.writeHead(200);res.end(file.bytes)
    }
    const providerFailure = (cause: unknown, operation: 'list' | 'history') => {
      if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message)
      const reason = cause instanceof EvolutionReadError ? cause.code : 'UNKNOWN'
      const providerStatus = cause instanceof EvolutionReadError ? cause.httpStatus : undefined
      console.warn(JSON.stringify({ event: 'chat_provider_failure', requestId, operation, reason, providerStatus }))
      if (reason === 'HTTP' && (providerStatus === 401 || providerStatus === 403))
        return fail(503, 'CHAT_PROVIDER_AUTH', 'A integração WhatsApp precisa de revisão de acesso. Informe o código de referência ao suporte.')
      if (reason === 'SCOPE' || reason === 'CONFLICT')
        return fail(503, 'CHAT_PROVIDER_SCOPE', 'O histórico foi bloqueado por inconsistência de identidade. Solicite revisão do vínculo.')
      if (reason === 'RESPONSE')
        return fail(503, 'CHAT_PROVIDER_RESPONSE', 'A Evolution retornou uma resposta incompatível. Informe o código de referência ao suporte.')
      if (reason === 'TIMEOUT')
        return fail(503, 'CHAT_PROVIDER_TIMEOUT', 'A Evolution demorou para responder. Tente atualizar o histórico.')
      return fail(503, 'CHAT_PROVIDER_UNAVAILABLE', 'Não foi possível consultar o WhatsApp agora. Tente novamente.')
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === aiToolsPath || url.pathname === aiBatchPath || url.pathname === aiDocumentCatalog.path) {
        if (!options.aiToolCredentials) return fail(404, 'NOT_FOUND', 'Rota não encontrada.')
        if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        authenticateAiTool(req.headers[aiToolsTokenHeader], options.aiToolCredentials)
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
          return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
        }
        const body = await readJson(req, url.pathname === aiBatchPath ? 2 * 1024 * 1024 : 16384)
        const credential = authenticateAiTool(req.headers[aiToolsTokenHeader], options.aiToolCredentials)
        if (url.pathname === aiBatchPath && batches) return send(200, {ok:true,requestId,data:batches.request(credential,body)})
        if (url.pathname === aiDocumentCatalog.path) {
          if(body&&typeof body==='object'&&'operation' in body&&body.operation==='documentos.entrega'){
            const {arguments:args}=inputObject(body,['operation','arguments'])
            return send(200,{ok:true,requestId,data:deliveries.prepare(credential,args)})
          }
          const result=executeAiDocuments(options.atendimentos.db,osCache,credential,body)
          if (!result.archive) return send(200,{ok:true,requestId,data:result.data})
          return sendDocument(result.archive)
        }
        const operation = body && typeof body === 'object' && 'operation' in body ? body.operation : undefined
        const requiresEncryptedReply = commercialReads.some(name=>name===operation) || protectedRoutineWrites.includes(String(operation)) || credential.environment === 'production' &&
          conversationReadOps.some(name => name === operation)
        if(operation==='orcamento.emitir'){
          const result=await aiHttpResponseAsync(body,requestId,requiresEncryptedReply,domainBody=>
            executeDelegatedBudgetEmission(budgets,options.aiToolCredentials!,credential,domainBody,requestId,now))
          return send(result.status,result.body)
        }
        const result = aiHttpResponse(body, requestId, requiresEncryptedReply,
          domainBody => executeAiTool(aiServices, credential, domainBody, requestId, now))
        return send(result.status, result.body)
      }
      if (!url.pathname.startsWith('/api/')) return fail(404, 'NOT_FOUND', 'Rota não encontrada.')
      if (url.pathname === '/api/integrations/whatsapp/events') return send(202, await ingest(req, res, url))
      if (url.pathname === '/api/integrations/updates/packages') {
        const result=await updatesIngest(req,res)
        return send(202,result)
      }
      const queueRoute=/^\/api\/integrations\/gmail\/queue\/(enqueue|claim|ack|status|overview)$/.exec(url.pathname)
      if(queueRoute){
        const result=await gmailQueueEndpoint(req,res,queueRoute[1] as 'enqueue'|'claim'|'ack'|'status'|'overview')
        return send(200,result)
      }
      if (url.pathname === '/api/integrations/gmail/intake-notices') {
        const result=await gmailIntakeIngest(req,res)
        return send(202,result)
      }
      if (url.pathname === '/api/integrations/gmail/intake-candidates') {
        const result=await gmailCandidateIngest(req,res)
        return send(202,result)
      }
      if (url.pathname.startsWith('/api/integrations/')) return fail(404, 'NOT_FOUND', 'Rota não encontrada.')
      if (req.method === 'GET' && url.pathname === '/api/health') return send(200, { status: 'ok', source: { system: 'app', storage: 'sqlite' }, capabilities: { atendimentos: true, messages: false, ai: false, erp: false } })
      if (req.method === 'GET' && url.pathname === '/api/ready') {
        if (!configured) return fail(503, 'AUTH_NOT_CONFIGURED', 'O acesso ainda não foi configurado.')
        try { options.atendimentos.ready() } catch { return fail(503, 'DATABASE_UNAVAILABLE', 'O armazenamento do aplicativo está indisponível.') }
        return send(200, { status: 'ready', revision: options.revision ?? null, source: 'app', storage: 'sqlite' })
      }
      const cookie = req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? ''
      const authenticated = (sessions.get(cookie) ?? 0) > now()
      if (cookie && !authenticated) {sessions.delete(cookie);roles.delete(cookie)}

      // TV credentials never participate in the general ERP session gate.
      if(url.pathname==='/api/tv/1/data'||url.pathname==='/api/tv/1/activate'){
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(url.pathname.endsWith('/data')){
          if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Use GET.')
          const cookies=(req.headers.cookie??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith('funix_tv1='))
          if(cookies.length!==1||!tvAccess.authorized(cookies[0]!.slice('funix_tv1='.length)))return fail(401,'TV_AUTH_REQUIRED','Autorize este aparelho na Gestão à Vista do FunixERP.')
          return send(200,readTv01(options.atendimentos.db,now()))
        }
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(req.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')return fail(415,'JSON_REQUIRED','Envie JSON.')
        const address=loginRateLimitIdentity(req.socket.remoteAddress,req.headers,trustedLoginProxies)
        const previous=tvAttempts.get(address),attempt=previous&&previous.expires>now()?previous:{count:0,expires:now()+15*60*1000}
        if(attempt.count>=20)return fail(429,'TV_RATE_LIMIT','Muitas tentativas. Tente novamente mais tarde.')
        if(!tvAttempts.has(address)&&tvAttempts.size>=maxAttemptBuckets){
          for(const [key,entry] of tvAttempts)if(entry.expires<=now())tvAttempts.delete(key)
          if(tvAttempts.size>=maxAttemptBuckets)tvAttempts.delete(tvAttempts.keys().next().value!)
        }
        attempt.count++;tvAttempts.set(address,attempt)
        const body=await readJson(req,1024)
        const token=body&&typeof body==='object'&&'token' in body?body.token:null
        const session=tvAccess.redeem(token)
        if(!session)return fail(401,'TV_ACTIVATION_INVALID','Link de ativação inválido, usado ou vencido.')
        tvAttempts.delete(address)
        res.setHeader('Set-Cookie','funix_tv1='+session+'; HttpOnly; SameSite=Strict; Path=/api/tv/1; Max-Age='+tvSessionSeconds+(secure?'; Secure':''))
        return send(200,{activated:true})
      }

      if(url.pathname==='/api/erp/tv/devices'){
        if(!authenticated)return fail(401,'AUTH_REQUIRED','Entre no FunixERP.')
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(req.method==='GET')return send(200,{devices:tvAccess.list()})
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(req.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,1024)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
        if(body&&typeof body==='object'&&'action' in body){
          if(body.action==='issue'&&'label' in body)return send(200,tvAccess.issue(body.label))
          if(body.action==='revoke'&&'id' in body)return send(200,tvAccess.revoke(body.id))
        }
        return fail(400,'TV_ACTION','Ação inválida.')
      }

      if(url.pathname===batchApprovalPath){
        if(!batches)return fail(404,'NOT_FOUND','Rota não encontrada.')
        if(req.method==='GET'){
          res.setHeader('Content-Type','text/html; charset=utf-8')
          res.setHeader('Content-Security-Policy',batchApprovalPolicy)
          res.writeHead(200);res.end(batchApprovalPage);return
        }
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        if(!authenticated)return fail(401,'AUTH_REQUIRED','Entre no FunixERP para revisar o lote.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,1024)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
        return send(200,{ok:true,requestId,data:batches.humanRequest(body,createHash('sha256').update(cookie).digest('hex'),requestId)})
      }

      if(url.pathname===documentDeliveryPath){
        if(req.method==='GET'){
          res.setHeader('Content-Type','text/html; charset=utf-8')
          res.setHeader('Content-Security-Policy',documentPagePolicy)
          res.writeHead(200);res.end(documentPage);return
        }
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(!authenticated)return fail(401,'AUTH_REQUIRED','Entre no FunixApp para baixar o arquivo.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const request=await readJson(req,512)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a solicitação.')
        return sendDocument(deliveries.redeem(request))
      }

      if (url.pathname === '/api/session') {
        if (req.method === 'GET') return send(200, { authenticated, configured, ...(authenticated&&roles.get(cookie)==='director'?{exportCsv:true}:{}), ...(authenticated&&review?{knowledge:true}:{}) })
        if (!['POST', 'DELETE'].includes(req.method ?? '')) return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem da solicitação não autorizada.')
        if (req.method === 'DELETE') {
          review?.revoke(cookie)
          sessions.delete(cookie);roles.delete(cookie)
          res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0${secure ? '; Secure' : ''}`)
          return send(200, { authenticated: false, configured })
        }
        if (!configured) return fail(503, 'AUTH_NOT_CONFIGURED', 'O acesso ao aplicativo ainda não foi configurado no servidor.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie um corpo JSON.')
        const address = loginRateLimitIdentity(req.socket.remoteAddress, req.headers, trustedLoginProxies)
        const previous = attempts.get(address)
        const attempt = previous && previous.expires > now() ? previous : { count: 0, expires: now() + 15 * 60 * 1000 }
        if (attempt.count >= 8) return fail(429, 'LOGIN_RATE_LIMIT', 'Muitas tentativas de acesso. Aguarde 15 minutos.')
        attempt.count += 1
        // Prevent spoofed or highly distributed addresses from growing memory without bound.
        if (!attempts.has(address) && attempts.size >= maxAttemptBuckets) {
          for (const [key, entry] of attempts) if (entry.expires <= now()) attempts.delete(key)
          // Evict the oldest bucket instead of denying every new visitor under distributed load.
          if (attempts.size >= maxAttemptBuckets) attempts.delete(attempts.keys().next().value!)
        }
        attempts.set(address, attempt)
        const body = await readJson(req, 1024)
        const password = body && typeof body === 'object' && 'password' in body ? body.password : null
        const digest=typeof password==='string'&&password.length<=256?scryptSync(password,salt,32):null
        const role=digest&&supervisor&&timingSafeEqual(digest,supervisor)?'supervisor':digest&&director&&timingSafeEqual(digest,director)?'director':null
        if (!digest||(!role&&!timingSafeEqual(digest,expected))) return fail(401, 'INVALID_CREDENTIALS', 'Senha incorreta.')
        attempts.delete(address)
        for (const [id, expires] of sessions) if (expires <= now()) {sessions.delete(id);roles.delete(id)}
        if (sessions.size >= 100) return fail(503, 'SESSION_LIMIT', 'Limite de sessões atingido.')
        const token = randomBytes(32).toString('hex')
        sessions.set(token, now() + duration)
        if(role)roles.set(token,role)
        res.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${duration / 1000}${secure ? '; Secure' : ''}`)
        return send(200, { authenticated: true, configured, ...(review?{knowledge:true}:{}) })
      }

      if (!authenticated) return fail(401, 'AUTH_REQUIRED', 'Entre no aplicativo para consultar os registros.')
      const role=roles.get(cookie)??'commercial'
      const actor='Sessão Web '+createHash('sha256').update('yard-session:').update(cookie).digest('hex')
      if(req.method!=='GET'&&role!=='commercial'&&(
        url.pathname.startsWith('/api/financeiro/')||url.pathname.startsWith('/api/erp/finance/')||
        /\/experiencia\/(financeiro|comercial)$/.test(url.pathname)))
        return fail(403,'COMMERCIAL_REQUIRED','Entre com o acesso comercial para realizar este lançamento.')
      if(url.pathname==='/api/conhecimento'){
        if(!review||url.search)return fail(404,'NOT_FOUND','Indisponível.')
        if(req.method==='POST'){
          if(req.headers.origin!==origin||!req.headers['content-type']?.startsWith('application/json'))return fail(403,'FORBIDDEN','Origem inválida.')
          const body=await readJson(req,1024)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          const status=review.unlock(cookie,body&&typeof body==='object'&&'password' in body?body.password:null)
          return status===200?send(200,{ok:true}):fail(status,'FORBIDDEN',status===429?'Aguarde 15 minutos.':'Acesso administrativo negado.')
        }
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        try{
          const html=review.read(cookie)
          if(!html)return fail(403,'FORBIDDEN','Acesso administrativo necessário.')
          res.setHeader('Content-Type','text/html; charset=utf-8')
          res.setHeader('Content-Security-Policy',"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
          res.setHeader('Cross-Origin-Opener-Policy','same-origin')
          res.end(html)
          return
        }catch{return fail(503,'UNAVAILABLE','Revisão indisponível.')}
      }
      if(url.pathname==='/api/central-validacao-cilia'||url.pathname==='/api/central-validacao-cilia/memorizar'||url.pathname==='/api/central-validacao-cilia/criar-cenario'){
        const create=url.pathname.endsWith('/criar-cenario')
        const remember=url.pathname.endsWith('/memorizar')
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(req.method==='GET'&&!remember&&!create)return send(200,{enabled:ciliaPreviewEnabled,maxBytes:CILIA_UPLOAD_MAX_BYTES,canWrite:false,dictionaryAvailable:ciliaDictionaryAvailable(),dictionaryCanRemember:ciliaDictionaryCanRemember(),scenarioAvailable:ciliaScenarioAvailable()})
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use GET ou POST.')
        if(!ciliaPreviewEnabled)return fail(403,'CILIA_PREVIEW_DISABLED','A prévia Cilia não está habilitada.')
        if(create&&!ciliaScenarioAvailable())return fail(403,'CILIA_APPLY_DISABLED','Criação de cenário Cilia desabilitada neste ambiente.')
        if(remember&&!ciliaDictionaryCanRemember())return fail(403,'CILIA_DICTIONARY_DISABLED','Memorização Cilia desabilitada neste ambiente.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(req.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(ciliaPreviewBusy)return fail(429,'CILIA_PREVIEW_BUSY','Outra prévia Cilia está em andamento. Tente novamente.')
        ciliaPreviewBusy=true
        try{
          const body=await readJson(req,4*Math.ceil(CILIA_UPLOAD_MAX_BYTES/3)+256*1024)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          const request=readCiliaValidationRequest(body)
          if(create!==!!request.createConfirmed||create&&request.rememberIds)return fail(422,'CILIA_APPLY_INVALID','Confirme a criação do cenário em uma operação separada.')
          if(remember!==!!request.rememberIds)return fail(422,'CILIA_DICTIONARY_INVALID','Confirme explicitamente as equivalências na rota de memorização.')
          const attendance=request.attendanceId?options.atendimentos.get(request.attendanceId,true):undefined
          if(attendance&&(attendance.closedAt||attendance.purpose==='non_commercial'))return fail(422,'CILIA_ATTENDANCE_INVALID','Selecione um Atendimento comercial aberto.')
          const upload=readCiliaPreviewUpload(request.upload)
          const intent=create?createHash('sha256').update(JSON.stringify([request.attendanceId,request.attendanceRevision,request.expected,upload.steering,request.dictionaryRevision,request.reviewSteering,request.corrections,request.dimensions])).digest('hex'):undefined
          if(create&&attendance&&intent){
            const evidence=createHash('sha256').update(upload.bytes).digest('hex')
            if(request.expected?.evidenceSha256!==evidence)return fail(409,'CILIA_REVIEW_STALE','Arquivo alterado. Releia o PDF.')
            const replay=ciliaImports.replayCentral(attendance.id,evidence,intent)
            if(replay)return send(200,replay)
          }
          if(attendance&&request.expected&&request.attendanceRevision!==attendance.revision)return fail(409,'CILIA_REVIEW_STALE','Atendimento alterado. Releia o PDF.')
          const attendanceState=attendance?pricing.settings(attendance.id):undefined
          const catalog=commercial.catalogs().items,configuration=pricing.get()
          const preview=await consultCiliaPreview(request.upload,catalog,attendance?{id:attendance.id,plate:attendance.plate,revision:attendance.revision}:{id:'cilia-validation',plate:'',revision:0})
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a consulta.')
          if(attendance){
            const current=options.atendimentos.get(attendance.id,true)
            if(current.revision!==attendance.revision||current.plate!==attendance.plate||current.closedAt||current.purpose==='non_commercial')
              return fail(409,'CILIA_REVIEW_STALE','Atendimento alterado durante a leitura. Tente novamente.')
            if(preview.plateComparison==='mismatch')return fail(422,'CILIA_PLATE_REVIEW','Placa do PDF diverge do Atendimento selecionado.')
          }
          if(!sameCiliaContext(ciliaReviewContext(catalog,configuration.revision,attendanceState?.revision??0),ciliaReviewContext(commercial.catalogs().items,pricing.get().revision,attendance?pricing.settings(attendance.id).revision:0)))
            return fail(409,'CILIA_REVIEW_STALE','Catálogo ou preços alterados durante a consulta. Tente novamente.')
          const enabled=ciliaDictionaryAvailable()
          const steering=readCiliaPreviewUpload(request.upload).steering
          let dictionary=enabled?ciliaDictionary.preview(preview,steering,catalog):{matches:[],learnableOperationIds:[],revision:0}
          if(request.expected&&(enabled||request.dictionaryRevision!==undefined||request.reviewSteering!==undefined)&&
            (request.dictionaryRevision!==dictionary.revision||request.reviewSteering!==steering))
            return fail(409,'CILIA_REVIEW_STALE','Dicionário ou posição do volante mudou. Releia o PDF.')
          let plan:{review:CiliaScopeReview;comparison:CiliaComparison|null}|undefined
          const result=projectCiliaValidation(preview,catalog,configuration,dictionary,request.corrections,request.dimensions,request.expected,attendanceState,(review,comparison)=>{plan={review,comparison}})
          const blockers=ciliaScenarioBlockers(preview,result,plan?.comparison??null)
          if(create){
            if(!attendance||!plan||!intent||!request.expected||request.dictionaryRevision!==dictionary.revision||request.reviewSteering!==steering||blockers.length)return fail(422,'CILIA_APPLY_INVALID',blockers.join(' ')||'Revise e confirme o Atendimento e a composição.')
            const applied=ciliaImports.apply(preview,readCiliaApplyRequest({...request.upload,review:plan.review,confirmed:true,externalServicesReviewed:false,exclusions:[],negotiateLabor:true}),intent)
            return send(applied.created?201:200,applied)
          }
          let candidates=ciliaValidationLearning(preview,result,request.corrections,dictionary),saved:number|undefined
          if(remember&&request.rememberIds){
            if(!ciliaDictionaryCanRemember()||steering==='unknown'||result.pricingErrors.length||!request.expected||request.dictionaryRevision!==dictionary.revision)
              return fail(422,'CILIA_DICTIONARY_INVALID','Revise os vínculos elegíveis e a posição do volante antes de memorizar.')
            const review=ciliaValidationLearningReview(preview,result,candidates,request.rememberIds)
            const receipt=ciliaDictionary.remember(preview,steering,review,request.rememberIds,dictionary.revision,catalog)
            saved=receipt.saved
            // Only dictionary metadata changes. Do not reproject a newly learned mapping into another row of the same review.
            dictionary=ciliaDictionary.preview(preview,steering,catalog)
            candidates=ciliaValidationLearning(preview,result,request.corrections,dictionary)
          }
          const reused=dictionary.matches.filter(m=>m.entry.state==='active'&&result.pieces.some(p=>!p.residual&&p.pieceId===m.entry.pieceId&&p.services.some(s=>s.serviceId===m.entry.serviceId&&s.rows.some(r=>r.operations.some(o=>o.id===m.operationId))))).length
          return send(200,{...result,scenario:{enabled:ciliaScenarioAvailable(),blockers,receipt:attendance&&ciliaScenarioAvailable()?ciliaImports.findByEvidence(attendance.id,preview.evidenceSha256):undefined},...(attendance?{attendance:{id:attendance.id,revision:attendance.revision,displayNumber:attendance.displayNumber,plate:attendance.plate,plateComparison:preview.plateComparison}}:{}),dictionary:{enabled,revision:dictionary.revision,steering,reused,canRemember:ciliaDictionaryCanRemember(),learnableOperationIds:ciliaDictionaryCanRemember()?candidates.map(c=>c.operationId).slice(0,100):[],saved},pricingAssumptions:[...(result.pricingAssumptions??[]),...(!enabled?['Dicionário persistente não habilitado neste ambiente.']:steering==='unknown'?['Volante não informado: equivalências persistentes não aplicadas.']:[])]})
        }finally{ciliaPreviewBusy=false}
      }
      const experienceCopilotRoute=/^\/api\/erp\/experiences\/([a-zA-Z0-9-]{1,100})\/copiloto$/.exec(url.pathname)
      if(experienceCopilotRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para consultar o Copiloto.')
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(req.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase()!=='application/json')return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a solicitação.')
        const controller=new AbortController()
        const disconnect=()=>{if(!res.writableEnded)controller.abort()}
        res.once('close',disconnect)
        try{
          const result=await experienceCopilot(experienceCopilotRoute[1]!,body,AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]))
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a consulta.')
          return send(200,result)
        }finally{res.off('close',disconnect)}
      }
      if(url.pathname==='/api/central/export'){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Use GET.')
        if(role!=='director')return fail(403,'DIRECTOR_REQUIRED','Exportação exclusiva da direção.')
        const name=url.searchParams.get('dataset')??''
        const csv=centralCsv(options.atendimentos.db,name)
        res.setHeader('Content-Type','text/csv; charset=utf-8')
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Content-Disposition','attachment; filename="funix-'+name+'.csv"')
        return res.end(csv)
      }
      if (url.pathname.startsWith('/api/erp/')) {
        const [, , , module, ...segments] = url.pathname.split('/')
        const handler = module && erpHandlers.get(module)
        if (!handler) return fail(404, 'NOT_FOUND', 'Área operacional indisponível.')
        const method = req.method
        if (method !== 'GET' && method !== 'POST')
          return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        let body: unknown
        if (method === 'POST') {
          if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem não autorizada.')
          if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json')
            return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
          body = await readJson(req, 64 * 1024)
          if ((sessions.get(cookie) ?? 0) <= now())
            return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante a solicitação.')
        }
        const action=body&&typeof body==='object'&&'action' in body?body.action:null
        if(method==='POST'&&module==='workshop'){
          const movement=segments.join('/')==='movement'
          if(movement&&['departure','confirm-yard-delivery','return-without-work'].includes(String(action)))
            return fail(409,'USE_DELIVERY','Use Registrar entrega para identificar a retirada e consolidar o saldo.')
          if((segments.join('/')==='stage-plan'||movement&&['block','unblock','observe','phase','awaiting-start'].includes(String(action)))&&role!=='supervisor')
            return fail(403,'SUPERVISOR_REQUIRED','Entre com o acesso de supervisor para atualizar a Oficina.')
        }
        if(method==='POST'&&role!=='commercial'&&(module==='lifecycle'||module==='workshop'&&action==='entry'))
          return fail(403,'COMMERCIAL_REQUIRED','Entre com o acesso comercial.')
        return send(200, handler({
          db: options.atendimentos.db, method, path: '/' + segments.join('/'), query: url.searchParams, body, now,
          actor: method === 'POST' ? actor : undefined,
        }))
      }

      if (url.pathname === '/api/financeiro') {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        return send(200, finance.overview())
      }
      const financeTitleRoute = url.pathname === '/api/financeiro/titulos'
      const financeSettlementRoute = /^\/api\/financeiro\/titulos\/([^/]{1,100})\/baixas(?:\/([^/]{1,100}))?$/.exec(url.pathname)
      if (financeTitleRoute || financeSettlementRoute) {
        const titleId = financeSettlementRoute?.[1]
        const settlementId = financeSettlementRoute?.[2]
        if (req.method !== (settlementId ? 'DELETE' : 'POST')) return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem não autorizada.')
        if (titleId && settlementId) return send(200, finance.reverse(titleId, settlementId))
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
        const body = await readJson(req, 8192)
        if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante a solicitação.')
        return send(201, titleId ? finance.settle(titleId, body) : finance.create(body))
      }
      if (url.pathname === '/api/operacao') {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        return send(200, production.listInOperation(url.searchParams.get('agendados') === '1'))
      }
      const commercialRoute=/^\/api\/atendimentos\/([^/]{1,100})\/experiencia\/comercial$/.exec(url.pathname)
      if(commercialRoute&&req.method==='POST'){
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,16384)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
        return send(200,changeCommercial(options.atendimentos.db,commercialRoute[1]!,body,actor,now()))
      }
      const experienceFinanceRoute = /^\/api\/atendimentos\/([^/]{1,100})\/experiencia\/financeiro$/.exec(url.pathname)
      if (experienceFinanceRoute) {
        const at = experienceFinanceRoute[1]!
        if (req.method === 'GET') return send(200, finance.experience(at))
        if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
        const body = await readJson(req, 1024)
        if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada.')
        return send(201, finance.experienceEntry(at, body,actor))
      }
      if(url.pathname==='/api/atualizacoes/analises-gmail'){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        const ids=url.searchParams.has('ids')?(url.searchParams.get('ids')?url.searchParams.get('ids')!.split(','):[]):undefined
        if(ids&&(ids.length>100||ids.some(id=>!/^[0-9a-f-]{36}$/.test(id))))return fail(422,'GMAIL_ANALYSIS_INVALID','Identificadores inválidos.')
        return send(200,options.gmailAnalysis?{...options.gmailAnalysis.list(ids),scope:options.gmailAnalysis.scopeStatus()}:{enabled:false,items:[]})
      }
      const analysisRetry=/^\/api\/atualizacoes\/avisos-gmail\/([0-9a-f-]{36})\/analisar$/.exec(url.pathname)
      if(analysisRetry){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(!options.gmailAnalysis)return fail(503,'GMAIL_ANALYSIS_DISABLED','Análise contextual ainda não configurada.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a solicitação.')
        const analysis=options.gmailAnalysis.retry(analysisRetry[1]!,body as {requestId:string,revision:number,snapshotHash:string},'funix_operator')
        options.gmailAnalysis.kick()
        return send(202,analysis)
      }
      // Intake authorization only permits analysis, never changes in the ERP or Drive.
      const intakeDecisionMatch=/^\/api\/atualizacoes\/avisos-gmail\/([0-9a-f-]{36})\/decisao$/.exec(url.pathname)
      if(url.pathname==='/api/atualizacoes/avisos-gmail' || intakeDecisionMatch){
        if(req.method==='GET' && !intakeDecisionMatch){
          if([...url.searchParams.keys()].some(k=>!['visao','q'].includes(k)))return fail(400,'GMAIL_INTAKE_QUERY_INVALID','Filtro inválido.')
          const view=url.searchParams.get('visao')??'open'
          const query=url.searchParams.get('q')??''
          if(!['open','closed','all'].includes(view)||query.length>160)return fail(400,'GMAIL_INTAKE_QUERY_INVALID','Filtro inválido.')
          const available=process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED==='true' &&
            hasGmailIntakeSchema(options.atendimentos.db)
          return send(200,{...(options.gmailAnalysis?options.gmailAnalysis.listNotices(view as 'open'|'closed'|'all',query):gmailIntake.list(view as 'open'|'closed'|'all',query)),
            decisionsEnabled:available && process.env.FUNIX_GMAIL_INTAKE_DECISIONS_ENABLED==='true'})
        }
        if(req.method!=='POST'||!intakeDecisionMatch)return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED!=='true'||
          process.env.FUNIX_GMAIL_INTAKE_DECISIONS_ENABLED!=='true'||
          !hasGmailIntakeSchema(options.atendimentos.db))
          return fail(503,'GMAIL_INTAKE_DECISIONS_DISABLED','Autorização de triagem indisponível.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))
          return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a decisão.')
        const decided=gmailIntake.decide(intakeDecisionMatch[1]!,body as GmailIntakeDecisionInput,'funix_operator')
        if(decided.status==='authorized'&&options.gmailAnalysis?.isEligible(decided.id)){options.gmailAnalysis.schedule(decided.id);options.gmailAnalysis.kick()}
        return send(200,decided)
      }
      // Operator decisions and clarifications require authenticated same-origin sessions.
      // Preparing a proposal or authorizing it does not execute an external action.
      const decisionMatch = new RegExp('^/api/atualizacoes/([0-9a-f-]{36})/decisao$').exec(url.pathname)
      const clarificationMatch = new RegExp('^/api/atualizacoes/([0-9a-f-]{36})/complementar$').exec(url.pathname)
      if (url.pathname === '/api/atualizacoes' || decisionMatch || clarificationMatch) {
        if (url.pathname === '/api/atualizacoes') {
          if (req.method !== 'GET') return fail(405,'METHOD_NOT_ALLOWED','A consulta de pacotes é somente leitura.')
          if ([...url.searchParams.keys()].some(k=>!['visao','q'].includes(k))) return fail(400,'PACKAGE_QUERY_INVALID','Filtro inválido.')
          const visao=url.searchParams.get('visao')??'open'
          const query=url.searchParams.get('q')??''
          if (!['open','closed','all'].includes(visao) || query.length>160) return fail(400,'PACKAGE_QUERY_INVALID','Filtro inválido.')
          const available=hasUpdatePackageSchema(options.atendimentos.db)&&process.env.FUNIX_UPDATES_STORAGE_ENABLED==='true'
          return send(200,{...updates.list(visao as 'open'|'closed'|'all',query,Boolean(options.gmailAnalysis)),
            decisionsEnabled:available&&process.env.FUNIX_UPDATES_DECISIONS_ENABLED==='true',
            clarificationsEnabled:available&&process.env.FUNIX_UPDATES_CLARIFICATIONS_ENABLED==='true'})
        }
        if (req.method!=='POST') return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if (clarificationMatch) {
          if(process.env.FUNIX_UPDATES_STORAGE_ENABLED!=='true' || process.env.FUNIX_UPDATES_CLARIFICATIONS_ENABLED!=='true' ||
            !hasUpdatePackageSchema(options.atendimentos.db)) return fail(503,'PACKAGE_CLARIFICATIONS_DISABLED','Complementação indisponível.')
        } else if(process.env.FUNIX_UPDATES_STORAGE_ENABLED!=='true' || process.env.FUNIX_UPDATES_DECISIONS_ENABLED!=='true' ||
          !hasUpdatePackageSchema(options.atendimentos.db)) return fail(503,'PACKAGE_DECISIONS_DISABLED','Aprovações ainda não estão habilitadas.')
        if (req.headers.origin!==origin) return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if ((sessions.get(cookie)??0)<=now()) return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a decisão.')
        if (clarificationMatch) {
          const pkg=updates.submitClarification(clarificationMatch[1]!,body as UpdatePackageClarification,'funix_operator')
          if(options.gmailAnalysis?.revise(pkg.id))options.gmailAnalysis.kick()
          return send(202,pkg)
        }
        return send(200,updates.decide(decisionMatch![1]!,body as UpdatePackageDecision,'funix_operator'))
      }

      if(req.method==='GET'&&url.pathname==='/api/cotacoes/capacidade'){
        const enabled=Boolean(options.quotePilot)&&(process.env.NODE_ENV!=='production'||process.env.FUNIX_QUOTE_ENABLED==='true')
        return send(200,{enabled,diagnosisEnabled:enabled&&process.env.FUNIX_DIAGNOSIS_QUOTE_ENABLED==='true'})
      }
      const savedComponentQuoteRoute=/^\/api\/atendimentos\/([^/]{1,100})\/componentes\/([^/]{1,100})\/cotar$/.exec(url.pathname)
      if(savedComponentQuoteRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para cotar.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(!options.quotePilot||(process.env.NODE_ENV==='production'&&process.env.FUNIX_QUOTE_ENABLED!=='true')||process.env.FUNIX_DIAGNOSIS_QUOTE_ENABLED!=='true')return fail(503,'QUOTE_DISABLED','Cotação indisponível.')
        const body=await readJson(req,1024),context=readSavedComponentQuoteContext(options.atendimentos.db,savedComponentQuoteRoute[1]!,savedComponentQuoteRoute[2]!,body)
        if(!context.query)return send(200,{status:'needs_details',offers:[],observedAt:new Date(now()).toISOString(),expiresAt:new Date(now()).toISOString(),cached:false})
        const controller=new AbortController(),cancel=()=>{if(!res.writableEnded)controller.abort()}
        res.once('close',cancel)
        try{
          const result=await options.quotePilot.run(context.query,cookie,controller.signal)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a consulta.')
          context.revalidate()
          return send(200,result)
        }finally{res.off('close',cancel)}
      }
      const quoteRoute=/^\/api\/atendimentos\/([^/]{1,100})\/copiloto\/cotar$/.exec(url.pathname)
      if(quoteRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para cotar.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(!options.quotePilot||(process.env.NODE_ENV==='production'&&process.env.FUNIX_QUOTE_ENABLED!=='true'))return fail(503,'QUOTE_DISABLED','Cotação indisponível.')
        const body=await readJson(req,1024),context=readQuoteContext(options.atendimentos.db,quoteRoute[1]!,body,cookie)
        if(!context.query)return send(200,{status:'needs_details',offers:[],observedAt:new Date(now()).toISOString(),expiresAt:new Date(now()).toISOString(),cached:false})
        const controller=new AbortController(),cancel=()=>{if(!res.writableEnded)controller.abort()}
        res.once('close',cancel)
        try{
          const result=await options.quotePilot.run(context.query,cookie,controller.signal)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a consulta.')
          context.revalidate()
          return send(200,result)
        }finally{res.off('close',cancel)}
      }
      // Explicit native links are scoped to the confirmed contact period, never to a provider handle.
      const nativeLinksRoute=/^\/api\/customer-records\/([a-f0-9-]{36})\/chat\/([a-f0-9-]{36}|[a-f0-9]{32})\/atendimentos(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname)
      const nativeLinksEnabled=!!options.v20Associations&&!!options.evolutionChat&&(!options.conversationRuntime||!!options.conversationRuntime.authority)&&
        !!options.atendimentos.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='atendimento_conversation_links'").get()
      if(nativeLinksRoute&&nativeLinksEnabled){
        const [,contactId,periodId,linkId]=nativeLinksRoute
        if(url.search)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        if(contactChannels.reactivatedPeriodContact(periodId!)!==contactId)return fail(404,'CHAT_NOT_FOUND','Período não encontrado.')
        if(req.method==='GET'&&!linkId)return send(200,contactChannels.nativePeriodLinks(contactId!,periodId!))
        if(!(req.method==='POST'&&!linkId||req.method==='DELETE'&&linkId))return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,2048)
        if(!body||typeof body!=='object'||Array.isArray(body))return fail(400,'INVALID_REFERENCE','Vínculo inválido.')
        const input=body as Record<string,unknown>
        if(typeof input.requestId!=='string'||typeof input.reason!=='string')return fail(400,'INVALID_REFERENCE','Confirme o motivo.')
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
        if(req.method==='DELETE'){
          if(Object.keys(input).some(k=>!['requestId','reason'].includes(k)))return fail(400,'INVALID_REFERENCE','Vínculo inválido.')
          return send(200,contactChannels.unlinkReactivatedAtendimento(contactId!,periodId!,linkId!,input.requestId,input.reason))
        }
        if(Object.keys(input).some(k=>!['atendimentoId','revision','requestId','reason'].includes(k))||
          typeof input.atendimentoId!=='string'||!/^[a-f0-9-]{36}$/.test(input.atendimentoId)||typeof input.revision!=='number')
          return fail(400,'INVALID_REFERENCE','Selecione o Atendimento salvo.')
        return send(200,contactChannels.linkReactivatedAtendimento(contactId!,periodId!,input.atendimentoId,input.revision,input.requestId,input.reason))
      }
      const prepareConversationRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/prepare-conversation$/.exec(url.pathname)
      if(prepareConversationRoute&&options.conversationRuntime?.authority){
        if(req.method!=='POST'||url.search)return fail(400,'CHAT_INVALID_QUERY','Solicitação inválida.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,1024)
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['contactIndex','revision'].includes(k)))return fail(400,'INVALID_REFERENCE','Contato inválido.')
        const input=body as {contactIndex?:unknown;revision?:unknown}
        if(typeof input.contactIndex!=='number'||typeof input.revision!=='number')return fail(400,'INVALID_REFERENCE','Contato inválido.')
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
        // The saved Contact selects a period, never a transport number. Native
        // periods must already have an explicit commercial link; opening one
        // does not select a sending context or create a V20 association.
        if(nativeLinksEnabled){
          const at=options.atendimentos.get(prepareConversationRoute[1]!,true)
          if(at.revision!==input.revision)return fail(409,'VERSION_CONFLICT','Salve e atualize o Atendimento antes de abrir a conversa.')
          if(!Number.isSafeInteger(input.contactIndex)||input.contactIndex<0||input.contactIndex>=100)
            return fail(400,'INVALID_REFERENCE','Contato inválido.')
          const ref=at.references?.contact[input.contactIndex]
          const period=ref?.id?options.atendimentos.db.prepare(`SELECT p.id FROM contact_conversations p
            WHERE p.contact_id=? AND p.instance='funix_comercial'
              AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)`).get(ref.id):null
          if(typeof period?.id==='string'){
            if(contactChannels.linkedReactivatedContact(at.id,period.id)!==ref?.id)
              return fail(409,'CHAT_EXPLICIT_LINK_REQUIRED','Vincule o Atendimento explicitamente pela conversa do Contato.')
            return send(200,{conversationId:period.id})
          }
        }
        return send(200,options.conversationRuntime.authority.prepareConversation(prepareConversationRoute[1]!,input.contactIndex,input.revision))
      }
      const localConversationsRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/conversations$/.exec(url.pathname)
      if(localConversationsRoute&&(nativeLinksEnabled||options.conversationRuntime?.authority)){
        if(req.method!=='GET'||url.search)return fail(400,'CHAT_INVALID_QUERY','Solicitação inválida.')
        options.atendimentos.get(localConversationsRoute[1]!)
        const items=options.conversationRuntime?.authority?.conversationsForAtendimento(localConversationsRoute[1]!)??[]
        const nativeItems=nativeLinksEnabled?contactChannels.nativeConversationsForAtendimento(localConversationsRoute[1]!):[]
        if(items.length||nativeItems.length||options.conversationRuntime?.authority)return send(200,{items:[...items,...nativeItems]})
        const existing=options.evolutionChat?.conversationForAtendimento(localConversationsRoute[1]!)
        return send(200,{items:existing?[{...existing,phone:null}]:[]})
      }
      const photoRoute=/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/profile-photo$/.exec(url.pathname)
      if(photoRoute&&options.evolutionChat){
        if(req.method!=='GET'||url.search)return fail(400,'CHAT_INVALID_QUERY','Solicitação inválida.')
        const photo=await options.evolutionChat.profilePhoto(photoRoute[1]!)
        if(!photo)return fail(404,'PHOTO_UNAVAILABLE','Foto indisponível.')
        res.writeHead(200,{'Content-Type':photo.mime,'Content-Length':photo.bytes.length,'Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'});res.end(photo.bytes);return
      }
      const contactMediaRoute=/^\/api\/customer-records\/([a-f0-9-]{36})\/chat\/([a-f0-9-]{36}|[a-f0-9]{32})\/messages\/([A-Za-z0-9_:-]{1,200})\/media$/.exec(url.pathname)
      if(contactMediaRoute){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Use GET.')
        if(process.env.FUNIX_EVOLUTION_MEDIA_ENABLED!=='true')return fail(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
        const page=url.searchParams.get('page')??'1'
        if([...url.searchParams.keys()].some(k=>k!=='page')||url.searchParams.getAll('page').length>1||!/^[1-9][0-9]{0,3}$/.test(page)||Number(page)>1000)return fail(400,'CHAT_INVALID_QUERY','Página inválida.')
        try{const result=await contactChannels.readMedia(contactMediaRoute[1]!,contactMediaRoute[2]!,contactMediaRoute[3]!,Number(page))
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          return send(200,result)
        }catch(e){if(e instanceof ServiceError)throw e;return fail(503,'CHAT_MEDIA_UNAVAILABLE','Não foi possível recuperar a mídia.')}
      }
      const contactChannelRoute=/^\/api\/customer-records\/([a-f0-9-]{36})\/(verify-whatsapp|reactivate-whatsapp|review-whatsapp|revoke-whatsapp|open-chat|chat)(?:\/([a-f0-9-]{36}|[a-f0-9]{32})\/(messages|send-text|send-media|message-states))?$/.exec(url.pathname)
      if(contactChannelRoute){
        const [,contactId,action,conversationId,operation]=contactChannelRoute
        if(req.method==='GET'&&action==='chat'&&conversationId&&operation==='messages'){
          if([...url.searchParams.keys()].some(k=>!['page','cursor','scope'].includes(k))||url.searchParams.getAll('page').length>1||url.searchParams.getAll('cursor').length>1)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
          const cursor=url.searchParams.get('cursor')??undefined
          if(cursor&&!/^[A-Za-z0-9_-]{1,900}$/.test(cursor))return fail(400,'CHAT_INVALID_QUERY','Cursor inválido.')
          const page=url.searchParams.get('page')??'1'
          if(!/^[1-9][0-9]{0,3}$/.test(page)||Number(page)>1000)return fail(400,'CHAT_INVALID_QUERY','Página inválida.')
          try{const result=await contactChannels.messages(contactId!,conversationId,Number(page),cursor)
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
            return send(200,result)
          }catch(e){if(e instanceof ServiceError)throw e;return providerFailure(e,'history')}
        }
        if(req.method!=='POST'||url.search)return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,operation==='send-media'?17*1024*1024:operation==='message-states'?32768:8192)
        if(!body||typeof body!=='object'||Array.isArray(body))return fail(400,'INVALID_CONTACT','Dados inválidos.')
        const input=body as Record<string,unknown>
        if(action==='chat'&&operation==='message-states'&&conversationId){
          if(Object.keys(input).length!==1||!Array.isArray(input.messages)||input.messages.length<1||input.messages.length>50||input.messages.some(m=>!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>!['messageId','version'].includes(k))||!chatIdentifier(m.messageId,200)||m.version!==undefined&&(typeof m.version!=='string'||!/^[a-f0-9]{64}$/.test(m.version))))return fail(400,'CHAT_INVALID_QUERY','Mensagens inválidas.')
          return send(200,contactChannels.states(contactId!,conversationId,input.messages))
        }
        if(action==='verify-whatsapp'&&!conversationId&&Object.keys(input).length===0){const result=await contactChannels.verify(contactId!);if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.');return send(200,result)}
        if(action==='review-whatsapp'&&!conversationId){
          if(Object.keys(input).length===0)return send(200,{items:contactChannels.pendingPeriodMessages(contactId!)})
          if(Object.keys(input).some(k=>!['confirmed','sequence','version','reason','requestId'].includes(k))||
            input.confirmed!==true||typeof input.sequence!=='number'||!Number.isSafeInteger(input.sequence)||input.sequence<1||
            typeof input.version!=='string'||!/^[a-f0-9]{64}$/.test(input.version)||
            typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.trim().length>500||
            typeof input.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(input.requestId))
            return fail(400,'INVALID_CONTACT','Confirme a atribuição e informe o motivo.')
          return send(200,contactChannels.reviewPeriodMessage(contactId!,input.sequence,input.version,input.reason.trim(),input.requestId))
        }
        if(action==='revoke-whatsapp'&&!conversationId){
          if(Object.keys(input).some(k=>!['confirmed','reason'].includes(k))||input.confirmed!==true||
            typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.trim().length>500)
            return fail(400,'INVALID_CONTACT','Confirme a revogação e informe o motivo.')
          return send(200,contactChannels.revokePeriod(contactId!,input.reason.trim()))
        }
        if(action==='reactivate-whatsapp'&&!conversationId){
          if(Object.keys(input).some(k=>!['confirmed','revision','reason'].includes(k))||
            input.confirmed!==true||typeof input.revision!=='number'||!Number.isSafeInteger(input.revision)||
            typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.trim().length>500)
            return fail(400,'INVALID_CONTACT','Confirme a titularidade e informe o motivo.')
          const result=await contactChannels.reactivate(contactId!,input.revision,input.reason.trim(),()=>{
            if((sessions.get(cookie)??0)<=now())throw new ServiceError(401,'AUTH_REQUIRED','Sessão encerrada.')
          })
          return send(200,result)
        }
        if(action==='open-chat'&&!conversationId&&(Object.keys(input).length===0||Object.keys(input).length===1&&input.canonical===true)){
          await contactChannels.verify(contactId!)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          const opened=contactChannels.open(contactId!,input.canonical===true)
          return send(200,{
            conversationId:opened.conversationId,
            ...(input.canonical===true&&opened.linksConversationId?{linksConversationId:opened.linksConversationId}:{}),
            linksEnabled:opened.isolated?nativeLinksEnabled:!!options.v20Associations&&(!options.conversationRuntime||!!options.conversationRuntime.authority),
            ...(opened.isolated&&nativeLinksEnabled?{nativePeriod:true}:{}),
          })
        }
        if(action==='chat'&&operation==='send-text'&&conversationId){
          if(process.env.FUNIX_EVOLUTION_SEND_ENABLED!=='true')return fail(503,'CHAT_SEND_DISABLED','Envio WhatsApp não habilitado.')
          if(Object.keys(input).some(k=>!['text','requestId','contextToken','confirmed'].includes(k))||input.confirmed!==true||typeof input.text!=='string'||typeof input.requestId!=='string'||typeof input.contextToken!=='string')return fail(400,'CHAT_SEND_INVALID','Confirme explicitamente a mensagem e o destinatário.')
          try{const receipt=await contactChannels.send(contactId!,conversationId,input.text,{requestId:input.requestId,contextToken:input.contextToken},()=>{if((sessions.get(cookie)??0)<=now())throw new ServiceError(401,'AUTH_REQUIRED','Sessão encerrada.')})
            return send(200,{state:'accepted',messageId:receipt.messageId})
          }catch(e){if(e instanceof ServiceError)throw e;return fail(502,'CHAT_SEND_UNCERTAIN','Envio não confirmado. Confira o WhatsApp antes de tentar novamente.')}
        }
        if(action==='chat'&&operation==='send-media'&&conversationId){
          if(process.env.FUNIX_EVOLUTION_MEDIA_ENABLED!=='true')return fail(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
          if(Object.keys(input).some(k=>!['kind','mimeType','base64','caption','requestId','contextToken','confirmed'].includes(k))||input.confirmed!==true||typeof input.requestId!=='string'||typeof input.contextToken!=='string'||typeof input.kind!=='string'||!['image','video','audio'].includes(input.kind)||typeof input.mimeType!=='string'||typeof input.base64!=='string'||input.caption!==undefined&&typeof input.caption!=='string')return fail(400,'CHAT_MEDIA_INVALID','Confirme a mídia e o destinatário.')
          const item={kind:input.kind as MediaKind,mimeType:input.mimeType,base64:input.base64,...(typeof input.caption==='string'?{caption:input.caption}:{})}
          try{const receipt=await contactChannels.sendMedia(contactId!,conversationId,item,{requestId:input.requestId,contextToken:input.contextToken},()=>{if((sessions.get(cookie)??0)<=now())throw new ServiceError(401,'AUTH_REQUIRED','Sessão encerrada.')})
            return send(200,{state:'accepted',messageId:receipt.messageId})
          }catch(e){if(e instanceof ServiceError)throw e;return fail(502,'CHAT_SEND_UNCERTAIN','Envio não confirmado. Confira a conversa antes de repetir.')}
        }
        return fail(400,'INVALID_CONTACT','Operação inválida.')
      }
      if(url.pathname==='/api/entity-segments'){
        const db=options.atendimentos.db
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        manageSegment(db,await readJson(req,4096))
        return send(200,segmentCatalog(db,listEntitySegments(db)))
      }
      if(url.pathname==='/api/entity-roles'){
        if(req.method==='GET')return send(200,{items:listEntityRoles(options.atendimentos.db),...(r2Ready(options.atendimentos.db)?segmentCatalog(options.atendimentos.db,listEntitySegments(options.atendimentos.db)):{segments:listEntitySegments(options.atendimentos.db)})})
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        return send(201,addEntityRole(options.atendimentos.db,await readJson(req,4096)))
      }
      const customerRoute=/^\/api\/customer-records(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname)
      if(customerRoute){
        const customers=new CustomerRepository(options.atendimentos.db),id=customerRoute[1]
        if(req.method==='GET'){
          if(id)return send(200,customerView(id))
          const kind=url.searchParams.get('kind')??''
          const results=customers.search(kind,url.searchParams.get('q')??'')
          const items=kind==='entity'?customers.withDisplayPhones(results):results.map(record=>
            record.kind==='contact'&&record.entityId?{...record,ownerName:customers.record(record.entityId).text}:record)
          return send(200,{items})
        }
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(req.method==='POST'&&!id || req.method==='PATCH'&&id){
          const saved=customers.save(await readJson(req,32768),id)
          if(!hasPrincipalEntity(options.atendimentos.db)){
            if(saved.kind==='entity')await contactChannels.verifyEntity(saved.id)
            else if(saved.kind==='contact')await contactChannels.verify(saved.id)
          }
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Cadastro salvo; a sessão encerrou durante a verificação. Entre novamente para consultá-lo.')
          return send(id?200:201,customerView(saved.id))
        }
        return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
      }
      // V20 N:N associations: opt-in, single authenticated operator and explicit Origin on writes.
      // These operations NEVER contact Evolution or change legacy chat/messages.
      if ((!options.conversationRuntime || options.conversationRuntime.authority) && options.evolutionChat && options.v20Associations && url.pathname.startsWith('/api/chat/conversations/')) {
        const associationRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/(atendimentos)(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname)
        const triageRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/atendimentos\/triagem$/.exec(url.pathname)
        const numberRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/atendimentos\/([a-f0-9-]{36})\/numeracao$/.exec(url.pathname)
        const contextRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/context$/.exec(url.pathname)
        const identityRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/identity$/.exec(url.pathname)
        const nativePeriodRoute=/^\/api\/chat\/conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/atendimentos$/.exec(url.pathname)
        const nativeContact=nativeLinksEnabled&&nativePeriodRoute?contactChannels.reactivatedPeriodContact(nativePeriodRoute[1]!):null
        if(nativeContact&&nativePeriodRoute){
          if(req.method!=='GET'||url.search)return fail(405,'METHOD_NOT_ALLOWED','Use o vínculo explícito pelo Contato.')
          return send(200,contactChannels.nativePeriodLinks(nativeContact,nativePeriodRoute[1]!))
        }
        const periodLinksRoute=/^\/api\/chat\/conversations\/([a-f0-9]{32})\/atendimentos$/.exec(url.pathname)
        if(periodLinksRoute&&req.method==='GET'){
          if(url.search)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
          const period=periodLinksRoute[1]!
          const rows=options.atendimentos.db.prepare(`SELECT DISTINCT a.atendimento_id FROM contact_conversation_links p
            JOIN v20_associations a ON a.id=p.association_id WHERE p.contact_conversation_id=? AND a.unlinked_at IS NULL`).all(period)
          const authority=options.conversationRuntime?.authority
          const handle=rows.map(row=>authority?.canonicalLinkedHandle(String(row.atendimento_id),period)).find(Boolean)
          if(!handle||!authority)return fail(404,'CHAT_NOT_FOUND','Conversa não encontrada.')
          const links=options.v20Associations.listActive(handle,authority.associationScope(handle))
          const items=links.items.filter(link=>link.periodConversationId===period&&authority.canonicalLinkedHandle(link.atendimentoId,period))
          const activeAtendimentoId=items.find(link=>authority.canonicalActiveJid(link.atendimentoId,period))?.atendimentoId??null
          return send(200,{items,activeAtendimentoId})
        }
        if (associationRoute || contextRoute || identityRoute || triageRoute || numberRoute) {
          const conversationId = (associationRoute?.[1] ?? contextRoute?.[1] ?? identityRoute?.[1] ?? triageRoute?.[1] ?? numberRoute?.[1])!
          const authority=options.conversationRuntime?.authority
          const contacts=options.evolutionChat.contacts
          if(contextRoute&&nativeLinksEnabled&&contactChannels.reactivatedPeriodContact(conversationId)){
            if(req.method!=='POST'||url.search)return fail(400,'CHAT_INVALID_QUERY','Solicitação inválida.')
            if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
            if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
            const input=await readJson(req,2048)
            if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||
              !('linkId' in input)||(input.linkId!==null&&(typeof input.linkId!=='string'||!/^[a-f0-9-]{36}$/.test(input.linkId))))
              return fail(400,'CHAT_INVALID_BODY','Contexto inválido.')
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
            return send(200,contactChannels.selectNativeContext(conversationId,input.linkId))
          }
          if(contextRoute&&conversationId.length===32){
            const period=conversationId
            if(req.method!=='POST'||url.search)return fail(400,'CHAT_INVALID_QUERY','Solicitação inválida.')
            if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
            if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
            const input=await readJson(req,2048)
            if(!input||typeof input!=='object'||Object.keys(input).length!==1||!('linkId' in input)||
              (input.linkId!==null&&typeof input.linkId!=='string'))
              return fail(400,'CHAT_INVALID_BODY','Contexto inválido.')
            const candidates=options.atendimentos.db.prepare(`SELECT a.atendimento_id,a.id FROM contact_conversation_links p
              JOIN v20_associations a ON a.id=p.association_id WHERE p.contact_conversation_id=? AND a.unlinked_at IS NULL
              AND (? IS NULL OR a.id=?)`).all(period,input.linkId,input.linkId)
            const row=candidates.find(candidate=>input.linkId!==null||authority?.canonicalActiveJid(String(candidate.atendimento_id),period))
            const handle=row?authority?.canonicalLinkedHandle(String(row.atendimento_id),period):null
            if(!handle||!authority)return fail(404,'CHAT_NOT_FOUND','Conversa ou vínculo não encontrado.')
            return send(200,{activeAtendimentoId:options.v20Associations.selectAtendimento(handle,input.linkId,authority.associationScope(handle)),conversationId:period})
          }
          const scope=identityRoute?undefined:(authority?.associationScope(conversationId) ??
            (contacts?.identities.providerJid(conversationId)?contacts.identities.associationScope(conversationId):undefined))
          if (!options.v20Associations.resolveRemoteJid(conversationId, 'funix_comercial')) return fail(404, 'CHAT_NOT_FOUND', 'Conversa não encontrada.')
          if ([...url.searchParams.keys()].length) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
          const identity=identityRoute?new SharedConversationIdentity(options.atendimentos.db,options.evolutionChat.observedConversation):undefined
          const numberReview=authority?new ShortNumberReview(options.atendimentos.db,options.evolutionChat.observedConversation):undefined
          if(numberRoute&&!numberReview)return fail(409,'CHAT_NUMBER_REVIEW_UNAVAILABLE','Revisão de numeração indisponível.')
          if(numberRoute&&numberReview&&req.method==='GET')return send(200,numberReview.preview(conversationId,numberRoute[2]!))
          if(identity&&req.method==='GET')return send(200,identity.preview(conversationId))
          if (associationRoute && req.method === 'GET' && !associationRoute[3]){
            let readIdentityBlocked=false
            if(authority)try{authority.technicalHistoryJid(conversationId)}
            catch(error){if(!(error instanceof ServiceError)||error.code!=='CHAT_IDENTITY_CONFLICT')throw error;readIdentityBlocked=true}
            const resolution=readIdentityBlocked?undefined:authority?.suggestAtendimentos(conversationId)
            const shortTriage=!!options.conversationRuntime?.read&&!!numberReview?.triageCandidate(conversationId)
            const result=options.v20Associations.listActive(conversationId,scope)
            const items=options.conversationRuntime?.read?result.items:
              result.items.map(({periodConversationId: _period,...link})=>link)
            return send(200, {...result,items,readIdentityBlocked,
              ...(numberReview?{numberReviewAvailable:numberReview.available(conversationId),
                historyOnly:scope?.some(id=>!!(reviewedNumber(options.atendimentos.db,id)||pendingShortNumber(options.atendimentos.db,id)))??false}:{}),
              ...(resolution?{suggestedAtendimentos:resolution.candidates,atendimentoConflict:resolution.conflict,
                canCreateTriage:!!options.conversationRuntime?.read&&resolution.canCreateTriage}:shortTriage?{canCreateTriage:true}:{}),
              sendAtendimentoId:options.evolutionChat.activeAtendimentoForConversation(conversationId)})
          }
          if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem não autorizada.')
          if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
          const body = await readJson(req, 2048)
          if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'CHAT_INVALID_BODY', 'Corpo inválido.')
          const input = body as Record<string, unknown>
          if(identity&&req.method==='POST')return send(200,identity.confirm(conversationId,input))
          if(numberRoute&&numberReview&&req.method==='POST')return send(200,numberReview.confirm(conversationId,numberRoute[2]!,input))
          if(triageRoute&&req.method==='POST'){
            if(Object.keys(input).length)return fail(400,'CHAT_INVALID_BODY','Campos inválidos.')
            if(!authority||!options.conversationRuntime?.read)
              return fail(409,'CHAT_TRIAGE_UNAVAILABLE','Conversa indisponível para triagem.')
            const result=authority.createTriageFromHistory(conversationId)
            return send(result.created?201:200,{atendimentoId:result.atendimentoId})
          }
          if (associationRoute && req.method === 'POST' && !associationRoute[3]) {
            if (Object.keys(input).some(key => !['atendimentoId','expectedRevision','requestId','reason'].includes(key)))
              return fail(400, 'CHAT_INVALID_BODY', 'Campos inválidos.')
            return send(201, options.v20Associations.link({
              conversationId, atendimentoId: input.atendimentoId as string, expectedRevision: input.expectedRevision as number,
              requestId: input.requestId as string, reason: input.reason as string,
            },scope))
          }
          if (associationRoute && req.method === 'DELETE' && associationRoute[3]) {
            if (Object.keys(input).some(key => !['expectedRevision','requestId','reason'].includes(key)))
              return fail(400, 'CHAT_INVALID_BODY', 'Campos inválidos.')
            return send(200, options.v20Associations.unlink({
              conversationId, linkId: associationRoute[3], expectedRevision: input.expectedRevision as number,
              requestId: input.requestId as string, reason: input.reason as string,
            },scope))
          }
          if (contextRoute && req.method === 'POST') {
            if (Object.keys(input).some(key => key !== 'linkId'))
              return fail(400, 'CHAT_INVALID_BODY', 'Campos inválidos.')
            if (!Object.hasOwn(input, 'linkId') || (input.linkId !== null && typeof input.linkId !== 'string'))
              return fail(400, 'CHAT_INVALID_BODY', 'Contexto inválido.')
            return send(200, { activeAtendimentoId: options.v20Associations.selectAtendimento(conversationId, input.linkId as string | null,scope) })
          }
          return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        }
      }
      // Resolve the current canonical Atendimento after a stale conversation list.
      // The opaque ID is registered by Evolution; no browser-supplied JID or phone.
      const statesRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/message-states$/.exec(url.pathname)
      const nativeStates=!!(statesRoute&&nativeLinksEnabled&&contactChannels.reactivatedPeriodContact(statesRoute[2]!))
      if(statesRoute&&options.evolutionChat&&(options.conversationRuntime?.read||nativeStates)){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(url.search)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const body=await readJson(req,32*1024) as {messages?:unknown}
        if(!body||Object.keys(body).length!==1||!Array.isArray(body.messages)||body.messages.length<1||body.messages.length>50||body.messages.some(item=>!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['messageId','version'].includes(key))||!chatIdentifier(item.messageId,200)||(item.version!==undefined&&(typeof item.version!=='string'||!/^[a-f0-9]{64}$/.test(item.version))))||new Set(body.messages.map(item=>item.messageId)).size!==body.messages.length)return fail(400,'CHAT_INVALID_QUERY','Mensagens inválidas.')
        try{
          if(nativeStates){
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
            if(!contactChannels.linkedReactivatedContact(statesRoute[1]!,statesRoute[2]!))return fail(404,'CHAT_NOT_LINKED','Conversa não vinculada.')
            return send(200,contactChannels.attributedStates(statesRoute[2]!,body.messages))
          }
          const result=await options.evolutionChat.messageStates(statesRoute[1]!,statesRoute[2]!,body.messages,contactChannels)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          return result?send(200,result):fail(404,'CHAT_NOT_LINKED','Conversa não vinculada.')
        }catch(cause){return providerFailure(cause,'history')}
      }
      const recoveryRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36})\/sync-history$/.exec(url.pathname)
      if(recoveryRoute&&options.evolutionChat&&options.conversationRuntime){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(url.search)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const body=await readJson(req,1024) as {page?:unknown}
        if(!body||Object.keys(body).length!==1||!Number.isInteger(body.page)||Number(body.page)<1||Number(body.page)>1000)return fail(400,'CHAT_INVALID_QUERY','Página inválida.')
        try{const result=await options.evolutionChat.recoverHistory(recoveryRoute[1]!,recoveryRoute[2]!,Number(body.page))
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          return result?send(200,result):fail(404,'CHAT_NOT_LINKED','Conversa não vinculada.')
        }catch(cause){return providerFailure(cause,'history')}
      }
      const activeContextRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/active-atendimento$/.exec(url.pathname)
      if (activeContextRoute && options.evolutionChat && (options.conversationRuntime?.authority)) {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (url.search) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        const atendimentoId = options.evolutionChat.activeAtendimentoForConversation(activeContextRoute[1]!)
        return send(200, { atendimentoId, ...(options.conversationRuntime?{state:options.evolutionChat.conversationState(activeContextRoute[1]!)}:{}) })
      }
      // Resolve the unique active linked conversation for direct Funil navigation.
      // Returns opaque IDs only; the caller must already hold a valid FUNIX session.
      const canonicalConversationRoute = /^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversation$/.exec(url.pathname)
      if (canonicalConversationRoute && options.evolutionChat && (options.conversationRuntime?.authority)) {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (url.search) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        const conversation = options.evolutionChat.conversationForAtendimento(canonicalConversationRoute[1]!)
        return conversation ? send(200, conversation) : fail(404, 'CHAT_NOT_LINKED', 'Nenhuma conversa canônica única vinculada.')
      }
      // Text-only WhatsApp send. No JID is accepted from the browser:
      // the active mapping and opaque conversation ID select the recipient.
      const sendEvolutionRoute = /^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/send-text$/.exec(url.pathname)
      if (sendEvolutionRoute) {
        if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Use POST para enviar texto.')
        const nativeContactId=nativeLinksEnabled?contactChannels.reactivatedPeriodContact(sendEvolutionRoute[2]!):null
        if (!options.evolutionChat || !(nativeContactId||options.conversationRuntime?.authority) || process.env.FUNIX_EVOLUTION_SEND_ENABLED !== 'true')
          return fail(503, 'CHAT_SEND_DISABLED', 'O envio WhatsApp não está habilitado.')
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie JSON.')
        if (url.search) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        const data = await readJson(req, 8192)
        if (!data || typeof data !== 'object' || Array.isArray(data) ||
            Object.keys(data).some(key=>!['text','requestId','contextToken'].includes(key)) || typeof (data as Record<string, unknown>).text !== 'string')
          return fail(400, 'CHAT_SEND_INVALID', 'Envie somente o texto da mensagem.')
        const command=data as {text:string;requestId?:string;contextToken?:string}
        if(options.conversationRuntime&&(typeof command.requestId!=='string'||typeof command.contextToken!=='string'))return fail(400,'CHAT_SEND_COMMAND_REQUIRED','Atualize a conversa antes de enviar.')
        const text = command.text
        if (!text.trim() || [...text].length > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
          return fail(400, 'CHAT_SEND_INVALID', 'Mensagem vazia, inválida ou muito longa.')
        try {
          if(nativeContactId){
            if(!command.requestId||!command.contextToken)return fail(400,'CHAT_SEND_COMMAND_REQUIRED','Atualize a conversa antes de enviar.')
            const receipt=await contactChannels.send(nativeContactId,sendEvolutionRoute[2]!,text,
              {requestId:command.requestId,contextToken:command.contextToken},()=>{
                if((sessions.get(cookie)??0)<=now())throw new ServiceError(401,'AUTH_REQUIRED','Sessão encerrada.')
              },sendEvolutionRoute[1]!)
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante o envio. Confira o WhatsApp antes de reenviar.')
            return send(200,{state:'accepted',messageId:receipt.messageId})
          }
          const result = await options.evolutionChat.sendTextForAtendimento(sendEvolutionRoute[1]!, sendEvolutionRoute[2]!, text, command.requestId&&command.contextToken?{requestId:command.requestId,contextToken:command.contextToken}:undefined)
          if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante o envio. Confira o WhatsApp antes de reenviar.')
          if (result.state === 'unlinked') return fail(404, 'CHAT_NOT_LINKED', 'Conversa não vinculada ao Atendimento.')
          if (result.state === 'busy') return fail(409, 'CHAT_SEND_IN_PROGRESS', 'Há um envio em andamento nesta conversa.')
          if (result.state !== 'accepted') return fail(400, 'CHAT_SEND_INVALID', 'Mensagem inválida ou envio desativado.')
          return send(200, { state: 'accepted', messageId: result.receipt.messageId })
        } catch (cause) {
          if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message)
          return fail(502, 'CHAT_SEND_UNCERTAIN', 'Não foi possível confirmar o envio. Confira a conversa antes de tentar novamente.')
        }
      }
      // WhatsApp media: authenticated operator, canonical JID, no public URLs.
      const mediaSendRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/send-media$/.exec(url.pathname)
      if(mediaSendRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST.')
        const nativeContactId=nativeLinksEnabled?contactChannels.reactivatedPeriodContact(mediaSendRoute[2]!):null
        if(!options.evolutionChat||!(nativeContactId||options.conversationRuntime?.authority)||process.env.FUNIX_EVOLUTION_MEDIA_ENABLED!=='true')
          return fail(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(url.search)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const raw=await readJson(req,17*1024*1024)
        if(!raw||typeof raw!=='object'||Array.isArray(raw))return fail(400,'CHAT_MEDIA_INVALID','Mídia inválida.')
        const data=raw as Record<string,unknown>,keys=Object.keys(data)
        if(keys.some(key=>!['kind','mimeType','base64','caption','requestId','contextToken'].includes(key))||
          typeof data.kind!=='string'||!['image','video','audio'].includes(data.kind)||
          typeof data.mimeType!=='string'||typeof data.base64!=='string'||
          (data.caption!==undefined&&typeof data.caption!=='string'))return fail(400,'CHAT_MEDIA_INVALID','Mídia inválida.')
        if(options.conversationRuntime&&(typeof data.requestId!=='string'||typeof data.contextToken!=='string'))return fail(400,'CHAT_SEND_COMMAND_REQUIRED','Atualize a conversa antes de enviar.')
        const item={kind:data.kind as MediaKind,mimeType:data.mimeType,base64:data.base64,
          ...(typeof data.caption==='string'?{caption:data.caption}:{})} as MediaInput
        try{validateMedia(item.kind,item.mimeType,item.base64)}
        catch{return fail(400,'CHAT_MEDIA_INVALID','Formato ou tamanho de mídia não suportado.')}
        try{
          if(nativeContactId){
            if(typeof data.requestId!=='string'||typeof data.contextToken!=='string')return fail(400,'CHAT_SEND_COMMAND_REQUIRED','Atualize a conversa antes de enviar.')
            const receipt=await contactChannels.sendMedia(nativeContactId,mediaSendRoute[2]!,item,
              {requestId:data.requestId,contextToken:data.contextToken},()=>{
                if((sessions.get(cookie)??0)<=now())throw new ServiceError(401,'AUTH_REQUIRED','Sessão encerrada.')
              },mediaSendRoute[1]!)
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada; confira o WhatsApp antes de reenviar.')
            return send(200,{state:'accepted',messageId:receipt.messageId})
          }
          const result=await options.evolutionChat.sendMediaForAtendimento(mediaSendRoute[1]!,mediaSendRoute[2]!,item,typeof data.requestId==='string'&&typeof data.contextToken==='string'?{requestId:data.requestId,contextToken:data.contextToken}:undefined)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada; confira o WhatsApp antes de reenviar.')
          if(result.state==='unlinked')return fail(404,'CHAT_NOT_LINKED','Conversa não vinculada ao Atendimento.')
          if(result.state==='busy')return fail(409,'CHAT_SEND_IN_PROGRESS','Outro envio está em andamento.')
          if(result.state!=='accepted')return fail(400,'CHAT_MEDIA_INVALID','Mídia inválida.')
          return send(200,{state:'accepted',messageId:result.receipt.messageId})
        }catch(cause){if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message);return fail(502,'CHAT_MEDIA_SEND_UNCERTAIN','Envio não confirmado. Confira o WhatsApp antes de tentar outra vez.')}
      }
      const mediaReadRoute=/^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/messages\/([A-Za-z0-9_:-]{1,200})\/media$/.exec(url.pathname)
      const technicalMediaRoute=/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/messages\/([A-Za-z0-9_:-]{1,200})\/media$/.exec(url.pathname)
      if(mediaReadRoute||technicalMediaRoute){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Use GET.')
        if(!options.evolutionChat||!(options.conversationRuntime?.authority)||process.env.FUNIX_EVOLUTION_MEDIA_ENABLED!=='true')
          return fail(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
        if([...url.searchParams.keys()].some(key=>!['page','scope'].includes(key))||url.searchParams.getAll('page').length>1||url.searchParams.getAll('scope').length>1)
          return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const scope=url.searchParams.get('scope')
        if(scope!==null&&scope!=='linked')return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const [at,requestedConversation,messageId]=mediaReadRoute?[mediaReadRoute[1]!,mediaReadRoute[2]!,mediaReadRoute[3]!]:['',technicalMediaRoute![1]!,technicalMediaRoute![2]!]
        if(mediaReadRoute&&nativeLinksEnabled&&contactChannels.reactivatedPeriodContact(requestedConversation)){
          const contactId=contactChannels.linkedReactivatedContact(at,requestedConversation)
          if(!contactId)return fail(404,'CHAT_MEDIA_NOT_FOUND','Mídia indisponível neste Atendimento.')
          const page=url.searchParams.get('page')??'1'
          if(!/^[1-9][0-9]{0,3}$/.test(page)||Number(page)>1000)return fail(400,'CHAT_INVALID_QUERY','Página inválida.')
          try{
            const result=await contactChannels.readMedia(contactId,requestedConversation,messageId,Number(page))
            if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
            if(contactChannels.linkedReactivatedContact(at,requestedConversation)!==contactId)return fail(404,'CHAT_MEDIA_NOT_FOUND','Mídia indisponível neste Atendimento.')
            return send(200,result)
          }catch(cause){if(cause instanceof ServiceError)throw cause;return fail(503,'CHAT_MEDIA_UNAVAILABLE','Não foi possível recuperar a mídia.')}
        }
        const runtime=options.conversationRuntime
        const period=requestedConversation.length===32?requestedConversation:null
        const canonicalHandle=period?runtime?.authority?.canonicalLinkedHandle(at,period):null
        if(requestedConversation.length===32&&!canonicalHandle)return fail(404,'CHAT_MEDIA_NOT_FOUND','Mídia indisponível neste Atendimento.')
        const conversation=canonicalHandle??requestedConversation
        const allowsLinkedRead=technicalMediaRoute?(jid:string)=>!!runtime?.read&&runtime.authority?.technicalHistoryJid(conversation)===jid:(scope==='linked'||canonicalHandle)?(jid:string)=>{
          if(!runtime?.read||runtime.authority?.linkedHistoryJid(at,conversation)!==jid||
            canonicalHandle&&runtime.authority?.canonicalLinkedHandle(at,requestedConversation)!==conversation)return false
          const ceiling=runtime.authority.ownershipHistoryCeiling(jid)
          return ceiling===undefined&&(scope==='linked'||runtime.authority.canonicalActiveJid(at,period!)===jid)
        }:undefined
        const page=url.searchParams.get('page')??'1'
        if(!/^[1-9][0-9]{0,3}$/.test(page)||Number(page)>1000)
          return fail(400,'CHAT_INVALID_QUERY','Página inválida.')
        try{
          const result=await options.evolutionChat.mediaForAtendimento(
            at,conversation,messageId,Number(page),allowsLinkedRead,canonicalHandle?period!:undefined)
          if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
          if(!result)return fail(404,'CHAT_MEDIA_NOT_FOUND','Mídia indisponível neste Atendimento.')
          if(result.state==='too_large')return fail(413,'CHAT_MEDIA_TOO_LARGE','Arquivo excede o limite suportado.')
          return send(200,{kind:result.kind,mimeType:result.mimeType,base64:result.base64})
        }catch(cause){
          if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message)
          // Never leak provider URLs, keys, raw media or error bodies.
          const code=cause instanceof Error?cause.message:''
          if(code==='MEDIA_PROVIDER_TOO_LARGE')return fail(413,'CHAT_MEDIA_TOO_LARGE','Arquivo acima do limite disponível para o Chat.')
          if(code==='MEDIA_FORMAT_UNSUPPORTED')return fail(415,'CHAT_MEDIA_UNSUPPORTED','Formato de vídeo, imagem ou áudio não compatível com o Chat.')
          if(code==='MEDIA_CONTENT_INVALID')return fail(422,'CHAT_MEDIA_INVALID_CONTENT','O arquivo recuperado não corresponde ao formato informado.')
          if(code==='MEDIA_PROVIDER_TIMEOUT')return fail(504,'CHAT_MEDIA_TIMEOUT','A Evolution não respondeu a tempo para esta mídia.')
          return fail(503,'CHAT_MEDIA_UNAVAILABLE','Não foi possível recuperar a mídia pela Evolution.')
        }
      }
      // Authenticated canonical read: a client-supplied conversationId must be
      // confirmed against the current conversation-to-Atendimento mapping on the server.
      const syncedEvolutionRoute = /^\/api\/atendimentos\/([a-f0-9-]{36})\/evolution-conversations\/([a-f0-9-]{36}|[a-f0-9]{32})\/messages$/.exec(url.pathname)
      if (syncedEvolutionRoute && options.evolutionChat && (options.conversationRuntime?.authority || (!options.conversationRuntime && options.v20Associations && options.evolutionChat.contacts))) {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'O Chat está disponível somente para leitura.')
        if ([...url.searchParams.keys()].some(key => !['page','cursor','scope'].includes(key)) || url.searchParams.getAll('page').length > 1 || url.searchParams.getAll('cursor').length>1 || url.searchParams.getAll('scope').length>1)
          return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        const scope=url.searchParams.get('scope')
        if(scope!==null&&scope!=='linked')return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
        const cursor=url.searchParams.get('cursor')??undefined
        if(cursor&&(!options.conversationRuntime?.read||! /^[A-Za-z0-9_-]{1,900}$/.test(cursor)))return fail(400,'CHAT_INVALID_QUERY','Cursor inválido.')
        const page = url.searchParams.get('page') ?? '1'
        if (!/^[1-9][0-9]{0,3}$/.test(page) || Number(page) > 1000)
          return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        try {
          if(nativeLinksEnabled&&contactChannels.reactivatedPeriodContact(syncedEvolutionRoute[2]!)){
            const result=contactChannels.linkedReactivatedHistory(syncedEvolutionRoute[1]!,syncedEvolutionRoute[2]!,Number(page),cursor,scope==='linked')
            return result?send(200,result):fail(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
          }
          if(scope==='linked'){
            const runtime=options.conversationRuntime
            const [atendimentoId,requestedId]=[syncedEvolutionRoute[1]!,syncedEvolutionRoute[2]!]
            const authority=runtime?.authority
            const period=requestedId.length===32?requestedId:null
            const canonicalHandle=period?authority?.canonicalLinkedHandle(atendimentoId,period):null
            if(requestedId.length===32&&!canonicalHandle)return fail(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
            const conversationId=canonicalHandle??requestedId
            if(authority){
              const linked=(jid:string)=>(!canonicalHandle||authority.canonicalLinkedHandle(atendimentoId,period!)===conversationId)&&
                authority.linkedHistoryJid(atendimentoId,conversationId)===jid
              // Use the configured history source while authorizing against the exact
              // historical link before and after any provider request.
              const history=await options.evolutionChat.messages(conversationId,Number(page),cursor,linked,true,canonicalHandle?period!:undefined,contactChannels)
              if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
              if(!history)return fail(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
              return send(200,{...history,conversationId:requestedId,mediaReadAvailable:history.source==='local'&&(!authority.providerJid(conversationId)||authority.ownershipHistoryCeiling(authority.providerJid(conversationId)!)===undefined)&&options.evolutionChat.supportsMediaRead&&process.env.FUNIX_EVOLUTION_MEDIA_ENABLED==='true'})
            }
            if(options.v20Associations){
              const association=options.v20Associations,bridge=options.evolutionChat
              const scope=bridge.contacts?.identities.associationScope(conversationId)
              const linked=()=>association.listActive(conversationId,scope).items.some(link=>link.atendimentoId===atendimentoId)
              const history=linked()?await bridge.messages(conversationId,Number(page),undefined,linked,true):null
              if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada.')
              return history&&linked()?send(200,history):fail(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
            }
            return fail(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
          }
          const result = await options.evolutionChat.messagesForAtendimento(syncedEvolutionRoute[1]!, syncedEvolutionRoute[2]!, Number(page),cursor,contactChannels)
          if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante a consulta.')
          return result ? send(200, result) : fail(404, 'CHAT_NOT_LINKED', 'Conversa não vinculada a este Atendimento.')
        } catch (cause) { if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message);return providerFailure(cause, 'history') }
      }
      // Opt-in only. Existing bootstrap does not inject a bridge; no new route in production.
      if (options.evolutionChat && (url.pathname === '/api/chat/conversations' || url.pathname.startsWith('/api/chat/conversations/'))) {
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'O Chat está disponível somente para leitura.')
        const messagesRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/messages$/.exec(url.pathname)
        const listRoute = url.pathname === '/api/chat/conversations'
        if (!listRoute && !messagesRoute) return fail(404, 'NOT_FOUND', 'Conversa não encontrada.')
        const keys = [...url.searchParams.keys()]
        if (listRoute) {
          if (keys.some(k => k!=='skip'&&k!=='q') || url.searchParams.getAll('skip').length > 1 || url.searchParams.getAll('q').length > 1) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
          const skip = url.searchParams.get('skip') ?? '0'
          if (!/^(0|[1-9][0-9]{0,5})$/.test(skip) || Number(skip) > 500000) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
          const term=url.searchParams.get('q')?.trim()??''
          if(term.length>150)return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
          const linksEnabled=Boolean(options.v20Associations&&(!options.conversationRuntime||options.conversationRuntime.authority))
          try {
            const matchingAtendimentos=term&&linksEnabled?options.atendimentos.matchingIds(term):[]
            const jids=term?[
              ...options.evolutionChat.searchVerifiedPhones(term),
              ...(linksEnabled?[
                ...options.v20Associations!.linkedProviderJids(matchingAtendimentos),
                ...options.v20Associations!.searchLinkedPhones(term),
              ]:[]),
            ]:undefined
            const result = await options.evolutionChat.list(Number(skip),jids,term,matchingAtendimentos)
            if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante a consulta.')
            return send(200, linksEnabled ? { ...result, linksEnabled: true } : result)
          } catch (cause) { return providerFailure(cause, 'list') }
        }
        if (keys.some(k => !['page','cursor','scope'].includes(k)) || url.searchParams.getAll('page').length > 1 || url.searchParams.getAll('cursor').length>1) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        const page = url.searchParams.get('page') ?? '1'
        if (!/^[1-9][0-9]{0,3}$/.test(page) || Number(page) > 1000) return fail(400, 'CHAT_INVALID_QUERY', 'Parâmetros inválidos.')
        try {
          const cid=messagesRoute![1]!,runtime=options.conversationRuntime
          const authority=runtime?.authority
          const scope=url.searchParams.get('scope')
          if(scope!==null&&scope!=='technical')return fail(400,'CHAT_INVALID_QUERY','Parâmetros inválidos.')
          const allowsTechnicalRead=authority&&scope==='technical'?(jid:string)=>authority.technicalHistoryJid(cid)===jid:undefined
          const cursor=url.searchParams.get('cursor')??undefined
          if(cursor&&(!runtime?.read||! /^[A-Za-z0-9_-]{1,900}$/.test(cursor)))return fail(400,'CHAT_INVALID_QUERY','Cursor inválido.')
          const result = await options.evolutionChat.messages(cid,Number(page),cursor,allowsTechnicalRead)
          if ((sessions.get(cookie) ?? 0) <= now()) return fail(401, 'AUTH_REQUIRED', 'Sessão encerrada durante a consulta.')
          return result ? send(200, {...result,...(allowsTechnicalRead?{mediaReadAvailable:!!runtime?.read&&options.evolutionChat.supportsMediaRead&&process.env.FUNIX_EVOLUTION_MEDIA_ENABLED==='true'}:{})}) : fail(404, 'CHAT_NOT_FOUND', 'Conversa não encontrada.')
        } catch (cause) { if(cause instanceof ServiceError)return fail(cause.status,cause.code,cause.message);return providerFailure(cause, 'history') }
      }
      const chatReadRoute = /^\/api\/atendimentos\/([^/]+)\/messages$/.exec(url.pathname)
      if (chatReadRoute) {
        if(options.conversationRuntime)return fail(410,'CHAT_LEGACY_DISABLED','Abra o Chat pela conversa confirmada.')
        if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'O Chat está disponível somente para leitura.')
        return send(200, readMessages(chat, chatReadRoute[1]!, url.searchParams))
      }
      const voiceResolveRoute=/^\/api\/atendimentos\/([^/]{1,100})\/copiloto\/resolver$/.exec(url.pathname)
      if(voiceResolveRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para resolver a dúvida.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a confirmação.')
        return send(200,resolveVoiceOption(options.atendimentos.db,voiceResolveRoute[1]!,body,cookie,requestId))
      }
      const voiceReviseRoute=/^\/api\/atendimentos\/([^/]{1,100})\/copiloto\/revisar$/.exec(url.pathname)
      if(voiceReviseRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para revisar o plano.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a revisão.')
        return send(200,reviseVoiceComponent(options.atendimentos.db,voiceReviseRoute[1]!,body,cookie,requestId))
      }
      const voiceApplyRoute=/^\/api\/atendimentos\/([^/]{1,100})\/copiloto\/aplicar$/.exec(url.pathname)
      if(voiceApplyRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para confirmar o plano.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,4096)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a confirmação.')
        return send(200,applyVoiceBatch(options.atendimentos.db,voiceApplyRoute[1]!,body,cookie))
      }
      const voiceRoute=/^\/api\/atendimentos\/([^/]{1,100})\/copiloto\/interpretar$/.exec(url.pathname)
      if(voiceRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Use POST para interpretar áudio.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        const disconnect=()=>{if(!res.writableEnded)req.emit('aborted')}
        res.once('close',disconnect)
        try{return send(200,await voice(req,voiceRoute[1]!,url,requestId,()=>(sessions.get(cookie)??0)>now(),cookie))}
        finally{res.off('close',disconnect)}
      }
      const experienceRoute=/^\/api\/atendimentos\/([^/]{1,100})\/experiencia$/.exec(url.pathname)
      const scheduleRoute=/^\/api\/atendimentos\/([^/]{1,100})\/(agendamento|entrada)$/.exec(url.pathname)
      const productionBudgetRoute=/^\/api\/atendimentos\/([^/]{1,100})\/orcamentos\/([^/]{1,100})\/(autorizacao-tecnica|rejeicao-tecnica|rejeicao-comercial|consentimento-comercial)$/.exec(url.pathname)
      if(experienceRoute || scheduleRoute || productionBudgetRoute){
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(experienceRoute){
          if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
          return send(200,production.get(experienceRoute[1]!))
        }
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,scheduleRoute?16384:2048)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a confirmação.')
        if(scheduleRoute){
          if(role!=='commercial')return fail(403,'COMMERCIAL_REQUIRED','Entre com o acesso comercial.')
          return send(200,scheduleRoute[2]==='entrada'?receiveDirect(options.atendimentos.db,scheduleRoute[1]!,body,actor,now):production.schedule(scheduleRoute[1]!,body))
        }
        const [,at,versionId,action]=productionBudgetRoute!
        if(action!.endsWith('-tecnica')?role!=='supervisor':role!=='commercial')
          return fail(403,'ROLE_REQUIRED',action!.endsWith('-tecnica')?'Entre com o acesso de supervisor.':'Entre com o acesso comercial.')
        if(action==='consentimento-comercial')return send(200,production.confirmCommercialConsent(at!,versionId!,body))
        if(action==='autorizacao-tecnica')return send(200,production.authorize(at!,versionId!,body))
        return send(200,production.reject(at!,versionId!,action==='rejeicao-comercial'?'commercial':'technical',body))
      }
      if (url.pathname === '/api/workspace' || url.pathname.startsWith('/api/experiencias')) {
        return fail(req.method === 'GET' ? 410 : 405, 'FEATURE_UNAVAILABLE', 'Esta função operacional não pertence ao MVP Comercial.')
      }
      if(url.pathname==='/api/avaliacao/dimensionamento'){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Consulta somente leitura.')
        try {
          const preview=guidePreview(options.atendimentos.db,url.searchParams)
          return preview?send(200,preview):fail(400,'INVALID_INPUT','Confira os dados da avaliação.')
        } catch {return fail(503,'GUIDE_UNAVAILABLE','Referência técnica indisponível.')}
      }
      if(url.pathname==='/api/recomendacoes'){
        if(req.method!=='GET')return fail(405,'METHOD_NOT_ALLOWED','Consulta somente leitura.')
        if([...url.searchParams.keys()].some(k=>!['diagnosisId','intensity'].includes(k))||url.searchParams.getAll('diagnosisId').length!==1||url.searchParams.getAll('intensity').length!==1)return fail(400,'INVALID_INPUT','Informe apenas diagnosisId e intensity.')
        return send(200,{items:recommendations(options.atendimentos.db,url.searchParams.get('diagnosisId'),url.searchParams.get('intensity'))})
      }
      // Operational OS: frozen emitted version and immutable SQLite record.
      // PDF uses the configured jsreport OS template or the existing local fallback.
      const cancellationRoute = /^\/api\/atendimentos\/([^/]{1,100})\/orcamentos\/([^/]{1,100})\/cancelamento$/.exec(url.pathname)
      if(cancellationRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(url.search)return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        const body=await readJson(req,2048)
        if((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante o cancelamento.')
        return send(200,cancellations.cancel(cancellationRoute[1]!,cancellationRoute[2]!,body))
      }
      const orderRoute = /^\/api\/atendimentos\/([^/]{1,100})\/orcamentos\/([^/]{1,100})\/os(?:\/(revisoes)(?:\/([1-9][0-9]{0,8}))?)?(\/pdf)?$/.exec(url.pathname)
      if (orderRoute) {
        const at=orderRoute[1]!,versionId=orderRoute[2]!,revisions=orderRoute[3],revision=orderRoute[4],pdf=orderRoute[5]
        if (req.method==='GET') {
          if (url.search) return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
          if(revisions&&!revision){
            if(pdf)return fail(404,'NOT_FOUND','Informe a revisão da OS.')
            return send(200,workOrders.listRevisions(at,versionId))
          }
          const order=workOrders.get(at,versionId,revision?Number(revision):undefined)
          if (!pdf) return send(200,order)
          const useJsreportOrderPdf=officialOrderPdfEnabled()
          let original:Buffer
          // Keep the old fallback behavior only for legacy records without an explicit delivery field.
          const frozenPdf=order.scope.deliveryDate!==undefined||!!order.revisionId
          if(!useJsreportOrderPdf&&!frozenPdf) original=workOrderPdf(order)
          else {
            const cached=osCache.get(order.id,order.revisionId)
            if(cached)original=cached
            else{
              const rendered=useJsreportOrderPdf?await renderOfficialOrderPdf(order):workOrderPdf(order)
              original=osCache.save(order.id,rendered,order.revisionId)
            }
          }
          const data=order.cancellation?await stampPdf(original):original
          res.setHeader('Content-Type','application/pdf')
          res.setHeader('Content-Disposition','inline; filename="FUNIX-'+order.number+(order.revision&&order.revision>1?'-R'+String(order.revision).padStart(2,'0'):'')+'.pdf"')
          res.setHeader('Content-Length',data.length)
          res.writeHead(200);res.end(data);return
        }
        if (req.method!=='POST'||pdf||revision) return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if (url.search) return fail(400,'INVALID_QUERY','Parâmetros não permitidos.')
        if (req.headers.origin!==origin) return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415,'JSON_REQUIRED','Envie JSON.')
        if(!revisions)return fail(409,'DIRECT_OS_DISABLED','A criação da OS ocorre pela autorização técnica na Experiência do Atendimento.')
        const body=await readJson(req,1024)
        if ((sessions.get(cookie)??0)<=now())return fail(401,'AUTH_REQUIRED','Sessão encerrada durante a confirmação.')
        return send(201,workOrders.reissue(at,versionId,body))
      }
      const budgetRoute = /^\/api\/atendimentos\/([^/]{1,100})\/orcamentos(?:\/([^/]{1,100}))?(\/pdf)?$/.exec(url.pathname)
      if (budgetRoute) {
        const at = budgetRoute[1]!, id = budgetRoute[2], pdf = budgetRoute[3]
        if (req.method === 'GET') {
          if (!id) return send(200,budgets.list(at))
          if (pdf) {
            const version = budgets.get(at,id), original=budgets.pdf(at,id)
            const data=version.cancellation?await stampPdf(original):original
            res.setHeader('Content-Type','application/pdf')
            res.setHeader('Content-Disposition',`${url.searchParams.get('view')==='1'?'inline':'attachment'}; filename="FUNIX-orcamento-${version.documentNumber?.replace(/[^A-Za-z0-9-]/g,'')??version.label}.pdf"; filename*=UTF-8''${encodeURIComponent(version.filename??`FUNIX-orcamento-${version.label}.pdf`)}`)
            res.setHeader('Content-Length',data.length)
            res.writeHead(200);res.end(data);return
          }
          return send(200,budgets.get(at,id))
        }
        if (req.method !== 'POST' || pdf || (id && id !== 'previa' && id !== 'previa-pdf')) return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if (req.headers.origin !== origin) return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415,'JSON_REQUIRED','Envie um corpo JSON.')
        const body = await readJson(req,64*1024)
        if(id==='previa-pdf'){
          const data=await budgets.previewPdf(at,body)
          res.setHeader('Content-Type','application/pdf')
          res.setHeader('Content-Disposition','inline; filename="FUNIX-previa.pdf"')
          res.setHeader('Content-Length',data.length)
          res.setHeader('Cache-Control','no-store')
          res.writeHead(200);res.end(data);return
        }
        return send(id === 'previa' ? 200 : 201,id === 'previa' ? budgets.preview(at,body) : await budgets.emit(at,body))
      }
      if(url.pathname==='/api/parcelamento'){
        const repository=new InstallmentRepository(options.atendimentos.db)
        if(req.method==='GET')return send(200,repository.get())
        if(req.method!=='PATCH')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        return send(200,repository.save(await readJson(req,4096)))
      }
      const globalPricing = url.pathname === '/api/precificacao'
      const pricingRoute = /^\/api\/atendimentos\/([^/]{1,100})\/(parametros|componentes)(?:\/([^/]{1,100}))?$/.exec(url.pathname)
      if (globalPricing || pricingRoute) {
        const at = pricingRoute?.[1], kind = pricingRoute?.[2], id = pricingRoute?.[3]
        if (at) options.atendimentos.get(at)
        if (req.method === 'GET') {
          if (globalPricing) return send(200,pricing.get())
          if (kind === 'parametros' && !id) return send(200,pricing.settings(at!))
          if (kind === 'componentes' && !id) return send(200,components.list(at!))
          return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        }
        const initializing=kind==='parametros'&&id==='inicializar'&&req.method==='POST'
        const allowed = (globalPricing || kind === 'parametros') ? initializing || req.method === 'PATCH' && !id : kind === 'componentes' && ((!id && req.method === 'POST') || (Boolean(id) && ['PATCH','DELETE'].includes(req.method ?? '')))
        if (!allowed) return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if (req.headers.origin !== origin) return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415,'JSON_REQUIRED','Envie um corpo JSON.')
        const body = await readJson(req,globalPricing ? 1024*1024 : 64*1024)
        if (globalPricing) return send(200,pricing.save(body))
        if (kind === 'parametros') return send(200,initializing?pricing.initializeSettings(at!,body):pricing.saveSettings(at!,body))
        return send(req.method === 'POST' ? 201 : 200,req.method === 'DELETE' ? components.remove(at!,id!,body) : req.headers['x-funix-include-revision']==='1'?components.save(at!,body,id,true):components.save(at!,body,id))
      }
      const applyRoute=/^\/api\/atendimentos\/([^/]{1,100})\/diagnosticos\/([^/]{1,100})\/recomendacoes$/.exec(url.pathname)
      if(applyRoute){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        return send(200,applySuggestedServices(options.atendimentos.db,applyRoute[1]!,applyRoute[2]!,await readJson(req,64*1024)))
      }
      const confirmationRoute=/^\/api\/atendimentos\/([^/]{1,100})\/cenarios\/([^/]{1,100})\/servicos\/([^/]{1,100})\/confirmacao$/.exec(url.pathname)
      if(confirmationRoute){
        if(req.method!=='PATCH')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie JSON.')
        return send(200,scenarios.confirmService(confirmationRoute[1]!,confirmationRoute[2]!,confirmationRoute[3]!,await readJson(req,4096)))
      }
      const scenarioRoute = /^\/api\/atendimentos\/([^/]{1,100})\/cenarios(?:\/([^/]{1,100}))?$/.exec(url.pathname)
      if (scenarioRoute) {
        const at = scenarioRoute[1]!, id = scenarioRoute[2]
        const workspace = (selected?: string) => {
          const all = scenarios.list(at), selectedId = selectedScenario(options.atendimentos.db,at,all.some(s=>s.id===selected)?selected:undefined)
          const items = commercial.list(at,selectedId), parts = components.list(at), configured = pricing.get(), state = pricing.settings(at), catalog = commercial.catalogs().items
          const calculations=all.map(s=>calculate(items,parts,catalog,s,configured.config,state.settings))
          return { negotiationReference:referenceFor(calculations.find(c=>c.scenarioId===selectedId),items), scenarios: all, selectedId, items, revision: state.revision, components: parts, settings: state.settings, configurationRevision: configured.revision,
            calculations, pieceCategoryTotals:Object.fromEntries(calculations.map(c=>[c.scenarioId,pieceFinancialSummary(c,items.map(item=>item.id))])) }
        }
        if (req.method === 'GET' && !id) return send(200,workspace(url.searchParams.get('scenarioId') ?? undefined))
        if ((req.method !== 'POST' || id) && (req.method !== 'PATCH' || !id) && (req.method !== 'DELETE' || !id)) return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if (req.headers.origin !== origin) return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415,'JSON_REQUIRED','Envie um corpo JSON.')
        const body = await readJson(req,64*1024)
        return send(req.method === 'POST' ? 201 : 200,req.method === 'POST' ? scenarios.create(at,body) : req.method === 'DELETE' ? scenarios.remove(at,id!,body) : scenarios.update(at,id!,body))
      }
      // #168: dedicated authenticated mutation; never re-create or merge a diagnosis.
      const replacement = /^\/api\/atendimentos\/([^/]{1,100})\/diagnosticos\/([^/]{1,100})\/trocar-peca$/.exec(url.pathname)
      if(replacement){
        if(req.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','Método não permitido.')
        if(req.headers.origin!==origin)return fail(403,'ORIGIN_REJECTED','Origem da solicitação não autorizada.')
        if(!req.headers['content-type']?.startsWith('application/json'))return fail(415,'JSON_REQUIRED','Envie um objeto JSON.')
        const body=await readJson(req,64*1024)
        return send(200,commercial.replacePiece(replacement[1]!,replacement[2]!,body))
      }
      const catalogCollection = url.pathname === '/api/catalogos'
      const catalogRecord = /^\/api\/catalogos\/([^/]{1,180})(\/historico)?$/.exec(url.pathname)
      const diagnoses = /^\/api\/atendimentos\/([^/]{1,100})\/diagnosticos(?:\/([^/]{1,100}))?$/.exec(url.pathname)
      let catalogId = ''
      if (catalogRecord) {
        try { catalogId = decodeURIComponent(catalogRecord[1]!) }
        catch { return fail(400, 'INVALID_PATH', 'Identificador inválido.') }
      }
      if (catalogCollection || catalogRecord || diagnoses) {
        if (req.method === 'GET') {
          if (catalogCollection) return send(200, commercial.catalogs())
          if (catalogRecord) return send(200, catalogRecord[2] ? commercial.historyOf(catalogId) : commercial.item(catalogId))
          if (diagnoses && !diagnoses[2]) return send(200, commercial.list(diagnoses[1]!,url.searchParams.get('scenarioId') ?? undefined))
          return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        }
        const permitted = (catalogCollection && req.method === 'POST') || (catalogRecord && !catalogRecord[2] && req.method === 'PATCH') || (diagnoses && (!diagnoses[2] ? ['POST','DELETE'].includes(req.method??'') : ['PATCH','DELETE'].includes(req.method ?? '')))
        if (!permitted) return fail(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.')
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem da solicitação não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie um corpo JSON.')
        const body = await readJson(req, 64 * 1024)
        if (catalogCollection) return send(201, commercial.saveCatalog(body))
        if (catalogRecord) return send(200, commercial.saveCatalog(body, catalogId))
        if (diagnoses) {
          if (!diagnoses[2]) return send(200,req.method==='DELETE'?commercial.removeMany(diagnoses[1]!,body):commercial.add(diagnoses[1]!, body))
          return send(200, req.method === 'DELETE' ? commercial.remove(diagnoses[1]!, diagnoses[2]!, body) : req.headers['x-funix-include-revision']==='1'?commercial.updateDiagnosis(diagnoses[1]!,diagnoses[2]!,body,true):commercial.updateDiagnosis(diagnoses[1]!,diagnoses[2]!,body))
        }
      }
      const collection = url.pathname === '/api/atendimentos'
      const record = /^\/api\/atendimentos\/([^/]{1,100})$/.exec(url.pathname)
      if (collection && req.method === 'GET') {
        const q = url.searchParams.get('q') ?? ''
        const limit = url.searchParams.get('limit') ?? '50'
        const offset = url.searchParams.get('offset') ?? '0'
        if (!/^\d+$/.test(limit) || !/^\d+$/.test(offset)) return fail(400, 'INVALID_QUERY', 'Parâmetros de busca inválidos.')
        if(url.searchParams.get('funil')==='1'){
          const start=Number(offset),size=Number(limit)
          if(!Number.isSafeInteger(start)||size<1||size>100)return fail(400,'INVALID_QUERY','Página inválida.')
          const {cards}=funnel(options.atendimentos.db,new URLSearchParams({q}),now())
          const items=cards.slice(start,start+size).map(({record,lane})=>({...record,stage:lane}))
          return send(200,{items,total:cards.length,nextOffset:start+size<cards.length?start+size:null,stages:ATENDIMENTO_STAGES})
        }
        const result=options.atendimentos.list({ q, limit: Number(limit), offset: Number(offset) })
        return send(200,{...result,items:funnelProjection(options.atendimentos.db,new CustomerRepository(options.atendimentos.db).present(result.items))})
      }
      const withChatIdentity=(atendimento:ReturnType<AtendimentoRepository['get']>)=>{
        const cid=url.searchParams.get('conversa')
        if(cid&&nativeLinksEnabled&&contactChannels.reactivatedPeriodContact(cid)){
          if(contactChannels.linkedReactivatedContact(atendimento.id,cid)){
            const period=options.atendimentos.db.prepare(`SELECT json_extract(e.data,'$.text') AS name,c.phone_normalized AS phone
              FROM contact_conversations p JOIN contacts c ON c.id=p.contact_id
              JOIN entity_registry e ON e.id=c.owner_entity_id WHERE p.id=?`).get(cid)
            if(typeof period?.name==='string')atendimento.chatIdentity={conversationId:cid,name:period.name,phone:typeof period.phone==='string'?period.phone:''}
          }
        }else if(cid&&/^[a-f0-9]{32}$/.test(cid)){
          if(options.conversationRuntime?.authority?.canonicalLinkedHandle(atendimento.id,cid)){
            const period=options.atendimentos.db.prepare(`SELECT json_extract(e.data,'$.text') AS name,c.phone_normalized AS phone
              FROM contact_conversations p JOIN contacts c ON c.id=p.contact_id
              JOIN entity_registry e ON e.id=c.owner_entity_id WHERE p.id=?`).get(cid)
            if(typeof period?.name==='string')atendimento.chatIdentity={conversationId:cid,name:period.name,phone:typeof period.phone==='string'?period.phone:''}
          }
        }else if(cid&&/^[a-f0-9-]{36}$/.test(cid)&&options.evolutionChat&&options.v20Associations&&
          options.v20Associations.resolveRemoteJid(cid,'funix_comercial')){
          const identity=new SharedConversationIdentity(options.atendimentos.db,options.evolutionChat.observedConversation)
          const chatIdentity=identity.forAtendimento(cid,atendimento.id)
          if(chatIdentity)atendimento.chatIdentity={...chatIdentity,conversationId:cid}
        }
        return atendimento
      }
      if (record && req.method === 'GET') return send(200,withChatIdentity(options.atendimentos.get(record[1]!,true)))
      if ((collection && req.method === 'POST') || (record && req.method === 'PATCH')) {
        if (req.headers.origin !== origin) return fail(403, 'ORIGIN_REJECTED', 'Origem da solicitação não autorizada.')
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'JSON_REQUIRED', 'Envie um corpo JSON.')
        const body = await readJson(req, 64 * 1024)
        if (collection) return send(201, options.atendimentos.createFromForm(body))
        return send(200, withChatIdentity(options.atendimentos.update(record![1]!, body,true,true)))
      }
      if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Este comando não está disponível neste incremento.')
      return fail(404, 'NOT_FOUND', 'Rota ou identificador não encontrado.')
    } catch (error) {
      if(error instanceof Error&&error.message.startsWith('Atualize a prévia e confira'))return fail(409,'COMMERCIAL_CONFLICT',error.message)
      if(error instanceof PossibleDuplicateAtendimentoError)
        return send(409,{error:{code:error.code,message:error.message,requestId,
          candidates:error.candidates,confirmationToken:error.confirmationToken}})
      if (error instanceof ServiceError) return fail(error.status, error.code, error.message)
      return fail(500, 'INTERNAL_ERROR', 'Não foi possível concluir a consulta. Use o identificador da solicitação para suporte.')
    }
  }
}

async function readJson(req: IncomingMessage, maximum: number): Promise<unknown> {
  let bytes = 0
  const parts: Buffer[] = []
  // Do not destroy the HTTP socket when rejecting an oversized streamed body:
  // the caller still needs to receive the JSON 413 response.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maximum) {
      req.resume()
      throw new ServiceError(413, 'BODY_TOO_LARGE', 'Solicitação muito grande.')
    }
    parts.push(buffer)
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) }
  catch { throw new ServiceError(400, 'INVALID_JSON', 'JSON inválido.') }
}

export function createApp(options: AppOptions) {
  let tick: (() => Promise<boolean>) | undefined
  let timer: NodeJS.Timeout | undefined
  let stopped = true
  const server = createServer(createRequestHandler(options, run => { tick = run }))
  const work = async () => {
    let ran = false
    try { ran = await tick?.() ?? false }
    catch { console.error('FUNIX AI: falha ao processar lote. As ações pendentes permanecem no banco.') }
    if (!stopped) timer = setTimeout(work, ran ? 50 : 1000).unref()
  }
  server.on('listening', () => {
    if (!tick) return
    stopped = false
    timer = setTimeout(work, 0).unref()
  })
  server.on('close', () => {
    stopped = true
    if (timer) clearTimeout(timer)
  })
  return server
}
