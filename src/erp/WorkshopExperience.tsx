import {useEffect,useRef,useState,type FormEvent} from 'react'
import type {WorkshopPhase} from '../../shared/erp'
import type {ProductionBudget,ProductionOverview} from '../../shared/production'
import type {WorkOrder} from '../../shared/work-order'
import {taskStatuses,type Task} from '../../shared/erp-tasks'
import {deliveryDateLabel} from '../../shared/delivery-date'
import {api,type RequestFailure} from '../api'
import AcquisitionComponents from './AcquisitionComponents'
import {WorkspaceIcon} from './Navigation'
import {TaskCenter} from './TaskCenter'
import {Comments} from './Sales'
import {useAutoRefresh} from './useAutoRefresh'
import {newTask,saveTask,TaskEditor} from './Tasks'
import {displayDay,workshopApi,type PhasePresentation,type YardVehicle} from './workshop-client'
import './workshop-experience.css'

export const experienceTabs = [
  {id:'dados',label:'Dados',icon:'conta'},
  {id:'oss',label:'OSs',icon:'document'},
  {id:'componentes',label:'Componentes',icon:'estoque'},
  {id:'pendencias',label:'Pendências',icon:'tarefas'},
] as const
export type ExperienceTab=typeof experienceTabs[number]['id']
export function experienceTab(value:string|null):ExperienceTab{return experienceTabs.find(tab=>tab.id===value)?.id??'dados'}

type Movement={id:string;happenedAt:string;action:string;note:string|null;operator:string;phase:WorkshopPhase}
type ExperienceIdentity={number:string|null;brand:string;model:string;fabricationYear:string|null;modelYear:string|null;commercialOwner:string}
type VehicleDetails={vehicle:YardVehicle;identity:ExperienceIdentity;phases:PhasePresentation[];events:Movement[]}
const actions={entry:'Registrar entrada',phase:'Alterar fase',block:'Marcar impedimento',unblock:'Liberar impedimento',quality:'Registrar problema de qualidade',departure:'Registrar saída','commercial-close':'Encerrar comercialmente'}
type Action=keyof typeof actions
const stamp=(iso:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(iso))
const pendingTask=(task:Task)=>task.status!=='done'&&task.status!=='approved'

function PhaseTracker({vehicle,phases,events}:VehicleDetails){
  // Only stages actually recorded are marked completed. A justified jump does not
  // manufacture completion of every skipped intermediate stage.
  const visited=new Map<WorkshopPhase,string>()
  for(const event of [...events].reverse())if(['entry','phase','departure'].includes(event.action))visited.set(event.phase,event.happenedAt)
  return <section className="experience-section" aria-label="Andamento do veículo">
    <h2>Andamento do veículo</h2>
    <ol className="experience-tracker">{phases.map(phase=>{
      const current=vehicle.phase===phase.id,seen=phase.id==='scheduled'||visited.has(phase.id)
      const state=current?'current':seen?'done':'pending'
      const skipped=!seen&&!current&&phases.indexOf(phase)<phases.findIndex(item=>item.id===vehicle.phase)
      return <li key={phase.id} className={'erp-phase-'+phase.tone} data-state={state} aria-current={current?'step':undefined}>
        <span className="experience-tracker-dot" aria-hidden="true">{seen&&!current?'✓':current?'●':''}</span>
        <div><strong>{phase.label}</strong><small>{current?'Fase atual':seen?'Concluída':skipped?'Não registrada':'Aguardando'}{visited.has(phase.id)?' · '+stamp(visited.get(phase.id)!):''}</small></div>
      </li>
    })}</ol>
  </section>
}

