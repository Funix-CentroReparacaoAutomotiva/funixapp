import {useEffect,useEffectEvent,useRef,useState} from 'react'
import type {ChangeEvent} from 'react'
import {CILIA_VALIDATION_MAX_FILES} from '../shared/cilia-validation'
import type {
 CiliaValidation,CiliaValidationAmount,CiliaValidationCorrections,CiliaValidationDimensions,
 CiliaValidationOperation,CiliaValidationRow,CiliaValidationService,CiliaValidationComponent,CiliaComponentCost,
} from '../shared/cilia-validation'
import type {CiliaApplyResult} from '../shared/cilia-import'
import type {AtendimentoList,Atendimento} from '../shared/contracts'
import type {CiliaPreviewCapabilities,CiliaSteering} from '../shared/cilia-preview'
import {CILIA_HOURLY_NATIVE_SERVICES} from '../shared/cilia-hourly'
import {ciliaOperationLabels} from '../shared/cilia-review-batch'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import './cilia-validation.css'

const endpoint='/api/central-validacao-cilia'
const emptyCorrections:CiliaValidationCorrections={pieces:{},services:{}}
const storageKey='funix-cilia-validation-v1'
type Decision={state:'approved'|'rejected';reason:string;residualAccepted:boolean;at:string}
type Review={catalogDigest:string;attendanceRevision?:number;settingsRevision?:number;configurationRevision?:number;dictionaryRevision?:number;steering?:CiliaSteering;corrections:CiliaValidationCorrections;correctionReason:string;dimensions?:CiliaValidationDimensions;decision?:Decision}
type Document={
 id:number;file:File;steering:CiliaSteering;attendanceId?:string;state:'queued'|'reading'|'ready'|'error';error?:string;result?:CiliaValidation;review?:Review
}
const readRecords=():Record<string,Review>=>{
 try{return JSON.parse(sessionStorage.getItem(storageKey)??'null')??{}}
 catch{return {}}
}
function storeReview(hash:string,review:Review){
 const entries=Object.entries(readRecords()).filter(([id])=>id!==hash)
 entries.push([hash,review])
 sessionStorage.setItem(storageKey,JSON.stringify(Object.fromEntries(entries.slice(-CILIA_VALIDATION_MAX_FILES))))
}
async function project(file:File,signal:AbortSignal,steering:CiliaSteering,result?:CiliaValidation,corrections?:CiliaValidationCorrections,dimensions?:CiliaValidationDimensions,rememberIds?:string[],attendanceId?:string){
 const bytes=new Uint8Array(await file.arrayBuffer())
 let binary=''
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return api<CiliaValidation>(endpoint+(rememberIds?.length?'/memorizar':''),{method:'POST',headers:{'Content-Type':'application/json'},signal,
  body:JSON.stringify({format:'pdf',fileBase64:btoa(binary),steering,attendanceId,reviewAttendanceId:result?.attendance?.id,attendanceRevision:result?.attendance?.revision,dictionaryRevision:result?.dictionary?.revision,reviewSteering:result?.dictionary?.steering,context:result?.context,evidenceSha256:result?.evidenceSha256,corrections,dimensions,rememberOperationIds:rememberIds,rememberReviewed:rememberIds?.length?true:undefined})})
}
async function createScenario(doc:Document,corrections:CiliaValidationCorrections,dimensions:CiliaValidationDimensions,signal:AbortSignal){
 if(!doc.result||!doc.attendanceId)throw Error('Selecione e revise o Atendimento.')
 const result=doc.result,bytes=new Uint8Array(await doc.file.arrayBuffer());let binary=''
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return api<CiliaApplyResult>(endpoint+'/criar-cenario',{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({format:'pdf',fileBase64:btoa(binary),steering:doc.steering,attendanceId:doc.attendanceId,reviewAttendanceId:result.attendance?.id,attendanceRevision:result.attendance?.revision,dictionaryRevision:result.dictionary?.revision,reviewSteering:result.dictionary?.steering,context:result.context,evidenceSha256:result.evidenceSha256,corrections,dimensions,createConfirmed:true})})
}
const display=(value:string|null)=>value===null?'Indisponível':money(value)
const coverage=(value:CiliaValidationAmount)=>value.partial?' · parcial':''
function Investments({source,native}:{source:CiliaValidationAmount;native:CiliaValidationAmount}){
 return <span className="cv-investments">
  <span>Cilia · {display(source.amount)}{source.amount!==null&&coverage(source)}</span>
  <span>FUNIX · {display(native.amount)}{native.amount!==null&&coverage(native)}</span>
 </span>
}
const identityLabels={vehicle:'Veículo',model:'Modelo',plate:'Placa',chassis:'Chassi',color:'Cor',partner:'Associação ou seguradora',event:'Evento',number:'Orçamento',revision:'Revisão',status:'Situação'}
const authorizationLabels={authorized:'Autorizado', 'not-authorized':'Não autorizado',pending:'Em análise ou orçamentação',unknown:'Não identificada'}
const sourceIssues:Record<string,string>={
 REVISION_VISUAL_UNPAIRED:'Um valor marcado como revisão ficou sem par visual. Confira a célula de origem.',
 REVISION_VISUAL_AMBIGUOUS:'As marcas visuais admitem mais de uma interpretação.',
 REVISION_LAYOUT_AMBIGUOUS:'Os valores sobrepostos não puderam ser associados a uma célula com segurança.',
 REVISION_VISUAL_UNAVAILABLE:'Não foi possível conferir as marcas visuais da revisão.',
 PDF_SOURCE_REVISION_REVIEW:'Confira os valores vigentes e anteriores e a diferença da revisão.',
 PDF_SOURCE_TOTAL_CONFLICT:'O valor vigente diverge do total geral impresso.',
 PDF_SOURCE_NET_MISMATCH:'O líquido geral não fecha com o total e as deduções.',
 PDF_SOURCE_ITEM_SUM_MISMATCH:'A soma dos itens diverge do total informado.',
 PDF_SOURCE_ITEM_AMOUNT_REVIEW:'Há itens sem valor confirmado.',
 PDF_SOURCE_TABLE_REVIEW:'Há linhas ou blocos que precisam de conferência.',
 PDF_SOURCE_COVERAGE_REVIEW:'Confira separadamente os valores e itens fora de cobertura.',
 PDF_SOURCE_SUMMARY_INCOMPLETE:'Falta um resumo geral ou rodapé independente para conferir o total.',
}
const formatHours=(value:string)=>value.replace('.',',')+' h'

