import {DeliveryFields} from './DeliveryFields'
import {EntityDirectory} from '../EntityEditor'
import {NoteRevision,type NoteVersions} from './NoteRevision'
import {entryPurposeLabels} from '../../shared/entry-inspection'
import {funnelName,funnelSorts,funnelVehicle,sortFunnelCards,type FunnelSort} from '../../shared/funnel-sort'
import AcquisitionComponents from './AcquisitionComponents'
import { useTaskRecord } from './task-record'
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import { AtendimentoForm } from '../AtendimentoForm'
import type { SalesActivity,FunnelCard, SalesContext, SalesMetric, SalesStage, TrackingCard } from '../../shared/sales'
import type { Atendimento } from '../../shared/contracts'
import { workshopPhases } from '../../shared/erp'
import { api, type RequestFailure } from '../api'
import { currency, todayInSaoPaulo } from '../finance-format'
import { workshopApi } from './workshop-client'
import { money as formatMoney } from '../money'
import { WorkspaceDialog, WorkspaceIcon } from './Navigation'
import { useAutoRefresh } from './useAutoRefresh'
import { contactUrgency, hoursSinceContact } from '../funnel-urgency'
import './sales.css'

const endpoint='/api/erp/sales'
const date=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'})
const dateLabel=(value:string|null|undefined)=>value?date.format(new Date(value)):'—'
const calendarDay=(value:string|null|undefined)=>value?.split('-').reverse().join('/')??'—'
const money=(value:string|null|undefined)=>value==null?'—':formatMoney(value)
const recordLink=(id:string,suffix='')=>'/atendimentos/'+encodeURIComponent(id)+suffix
const formData=(event:FormEvent<HTMLFormElement>)=>new FormData(event.currentTarget)
const field=(form:FormData,name:string)=>String(form.get(name)??'')
const writeJson=<T,>(path:string,body:unknown,method:'POST'|'PATCH')=>api<T>(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const message=(error:unknown)=>error instanceof Error?error.message:'O FUNIX não concluiu a operação.'

function useRead<T>(path:string|null,refresh=0) {
  const [response,setResponse]=useState<{path:string;refresh:number;data:T|null;error:string}|null>(null)
  useEffect(()=>{
    if(!path)return
    const controller=new AbortController()
    void api<T>(path,{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted)setResponse({path,refresh,data,error:''})
    }).catch(error=>{
      if(!controller.signal.aborted)setResponse(previous=>({path,refresh,data:previous?.path===path?previous.data:null,error:message(error)}))
    })
    return ()=>controller.abort()
  },[path,refresh])
  const current=response?.path===path?response:null
  return {data:current?.data??null,error:current?.refresh===refresh?current.error:'',loading:path!==null&&current?.refresh!==refresh}
}
function useWrite(onSave:()=>void) {
  const [busy,setBusy]=useState(false),[status,setStatus]=useState(''),[failure,setFailure]=useState('')
  const save=async(path:string,body:unknown,method:'POST'|'PATCH'='POST')=>{
    setBusy(true);setStatus('');setFailure('')
    try {await writeJson(path,body,method);setStatus('Alteração salva.');onSave()}
    catch(error){setFailure(message(error))}
    finally{setBusy(false)}
  }
  return {busy,save,status,failure}
}
function ReadStatus({read}:{read:{error:string;loading:boolean}}) {
  return <>{read.error&&<p role="alert">{read.error}</p>}{read.loading&&<p role="status">Carregando…</p>}</>
}
function WriteStatus({write}:{write:{failure:string;status:string}}) {
  return <>{write.failure&&<p role="alert">{write.failure}</p>}{write.status&&<p role="status">{write.status}</p>}</>
}
function recordVehicle(record:Atendimento) {
  return [funnelVehicle(record),record.plate].filter(Boolean).join(' · ')
}
const funnelHeading=(card:FunnelCard)=>card.identity?.needsPrimaryEntity?'Definir entidade principal':funnelName(card)??card.identity?.phone??'Desconhecido'
type RecordEditCallbacks={onDirty:(value:boolean)=>void;onBusy:(value:boolean)=>void}
type CommentEntry=NoteVersions & {id:string;relatedId:string;source:string;kind:'comment'|'note'|'event';body:string;occurredAt:string;author:string|null;attachments:{name:string;type:string;data:string}[]}
const commentSource:Record<string,string>={commercial:'Vendas',atendimento:'Atendimento',diagnostico:'Diagnóstico',orcamento:'Orçamento',os:'OS',experiencia:'Experiência',task:'Tarefa',oficina:'Oficina',sac:'SAC'}
type DiaryTarget='note'|'comment'|'event'
type CommentsProps={conversationOnly?:boolean;historyOnly?:boolean;notesOnly?:boolean;jump?:React.Ref<(target:DiaryTarget)=>void>;showHistory?:boolean;id:string;refresh:number;onSave:()=>void;experienceId?:string}
export function Comments(props:CommentsProps) {
  return <JourneyEntries key={props.id} {...props}/>
}

