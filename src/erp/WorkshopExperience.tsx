import {entryPurposeLabels} from '../../shared/entry-inspection'
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react'
import {workshopPhases,type DeliveryPlan,type WorkshopPhase} from '../../shared/erp'
import type {ProductionBudget,ProductionOverview} from '../../shared/production'
import type {WorkOrder} from '../../shared/work-order'
import {taskStatuses,type Task} from '../../shared/erp-tasks'
import {currency,decimal,inputCents} from '../finance-format'
import {api,type RequestFailure} from '../api'
import AcquisitionComponents from './AcquisitionComponents'
import {ExperienceFinancePanel} from '../ExperienceFinancePanel'
import ExperienceCopilot from './ExperienceCopilot'
import {WorkspaceIcon} from './Navigation'
import {TaskCenter} from './TaskCenter'
import {Comments,CommercialHandoff,TrackingDetail} from './Sales'
import type {TrackingCard} from '../../shared/sales'
import {scenarioLabel,type Scenario,type CommercialWorkspace} from '../../shared/commercial'
import {money} from '../money'
import {useAutoRefresh} from './useAutoRefresh'
import {newTask,saveTask,TaskEditor} from './Tasks'
import {displayDay,workshopApi,type PhasePresentation,type YardVehicle} from './workshop-client'
import {calendarWeeks,localWorkshopDay} from './workshop-calendar'
import type {EntryInspection} from '../../shared/entry-inspection'
import VehiclePaint from './VehiclePaint'
import './workshop-experience.css'

export const experienceTabs = [
  {id:'dados',label:'Dados',icon:'conta'},
  {id:'vistorias',label:'Vistorias',icon:'tarefas'},
  {id:'oss',label:'OSs',icon:'document'},
  {id:'componentes',label:'Componentes',icon:'estoque'},
  {id:'pendencias',label:'Solicitações',icon:'tarefas'},
] as const
const salesTabs = [
  {id:'dados',label:'Dados',icon:'conta'},
  {id:'orcamentos',label:'Orçamentos',icon:'document'},
  {id:'financeiro',label:'Financeiro',icon:'financeiro'},
  {id:'componentes',label:'Componentes',icon:'estoque'},
  {id:'pendencias',label:'Solicitações',icon:'tarefas'},
  {id:'chat',label:'WhatsApp',icon:'conversas'},
] as const
export type ExperienceTab=typeof experienceTabs[number]['id']|typeof salesTabs[number]['id']
export function experienceTab(value:string|null,sales=false):ExperienceTab{return (sales?salesTabs:experienceTabs).find(tab=>tab.id===value)?.id??'dados'}

type Movement={id:string;happenedAt:string;action:string;note:string|null;operator:string;phase:WorkshopPhase;completedPhase?:WorkshopPhase;departedOn?:string|null;reason?:string|null}
type ExperienceIdentity={number:string|null;brand:string;model:string;fabricationYear:string|null;modelYear:string|null;commercialOwner:string;supervisor:string}
type SavedPlan={recordedAt:string;operator:string;origin:string;deliveryDate:string|null;plan:DeliveryPlan}
type PlanningHistory={original:SavedPlan|null;revisions:SavedPlan[];closure:{recordedAt:string;status:string;observedPhases:WorkshopPhase[]}|null}
const planningStatus:Record<string,string>={unplanned:'Encerrado sem planejamento registrado','unplanned-with-observations':'Sem planejamento registrado · com acompanhamento','planned-untracked':'Encerrado sem acompanhamento',partial:'Acompanhamento parcial',complete:'Acompanhamento completo (fases registradas)'}
type VehicleDetails={planning?:PlanningHistory;vehicle:YardVehicle;identity:ExperienceIdentity;phases:PhasePresentation[];events:Movement[];plan:DeliveryPlan;holidays?:{day:string;name:string}[]}
const actions={entry:'Registrar entrada',reentry:'Registrar nova entrada','yard-exit':'Saída do pátio','confirm-yard-delivery':'Entrega confirmada após saída do pátio',phase:'Alterar fase',observe:'Etapa informada','awaiting-start':'Aguardando início',block:'Operação pausada',unblock:'Operação retomada',quality:'Registrar problema de qualidade',departure:'Registrar saída','return-without-work':'Devolução sem execução','commercial-close':'Encerrar comercialmente'}
type Action=keyof typeof actions
const stamp=(iso:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(iso))
const operatorLabel=(value:string)=>value.startsWith('Sessão Web ')?'Sessão Web '+value.slice(11,19):value
const pendingTask=(task:Task)=>task.status!=='done'&&task.status!=='approved'

const planReasons:Record<NonNullable<DeliveryPlan['reason']>,string>={
  authorization:'Sem OS para programação por pontos.',entry:'Aguardando entrada do veículo.',
  date:'Informe a data prevista de entrega.',points:'A OS não possui pontos técnicos suficientes.',
  mapping:'Existem etapas técnicas sem correspondência operacional.',interval:'O intervalo não contém dias úteis válidos.',
  consolidation:'O escopo autorizado mudou. É necessária uma nova OS consolidada.',remaining:'Nenhuma fase com energia restante prevista; a conclusão precisa ser confirmada.' ,
}
const detailsStartAfterOriginal=(plan:DeliveryPlan,enteredAt:string|null)=>!!enteredAt&&!!plan.start&&plan.start>localWorkshopDay(enteredAt)
function PhaseTracker({vehicle,phases,events,plan}:VehicleDetails){
  const completed=new Map<WorkshopPhase,string>()
  for(const event of events)if(event.completedPhase&&!completed.has(event.completedPhase))completed.set(event.completedPhase,event.happenedAt)
  const visited=new Map<WorkshopPhase,string>()
  for(const event of [...events].reverse())if(['phase','observe','departure','entry'].includes(event.action))visited.set(event.phase,event.happenedAt)
  const today=localWorkshopDay(new Date().toISOString())
  const currentPhase=phases.find(phase=>phase.id===vehicle.phase)
  return <>
    <div className="experience-section-heading"><h2>Andamento do veículo</h2>
      <span className={'experience-phase-badge erp-phase-'+(currentPhase?.tone??'neutral')}>{vehicle.awaitingStart?'Aguardando início':<>{vehicle.phaseProjected?'Prevista · ':vehicle.observedAt?'Último registro · ':''}{currentPhase?.label??vehicle.phase}</>}</span>
    </div>
    {vehicle.observedAt&&<small>Última atualização: {stamp(vehicle.observedAt)}</small>}
    {plan.replanned&&<small>Programação por pontos do trabalho restante.</small>}
    {plan.replanned&&plan.start&&detailsStartAfterOriginal(plan,vehicle.enteredAt)&&<small>O trabalho restante foi redistribuído em uma janela mais curta.</small>}
    {plan.phase&&vehicle.present&&vehicle.phase!=='finished'&&<small>Fase prevista: {phases.find(item=>item.id===plan.phase)?.label??plan.phase}</small>}
    {plan.reason?<small>{planReasons[plan.reason]}{plan.overdue&&vehicle.present?' · Entrega vencida':''}</small>:<small>{plan.manual?'Programação manual · Horário de Brasília':plan.totalPoints+' pts distribuídos pelos dias úteis · Prazos previstos'}{plan.overdue&&vehicle.present?' · Entrega vencida':''}</small>}
    <ol className="experience-tracker" aria-label="Etapas do veículo">{phases.map(phase=>{
      const planned=plan.phases.find(item=>item.phase===phase.id)
      const current=vehicle.phase===phase.id,seen=phase.id==='scheduled'||visited.has(phase.id)
      const past=!!planned&&planned.due<today
      const notApplicable=!plan.manual&&!plan.reason&&!planned&&!plan.scopePhases?.includes(phase.id)&&!seen&&!current&&!['scheduled','entry-inspection','finished','departed'].includes(phase.id)
      const state=notApplicable?'not-applicable':current?'current':seen?'done':past?'planned-past':'pending'
      const recorded=visited.get(phase.id),finished=completed.get(phase.id)
      const day=notApplicable?null:planned?.due??(phase.id==='scheduled'?vehicle.scheduledEntry.slice(0,10):phase.id==='finished'?vehicle.deliveryDate:recorded?localWorkshopDay(recorded):null)
      const status=notApplicable?'Não prevista na OS vigente':current?(vehicle.phaseProjected?'Fase prevista':'Fase atual'):finished?'Conclusão registrada':seen?'Registrada (não comprova conclusão)':past?'Prazo previsto decorrido':plan.replanned&&!planned?'Sem registro de execução':'Aguardando'
      const description=phase.label+' · '+status+(day?' · '+displayDay(day):'')+(planned?.time?' às '+planned.time:'')+(planned?.points?' · '+planned.points+' pts':'')+(finished?' · Conclusão: '+stamp(finished):'')+(recorded?' · Registro: '+stamp(recorded):'')
      return <li key={phase.id} className={'erp-phase-'+phase.tone} data-phase={phase.id} data-state={state} aria-current={current?'step':undefined} aria-label={description} title={description}>
        <span className="experience-tracker-date">{day?<time dateTime={day}><span>{day.slice(8,10)}</span><span>/{day.slice(5,7)}</span></time>:'—'}{planned?.time&&<span>{planned.time}</span>}</span>
        <span className="experience-tracker-dot" aria-hidden="true">{notApplicable?'×':current?'●':finished?'✓':seen?'•':past?'–':''}</span>
        <strong className="experience-tracker-label">{phase.label}</strong>
      </li>
    })}</ol>
    <div className="experience-tracker-legend" aria-label="Legenda"><span>• Registrada</span><span>✓ Conclusão registrada</span><span>● Atual / prevista</span><span>– Prazo decorrido</span><span className="experience-tracker-disabled">× Não prevista</span></div>
  </>
}

