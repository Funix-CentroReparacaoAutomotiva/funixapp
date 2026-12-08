import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository} from '../../atendimentos.ts'
import {LocalConversationAssociations} from '../../chat/local-associations.ts'
import {V20AssociationRepository} from '../../chat/v20-associations.ts'

/** Create a synthetic ficha and select it through the local conversation repository. */
export function localChatLink(db:DatabaseSync,authority:LocalConversationAssociations,jid:string,name='Sintético',atendimentoId?:string) {
  const at=atendimentoId??new AtendimentoRepository(db).create({name}).id
  const conversationId=authority.rememberProviderConversation(jid)
  const scope=authority.associationScope(conversationId)
  const links=new V20AssociationRepository(db)
  const current=links.listActive(conversationId,scope)
  const existing=current.items.find(item=>item.atendimentoId===at)
  const link=existing??links.link({atendimentoId:at,conversationId,expectedRevision:current.revision,
    requestId:randomUUID(),reason:'Vínculo sintético de teste'},scope)
  if (authority.resolveIdentityActive(jid)!==at || !existing) links.selectAtendimento(conversationId,link.linkId,scope)
  return at
}
