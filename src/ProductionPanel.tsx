import AcquisitionComponents from './erp/AcquisitionComponents'
import {ExperienceFinancePanel} from './ExperienceFinancePanel'
import {useEffect, useEffectEvent, useRef, useState} from 'react'
import type {FormEvent} from 'react'
import type {CustomerReference} from '../shared/customer'
import {entryPurposeLabels} from '../shared/entry-inspection'
import {deliveryDateLabel} from '../shared/delivery-date'
import {budgetLifecycleLabels, scheduledEntryLabel} from '../shared/production'
import type {ProductionBudget, ProductionOverview} from '../shared/production'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import './production.css'

const label = (ref: CustomerReference) => [ref.text, ref.plate].filter(Boolean).join(' · ')
const budgetLabel = (budget: ProductionBudget) => budget.documentNumber ?? 'Orçamento ' + budget.label
const formatEvent = (iso: string) => new Date(iso).toLocaleString('pt-BR', {
  timeZone:'America/Sao_Paulo', dateStyle:'short', timeStyle:'short',
})

export function ProductionPanel({at,onBusy,onAuthRequired,onOpenBudget,onScheduleSaved,onExperienceScheduled}: {
  at: string
  onBusy: (busy: boolean) => void
  onAuthRequired: () => void
  onOpenBudget: (id: string) => void
  onScheduleSaved: () => void
  onExperienceScheduled?: (id:string)=>void
}) {
  const base='/api/atendimentos/'+encodeURIComponent(at)
  const [data,setData]=useState<ProductionOverview|null>(null)
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [notice,setNotice]=useState('')
  const [editing,setEditing]=useState(false)
  const [entryDate,setEntryDate]=useState(''), [entryTime,setEntryTime]=useState(''), [delivery,setDelivery]=useState('')
  const [selections,setSelections]=useState({customer:'',vehicle:'',payer:''})
  const [direct,setDirect]=useState(false)
  const request=useRef(crypto.randomUUID())
  const [budgetIds,setBudgetIds]=useState<string[]>([])
  const locked=useRef(false)
  const requireAuth=useEffectEvent(onAuthRequired)

  useEffect(()=>{
    const controller=new AbortController()
    api<ProductionOverview>(base+'/experiencia',{signal:controller.signal}).then(setData).catch((cause: RequestFailure)=>{
      if(controller.signal.aborted)return
      setError(cause.message)
      if(cause.status===401)requireAuth()
    })
    return ()=>controller.abort()
  },[base])

  async function run(action: ()=>Promise<void>) {
    if(locked.current)return
    locked.current=true
    setBusy(true);onBusy(true);setError('');setNotice('')
    try {await action()}
    catch(cause) {
      const failure=cause as RequestFailure
      setError(failure.message)
      if(failure.status===401)onAuthRequired()
    } finally {
      setBusy(false);onBusy(false);locked.current=false
    }
  }

  function post<T>(path: string, body: unknown) {
    return api<T>(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  }

  function openSchedule(receive=false) {
    setDirect(receive);request.current=crypto.randomUUID()
    const [date='', time='']=(experience?.scheduledEntry??'').split('T')
    setEntryDate(date)
    setEntryTime(time)
    setDelivery(data?.deliveryDate??'')
    setBudgetIds([])
    setSelections({customer:'',vehicle:'',payer:''})
    setError('');setNotice('');setEditing(true)
  }

  function submitSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!data)return
    const operator=new FormData(event.currentTarget).get('operator')
    const current=data.experience
    const parties=Object.fromEntries(Object.entries(selections)
      .filter(([,selection])=>selection)
      .map(([kind,selection])=>[kind,JSON.parse(selection)]))
    let newExperienceId:string|undefined
    void run(async()=>{
      const schedule={
        parties, budgetIds, scheduledEntry:entryDate?(entryTime?entryDate+'T'+entryTime:entryDate):null, deliveryDate:delivery||null,
        expectedAtendimentoRevision:data.atendimentoRevision, expectedExperienceRevision:current?.revision??null,
      }
      const result=await post<ProductionOverview>(direct?'/entrada':'/agendamento',direct?{schedule,operator,requestId:request.current}:schedule)
      setData(result);onScheduleSaved();setEditing(false);setNotice(direct?'Entrada registrada.':entryDate?'Agendamento confirmado.':'Experiência salva.')
      if(!current)newExperienceId=result.experience?.id
    }).then(()=>{if(newExperienceId)onExperienceScheduled?.(newExperienceId)})
  }

  const experience=data?.experience
  const candidates=data?.budgets.flatMap(budget=>(budget.state==='negotiating'||(!experience&&budget.state==='consented'))?[{...budget,state:budget.state}]:[])??[]
  const people=data?.references.person.filter(ref=>ref.text)??[]
  const customers=people.some(ref=>ref.principalEntity)?people.filter(ref=>ref.principalEntity):people
  const vehicles=data?.references.vehicle.filter(ref=>ref.text||ref.plate)??[]
  const payers=data?.references.payer.filter(ref=>ref.text)??[]
  const fields=[
    {name:'customer', caption:'Cliente', options:customers},
    {name:'vehicle', caption:'Veículo', options:vehicles},
    {name:'payer', caption:'Pagador', options:payers},
  ] as const
  const requiredReferences=customers.length>0 && vehicles.length>0
  const selectionsValid=fields.every(field=>field.name==='payer'||field.options.length<=1||selections[field.name])
  const showSchedule=!!data && !data.lifecycle?.delivered&&data.lifecycle?.status!=='Cancelada'&&(experience||requiredReferences)

  return <section className="production-panel" aria-label="Experiência do Atendimento">
    {error&&<div className="production-feedback"><p className="form-error" role="alert">{error}</p>
      <button type="button" className="fh-filter" disabled={busy} onClick={()=>void run(async()=>setData(await api<ProductionOverview>(base+'/experiencia')))}>Atualizar produção</button>
    </div>}
    {notice&&<p className="at-save-success" role="status">{notice}</p>}
    {!data&&!error&&<p role="status">Carregando experiência…</p>}
    {experience&&<dl className="production-details">
      <div><dt>Cliente</dt><dd>{label(experience.customer)}</dd></div>
      <div><dt>Veículo</dt><dd>{label(experience.vehicle)}</dd></div>
      <div><dt>Pagador</dt><dd>{label(experience.payer)}</dd></div>
      {experience.entryPurpose&&<div><dt>Finalidade da entrada</dt><dd>{entryPurposeLabels[experience.entryPurpose]}</dd></div>}
      <div><dt>Entrada agendada</dt><dd>{scheduledEntryLabel(experience.scheduledEntry)}</dd></div>
      <div><dt>Entrega combinada</dt><dd>{experience.deliveryDate?deliveryDateLabel(experience.deliveryDate):'A combinar'}</dd></div>
    </dl>}
    {experience&&<div className="production-actions production-experience-controls">
      {data?.lifecycle&&<strong>{data.lifecycle.status}</strong>}
      {data?.lifecycle?.status==='Aberta'&&!data.lifecycle.entered&&<button type="button" disabled={busy} className="fh-filter" onClick={()=>{
        if(window.confirm('Cancelar a Experiência antes da entrada? O histórico será preservado.'))void run(async()=>{
          await api('/api/erp/lifecycle/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({experienceId:experience.id,revision:experience.revision})})
          setData(await api<ProductionOverview>(base+'/experiencia'));setEditing(false);onScheduleSaved()
        })
      }}>Cancelar Experiência</button>}
      <strong>{experience.inOperation?'Em operação':'Fora da Oficina'}</strong>
      <a href={'/oficina/experiencias/'+encodeURIComponent(experience.id)+'?aba=dados'}>Consultar experiência na Oficina</a>
    </div>}
    {experience&&<div className="diagnosis-card production-form"><AcquisitionComponents key={experience.id+':'+(data?.budgets.map(b=>b.state).join(',')??'')} experienceId={experience.id}/></div>}
    {experience&&<ExperienceFinancePanel key={experience.id} at={at} experienceId={experience.id} onBusy={onBusy} onAuthRequired={onAuthRequired} refreshKey={data?.budgets.map(b=>b.id+':'+b.state).join('|')}/>}
    {data&&!experience&&!showSchedule&&<p className="at-form-hint">Identifique cliente e veículo na ficha do Atendimento para criar a Experiência.</p>}
    {showSchedule&&!editing&&<button type="button" className="primary-btn" disabled={busy} onClick={()=>openSchedule()}>{experience?'Editar Experiência ou incluir orçamentos':'Agendar'}</button>}
    {showSchedule&&!experience&&!editing&&<button type="button" className="primary-btn" disabled={busy} onClick={()=>openSchedule(true)}>Dar entrada</button>}
    {editing&&data&&<form className="production-form diagnosis-card" aria-label="Agendamento" onSubmit={submitSchedule}>
      {!experience&&fields.map(field=>field.options.length<=1
        ? <p className="at-form-hint" key={field.name}>{field.caption} · {field.options[0]?label(field.options[0]):'O mesmo cliente'}</p>
        : <div className="at-field" key={field.name}>
        <label htmlFor={'production-'+field.name}>{field.caption}</label>
        <select id={'production-'+field.name} required={field.name!=='payer'} value={selections[field.name]} disabled={busy}
          onChange={event=>setSelections(previous=>({...previous,[field.name]:event.target.value}))}>
          <option value="">{field.name==='payer'?'Mesmo cliente':'Selecionar…'}</option>
          {field.options.map((ref,index)=><option key={index} value={JSON.stringify(ref)}>{label(ref)}</option>)}
        </select>
      </div>)}
      {direct?<label className="at-field">Responsável pela entrada
        <input name="operator" required maxLength={120} disabled={busy}/>
      </label>:<>
      <label className="at-field">Data agendada
        <input type="date" required={!experience} value={entryDate} disabled={busy} onChange={event=>setEntryDate(event.target.value)}/>
      </label>
      <label className="at-field">Horário da entrada (opcional, Brasília)
        <input type="time" value={entryTime} disabled={busy||!entryDate} onChange={event=>setEntryTime(event.target.value)}/>
      </label></>}
      <label className="at-field">Entrega combinada (opcional)
        <input type="date" min={entryDate||undefined} value={delivery} disabled={busy} onChange={event=>setDelivery(event.target.value)}/>
      </label>
      {!!candidates.length&&<fieldset disabled={busy}>
        <legend>Orçamentos aceitos pelo cliente</legend>
        {candidates.map(budget=><label className="production-check" key={budget.id}>
          <input type="checkbox" checked={budgetIds.includes(budget.id)} onChange={event=>setBudgetIds(previous=>
            event.target.checked?[...previous,budget.id]:previous.filter(id=>id!==budget.id))}/>
          <span>{budgetLabel(budget)} · {money(budget.total)} · {budgetLifecycleLabels[budget.state]}</span>
        </label>)}
      </fieldset>}
      <div className="production-actions">
        <button className="primary-btn" disabled={busy||(!experience&&!selectionsValid)}>{direct?'Confirmar entrada':experience?'Salvar Experiência':'Confirmar agendamento'}</button>
        <button type="button" className="fh-filter" disabled={busy} onClick={()=>{setEditing(false);setError('')}}>Cancelar</button>
      </div>
    </form>}
    {data&&<section aria-labelledby="production-budgets">
      <h2 id="production-budgets">Orçamentos relacionados</h2>
      {!data.budgets.length&&<p className="at-form-hint">Nenhuma versão emitida.</p>}
      {data.budgets.map(budget=><article className="diagnosis-card production-budget" key={budget.id}>
        <div className="production-actions">
          <button type="button" className="fh-filter" disabled={busy} onClick={()=>onOpenBudget(budget.id)}>{budgetLabel(budget)}</button>
          <strong>{budget.state?budgetLifecycleLabels[budget.state]:'Histórico sem estado registrado'}</strong>
        </div>
        {budget.workOrderNumber&&<button type="button" className="fh-filter" disabled={busy} onClick={()=>onOpenBudget(budget.id)}>Consultar {budget.workOrderNumber}</button>}
        {budget.legacyOrder&&<p className="at-form-hint">OS histórica sem vínculo com Experiência.</p>}
        {budget.state==='consented'&&experience&&<p className="at-form-hint">Aguardando inspeção técnica do supervisor. <a href={'/oficina/experiencias/'+encodeURIComponent(experience.id)+'?aba=oss'}>Consultar na Oficina</a></p>}
        {!!budget.history.length&&<details><summary>Histórico de transições</summary><ul>
          {budget.history.map((event,index)=><li key={index}>
            {budgetLifecycleLabels[event.to]} · {event.origin==='technical'?'Técnica':'Comercial'} · <time dateTime={event.occurredAt}>{formatEvent(event.occurredAt)}</time> · Sessão autenticada
            {event.reason&&<span> · {event.reason}</span>}
          </li>)}
        </ul></details>}
      </article>)}
    </section>}
  </section>
}
