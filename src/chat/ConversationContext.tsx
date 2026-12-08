import {formatPhoneDisplay} from '../phone-mask'
import {useEffect,useState} from 'react'
import {api,type RequestFailure} from '../api'
type AttConversation={conversationId:string;periodConversationId?:string;phone:string|null;linkedHistory?:boolean;aliases?:string[];blocked?:boolean}
type LinkedContext={activeAtendimentoId?:string|null;historyOnly?:boolean;nativePeriod?:boolean;items:{periodConversationId?:string;linkId:string;atendimentoId:string;name:string}[]}
export function ConversationContext({atendimentoId,conversationId,linkedHistory,onSelect,lockAtendimento=false}:{atendimentoId:string;lockAtendimento?:boolean;conversationId:string|null;linkedHistory?:boolean;onSelect:(at:string,conversation:string,linkedHistory?:boolean,automatic?:boolean)=>void}){
 const [data,setData]=useState<LinkedContext|null>(null)
 const [result,setConversations]=useState<{atendimentoId:string;items:AttConversation[]} | null>(null)
 const conversations=result?.atendimentoId===atendimentoId?result.items:[]
 const [error,setError]=useState('')
 const selected=conversations.find(item=>item.periodConversationId===conversationId||item.conversationId===conversationId||
   item.aliases?.includes(conversationId??''))
 const handle=selected?.conversationId??(conversationId?.length===36?conversationId:null)
 useEffect(()=>{
  const c=new AbortController()
  setError('')
  void api<{items:AttConversation[]}>('/api/atendimentos/'+atendimentoId+'/conversations',{signal:c.signal})
    .then(d=>{if(!c.signal.aborted)setConversations({atendimentoId,items:d.items})})
    .catch(e=>{if(!c.signal.aborted&&(e as RequestFailure).status!==404)setError((e as Error).message)})
  return()=>c.abort()
 },[atendimentoId])
 useEffect(()=>{
  const c=new AbortController()
  setData(null)
  if(handle)void api<LinkedContext>('/api/chat/conversations/'+handle+'/atendimentos',{signal:c.signal})
    .then(d=>{if(!c.signal.aborted)setData(d)})
    .catch(e=>{if(!c.signal.aborted&&(e as RequestFailure).status!==404)setError((e as Error).message)})
  return()=>c.abort()
 },[handle])
 useEffect(()=>{
  const eligible=conversations.filter(item=>!item.blocked)
  const only=eligible[0]
  if(!conversationId&&eligible.length===1&&only)onSelect(atendimentoId,only.periodConversationId??only.conversationId,only.linkedHistory,true)
 },[atendimentoId,conversationId,conversations,onSelect])
 async function select(linkId:string,cid:string){try{const value=await api<{activeAtendimentoId:string}>('/api/chat/conversations/'+cid+'/context',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({linkId})});setData(previous=>previous?{...previous,activeAtendimentoId:value.activeAtendimentoId}:previous);onSelect(value.activeAtendimentoId,cid)}catch(e){setError((e as Error).message)}}
 if(!data?.items.length&&!conversations.length&&!error)return null
 return <div className="conversation-context"><span>Histórico contínuo do contato</span>{data?.nativePeriod&&!data.historyOnly&&handle&&data.items.some(link=>link.atendimentoId===atendimentoId)&&(linkedHistory||data.activeAtendimentoId!==atendimentoId)&&<button type="button" onClick={()=>{const link=data.items.find(item=>item.atendimentoId===atendimentoId);if(link)void select(link.linkId,link.periodConversationId??handle)}}>Usar este Atendimento para envio</button>}{!lockAtendimento&&data&&!data.historyOnly&&(data.items.length>1||linkedHistory&&data.items.length>0)&&<label>Atendimento<select aria-label="Contexto do Atendimento" value={linkedHistory?'':data.activeAtendimentoId??''} onChange={e=>{const link=data.items.find(l=>l.atendimentoId===e.target.value);if(link&&handle)void select(link.linkId,link.periodConversationId??handle)}}><option value="" disabled>Escolher Atendimento</option>{data.items.map(l=><option key={l.linkId} value={l.atendimentoId}>{l.name||'Sem nome'} · {l.atendimentoId.slice(0,8)}</option>)}</select></label>}{(conversations.length>1||!conversationId)&&conversations.length>0&&<label>Contato<select aria-label="Contato da conversa" value={selected?.conversationId??''} onChange={e=>{const target=conversations.find(item=>item.conversationId===e.target.value);if(target)onSelect(atendimentoId,target.periodConversationId??target.conversationId,true)}}><option value="" disabled>Selecionar contato</option>{conversations.map(c=><option key={c.conversationId} value={c.conversationId} disabled={c.blocked}>{c.blocked?'Identidade em revisão':formatPhoneDisplay(c.phone)||'Telefone pendente'}</option>)}</select></label>}{(error||conversations.some(item=>item.blocked))&&<span role="alert">{error||'Um dos Chats precisa de revisão de identidade.'}</span>}</div>
}
