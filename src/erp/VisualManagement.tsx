import {useEffect,useState,type CSSProperties} from 'react'
import type {WorkshopPhase} from '../../shared/erp'
import {addBoardDay,boardWeekday,type VisualBoard,type BoardVehicle,type BoardActivity,type DeadlineTone} from '../../shared/visual-management'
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
// Brand Assets §4.1 v1.0: operational area colors, not commercial phase/status colors.
const sectorByPhase:Record<WorkshopPhase,string>={
  scheduled:'general','entry-inspection':'general',disassembly:'assembly',
  bodywork:'bodywork',preparation:'preparation',paint:'paint',
  'technical-services':'general',detailing:'detailing',cleaning:'general',
  'exit-inspection':'general',finished:'general',departed:'general',
}
const sectors=[['bodywork','Funilaria'],['preparation','Preparação'],['paint','Pintura'],['assembly','Desm./Mont.'],['detailing','Estética'],['general','Geral']] as const
// Demonstration is available only on HML and local development/test, never on the production hostname.
const demoAllowed=()=>['hml.funix.com.br','localhost','127.0.0.1'].includes(window.location.hostname)
const demoRequested=()=>demoAllowed()&&new URLSearchParams(window.location.search).get('demo')==='1'
function demoBoard(data:VisualBoard):VisualBoard{
  const models=['Fiat Toro','Honda Civic','VW T-Cross','Chevrolet Onix','Hyundai HB20','Toyota Corolla','Jeep Renegade','Fiat Argo','Renault Duster','Ford Ranger','VW Polo','Nissan Kicks','Chevrolet Tracker','Honda HR-V','Fiat Strada','Peugeot 208','Toyota Hilux','Hyundai Creta','Renault Kwid','VW Saveiro']
  const sequence:WorkshopPhase[]=['entry-inspection','disassembly','bodywork','preparation','paint','detailing','exit-inspection']
  const vehicles:BoardVehicle[]=models.map((model,i)=>{
    const paused=[2,8,14].includes(i),released=i===5,departed=i===0
    const due=i===19?null:addBoardDay(data.today,i===1?-2:i===2?-1:Math.floor(i/4))
    const deadline:DeadlineTone=due===null?'unknown':due<data.today?'overdue':paused?'risk':'on'
    const offset=i%7,first=i>=16?2:0,last=departed?1:released?1:Math.min(6,3+i%4)
    let work=0
    const cells=data.days.map((d,j)=>{
      const activities:BoardActivity[]=[]
      if(j>=first&&j<=last&&!d.closed){
        const phase=departed&&j===1?'departed':released&&j===1?'exit-inspection':sequence[(offset+work)%sequence.length]!
        activities.push({phase,observed:j<2&&i%3!==1})
        if(j===1&&i%5===3&&!paused&&!released&&!departed){const extra=sequence[(offset+work+1)%sequence.length]!;activities.push({phase:extra,observed:false})}
        work++
      }
      return {day:d.day,activities}
    })
    return {id:'demo-tv-'+i,model,plate:'QTV1A'+String(i+1).padStart(2,'0'),due,deadline,paused,released,departed,cells}
  })
  return {...data,vehicles}
}
function Activity({item}:{item:BoardActivity}){
  const [label,short,path]=labels[item.phase]
  const sector=sectorByPhase[item.phase]??'general'
  return <span className={'vb-bar vb-sector-'+sector+(item.observed?' vb-observed':'')} data-sector={sector} title={label+' · '+(item.observed?'Etapa informada':'Previsão por dia')} aria-label={label+' · '+(item.observed?'Etapa informada':'Previsto')}>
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
      {run.activities.map(item=><Activity key={item.phase} item={item}/>)}
    </div>)}
    {row.cells[1]?.activities.length===0&&!row.released&&!row.departed&&!row.cells.slice(2).some(cell=>cell.activities.length)&&
      <span className="vb-no-plan" style={{gridColumn:2,gridRow:1}}>{row.paused?'Pausado':'Sem plano'}</span>}
    {data.days.map((day,i)=>day.day===row.due?<span key={day.day} className={'vb-marker '+row.deadline} style={{gridColumn:i+1,gridRow:1}} title={dateLabel(day.day)+' · '+deadlines[row.deadline]} aria-label={'Entrega '+dateLabel(day.day)+' · '+deadlines[row.deadline]}><Flag/></span>:null)}
    {position!==null&&<div className="vb-now-cell" style={{gridColumn:2,gridRow:1}} aria-hidden="true"><i style={{left:position+'%'}}/></div>}
  </div>
}
function Board({data,tv,error,clock,demo}:{data:VisualBoard;tv:boolean;error:string;clock:Date;demo:boolean}){
  const time=dayClock.format(clock)
  const [hour,minute]=time.split(':').map(Number)
  const fraction=((hour??0)+(minute??0)/60-8)/10
  const position=localDay.format(clock)===data.today&&!data.days[1]?.closed&&fraction>=0&&fraction<=1?fraction*100:null
  const stale=!!error||clock.getTime()-Date.parse(data.generatedAt)>60000||localDay.format(clock)!==data.today
  return <section className={'vb-board'+(tv?' vb-tv':'')} aria-label="Quadro de planejamento da produção" style={{'--vb-count':Math.max(20,data.vehicles.length)} as CSSProperties}>
    <header className="vb-heading"><strong className="vb-brand">FUNIX</strong><div className="vb-heading-title"><span>GESTÃO À VISTA · TV 01</span><h1>Planejamento da produção</h1></div><div className="vb-heading-meta">{demo&&<strong className="vb-demo-label">DEMONSTRAÇÃO · FICTÍCIO</strong>}<div className="vb-count"><b>{data.vehicles.length}</b><span>veículos</span></div><time>{time}</time>{tv&&<a className="vb-exit" href={route}>Sair da TV</a>}</div></header>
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
    <footer className="vb-legend"><span>Setores:</span>
      {sectors.map(([sector,label])=><span key={sector}><i className={'vb-swatch vb-sector-'+sector}/>{label}</span>)}
      <span className="vb-legend-divider">Prazo (● / ⚑):</span>
      {Object.entries(deadlines).map(([tone,label])=><span key={tone}><i className={'vb-dot '+tone}/>{label}</span>)}
      <span><Icon path="M9 5v14m6-14v14"/>Pausado</span><span>• Informado</span><span>✓ Liberado</span><span className="vb-reference">Horas indicativas</span>
    </footer>
  </section>
}

