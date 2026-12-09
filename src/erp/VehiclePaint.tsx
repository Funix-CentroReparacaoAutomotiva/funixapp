import {useEffect,useRef,useState} from 'react'
import type {PaintLookup,VehiclePaint as PaintRecord} from '../../shared/vehicle-paint'
import type {RequestFailure} from '../api'
import {workshopApi} from './workshop-client'

export default function VehiclePaint({id,supervisor,refreshVersion,onBusy,onAuthRequired,reload}:{id:string;supervisor:string;refreshVersion:number;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;reload:()=>void}){
 const [data,setData]=useState<PaintRecord|null>(null),[lookup,setLookup]=useState<PaintLookup|null>(null)
 const [error,setError]=useState(''),[libraryError,setLibraryError]=useState(''),[busy,setBusy]=useState(false)
 const [mode,setMode]=useState<'previous'|'library'|'manual'|'pending'|'not-applicable'>('manual')
 const [operator,setOperator]=useState(''),[notes,setNotes]=useState(''),[code,setCode]=useState(''),[name,setName]=useState(''),[finish,setFinish]=useState('')
 const [refresh,setRefresh]=useState(0),lock=useRef(false)
 const suffix='?experienceId='+encodeURIComponent(id)
 useEffect(()=>{
  const ctrl=new AbortController()
  workshopApi<PaintRecord>('/vehicle-paint'+suffix,undefined,ctrl.signal).then(r=>{if(!ctrl.signal.aborted){setData(r);setError('')}}).catch(e=>{if(!ctrl.signal.aborted){setError(e.message);if(e.status===401)onAuthRequired()}})
  workshopApi<PaintLookup>('/paint-candidates'+suffix,undefined,ctrl.signal).then(r=>{if(!ctrl.signal.aborted){setLookup(r);setLibraryError('')}}).catch(e=>{if(!ctrl.signal.aborted){setLookup(null);setLibraryError(e.message);if(e.status===401)onAuthRequired()}})
  return()=>ctrl.abort()
 },[suffix,refreshVersion,refresh,onAuthRequired])
 const candidate=lookup?.candidates.find(c=>c.code===code)
 function changeMode(next:typeof mode){setMode(next);setCode('');setName('');setFinish('')}
 function selectCode(value:string){setCode(value);const row=lookup?.candidates.find(c=>c.code===value);setName(row?.names.length===1?row.names[0]!: '');setFinish(row?.finishes.length===1?row.finishes[0]!: '')}
 async function save(){
  if(lock.current||!data?.editable||!data.vehicleId||!operator.trim()&&!supervisor.trim())return
  if((mode==='library'||mode==='manual')&&(!code.trim()||!name.trim()||!finish.trim()))return
  if(data.current&&mode!=='previous'&&(mode==='manual'||mode==='library')&&!window.confirm('Registrar uma nova identificação para este veículo? A identificação anterior permanecerá no histórico.'))return
  lock.current=true;setBusy(true);onBusy(true);setError('')
  try{
   const next=await workshopApi<PaintRecord>('/vehicle-paint',{experienceId:id,vehicleId:data.vehicleId,vehicleRevision:data.vehicleRevision,expectedCurrentId:data.current?.id??null,expectedEventId:data.history[0]?.id??null,operator:operator.trim()||supervisor.trim(),notes,status:mode==='pending'||mode==='not-applicable'?mode:'identified',...((mode==='pending'||mode==='not-applicable')?{}:mode==='previous'?{source:mode}:{source:mode,code,name,finish})})
   setData(next);setNotes('');changeMode(next.current?'previous':'manual');reload()
  }catch(cause){const e=cause as RequestFailure;setError(e.message);if(e.status===401)onAuthRequired()}
  finally{lock.current=false;setBusy(false);onBusy(false)}
 }
 const last=data?.history[0],current=data?.current?.identification
 const label=(s:string)=>s==='identified'?'Identificada':s==='not-applicable'?'Não se aplica':'Pendente'
 return <section className="experience-section" aria-label="Identificação da pintura">
  <h2>Pintura</h2>
  {error&&<p role="alert" className="experience-error">{error} <button type="button" className="experience-secondary" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>Atualizar pintura</button></p>}
  {!data&&!error&&<p role="status">Carregando pintura…</p>}
  {data&&<>
   <p><strong>{last?label(last.status):'Pendente de confirmação nesta vistoria'}</strong></p>
   {last&&<small>{last.operator} · {new Date(last.happenedAt).toLocaleString('pt-BR')}{last.afterInspection?' · Após a conclusão da vistoria':''}</small>}
   {current&&<article className="experience-order"><strong>{current.code} · {current.name}</strong><p>{current.finish}</p><small>{current.source==='library'?'Biblioteca '+current.datasetVersion:'Identificação manual'} · Cadastro do veículo</small></article>}
   {!data.vehicleId&&<small>Vincule um veículo cadastrado para registrar a pintura.</small>}
   {data.vehicleId&&!data.editable&&<small>O registro exige a vistoria iniciada e o veículo presente, com vínculo cadastral válido.</small>}
   {data.editable&&<form className="experience-form" onSubmit={e=>{e.preventDefault();void save()}}>
    <label>Identificação<select aria-label="Identificação" value={mode} onChange={e=>changeMode(e.target.value as typeof mode)} disabled={busy}>
     {current&&<option value="previous">Confirmar pintura cadastrada</option>}
     <option value="library" disabled={!lookup?.candidates.length}>Selecionar na biblioteca</option><option value="manual">Informar manualmente</option><option value="pending">Pendente</option><option value="not-applicable">Não se aplica</option>
    </select></label>
    {libraryError?<small>Biblioteca indisponível. Identificação manual disponível.</small>:lookup?.status==='unconfigured'?<small>Biblioteca ainda não configurada.</small>:lookup?.status==='vehicle-incomplete'?<small>Montadora, modelo ou ano-modelo incompletos.</small>:lookup?.status==='ready'&&!lookup.candidates.length?<small>Nenhuma correspondência exata na biblioteca.</small>:null}
    {mode==='library'&&<>
     <label>Código OEM<select aria-label="Código OEM" required value={code} onChange={e=>selectCode(e.target.value)} disabled={busy}><option value="">Selecionar</option>{lookup?.candidates.map(c=><option key={c.code} value={c.code}>{c.code} · {c.names.join(' / ')}</option>)}</select></label>
     {candidate&&<><label>Nome da pintura<select aria-label="Nome da pintura" required value={name} onChange={e=>setName(e.target.value)} disabled={busy}><option value="">Selecionar</option>{candidate.names.map(n=><option key={n}>{n}</option>)}</select></label><label>Acabamento técnico<select aria-label="Acabamento técnico" required value={finish} onChange={e=>setFinish(e.target.value)} disabled={busy}><option value="">Selecionar</option>{candidate.finishes.map(n=><option key={n}>{n}</option>)}</select></label>
     {candidate.alerts.length>0&&<small>Conferir divergências: {candidate.alerts.join(' · ')}</small>}<small>Confirme a identificação física. A biblioteca fornece candidatos, não uma identificação automática.</small></>}
    </>}
    {mode==='manual'&&<><label>Código OEM<input required maxLength={100} value={code} onChange={e=>setCode(e.target.value)} disabled={busy}/></label><label>Nome da pintura<input required maxLength={250} value={name} onChange={e=>setName(e.target.value)} disabled={busy}/></label><label>Acabamento técnico<input required maxLength={100} value={finish} onChange={e=>setFinish(e.target.value)} disabled={busy}/></label></>}
    <label>Responsável pela pintura<input required maxLength={120} value={operator||supervisor} onChange={e=>setOperator(e.target.value)} disabled={busy}/></label>
    <label>Observações da pintura<textarea maxLength={3000} value={notes} onChange={e=>setNotes(e.target.value)} disabled={busy}/></label>
    <button type="submit" className="primary-btn" disabled={busy||(!operator.trim()&&!supervisor.trim())||(mode==='previous'&&!current)}>Registrar pintura</button>
   </form>}
   {data.history.length>0&&<details><summary>Histórico da pintura nesta experiência</summary>{data.history.map(e=><article key={e.id} className="experience-order"><strong>{label(e.status)}{e.identification?' · '+e.identification.code+' · '+e.identification.name:''}</strong><small>{e.operator} · {new Date(e.happenedAt).toLocaleString('pt-BR')}{e.afterInspection?' · Após a vistoria':''}</small>{e.notes&&<p>{e.notes}</p>}</article>)}</details>}
  </>}
 </section>
}
