import {useEffect,useRef,useState,type FormEvent} from 'react'
import {api,type RequestFailure} from '../api'
import {Icon} from '../ui'
import {createPortal} from 'react-dom'
type Result={answer:string;asOf:string}
const prompts=['Em que fase o veículo está?','Quais componentes ainda estão pendentes?','O que falta para entregar?','Prepare uma atualização para o cliente.']
export default function ExperienceCopilot({id,onAuthRequired,disabled=false}:{id:string;onAuthRequired:()=>void;disabled?:boolean}){
  const [open,setOpen]=useState(false),[question,setQuestion]=useState(''),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const pending=useRef<AbortController|null>(null)
  useEffect(()=>()=>pending.current?.abort(),[])
  async function ask(event:FormEvent){
    event.preventDefault();if(!question.trim()||pending.current)return
    const ctrl=new AbortController();pending.current=ctrl;setBusy(true);setResult(null);setError('')
    try{const response=await api<Result>('/api/erp/experiences/'+encodeURIComponent(id)+'/copiloto',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question}),signal:ctrl.signal});if(!ctrl.signal.aborted)setResult(response)}
    catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
    finally{if(pending.current===ctrl){pending.current=null;setBusy(false)}}
  }
  function close(){pending.current?.abort();pending.current=null;setBusy(false);setOpen(false)}
  const shell=document.querySelector('.app-shell')
  if(!shell)return null
  return createPortal(<>{open&&<section className="copilot-panel experience-copilot" aria-label="Copiloto de acompanhamento">
    <header><div><strong>Copiloto da Experiência</strong><small>Consulta operacional</small></div><button type="button" aria-label="Fechar Copiloto" onClick={close}>×</button></header>
    <div className="experience-copilot-body"><p>Consulte andamento, componentes, orçamentos e pendências. A consulta não altera registros nem envia mensagens.</p>
    <div className="experience-actions">{prompts.map(p=><button key={p} type="button" className="experience-secondary" disabled={busy} onClick={()=>setQuestion(p)}>{p}</button>)}</div>
    <form className="experience-form" onSubmit={ask}><label>Pergunta<textarea value={question} onChange={e=>setQuestion(e.target.value)} maxLength={600} required disabled={busy} placeholder="Não inclua nomes, placas, telefones ou dados pessoais."/></label><small>Dados operacionais selecionados e a pergunta são enviados ao provedor de IA quando você consulta. Revise a resposta antes de informar o cliente.</small><button className="primary-btn" disabled={busy||!question.trim()}>{busy?'Consultando…':'Consultar Copiloto'}</button></form>
    {error&&<p role="alert" className="experience-error">{error}</p>}
    {result&&<div className="experience-copilot-answer" role="status"><small>Dados consultados em {new Date(result.asOf).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})} · Resposta gerada, sujeita a revisão</small><p>{result.answer}</p></div>}</div>
  </section>}
  <button type="button" className="copilot-fixed experience-copilot-launcher" aria-label="Abrir Copiloto FUNIX" title="Copiloto" aria-expanded={open} disabled={disabled} onClick={()=>open?close():setOpen(true)}><Icon name="bot"/></button></>,shell)
}
