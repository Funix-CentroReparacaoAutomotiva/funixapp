import {PhoneWarning} from './PhoneWarning'
import type {RequestFailure} from './api'
import {formatPhoneDisplay,formatPhoneDraft} from './phone-mask'
import {useCustomerSuggestions} from './useCustomerSuggestions'
import {ConversationLinksPanel} from './chat/ConversationLinksPanel'
import {useId,useEffect,useRef,useState,type ReactNode} from 'react'
import {api} from './api'
import {whatsappPresence,type CustomerRecord,type EntityRecord,type EntityContact,type EntityContactInput,type EntityRole} from '../shared/customer'
import {EvolutionAtendimentoChat} from './chat/ChatPanel'
import './customer-lines.css'
import './directory.css'
import {VehicleFields} from './VehicleFields'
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
export function EntityEditor({record,onSaved,onClose,onLoaded,onInspect,contextual=false,priorityEntities=[]}:{contextual?:boolean;priorityEntities?:CustomerRecord[];record:CustomerRecord;onInspect?:(id:string)=>void;onSaved:(r:EntityRecord,addedContactIds:string[])=>void;onClose:()=>void;onLoaded?:(r:EntityRecord)=>void}) {
 const [entity,setEntity]=useState<EntityRecord>({...record,contacts:[]}),[numbers,setNumbers]=useState<EntityContactInput[]>([{text:''}]),[busy,setBusy]=useState(!!record.id),[failure,setFailure]=useState(''),[loaded,setLoaded]=useState(!record.id),[retired,setRetired]=useState<Array<{id:string;revision:number}>>([])
 useEffect(()=>{if(!record.id)return;const c=new AbortController();void api<EntityRecord>('/api/customer-records/'+record.id,{signal:c.signal}).then(r=>{if(!c.signal.aborted){setEntity(r);setNumbers(r.contacts.length?r.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})):[{text:''}]);setLoaded(true);onLoaded?.(r)}}).catch(e=>{if(!c.signal.aborted)setFailure((e as Error).message)}).finally(()=>{if(!c.signal.aborted)setBusy(false)});return()=>c.abort()},[record.id,onLoaded])
 const registration=entity.registration??{personType:null,taxId:null,roles:contextual&&!record.id?['cliente']:[]}
 const updateRegistration=(changes:Partial<NonNullable<EntityRecord['registration']>>)=>
   setEntity(previous=>({...previous,registration:{...registration,...changes}}))
 const [preferred,setPreferred]=useState('')
 const [preferredIndex,setPreferredIndex]=useState<number|null>(null)
 const [segmentQuery,setSegmentQuery]=useState('')
 const [segmentOpen,setSegmentOpen]=useState(false)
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
       body:JSON.stringify({kind:'entity',text:entity.text,revision:entity.revision,registration,contacts:numbers.filter(n=>n.id||n.text.trim()),...(contextual&&numbers[activeIndex]?.text.trim()&&(preferredIndex!==null||!entity.preferredContactId)?{preferredPhone:numbers[activeIndex]!.text}:preferred?{preferredContactId:preferred}:{}),
         ...(accepted.length?{confirmedPhones:accepted}:{}),...(retired.length?{retireContacts:retired}:{})}),
     })
     setEntity(saved);setPreferred('');setPreferredIndex(null);setRetired([]);setConfirmed([])
     setNumbers(saved.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})))
     onSaved(saved,saved.contacts.filter(c=>!entity.contacts.some(old=>old.id===c.id)).map(c=>c.id))
   }catch(cause){
     const error=cause as RequestFailure
     if(error.code==='ATYPICAL_CONTACT_PHONE')setWarning(true)
     else setFailure(error.message)
   }finally{setBusy(false)}
 }

 const [nameFocused,setNameFocused]=useState(false)
 const similar=useCustomerSuggestions('entity',entity.text,!entity.id&&!busy)
 const priorityMatches=priorityEntities.filter(p=>p.text.toLocaleLowerCase('pt-BR').includes(entity.text.toLocaleLowerCase('pt-BR')))
 const contextualMatches=[...new Map([...priorityMatches,...similar].map(p=>[p.id,p])).values()].slice(0,8)
 async function loadExisting(id:string){setBusy(true);setFailure('');try{const found=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id));const reg=found.registration??{personType:null,taxId:null,roles:[]};setEntity({...found,registration:{...reg,roles:[...new Set([...reg.roles,'cliente'])]}});setNumbers(found.contacts.length?found.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})):[{text:''}]);setNameFocused(false);setPreferredIndex(null);setRetired([]);setConfirmed([])}catch(e){setFailure((e as Error).message)}finally{setBusy(false)}}
 const activeIndex=preferredIndex??Math.max(0,numbers.findIndex(n=>n.id===entity.preferredContactId))
 const selectedRoles=roleOptions.filter(r=>registration.roles.includes(r.code)).map(r=>r.label).join(', ')||'Não informado'
 const removeNumber=(index:number)=>{const number=numbers[index]!;const old=entity.contacts.find(c=>c.id===number.id);if(old){if(!window.confirm('Retirar este telefone do cadastro ao salvar?'))return;setRetired(previous=>[...previous,{id:old.id,revision:number.revision!}])}setNumbers(previous=>previous.length===1?[{text:''}]:previous.filter((_,i)=>i!==index));setPreferredIndex(activeIndex===index?0:activeIndex>index?activeIndex-1:activeIndex)}
 return <div className={"entity-editor"+(contextual?" contextual-entity-editor":"")} onKeyDown={e=>{if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}}><div className="entity-name-field" onFocus={()=>setNameFocused(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setNameFocused(false)}}><label>Nome<input aria-label="Nome da Entidade" value={entity.text} maxLength={250} disabled={busy||!loaded} onChange={e=>setEntity({...entity,text:e.target.value})}/></label>{contextual&&nameFocused&&!entity.id&&!busy&&contextualMatches.length>0&&<div className="entity-autocomplete" aria-label="Cadastros existentes">{contextualMatches.map(item=><button key={item.id} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>void loadExisting(item.id)}><strong>{item.text||formatPhoneDisplay(item.displayPhone??'')||'Sem identificação'}</strong>{item.displayPhone&&<small>{formatPhoneDisplay(item.displayPhone)}</small>}{priorityEntities.some(p=>p.id===item.id)&&<small>Cliente do atendimento</small>}</button>)}</div>}</div>
 {!contextual&&similar.length>0&&<details className="directory-matches" open>
   <summary>Confira possíveis cadastros existentes antes de criar</summary>
   {similar.slice(0,5).map(item=><p key={item.id}>
     {[item.text,formatPhoneDisplay(item.displayPhone??'')].filter(Boolean).join(' · ')}
     {(contextual||onInspect)&&<button type="button" onClick={()=>contextual?void loadExisting(item.id):onInspect?.(item.id)}>{contextual?'Utilizar cadastro existente':'Abrir cadastro'}</button>}
   </p>)}
 </details>}
 {!contextual&&entity.preferredContactId!==undefined&&entity.contacts.length>0&&<label>Contato principal da entidade
   <select value={preferred||entity.preferredContactId||''} disabled={busy} onChange={e=>setPreferred(e.target.value)}>
     <option disabled value="">Escolher telefone cadastrado</option>
     {entity.contacts.filter(c=>numbers.some(n=>n.id===c.id)).map(c=><option key={c.id} value={c.id}>{contactNumber(c)}</option>)}
   </select>
   Vale para todos os Atendimentos vinculados. Salve novos números antes de escolhê-los.
 </label>}
 {contextual?<div className="contextual-phones"><strong>Telefones</strong>{numbers.map((number,index)=>{const old=entity.contacts.find(c=>c.id===number.id);const confirmed=old?.whatsapp.state==='available'&&formatPhoneDisplay(old.text)===formatPhoneDisplay(number.text);return <div className="contextual-phone-row" key={number.id??'new-'+index}>{numbers.length>1&&<button type="button" className="contact-bookmark" aria-label="Contato principal" aria-pressed={activeIndex===index} disabled={busy} onClick={()=>setPreferredIndex(index)}><BookmarkIcon/></button>}<EntityPhoneField contextual number={number} index={index} disabled={busy||!loaded} onRemove={numbers.length>1||number.text.trim()?()=>removeNumber(index):undefined} onChange={next=>setNumbers(previous=>previous.map((n,i)=>i===index?next:n))} presence={confirmed} onOwner={id=>{if(!entity.id)void loadExisting(id);else setFailure('Este telefone pertence a outra entidade.')}} onSelect={old?undefined:contact=>{if(numbers.some(n=>n.id===contact.id)){setFailure('Este telefone já está na ficha.');return}if(contact.entityId){if(!entity.id)void loadExisting(contact.entityId);else setFailure('Este telefone pertence a outra entidade.');return;}setNumbers(previous=>previous.map((n,i)=>i===index?{id:contact.id,text:contact.text,revision:contact.revision,...(contact.entityId?{transferFrom:contact.entityId}:{})}:n))}}/></div>})}</div>:<div aria-label="Números da Entidade">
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
 </div>}
 <button type="button" className={contextual?"contextual-add-phone":undefined} disabled={busy||!loaded||numbers.length>=50} onClick={()=>setNumbers([...numbers,{text:''}])}>{contextual?"+ Adicionar telefone":"Adicionar telefone"}</button>
 {contextual?<div className="contextual-fields"><details><summary>Tipo de pessoa <span>{registration.personType==='PF'?'Pessoa física':registration.personType==='PJ'?'Pessoa jurídica':'Não informado'}</span></summary><div className="contextual-options">{([[null,'Não informado'],['PF','Pessoa física'],['PJ','Pessoa jurídica']] as const).map(([value,label])=><label key={label}><input type="radio" name={segmentList+"-nature"} checked={registration.personType===value} disabled={busy} onChange={()=>updateRegistration({personType:value,taxId:null})}/>{label}</label>)}{registration.personType&&<label>{registration.personType==='PF'?'CPF':'CNPJ'}<input value={registration.taxId??''} maxLength={24} disabled={busy} onChange={e=>updateRegistration({taxId:e.target.value||null})}/></label>}</div></details><details><summary>Segmento de atuação <span>{registration.segment||'Não informado'}</span></summary><div className="contextual-options"><input aria-label="Pesquisar segmento" placeholder="Pesquisar ou adicionar" maxLength={100} value={segmentQuery} disabled={busy} onFocus={()=>setSegmentOpen(true)} onChange={e=>{setSegmentQuery(e.target.value);setSegmentOpen(true)}}/>{(segmentOpen?segments.filter(n=>n.toLocaleLowerCase('pt-BR').includes(segmentQuery.toLocaleLowerCase('pt-BR'))):segments).map(n=><button type="button" key={n} disabled={busy} onClick={()=>{updateRegistration({segment:n});setSegmentQuery('');setSegmentOpen(false)}}>{n}{registration.segment===n?' ✓':''}</button>)}{segmentQuery.trim()&&!segments.some(n=>n.trim().toLocaleLowerCase('pt-BR')===segmentQuery.trim().toLocaleLowerCase('pt-BR'))&&<button type="button" disabled={busy} onClick={()=>{updateRegistration({segment:segmentQuery.trim()});setSegmentQuery('');setSegmentOpen(false)}}>+ Adicionar {segmentQuery.trim()}</button>}{registration.segment&&<button type="button" disabled={busy} onClick={()=>updateRegistration({segment:null})}>Limpar seleção</button>}</div></details><details><summary>Relacionamentos institucionais <span>{selectedRoles}</span></summary><div className="contextual-options">{roleOptions.filter(r=>r.code!=='socio').map(({code,label})=><label key={code}><input type="checkbox" checked={registration.roles.includes(code)} disabled={busy} onChange={e=>updateRegistration({roles:e.target.checked?[...registration.roles,code]:registration.roles.filter(r=>r!==code)})}/>{label}</label>)}</div></details></div>:<fieldset className="directory-optional" disabled={busy||!loaded}>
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
   <strong>Relacionamentos institucionais</strong><div className="directory-roles">
   {roleOptions.map(({code:role,label})=><label className="entity-relationship" key={role}><input type="checkbox" checked={registration.roles.includes(role)}
     onChange={event=>updateRegistration({roles:event.target.checked?[...registration.roles,role]:registration.roles.filter(value=>value!==role)})}/>{role==='funcionario'&&label==='Funcionário'?'Colaborador':label}</label>)}
 </div></fieldset>}
 {failure&&<p role="alert">{failure}</p>}<div className="entity-actions"><button type="button" disabled={busy} onClick={onClose}>Cancelar</button><button type="button" disabled={busy||!loaded} onClick={()=>{if(!entity.text.trim()&&!numbers.some(n=>n.text.trim())){setFailure('Informe um nome ou telefone.');return}void savePhones()}}>{busy?'Salvando…':contextual&&!record.id?'Vincular':'Salvar'}</button></div>
 {warning&&<PhoneWarning onRevise={()=>setWarning(false)} onAccept={()=>{
   const accepted=numbers.filter(n=>n.text.trim()&&!entity.contacts.some(c=>c.id===n.id&&c.text===n.text)).map(n=>n.text.trim())
   setConfirmed(accepted);setWarning(false);void savePhones(accepted)
 }}/>}

 </div>
}
export function BookmarkIcon(){return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z"/></svg>}
export function ContactWhatsAppIcon({confirmed}:{confirmed:boolean}){return <svg className={"contact-wa "+(confirmed?"confirmed":"")} width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-label={confirmed?"WhatsApp confirmado":"WhatsApp não confirmado"} role="img"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.372-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479s1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12.05 21.785h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.002-5.45 4.436-9.884 9.888-9.884 2.64.001 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884M20.463 3.488A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413"/></svg>}
function EntityPhoneField({number,index,disabled,readOnly,onChange,onRemove,onSelect,contextual=false,presence=false,onOwner}:{
 contextual?:boolean;presence?:boolean;onOwner?:(id:string)=>void;
 number:EntityContactInput;index:number;disabled:boolean;readOnly?:boolean;
 onChange:(value:EntityContactInput)=>void;onRemove?:()=>void;onSelect?:(c:CustomerRecord & {ownerName?:string})=>void
}){
 const [focused,setFocused]=useState(false)
 const items=useCustomerSuggestions('contact',number.text,focused&&!disabled&&!number.id&&!!onSelect)
 return <div className="entity-phone-field" onFocus={()=>setFocused(true)} onBlur={event=>{
   if(!event.currentTarget.contains(event.relatedTarget))setFocused(false)
 }}>
   <div className="entity-number">
     <label>{!contextual&&`Telefone ${index+1}`}
       <input aria-label={'Telefone da Entidade '+(index+1)} inputMode="tel" placeholder={contextual?"(00) 00000-0000":"+55…"} value={contextual?(focused?formatPhoneDraft(formatPhoneDisplay(number.text)||number.text):formatPhoneDisplay(number.text)):focused&&!readOnly?number.text:formatPhoneDisplay(number.text)}
         disabled={disabled} readOnly={readOnly||!!onSelect&&!!number.id} onChange={e=>onChange({...number,text:contextual?formatPhoneDraft(e.target.value):e.target.value})}/>
     </label>
     {contextual&&<ContactWhatsAppIcon confirmed={presence}/>}
     {onRemove&&<button type="button" disabled={disabled} aria-label={'Remover telefone '+(index+1)} onClick={onRemove}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg></button>}
   </div>
   {number.transferFrom&&<small>Transferência pendente até salvar.</small>}
   {items.length>0&&<div className={contextual?"entity-autocomplete":"smart-suggestions"}>{items.map(c=>
     <button key={c.id} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>contextual&&c.entityId&&onOwner?onOwner(c.entityId):onSelect?.(c)}>
       {formatPhoneDisplay(c.text)}{c.ownerName?' · '+c.ownerName:''}{c.entityId?(contextual?' · Já cadastrado':' · Transferir'):''}
     </button>)}</div>}
 </div>
}

type DirectoryKind='entity'|'vehicle'
type DirectoryRecord=CustomerRecord & Partial<Pick<EntityRecord,'contacts'|'registration'|'preferredContactId'>>

function VehicleEditor({record,onSaved,onClose,onInspect}:{record:CustomerRecord;onInspect:(id:string)=>void;onSaved:(record:CustomerRecord)=>void;onClose:()=>void}){
 const [draft,setDraft]=useState(record)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 const matches=useCustomerSuggestions('vehicle',draft.plate??'',!busy)
 const duplicate=matches.find(r=>r.id!==record.id&&r.plate===draft.plate)
 async function save(){
   const {plate,text,brand,model,fabricationYear,modelYear,revision}=draft
   if(!plate||!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(plate)){setError('Informe a placa completa.');return}
   if(fabricationYear&&!/^(19|20)\d{2}$/.test(fabricationYear)){setError('Complete o ano de fabricação.');return}
   setBusy(true);setError('')
   try{
     onSaved(await api<CustomerRecord>('/api/customer-records'+(record.id?'/'+record.id:''),{
       method:record.id?'PATCH':'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({kind:'vehicle',plate,text,brand,model,fabricationYear,modelYear,revision})
     }))
   }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <div className="entity-editor">
   <h3>{record.id?'Editar veículo':'Novo veículo'}</h3>
   <p>{record.id?'A correção vale para todos os Atendimentos vinculados.':'Apenas a placa é obrigatória. Sem placa, descreva o veículo ou componente no Atendimento.'}</p>
   <VehicleFields row={draft} disabled={busy} onChange={next=>{setError('');setDraft({...draft,...next,id:record.id})}}/>
   {duplicate&&<p role="alert">Placa já cadastrada. <button type="button" disabled={busy} onClick={()=>onInspect(duplicate.id)}>Abrir {duplicate.plate}</button></p>}
   {error&&<p role="alert">{error}</p>}
   <div className="entity-actions">
     <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
     <button type="button" disabled={busy||!!duplicate} onClick={()=>void save()}>{busy?'Salvando…':'Salvar veículo'}</button>
   </div>
 </div>
}

function DirectoryDetails({record,onEdit,onBack,reload}:{record:DirectoryRecord;onEdit:()=>void;onBack:()=>void;reload:()=>void}){
 const {registration,contacts,preferredContactId}=record
 const [roles,setRoles]=useState<EntityRole[]>([])
 const [error,setError]=useState('')
 const hasRoles=!!registration?.roles.length
 useEffect(()=>{
   if(!hasRoles)return
   const request=new AbortController()
   void api<{items:EntityRole[]}>('/api/entity-roles',{signal:request.signal})
     .then(r=>{if(!request.signal.aborted)setRoles(r.items)})
     .catch(e=>{if(!request.signal.aborted)setError((e as Error).message)})
   return ()=>request.abort()
 },[hasRoles])
 return <div className="entity-editor directory-details">
   <h3>{record.kind==='vehicle'?record.plate:record.text||formatPhoneDisplay(contacts?.find(c=>c.id===preferredContactId)?.text||contacts?.[0]?.text||'')||'Sem identificação'}</h3>
   <dl>
     {record.kind==='vehicle'&&record.text&&<><dt>Veículo</dt><dd>{record.text}</dd></>}
     {record.fabricationYear&&<><dt>Fabricação</dt><dd>{record.fabricationYear}</dd></>}
     {record.modelYear&&<><dt>Ano do modelo</dt><dd>{record.modelYear}</dd></>}
     {registration?.personType&&<><dt>Natureza</dt><dd>{registration.personType==='PF'?'Pessoa física':'Pessoa jurídica'}</dd></>}
     {registration?.taxId&&<><dt>{registration.personType==='PF'?'CPF':'CNPJ'}</dt><dd>{registration.taxId}</dd></>}
     {registration?.segment&&<><dt>Segmento</dt><dd>{registration.segment}</dd></>}
     {hasRoles&&<><dt>Relacionamentos</dt><dd>{registration?.roles.map(code=>{
       const label=roles.find(r=>r.code===code)?.label
       return code==='funcionario'&&label==='Funcionário'?'Colaborador':label||code
     }).join(', ')}</dd></>}
   </dl>
   {error&&<p role="alert">{error}</p>}
   {!!contacts?.length&&<EntityContacts contacts={contacts} onRefresh={reload} renderNumber={c=><strong>{contactNumber(c)}{preferredContactId===c.id&&' · Principal'}</strong>}/>}
   <div className="entity-actions">
     <button type="button" onClick={onBack}>Voltar à busca</button>
     <button type="button" onClick={onEdit}>Editar cadastro</button>
   </div>
 </div>
}

export function EntityDirectory(){
 const [open,setOpen]=useState(false)
 return <><button type="button" className="fh-filter" onClick={()=>setOpen(true)}>Cadastros</button>
   {open&&<DirectoryDialog onClose={()=>setOpen(false)}/>}</>
}

function DirectoryDialog({onClose}:{onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null)
 const [kind,setKind]=useState<DirectoryKind>('entity'),[q,setQ]=useState('')
 const [record,setRecord]=useState<DirectoryRecord|null>(null)
 const [editing,setEditing]=useState(false),[saved,setSaved]=useState(false)
 const [items,setItems]=useState<CustomerRecord[]>(),[failure,setFailure]=useState('')
 const [selected,setSelected]=useState('')
 const people=kind==='entity'
 useEffect(()=>{dialog.current?.showModal()},[])
 useEffect(()=>{
   if(record||editing)return
   const c=new AbortController()
   const timer=setTimeout(async()=>{
     try{
       if(selected){
         const item=await api<DirectoryRecord>('/api/customer-records/'+selected,{signal:c.signal})
         if(!c.signal.aborted)setRecord(item)
       }else{
         const result=await api<{items:CustomerRecord[]}>('/api/customer-records?kind='+kind+'&q='+encodeURIComponent(q.trim()),{signal:c.signal})
         if(!c.signal.aborted)setItems(result.items)
       }
     }catch(e){if(!c.signal.aborted)setFailure((e as Error).message)}
   },selected?0:220)
   return()=>{c.abort();clearTimeout(timer)}
 },[kind,q,record,editing,selected])
 function search(term:string){
   setItems(undefined);setFailure('');setSaved(false);setSelected('');setQ(term);setRecord(null);setEditing(false)
 }
 function inspect(id:string){
   if(!window.confirm('Descartar este rascunho e abrir o cadastro existente?'))return
   search(q);setSelected(id)
 }
 function finish(item:DirectoryRecord){
   setRecord(item);setEditing(false);setSaved(true);setSelected(item.id)
 }
 function cancel(){
   if(record?.id)setEditing(false)
   else search(q)
 }
 return <dialog className="customer-record-dialog central-directory" ref={dialog} aria-label="Cadastros"
   onKeyDown={event=>event.stopPropagation()} onCancel={e=>{
     e.preventDefault()
     if(editing){
       if(!dialog.current?.querySelector('.entity-actions button:first-child:disabled')&&window.confirm('Descartar alterações não salvas?'))cancel()
     }else if(selected)search(q)
     else onClose()
   }}>
   {!editing&&<header><h3>Cadastros</h3><button type="button" aria-label="Fechar cadastros" onClick={onClose}>×</button></header>}
   {saved&&<p role="status">Cadastro salvo.</p>}
   {record?editing?
     people?<EntityEditor record={record} onSaved={finish} onClose={cancel} onInspect={inspect}/>:<VehicleEditor record={record} onSaved={finish} onClose={cancel} onInspect={inspect}/>
     :<DirectoryDetails record={record} onBack={()=>search(q)} onEdit={()=>{setEditing(true);setSaved(false)}} reload={()=>{setRecord(null);setSaved(false)}}/>
   :selected?<><p role="status">{failure||'Abrindo cadastro…'}</p><button type="button" onClick={()=>search(q)}>Voltar à busca</button></>:<>
     <div className="directory-types">
       {(['entity','vehicle'] as const).map(value=><button key={value} type="button" aria-pressed={kind===value}
         onClick={()=>{if(kind!==value){setKind(value);search('')}}}>{value==='entity'?'Pessoas e telefones':'Veículos'}</button>)}
     </div>
     <input type="search" maxLength={150} aria-label={people?'Buscar Entidades':'Buscar veículos'} value={q}
       onChange={e=>search(e.target.value)} placeholder={people?'Nome ou telefone':'Placa, montadora ou modelo'}/>
     <button className="directory-new" type="button" onClick={()=>{setRecord({id:'',kind,text:'',revision:0});setEditing(true);setFailure('')}}>
       {people?'Nova pessoa ou organização':'Novo veículo'}</button>
     {failure?<p role="alert">{failure}</p>:<p role="status">{!items?'Buscando…':!items.length?'Nenhum cadastro encontrado.':items.length===20?'Exibindo 20 cadastros. Refine a busca para localizar outros.':items.length+' '+(items.length===1?'cadastro':'cadastros')}</p>}
     {items?.map(item=>{
       const phone=formatPhoneDisplay(item.displayPhone??'')
       const detail=people?(item.text?phone:''):[item.text,item.fabricationYear,item.modelYear].filter(Boolean).join(' · ')
       return <button type="button" className="entity-directory-item" key={item.id} onClick={()=>setSelected(item.id)}>
         <strong>{people?item.text||phone||'Sem identificação':item.plate||'Sem placa'}</strong>{detail&&<span>{detail}</span>}
       </button>
     })}
   </>}
 </dialog>
}