function JourneyEntries({jump,id,refresh,onSave,experienceId,showHistory,conversationOnly,historyOnly,notesOnly}:CommentsProps) {
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID())
  const [author,setAuthor]=useState('')
  const update=useAutoRefresh()
  const read=useRead<{items:CommentEntry[];legacyNotes:{source:string;relatedId:string;body:string}[]}>('/api/erp/experiences/diario?atendimentoId='+encodeURIComponent(id),refresh+update)
  const [kind,setKind]=useState<'note'|'comment'>(conversationOnly?'comment':'note')
  const [drafts,setDrafts]=useState({note:'',comment:''})
  const [search,setSearch]=useState('')
  const [composing,setComposing]=useState(false)
  const editor=useRef<HTMLTextAreaElement>(null)
  const events=useRef<HTMLDetailsElement>(null)
  const write=useWrite(()=>{
    setDrafts(previous=>({...previous,[kind]:''}))
    setSearch('')
    setRequestId(crypto.randomUUID())
    setComposing(false)
    onSave()
  })
  useImperativeHandle(jump,()=>target=>{
    setSearch('')
    if(target==='event'&&events.current){
      events.current.open=true
      events.current.querySelector('summary')?.focus()
      events.current.scrollIntoView({block:'start'})
    }else if(target!=='event'&&!write.busy){
      setKind(target)
      editor.current?.focus()
      editor.current?.closest('section')?.scrollIntoView({block:'start'})
    }
  },[write.busy])
  const term=search.trim().toLocaleLowerCase('pt-BR')
  const matches=(entry:CommentEntry)=>[entry.body,entry.author,commentSource[entry.source],dateLabel(entry.occurredAt)].join(' ').toLocaleLowerCase('pt-BR').includes(term)
  const count=(type:DiaryTarget)=>read.data?.items.filter(e=>e.kind===type&&(!notesOnly||e.relatedId===id)&&matches(e)).length
  const list=(type:CommentEntry['kind'],empty:string)=>{
    const entries=read.data?.items.filter(entry=>entry.kind===type&&(!notesOnly||entry.relatedId===id))??[]
    return entries.length?<ol className="erp-sales-events">{entries.map(entry=><li key={entry.id} hidden={!matches(entry)}>
      {historyOnly?<details className="history-event"><summary><span>{entry.body}</span><time dateTime={entry.occurredAt}>{dateLabel(entry.occurredAt)}</time></summary><small>{dateLabel(entry.occurredAt)} · {commentSource[entry.source]??entry.source}{entry.author?" · "+entry.author:""}</small></details>:notesOnly?<><div className="note-identity"><span className="note-avatar">{(entry.author||'?').slice(0,2).toUpperCase()}</span><div><strong>{entry.author||'Autor não identificado'}</strong><time dateTime={entry.occurredAt}>{dateLabel(entry.occurredAt)}</time></div></div><p>{entry.body}</p></>:<><time dateTime={entry.occurredAt}>{dateLabel(entry.occurredAt)}</time><small> · {commentSource[entry.source]??entry.source}{entry.author?' · '+entry.author:''}{entry.relatedId!==id&&' · '+entry.relatedId}</small><p>{entry.body}</p></>}
      {entry.kind==='note' && <NoteRevision simple={notesOnly} key={entry.revision} entry={entry} atendimentoId={id} onSave={onSave}/>}
      {entry.attachments.map((file,index)=><a key={index} download={file.name} href={`data:${file.type};base64,${file.data}`}>{file.name}</a>)}
    </li>)}</ol>:read.data&&!read.error&&empty&&<p className="sales-comments-empty">{empty}</p>
  }
  const note=kind==='note'
  if(historyOnly){
    const dayFormat=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'long'})
    const hourFormat=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'})
    const groups=new Map<string,CommentEntry[]>()
    for(const entry of [...(read.data?.items??[])].filter(e=>e.kind==='event').sort((a,b)=>b.occurredAt.localeCompare(a.occurredAt))){
      const day=dayFormat.format(new Date(entry.occurredAt));groups.set(day,[...(groups.get(day)??[]),entry])
    }
    return <section className="sales-comments compact-history"><h2 className="journey-pane-heading">Histórico</h2><ReadStatus read={{...read,loading:read.loading&&!read.data}}/><div className="history-groups">{[...groups].map(([day,entries])=><section key={day}><h3>{day}</h3><ol className="history-timeline">{entries.map(entry=><li key={entry.id}><details><summary><span><strong>{entry.body.startsWith('Etapa comercial: ')?entry.body.slice(17):entry.body}</strong>{entry.body.startsWith('Etapa comercial: ')&&<small>Alteração de etapa comercial</small>}</span><time dateTime={entry.occurredAt}>{hourFormat.format(new Date(entry.occurredAt))}</time></summary><p>{dateLabel(entry.occurredAt)} · {commentSource[entry.source]??entry.source}{entry.author?' · '+entry.author:''}</p>{entry.attachments.map((file,index)=><a key={index} download={file.name} href={`data:${file.type};base64,${file.data}`}>{file.name}</a>)}</details></li>)}</ol></section>)}{read.data&&!groups.size&&<p>Nenhum evento registrado.</p>}</div></section>
  }
  return <><section className={'sales-comments'+(experienceId?' experience-section experience-comments':'')}>
    {!conversationOnly&&!notesOnly&&<div className="diary-controls"><h2>Diário da jornada</h2>
    <label>Registrar em <select disabled={write.busy} value={kind} onChange={event=>{
      setKind(event.target.value==='comment'?'comment':'note')
    }}><option value="note">Anotações</option><option value="comment">Conversa interna</option></select></label></div>}
    {drafts[note?'comment':'note']&&<small>Rascunho em {note?'Conversa interna':'Anotações'} nesta tela.</small>}
    {conversationOnly&&<div className="chat-message-scroll">{[...(read.data?.items.filter(e=>e.kind==='comment')??[])].sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)).map((entry,i,entries)=><div key={entry.id}>{(i===0||entry.occurredAt.slice(0,10)!==entries[i-1].occurredAt.slice(0,10))&&<div className="chat-day">{new Date(entry.occurredAt).toLocaleDateString('pt-BR')}</div>}<article className="chat-bubble"><strong>{entry.author||'Autor não identificado'}</strong><p>{entry.body}</p>{entry.attachments.map((file,index)=><a key={index} download={file.name} href={`data:${file.type};base64,${file.data}`}>{file.name}</a>)}<time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</time></article></div>)}</div>}
    {!notesOnly&&<form className={'erp-sales-form'+(conversationOnly?' conversation-composer':'')} key={requestId} onSubmit={event=>{
      event.preventDefault();const form=formData(event)
      if(experienceId)void write.save('/api/erp/experiences/diario',{atendimentoId:id,source:'experiencia',relatedId:experienceId,kind,requestId,body:field(form,'comment'),author:field(form,'author')})
      else void write.save(endpoint+'/records/'+id+'/comment',{requestId,kind,comment:field(form,'comment')})
    }}>
      {experienceId&&<label className="experience-comment-author">Seu nome<input name="author" value={author} onChange={event=>setAuthor(event.target.value)} required maxLength={100} autoComplete="name"/></label>}
      <label className="sales-comment-field"><span className="sr-only">{note?'Anotação':'Mensagem interna'}</span><textarea aria-label={note?'Anotação':'Mensagem interna'} ref={editor} name="comment" value={drafts[kind]} onChange={event=>setDrafts({...drafts,[kind]:event.target.value})} disabled={write.busy} placeholder={note?'Adicionar anotação…':'Mensagem…'} required maxLength={experienceId?2000:8000} rows={conversationOnly?1:2}/></label>
      <button disabled={write.busy||(conversationOnly&&!drafts[kind].trim())} aria-label={note?'Registrar anotação':'Enviar mensagem'}>{conversationOnly?<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/></svg>:note?'Registrar anotação':'Enviar'}</button><WriteStatus write={conversationOnly?{...write,status:''}:write}/>
    </form>}
    {notesOnly&&composing&&<WorkspaceDialog label="Nova anotação" className="tasks-editor simple-note-editor" close={()=>{if(!write.busy)setComposing(false)}}><form onSubmit={event=>{event.preventDefault();void write.save(endpoint+'/records/'+id+'/comment',{requestId,kind:'note',comment:drafts.note})}}><h2>Nova anotação</h2><label>Descrição<textarea autoFocus required rows={5} maxLength={8000} placeholder="Escreva sua anotação…" value={drafts.note} onChange={event=>setDrafts(previous=>({...previous,note:event.target.value}))} disabled={write.busy}/></label>{write.failure&&<p role="alert">{write.failure}</p>}<footer><button type="button" disabled={write.busy} onClick={()=>setComposing(false)}>Cancelar</button><button className="primary-btn" disabled={write.busy||!drafts.note.trim()}>Salvar</button></footer></form></WorkspaceDialog>}
    <ReadStatus read={{...read,loading:read.loading&&!read.data}}/>
    {!conversationOnly&&!notesOnly&&<label className="diary-search">Buscar no diário<input type="search" value={search} placeholder="Texto, autor, origem ou data" onChange={event=>setSearch(event.target.value)}/></label>}
    {!conversationOnly&&<><h2 className={notesOnly?'journey-pane-heading':undefined} aria-label="Anotações">Anotações {notesOnly?<small>{count('note')??0} registros</small>:<>· {count('note')}</>}</h2>
    {list('note','Nenhuma anotação registrada.')}</>}
    {notesOnly&&<div className="journey-note-add"><button type="button" className="primary-btn" onClick={()=>setComposing(true)}>Nova anotação</button></div>}
    {!conversationOnly&&!notesOnly&&<h2 aria-label="Conversa interna">Conversa interna · {count('comment')}</h2>}
    {!conversationOnly&&!notesOnly&&list('comment','Nenhuma mensagem interna.')}
    {!conversationOnly&&!notesOnly&&!!read.data?.legacyNotes.length&&<details><summary>Campos anteriores</summary>
      <ul>{read.data.legacyNotes.map((item,index)=><li key={index}>{commentSource[item.source]??item.source} · {item.body}</li>)}</ul>
    </details>}
  </section>
  {showHistory&&<details ref={events} className="erp-sales-detail"><summary>Eventos da jornada · {count('event')}</summary>
    {list('event','Nenhum evento registrado.')}
  </details>}</>
}
const stageTones:Record<string,string>={'novo-lead':'neutral','aguardando-dados':'waiting','em-negociacao':'negotiation','morno':'orange','frio':'cold','rejeitados':'neutral'}
const stageIcons:Record<string,ComponentProps<typeof WorkspaceIcon>['name']>={'':'board','novo-lead':'novo-contato','aguardando-dados':'documento-pendente','em-negociacao':'negociacao-fogo','morno':'morno','frio':'frio'}
const urgencyLabels={
  closed:'Sem ação programada',unknown:'Último contato sem horário registrado',current:'Contato nas últimas 24 horas',
  attention:'Mais de 24 horas desde o último contato',late:'Mais de 72 horas desde o último contato',
  cold:'Mais de 120 horas desde o último contato',overdue:'Prazo de retorno vencido',
}
function chipUrgency(card:FunnelCard) {
  if(!card.nextContactAt)return 'closed'
  const urgency=contactUrgency(hoursSinceContact(card.record.lastContactAt))
  return card.overdue&&(urgency==='unknown'||urgency==='current')?'overdue':urgency
}
function FunnelPreview({card,onClick}:{card:FunnelCard;onClick:()=>void}) {
  const {record,context}=card,amount=record.commercialValue
  const name=funnelHeading(card),vehicle=recordVehicle(record)
  const value=amount?(amount.min===amount.max?money(amount.min):money(amount.min)+' a '+money(amount.max)):null
  return <button type="button" className={'erp-sales-card'+(card.overdue?' erp-sales-overdue':'')} onClick={onClick}>
    <div className="erp-sales-card-top"><strong className="erp-funnel-name" title={name}>{name}</strong>{value&&<b>{value}</b>}</div>
    <FunnelPhone card={card}/>
    {vehicle&&<span className="erp-funnel-vehicle">{vehicle}</span>}
    {card.complementary&&<span className="erp-sales-classification-badge">Complementar</span>}
    <span>Última atividade · {dateLabel(card.lastActivityAt)}</span>
    <span className={card.overdue?'erp-sales-alert':''}>{card.overdue?'Retorno vencido':'Próximo contato'} · {dateLabel(card.nextContactAt)}</span>
    {(context.channel||context.origin)&&<span>{[context.channel,context.origin].filter(Boolean).join(' · ')}</span>}
  </button>
}

