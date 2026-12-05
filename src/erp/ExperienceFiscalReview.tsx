import {useEffect,useState} from 'react'
import type {ProductionOverview} from '../../shared/production'
import {fiscalExperienceContext,fiscalRecipientSuggestion,fiscalRecipientDocument,type FiscalRecipientChoice} from '../../shared/fiscal-experience'
import {api,type RequestFailure} from '../api'
import {money} from '../money'

type Context=ReturnType<typeof fiscalExperienceContext>
type Recipient=ReturnType<typeof fiscalRecipientSuggestion>

// Existing XP read-only; local recipient draft is never persisted or transmitted.
export default function ExperienceFiscalReview({experienceId,atendimentoId,onAuthRequired}:{experienceId:string;atendimentoId:string;onAuthRequired:()=>void}){
  const [open,setOpen]=useState(false),[version,setVersion]=useState(0)
  const [context,setContext]=useState<Context|null>(null),[error,setError]=useState('')
  const [recipient,setRecipient]=useState<Recipient|null>(null)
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
    setContext(null);setRecipient(null);setError('');setOpen(value=>!value)
  }
  function reload(){
    setContext(null);setRecipient(null);setError('');setVersion(value=>value+1)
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
          <div><dt>Valor disponível para NFS-e</dt><dd>A apurar</dd></div>
        </dl>
        <h3>Tomador fiscal</h3>
        <div className="experience-form">
          <label>Em nome de quem será emitida a NFS-e?
            <select value={recipient?.choice??''} onChange={event=>{
              const choice=event.target.value
              setRecipient(choice==='customer'||choice==='payer'||choice==='other'?fiscalRecipientSuggestion(context,choice as FiscalRecipientChoice):null)
            }}>
              <option value="">Selecione o tomador</option>
              <option value="customer">Cliente</option>
              <option value="payer">Pagador</option>
              <option value="other">Outra pessoa ou empresa</option>
            </select>
          </label>
          {recipient&&<>
            <label>Nome / razão social<input maxLength={300} value={recipient.name} onChange={event=>setRecipient({...recipient,name:event.target.value})}/></label>
            <label>CPF / CNPJ<input inputMode="numeric" autoComplete="off" maxLength={24} value={recipient.document} onChange={event=>setRecipient({...recipient,document:event.target.value})}/></label>
            {recipient.document&&<small role="status">{fiscalRecipientDocument(recipient.document)?'Dígitos consistentes; confirme a titularidade.':'Confira os dígitos do documento.'}</small>}
            <small>Dados apenas nesta conferência, ainda não salvos nem enviados. Não alteram o cadastro.</small>
          </>}
        </div>
        <h3>Escopo comercial autorizado</h3>
        {context.commercialScope?.status==='verified-commercial-scope'?<>
          <dl className="experience-fields">
            <div><dt>Serviços após descontos</dt><dd>{money(context.commercialScope.serviceNet)}</dd></div>
            <div><dt>Componentes</dt><dd>{money(context.commercialScope.componentSubtotal)}</dd></div>
          </dl>
          <small>Valores congelados nas ORs autorizadas, sem duplicar os itens da OS consolidada. Não representam saldo fiscal disponível.</small>
          {context.commercialScope.sources.map(b=><article className="experience-budget" key={b.budgetId}><div className="experience-section-heading"><strong>{context.sourceLabels[b.budgetId]??'Orçamento autorizado'}</strong><strong>{money(b.commercialTotal)}</strong></div><small>Serviços {money(b.serviceNet)} · Componentes {money(b.componentSubtotal)}</small></article>)}
        </>:<>
          <p>{context.commercialScope?.status==='requires-consolidation'?'O escopo exige consolidação da OS.':context.commercialScope?.status==='no-authorized-order'?'Nenhuma OS autorizada encontrada.':'Valores do escopo ainda não conferidos.'}</p>
          {context.scopeCandidates.map(b=><article className="experience-budget" key={b.id}><div className="experience-section-heading"><strong>{b.label}</strong><strong>{money(b.commercialTotal)}</strong></div><small>Valor comercial candidato, não base fiscal</small></article>)}
        </>}
        <h3>Preparações locais · Homologação</h3>
        {context.fiscalReservations?<dl className="experience-fields">
          <div><dt>Reservas sem marca de tentativa incerta</dt><dd>{context.fiscalReservations.reservedCount}</dd></div>
          <div><dt>Reservas com marca de tentativa incerta</dt><dd>{context.fiscalReservations.uncertaintyMarkedCount}</dd></div>
        </dl>:<p>Registro de reservas ainda indisponível.</p>}
        <small>Registros locais não comprovam envio, autorização ou situação fiscal atual.</small>
        <h3>Histórico fiscal</h3>
        <small>Conciliação pendente. Uma referência financeira não comprova autorização nem cancelamento da NFS-e.</small>
        {context.fiscalHistory?.financialReferences.length?<details>
          <summary>Referências nas baixas financeiras ({context.fiscalHistory.financialReferences.length})</summary>
          {context.fiscalHistory.financialReferences.map(ref=><article className="experience-budget" key={ref.number}>
            <strong>{ref.number}</strong>
            <p>{ref.settlementCount} baixa(s) vinculada(s){ref.hasReversedSettlement?' · Inclui estorno financeiro':''}</p>
            <small>Nota a conferir</small>
          </article>)}
        </details>:<p>Nenhuma referência financeira disponível nesta consulta. Isso não confirma ausência de notas anteriores.</p>}
        {context.fiscalHistory?.candidates.map((doc,index)=><article className="experience-budget" key={doc.environment+':'+index}>
          <strong>Documento final {doc.keySuffix}</strong>
          <p>{doc.environment===2?'Homologação':'Produção (ambiente informado)'} · Pendente de verificação</p>
        </article>)}
        <small>Nenhum desses registros libera saldo fiscal ou autoriza emissão.</small>
        <p role="status">A emissão permanece bloqueada até a conferência de serviços, tomador e documentos fiscais anteriores.</p>
      </>}
      <button type="button" className="experience-secondary" disabled={!context&&!error} onClick={reload}>Atualizar conferência</button>
    </>}
  </section>
}
