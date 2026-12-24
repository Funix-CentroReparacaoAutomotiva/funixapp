import {initAiTools} from './ai-tools.ts'
import { loadConversationRuntime } from './chat/conversation-runtime.ts'
import { createApp } from './app.ts'
import { openDatabase } from './database.ts'
import { AtendimentoRepository } from './atendimentos.ts'
import { loadIngestOptions } from './chat/ingest-config.ts'
import { loadEvolutionChat } from './chat/evolution-config.ts'
import { createV20AssociationSchema, V20AssociationRepository } from './chat/v20-associations.ts'
import { createUpdatePackageSchema } from './update-packages-schema.ts'
import { createGmailIntakeSchema } from './gmail-intake-schema.ts'
import { createGmailIntakeQueueSchema } from './gmail-intake-queue-schema.ts'
import { loadQuotePilot } from './component-quote-bootstrap.ts'
import {loadGmailAnalysis} from './gmail-analysis-providers.ts'

const port = Number(process.env.FUNIX_API_PORT ?? 8787)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('FUNIX_API_PORT inválida.')
const host = process.env.FUNIX_API_HOST ?? '127.0.0.1'
if (!['127.0.0.1', '0.0.0.0'].includes(host)) throw new Error('FUNIX_API_HOST inválida.')
if (process.env.NODE_ENV === 'production') {
  const password = process.env.FUNIX_OPERATOR_PASSWORD ?? ''
  if (password.length < 12 || password.length > 256) throw new Error('Configure uma senha de operador com 12 a 256 caracteres.')
  const origin = new URL(process.env.FUNIX_APP_ORIGIN ?? 'http://invalid')
  if (origin.protocol !== 'https:' || origin.origin !== process.env.FUNIX_APP_ORIGIN) throw new Error('Configure FUNIX_APP_ORIGIN como origem HTTPS, sem caminho ou barra final.')
}
const databasePath = process.env.FUNIX_DATABASE_PATH ?? (process.env.NODE_ENV === 'production' ? '' : '.runtime/funix.sqlite')
if (!databasePath || (process.env.NODE_ENV === 'production' && databasePath === ':memory:')) throw new Error('Configure FUNIX_DATABASE_PATH para um arquivo em armazenamento persistente autorizado.')
// Accept prepared V49/V51 and V52 databases; physical cutovers remain explicit.
// Unprepared historical databases retain the V48 application startup target.
const db = openDatabase(databasePath,'application')
const atendimentos = new AtendimentoRepository(db)
// Separate, OFF-by-default gate. V14 schema_migrations stays unchanged for image rollback.
// SQLite DDL is additive and transactional; no legacy chat/history mutations.
const v20Associations = process.env.FUNIX_CHAT_V20_LINKS_ENABLED === 'true' &&
  process.env.FUNIX_EVOLUTION_READ_ENABLED === 'true'
  ? (() => { createV20AssociationSchema(db); return new V20AssociationRepository(db) })()
  : undefined
// Opt-in updates storage; disabled by default.
if (process.env.FUNIX_UPDATES_STORAGE_ENABLED === 'true') createUpdatePackageSchema(db)
if (process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED === 'true') createGmailIntakeSchema(db)
if (process.env.FUNIX_GMAIL_INTAKE_STORAGE_ENABLED === 'true' && process.env.FUNIX_GMAIL_QUEUE_STORAGE_ENABLED === 'true') createGmailIntakeQueueSchema(db)
const conversationRuntime=loadConversationRuntime(process.env,db)
const gmailAnalysis=loadGmailAnalysis(db,process.env)
const app = createApp({ aiToolCredentials: initAiTools(db, process.env.FUNIX_APP_ORIGIN, databasePath, {mode: process.env.FUNIX_AI_TOOLS_MODE, productionOrigin: process.env.FUNIX_AI_TOOLS_PRODUCTION_ORIGIN, registryLifecycleEnabled:process.env.FUNIX_AI_REGISTRY_LIFECYCLE_HML_ENABLED==='true', productionRegistryEnabled:process.env.FUNIX_AI_REGISTRY_ENABLED==='true', productionCommercialEnabled:process.env.FUNIX_AI_COMMERCIAL_ENABLED==='true', productionReceiptsEnabled:process.env.FUNIX_AI_RECEIPTS_ENABLED==='true'}), gmailAnalysis, conversationRuntime, atendimentos, supervisorPassword:process.env.FUNIX_SUPERVISOR_PASSWORD, directorPassword:process.env.FUNIX_DIRECTOR_PASSWORD, password: process.env.FUNIX_OPERATOR_PASSWORD, origin: process.env.FUNIX_APP_ORIGIN, revision: process.env.FUNIX_REVISION, whatsappIngest: loadIngestOptions(process.env), evolutionChat: loadEvolutionChat(process.env, v20Associations, conversationRuntime, db), v20Associations: conversationRuntime ? new V20AssociationRepository(db) : v20Associations, quotePilot: loadQuotePilot(process.env,databasePath) })
// Media uploads are capped to 12 MiB; allow slow mobile connections up to 60s.
app.requestTimeout = 60_000
app.headersTimeout = 10_000
gmailAnalysis?.start()
app.listen(port, host, () => { process.stdout.write(`FUNIX API comercial na porta ${port}.\\n`) })
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  const stopping=Promise.all([gmailAnalysis?.stop()])
  app.close(async () => { await stopping; db.close(); process.exit(0) })
  app.closeIdleConnections()
  setTimeout(() => process.exit(1), 15_000).unref()
})