function CommercialPhaseTracker({vehicle,phases,events,plan}:VehicleDetails){
 // Keep the six commercial columns stable; resolve operational phases using the server's configured correspondence.
 const stages=[...new Map(workshopPhases.map(p=>[p.commercial,p.tone])).entries()]
 const commercialByPhase=new Map(phases.map(p=>[p.id,p.commercial]))
 const current=commercialByPhase.get(vehicle.phase)
 const visited=new Set(events.filter(e=>['phase','observe','departure','entry'].includes(e.action)).map(e=>commercialByPhase.get(e.phase)))
 visited.add('Agendado')
 const latest=vehicle.observedAt??events[0]?.happenedAt
 const labels:Record<string,string>={Agendado:'Agend.',Inspeção:'Insp.',Produção:'Prod.',Acabamento:'Acab.',Finalizado:'Final.',Fechamento:'Fech.'}
 return <>
 <div className="experience-section-heading"><h2>Andamento do veículo</h2><span className={'commercial-progress-date'+(plan.overdue&&vehicle.present?' experience-warning':'')}>{vehicle.deliveryDate?'Entrega: '+displayDay(vehicle.deliveryDate):'Entrega a definir'}{plan.overdue&&vehicle.present?' · Prazo vencido':''}</span></div>
 <ol className="experience-tracker commercial-experience-tracker" aria-label="Etapas comerciais">{stages.map(([phase,tone])=>{
 const active=phase===current,recorded=visited.has(phase)
 const state=active?'current':recorded?'done':'pending'
 const description=phase+(active?(vehicle.phaseProjected?' · Prevista':' · Situação atual'):recorded?' · Registrada':' · Sem registro')
 return <li key={phase} className={'erp-phase-'+tone} data-state={state} data-phase={phase} aria-current={active?'step':undefined} aria-label={description} title={description}><span className="experience-tracker-dot" aria-hidden="true">{active?'●':recorded?'•':''}</span><strong className="experience-tracker-label"><span className="commercial-phase-full">{phase}</span><span className="commercial-phase-short" aria-hidden="true">{labels[phase]??phase}</span></strong></li>
 })}</ol>
 <small>{vehicle.awaitingStart?'Aguardando início · ':vehicle.phaseProjected?'Etapa prevista, não confirmada · ':''}{latest?'Última atualização: '+stamp(latest):'Sem atualização de andamento registrada'}</small>
 {vehicle.blocked&&<small className="experience-warning">Operação em pausa</small>}
 {plan.reason&&<small>{planReasons[plan.reason]}</small>}
 </>
}

const calendarShort:Record<WorkshopPhase,string>={scheduled:'Agend.', 'entry-inspection':'Entrada',disassembly:'Desmont.',bodywork:'Funilaria',preparation:'Prep.',paint:'Pintura','technical-services':'Serv. téc.',detailing:'Estética',cleaning:'Limpeza','exit-inspection':'Insp. saída',finished:'Entrega',departed:'Saiu'}
function ExperienceCalendar({vehicle,phases,plan,holidays=[]}:VehicleDetails){
  const start=vehicle.enteredAt?localWorkshopDay(vehicle.enteredAt):vehicle.scheduledEntry.slice(0,10)
  const end=vehicle.deliveryDate
  const weeks=start&&end?calendarWeeks(start,end):[]
  const today=localWorkshopDay(new Date().toISOString())
  const holidayNames=new Map(holidays.map(holiday=>[holiday.day,holiday.name]))
  const scheduled=new Map<string,{phase:WorkshopPhase;label:string;short:string}[]>()
  function place(day:string,phase:WorkshopPhase,label?:string){
    const name=label??phases.find(item=>item.id===phase)?.label??phase
    const items=scheduled.get(day)??[]
    items.push({phase,label:name,short:calendarShort[phase]})
    scheduled.set(day,items)
  }
  if(start)place(start,vehicle.enteredAt?'entry-inspection':'scheduled',vehicle.enteredAt?'Entrada registrada':'Entrada agendada')
  for(const stage of plan.phases)place(stage.due,stage.phase)
  if(end)place(end,'finished','Entrega prevista')
  if(vehicle.departedAt&&(!vehicle.yardExitRecordedAt||vehicle.yardDeliveryConfirmed))place(localWorkshopDay(vehicle.departedAt),'departed','Saída registrada')
  return <div className="experience-calendar" aria-label="Calendário operacional">
    <div className="experience-section-heading"><h3>Planejamento semanal</h3>{end&&<small>Entrega: {displayDay(end)}</small>}</div>
    {!end?<p>Informe a data de entrega para visualizar o calendário.</p>:!weeks.length?<p>Período de planejamento inválido.</p>:<>
      <table className="experience-calendar-grid" aria-label="Planejamento semanal do veículo">
        <thead><tr>{['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'].map(day=><th key={day} scope="col">{day}</th>)}</tr></thead>
        <tbody>{weeks.map((week,index)=><tr key={index}>{week.map((day,column)=>{
          if(!day)return <td key={column} className="experience-calendar-blank" aria-hidden="true"/>
          const holiday=holidayNames.get(day)
          return <td key={column} data-date={day} data-non-working={column>=5||!!holiday?'true':undefined} data-today={day===today?'true':undefined} data-delivery={day===end?'true':undefined} data-before-entry={day<start?'true':undefined} title={holiday??undefined}>
            <div className="experience-calendar-cell">
              <time dateTime={day}>{day.slice(8,10)}/{day.slice(5,7)}</time>
              {holiday&&<span className="experience-calendar-holiday" aria-label={'Feriado: '+holiday}>Feriado</span>}
              {(scheduled.get(day)??[]).map(item=><span key={item.phase} data-phase={item.phase} className={'experience-calendar-event erp-phase-'+(phases.find(phase=>phase.id===item.phase)?.tone??'neutral')} title={item.label}><span className="experience-calendar-short" aria-hidden="true">{item.short}</span><span className="experience-calendar-full">{item.label}</span></span>)}
            </div>
          </td>
        })}</tr>)}</tbody>
      </table>
      <small>Datas de conclusão previstas · Fins de semana e feriados em cinza.</small>
    </>}
  </div>
}