function SourceDocument({source}:{source:NonNullable<CiliaValidation['pdfSource']>}){
 const {totals,reconciliation,identity,authorization,items,parts}=source
 const labels=Object.keys(identityLabels) as (keyof typeof identityLabels)[]
 const totalsVisible=[
  {label:source.revision.kind==='standard'?'Total informado':'Total vigente informado',value:totals.current},
  {label:'Valor anterior',value:totals.previous},
  {label:source.revision.kind==='complement'?'Complemento':'Diferença da revisão',value:reconciliation.difference??totals.difference},
  {label:'Líquido geral informado',value:totals.net},
 ]
 const messages=source.issues.map(issue=>sourceIssues[issue]??(
  issue.startsWith('PDF_SOURCE_TOTAL_REVIEW:')?'Há valores ausentes ou ambíguos no resumo.':
  issue.startsWith('PDF_IDENTITY_CONFLICT:')?'Há dados de identificação ou autorização conflitantes.':
  'Confira os valores e as condições indicados no PDF.'
 ))
 const partByRow=new Map(parts.map(part=>[part.rowId,part]))
 return <section className="cv-source" aria-label="Orçamento de origem Cilia">
  <h2>Orçamento de origem Cilia</h2>
  <dl className="cv-source-facts">
   {totalsVisible.filter((entry,index)=>index===0||entry.value!==null).map(({label,value})=><div key={label}><dt>{label}</dt><dd>{display(value)}</dd></div>)}
   <div><dt>Conferência do total</dt><dd>{reconciliation.total!==null?display(reconciliation.total)+' reconciliado':reconciliation.state==='review'?'Requer revisão':'Indisponível'}</dd></div>
   {reconciliation.hoursState==='partial'?<div><dt>Horas divulgadas</dt><dd>{reconciliation.knownHours===null?'Indisponíveis':formatHours(reconciliation.knownHours)} · {reconciliation.undisclosedOperations} operação(ões) sem tempo divulgado</dd></div>:
    reconciliation.hours!==null&&<div><dt>Horas extraídas</dt><dd>{formatHours(reconciliation.hours)}</dd></div>}
   {reconciliation.undisclosedCharge==='verified-zero'&&<div><dt>Operações sem tempo divulgado</dt><dd>Subtotais sem cobrança adicional</dd></div>}
   {source.revision.kind!=='standard'&&<div><dt>Histórico da revisão</dt><dd>{source.revision.history==='verified'?'Diferença confirmada':source.revision.history==='review'?'Requer revisão':'Anterior e diferença indisponíveis'}</dd></div>}
   {!!source.contributions?.uncovered.rowIds.length&&<div><dt>Sem cobertura (DNC)</dt><dd>{display(source.contributions.uncovered.total)}</dd></div>}
   {!!source.authorization.conclusions?.length&&!source.authorization.evidence&&<div><dt>Conclusão no PDF</dt><dd>{[...new Set(source.authorization.conclusions.map(entry=>entry.value))].join(' · ')}</dd></div>}
   <div><dt>Autorização no PDF</dt><dd>{authorization.evidence?.value??authorizationLabels[authorization.state]}</dd></div>
   {labels.flatMap(field=>identity[field]?[<div key={field}><dt>{identityLabels[field]}</dt><dd>{identity[field].value}</dd></div>]:[])}
  </dl>
  {items.length>0&&<ul className="cv-source-items" aria-label="Itens extraídos do Cilia">
   {items.map(item=>{
    const part=partByRow.get(item.id)
    return <li key={item.id}>
     <div><strong>{item.title}</strong><small>{[item.code,item.fixed!==null?'Serviço de valor fixo':item.hours!==null?formatHours(item.hours):null].filter(Boolean).join(' · ')}</small>
      {part&&<small>Peça · {part.quantity} un. · Fornecimento: {part.supplier} · {part.net===null?'Preço da peça não informado':display(part.net)}</small>}
     </div>
     {item.operations.length>0||item.fixed!==null||!part?<span>{display(item.amount)}</span>:null}
    </li>
   })}
  </ul>}
  {source.revisions.length>0&&<details className="cv-financial"><summary>Evidências dos valores revisados</summary>
   <ul>{source.revisions.map(revision=><li key={revision.page+':'+revision.line+':'+revision.previous.x}>
    Página {revision.page}, linha {revision.line} · Anterior <del>{display(revision.previous.value)}</del> · Vigente {display(revision.current.value)}
   </li>)}</ul>
  </details>}
  {!!messages.length&&<details className="cv-financial"><summary>Pendências da leitura do Cilia</summary>
   <ul>{[...new Set(messages)].map(message=><li key={message}>{message}</li>)}</ul>
  </details>}
 </section>
}
const statusLabel=(document:Document)=>document.result?.scenario?.receipt?'Cenário criado':document.review?.decision?.state==='approved'?'DE/PARA aprovado':
 document.review?.decision?.state==='rejected'?'Rejeitado':{queued:'Na fila',reading:'Lendo PDF',ready:'A revisar',error:'Falha na leitura'}[document.state]

