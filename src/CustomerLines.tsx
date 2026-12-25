import type {PrincipalIdentity} from '../shared/contracts'
import {formatPhoneDisplay} from './phone-mask'
import {useCustomerSuggestions} from './useCustomerSuggestions'
import {EntityEditor,BookmarkIcon,ContactWhatsAppIcon} from './EntityEditor'
import type {EntityRecord} from '../shared/customer'
import {groupedCustomerReferences,participantGroups,payerTypes} from '../shared/customer'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {CustomerRecord,CustomerReference,CustomerReferences,ReferenceKind} from '../shared/customer'
import {api} from './api'
import {WorkspaceIcon} from './erp/Navigation'
import {VehicleFields} from './VehicleFields'
import './customer-lines.css'
const registryKind=(kind:ReferenceKind)=>kind==='person'||kind==='payer'?'entity':kind
type SaveState='saved'|'pending'|'saving'|'error'
type IdentityModalState={kind:'vehicle';mode:'choice'|'edit'|'replace';row:CustomerReference}|{kind:'person';mode:'choice'|'edit'|'replace';key:string;person:CustomerReference}
const emptyVehicle=():CustomerReference=>({id:null,text:'',plate:'',brand:'',model:'',fabricationYear:null,modelYear:null})
const plateKey=(p?:string)=>String(p??'').toUpperCase().replace(/[^A-Z0-9]/g,'')
const completePlate=(p?:string)=>/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plateKey(p))
const vehicleLabel=(row:CustomerReference)=>[row.brand,row.model].filter(Boolean).join(' ')||row.text||'Modelo não informado'
const vehicleYears=(row:CustomerReference)=>[row.fabricationYear||'—',row.modelYear||'—'].join('/')
export function CustomerLines({principal,value,onChange,disabled,onMessage,editableVehicleId,committed,saveState='saved',saveError='',onDiscard}:{principal?:PrincipalIdentity;value:CustomerReferences;editableVehicleId?:string|null;committed?:CustomerReferences;saveState?:SaveState;saveError?:string;onDiscard?:()=>void;onChange:(v:CustomerReferences)=>void;disabled:boolean;onMessage?:(conversationId:string|null,contactIndex?:number)=>void}){
 const [editing,setEditing]=useState<CustomerRecord|null>(null)
 const [creating,setCreating]=useState(false)
 const [payerTarget,setPayerTarget]=useState<number|null>(null)
 const [entityRecords,setEntityRecords]=useState<Record<string,EntityRecord>>({})
 const dialog=useRef<HTMLDialogElement>(null)
 const identityDialog=useRef<HTMLDialogElement>(null)
 const [identity,setIdentity]=useState<IdentityModalState|null>(null)
 const latest=useRef(value)
 const identityOpen=!!identity&&!(identity.kind==='person'&&identity.mode==='choice')
 useEffect(()=>{if(identityOpen&&!identityDialog.current?.open)identityDialog.current?.showModal()},[identityOpen])
 useLayoutEffect(()=>{latest.current=value},[value])
 useEffect(()=>{if(editing&&!dialog.current?.open)dialog.current?.showModal()},[editing])
 const {groups,unassigned}=participantGroups(value)
 const closedVehicle=!!committed?.vehicle[0]?.plate&&(!!committed.vehicle[0].id||completePlate(committed.vehicle[0].plate))
 const modalReady=(!committed||saveState==='saved')&&!disabled
 const discardModal=()=>{onDiscard?.();setIdentity(null)}
 const [groupError,setGroupError]=useState('')
 const [preferences,setPreferences]=useState<Record<string,string|null>>({})
 const entityIds=groups.flatMap(g=>g.person.id?[g.person.id]:[]).join('|')
 useEffect(()=>{
  let active=true
  void Promise.all(entityIds.split('|').filter(Boolean).map(async id=>{
   const entity=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id))
   return [id,entity] as const
  })).then(entries=>{if(active){setEntityRecords(Object.fromEntries(entries));setPreferences(Object.fromEntries(entries.map(([id,e])=>[id,e.preferredContactId??e.contacts[0]?.id??null])))}}).catch(e=>{if(active)setGroupError((e as Error).message)})
  return ()=>{active=false}
 },[entityIds,committed])
 async function prefer(entityId:string,contactId:string){
  try{
   const entity=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(entityId))
   const saved=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(entityId),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:entity.revision,preferredContactId:contactId})})
   setPreferences(previous=>({...previous,[entityId]:saved.preferredContactId??contactId}))
   setEntityRecords(previous=>({...previous,[entityId]:saved}))
  }catch(e){setGroupError((e as Error).message)}
 }

 function change(next:CustomerReferences){latest.current=next;onChange(next)}
 function update(kind:ReferenceKind,index:number,next:CustomerReference,participantKey?:string){
  setGroupError('')
  const grouped=kind==='person'||kind==='contact'?groupedCustomerReferences(value):value
  const rows=[...grouped[kind]]
  const key=participantKey??rows[index]?.participantKey
  if(kind==='contact'&&key&&next.entityId){
    const owner=grouped.person.find(p=>p.participantKey===key)
    if(owner?.id&&owner.id!==next.entityId){setGroupError('Este telefone pertence a outra pessoa. Adicione essa pessoa ao Atendimento.');return}
  }
  rows[index]={...next,...(key?{participantKey:key}:{})}
  const changed={...grouped,[kind]:rows}
  change(changed)
  if(kind==='person'&&next.id&&key)
    void api<EntityRecord>('/api/customer-records/'+encodeURIComponent(next.id)).then(entity=>{
      const current=latest.current
      if(!current.person.some(p=>p.participantKey===key&&p.id===next.id)||
        current.contact.some(c=>c.participantKey===key&&(c.id||c.text.trim())))return
      const phones=entity.contacts.filter(contact=>!contact.ownershipEndedAt&&(principal||!!contact.text.trim()&&contact.whatsapp.state!=='conflict'))
      if(!phones.length)return
      change({...current,contact:[...current.contact.filter(c=>c.participantKey!==key),...phones.map(contact=>({id:contact.id,text:contact.text,entityId:entity.id,participantKey:key}))]})
    }).catch(()=>{})
 }
 function remove(kind:ReferenceKind,index:number,participantKey?:string){
  const grouped=kind==='person'||kind==='contact'?groupedCustomerReferences(value):value
  if(kind==='person'&&participantKey){
    const person=grouped.person.filter((_,n)=>n!==index)
    change({...grouped,person:person.length?person:[{id:null,text:'',participantKey:crypto.randomUUID()}],
      contact:grouped.contact.filter(c=>c.participantKey!==participantKey)})
  }else change({...grouped,[kind]:grouped[kind].filter((_,n)=>n!==index)})
 }
 function addPerson(){setPayerTarget(null);setCreating(true);setEditing({id:'',kind:'entity',text:'',revision:0})}
 function choosePayer(index:number){setPayerTarget(index);setCreating(true);setEditing({id:'',kind:'entity',text:'',revision:0})}
 function attachEntity(record:EntityRecord){
  const grouped=groupedCustomerReferences(latest.current)
  if(payerTarget!==null){const payer=grouped.payer.filter(p=>(p.id||p.text.trim())&&p.id!==record.id).map(({payerType:_,...p})=>p);payer.push({id:record.id,text:record.text});change({...grouped,payer});setEditing(null);setCreating(false);setPayerTarget(null);return}
  if(grouped.person.some(p=>p.id===record.id)){setGroupError('Esta entidade já está no Atendimento.');setEditing(null);setCreating(false);return}
  const empty=grouped.person.find(p=>!p.id&&!p.text.trim()&&!grouped.contact.some(c=>c.participantKey===p.participantKey&&(c.id||c.text.trim())))
  const key=empty?.participantKey??crypto.randomUUID()
  const person={id:record.id,text:record.text,participantKey:key}
  const people=empty?grouped.person.map(p=>p===empty?person:p):[...grouped.person,person]
  change({...grouped,person:people,contact:[...grouped.contact.filter(c=>c.participantKey!==key),...record.contacts.filter(c=>!c.ownershipEndedAt).map(c=>({id:c.id,text:c.text,entityId:record.id,participantKey:key}))]})
  setEntityRecords(old=>({...old,[record.id]:record}));setPreferences(old=>({...old,[record.id]:record.preferredContactId??record.contacts[0]?.id??null}));setEditing(null);setCreating(false)
 }
 function addPhone(key:string){
  const grouped=groupedCustomerReferences(value)
  change({...grouped,contact:[...grouped.contact,{id:null,text:'',participantKey:key}]})
 }
 function replacePerson(key:string,nextPerson:CustomerReference,nextContacts:CustomerReference[]){
  const grouped=groupedCustomerReferences(latest.current)
  const index=grouped.person.findIndex(p=>p.participantKey===key)
  if(index<0)return
  const people=grouped.person.map((p,i)=>i===index?{...nextPerson,participantKey:key}:p)
  const first=grouped.contact.findIndex(c=>c.participantKey===key)
  const contacts=grouped.contact.filter(c=>c.participantKey!==key)
  contacts.splice(first<0?contacts.length:first,0,...nextContacts.filter(c=>c.id||c.text.trim()).map(c=>({...c,participantKey:key})))
  const payer=grouped.payer.map(p=>p.id===nextPerson.id?{...p,text:nextPerson.text}:p)
  change({...grouped,person:people,contact:contacts,payer})
 }
 function editSavedPerson(key:string,record:EntityRecord){
  const grouped=groupedCustomerReferences(latest.current)
  const person=grouped.person.find(p=>p.participantKey===key)
  if(!person||person.id!==record.id){setGroupError('O vínculo da entidade mudou; confira a ficha antes de continuar.');return}
  const selected=record.contacts.filter(c=>!c.ownershipEndedAt).map(c=>({id:c.id,text:c.text,entityId:record.id,participantKey:key}))
  setEntityRecords(old=>({...old,[record.id]:record}));setPreferences(old=>({...old,[record.id]:record.preferredContactId??record.contacts[0]?.id??null}))
  replacePerson(key,{...person,text:record.text},selected)
  setIdentity(null)
 }
 const line=(kind:ReferenceKind,row:CustomerReference,index:number,key?:string,locked=false) =>
  <SmartLine key={index} kind={kind} row={row} disabled={disabled} locked={locked} editLinkedVehicle={!!row.id&&row.id===editableVehicleId}
    onChange={next=>update(kind,index,{...next,...(kind==='payer'&&row.payerType?{payerType:row.payerType}:{})},key)} onEdit={setEditing}
    onMessage={onMessage?cid=>onMessage(cid,index):undefined}
    onRemove={()=>remove(kind,index,key)}/>
 const entities=[...new Map(value.person.flatMap(p=>p.id?[[p.id,p] as const]:[])).values()]
 const primaryEntity=entities.find(p=>p.makePrincipalEntity)??entities.find(p=>p.principalEntity)

 function selectEntity(id:string){
  change({...value,person:value.person.map(({makePrincipalEntity:_previous,...person})=>
    person.id===id?{...person,makePrincipalEntity:true}:person)})
 }

 return <div className="customer-lines">
 <section aria-label="Pessoas">
  <header><strong><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-4M16 3a4 4 0 0 1 0 8"/></svg>Cliente</strong><button type="button" disabled={disabled} className="customer-inline-add" onClick={addPerson}>+ Adicionar cliente</button></header>
  {(groups.length?groups:[{person:{id:null,text:''} as CustomerReference,index:0,key:'legacy:0',contacts:[]}]).map(g=>{
    const closed=!!g.person.id
    const preferred=g.person.id?preferences[g.person.id]:null
    const current=g.person.id?entityRecords[g.person.id]:undefined
    const currentPhones=current?.contacts.filter(c=>!c.ownershipEndedAt)??[]
    return <div className="customer-primary participant-block" key={g.key} role="group" aria-label={'Pessoa '+(g.index+1)}>
      {closed?<div className="identity-card-heading"><span className="customer-avatar" aria-hidden="true">{(g.person.text||"").trim().split(/\s+/).slice(0,2).map(word=>word[0]?.toUpperCase()).join("")||"?"}</span>{entities.length>1&&<button type="button" className="preference-star" aria-label="Entidade principal" aria-pressed={primaryEntity?.id===g.person.id} disabled={!modalReady} onClick={()=>selectEntity(g.person.id!)}>{primaryEntity?.id===g.person.id?"★":"☆"}</button>}<strong>{g.person.text||formatPhoneDisplay(g.contacts.find(c=>!c.contact.ownershipEndedAt)?.contact.text??'')||'Entidade sem nome'}</strong><button type="button" disabled={!modalReady} aria-label="Editar cadastro selecionado" title="Editar ou trocar entidade" onClick={()=>setIdentity(identity?.kind==='person'&&identity.key===g.key&&identity.mode==='choice'?null:{kind:'person',mode:'choice',key:g.key,person:g.person})}>✎</button>{identity?.kind==='person'&&identity.key===g.key&&identity.mode==='choice'&&<div className="entity-context-menu" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setIdentity(current=>current?.mode==='choice'?null:current)}}><button type="button" onClick={()=>setIdentity({...identity,mode:'edit'})}>Editar cadastro</button><button type="button" onClick={()=>setIdentity({...identity,mode:'replace'})}>Trocar entidade</button>{groups.length>1&&<button type="button" onClick={()=>{if(window.confirm('Retirar o vínculo desta entidade do Atendimento?')){remove('person',g.index,g.key);setIdentity(null)}}}>Remover vínculo</button>}</div>}</div>:<div><label className="customer-field-label">Nome</label>{line('person',g.person,g.index,g.key)}</div>}
      <div className="participant-contacts" role="region" aria-label="Contatos">{!closed&&<label className="customer-field-label">Contato</label>}
        {closed&&current?<>{currentPhones.length?currentPhones.map(contact=><div key={contact.id} className="contextual-card-phone">{currentPhones.length>1&&<button type="button" className="contact-bookmark" aria-label="Contato principal" aria-pressed={contact.id===preferred} disabled={!modalReady} onClick={()=>void prefer(g.person.id!,contact.id)}><BookmarkIcon/></button>}<span className="identity-contact-value">{formatPhoneDisplay(contact.text)||"Telefone não informado"}</span><ContactWhatsAppIcon confirmed={contact.whatsapp.state==='available'}/></div>):<span className="identity-muted">Sem telefone</span>}</>:g.contacts.length?g.contacts.map(({contact,index})=><div key={index} className={contact.id===preferred?'primary-contact-row':undefined}>
          {line('contact',contact,index,g.key,closed)}
          {g.contacts.filter(c=>c.contact.id&&!c.contact.ownershipEndedAt).length>1&&!contact.ownershipEndedAt&&contact.id&&g.person.id&&<button type="button" className="contact-bookmark" aria-label="Contato principal" aria-pressed={contact.id===preferred} disabled={!modalReady} onClick={()=>void prefer(g.person.id!,contact.id!)}><BookmarkIcon/></button>}
        </div>):
          closed?<span className="identity-muted">Sem telefone</span>:<input className="first-contact-input" aria-label="Telefone" placeholder="Telefone" inputMode="tel" value="" disabled={disabled} onChange={e=>{
            const grouped=groupedCustomerReferences(value)
            const person=grouped.person.length?grouped.person:[{id:null,text:'',participantKey:g.key}]
            change({...grouped,person,contact:[...grouped.contact,{id:null,text:e.target.value,participantKey:g.key}]})
          }}/>}
        {!closed&&<button type="button" disabled={disabled||!value.person.length} className="customer-inline-add add-participant-contact" onClick={()=>addPhone(g.key)}><span aria-hidden="true">+ </span>Contato</button>}
      </div>
      {!closed&&groups.length>1&&<button type="button" disabled={disabled} onClick={()=>remove('person',g.index,g.key)}>Remover pessoa do Atendimento</button>}
    </div>})}
  {unassigned.some(({contact})=>contact.id||contact.text)&&<details className="customer-secondary">
    <summary>Revisar titular de telefones antigos</summary>
    <p>Estes registros foram preservados. Não pertencem automaticamente à primeira pessoa.</p>
    {unassigned.filter(({contact})=>contact.id||contact.text).map(({contact,index})=>
      <div key={index}><strong>{formatPhoneDisplay(contact.text)||'Telefone não informado'}</strong>
      {contact.entityId&&<button type="button" disabled={disabled} onClick={async()=>{
        try{
          const owner=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(contact.entityId!))
          const grouped=groupedCustomerReferences(latest.current)
          const existing=grouped.person.find(p=>p.id===owner.id)
          const key=existing?.participantKey??'entity:'+owner.id
          const person=existing?grouped.person:[...grouped.person,{id:owner.id,text:owner.text,participantKey:key}]
          const contacts=grouped.contact.map(c=>c.id===contact.id?{...c,entityId:owner.id,participantKey:key}:c)
          change({...grouped,person,contact:contacts})
        }catch(e){setGroupError((e as Error).message)}
      }}>Adicionar titular deste telefone</button>}
      {!contact.entityId&&<select aria-label="Pessoa deste telefone antigo" value="" disabled={disabled} onChange={e=>{
        const grouped=groupedCustomerReferences(value)
        if(!e.target.value)return
        const contacts=[...grouped.contact];contacts[index]={...contact,participantKey:e.target.value}
        change({...grouped,contact:contacts})
      }}><option value="">Identificar pessoa</option>{groups.map(g=><option key={g.key} value={g.key}>{g.person.text||'Pessoa '+(g.index+1)}</option>)}</select>}
      </div>)}
  </details>}
  {groupError&&<p role="alert">{groupError}</p>}
 </section>
 <section aria-label="Veículo">
  <header><strong><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 17v-5l3-6h12l3 6v5M3 17h18M5 17v3M19 17v3M3 12h18M7 15h1M16 15h1"/></svg>Veículo</strong>{closedVehicle&&<button type="button" disabled={!modalReady} aria-label="Editar veículo" title="Editar ou trocar veículo" onClick={()=>setIdentity({kind:'vehicle',mode:'choice',row:committed!.vehicle[0]!})}>✎</button>}</header>
  {closedVehicle?<div className="vehicle-read-card"><strong className="vehicle-plate-label">{committed!.vehicle[0]!.plate}</strong><div><strong>{vehicleLabel(committed!.vehicle[0]!)}</strong><span className="identity-muted">{vehicleYears(committed!.vehicle[0]!)}</span></div></div>:line('vehicle',value.vehicle[0]??emptyVehicle(),0)}
  {value.vehicle.length>1&&<details className="customer-secondary"><summary>Revisar veículos adicionais antigos ({value.vehicle.length-1})</summary>
    <p>Cada Atendimento possui um veículo. Os vínculos anteriores foram preservados para revisão.</p>
    {value.vehicle.slice(1).map((row,index)=><div className="legacy-vehicle-reference" key={index}><span>{[row.text,row.plate].filter(Boolean).join(' · ')||'Veículo não identificado'}</span><button type="button" disabled={disabled} onClick={()=>remove('vehicle',index+1)}>Retirar vínculo</button></div>)}
  </details>}
 </section>
 <section aria-label="Pagador"><header><strong><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h17v14H3zM3 6l13-3v3M20 11h-6v4h6"/></svg>Pagador</strong><button type="button" className="customer-inline-add" disabled={!modalReady} onClick={()=>choosePayer(value.payer.length)}>+ Adicionar pagador</button></header>
 {!value.payer.some(r=>r.id||r.text.trim())?<label>Quem irá pagar?<select aria-label="Quem irá pagar?" value={value.payer.find(r=>r.payerType)?.payerType??''} disabled={disabled} onChange={e=>{
 const payerType=e.target.value as CustomerReference['payerType'];change({...value,payer:payerType?[{id:null,text:'',payerType}]:[]})
 }}><option value="">Não informado</option>{payerTypes.map(type=><option key={type}>{type}</option>)}</select></label>:value.payer.map((row,index)=>row.id||row.text.trim()?<div className="payer-reference" key={row.id??index}>{line('payer',row,index)}</div>:null)}
 </section>
 {identity&&identityOpen&&<dialog className="customer-record-dialog identity-modal" ref={identityDialog} aria-label={identity.mode==='choice'?'Editar ou trocar '+(identity.kind==='vehicle'?'veículo':'entidade'):identity.kind==='vehicle'?(identity.mode==='edit'?'Editar veículo':'Trocar veículo'):identity.mode==='edit'?'Editar cadastro selecionado':'Trocar entidade'} onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}} onCancel={e=>{e.preventDefault();if(identity.mode==='choice')setIdentity(null)}}>
  {identity.mode==='choice'?<>
   <header><h3>{identity.kind==='vehicle'?'Veículo':'Entidade'}</h3><button type="button" aria-label="Cancelar" onClick={()=>setIdentity(null)}>×</button></header>

   <div className="identity-choice"><button type="button" onClick={()=>setIdentity({...identity,mode:'edit'})}>{identity.kind==='vehicle'?'Editar este veículo':'Editar cadastro'}</button><button type="button" onClick={()=>setIdentity({...identity,mode:'replace'})}>{identity.kind==='vehicle'?'Trocar de veículo':'Trocar entidade'}</button></div>
   {identity.kind==='person'&&groups.length>1&&<button type="button" onClick={()=>{if(window.confirm('Retirar somente o vínculo desta pessoa e dos seus contatos deste Atendimento?')){const group=groups.find(g=>g.key===identity.key);if(group)remove('person',group.index,group.key);setIdentity(null)}}}>Remover pessoa do Atendimento</button>}
  </>:identity.kind==='vehicle'?<VehicleModal key={identity.mode} original={identity.row} mode={identity.mode} persisted={!!committed} saveState={saveState} saveError={saveError} onDiscard={discardModal} onClose={()=>setIdentity(null)} onConfirm={row=>update('vehicle',0,row)}/>:identity.mode==='edit'?<EntityEditModal key={identity.key} person={identity.person} onClose={()=>setIdentity(null)} onSaved={record=>editSavedPerson(identity.key,record)}/>:<EntitySwapModal key={identity.key} original={identity.person} persisted={!!committed} saveState={saveState} saveError={saveError} onDiscard={discardModal} onClose={()=>setIdentity(null)} onConfirm={(person,contacts)=>replacePerson(identity.key,person,contacts)}/>}
 </dialog>}
 {editing&&<dialog className="customer-record-dialog" onKeyDown={e=>e.stopPropagation()} ref={dialog} aria-label="Editar cadastro selecionado" onClose={()=>{setEditing(null);setCreating(false);setPayerTarget(null)}}><header><h3>{creating?"Adicionar entidade":"Editar cadastro"}</h3><button type="button" aria-label="Fechar" onClick={()=>{setEditing(null);setCreating(false);setPayerTarget(null)}}>×</button></header><EntityEditor contextual key={editing.id} record={editing} priorityEntities={payerTarget!==null?Object.values(entityRecords).filter(e=>!value.payer.some(p=>p.id===e.id)).map(e=>({...e,displayPhone:e.contacts.find(c=>c.id===e.preferredContactId)?.text??e.contacts[0]?.text})):[]} onInspect={creating?async id=>{try{const existing=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id));const registration=existing.registration??{personType:null,taxId:null,roles:[]};const selected=registration.roles.includes('cliente')?existing:await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:existing.revision,registration:{...registration,roles:[...registration.roles,'cliente']}})});attachEntity(selected)}catch(e){setGroupError((e as Error).message)}}:undefined} onClose={()=>{setEditing(null);setCreating(false);setPayerTarget(null)}} onSaved={record=>{
  if(creating){attachEntity(record);return}
  const next=groupedCustomerReferences(latest.current)
  const index=next.person.findIndex(r=>r.id===record.id)
  if(index>=0){
    const person=next.person[index]!
    next.person[index]={...person,text:record.text}
    const sole=record.contacts.length===1?record.contacts[0]:null
    if(sole?.text.trim()&&!next.contact.some(c=>c.participantKey===person.participantKey&&(c.id||c.text.trim())))
      next.contact.push({id:sole.id,text:sole.text,entityId:record.id,participantKey:person.participantKey})
  }
  next.payer=next.payer.map(p=>p.id===record.id?{...p,text:record.text}:p)
  next.contact=next.contact.map(c=>{const updated=record.contacts.find(n=>n.id===c.id);return updated?{...c,text:updated.text,entityId:record.id}:c})
  onChange(next);setEditing(null)
 }}/></dialog>}
 </div>
}
function SmartLine({kind,row,disabled,onChange,onEdit,onRemove,onMessage,editLinkedVehicle,locked=false}:{kind:ReferenceKind;editLinkedVehicle:boolean;locked?:boolean;row:CustomerReference;disabled:boolean;onChange:(v:CustomerReference)=>void;onEdit:(r:CustomerRecord)=>void;onRemove:()=>void;onMessage?:(conversationId:string|null,contactIndex?:number)=>void}){
 const [error,setError]=useState(''),[focused,setFocused]=useState(false),[editing,setEditing]=useState(false)
 const editRequest=useRef<AbortController|null>(null)
 // The Atendimento response already contains resolved cadastral references.
 // Fetch full editor details only after an explicit edit action.
 useEffect(()=>()=>editRequest.current?.abort(),[row.id,kind])
 async function editRecord(){
   if(!row.id)return
   editRequest.current?.abort()
   const request=new AbortController();editRequest.current=request
   setError('');setEditing(true)
   try{
     const record=await api<CustomerRecord>('/api/customer-records/'+encodeURIComponent(row.id),{signal:request.signal})
     if(!request.signal.aborted)onEdit(record)
   }catch(e){if(!request.signal.aborted)setError((e as Error).message)}
   finally{if(editRequest.current===request){editRequest.current=null;setEditing(false)}}
 }
 const search=kind==='vehicle'&&row.plate?.trim()?row.plate:row.text
 const suggestions=useCustomerSuggestions(registryKind(kind),search,!row.id&&!disabled&&!locked&&focused)
 const invalid=kind==='contact'?/[^\d\s+().-]/.test(row.text):kind==='vehicle'?([row.fabricationYear,row.modelYear].some(y=>y&&!/^(19|20)\d{2}$/.test(y))||!!row.plate&&!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/i.test(row.plate)):false
 const state=row.id?'recognized':invalid?'invalid':suggestions.length?'attention':'unknown',labels={recognized:'Cadastro selecionado; não comprova identidade',invalid:'Formato inválido ou incompleto',attention:'Há sugestões; selecione somente se corresponder',unknown:'Informação livre; nenhum cadastro associado'}
 const changeVehicle=(next:CustomerReference)=>onChange(editLinkedVehicle?{...next,editVehicle:true}:{...next,id:null,vehicleRevision:undefined})
 return <div className="smart-row">{kind!=='vehicle'&&<span className={'reference-state '+state} role="img" aria-label={labels[state]} title={labels[state]}>{row.id?'✓':invalid?'⊗':suggestions.length?'⚠':'?'}</span>}<div className="smart-main"><div className="smart-fields">
 {kind==='vehicle'?<VehicleFields row={row} disabled={disabled} onChange={changeVehicle} onFocus={()=>setFocused(true)} onBlur={()=>setTimeout(()=>setFocused(false),150)}/>:row.id||locked?<span className={locked?'identity-contact-value':'smart-locked'}>{(kind==='contact'?formatPhoneDisplay(row.text):row.text)||(kind==='contact'?'Telefone não informado':'')}{row.ownershipEndedAt&&<small> · titularidade encerrada</small>}</span>:<div className="smart-free"><input aria-label={kind==='contact'?'Telefone':kind==='payer'?'Pagador':'Pessoa de referência'} inputMode={kind==='contact'?'tel':'text'} placeholder={kind==='contact'?'Telefone':kind==='payer'?'Selecionar entidade':'Nome informado'} value={kind==='contact'&&!focused?formatPhoneDisplay(row.text):row.text} maxLength={250} disabled={disabled} onFocus={()=>setFocused(true)} onBlur={()=>setTimeout(()=>setFocused(false),150)} onChange={e=>onChange({...row,text:e.target.value})}/></div>}

 {kind==='contact'&&<button type="button" disabled={disabled||!onMessage||!/^\+[1-9]\d{7,14}$/.test(row.text.replace(/[\s().-]/g,''))} aria-label="Escrever mensagem opcional" title="Abrir conversa para o telefone salvo com + e DDI; nenhum envio automático" onClick={()=>onMessage?.(null)}><WorkspaceIcon name="conversas"/></button>}
 {!locked&&(row.id&&kind==='contact'?<button type="button" aria-label="Retirar telefone deste Atendimento" disabled={disabled} onClick={onRemove}>×</button>:row.id&&kind!=='vehicle'?<button type="button" aria-label="Editar cadastro selecionado" disabled={disabled||editing} onClick={()=>void editRecord()}>✎</button>:kind!=='vehicle'?<button type="button" aria-label="Remover linha" disabled={disabled} onClick={onRemove}>×</button>:null)}
 </div>{!locked&&!row.id&&focused&&suggestions.length>0&&<div className="smart-suggestions">{suggestions.map(r=><button key={r.id} type="button"
   aria-label={r.kind==='entity'&&r.text?r.text:undefined}
   aria-description={r.displayPhone?formatPhoneDisplay(r.displayPhone):undefined}
   onMouseDown={e=>e.preventDefault()} onClick={()=>{onChange({id:r.id,text:r.text,...(kind==='contact'?{entityId:r.entityId,...(row.email!==undefined?{email:row.email}:{})}:{}),...(kind==='vehicle'?{brand:r.brand,model:r.model,plate:r.plate,fabricationYear:r.fabricationYear,modelYear:r.modelYear}:{})})}}>{kind==='contact'?formatPhoneDisplay(r.text):[r.text,formatPhoneDisplay(r.displayPhone??'')].filter(Boolean).join(' · ')}{r.plate?' · '+r.plate:''}{r.ownerName&&<span aria-hidden="true"> · {r.ownerName}</span>}</button>)}</div>}{error&&<p role="alert">{error}</p>}</div>
 </div>
}