function ExperienceData({details,reload,onBusy,onAuthRequired,sales=false,commercialActions,editIdentity}:{details:VehicleDetails;editIdentity?:()=>void;reload:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;sales?:boolean;commercialActions?:ReactNode}){
  const {vehicle,events,identity,plan}=details
  const planFields=details.phases.filter(item=>!['scheduled','departed'].includes(item.id))
  const [notesVersion,setNotesVersion]=useState(0)
  const [observing,setObserving]=useState<number|null>(null)
  const observationKey=useRef(crypto.randomUUID())
  const [pending,setPending]=useState(false),[error,setError]=useState('')
  const [date,setDate]=useState<string|null>(null),[expectedDate,setExpectedDate]=useState<string|null>(null)
  const locked=useRef(false)
  const [yardDraft,setYardDraft]=useState<{action:'yard-exit'|'reentry';revision:number}|null>(null)
  const [unknownExitDate,setUnknownExitDate]=useState(false)
  const yardKey=useRef(crypto.randomUUID())
  async function run(work:()=>Promise<unknown>,after:()=>void){
    if(locked.current)return
    locked.current=true;setPending(true);onBusy(true);setError('')
    try{await work();after();reload()}
    catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
    finally{locked.current=false;setPending(false);onBusy(false)}
  }
  function savePlan(mode:'manual'|'proportional',deadlines?:Record<string,string>){
    if(mode==='proportional'&&plan.phases.length&&!window.confirm('Substituir a programação atual pela distribuição por pontos? Os horários manuais ficarão no histórico.'))return
    void run(()=>workshopApi('/stage-plan',{experienceId:vehicle.experienceId,revision:vehicle.revision,
      expectedDeliveryDate:vehicle.deliveryDate,mode,deadlines}),()=>{})
  }
  const progress=<section className="experience-section experience-plan" aria-label="Andamento do veículo">
      {sales?<CommercialPhaseTracker {...details}/>:<PhaseTracker {...details}/>}
      {!sales&&vehicle.present&&<div className="experience-actions">
        {observing===null&&<button type="button" className="experience-secondary" disabled={pending} onClick={()=>setObserving(vehicle.revision)}>Atualizar etapa atual</button>}
        <button type="button" className="experience-secondary" disabled={pending} onClick={()=>void run(()=>workshopApi('/movement',{
          experienceId:vehicle.experienceId,revision:vehicle.revision,requestId:crypto.randomUUID(),action:vehicle.blocked?'unblock':'block'
        }),()=>{})}>{vehicle.blocked?'Retomar operação':'Pausar operação'}</button>
      </div>}
      {observing!==null&&vehicle.present&&<form className="experience-form" onChange={()=>{observationKey.current=crypto.randomUUID()}} onSubmit={event=>{
        event.preventDefault()
        const data=new FormData(event.currentTarget),phase=data.get('phase')
        void run(()=>workshopApi('/movement',{experienceId:vehicle.experienceId,revision:observing,requestId:observationKey.current,action:phase==='waiting'?'awaiting-start':phase==='finished'?'phase':'observe',...(phase==='waiting'?{}:{phase}),operator:data.get('operator'),note:data.get('note')}),()=>{setObserving(null);observationKey.current=crypto.randomUUID()})
      }}>
        <label>Etapa real<select name="phase" defaultValue={vehicle.awaitingStart?'waiting':vehicle.phase} required disabled={pending}>
          <option value="waiting">Aguardando início</option>
          {planFields.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <small>Após aprovar a vistoria final, selecione Aguardando entrega. A mudança de etapa não autoriza serviços.</small>
        <label>Responsável<input name="operator" maxLength={120} required defaultValue={identity.supervisor} disabled={pending}/></label>
        <label>Observação (opcional)<input name="note" maxLength={1000} disabled={pending}/></label>
        <div className="experience-actions"><button className="primary-btn" disabled={pending}>Atualizar etapa</button><button type="button" className="experience-secondary" onClick={()=>setObserving(null)} disabled={pending}>Cancelar</button></div>
      </form>}
      {!sales&&!vehicle.cancelled&&!vehicle.yardExitRecordedAt&&!vehicle.departedAt&&vehicle.phase!=='finished'&&
        <details className="experience-legacy-control" key={vehicle.experienceId+'-'+vehicle.revision+'-'+vehicle.deliveryDate}>
          <summary>Programar etapas</summary>
          <form className="experience-form" onSubmit={event=>{
            event.preventDefault()
            const form=new FormData(event.currentTarget),deadlines:Record<string,string>={}
            for(const {id} of planFields){
              const day=form.get(id),time=form.get(id+'-time')
              if(time&&!day){setError('Informe a data da etapa com horário previsto.');return}
              if(day)deadlines[id]=String(day)+(time?'T'+time:'')
            }
            savePlan('manual',deadlines)
          }}>
            <small>Conclusão prevista em horário de Brasília. Deixe em branco as etapas sem previsão.</small>
            {planFields.map(({id,label})=>{
              const saved=plan.phases.find(item=>item.phase===id)
              return <div className="experience-stage-date" key={id}>
                <label>{label}<input type="date" name={id} defaultValue={saved?.due} disabled={pending}/></label>
                <label>Hora<input aria-label={'Hora de '+label} type="time" name={id+'-time'} defaultValue={saved?.time} disabled={pending}/></label>
              </div>
            })}
            <div className="experience-actions">
              <button className="primary-btn" disabled={pending}>Salvar programação</button>
              {vehicle.present&&vehicle.deliveryDate&&vehicle.hasIssuedBudget&&<button className="experience-secondary" type="button" disabled={pending} onClick={()=>savePlan('proportional')}>Reprogramar por pontos</button>}
            </div>
          </form>
        </details>}
      {!sales&&<ExperienceCalendar {...details}/>}
      {!sales&&details.planning?.original&&<details className="experience-legacy-control"><summary>Primeiro planejamento registrado e revisões</summary>
        <small>Registro em {stamp(details.planning.original.recordedAt)} · entrega {details.planning.original.deliveryDate?displayDay(details.planning.original.deliveryDate):'—'}. Não representa execução.</small>
        <ul>{details.planning.original.plan.phases.map(item=><li key={item.phase}>{details.phases.find(phase=>phase.id===item.phase)?.label??item.phase} · {displayDay(item.due)}{item.time&&' às '+item.time}{item.points&&' · '+item.points+' pts'}</li>)}</ul>
        <ul>{details.planning.revisions.map((item,index)=><li key={index}>{stamp(item.recordedAt)} · {item.origin} · {operatorLabel(item.operator)}<ul>{item.plan.phases.map(stage=><li key={stage.phase}>{details.phases.find(phase=>phase.id===stage.phase)?.label??stage.phase}: {displayDay(stage.due)}{stage.time&&' às '+stage.time}</li>)}</ul></li>)}</ul>
      </details>}
      {!sales&&details.planning?.closure&&<p>{planningStatus[details.planning.closure.status]??details.planning.closure.status}</p>}
    </section>
  const overview=<section className="experience-section experience-overview" aria-label="Identificação e situação">
      <div className="experience-section-heading"><h2>{sales?'Dados cadastrais e do veículo':'Dados do veículo'}</h2>{sales&&editIdentity&&<button type="button" className="experience-secondary" onClick={editIdentity}>Abrir Atendimento e editar dados cadastrais</button>}</div>
      {vehicle.cancelled&&<strong className="experience-warning">Experiência cancelada</strong>}
      {vehicle.blocked&&<strong className="experience-warning">Operação em pausa</strong>}
      <dl className="experience-fields">
        <div><dt>Veículo</dt><dd>{vehicle.model||'Não informado'}</dd></div>
        <div><dt>Placa</dt><dd>{vehicle.plate||'Pendente'}</dd></div>
        <div><dt>Cliente</dt><dd>{vehicle.customer||'—'}</dd></div>
        <div><dt>Pagador</dt><dd>{vehicle.payer||'—'}</dd></div>
        <div><dt>Ano</dt><dd>{vehicle.year||'—'}</dd></div>
        <div><dt>Situação física</dt><dd>{vehicle.present?'Na oficina':(vehicle.departedAt||vehicle.yardExitRecordedAt)?'Saiu':'Aguardando entrada'}</dd></div>
        <div><dt>Entrada prevista</dt><dd>{vehicle.scheduledEntry?displayDay(vehicle.scheduledEntry)+' '+vehicle.scheduledEntry.slice(11,16):'Sem agendamento'}</dd></div>
        <div><dt>Entrega prevista</dt><dd>{vehicle.deliveryDate?displayDay(vehicle.deliveryDate):'—'}</dd></div>
        {vehicle.enteredAt&&<div><dt>Entrada registrada</dt><dd>{stamp(vehicle.enteredAt)}</dd></div>}
        {vehicle.yardExitRecordedAt
          ? <div><dt>Data da saída do pátio</dt><dd>{vehicle.departedAt?displayDay(vehicle.departedAt):'Desconhecida'}</dd></div>
          : vehicle.departedAt&&<div><dt>Saída registrada</dt><dd>{stamp(vehicle.departedAt)}</dd></div>}
      </dl>
      {!sales&&vehicle.present&&<form className="experience-form experience-delivery-form" onSubmit={event=>{event.preventDefault();if(date)void run(()=>workshopApi('/delivery-date',{experienceId:vehicle.experienceId,deliveryDate:date,expectedDate}),()=>setDate(null))}}>
        <label>Data prevista de entrega<input aria-label="Data prevista de entrega" type="date" value={date??vehicle.deliveryDate??''} onChange={event=>{if(date===null)setExpectedDate(vehicle.deliveryDate);setDate(event.target.value)}} required disabled={pending}/></label>
        {date!==null&&<div className="experience-actions"><button className="primary-btn" disabled={pending||!date}>Salvar previsão</button><button type="button" className="experience-secondary" onClick={()=>setDate(null)}>Cancelar</button></div>}
      </form>}
      {!yardDraft&&(vehicle.present||vehicle.yardExitRecordedAt&&!vehicle.yardDeliveryConfirmed)&&
        <button type="button" className="experience-secondary" disabled={pending} onClick={()=>{
          yardKey.current=crypto.randomUUID();setUnknownExitDate(false)
          setYardDraft({action:vehicle.present?'yard-exit':'reentry',revision:vehicle.revision});setError('')
        }}>{vehicle.present?'Registrar saída do pátio':'Registrar nova entrada'}</button>}
      {yardDraft&&<form className="experience-form" aria-label={yardDraft.action==='yard-exit'?'Saída do pátio':'Nova entrada'}
        onChange={()=>{yardKey.current=crypto.randomUUID()}} onSubmit={event=>{
          event.preventDefault()
          const form=new FormData(event.currentTarget)
          void run(()=>workshopApi('/movement',{
            experienceId:vehicle.experienceId,revision:yardDraft.revision,requestId:yardKey.current,
            action:yardDraft.action,note:form.get('yardNote'),
            ...(yardDraft.action==='yard-exit'?{departedOn:unknownExitDate?null:form.get('departedOn'),reason:form.get('yardReason')}:{})
          }),()=>setYardDraft(null))
        }}>
        {yardDraft.action==='yard-exit'&&<>
          <label>Data da saída<input name="departedOn" type="date" max={localWorkshopDay(new Date().toISOString())} required={!unknownExitDate} disabled={pending||unknownExitDate}/></label>
          <label className="experience-date-unknown"><input type="checkbox" checked={unknownExitDate} disabled={pending} onChange={event=>setUnknownExitDate(event.target.checked)}/> Data desconhecida</label>
          <label>Motivo (opcional)<input name="yardReason" maxLength={200} disabled={pending}/></label>
        </>}
        <label>Observação (opcional)<textarea name="yardNote" maxLength={1000} disabled={pending}/></label>
        <div className="experience-actions">
          <button className="primary-btn" disabled={pending}>{pending?'Salvando…':yardDraft.action==='yard-exit'?'Confirmar saída':'Confirmar nova entrada'}</button>
          <button type="button" className="experience-secondary" disabled={pending} onClick={()=>{setYardDraft(null);setError('')}}>Cancelar</button>
        </div>
      </form>}
      {vehicle.requiresClassification&&<p className="experience-warning" role="status">Cadastro ou vínculo de OS pendente.</p>}
      {!sales&&!vehicle.cancelled&&(vehicle.present||vehicle.yardExitRecordedAt&&!vehicle.yardDeliveryConfirmed||vehicle.phase==='scheduled')&&
        <a className="experience-secondary" href={'/vendas/experiencias/'+encodeURIComponent(vehicle.experienceId)+'?aba=dados'}>
          {vehicle.phase==='scheduled'?'Registrar entrada em Vendas':'Registrar entrega em Vendas'}
        </a>}
      {error&&<p role="alert" className="experience-error">{error}</p>}
    </section>
  return <div className="experience-data">
    {sales?<>{overview}{progress}{commercialActions}</>:<>{progress}{overview}</>}
    <Comments id={vehicle.atendimentoId} experienceId={sales?undefined:vehicle.experienceId} refresh={notesVersion} onSave={()=>setNotesVersion(v=>v+1)}/>
    <details className="experience-section experience-legacy-control"><summary>Histórico de movimentações</summary>
      {!events.length?<p>Nenhuma movimentação registrada.</p>:<ul className="experience-history">{events.map(item=><li key={item.id}><strong>{actions[item.action as Action]??item.action}{['phase','observe'].includes(item.action)?' · '+(details.phases.find(phase=>phase.id===item.phase)?.label??item.phase):''}</strong>{item.completedPhase&&<small>Conclusão de {details.phases.find(p=>p.id===item.completedPhase)?.label}</small>}<small>{operatorLabel(item.operator)} · {stamp(item.happenedAt)}</small>{item.action==='yard-exit'&&<small>Data da saída · {item.departedOn?displayDay(item.departedOn):'Desconhecida'}</small>}{item.reason&&<p>Motivo · {item.reason}</p>}{item.note&&<p>{item.note}</p>}</li>)}</ul>}
    </details>
  </div>
}

function EntryInspectionRecord({vehicle,supervisor,refreshVersion,onBusy,onAuthRequired,reload}:{vehicle:YardVehicle;supervisor:string;refreshVersion:number;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;reload:()=>void}){
 const [data,setData]=useState<EntryInspection|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[operator,setOperator]=useState(supervisor),[notes,setNotes]=useState('')
 const [refresh,setRefresh]=useState(0)
 const lock=useRef(false)
 const polling=useAutoRefresh(!busy)
 useEffect(()=>{
  const ctrl=new AbortController()
  workshopApi<EntryInspection>('/entry-inspection?experienceId='+encodeURIComponent(vehicle.experienceId),undefined,ctrl.signal).then(value=>{if(!ctrl.signal.aborted){setData(value);setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}})
  return()=>ctrl.abort()
 },[vehicle.experienceId,refreshVersion,refresh,polling,onAuthRequired])
 async function save(){
  if(lock.current||!data||!vehicle.present||vehicle.commercialClosedAt||data.status==='completed'||!operator.trim())return
  const action=data.status==='not-started'?'start':'complete'
  if(action==='complete'&&!window.confirm('Concluir a vistoria de entrada?'))return
  lock.current=true;setBusy(true);onBusy(true);setError('')
  try{
   const result=await workshopApi<EntryInspection>('/entry-inspection',{experienceId:vehicle.experienceId,revision:data.revision,action,operator,notes})
   setData(result);setNotes('');reload()
  }catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
  finally{lock.current=false;setBusy(false);onBusy(false)}
 }
 return <section className="experience-section" aria-label="Registro da vistoria">
  <h2>Registro da vistoria</h2>
  {error&&<p role="alert" className="experience-error">{error} <button type="button" className="experience-secondary" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>Atualizar registro</button></p>}
  {!data&&!error&&<p role="status">Carregando registro…</p>}
  {data&&<><p><strong>{data.status==='completed'?'Concluída':data.status==='in-progress'?'Em andamento':'Não iniciada'}</strong></p>
   <p>Finalidade da entrada · {data.purpose?entryPurposeLabels[data.purpose]:'Sem registro'}</p>
   {data.history.map(event=><article className="experience-order" key={event.revision}><strong>{event.action==='start'?'Iniciada':'Concluída'} por {event.operator}</strong><small>{stamp(event.happenedAt)}</small>{event.notes&&<p>{event.notes}</p>}{event.budgetDecisions.length>0&&<small>{event.budgetDecisions.length} decisões técnicas registradas na conclusão</small>}</article>)}
   {data.status!=='completed'&&vehicle.present&&!vehicle.commercialClosedAt&&<form className="experience-form" onSubmit={event=>{event.preventDefault();void save()}}>
    <label>Responsável pela vistoria<input value={operator} onChange={event=>setOperator(event.target.value)} required maxLength={120} disabled={busy}/></label>
    <label>Observações da vistoria<textarea value={notes} onChange={event=>setNotes(event.target.value)} maxLength={3000} disabled={busy}/></label>
    <button type="submit" className="primary-btn" disabled={busy||!operator.trim()}>{data.status==='not-started'?'Iniciar vistoria':'Concluir vistoria'}</button>
   </form>}
   {data.status!=='completed'&&!vehicle.present&&<small>A vistoria exige a entrada física do veículo.</small>}
  </>}
 </section>
}

type OrderEntry={budget:ProductionBudget;revisions:WorkOrder[]}
function ExperienceOrders({vehicle,supervisor,onBusy,onAuthRequired,reload,inspection=false}:{vehicle:YardVehicle;supervisor:string;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;reload:()=>void;inspection?:boolean}){
  const base='/api/atendimentos/'+encodeURIComponent(vehicle.atendimentoId)
  const [entries,setEntries]=useState<OrderEntry[]|null>(null),[version,setVersion]=useState(0)
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [decision,setDecision]=useState<{id:string;kind:'approve'|'remarks'|'reject'}|null>(null),[reason,setReason]=useState(''),[operator,setOperator]=useState(supervisor)
  const polling=useAutoRefresh(!busy&&!decision)
  const lock=useRef(false)
  const path=(id:string)=>base+'/orcamentos/'+encodeURIComponent(id)
  useEffect(()=>{
    const ctrl=new AbortController()
    void api<ProductionOverview>(base+'/experiencia',{signal:ctrl.signal}).then(async overview=>{
      if(overview.experience?.id!==vehicle.experienceId)throw Error('O vínculo da experiência mudou. Volte ao Pátio e consulte novamente.')
      const linked=overview.budgets.filter(b=>!b.legacyOrder&&(b.workOrderNumber||b.state==='consented'||b.history.some(h=>h.origin==='technical')))
      return Promise.all(linked.map(async budget=>({budget,revisions:budget.workOrderNumber?await api<WorkOrder[]>(base+'/orcamentos/'+encodeURIComponent(budget.id)+'/os/revisoes',{signal:ctrl.signal}):[]})))
    }).then(rows=>{if(!ctrl.signal.aborted){setEntries(rows);setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}})
    return()=>ctrl.abort()
  },[base,vehicle.experienceId,version,polling,onAuthRequired])
  async function change(){
    if(lock.current||!decision)return
    lock.current=true;setBusy(true);onBusy(true);setError('');setNotice('')
    try {
      if(decision.kind!=='reject'){
        const order=await api<WorkOrder>(path(decision.id)+'/autorizacao-tecnica',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true,operator,...(decision.kind==='remarks'?{reason}:{})})})
        setNotice(order.number+' R'+String(order.revision??1).padStart(2,'0')+' emitida. Imprima e substitua a folha anterior.'+(decision.kind==='remarks'?' Solicitação encaminhada a Vendas.':''))
      }else{
        await api(path(decision.id)+'/rejeicao-tecnica',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason,operator})})
        setNotice('Orçamento reprovado e devolvido a Vendas.')
      }
      setDecision(null);setReason('');setVersion(v=>v+1);reload();window.dispatchEvent(new Event('funix:task-saved'))
    }catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
    finally{lock.current=false;setBusy(false);onBusy(false)}
  }
  const pdf=(id:string,rev:number)=>path(id)+'/os'+(rev===1?'':'/revisoes/'+rev)+'/pdf'
  const current=entries?.find(item=>item.revisions[0]?.operationalStatus==='current'&&!item.revisions[0].cancellation)
  const pending=entries?.filter(item=>item.budget.state==='consented')??[]
  const historical=entries?.filter(item=>item!==current&&item.budget.state!=='consented')??[]
  const showOrder=({budget,revisions}:OrderEntry,active:boolean)=>{
    const order=revisions[0]
    return <article className="experience-order" key={budget.id}>
      <div className="experience-section-heading"><h3>{order?.number??budget.documentNumber??budget.label}{order?.scope.orderIdentity&&' · R'+String(order.revision).padStart(2,'0')}</h3><span className={'experience-order-status '+(active?'issued':order?.cancellation?'cancelled':'')}>{active?'Vigente':order?.cancellation?'Cancelada':order?.operationalStatus==='review-required'?'Requer consolidação':order?'Substituída':'Reprovado'}</span></div>
      {order&&<><small>{budget.documentNumber??budget.label}{order.scope.sourceBudgetIds&&order.scope.sourceBudgetIds.length>1?' · '+order.scope.sourceBudgetIds.length+' ORs consolidadas':''} · {order.scope.lines.length} itens{order.scope.deliveryDate?' · Entrega na emissão '+displayDay(order.scope.deliveryDate):''}</small><a className="experience-secondary experience-pdf" href={pdf(budget.id,order.revision??1)} target="_blank" rel="noopener noreferrer"><WorkspaceIcon name="document"/> Consultar PDF da OS</a></>}
      {budget.history.at(-1)?.reason&&<small>{budget.history.at(-1)?.reason}</small>}
      {revisions.length>1&&<details><summary>Documentos históricos</summary>{revisions.slice(1).map(item=><p key={item.revision??1}><a href={pdf(budget.id,item.revision??1)} target="_blank" rel="noopener noreferrer">Emissão de {stamp(item.createdAt)}</a></p>)}</details>}
    </article>
  }
  return <section className="experience-section" aria-label={inspection?"Vistoria de entrada":"Ordens de serviço"}>
    <h2>{inspection?"Autorização técnica":"OS vigente"}</h2>
    {inspection&&<p>{!vehicle.present?"Aguardando entrada física do veículo.":"Confira os orçamentos consentidos, revise o diagnóstico quando necessário e registre a decisão técnica para cada orçamento."}</p>}
    {notice&&<p role="status" className="experience-success">{notice}</p>}{error&&<p role="alert" className="experience-error">{error}</p>}
    {!entries&&!error&&<p role="status">{inspection?"Carregando escopo técnico…":"Carregando OSs…"}</p>}
    {!inspection&&entries&&(!current?<p>Nenhuma OS vigente. {historical.some(item=>item.revisions[0]?.operationalStatus==='review-required')?'O escopo exige uma nova consolidação.':''}</p>:showOrder(current,true))}
    {inspection&&entries&&pending.length===0&&<p>Nenhum orçamento consentido aguardando aprovação técnica.</p>}
    {inspection&&pending.length>0&&<><h3>Escopo técnico a conferir</h3>{pending.map(({budget})=><article className="experience-order" key={budget.id}>
      <div className="experience-section-heading"><h3>{budget.documentNumber??budget.label}</h3><span className="experience-order-status waiting">Consentido</span></div>
      <a className="experience-secondary experience-pdf" href={path(budget.id)+'/pdf?view=1'} target="_blank" rel="noopener noreferrer">Consultar orçamento</a>
      {!vehicle.present?<small>Registre a entrada do veículo em Dados para aprovar.</small>:<>
        {decision?.id!==budget.id?<div className="experience-actions">
          <button className="primary-btn" disabled={busy||!!decision} onClick={()=>{setDecision({id:budget.id,kind:'approve'});setReason('')}}>Aprovar e gerar OS</button>
          <button className="experience-secondary" disabled={busy||!!decision} onClick={()=>{setDecision({id:budget.id,kind:'remarks'});setReason('')}}>Aprovar com ressalvas</button>
          <button className="experience-secondary" disabled={busy||!!decision} onClick={()=>{setDecision({id:budget.id,kind:'reject'});setReason('')}}>Reprovar</button>
        </div>:<form className="experience-form" onSubmit={event=>{event.preventDefault();void change()}}>
          <strong>{decision.kind==='approve'?'Aprovar o orçamento':decision.kind==='remarks'?'Liberar o escopo consentido e solicitar revisão':'Devolver a Vendas sem liberar este orçamento'}</strong>
          <label>Supervisor<input required value={operator} onChange={event=>setOperator(event.target.value)} maxLength={120} disabled={busy}/></label>
          {decision.kind!=='approve'&&<label>{decision.kind==='remarks'?'Ressalvas / serviços adicionais':'Motivo da reprovação'}<textarea required minLength={5} maxLength={500} value={reason} onChange={event=>setReason(event.target.value)} disabled={busy}/></label>}
          <div className="experience-actions"><button className="primary-btn" disabled={busy||!operator.trim()||(decision.kind!=='approve'&&reason.trim().length<5)}>Confirmar decisão</button><button className="experience-secondary" type="button" disabled={busy} onClick={()=>setDecision(null)}>Cancelar</button></div>
        </form>}
      </>}
    </article>)}</>}
    {!inspection&&historical.length>0&&<details><summary>Histórico ({historical.length})</summary>{historical.map(item=>showOrder(item,false))}</details>}
  </section>
}