function ExperienceData({details,reload,onBusy,onAuthRequired}:{details:VehicleDetails;reload:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void}){
  const {vehicle,phases,events}=details
  const [notesVersion,setNotesVersion]=useState(0)
  const [action,setAction]=useState<Action|''>(''),[pending,setPending]=useState(false),[error,setError]=useState('')
  const key=useRef(crypto.randomUUID()),locked=useRef(false)
  const enabled:Action[]=[]
  if(vehicle.phase==='scheduled'&&vehicle.plate)enabled.push('entry')
  if(vehicle.present&&!vehicle.blocked)enabled.push('phase','block')
  if(vehicle.present&&vehicle.blocked)enabled.push('unblock')
  if(vehicle.present)enabled.push('quality')
  if(vehicle.present&&vehicle.phase==='finished'&&!vehicle.blocked)enabled.push('departure')
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked.current||!action)return
    const data=new FormData(event.currentTarget);locked.current=true;setPending(true);onBusy(true);setError('')
    try{
      await workshopApi('/movement',{experienceId:vehicle.experienceId,revision:vehicle.revision,requestId:key.current,action,phase:data.get('phase')??undefined,note:data.get('note'),operator:data.get('operator')})
      setAction('');key.current=crypto.randomUUID();reload()
    }catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
    finally{locked.current=false;setPending(false);onBusy(false)}
  }
  const current=phases.find(item=>item.id===vehicle.phase)
  return <div className="experience-data">
    <section className="experience-section experience-overview" aria-label="Identificação e situação">
      <h2>Dados do veículo</h2>
      <span className={'experience-phase-badge erp-phase-'+(current?.tone??'neutral')}>{current?.label??vehicle.phase}</span>
      {vehicle.blocked&&<strong className="experience-warning">Impedimento ativo</strong>}
      <dl className="experience-fields">
        <div><dt>Veículo</dt><dd>{vehicle.model||'Não informado'}</dd></div>
        <div><dt>Placa</dt><dd>{vehicle.plate||'Pendente'}</dd></div>
        <div><dt>Cliente</dt><dd>{vehicle.customer||'—'}</dd></div>
        <div><dt>Pagador</dt><dd>{vehicle.payer||'—'}</dd></div>
        <div><dt>Ano</dt><dd>{vehicle.year||'—'}</dd></div>
        <div><dt>Situação física</dt><dd>{vehicle.present?'Na oficina':vehicle.departedAt?'Saiu':'Aguardando entrada'}</dd></div>
        <div><dt>Entrada prevista</dt><dd>{displayDay(vehicle.scheduledEntry)} {vehicle.scheduledEntry.slice(11,16)}</dd></div>
        <div><dt>Entrega prevista</dt><dd>{vehicle.deliveryDate?displayDay(vehicle.deliveryDate):'—'}</dd></div>
        {vehicle.enteredAt&&<div><dt>Entrada registrada</dt><dd>{stamp(vehicle.enteredAt)}</dd></div>}
        {vehicle.departedAt&&<div><dt>Saída registrada</dt><dd>{stamp(vehicle.departedAt)}</dd></div>}
      </dl>
      {vehicle.requiresClassification&&<p className="experience-warning" role="status">Cadastro ou vínculo de OS pendente. Confira os dados antes de movimentar.</p>}
    </section>
    <PhaseTracker {...details}/>
    <Comments id={vehicle.atendimentoId} experienceId={vehicle.experienceId} refresh={notesVersion} onSave={()=>setNotesVersion(v=>v+1)}/>
    {enabled.length>0&&<details className="experience-section experience-legacy-control"><summary>Controle físico e exceções</summary>
      <form className="experience-form" onSubmit={submit} onChange={()=>{key.current=crypto.randomUUID()}}>
        <label>Ação<select aria-label="Ação" disabled={pending} value={action} onChange={event=>setAction(event.target.value as Action|'')} required><option value="">Selecione</option>{enabled.map(item=><option key={item} value={item}>{actions[item]}</option>)}</select></label>
        {action==='phase'&&<label>Nova fase<select aria-label="Nova fase" name="phase" required disabled={pending}><option value="">Selecione</option>{phases.filter(item=>!['scheduled','departed',vehicle.phase].includes(item.id)).map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
        {action&&<><label>Responsável<input name="operator" maxLength={120} required disabled={pending}/></label><label>Justificativa ou observação<textarea name="note" maxLength={1000} required={['block','unblock','quality'].includes(action)} disabled={pending}/></label><button className="primary-btn" disabled={pending}>{pending?'Salvando…':'Confirmar'}</button></>}
      </form>{error&&<p role="alert" className="experience-error">{error}</p>}
    </details>}
    <details className="experience-section experience-legacy-control"><summary>Histórico de movimentações</summary>
      {!events.length?<p>Nenhuma movimentação registrada.</p>:<ul className="experience-history">{events.map(item=><li key={item.id}><strong>{actions[item.action as Action]??item.action}</strong><small>{item.operator} · {stamp(item.happenedAt)}</small>{item.note&&<p>{item.note}</p>}</li>)}</ul>}
    </details>
  </div>
}

type OrderEntry={budget:ProductionBudget;revisions:WorkOrder[]}
function ExperienceOrders({vehicle,onBusy,onAuthRequired}:{vehicle:YardVehicle;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void}){
  const base='/api/atendimentos/'+encodeURIComponent(vehicle.atendimentoId)
  const [entries,setEntries]=useState<OrderEntry[]|null>(null),[version,setVersion]=useState(0)
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [rejecting,setRejecting]=useState<string|null>(null),[reason,setReason]=useState('')
  const polling=useAutoRefresh(!busy&&!rejecting)
  const lock=useRef(false)
  const path=(id:string)=>base+'/orcamentos/'+encodeURIComponent(id)
  useEffect(()=>{
    const ctrl=new AbortController()
    void api<ProductionOverview>(base+'/experiencia',{signal:ctrl.signal}).then(async overview=>{
      if(overview.experience?.id!==vehicle.experienceId)throw Error('O vínculo da experiência mudou. Volte ao Pátio e consulte novamente.')
      const linked=overview.budgets.filter(b=>!b.legacyOrder&&(b.workOrderNumber||b.state==='consented'))
      return Promise.all(linked.map(async budget=>({budget,revisions:budget.workOrderNumber?await api<WorkOrder[]>(base+'/orcamentos/'+encodeURIComponent(budget.id)+'/os/revisoes',{signal:ctrl.signal}):[]})))
    }).then(rows=>{if(!ctrl.signal.aborted){setEntries(rows);setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}})
    return()=>ctrl.abort()
  },[base,vehicle.experienceId,version,polling,onAuthRequired])
  async function change(budget:ProductionBudget,kind:'autorizacao-tecnica'|'rejeicao-tecnica'){
    if(lock.current)return
    if(kind==='autorizacao-tecnica'&&!window.confirm('Autorizar tecnicamente o orçamento '+(budget.documentNumber??budget.label)+' e emitir a OS correspondente?'))return
    lock.current=true;setBusy(true);onBusy(true);setError('');setNotice('')
    try {
      if(kind==='autorizacao-tecnica'){
        const order=await api<WorkOrder>(path(budget.id)+'/'+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})})
        setNotice(order.number+' emitida.')
      }else{
        await api(path(budget.id)+'/'+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})})
        setRejecting(null);setReason('');setNotice('Rejeição técnica registrada.')
      }
      setEntries(null);setVersion(v=>v+1)
    }catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
    finally{lock.current=false;setBusy(false);onBusy(false)}
  }
  const pdf=(id:string,rev:number)=>path(id)+'/os'+(rev===1?'':'/revisoes/'+rev)+'/pdf'
  return <section className="experience-section" aria-label="Ordens de serviço">
    <h2>Ordens de serviço</h2>
    {notice&&<p role="status" className="experience-success">{notice}</p>}{error&&<p role="alert" className="experience-error">{error}</p>}
    {!entries&&!error&&<p role="status">Carregando OSs…</p>}
    {entries?.length===0&&<p>Nenhuma OS vinculada ou orçamento consentido para emissão.</p>}
    {entries?.map(({budget,revisions})=>{
      const order=revisions[0],revision=order?.revision??1
      return <article className="experience-order" key={budget.id}>
        <div className="experience-section-heading"><div><h3>{order?.number??'OS a emitir'}</h3><small>{budget.documentNumber??budget.label}</small></div><span className={'experience-order-status '+(order?.cancellation?'cancelled':order?'issued':'waiting')}>{order?.cancellation?'Cancelada':order?'Emitida':'Aguardando autorização'}</span></div>
        {order&&<><div className="experience-order-meta"><span>{order.scope.lines.length} itens</span><span>Entrega {deliveryDateLabel(order.scope.deliveryDate)}</span>{revisions.length>1&&<span>Documento R{String(revision).padStart(2,'0')}</span>}</div>
          <a className="experience-secondary experience-pdf" href={pdf(budget.id,revision)} target="_blank" rel="noopener noreferrer"><WorkspaceIcon name="document"/> Consultar PDF da OS</a>
          {revisions.length>1&&<details><summary>Emissões anteriores</summary>{revisions.slice(1).map(item=><p key={item.revision??1}><a href={pdf(budget.id,item.revision??1)} target="_blank" rel="noopener noreferrer">R{String(item.revision??1).padStart(2,'0')} · {deliveryDateLabel(item.scope.deliveryDate)}</a></p>)}</details>}
        </>}
        {!order&&budget.state==='consented'&&<><p>Orçamento consentido. A autorização técnica é necessária antes da emissão.</p><div className="experience-actions"><button className="primary-btn" disabled={busy||!!rejecting} onClick={()=>void change(budget,'autorizacao-tecnica')}>Emitir OS</button><button className="experience-secondary" disabled={busy||!!rejecting} onClick={()=>{setRejecting(budget.id);setReason('')}}>Rejeitar tecnicamente</button></div></>}
        {rejecting===budget.id&&<form className="experience-form" onSubmit={event=>{event.preventDefault();void change(budget,'rejeicao-tecnica')}}><label>Motivo da rejeição<textarea required minLength={5} maxLength={500} value={reason} onChange={event=>setReason(event.target.value)} disabled={busy}/></label><div className="experience-actions"><button className="primary-btn" disabled={busy||reason.trim().length<5}>Confirmar rejeição</button><button className="experience-secondary" type="button" disabled={busy} onClick={()=>setRejecting(null)}>Cancelar</button></div></form>}
      </article>
    })}
  </section>
}