export function CiliaValidationCenter({onAuthRequired}:{onAuthRequired:()=>void}){
 const [capability,setCapability]=useState<CiliaPreviewCapabilities|null>(null),[capabilityError,setCapabilityError]=useState('')
 const [steering,setSteering]=useState<CiliaSteering>('unknown')
 const [documents,setDocuments]=useState<Document[]>([]),[activeId,setActiveId]=useState<number|null>(null)
 const [notice,setNotice]=useState(''),[working,setWorking]=useState(false)
 const controller=useRef<AbortController|null>(null),sequence=useRef(0)
 const heading=useRef<HTMLHeadingElement|null>(null),focusDocument=useRef(false)
 const auth=useEffectEvent(onAuthRequired)
 useEffect(()=>{
  const request=new AbortController()
  api<CiliaPreviewCapabilities>(endpoint,{signal:request.signal}).then(setCapability).catch((error:RequestFailure)=>{
   if(request.signal.aborted)return
   if(error.status===401)auth()
   else setCapabilityError(error.message)
  })
  return()=>{request.abort();controller.current?.abort()}
 },[])
 const active=documents.find(d=>d.id===activeId)
 const queued=documents.find(d=>d.state==='queued')
 useEffect(()=>{
  if(focusDocument.current){heading.current?.focus();focusDocument.current=false}
 },[activeId])
 function update(id:number,patch:Partial<Document>){
  setDocuments(previous=>previous.map(doc=>doc.id===id?{...doc,...patch}:doc))
 }
 useEffect(()=>{
  if(!queued||controller.current)return
  const request=new AbortController()
  controller.current=request
  update(queued.id,{state:'reading',error:undefined})
  async function load(id:number,file:File,steering:CiliaSteering,attendanceId?:string){
   try{
    const initial=await project(file,request.signal,steering,undefined,undefined,undefined,undefined,attendanceId)
    const stored=readRecords()[initial.evidenceSha256+(attendanceId?':'+attendanceId:'')]
    const review=stored?.catalogDigest===initial.context.catalogDigest&&stored.configurationRevision===initial.context.configurationRevision&&stored.settingsRevision===initial.context.settingsRevision&&stored.attendanceRevision===initial.attendance?.revision&&stored.dictionaryRevision===initial.dictionary?.revision&&stored.steering===steering?stored:undefined
    const corrected=review&&(Object.keys(review.corrections.pieces).length||Object.keys(review.corrections.services).length||Object.keys(review.corrections.components??{}).length||Object.keys(review.dimensions??{}).length)
    const result=corrected?await project(file,request.signal,steering,initial,review.corrections,review.dimensions,undefined,attendanceId):initial
    if(request.signal.aborted)return
    setDocuments(previous=>{
     if(previous.some(other=>other.id!==id&&other.result?.evidenceSha256===result.evidenceSha256))
      return previous.map(other=>other.id===id?{...other,state:'error',error:'PDF já presente nesta fila (mesmo conteúdo).'}:other)
     return previous.map(other=>other.id===id?{...other,state:'ready',result,review}:other)
    })
   }catch(error){
    if(request.signal.aborted)return
    if((error as RequestFailure).status===401)auth()
    update(id,{state:'error',error:(error as Error).message})
   }finally{if(controller.current===request)controller.current=null}
  }
  void load(queued.id,queued.file,queued.steering,queued.attendanceId)
 },[queued,documents])
 function enqueue(event:ChangeEvent<HTMLInputElement>){
  const files=Array.from(event.target.files??[])
  event.target.value=''
  if(!capability)return
  const accepted=files.filter(file=>/\.pdf$/i.test(file.name)&&file.size>0&&file.size<=capability.maxBytes)
   .slice(0,Math.max(0,CILIA_VALIDATION_MAX_FILES-documents.length))
   .map(file=>({file,steering,id:++sequence.current,state:'queued' as const}))
  setDocuments(current=>[...current,...accepted])
  if(!activeId&&accepted.length)setActiveId(accepted[0]!.id)
  setNotice(accepted.length===files.length?'':'Alguns arquivos ficaram fora da fila. Selecione PDFs de até 512 KiB, com até 12 arquivos por fila.')
 }
 function advance(id:number){
  const index=documents.findIndex(doc=>doc.id===id)
  const candidates=[...documents.slice(index+1),...documents.slice(0,index)]
  focusDocument.current=true
  setActiveId(candidates.find(doc=>doc.state!=='error'&&!doc.review?.decision)?.id??null)
 }
 async function refresh(doc:Document,corrections:CiliaValidationCorrections,dimensions?:CiliaValidationDimensions,rememberIds?:string[]){
  if(controller.current||!doc.result)throw Error('Aguarde o processamento dos PDFs na fila.')
  const request=new AbortController()
  controller.current=request;setWorking(true)
  try{return await project(doc.file,request.signal,doc.steering,doc.result,corrections,dimensions,rememberIds,doc.attendanceId)}
  catch(error){if((error as RequestFailure).status===401)onAuthRequired();throw error}
  finally{controller.current=null;setWorking(false)}
 }
 async function applyScenario(doc:Document,corrections:CiliaValidationCorrections,dimensions:CiliaValidationDimensions){
  if(controller.current||!doc.result)throw Error('Aguarde o processamento dos PDFs.')
  const request=new AbortController();controller.current=request;setWorking(true)
  try{
   const applied=await createScenario(doc,corrections,dimensions,request.signal)
   const result={...doc.result,scenario:{enabled:true,blockers:[],receipt:applied.receipt}}
   update(doc.id,{result})
   return result
  }catch(error){if((error as RequestFailure).status===401)onAuthRequired();throw error}
  finally{controller.current=null;setWorking(false)}
 }
 function save(doc:Document,result:CiliaValidation,review:Review){
  const current={...review,attendanceRevision:result.attendance?.revision,settingsRevision:result.context.settingsRevision,configurationRevision:result.context.configurationRevision,dictionaryRevision:result.dictionary?.revision,steering:doc.steering}
  storeReview(result.evidenceSha256+(doc.attendanceId?':'+doc.attendanceId:''),current)
  update(doc.id,{result,review:current})
 }
 function clear(){
  sessionStorage.removeItem(storageKey)
  setDocuments([]);setActiveId(null);setNotice('Fila e decisões da aba removidas.')
 }
 const busy=working||documents.some(d=>d.state==='reading'||d.state==='queued')
 return <section className="cv-center" aria-label="Central de Validação Cilia">
  <h1>Central de Validação Cilia</h1>
  {capabilityError&&<p role="alert">{capabilityError}</p>}
  {capability?.enabled===false&&<p>A prévia Cilia está desabilitada neste ambiente.</p>}
  {capability?.enabled&&<>
   <div className="cv-upload cilia-panel">
    {capability.dictionaryAvailable&&<label>Volante dos veículos<select value={steering} onChange={e=>setSteering(e.target.value as CiliaSteering)}><option value="unknown">Não informado</option><option value="left">Esquerda</option><option value="right">Direita</option></select></label>}
    <label>Adicionar PDFs Cilia<input type="file" accept=".pdf,application/pdf" multiple onChange={enqueue} disabled={working||documents.length>=CILIA_VALIDATION_MAX_FILES}/></label>
    <small>Até {CILIA_VALIDATION_MAX_FILES} PDFs · 512 KiB por arquivo.</small>
   </div>
   {notice&&<p role="status">{notice}</p>}
   {!documents.length&&Object.keys(readRecords()).length>0&&<button type="button" className="fh-filter" onClick={()=>{if(window.confirm('Remover as decisões guardadas nesta aba?'))clear()}}>Limpar decisões desta aba</button>}
   {documents.length>0&&<div className="cv-layout">
    <section className="cilia-panel cv-queue" aria-labelledby="cv-queue-title">
     <h2 id="cv-queue-title">Fila de documentos</h2>
     <ul>{documents.map(doc=><li key={doc.id}>
      <button type="button" aria-pressed={doc.id===activeId} disabled={working} onClick={()=>{if(doc.id!==activeId)focusDocument.current=true;setActiveId(doc.id)}}>
       <strong>{doc.file.name}</strong><small>{statusLabel(doc)}</small>
      </button>
     </li>)}</ul>
     <button type="button" className="fh-filter" disabled={busy} onClick={()=>{if(window.confirm('Remover a fila e as decisões guardadas nesta aba?'))clear()}}>Limpar fila</button>
    </section>
    <section className="cilia-panel cv-document" aria-label="Documento em revisão">
     {!active?<h2 tabIndex={-1} ref={heading}>Fila revisada. Selecione um documento para consultar a decisão.</h2>:<>
      <h2 tabIndex={-1} ref={heading}>{active.file.name}</h2>
      <AttendancePicker key={active.id+':'+(active.attendanceId??'general')} result={active.result} linked={!!active.attendanceId} disabled={busy} onAuthRequired={onAuthRequired} onSelect={id=>update(active.id,{attendanceId:id,state:'queued',result:undefined,review:undefined,error:undefined})}/>
      {active.state==='queued'||active.state==='reading'?<p role="status">{statusLabel(active)}…</p>:null}
      {active.state==='error'&&<><p role="alert">{active.error}</p><div className="cilia-batch-actions">
       <button type="button" disabled={busy||active.error?.startsWith('PDF já presente')} onClick={()=>update(active.id,{state:'queued'})}>Tentar novamente</button>
       <button type="button" onClick={()=>advance(active.id)}>Avançar</button>
      </div></>}
      {active.result&&<DocumentReview key={active.id} doc={active} result={active.result} busy={busy}
       onProject={(corrections,dimensions,rememberIds)=>refresh(active,corrections,dimensions,rememberIds)}
       onCreate={(corrections,dimensions)=>applyScenario(active,corrections,dimensions)}
       onSave={(result,review)=>save(active,result,review)} onAdvance={()=>advance(active.id)}
       onRefresh={()=>update(active.id,{state:'queued',result:undefined,review:undefined})}/>}
     </>}
    </section>
   </div>}
  </>}
 </section>
}