function ExperienceTasks({vehicle,supervisor,onAuthRequired,onBusy,sales=false}:{vehicle:YardVehicle;supervisor:string;onAuthRequired:()=>void;onBusy:(busy:boolean)=>void;sales?:boolean}){
  const [items,setItems]=useState<Task[]|null>(null),[error,setError]=useState(''),[reload,setReload]=useState(0),[editing,setEditing]=useState<Task|null>(null),[busy,setBusy]=useState('')
  const [requesting,setRequesting]=useState(false),[operator,setOperator]=useState(supervisor),[description,setDescription]=useState(''),[requestNotice,setRequestNotice]=useState('')
  const requestId=useRef(crypto.randomUUID())
  const polling=useAutoRefresh(!busy&&!editing&&!requesting)
  async function sendRequest(event:FormEvent){
    event.preventDefault();if(busy)return;setBusy('request');onBusy(true);setError('')
    try{await workshopApi('/request-commercial',{experienceId:vehicle.experienceId,operator,description,requestId:requestId.current});requestId.current=crypto.randomUUID();setRequesting(false);setDescription('');setRequestNotice('Atualização solicitada a Vendas.');window.dispatchEvent(new Event('funix:task-saved'))}
    catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}
    finally{setBusy('');onBusy(false)}
  }
  useEffect(()=>{const refresh=()=>setReload(v=>v+1);window.addEventListener('funix:task-saved',refresh);return()=>window.removeEventListener('funix:task-saved',refresh)},[])
  useEffect(()=>{const ctrl=new AbortController();void api<{items:Task[]}>('/api/erp/tasks/items',{signal:ctrl.signal}).then(result=>{if(!ctrl.signal.aborted){setItems(result.items.filter(task=>task.atendimentoId===vehicle.atendimentoId||task.linkedIds?.includes(vehicle.atendimentoId)));setError('')}}).catch(cause=>{if(!ctrl.signal.aborted){setError(cause.message);if(cause.status===401)onAuthRequired()}});return()=>ctrl.abort()},[vehicle.atendimentoId,reload,polling,onAuthRequired])
  async function complete(task:Task){if(busy)return;setBusy(task.id);onBusy(true);setError('');try{await saveTask({...task,status:'done'})}catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}finally{setBusy('');onBusy(false)}}
  const remaining=items?.filter(pendingTask)??[],done=items?.filter(task=>!pendingTask(task))??[]
  const render=(task:Task)=> <li key={task.id}><div><strong>{task.title}</strong><small>{[task.owner,task.sector,task.priority].filter(Boolean).join(' · ')||'Sem responsável ou setor'}</small>{task.description&&<small className="experience-task-description">{task.description}</small>}{task.dueDate&&<small>Prazo: {displayDay(task.dueDate)}</small>}</div>{pendingTask(task)?<div className="experience-task-actions"><button className="experience-secondary" type="button" disabled={!!busy} onClick={()=>setEditing(task)}>Editar</button><button className="experience-secondary" type="button" disabled={!!busy} aria-label={'Concluir '+task.title} onClick={()=>void complete(task)}>Concluir</button></div>:<small>{taskStatuses[task.status]}</small>}</li>
  return <section className="experience-section" aria-label="Solicitações da experiência"><div className="experience-section-heading"><h2>Solicitações</h2><button className="primary-btn" type="button" onClick={()=>setEditing({...newTask(),atendimentoId:vehicle.atendimentoId,sector:sales?'Vendas':'Oficina'})}>Nova pendência</button></div>
    {!sales&&vehicle.present&&<button type="button" className="primary-btn" disabled={!!busy} onClick={()=>{requestId.current=crypto.randomUUID();setRequesting(true)}}>Solicitar atualização de orçamento</button>}
    {requesting&&<form className="experience-form" onSubmit={sendRequest}>
      <label>Supervisor<input value={operator} required maxLength={120} onChange={event=>setOperator(event.target.value)} disabled={!!busy}/></label>
      <label>Serviços e componentes necessários<textarea value={description} required minLength={5} maxLength={3000} onChange={event=>setDescription(event.target.value)} disabled={!!busy} placeholder="Ex.: trocar farol dianteiro esquerdo (1), reparar suporte…"/></label>
      <small>Vendas recebe a solicitação no To-do do responsável e formaliza o orçamento.</small>
      <div className="experience-actions"><button className="primary-btn" disabled={!!busy||!operator.trim()||description.trim().length<5}>Enviar a Vendas</button><button type="button" className="experience-secondary" onClick={()=>setRequesting(false)} disabled={!!busy}>Cancelar</button></div>
    </form>}
    {requestNotice&&<p role="status" className="experience-success">{requestNotice}</p>}
    {error&&<p role="alert" className="experience-error">{error}</p>}{!items&&!error&&<p role="status">Carregando pendências…</p>}{items&&!remaining.length&&<p>Nenhuma solicitação ou pendência em aberto.</p>}
    <ul className="experience-tasks">{remaining.map(render)}</ul>{done.length>0&&<details><summary>Concluídas ({done.length})</summary><ul className="experience-tasks">{done.map(render)}</ul></details>}
    {editing&&<TaskEditor initial={editing} recordId={editing.revision?vehicle.atendimentoId:undefined} quick includeSector onClose={()=>setEditing(null)} onSaved={()=>setEditing(null)}/>}
  </section>
}