function ExperienceTasks({vehicle,onAuthRequired,onBusy}:{vehicle:YardVehicle;onAuthRequired:()=>void;onBusy:(busy:boolean)=>void}){
  const [items,setItems]=useState<Task[]|null>(null),[error,setError]=useState(''),[reload,setReload]=useState(0),[editing,setEditing]=useState<Task|null>(null),[busy,setBusy]=useState('')
  useEffect(()=>{const refresh=()=>setReload(v=>v+1);window.addEventListener('funix:task-saved',refresh);return()=>window.removeEventListener('funix:task-saved',refresh)},[])
  useEffect(()=>{const ctrl=new AbortController();void api<{items:Task[]}>('/api/erp/tasks/items',{signal:ctrl.signal}).then(result=>{if(!ctrl.signal.aborted){setItems(result.items.filter(task=>task.atendimentoId===vehicle.atendimentoId));setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}});return()=>ctrl.abort()},[vehicle.atendimentoId,reload,onAuthRequired])
  async function complete(task:Task){if(busy)return;setBusy(task.id);onBusy(true);setError('');try{await saveTask({...task,status:'done'})}catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}finally{setBusy('');onBusy(false)}}
  const remaining=items?.filter(pendingTask)??[],done=items?.filter(task=>!pendingTask(task))??[]
  const render=(task:Task)=> <li key={task.id}><div><strong>{task.title}</strong><small>{[task.owner,task.sector,task.priority].filter(Boolean).join(' · ')||'Sem responsável ou setor'}</small>{task.dueDate&&<small>Prazo: {displayDay(task.dueDate)}</small>}</div>{pendingTask(task)?<div className="experience-task-actions"><button className="experience-secondary" type="button" disabled={!!busy} onClick={()=>setEditing(task)}>Editar</button><button className="experience-secondary" type="button" disabled={!!busy} aria-label={'Concluir '+task.title} onClick={()=>void complete(task)}>Concluir</button></div>:<small>{taskStatuses[task.status]}</small>}</li>
  return <section className="experience-section" aria-label="Pendências da experiência"><div className="experience-section-heading"><h2>Pendências</h2><button className="primary-btn" type="button" onClick={()=>setEditing({...newTask(),atendimentoId:vehicle.atendimentoId,sector:'Oficina'})}>Nova pendência</button></div>
    {error&&<p role="alert" className="experience-error">{error}</p>}{!items&&!error&&<p role="status">Carregando pendências…</p>}{items&&!remaining.length&&<p>Nenhuma pendência em aberto.</p>}
    <ul className="experience-tasks">{remaining.map(render)}</ul>{done.length>0&&<details><summary>Concluídas ({done.length})</summary><ul className="experience-tasks">{done.map(render)}</ul></details>}
    {editing&&<TaskEditor initial={editing} quick includeSector onClose={()=>setEditing(null)} onSaved={()=>setEditing(null)}/>}
  </section>
}

