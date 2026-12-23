import type {PrincipalIdentity} from '../shared/contracts'
import {formatPhoneDisplay} from './phone-mask'
import {useCustomerSuggestions} from './useCustomerSuggestions'
import {EntityEditor} from './EntityEditor'
import type {EntityRecord,EntityContact} from '../shared/customer'
import {groupedCustomerReferences,participantGroups,payerTypes} from '../shared/customer'
import {useEffect,useId,useRef,useState} from 'react'
import type {CustomerRecord,CustomerReference,CustomerReferences,ReferenceKind} from '../shared/customer'
import {api} from './api'
import {WorkspaceIcon} from './erp/Navigation'
import {montadoraSuggestions, vehicleSuggestions} from './vehicle-registration'
import './customer-lines.css'
function VehicleIdentityFields({row, onChange, disabled, onFocus, onBlur}: {
 row: CustomerReference
 onChange: (row: CustomerReference) => void
 disabled?: boolean
 onFocus?: () => void
 onBlur?: () => void
}) {
 const list = useId()
 const legacyBrand = montadoraSuggestions.find(brand =>
   row.text.toLocaleLowerCase('pt-BR').startsWith(brand.toLocaleLowerCase('pt-BR') + ' '))
 const brand = row.brand ?? legacyBrand ?? ''
 const model = row.model ?? (legacyBrand ? row.text.slice(legacyBrand.length + 1) : row.text)
 const update = (nextBrand: string, nextModel: string) => onChange({
   ...row, brand: nextBrand, model: nextModel, text: [nextBrand.trim(), nextModel.trim()].filter(Boolean).join(' '),
 })
 return <>
   <label>Montadora<input list={list+'-brands'} value={brand} maxLength={120} disabled={disabled}
     onFocus={onFocus} onBlur={onBlur} onChange={event=>update(event.target.value, model)}/></label>
   <datalist id={list+'-brands'}>{montadoraSuggestions.map(name=><option key={name} value={name}/>)}</datalist>
   <label>Modelo<input list={list+'-models'} value={model} maxLength={120} disabled={disabled}
     onFocus={onFocus} onBlur={onBlur} onChange={event=>update(brand, event.target.value)}/></label>
   <datalist id={list+'-models'}>{vehicleSuggestions(brand).map(name=><option key={name} value={name}/>)}</datalist>
 </>
}
function VehicleYear({label,year,onChange,disabled}:{label:string;year?:string|null;onChange:(year:string)=>void;disabled?:boolean}) {
 const prefix=year?.startsWith('19')?'19':'20'
 const suffix=year?.startsWith(prefix)?year.slice(2):''
 return <label className="vehicle-year-label">{label}<span className="vehicle-year-control"><span aria-hidden="true">{prefix}</span><input aria-label={label} aria-description={`Prefixo ${prefix}. Informe os dois últimos dígitos.`} inputMode="numeric" pattern="[0-9]{2}" placeholder="__" maxLength={2} value={suffix} disabled={disabled}
  onChange={e=>{const digits=e.target.value.replace(/[^0-9]/g,'').slice(0,2);onChange(digits?prefix+digits:'')}}
  onPaste={e=>{const full=e.clipboardData.getData('text').trim();if(/^(19|20)\d{2}$/.test(full)){e.preventDefault();onChange(full)}}}/></span></label>
}
function validModelYear(fabrication?:string|null,model?:string|null){return !!fabrication&&/^\d{4}$/.test(fabrication)&&(model===fabrication||model===String(Number(fabrication)+1))}
function ModelYearChoice({fabrication,year,onChange,disabled}:{fabrication?:string|null;year?:string|null;onChange:(v:string)=>void;disabled?:boolean}){
 const group=useId()
 const known=!!fabrication&&/^(19|20)\d{2}$/.test(fabrication)
 const options=[
  {slot:'empty',value:'',label:'Não informado',enabled:true},
  {slot:'same',value:fabrication??'',label:known?fabrication!:'Mesmo ano',enabled:known},
  {slot:'next',value:known?String(Number(fabrication)+1):'',label:known?String(Number(fabrication)+1):'Ano seguinte',enabled:known&&Number(fabrication)<2099},
 ]
 if(year&&!validModelYear(fabrication,year))options.push({slot:'legacy',value:year,label:year,enabled:true})
 return <fieldset className="visible-model-year" disabled={disabled}>
   <legend>Ano do modelo</legend>
   <div className="model-year-options">{options.map(({slot,value,label,enabled})=><label key={slot}>
     <input type="radio" name={group} value={value} disabled={!enabled} checked={enabled&&(year??'')===value}
       onChange={()=>onChange(value)}/><span>{label}</span>
   </label>)}</div>
 </fieldset>
}
const titles:Record<ReferenceKind,string>={person:'Pessoas',contact:'Contatos',vehicle:'Veículo',payer:'Pagadores'}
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
 const dialog=useRef<HTMLDialogElement>(null)
 const identityDialog=useRef<HTMLDialogElement>(null)
 const [identity,setIdentity]=useState<IdentityModalState|null>(null)
 const latest=useRef(value)
 const identityOpen=!!identity
 useEffect(()=>{if(identityOpen&&!identityDialog.current?.open)identityDialog.current?.showModal()},[identityOpen])
 latest.current=value
 useEffect(()=>{if(editing&&!dialog.current?.open)dialog.current?.showModal()},[editing])
 const {groups,unassigned}=participantGroups(value)
 const closedVehicle=!!committed?.vehicle[0]?.plate&&(!!committed.vehicle[0].id||completePlate(committed.vehicle[0].plate))
 const modalReady=(!committed||saveState==='saved')&&!disabled
 const discardModal=()=>{onDiscard?.();setIdentity(null)}
 const [groupError,setGroupError]=useState('')
 const [newPrimaryOptions,setNewPrimaryOptions]=useState<string[]>([])
 const [newEntityOptions,setNewEntityOptions]=useState<string[]>([])
 const lastCommitted=useRef(committed)
 useEffect(()=>{
  const previous=lastCommitted.current
  lastCommitted.current=committed
  if(!committed||!previous)return
  const before=new Set(previous.contact.filter(c=>c.primaryEligible).map(c=>c.id))
  const primary=committed.contact.find(c=>c.primaryContact)
  const added=primary&&before.has(primary.id)
    ?committed.contact.flatMap(c=>c.primaryEligible&&c.id&&!before.has(c.id)?[c.id]:[]):[]
  const oldEntities=new Set(previous.person.flatMap(p=>p.id?[p.id]:[]))
  if(committed.person.some(p=>p.principalEntity&&oldEntities.has(p.id!))){
    const newEntities=committed.person.flatMap(p=>p.id&&!oldEntities.has(p.id)?[p.id]:[])
    if(newEntities.length)setNewEntityOptions(current=>[...new Set([...current,...newEntities])])
  }
  if(added.length)setNewPrimaryOptions(current=>[...new Set([...current,...added])])
 },[committed])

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
      if(phones.length!==1)return
      const contact=phones[0]!
      change({...current,contact:[...current.contact.filter(c=>c.participantKey!==key),{id:contact.id,text:contact.text,entityId:entity.id,participantKey:key}]})
    }).catch(()=>{})
 }
 function add(kind:ReferenceKind){change({...value,[kind]:[...value[kind],{id:null,text:''}]})}
 function remove(kind:ReferenceKind,index:number,participantKey?:string){
  const grouped=kind==='person'||kind==='contact'?groupedCustomerReferences(value):value
  if(kind==='person'&&participantKey){
    const person=grouped.person.filter((_,n)=>n!==index)
    change({...grouped,person:person.length?person:[{id:null,text:'',participantKey:crypto.randomUUID()}],
      contact:grouped.contact.filter(c=>c.participantKey!==participantKey)})
  }else change({...grouped,[kind]:grouped[kind].filter((_,n)=>n!==index)})
 }
 function addPerson(){
  const grouped=groupedCustomerReferences(value)
  change({...grouped,person:[...grouped.person,{id:null,text:'',participantKey:crypto.randomUUID()}]})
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
 function editSavedPerson(key:string,record:EntityRecord,added:string[],removed:Set<string>){
  const grouped=groupedCustomerReferences(latest.current)
  const person=grouped.person.find(p=>p.participantKey===key)
  if(!person||person.id!==record.id){setGroupError('O vínculo da entidade mudou; confira a ficha antes de continuar.');return}
  const selected=grouped.contact.filter(c=>c.participantKey===key&&!removed.has(c.id??'')).map(c=>{
   const updated=record.contacts.find(n=>n.id===c.id)
   return updated?{...c,text:updated.text,entityId:record.id}:c
  })
  for(const c of record.contacts)if(added.includes(c.id)&&!selected.some(n=>n.id===c.id))selected.push({id:c.id,text:c.text,entityId:record.id,participantKey:key})
  replacePerson(key,{...person,text:record.text},selected)
  setIdentity(null)
 }
 const line=(kind:ReferenceKind,row:CustomerReference,index:number,key?:string,locked=false) =>
  <SmartLine key={index} kind={kind} row={row} disabled={disabled} locked={locked} editLinkedVehicle={!!row.id&&row.id===editableVehicleId}
    onChange={next=>update(kind,index,{...next,...(kind==='payer'&&row.payerType?{payerType:row.payerType}:{})},key)} onEdit={setEditing}
    onMessage={onMessage?cid=>onMessage(cid,index):undefined}
    onRemove={()=>remove(kind,index,key)}/>
 const commercialOptions=groups.flatMap(group=>group.contacts.filter(({contact})=>
   !!group.person.id&&!!contact.id&&!contact.ownershipEndedAt&&contact.entityId===group.person.id&&!!contact.text.trim()
 ).map(({contact})=>({id:contact.id!,label:group.person.text+' · '+formatPhoneDisplay(contact.text)})))
 const primaryOptions=[...new Map(value.contact.flatMap(c=>c.primaryEligible&&c.id?[[c.id,c] as const]:[])).values()]
 const primary=value.contact.find(c=>c.makePrimary)??value.contact.find(c=>c.primaryContact)
 function selectPrimary(id:string) {
  setNewPrimaryOptions([])
  const selected=value.contact.findIndex(c=>c.id===id)
  change({...value,contact:value.contact.map(({makePrimary:_previous,...contact},index)=>
    index===selected?{...contact,makePrimary:true}:contact)})
 }
 const additions=primaryOptions.filter(c=>c.id!==primary?.id&&newPrimaryOptions.includes(c.id!))
 const entities=[...new Map(value.person.flatMap(p=>p.id?[[p.id,p] as const]:[])).values()]
 const primaryEntity=entities.find(p=>p.makePrincipalEntity)??entities.find(p=>p.principalEntity)
 const addedEntities=entities.filter(p=>p.id!==primaryEntity?.id&&newEntityOptions.includes(p.id!))
 function selectEntity(id:string){
  setNewEntityOptions([]);setNewPrimaryOptions([])
  change({...value,person:value.person.map(({makePrincipalEntity:_previous,...person})=>
    person.id===id?{...person,makePrincipalEntity:true}:person)})
 }

 return <div className="customer-lines">
 <section aria-label="Pessoas">
  <header><strong>Cliente</strong><button type="button" disabled={disabled} className="customer-inline-add" onClick={addPerson}>+ Adicionar entidade</button></header>
  {!committed&&groups.length>1&&<label>Entidade principal
    <select aria-label="Entidade principal" disabled={disabled} value={groups.find(g=>g.person.makePrincipalEntity)?.key??''}
      onChange={event=>{
        const grouped=groupedCustomerReferences(value)
        change({...grouped,person:grouped.person.map(({makePrincipalEntity:_previous,...person})=>
          person.participantKey===event.target.value?{...person,makePrincipalEntity:true}:person)})
      }}>
      <option value="" disabled>Definir entidade</option>
      {groups.map(g=><option key={g.key} value={g.key}>{g.person.text||formatPhoneDisplay(g.contacts[0]?.contact.text??'')||'Pessoa '+(g.index+1)}</option>)}
    </select>
  </label>}
  {principal?.entityId&&<div className="identity-muted" aria-label="Identidade principal">
    <strong>{principal.name||principal.phone||'Entidade sem nome'}</strong>{principal.name&&principal.phone&&<span> · {principal.phone}</span>}
  </div>}
  {principal&&addedEntities.length>0&&<div className="identity-choice" role="group" aria-label="Tornar esta a entidade principal?">
    <span>Tornar esta a entidade principal?</span>
    <button type="button" onClick={()=>setNewEntityOptions([])}>Manter atual</button>
    {addedEntities.map(p=><button type="button" key={p.id} disabled={!modalReady} onClick={()=>selectEntity(p.id!)}>
      Tornar principal{addedEntities.length>1?' · '+p.text:''}
    </button>)}
  </div>}
  {principal&&entities.length>1&&<label>Entidade principal
    <select aria-label="Entidade principal" value={primaryEntity?.id??''} disabled={!modalReady} onChange={event=>selectEntity(event.target.value)}>
      <option value="" disabled>Definir entidade</option>
      {entities.map(p=><option key={p.id} value={p.id!}>{p.text||'Entidade sem nome'}</option>)}
    </select>
  </label>}
  {additions.length>0&&<div className="identity-choice" role="group" aria-label="Tornar este o contato principal?">
    <span>Tornar principal para a entidade em todos os Atendimentos vinculados?</span>
    <button type="button" onClick={()=>setNewPrimaryOptions([])}>Manter atual</button>
    {additions.map(c=><button key={c.id} type="button" disabled={!modalReady} onClick={()=>selectPrimary(c.id!)}>
      Tornar principal{additions.length>1?' · '+formatPhoneDisplay(c.text):''}
    </button>)}
  </div>}
  {primaryOptions.length>0&&<label>Contato principal da entidade
    <select aria-label="Contato principal" value={primary?.legacyPrimary&&!primary.makePrimary?'':primary?.id??''} disabled={!modalReady} onChange={event=>selectPrimary(event.target.value)}>
      <option value="" disabled>{primary?.legacyPrimary?'Histórico · '+formatPhoneDisplay(primary.text)+' (definir global)':'Definir contato'}</option>
      {primaryOptions.map(c=><option key={c.id} value={c.id!}>
        {[value.person.find(person=>person.id===c.entityId)?.text,formatPhoneDisplay(c.text)].filter(Boolean).join(' · ')}
      </option>)}
    </select>
  </label>}
  {commercialOptions.length>1&&<label>Destinatário do orçamento
    <select value={value.contact.find(c=>c.commercialRecipient)?.id??''} disabled={disabled}
      onChange={event=>{
        const id=event.target.value
        change({...value,contact:value.contact.map(contact=>{
          const {commercialRecipient:previous,...rest}=contact
          return contact.id===id?{...rest,commercialRecipient:true}:previous?rest:contact
        })})
      }}>
      <option value="">Selecione uma Entidade e um telefone</option>
      {commercialOptions.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
  </label>}
  {(groups.length?groups:[{person:{id:null,text:''} as CustomerReference,index:0,key:'legacy:0',contacts:[]}]).map(g=>{
    const closed=!!g.person.id
    return <div className="customer-primary participant-block" key={g.key} role="group" aria-label={'Pessoa '+(g.index+1)}>
      {closed?<div className="identity-card-heading"><strong>{g.person.text||formatPhoneDisplay(g.contacts.find(c=>!c.contact.ownershipEndedAt)?.contact.text??'')||'Entidade sem nome'}</strong><button type="button" disabled={!modalReady} aria-label="Editar cadastro selecionado" title="Editar ou trocar entidade" onClick={()=>setIdentity({kind:'person',mode:'choice',key:g.key,person:g.person})}>✎</button></div>:<div><label className="customer-field-label">Nome</label>{line('person',g.person,g.index,g.key)}</div>}
      <div className="participant-contacts" role="region" aria-label="Contatos"><label className="customer-field-label">Contato</label>
        {g.contacts.length?g.contacts.map(({contact,index})=><div key={index} className={contact===primary?'primary-contact-row':undefined}>
          {line('contact',contact,index,g.key,closed)}
          {contact===primary&&<span className="primary-contact-star" role="img" aria-label="Contato principal" title="Contato principal">★</span>}
        </div>):
          closed?<span className="identity-muted">Nenhum contato vinculado</span>:<input className="first-contact-input" aria-label="Telefone" placeholder="Telefone" inputMode="tel" value="" disabled={disabled} onChange={e=>{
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
  <header><strong>Veículo</strong>{closedVehicle&&<button type="button" disabled={!modalReady} aria-label="Editar veículo" title="Editar ou trocar veículo" onClick={()=>setIdentity({kind:'vehicle',mode:'choice',row:committed!.vehicle[0]!})}>✎</button>}</header>
  {closedVehicle?<div className="vehicle-read-card"><strong className="vehicle-plate-label">{committed!.vehicle[0]!.plate}</strong><div><strong>{vehicleLabel(committed!.vehicle[0]!)}</strong><span className="identity-muted">{vehicleYears(committed!.vehicle[0]!)}</span></div></div>:line('vehicle',value.vehicle[0]??emptyVehicle(),0)}
  {value.vehicle.length>1&&<details className="customer-secondary"><summary>Revisar veículos adicionais antigos ({value.vehicle.length-1})</summary>
    <p>Cada Atendimento possui um veículo. Os vínculos anteriores foram preservados para revisão.</p>
    {value.vehicle.slice(1).map((row,index)=><div className="legacy-vehicle-reference" key={index}><span>{[row.text,row.plate].filter(Boolean).join(' · ')||'Veículo não identificado'}</span><button type="button" disabled={disabled} onClick={()=>remove('vehicle',index+1)}>Retirar vínculo</button></div>)}
  </details>}
 </section>
 <section aria-label={titles.payer}><header><strong>Pagamento</strong>{value.payer.filter(row=>row.id||row.text.trim()).length>1&&<span className="mixed-payers">Misto</span>}</header>
 {(value.payer.length?value.payer:[{id:null,text:''} as CustomerReference]).map((row,index)=><div className="payer-reference" key={index}>
   <label>Quem irá pagar?<select aria-label={'Tipo de pagante '+(index+1)} value={row.payerType??''} disabled={disabled} onChange={e=>{
     const type=e.target.value as CustomerReference['payerType'];const next={...row};if(type)next.payerType=type;else delete next.payerType
     update('payer',index,next)
   }}><option value="">Não informado</option>{payerTypes.map(type=><option key={type}>{type}</option>)}</select></label>
   <div><label className="customer-field-label">Nome / Pagante</label>{(!row.payerType&&!row.id&&!row.text.trim())?<input aria-label="Pagador" disabled placeholder="Selecionar entidade"/>:line('payer',row,index)}</div>
 </div>)}
 <button type="button" disabled={disabled||!value.payer.some(r=>r.payerType||r.id||r.text.trim())} onClick={()=>add('payer')}>+ Adicionar pagante</button>
 </section>
 {identity&&<dialog className="customer-record-dialog identity-modal" ref={identityDialog} aria-label={identity.mode==='choice'?'Editar ou trocar '+(identity.kind==='vehicle'?'veículo':'entidade'):identity.kind==='vehicle'?(identity.mode==='edit'?'Editar veículo':'Trocar veículo'):identity.mode==='edit'?'Editar cadastro selecionado':'Trocar entidade'} onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}} onCancel={e=>{e.preventDefault();if(identity.mode==='choice')setIdentity(null)}}>
  {identity.mode==='choice'?<>
   <header><h3>{identity.kind==='vehicle'?'Veículo':'Entidade'}</h3><button type="button" aria-label="Cancelar" onClick={()=>setIdentity(null)}>×</button></header>
   <p>Você quer corrigir este cadastro ou vincular outro ao Atendimento?</p>
   <div className="identity-choice"><button type="button" onClick={()=>setIdentity({...identity,mode:'edit'})}>{identity.kind==='vehicle'?'Editar este veículo':'Editar esta entidade'}</button><button type="button" onClick={()=>setIdentity({...identity,mode:'replace'})}>{identity.kind==='vehicle'?'Trocar de veículo':'Trocar de entidade'}</button></div>
   {identity.kind==='person'&&groups.length>1&&<button type="button" onClick={()=>{if(window.confirm('Retirar somente o vínculo desta pessoa e dos seus contatos deste Atendimento?')){const group=groups.find(g=>g.key===identity.key);if(group)remove('person',group.index,group.key);setIdentity(null)}}}>Remover pessoa do Atendimento</button>}
  </>:identity.kind==='vehicle'?<VehicleModal key={identity.mode} original={identity.row} mode={identity.mode} persisted={!!committed} saveState={saveState} saveError={saveError} onDiscard={discardModal} onClose={()=>setIdentity(null)} onConfirm={row=>update('vehicle',0,row)}/>:identity.mode==='edit'?<EntityEditModal key={identity.key} person={identity.person} contacts={groups.find(g=>g.key===identity.key)?.contacts.map(c=>c.contact)??[]} onClose={()=>setIdentity(null)} onSaved={(record,added,removed)=>editSavedPerson(identity.key,record,added,removed)}/>:<EntitySwapModal cadastralOnly={!!principal} key={identity.key} original={identity.person} persisted={!!committed} saveState={saveState} saveError={saveError} onDiscard={discardModal} onClose={()=>setIdentity(null)} onConfirm={(person,contacts)=>replacePerson(identity.key,person,contacts)}/>}
 </dialog>}
 {editing&&<dialog className="customer-record-dialog" onKeyDown={e=>e.stopPropagation()} ref={dialog} aria-label="Editar cadastro selecionado" onClose={()=>setEditing(null)}><EntityEditor key={editing.id} record={editing} onClose={()=>setEditing(null)} onSaved={record=>{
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
 return <div className="smart-row"><span className={'reference-state '+state} role="img" aria-label={labels[state]} title={labels[state]}>{row.id?'✓':invalid?'⊗':suggestions.length?'⚠':'?'}</span><div className="smart-main"><div className="smart-fields">
 {kind==='vehicle'?<div className="smart-free vehicle-fields">
   <label>Placa<input aria-label="Placa" placeholder="ABC1D23" value={row.plate??''} disabled={disabled}
     maxLength={7} autoCapitalize="characters" onFocus={()=>setFocused(true)} onBlur={()=>setTimeout(()=>setFocused(false),150)} onChange={e=>changeVehicle({...row,plate:e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'')})}/></label>
   <div className="vehicle-model-fields"><VehicleIdentityFields row={row} onChange={changeVehicle} disabled={disabled} onFocus={()=>setFocused(true)} onBlur={()=>setTimeout(()=>setFocused(false),150)}/></div>
   <div className="smart-years"><VehicleYear label="Ano de fabricação" year={row.fabricationYear} disabled={disabled} onChange={year=>changeVehicle({...row,fabricationYear:year,modelYear:validModelYear(year,row.modelYear)?row.modelYear:null})}/><ModelYearChoice fabrication={row.fabricationYear} year={row.modelYear} disabled={disabled} onChange={year=>changeVehicle({...row,modelYear:year})}/></div>
 </div>:row.id||locked?<span className={locked?'identity-contact-value':'smart-locked'}>{(kind==='contact'?formatPhoneDisplay(row.text):row.text)||(kind==='contact'?'Telefone não informado':'')}{row.ownershipEndedAt&&<small> · titularidade encerrada</small>}</span>:<div className="smart-free"><input aria-label={kind==='contact'?'Telefone':kind==='payer'?'Pagador':'Pessoa de referência'} inputMode={kind==='contact'?'tel':'text'} placeholder={kind==='contact'?'Telefone':kind==='payer'?'Selecionar entidade':'Nome informado'} value={kind==='contact'&&!focused?formatPhoneDisplay(row.text):row.text} maxLength={250} disabled={disabled} onFocus={()=>setFocused(true)} onBlur={()=>setTimeout(()=>setFocused(false),150)} onChange={e=>onChange({...row,text:e.target.value})}/></div>}

 {kind==='contact'&&<button type="button" disabled={disabled||!onMessage||!/^\+[1-9]\d{7,14}$/.test(row.text.replace(/[\s().-]/g,''))} aria-label="Escrever mensagem opcional" title="Abrir conversa para o telefone salvo com + e DDI; nenhum envio automático" onClick={()=>onMessage?.(null)}><WorkspaceIcon name="conversas"/></button>}
 {!locked&&(row.id&&kind==='contact'?<button type="button" aria-label="Retirar telefone deste Atendimento" disabled={disabled} onClick={onRemove}>×</button>:row.id&&kind!=='vehicle'?<button type="button" aria-label="Editar cadastro selecionado" disabled={disabled||editing} onClick={()=>void editRecord()}>✎</button>:kind!=='vehicle'?<button type="button" aria-label="Remover linha" disabled={disabled} onClick={onRemove}>×</button>:null)}
 </div>{!locked&&!row.id&&focused&&suggestions.length>0&&<div className="smart-suggestions">{suggestions.map(r=><button key={r.id} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{onChange({id:r.id,text:r.text,...(kind==='contact'?{entityId:r.entityId,...(row.email!==undefined?{email:row.email}:{})}:{}),...(kind==='vehicle'?{brand:r.brand,model:r.model,plate:r.plate,fabricationYear:r.fabricationYear,modelYear:r.modelYear}:{})})}}>{kind==='contact'?formatPhoneDisplay(r.text):r.text||formatPhoneDisplay(r.displayPhone??'')}{r.plate?' · '+r.plate:''}{r.ownerName&&<span aria-hidden="true"> · {r.ownerName}</span>}</button>)}</div>}{error&&<p role="alert">{error}</p>}</div>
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
function EntityEditModal({person,contacts,onClose,onSaved}:{person:CustomerReference;contacts:CustomerReference[];onClose:()=>void;onSaved:(r:EntityRecord,added:string[],removed:Set<string>)=>void}){
 const [removed,setRemoved]=useState<Set<string>>(()=>new Set())
 const [loadedEntity,setLoadedEntity]=useState<EntityRecord|null>(null)
 const [selectedNew,setSelectedNew]=useState<string[]>([])
 return <><p className="identity-muted">Corrige o cadastro existente. Os telefones com histórico do WhatsApp mantêm sua identidade.</p>
 {!!contacts.filter(c=>c.id).length&&<details><summary>Contatos vinculados a este Atendimento</summary>{contacts.filter(c=>c.id).map(c=><label key={c.id} className="identity-contact-checkbox"><input type="checkbox" checked={!removed.has(c.id!)} onChange={e=>setRemoved(previous=>{const next=new Set(previous);if(e.target.checked)next.delete(c.id!);else next.add(c.id!);return next})}/>{formatPhoneDisplay(c.text)||'Telefone não informado'}</label>)}<small>Desmarcar retira somente o vínculo desta ficha ao salvar.</small></details>}
 {!!loadedEntity?.contacts.some(c=>!contacts.some(n=>n.id===c.id))&&<details><summary>Vincular outros contatos já cadastrados</summary>{loadedEntity.contacts.filter(c=>!contacts.some(n=>n.id===c.id)).map(c=><label key={c.id} className="identity-contact-checkbox"><input type="checkbox" checked={selectedNew.includes(c.id)} onChange={e=>setSelectedNew(previous=>e.target.checked?[...previous,c.id]:previous.filter(id=>id!==c.id))}/>{formatPhoneDisplay(c.text)||'Telefone não informado'}</label>)}</details>}
 <EntityEditor record={{id:person.id!,kind:'entity',text:person.text,revision:0}} onClose={onClose} onLoaded={setLoadedEntity} onSaved={(r,added)=>onSaved(r,[...added,...selectedNew],removed)}/></>
}
function EntitySwapModal({cadastralOnly,onDiscard,original,persisted,saveState,saveError,onClose,onConfirm}:{cadastralOnly:boolean;original:CustomerReference;persisted:boolean;saveState:SaveState;saveError:string;onDiscard:()=>void;onClose:()=>void;onConfirm:(person:CustomerReference,contacts:CustomerReference[])=>void}){
 const [person,setPerson]=useState<CustomerReference>({id:null,text:''}),[contact,setContact]=useState<CustomerReference>({id:null,text:''})
 const [error,setError]=useState(''),[loading,setLoading]=useState(false),[phones,setPhones]=useState<EntityContact[]>([])
 const {submitted,pending,commit}=useConfirmedModal(persisted,saveState,onClose)
 const selection=useRef(0)
 async function selectPerson(next:CustomerReference){
  const token=++selection.current
  setPerson(next);if(next.id!==person.id){setContact({id:null,text:''});setPhones([])}setError('');setLoading(!!next.id)
  if(!next.id)return
  try{const entity=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(next.id));if(token!==selection.current)return
   const options=entity.contacts.filter(c=>!c.ownershipEndedAt&&(cadastralOnly||c.text.trim()&&c.whatsapp.state!=='conflict'))
   setPhones(options);if(options.length===1){const c=options[0]!;setContact({id:c.id,text:c.text,entityId:entity.id})}
  }catch(e){if(token===selection.current)setError((e as Error).message)}finally{if(token===selection.current)setLoading(false)}
 }
 async function selectContact(next:CustomerReference){
  setError('')
  if(next.entityId&&person.id&&person.id!==next.entityId){setError('Este telefone pertence a outra entidade. Selecione o titular correto.');return}
  setContact(next)
  if(next.entityId&&!person.id){
   const token=++selection.current;setLoading(true)
   try{const entity=await api<EntityRecord>('/api/customer-records/'+encodeURIComponent(next.entityId));if(token===selection.current){setPerson({id:entity.id,text:entity.text});setPhones(entity.contacts.filter(c=>!c.ownershipEndedAt&&(cadastralOnly||c.text.trim()&&c.whatsapp.state!=='conflict')))}}catch(e){if(token===selection.current)setError((e as Error).message)}finally{if(token===selection.current)setLoading(false)}
  }
 }
 function confirm(){
  if(person.id===original.id||contact.entityId===original.id){setError('Para corrigir esta entidade, use Editar. Selecione outra entidade para trocar.');return}
  if(!person.id&&(!contact.text.trim()&&(!cadastralOnly||!person.text.trim()))){setError(cadastralOnly?'Informe nome ou telefone da nova entidade ou selecione um cadastro existente.':'Informe o telefone da nova entidade ou selecione um cadastro existente.');return}
  commit(()=>onConfirm(persisted?{...person,replaceEntity:true}:person,[contact]))
 }
 return <><header><h3>Trocar entidade</h3></header><p className="identity-muted">Vincula outra pessoa ou organização. O cadastro e o histórico de conversas anteriores são preservados.</p>
 <label className="customer-field-label">Nome</label><SmartLine kind="person" row={person} editLinkedVehicle={false} disabled={pending||loading} onChange={next=>void selectPerson(next)} onEdit={()=>setPerson({id:null,text:''})} onRemove={()=>void selectPerson({id:null,text:''})}/>
 {!!person.id&&<button type="button" disabled={pending||loading} onClick={()=>void selectPerson({id:null,text:''})}>Escolher outra entidade</button>}
 <label className="customer-field-label">Contato</label><SmartLine kind="contact" row={contact} editLinkedVehicle={false} disabled={pending||loading} onChange={next=>void selectContact(next)} onEdit={()=>{}} onRemove={()=>setContact({id:null,text:''})}/>
 {phones.length>1&&<div className="identity-choice">{phones.map(c=><button key={c.id} type="button" disabled={pending||loading} onClick={()=>setContact({id:c.id,text:c.text,entityId:person.id})}>{formatPhoneDisplay(c.text)}</button>)}</div>}
 {(error||submitted&&saveState==='error')&&<p role="alert">{error||saveError||'Não foi possível salvar.'}</p>}
 <div className="identity-choice"><button type="button" disabled={pending||loading} onClick={submitted?onDiscard:onClose}>{submitted?'Descartar rascunho':'Cancelar'}</button><button type="button" disabled={pending||loading} onClick={confirm}>{pending?'Salvando…':'Confirmar troca de entidade'}</button></div></>
}