type OpenAtendimento=(id:string,aba:string,version?:string,scenario?:string)=>boolean
async function createComplement(atendimentoId:string,name='Complemento'){
 return api<Scenario>('/api/atendimentos/'+encodeURIComponent(atendimentoId)+'/cenarios',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})})
}
function SalesExperienceControls({vehicle,reload,onBusy,onAuthRequired}:{vehicle:YardVehicle;reload:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void}){
 const [card,setCard]=useState<TrackingCard|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false)
 const polling=useAutoRefresh(!busy)
 useEffect(()=>{const ctrl=new AbortController();api<{tracking:TrackingCard|null}>('/api/erp/sales/records/'+encodeURIComponent(vehicle.atendimentoId)+'/summary',{signal:ctrl.signal}).then(r=>{if(!ctrl.signal.aborted){setCard(r.tracking);setError('')}}).catch(e=>{if(!ctrl.signal.aborted){setError(e.message);if(e.status===401)onAuthRequired()}});return()=>ctrl.abort()},[vehicle.atendimentoId,refresh,polling,onAuthRequired])
 const invalidate=()=>{setRefresh(v=>v+1);reload()}
 return <section className="experience-section erp-sales" aria-label="Ações comerciais da experiência">
   {error&&<p role="alert">{error}</p>}
   {card&&<><CommercialHandoff card={card} refreshing={false} onSave={invalidate} onBusy={v=>{setBusy(v);onBusy(v)}} onAuthRequired={onAuthRequired}/>{(card.vehicle.yardDeliveryConfirmed||card.vehicle.departedAt&&!card.vehicle.yardExitRecordedAt)&&<TrackingDetail card={card} onSave={invalidate}/>}</>}
 </section>
}
function ExperienceBudgets({vehicle,onBusy,onAuthRequired,openAtendimento,reload,workshop=false}:{vehicle:YardVehicle;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;openAtendimento:OpenAtendimento;reload:()=>void;workshop?:boolean}){
 const canChange=!vehicle.cancelled&&vehicle.phase!=='departed'&&!vehicle.commercialClosedAt&&(!workshop||vehicle.present)
 const base='/api/atendimentos/'+encodeURIComponent(vehicle.atendimentoId)
 const [data,setData]=useState<ProductionOverview|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState(0),[refusal,setRefusal]=useState<string|null>(null),[reason,setReason]=useState('')
 const locked=useRef(false)
 const [drafts,setDrafts]=useState<Scenario[]>([])
 const polling=useAutoRefresh(!busy&&!refusal)
 useEffect(()=>{const ctrl=new AbortController();Promise.all([api<ProductionOverview>(base+'/experiencia',{signal:ctrl.signal}),api<CommercialWorkspace>(base+'/cenarios',{signal:ctrl.signal})]).then(([r,w])=>{if(!ctrl.signal.aborted){if(r.experience?.id!==vehicle.experienceId)throw Error('Experiência vinculada mudou.');setData(r);setDrafts(w.scenarios.filter(s=>!r.budgets.some(b=>b.scenarioId===s.id)));setError('')}}).catch(e=>{if(!ctrl.signal.aborted){setError(e.message);if(e.status===401)onAuthRequired()}});return()=>ctrl.abort()},[base,vehicle.experienceId,version,polling,onAuthRequired])
 async function run(action:()=>Promise<void>){
  if(locked.current)return
  locked.current=true;setBusy(true);onBusy(true);setError('')
  try{await action()}catch(e){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}
  finally{locked.current=false;setBusy(false);onBusy(false)}
 }
 const isAdditional=data?.budgets.some(b=>!b.fixedPriceRevision&&b.history.some(event=>event.to==='consented'))??false
 async function newBudget(){
  if(!canChange||locked.current)return
  if(!window.confirm(isAdditional?'Criar um cenário vazio para orçar somente os serviços e componentes adicionais?':'Criar um cenário para o novo orçamento?'))return
  let scenario:Scenario|undefined
  await run(async()=>{scenario=await createComplement(vehicle.atendimentoId,isAdditional?'Complemento':'Orçamento inicial')})
  if(scenario)openAtendimento(vehicle.atendimentoId,'diagnosticos',undefined,scenario.id)
 }
 async function prepareReplacement(budget:ProductionBudget){
  if(!workshop||!canChange||locked.current||budget.legacyOrder||!['negotiating','consented','authorized'].includes(budget.state??''))return
  const label=budget.documentNumber??budget.label
  if(!window.confirm('Preparar substituição de '+label+'? O novo cenário recupera os itens incluídos no documento, com atributos e preços atuais. Confira todos os itens e valores. O orçamento original permanece válido até seu cancelamento explícito. O novo OR poderá ser emitido para conferência, mas seu consentimento fica bloqueado até cancelar o anterior.'))return
  let scenario:Scenario|undefined
  await run(async()=>{scenario=await api<Scenario>(base+'/cenarios',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Substituição de '+label,replacementOf:budget.id})})})
  if(scenario)openAtendimento(vehicle.atendimentoId,'diagnosticos',undefined,scenario.id)
 }
 async function decide(id:string,accept:boolean,internal=false){
  if(!canChange||locked.current)return
  if(accept&&!window.confirm(internal?'Confirmar garantia ou retrabalho por conta da FUNIX, sem cobrança ao cliente?':data?.budgets.find(b=>b.id===id)?.fixedPriceRevision?'Confirmar o escopo técnico sem cobrança adicional?':'Registrar o consentimento do cliente para este orçamento?'))return
  await run(async()=>{const result=await api<ProductionOverview>(base+'/orcamentos/'+encodeURIComponent(id)+(accept?'/consentimento-comercial':'/rejeicao-comercial'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(accept?{confirmed:true,internal}:{reason:reason.trim()})});setData(result);setRefusal(null);setReason('');setVersion(v=>v+1);reload()})
 }
 const commercial=data?.commercial
 const last=commercial?.history.at(-1)
 function saveCommercial(fields:Record<string,unknown>){
  void run(async()=>{
   const saved=await api<NonNullable<ProductionOverview['commercial']>>(base+'/experiencia/comercial',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...fields,revision:commercial?.revision,requestId:crypto.randomUUID()})})
   setData(old=>old&&({...old,commercial:saved}))
   setVersion(v=>v+1)
   reload()
  })
 }
 return <section className="experience-section sales-experience-budgets" aria-label="Orçamentos da experiência">
  <div className="experience-actions">
   <button type="button" className="experience-secondary" onClick={()=>openAtendimento(vehicle.atendimentoId,'resumo')}>Abrir Atendimento</button>
   {canChange&&<button type="button" className="experience-secondary" onClick={()=>openAtendimento(vehicle.atendimentoId,'diagnosticos')}>Diagnóstico e componentes</button>}
  </div>
  {commercial&&!workshop&&<div role="group" aria-label="Modalidade comercial" className="commercial-modes">
   {(['detailed','fixed-price'] as const).map(mode=><button key={mode} type="button" aria-pressed={mode===commercial.commercialMode}
    disabled={busy||!!vehicle.commercialClosedAt} onClick={()=>{if(mode!==commercial.commercialMode&&window.confirm(mode==='detailed'?'Voltar a Orçamentos e encerrar o valor fechado? Os escopos técnicos continuam sem cobrança.':'Usar Valor fechado? Formalize o valor antes de emitir escopos técnicos.'))saveCommercial({action:'switch',commercialMode:mode,confirmed:true})}}>
    {mode==='detailed'?'Orçamentos':'Valor fechado'}</button>)}
  </div>}
  {commercial?.commercialMode==='fixed-price'&&<>
   <p>Orçamentos e OS são escopos técnicos sem cobrança adicional. Formalize o valor antes da emissão.</p>
   <h2>{commercial.amountCents?'Formalizado · '+currency(commercial.amountCents):'Valor a formalizar'}</h2>
   <p>Pagador · {data?.experience?.payer.text}</p>
   {!workshop&&!vehicle.commercialClosedAt&&<form key={commercial.revision} className="experience-form fixed-contract" onSubmit={event=>{
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const amountCents=inputCents(String(fields.get('amount')))
    if(!amountCents){setError('Informe um valor positivo em reais.');return}
    saveCommercial({action:commercial.amountCents?'rectify':'formalize',amountCents,effectiveDate:fields.get('date')||null,notes:fields.get('notes')})
   }}>
    <label>Valor contratado (R$)<input required name="amount" inputMode="decimal" placeholder="0,00" defaultValue={commercial.amountCents?decimal(commercial.amountCents).replace('.',','):''}/></label>
    <label>Data da formalização, se conhecida<input name="date" type="date" defaultValue={last?.effectiveDate??''}/></label>
    <label>Observações<textarea name="notes" maxLength={2000} defaultValue={last?.notes}/></label>
    <button className="primary-btn" disabled={busy}>{commercial.amountCents?'Retificar valor':'Formalizar valor'}</button>
   </form>}
   {!!commercial.amountCents&&!data?.budgets.some(b=>b.workOrderNumber)&&!vehicle.blocked&&
    (vehicle.present||vehicle.yardExitRecordedAt&&vehicle.departedAt&&!vehicle.yardDeliveryConfirmed)&&<form className="experience-form fixed-contract" onSubmit={e=>{
    e.preventDefault()
    const executedAndDeliveredOn=new FormData(e.currentTarget).get('departure')
    void run(async()=>{await workshopApi('/movement',{action:'departure',operator:'funix_operator',requestId:crypto.randomUUID(),experienceId:vehicle.experienceId,revision:vehicle.revision,executedAndDeliveredOn,note:'Regularização de serviço executado e entregue.'});reload()})
   }}>
    <label>Saída já ocorrida sem OS<input type="date" required name="departure" key={vehicle.revision} defaultValue={vehicle.yardExitRecordedAt?vehicle.departedAt??'':''} readOnly={!!vehicle.yardExitRecordedAt}/></label>
    <button className="experience-secondary" disabled={busy}>Confirmar serviço executado e veículo entregue</button>
   </form>}
  </>}
   {commercial&&commercial.history.length>0&&<details><summary>Histórico comercial</summary>{commercial.history.map(h=><p key={h.revision}>{h.recordedAt} · {h.actor} · {h.amountCents?currency(h.amountCents):h.commercialMode==='detailed'?'Orçamentos':'Valor fechado'} {h.effectiveDate} {h.notes}</p>)}</details>}
  <div className="experience-section-heading"><h2>{workshop?'Diagnóstico e orçamentos':'Orçamentos'}</h2>{canChange&&<button type="button" className="primary-btn" disabled={busy||!data||!!error} onClick={()=>void newBudget()}>{workshop&&isAdditional?'+ Orçamento adicional':'+ Novo orçamento'}</button>}</div>
  {workshop&&isAdditional&&<small>Orçamentos emitidos são imutáveis. Para incluir serviços ou componentes, crie um orçamento adicional. Para retirar ou alterar itens contratados, cancele o orçamento afetado e emita outro, com novo consentimento.</small>}
  {workshop&&!vehicle.present&&!vehicle.commercialClosedAt&&<p>Registre a entrada do veículo para elaborar orçamentos pela Oficina.</p>}
  {error&&<p role="alert" className="experience-error">{error}</p>}
  {!data&&!error&&<p role="status">Carregando orçamentos…</p>}
  {data&&!data.budgets.length&&<p>Nenhum orçamento emitido.</p>}
  {canChange&&drafts.length>0&&<details className="experience-budget"><summary>Cenários sem emissão ({drafts.length})</summary>{drafts.map(s=><div key={s.id} className="experience-actions"><span>{scenarioLabel(s)} · {s.name}</span><button type="button" className="experience-secondary" disabled={busy} onClick={()=>openAtendimento(vehicle.atendimentoId,'diagnosticos',undefined,s.id)}>Retomar edição</button></div>)}</details>}
  {data?.budgets.map(b=><article key={b.id} className="experience-budget">
   <div className="experience-section-heading"><strong>{b.documentNumber??b.label}{b.fixedPriceRevision?' · Escopo técnico sem cobrança adicional':workshop&&b.replacementOf?' · Substituição':b.complementary?' · Complementar':''}</strong><strong>{money(b.total)}</strong></div>
   <p>{b.state==='negotiating'?'Em negociação':b.state==='rejected'&&b.history.at(-1)?.origin==='commercial'?'Recusado pelo cliente':b.state==='rejected'?'Reprovado tecnicamente':b.state==='consented'?'Consentido · aguardando Oficina':b.state==='authorized'?'Autorizado':b.state==='executed'?'Executado':b.state==='cancelled'?'Cancelado':'Histórico'}</p>
   {workshop&&b.replacementOf&&<small>Substitui {data?.budgets.find(original=>original.id===b.replacementOf)?.documentNumber??data?.budgets.find(original=>original.id===b.replacementOf)?.label??'orçamento anterior'}</small>}
   {b.history.some(event=>event.to==='consented'&&event.reason==='Concordância interna FUNIX')&&b.state!=='consented'&&<small>Concordância interna FUNIX</small>}
   {b.history.at(-1)?.reason&&<small>{b.history.at(-1)?.reason}</small>}
   <div className="experience-actions"><button className="experience-secondary" type="button" disabled={busy} onClick={()=>openAtendimento(vehicle.atendimentoId,'confirmacao',b.id)}>Consultar orçamento</button>
   {workshop&&canChange&&!b.legacyOrder&&['negotiating','consented','authorized'].includes(b.state??'')&&<button className="experience-secondary" type="button" disabled={busy||!!error} onClick={()=>void prepareReplacement(b)}>Preparar substituição</button>}
   {!workshop&&b.state==='negotiating'&&canChange&&<><button className="primary-btn" type="button" disabled={busy||(b.fixedPriceRevision??null)!==(commercial?.commercialMode==='fixed-price'?commercial.revision:null)} onClick={()=>void decide(b.id,true)}>Registrar consentimento</button>
    {!b.fixedPriceRevision&&commercial?.commercialMode!=='fixed-price'&&<button className="experience-secondary" type="button" disabled={busy} onClick={()=>void decide(b.id,true,true)}>Concordância interna FUNIX</button>}
    <button className="experience-secondary" type="button" disabled={busy} onClick={()=>{setRefusal(b.id);setReason('')}}>Registrar recusa</button></>}</div>
   {refusal===b.id&&<form className="experience-form" onSubmit={e=>{e.preventDefault();void decide(b.id,false)}}><p>A recusa encerra somente este orçamento. A Experiência e os demais orçamentos permanecem.</p><label>Motivo da recusa<textarea required minLength={5} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label><div className="experience-actions"><button className="primary-btn" disabled={busy||reason.trim().length<5}>Confirmar recusa</button><button type="button" className="experience-secondary" disabled={busy} onClick={()=>setRefusal(null)}>Cancelar</button></div></form>}
  </article>)}
 </section>
}

