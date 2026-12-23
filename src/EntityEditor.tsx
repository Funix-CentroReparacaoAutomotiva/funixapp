import {PhoneWarning} from './PhoneWarning'
import type {RequestFailure} from './api'
import {formatPhoneDisplay} from './phone-mask'
import {useCustomerSuggestions} from './useCustomerSuggestions'
import {ConversationLinksPanel} from './chat/ConversationLinksPanel'
import {useId,useEffect,useRef,useState,type ReactNode} from 'react'
import {api} from './api'
import {whatsappPresence,type CustomerRecord,type EntityRecord,type EntityContact,type EntityContactInput,type EntityRole} from '../shared/customer'
import {EvolutionAtendimentoChat} from './chat/ChatPanel'
import './customer-lines.css'
const unavailable=()=>{}
const labels={available:'WhatsApp disponível',history_only:'Histórico disponível para leitura',unavailable:'Sem WhatsApp',pending:'Verificação pendente',conflict:'Associação precisa de revisão',incomplete:'Informe o número completo com DDD ou com + e DDI'}
function readOnlyConversation(contact:EntityContact){
 return contact.whatsapp.state==='history_only'?contact.whatsapp.conversationId:
   contact.whatsapp.state==='pending'?(contact.whatsapp.conversationId??contact.conversationId):null
}
const contactNumber=(contact:EntityContact)=>formatPhoneDisplay(contact.text)||'Telefone incompleto'
function WhatsAppPresence({contact}:{contact:EntityContact}){
 const present=whatsappPresence(contact.whatsapp)
 const detail=contact.whatsapp.observedPhone?'Telefone observado no WhatsApp: '+formatPhoneDisplay(contact.whatsapp.observedPhone):contact.whatsapp.state==='pending'&&contact.conversationId?'Conversa existente':labels[contact.whatsapp.state]
 return <><small title={detail}>{present===true?'WhatsApp: SIM':present===false?'WhatsApp: NÃO':'WhatsApp: não confirmado'}</small>{present===null&&<small>{detail}</small>}</>
}
type PendingMessage={sequence:number;kind:string;text:string|null;occurred_at:string;content_digest:string}
function PeriodReview({contactId}:{contactId:string}){
 const [items,setItems]=useState<PendingMessage[]|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const path='/api/customer-records/'+contactId+'/review-whatsapp'
 const post=(body:unknown)=>api<{items:PendingMessage[]}>(path,{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
 })
 async function load(){
   setBusy(true);setError('')
   try{setItems((await post({})).items)}catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 async function review(message:PendingMessage){
   const reason=window.prompt('Confirme que esta mensagem pertence ao titular atual e informe a evidência.')
   if(!reason?.trim())return
   setBusy(true);setError('')
   try{
     await post({confirmed:true,sequence:message.sequence,version:message.content_digest,reason:reason.trim(),requestId:crypto.randomUUID()})
     setItems(previous=>previous?.filter(item=>item.sequence!==message.sequence)??null)
   }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <details><summary>Triagem de mensagens</summary>
   <button type="button" disabled={busy} onClick={()=>void load()}>Consultar pendências</button>
   {items?.length===0&&<p>Nenhuma mensagem pendente.</p>}
   {items?.map(message=><div key={message.sequence}>
     <small>{new Date(message.occurred_at).toLocaleString('pt-BR')}</small>
     <p>{message.kind==='text'?message.text:message.text??'Anexo sem legenda'}</p>
     <button type="button" disabled={busy} onClick={()=>void review(message)}>Atribuir ao titular atual</button>
   </div>)}
   {error&&<p role="alert">{error}</p>}
 </details>
}
export function EntityContacts({contacts,onRefresh,primaryContactId,renderNumber}:{contacts:EntityContact[];onRefresh?:()=>void;primaryContactId?:string|null;renderNumber?:(c:EntityContact)=>ReactNode}) {
 const [chat,setChat]=useState<{contact:EntityContact;conversationId:string;linksConversationId?:string;linksEnabled?:boolean;nativePeriod?:boolean;readOnly?:boolean}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [drafts]=useState(()=>new Map<string,string>())
 async function open(c:EntityContact){setBusy(true);setError('');try{
   const history=readOnlyConversation(c)
   if(history){setChat({contact:c,conversationId:history,readOnly:true});return}
   const r=await api<{conversationId:string;linksConversationId?:string;linksEnabled?:boolean;nativePeriod?:boolean;readOnly?:boolean}>('/api/customer-records/'+c.id+'/open-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({canonical:true})});setChat({contact:c,...r})}catch(e){setError((e as Error).message);onRefresh?.()}finally{setBusy(false)}}
 async function reactivate(contact:EntityContact){
   const reason=window.prompt('Confirme que o número '+contact.text+' pertence ao novo titular. Informe o motivo da reativação.')
   if(!reason?.trim())return
   setBusy(true);setError('')
   try{
     const result=await api<{conversationId:string}>('/api/customer-records/'+contact.id+'/reactivate-whatsapp',{
       method:'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({confirmed:true,revision:contact.revision,reason:reason.trim()}),
     })
     const verified={...contact,whatsapp:{state:'available' as const,checkedAt:null,conversationId:result.conversationId}}
     const opened=await api<{conversationId:string;linksEnabled?:boolean;nativePeriod?:boolean}>('/api/customer-records/'+contact.id+'/open-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({canonical:true})})
      setChat({contact:verified,...opened})
     onRefresh?.()
   }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <div className="entity-contacts">{contacts.map(c=><div className="entity-contact" key={c.id}><div>{renderNumber?renderNumber(c):<strong>{c.id===primaryContactId?'Telefone principal':contactNumber(c)}</strong>}<WhatsAppPresence contact={c}/></div>{(c.whatsapp.state==='available'||readOnlyConversation(c))?<button type="button" disabled={busy} onClick={()=>void open(c)} aria-label={'Abrir WhatsApp '+contactNumber(c)}>Abrir conversa</button>:c.whatsapp.state==='pending'||c.whatsapp.state==='unavailable'?<button type="button" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{await api('/api/customer-records/'+c.id+'/verify-whatsapp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});onRefresh?.()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Verificar WhatsApp</button>:c.whatsapp.transferReview?<button type="button" disabled={busy} onClick={()=>void reactivate(c)}>Reativar WhatsApp</button>:null}{c.whatsapp.state==='pending'&&c.whatsapp.historyIsolated&&
   <button type="button" disabled={busy} onClick={async()=>{
     if(c.whatsapp.transferReview){await reactivate(c);return}
     setBusy(true);setError('')
     try{await api('/api/customer-records/'+c.id+'/verify-whatsapp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});onRefresh?.()}
     catch(e){setError((e as Error).message)}finally{setBusy(false)}
   }}>{c.whatsapp.transferReview?'Revalidar titularidade':'Verificar WhatsApp'}</button>}{c.whatsapp.reviewAvailable&&<PeriodReview contactId={c.id}/>}</div>)}
 {error&&<p role="alert">{error}</p>}{chat&&<ContactChatDialog chat={chat} contacts={contacts.filter(c=>c.whatsapp.state==='available'||readOnlyConversation(c)||c.id===chat.contact.id)} onSwitch={open} onClose={()=>setChat(null)} drafts={drafts}/>}
 </div>
}
export function ContactChatDialog({chat,contacts,onSwitch,onClose,drafts}:{chat:{contact:EntityContact;conversationId:string;linksConversationId?:string;linksEnabled?:boolean;nativePeriod?:boolean;readOnly?:boolean};contacts:EntityContact[];onSwitch:(c:EntityContact)=>void;onClose:()=>void;drafts:Map<string,string>}){
 const ref=useRef<HTMLDialogElement>(null),[sending,setSending]=useState(false),[showLinks,setShowLinks]=useState(false)
 useEffect(()=>{ref.current?.showModal()},[])
 function close(){if(sending)return;if(!drafts.get(chat.contact.id)?.trim()||window.confirm('Fechar o Chat? O rascunho será mantido enquanto este cadastro estiver aberto.'))onClose()}
 return <dialog ref={ref} className="contact-chat-dialog" aria-label="WhatsApp do Contato" onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>e.stopPropagation()}><header><label>Número da conversa<select aria-label="Número da conversa" disabled={sending} value={chat.contact.id} onChange={e=>{const c=contacts.find(c=>c.id===e.target.value);if(c)onSwitch(c)}}>{contacts.map(c=><option key={c.id} value={c.id}>{readOnlyConversation(c)?formatPhoneDisplay(c.whatsapp.observedPhone)||contactNumber(c):contactNumber(c)}</option>)}</select></label><button type="button" aria-label="Fechar Chat do Contato" disabled={sending} onClick={close}>×</button></header>{chat.linksEnabled&&<details onToggle={event=>setShowLinks(event.currentTarget.open)}><summary>Atendimentos desta conversa</summary>{showLinks&&<ConversationLinksPanel key={chat.conversationId} conversationId={chat.linksConversationId??chat.conversationId} nativeContactId={chat.nativePeriod?chat.contact.id:undefined} onUnauthorized={unavailable}/>}</details>}<EvolutionAtendimentoChat key={chat.contact.id+chat.conversationId} atendimentoId="" contactId={chat.readOnly&&!chat.contact.whatsapp.historyIsolated?undefined:chat.contact.id} readOnly={chat.readOnly} contactLinksEnabled={chat.linksEnabled} conversationId={chat.conversationId} onUnauthorized={unavailable} drafts={drafts} onSendBusy={setSending}>{null}</EvolutionAtendimentoChat></dialog>
}
/** One person/organization editor shared by Conversas and Atendimento. Saving is explicit. */
export function EntityEditor({record,onSaved,onClose,onLoaded}:{record:CustomerRecord;onSaved:(r:EntityRecord,addedContactIds:string[])=>void;onClose:()=>void;onLoaded?:(r:EntityRecord)=>void}) {
 const [entity,setEntity]=useState<EntityRecord>({...record,contacts:[]}),[numbers,setNumbers]=useState<EntityContactInput[]>([]),[busy,setBusy]=useState(!!record.id),[failure,setFailure]=useState(''),[loaded,setLoaded]=useState(!record.id),[retired,setRetired]=useState<Array<{id:string;revision:number}>>([])
 useEffect(()=>{if(!record.id)return;const c=new AbortController();void api<EntityRecord>('/api/customer-records/'+record.id,{signal:c.signal}).then(r=>{if(!c.signal.aborted){setEntity(r);setNumbers(r.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})));setLoaded(true);onLoaded?.(r)}}).catch(e=>{if(!c.signal.aborted)setFailure((e as Error).message)}).finally(()=>{if(!c.signal.aborted)setBusy(false)});return()=>c.abort()},[record.id])
 const registration=entity.registration??{personType:null,taxId:null,roles:[]}
 const updateRegistration=(changes:Partial<NonNullable<EntityRecord['registration']>>)=>
   setEntity(previous=>({...previous,registration:{...registration,...changes}}))
 const [preferred,setPreferred]=useState('')
 const [archived,setArchived]=useState<string[]>()
 const [segmentName,setSegmentName]=useState('')
 async function manage(name:string,active:boolean){
   setBusy(true)
   try{
     const result=await api<{segments:string[];archived:string[]}>('/api/entity-segments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,active})})
     setSegments(result.segments);setArchived(result.archived);setSegmentName('')
   }catch(e){setFailure((e as Error).message)}finally{setBusy(false)}
 }
 const segmentList=useId()
 const [segments,setSegments]=useState<string[]>([])
 const [roleOptions,setRoleOptions]=useState<EntityRole[]>([])
 useEffect(()=>{
   const controller=new AbortController()
   void api<{items:EntityRole[];segments?:string[];archived?:string[]}>('/api/entity-roles',{signal:controller.signal}).then(result=>{
     if(!controller.signal.aborted){setRoleOptions(result.items);setSegments(result.segments??[]);setArchived(result.archived)}
   }).catch(error=>{if(!controller.signal.aborted)setFailure((error as Error).message)})
   return ()=>controller.abort()
 },[])
 async function refresh(){
   if(!entity.id)return
   const refreshed=await api<EntityRecord>('/api/customer-records/'+entity.id)
   setEntity(previous=>({...previous,contacts:previous.contacts.map(contact=>{
     const current=refreshed.contacts.find(item=>item.id===contact.id)
     return current&&current.text===contact.text?current:contact
   })}))
   setNumbers(previous=>previous.map(number=>{
     const current=refreshed.contacts.find(item=>item.id===number.id)
     return current&&current.text===number.text?{...number,revision:current.revision}:number
   }))
 }

 const [warning,setWarning]=useState(false)
 const [confirmed,setConfirmed]=useState<string[]>([])
 async function savePhones(accepted=confirmed){
   setBusy(true);setFailure('')
   try{
     const saved=await api<EntityRecord>('/api/customer-records'+(entity.id?'/'+entity.id:''),{
       method:entity.id?'PATCH':'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({kind:'entity',text:entity.text,revision:entity.revision,registration,contacts:numbers,...(preferred?{preferredContactId:preferred}:{}),
         ...(accepted.length?{confirmedPhones:accepted}:{}),...(retired.length?{retireContacts:retired}:{})}),
     })
     setEntity(saved);setPreferred('');setRetired([]);setConfirmed([])
     setNumbers(saved.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})))
     onSaved(saved,saved.contacts.filter(c=>!entity.contacts.some(old=>old.id===c.id)).map(c=>c.id))
   }catch(cause){
     const error=cause as RequestFailure
     if(error.code==='ATYPICAL_CONTACT_PHONE')setWarning(true)
     else setFailure(error.message)
   }finally{setBusy(false)}
 }

 return <div className="entity-editor" onKeyDown={e=>{if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}}><h3>Pessoa ou organização</h3><label>Nome<input aria-label="Nome da Entidade" value={entity.text} maxLength={250} disabled={busy||!loaded} onChange={e=>setEntity({...entity,text:e.target.value})}/></label><fieldset disabled={busy||!loaded}>
   <legend>Dados cadastrais</legend>
   <label>Tipo de pessoa<select value={registration.personType??''} onChange={event=>{
     const value=event.target.value
     updateRegistration({personType:value==='PF'||value==='PJ'?value:null,taxId:null})
   }}><option value="">Não informado</option><option value="PF">Pessoa física</option><option value="PJ">Pessoa jurídica</option></select></label>
   {registration.personType&&<label>{registration.personType==='PF'?'CPF':'CNPJ'}<input inputMode={registration.personType==='PF'?'numeric':'text'} maxLength={24}
     value={registration.taxId??''} onChange={event=>updateRegistration({taxId:event.target.value||null})}/></label>}
   <label>Segmento de atuação<input list={segmentList} maxLength={100} value={registration.segment??''}
     placeholder="Selecione ou informe um segmento" onChange={event=>updateRegistration({segment:event.target.value||null})}/></label>
   {archived&&<details>
     <summary>Gerenciar segmentos globais</summary>
     <p>Alterações imediatas nas sugestões. Arquivar mantém os cadastros existentes.</p>
     <input aria-label="Novo segmento" maxLength={100} value={segmentName} onChange={e=>setSegmentName(e.target.value)}/>
     <button type="button" disabled={busy||!segmentName.trim()} onClick={()=>void manage(segmentName,true)}>Criar ou reativar</button>
     {segments.map(name=><div key={name}>{name} <button type="button" disabled={busy} onClick={()=>void manage(name,false)}>Arquivar</button></div>)}
     {archived.map(name=><div key={name}>{name} <button type="button" disabled={busy} onClick={()=>void manage(name,true)}>Reativar</button></div>)}
   </details>}
   <datalist id={segmentList}>{segments.map(segment=><option key={segment} value={segment}/>)}</datalist>
   <strong>Relacionamentos institucionais</strong>
   {roleOptions.map(({code:role,label})=><label className="entity-relationship" key={role}><input type="checkbox" checked={registration.roles.includes(role)}
     onChange={event=>updateRegistration({roles:event.target.checked?[...registration.roles,role]:registration.roles.filter(value=>value!==role)})}/>{role==='funcionario'&&label==='Funcionário'?'Colaborador':label}</label>)}
 </fieldset>
 {entity.preferredContactId!==undefined&&entity.contacts.length>0&&<label>Contato principal da entidade
   <select value={preferred||entity.preferredContactId||''} disabled={busy} onChange={e=>setPreferred(e.target.value)}>
     <option disabled value="">Escolher telefone cadastrado</option>
     {entity.contacts.filter(c=>numbers.some(n=>n.id===c.id)).map(c=><option key={c.id} value={c.id}>{contactNumber(c)}</option>)}
   </select>
   Vale para todos os Atendimentos vinculados. Salve novos números antes de escolhê-los.
 </label>}
 <div aria-label="Números da Entidade">
 <EntityContacts contacts={entity.contacts.filter(c=>numbers.some(n=>n.id===c.id))}
   onRefresh={()=>void refresh().catch(e=>setFailure((e as Error).message))}
   renderNumber={contact=>{
     const index=numbers.findIndex(n=>n.id===contact.id)
     const number=numbers[index]!
     return <EntityPhoneField key={contact.id} number={number} index={index} disabled={busy}
       onRemove={()=>{
         if(!window.confirm('Retirar este telefone do cadastro ao salvar?'))return
         if(preferred===contact.id)setPreferred('')
         setRetired(previous=>[...previous,{id:contact.id,revision:number.revision!}])
         setNumbers(previous=>previous.filter(n=>n.id!==contact.id))
       }} onChange={next=>setNumbers(previous=>previous.map((n,i)=>i===index?next:n))}/>
   }}/>
 {numbers.map((number,index)=>entity.contacts.some(c=>c.id===number.id)?null:
   <EntityPhoneField key={number.id??'new-'+index} number={number} index={index} disabled={busy}
     onChange={next=>setNumbers(previous=>previous.map((n,i)=>i===index?next:n))}
     onRemove={()=>setNumbers(previous=>previous.filter((_,i)=>i!==index))}
     onSelect={contact=>{
       if(numbers.some(n=>n.id===contact.id)){setFailure('Este telefone já está na ficha.');return}
       if(contact.entityId&&!window.confirm('Transferir '+contact.text+' de '+(contact.ownerName??'seu titular atual')+' para '+entity.text+' ao salvar?'))return
       setFailure('')
       setNumbers(previous=>previous.map((n,i)=>i===index?{id:contact.id,text:contact.text,revision:contact.revision,
         ...(contact.entityId?{transferFrom:contact.entityId}:{})}:n))
     }}/>)}
 </div>
 <button type="button" disabled={busy||!loaded||numbers.length>=50} onClick={()=>setNumbers([...numbers,{text:''}])}>Adicionar telefone</button>
 {failure&&<p role="alert">{failure}</p>}<div className="entity-actions"><button type="button" disabled={busy} onClick={onClose}>Fechar cadastro</button><button type="button" disabled={busy||!loaded||(!entity.text.trim()&&!numbers.some(n=>n.text.trim()))} onClick={()=>void savePhones()}>{busy?'Salvando e verificando…':'Salvar pessoa e telefones'}</button></div>
 {warning&&<PhoneWarning onRevise={()=>setWarning(false)} onAccept={()=>{
   const accepted=numbers.filter(n=>n.text.trim()&&!entity.contacts.some(c=>c.id===n.id&&c.text===n.text)).map(n=>n.text.trim())
   setConfirmed(accepted);setWarning(false);void savePhones(accepted)
 }}/>}

 </div>
}
function EntityPhoneField({number,index,disabled,readOnly,onChange,onRemove,onSelect}:{
 number:EntityContactInput;index:number;disabled:boolean;readOnly?:boolean;
 onChange:(value:EntityContactInput)=>void;onRemove?:()=>void;onSelect?:(c:CustomerRecord & {ownerName?:string})=>void
}){
 const [focused,setFocused]=useState(false)
 const items=useCustomerSuggestions('contact',number.text,focused&&!disabled&&!number.id&&!!onSelect)
 return <div className="entity-phone-field" onFocus={()=>setFocused(true)} onBlur={event=>{
   if(!event.currentTarget.contains(event.relatedTarget))setFocused(false)
 }}>
   <div className="entity-number">
     <label>Telefone {index+1}
       <input aria-label={'Telefone da Entidade '+(index+1)} inputMode="tel" placeholder="+55…" value={focused&&!readOnly?number.text:formatPhoneDisplay(number.text)}
         disabled={disabled} readOnly={readOnly||!!onSelect&&!!number.id} onChange={e=>onChange({...number,text:e.target.value})}/>
     </label>
     {onRemove&&<button type="button" disabled={disabled} aria-label={'Remover telefone '+(index+1)} onClick={onRemove}>×</button>}
   </div>
   {number.transferFrom&&<small>Transferência pendente até salvar.</small>}
   {items.length>0&&<div className="smart-suggestions">{items.map(c=>
     <button key={c.id} type="button" onClick={()=>onSelect?.(c)}>
       {formatPhoneDisplay(c.text)}{c.ownerName?' · '+c.ownerName:''}{c.entityId?' · Transferir':''}
     </button>)}</div>}
 </div>
}
export function EntityDirectory(){
 const [open,setOpen]=useState(false),[editing,setEditing]=useState<CustomerRecord|null>(null),[q,setQ]=useState(''),[items,setItems]=useState<CustomerRecord[]>([]),[failure,setFailure]=useState('')
 const dialog=useRef<HTMLDialogElement>(null)
 useEffect(()=>{if(open)dialog.current?.showModal()},[open])
 useEffect(()=>{if(!open)return;const c=new AbortController(),timer=setTimeout(()=>{void api<{items:CustomerRecord[]}>('/api/customer-records?kind=entity&q='+encodeURIComponent(q),{signal:c.signal}).then(r=>{if(!c.signal.aborted)setItems(r.items)}).catch(e=>{if(!c.signal.aborted)setFailure((e as Error).message)})},250);return()=>{c.abort();clearTimeout(timer)}},[open,q,editing])
 return <><button type="button" className="fh-filter" onClick={()=>setOpen(true)}>Pessoas e telefones</button>{open&&<dialog className="customer-record-dialog" ref={dialog} aria-label="Pessoas e telefones" onCancel={e=>{e.preventDefault();if(!editing||window.confirm('Fechar o cadastro? Alterações não salvas serão descartadas.'))setOpen(false)}}>{editing?<EntityEditor key={editing.id} record={editing} onSaved={setEditing} onClose={()=>setEditing(null)}/>:<><header><h3>Pessoas e organizações</h3><button type="button" aria-label="Fechar pessoas e telefones" onClick={()=>setOpen(false)}>×</button></header><input aria-label="Buscar Entidades" value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar nome ou telefone"/><button type="button" onClick={()=>setEditing({id:'',kind:'entity',text:'',revision:0})}>Nova pessoa ou organização</button>{items.map(e=><button type="button" className="entity-directory-item" key={e.id} onClick={()=>setEditing(e)}>{e.text||formatPhoneDisplay(e.displayPhone??'')||'Sem identificação'}</button>)}{failure&&<p role="alert">{failure}</p>}</>}</dialog>}</>
}
