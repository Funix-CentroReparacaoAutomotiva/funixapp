import type {ContactChannels} from './contact-channels.ts'
import type {ProfilePhotoGateway} from './profile-photo.ts'
import { ServiceError } from '../errors.ts'
import { EvolutionReadError } from '../experimental/evolution-read/client.ts'
import type { ConversationStore } from './conversation-store.ts'
import type { SendOperations, SendCommand } from './send-operations.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { V20AssociationRepository } from './v20-associations.ts'
import type { LocalConversationAssociations } from './local-associations.ts'
import type { CommercialConversation } from '../../shared/customer.ts'
export type ChatIdentityAuthority = Pick<LocalConversationAssociations, 'resolveIdentityActive'|'identityJids'|'rememberProviderConversation'|'rememberProviderAliases'|'providerJid'|'resolveIdentityJid'|'identityState'|'contextToken'|'resolveActive'> & Partial<Pick<LocalConversationAssociations,'projection'|'projections'|'markRead'|'recordAccepted'|'linkedAtendimentoPhone'|'canonicalChannelSendAllowed'|'canonicalActiveJid'|'conversationsForAtendimento'|'ownershipHistoryCeiling'|'reservePeriodSend'>>
import type { EvolutionReadPoc, ReadChat } from '../experimental/evolution-read/client.ts'
import type { EvolutionTextSender } from './evolution-send.ts'
import type { MediaGateway, MediaInput } from './evolution-media.ts'

/** Single-operator channel bridge. Identity and commercial authorization are separate
 * from provider transport; local authority uses the existing PN/LID protections.
 * Legacy injected authorities remain supported without becoming a prerequisite.
 */
