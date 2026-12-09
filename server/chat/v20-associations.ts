import {assertNoArchivedEntityReference} from '../registry-lifecycle.ts'
import {contactCatalog} from '../customer-catalog.ts'
import {phoneSearchFragment} from '../phone.ts'
import {CustomerRepository} from '../customers.ts'
import {ConversationIdentities} from './conversation-identities.ts'
import {atendimentoDisplayPhone} from './conversation-phones.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ServiceError } from '../errors.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const instancePattern = /^[A-Za-z0-9_-]{1,80}$/
const individualJid = /^(?:[0-9]{8,15}@s\.whatsapp\.net|[A-Za-z0-9_-]{1,100}@lid)$/

function invalid(): never { throw new ServiceError(400, 'V20_ASSOCIATION_INVALID', 'Dados de associação inválidos.') }
function missing(): never { throw new ServiceError(404, 'V20_ASSOCIATION_NOT_FOUND', 'Conversa, Atendimento ou vínculo não encontrado.') }
function conflict(): never { throw new ServiceError(409, 'V20_ASSOCIATION_CONFLICT', 'Conflito de revisão ou vínculo.') }
function validateId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) return invalid()
  return value
}
function validateReason(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 500) return invalid()
  return value.trim()
}
function validateRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) return invalid()
  return Number(value)
}
function hashRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Additive N:N tables, now registered by V18. Compatibility startup remains idempotent.
 * Temporal legacy links and messages retain their original attribution.
 */