export default function WorkshopExperience({id,tab,onTab,onBack,onBusy,onAuthRequired,openTaskRecord}:{id:string;tab:ExperienceTab;onTab:(tab:ExperienceTab)=>void;onBack:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;openTaskRecord:(id:string)=>boolean|Promise<boolean>}){
  const [details,setDetails]=useState<VehicleDetails|null>(null),[error,setError]=useState(''),[version,setVersion]=useState(0),[busy,setBusy]=useState(false)
  const polling=useAutoRefresh(!busy)
  useEffect(()=>{
    const ctrl=new AbortController()
    void workshopApi<VehicleDetails>('/vehicle?experienceId='+encodeURIComponent(id),undefined,ctrl.signal).then(data=>{if(!ctrl.signal.aborted){setDetails(data);setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}})
    return()=>ctrl.abort()
  },[id,version,polling,onAuthRequired])
  const vehicle=details?.vehicle,identity=details?.identity,scroll=useRef<HTMLElement>(null),title=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{scroll.current?.scrollTo({top:0});title.current?.focus({preventScroll:true})},[tab,id])
  const label=vehicle?.model||identity?.model||'Veículo'
  const model=identity?.brand&&!label.toLocaleLowerCase('pt-BR').includes(identity.brand.toLocaleLowerCase('pt-BR'))?identity.brand+' '+label:label
  const year=[identity?.fabricationYear,identity?.modelYear].filter(Boolean).join('/')||vehicle?.year
  function lock(value:boolean){setBusy(value);onBusy(value)}
  const refresh=()=>setVersion(value=>value+1)
  return <>
    <header className="detail-header experience-header"><button type="button" className="back-detail" aria-label="Voltar ao Pátio" disabled={busy} onClick={onBack}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m11 5-7 7 7 7M4 12h16"/></svg></button>
      <div className="experience-heading"><div className="experience-header-id"><small>{identity?.number??'Oficina · Experiência'}</small>{vehicle&&<strong className="experience-plate">{vehicle.plate||'Placa pendente'}</strong>}</div>
        <h1 ref={title} tabIndex={-1} title={[model,year].filter(Boolean).join(' · ')}>{model}{year?' · '+year:''}</h1>
        {vehicle&&<small className="experience-header-owner" title={identity?.commercialOwner||'Não definido'}>Responsável comercial: {identity?.commercialOwner||'Não definido'}</small>}
      </div>
      {vehicle&&<><TaskCenter recordId={vehicle.atendimentoId} recordLinkLabel="Abrir experiência vinculada" openRecord={taskId=>{if(taskId===vehicle.atendimentoId){if(busy)return false;onTab('pendencias');return true}return openTaskRecord(taskId)}}/></>}
    </header>
    <main className="experience-content" ref={scroll}>
      {error&&<p className="experience-error" role="alert">{error} <button className="experience-secondary" onClick={refresh}>Tentar novamente</button></p>}
      {!details&&!error&&<p role="status">Carregando experiência…</p>}
      {details&&vehicle&&<>
        {tab==='dados'&&<ExperienceData details={details} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/>}
        {tab==='oss'&&<ExperienceOrders vehicle={vehicle} onBusy={lock} onAuthRequired={onAuthRequired}/>}
        {tab==='componentes'&&<section className="experience-section"><AcquisitionComponents experienceId={id} readOnly/></section>}
        {tab==='pendencias'&&<ExperienceTasks vehicle={vehicle} onBusy={lock} onAuthRequired={onAuthRequired}/>}
      </>}
    </main>
    <nav className="workspace-record-pages experience-pages" aria-label="Abas da experiência">{experienceTabs.map(item=><button type="button" key={item.id} aria-current={tab===item.id?'page':undefined} disabled={busy} onClick={()=>onTab(item.id)}><WorkspaceIcon name={item.icon}/><span>{item.label}</span></button>)}</nav>
  </>
}