type TvDevice={id:string;label:string;state:'pending'|'active';expiresAt:number}
function TvDevices(){
  const [devices,setDevices]=useState<TvDevice[]>([]),[label,setLabel]=useState('TV da oficina'),[link,setLink]=useState(''),[failure,setFailure]=useState(''),[busy,setBusy]=useState(false)
  const path='/api/erp/tv/devices'
  async function load(){const r=await api<{devices:TvDevice[]}>(path);setDevices(r.devices)}
  useEffect(()=>{const ctrl=new AbortController();api<{devices:TvDevice[]}>(path,{signal:ctrl.signal}).then(r=>setDevices(r.devices)).catch(e=>{if(!ctrl.signal.aborted)setFailure(e.message)});return()=>ctrl.abort()},[])
  async function action(body:object){
    setBusy(true);setFailure('');setLink('')
    try{
      const r=await api<{token?:string}>(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      if(r.token)setLink(window.location.origin+'/tv/1#'+r.token)
      await load()
    }catch(e){setFailure((e as Error).message)}finally{setBusy(false)}
  }
  return <section className="vb-devices" aria-label="Acesso das televisões">
    <h2>Acesso independente — TV 01</h2>
    <p>Gere um link para abrir uma única vez no navegador da TV. Depois, salve <strong>/tv/1</strong> como favorito. O link de ativação vence em 10 minutos; não o compartilhe.</p>
    <form onSubmit={e=>{e.preventDefault();void action({action:'issue',label})}}>
      <label>Nome do aparelho <input required maxLength={80} value={label} onChange={e=>setLabel(e.target.value)}/></label>{' '}
      <button type="submit" disabled={busy||!label.trim()}>Gerar link de ativação</button>
    </form>
    {link&&<p><label>Link de uso único <input readOnly value={link} onFocus={e=>e.target.select()} style={{width:'min(100%,36rem)'}}/></label>{' '}<button type="button" onClick={()=>{navigator.clipboard?.writeText(link).catch(()=>setFailure('Selecione e copie o link manualmente.'))}}>Copiar</button></p>}
    {failure&&<p role="alert">{failure}</p>}
    <button type="button" onClick={()=>{void load().catch(e=>setFailure(e.message))}}>Atualizar lista</button>
    <ul>{devices.map(d=><li key={d.id}>{d.label} · {d.state==='active'?'Autorizado':'Aguardando ativação'} · até {new Date(d.expiresAt).toLocaleDateString('pt-BR')}{' '}<button type="button" disabled={busy} onClick={()=>{if(window.confirm('Revogar o acesso deste aparelho?'))void action({action:'revoke',id:d.id})}}>Revogar</button></li>)}</ul>
    <a href="/tv/1" target="_blank" rel="noopener noreferrer">Abrir endereço da TV</a>
  </section>
}

export default function VisualManagement({tv=false,onAuthRequired}:{tv?:boolean;onAuthRequired:()=>void}){
  const [data,setData]=useState<VisualBoard|null>(null),[error,setError]=useState(''),[clock,setClock]=useState(()=>new Date())
  const refresh=useAutoRefresh(tv,15000)
  const demo=tv&&demoRequested()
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
    <div className="vb-home-views"><a href="/tv01.html" target="_blank" rel="noopener noreferrer"><small>TV 01</small><strong>Planejamento da produção</strong><span>Abrir visão em tela exclusiva</span></a>
      {demoAllowed()&&<a className="vb-demo-link" href={route+'?tv=1&demo=1'} target="_blank" rel="noopener noreferrer"><small>HOMOLOGAÇÃO · 20 VEÍCULOS FICTÍCIOS</small><strong>Demonstração TV 01</strong><span>Sem gravar dados no ERP</span></a>}
      <div><small>TV 02</small><strong>A definir</strong><span>Visão ainda não configurada</span></div>
      <div><small>TV 03</small><strong>A definir</strong><span>Visão ainda não configurada</span></div></div><TvDevices/></section>
  return data?<Board data={demo?demoBoard(data):data} tv={tv} error={error} clock={clock} demo={demo}/>:<section className="vb-loading"><strong>FUNIX · Planejamento da produção</strong><p role={error?'alert':'status'}>{error||'Carregando…'}</p><a href={route}>Voltar à Gestão à Vista</a></section>
}
