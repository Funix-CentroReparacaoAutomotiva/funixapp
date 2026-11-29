import {ConversationLinksPanel} from './chat/ConversationLinksPanel'
import {useEffect,useRef,useState} from 'react'
import {api} from './api'
import type {CustomerRecord,EntityRecord,EntityContact,EntityContactInput} from '../shared/customer'
import {EvolutionAtendimentoChat} from './chat/ChatPanel'
import './customer-lines.css'
const unavailable=()=>{}
const labels={available:'WhatsApp disponível',history_only:'Histórico disponível para leitura',unavailable:'Sem WhatsApp',pending:'Verificação pendente',conflict:'Associação precisa de revisão',incomplete:'Informe o número completo com DDD ou com + e DDI'}
function readOnlyConversation(contact:EntityContact){
 return contact.whatsapp.state==='history_only'?contact.whatsapp.conversationId:
   contact.whatsapp.state==='pending'?contact.conversationId:null
}
const contactNumber=(contact:EntityContact)=>contact.text||contact.whatsapp.observedPhone||'Telefone incompleto'
export function EntityContacts({contacts,onRefresh,primaryContactId}:{contacts:EntityContact[];onRefresh?:()=>void;primaryContactId?:string|null}) {
 const [chat,setChat]=useState<{contact:EntityContact;conversationId:string;linksEnabled?:boolean;readOnly?:boolean}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [drafts]=useState(()=>new Map<string,string>())
 async function open(c:EntityContact){setBusy(true);setError('');try{
   const history=readOnlyConversation(c)
   if(history){setChat({contact:c,conversationId:history,readOnly:true});return}
   const r=await api<{conversationId:string;linksEnabled?:boolean;readOnly?:boolean}>('/api/customer-records/'+c.id+'/open-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});setChat({contact:c,...r})}catch(e){setError((e as Error).message);onRefresh?.()}finally{setBusy(false)}}
 return <div className="entity-contacts">{contacts.map(c=><div className="entity-contact" key={c.id}><span><strong>{c.id===primaryContactId?'Telefone principal':contactNumber(c)}</strong><small>{c.whatsapp.observedPhone?'Número informado pelo WhatsApp · somente leitura':c.whatsapp.state==='pending'&&c.conversationId?'Conversa existente':labels[c.whatsapp.state]}</small></span>{(c.whatsapp.state==='available'||readOnlyConversation(c))?<button type="button" disabled={busy} onClick={()=>void open(c)} aria-label={'Abrir WhatsApp '+contactNumber(c)}>Abrir conversa</button>:c.whatsapp.state==='pending'||c.whatsapp.state==='unavailable'?<button type="button" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{await api('/api/customer-records/'+c.id+'/verify-whatsapp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});onRefresh?.()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Verificar WhatsApp</button>:null}</div>)}
 {error&&<p role="alert">{error}</p>}{chat&&<ContactChatDialog chat={chat} contacts={contacts.filter(c=>c.whatsapp.state==='available'||readOnlyConversation(c))} onSwitch={open} onClose={()=>setChat(null)} drafts={drafts}/>}
 </div>
}
export function ContactChatDialog({chat,contacts,onSwitch,onClose,drafts}:{chat:{contact:EntityContact;conversationId:string;linksEnabled?:boolean;readOnly?:boolean};contacts:EntityContact[];onSwitch:(c:EntityContact)=>void;onClose:()=>void;drafts:Map<string,string>}){
 const ref=useRef<HTMLDialogElement>(null),[sending,setSending]=useState(false),[showLinks,setShowLinks]=useState(false)
 useEffect(()=>{ref.current?.showModal()},[])
 function close(){if(sending)return;if(!drafts.get(chat.contact.id)?.trim()||window.confirm('Fechar o Chat? O rascunho será mantido enquanto este cadastro estiver aberto.'))onClose()}
 return <dialog ref={ref} className="contact-chat-dialog" aria-label="WhatsApp do Contato" onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>e.stopPropagation()}><header><label>Número da conversa<select aria-label="Número da conversa" disabled={sending} value={chat.contact.id} onChange={e=>{const c=contacts.find(c=>c.id===e.target.value);if(c)onSwitch(c)}}>{contacts.map(c=><option key={c.id} value={c.id}>{contactNumber(c)}</option>)}</select></label><button type="button" aria-label="Fechar Chat do Contato" disabled={sending} onClick={close}>×</button></header>{chat.linksEnabled&&<details onToggle={event=>setShowLinks(event.currentTarget.open)}><summary>Atendimentos desta conversa</summary>{showLinks&&<ConversationLinksPanel key={chat.conversationId} conversationId={chat.conversationId} onUnauthorized={unavailable}/>}</details>}<EvolutionAtendimentoChat key={chat.contact.id+chat.conversationId} atendimentoId="" contactId={chat.readOnly?undefined:chat.contact.id} readOnly={chat.readOnly} contactLinksEnabled={chat.linksEnabled} conversationId={chat.conversationId} onUnauthorized={unavailable} drafts={drafts} onSendBusy={setSending}>{null}</EvolutionAtendimentoChat></dialog>
}
/** One person/organization editor shared by Conversas and Atendimento. Saving is explicit. */
export function EntityEditor({record,onSaved,onClose,onLoaded}:{record:CustomerRecord;onSaved:(r:EntityRecord,addedContactIds:string[])=>void;onClose:()=>void;onLoaded?:(r:EntityRecord)=>void}) {
 const [entity,setEntity]=useState<EntityRecord>({...record,contacts:[]}),[numbers,setNumbers]=useState<EntityContactInput[]>([]),[busy,setBusy]=useState(!!record.id),[failure,setFailure]=useState(''),[loaded,setLoaded]=useState(!record.id)
 useEffect(()=>{if(!record.id)return;const c=new AbortController();void api<EntityRecord>('/api/customer-records/'+record.id,{signal:c.signal}).then(r=>{if(!c.signal.aborted){setEntity(r);setNumbers(r.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})));setLoaded(true);onLoaded?.(r)}}).catch(e=>{if(!c.signal.aborted)setFailure((e as Error).message)}).finally(()=>{if(!c.signal.aborted)setBusy(false)});return()=>c.abort()},[record.id])
 async function refresh(){if(entity.id){const r=await api<EntityRecord>('/api/customer-records/'+entity.id);setEntity(r);setNumbers(p=>p.map(n=>{const c=r.contacts.find(c=>c.id===n.id);return c?{...n,revision:c.revision}:n}))}}
 return <div className="entity-editor" onKeyDown={e=>{if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}}><h3>Pessoa ou organização</h3><label>Nome<input aria-label="Nome da Entidade" value={entity.text} maxLength={250} disabled={busy||!loaded} onChange={e=>setEntity({...entity,text:e.target.value})}/></label><p>Nome e telefone ficam no mesmo cadastro. Salvar não envia mensagens.</p>
 <div aria-label="Números da Entidade">{numbers.map((n,i)=>{
   const registered=entity.contacts.find(c=>c.id===n.id)
   const linked=!!registered?.conversationId
   return <div className="entity-number" key={n.id??'new-'+i}><label>Telefone {i+1}
     <input aria-label={'Telefone da Entidade '+(i+1)} inputMode="tel" placeholder="+55…" value={n.text||(linked?registered?.whatsapp.observedPhone??'':'')}
       disabled={busy} readOnly={linked} onChange={e=>setNumbers(numbers.map((v,j)=>j===i?{...v,text:e.target.value}:v))}/>
     {linked&&<small>{!n.text&&registered?.whatsapp.observedPhone?'Número observado pelo WhatsApp · somente leitura':'Número vinculado ao WhatsApp. O histórico permanece neste número.'}</small>}
   </label>{!n.id&&<button type="button" aria-label={'Remover telefone '+(i+1)} onClick={()=>setNumbers(numbers.filter((_,j)=>j!==i))}>×</button>}</div>
 })}</div>
 <button type="button" disabled={busy||!loaded||numbers.length>=50} onClick={()=>setNumbers([...numbers,{text:''}])}>Adicionar telefone</button>
 <ExistingContactPicker disabled={busy||!loaded} onSelect={c=>{if(!numbers.some(n=>n.id===c.id))setNumbers([...numbers,{id:c.id,text:c.text,revision:c.revision}])}}/>
 {failure&&<p role="alert">{failure}</p>}<div className="entity-actions"><button type="button" disabled={busy} onClick={onClose}>Fechar cadastro</button><button type="button" disabled={busy||!loaded||!entity.text.trim()} onClick={async()=>{setBusy(true);setFailure('');try{const saved=await api<EntityRecord>('/api/customer-records'+(entity.id?'/'+entity.id:''),{method:entity.id?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'entity',text:entity.text,revision:entity.revision,contacts:numbers})});setEntity(saved);setNumbers(saved.contacts.map(c=>({id:c.id,text:c.text,revision:c.revision})));onSaved(saved,saved.contacts.filter(c=>!entity.contacts.some(old=>old.id===c.id)).map(c=>c.id))}catch(e){setFailure((e as Error).message)}finally{setBusy(false)}}}>{busy?'Salvando e verificando…':'Salvar pessoa e telefones'}</button></div>

 {!!entity.contacts.length&&<EntityContacts contacts={entity.contacts} onRefresh={()=>void refresh().catch(e=>setFailure((e as Error).message))}/>}
 </div>
}
function ExistingContactPicker({disabled,onSelect}:{disabled:boolean;onSelect:(r:CustomerRecord)=>void}){
 const [q,setQ]=useState(''),[items,setItems]=useState<CustomerRecord[]>([])
 return <details><summary>Selecionar telefone já cadastrado</summary><label>Buscar telefone<input value={q} disabled={disabled} onChange={e=>setQ(e.target.value)}/></label><button type="button" disabled={disabled||q.trim().length<3} onClick={async()=>{const r=await api<{items:CustomerRecord[]}>('/api/customer-records?kind=contact&q='+encodeURIComponent(q));setItems(r.items)}}>Buscar cadastro telefônico</button>{items.map(c=><button key={c.id} type="button" disabled={!!c.entityId} onClick={()=>{onSelect(c);setItems([]);setQ('')}}>{c.text}{c.entityId?' · já pertence a uma pessoa':' · selecionar'}</button>)}</details>
}
export function EntityDirectory(){
 const [open,setOpen]=useState(false),[editing,setEditing]=useState<CustomerRecord|null>(null),[q,setQ]=useState(''),[items,setItems]=useState<CustomerRecord[]>([]),[failure,setFailure]=useState('')
 const dialog=useRef<HTMLDialogElement>(null)
 useEffect(()=>{if(open)dialog.current?.showModal()},[open])
 useEffect(()=>{if(!open)return;const c=new AbortController(),timer=setTimeout(()=>{void api<{items:CustomerRecord[]}>('/api/customer-records?kind=entity&q='+encodeURIComponent(q),{signal:c.signal}).then(r=>{if(!c.signal.aborted)setItems(r.items)}).catch(e=>{if(!c.signal.aborted)setFailure((e as Error).message)})},250);return()=>{c.abort();clearTimeout(timer)}},[open,q,editing])
 return <><button type="button" className="fh-filter" onClick={()=>setOpen(true)}>Pessoas e telefones</button>{open&&<dialog className="customer-record-dialog" ref={dialog} aria-label="Pessoas e telefones" onCancel={e=>{e.preventDefault();if(!editing||window.confirm('Fechar o cadastro? Alterações não salvas serão descartadas.'))setOpen(false)}}>{editing?<EntityEditor key={editing.id} record={editing} onSaved={setEditing} onClose={()=>setEditing(null)}/>:<><header><h3>Pessoas e organizações</h3><button type="button" aria-label="Fechar pessoas e telefones" onClick={()=>setOpen(false)}>×</button></header><input aria-label="Buscar Entidades" value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar nome"/><button type="button" onClick={()=>setEditing({id:'',kind:'entity',text:'',revision:0})}>Nova pessoa ou organização</button>{items.map(e=><button type="button" className="entity-directory-item" key={e.id} onClick={()=>setEditing(e)}>{e.text}</button>)}{failure&&<p role="alert">{failure}</p>}</>}</dialog>}</>
}