function AttendancePicker({result,linked,disabled,onAuthRequired,onSelect}:{result?:CiliaValidation;linked:boolean;disabled:boolean;onAuthRequired:()=>void;onSelect:(id?:string)=>void}){
 const [query,setQuery]=useState(''),[items,setItems]=useState<Atendimento[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState('')
 const request=useRef<AbortController|null>(null)
 useEffect(()=>()=>request.current?.abort(),[])
 async function search(){
  if(query.trim().length<2||loading)return
  request.current?.abort()
  const controller=new AbortController();request.current=controller;setLoading(true);setError('');setItems([])
  try{
   const result=await api<AtendimentoList>('/api/atendimentos?q='+encodeURIComponent(query.trim())+'&limit=20',{signal:controller.signal})
   if(!controller.signal.aborted)setItems(result.items.filter(a=>!a.closedAt&&a.purpose!=='non_commercial'))
  }catch(cause){if(!controller.signal.aborted){if((cause as RequestFailure).status===401)onAuthRequired();else setError((cause as Error).message)}}
  finally{if(!controller.signal.aborted)setLoading(false)}
 }
 const attendance=result?.attendance
 return <details className="cv-financial">
  <summary>{attendance?'Atendimento '+(attendance.displayNumber??'')+' · '+(attendance.plate||'sem placa'):linked?'Atendimento selecionado':'Vincular Atendimento · simulação genérica'}</summary>
  {attendance&&<p>{attendance.plateComparison==='match'?'Placa conferida com o PDF.':'Placa não comprovada; criação do cenário ainda não autorizada.'}</p>}
  <label>Buscar Atendimento<input value={query} maxLength={100} disabled={disabled||loading} onChange={e=>{setQuery(e.target.value);setItems([])}} placeholder="Placa, número ou nome"/></label>
  <button type="button" disabled={disabled||loading||query.trim().length<2} onClick={()=>void search()}>Buscar</button>
  {error&&<p role="alert">{error}</p>}
  {items.map(a=><div key={a.id}><button type="button" disabled={disabled} onClick={()=>onSelect(a.id)}>{[a.displayNumber,a.plate,a.vehicle,a.name].filter(Boolean).join(' · ')}</button></div>)}
  <small>Vincular recalcula com as condições comerciais do Atendimento e reinicia a revisão.</small>
  {linked&&<button type="button" disabled={disabled} onClick={()=>onSelect(undefined)}>Voltar à simulação genérica</button>}
 </details>
}
const financeLabels={
 labor:'Mão de obra informada',workshopParts:'Peças da oficina',partnerParts:'Peças de terceiros',
 workshopGross:'Oficina · bruto',workshopDiscount:'Desconto da oficina',partnerGross:'Terceiros · bruto',
 partnerDiscount:'Desconto de terceiros',generalTotal:'Total geral',netTotal:'Total líquido',
 partnerIncluded:'Terceiros incluídos',uncoveredIncluded:'Não coberto incluído',adjustment:'Ajuste',
} as const
const adjustmentLabels={participation:'Participação',uncovered:'Não coberto','partner-parts':'Peças de terceiros'} as const
function DocumentReview({doc,result,busy,onProject,onCreate,onSave,onAdvance,onRefresh}:{
 doc:Document;result:CiliaValidation;busy:boolean
 onProject:(c:CiliaValidationCorrections,d?:CiliaValidationDimensions,rememberIds?:string[])=>Promise<CiliaValidation>
 onCreate:(c:CiliaValidationCorrections,d:CiliaValidationDimensions)=>Promise<CiliaValidation>
 onSave:(r:CiliaValidation,review:Review)=>void;onAdvance:()=>void;onRefresh:()=>void
}){
 const corrections=doc.review?.corrections??emptyCorrections
 const editing=false,[draft,setDraft]=useState(corrections)
 const [dimensionDraft,setDimensionDraft]=useState<CiliaValidationDimensions>(doc.review?.dimensions??{})
 const [remember,setRemember]=useState(false)
 const [simulation,setSimulation]=useState<CiliaValidation|null>(null)
 const [residual,setResidual]=useState(false),[reason,setReason]=useState(''),[error,setError]=useState(''),[stale,setStale]=useState(false)
 const view=result.scenario?.receipt?result:simulation??result,decision=doc.review?.decision
 const receipt=view.scenario?.receipt
 const [componentDirty,setComponentDirty]=useState(false)
 const normalizedDimensions=(values:CiliaValidationDimensions)=>Object.fromEntries(Object.entries(values).sort(([a],[b])=>a.localeCompare(b)).map(([id,d])=>[id,{dimensionId:d.dimensionId,quantity:d.quantity.trim().replace(',','.')}]))
 const dimensionsValid=Object.values(normalizedDimensions(dimensionDraft)).every(d=>!!d.dimensionId&&/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(d.quantity)&&Number(d.quantity)>0)
 const dimensionDirty=JSON.stringify(normalizedDimensions(dimensionDraft))!==JSON.stringify(normalizedDimensions(doc.review?.dimensions??{}))
 const canCreate=!!(view.attendance&&view.scenario?.enabled&&!view.scenario.blockers.length&&!receipt&&!componentDirty&&!dimensionDirty&&dimensionsValid)
 const learnable=view.dictionary?.canRemember?view.dictionary.learnableOperationIds??[]:[]
 const review:Review=doc.review??{catalogDigest:result.context.catalogDigest,corrections,correctionReason:''}
 function updateDraft(kind:'pieces'|'services',id:string,value:string){
  const next={...draft,[kind]:{...draft[kind],[id]:value}}
  setDraft(next)
  setRemember(false)
  void (async()=>{try{setError('');const projected=await onProject(next);onSave(projected,{catalogDigest:projected.context.catalogDigest,corrections:next,correctionReason:'Ajuste do operador'});setDimensionDraft({});setSimulation(null);setResidual(false)}catch(cause){setDraft(draft);failed(cause)}})()
 }
 function failed(cause:unknown){
  setError((cause as Error).message)
  if((cause as RequestFailure).status===409){setStale(true);setSimulation(null)}
 }
 async function saveComponents(components:Record<string,CiliaComponentCost>){
  const next={...corrections,components}
  try{
   setError('')
   const projected=await onProject(next,review.dimensions)
   onSave(projected,{...review,corrections:next,decision:undefined})
   setDraft(next);setSimulation(projected);setComponentDirty(false);setResidual(false);setRemember(false)
  }catch(cause){failed(cause)}
 }
 async function simulate(nextDraft=dimensionDraft){
  setError('')
  const dimensions=normalizedDimensions(nextDraft)
  if(Object.values(dimensions).some(d=>!d.dimensionId||!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(d.quantity)||Number(d.quantity)<=0)){setError('Informe dimensões e quantidades válidas antes de recalcular.');return}
  try{const projected=await onProject(corrections,dimensions);setSimulation(projected);setDimensionDraft(dimensions);onSave(projected,{catalogDigest:projected.context.catalogDigest,corrections,correctionReason:review.correctionReason,dimensions});setResidual(false)}
  catch(cause){failed(cause)}
 }
 async function decide(state:Decision['state']){
  const approved=state==='approved'
  if(approved&&(dimensionDirty||componentDirty||!dimensionsValid||result.needsResidualAcceptance&&!residual)||!approved&&!reason.trim())return
  try{
   const dimensions=Object.fromEntries(Object.entries(dimensionDraft).filter(([,d])=>d.dimensionId&&d.quantity.trim()).map(([id,d])=>[id,{...d,quantity:d.quantity.trim().replace(',','.')}]))
   let current=approved?await onProject(corrections,dimensions):view
   if(approved&&current.needsResidualAcceptance&&!residual){
    onSave(current,review)
    setSimulation(null)
    return
   }
   if(approved&&remember&&learnable.length){
    const eligible=current.dictionary?.learnableOperationIds??[]
    if(learnable.some(id=>!eligible.includes(id)))throw Error('As equivalências disponíveis mudaram. Confira novamente antes de memorizar.')
    current=await onProject(corrections,dimensions,learnable)
   }
   onSave(current,{...review,dimensions,decision:{state,reason:approved?'':reason.trim(),residualAccepted:approved&&residual,at:new Date().toISOString()}})
   onAdvance()
  }catch(cause){failed(cause)}
 }
 async function create(){
  if(!canCreate||busy||stale||!window.confirm('Criar um cenário FUNIX com a composição e o valor de mão de obra revisados? Nenhum orçamento será emitido.'))return
  const dimensions=normalizedDimensions(doc.review?.dimensions??{})
  try{setError('');const created=await onCreate(corrections,dimensions);setSimulation(created)}catch(cause){failed(cause)}
 }
 if(receipt)return <div className="cv-actions"><p role="status"><strong>{receipt.available?'Cenário criado: '+receipt.scenarioName:'Cenário original removido'}</strong></p>{receipt.negotiation&&<p>Mão de obra negociada: {display(receipt.negotiation.final)}</p>}{receipt.available&&view.attendance&&<a href={'/atendimentos/'+encodeURIComponent(view.attendance.id)+'?comercial=1&aba=resumo&cenario='+encodeURIComponent(receipt.scenarioId)}>Abrir Atendimento</a>}<button type="button" onClick={onAdvance}>Avançar</button></div>
 return <>
  {view.pdfSource&&<SourceDocument source={view.pdfSource}/>}
  {view.negotiation.state==='estimated'?<div className="cv-overview cv-summary">
   <div><small>Cilia · mão de obra</small><strong>{display(view.negotiation.target)}</strong></div>
   <div><small>FUNIX · tabela</small><strong>{display(view.negotiation.original)}</strong></div>
   <div><small>Cilia / FUNIX</small><strong>{view.negotiation.percent===null?'—':Number(view.negotiation.percent).toLocaleString('pt-BR',{maximumFractionDigits:2})+'%'}</strong></div>
   <div><small>{view.negotiation.mode==='discount'?'Desconto':view.negotiation.mode==='increase'?'Aumento':'Ajuste'}</small><strong>{display(view.negotiation.adjustment)}</strong></div>
   <div className="cv-final"><small>FUNIX · final ajustado</small><strong>{display(view.negotiation.final)}</strong></div>
   {view.negotiation.residual!==null&&Number(view.negotiation.residual)!==0&&<small className="cv-finance-warning">Diferença restante: {display(view.negotiation.residual)}</small>}
   {view.negotiation.message&&<small className="cv-finance-warning">{view.negotiation.message}</small>}
  </div>:<div className="cv-overview cv-summary"><div><small>Subtotal FUNIX · itens precificados</small><strong>{display(view.native.amount)}</strong></div>
   {view.native.partial&&<small className="cv-finance-warning">Composição parcial. Confira os vínculos pendentes.</small>}
  </div>}
  <details className="cv-financial">
   <summary>Detalhes do PDF e pendências {view.issues.length+view.unresolved.length+view.duplicateCount||''}</summary>
   <p>A negociação ajusta somente a mão de obra. Componentes usam custo unitário informado e MR do Atendimento; fornecimento de terceiros não é faturado pela FUNIX.</p>
   {view.dictionary?.enabled&&<p>Equivalências reaproveitadas: {view.dictionary.reused} · Volante: {view.dictionary.steering==='left'?'esquerda':view.dictionary.steering==='right'?'direita':'não informado'}</p>}
   <p>{view.tableName?'Tabela: '+view.tableName:'Tabela indisponível'}</p>
   {view.financial&&<dl>{Object.entries(view.financial.values).map(([key,value])=><div key={key}><dt>{financeLabels[key as keyof typeof financeLabels]}</dt><dd>{display(value)}</dd></div>)}</dl>}
   {view.financial?.adjustmentKind&&<p>{adjustmentLabels[view.financial.adjustmentKind]}</p>}
   {[...view.issues,...(view.pricingAssumptions??[]),...view.pricingErrors].map((item,index)=><p key={index}>{item}</p>)}
   {view.duplicateCount>0&&<p>Operações repetidas excluídas: {view.duplicateCount}</p>}
   {view.unresolved.map((block,index)=><pre key={index}>{block.rawLines.join('\n')}</pre>)}
  </details>
  <div className="cv-tree">
   {view.pieces.map(piece=><details key={piece.key} className="cv-piece" open>
    <summary><span><strong>{piece.name}</strong>{piece.residual&&<small className="cv-residual">Vínculo residual</small>}</span><Investments source={piece.source} native={piece.native}/></summary>
    {piece.services.map(service=><Service key={service.key} service={service} result={result} pieceId={piece.residual?'':piece.pieceId??''}
     editing={editing} busy={busy} draft={draft} update={updateDraft} dimension={dimensionDraft[service.key]??service.selection}
     onDimension={(value,commit)=>{const next={...dimensionDraft,[service.key]:value};setDimensionDraft(next);if(commit&&value.dimensionId&&/^\d+(?:[.,]\d+)?$/.test(value.quantity)&&Number(value.quantity.replace(',','.'))>0)void simulate(next)}} onCommit={()=>{if(!busy&&dimensionDraft[service.key]&&dimensionDirty)void simulate()}}/>)}
   </details>)}
  </div>
  {!!view.components?.length&&<ComponentCosts key={doc.id+':'+(view.attendance?.id??'general')+':'+JSON.stringify(corrections.components??{})} rows={view.components} catalog={view.catalog.pieces} busy={busy||stale} onDirty={setComponentDirty} onSave={saveComponents} onPiece={(rowId,id)=>updateDraft('pieces',rowId,id)}/>}
  {view.componentSubtotal!=null&&view.components?.some(c=>c.selection)&&<div className="cv-overview"><div><small>Revenda de componentes</small><strong>{display(view.componentSubtotal)}</strong></div>{view.negotiation.state==='estimated'&&<div><small>Total cenário FUNIX</small><strong>{display(view.scenarioTotal??null)}</strong></div>}</div>}
  {!result.pieces.length&&!view.components?.length&&<p>Nenhum vínculo identificado neste PDF.</p>}
  {error&&<p className="form-error" role="alert">{error}</p>}
  {stale&&<button type="button" className="fh-filter" disabled={busy} onClick={onRefresh}>Reler PDF</button>}
  <>
   <div className="cv-actions">
     <button type="button" disabled={busy||stale||!dimensionsValid||!dimensionDirty} onClick={()=>void simulate()}>Recalcular</button>
   </div>
   <div className="cv-actions">
    {review.correctionReason&&<p>Correção registrada · {review.correctionReason}</p>}
    {view.dictionary?.saved!==undefined&&<p role="status">{view.dictionary.saved} equivalência(s) memorizada(s).</p>}
    {(dimensionDirty||componentDirty)&&<small role="status">Recalcule as alterações antes de aprovar ou criar o cenário.</small>}
    {view.attendance&&view.scenario?.enabled&&<><div className="cilia-batch-actions"><button type="button" className="primary-btn" disabled={busy||stale||!canCreate} onClick={()=>void create()}>Criar orçamento FUNIX</button></div>{view.scenario.blockers.length>0&&<small>{view.scenario.blockers.join(' ')}</small>}<small>Cria um cenário editável. Não emite orçamento.</small></>}
    {decision?<p role="status"><strong>{statusLabel(doc)}</strong>{decision.residualAccepted&&' · residual aceito'}{decision.reason&&' · '+decision.reason}</p>:<>
     {result.needsResidualAcceptance&&<label className="cilia-checkbox"><input type="checkbox" checked={residual} disabled={busy} onChange={e=>setResidual(e.target.checked)}/>Aceito explicitamente os vínculos residuais e itens não atribuídos.</label>}
     {learnable.length>0&&<label className="cilia-checkbox"><input type="checkbox" checked={remember} disabled={busy||stale} onChange={e=>setRemember(e.target.checked)}/>Reutilizar {learnable.length} equivalência(s) corrigida(s) nos próximos orçamentos (somente peça e serviço).</label>}
     <div className="cilia-batch-actions">
      <button type="button" className="primary-btn" disabled={busy||stale||componentDirty||dimensionDirty||!dimensionsValid||!result.pieces.length||result.needsResidualAcceptance&&!residual} onClick={()=>void decide('approved')}>Aprovar DE/PARA e avançar</button>
     </div>
     <label>Motivo da rejeição<input maxLength={300} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
     <div className="cilia-batch-actions">
      <button type="button" disabled={busy||!reason.trim()} onClick={()=>void decide('rejected')}>Rejeitar e avançar</button>
     </div>
    </>}
   </div>
  </>
 </>
}
function ComponentCosts({rows,catalog,busy,onDirty,onSave,onPiece}:{rows:CiliaValidationComponent[];catalog:{id:string;name:string}[];busy:boolean;onDirty:(dirty:boolean)=>void;onSave:(costs:Record<string,CiliaComponentCost>)=>Promise<void>;onPiece:(rowId:string,id:string)=>void}){
 const [draft,setDraft]=useState<Record<string,CiliaComponentCost>>(()=>Object.fromEntries(rows.filter(r=>r.supplyKind==='workshop').map(r=>[r.rowId,r.selection??{quantity:r.sourceQuantity,manualCost:''}])))
 const workshop=rows.filter(r=>r.supplyKind==='workshop')
 const [dirty,setDirty]=useState(false)
 const update=(id:string,field:keyof CiliaComponentCost,value:string)=>{
  setDraft(current=>({...current,[id]:{...current[id]!,[field]:value}}));setDirty(true);onDirty(true)
 }
 const normalized=Object.fromEntries(Object.entries(draft).filter(([,d])=>d.manualCost.trim()).map(([id,d])=>[id,{quantity:d.quantity.trim().replace(',','.'),manualCost:d.manualCost.trim().replace(',','.')}]))
 const valid=Object.entries(normalized).every(([id,d])=>workshop.some(r=>r.rowId===id&&r.pieceId)&&[d.quantity,d.manualCost].every(v=>/^\d{1,9}(?:\.\d{1,6})?$/.test(v)&&Number(v)>0))
 return <section className="cilia-panel" aria-label="Componentes Cilia">
  <h3>Peças e fornecimento</h3>
  {rows.map(r=><div key={r.rowId} className="cv-origin">
   <strong>{r.name}</strong> · {r.supplyKind==='partner'?'Terceiros — sem cobrança FUNIX':r.supplyKind==='workshop'?'Oficina':'Fornecimento a revisar'}
   <small> Cilia: {display(r.sourceNet)}</small>
   {r.supplyKind==='workshop'&&<>
    {!r.pieceId&&<label>Peça FUNIX<select value="" disabled={busy||dirty} onChange={e=>onPiece(r.rowId,e.target.value)}><option value="">Selecionar peça</option>{catalog.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
    <div className="cv-dimensions"><label>Quantidade<input inputMode="decimal" value={draft[r.rowId]?.quantity??''} disabled={busy} onChange={e=>update(r.rowId,'quantity',e.target.value)}/></label>
     <label>Custo unitário de aquisição (R$)<input inputMode="decimal" value={draft[r.rowId]?.manualCost??''} disabled={busy} onChange={e=>update(r.rowId,'manualCost',e.target.value)}/></label>
     <span>Revenda total FUNIX: {display(r.nativeTotal)}</span></div>
   </>}
  </div>)}
  {!!workshop.length&&<button type="button" disabled={busy||!dirty||!valid} onClick={()=>void onSave(normalized)}>Recalcular peças</button>}
  {dirty&&<small>Recalcule para confirmar os valores antes de criar o cenário.</small>}
 </section>
}
const colorClass=(id:string|null)=>id===CILIA_HOURLY_NATIVE_SERVICES.assembly?'vb-sector-assembly':
 id===CILIA_HOURLY_NATIVE_SERVICES.repair?'vb-sector-bodywork':id===CILIA_HOURLY_NATIVE_SERVICES.paint?'vb-sector-paint':''
function Service({service,result,pieceId,editing,busy,draft,update,dimension,onDimension,onCommit}:{
 service:CiliaValidationService;result:CiliaValidation;pieceId:string;editing:boolean;busy:boolean
 draft:CiliaValidationCorrections;update:(kind:'pieces'|'services',id:string,value:string)=>void
 dimension?:{dimensionId:string;quantity:string};onDimension:(value:{dimensionId:string;quantity:string},commit?:boolean)=>void;onCommit:()=>void
}){
 const dimensions=result.catalog.services.find(s=>s.id===service.serviceId)?.dimensions??[]
 return <details open className={`cv-service ${colorClass(service.serviceId)}`}>
  <summary><strong>{service.name}</strong><Investments source={service.source} native={service.native}/></summary>
  {service.dimensionable&&<div className="cv-dimensions">
   <label>Dimensão · {service.name}<select disabled={busy} value={dimension?.dimensionId??''} onChange={e=>onDimension({dimensionId:e.target.value,quantity:dimension?.quantity??'1'},true)}>
    <option value="">Selecionar dimensão</option>{dimensions.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
   </select></label>
   <label>Quantidade nativa<input disabled={busy} inputMode="decimal" value={dimension?.quantity??''} onChange={e=>onDimension({dimensionId:dimension?.dimensionId??'',quantity:e.target.value})} onBlur={()=>{if(dimension?.dimensionId&&dimension.quantity.trim()&&Number(dimension.quantity.replace(',','.'))>0)onCommit()}}/></label>
   
  </div>}
  {service.rows.map(row=><details className="cv-origin" open={editing||undefined} key={row.note.rowId}>
   <summary>{editing?row.note.description:"Origem / alterar vínculo"}</summary>
   <details><summary>Dados técnicos de origem</summary><Origin row={row}/>{row.operations.map(op=><div className="cv-operation" key={op.id}><Operation op={op}/></div>)}</details>
   {<label>Peça FUNIX · {row.note.description}<select disabled={busy} value={draft.pieces[row.note.rowId]??pieceId} onChange={e=>update('pieces',row.note.rowId,e.target.value)}>
    <option value="">Vínculo residual</option>{result.catalog.pieces.map(p=><option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}
   </select></label>}
   {row.operations.map(op=><div key={op.id} className="cv-operation">
    {<label>Serviço FUNIX · {ciliaOperationLabels[op.kind]}<select disabled={busy} value={draft.services[op.id]??service.serviceId??''} onChange={e=>update('services',op.id,e.target.value)}>
     <option value="">Não atribuído</option>{result.catalog.services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
    </select></label>}
   </div>)}
  </details>)}
 </details>
}
function Origin({row}:{row:CiliaValidationRow}){
 const {note}=row
 return <div className="cv-note">
  <strong>Nota de origem do diagnóstico</strong>
  <span>{[note.description,note.code,row.scope,row.area,row.supply,'Qtd. Cilia '+row.quantity].filter(Boolean).join(' · ')}</span>
  {row.prices&&<span>Peça Cilia · bruto {display(row.prices.gross)} · líquido {display(row.prices.net)}{row.prices.discount.raw&&' · desconto '+row.prices.discount.raw}</span>}
  <small>{note.page!==null&&`Página ${note.page} · linha ${note.line} · `}{note.rowId}</small>
  <small>SHA-256 {note.evidenceSha256}</small>
 </div>
}
function Operation({op}:{op:CiliaValidationOperation}){
 return <><strong>{ciliaOperationLabels[op.kind]}</strong><span>{display(op.amount)}{op.method&&` · ${op.method==='hourly'?'horas × tarifa':'valor explícito'} · ${op.basis==='explicit-net'?'líquido':'bruto de mão de obra'}`}</span>
  <small>{op.hours===null?'Horas indisponíveis':op.hours+' h'} · {op.rate===null?'Tarifa indisponível':display(op.rate)+'/h'} · {op.id}</small></>
}
