import {useEffect,useState,type CSSProperties} from 'react'
import type {WorkshopPhase} from '../../shared/erp'
import {boardWeekday,type VisualBoard,type BoardVehicle,type BoardActivity,type DeadlineTone} from '../../shared/visual-management'
import {api,type RequestFailure} from '../api'
import {useAutoRefresh} from './useAutoRefresh'
import './visual-management.css'

const route='/gestao/gestao-a-vista'
const weekdays=['DOM','SEG','TER','QUA','QUI','SEX','SÁB']
const dateLabel=(day:string)=>weekdays[boardWeekday(day)]+' '+day.slice(8,10)+'/'+day.slice(5,7)
const dayClock=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'})
const deadlines:Record<DeadlineTone,string>={on:'No prazo',risk:'Em risco',overdue:'Atrasado',unknown:'A avaliar'}
const labels:Record<WorkshopPhase,[string,string,string]>={
  scheduled:['Agendado','Agend.','M4 6h16v15H4zM4 10h16M8 3v6m8-6v6'],
  'entry-inspection':['Inspeção','Insp.','M8 4H5v17h14V4h-3M8 3h8v4H8zM8 12l2 2 5-5'],
  disassembly:['Desmontagem','Desm.','M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4'],
  bodywork:['Funilaria','Funil.','M4 20 10-10m-6-6 4-2 8 8-3 3-4-4-3 3-5-5z'],
  preparation:['Preparação','Prep.','M3 17h18l-3-6H6zM8 11V7h8v4M5 21h14'],
  paint:['Pintura','Pint.','M3 6h12v6H3zM8 12l-2 8h5l2-8M15 8h3m2-2 2-1m-2 4h2m-2 2 2 1'],
  'technical-services':['Serviços técnicos','Serv.','M20 3a6 6 0 0 1-7 8L5 20l-3-3 9-8a6 6 0 0 1 8-7l-4 4 3 3z'],
  detailing:['Estética','Estét.','m12 2 2 7 7 3-7 2-2 7-2-7-7-2 7-3z'],
  cleaning:['Limpeza','Limp.','m12 3 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM4 17v5m-2-2h4'],
  'exit-inspection':['Qualidade','Qualid.','M8 4H5v17h14V4h-3M8 3h8v4H8zM8 13l3 3 5-6'],
  finished:['Pronto','Pronto','m4 12 5 5L20 6'],
  departed:['Saída','Saída','M11 3H4v18h7m-1-9h11m-4-4 4 4-4 4'],
}
function Icon({path}:{path:string}){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg>}
function Flag(){return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 1v22M21 2H3l4 6-4 6h18" fill="currentColor" stroke="currentColor" strokeWidth="1.5"/></svg>}
function Activity({item,data}:{item:BoardActivity;data:VisualBoard}){
  const [label,short,path]=labels[item.phase]
  const tone=data.phases.find(phase=>phase.id===item.phase)?.tone??'neutral'
  return <span className={'vb-bar erp-phase-'+tone+(item.observed?' vb-observed':'')} title={label+' · '+(item.observed?'Etapa informada':'Previsão por dia')} aria-label={label+' · '+(item.observed?'Etapa informada':'Previsto')}>
    <Icon path={path}/><span className="vb-label">{label}</span><span className="vb-short">{short}</span>{item.observed&&<b className="vb-recorded" aria-hidden="true">•</b>}
  </span>
}
function Timeline({row,data,position}:{row:BoardVehicle;data:VisualBoard;position:number|null}){
  const runs:{start:number;end:number;activities:BoardActivity[]}[]=[]
  for(let i=0;i<row.cells.length;i++){
    const items=row.cells[i]!.activities
    if(!items.length)continue
    const prev=runs.at(-1)
    // Merge only consecutive single-phase, unobserved day forecasts. Never
    // bridge a closed/empty day or erase an observation.
    if(prev&&prev.end===i&&items.length===1&&prev.activities.length===1&&!items[0]!.observed&&!prev.activities[0]!.observed&&items[0]!.phase===prev.activities[0]!.phase)prev.end=i+1
    else runs.push({start:i,end:i+1,activities:items})
  }
  return <div className="vb-timeline">
    {data.days.map((day,i)=><div key={day.day} className={'vb-grid-day'+(i===1?' vb-today':'')+(day.closed?' vb-closed':'')} style={{gridColumn:i+1,gridRow:1}}>
      <i style={{left:'20%'}}/><i style={{left:'60%'}}/>
    </div>)}
    {runs.map(run=><div key={run.start} className={'vb-run'+(data.days[run.end-1]?.day===row.due?' vb-run-deadline':'')} style={{gridColumn:(run.start+1)+' / '+(run.end+1),gridRow:1}}>
      {run.activities.map(item=><Activity key={item.phase} item={item} data={data}/>)}
    </div>)}
    {row.cells[1]?.activities.length===0&&!row.released&&!row.departed&&!row.cells.slice(2).some(cell=>cell.activities.length)&&
      <span className="vb-no-plan" style={{gridColumn:2,gridRow:1}}>{row.paused?'Pausado':'Sem plano'}</span>}
    {data.days.map((day,i)=>day.day===row.due?<span key={day.day} className={'vb-marker '+row.deadline} style={{gridColumn:i+1,gridRow:1}} title={dateLabel(day.day)+' · '+deadlines[row.deadline]} aria-label={'Entrega '+dateLabel(day.day)+' · '+deadlines[row.deadline]}><Flag/></span>:null)}
    {position!==null&&<div className="vb-now-cell" style={{gridColumn:2,gridRow:1}} aria-hidden="true"><i style={{left:position+'%'}}/></div>}
  </div>
}
function Board({data,tv,error,clock}:{data:VisualBoard;tv:boolean;error:string;clock:Date}){
  const time=dayClock.format(clock)
  const [hour,minute]=time.split(':').map(Number)
  const fraction=((hour??0)+(minute??0)/60-8)/10
  const position=localDay.format(clock)===data.today&&!data.days[1]?.closed&&fraction>=0&&fraction<=1?fraction*100:null
  const stale=!!error||clock.getTime()-Date.parse(data.generatedAt)>60000||localDay.format(clock)!==data.today
  return <section className={'vb-board'+(tv?' vb-tv':'')} aria-label="Quadro de planejamento da produção" style={{'--vb-count':Math.max(20,data.vehicles.length)} as CSSProperties}>
    <header className="vb-heading"><strong className="vb-brand">FUNIX</strong><h1>Planejamento da produção</h1><div className="vb-heading-meta"><small>Previsão por dia · horários de referência</small><time>{time}</time>{tv&&<a className="vb-exit" href={route}>Sair da TV</a>}</div></header>
    {stale&&<div className="vb-warning" role="alert">Dados desatualizados · última atualização {dayClock.format(new Date(data.generatedAt))}. {error?'Conexão indisponível.':''}</div>}
    {data.vehicles.length>20&&<div className="vb-warning">Mais de 20 veículos · todas as linhas disponíveis por rolagem.</div>}
    <div className="vb-sheet">
      <div className="vb-row vb-head"><div>Veículo</div><div>Entrega</div><div className="vb-timeline">
        {data.days.map(({day,closed},i)=><div key={day} className={'vb-date'+(i===1?' vb-today':'')+(closed?' vb-closed':'')}>
          <strong>{i===0?'ONTEM':i===1?'HOJE':weekdays[boardWeekday(day)]}</strong><small>{i<2?dateLabel(day):day.slice(8,10)+'/'+day.slice(5,7)}</small>
          <div className="vb-times" aria-label="Referências de horário"><span>10h</span><span>14h</span><span>18h</span></div>
        </div>)}
      </div></div>
      <div className="vb-rows">{data.vehicles.map(row=><div className="vb-row" key={row.id}>
        <div className="vb-vehicle" title={row.model+' ('+(row.plate||'Placa pendente')+') · '+deadlines[row.deadline]}>
          <i className={'vb-dot '+row.deadline} role="img" aria-label={deadlines[row.deadline]}/>
          <span className="vb-pause" aria-label={row.paused?'Pausado':row.released?'Liberado tecnicamente':undefined}>{row.paused?<Icon path="M9 5v14m6-14v14"/>:row.released?<Icon path="m4 12 5 5L20 6"/>:null}</span>
          <span className="vb-model">{row.model}</span><span className="vb-plate">({row.plate||'Sem placa'})</span></div>
        <div className="vb-delivery">{row.due?<><span>{weekdays[boardWeekday(row.due)]}</span><strong>{row.due.slice(8,10)}/{row.due.slice(5,7)}</strong></>:'—'}</div>
        <Timeline row={row} data={data} position={position}/>
      </div>)}
      {!data.vehicles.length&&<p className="vb-empty">Nenhum veículo na janela atual.</p>}</div>
    </div>
    <footer className="vb-legend"><span>Processos:</span>
      {[['blue','Inspeção'],['yellow','Produção'],['orange','Acabamento'],['purple','Saída']].map(([tone,label])=><span key={tone}><i className={'vb-swatch erp-phase-'+tone}/>{label}</span>)}
      <span className="vb-legend-divider">Prazo (● / ⚑):</span>
      {Object.entries(deadlines).map(([tone,label])=><span key={tone}><i className={'vb-dot '+tone}/>{label}</span>)}
      <span><Icon path="M9 5v14m6-14v14"/>Pausado</span><span>• Informado</span><span>✓ Liberado</span>
    </footer>
  </section>
}
export default function VisualManagement({tv=false,onAuthRequired}:{tv?:boolean;onAuthRequired:()=>void}){
  const [data,setData]=useState<VisualBoard|null>(null),[error,setError]=useState(''),[clock,setClock]=useState(()=>new Date())
  const refresh=useAutoRefresh(tv,15000)
  useEffect(()=>{
    if(!tv)return
    const ctrl=new AbortController()
    api<VisualBoard>('/api/erp/workshop/visual-management',{signal:ctrl.signal}).then(result=>{
      if(!ctrl.signal.aborted){setData(result);setError('')}
    }).catch((cause:RequestFailure)=>{if(ctrl.signal.aborted)return;setError(cause.message);if(cause.status===401){setData(null);onAuthRequired()}})
    return()=>ctrl.abort()
  },[tv,refresh,onAuthRequired])
  useEffect(()=>{if(!tv)return;const timer=window.setInterval(()=>setClock(new Date()),10000);return()=>window.clearInterval(timer)},[tv])
  if(!tv)return <section className="vb-home"><h1>Gestão à Vista</h1><p>Visões de acompanhamento nas televisões da FUNIX.</p>
    <div className="vb-home-views"><a href={route+'?tv=1'} target="_blank" rel="noopener noreferrer"><small>TV 01</small><strong>Planejamento da produção</strong><span>Abrir visão em tela exclusiva</span></a>
      <div><small>TV 02</small><strong>A definir</strong><span>Visão ainda não configurada</span></div>
      <div><small>TV 03</small><strong>A definir</strong><span>Visão ainda não configurada</span></div></div></section>
  return data?<Board data={data} tv={tv} error={error} clock={clock}/>:<section className="vb-loading"><strong>FUNIX · Planejamento da produção</strong><p role={error?'alert':'status'}>{error||'Carregando…'}</p><a href={route}>Voltar à Gestão à Vista</a></section>
}
