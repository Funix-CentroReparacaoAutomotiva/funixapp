import {createPortal} from 'react-dom'
import {closureKind,reasonGroups} from '../shared/closure'
import {PhoneWarning} from './PhoneWarning'
import {CustomerLines} from './CustomerLines'
import type {CustomerReferences} from '../shared/customer'
import {participantGroups,contactSelectionKey} from '../shared/customer'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ATENDIMENTO_STAGES } from '../shared/contracts'
import type { Atendimento, AtendimentoInput, DuplicateAtendimento } from '../shared/contracts'
import { api } from './api'
import {Login} from './ui'
import type { RequestFailure } from './api'
import {validVehicleYear} from './vehicle-registration'
import { salesChannels } from '../shared/sales'
import type { SalesContext, SalesStage } from '../shared/sales'

type InlineData = {context:SalesContext;stages:SalesStage[];scheduled:boolean;stageLocked?:boolean;view?:'dados'|'comercial';actionSlot?:HTMLElement|null}
type Draft = AtendimentoInput & {nextContactAt?:string}
const localDateTime = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
import './vehicle-registration.css'

function initialFields(record?: Atendimento, inline?:InlineData): Draft {
  return {
    ...(inline?{nextContactAt:inline.context.nextContactAt?localDateTime.format(new Date(inline.context.nextContactAt)).replace(' ','T'):''}:{}),
    closed:!!record?.closedAt,
    ...(!record?{purpose:'commercial' as const}:{}),
    channel:record?.channel??(record?'':'Balcão'),
    references:record?.references??{person:[{id:null,text:record?.name??''}],contact:[{id:null,text:record?.phone??''}],vehicle:[{id:null,text:record?.vehicle??'',plate:record?.plate??'',fabricationYear:record?.fabricationYear??'',modelYear:record?.modelYear??''}],payer:[]},
    phone: record?.phone ?? '', name: record?.name ?? '', vehicle: record?.vehicle ?? '',
    brand: record?.brand ?? '', model: record?.model ?? '', plate: record?.plate ?? '',
    fabricationYear: record?.fabricationYear ?? (record ? null : ''),
    modelYear: record?.modelYear ?? (record ? null : ''),
    notes: record?.notes ?? '', stage: record?.stage ?? 'novo-lead',
    rejectionReason: record?.rejectionReason ?? '', explicitRefusal: record?.explicitRefusal ?? false,
  }
}

