import {useEffect,useState} from 'react'
import type {ProductionOverview} from '../../shared/production'
import {fiscalExperienceContext} from '../../shared/fiscal-experience'
import {api,type RequestFailure} from '../api'
import {money} from '../money'

type Context=ReturnType<typeof fiscalExperienceContext>

// A read-only review of the existing XP. No fiscal draft, credential,
// personal tax document, mutation, or transmission leaves this component.
export default function ExperienceFiscalReview({experienceId,atendimentoId,onAuthRequired}:{experienceId:string;atendimentoId:string;onAuthRequired:()=>void}){
  const [open,setOpen]=useState(false),[version,setVersion]=useState(0)
  const [context,setContext]=useState<Context|null>(null),[error,setError]=useState('')
  useEffect(()=>{
    if(!open)return
    const ctrl=new AbortController()
    api<ProductionOverview>('/api/atendimentos/'+encodeURIComponent(atendimentoId)+'/experiencia',{signal:ctrl.signal}).then(overview=>{
      if(!ctrl.signal.aborted){setContext(fiscalExperienceContext(overview,experienceId));setError('')}
    }).catch(cause=>{
      if(!ctrl.signal.aborted){setContext(null);setError('Não foi possível conferir os dados da Experiência.');if((cause as RequestFailure).status===401)onAuthRequired()}
    })
    return()=>ctrl.abort()
  },[open,version,atendimentoId,experienceId,onAuthRequired])
  function toggle(){
    setContext(null);setError('');setOpen(value=>!value)
  }
  function reload(){
    setContext(null);setError('');setVersion(value=>value+1)
  }
  return <section className="experience-section" aria-label="Conferência fiscal da experiência">
    <div className="experience-section-heading"><h2>Faturamento fiscal</h2><button type="button" className="experience-secondary" aria-expanded={open} onClick={toggle}>{open?'Fechar conferência':'Conferir dados'}</button></div>
    <small>Emissão de NFS-e em desenvolvimento. Nenhuma transmissão disponível.</small>
    {open&&<>
      {error&&<p className="experience-error" role="alert">{error}</p>}
      {!context&&!error&&<p role="status">Consultando dados da Experiência…</p>}
      {context&&<>
        <dl className="experience-fields">
          <div><dt>Cliente</dt><dd>{context.customer.text||'Não informado'}</dd></div>
          <div><dt>Pagador</dt><dd>{context.payer.text||'Não informado'}{context.payer.payerType?' · '+context.payer.payerType:''}</dd></div>
          <div><dt>Tomador fiscal</dt><dd>A confirmar</dd></div>
          <div><dt>Valor disponível para NFS-e</dt><dd>A apurar</dd></div>
        </dl>
        <h3>Orçamentos para conferência</h3>
        {context.scopeCandidates.length===0?<p>Nenhum orçamento elegível para análise de escopo nesta consulta.</p>:context.scopeCandidates.map(b=><article className="experience-budget" key={b.id}><div className="experience-section-heading"><strong>{b.label}</strong><strong>{money(b.commercialTotal)}</strong></div><small>{b.state==='executed'?'Executado':'Autorizado'} · Valor comercial, não base fiscal</small></article>)}
        <p role="status">A emissão permanece bloqueada até a conferência de serviços, tomador e documentos fiscais anteriores.</p>
      </>}
      <button type="button" className="experience-secondary" disabled={!context&&!error} onClick={reload}>Atualizar conferência</button>
    </>}
  </section>
}
