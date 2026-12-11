import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type WorkshopPhase } from '../../shared/erp'
import { phaseDetails, workshopApi, type PhasePresentation, type YardVehicle } from './workshop-client'
import WorkshopPlanning from './workshop-planning'
import './workshop.css'
import {useAutoRefresh} from './useAutoRefresh'

type Yard = {today:string; phases:PhasePresentation[]; vehicles:YardVehicle[]; unlinked:{atendimentoId:string}[]}
function WorkshopYard({onOpen, phase, onPhase}:{onOpen:(id:string)=>void;phase:WorkshopPhase|null;onPhase:(phase:WorkshopPhase|null)=>void}) {
  const [data,setData] = useState<Yard|null>(null)
  const [error,setError] = useState('')
  const version = useAutoRefresh()
  const phaseHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {if (phase) phaseHeading.current?.focus()},[phase,Boolean(data)])
  useEffect(() => {
    const abort = new AbortController()
    void workshopApi<Yard>('/yard',undefined,abort.signal).then(result => {setData(result);setError('')})
      .catch(error => {if (!abort.signal.aborted) setError(error.message)})
    return () => abort.abort()
  },[version])
  const open = (vehicle:YardVehicle) => onOpen(vehicle.experienceId)
  const vehicles = data?.vehicles ?? []
  return <section className="workshop workshop-yard">
    <header className="workshop-header"><h1>Pátio</h1>
      {data && <ul className="workshop-stats">
        <li><strong>{vehicles.filter(item => item.phase === 'scheduled'&&item.scheduledEntry).length}</strong> agendados</li>
        <li><strong>{vehicles.filter(item => item.present).length}</strong> presentes</li>
        <li><strong>{vehicles.filter(item => !item.departedAt && (item.phase === 'finished' || item.deliveryDate === data.today)).length}</strong> a entregar</li>
        <li><strong>{vehicles.filter(item => item.blocked).length}</strong> impedimentos</li>
      </ul>}

    </header>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">Carregando Pátio…</p>}
    {data && <>
      <ol className="workshop-map" aria-label="Fluxo do Pátio">
        {data.phases.map(item => {
          const inPhase = vehicles.filter(vehicle => vehicle.phase === item.id)
          return <li key={item.id} className={'workshop-lane erp-phase-'+item.tone}>
            <button className="workshop-lane-title" type="button" onClick={() => onPhase(phase === item.id ? null : item.id)}
              aria-expanded={phase === item.id}><span>{item.id==='scheduled'?'Aguardando entrada':item.label}</span><strong>{inPhase.length}</strong></button>
            <ul className="workshop-mini-cards">{inPhase.slice(0,2).map(vehicle =>
              <li key={vehicle.experienceId}><button type="button" onClick={() => open(vehicle)}>
                <span>{vehicle.model || 'Veículo'}</span><strong>{vehicle.plate || 'Placa pendente'}</strong>
                {vehicle.awaitingStart?<span>Aguardando início</span>:vehicle.observedAt?<span>Última etapa informada</span>:vehicle.phaseProjected?<span>Fase prevista</span>:vehicle.present&&vehicle.phase!=='finished'?<span>Sem etapa informada</span>:null}
                {vehicle.phase==='scheduled'&&!vehicle.scheduledEntry&&<span>Sem agendamento</span>}
                {vehicle.present&&vehicle.commercialPending&&<span>Aceite comercial pendente</span>}
                {vehicle.blocked && <span className="workshop-alert">Bloqueado</span>}
                {vehicle.requiresClassification && vehicle.plate && <span className="workshop-alert">Vínculo pendente</span>}
                {!vehicle.departedAt && vehicle.deliveryDate && vehicle.deliveryDate < data.today &&
                  <span className="workshop-alert">Atrasado</span>}
              </button></li>)}</ul>
            {inPhase.length > 2 && <button className="workshop-overflow workshop-overflow-desktop" type="button"
              onClick={() => onPhase(item.id)}>Ver mais {inPhase.length - 2}</button>}
            {inPhase.length > 1 && <button className="workshop-overflow workshop-overflow-mobile" type="button"
              onClick={() => onPhase(item.id)}>Ver mais {inPhase.length - 1}</button>}
          </li>
        })}
      </ol>
      {data.unlinked.length > 0 && <details className="workshop-detail">
        <summary>{data.unlinked.length} fichas com OS sem vínculo de Experiência</summary>
        <p>Esses registros precisam ser vinculados a uma Experiência para movimentação na Oficina.</p>
      </details>}
      {phase && <section className="workshop-detail"><header><h2 ref={phaseHeading} tabIndex={-1}>{phaseDetails(phase)?.label}</h2>
        <button type="button" onClick={() => onPhase(null)}>Fechar fase</button></header>
        <ul className="workshop-phase-list">{vehicles.filter(item => item.phase === phase).map(item =>
          <li key={item.experienceId}><button type="button" onClick={() => open(item)}>
            {item.model || 'Veículo'} · {item.plate || 'Placa pendente'}{item.blocked ? ' · Bloqueado' : ''}
          </button></li>)}</ul>
      </section>}
    </>}
  </section>
}

