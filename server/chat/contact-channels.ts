import {customerCatalog,contactCatalog,contactChannelCatalog,cadastralContactPhoneSql} from '../customer-catalog.ts'
import {readEntityRegistration} from '../entity-registry.ts'
import type {ConversationRuntime} from './conversation-runtime.ts'
import {validateMedia,type MediaGateway,type MediaInput} from './evolution-media.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {CustomerRepository,pendingShortNumber} from '../customers.ts'
import {phoneSearchFragment} from '../phone.ts'
import {ServiceError} from '../errors.ts'
import {transaction} from '../scenarios.ts'
import {LocalConversationAssociations} from './local-associations.ts'
import type {CodaEventSyncRepository} from './coda-sync.ts'
import {SendOperations,type SendCommand} from './send-operations.ts'
import type {EvolutionReadPoc} from '../experimental/evolution-read/client.ts'
import type {EvolutionTextSender} from './evolution-send.ts'
import type {ContactAvailability,EntityRecord} from '../../shared/customer.ts'
import {reviewedNumber} from './short-number-review.ts'
import {recordConfirmedSalesContact} from '../erp/sales-events.ts'

const conflict=():never=>{throw new ServiceError(409,'CONTACT_CHANNEL_CONFLICT','Contato ou identidade mudou. Atualize o cadastro e verifique o WhatsApp novamente.')}
/** Read by verified Contact. Reserve the Atendimento only on confirmed dispatch. */
export class ContactChannels {
  readonly customers:CustomerRepository
  readonly identities:LocalConversationAssociations
  readonly sends:SendOperations
  private windowAt=0
  private attempts=0
  readonly db:DatabaseSync
  readonly provider:Pick<EvolutionReadPoc,'checkNumber'|'findMessages'> & Partial<Pick<EvolutionReadPoc,'findMediaEnvelope'>>
  readonly providerInstance:string
  readonly sender?:EvolutionTextSender
  readonly local?:ConversationRuntime
  private readonly legacy?:CodaEventSyncRepository
  readonly media?:MediaGateway
  readonly now:()=>number
  constructor(db:DatabaseSync,provider:Pick<EvolutionReadPoc,'checkNumber'|'findMessages'> & Partial<Pick<EvolutionReadPoc,'findMediaEnvelope'>>,
    providerInstance:string,sender?:EvolutionTextSender,now:()=>number=Date.now,media?:MediaGateway,local?:ConversationRuntime,legacy?:CodaEventSyncRepository) {
    this.legacy=legacy;this.local=local;this.media=media;this.db=db;this.provider=provider;this.providerInstance=providerInstance;this.sender=sender;this.now=now
    this.customers=new CustomerRepository(db);this.identities=local?.authority??new LocalConversationAssociations(db);this.sends=new SendOperations(db)
  }
  private contact(id:string) {
    const c=this.customers.record(id)
    if(c.kind!=='contact')throw new ServiceError(400,'INVALID_CONTACT','Selecione um Contato telefônico.')
    return c
  }
  private unique(id:string,phone:string) {
    const matches=this.customers.phoneMatches(phone)
    return matches.length===1&&matches[0]!.id===id
  }
  private technical(phone:string) {return this.identities.identityJids(phone.slice(1)+'@s.whatsapp.net')}
  private reactivated(id:string,requireFresh=true) {
    const contact=this.contact(id),phone=this.customers.normalizeContactPhone(contact.text)
    if(!phone||!contact.entityId||!this.customers.contactNeedsTransferReview(id)||
      this.customers.contactOwnershipEnded(id)||!this.unique(id,phone))return null
    const legacyPhone=!this.customers.storesKnownPhones()
    const row=this.db.prepare(`SELECT c.id,r.contact_revision,r.provider_instance,${legacyPhone?'r.phone,':''}r.aliases,v.valid_until,v.verified_at,r.id AS approval_id,x.approval_id AS revoked
      FROM contact_conversations c JOIN contact_channel_reactivations r ON r.contact_conversation_id=c.id
      LEFT JOIN contact_technical_verifications v ON v.approval_id=r.id
      LEFT JOIN contact_channel_revocations x ON x.approval_id=r.id
      WHERE c.contact_id=? AND c.instance='funix_comercial'
      ORDER BY r.rowid DESC LIMIT 1`).get(id)
    const members=this.technical(phone)?.slice().sort()
    if(!row||row.revoked||!members||row.provider_instance!==this.providerInstance||(legacyPhone&&row.phone!==phone)||row.contact_revision!==contact.revision||
      (requireFresh&&Number(row.valid_until)<=this.now())||row.aliases!==JSON.stringify(members))return null
    const conversationId=String(row.id),jid=phone.slice(1)+'@s.whatsapp.net'
    const token=createHash('sha256').update(JSON.stringify([conversationId,id,contact.entityId,contact.revision,
      phone,members,row.approval_id,row.verified_at,this.providerInstance])).digest('hex')
    return {conversationId,phone,jid,token,approvalId:String(row.approval_id)}
  }
  async reactivate(id:string,revision:number,reason:string,authorize:()=>void) {
    const eligibility=()=>{
      const contact=this.contact(id),phone=this.customers.normalizeContactPhone(contact.text)
      if(contact.revision!==revision||!contact.entityId||!phone||!this.unique(id,phone)||
        this.customers.contactOwnershipEnded(id)||!this.customers.contactNeedsTransferReview(id)||
        !this.customers.channelHasEndedOwnership(phone))return conflict()
      const aliases=this.technical(phone)?.slice().sort()
      if(!aliases)return conflict()
      return {phone,aliases}
    }
    authorize()
    const before=eligibility()
    if(await this.provider.checkNumber(before.phone)!=='available')return conflict()
    return transaction(this.db,()=>{
      authorize()
      const current=eligibility()
      if(current.phone!==before.phone||JSON.stringify(current.aliases)!==JSON.stringify(before.aliases))return conflict()
      const existing=this.db.prepare("SELECT id FROM contact_conversations WHERE contact_id=? AND instance='funix_comercial'").get(id)
      // Match the canonical period IDs used by Atendimento and context routes.
      // Existing period IDs remain stable, including historical UUIDs.
      const conversationId=existing?String(existing.id):randomUUID().replaceAll('-','')
      if(!existing){
        const handle=this.identities.rememberProviderConversation(current.phone.slice(1)+'@s.whatsapp.net')
        this.db.prepare("INSERT INTO contact_conversations VALUES(?,?,?,'funix_comercial')").run(conversationId,id,handle)
      }
      const now=this.now()
      const approvalId=randomUUID()
      const legacyPhone=!this.customers.storesKnownPhones()
      this.db.prepare(`INSERT INTO contact_channel_reactivations
        (id,contact_conversation_id,contact_revision,provider_instance,${legacyPhone?'phone,':''}aliases,authorized_at,valid_until,reason)
        VALUES(?,?,?,?,${legacyPhone?'?,':''}?,?,?,?)`)
        .run(approvalId,conversationId,revision,this.providerInstance,...(legacyPhone?[current.phone]:[]),
          JSON.stringify(current.aliases),now,now+86400_000,reason)
      this.db.prepare('INSERT INTO contact_technical_verifications VALUES(?,?,?)').run(approvalId,now,now+86400_000)
      return {conversationId}
    })
  }
  /** Native commercial link: never create a V20 association for a transferred number. */
  linkReactivatedAtendimento(id:string,conversationId:string,atendimentoId:string,revision:number,requestId:string,reason:string) {
    if(!/^[a-f0-9-]{36}$/.test(requestId)||!Number.isSafeInteger(revision)||reason.trim().length<5||reason.length>500)
      throw new ServiceError(400,'INVALID_REFERENCE','Confirme o vínculo e informe o motivo.')
    return transaction(this.db,()=>{
      const prior=this.db.prepare('SELECT * FROM atendimento_conversation_links WHERE id=?').get(requestId)
      if(prior){
        if(prior.association_id!==null||prior.contact_conversation_id!==conversationId||prior.atendimento_id!==atendimentoId||
          prior.link_reason!==reason.trim()||this.previouslyApprovedConversation(id)!==conversationId)return conflict()
        return {linkId:requestId,conversationId,active:prior.unlinked_at===null}
      }
      const period=this.reactivated(id)
      if(period?.conversationId!==conversationId)return conflict()
      const contact=this.contact(id)
      const record=this.db.prepare('SELECT revision FROM atendimentos WHERE id=?').get(atendimentoId)
      if(!record||record.revision!==revision)throw new ServiceError(409,'VERSION_CONFLICT','Atualize o Atendimento antes de vincular a conversa.')
      if(!this.db.prepare("SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=? AND kind='contact' AND contact_id=?").get(atendimentoId,id)||
        !this.db.prepare("SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=? AND kind='person' AND entity_id=?").get(atendimentoId,contact.entityId!))return conflict()
      if(this.db.prepare('SELECT 1 FROM canonical_atendimento_conversation_links WHERE atendimento_id=? AND contact_conversation_id=? AND unlinked_at IS NULL').get(atendimentoId,conversationId))return conflict()
      this.db.prepare(`INSERT INTO atendimento_conversation_links(id,contact_conversation_id,atendimento_id,linked_at,linked_by,link_reason)
        VALUES(?,?,?,?,'operator',?)`).run(requestId,conversationId,atendimentoId,new Date(this.now()).toISOString(),reason.trim())
      return {linkId:requestId,conversationId,active:true}
    })
  }
  unlinkReactivatedAtendimento(id:string,conversationId:string,linkId:string,requestId:string,reason:string) {
    if(!/^[a-f0-9-]{36}$/.test(requestId)||reason.trim().length<5||reason.length>500)
      throw new ServiceError(400,'INVALID_REFERENCE','Confirme o desvínculo e informe o motivo.')
    return transaction(this.db,()=>{
      if(this.previouslyApprovedConversation(id)!==conversationId)return conflict()
      const link=this.db.prepare('SELECT * FROM atendimento_conversation_links WHERE id=? AND contact_conversation_id=? AND association_id IS NULL').get(linkId,conversationId)
      if(!link)return conflict()
      if(link.unlinked_at!==null){
        if(link.unlink_request_id!==requestId||link.unlink_reason!==reason.trim())return conflict()
      }else{
        if(this.db.prepare('SELECT 1 FROM atendimento_conversation_links WHERE unlink_request_id=?').get(requestId))return conflict()
        this.db.prepare(`UPDATE atendimento_conversation_links SET unlinked_at=?,unlinked_by='operator',unlink_reason=?,unlink_request_id=?
          WHERE id=?`).run(new Date(this.now()).toISOString(),reason.trim(),requestId,linkId)
      }
      return {linkId,conversationId,active:false}
    })
  }
  /** Authorize history only by an active native link, never by a shared JID. */
  linkedReactivatedContact(atendimentoId:string,conversationId:string) {
    const row=this.db.prepare(`SELECT p.contact_id FROM atendimento_conversation_links l
      JOIN contact_conversations p ON p.id=l.contact_conversation_id
      WHERE l.association_id IS NULL AND l.atendimento_id=? AND p.id=? AND l.unlinked_at IS NULL
        AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)`).get(atendimentoId,conversationId)
    return typeof row?.contact_id==='string'?row.contact_id:null
  }
  reactivatedPeriodContact(conversationId:string) {
    const row=this.db.prepare(`SELECT p.contact_id FROM contact_conversations p
      WHERE p.id=? AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)`).get(conversationId)
    return typeof row?.contact_id==='string'?row.contact_id:null
  }
  private nativeContext(id:string,conversationId:string) {
    const period=this.reactivated(id)
    if(!period||period.conversationId!==conversationId||
      !this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_period_contexts'").get())return null
    const row=this.db.prepare(`SELECT x.link_id,x.selection_id,a.id AS atendimento_id,a.revision
      FROM contact_period_contexts x JOIN atendimento_conversation_links l ON l.id=x.link_id
      JOIN atendimentos a ON a.id=l.atendimento_id JOIN contacts c ON c.id=?
      WHERE x.contact_conversation_id=? AND l.contact_conversation_id=x.contact_conversation_id
        AND l.association_id IS NULL AND l.unlinked_at IS NULL AND a.closed_at IS NULL
        AND x.atendimento_revision=a.revision
        AND EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id AND r.kind='contact' AND r.contact_id=c.id)
        AND EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id AND r.kind='person' AND r.entity_id=c.owner_entity_id)`).get(id,conversationId)
    if(!row)return null
    return {period,linkId:String(row.link_id),selectionId:String(row.selection_id),atendimentoId:String(row.atendimento_id),
      token:createHash('sha256').update(JSON.stringify(['native-atendimento',period.token,row.link_id,row.selection_id,row.atendimento_id,row.revision])).digest('hex')}
  }
  selectNativeContext(conversationId:string,linkId:string|null) {
    return transaction(this.db,()=>{
      const id=this.reactivatedPeriodContact(conversationId)
      if(!id)return conflict()
      if(linkId===null){
        this.db.prepare('DELETE FROM contact_period_contexts WHERE contact_conversation_id=?').run(conversationId)
        return {activeAtendimentoId:null,conversationId}
      }
      const period=this.reactivated(id)
      if(period?.conversationId!==conversationId)return conflict()
      const link=this.db.prepare(`SELECT l.atendimento_id,a.revision FROM atendimento_conversation_links l
        JOIN atendimentos a ON a.id=l.atendimento_id JOIN contacts c ON c.id=?
        WHERE l.id=? AND l.contact_conversation_id=? AND l.association_id IS NULL AND l.unlinked_at IS NULL AND a.closed_at IS NULL
          AND EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id AND r.kind='contact' AND r.contact_id=c.id)
          AND EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=a.id AND r.kind='person' AND r.entity_id=c.owner_entity_id)`).get(id,linkId,conversationId)
      if(!link)return conflict()
      this.db.prepare('DELETE FROM contact_period_contexts WHERE contact_conversation_id=?').run(conversationId)
      this.db.prepare('INSERT INTO contact_period_contexts VALUES(?,?,?,?)').run(conversationId,linkId,link.revision!,randomUUID())
      return {activeAtendimentoId:String(link.atendimento_id),conversationId}
    })
  }
  nativePeriodLinks(id:string,conversationId:string) {
    if(this.reactivatedPeriodContact(conversationId)!==id)return conflict()
    const items=this.db.prepare(`SELECT l.id,l.atendimento_id,l.linked_at,a.name,a.vehicle,a.plate
      FROM atendimento_conversation_links l JOIN atendimentos a ON a.id=l.atendimento_id
      WHERE l.association_id IS NULL AND l.contact_conversation_id=? AND l.unlinked_at IS NULL
      ORDER BY l.linked_at,l.id`).all(conversationId).map(row=>({
        linkId:String(row.id),atendimentoId:String(row.atendimento_id),periodConversationId:conversationId,
        linkedAt:String(row.linked_at),name:String(row.name),vehicle:String(row.vehicle),plate:String(row.plate)
      }))
    const active=this.nativeContext(id,conversationId),available=this.reactivated(id)?.conversationId===conversationId
    return {items,activeAtendimentoId:active?.atendimentoId??null,sendAtendimentoId:active?.atendimentoId??null,revision:0,
      historyOnly:!available,nativePeriod:true,canLink:available}
  }
  nativeConversationsForAtendimento(atendimentoId:string) {
    return this.db.prepare(`SELECT p.id,c.phone_normalized,p.contact_id
      FROM atendimento_conversation_links l JOIN contact_conversations p ON p.id=l.contact_conversation_id
      JOIN ${contactChannelCatalog(this.db)} c ON c.id=p.contact_id
      WHERE l.association_id IS NULL AND l.atendimento_id=? AND l.unlinked_at IS NULL
        AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)
      ORDER BY l.linked_at,l.id`).all(atendimentoId).map(row=>({
        conversationId:String(row.id),periodConversationId:String(row.id),aliases:[] as string[],
        phone:typeof row.phone_normalized==='string'?row.phone_normalized:null,
        linkedHistory:this.nativeContext(String(row.contact_id),String(row.id))?.atendimentoId!==atendimentoId,blocked:false
      }))
  }
  linkedReactivatedHistory(atendimentoId:string,conversationId:string,page:number,cursor?:string,historyOnly=true) {
    const id=this.linkedReactivatedContact(atendimentoId,conversationId)
    if(!id)return null
    const history=this.periodHistory(conversationId,page,cursor)
    this.identities.markRead('',history.items.map(item=>item.messageId),conversationId)
    const active=historyOnly?null:this.nativeContext(id,conversationId)
    const authorized=active?.atendimentoId===atendimentoId?active:null
    // The commercial token is distinct from the direct Contact token.
    return {...history,nativePeriod:true,...(authorized?{contextToken:authorized.token}:{}),sendTextAvailable:!!authorized&&!!this.sender,
      mediaSendAvailable:!!authorized&&!!this.media,mediaReadAvailable:this.canReadPeriodMedia(),
      documentReadAvailable:this.canReadPeriodMedia()}
  }
  revokePeriod(id:string,reason:string) {
    const period=this.previouslyApprovedConversation(id)
    if(!period)return conflict()
    this.db.prepare(`INSERT OR IGNORE INTO contact_channel_revocations
      SELECT id,?,? FROM contact_channel_reactivations WHERE contact_conversation_id=?
      ORDER BY rowid DESC LIMIT 1`).run(this.now(),reason,period)
    return this.status(id)
  }
  open(id:string,canonical=false) {
    const period=this.reactivated(id,false)
    if(period)return {conversationId:period.conversationId,isolated:true}
    const context=this.context(id)
    return {conversationId:canonical?context.periodConversationId??context.conversationId:context.conversationId,
      linksConversationId:context.conversationId,isolated:false}
  }
  private canonicalPeriodId(id:string,instance:string) {
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_conversations'").get())return null
    const row=this.db.prepare('SELECT id FROM contact_conversations WHERE contact_id=? AND instance=?').get(id,instance)
    return typeof row?.id==='string'?row.id:null
  }
  private previouslyApprovedConversation(id:string) {
    const row=this.db.prepare(`SELECT c.id FROM contact_conversations c
      JOIN contact_channel_reactivations r ON r.contact_conversation_id=c.id WHERE c.contact_id=?`).get(id)
    return row?String(row.id):null
  }
  private reviewCandidates(id:string,sequence?:number) {
    const period=this.reactivated(id,false)
    if(!period)return conflict()
    return this.db.prepare(`SELECT m.sequence,m.message_id,m.occurred_at,m.kind,m.text,m.content_digest,coalesce(u.revision,0) AS mutation_revision
      FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
      LEFT JOIN chat_message_state s ON s.conversation_id=m.conversation_id AND s.message_id=m.message_id
      LEFT JOIN chat_message_mutations u ON u.message_sequence=m.sequence
      WHERE c.instance='funix_comercial' AND c.remote_jid=? AND m.from_me=0
        AND m.kind IN ('text','image','video','audio','document') AND coalesce(s.deleted,0)=0
        AND (? IS NULL OR m.sequence=?)
        AND NOT EXISTS(SELECT 1 FROM contacts old
          WHERE ${cadastralContactPhoneSql(this.db,'old.')}=?
          AND old.ownership_ended_at IS NOT NULL
          AND (json_type(old.data,'$.ownershipHistoryCeiling') IS NULL
            OR json_type(old.data,'$.ownershipHistoryCeiling') NOT IN ('integer','real')
            OR json_extract(old.data,'$.ownershipHistoryCeiling')<0
            OR json_extract(old.data,'$.ownershipHistoryCeiling')<>cast(json_extract(old.data,'$.ownershipHistoryCeiling') AS INTEGER)))
        AND m.sequence>coalesce((
          SELECT max(json_extract(old.data,'$.ownershipHistoryCeiling')) FROM contacts old
          WHERE ${cadastralContactPhoneSql(this.db,'old.')}=?
            AND old.ownership_ended_at IS NOT NULL
        ),0)
        AND NOT EXISTS(SELECT 1 FROM contact_period_reviews r WHERE r.message_sequence=m.sequence)
        AND NOT EXISTS(SELECT 1 FROM contact_conversation_messages a WHERE a.message_sequence=m.sequence)
      ORDER BY m.sequence DESC LIMIT 50`).all(period.jid,sequence??null,sequence??null,period.phone,period.phone)
  }
  private reviewVersion(message:{content_digest?:unknown;mutation_revision?:unknown}) {
    return createHash('sha256').update(JSON.stringify([message.content_digest,message.mutation_revision])).digest('hex')
  }
  pendingPeriodMessages(id:string) {
    if(!this.local?.read)return conflict()
    return this.reviewCandidates(id).map(message=>({sequence:message.sequence,message_id:message.message_id,
      occurred_at:message.occurred_at,kind:message.kind,text:message.text,content_digest:this.reviewVersion(message)}))
  }
  reviewPeriodMessage(id:string,sequence:number,version:string,reason:string,requestId:string) {
    if(!this.local?.read)return conflict()
    return transaction(this.db,()=>{
      const period=this.reactivated(id,false)
      if(!period)return conflict()
      const prior=this.db.prepare('SELECT message_sequence,contact_conversation_id,reason FROM contact_period_reviews WHERE request_id=?').get(requestId)
      if(prior){
        if(prior.contact_conversation_id!==period.conversationId||prior.message_sequence!==sequence||prior.reason!==reason)return conflict()
        return {conversationId:period.conversationId,sequence}
      }
      const message=this.reviewCandidates(id,sequence)[0]
      if(!message||this.reviewVersion(message)!==version)return conflict()
      this.db.prepare('INSERT INTO contact_period_reviews VALUES(?,?,?,?,?,?,?,?,?,?)').run(sequence,period.conversationId,
        requestId,reason,new Date(this.now()).toISOString(),message.message_id!,
        Math.floor(Date.parse(String(message.occurred_at))/1000),message.text??'',message.mutation_revision!,message.content_digest!)
      this.db.prepare('INSERT INTO contact_conversation_messages VALUES(?,?)').run(sequence,period.conversationId)
      return {conversationId:period.conversationId,sequence}
    })
  }
  private periodSelection(conversationId:string) {
    const reviewed=this.local?.read?`UNION ALL
      SELECT r.message_id,r.request_id,m.kind,m.text,0,r.timestamp,m.occurred_at
      FROM contact_conversation_messages a
      JOIN contact_period_reviews r ON r.message_sequence=a.message_sequence AND r.contact_conversation_id=a.contact_conversation_id
      JOIN chat_messages m ON m.sequence=a.message_sequence
      LEFT JOIN chat_message_state st ON st.conversation_id=m.conversation_id AND st.message_id=m.message_id
      LEFT JOIN chat_message_mutations u ON u.message_sequence=m.sequence
      WHERE a.contact_conversation_id=? AND coalesce(st.deleted,0)=0 AND m.content_digest=r.content_digest
        AND coalesce(m.text,'')=r.text AND coalesce(u.revision,0)=r.mutation_revision`:''
    const automatic=this.local?.read?`UNION ALL
      SELECT m.message_id,printf('%036d',m.sequence),m.kind,m.text,m.from_me,
        cast(strftime('%s',m.occurred_at) AS INTEGER),m.occurred_at
      FROM contact_conversation_messages a
      JOIN contact_conversations p ON p.id=a.contact_conversation_id
      JOIN contacts c ON c.id=p.contact_id
      JOIN chat_messages m ON m.sequence=a.message_sequence
      JOIN chat_conversations t ON t.id=m.conversation_id AND t.instance=p.instance
      LEFT JOIN chat_message_state st ON st.conversation_id=m.conversation_id AND st.message_id=m.message_id
      LEFT JOIN chat_message_mutations u ON u.message_sequence=m.sequence
      WHERE a.contact_conversation_id=? AND coalesce(st.deleted,0)=0 AND coalesce(st.content_available,1)=1
        AND NOT EXISTS(SELECT 1 FROM contact_period_reviews r WHERE r.message_sequence=m.sequence)
        AND (c.ownership_ended_at IS NULL OR (
          m.sequence<=json_extract(c.data,'$.ownershipHistoryCeiling')
          AND coalesce(u.revision,0)<=json_extract(c.data,'$.commercialHistoryBoundary.revision')
          AND EXISTS(SELECT 1 FROM json_each(c.data,'$.commercialHistoryBoundary.members') WHERE value=t.remote_jid)
        ))`:''
    return {args:reviewed?[conversationId,conversationId,conversationId]:[conversationId],sql:`WITH entries AS (
      SELECT o.message_id,o.request_id,s.kind,s.text,1 AS outgoing,
        cast(strftime('%s',o.updated_at) AS INTEGER) AS timestamp,o.updated_at AS chronology
      FROM contact_period_sends s JOIN chat_send_operations o ON o.request_id=s.request_id
      WHERE s.contact_conversation_id=? AND o.state='accepted'
        AND NOT EXISTS(SELECT 1 FROM contact_conversation_messages a JOIN chat_messages m ON m.sequence=a.message_sequence
          WHERE a.contact_conversation_id=s.contact_conversation_id AND m.message_id=o.message_id)
      ${reviewed}
      ${automatic}
    ), consistent AS (
      SELECT message_id FROM entries GROUP BY message_id
      HAVING count(DISTINCT json_array(kind,text,outgoing))=1
    ), ranked AS (
      SELECT e.*,row_number() OVER(PARTITION BY e.message_id ORDER BY chronology,request_id) AS ordinal
      FROM entries e JOIN consistent USING(message_id)
    ), visible AS (SELECT * FROM ranked WHERE ordinal=1)`}
  }
  private periodItem(row:{message_id?:unknown;timestamp?:unknown;outgoing?:unknown;kind?:unknown;text?:unknown}) {
    const item={
      messageId:String(row.message_id),timestamp:Number(row.timestamp),
      fromMe:row.outgoing===1,origin:'external' as const,kind:row.kind as 'text'|'image'|'audio'|'video'|'document'|'unsupported',
      text:typeof row.text==='string'?row.text:null,media:null,statuses:[],
    }
    return {...item,version:createHash('sha256').update(JSON.stringify(item)).digest('hex')}
  }
  attributedHistory(conversationId:string,page:number,cursor:string|undefined,jid:string) {
    const history=this.periodHistory(conversationId,page,cursor,jid)
    this.identities.markRead(jid,history.items.map(item=>item.messageId),conversationId)
    return history
  }
  private periodHistory(conversationId:string,page:number,cursor?:string,jid?:string) {
    let boundary:{time:string;requestId:string}|undefined
    if(cursor){
      try{
        const [period,time,requestId]=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'))
        if(period!==conversationId||typeof time!=='string'||!Number.isFinite(Date.parse(time))||
          typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId))throw Error()
        boundary={time,requestId}
      }catch{throw new ServiceError(400,'CHAT_INVALID_QUERY','Cursor inválido.')}
    }else if(page!==1)throw new ServiceError(400,'CHAT_INVALID_QUERY','Cursor inválido.')
    const filter=boundary?'WHERE (chronology,request_id)<(?,?)':''
    const scope=this.periodSelection(conversationId)
    const rows=this.db.prepare(`${scope.sql} SELECT * FROM visible ${filter}
      ORDER BY chronology DESC,request_id DESC LIMIT 51`)
      .all(...scope.args,...(boundary?[boundary.time,boundary.requestId]:[]))
    const last=rows[49]
    const nextCursor=rows.length>50&&last
      ?Buffer.from(JSON.stringify([conversationId,last.chronology,last.request_id])).toString('base64url'):null
    const total=Number(this.db.prepare(`${scope.sql} SELECT count(*) AS n FROM visible`).get(...scope.args)?.n??0)
    const periodItems=rows.slice(0,50).reverse().map(row=>this.periodItem(row))
    const states=jid&&this.local?.read
      ?new Map(this.local.store.states(jid,periodItems,undefined,conversationId).map(item=>[item.messageId,item])):null
    return {conversationId,items:periodItems.map(item=>states?.get(item.messageId)??item),
      page,nextPage:nextCursor?page+1:null,nextCursor,reportedTotal:total,reportedPages:Math.ceil(total/50),
      periodScoped:true,source:'local' as const,historyComplete:'unknown' as const,consistency:'local-keyset' as const}
  }
  status(id:string):ContactAvailability {
    const c=this.contact(id),phone=this.customers.normalizeContactPhone(c.text)
    if(this.customers.contactOwnershipEnded(id)||this.customers.contactHasCivilRegularization(id)){
      const endedPeriod=this.previouslyApprovedConversation(id)
      if(endedPeriod)return {state:'history_only',checkedAt:null,conversationId:endedPeriod,historyIsolated:true}
      if(!c.conversationId)return {state:'conflict',checkedAt:null,conversationId:null}
      const jid=this.identities.providerJid(c.conversationId)
      const pn=jid?this.identities.identityJids(jid)?.find(member=>member.endsWith('@s.whatsapp.net')):undefined
      return {state:'history_only',checkedAt:null,conversationId:c.conversationId,historyIsolated:true,
        ...(pn?{observedPhone:'+'+pn.split('@')[0]}:{})}
    }
    if(this.customers.contactNeedsTransferReview(id)||phone&&this.customers.channelHasEndedOwnership(phone)){
      const approved=this.reactivated(id)
      if(approved)return {state:'available',checkedAt:null,conversationId:approved.conversationId,reviewAvailable:!!this.local?.read}
      const prior=this.previouslyApprovedConversation(id)
      return prior?{state:'pending',checkedAt:null,conversationId:prior,historyIsolated:true,transferReview:!this.reactivated(id,false)}:
        {state:'conflict',checkedAt:null,conversationId:null,transferReview:this.customers.contactNeedsTransferReview(id)}
    }
    const review=c.conversationId?reviewedNumber(this.db,c.conversationId):null
    if(review)return review.active===1?{state:'history_only',checkedAt:null,conversationId:c.conversationId??null}:
      {state:'conflict',checkedAt:null,conversationId:null}
    const pending=c.conversationId?pendingShortNumber(this.db,c.conversationId):null
    if(pending)return pending.active===1?{state:'history_only',checkedAt:null,conversationId:c.conversationId??null,
      observedPhone:'+'+String(pending.jid).split('@')[0]}:{state:'conflict',checkedAt:null,conversationId:null,observedPhone:'+'+String(pending.jid).split('@')[0]}
    if(!phone)return {state:'incomplete',checkedAt:null,conversationId:null}
    const check=this.db.prepare('SELECT * FROM contact_channel_checks WHERE contact_id=?').get(id)
    const checkedAt=check?.checked_at?new Date(Number(check.checked_at)).toISOString():null
    if(!this.unique(id,phone)||!this.technical(phone))return {state:'conflict',checkedAt,conversationId:null}
    if(!check||(this.customers.storesKnownPhones()?check.contact_revision!==c.revision:check.phone!==phone)||check.provider_instance!==this.providerInstance||Number(check.next_check_at)<=this.now())return {state:'pending',checkedAt,conversationId:null}
    const state=check.state as ContactAvailability['state']
    const periodConversationId=state==='available'&&check.conversation_id?this.canonicalPeriodId(id,'funix_comercial'):null
    return {state,checkedAt,conversationId:state==='available'&&check.conversation_id?String(check.conversation_id):null,
      ...(periodConversationId?{periodConversationId}:{})}
  }
  entity(id:string):EntityRecord {
    const entity=this.customers.record(id)
    return {...entity,registration:readEntityRegistration(this.db,id),contacts:this.customers.contacts(id).map(c=>({...c,whatsapp:this.status(c.id)}))}
  }
  async verify(id:string) {
    const approval=this.reactivated(id,false)
    if(approval&&!this.reactivated(id)){
      const checkedAt=this.now()
      const claimed=this.db.prepare(`UPDATE contact_technical_verifications
        SET verified_at=?,valid_until=? WHERE approval_id=? AND verified_at<=? AND valid_until<=?`)
        .run(checkedAt,checkedAt,approval.approvalId,checkedAt-60_000,checkedAt)
      if(claimed.changes){
        let available=false
        try{available=await this.provider.checkNumber(approval.phone)==='available'}catch{/* Retry through verification. */}
        const current=this.reactivated(id,false)
        if(available&&current?.approvalId===approval.approvalId)
          this.db.prepare('UPDATE contact_technical_verifications SET valid_until=? WHERE approval_id=? AND verified_at=?')
            .run(checkedAt+86400_000,approval.approvalId,checkedAt)
      }
      return this.status(id)
    }
    const c=this.contact(id),phone=this.customers.normalizeContactPhone(c.text)
    if(this.customers.contactNeedsTransferReview(id)||this.customers.contactOwnershipEnded(id)||
      this.customers.contactHasCivilRegularization(id)||phone&&this.customers.channelHasEndedOwnership(phone))return this.status(id)
    if(c.conversationId&&reviewedNumber(this.db,c.conversationId))return this.status(id)
    if(!phone||!this.unique(id,phone)||!this.technical(phone))return this.status(id)
    const lease=randomUUID(),time=this.now()
    const acquired=transaction(this.db,()=>{
      const old=this.db.prepare('SELECT * FROM contact_channel_checks WHERE contact_id=?').get(id)
      const useRevision=this.customers.storesKnownPhones()
      if(old&&(useRevision?old.contact_revision===c.revision:old.phone===phone)&&old.provider_instance===this.providerInstance&&Number(old.next_check_at)>time)return false
      // Global bounded rate + per-number durable lease/cache. No retry loop or background ingestion.
      if(time-this.windowAt>=60_000){this.windowAt=time;this.attempts=0}
      if(this.attempts>=60)return false
      this.attempts++
      const checkedValue=useRevision?'contact_revision':'phone'
      this.db.prepare(`INSERT INTO contact_channel_checks
        (contact_id,${checkedValue},provider_instance,state,checked_at,next_check_at,lease,conversation_id)
        VALUES(?,?,?,'pending',NULL,?,?,NULL)
        ON CONFLICT(contact_id) DO UPDATE SET ${checkedValue}=excluded.${checkedValue},
          provider_instance=excluded.provider_instance,state='pending',checked_at=NULL,
          next_check_at=excluded.next_check_at,lease=excluded.lease,conversation_id=NULL`)
        .run(id,useRevision?c.revision:phone,this.providerInstance,time+60_000,lease)
      return true
    })
    if(!acquired)return this.status(id)
    let state:'pending'|'available'|'unavailable'|'conflict'='pending'
    try{state=await this.provider.checkNumber(phone)}catch{/* Failure is pending, never a negative response. */}
    transaction(this.db,()=>{
      const check=this.db.prepare('SELECT lease FROM contact_channel_checks WHERE contact_id=?').get(id)
      if(check?.lease!==lease)return
      const current=this.contact(id)
      if(current.revision!==c.revision||this.customers.normalizeContactPhone(current.text)!==phone){this.db.prepare("UPDATE contact_channel_checks SET state='pending',next_check_at=0,lease=NULL WHERE contact_id=?").run(id);return}
      let conversationId:string|null=null
      const members=this.technical(phone)
      if(!this.unique(id,phone)||!members)state='conflict'
      if(state==='available') {
        const jid=phone.slice(1)+'@s.whatsapp.net'
        // An existing different Contact on any exact alias is a conflict, not a merge.
        const owner=this.db.prepare(`SELECT c.id FROM ${contactCatalog(this.db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id WHERE p.instance='funix_comercial' AND p.remote_jid IN (${members!.map(()=>'?').join(',')}) AND c.id!=?`).get(...members!,id)
        const oldJid=current.conversationId?this.identities.providerJid(current.conversationId):null
        if(owner||(oldJid&&!members!.includes(oldJid)))state='conflict'
        else {
          conversationId=this.identities.rememberProviderConversation(jid)
          this.customers.resolveChannelContact(conversationId,id)
          // Preserve a pre-existing exact alias handle/UUID; no historical rewrites.
          conversationId=this.contact(id).conversationId??conversationId
        }
      }
      const ttl=state==='available'?7*86400_000:state==='unavailable'?86400_000:state==='conflict'?3600_000:60_000
      const useRevision=this.customers.storesKnownPhones()
      this.db.prepare(`UPDATE contact_channel_checks SET state=?,checked_at=?,next_check_at=?,lease=NULL,conversation_id=?
        ${useRevision?',contact_revision=?':''} WHERE contact_id=? AND lease=?`)
        .run(state,this.now(),this.now()+ttl,conversationId,...(useRevision?[this.contact(id).revision]:[]),id,lease)
    })
    return this.status(id)
  }
  /** Called only after the entity transaction has committed. At most two provider requests concurrently. */
  async verifyEntity(id:string) {
    const contacts=this.customers.contacts(id)
    for(let i=0;i<contacts.length;i+=2){const results=await Promise.all(contacts.slice(i,i+2).map(c=>this.verify(c.id)));if(results.some(r=>r.state==='pending'))break}
    return this.entity(id)
  }
  searchReactivatedPeriods(query:string,matchingAtendimentos:readonly string[]=[]) {
    const fragment=phoneSearchFragment(query)
    const term=query.trim()
    const fold=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_channel_reactivations'").get())return []
    if(term&&!fragment&&term.length<2&&!matchingAtendimentos.length)return []
    const rows=this.db.prepare(`SELECT c.id,e.id AS owner_id,json_extract(e.data,'$.text') AS name,c.phone_normalized,p.id AS period_id
      FROM ${contactChannelCatalog(this.db)} c JOIN entity_registry e ON e.id=c.owner_entity_id
      JOIN contact_conversations p ON p.contact_id=c.id AND p.instance='funix_comercial'
      WHERE c.ownership_ended_at IS NULL
        AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)
      ORDER BY c.phone_normalized,c.id`).all()
    return rows.flatMap(row=>{
      const contactId=String(row.id),conversationId=String(row.period_id),phone=typeof row.phone_normalized==='string'?row.phone_normalized:null
      const status=this.status(contactId)
      // The period is already attributed to this exact Contact; an expired or revoked
      // sending approval must not erase its authorized read-only history.
      if(status.conversationId!==conversationId||!phone)return []
      const links=this.nativePeriodLinks(contactId,conversationId)
      const name=String(row.name??'Sem nome')
      if(term&&!(fragment?phone.includes(fragment):fold(name).includes(fold(term)))&&
        !links.items.some(link=>matchingAtendimentos.includes(link.atendimentoId)))return []
      const selection=this.periodSelection(conversationId)
      const attention=this.db.prepare(`${selection.sql}
        SELECT max(v.chronology) AS last,count(CASE WHEN v.outgoing=0 AND r.message_id IS NULL THEN 1 END) AS unread,
        (SELECT CASE WHEN kind='text' THEN text ELSE NULL END FROM visible ORDER BY chronology DESC,request_id DESC LIMIT 1) AS preview
        FROM visible v LEFT JOIN contact_period_reads r ON r.contact_conversation_id=? AND r.message_id=v.message_id`)
        .get(...selection.args,conversationId)
      return [{
        conversationId,periodScoped:true as const,displayName:null,
        phoneNumber:phone.slice(1),updatedAt:typeof attention?.last==='string'?attention.last:null,
        unreadCount:Number(attention?.unread??0),atendimentoId:links.activeAtendimentoId,
        commercial:{contactId,names:[{name,entityId:String(row.owner_id)}],
          atendimentoCount:links.items.length,preview:typeof attention?.preview==='string'?attention.preview.slice(0,16384):null,profilePhoto:null},
      }]
    }).sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??'')||a.conversationId.localeCompare(b.conversationId))
  }

  searchVerifiedPhones(query:string) {
    const fragment=phoneSearchFragment(query)
    if(!fragment)return []
    const useRevision=this.customers.storesKnownPhones()
    const phone=useRevision?'contact.phone_normalized':'check_row.phone'
    const rows=this.db.prepare(`SELECT check_row.contact_id FROM contact_channel_checks check_row
      JOIN ${contactCatalog(this.db)} contact ON contact.id=check_row.contact_id
      WHERE check_row.provider_instance=? AND check_row.state='available'
        AND check_row.next_check_at>? AND check_row.conversation_id IS NOT NULL
        AND contact.kind='contact' AND contact.entity_id IS NOT NULL
        AND json_extract(contact.data,'$.canonicalContactId') IS NULL
        AND json_extract(contact.data,'$.retiredContact') IS NULL
        ${useRevision?'AND check_row.contact_revision=contact.revision':''}
        AND instr(${phone},?)>0
      ORDER BY ${phone},check_row.contact_id`).all(this.providerInstance,this.now(),fragment)
    return rows.flatMap(row=>{
      try{
        const contactId=String(row.contact_id)
        const {jid,conversationId}=this.context(contactId)
        return this.identities.technicalHistoryJid(conversationId)===jid?[jid]:[]
      }catch(error){
        if(error instanceof ServiceError&&error.status===409)return []
        throw error
      }
    })
  }

  presentation(conversationId:string) {
    const jid=this.identities.providerJid(conversationId),members=jid?this.identities.identityJids(jid):null
    if(!members)return null
    const rows=this.db.prepare(`SELECT c.id,c.entity_id,e.data,coalesce(json_extract(c.data,'$.ownershipEndedAt'),json_extract(c.data,'$.civilPhoneConfirmedAt')) AS isolated FROM ${contactCatalog(this.db)} c JOIN ${customerCatalog(this.db)} e ON e.id=c.entity_id AND e.kind='entity' JOIN chat_provider_conversations p ON p.id=c.conversation_id WHERE p.instance='funix_comercial' AND p.remote_jid IN (${members.map(()=>'?').join(',')})`).all(...members)
    if(rows.length!==1)return null
    if(rows[0]!.isolated)return {historyIsolated:true,names:[{name:'Canal em revisão',entityId:null}]}
    return {contactId:String(rows[0]!.id),names:[{name:String(JSON.parse(String(rows[0]!.data)).text),entityId:String(rows[0]!.entity_id)}]}
  }
  context(id:string,conversationId?:string) {
    if(this.customers.contactNeedsTransferReview(id))return conflict()
    const c=this.contact(id),status=this.status(id),phone=this.customers.normalizeContactPhone(c.text)
    if(status.state!=='available'||!status.conversationId||!phone)return conflict()
    const periodConversationId=this.canonicalPeriodId(id,'funix_comercial')
    if(conversationId&&status.conversationId!==conversationId&&periodConversationId!==conversationId)return conflict()
    const jid=this.identities.providerJid(status.conversationId),members=this.technical(phone)
    if(!jid||!members?.includes(jid))return conflict()
    const owners=this.db.prepare(`SELECT c.id FROM ${contactCatalog(this.db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id WHERE p.instance='funix_comercial' AND p.remote_jid IN (${members.map(()=>'?').join(',')})`).all(...members)
    if(owners.length!==1||owners[0]!.id!==id)return conflict()
    const check=this.db.prepare('SELECT checked_at FROM contact_channel_checks WHERE contact_id=?').get(id)!
    const identityToken=createHash('sha256').update(JSON.stringify([id,c.revision,c.entityId,status.conversationId,phone,members,this.providerInstance,check.checked_at])).digest('hex')
    const interaction=this.interaction(jid)
    const token=createHash('sha256').update(JSON.stringify([identityToken,interaction.version])).digest('hex')
    return {conversationId:conversationId??status.conversationId,periodConversationId,phone,jid,members,token,identityToken,interaction}
  }

  private interaction(jid:string) {
    const local=this.identities.interaction(jid)
    const legacyState=this.legacy?.identityState(jid)
    const legacyId=this.legacy?.resolveIdentityActive(jid)
    const legacyOpen=legacyId&&this.isOpen(legacyId)?legacyId:null
    const blocked=local.blocked||legacyState==='context_conflict'||legacyState==='identity_conflict'||
      !!(local.at&&legacyOpen&&local.at!==legacyOpen)
    return {at:local.at??legacyOpen,blocked,version:[local.version,this.legacy?.contextToken(jid),legacyOpen,blocked]}
  }

  allowsExistingSend(id:string,jid:string) {
    const members=this.identities.identityJids(jid)
    const pn=members?.find(member=>member.endsWith('@s.whatsapp.net'))
    const phone=pn?this.customers.normalizeContactPhone('+'+pn.split('@')[0]):null
    if(phone&&(this.customers.channelHasEndedOwnership(phone)||this.customers.phoneMatches(phone).some(c=>this.customers.contactNeedsTransferReview(c.id))))return false
    const plan=this.interaction(jid)
    return this.isOpen(id)&&!plan.blocked&&(!plan.at||plan.at===id)
  }

  private isOpen(id:string) {
    return !!this.db.prepare("SELECT 1 FROM atendimentos WHERE id=? AND closed_at IS NULL AND stage!='rejeitados'").get(id)
  }
  async messages(id:string,conversationId:string,page:number,cursor?:string) {
    const period=this.reactivated(id)
    if(period?.conversationId===conversationId){
      const history=this.periodHistory(conversationId,page,cursor)
      this.identities.markRead(period.jid,history.items.map(item=>item.messageId),conversationId)
      return {...history,contextToken:period.token,
        sendTextAvailable:!!this.sender,mediaSendAvailable:!!this.media,mediaReadAvailable:this.canReadPeriodMedia(),documentReadAvailable:this.canReadPeriodMedia()}
    }
    if(this.previouslyApprovedConversation(id)===conversationId)
      return {...this.periodHistory(conversationId,page,cursor),sendTextAvailable:false,mediaSendAvailable:false,mediaReadAvailable:this.canReadPeriodMedia(),documentReadAvailable:this.canReadPeriodMedia()}
    const status=this.status(id)
    if(status.historyIsolated){
      if(status.conversationId!==conversationId)return conflict()
      const jid=this.identities.technicalHistoryJid(conversationId)
      if(!jid)return conflict()
      const ceiling=this.identities.ownershipHistoryCeiling(jid)
      if(!this.local?.read||ceiling===undefined)
        throw new ServiceError(409,'CHAT_HISTORY_BOUNDARY_UNAVAILABLE','O recorte histórico deste Contato exige o histórico local.')
      return {conversationId,...this.local.store.page(jid,page,cursor,ceiling),
        sendTextAvailable:false,mediaSendAvailable:false,mediaReadAvailable:false}
    }
    const before=this.context(id,conversationId)
    if(this.local?.read&&before.periodConversationId===conversationId)
      return {...this.attributedHistory(conversationId,page,cursor,before.jid),contextToken:before.token,
        sendTextAvailable:!!this.sender,mediaSendAvailable:!!this.media,mediaReadAvailable:!!this.media&&!!this.provider.findMediaEnvelope}
    if(this.local?.read&&this.local.store.page(before.jid,1).reportedTotal>0){
      const result=this.local.store.page(before.jid,page,cursor)
      if(this.context(id,conversationId).identityToken!==before.identityToken)return conflict()
      this.local.authority?.markRead(before.jid,result.items.map(m=>m.messageId),result.periodConversationId)
      return {...result,conversationId,contextToken:this.context(id,conversationId).token,sendTextAvailable:!!this.sender,mediaSendAvailable:!!this.media,mediaReadAvailable:!!this.media&&!!this.provider.findMediaEnvelope,...this.local.store.health(before.jid)}
    }
    if(cursor)throw new ServiceError(400,'CHAT_INVALID_QUERY','Cursor indisponível nesta fonte.')
    const result=await this.provider.findMessages(before.members[0]!,{page})
    this.identities.rememberProviderAliases(result.items,false,'findMessages')
    if(this.context(id,conversationId).identityToken!==before.identityToken)return conflict()
    return {conversationId,contextToken:this.context(id,conversationId).token,sendTextAvailable:!!this.sender,mediaSendAvailable:!!this.media,mediaReadAvailable:!!this.media&&!!this.provider.findMediaEnvelope,
      items:result.items.map(({messageId,timestamp,fromMe,origin,kind,text,media,statuses})=>({messageId,timestamp,fromMe,origin,kind,text,media,statuses})),
      page:result.currentPage,nextPage:result.nextPage,reportedTotal:result.reportedTotal,reportedPages:result.reportedPages,
      consistency:'offset-not-snapshot',historyComplete:'unknown',source:'evolution'}
  }
  attributedStates(conversationId:string,messages:Array<{messageId:string;version?:string}>,jid?:string) {
      const states=jid&&this.local?.read
        ?new Map(this.local.store.states(jid,messages.map(({messageId})=>({messageId})),undefined,conversationId).map(item=>[item.messageId,item])):null
      const scope=this.periodSelection(conversationId)
      const find=this.db.prepare(`${scope.sql} SELECT * FROM visible WHERE message_id=?`)
      const items=messages.flatMap(message=>{
        const row=find.get(...scope.args,message.messageId)
        const item=states?.get(message.messageId)??this.periodItem(row??{message_id:message.messageId,timestamp:0,kind:'unsupported'})
        return item.version===message.version?[]:[item]
      })
      return {conversationId,items,page:1,nextPage:null,nextCursor:null,reportedTotal:items.length,reportedPages:items.length?1:0,
        source:'local',consistency:'local-keyset',historyComplete:'unknown'}
  }
  states(id:string,conversationId:string,messages:Array<{messageId:string;version?:string}>) {
    if(this.previouslyApprovedConversation(id)===conversationId)return this.attributedStates(conversationId,messages)
    if(!this.local?.read)throw new ServiceError(404,'CHAT_STATES_UNAVAILABLE','Histórico local indisponível.')
    const before=this.context(id,conversationId)
    if(before.periodConversationId===conversationId)return this.attributedStates(conversationId,messages,before.jid)
    const items=this.local.store.states(before.jid,messages)
    return {conversationId,items,page:1,nextPage:null,nextCursor:null,reportedTotal:items.length,reportedPages:items.length?1:0,source:'local',consistency:'local-keyset',historyComplete:'unknown'}
  }
  async send(id:string,conversationId:string,text:string,command:SendCommand,authorize:()=>void,atendimentoId?:string) {
    if(!this.sender)throw new ServiceError(503,'CHAT_SEND_DISABLED','Envio WhatsApp não habilitado.')
    if(typeof text!=='string'||!text.trim()||[...text].length>4096||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))throw new ServiceError(400,'CHAT_SEND_INVALID','Mensagem inválida.')
    return this.dispatch(id,conversationId,command,['text',text],authorize,recipient=>this.sender!(recipient,text),{kind:'text',text},atendimentoId)
  }
  async sendMedia(id:string,conversationId:string,item:MediaInput,command:SendCommand,authorize:()=>void,atendimentoId?:string) {
    if(!this.media)throw new ServiceError(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
    try{validateMedia(item.kind,item.mimeType,item.base64)}catch{throw new ServiceError(400,'CHAT_MEDIA_INVALID','Formato ou tamanho inválido.')}
    if(item.caption!==undefined&&(typeof item.caption!=='string'||[...item.caption].length>1024||/[\u0000-\u001f\u007f]/.test(item.caption)))throw new ServiceError(400,'CHAT_MEDIA_INVALID','Legenda inválida.')
    return this.dispatch(id,conversationId,command,['media',item],authorize,recipient=>this.media!.send(recipient,item),{kind:item.kind,text:item.caption??null},atendimentoId)
  }
  private canReadPeriodMedia() {
    return !!(this.local?.read&&this.media&&this.provider.findMediaEnvelope)
  }
  private reviewedMedia(id:string,conversationId:string,messageId:string) {
    if(!this.canReadPeriodMedia()||this.previouslyApprovedConversation(id)!==conversationId)return null
    const scope=this.periodSelection(conversationId)
    return this.db.prepare(`${scope.sql} SELECT m.sequence,m.kind,m.occurred_at,m.from_me,c.remote_jid,p.sha256,u.revision
      FROM contact_period_reviews r JOIN chat_messages m ON m.sequence=r.message_sequence
      JOIN chat_conversations c ON c.id=m.conversation_id
      JOIN chat_media_proofs p ON p.message_sequence=m.sequence
      LEFT JOIN chat_message_mutations u ON u.message_sequence=m.sequence
      LEFT JOIN chat_message_state st ON st.conversation_id=m.conversation_id AND st.message_id=m.message_id
      WHERE r.contact_conversation_id=? AND r.message_id=?
        AND EXISTS(SELECT 1 FROM visible v WHERE v.message_id=r.message_id AND v.request_id=r.request_id) AND c.instance='funix_comercial'
        AND m.kind IN ('image','video','audio','document') AND coalesce(st.deleted,0)=0
        AND m.content_digest=r.content_digest AND coalesce(u.revision,0)=r.mutation_revision
        AND p.mutation_revision=r.mutation_revision`).get(...scope.args,conversationId,messageId)??null
  }
  private async readPeriodMedia(id:string,conversationId:string,messageId:string,page:number) {
    const before=this.reviewedMedia(id,conversationId,messageId)
    if(!before)throw new ServiceError(404,'CHAT_MEDIA_NOT_FOUND','Mídia sem evidência suficiente neste período.')
    const unchanged=()=>JSON.stringify(this.reviewedMedia(id,conversationId,messageId))===JSON.stringify(before)
    const item=await this.provider.findMediaEnvelope!(String(before.remote_jid),messageId,page)
    const key=item?.envelope.key as {id?:unknown;remoteJid?:unknown;fromMe?:unknown}|undefined
    if(!unchanged()||!item||item.kind!==before.kind||key?.id!==messageId||
      key.remoteJid!==before.remote_jid||key.fromMe!==(before.from_me===1)||
      Number(item.envelope.messageTimestamp)!==Math.floor(Date.parse(String(before.occurred_at))/1000)||
      item.bytes!==null&&item.bytes>12*1024*1024)return conflict()
    const media=await this.media!.get(item.envelope,item.kind)
    const bytes=validateMedia(item.kind,media.mimeType,media.base64)
    if(!unchanged()||media.kind!==item.kind||createHash('sha256').update(bytes).digest('hex')!==before.sha256)return conflict()
    return media
  }
  async readMedia(id:string,conversationId:string,messageId:string,page:number) {
    if(this.previouslyApprovedConversation(id)===conversationId)return this.readPeriodMedia(id,conversationId,messageId,page)
    if(!this.media||!this.provider.findMediaEnvelope)throw new ServiceError(503,'CHAT_MEDIA_DISABLED','Mídias não habilitadas.')
    const before=this.context(id,conversationId)
    const localState=()=>{
      if(!this.local?.read)return 'provider'
      const canonical=before.periodConversationId===conversationId
      const message=this.local.store.states(before.jid,[{messageId}],undefined,canonical?conversationId:undefined)[0]
      if(!message)return canonical?null:'provider' // A provider-only history remains readable without importing it.
      return ['image','video','audio'].includes(message.kind)?JSON.stringify(message):null
    }
    const expected=localState()
    if(expected===null)throw new ServiceError(404,'CHAT_MEDIA_NOT_FOUND','Mídia não disponível.')
    const item=await this.provider.findMediaEnvelope(before.members[0]!,messageId,page)
    if(this.context(id,conversationId).identityToken!==before.identityToken)return conflict()
    if(!item||item.kind==='document')throw new ServiceError(404,'CHAT_MEDIA_NOT_FOUND','Mídia não encontrada nesta conversa.')
    const key=item.envelope.key as {remoteJid:string;remoteJidAlt?:string}
    this.identities.rememberProviderAliases([{remoteJid:key.remoteJid,remoteJidAlt:key.remoteJidAlt}],false,'findMessages')
    if(this.context(id,conversationId).identityToken!==before.identityToken)return conflict()
    if(item.bytes!==null&&item.bytes>12*1024*1024)throw new ServiceError(413,'CHAT_MEDIA_TOO_LARGE','Mídia acima de 12 MB.')
    const result=await this.media.get(item.envelope,item.kind)
    if(this.context(id,conversationId).identityToken!==before.identityToken||localState()!==expected)return conflict()
    return result
  }
  private async dispatch(id:string,conversationId:string,command:SendCommand,payload:unknown,authorize:()=>void,send:(recipient:string)=>Promise<{messageId:string}>,record:{kind:string;text:string|null},atendimentoId?:string) {
    const period=this.reactivated(id)
    if(period?.conversationId===conversationId){
      const active=atendimentoId?this.nativeContext(id,conversationId):null
      const validate=()=>{
        authorize()
        if(atendimentoId){
          const current=this.nativeContext(id,conversationId)
          if(!active||active.atendimentoId!==atendimentoId||current?.token!==command.contextToken||
            current.selectionId!==active.selectionId)
            throw new ServiceError(409,'CHAT_CONTEXT_CHANGED','O Atendimento selecionado ou o período mudou.')
        }else if(this.reactivated(id)?.token!==command.contextToken)
          throw new ServiceError(409,'CHAT_CONTEXT_CHANGED','O período do Contato mudou.')
      }
      if(atendimentoId)validate()
      return this.sends.run(command,period.jid,[period.conversationId,...(active?[active.linkId,active.selectionId]:[]),payload],async()=>{
        validate()
        const receipt=await send(period.jid)
        // Attribute the accepted side effect to the immutable reservation, not to a later selection.
        if(active)recordConfirmedSalesContact(this.db,active.atendimentoId,receipt.messageId,new Date(this.now()).toISOString())
        return receipt
      },()=>{
        validate()
        this.db.prepare('INSERT INTO contact_period_sends VALUES(?,?,?,?)')
          .run(command.requestId,period.conversationId,record.kind,record.text)
        if(active)this.db.prepare('INSERT INTO contact_period_send_contexts VALUES(?,?,?)')
          .run(command.requestId,active.linkId,active.selectionId)
      })
    }
    if(atendimentoId)return conflict()
    const context=this.context(id,conversationId)
    const recipient=context.phone.slice(1)+'@s.whatsapp.net'
    authorize()
    let legacyAtendimentoId:string, preparedToken:string
    return this.sends.run(command,recipient,[context.identityToken,payload],async()=>{
      authorize()
      const prepared=this.context(id,conversationId)
      if(prepared.token!==preparedToken||prepared.interaction.at!==legacyAtendimentoId||prepared.interaction.blocked)
        throw new ServiceError(409,'CHAT_SEND_UNCERTAIN','O contexto mudou durante a operação. Confira o WhatsApp antes de tentar novamente.')
      const receipt=await send(recipient)
      this.identities.recordAccepted(legacyAtendimentoId,context.jid,receipt.messageId)
      return receipt
    },()=>{
      authorize()
      const current=this.context(id,conversationId)
      if(command.contextToken!==current.token){
        throw new ServiceError(409,'CHAT_CONTEXT_CHANGED','O Atendimento ou Contato mudou. Atualize o Chat antes de confirmar o envio.')
      }
      if(current.interaction.blocked)
        throw new ServiceError(409,'CHAT_CONTEXT_CONFLICT','Selecione o Atendimento em Detalhes da conversa antes de enviar.')
      const contact=this.contact(id)
      const name=contact.entityId?this.customers.record(contact.entityId).text:''
      legacyAtendimentoId=this.identities.ensureInteraction(current.jid,current.interaction.at,id,current.phone,name,'confirmed_contact_send')
      const prepared=this.context(id,conversationId)
      preparedToken=prepared.token
      if(prepared.periodConversationId)this.identities.reservePeriodSend(command.requestId,prepared.periodConversationId,record.kind,record.text)
    })
  }
}
