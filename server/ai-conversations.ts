import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {ConversationStore} from './chat/conversation-store.ts'
import type {ConversationRuntime} from './chat/conversation-runtime.ts'
import {EvolutionReadError} from './experimental/evolution-read/client.ts'

export const conversationReadOps=['conversas.listar','conversas.mensagens'] as const
const invalid=(message:string):never=>{throw new ServiceError(400,'AI_INPUT_INVALID',message)}
function id(value:unknown):string{
  if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(value))return invalid('Identificador inválido.')
  return value
}

/** Synchronous local snapshot; never call the provider, mark read, or sync history.
 * query_only is an additional fail-closed guard against incidental writes in UI helpers. */
export function executeConversationRead(db:DatabaseSync,runtime:ConversationRuntime|undefined,operation:string,raw:unknown){
  if(!runtime?.authority||!runtime.read)
    throw new ServiceError(503,'AI_CHAT_LOCAL_UNAVAILABLE','Histórico local autorizado indisponível.')
  if(db.isTransaction)throw new Error('Consulta exige snapshot próprio.')
  const wasReadOnly=Number(db.prepare('PRAGMA query_only').get()?.query_only)===1
  db.exec('PRAGMA query_only=ON')
  try{
    db.exec('BEGIN')
    const a=inputObject(raw,operation==='conversas.listar'?['atendimentoId']:['atendimentoId','conversationId','page','cursor'])
    const at=id(a.atendimentoId)
    if(!db.prepare('SELECT 1 FROM atendimentos WHERE id=?').get(at))
      throw new ServiceError(404,'NOT_FOUND','Atendimento não encontrado.')
    const authority=runtime.authority.readOnlyView()
    const items=authority.conversationsForAtendimento(at)
    if(operation==='conversas.listar')return {
      items:items.map(({conversationId,linkedHistory,blocked})=>({conversationId,linkedHistory,blocked})),
      scope:'linked-conversations',source:'local',historyComplete:'unknown',
    }
    if(operation!=='conversas.mensagens')return invalid('Operação de conversa desconhecida.')
    const conversationId=id(a.conversationId)
    const link=items.find(item=>item.conversationId===conversationId)
    if(!link)throw new ServiceError(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
    if(link.blocked)throw new ServiceError(409,'CHAT_CONTEXT_CONFLICT','Identidade ou contexto do canal em revisão.')
    const jid=authority.linkedHistoryJid(at,conversationId)
    if(!jid)throw new ServiceError(404,'CHAT_NOT_LINKED','Conversa não vinculada a este Atendimento.')
    const page=a.page===undefined?1:a.page
    if(typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>1000)return invalid('Página inválida.')
    const cursor=a.cursor
    if(cursor!==undefined&&(typeof cursor!=='string'||!/^[A-Za-z0-9_-]{1,900}$/.test(cursor)))return invalid('Cursor inválido.')
    const store=new ConversationStore(db,authority)
    const result=store.page(jid,page,typeof cursor==='string'?cursor:undefined)
    const health=store.health(jid)
    return {atendimentoId:at,conversationId,scope:'conversation-history',source:result.source,
      // A confirmed link authorizes conversation history, not attribution of every
      // message to the selected commercial opportunity.
      attribution:'conversation-not-exclusive-to-atendimento',historyComplete:result.historyComplete,
      lastProviderSync:health.lastProviderSync,providerUnavailable:health.providerUnavailable,
      page:result.page,reportedTotal:result.reportedTotal,nextPage:result.nextPage,nextCursor:result.nextCursor,
      items:result.items.map(m=>({messageId:m.messageId,timestamp:m.timestamp,fromMe:m.fromMe,kind:m.kind,
        text:m.text===null?null:m.text.slice(0,2000),textTruncated:m.text!==null&&m.text.length>2000,
        hasMedia:m.media!==null,statuses:m.statuses})),
      contentTrust:'untrusted-customer-content',
    }
  }catch(error){
    if(error instanceof EvolutionReadError)throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','Histórico com conflito de identidade. Consulte o operador.')
    throw error
  }finally{
    if(db.isTransaction)db.exec('ROLLBACK')
    if(!wasReadOnly)db.exec('PRAGMA query_only=OFF')
  }
}