export function createV20AssociationSchema(db: DatabaseSync, inTransaction = false) {
  // Additive, idempotent DDL; no schema_migrations V15 entry or legacy table edits.
  // DDL is atomically committed, so interrupted startup cannot leave partial schema.
  if (!inTransaction) db.exec('BEGIN IMMEDIATE')
  try {
    db.exec([
    'CREATE TABLE IF NOT EXISTS v20_conversations (',
    ' id TEXT PRIMARY KEY, instance TEXT NOT NULL, remote_jid TEXT NOT NULL,',
    ' revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0), created_at TEXT NOT NULL,',
    ' UNIQUE(instance,remote_jid)',
    ');',
    'CREATE TABLE IF NOT EXISTS v20_associations (',
    ' id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES v20_conversations(id) ON DELETE RESTRICT,',
    ' atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,',
    ' linked_at TEXT NOT NULL, linked_by TEXT NOT NULL, link_reason TEXT NOT NULL,',
    ' unlinked_at TEXT, unlinked_by TEXT, unlink_reason TEXT,',
    " CHECK ((unlinked_at IS NULL AND unlinked_by IS NULL AND unlink_reason IS NULL) OR",
    "        (unlinked_at IS NOT NULL AND unlinked_by IS NOT NULL AND unlink_reason IS NOT NULL)),",
    ' UNIQUE(id,conversation_id)',
    ');',
    'CREATE UNIQUE INDEX IF NOT EXISTS v20_active_pair ON v20_associations(conversation_id,atendimento_id) WHERE unlinked_at IS NULL;',
    'CREATE INDEX IF NOT EXISTS v20_active_by_atendimento ON v20_associations(atendimento_id,conversation_id) WHERE unlinked_at IS NULL;',
    'CREATE TABLE IF NOT EXISTS v20_active_context (',
    ' conversation_id TEXT PRIMARY KEY REFERENCES v20_conversations(id) ON DELETE CASCADE,',
    ' link_id TEXT NOT NULL,',
    ' FOREIGN KEY(link_id,conversation_id) REFERENCES v20_associations(id,conversation_id) ON DELETE RESTRICT',
    ');',
    'CREATE TABLE IF NOT EXISTS v20_association_receipts (',
    ' conversation_id TEXT NOT NULL REFERENCES v20_conversations(id) ON DELETE RESTRICT,',
    ' request_id TEXT NOT NULL, digest TEXT NOT NULL, result_json TEXT NOT NULL,',
    ' PRIMARY KEY(conversation_id,request_id)',
    ');',
    ].join('\n'))
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('V20_ASSOCIATION_FK_INVALID')
    if (!inTransaction) db.exec('COMMIT')
  } catch (error) {
    if (!inTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export type V20Association = {
  periodConversationId?:string
  linkId: string
  atendimentoId: string
  linkedAt: string
  name: string
  vehicle: string
  plate: string
}
type MutationResult = { linkId: string; revision: number }

/**
 * Stable, server-side identity and explicit N:N links.
 * It never looks up Atendimentos by phone/name, imports message content,
 * sends WhatsApp requests or alters the legacy chat tables.
 * Integration with the live Evolution bridge is a separate, gated change.
 */
export class V20AssociationRepository {
  private readonly db: DatabaseSync
  private readonly now: () => string

  constructor(db: DatabaseSync, now: () => string = () => new Date().toISOString()) {
    this.db = db
    this.now = now
  }

  linkedProviderJids(atendimentoIds: string[]) {
    if (!atendimentoIds.length) return []
    return this.db.prepare(`
      SELECT DISTINCT c.remote_jid
      FROM v20_associations a JOIN v20_conversations c ON c.id=a.conversation_id
      WHERE a.unlinked_at IS NULL AND c.instance='funix_comercial'
        AND a.atendimento_id IN (SELECT value FROM json_each(?))
      ORDER BY c.remote_jid
    `).all(JSON.stringify(atendimentoIds)).map(row=>String(row.remote_jid))
  }

  searchLinkedPhones(query:string) {
    const fragment=phoneSearchFragment(query)
    if(!fragment)return []
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='customer_channel_contacts'").get())return []
    return this.db.prepare(`
      SELECT DISTINCT v.remote_jid FROM v20_conversations v
      JOIN customer_channel_contacts c ON c.conversation_id=v.id
      JOIN ${contactCatalog(this.db)} r ON r.id=c.contact_id
      WHERE v.instance='funix_comercial'
        AND (SELECT count(*) FROM customer_channel_contacts x WHERE x.conversation_id=v.id)=1
        AND json_extract(r.data,'$.ownershipEndedAt') IS NULL
        AND json_extract(r.data,'$.transferChannelReview') IS NULL
        AND json_extract(r.data,'$.civilPhone') IS NULL
        AND instr(r.phone_normalized,?)>0
        AND EXISTS(SELECT 1 FROM v20_associations a WHERE a.conversation_id=v.id AND a.unlinked_at IS NULL)
      ORDER BY v.remote_jid
    `).all(fragment).map(row=>String(row.remote_jid))
  }

  private transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private conversation(conversationId: string) {
    const record = this.db.prepare('SELECT revision FROM v20_conversations WHERE id=?').get(conversationId)
    if (!record) return missing()
    return Number(record.revision)
  }

  private receipt(conversationId: string, requestId: string, digest: string): MutationResult | null {
    const row = this.db.prepare('SELECT digest,result_json FROM v20_association_receipts WHERE conversation_id=? AND request_id=?').get(conversationId,requestId)
    if (!row) return null
    if (row.digest !== digest) return conflict()
    return JSON.parse(String(row.result_json)) as MutationResult
  }

  private saveReceipt(conversationId: string, requestId: string, digest: string, result: MutationResult) {
    this.db.prepare('INSERT INTO v20_association_receipts VALUES(?,?,?,?)')
      .run(conversationId, requestId, digest, JSON.stringify(result))
  }

  /** Maps the exact technical instance+JID to a stable UUID. No PN/LID inference. */
  rememberConversation(instance: string, remoteJid: string): { conversationId: string; revision: number } {
    if (!instancePattern.test(instance) || !individualJid.test(remoteJid)) return invalid()
    return this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO v20_conversations(id,instance,remote_jid,created_at) VALUES(?,?,?,?)')
        .run(randomUUID(), instance, remoteJid, this.now())
      const row = this.db.prepare('SELECT id,revision FROM v20_conversations WHERE instance=? AND remote_jid=?')
        .get(instance, remoteJid)!
      return { conversationId: String(row.id), revision: Number(row.revision) }
    })
  }

  /** Never expose raw provider JIDs in routes or browser responses. */
  resolveRemoteJid(conversationId: string, instance: string): string | null {
    validateId(conversationId)
    if (!instancePattern.test(instance)) return invalid()
    const row = this.db.prepare('SELECT remote_jid FROM v20_conversations WHERE id=? AND instance=?')
      .get(conversationId, instance)
    return row ? String(row.remote_jid) : null
  }

  private coveredActiveLinks(scope:string[]) {
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_conversation_links'").get())return null
    const row=this.db.prepare(`SELECT count(*) AS total,count(p.association_id) AS assigned,
      count(DISTINCT p.contact_conversation_id) AS periods,min(p.contact_conversation_id) AS id
      FROM v20_associations a LEFT JOIN contact_conversation_links p ON p.association_id=a.id
      WHERE a.unlinked_at IS NULL AND a.conversation_id IN (SELECT value FROM json_each(?))`)
      .get(JSON.stringify(scope))
    return row?.periods===1&&row.total===row.assigned&&typeof row.id==='string'?row.id:null
  }

  listActive(conversationId: string, scope = [conversationId]): { revision: number; items: V20Association[]; activeAtendimentoId: string | null; periodConversationId?:string } {
    validateId(conversationId)
    const revision = scope.reduce((sum,id)=>sum+this.conversation(validateId(id)),0)
    const placeholders=scope.map(()=>'?').join(',')
    const period=this.coveredActiveLinks(scope)
    const pin=period?'AND EXISTS(SELECT 1 FROM contact_conversation_links p WHERE p.association_id=l.id AND p.contact_conversation_id=?)':''
    const parameters=period?[...scope,period]:scope
    const periodColumn=this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_conversation_links'").get()
      ?',(SELECT contact_conversation_id FROM contact_conversation_links WHERE association_id=l.id) AS period':''
    const items = this.db.prepare(
      `SELECT l.id,l.atendimento_id,l.linked_at,a.name,a.vehicle,a.plate${periodColumn} FROM v20_associations l JOIN atendimentos a ON a.id=l.atendimento_id WHERE l.conversation_id IN (${placeholders}) AND l.unlinked_at IS NULL ${pin} ORDER BY l.linked_at,l.id`,
    ).all(...parameters).map(row => ({
      ...(typeof row.period==='string'?{periodConversationId:row.period}:{}),
      linkId: String(row.id), atendimentoId: String(row.atendimento_id), linkedAt: String(row.linked_at),
      name: String(row.name), vehicle: String(row.vehicle), plate: String(row.plate),
    }))
    const selected = this.db.prepare(
      `SELECT l.atendimento_id FROM v20_active_context c JOIN v20_associations l ON l.id=c.link_id AND l.conversation_id=c.conversation_id WHERE c.conversation_id IN (${placeholders}) AND l.unlinked_at IS NULL ${pin}`,
    ).all(...parameters)
    const selectedIds=[...new Set(selected.map(s=>String(s.atendimento_id)))]
    return { revision, items,...(period?{periodConversationId:period}:{}), activeAtendimentoId: selectedIds.length===1?selectedIds[0]!:null }
  }

  /** Record only exact provider evidence, even in provider-only read mode. No commercial links. */
  observePhoneAliases(rows:Parameters<ConversationIdentities['rememberProviderAliases']>[0]) {
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_provider_alias_evidence'").get())
      new ConversationIdentities(this.db).rememberProviderAliases(rows,false,'findChats')
  }

  /** Presentation does not select a context or authorize history/sending. */
  phoneProjection(remoteJid:string,authoritativeAt:string|null=null,knownMembers?:string[]|null) {
    const members=knownMembers===undefined
      ? this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_provider_alias_evidence'").get()
        ? new ConversationIdentities(this.db).identityJids(remoteJid) : [remoteJid]
      : knownMembers
    if(!members)return {phoneNumber:null,atendimentoPhone:null}
    const rows=this.db.prepare(`SELECT DISTINCT l.atendimento_id FROM v20_associations l JOIN v20_conversations c ON c.id=l.conversation_id
      WHERE c.instance=? AND c.remote_jid IN (${members.map(()=>'?').join(',')}) AND l.unlinked_at IS NULL`).all('funix_comercial',...members)
    const ids=new Set(rows.map(r=>String(r.atendimento_id)))
    if(authoritativeAt)ids.add(authoritativeAt)
    return {
      phoneNumber:members.find(j=>/^[0-9]{8,15}@s\.whatsapp\.net$/.test(j))?.split('@')[0]??null,
      atendimentoPhone:ids.size===1?atendimentoDisplayPhone(this.db,[...ids][0]!):null,
    }
  }

  /** Same Atendimento may be connected to many conversations and vice versa. */
  link(input: { conversationId: string; atendimentoId: string; expectedRevision: number; requestId: string; reason: string }, scope?: string[]): MutationResult {
    const conversationId = validateId(input.conversationId)
    const atendimentoId = validateId(input.atendimentoId)
    const requestId = validateId(input.requestId)
    const expectedRevision = validateRevision(input.expectedRevision)
    const reason = validateReason(input.reason)
    const ids=scope??[conversationId],placeholders=ids.map(()=>'?').join(',')
    const digest = hashRequest(['link', conversationId, atendimentoId, expectedRevision, reason])
    return this.transaction(() => {
      const replay = this.receipt(conversationId, requestId, digest)
      if (replay) return replay
      if (ids.reduce((sum,id)=>sum+this.conversation(validateId(id)),0) !== expectedRevision) return conflict()
      if (!this.db.prepare('SELECT 1 FROM atendimentos WHERE id=?').get(atendimentoId)) return missing()
      assertNoArchivedEntityReference(this.db,atendimentoId)
      if (this.db.prepare(
        `SELECT 1 FROM v20_associations WHERE conversation_id IN (${placeholders}) AND atendimento_id=? AND unlinked_at IS NULL`,
      ).get(...ids, atendimentoId)) return conflict()
      if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_channel_contacts'").get()){
        this.db.prepare(`INSERT OR IGNORE INTO chat_provider_conversations(id,instance,remote_jid)
          SELECT id,instance,remote_jid FROM v20_conversations WHERE id=?`).run(conversationId)
        const provider=this.db.prepare(`SELECT p.id FROM chat_provider_conversations p JOIN v20_conversations v
          ON v.instance=p.instance AND v.remote_jid=p.remote_jid WHERE v.id=?`).get(conversationId)
        if(!provider)return missing()
        const customers=new CustomerRepository(this.db)
        const contact=customers.resolveChannelContact(String(provider.id))
        const owner=contact.entityId&&!customers.channelOwnerIsProvisional(contact.entityId)?customers.record(contact.entityId):null
        customers.reconcileParticipant(atendimentoId,customers.references(atendimentoId),owner,contact)
      }
      const linkId = randomUUID()
      this.db.prepare(
        'INSERT INTO v20_associations(id,conversation_id,atendimento_id,linked_at,linked_by,link_reason) VALUES(?,?,?,?,?,?)',
      ).run(linkId, conversationId, atendimentoId, this.now(), 'operator', reason)
      const revision = expectedRevision + 1
      this.db.prepare('UPDATE v20_conversations SET revision=revision+1 WHERE id=?').run(conversationId)
      const result = { linkId, revision }
      this.saveReceipt(conversationId, requestId, digest, result)
      return result
    })
  }

  unlink(input: { conversationId: string; linkId: string; expectedRevision: number; requestId: string; reason: string }, scope?: string[]): MutationResult {
    const conversationId = validateId(input.conversationId)
    const linkId = validateId(input.linkId)
    const requestId = validateId(input.requestId)
    const expectedRevision = validateRevision(input.expectedRevision)
    const reason = validateReason(input.reason)
    const ids=scope??[conversationId],placeholders=ids.map(()=>'?').join(',')
    const digest = hashRequest(['unlink', conversationId, linkId, expectedRevision, reason])
    return this.transaction(() => {
      const replay = this.receipt(conversationId, requestId, digest)
      if (replay) return replay
      if (ids.reduce((sum,id)=>sum+this.conversation(validateId(id)),0) !== expectedRevision) return conflict()
      const result = this.db.prepare(
        `UPDATE v20_associations SET unlinked_at=?,unlinked_by=?,unlink_reason=? WHERE id=? AND conversation_id IN (${placeholders}) AND unlinked_at IS NULL`,
      ).run(this.now(), 'operator', reason, linkId, ...ids)
      if (result.changes !== 1) return missing()
      this.db.prepare(`DELETE FROM v20_active_context WHERE conversation_id IN (${placeholders}) AND link_id=?`)
        .run(...ids,linkId)
      const revision = expectedRevision + 1
      this.db.prepare('UPDATE v20_conversations SET revision=revision+1 WHERE id=?').run(conversationId)
      const receipt = { linkId, revision }
      this.saveReceipt(conversationId, requestId, digest, receipt)
      return receipt
    })
  }

  /** A navigation preference, not a link change. Clearing returns to neutral. */
  selectAtendimento(conversationId: string, linkId: string | null, scope = [conversationId]): string | null {
    validateId(conversationId)
    if (linkId !== null) validateId(linkId)
    return this.transaction(() => {
      this.conversation(conversationId)
      // Local context epochs invalidate commands even across A→B→A navigation.
      const hasEpoch=this.db.prepare('PRAGMA table_info(v20_conversations)').all().some(r=>r.name==='context_revision')
      const placeholders=scope.map(()=>'?').join(',')
      scope.forEach(id=>this.conversation(validateId(id)))
      const bump=()=>{if(hasEpoch)this.db.prepare(`UPDATE v20_conversations SET context_revision=context_revision+1 WHERE id IN (${placeholders})`).run(...scope)}
      if (linkId === null) {
        bump()
        this.db.prepare(`DELETE FROM v20_active_context WHERE conversation_id IN (${placeholders})`).run(...scope)
        return null
      }
      const link = this.db.prepare(
        `SELECT atendimento_id,conversation_id FROM v20_associations WHERE id=? AND conversation_id IN (${placeholders}) AND unlinked_at IS NULL`,
      ).get(linkId,...scope)
      if (!link) return missing()
      if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_confirmed_short_numbers'").get()&&
        this.db.prepare(`SELECT 1 FROM customer_channel_contacts c JOIN ${contactCatalog(this.db)} r ON r.id=c.contact_id
          LEFT JOIN chat_confirmed_short_numbers s ON s.contact_id=c.contact_id
          WHERE c.conversation_id=? AND (s.contact_id IS NOT NULL OR json_extract(r.data,'$.shortNumberReviewPending')=1)`).get(link.conversation_id!))
        throw new ServiceError(409,'CHAT_NUMBER_HISTORY_ONLY','A revisão de numeração permite consultar o histórico. O envio continua bloqueado.')
      if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_local_context_holds'").get()){
        const identityHold=this.db.prepare(`SELECT 1 FROM chat_local_context_holds WHERE conversation_id IN (${placeholders}) AND reason NOT IN ('legacy_cutover_context_review','confirmed_local_context_conflict','ambiguous_atendimento_candidates') LIMIT 1`).get(...scope)
        if(identityHold)throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','Revise a identidade do Contato antes de selecionar o contexto.')
        this.db.prepare(`DELETE FROM chat_local_context_holds WHERE conversation_id IN (${placeholders}) AND reason IN ('legacy_cutover_context_review','confirmed_local_context_conflict','ambiguous_atendimento_candidates')`).run(...scope)
      }
      bump()
      this.db.prepare(`DELETE FROM v20_active_context WHERE conversation_id IN (${placeholders})`).run(...scope)
      this.db.prepare(
        'INSERT INTO v20_active_context(conversation_id,link_id) VALUES(?,?) ON CONFLICT(conversation_id) DO UPDATE SET link_id=excluded.link_id',
      ).run(link.conversation_id!, linkId)
      return String(link.atendimento_id)
    })
  }
}