// Modal drafts never reach the Atendimento autosave until an explicit confirmation.
function useConfirmedModal(persisted:boolean,saveState:SaveState,onClose:()=>void){
 const [submitted,setSubmitted]=useState(false)
 useEffect(()=>{if(submitted&&persisted&&saveState==='saved')onClose()},[submitted,persisted,saveState,onClose])
 return {submitted,pending:submitted&&saveState!=='error',commit:(apply:()=>void)=>{setSubmitted(true);apply();if(!persisted)onClose()}}
}
function VehicleModal({onDiscard,original,mode,persisted,saveState,saveError,onClose,onConfirm}:{original:CustomerReference;mode:'edit'|'replace';persisted:boolean;saveState:SaveState;saveError:string;onDiscard:()=>void;onClose:()=>void;onConfirm:(r:CustomerReference)=>void}){
 const [draft,setDraft]=useState<CustomerReference>(()=>mode==='edit'?{...original}:emptyVehicle())
 const [error,setError]=useState(''),[checking,setChecking]=useState(false),[matches,setMatches]=useState<CustomerRecord[]>([])
 const {submitted,pending,commit}=useConfirmedModal(persisted,saveState,onClose)
 const validYears=[draft.fabricationYear,draft.modelYear].every(y=>!y||/^(19|20)\d{2}$/.test(y))
 const choose=(r:CustomerRecord)=>{setDraft({id:r.id,text:r.text,brand:r.brand,model:r.model,plate:r.plate,fabricationYear:r.fabricationYear,modelYear:r.modelYear,vehicleRevision:r.revision});setMatches([]);setError('')}
 async function confirm(){
  setError('');setMatches([])
  if(mode==='edit'&&original.id&&!draft.plate){setError('O veículo cadastrado precisa de uma placa.');return}
  if(!validYears||draft.plate&&!completePlate(draft.plate)){setError('Confira a placa e os anos informados.');return}
  if(mode==='edit'&&original.id&&!original.vehicleRevision){setError('Reabra o Atendimento para obter a revisão do cadastro.');return}
  if(mode==='replace'&&(!draft.id&&!draft.plate&&!draft.text.trim()||draft.id&&draft.id===original.id||original.plate&&plateKey(draft.plate)===plateKey(original.plate))){setError('Informe outro veículo. Para corrigir o atual, use Editar.');return}
  if(mode==='replace'&&!draft.id&&completePlate(draft.plate)){
   setChecking(true)
   try{
    const result=await api<{items:CustomerRecord[]}>('/api/customer-records?kind=vehicle&q='+encodeURIComponent(plateKey(draft.plate)))
    const existing=result.items.filter(r=>plateKey(r.plate)===plateKey(draft.plate))
    if(existing.length){setMatches(existing);setError('Já existe cadastro com esta placa. Selecione o veículo para vincular.');return}
   }catch(e){setError((e as Error).message);return}finally{setChecking(false)}
  }
  commit(()=>onConfirm(mode==='edit'&&original.id?{...draft,id:original.id,vehicleRevision:original.vehicleRevision,editVehicle:true}:mode==='replace'?{...draft,replaceVehicle:true}:draft))
 }
 return <><header><h3>{mode==='edit'?'Editar veículo':'Trocar veículo'}</h3></header><p className="identity-muted">{mode==='edit'?'Corrige este cadastro também nos outros Atendimentos vinculados.':'Vincula outro veículo sem substituir o cadastro anterior. Confira os documentos já emitidos.'}</p>
 {mode==='replace'&&draft.id?<><div className="vehicle-read-card"><strong className="vehicle-plate-label">{draft.plate}</strong><div><strong>{vehicleLabel(draft)}</strong><span className="identity-muted">{vehicleYears(draft)}</span></div></div><button type="button" disabled={checking||pending} onClick={()=>{setDraft(emptyVehicle());setError('')}}>Escolher outro veículo</button></>:<SmartLine kind="vehicle" row={draft} editLinkedVehicle={mode==='edit'&&!!original.id} disabled={checking||pending} onChange={next=>{setDraft(next);setError('');setMatches([])}} onEdit={()=>{}} onRemove={()=>{}}/>}
 {matches.map(r=><button key={r.id} type="button" disabled={checking||pending} onClick={()=>choose(r)}>Vincular {r.plate} · {vehicleLabel(r)}</button>)}
 {(error||submitted&&saveState==='error')&&<p role="alert">{error||saveError||'Não foi possível salvar.'}</p>}
 <div className="identity-choice"><button type="button" disabled={checking||pending} onClick={submitted?onDiscard:onClose}>{submitted?'Descartar rascunho':'Cancelar'}</button><button type="button" disabled={checking||pending} onClick={()=>void confirm()}>{pending?'Salvando…':mode==='edit'?'Salvar veículo':'Confirmar troca de veículo'}</button></div></>
}
function EntityEditModal({person,onClose,onSaved}:{person:CustomerReference;onClose:()=>void;onSaved:(r:EntityRecord)=>void}){
 return <><header><h3>Editar cadastro</h3><button type="button" aria-label="Fechar" onClick={onClose}>×</button></header><EntityEditor contextual record={{id:person.id!,kind:'entity',text:person.text,revision:0}} onClose={onClose} onSaved={onSaved}/></>
}
function EntitySwapModal({onDiscard,original,persisted,saveState,saveError,onClose,onConfirm}:{original:CustomerReference;persisted:boolean;saveState:SaveState;saveError:string;onDiscard:()=>void;onClose:()=>void;onConfirm:(person:CustomerReference,contacts:CustomerReference[])=>void}){
 const [chosen,setChosen]=useState<EntityRecord|null>(null)
 const [error,setError]=useState('')
 const {submitted,pending,commit}=useConfirmedModal(persisted,saveState,onClose)
 function apply(record:EntityRecord){
   if(record.id===original.id){setError('Selecione outra entidade. Para corrigir a atual, use Editar.');return}
   setChosen(record);setError('')
   commit(()=>onConfirm({id:record.id,text:record.text,...(persisted?{replaceEntity:true as const}:{})},record.contacts.filter(c=>!c.ownershipEndedAt).map(c=>({id:c.id,text:c.text,entityId:record.id}))))
 }
 async function select(id:string){
   if(id===original.id){setError('Selecione outra entidade.');return}
   try{
     const record=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id))
     const registration=record.registration??{personType:null,taxId:null,roles:[]}
     apply(registration.roles.includes('cliente')?record:await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:record.revision,registration:{...registration,roles:[...registration.roles,'cliente']}})}))
   }catch(e){setError((e as Error).message)}
 }
 return <><header><h3>Trocar entidade</h3><button type="button" aria-label="Fechar" disabled={pending} onClick={submitted?onDiscard:onClose}>×</button></header>
 {chosen?<><strong>{chosen.text||formatPhoneDisplay(chosen.contacts[0]?.text)||'Entidade'}</strong>{(error||saveState==='error')&&<p role="alert">{error||saveError}</p>}<div className="identity-choice"><button type="button" disabled={pending} onClick={onDiscard}>Cancelar vínculo</button><button type="button" disabled={pending} onClick={()=>apply(chosen)}>{pending?'Salvando…':'Tentar novamente'}</button></div></>:<EntityEditor contextual record={{id:'',kind:'entity',text:'',revision:0}} onInspect={id=>void select(id)} onSaved={apply} onClose={onClose}/>}
 {!chosen&&error&&<p role="alert">{error}</p>}</>
}