export function createEvolutionChatBridge(
  provider: Pick<EvolutionReadPoc, 'findChatsPage' | 'findMessages'> &
    Partial<Pick<EvolutionReadPoc, 'findMediaEnvelope'>>,
  now: () => number = Date.now,
  associations?: V20AssociationRepository,
  authority?: ChatIdentityAuthority,
  sendText?: EvolutionTextSender,
  media?: MediaGateway,
  local?: { store: ConversationStore; sends: SendOperations; read: boolean },
  profilePhoto?:ProfilePhotoGateway,
  contacts?:ContactChannels,
) {
  const maxEntries = 2048
  const ttlMs = 30 * 60 * 1000
  const byId = new Map<string, { jid: string; at: number }>()
  const byJid = new Map<string, string>()
  const pendingSends = new Set<string>()
  const observed = new Map<string,number>()
  // Durable provider evidence and canonical local association have distinct owners.
  const canonicalFor = (primary: string): string | null =>
    authority?.resolveIdentityActive(primary) ?? null

  const purge = () => {
    for (const [id, entry] of byId) {
      if (now() - entry.at >= ttlMs) {
        byId.delete(id)
        byJid.delete(entry.jid)
      }
    }
  }
  // Resolve a provider-compatible PN only from an exact, unique alias.
  // Never ask the Evolution sender to infer the destination from a LID.
  const sendTarget = (primary: string): string | null => {
    const members = authority?.identityJids(primary)
    return members?.find((value) => /^[0-9]{8,15}@s\.whatsapp\.net$/.test(value)) ?? null
  }

  const register = (jid: string): string => {
    if (authority) return authority.rememberProviderConversation(jid)
    if (associations)
      return associations.rememberConversation('funix_comercial', jid).conversationId
    const known = byJid.get(jid)
    if (known && byId.has(known)) {
      byId.get(known)!.at = now()
      return known
    }
    while (byId.size >= maxEntries) {
      const oldest = byId.keys().next().value
      if (oldest === undefined) break
      const entry = byId.get(oldest)!
      byId.delete(oldest)
      byJid.delete(entry.jid)
    }
    const id = contacts?.identities.rememberProviderConversation(jid) ?? randomUUID()
    byId.set(id, { jid, at: now() })
    byJid.set(jid, id)
    return id
  }

  const isPeriod = (id:string) => /^[a-f0-9]{32}$/.test(id)
  const atendimentoJid = (atendimentoId:string,id:string) => isPeriod(id)
    ? authority?.canonicalActiveJid?.(atendimentoId,id)??null
    : authority?.providerJid(id) ?? associations?.resolveRemoteJid(id,'funix_comercial') ?? byId.get(id)?.jid
  const historyCeiling = (jid:string) => authority?.ownershipHistoryCeiling?.(jid)??contacts?.identities.ownershipHistoryCeiling(jid)
  const activeInScope = (atendimentoId:string,id:string,jid:string) =>
    isPeriod(id)?authority?.canonicalActiveJid?.(atendimentoId,id)===jid:canonicalFor(jid)===atendimentoId
  const sendToken = (jid:string,id:string) => {
    const token=authority?.contextToken(jid)
    return token&&isPeriod(id)?createHash('sha256').update(JSON.stringify([id,token])).digest('hex'):token
  }

  const historyJid = (remoteJid: string) => authority?.identityJids(remoteJid)?.[0] ?? remoteJid

  return {
    contacts,
    observedConversation(jid:string){return now()-(observed.get(jid)??-Infinity)<ttlMs},
    async profilePhoto(conversationId:string){
      const jid=authority?.providerJid(conversationId)
      const pn=jid?sendTarget(jid):null
      if(!pn||!profilePhoto||!jid||historyCeiling(jid)!==undefined)return null
      const value=await profilePhoto(pn.split('@')[0]!)
      return jid&&sendTarget(jid)===pn&&historyCeiling(jid)===undefined?value:null
    },
    searchVerifiedPhones(query:string) {
      const jids=contacts?.searchVerifiedPhones(query)??[]
      return authority?jids.filter(jid=>!!canonicalFor(jid)):jids
    },
    async list(skip: number, linkedJids?: string[], term?:string,matchingAtendimentos:readonly string[]=[]): Promise<{
      items: Array<{
        conversationId: string
        displayName: string | null
        periodScoped?: true
        phoneNumber: string | null
        updatedAt: string | null
        unreadCount: number | null
        atendimentoId?: string | null
        atendimentoPhone?: string | null
        commercial?: CommercialConversation
      }>
      nextSkip: number | null
      source: 'evolution' | 'local'
      providerUnavailable?: boolean
    }> {
      purge()
      const take = 50
      let rows: ReadChat[], sourceCount: number
      let source: 'evolution' | 'local' = 'evolution', providerUnavailable = false
      const periods=contacts?.searchReactivatedPeriods(term??'',matchingAtendimentos)??[]
      const periodPage=periods.slice(skip,skip+take)
      const technicalSkip=Math.max(0,skip-periods.length)
      const technicalTake=take-periodPage.length
      if (linkedJids) {
        // Search follows saved commercial links without retrieving provider pages.
        const jids=[...new Set(linkedJids.map(jid=>authority?.identityJids(jid)?.[0]??jid))]
        const offset=Math.max(0,skip-periods.length)
        const page=jids.slice(offset,offset+take-periodPage.length)
        rows=page.map(remoteJid=>({
          remoteJid,displayName:null,phoneNumber:null,updatedAt:null,unreadCount:null,
        }))
        sourceCount=periods.length+jids.length>skip+take?take:0
        source='local'
      } else if(technicalTake===0){
        rows=[];sourceCount=take
        source=local?.read?'local':'evolution'
      } else {
        try {
          const result = await provider.findChatsPage({ take:technicalTake, skip:technicalSkip })
          rows = result.items
          sourceCount = result.sourceCount
        } catch (error) {
          if (!local?.read) throw error
          rows = local.store.list(technicalSkip,technicalTake)
          sourceCount = rows.length
          source = 'local'
          providerUnavailable = true
          if (!rows.length && skip === 0&&!periodPage.length) throw error
        }

        if (source === 'evolution') {
          local?.store.observeChats(rows)
          for(const row of rows){
            observed.delete(row.remoteJid)
            observed.set(row.remoteJid,now())
          }
          while(observed.size>maxEntries)observed.delete(observed.keys().next().value!)
        }
        // Scan the entire provider page before resolving any links to detect collisions.
        if(authority)authority.rememberProviderAliases(rows, false, 'findChats')
        else if(associations)associations.observePhoneAliases(rows)
        else contacts?.identities.rememberProviderAliases(rows, false, 'findChats')
        if (local?.read) {
          rows = local.store.list(technicalSkip,technicalTake)
          sourceCount = rows.length
          source = 'local'
        }
        sourceCount+=periodPage.length
      }
      const projections=authority?.projections?.(rows.map(r=>r.remoteJid))
      return {
        items: [
          ...periodPage,
          ...new Map(
            rows.map((row) => {
              const members = authority?.identityJids(row.remoteJid)
              const confirmedPn = members?.find(jid => jid.endsWith('@s.whatsapp.net'))?.split('@')[0] ?? null
              const projection = projections?.get(row.remoteJid)
              const conversationId = register(members?.[0] ?? row.remoteJid)
              const contactName=contacts?.presentation(conversationId)
              const isolated=contactName?.historyIsolated===true||historyCeiling(row.remoteJid)!==undefined
              const linkedCount=contacts&&!projection?new Set(contacts.identities.links(row.remoteJid).map(link=>link.atendimento_id)).size:0
              const linkedRecords=linkedJids&&!authority&&associations?associations.listActive(conversationId).items:undefined
              const linkedPresentation=linkedRecords?{
                names:[...new Set(linkedRecords.map(item=>item.name).filter(Boolean))].map(name=>({name,entityId:null})),
                atendimentoCount:new Set(linkedRecords.map(item=>item.atendimentoId)).size,preview:null,profilePhoto:null,
              }:undefined
              const commercial=isolated?{names:[{name:'Canal em revisão',entityId:null}],atendimentoCount:projection?.atendimentoCount??linkedCount,preview:null,profilePhoto:null}:contactName?{names:contactName.names,contactId:contactName.contactId,atendimentoCount:projection?.atendimentoCount??linkedCount,preview:isolated?null:projection?.preview??null,profilePhoto:isolated?null:projection?.profilePhoto??null}:projection??linkedPresentation??(linkedCount?{names:[],atendimentoCount:linkedCount,preview:null,profilePhoto:null}:undefined)
              const activeAt=isolated?null:canonicalFor(row.remoteJid)
              const displayPhones=associations?.phoneProjection(row.remoteJid,activeAt,authority?members:undefined)
              const phoneNumber=displayPhones?displayPhones.phoneNumber:authority&&members===null?null:row.phoneNumber??confirmedPn
              const atendimentoPhone=isolated?null:displayPhones?displayPhones.atendimentoPhone:authority?.linkedAtendimentoPhone?.(row.remoteJid)??null
              return [
                conversationId,
                {
                  conversationId,
                  displayName: isolated?null:row.displayName,
                  phoneNumber,
                  updatedAt: isolated?null:row.updatedAt,
                  unreadCount: isolated?null:row.unreadCount,
                  ...(commercial ? {
                    commercial: {...commercial,profilePhoto:!isolated&&profilePhoto&&sendTarget(row.remoteJid)?'/api/chat/conversations/'+conversationId+'/profile-photo':null},
                    unreadCount: isolated?null:projection?.unreadCount??row.unreadCount,
                    updatedAt: isolated?null:projection?.lastMessageAt ?? row.updatedAt,
                  } : {}),
                  ...(authority ? {
                    atendimentoId: activeAt,
                  } : {}),
                  // A known ficha number is presentation, independent of channel authorization.
                  ...((authority||associations)?{atendimentoPhone}:{}),
                },
              ] as const
            }),
          ).values(),
        ],
        nextSkip: sourceCount === take && skip + take <= 500000 ? skip + take : null,
        source,
        ...(local?.read ? { providerUnavailable } : {}),
      }
    },
    /** Resolve from the canonical active mapping, never from a phone or UI hint. */
    conversationForAtendimento(atendimentoId: string): { conversationId: string } | null {
      if (!authority) return null
      const jid = authority.resolveIdentityJid(atendimentoId)
      if (!jid) return null
      const handle=register(jid)
      const candidate=local?.read?authority.conversationsForAtendimento?.(atendimentoId).find(item=>item.conversationId===handle):null
      return { conversationId: candidate?.periodConversationId??handle }
    },
    /** Refreshes the authoritative active context for an opaque conversation ID.
     * A list may be stale when the local context changes after its response.
     * This check never guesses by phone and never creates or changes links.
     */
    activeAtendimentoForConversation(conversationId: string): string | null {
      if (!authority) return null
      purge()
      const entry = byId.get(conversationId)
      const jid =
        authority?.providerJid(conversationId) ??
        associations?.resolveRemoteJid(conversationId, 'funix_comercial') ??
        entry?.jid
      if (!jid) return null
      if (entry) entry.at = now()
      return canonicalFor(jid)
    },
    conversationState(conversationId: string) {
      const jid =
        authority?.providerJid(conversationId) ??
        associations?.resolveRemoteJid(conversationId, 'funix_comercial')
      return jid && authority ? authority.identityState(jid) : 'missing_confirmation'
    },
    /** Never disclose a conversation under a different Atendimento's context.
     * The conversationId stays opaque; the canonical local mapping is checked
     * server-side at the exact time of the read, not merely in the browser list.
     */
    /** Send only to the same active canonical local JID used for reading.
     * If sending is disabled, never expose a browser-controlled WhatsApp recipient.
     */
    async sendTextForAtendimento(
      atendimentoId: string,
      conversationId: string,
      text: string,
      command?: SendCommand,
    ) {
      if (
        !sendText ||
        !authority ||
        typeof text !== 'string' ||
        text.trim().length === 0 ||
        [...text].length > 4096 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
      )
        return { state: 'invalid' as const }
      purge()
      const remoteJid = atendimentoJid(atendimentoId,conversationId)
      const recipient = remoteJid ? sendTarget(remoteJid) : null
      if (
        !remoteJid ||
        !recipient ||
        !activeInScope(atendimentoId,conversationId,remoteJid) ||
        (authority.canonicalChannelSendAllowed?.(remoteJid)===false) ||
        (contacts&&!contacts.allowsExistingSend(atendimentoId,remoteJid)) ||
        authority.resolveActive(recipient) !== atendimentoId
      )
        return { state: 'unlinked' as const }
      if (local && (!command || command.contextToken !== sendToken(remoteJid,conversationId)))
        return { state: 'unlinked' as const }
      if (pendingSends.has(recipient)) return { state: 'busy' as const }
      pendingSends.add(recipient)
      try {
        // Revalidate before any network side effect, including an active-context switch.
        if (
          !activeInScope(atendimentoId,conversationId,remoteJid) ||
          (authority.canonicalChannelSendAllowed?.(remoteJid)===false) ||
        (contacts&&!contacts.allowsExistingSend(atendimentoId,remoteJid)) ||
          authority.resolveActive(recipient) !== atendimentoId
        )
          return { state: 'unlinked' as const }
        const receipt =
          local && command
            ? await local.sends.run(command, recipient, isPeriod(conversationId)?[conversationId,'text',text]:['text',text],
                () => sendText(recipient, text),isPeriod(conversationId)?()=>authority.reservePeriodSend?.(command.requestId,conversationId,'text',text):undefined)
            : await sendText(recipient, text)
        authority.recordAccepted?.(atendimentoId,remoteJid,receipt.messageId)
        return { state: 'accepted' as const, receipt }
      } finally {
        pendingSends.delete(recipient)
      }
    },
    /** Media actions always require canonical active mapping, never a browser-supplied JID. */
    async sendMediaForAtendimento(
      atendimentoId: string,
      conversationId: string,
      item: MediaInput,
      command?: SendCommand,
    ) {
      if (!media || !authority) return { state: 'invalid' as const }
      const jid = atendimentoJid(atendimentoId,conversationId)
      const recipient = jid ? sendTarget(jid) : null
      if (
        !jid ||
        !recipient ||
        !activeInScope(atendimentoId,conversationId,jid) ||
        (authority.canonicalChannelSendAllowed?.(jid)===false) ||
        (contacts&&!contacts.allowsExistingSend(atendimentoId,jid)) ||
        authority.resolveActive(recipient) !== atendimentoId
      )
        return { state: 'unlinked' as const }
      if (local && (!command || command.contextToken !== sendToken(jid,conversationId)))
        return { state: 'unlinked' as const }
      if (pendingSends.has(recipient)) return { state: 'busy' as const }
      pendingSends.add(recipient)
      try {
        if (
          !activeInScope(atendimentoId,conversationId,jid) ||
          (authority.canonicalChannelSendAllowed?.(jid)===false) ||
        (contacts&&!contacts.allowsExistingSend(atendimentoId,jid)) ||
          authority.resolveActive(recipient) !== atendimentoId
        )
          return { state: 'unlinked' as const }
        const receipt =
          local && command
            ? await local.sends.run(command, recipient, isPeriod(conversationId)?[conversationId,'media',item]:['media',item],
                () => media.send(recipient,item),isPeriod(conversationId)?()=>authority.reservePeriodSend?.(command.requestId,conversationId,item.kind,item.caption??null):undefined)
            : await media.send(recipient, item)
        authority.recordAccepted?.(atendimentoId,jid,receipt.messageId)
        return { state: 'accepted' as const, receipt }
      } finally {
        pendingSends.delete(recipient)
      }
    },
    supportsMediaRead: Boolean(media && provider.findMediaEnvelope),
    async mediaForAtendimento(
      atendimentoId: string,
      conversationId: string,
      messageId: string,
      page: number,
      allowsLinkedRead?: (jid:string)=>boolean,
      period?:string,
    ) {
      if (!media || !authority) return null
      const entry = byId.get(conversationId)
      const jid =
        authority?.providerJid(conversationId) ??
        associations?.resolveRemoteJid(conversationId, 'funix_comercial') ??
        entry?.jid
      if (!jid) return null
      const authorized=()=> {
        if(atendimentoId&&contacts?.identities.ownershipHistoryCeiling(jid)!==undefined)return false
        if(allowsLinkedRead)return allowsLinkedRead(jid)
        if(canonicalFor(jid)!==atendimentoId)return false
        const ceiling=historyCeiling(jid)
        return ceiling===undefined
      }
      if(!authorized())return null
      const localMediaState = () => {
        if (!local?.read) return 'legacy'
        const ceiling=atendimentoId?contacts?.identities.ownershipHistoryCeiling(jid):undefined
        const message = local.store.states(jid, [{ messageId }],ceiling,period)[0]
        return message && ['image', 'video', 'audio'].includes(message.kind)
          ? JSON.stringify([message.kind, message.fromMe, message.media])
          : null
      }
      const expectedMedia = localMediaState()
      if (expectedMedia === null) return null
      // Fetch the full envelope on the server only. Never return raw provider data.
      const item = await provider.findMediaEnvelope?.(historyJid(jid), messageId, page)
      if (!item || item.kind==='document') return null
      const key = item.envelope.key as { remoteJid?: unknown; remoteJidAlt?: unknown } | undefined
      if (typeof key?.remoteJid === 'string')
        authority.rememberProviderAliases([
          {
            remoteJid: key.remoteJid,
            remoteJidAlt: typeof key.remoteJidAlt === 'string' ? key.remoteJidAlt : null,
          },
        ])
      if (!authorized() || localMediaState() !== expectedMedia) return null
      if (item.bytes !== null && item.bytes > 12 * 1024 * 1024)
        return { state: 'too_large' as const }
      if (!authorized() || localMediaState() !== expectedMedia) return null
      const result = await media.get(item.envelope, item.kind)
      if (!authorized() || localMediaState() !== expectedMedia) return null
      return { state: 'ready' as const, ...result }
    },
    async messageStates(
      atendimentoId: string,
      conversationId: string,
      messages: Array<{ messageId: string; version?: string }>,
      periods=contacts,
    ) {
      if (
        !local?.read ||
        !authority
      )
        return null
      const jid = atendimentoJid(atendimentoId,conversationId)
      if (!jid||!activeInScope(atendimentoId,conversationId,jid)) return null
      const ceiling=historyCeiling(jid)
      const period=isPeriod(conversationId)?conversationId:undefined
      if(period&&periods&&ceiling===undefined)return {...periods.attributedStates(period,messages,jid),conversationId}
      const items = local.store.states(jid,messages,ceiling,period??undefined)
      if (canonicalFor(jid) !== atendimentoId) return null
      return {
        conversationId,
        items,
        page: 1,
        nextPage: null,
        nextCursor: null,
        reportedTotal: items.length,
        reportedPages: items.length ? 1 : 0,
        source: 'local' as const,
        consistency: 'local-keyset' as const,
        historyComplete: 'unknown' as const,
      }
    },
    async recoverHistory(atendimentoId: string, conversationId: string, page: number) {
      if (
        !local ||
        !authority ||
        this.activeAtendimentoForConversation(conversationId) !== atendimentoId
      )
        return null
      const jid =
        authority.providerJid(conversationId) ??
        associations?.resolveRemoteJid(conversationId, 'funix_comercial')
      if (!jid) return null
      if(contacts?.identities.ownershipHistoryCeiling(jid)!==undefined)return null
      const before = authority.contextToken(jid)
      const members = authority.identityJids(jid)
      if (!members) return null
      let imported = 0,
        more = false
      for (const member of members) {
        const part = await provider.findMessages(member, { page })
        local.store.observePage(member, part.items, page)
        imported += part.items.length
        more ||= part.nextPage !== null
        if (before !== authority.contextToken(jid) || canonicalFor(jid) !== atendimentoId)
          return null
      }
      if (before !== authority.contextToken(jid) || canonicalFor(jid) !== atendimentoId) return null
      return {
        imported,
        nextPage: more && page < 1000 ? page + 1 : null,
        historyComplete: 'unknown' as const,
      }
    },
    async messagesForAtendimento(
      atendimentoId: string,
      conversationId: string,
      page: number,
      cursor?: string,
      periods=contacts,
    ) {
      purge()
      const jid = atendimentoJid(atendimentoId,conversationId)
      if (!jid) return null
      // Provider-only V20 mode already exposes conversation history. Require the explicit
      // selected link, recheck it after the read, and never grant send or media capabilities.
      if (!authority) {
        if (!associations || !contacts || local || cursor) return null
        const selected = () => {
          const scope = contacts.identities.associationScope(conversationId)
          return associations.listActive(conversationId, scope).activeAtendimentoId === atendimentoId
        }
        if (!selected()) return null
        const result = await this.messages(conversationId, page, undefined, undefined, true)
        return result && selected() ? {...result,sendTextAvailable:false,mediaSendAvailable:false,mediaReadAvailable:false} : null
      }
      if (!activeInScope(atendimentoId,conversationId,jid)) return null
      const period=isPeriod(conversationId)?conversationId:undefined
      const result = period
        ? await this.messages(register(jid),page,cursor,() => activeInScope(atendimentoId,conversationId,jid),true,period,periods)
        : await this.messages(conversationId, page, cursor, undefined, true)
      // The canonical active Atendimento may change while Evolution responds.
      // Never return a stale conversation under a different Atendimento.
      return activeInScope(atendimentoId,conversationId,jid) && result
        ? {
            ...result,
            conversationId,
            contextToken: local ? sendToken(jid,conversationId) : undefined,
            sendTextAvailable: Boolean(
              sendText &&
                sendTarget(jid) &&
                authority.canonicalChannelSendAllowed?.(jid)!==false &&
                (!contacts||contacts.allowsExistingSend(atendimentoId,jid)) &&
                authority.resolveActive(sendTarget(jid)!) === atendimentoId,
            ),
            mediaSendAvailable: Boolean(
              media &&
                sendTarget(jid) &&
                authority.canonicalChannelSendAllowed?.(jid)!==false &&
                (!contacts||contacts.allowsExistingSend(atendimentoId,jid)) &&
                authority.resolveActive(sendTarget(jid)!) === atendimentoId,
            ),
            mediaReadAvailable: Boolean(media&&(!period||provider.findMediaEnvelope&&historyCeiling(jid)===undefined)),
          }
        : null
    },
    async messages(conversationId: string, page: number, cursor?: string, allowsTechnicalRead?: (jid:string)=>boolean, historicalCommercial=false,period?:string,periods=contacts) {
      purge()
      const entry = byId.get(conversationId)
      const jid =
        authority?.providerJid(conversationId) ??
        associations?.resolveRemoteJid(conversationId, 'funix_comercial') ??
        entry?.jid
      if (!jid || (contacts&&!contacts.identities.identityJids(jid))) return null
      if (entry) entry.at = now()
      const active = authority && !allowsTechnicalRead ? canonicalFor(jid) : null
      const authorized=()=>allowsTechnicalRead?allowsTechnicalRead(jid):!authority||!!active&&canonicalFor(jid)===active
      if (!authorized()) return null
      const ownershipCeiling=()=>historicalCommercial?historyCeiling(jid):undefined
      if(local?.read!==true&&(period||ownershipCeiling()!==undefined))return null
      if (local?.read) {
        // Local is the authoritative read source. Refresh page 1 only; provider failure
        // cannot be misreported as an empty result if no local message is available.
        let providerUnavailable = false
        if (
          !period && page === 1 && ownershipCeiling()===undefined &&
          local.store.page(jid, 1).reportedTotal === 0 &&
          !local.store.health(jid).lastProviderSync
        ) {
          try {
            const update = await provider.findMessages(historyJid(jid), { page: 1 })
            local.store.observePage(jid, update.items, 1)
          } catch (error) {
            if (
              error instanceof ServiceError ||
              (error instanceof EvolutionReadError &&
                (error.code === 'SCOPE' || error.code === 'CONFLICT'))
            )
              throw error
            local.store.providerFailure(jid)
            providerUnavailable = true
          }
        }
        if (!authorized()) return null
        if(period&&periods&&ownershipCeiling()===undefined)
          return {...periods.attributedHistory(period,page,cursor,jid),...local.store.health(jid)}
        const result = local.store.page(jid, page, cursor, ownershipCeiling(),period)
        authority?.markRead?.(jid,result.items.map(m=>m.messageId),period??result.periodConversationId)
        if (providerUnavailable && result.reportedTotal === 0)
          throw new EvolutionReadError('TRANSPORT')
        return {
          conversationId,
          ...result,
          ...local.store.health(jid),
          providerUnavailable: providerUnavailable || local.store.health(jid).providerUnavailable,
        }
      }
      if (cursor) return null
      const result = await provider.findMessages(historyJid(jid), { page })
      local?.store.observePage(jid, result.items, page)
      if(authority)authority.rememberProviderAliases(result.items,false,'findMessages')
      else contacts?.identities.rememberProviderAliases(result.items,false,'findMessages')
      if ((contacts&&!contacts.identities.identityJids(jid))||!authorized()||ownershipCeiling()!==undefined) return null
      return {
        conversationId,
        items: result.items.map(
          ({ messageId, timestamp, fromMe, origin, kind, text, media, statuses }) => ({
            messageId,
            timestamp,
            fromMe,
            origin,
            kind,
            text,
            media,
            statuses,
          }),
        ),
        page: result.currentPage,
        reportedTotal: result.reportedTotal,
        reportedPages: result.reportedPages,
        nextPage: result.nextPage,
        consistency: 'offset-not-snapshot',
        historyComplete: 'unknown',
        source: 'evolution',
      }
    },
  }
}
export type EvolutionChatBridge = ReturnType<typeof createEvolutionChatBridge>