function FunnelPhone({card}:{card:FunnelCard}) {
  if(card.identity?.phone&&!funnelName(card))return null
  return card.identity?.phone?<span className="erp-funnel-phone">{card.identity.phone}</span>
    :card.identity?.needsPrimaryContact&&!card.identity?.needsPrimaryEntity?<span>Definir contato</span>:null
}

function filteredSearch(filters:string,term:string) {
  const query=new URLSearchParams(filters)
  if(term)query.set('q',term)
  return query
}

function Funnel({openRecord,openComplement,search,updateFilters}:{openRecord:(id:string)=>void;openComplement:(experienceId:string)=>void;search:string;updateFilters:(values:Record<string,string>)=>void}) {
  const [showFilters,setShowFilters]=useState(false)
  const query=new URLSearchParams(search)
  const stage=query.get('stage')??''
  const sortKey=query.get('ordenar')
  const sort=sortKey&&Object.hasOwn(funnelSorts,sortKey)?sortKey as FunnelSort:null
  const reverse=query.get('sentido')==='inverso'
  const apiQuery=new URLSearchParams([...query].filter(([key,value])=>['q','owner','channel','origin'].includes(key)&&value))
  if(stage==='rejeitados')apiQuery.set('stage',stage)
  if(stage==='scheduled')apiQuery.set('view','scheduled')
  const daily=stage!=='scheduled'&&stage!=='rejeitados'
  if(daily)apiQuery.set('view','workday')
  apiQuery.sort()
  const update=useAutoRefresh()
  const read=useRead<{cards:(FunnelCard & {scheduledLater?:boolean;dueToday?:boolean})[];stages:SalesStage[];owners:string[];channels:string[];origins:string[]}>(endpoint+'/funnel?'+apiQuery,update)
  const stages=read.data?.stages??[]
  const pool=(read.data?.cards??[]).filter(card=>!stage||stage==='scheduled'||stage===card.lane)
  const indicators=[
    {id:'vencidos',label:'Retornos vencidos',cards:pool.filter(card=>card.overdue)},
    {id:'hoje',label:'Retornos hoje',cards:pool.filter(card=>card.dueToday)},
  ].filter(item=>daily&&item.cards.length)
  const choice=indicators.find(item=>item.id===query.get('prazo'))
  const visible=choice?.cards??pool.filter(card=>!card.scheduledLater)
  const filtered=Boolean(apiQuery.size>Number(daily)||stage||choice)
  const lanes=stages.filter(lane=>stage&&stage!=='scheduled'?lane.id===stage:lane.id!=='rejeitados').map(lane=>({
    ...lane,cards:sortFunnelCards(visible.filter(card=>card.lane===lane.id),sort,reverse),
  })).filter(lane=>!filtered||lane.cards.length)
  const quickStages=[{id:'',label:'Todas'},...stages.filter(lane=>lane.id!=='rejeitados')]
  const filterFields=[
    {key:'owner',label:'Vendedor',options:read.data?.owners},
    {key:'channel',label:'Canal',options:read.data?.channels},
    {key:'origin',label:'Origem',options:read.data?.origins},
  ]
  const otherStages=[...stages.filter(lane=>lane.id==='rejeitados'),{id:'scheduled',label:'Retornos futuros'}]
  const otherStage=otherStages.find(lane=>lane.id===stage)
  const appliedFilters=filterFields.filter(({key})=>query.get(key)).length
  return <>
    <div className="funnel-heading"><h1>Funil de vendas</h1>
      {read.data&&<span aria-live="polite">{visible.length} atendimento{visible.length===1?'':'s'}</span>}
      <EntityDirectory/>
    </div>
    <div className="erp-funnel-controls">
      <div className="erp-funnel-stages" role="group" aria-label="Filtrar por etapa">{quickStages.map(lane=>
        <button type="button" key={lane.id} className={'erp-phase-'+(stageTones[lane.id]??'neutral')}
          title={lane.label} aria-label={lane.label} aria-pressed={stage===lane.id} onClick={()=>updateFilters({stage:lane.id,prazo:''})}>
          <WorkspaceIcon name={stageIcons[lane.id]??'board'}/><span>{lane.label}</span>
        </button>
      )}</div>
      <div className="erp-funnel-filter-row">
        <button type="button" className="erp-funnel-more" aria-expanded={showFilters} aria-controls={showFilters?'funnel-filters':undefined}
          onClick={()=>setShowFilters(!showFilters)}>
          <WorkspaceIcon name="filter"/> {appliedFilters?`Filtros (${appliedFilters})`:'Filtros'}
        </button>
        <label className="erp-funnel-order">Ordenar
          <select aria-label="Ordenar" value={sort??''} onChange={event=>updateFilters({ordenar:event.target.value,sentido:''})}>
            <option value="">Padrão</option>
            {Object.entries(funnelSorts).map(([key,option])=><option value={key} key={key}>{option.label}</option>)}
          </select>
        </label>
        {sort&&<button type="button" className="erp-funnel-more" aria-label={'Inverter ordem, atual: '+funnelSorts[sort].directions[reverse?1:0]}
          onClick={()=>updateFilters({sentido:reverse?'':'inverso'})}>{funnelSorts[sort].directions[reverse?1:0]}</button>}
        {indicators.map(item=><button type="button" key={item.id} className={'sales-indicator '+item.id} aria-pressed={choice===item}
          onClick={()=>updateFilters({prazo:choice===item?'':item.id})}>{item.label} <strong>{item.cards.length}</strong></button>)}
        {otherStage&&<span>{otherStage.label}</span>}
      </div>
    </div>
    {showFilters&&<form id="funnel-filters" className="erp-sales-fields erp-sales-filters" onSubmit={event=>{
      event.preventDefault()
      const values=Object.fromEntries([...formData(event)].map(([key,value])=>[key,String(value)]))
      if(!values.stage)delete values.stage
      updateFilters(values)
      setShowFilters(false)
    }}>
      {filterFields.map(({key,label,options})=>{
        const selected=query.get(key)??''
        const choices=[...new Set([...(options??[]),selected].filter(Boolean))]
        return <label key={key}>{label}<select aria-label={label} name={key} key={selected} defaultValue={selected}><option value="">Todos</option>
          {choices.map(option=><option key={option}>{option}</option>)}</select></label>
      })}
      <label>Histórico comercial<select aria-label="Histórico comercial" name="stage" key={stage} defaultValue={otherStage?.id??''}>
        <option value="">Manter etapa atual</option>
        {otherStages.map(lane=><option key={lane.id} value={lane.id}>{lane.label}</option>)}</select></label>
      <button type="submit">Aplicar filtros</button>
      <button type="button" onClick={()=>{updateFilters({owner:'',channel:'',origin:'',prazo:''});setShowFilters(false)}}>Limpar filtros</button>
    </form>}
    <ReadStatus read={{...read,loading:read.loading&&!read.data}}/>
    {read.data&&<>{lanes.length>0&&<ol className="erp-funnel-board" role="list" aria-label="Fluxo comercial">{lanes.map((lane,index)=>
      <li key={lane.id} className={'erp-funnel-step erp-phase-'+(stageTones[lane.id]??'neutral')}>
        <section className="erp-sales-lane" aria-label={lane.label}>
          <h2>{lane.label} <small>{lane.cards.length}</small></h2>
          {lanes.length===1?<div className="funnel-detail-grid">{lane.cards.map(card=><FunnelPreview key={card.record.id} card={card} onClick={()=>card.complementary?openComplement(card.complementary.experienceId):openRecord(card.record.id)}/>)}</div>
            :<div className="erp-funnel-cards">{lane.cards.map(card=>{
              const {record}=card
              const urgency=chipUrgency(card)
              const name=funnelHeading(card)
              const vehicle=recordVehicle(record)
              return <button type="button" key={record.id} className={'erp-funnel-chip urgency-'+urgency} aria-label={[name,funnelName(card)?card.identity?.phone:null,vehicle,card.identity?.needsPrimaryContact&&!card.identity?.needsPrimaryEntity?'Definir contato':null,card.complementary?'Complementar':null].filter(Boolean).join(' · ')}
                aria-description={urgencyLabels[urgency]} title={urgencyLabels[urgency]} onClick={()=>card.complementary?openComplement(card.complementary.experienceId):openRecord(record.id)}>
                <strong className="erp-funnel-name" title={name}>{name}</strong><FunnelPhone card={card}/>
                {card.nextContactAt&&<span className={card.overdue?'erp-sales-alert':''}>{card.overdue?'Vencido':'Retorno'} · {dateLabel(card.nextContactAt)}</span>}{vehicle&&<span className="erp-funnel-vehicle">{vehicle}</span>}{card.complementary&&<span>Complementar</span>}
              </button>
            })}</div>}
        </section>
        {index<lanes.length-1&&<span className="erp-funnel-arrow" aria-hidden="true">↓</span>}
      </li>
    )}</ol>}{!lanes.some(lane=>lane.cards.length)&&<p>Nenhum atendimento corresponde aos filtros.</p>}</>}
  </>
}