export default function Workshop({view,onOpen,phase,onPhase}:{view:string;onOpen:(id:string)=>void;phase:WorkshopPhase|null;onPhase:(phase:WorkshopPhase|null)=>void}) {
  return view === 'planejamento' ? <WorkshopPlanning/> : <WorkshopYard onOpen={onOpen} phase={phase} onPhase={onPhase}/>
}

type PhaseSettings = {phases:PhasePresentation[]; revision:string; options:PhasePresentation['commercial'][]}

export function WorkshopPhaseSettings() {
  const [settings,setSettings] = useState<PhaseSettings|null>(null)
  const [error,setError] = useState('')
  const [feedback,setFeedback] = useState('')
  const [pending,setPending] = useState(false)
  const [reload,setReload] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    void workshopApi<PhaseSettings>('/phase-mapping',undefined,abort.signal)
      .then(result => {setSettings(result);setError('')})
      .catch(error => {if (!abort.signal.aborted) setError(error.message)})
    return () => abort.abort()
  },[reload])

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings || pending) return
    const form = new FormData(event.currentTarget)
    setError('')
    setFeedback('')
    setPending(true)
    try {
      const result = await workshopApi<PhaseSettings>('/phase-mapping',{
        revision:settings.revision,
        correspondences:settings.phases.filter(phase => form.has(phase.id))
          .map(phase => ({phase:phase.id,commercial:form.get(phase.id)})),
      })
      setSettings(result)
      setFeedback('Correspondência salva.')
    } catch (error) {setError((error as Error).message)}
    finally {setPending(false)}
  }

  return <section className="workshop workshop-detail" aria-labelledby="workshop-phase-settings">
    <header><h2 id="workshop-phase-settings">Correspondência de fases da oficina</h2>
      <button type="button" disabled={pending} onClick={() => {setFeedback('');setReload(value => value+1)}}>Atualizar</button></header>
    <p>Escolha em qual coluna de Vendas cada fase aparece. A cor dessa coluna será usada no Pátio e no Planejamento.</p>
    {error && <p role="alert">{error}</p>}
    {feedback && <p role="status">{feedback}</p>}
    {!error && !settings && <p role="status">Carregando fases…</p>}
    {settings && <form key={settings.revision+':'+reload} onSubmit={submit}>
      <div className="workshop-phase-settings">
        {settings.phases.map(item => <label className={'erp-phase-'+item.tone} key={item.id}>
          {item.label}
          {item.id === 'scheduled' || item.id === 'departed'
            ? <span>{item.commercial}{item.id === 'departed' ? ' (se pendente)' : ''}</span>
            : <select name={item.id} defaultValue={item.commercial}>
              {settings.options.map(option => <option key={option}>{option}</option>)}
            </select>}
        </label>)}
      </div>
      <button disabled={pending}>Salvar correspondência</button>
    </form>}
  </section>
}
