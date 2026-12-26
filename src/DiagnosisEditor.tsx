import {GuidedAssessment} from './GuidedAssessment'
import {assessmentForSave, acknowledgedServices, serviceWrite} from './free-assessment'
import{createPortal}from'react-dom'
import type{RecommendationApplication,RecommendationApplicationRequest,DiagnosisRecommendation,DiagnosisIntensity}from'../shared/commercial'
import{serviceDisplayName,servicePolicy,newServiceSelectionIssue,TECHNICAL_ACTIVITY,compareRecommendations}from'../shared/commercial-curation'
import {useEffect,useEffectEvent,useLayoutEffect,useRef,useState} from 'react'
import type {DiagnosisItem,CatalogItem,CommercialWorkspace,CommercialSave,Scenario} from '../shared/commercial'
import {catalogItemUsable} from '../shared/commercial'
import {componentMR,componentResult} from './component-presentation'
import{ComponentSearchLinks}from'./ComponentSearchLinks'
import{PieceSearchPicker}from'./PieceSearchPicker'
import{piecePendingFields}from'./diagnosis-pendencies'
import type {PricingConfiguration,ComponentItem} from '../shared/pricing'
import {api} from './api'
import {diagnosisPending,servicePending,pieceSignature,pieceDataSignature,partSignature,partDataSignature,draftIncomplete,serviceIncomplete,componentIncomplete,validQuantity,validManualPrice,calculationLabel} from './calculation-state'
import type {CalculationState} from './calculation-state'
import {money} from './money'
import {ApprovedIcon as I} from './ApprovedIcon'
import './approved.css'
import './diagnosis-editor.css'
type Part=ComponentItem&{local?:boolean;enabled:boolean}
const decimal=(s:string)=>s.trim().replace(',','.')
const positive=validQuantity
const display=(s:string)=>{const [whole,fraction='']=s.replace(',','.').split('.');return whole+','+fraction.padEnd(2,'0')}
function SelectControl({label,value,items,onChange,top=false,id,invalid=false}:{label:string;value:string;items:(CatalogItem&{selectionDisabled?:boolean})[];onChange:(v:string)=>void;top?:boolean;id?:string;invalid?:boolean}){return <label className={top?'top-select':'select-box'}><span className="sr-only">{label}</span><select id={id} aria-invalid={invalid||undefined} aria-label={label} value={value} onChange={e=>onChange(e.target.value)}><option value="">Selecionar…</option>{items.map(c=><option key={c.id} value={c.id} disabled={c.selectionDisabled}>{c.name}</option>)}</select><span className="chev"><I name="chevron"/></span></label>}
function ToggleControl({label,on,onChange,top=false}:{label:string;on:boolean;onChange:()=>void;top?:boolean}){return <button type="button" className={top?'piece-toggle':'toggle'} aria-label={label} aria-pressed={on} onClick={onChange}><I name={on?'toggle':'off'}/></button>}
export function DiagnosisEditor({initialNoteOpen=false,initial,workspace,catalog,headerSlot,noteSlot,onDirty,onBusy,onSync,onAuthRequired,onCalculationState,parameterState,pricingConfiguration}:{initialNoteOpen?:boolean;initial:DiagnosisItem;workspace:CommercialWorkspace;catalog:CatalogItem[];headerSlot:HTMLElement|null;noteSlot:HTMLElement|null;onDirty:(v:boolean)=>void;onBusy:(v:boolean)=>void;onSync:()=>Promise<CommercialWorkspace|void>;onAuthRequired:()=>void;onCalculationState:(state:CalculationState)=>void;parameterState:CalculationState;pricingConfiguration:PricingConfiguration|null}){
 const pendingApplication=useRef<RecommendationApplicationRequest|null>(null)
 const [applying,setApplying]=useState(false),[applicationUncertain,setApplicationUncertain]=useState(false),[applicationNote,setApplicationNote]=useState('')
 const [suggestionsOpen,setSuggestionsOpen]=useState(false),[suggested,setSuggested]=useState<{key:string;items:DiagnosisRecommendation[];error:string}>({key:'',items:[],error:''}),[chosen,setChosen]=useState<string[]>([])
 const suggestionSequence=useRef(0),lastSuggestionQuery=useRef('')
 const base='/api/atendimentos/' +initial.atendimentoId,scenario=workspace.selectedId
 const [piece,setPiece]=useState(()=>structuredClone(initial)),[parts,setParts]=useState<Part[]>(()=>workspace.components.filter(p=>p.pieceId===initial.id).map(p=>({...p,manualPrice:p.manualPrice===null?null:display(p.manualPrice),enabled:Boolean(workspace.scenarios.find(s=>s.id===scenario)?.componentFlags[p.id])})))
 const [serviceKeys,setServiceKeys]=useState<Record<string,string>>({})

 const [note,setNote]=useState(initialNoteOpen),[generation,tick]=useState(0),[error,setError]=useState(''),[status,setStatus]=useState('Salvo')
 const live=useRef({piece,parts,generation});useLayoutEffect(()=>{live.current={piece,parts,generation}},[piece,parts,generation])
 const confirmed=useRef({piece:structuredClone(initial),parts:new Map(parts.map(p=>[p.id,structuredClone(p)]))}),scenarioRevision=useRef(workspace.scenarios.find(s=>s.id===scenario)!.revision),needsReconcile=useRef(false),running=useRef(false),mounted=useRef(true)
 const uncertainPiece=useRef<DiagnosisItem|null>(null),uncertainParts=useRef(new Map<string,Part>())
 const dirty=useRef(false),delay=useRef(450)
 useLayoutEffect(()=>{
  if(running.current||dirty.current||needsReconcile.current)return
  const current=workspace.items.find(p=>p.id===initial.id),s=workspace.scenarios.find(s=>s.id===scenario)
  const savedParts=workspace.components.filter(p=>p.pieceId===initial.id).map(p=>({...p,enabled:Boolean(s?.componentFlags[p.id])}))
  if(current&&s&&pieceSignature(current)===pieceSignature(confirmed.current.piece)&&savedParts.length===confirmed.current.parts.size&&savedParts.every(p=>{const known=confirmed.current.parts.get(p.id);return known&&partSignature(p)===partSignature(known)}))scenarioRevision.current=s.revision
  else needsReconcile.current=true
 },[workspace,initial.id,scenario])
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;onDirty(false)}},[onDirty])
 const change=(action:()=>void)=>{action();dirty.current=true;onDirty(true);setStatus('Rascunho');tick(g=>g+1)}
 const focusNew=(selector:string)=>requestAnimationFrame(()=>[...document.querySelectorAll<HTMLElement>(selector)].at(-1)?.focus())
 const patch=(value:Partial<DiagnosisItem>)=>change(()=>setPiece(p=>({...p,...value})))
 // Only acknowledgements update the baseline. In-flight typing keeps its own values.
 function changeDiagnosis(value:Partial<Pick<DiagnosisItem,'diagnosisId'|'intensity'>>){if(('diagnosisId'in value?value.diagnosisId===piece.diagnosisId:value.intensity===(piece.intensity??null)))return;setApplicationNote('');patch(value)}
 function applicationRequest(ruleIds:string[]):RecommendationApplicationRequest{
  const p=confirmed.current.piece
  if(!p.diagnosisId||!p.intensity)throw new Error('Selecione diagnóstico e intensidade antes de aplicar serviços.')
  return{revision:p.revision,scenarioId:scenario,scenarioRevision:scenarioRevision.current,diagnosisId:p.diagnosisId,intensity:p.intensity,mode:'assisted',ruleIds,idempotencyKey:crypto.randomUUID()}
 }
 async function performApplication(request:RecommendationApplicationRequest){
  pendingApplication.current=request;setApplying(true)
  try{
   const reply=await api<RecommendationApplication>(base+'/diagnosticos/'+initial.id+'/recomendacoes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)})
   if(reply.idempotencyKey!==request.idempotencyKey||!reply.item||reply.item.id!==initial.id||!Number.isSafeInteger(reply.scenarioRevision)||!Array.isArray(reply.created)||reply.created.some(c=>!c||typeof c.lineId!=='string'||!c.lineId||typeof c.ruleId!=='string'||!c.ruleId)||!Array.isArray(reply.skipped))throw new Error('Confirmação das sugestões inválida; confira a versão salva.')
   const fresh=await onSync(),current=fresh?.items.find(p=>p.id===initial.id),scene=fresh?.scenarios.find(s=>s.id===scenario)
   if(!current||!scene||current.revision!==reply.item.revision||scene.revision!==reply.scenarioRevision||pieceSignature(current)!==pieceSignature(reply.item)||reply.created.some(c=>current.services.find(l=>l.id===c.lineId)?.recommendationRuleId!==c.ruleId))throw new Error('A composição mudou após aplicar sugestões. Campos preservados; confira a versão salva antes de retomar.')
   confirmed.current.piece=structuredClone(current);scenarioRevision.current=scene.revision;setPiece(structuredClone(current));uncertainPiece.current=null;needsReconcile.current=false;pendingApplication.current=null;setApplicationUncertain(false);setChosen([]);setApplicationNote(reply.skipped.some(r=>r.reason==='CHOOSE_DIMENSION')?'Escolha uma dimensão em Ver serviços sugeridos.':reply.skipped.some(r=>r.reason==='NOT_AVAILABLE')?'Algumas sugestões não estão mais disponíveis. Consulte novamente.':'')
  }catch(cause){setApplicationUncertain(true);throw cause}
  finally{setApplying(false)}
 }
 async function explicitApplication(){
  if(running.current||dirty.current||error||status!=='Salvo'||applicationUncertain)return
  running.current=true;onBusy(true);onDirty(true);setStatus('Salvando…')
  try{await performApplication(applicationRequest(chosen));dirty.current=false;onDirty(false);setStatus('Salvo')}
  catch(cause){needsReconcile.current=true;dirty.current=true;onDirty(true);if((cause as {status?:number}).status===401)onAuthRequired();setError((cause as Error).message);setStatus('Erro — campos preservados')}
  finally{running.current=false;onBusy(false)}
 }
 async function querySuggestions(){
  const p=live.current.piece,key=JSON.stringify([p.diagnosisId,p.intensity??null]);if(!p.diagnosisId||!p.intensity)return
  const sequence=++suggestionSequence.current;lastSuggestionQuery.current=key
  try{
   const response=await api<{items:DiagnosisRecommendation[]}>('/api/recomendacoes?diagnosisId='+encodeURIComponent(p.diagnosisId)+'&intensity='+p.intensity)
   if(!mounted.current||sequence!==suggestionSequence.current||JSON.stringify([live.current.piece.diagnosisId,live.current.piece.intensity??null])!==key)return
   if(!Array.isArray(response.items))throw new Error('Consulta de sugestões inválida.')
   const items=[...response.items].sort(compareRecommendations);setSuggested({key,items,error:''});const seen=new Set<string>(),defaults:string[]=[]
   for(const r of items)if(!newServiceSelectionIssue(r.serviceId)&&!live.current.piece.services.some(s=>s.serviceId===r.serviceId)&&r.selectedByDefault&&items.filter(v=>v.serviceId===r.serviceId).length===1&&!seen.has(r.serviceId)){seen.add(r.serviceId);defaults.push(r.id)}
   setChosen(defaults)
  }catch(cause){if((cause as {status?:number}).status===401)onAuthRequired();if(mounted.current&&sequence===suggestionSequence.current)setSuggested({key,items:[],error:(cause as Error).message})}
 }
 function acceptPiece(saved:DiagnosisItem,sent:DiagnosisItem,ids:Map<string,string>|null){
  if(!ids)throw new Error('Confirmação de serviços divergente. Confira a versão salva.')
  setLineNotes(current=>current.map(id=>ids.get(id)??id))
  setServiceKeys(current=>{const next={...current};for(const [local,id]of ids)if(id)next[id]=current[local]??local;return next})
  setPiece(current=>({...current,revision:saved.revision,updatedAt:saved.updatedAt,services:current.services.map(l=>({...l,id:ids.get(l.id)??l.id}))}))
  sent.revision=saved.revision;sent.updatedAt=saved.updatedAt;sent.services=sent.services.map(l=>({...l,id:ids.get(l.id)??l.id}))
  confirmed.current.piece=structuredClone(saved)
 }
 function acceptPart(saved:ComponentItem,sent:Part,enabled:boolean){
  sent.revision=saved.revision;sent.local=undefined
  confirmed.current.parts.set(saved.id,{...saved,enabled})
  setParts(current=>current.map(p=>p.id===saved.id?{...p,revision:saved.revision,local:undefined}:p))
 }
 function savedItem<T>(reply:CommercialSave<T>){
  if(!reply?.item||!Number.isSafeInteger(reply.scenarioRevision)||reply.scenarioRevision<1)throw new Error('Confirmação de gravação inválida. Campos preservados; confira a versão salva antes de retomar.')
  scenarioRevision.current=reply.scenarioRevision;return reply.item
 }
 async function flags(value:Partial<Pick<Scenario,'pieceFlags'|'serviceFlags'|'componentFlags'>>){
  const saved=await api<Scenario>(base+'/cenarios/'+scenario,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:scenarioRevision.current,...value})})
  if(saved.id!==scenario||!Number.isSafeInteger(saved.revision)||saved.revision<1)throw new Error('Confirmação de inclusões inválida. Campos preservados; confira a versão salva.')
  scenarioRevision.current=saved.revision
 }
 async function save(){
  if(running.current)return
  const sent=structuredClone(live.current)
  const incomplete=sent.piece.services.some(l=>!l.serviceId||!positive(l.quantity))||sent.parts.some(componentIncomplete)
  let persistable:DiagnosisItem
  try{persistable=assessmentForSave(sent.piece,confirmed.current.piece)}
  catch(cause){setError((cause as Error).message);setStatus('Erro — campos preservados');dirty.current=true;onDirty(true);return}
  const writeNeeded=needsReconcile.current||pieceSignature(persistable)!==pieceSignature(confirmed.current.piece)||sent.parts.some(p=>!componentIncomplete(p)&&(!confirmed.current.parts.has(p.id)||partSignature(p)!==partSignature(confirmed.current.parts.get(p.id)!)))
  if(!writeNeeded){dirty.current=incomplete;onDirty(incomplete);setStatus(incomplete?'Rascunho incompleto':'Salvo');return}
  running.current=true;onBusy(true);setStatus('Salvando…')
  try{
   if(pendingApplication.current){
    const current=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(scenario))
    if(!current.items.some(p=>p.id===initial.id)||!current.scenarios.some(s=>s.id===scenario))throw new Error('Peça ou cenário removido; confira os dados salvos.')
    await performApplication(pendingApplication.current);dirty.current=false;onDirty(false);setStatus('Salvo');return
   }
   // After an uncertain response/conflict, inspect once before any retry. Never blind replay.
   if(needsReconcile.current){
    const w=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(scenario)),s=w.scenarios.find(s=>s.id===scenario)
    if(w.selectedId!==scenario||!s)throw new Error('Cenário excluído. Campos locais preservados; reabra explicitamente após revisar.')
    const current=w.items.find(p=>p.id===initial.id)
    if(!current)throw new Error('A peça foi removida. Seus campos locais foram preservados.')
    const baseline=confirmed.current.piece
    const ids=acknowledgedServices(baseline,current)??(uncertainPiece.current&&acknowledgedServices(uncertainPiece.current,current))
    if(!ids)throw new Error('Os dados ou inclusões salvos mudaram. Campos locais preservados; confira a versão salva antes de retomar.')
    acceptPiece(current,sent.piece,ids);uncertainPiece.current=null
    for(const p of sent.parts){
     const actual=w.components.find(c=>c.id===p.id),known=confirmed.current.parts.get(p.id)
     if(!actual){if(known)throw new Error('Componente removido na versão salva. Campos locais preservados.');continue}
     const stored={...actual,enabled:Boolean(s.componentFlags[p.id])}
     if((!known||partSignature(stored)!==partSignature(known))&&partSignature(stored)!==partSignature(p)&&(!uncertainParts.current.has(p.id)||partSignature(stored)!==partSignature(uncertainParts.current.get(p.id)!)))throw new Error('Componente ou inclusão alterados na versão salva. Campos locais preservados; confira antes de retomar.')
     acceptPart(actual,p,stored.enabled);uncertainParts.current.delete(p.id)
    }
    scenarioRevision.current=s.revision;needsReconcile.current=false
   }
   const desired=assessmentForSave(sent.piece,confirmed.current.piece),services=desired.services
   if(pieceSignature(desired)!==pieceSignature(confirmed.current.piece)){
    uncertainPiece.current=structuredClone(desired)
    if(pieceDataSignature(desired)!==pieceDataSignature(confirmed.current.piece)){
     const reply=await api<CommercialSave<DiagnosisItem>>(base+'/diagnosticos/'+initial.id,{method:'PATCH',headers:{'Content-Type':'application/json','X-Funix-Include-Revision':'1'},body:JSON.stringify({revision:sent.piece.revision,scenarioId:scenario,scenarioRevision:scenarioRevision.current,diagnosisId:sent.piece.diagnosisId,intensity:sent.piece.intensity??null,notes:sent.piece.notes,enabled:sent.piece.enabled,services:services.map(serviceWrite)})})
     const saved=savedItem(reply)
     acceptPiece(saved,sent.piece,acknowledgedServices(desired,saved))
    }else{
     const known=confirmed.current.piece,serviceFlags=Object.fromEntries(services.filter(l=>known.services.find(k=>k.id===l.id)?.enabled!==l.enabled).map(l=>[l.id,l.enabled]))
     await flags({...(desired.enabled!==known.enabled?{pieceFlags:{[initial.id]:desired.enabled}}:{}),...(Object.keys(serviceFlags).length?{serviceFlags}:{})})
     confirmed.current.piece=structuredClone(desired)
    }
   }
   uncertainPiece.current=null
   for(const p of sent.parts){
    if(componentIncomplete(p))continue
    let known=confirmed.current.parts.get(p.id)
    if(known&&partSignature(p)===partSignature(known))continue
    if(p.local||!known||partDataSignature(p)!==partDataSignature(known)){
     uncertainParts.current.set(p.id,structuredClone({...p,enabled:known?.enabled??true}))
     const reply=await api<CommercialSave<ComponentItem>>(base+'/componentes'+(p.local?'':'/'+p.id),{method:p.local?'POST':'PATCH',headers:{'Content-Type':'application/json','X-Funix-Include-Revision':'1'},body:JSON.stringify({...(p.local?{clientId:p.id}:{}),revision:p.revision,pieceId:initial.id,name:p.name,quantity:decimal(p.quantity),manualPrice:p.manualPrice===null?null:decimal(p.manualPrice),notes:p.notes,scenarioId:scenario,scenarioRevision:scenarioRevision.current})})
     acceptPart(savedItem(reply),p,known?.enabled??true);known=confirmed.current.parts.get(p.id);uncertainParts.current.delete(p.id)
    }
    if(known!.enabled!==p.enabled){uncertainParts.current.set(p.id,{...known!,enabled:p.enabled});await flags({componentFlags:{[p.id]:p.enabled}});confirmed.current.parts.set(p.id,{...known!,enabled:p.enabled});uncertainParts.current.delete(p.id)}
   }
   // Persist the inspection independently. Only an explicit selection adds services.
   await onSync()
   if(live.current.generation===sent.generation){dirty.current=incomplete;onDirty(incomplete);setStatus(incomplete?'Rascunho incompleto':'Salvo')}
  }catch(cause){needsReconcile.current=true;if((cause as {status?:number}).status===401)onAuthRequired();setError((cause as Error).message);setStatus('Erro — campos preservados');dirty.current=true;onDirty(true)}
  finally{running.current=false;onBusy(false);if(mounted.current&&live.current.generation!==sent.generation)tick(g=>g+1)}
 }
 const saveLatest=useEffectEvent(()=>{void save()})
 useEffect(()=>{
  if(!generation||error)return
  const timer=setTimeout(()=>{saveLatest()},delay.current);return()=>clearTimeout(timer)
 },[generation,error])
 async function removePart(p:Part){
  if(running.current)return
  if(!p.local&&!window.confirm('Excluir este componente de TODOS os cenários? Orçamentos emitidos serão preservados.'))return
  if(p.local){change(()=>setParts(v=>v.filter(c=>c.id!==p.id)));return}
  if(running.current)return;running.current=true;onBusy(true)
  try{await api(base+'/componentes/'+p.id,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:p.revision})});setParts(v=>v.filter(c=>c.id!==p.id));confirmed.current.parts.delete(p.id);needsReconcile.current=true;await onSync()}
  catch(cause){needsReconcile.current=true;dirty.current=true;onDirty(true);setStatus('Erro — campos preservados');setError((cause as Error).message)}finally{running.current=false;onBusy(false);tick(g=>g+1)}
 }
 async function replaceCurrentPiece(targetId:string){
  if(!targetId||targetId===piece.pieceId||running.current||dirty.current||needsReconcile.current||status!=='Salvo'||error||applying||applicationUncertain)return
  const destination=catalog.find(c=>c.id===targetId)
  if(!destination||destination.kind!=='peca'||!catalogItemUsable(destination))return
  running.current=true;onBusy(true);setStatus('Salvando…')
  const currentId=initial.id,expectedRevision=confirmed.current.piece.revision
  const beforeParts=[...confirmed.current.parts.keys()],beforeServices=confirmed.current.piece.services.map(s=>s.id)
  try{
   // Read fresh revisions before committing; no retry after an uncertain response.
   const baseline=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(scenario))
   const stored=baseline.items.find(p=>p.id===currentId),selected=baseline.scenarios.find(s=>s.id===scenario)
   if(!stored||!selected||stored.revision!==expectedRevision||pieceSignature(stored)!==pieceSignature(confirmed.current.piece)||baseline.components.filter(c=>c.pieceId===currentId).some(c=>!confirmed.current.parts.has(c.id))||beforeParts.some(id=>!baseline.components.some(c=>c.id===id&&c.pieceId===currentId)))throw new Error('A composição mudou. Reabra a peça e confira os dados antes da troca.')
   if(baseline.items.some(item=>item.id!==currentId&&item.pieceId===targetId))throw new Error('A peça de destino já está neste Atendimento. Não haverá mesclagem automática.')
   const reply=await api<DiagnosisItem>(base+'/diagnosticos/'+currentId+'/trocar-peca',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pieceId:targetId,revision:expectedRevision,compositionRevision:baseline.revision,scenarios:baseline.scenarios.map(s=>({id:s.id,revision:s.revision}))})})
   if(reply.id!==currentId||reply.pieceId!==targetId||reply.revision!==expectedRevision+1)throw new Error('Confirmação de troca inválida. Confira a versão salva antes de continuar.')
   const fresh=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(scenario))
   const saved=fresh.items.find(p=>p.id===currentId),scene=fresh.scenarios.find(s=>s.id===scenario)
   if(!saved||!scene||saved.pieceId!==targetId||saved.revision!==reply.revision||beforeServices.some(id=>!saved.services.some(line=>line.id===id))||beforeParts.some(id=>!fresh.components.some(c=>c.id===id&&c.pieceId===currentId)))throw new Error('Não foi possível reconciliar a composição trocada. Reabra antes de editar.')
   confirmed.current.piece=structuredClone(saved);scenarioRevision.current=scene.revision
   const savedParts=fresh.components.filter(c=>c.pieceId===currentId).map(c=>({...c,enabled:Boolean(scene.componentFlags[c.id])}))
   confirmed.current.parts=new Map(savedParts.map(p=>[p.id,structuredClone(p)]))
   setPiece(structuredClone(saved));setParts(savedParts.map(p=>({...p,manualPrice:p.manualPrice===null?null:display(p.manualPrice)})))
   uncertainPiece.current=null;uncertainParts.current.clear();needsReconcile.current=false;dirty.current=false;onDirty(false)
   setStatus('Salvo')
   await onSync()
  }catch(cause){
   needsReconcile.current=true;dirty.current=true;onDirty(true);setStatus('Erro — campos preservados')
   if((cause as{status?:number}).status===401)onAuthRequired()
   setError((cause as Error).message+' Nenhuma nova tentativa será enviada automaticamente.')
  }finally{running.current=false;onBusy(false)}
 }
 const options=(kind:string,current?:string|null)=>{
  const all=catalog.filter(c=>c.kind===kind&&(catalogItemUsable(c)||c.id===current))
  if(kind!=='servico')return all
  const result:(CatalogItem&{selectionDisabled?:boolean})[]=[],seen=new Set<string>()
  for(const c of all){const policy=servicePolicy(c.id)
   if(policy?.group===TECHNICAL_ACTIVITY){
    if(servicePolicy(current??'')?.group===TECHNICAL_ACTIVITY){if(c.id===current)result.push({...c,name:serviceDisplayName(c.id,c.name)});continue}
    if(seen.has(TECHNICAL_ACTIVITY))continue;seen.add(TECHNICAL_ACTIVITY)
    result.push({...c,id:'activity:'+TECHNICAL_ACTIVITY,name:'Diagnóstico / inspeção técnica — identificação pendente',selectionDisabled:true});continue
   }
   if(c.id!==current&&newServiceSelectionIssue(c.id))continue
   result.push({...c,name:serviceDisplayName(c.id,c.name)})
  }return result
 }
 const savedPiece=workspace.items.find(p=>p.id===initial.id)
 const savedParts=workspace.components.filter(p=>p.pieceId===initial.id).map(p=>({...p,enabled:Boolean(workspace.scenarios.find(s=>s.id===scenario)?.componentFlags[p.id])}))
 const pending=diagnosisPending(piece,parts,savedPiece,savedParts)
 const incomplete=draftIncomplete(piece,parts)
 const pendingFields=piecePendingFields(piece,parts)
 const calculationState:CalculationState=error?'error':incomplete?'incomplete':pending?'pending':'current'
 useLayoutEffect(()=>{onCalculationState(calculationState)},[calculationState,onCalculationState])
 useEffect(()=>()=>onCalculationState('current'),[onCalculationState])
 const calc=workspace.calculations.find(c=>c.scenarioId===scenario)
 const pieceAmounts=workspace.pieceCategoryTotals?.[scenario]?.[piece.id]
 const serviceCounts={enabled:piece.enabled?piece.services.filter(line=>line.enabled).length:0,total:piece.services.length}
 const componentCounts={enabled:piece.enabled?parts.filter(part=>part.enabled).length:0,total:parts.length}
 // Totals from the server are not current while a local draft or pricing parameter is unsaved.
 const subtotalState:CalculationState=error||parameterState==='error'?'error':incomplete||parameterState==='incomplete'?'incomplete':pending||status!=='Salvo'||parameterState==='pending'||applying||applicationUncertain?'pending':'current'
 function categoryAmount(kind:'service'|'component'){
  if(subtotalState!=='current')return calculationLabel(subtotalState)
  if(!pieceAmounts)return 'Valor indisponível'
  const value=kind==='service'?pieceAmounts.serviceTotal:pieceAmounts.componentTotal
  if(value===null)return 'Configuração pendente'
  if(kind==='service'&&pieceAmounts.servicesNonBillableOnly)return 'Sem cobrança'
  return money(value)
 }
 const mr=componentMR(workspace,pricingConfiguration)
 function addService(){patch({services:[...piece.services,{id:'new:'+crypto.randomUUID(),serviceId:'',dimensionId:null,quantity:'1',enabled:true}]});focusNew('.approved-editor .service select[aria-label="Serviço"]')}
 function addPart(){change(()=>setParts(v=>[...v,{id:crypto.randomUUID(),atendimentoId:initial.atendimentoId,pieceId:initial.id,name:'',quantity:'1',manualPrice:null,notes:'',revision:1,enabled:true,local:true}]));focusNew('.approved-editor .component .name')}
 function serviceResult(l:DiagnosisItem['services'][number]){
  const changed=servicePending(piece,l,savedPiece)
  if(servicePolicy(l.serviceId)?.billing==='not_billed')return{state:'not_billed',text:'Sem cobrança',value:null}
  if(!changed&&(!piece.enabled||!l.enabled))return{state:'excluded',text:'Fora do orçamento',value:null}
  const state:CalculationState=error&&changed||parameterState==='error'?'error':serviceIncomplete(l)?'incomplete':changed||parameterState==='pending'?'pending':calc?.lines.find(c=>c.id===l.id)?.total==null?'missing':'current'
  return{state,text:calculationLabel(state),value:state==='current'?calc?.lines.find(c=>c.id===l.id)?.total:null}
 }
 const saveState=error?'error':status==='Salvo'?'confirmed':status==='Salvando…'?'saving':status==='Rascunho incompleto'?'incomplete':'draft'
 const suggestionKey=piece.diagnosisId&&piece.intensity?JSON.stringify([piece.diagnosisId,piece.intensity]):''
 const readSuggestions=useEffectEvent(()=>{void querySuggestions()})
 useEffect(()=>{if(suggestionKey&&status==='Salvo'&&!error&&lastSuggestionQuery.current!==suggestionKey)readSuggestions()},[suggestionKey,status,error])
 const offers=suggested.key===suggestionKey?suggested.items:[],eligibleOffers=offers.filter(r=>!newServiceSelectionIssue(r.serviceId)),blockedOffers=offers.length-eligibleOffers.length
 const controlsLocked=applying||applicationUncertain
 const suggestionButton=suggestionKey&&<button type="button" className="suggestion-link" disabled={saveState!=='confirmed'||controlsLocked} aria-expanded={suggestionsOpen} onClick={()=>{
   setSuggestionsOpen(v=>!v)
   if(!suggestionsOpen&&suggested.key!==suggestionKey)void querySuggestions()
 }} aria-label="Serviços sugeridos" title="Serviços sugeridos"><I name="list-checks"/><span>{eligibleOffers.length}</span></button>
 const suggestionControls=suggestionKey&&<div className="suggestion-controls">{applicationNote&&<p role="status">{applicationNote}</p>}{suggestionsOpen&&<div className="suggestion-list" role="group" aria-label="Serviços sugeridos">{suggested.key!==suggestionKey?<p role="status">Consultando sugestões…</p>:suggested.error?<><p role="alert">Não foi possível consultar: {suggested.error}</p><button type="button" onClick={()=>{void querySuggestions()}}>Tentar consulta</button></>:<>{!eligibleOffers.length&&<p>Nenhum serviço sugerido disponível.</p>}{blockedOffers>0&&<p>{blockedOffers} sugestão(ões) indisponível(is) pela curadoria.</p>}{eligibleOffers.map(r=>{const present=piece.services.some(s=>s.serviceId===r.serviceId);return <label className="suggestion-option" key={r.id}><input type="checkbox" aria-label={'Incluir sugestão '+(catalog.find(c=>c.id===r.serviceId)?.name??'serviço')+' / '+(catalog.find(c=>c.id===r.dimensionId)?.name??'dimensão')} disabled={present||saveState!=='confirmed'} checked={!present&&chosen.includes(r.id)} onChange={e=>setChosen(v=>e.target.checked?[...v.filter(id=>offers.find(o=>o.id===id)?.serviceId!==r.serviceId),r.id]:v.filter(id=>id!==r.id))}/><span><strong>{catalog.find(c=>c.id===r.serviceId)?.name??'Serviço indisponível'}</strong><small>{catalog.find(c=>c.id===r.dimensionId)?.name??'Dimensão indisponível'}{present?' • Já presente':r.selectedByDefault?'':' • Opcional, inicia desabilitado'}</small></span></label>})}<button type="button" disabled={!chosen.length||saveState!=='confirmed'} onClick={()=>{void explicitApplication()}}>Adicionar selecionados</button></>}</div>}</div>
 const [lineNotes,setLineNotes]=useState<string[]>([])
 const toggleLineNote=(id:string)=>setLineNotes(v=>v.includes(id)?v.filter(n=>n!==id):[...v,id])
 const annotation=<button disabled={controlsLocked} className="plain-action" aria-label="Observação da peça" aria-expanded={note} onClick={()=>setNote(v=>!v)}><I name={piece.notes.trim()?'note-filled':'note'}/></button>
 return <section className="approved-editor" aria-label="Editor de diagnóstico" data-save-state={saveState} data-calculation-state={calculationState} aria-busy={saveState==='saving'} onChangeCapture={e=>{delay.current=e.target instanceof HTMLSelectElement?0:450}} onClickCapture={e=>{const b=(e.target as Element).closest('button');if(b?.matches('.toggle,.piece-toggle,.trash'))delay.current=0}}><header className="head">{noteSlot?createPortal(annotation,noteSlot):null}{headerSlot?createPortal(<div className="piece-header-content"><fieldset disabled={controlsLocked} className="header-piece-toggle"><ToggleControl label="Habilitar peça neste cenário" on={piece.enabled} onChange={()=>patch({enabled:!piece.enabled})} top/></fieldset><PieceSearchPicker value={piece.pieceId} items={catalog.filter(c=>c.kind==='peca'&&(catalogItemUsable(c)||c.id===piece.pieceId))} unavailableIds={new Set(workspace.items.filter(item=>item.id!==initial.id).map(item=>item.pieceId))} disabled={dirty.current||needsReconcile.current||running.current||status!=='Salvo'||!!error||controlsLocked} onSelect={targetId=>{void replaceCurrentPiece(targetId)}}/></div>,headerSlot):null}<fieldset className="recommendation-guard" disabled={controlsLocked}><div className="diagnosis-actions">{<GuidedAssessment compact disabled={saveState!=="confirmed"||controlsLocked} key={JSON.stringify([piece.id,piece.revision,scenario,workspace.revision])} piece={piece} catalog={catalog} onApply={value=>{if(!running.current&&!dirty.current){setApplicationNote("");patch(value)}}}/>}<SelectControl label="Diagnóstico da peça" value={piece.diagnosisId??''} items={options('diagnostico',piece.diagnosisId)} onChange={v=>changeDiagnosis({diagnosisId:v||null})} top/><label className="top-select intensity-select"><span className="sr-only">Intensidade do diagnóstico</span><select aria-label="Intensidade do diagnóstico" value={piece.intensity??''} onChange={e=>changeDiagnosis({intensity:e.target.value?e.target.value as DiagnosisIntensity:null})}><option value="">Selecionar…</option><option value="leve">Leve</option><option value="moderado">Moderado</option><option value="severo">Severo</option></select><span className="chev"><I name="chevron"/></span></label>{suggestionButton}</div>{suggestionControls}{note&&<div className="piece-note-editor"><textarea className="piece-note" maxLength={8000} aria-label="Observação da peça" value={piece.notes} onChange={e=>patch({notes:e.target.value})}/><span className="note-save-indicator" role="status" data-state={error?'error':piece.notes!==confirmed.current.piece.notes?'pending':'saved'} aria-label={error?'Falha ao salvar anotação':piece.notes!==confirmed.current.piece.notes?'Salvando anotação':'Anotação salva'} title={error?'Falha ao salvar anotação':piece.notes!==confirmed.current.piece.notes?'Salvando anotação':'Anotação salva'}><I name={error?'note-error':piece.notes!==confirmed.current.piece.notes?'note-pending':'check'}/></span></div>}</fieldset></header><div className="content"><fieldset className="recommendation-guard" disabled={controlsLocked}>
 
 {pendingFields.length>0&&<div className="diagnosis-pending-fields" role="status"><strong><span aria-hidden="true">⚠</span> {pendingFields.length} campo(s) pendente(s) nesta peça</strong><div>{pendingFields.map(field=><button type="button" key={field.key} onClick={()=>document.getElementById(field.inputId)?.focus()}>{field.label}</button>)}</div></div>}
  <div className="section-bar piece-summary-bar"><div className="piece-summary-heading"><div className="title"><I name="wrench"/>Serviços <span className="count" aria-label={`${serviceCounts.enabled} de ${serviceCounts.total} serviços habilitados`}>{serviceCounts.enabled}/{serviceCounts.total}</span></div><output className="piece-category-amount" aria-label="Total dos serviços desta peça, antes do desconto global" aria-live="polite">{categoryAmount('service')}</output></div></div>

 {piece.services.length>0&&<div className="service-table-heading"><span/><span>Serviço</span><span>Dimensão</span><span>Qtd.</span><span>Valor (R$)</span><span/></div>}{piece.services.map((l,i)=>{const result=serviceResult(l);return <section className="service" key={serviceKeys[l.id]??l.id} aria-label={`Serviço ${i+1}`} data-recommendation-origin={l.recommendationRuleId??undefined}><div className="field-line"><SelectControl id={`issue-service-${i}-service`} invalid={!l.serviceId} label="Serviço" value={l.serviceId} items={options('servico',l.serviceId)} onChange={v=>patch({services:piece.services.map(c=>c.id===l.id?{...c,serviceId:v,dimensionId:null,executionConfirmed:false}:c)})}/><SelectControl id={`issue-service-${i}-dimension`} invalid={Boolean(piece.enabled&&l.enabled&&l.serviceId&&!l.dimensionId)} label="Dimensão" value={l.dimensionId??''} items={options('dimensao',l.dimensionId).filter(c=>c.serviceId===l.serviceId)} onChange={v=>patch({services:piece.services.map(c=>c.id===l.id?{...c,dimensionId:v||null}:c)})}/></div><div className="detail-line"><ToggleControl label="Habilitar serviço neste cenário" on={l.enabled} onChange={()=>patch({services:piece.services.map(c=>c.id===l.id?{...c,enabled:!c.enabled}:c)})}/><label className="qty"><span className="sr-only">{servicePolicy(l.serviceId)?.unit??'Qtd.'}</span><input id={`issue-service-${i}-quantity`} aria-invalid={!validQuantity(l.quantity)||undefined} aria-label="Quantidade do serviço" inputMode="decimal" value={l.quantity} onChange={e=>patch({services:piece.services.map(c=>c.id===l.id?{...c,quantity:e.target.value}:c)})}/></label><div className="calculated"><strong aria-live="polite" data-state={result.state} title={result.state==='missing'?calc?.errors.join(' '):undefined}>{result.value==null?(result.state==='excluded'?'—':result.text):money(result.value).replace(/^R\$\s*/, '')}</strong></div><button className="trash" aria-label="Excluir serviço" onClick={()=>{if(l.id.startsWith('new:')||window.confirm('Excluir este serviço de TODOS os cenários?'))patch({services:piece.services.filter(c=>c.id!==l.id)})}}><I name="trash"/></button></div> {servicePolicy(l.serviceId)?.execution==='external_confirmation'&&piece.enabled&&l.enabled&&<small className="activity-notice">Terceirização selecionada neste cenário; sem confirmação adicional para o orçamento.</small>}{servicePolicy(l.serviceId)?.billing==='not_billed'&&<p className="activity-notice">Sem cobrança. Energia e prazo continuam sujeitos à configuração técnica.</p>}</section>})}
 {!piece.services.length&&<p className="piece-empty">Nenhum serviço adicionado</p>}<div className="section-bar component-title piece-summary-bar"><div className="piece-summary-heading"><div className="title"><I name="cube"/>Componentes <span className="count" aria-label={`${componentCounts.enabled} de ${componentCounts.total} componentes habilitados`}>{componentCounts.enabled}/{componentCounts.total}</span></div><output className="piece-category-amount" aria-label="Total dos componentes desta peça" aria-live="polite">{categoryAmount('component')}</output></div></div>

 {parts.map((p,i)=>{const result=componentResult(p,piece,workspace,parameterState,Boolean(error),pricingConfiguration);return <section className="component" key={p.id} data-component-id={p.id} data-included={piece.enabled&&p.enabled}>
 <div className="component-first-line"><ToggleControl label="Habilitar componente neste cenário" on={p.enabled} onChange={()=>change(()=>setParts(v=>v.map(c=>c.id===p.id?{...c,enabled:!c.enabled}:c)))}/><input id={`issue-component-${i}-name`} aria-invalid={!p.name.trim()||undefined} className="name" maxLength={250} aria-label="Descrição do componente" value={p.name} onChange={e=>change(()=>setParts(v=>v.map(c=>c.id===p.id?{...c,name:e.target.value}:c)))}/><button type="button" className="line-annotation" aria-label="Anotação do componente" aria-expanded={lineNotes.includes(p.id)} onClick={()=>toggleLineNote(p.id)}><I name={p.notes.trim()?'note-filled':'note'}/></button><button className="trash" aria-label="Excluir componente" onClick={()=>removePart(p)}><I name="trash"/></button></div>
 {lineNotes.includes(p.id)&&<div className="piece-note-editor component-note-editor"><textarea className="piece-note" aria-label="Anotação do componente" maxLength={8000} value={p.notes} onChange={e=>change(()=>setParts(v=>v.map(c=>c.id===p.id?{...c,notes:e.target.value}:c)))}/><span className="note-save-indicator" role="status" data-state={error?'error':p.notes!==(confirmed.current.parts.get(p.id)?.notes??"")?'pending':'saved'} aria-label={error?'Falha ao salvar anotação':p.notes!==(confirmed.current.parts.get(p.id)?.notes??"")?'Salvando anotação':'Anotação salva'} title={error?'Falha ao salvar anotação':p.notes!==(confirmed.current.parts.get(p.id)?.notes??"")?'Salvando anotação':'Anotação salva'}><I name={error?'note-error':p.notes!==(confirmed.current.parts.get(p.id)?.notes??"")?'note-pending':'check'}/></span></div>}<div className="component-values"><label className="qty">Qtd.<input id={`issue-component-${i}-quantity`} aria-invalid={!validQuantity(p.quantity)||undefined} aria-label="Quantidade do componente" inputMode="decimal" value={p.quantity} onChange={e=>change(()=>setParts(v=>v.map(c=>c.id===p.id?{...c,quantity:e.target.value}:c)))}/></label><label className="price-input">Preço unitário (R$)<input id={`issue-component-${i}-price`} aria-invalid={Boolean(piece.enabled&&p.enabled&&(p.manualPrice===null||!validManualPrice(p.manualPrice)))} aria-label="Preço unitário do componente" inputMode="decimal" value={p.manualPrice??''} onChange={e=>change(()=>setParts(v=>v.map(c=>c.id===p.id?{...c,manualPrice:e.target.value===''?null:e.target.value}:c)))}/></label><div className="component-mr"><span>MR</span><output role="note" aria-label="MR do componente" title={mr.factor===null?'Selecione um MR válido no painel financeiro':`Multiplicador do Atendimento: ${mr.factor.replace('.',',')}`}>{parameterState==='pending'?'Calculando…':parameterState==='error'?'Não atualizado':mr.label}</output></div><div className="component-total"><span>Total</span><output role="note" aria-label="Total do componente" data-state={result.state} aria-live="polite">{result.value===null?result.text:money(result.value)}</output></div>{piece.enabled&&p.enabled&&<ComponentSearchLinks key={[p.id,scenario].join(":")} atendimentoId={initial.atendimentoId} componentName={p.name} context={{pieceName:catalog.find(item=>item.id===piece.pieceId)?.name??"",position:catalog.find(item=>item.id===piece.pieceId)?.side??""}} className="diagnosis-inline-search"/>}</div></section>})}
 {!parts.length&&<p className="piece-empty">Nenhum componente adicionado</p>}</fieldset>{!error&&saveState!=='confirmed'&&<div className={'unsaved'+(saveState==='incomplete'?'':' selection-announcement')} role="status">{saveState==='saving'?'Salvando alterações…':saveState==='incomplete'?'Rascunho incompleto — complete os campos pendentes.':'Alterações ainda não confirmadas.'}</div>}{error&&<div role="alert"><p>{error}</p><button onClick={()=>{setError('');tick(g=>g+1)}}>Tentar novamente</button><button onClick={async()=>{if(!window.confirm('Descartar os campos locais e carregar a versão salva?'))return;onBusy(true);try{const w=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(scenario)),saved=w.items.find(p=>p.id===initial.id);if(!saved)throw new Error('Peça removida. Campos locais mantidos.');const parts=w.components.filter(c=>c.pieceId===initial.id).map(c=>({...c,enabled:Boolean(w.scenarios.find(s=>s.id===scenario)?.componentFlags[c.id])}));pendingApplication.current=null;setApplicationUncertain(false);setPiece(saved);setParts(parts);confirmed.current={piece:structuredClone(saved),parts:new Map(parts.map(c=>[c.id,structuredClone(c)]))};scenarioRevision.current=w.scenarios.find(s=>s.id===scenario)!.revision;needsReconcile.current=false;uncertainPiece.current=null;uncertainParts.current.clear();dirty.current=false;onDirty(false);setStatus('Salvo');setError('');await onSync()}catch(e){setError((e as Error).message)}finally{onBusy(false)}}}>Carregar versão salva</button></div>}</div><fieldset className="piece-fixed-actions recommendation-guard" disabled={controlsLocked}><button type="button" aria-label="Adicionar componente" title="Adicionar componente" onClick={addPart}><I name="plus"/><I name="cube"/></button><button type="button" disabled={piece.services.length>=50} aria-label="Adicionar serviço" title="Adicionar serviço" onClick={addService}><I name="plus"/><I name="wrench"/></button></fieldset></section>
}