export function TrackingDetail({card,onSave}:{card:TrackingCard;onSave:()=>void}) {
  useTaskRecord(card.vehicle.atendimentoId)
  const write=useWrite(onSave)
  const {vehicle,receivables}=card
  const id=vehicle.atendimentoId
  return <section className="erp-sales-detail">
    <h2>{vehicle.model} · {vehicle.plate||'Placa a conferir'}</h2>
    {vehicle.phaseProjected&&<p>Fase operacional prevista pelo cronograma.</p>}
    {vehicle.requiresClassification&&<p className="erp-sales-alert">Classificação a conferir</p>}
    {vehicle.blocked&&<p className="erp-sales-alert">Produção pausada</p>}
    <dl className="erp-sales-info">
      <div><dt>Cliente</dt><dd>{vehicle.customer||'—'}</dd></div>
      <div><dt>Pagador</dt><dd>{vehicle.payer||'—'}</dd></div>
      <div><dt>Previsão de entrega</dt><dd>{calendarDay(vehicle.deliveryDate)}</dd></div>
      <div><dt>Último envio confirmado</dt><dd>{dateLabel(card.lastContactAt)}</dd></div>
      <div><dt>Valor aprovado</dt><dd>{money(card.approvedValue)}</dd></div>
      <div><dt>Quitado</dt><dd>{receivables?currency(receivables.settledCents):'Sem título registrado'}</dd></div>
      <div><dt>Pendente</dt><dd>{receivables?currency(receivables.outstandingCents):'Sem título registrado'}</dd></div>
    </dl>
    <div className="erp-sales-actions"><a href={'/financeiro/contas-a-receber?experiencia='+encodeURIComponent(vehicle.experienceId)}>Contas a receber</a></div>
    <h3>Orçamentos e autorizações</h3>
    <ul>{card.budgets.map(b=><li key={b.id}><a href={recordLink(id,'?comercial=1&aba=diagnosticos&tela=orcamentos&versao='+encodeURIComponent(b.id))}>{b.documentNumber??b.label} · {money(b.total)}{b.fixedPriceRevision?' · Escopo técnico sem cobrança adicional':''}</a>{b.state?' · '+budgetLabels[b.state]:''}{b.history.at(-1)?.origin==='technical'&&b.history.at(-1)?.reason?' · '+b.history.at(-1)?.reason:''}{b.workOrderNumber?' · '+b.workOrderNumber+(b.workOrderStatus==='superseded'?' (histórica)':b.workOrderStatus==='review-required'?' (requer consolidação)':b.workOrderStatus==='current'?' (vigente)':''):''}</li>)}</ul>
    {card.lifecycle&&<p>Experiência {card.lifecycle.status.toLowerCase()}{card.lifecycle.financial?' · Pendência financeira':''}{card.lifecycle.administrative?' · Pendência administrativa':''}</p>}
    {card.lifecycle?.retry&&<><button type="button" disabled={write.busy} onClick={()=>void write.save('/api/erp/lifecycle/retry',{experienceId:vehicle.experienceId})}>Reprocessar consolidação</button><WriteStatus write={write}/></>}

  </section>
}
type HandoffAction='entry'|'departure'|'forecast'