export function AtendimentoForm({ record, conversationId, onSaved, onAutoSaved, onDirty, onBusy, onAuthRequired, onMessage, onOpenExisting, inline }: {
  inline?: InlineData
  record?: Atendimento
  conversationId?:string|null
  onSaved: (record: Atendimento) => void
  onAutoSaved?: (record: Atendimento, contactsChanged: boolean) => void
  onDirty: (dirty: boolean) => void
  onBusy: (busy: boolean) => void
  onMessage?: (id:string)=>void
  onOpenExisting?: (id:string)=>void
  onAuthRequired: () => void
}) {
  const initial = useMemo(() => initialFields(record,inline), [record,inline])
  const [fields, setFields] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [reauth,setReauth]=useState(false)
  const [conflict, setConflict] = useState(false)
  const [duplicates,setDuplicates] = useState<{items:DuplicateAtendimento[];confirmationToken:string}|null>(null)
  const [baseline,setBaseline] = useState(initial)
  const [principal,setPrincipal]=useState(record?.principalIdentity)
  const [phoneWarning,setPhoneWarning]=useState<string[]|null>(null)
  const [identityEditing,setIdentityEditing]=useState(false)
  const [phoneRevisionRequired,setPhoneRevisionRequired]=useState(false)
  const acceptedPhones=useRef<string[]>([])
  const phoneValues=(draft:Draft)=>draft.references
    ?draft.references.contact.filter(c=>!c.id&&c.text.trim()).map(c=>c.text.trim())
    :draft.phone?.trim()?[draft.phone.trim()]:[]
  const finishingIdentity=(target:EventTarget)=>!!principal&&target instanceof HTMLInputElement&&
    (target.inputMode==='tel'||target.getAttribute('aria-label')==='Pessoa de referência')
  function captureWarning(error:RequestFailure,draft:Draft) {
    if(error.code!=='ATYPICAL_CONTACT_PHONE')return false
    setPhoneWarning(phoneValues(draft))
    return true
  }
  const revisionRef=useRef(record?.revision??0)
  const salesRevisionRef=useRef(inline?.context.revision??0)
  const fieldsRef=useRef(fields)
  const inFlight=useRef(false)
  const dirty = JSON.stringify(fields) !== JSON.stringify(baseline)
  const [closing,setClosing]=useState(false)
  const contactPicker=useRef<HTMLInputElement>(null)
  const [causes,setCauses]=useState<string[]>([])
  const [detail,setDetail]=useState('')
  const [notice,setNotice]=useState('')
  const reason=[...causes,...(detail.trim()?['Outros: '+detail.trim()]:[])].join('\n')
  async function transition(stage:Atendimento['stage'],rejectionReason=''){
    if(!record||inFlight.current||dirty||conflict)return
    inFlight.current=true
    setBusy(true);onBusy(true);setFailure('');setNotice('')
    try{
      const saved=await api<Atendimento>('/api/atendimentos/'+record.id,{
        method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:revisionRef.current,stage,rejectionReason})
      })
      revisionRef.current=saved.revision
      const fresh={...fieldsRef.current,stage:saved.stage,closed:!!saved.closedAt,
        rejectionReason:saved.rejectionReason,explicitRefusal:saved.explicitRefusal}
      setFields(fresh);fieldsRef.current=fresh;setBaseline(fresh)
      setClosing(false);setCauses([]);setDetail('')
      setNotice(stage==='rejeitados'?'Encerramento salvo.':'')
      onAutoSaved?.(saved,false)
    }catch(e){
      setFailure((e as Error).message);setConflict((e as RequestFailure).code==='VERSION_CONFLICT')
    }finally{inFlight.current=false;setBusy(false);onBusy(false)}
  }
  fieldsRef.current=fields
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])
  useEffect(()=>{
    if(!inline||!record||dirty||inFlight.current||record.revision<revisionRef.current||inline.context.revision<salesRevisionRef.current)return
    if(record.revision===revisionRef.current&&inline.context.revision===salesRevisionRef.current)return
    revisionRef.current=record.revision;salesRevisionRef.current=inline.context.revision
    const fresh=initialFields(record,inline)
    setBaseline(fresh);fieldsRef.current=fresh;setFields(fresh);setPrincipal(record.principalIdentity)
  },[record,inline,dirty])


  function setDraft(updater:(previous:Draft)=>Draft) {
    setFailure('');setDuplicates(null);setPhoneWarning(null);setPhoneRevisionRequired(false)
    // Marca edição imediatamente para proteger navegação no mesmo evento de input.
    onDirty(true)
    if(!conflict)setFailure('')
    setFields(previous=>{const next=updater(previous);fieldsRef.current=next;return next})
  }
  function discardIdentityDraft() {
    const keys={references:baseline.references,name:baseline.name,phone:baseline.phone,vehicle:baseline.vehicle,brand:baseline.brand,model:baseline.model,plate:baseline.plate,fabricationYear:baseline.fabricationYear,modelYear:baseline.modelYear}
    setDraft(previous=>({...previous,...keys}))
  }
  function update<K extends keyof Draft>(name: K, value: Draft[K]) {
    setDraft(previous=>({...previous,[name]:value}))
  }
  // Um PATCH por vez. A revisão usada é a última confirmada pelo servidor.
  // Edições novas durante o PATCH permanecem no rascunho e são enviadas depois.
  async function persistEdit() {
    if (!record || inFlight.current || conflict || reauth || !dirty || phoneWarning || phoneRevisionRequired) return
    const snapshot=fieldsRef.current
    if (!validVehicleYear(snapshot.fabricationYear??'') ||
        !validVehicleYear(snapshot.modelYear??'')) return
    inFlight.current=true
    setBusy(true);onBusy(true);setFailure('')
    try {
      const {nextContactAt,...identityFields}=snapshot
      const patch={...identityFields,stage:undefined,rejectionReason:undefined,explicitRefusal:undefined,...(acceptedPhones.current.length?{confirmedPhones:acceptedPhones.current}:{}),channel:snapshot.channel!==baseline.channel?snapshot.channel:undefined,
        closed:snapshot.closed!==baseline.closed?snapshot.closed:undefined,revision:revisionRef.current}
      let saved:Atendimento
      if(inline){
        const result=await api<{record:Atendimento;context:SalesContext}>(`/api/erp/sales/records/${encodeURIComponent(record.id)}/data`,{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({record:patch,contextRevision:salesRevisionRef.current,nextContactAt:nextContactAt===baseline.nextContactAt?undefined:nextContactAt?new Date(nextContactAt+'-03:00').toISOString():null})
        })
        saved=result.record;salesRevisionRef.current=result.context.revision
      }else saved=await api<Atendimento>(`/api/atendimentos/${encodeURIComponent(record.id)}${conversationId?'?conversa='+encodeURIComponent(conversationId):''}`,{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)
      })
      revisionRef.current=saved.revision
      setPrincipal(saved.principalIdentity)
      const identity={references:saved.references,name:saved.name,phone:saved.phone,vehicle:saved.vehicle,brand:saved.brand,model:saved.model,plate:saved.plate,fabricationYear:saved.fabricationYear,modelYear:saved.modelYear}
      const canonical=saved.references?{...snapshot,...identity}:snapshot
      const current=fieldsRef.current
      const referencesUnchanged=JSON.stringify(current.references)===JSON.stringify(snapshot.references)
      let next=referencesUnchanged&&saved.references?{...current,...identity}:current
      if(!referencesUnchanged&&next.references&&saved.references){
        const acknowledged=snapshot.references?.contact.find(c=>c.makePrimary)?.id
        const actual=new Map(saved.references.contact.map(c=>[c.id,c]))
        const entityCommand=snapshot.references?.person.find(p=>p.makePrincipalEntity)?.id
        const principalEntity=saved.references.person.find(p=>p.principalEntity)?.id
        const person=next.references.person.map(({makePrincipalEntity,principalEntity:_principal,...draftPerson})=>({
          ...draftPerson,...(makePrincipalEntity&&draftPerson.id!==entityCommand?{makePrincipalEntity}:{}),
          ...(principalEntity&&draftPerson.id===principalEntity?{principalEntity:true as const}:{}),
        }))
        next={...next,references:{...next.references,person,contact:next.references.contact.map(contact=>{
          const savedContact=contact.id?actual.get(contact.id):undefined
          const {makePrimary,legacyPrimary:_legacyPrimary,primaryContact:_primaryContact,primaryEligible:_primaryEligible,...draftContact}=contact
          return {...draftContact,
            ...(makePrimary&&contact.id!==acknowledged?{makePrimary}:{}),
            ...(savedContact?.primaryContact?{primaryContact:true as const}:{}),
            ...(savedContact?.legacyPrimary?{legacyPrimary:true as const}:{}),
            ...(savedContact?.primaryEligible?{primaryEligible:true as const}:{})}
        })}}
      }
      const currentVehicle=current.references?.vehicle[0]
      const savedVehicle=saved.references?.vehicle[0]
      if(!referencesUnchanged&&current.references&&currentVehicle?.editVehicle&&savedVehicle?.id&&
          savedVehicle.id===currentVehicle.id&&savedVehicle.id===snapshot.references?.vehicle[0]?.id&&
          snapshot.references?.vehicle[0]?.editVehicle){
        next={...next,references:{...current.references,vehicle:[
          {...currentVehicle,vehicleRevision:savedVehicle.vehicleRevision},...current.references.vehicle.slice(1)
        ]}}
      }
      const pending=JSON.stringify(next)!==JSON.stringify(canonical)
      setBaseline(canonical)
      fieldsRef.current=next
      setFields(next)
      onDirty(pending)
      onAutoSaved?.(saved,contactSelectionKey(saved.references?.contact)!==contactSelectionKey(baseline.references?.contact))
    } catch(cause) {
      const error=cause as RequestFailure
      if(captureWarning(error,snapshot))return
      setFailure(error.code==='VERSION_CONFLICT'
        ? 'Conflito: este Atendimento foi atualizado em outra aba. Suas alterações permanecem aqui. Copie os dados antes de reabrir.'
        : 'Não foi possível salvar automaticamente. Suas alterações permanecem no formulário. '+error.message)
      setConflict(error.code==='VERSION_CONFLICT')
      if(error.status===401){if(inline)setReauth(true);else onAuthRequired()}
    } finally {inFlight.current=false;setBusy(false);onBusy(false)}
  }
  useEffect(()=>{
    if(!record || !dirty || conflict || failure || busy || reauth || identityEditing || phoneWarning || phoneRevisionRequired)return
    const timer=window.setTimeout(()=>{void persistEdit()},750)
    return()=>window.clearTimeout(timer)
    // A atualização do baseline após uma resposta aciona nova gravação se houve digitação durante o PATCH.
  },[fields,baseline,record?.id,conflict,failure,busy,reauth,identityEditing,phoneWarning,phoneRevisionRequired])

  async function createAtendimento(confirmationToken?:string) {
    if (busy || conflict) return
    const snapshot=fieldsRef.current
    if (!validVehicleYear(snapshot.fabricationYear ?? '') || !validVehicleYear(snapshot.modelYear ?? '')) {setFailure('Informe anos válidos com quatro dígitos ou deixe os campos vazios.'); return}
    setBusy(true); onBusy(true); setFailure('')
    try {
      const saved = await api<Atendimento>('/api/atendimentos', {
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...snapshot,...(acceptedPhones.current.length?{confirmedPhones:acceptedPhones.current}:{}),...(confirmationToken?{duplicateConfirmation:confirmationToken}:{})})
      })
      setDuplicates(null);onDirty(false);onSaved(saved)
    } catch (cause) {
      const error=cause as RequestFailure
      if(captureWarning(error,snapshot))return
      if(error.code==='ATENDIMENTO_DUPLICATE_REVIEW'&&error.candidates?.length&&error.confirmationToken){
        setDuplicates({items:error.candidates,confirmationToken:error.confirmationToken})
      } else {
        setFailure(error.message)
      }
      if(error.status===401)onAuthRequired()
    } finally {setBusy(false);onBusy(false)}
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if(record){await persistEdit();return}
    await createAtendimento()
  }
  return <>{reauth&&<section className="commercial-reauth"><p>Entre novamente. Suas alterações foram preservadas.</p><Login session={{authenticated:false,configured:true}} error="" refresh={()=>{}} onSession={()=>{setReauth(false);setFailure('')}}/></section>}<form className={'at-form'+(inline?' at-form-inline':'')} onSubmit={save} inert={reauth}
    onFocusCapture={event=>{if(finishingIdentity(event.target))setIdentityEditing(true)}}
    onBlurCapture={event=>{if(finishingIdentity(event.target))setIdentityEditing(false)}} data-save-state={failure||conflict?'error':busy?'saving':dirty?'pending':'saved'} aria-label={record ? 'Editar Atendimento' : 'Novo Atendimento'}>
    <div className="at-form-scroll">{!inline&&<p className="at-form-hint">Comece com as informações disponíveis. Nenhum cadastro completo é obrigatório.</p>}
      {phoneWarning&&<PhoneWarning onRevise={()=>{setPhoneWarning(null);setPhoneRevisionRequired(true)}} onAccept={()=>{
        acceptedPhones.current=[...new Set([...acceptedPhones.current,...phoneWarning])]
        setPhoneWarning(null);setPhoneRevisionRequired(false)
        if(!record)void createAtendimento()
      }}/>}
      {inline?.view!=='comercial'&&<section className="attendance-data-section"><h3 style={{display:'flex',alignItems:'center',gap:8}}><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="18" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1" fill="white"/><path d="M9 11h6M9 15h6M9 18h4"/></svg>Atendimento</h3><div className="at-field acquisition-card">{record?.displayNumber&&<div className="attendance-id"><span>Identificação</span><strong>{record.displayNumber}</strong></div>}<label htmlFor="at-channel">Origem</label><select id="at-channel" value={fields.channel??''} disabled={busy} onChange={event=>update('channel',event.target.value)}>
          <option value="">A definir</option>{[...new Set([...salesChannels.filter(channel=>channel!=='Recorrência'),fields.channel??''])].filter(Boolean).map(channel=><option key={channel}>{channel}</option>)}
        </select></div></section>}
      {inline?.view!=='comercial'&&<CustomerLines principal={principal} onDiscard={discardIdentityDraft} committed={record?baseline.references:undefined} saveState={failure||conflict||phoneRevisionRequired?'error':busy?'saving':dirty?'pending':'saved'} saveError={failure} editableVehicleId={record?baseline.references?.vehicle[0]?.id:undefined} value={fields.references!} disabled={busy&&!record} onMessage={record?async(cid,index)=>{if(dirty||busy){setFailure('Aguarde o salvamento antes de abrir a conversa.');return}void cid;try{const result=await api<{conversationId:string}>(`/api/atendimentos/${record.id}/prepare-conversation`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contactIndex:index,revision:revisionRef.current})});onMessage?.(result.conversationId)}catch(e){setFailure((e as Error).message)}}:undefined} onChange={(references:CustomerReferences)=>setDraft(previous=>({...previous,references,name:references.person[0]?.text??'',phone:participantGroups(references).groups[0]?.contacts[0]?.contact.text??'',vehicle:references.vehicle[0]?.text??'',brand:references.vehicle[0]?.brand??'',model:references.vehicle[0]?.model??'',plate:references.vehicle[0]?.plate??'',fabricationYear:references.vehicle[0]?.fabricationYear??'',modelYear:references.vehicle[0]?.modelYear??''}))}/>}
      <section className="at-customer-context" aria-label="Dados comerciais">
        


        {record&&inline?.view!=='dados'&&!inline?.stageLocked&&<fieldset disabled={busy||dirty||conflict}>
          {fields.stage==='rejeitados'?<>
            <strong>Finalizado</strong>
            <p style={{whiteSpace:'pre-line'}}>{fields.rejectionReason}</p>
            <button type="button" onClick={()=>void transition('em-negociacao')}>Retornar à negociação</button>
          </>:<>
            {inline?.view==='comercial'&&<div className="current-stage-title"><strong>{inline.stages.find(s=>s.id===fields.stage)?.label}</strong></div>}<div role="group" aria-label="Selecionar etapa" style={{display:'flex',alignItems:'center',gap:0}}>
              {(inline?.stages??ATENDIMENTO_STAGES.map(s=>({id:s.id,label:s.name}))).filter(s=>s.id!=='rejeitados').map((s,i,stages)=><button key={s.id} type="button" title={s.label} aria-label={s.label} aria-pressed={fields.stage===s.id} onClick={()=>{if(fields.stage!==s.id)void transition(s.id as Atendimento['stage'])}} style={{flex:1,minWidth:0,minHeight:44,padding:0,border:0,background:'transparent',display:'grid',placeItems:'center',position:'relative',gridTemplateRows:'24px 32px'}}>
                <span aria-hidden="true" style={{position:'absolute',top:11,height:2,background:`linear-gradient(to right, ${i<=stages.findIndex(x=>x.id===fields.stage)?'#25466b':'#dce2ea'} 0 50%, ${i<stages.findIndex(x=>x.id===fields.stage)?'#25466b':'#dce2ea'} 50% 100%)`,left:i===0?'50%':0,right:i===stages.length-1?'50%':0}}/>
                <span aria-hidden="true" style={{zIndex:1,width:fields.stage===s.id?18:12,height:fields.stage===s.id?18:12,borderRadius:'50%',background:i<=stages.findIndex(x=>x.id===fields.stage)?'#25466b':'#fff',border:'2px solid '+(i<=stages.findIndex(x=>x.id===fields.stage)?'#25466b':'#b8c5d5'),boxShadow:fields.stage===s.id?'0 0 0 5px #e5ebf3':'none'}}/>
                <span style={{fontSize:11,lineHeight:1.15,fontWeight:fields.stage===s.id?650:400,textAlign:'center',color:fields.stage===s.id?'#25466b':'#526174'}}>{s.label}</span>
              </button>)}
            </div>
            {inline?.view==='comercial'?(inline.actionSlot&&createPortal(<fieldset className="commercial-close-controls" disabled={busy||dirty||conflict}>            <button type="button" onClick={()=>setClosing(!closing)}>{closing?'Cancelar':'Encerrar'}</button>
            {closing&&<>
              {reasonGroups.map(group=><fieldset key={group.kind+group.name}><legend>{group.name}</legend>
                {group.items.map(item=><label key={item}><input type="checkbox" checked={causes.includes(item)}
                  onChange={e=>setCauses(e.target.checked?[...causes,item]:causes.filter(c=>c!==item))}/>{item}</label>)}
              </fieldset>)}
              <label>Outros<input value={detail} maxLength={1500} onChange={e=>setDetail(e.target.value)}/></label>
              {!closureKind(reason)&&<p>Selecione motivos compatíveis. Outros exige um motivo categorizado.</p>}
              <button type="button" disabled={!closureKind(reason)} onClick={()=>void transition('rejeitados',reason)}>
                Confirmar encerramento
              </button>
            </>}
</fieldset>,inline.actionSlot)):<>            <button type="button" onClick={()=>setClosing(!closing)}>{closing?'Cancelar':'Encerrar'}</button>
            {closing&&<>
              {reasonGroups.map(group=><fieldset key={group.kind+group.name}><legend>{group.name}</legend>
                {group.items.map(item=><label key={item}><input type="checkbox" checked={causes.includes(item)}
                  onChange={e=>setCauses(e.target.checked?[...causes,item]:causes.filter(c=>c!==item))}/>{item}</label>)}
              </fieldset>)}
              <label>Outros<input value={detail} maxLength={1500} onChange={e=>setDetail(e.target.value)}/></label>
              {!closureKind(reason)&&<p>Selecione motivos compatíveis. Outros exige um motivo categorizado.</p>}
              <button type="button" disabled={!closureKind(reason)} onClick={()=>void transition('rejeitados',reason)}>
                Confirmar encerramento
              </button>
            </>}
</>}
          </>}
        </fieldset>}
        {inline&&inline.view!=='dados'&&<div className="next-contact-block"><button type="button" className="next-contact-card" onClick={()=>{const picker=contactPicker.current;if(picker){try{picker.showPicker()}catch{picker.focus();picker.click()}}}}><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M12 13v4l3 1"/></svg><span><small className={!fields.nextContactAt?'contact-unset-label':undefined}>Próximo contato</small>{fields.nextContactAt&&<strong className={fields.nextContactAt&&fields.nextContactAt<localDateTime.format(new Date()).replace(' ','T')?'contact-overdue':''}>{fields.nextContactAt?(fields.nextContactAt<localDateTime.format(new Date()).replace(' ','T')?'Atrasado · ':fields.nextContactAt.slice(0,10)===localDateTime.format(new Date()).slice(0,10)?'Hoje · ':'')+fields.nextContactAt.slice(0,10).split('-').reverse().join('/')+' às '+fields.nextContactAt.slice(11,16):''}</strong>}</span><b>{fields.nextContactAt?'Alterar':'Definir'}</b><span aria-hidden="true">›</span></button><input ref={contactPicker} className="native-contact-picker" aria-label="Data e horário do próximo contato" type="datetime-local" value={fields.nextContactAt??''} onChange={e=>update('nextContactAt',e.target.value)}/></div>}
        {notice&&<p role="status">{notice}</p>}
        {!inline&&<div className="at-field"><label htmlFor="at-notes">Anotações</label><textarea id="at-notes" value={fields.notes} onChange={event => update('notes', event.target.value)} maxLength={8000} rows={3} disabled={busy && !record} /></div>}
      </section>
      {record && !inline && <p className="at-technical-id">ID técnico: {record.id}</p>}
      {failure && <p className="form-error" role="alert">{failure}</p>}
    </div>
    {duplicates&&<section className="at-duplicate-review" role="alert" aria-label="Possível Atendimento duplicado">
      <strong>Já existe Atendimento em aberto para este contato</strong>
      <p>Confira os registros abaixo. A placa é igual ou está ausente em pelo menos uma ficha.</p>
      <div className="at-duplicate-items">{duplicates.items.map(item=><div key={item.id} className="at-duplicate-item">
        <div><strong>{item.name||'Pessoa não informada'}</strong><small>{[item.vehicle,item.plate||'Placa não informada'].filter(Boolean).join(' · ')}</small></div>
        <button type="button" disabled={busy} onClick={()=>onOpenExisting?.(item.id)}>Abrir existente</button>
      </div>)}</div>
      <p>Você realmente deseja criar um novo Atendimento?</p>
      <div className="at-duplicate-actions">
        <button type="button" disabled={busy} onClick={()=>setDuplicates(null)}>Voltar ao formulário</button>
        <button type="button" className="at-duplicate-confirm" disabled={busy} onClick={()=>void createAtendimento(duplicates.confirmationToken)}>{busy?'Criando…':'Criar novo mesmo assim'}</button>
      </div>
    </section>}
    <footer className="at-form-footer"><span aria-live="polite">{conflict?'Conflito de edição':failure?'Falha ao salvar':busy?'Salvando…':record?(dirty?'Alterações pendentes':''):'Preenchimento progressivo'}</span>{(!inline||!!failure)&&<button type="submit" className="primary-btn" disabled={busy || conflict || (Boolean(record) && !dirty)}>{busy?'Salvando…':record?'Salvar agora':'Criar Atendimento'}</button>}</footer>
  </form></>
}