export default function WorkshopExperience({id,tab,onTab,onBack,onBusy,onAuthRequired,openTaskRecord,componentFocus,openComponent,mode='workshop',openAtendimento,renderChat}:{id:string;renderChat?:(atendimentoId:string)=>ReactNode;tab:ExperienceTab;mode?:'workshop'|'sales';openAtendimento?:OpenAtendimento;onTab:(tab:ExperienceTab)=>void;onBack:()=>void;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;openTaskRecord:(id:string)=>boolean|Promise<boolean>;componentFocus?:string;openComponent:(href:string)=>boolean|Promise<boolean>}){
  const sales=mode==='sales'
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
  const creating=useRef(false)
  async function requestComponent(){
    if(!vehicle||vehicle.commercialClosedAt||!openAtendimento||creating.current||busy)return
    if(!window.confirm('Criar um orçamento para compor o novo componente?'))return
    creating.current=true;lock(true);setError('')
    let scenario:Scenario|undefined
    try{scenario=await createComplement(vehicle.atendimentoId)}catch(cause){const failure=cause as RequestFailure;setError(failure.message);if(failure.status===401)onAuthRequired()}finally{creating.current=false;lock(false)}
    if(scenario)openAtendimento(vehicle.atendimentoId,'diagnosticos',undefined,scenario.id)
  }
  return <>
    <header className="detail-header experience-header"><button type="button" className="back-detail" aria-label={sales?'Voltar ao Acompanhamento':'Voltar ao Pátio'} disabled={busy} onClick={onBack}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m11 5-7 7 7 7M4 12h16"/></svg></button>
      <div className="experience-heading"><div className="experience-header-id"><small>{sales?'Vendas · Experiência':identity?.number??'Oficina · Experiência'}</small>{vehicle&&<strong className="experience-plate">{vehicle.plate||'Placa pendente'}</strong>}</div>
        <h1 ref={title} tabIndex={-1} title={[model,year].filter(Boolean).join(' · ')}>{model}{year?' · '+year:''}</h1>
        {vehicle&&<small className="experience-header-owner" title={[identity?.supervisor,identity?.commercialOwner].filter(Boolean).join(' · ')}>{identity?.supervisor?'Supervisor: '+identity.supervisor:'Supervisor não definido'} · Vendas: {identity?.commercialOwner||'Não definido'}</small>}
      </div>
      {vehicle&&<><TaskCenter recordId={vehicle.atendimentoId} recordLinkLabel="Abrir experiência vinculada" openComponent={openComponent} openRecord={taskId=>{if(taskId===vehicle.atendimentoId){if(busy)return false;onTab('pendencias');return true}return openTaskRecord(taskId)}}/></>}
    </header>
    <main className={"experience-content"+(sales&&tab==='chat'?' sales-experience-chat':'')} ref={scroll}>
      {error&&<p className="experience-error" role="alert">{error} <button className="experience-secondary" onClick={refresh}>Tentar novamente</button></p>}
      {!details&&!error&&<p role="status">Carregando experiência…</p>}
      {details&&vehicle&&<>
        {tab==='dados'&&<ExperienceData details={details} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired} sales={sales} editIdentity={sales&&openAtendimento?()=>{if(!busy)openAtendimento(vehicle.atendimentoId,'resumo')}:undefined} commercialActions={sales?<SalesExperienceControls vehicle={vehicle} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/>:undefined}/>}
        {sales&&tab==='chat'&&renderChat&&renderChat(vehicle.atendimentoId)}
        {sales&&tab==='orcamentos'&&openAtendimento&&<ExperienceBudgets vehicle={vehicle} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired} openAtendimento={openAtendimento}/>}
        {sales&&tab==='financeiro'&&<ExperienceFinancePanel key={id} at={vehicle.atendimentoId} experienceId={id} onBusy={lock} onAuthRequired={onAuthRequired}/>}
        {!sales&&tab==='vistorias'&&<><EntryInspectionRecord key={id} vehicle={vehicle} supervisor={identity?.supervisor??''} refreshVersion={version} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/><VehiclePaint key={id} id={id} supervisor={identity?.supervisor??''} refreshVersion={version} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/><ExperienceOrders inspection vehicle={vehicle} supervisor={identity?.supervisor??''} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/>{openAtendimento&&<ExperienceBudgets workshop vehicle={vehicle} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired} openAtendimento={openAtendimento}/>}</>}
        {!sales&&tab==='oss'&&<><ExperienceOrders vehicle={vehicle} supervisor={identity?.supervisor??''} reload={refresh} onBusy={lock} onAuthRequired={onAuthRequired}/><section className="experience-section"><button className="experience-secondary" type="button" disabled={busy} onClick={()=>onTab('vistorias')}>Conferir escopo em Vistorias</button></section></>}
        {tab==='componentes'&&<section className="experience-section"><AcquisitionComponents experienceId={id} mode={sales?'sales':'workshop'} focusKey={componentFocus} onBusy={lock} onRequest={openAtendimento&&!vehicle.cancelled&&!vehicle.commercialClosedAt&&vehicle.phase!=='departed'&&(sales||vehicle.present)?()=>void requestComponent():undefined}/></section>}
        {tab==='pendencias'&&<ExperienceTasks vehicle={vehicle} supervisor={identity?.supervisor??''} onBusy={lock} onAuthRequired={onAuthRequired} sales={sales}/>}
      </>}
    </main>
    {sales&&vehicle&&<ExperienceCopilot key={id} id={id} onAuthRequired={onAuthRequired} disabled={busy}/>}
    <nav className={'workspace-record-pages experience-pages'+(sales?' sales-experience-pages':'')} aria-label="Abas da experiência">{(sales?salesTabs:experienceTabs).map(item=><button type="button" key={item.id} aria-current={tab===item.id?'page':undefined} disabled={busy} onClick={()=>onTab(item.id)}><WorkspaceIcon name={item.icon}/><span>{item.label}</span></button>)}</nav>
  </>
}