export function CommercialHandoff({card,refreshing,onSave,onBusy,onAuthRequired}:{card:TrackingCard;refreshing:boolean;onSave:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void}){
  const {vehicle,context}=card
  const [draft,setDraft]=useState<{action:HandoffAction;revision:number;expectedDate:string|null}|null>(null)
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState('')
  const request=useRef({id:crypto.randomUUID(),locked:false})
  const identified=!!(vehicle.plate.trim()||vehicle.model.trim())
  const scheduled=vehicle.phase==='scheduled'&&!vehicle.enteredAt
  const ready=vehicle.present||!!vehicle.yardExitRecordedAt&&!vehicle.yardDeliveryConfirmed
  const missingDate=vehicle.present&&!vehicle.deliveryDate
  const action=draft?.action
  const today=draft?todayInSaoPaulo():''

  function open(action:HandoffAction){
    setDraft({action,revision:vehicle.revision,expectedDate:vehicle.deliveryDate})
    setFailure('')
    request.current.id=crypto.randomUUID()
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!draft||request.current.locked)return
    const form=formData(event)
    const deliveryDate=field(form,'deliveryDate')
    request.current.locked=true;setBusy(true);onBusy(true);setFailure('')
    try{
      if(draft.action==='departure'){
        await api('/api/erp/lifecycle/delivery',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          experienceId:vehicle.experienceId,revision:draft.revision,requestId:request.current.id,operator:field(form,'operator'),
          deliveredAt:new Date(field(form,'deliveredAt')+'-03:00').toISOString(),recipientId:field(form,'recipientId'),divergence:field(form,'divergence').trim()
        })})
      }else if(draft.action==='forecast'){
        await workshopApi('/delivery-date',{experienceId:vehicle.experienceId,deliveryDate,expectedDate:draft.expectedDate})
      }else{
        await workshopApi('/movement',{
          experienceId:vehicle.experienceId,revision:draft.revision,requestId:request.current.id,
          action:draft.action,operator:field(form,'operator'),
          ...(draft.action==='entry'&&field(form,'entryNote')?{note:field(form,'entryNote')}:{}),
          ...(draft.action==='entry'&&deliveryDate?{deliveryDate,expectedDeliveryDate:draft.expectedDate}:{})
        })
      }
      setDraft(null);onSave()
    }catch(cause){
      setFailure(message(cause))
      const error=cause as RequestFailure
      if(error.status===401)onAuthRequired()
      if(error.status===409)onSave()
    }finally{
      request.current.locked=false;setBusy(false);onBusy(false)
    }
  }

  return <section className="erp-sales-detail sales-handoff" aria-label="Recepção e entrega">
    <h2>Recepção e entrega</h2>
    {card.lifecycle?.delivery&&<p>Entrega registrada por {card.lifecycle.delivery.operator} em {dateLabel(card.lifecycle.delivery.recordedAt)} · Retirada por {card.lifecycle.delivery.recipient||card.lifecycle.delivery.recipientId}</p>}
    {card.lifecycle?.retry&&<p role="alert">Entrega confirmada. Consolidação financeira pendente.</p>}
    {vehicle.enteredAt?<p>Entrada registrada em {dateLabel(vehicle.enteredAt)}.</p>:<p>Aguardando entrada do veículo</p>}
    {vehicle.entryPurpose&&<p>Finalidade da entrada · {entryPurposeLabels[vehicle.entryPurpose]}</p>}
    {vehicle.yardExitRecordedAt&&<p>Saída do pátio · {vehicle.departedAt?calendarDay(vehicle.departedAt):'Data desconhecida'}</p>}
    {vehicle.departedAt&&!vehicle.yardExitRecordedAt&&<p>{vehicle.returnedWithoutWork?'Devolvido sem execução':'Entregue ao cliente'} em {dateLabel(vehicle.departedAt)}.</p>}
    {vehicle.yardDeliveryConfirmed&&<p>Entrega ao cliente confirmada.</p>}
    {vehicle.deliveryDate&&<p>Entrega prevista para {calendarDay(vehicle.deliveryDate)}.</p>}
    {scheduled&&!identified&&<p className="erp-sales-alert">Identifique o veículo ou bem em Dados para registrar a entrada.</p>}
    {missingDate&&<p className="erp-sales-alert">Previsão de entrega pendente. Informe a data quando estiver combinada com o cliente.</p>}
    {!draft&&<div className="erp-sales-actions">
      {scheduled&&identified&&<button className="primary-btn" type="button" disabled={refreshing} onClick={()=>open('entry')}>Registrar entrada</button>}
      {ready&&<button className="primary-btn" type="button" disabled={refreshing} onClick={()=>open('departure')}>Registrar entrega</button>}
      {missingDate&&<button type="button" disabled={refreshing} onClick={()=>open('forecast')}>Informar previsão de entrega</button>}
    </div>}
    {draft&&<form className="erp-sales-form" aria-label={action==='entry'?'Entrada do veículo':action==='departure'?'Entrega ao cliente':'Previsão de entrega'}
      onSubmit={submit} onChange={()=>{request.current.id=crypto.randomUUID()}}>
      {action!=='forecast'&&<label>Responsável do Comercial<input name="operator" required maxLength={120} defaultValue={context.owner} disabled={busy}/></label>}
      {(action==='entry'||action==='forecast')&&<label>Data prevista de entrega{action==='entry'?' (opcional)':''}
        <input type="date" name="deliveryDate" defaultValue={draft.expectedDate??''}
          min={draft.expectedDate&&draft.expectedDate<today?draft.expectedDate:today} required={action==='forecast'} disabled={busy}/>
      </label>}
      {action==='departure'&&<DeliveryFields busy={busy}/>}
      {action==='entry'&&<label>Observação sobre a presença (opcional)
        <input name="entryNote" maxLength={1000} disabled={busy}/>
      </label>}
      {action==='entry'&&<small>Se a data ainda estiver em aberto, você pode registrar a entrada e informar a previsão depois.</small>}
      <div className="erp-sales-actions">
        <button type="submit" className="primary-btn" disabled={busy}>{busy?'Salvando…':action==='entry'?'Confirmar entrada':action==='departure'?'Confirmar entrega':'Salvar previsão'}</button>
        <button type="button" disabled={busy} onClick={()=>{setDraft(null);setFailure('')}}>Cancelar</button>
      </div>
    </form>}
    {failure&&<p role="alert">{failure}</p>}
  </section>
}
const budgetLabels={negotiating:'Negociando',consented:'Consentido',authorized:'Autorizado',rejected:'Rejeitado',executed:'OS emitida',cancelled:'Cancelado'}
const compactTrackingLabels:Record<string,string>={Agendado:'Agend.',Inspeção:'Insp.',Produção:'Prod.',Acabamento:'Acab.',Finalizado:'Final.',Fechamento:'Fech.'}
function Tracking({openExperience,term}:{openExperience:(id:string)=>void;term:string}) {
  const [selected,setSelected]=useState(''),[summaryOpen,setSummaryOpen]=useState(true)
  const update=useAutoRefresh()
  const read=useRead<{cards:TrackingCard[];summary:{approvedValue:string|null;outstanding:string|null;overdue:number}}>(endpoint+'/tracking?'+filteredSearch('',term),update)
  const [when,setWhen]=useState('')
  const today=todayInSaoPaulo()
  const all=read.data?.cards??[]
  const alerts=[
    {key:'today',label:'Entregas hoje',matches:(c:TrackingCard)=>c.vehicle.deliveryDate===today},
    {key:'late',label:'Entregas atrasadas',matches:(c:TrackingCard)=>!!c.vehicle.deliveryDate&&c.vehicle.deliveryDate<today},
  ].map(item=>({...item,count:all.filter(c=>!c.vehicle.departedAt&&!c.vehicle.yardExitRecordedAt&&(!selected||c.commercialPhase===selected)&&item.matches(c)).length})).filter(item=>item.count)
  const filter=alerts.find(item=>item.key===when)
  const cards=filter?all.filter(c=>!c.vehicle.departedAt&&!c.vehicle.yardExitRecordedAt&&filter.matches(c)):all
  const phases=[...new Map(workshopPhases.map(phase=>[phase.commercial,phase.tone])).entries()]
  const preview=(card:TrackingCard)=><button className="erp-sales-card erp-sales-tracking-card" type="button" key={card.vehicle.experienceId} onClick={()=>openExperience(card.vehicle.experienceId)}>
    <strong>{card.vehicle.model||'Modelo a conferir'}</strong><span className="erp-sales-plate">{card.vehicle.plate||'Placa a conferir'}</span>
    {card.vehicle.customer&&<span className="erp-sales-customer">{card.vehicle.customer}</span>}
    {card.vehicle.deliveryDate&&<span className="erp-sales-delivery"><WorkspaceIcon name="calendar"/> Entrega {calendarDay(card.vehicle.deliveryDate)}</span>}
    {card.vehicle.phaseProjected&&<span>Fase prevista</span>}
    {card.vehicle.requiresClassification&&<span className="erp-sales-alert">Classificação a conferir</span>}{card.vehicle.blocked&&<span className="erp-sales-alert">Pausa</span>}
  </button>
  return <>
    <h1 className="sr-only">Acompanhamento de veículos</h1>
    <ReadStatus read={read}/>
    {read.data&&<>
      <details className="erp-tracking-indicators" open={summaryOpen} onToggle={event=>setSummaryOpen(event.currentTarget.open)}>
        <summary><span>Indicadores gerais</span>{!summaryOpen&&<small>{all.length} {all.length===1?'veículo':'veículos'}</small>}<span className="erp-tracking-chevron" aria-hidden="true"/></summary>
        <dl className="erp-sales-info erp-sales-tracking-summary">
          <div><dt>Veículos</dt><dd>{all.length}</dd></div>
          <div><dt>Aprovado</dt><dd>{money(read.data.summary?.approvedValue)}</dd></div>
          <div className={read.data.summary?.overdue?'tracking-overdue':undefined}><dt>Retornos vencidos</dt><dd className={read.data.summary?.overdue?"erp-sales-alert":undefined}>{read.data.summary?.overdue??0}</dd></div>
          <div><dt>A receber</dt><dd>{money(read.data.summary?.outstanding)}</dd></div>
        </dl>
      </details>
      {alerts.length>0&&<div className="erp-funnel-filter-row">{alerts.map(item=><button className="sales-indicator" type="button" key={item.key} aria-pressed={filter===item}
        onClick={()=>setWhen(filter===item?'':item.key)}>{item.label} <strong>{item.count}</strong></button>)}</div>}
      <div className="erp-tracking-flow"  data-filtered={!!selected} aria-label="Fluxo de acompanhamento">{phases.map(([phase,tone])=>{
        const lane=cards.filter(card=>card.commercialPhase===phase)
        return <section key={phase} className={'erp-sales-lane erp-phase-'+tone}>
          <button type="button" className="erp-tracking-phase" aria-label={phase+' · '+lane.length+' '+(lane.length===1?'veículo':'veículos')} title={phase} aria-pressed={selected===phase} onClick={()=>setSelected(selected===phase?'':phase)}><span className="erp-tracking-phase-name"><span className="tracking-full-label">{phase}</span><span className="tracking-compact-label" aria-hidden="true">{compactTrackingLabels[phase]??phase}</span></span><strong>{lane.length}</strong></button>
          {!selected&&<div className="erp-tracking-desktop-cards">{lane.map(preview)}</div>}
        </section>
      })}
      <section className="erp-sales-lane erp-tracking-all"><button type="button" className="erp-tracking-phase" title="Todos" aria-label={'Todos · '+cards.length+' '+(cards.length===1?'veículo':'veículos')} aria-pressed={!selected} onClick={()=>setSelected('')}><span className="erp-tracking-phase-name">Todos</span><strong>{cards.length}</strong></button></section>
      </div>
      <div className={'erp-tracking-mobile-cards'+(selected?' erp-tracking-filtered-cards':'')}><div className="erp-sales-mobile-list-header"><h2>{selected||'Todos os veículos'}</h2></div>
        {cards.filter(card=>!selected||card.commercialPhase===selected).map(preview)}
        {!cards.filter(card=>!selected||card.commercialPhase===selected).length&&<p>Nenhum veículo nesta etapa.</p>}
      </div>
    </>}
  </>
}
function LinkedAtendimento({experienceId,onOpen}:{experienceId:string;onOpen:(id:string)=>void}) {
  const [requestId]=useState(()=>crypto.randomUUID()),[origin,setOrigin]=useState(''),[busy,setBusy]=useState(false),[failure,setFailure]=useState('')
  return <details className="erp-sales-detail"><summary>Novo atendimento vinculado</summary>
    <form className="erp-sales-form" onSubmit={async event=>{
      event.preventDefault();const form=formData(event);setBusy(true);setFailure('')
      try{const result=await writeJson<{record:{atendimentoId:string}}>('/api/erp/experiences/sequencia',{experienceId,requestId,origin,channel:field(form,'channel'),reason:field(form,'reason')|| (origin==='rework'?'Retorno para retrabalho.':'Retorno para novo serviço.')},'POST');onOpen(result.record.atendimentoId)}
      catch(error){setFailure(message(error))}finally{setBusy(false)}
    }}>
      <label>Origem<select value={origin} onChange={e=>setOrigin(e.target.value)} required><option value="">Selecione</option><option value="recurrence">Recorrência · novo serviço</option><option value="rework">Retrabalho · correção anterior</option></select></label>
      <label>Canal de aquisição<select name="channel" defaultValue="Balcão">{['Balcão','WhatsApp','Seguradora'].map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Observações<textarea name="reason" maxLength={8000}/></label>
      {origin==='rework'&&<p>Revise o escopo de garantia ao elaborar o orçamento; use serviços sem cobrança para correção coberta.</p>}
      <button disabled={busy||!origin}>Criar atendimento vinculado</button>{failure&&<p role="alert">{failure}</p>}
    </form></details>
}
function LinkExistingAtendimento({record,onSave}:{record:Atendimento;onSave:()=>void}) {
  const read=useRead<{items:{id:string;customer:string;vehicle:string;createdAt:string}[]}>('/api/erp/experiences/sequencia/candidatos?atendimentoId='+encodeURIComponent(record.id),record.revision)
  const write=useWrite(onSave)
  if(!read.data?.items.length)return null
  return <details className="erp-sales-detail"><summary>Vincular a uma experiência anterior</summary>
    <ReadStatus read={read}/>{read.data?.items.length?<form className="erp-sales-form" onSubmit={event=>{event.preventDefault();const form=formData(event);void write.save('/api/erp/experiences/sequencia/vincular',{atendimentoId:record.id,experienceId:field(form,'experienceId'),origin:field(form,'origin')})}}>
      <label>Experiência anterior<select name="experienceId" required><option value="">Selecione</option>{read.data.items.map(item=><option key={item.id} value={item.id}>{item.vehicle} · {item.customer} · {dateLabel(item.createdAt)}</option>)}</select></label>
      <label>Origem<select name="origin" required><option value="">Selecione</option><option value="recurrence">Recorrência</option><option value="rework">Retrabalho</option></select></label>
      <button disabled={write.busy}>Vincular origem</button><WriteStatus write={write}/>
    </form>:read.data?<p>Nenhuma experiência anterior localizada para a placa deste veículo.</p>:null}
  </details>
}
export function SalesHistory({id,revision,refresh,onSave,optOut,step,paused}:{id:string;revision:number;refresh:number;onSave:()=>void;optOut:boolean;step:string|null;paused:boolean}){
  const [open,setOpen]=useState(false)
  const path=endpoint+'/records/'+id
  const read=useRead<{entries:SalesActivity[]}>(open?path+'/activity':null,refresh)
  const write=useWrite(onSave)
  return <details className="erp-sales-detail" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Histórico comercial</summary>
    <p>Envio automático desabilitado. {paused?'Régua pausada.':''}</p>
    <button type="button" disabled={write.busy} onClick={()=>{
      if(window.confirm(optOut?'O cliente autorizou expressamente a retomada?':'Registrar que o cliente não deseja receber contatos?'))
        void write.save(path+'/followup',{revision,optOut:!optOut,confirmed:true})
    }}>{optOut?'Registrar nova autorização':'Registrar opt-out'}</button>
    <WriteStatus write={write}/><ReadStatus read={read}/>
    <ol>{read.data?.entries.map(entry=><li key={entry.id}>
      <time>{dateLabel(entry.occurredAt)}</time> · {entry.author} {entry.content}
      {entry.kind==='message'&&step&&!optOut&&<button type="button" disabled={write.busy} onClick={()=>{
        if(window.confirm(paused?'Confirmar a retomada após resposta e vincular esta mensagem já enviada?':'Confirmar que esta mensagem já enviada corresponde à etapa atual da régua?'))
          void write.save(path+'/followup',{revision,step,confirmed:true,messageId:entry.id.slice(8)})
      }}>Vincular à régua</button>}
    </li>)}</ol>
  </details>
}

export function SalesRecord({commercialContent,view='dados',tasks,id,openExperience,scrollNotes,onDirty,onBusy,onOpen,onAutoSaved,onMessage,onAuthRequired}:{commercialContent?:ReactNode;view?:'dados'|'comercial';tasks:ReactNode;id:string;openExperience:(id:string,tab:'dados'|'financeiro')=>void;scrollNotes?:boolean;onOpen:(id:string)=>void;onAutoSaved:(record:Atendimento,contactsChanged:boolean)=>void;onMessage:(conversationId:string)=>void;onAuthRequired:()=>void}&RecordEditCallbacks) {
  const [refresh,setRefresh]=useState(0)
  const [editing,setEditing]=useState(false),[saving,setSaving]=useState(false),[moving,setMoving]=useState(false)
  const [journeyView,setJourneyView]=useState<'negotiation'|'notes'|'tasks'|'history'>('negotiation')
  const [actionSlot,setActionSlot]=useState<HTMLDivElement|null>(null)
  const update=useAutoRefresh(!editing&&!saving&&!moving)
  const read=useRead<{record:Atendimento;context:SalesContext;stages:SalesStage[];experienceId:string|null;followup:{step:string|null;scheduled:boolean;paused:boolean;optOut:boolean};stageLocked:boolean;tracking:TrackingCard|null}>(endpoint+'/records/'+id+'/summary',refresh+update)
  const data=read.data, invalidate=()=>setRefresh(count=>count+1)
  useEffect(()=>{if(scrollNotes&&data)document.querySelector('.sales-comments')?.scrollIntoView({block:'start'})},[scrollNotes,Boolean(data)])
  useTaskRecord(id)
  const editDirty=useCallback((value:boolean)=>{setEditing(value);onDirty(value)},[onDirty])
  const editBusy=useCallback((value:boolean)=>{setSaving(value);onBusy(value)},[onBusy])
  return <main className={'erp-sales sales-record'+(view==='comercial'?' commercial-record':' data-record')}><ReadStatus read={{...read,loading:read.loading&&!data}}/>{data&&<>
    {view==='comercial'&&<nav className="commercial-top-tabs journey-segments" aria-label="Recursos do atendimento">{([['negotiation','Negociação'],['notes','Anotações'],['tasks','Tarefas'],['history','Histórico']] as const).map(([key,label])=><button key={key} type="button" aria-pressed={journeyView===key} onClick={()=>setJourneyView(key)}>{label}</button>)}</nav>}
    <div hidden={view==='comercial'&&journeyView!=='negotiation'} className={view==='comercial'?'commercial-scroll-content':undefined}>
    {data.record.origin==='rework'&&<span className="erp-sales-alert">Retrabalho</span>}{data.record.origin==='recurrence'&&<span className="sales-origin-tag">Recorrência</span>}
    {view==='comercial'&&data.tracking&&<div inert={editing||saving}>
      <CommercialHandoff card={data.tracking} refreshing={read.loading} onSave={invalidate} onBusy={value=>{setMoving(value);onBusy(value)}} onAuthRequired={onAuthRequired}/>
    </div>}
    <div inert={moving}><AtendimentoForm key={id} record={data.record} inline={{context:data.context,stages:data.stages,scheduled:!!data.experienceId,stageLocked:data.stageLocked,view,actionSlot}} onSaved={record=>{onAutoSaved(record,false);invalidate()}}
      onAutoSaved={(record,contactsChanged)=>{onAutoSaved(record,contactsChanged);invalidate()}}
      onDirty={editDirty} onBusy={editBusy} onMessage={onMessage} onAuthRequired={onAuthRequired}/></div>
    {view==='comercial'&&commercialContent}
    <div className="sales-record-secondary" hidden={view!=='comercial'} inert={editing||saving||moving}>

      {data.experienceId&&<div className="experience-actions">
        <button type="button" onClick={()=>openExperience(data.experienceId!,'dados')}>Experiência</button>
        <button type="button" onClick={()=>openExperience(data.experienceId!,'financeiro')}>Financeiro</button>
      </div>}
      {data.tracking&&<details className="erp-sales-detail"><summary>Acompanhamento · {data.tracking.commercialPhase}</summary><TrackingDetail card={data.tracking} onSave={invalidate}/></details>}
      {!data.experienceId&&!data.record.closedAt&&data.record.stage!=='rejeitados'&&data.record.origin!=='rework'&&data.record.origin!=='recurrence'&&<LinkExistingAtendimento record={data.record} onSave={invalidate}/>}
      {data.experienceId&&<LinkedAtendimento experienceId={data.experienceId} onOpen={onOpen}/>}
    </div>
    </div>
    {view==='comercial'&&<div hidden={journeyView!=='negotiation'} className="commercial-action-row" inert={editing||saving||moving}><div ref={setActionSlot}/>{!data.experienceId&&!data.record.closedAt&&data.record.stage!=='rejeitados'&&<a className="commercial-confirm" href={recordLink(id,'?comercial=1&aba=confirmacao&tela=experiencia')}>Confirmar</a>}</div>}
    {view==='comercial'&&<div className="commercial-full-pane notes-pane" hidden={journeyView!=='notes'}><Comments notesOnly id={id} refresh={refresh} onSave={invalidate}/></div>}
    {view==='comercial'&&journeyView==='tasks'&&<div className="commercial-full-pane tasks-pane">{tasks}</div>}

    {view==='comercial'&&journeyView==='history'&&<div className="commercial-full-pane history-pane"><Comments historyOnly id={id} refresh={refresh} onSave={invalidate}/></div>}
  </>}</main>
}

type DailySale={day:string;amount:string;vehicles:number}
type DashboardData={from:string;to:string;today:string;goal:string|null;owners:string[];metrics:SalesMetric[];priorities:{label:string;records:string[]}[];daily:DailySale[];approvedTotal:string}
function SalesChart({daily,from,to}:{daily:DailySale[];from:string;to:string}) {
  const values=new Map(daily.map(item=>[item.day,item]))
  const count=Math.floor((Date.parse(to)-Date.parse(from))/86400000)+1
  const days=count<=93?Array.from({length:count},(_,i)=>{const day=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10);return values.get(day)??{day,amount:'0',vehicles:0}}):daily
  const amountMax=Math.max(1,...days.map(x=>Number(x.amount))),vehicleMax=Math.max(1,...days.map(x=>x.vehicles))
  const width=Math.max(320,days.length*25+92),left=54,right=width-33,top=17,bottom=169,step=(right-left)/Math.max(1,days.length)
  const x=(i:number)=>left+step*(i+.5), yMoney=(value:number)=>bottom-value/amountMax*(bottom-top),yCount=(value:number)=>bottom-value/vehicleMax*(bottom-top)
  const moneyTick=new Intl.NumberFormat('pt-BR',{notation:'compact',maximumFractionDigits:1})
  return <section className="sales-chart"><h2>Vendas por dia</h2><div className="sales-chart-scroll">
    <svg viewBox={'0 0 '+width+' 197'} role="img" aria-label="Gráfico de valor aprovado em reais e quantidade de novas experiências vendidas por dia" style={{minWidth:Math.min(width,2600)}}>
      {[0,1,2,3,4].map(i=>{const y=bottom-i*(bottom-top)/4;return <g key={i}><line x1={left} x2={right} y1={y} y2={y} stroke="#dbe4ed"/><text x={left-4} y={y+3} textAnchor="end" fill="#244b79" fontSize="10">{moneyTick.format(amountMax*i/4)}</text>{i%2===0&&<text x={right+5} y={y+3} fill="#c46b17" fontSize="10">{Number((vehicleMax*i/4).toFixed(1))}</text>}</g>})}
      {days.map((item,i)=><g key={item.day}><rect x={x(i)-Math.min(step*.68,31)/2} y={yMoney(Number(item.amount))} width={Math.min(step*.68,31)} height={bottom-yMoney(Number(item.amount))} rx="2" fill="#244b79"><title>{calendarDay(item.day)} · {money(item.amount)}</title></rect>{(i%Math.max(1,Math.ceil(days.length/12))===0||i===days.length-1)&&<text x={x(i)} y={bottom+16} fontSize="9" textAnchor="middle" fill="#536b88">{item.day.slice(8,10)}/{item.day.slice(5,7)}</text>}</g>)}
      <polyline fill="none" stroke="#e88128" strokeWidth="2.2" points={days.map((item,i)=>x(i)+','+yCount(item.vehicles)).join(' ')}/>
      {days.map((item,i)=><circle key={item.day} cx={x(i)} cy={yCount(item.vehicles)} r="2.8" fill="#e88128"><title>{calendarDay(item.day)} · {item.vehicles} experiências</title></circle>)}
    </svg>
  </div><div className="sales-chart-legend"><span><i/>Valor aprovado (R$)</span><span><i/>Experiências vendidas</span></div>
  {count>93&&<small>Período extenso: exibindo os dias com atividade.</small>}
  </section>
}
function Dashboard({term,query,setQuery}:{term:string;query:string;setQuery:(query:string)=>void}) {
  const owner=new URLSearchParams(query).get('owner')??''
  const read=useRead<DashboardData>(endpoint+'/dashboard?'+filteredSearch(query,term))
  const data=read.data
  const progress=data?.goal&&Number(data.goal)>0?100*Number(data.approvedTotal)/Number(data.goal):null
  return <>
    <h1 className="sr-only">Desempenho</h1>{term&&<p className="sales-filtered-summary">Desempenho filtrado · {term}</p>}<ReadStatus read={read}/>
    {data&&<>
      <form className="erp-sales-fields erp-sales-filters" key={data.from+'-'+data.to+'-'+owner} onSubmit={event=>{
        event.preventDefault();setQuery(new URLSearchParams([...formData(event)].map(([key,value])=>[key,String(value)])).toString())
      }}>
        <label>Início<input name="from" type="date" defaultValue={data.from} required/></label>
        <label>Fim<input name="to" type="date" defaultValue={data.to} required/></label>
        <label>Vendedor<select name="owner" defaultValue={owner}><option value="">Todos</option>{data.owners.map(o=><option key={o}>{o}</option>)}</select></label>
        <button className="erp-sales-filter-button">Aplicar</button>
      </form>
      {!term&&<section className="sales-goal"><h2>Meta do período</h2><div><strong>{money(data.approvedTotal)}</strong><span>{progress===null?'Sem meta definida':progress.toLocaleString('pt-BR',{maximumFractionDigits:1})+'%'}</span></div>{progress!==null&&<><progress max="100" value={Math.min(progress,100)}/><small>Meta: {money(data.goal)}</small></>}</section>}
      <div className="erp-sales-metrics erp-sales-dashboard-cards">{data.metrics.map(metric=><section key={metric.label} title={metric.definition}><h2>{metric.label}</h2><strong>{metric.value}</strong></section>)}</div>
      <SalesChart daily={data.daily??[]} from={data.from} to={data.to}/>
      <h2>Prioridades do dia</h2>
      <div className="erp-sales-metrics erp-sales-dashboard-cards">{data.priorities.map((priority,i)=><section key={priority.label}><h3>{priority.label}</h3><strong>{priority.records.length}</strong><a href={i<2?'/vendas/funil':'/vendas/acompanhamento'}>Consultar</a></section>)}</div>
    </>}
  </>
}
function GoalSettings(){
  const [query,setQuery]=useState(''),[refresh,setRefresh]=useState(0),[owner,setOwner]=useState('')
  const read=useRead<DashboardData>(endpoint+'/dashboard?'+query,refresh),write=useWrite(()=>setRefresh(n=>n+1))
  const data=read.data
  return <section className="erp-sales-detail"><h2>Metas comerciais</h2><ReadStatus read={read}/>
    {data&&<form className="erp-sales-fields" key={data.from+'-'+data.to+'-'+owner+'-'+refresh} onSubmit={event=>{
      event.preventDefault();const form=formData(event),from=field(form,'from'),to=field(form,'to'),selected=field(form,'owner');setOwner(selected);setQuery(new URLSearchParams({from,to,owner:selected}).toString());void write.save(endpoint+'/goals',{from,to,owner:selected,amount:field(form,'amount')})
    }}>
      <label>Início<input name="from" type="date" defaultValue={data.from} required/></label><label>Fim<input name="to" type="date" defaultValue={data.to} required/></label>
      <label>Vendedor<select name="owner" defaultValue={owner}><option value="">Todos</option>{data.owners.map(o=><option key={o}>{o}</option>)}</select></label>
      <label>Meta em reais<input name="amount" inputMode="decimal" defaultValue={data.goal??''} required maxLength={16}/></label><button disabled={write.busy}>Salvar meta</button>
      <WriteStatus write={write}/>
    </form>}
  </section>
}
export function SalesSettings() {
  const [refresh,setRefresh]=useState(0)
  const read=useRead<{stages:SalesStage[]}>(endpoint+'/stages',refresh)
  const write=useWrite(()=>setRefresh(count=>count+1))
  return <section className="erp-sales">
    <GoalSettings/><h2>Etapas do Funil</h2>
    <p>As cadências usam minutos corridos. O retorno programado prevalece.</p><ReadStatus read={read}/><WriteStatus write={write}/>
    {read.data?.stages.map(stage=><form className="erp-sales-fields" key={stage.id} onSubmit={event=>{
      event.preventDefault()
      const form=formData(event)
      void write.save(endpoint+'/stages',{id:stage.id,label:field(form,'label'),minutes:stage.minutes===null?null:Number(field(form,'minutes'))})
    }}>
      <label>Nome da etapa<input name="label" defaultValue={stage.label} required maxLength={80}/></label>
      {stage.minutes!==null&&<label>Cadência em minutos<input name="minutes" type="number" min="1" max="527040" defaultValue={stage.minutes} required/></label>}
      <button disabled={write.busy}>Salvar etapa</button>
    </form>)}
  </section>
}
function SalesTracking({openExperience,search,updateFilters,term,onBusy}:{openExperience:(id:string,componentKey?:string)=>void;search:string;updateFilters:(values:Record<string,string>)=>void;term:string;onBusy?:(busy:boolean)=>void}){
  const params=new URLSearchParams(search),components=params.get('visao')==='componentes',experience=params.get('experiencia')??undefined
  return <>
    <nav className="acquisition-view-toggle" aria-label="Visões de acompanhamento">
      <button type="button" aria-pressed={!components} onClick={()=>updateFilters({visao:'',experiencia:'',componente:''})}>Veículos</button>
      <button type="button" aria-pressed={components} onClick={()=>updateFilters({visao:'componentes',experiencia:'',componente:''})}>Componentes</button>
    </nav>
    {components?<>{experience&&<button type="button" className="acquisition-all" onClick={()=>updateFilters({experiencia:'',componente:''})}>Todos os veículos</button>}<AcquisitionComponents mode="sales" experienceId={experience} term={term} focusKey={params.get('componente')??''} onOpenExperience={openExperience} onBusy={onBusy}/></>:<Tracking openExperience={openExperience} term={term}/>}
  </>
}

export default function Sales({view,openRecord,openExperience,openComplement,search,updateFilters,dashboardQuery,setDashboardQuery,onBusy}:{
  view:string;openRecord:(id:string)=>void;openExperience:(id:string,componentKey?:string)=>void;openComplement:(id:string)=>void;search:string;updateFilters:(values:Record<string,string>)=>void
  dashboardQuery:string;setDashboardQuery:(query:string)=>void;onBusy?:(busy:boolean)=>void
}) {
  const term=new URLSearchParams(search).get('q')?.trim()??''
  const views:Record<string,ReactNode>={funil:<Funnel openRecord={openRecord} openComplement={openComplement} search={search} updateFilters={updateFilters}/>,acompanhamento:<SalesTracking openExperience={openExperience} search={search} updateFilters={updateFilters} term={term} onBusy={onBusy}/>,desempenho:<Dashboard term={term} query={dashboardQuery} setQuery={setDashboardQuery}/>}
  return <main className="erp-sales">{views[view]??<p>Visão de Vendas indisponível.</p>}</main>
}
