import {GuidedMap} from "./GuidedMap"
import {ProductionPanel} from './ProductionPanel'
import type{VoiceCaptureContext}from'../shared/voice-input'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect, useEffectEvent } from 'react'
import type { CatalogItem, CatalogKind, CatalogResponse, DiagnosisItem, DiagnosisIntensity, RecommendationApplication, HierarchyNode, Scenario, CommercialWorkspace } from '../shared/commercial'
import { catalogItemUsable as usable, scenarioLabel } from '../shared/commercial'
import { api } from './api'
import type { RequestFailure } from './api'
import { Icon, Login } from './ui'
import { PieceDialog } from './PieceDialog'
import {PieceSheet} from './PieceSheet'
import{MapPieceButton}from'./MapPieceButton'
import{DiagnosisSwipeRow}from'./DiagnosisSwipeRow'
import {DiagnosisEditor} from './DiagnosisEditor'
import {piecePendingFields} from './diagnosis-pendencies'
import {diagnosisListLabel} from './diagnosis-list-label'
import type {PricingConfiguration} from '../shared/pricing'
import type {CalculationState} from './calculation-state'
import {FinancialPanel} from './FinancialPanel'
import {BudgetPanel} from './BudgetPanel'
import type {DetailScreen} from './detail-navigation'
import {ScenarioMenu} from './ScenarioMenu'
import {emptyNegotiationState,negotiationSignature} from './negotiation'
import type {RemovalReview} from '../shared/piece-removal'
import {RemovalConfirmation} from './RemovalConfirmation'
import type {NegotiationState} from './negotiation'
import {money} from './money'
import {usePieceSelection} from './usePieceSelection'
import {selectablePieces,functionalTree,groupSelection,nodeCodes} from './piece-navigation'
import{mapTree,mapPage,radialPosition,radialLabel}from'./map-navigation'
import './map-radial.css'
import {ApprovedIcon} from './ApprovedIcon'
import './piece-selection.css'
import carMap from './assets/car-map.svg?raw'

const kindNames: Record<CatalogKind, string> = { peca: 'Peças', diagnostico: 'Diagnósticos', servico: 'Serviços', dimensao: 'Dimensões' }
function stateLabel(item?: CatalogItem) { return !item || (item.kind === 'peca' && !item.code?.trim()) ? 'Sem código · indisponível' : item.active ? 'Ativo' : 'Inativo' }
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function CommercialPanel({ atendimentoId, tab, onDirty, onBusy, scenarioContext, initialScenario, scenarioSlot, emitSlot, emissionBlocked, pieceHeaderSlot, diagnosisNoteSlot, chat, data, onNegotiationDirty, screen, pieceId, versionId, onView, onBack, onTitle, scrollPositions, onVoiceContext, refreshVersion, voiceReviewActive, onScheduleSaved,onExperienceScheduled }: {
  onScheduleSaved:()=>void;onExperienceScheduled?:(id:string)=>void;refreshVersion:number;voiceReviewActive:boolean;onVoiceContext:(context:VoiceCaptureContext|null)=>void; atendimentoId: string; tab: string; onDirty: (value: boolean) => void; onBusy: (value: boolean) => void; scenarioContext: Map<string,string>; initialScenario?:string; scenarioSlot: HTMLElement | null; emitSlot:HTMLElement|null;emissionBlocked:boolean; pieceHeaderSlot:HTMLElement|null; diagnosisNoteSlot:HTMLElement|null; chat: ReactNode; data:(commercialContent?:ReactNode)=>ReactNode; onNegotiationDirty:(value:boolean)=>void; screen:DetailScreen|null;pieceId:string|null;versionId:string|null;onView:(screen:DetailScreen,id?:string)=>boolean;onBack:()=>void;onTitle:(title:string)=>void;scrollPositions:Map<string,{top:number;left:number}>
}) {
  const [emissionRevision,setEmissionRevision]=useState(0)
  const [scheduledExperience,setScheduledExperience]=useState<string|null>(null)
  const [dealState,setDealState] = useState<NegotiationState>(emptyNegotiationState)
  const [scenarioGone,setScenarioGone] = useState(false)
  const [dealSaved,setDealSaved]=useState<{scenarioId:string;signature:string}|null>(null)
  const [dealSaving,setDealSaving]=useState(false),[dealSaveError,setDealSaveError]=useState(''),[dealRetry,setDealRetry]=useState(0)
  const dealSaveLock=useRef(false),dealScenario=useRef('')
  const dealSavedRef=useRef<{scenarioId:string;signature:string}|null>(null)
  const dealDraftSignatureRef=useRef('')
  const [noteEntry,setNoteEntry]=useState<string|null>(null)
  const [moreInclusion,setMoreInclusion]=useState<boolean|null>(null)
  const [paintRegions,setPaintRegions]=useState([false,false,false])
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null), [items, setItems] = useState<DiagnosisItem[]>([])
  const [pricingConfiguration,setPricingConfiguration]=useState<PricingConfiguration|null>(null)
  const [workspace,setWorkspace] = useState<CommercialWorkspace|null>(null)
  const draftSignature=JSON.stringify({mode:dealState.draft.mode,value:dealState.draft.value,payment:dealState.draft.payment})
  useLayoutEffect(()=>{dealDraftSignatureRef.current=draftSignature},[draftSignature])
  const negotiationDirty=Boolean(workspace&&dealSaved?.scenarioId===workspace.selectedId&&draftSignature!==dealSaved.signature)
  useEffect(()=>{onNegotiationDirty(negotiationDirty||Boolean(dealSaveError));return()=>onNegotiationDirty(false)},[negotiationDirty,dealSaveError,onNegotiationDirty])
  const budget=screen==='orcamentos',matrix=screen==='comparacao',production=screen==='experiencia'
  const body=useRef<HTMLDivElement>(null)
  const viewKey=atendimentoId+':'+(screen==='peca'?'peca:'+pieceId:screen==='orcamentos'?'orcamentos:'+(versionId??'lista'):screen??tab)
  const loaded=Boolean(workspace)
  useLayoutEffect(()=>{if(body.current&&loaded)body.current.scrollTop=scrollPositions.get(viewKey)?.top??0},[viewKey,loaded,scrollPositions])
  const [scenarios,setScenarios] = useState<Scenario[]>([]), [scenarioId,setScenarioId] = useState(initialScenario??scenarioContext.get(atendimentoId)??'')
  const catalogCache=useRef<CatalogResponse|null>(null)
  const selection = useRef(scenarioId)
  const loadVersion = useRef(0), mutationInFlight = useRef(false)
  const mapStage = useRef<HTMLDivElement>(null), mapOpener = useRef('.map-search-trigger')
  const returnMapFocus = useCallback(() => { mapStage.current?.querySelector<HTMLElement>(mapOpener.current)?.focus() }, [])
  const sheetOpener=useRef<HTMLButtonElement>(null)
  const returnSheetFocus=useCallback(()=>sheetOpener.current?.focus(),[])
  const [differences,setDifferences] = useState(false)
  const [failure, setFailure] = useState(''), [message, setMessage] = useState(''), [localBusy, setBusy] = useState(false)
  const [failureDetails, setFailureDetails] = useState<RequestFailure | null>(null), [refreshNeeded, setRefreshNeeded] = useState(false)
  const [reauth, setReauth] = useState(false), [selecting, setSelecting] = useState(false)
  const [displayTab,setDisplayTab]=useState(tab)
  if(displayTab!==tab){setDisplayTab(tab);setSelecting(false)}
  const [discPage, setDiscPage] = useState(0)
  const [path, setPath] = useState<HierarchyNode[]>([]), [query, setQuery] = useState('')
  const draft=screen==='peca'?workspace?.items.find(item=>item.id===pieceId):undefined
  const title=screen==='peca'?(catalog?.items.find(c=>c.id===draft?.pieceId)?.name??'Peça indisponível').replace(/\s*·\s*/g,' '):screen==='comparacao'?'Comparação de cenários':production?'Agendamento e experiência':'Orçamentos emitidos'
  useLayoutEffect(()=>{if(screen&&!(screen==='orcamentos'&&versionId))onTitle(title)},[screen,title,versionId,onTitle])
  const [calculationState,setCalculationState]=useState<CalculationState>('current'),[parameterState,setParameterState]=useState<CalculationState>('current')
  const [editorDirty,setEditorDirty]=useState(false),[financeDirty,setFinanceDirty]=useState(false)
  const [editorBusy,setEditorBusy]=useState(false),[financeBusy,setFinanceBusy]=useState(false)
  const baseBusy=localBusy||editorBusy||financeBusy||dealSaving
  const [pendingBack,setPendingBack]=useState(false)
  const [quick,setQuick]=useState<{code:string;scenario:string;diagnosis:string;intensity:DiagnosisIntensity|null}|null>(null)
  const [quickBusy,setQuickBusy]=useState(false),[quickError,setQuickError]=useState('')
  const [revealedPiece,setRevealedPiece]=useState<string|null>(null),[swipeContext,setSwipeContext]=useState('')
  const [removal,setRemoval]=useState<RemovalReview|null>(null)
  const removalAnswer=useRef<((answer:boolean)=>void)|null>(null)
  useEffect(()=>()=>{removalAnswer.current?.(false)},[])
  function confirmRemoval(review:RemovalReview){return new Promise<boolean>(resolve=>{removalAnswer.current?.(false);removalAnswer.current=resolve;setRemoval(review)})}
  function answerRemoval(answer:boolean){const resolve=removalAnswer.current;removalAnswer.current=null;setRemoval(null);resolve?.(answer)}
  const onManagerDirty=useCallback((v:boolean)=>setEditorDirty(v),[])
  const onFinanceDirty=useCallback((v:boolean)=>setFinanceDirty(v),[])
  const onManagerBusy=useCallback((v:boolean)=>setEditorBusy(v),[])
  const onFinanceBusy=useCallback((v:boolean)=>setFinanceBusy(v),[])
  const managerDirty=editorDirty||financeDirty
  const acceptWorkspace=useCallback((workspace:CommercialWorkspace,preferred=selection.current)=>{
      const stored=workspace.scenarios.find(s=>s.id===workspace.selectedId)?.negotiationDraft??{mode:'none' as const,value:''}
      const storedSignature=JSON.stringify(stored)
      if(dealScenario.current!==workspace.selectedId){
        dealScenario.current=workspace.selectedId
        dealSavedRef.current={scenarioId:workspace.selectedId,signature:storedSignature}
        setDealState({...emptyNegotiationState(),draft:{...stored,acknowledgeResidual:false}})
        setDealSaved(dealSavedRef.current)
        setDealSaveError('')
      }else if(dealSavedRef.current?.scenarioId===workspace.selectedId &&
        storedSignature!==dealSavedRef.current.signature &&
        dealDraftSignatureRef.current===dealSavedRef.current.signature &&
        !dealSaveLock.current){
        // Remote edit from another session: refresh only when there is no unsaved local draft.
        dealSavedRef.current={scenarioId:workspace.selectedId,signature:storedSignature}
        setDealSaved(dealSavedRef.current)
        setDealState({...emptyNegotiationState(),draft:{...stored,acknowledgeResidual:false}})
        setDealSaveError('')
      }
      if(preferred && preferred!==workspace.selectedId)setScenarioGone(true)
      setDealState(old=>{
        const snapshot=old.preview?.snapshot
        if(snapshot && (snapshot.compositionRevision!==workspace.revision || snapshot.configuration.revision!==workspace.configurationRevision || snapshot.scenarioId!==workspace.selectedId || snapshot.scenarioRevision!==workspace.scenarios.find(s=>s.id===workspace.selectedId)?.revision))return {...old,draft:{...old.draft,acknowledgeResidual:false},signature:''}
        return old
      })
      setWorkspace(workspace);setItems(workspace.items);setScenarios(workspace.scenarios);setScenarioId(workspace.selectedId)
      selection.current=workspace.selectedId;scenarioContext.set(atendimentoId,workspace.selectedId)
      // Preserve the selected complement on reload without discarding unsaved data or adding history entries.
      const url=new URL(window.location.href)
      if(url.pathname==='/atendimentos/'+encodeURIComponent(atendimentoId)&&url.searchParams.has('cenario')&&(!preferred||preferred===workspace.selectedId)){
        url.searchParams.set('cenario',workspace.selectedId);window.history.replaceState(window.history.state,'',url)
      }
  },[atendimentoId,scenarioContext])
  const {queue:selectionQueue,state:selectionState}=usePieceSelection(atendimentoId,{
    read:async id=>{const version=++loadVersion.current,w=await api<CommercialWorkspace>(`/api/atendimentos/${atendimentoId}/cenarios?scenarioId=${encodeURIComponent(id)}`);if(version!==loadVersion.current)throw new Error('Atualização substituída. Confira os dados antes de retomar.');return w},
    add:(codes,id,revision,initial)=>api<DiagnosisItem[]>(`/api/atendimentos/${atendimentoId}/diagnosticos`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pieceCodes:codes,scenarioId:id,scenarioRevision:revision,...initial})}),
    setEnabled:(id,revision,flags)=>api<Scenario>(`/api/atendimentos/${atendimentoId}/cenarios/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,pieceFlags:flags})}),
    remove:request=>api<{removedIds:string[]}>(`/api/atendimentos/${atendimentoId}/diagnosticos`,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)}),
    confirmRemoval,
    confirmed:w=>acceptWorkspace(w),failed:error=>{setRefreshNeeded(true);failed(error,'As seleções pendentes foram preservadas. '+(error as Error).message)}
  })
  const selectionSaving=selectionState.phase==='saving',selectionBlocked=selectionState.phase==='blocked'
  const busy=baseBusy||selectionSaving
  const pieceLocked=baseBusy||selectionBlocked||refreshNeeded||scenarioGone||Boolean(selectionState.deleting)||Boolean(removal)
  useLayoutEffect(()=>{
    const selected=workspace?.scenarios.find(s=>s.id===scenarioId)
    onVoiceContext(workspace&&workspace.selectedId===scenarioId&&selected&&!busy&&!managerDirty&&!refreshNeeded&&!scenarioGone&&!selectionBlocked?
      {atendimentoId,scenarioId,compositionRevision:workspace.revision,scenarioRevision:selected.revision,configurationRevision:workspace.configurationRevision}:null)
  },[workspace,scenarioId,atendimentoId,busy,managerDirty,refreshNeeded,scenarioGone,selectionBlocked,onVoiceContext])
  useLayoutEffect(()=>()=>onVoiceContext(null),[onVoiceContext])
  const rowContext=viewKey+':'+scenarioId+':'+selecting+':'+busy+':'+pieceLocked
  if(swipeContext!==rowContext){setSwipeContext(rowContext);setRevealedPiece(null)}
  useEffect(()=>{onBusy(busy)},[busy,onBusy])
  useEffect(()=>{if(!busy&&scheduledExperience&&onExperienceScheduled){setScheduledExperience(null);onExperienceScheduled(scheduledExperience)}},[busy,scheduledExperience,onExperienceScheduled])
  useEffect(() => { onDirty(editorDirty||financeDirty||selectionState.phase!=='idle') }, [editorDirty,financeDirty,selectionState.phase,onDirty])
  useEffect(() => () => { onDirty(false); onBusy(false) }, [onDirty, onBusy])
  useEffect(()=>{
    if(busy||!pendingBack)return
    let active=true
    Promise.resolve().then(()=>{if(!active)return;if(pendingBack){setPendingBack(false);onBack()}})
    return()=>{active=false}
  },[busy,pendingBack,onBack])
  const load = useCallback(async (signal?: AbortSignal, preferred = selection.current, refreshCatalog = false) => {
    const version = ++loadVersion.current
    const suffix = preferred ? '?scenarioId='+encodeURIComponent(preferred) : ''
    try {
      const [c, workspace] = await Promise.all([refreshCatalog || !catalogCache.current ? api<CatalogResponse>('/api/catalogos', { signal }) : Promise.resolve(catalogCache.current), api<CommercialWorkspace>(`/api/atendimentos/${atendimentoId}/cenarios${suffix}`, { signal })])
      if (signal?.aborted || version !== loadVersion.current) return
      acceptWorkspace(workspace,preferred);catalogCache.current=c;setCatalog(c)
      return workspace

    } catch(cause) {if(!signal?.aborted && version === loadVersion.current)throw cause}
  }, [atendimentoId,acceptWorkspace])
  const saveNegotiation=useEffectEvent(async()=>{
    if(!workspace||!dealSaved||dealSaved.scenarioId!==workspace.selectedId||!negotiationDirty||dealSaveLock.current||baseBusy||editorDirty||financeDirty||selectionState.phase!=='idle'||voiceReviewActive||refreshNeeded||scenarioGone)return
    const selected=workspace.scenarios.find(s=>s.id===workspace.selectedId)
    if(!selected)return
    const sent={mode:dealState.draft.mode,value:dealState.draft.value,payment:dealState.draft.payment},signature=JSON.stringify(sent)
    dealSaveLock.current=true;setDealSaving(true);setDealSaveError('')
    try{
      const saved=await api<Scenario>(`/api/atendimentos/${atendimentoId}/cenarios/${selected.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:selected.revision,negotiationDraft:sent})})
      if(saved.id!==selected.id||JSON.stringify(saved.negotiationDraft)!==signature)throw new Error('Confirmação da negociação inválida; o valor digitado foi preservado.')
      const current=await load(undefined,selected.id)
      if(!current||JSON.stringify(current.scenarios.find(s=>s.id===selected.id)?.negotiationDraft)!==signature)throw new Error('Não foi possível conferir a negociação no servidor; o rascunho foi preservado.')
      dealSavedRef.current={scenarioId:selected.id,signature}
      setDealSaved(dealSavedRef.current)
    }catch(cause){setDealSaveError('Negociação não confirmada. Valores mantidos nesta tela; confira a versão salva antes de sair. '+(cause as Error).message);if((cause as RequestFailure).status===401)setReauth(true)}
    finally{dealSaveLock.current=false;setDealSaving(false)}
  })
  useEffect(()=>{
    if(!negotiationDirty||dealSaveError||dealSaving||baseBusy||editorDirty||financeDirty||selectionState.phase!=='idle'||voiceReviewActive||refreshNeeded||scenarioGone)return
    const timer=setTimeout(()=>{void saveNegotiation()},850)
    return()=>clearTimeout(timer)
  },[draftSignature,negotiationDirty,dealSaveError,dealRetry,dealSaving,baseBusy,editorDirty,financeDirty,selectionState.phase,voiceReviewActive,refreshNeeded,scenarioGone,workspace?.selectedId,workspace?.scenarios])
  function failed(cause: unknown, message?: string) {
    if ((cause as Error).name === 'AbortError') return
    setFailure(message ?? (cause as Error).message); setFailureDetails(cause as RequestFailure)
    if ((cause as RequestFailure).status === 401) setReauth(true)
  }
  // Refresh after voice without remounting: keep the operator's negotiation draft.
  // Block stale calculations until acceptWorkspace invalidates the old preview.
  useLayoutEffect(()=>{if(refreshVersion>0)setRefreshNeeded(true)},[refreshVersion])
  useEffect(() => {
    const controller = new AbortController()
    Promise.resolve().then(() => load(controller.signal)).then(result=>{if(result&&!controller.signal.aborted)setRefreshNeeded(false)}).catch(cause => { if (!controller.signal.aborted) {setRefreshNeeded(true);failed(cause)} })
    return () => controller.abort()
  }, [load,refreshVersion])
  async function mutate(operation: () => Promise<void>, keepMessage = false) {
    if (busy || mutationInFlight.current || selectionQueue.status!=='idle') return false
    mutationInFlight.current = true
    setBusy(true); setFailure(''); setFailureDetails(null); if(!keepMessage)setMessage('')
    try { await operation(); return true } catch (cause) { failed(cause); return false }
    finally { mutationInFlight.current = false; setBusy(false) }
  }
  function discardContext() {setScenarioGone(false);setSelecting(false);setQuick(null);onDirty(false)}
  function canChangeScenario() {return !busy && (!(managerDirty || negotiationDirty) || window.confirm('Há alterações não salvas de diagnóstico, configuração ou negociação. Deseja descartá-las para trocar de cenário?'))}
  async function chooseScenario(id:string) {
    if(id===scenarioId && !scenarioGone)return true
    if(!canChangeScenario())return false
    const ok=await mutate(async()=>{await load(undefined,id)});if(ok){discardContext();setRefreshNeeded(false)};return ok
  }
  async function addScenario() {
    const active=scenarios.find(s=>s.id===scenarioId)
    if(!active || !canChangeScenario())return false
    return mutate(async()=>{
      const created=await api<Scenario>(`/api/atendimentos/${atendimentoId}/cenarios`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Variação',duplicateFrom:active.id,sourceRevision:active.revision})})
      setScenarios(old=>[...old,created]);selection.current=created.id;setScenarioId(created.id);scenarioContext.set(atendimentoId,created.id);discardContext()
      try{await load(undefined,created.id);setRefreshNeeded(false)}catch(cause){setRefreshNeeded(true);failed(cause,'Variação criada, mas a atualização da tela falhou. Use Atualizar dados antes de criar outra.')}
    })
  }
  async function deleteScenario(s:Scenario) {
    const current=s.id===scenarioId
    if(!window.confirm(`Excluir ${scenarioLabel(s)}? Somente suas inclusões serão removidas; peças, serviços e orçamentos emitidos serão preservados.${current&&(managerDirty||negotiationDirty)?' Os campos locais não salvos serão descartados.':''}`))return false
    return mutate(async()=>{
      let result:{scenarios:Scenario[]}
      try{result=await api(`/api/atendimentos/${atendimentoId}/cenarios/${s.id}`,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:s.revision})})}
      catch(cause){if((cause as RequestFailure).status===409||(cause as RequestFailure).status===404||(cause as RequestFailure).kind==='network'||(cause as RequestFailure).kind==='response')setRefreshNeeded(true);throw cause}
      const next=result.scenarios.some(s=>s.id===scenarioId)?scenarioId:result.scenarios[0].id
      setScenarios(result.scenarios);setScenarioId(next);selection.current=next;scenarioContext.set(atendimentoId,next);if(current)discardContext()
      setMessage(`${scenarioLabel(s)} excluído. Composição e versões emitidas preservadas.`)
      try{await load(undefined,next);setRefreshNeeded(false)}catch(cause){setRefreshNeeded(true);failed(cause,'Exclusão confirmada, mas a tela não foi atualizada. Use Atualizar dados; não é preciso excluir novamente.')}
    })
  }
  const previewFresh=Boolean(workspace && dealState.preview && dealState.signature===negotiationSignature(workspace,dealState.draft) && !scenarioGone && !refreshNeeded)
  const byId = (id: string | null) => catalog?.items.find(item => item.id === id)
  const byCode = (code?: string) => catalog?.items.find(item => item.code === code)
  const validPieces=useMemo(()=>selectablePieces(catalog?.items??[]),[catalog])
  const pieceIdentities=useMemo(()=>new Map((catalog?.items??[]).filter(c=>c.kind==='peca'&&c.code).map(c=>[c.code!,c.id])),[catalog])
  const selectedCode=useCallback((code:string)=>selectionState.intents.get(code)??Boolean(workspace?.items.some(p=>p.pieceId===pieceIdentities.get(code)&&workspace.scenarios.find(s=>s.id===workspace.selectedId)?.pieceFlags[p.id])),[selectionState.intents,workspace,pieceIdentities])
  function select(codes:string[],enabled?:boolean){
    if(!workspace||pieceLocked||mutationInFlight.current||!codes.length)return
    setMessage('')
    void selectionQueue.enqueue(codes,enabled??!codes.every(code=>selectionQueue.desired(code,selectedCode(code))),workspace,pieceIdentities)
  }
  async function discardSelections(){
    if(!window.confirm('Descartar apenas as seleções locais pendentes e consultar a composição salva? Gravações já realizadas não serão apagadas.'))return
    if(!selectionQueue.discard())return
    await mutate(async()=>{await load(undefined,selection.current,true);setRefreshNeeded(false);setFailure('');setFailureDetails(null)})
  }
  async function refresh() {
    if(selectionBlocked){
      if(!window.confirm('Consultar o estado salvo e retomar minhas seleções pendentes neste cenário? Exclusões pendentes exigem nova confirmação se o conteúdo mudar.'))return
      const ok=await selectionQueue.recover()
      if(ok){setRefreshNeeded(false);setFailure('');setFailureDetails(null)}
      return
    }
    await mutate(async()=>{
      await load(undefined,selection.current,true); setRefreshNeeded(false)
      setMessage(managerDirty ? 'Dados atualizados. Os campos em edição foram preservados; confira antes de salvar.' : 'Dados atualizados. Confira os itens antes de adicionar novamente.')
    }, true)
  }
  // The long-press interaction is local to the map. Do not route to the full editor.
  function mapPiece(codes:string[],open=false){
    if(!workspace||pieceLocked||mutationInFlight.current||!codes.length)return
    const missing=codes.filter(code=>!workspace.items.some(p=>p.pieceId===pieceIdentities.get(code)))
    if(codes.length>1){if(missing.length)select(missing,true);return}
    const code=codes[0]!,existing=workspace.items.find(p=>p.pieceId===pieceIdentities.get(code))
    if(open){setQuickError('');setQuick({code,scenario:scenarioId,diagnosis:existing?.diagnosisId??'',intensity:existing?.intensity??null});return}
    if(existing&&selectionQueue.status==='idle'){
      if(onView('peca',existing.id)){setSelecting(false);setMessage('')}
    }else if(!existing)select([code],true)
  }
  async function confirmQuick(){
    const state=quick
    if(!state||!workspace||quickBusy||busy||pieceLocked)return
    if(!state.diagnosis||!state.intensity){setQuickError('Selecione diagnóstico e intensidade.');return}
    setQuickBusy(true);setQuickError('')
    const base='/api/atendimentos/'+atendimentoId
    try{
      if(state.scenario!==scenarioId||tab!=='mapa'||!selecting)throw Error('Contexto alterado. Reabra a peça.')
      let latest=workspace
      let current=latest.items.find(p=>p.pieceId===pieceIdentities.get(state.code))
      if(!current){
        await api<DiagnosisItem[]>(base+'/diagnosticos',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pieceCodes:[state.code],scenarioId:state.scenario,scenarioRevision:latest.scenarios.find(s=>s.id===state.scenario)?.revision})})
        latest=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(state.scenario))
        current=latest.items.find(p=>p.pieceId===pieceIdentities.get(state.code))
        if(!current)throw Error('Não foi possível confirmar a inclusão. Atualize os dados.')
      }
      const changed=current.diagnosisId!==state.diagnosis||current.intensity!==state.intensity
      if(changed){
        const ack=await api<{item:DiagnosisItem;scenarioRevision:number}>(base+'/diagnosticos/'+current.id,{method:'PATCH',headers:{'Content-Type':'application/json','X-Funix-Include-Revision':'1'},body:JSON.stringify({revision:current.revision,scenarioId:state.scenario,scenarioRevision:latest.scenarios.find(s=>s.id===state.scenario)?.revision,diagnosisId:state.diagnosis,intensity:state.intensity})})
        current=ack.item
        latest=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(state.scenario))
      }
      // Apply the existing Phase 4 suggestions only after a confirmed new diagnosis.
      if(changed&&!current.services.length&&!latest.components.some(p=>p.pieceId===current.id)){
        await api<RecommendationApplication>(base+'/diagnosticos/'+current.id+'/recomendacoes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:current.revision,scenarioId:state.scenario,scenarioRevision:latest.scenarios.find(s=>s.id===state.scenario)?.revision,diagnosisId:state.diagnosis,intensity:state.intensity,mode:'automatic',idempotencyKey:crypto.randomUUID()})})
      }
      const refreshed=await api<CommercialWorkspace>(base+'/cenarios?scenarioId='+encodeURIComponent(state.scenario))
      acceptWorkspace(refreshed,state.scenario)
      setQuick(null);setMessage('Diagnóstico registrado.')
    }catch(cause){
      setQuickError((cause as Error).message+' Confira os dados salvos antes de tentar novamente.')
      setRefreshNeeded(true)
    }finally{setQuickBusy(false)}
  }
  useEffect(()=>{if(!quick)return;const interrupted=()=>{if(!quickBusy)setQuick(null)};window.addEventListener('blur',interrupted);return()=>window.removeEventListener('blur',interrupted)},[quick,quickBusy])
  useEffect(()=>{if(quick&&(tab!=='mapa'||Boolean(screen)||!selecting||quick.scenario!==scenarioId)&&!quickBusy)setQuick(null)},[tab,screen,selecting,scenarioId,quick,quickBusy])
  function showNode(node: HierarchyNode) {
    if (node.tipo === 'grupo' || node.tipo === 'grupo_lados') { setQuick(null);setPath(previous => [...previous, node]); setQuery(''); setDiscPage(0); return }
    const codes = node.tipo === 'acao_ambos' ? node.gera_codigos_peca! : node.codigo_peca ? [node.codigo_peca] : []
    if(codes.length){if(tab==='mapa')mapPiece(codes);else select(codes)}
  }
  const [regionKey,setRegionKey]=useState<string|null>(null)
  const geographicRoots=useMemo(()=>catalog?mapTree(catalog.items):[],[catalog])
  const roots=tab==='mapa'?geographicRoots:functionalTree(catalog?.items??[])
  const regionRoot=geographicRoots.find(r=>r.id===regionKey)

  function searchNodes(): HierarchyNode[] {
    const seen = new Set<string>(), found: HierarchyNode[] = []
    function visit(node: HierarchyNode, parent = '') {
      const key = node.codigo_peca ?? node.id
      const name = byCode(node.codigo_peca)?.name ?? (node.lado ? `${parent} · ${node.nome}` : node.nome)
      if (node.tipo === 'peca' && !seen.has(key) && fold(`${parent} ${name} ${node.codigo_peca ?? ''}`).includes(fold(query.trim()))) {
        seen.add(key); found.push({ ...node, nome: name })
      }
      node.itens?.forEach(child => visit(child, node.nome))
    }
    ;(tab==='mapa'?(regionRoot?[regionRoot]:[]):roots).forEach(node => visit(node))
    for (const item of tab==='mapa'?[]:catalog?.items ?? []) {
      const key = item.code ?? item.id
      if (item.kind === 'peca' && !seen.has(key) && fold(`${item.name} ${item.code ?? ''}`).includes(fold(query.trim()))) {
        seen.add(key); found.push({ id: item.id, tipo: 'peca', nome: item.name, codigo_peca: item.code ?? undefined })
      }
    }
    return found
  }
  const nodes = query.trim() ? searchNodes() : path.length ? path[path.length - 1].itens ?? [] : roots
  const searchField = <label className="piece-search"><Icon name="search" /><input aria-label="Buscar peça em todas as vistas" placeholder="Buscar peça…" value={query} onChange={e => { setQuery(e.target.value); setDiscPage(0) }} maxLength={150} /></label>
  function option(node: HierarchyNode, radial = false) {
    const group = node.tipo === 'grupo' || node.tipo === 'grupo_lados'
    const codes = node.tipo === 'acao_ambos' ? node.gera_codigos_peca ?? [] : node.codigo_peca ? [node.codigo_peca] : []
    const stats=groupSelection(node,validPieces,selectedCode)
    const available=codes.length>0&&codes.every(code=>validPieces.has(code))
    const selected=!group&&codes.length>0&&codes.every(selectedCode)
    const pending=nodeCodes(node,validPieces).some(code=>selectionState.intents.has(code))
    const position=radial?radialPosition(node,visibleNodes,path.at(-1),regionKey):null
    const mapLeaf=radial&&!group&&codes.length===1
    const Button=mapLeaf?MapPieceButton:'button'
    const present=codes.length>0&&codes.every(code=>workspace?.items.some(p=>p.pieceId===pieceIdentities.get(code)))
    const description=group?`${stats.count} de ${stats.total} peças habilitadas neste cenário`:node.tipo==='acao_ambos'?'Adicionar somente peças ausentes; não altera peças presentes':present?`Presente, ${selected?'habilitada':'desabilitada'} neste cenário. Abrir diagnóstico.`:'Adicionar peça. Para adicionar e abrir: mantenha pressionado, Shift+Enter ou botão direito.'
    return <Button key={node.id} className={radial ? 'disc-node' : undefined}
      style={position?{left:position.left+'%',top:position.top+'%'}:undefined} data-ring={position&&'inner'in position&&position.inner?'inner':'outer'} data-node-id={node.id}
      aria-label={node.nome} aria-description={radial?description:undefined} data-presence={present?'present':'absent'} data-selection-state={group||codes.length>1?stats.state:selected?'all':'none'} data-pending={pending} aria-pressed={!group&&codes.length?(codes.length>1&&stats.state==='partial'?'mixed':selected):undefined}
      disabled={pieceLocked || (group?stats.total===0:!available&&!present&&!codes.every(selectedCode))} {...(mapLeaf?{onActivate:()=>showNode(node),onOpen:()=>mapPiece(codes,true)}:{onClick:()=>showNode(node)})}
      title={radial?description+(pending?' — inclusão pendente de confirmação':''):group?`${stats.count} de ${stats.total} peças habilitadas neste cenário${pending?' — salvando':''}`:!available?'Peça inativa ou sem código cadastrado':pending?'Seleção pendente de confirmação':selected?'Selecionada':'Não selecionada'}>
      {group&&<span className="selection-indicator" aria-hidden="true"/>}<span>{radial?radialLabel(node.nome):node.nome}</span>{group && <span className={radial?'map-group-cue':undefined} aria-hidden="true">{radial?stats.count+'/'+stats.total+' ':''}›</span>}
    </Button>
  }
  const picker = <section className="piece-picker" aria-label="Selecionar peça">
    {searchField}
    <div className="commercial-toolbar"><button className="fh-filter" disabled={!path.length || baseBusy} onClick={() => { setPath(p => p.slice(0, -1)); setQuery(''); setDiscPage(0) }}>← Voltar nível</button><span>{path.map(node => node.nome).join(' / ') || 'Classificação funcional'}</span></div>
    <div className="piece-options">{nodes.map(node => option(node))}</div>{!nodes.length && <p>Nenhuma peça encontrada.</p>}
  </section>
  async function flag(scenario: Scenario, field: 'pieceFlags' | 'serviceFlags' | 'componentFlags', id: string, enabled: boolean) {
    await mutate(async()=> { await api(`/api/atendimentos/${atendimentoId}/cenarios/${scenario.id}`, {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:scenario.revision,[field]:{[id]:enabled}})}); await load() })
  }
  const active = scenarios.find(s=>s.id===scenarioId)
  const mapMarkup = useMemo(() => {
    return carMap.replace(/(<g data-region="([^"]+)"[^>]*>)([\s\S]*?)(<\/g>)/g, (_match, opening:string,region:string,body:string,closing:string)=>{
      const root=geographicRoots.find(r=>r.id===region)
      const stats=root?groupSelection(root,validPieces,selectedCode):{count:0,total:0,state:'none'}
      const pending=root?nodeCodes(root,validPieces).some(code=>selectionState.intents.has(code)):false
      const tag=opening.replace(/aria-label="([^"]+)"/,`aria-label="$1: ${stats.count} de ${stats.total} peças habilitadas neste cenário${pending?' — salvando':''}"`).slice(0,-1)+` data-selected="${stats.count>0}" data-selection-state="${stats.state}">`
      const xy=body.match(/<text x="([\d.]+)" y="([\d.]+)"/)
      const count=xy?`<tspan class="map-region-count" x="${xy[1]}" dy="1.3em" font-size="10">${stats.count}/${stats.total}</tspan>`:''
      return tag+body.replace('</text>',count+'</text>')+closing
    })
  },[geographicRoots,validPieces,selectedCode,selectionState.intents])
  const differs = (values: boolean[]) => values.some(value=>value!==values[0])
  const matrixValue = (scenarioId:string,lineId:string) => {const line=workspace?.calculations.find(c=>c.scenarioId===scenarioId)?.lines.find(l=>l.id===lineId);return line?.included?line.billing==='not_billed'?'Sem cobrança':money(line.total):'Não incluído'}
  const comparison = <div className="scenario-matrix" role="region" aria-label="Matriz de cenários" tabIndex={0}><table><thead><tr><th>Composição mestre</th>{scenarios.map(s=><th key={s.id}>{scenarioLabel(s)}</th>)}</tr></thead><tbody>{items.map(item=>{
    const parentDiff = differs(scenarios.map(s=>Boolean(s.pieceFlags[item.id])))
    const lines = item.services.filter(line=>!differences || differs(scenarios.map(s=>Boolean(s.pieceFlags[item.id] && s.serviceFlags[line.id]))))
    const components = (workspace?.components ?? []).filter(c=>c.pieceId===item.id).filter(c=>!differences || differs(scenarios.map(s=>Boolean(s.pieceFlags[item.id] && s.componentFlags[c.id]))))
    if (differences && !parentDiff && !lines.length && !components.length) return null
    return [<tr className="matrix-parent" key={item.id}><th>{byId(item.pieceId)?.name}</th>{scenarios.map(s=><td key={s.id}><input type="checkbox" aria-label={`${scenarioLabel(s)}: habilitar peça ${byId(item.pieceId)?.name}`} checked={Boolean(s.pieceFlags[item.id])} disabled={busy || refreshNeeded || scenarioGone} onChange={e=>flag(s,'pieceFlags',item.id,e.target.checked)} /></td>)}</tr>,...lines.map((line,index)=><tr key={line.id}><th>{byId(line.serviceId)?.name} · {byId(line.dimensionId)?.name ?? 'dimensão pendente'} · {line.quantity}<small>Lançamento {index+1} · {[byId(line.diagnosisId ?? item.diagnosisId)?.name,line.notes].filter(Boolean).join(' · ')}</small></th>{scenarios.map(s=><td key={s.id}><input type="checkbox" aria-label={`${scenarioLabel(s)}: habilitar serviço ${line.id}`} checked={Boolean(s.pieceFlags[item.id] && s.serviceFlags[line.id])} disabled={busy || refreshNeeded || scenarioGone || !s.pieceFlags[item.id]} onChange={e=>flag(s,'serviceFlags',line.id,e.target.checked)} />{!s.pieceFlags[item.id] && <small>Peça desmarcada</small>}<small>{matrixValue(s.id,line.id)}</small></td>)}</tr>),...components.map(component=><tr key={component.id}><th>{component.name} · {component.quantity}<small>Componente monetário · MR global</small></th>{scenarios.map(s=><td key={s.id}><input type="checkbox" aria-label={`${scenarioLabel(s)}: habilitar componente ${component.id}`} checked={Boolean(s.pieceFlags[item.id] && s.componentFlags[component.id])} disabled={busy || refreshNeeded || scenarioGone || !s.pieceFlags[item.id]} onChange={e=>flag(s,'componentFlags',component.id,e.target.checked)}/><small>{matrixValue(s.id,component.id)}</small></td>)}</tr>)]
  })}</tbody><tfoot>{(['serviceSubtotal','componentSubtotal','total','energy','days'] as const).map((field,i)=><tr key={field}><th>{['Serviços','Componentes','Total antes da negociação','Energia','Dias técnicos'][i]}</th>{scenarios.map(s=>{const c=workspace?.calculations.find(c=>c.scenarioId===s.id),value=c?.[field];return <td key={s.id}>{field==='energy'||field==='days'?value??'Indisponível':money(value)}</td>})}</tr>)}</tfoot></table></div>
  const calculation = workspace?.calculations.find(c => c.scenarioId === scenarioId)
  const mapSelecting = tab === 'mapa' && selecting && !draft && !matrix && !budget && !reauth && Boolean(catalog)
  const sheetSelecting=tab==='diagnosticos'&&selecting&&!screen&&!reauth&&Boolean(catalog)
  useEffect(() => {
    if (mapSelecting) document.querySelector<HTMLElement>('.map-piece-dialog [data-initial-focus]')?.focus()
  }, [path, discPage, mapSelecting])
  const selectionFeedback=<div className={'piece-selection-status'+(selectionBlocked?'':' selection-announcement')} role="status" id="piece-selection-status" aria-live="polite">{selectionSaving?'Salvando seleções…':selectionBlocked?'Seleções pendentes: confira o erro e escolha como recuperar.':''}</div>
  const feedback = <>
    {selectionFeedback}

    {failure && <p className="form-error" role="alert">{failure}</p>}{message && <p className="at-save-success selection-announcement" role="status">{message}</p>}
      {(refreshNeeded || failure) && <button className="fh-filter" disabled={busy} onClick={refresh}>{busy ? 'Atualizando…' : selectionBlocked?'Atualizar dados e retomar seleções':'Atualizar dados'}</button>}
      {selectionBlocked&&<button className="fh-filter" disabled={busy} onClick={discardSelections}>Descartar seleções pendentes e atualizar</button>}
      {failureDetails?.method && <details className="at-form-hint"><summary>Detalhes da falha</summary><p>{failureDetails.method} {failureDetails.endpoint} · {failureDetails.kind === 'network' ? 'Transporte sem resposta HTTP' : failureDetails.kind === 'response' ? 'Resposta não legível' : 'Resposta HTTP'}{failureDetails.status ? ` · HTTP ${failureDetails.status}` : ''}{failureDetails.elapsedMs !== undefined ? ` · ${failureDetails.elapsedMs} ms` : ''}{failureDetails.requestId ? ` · Referência ${failureDetails.requestId}` : ''}</p></details>}
  </>
  const page=mapPage(nodes,discPage,path.length<=1)
  const visibleNodes=page.nodes
  function openRegion(region: string) {
    const node=geographicRoots.find(r=>r.id===region)
    if(node){setQuick(null);mapOpener.current=`[data-region="${region}"]`;setRegionKey(region);setPath([node]);setQuery('');setDiscPage(0);setSelecting(true)}
  }
  const scenarioControl=<ScenarioMenu fullLabel={tab==='diagnosticos'&&!screen} scenarios={scenarios} selected={scenarioId} busy={busy || refreshNeeded} comparing={matrix} onSelect={chooseScenario} onAdd={addScenario} onDelete={deleteScenario} onCompare={()=>onView('comparacao')}/>
  const reviewRows=tab==='diagnosticos'?items.map(item=>{
    const piece=byId(item.pieceId)
    const included=piece?.code?selectedCode(piece.code):Boolean(active?.pieceFlags[item.id])
    const relatedComponents=workspace?.components.filter(c=>c.pieceId===item.id)??[]
    const pendingFields=piecePendingFields({...item,enabled:included,services:item.services.map(line=>({...line,enabled:Boolean(active?.serviceFlags[line.id])}))},
      relatedComponents.map(c=>({...c,enabled:Boolean(active?.componentFlags[c.id])})))
    return {item,included,relatedComponents,pendingFields}
  }):[]
  const started=reviewRows.some(({item,included})=>included&&fold(byId(item.pieceId)?.name??'').trim()!=='veiculo completo')
  const inclusionOpen=moreInclusion??!started
  const batchSelected=inclusionOpen&&paintRegions.some(Boolean)
  const paintGroups=[
    ['para_choque_dianteiro','para_lama_dianteiro__motorista','porta_dianteira__motorista','porta_traseira__motorista','caixa_de_ar__motorista','coluna_a__motorista','coluna_b__motorista','lateral_traseira__motorista','para_choque_traseiro','tampa_porta_malas','lateral_traseira__passageiro','coluna_b__passageiro','coluna_a__passageiro','caixa_de_ar__passageiro','porta_traseira__passageiro','porta_dianteira__passageiro','para_lama_dianteiro__passageiro','capo','teto_chapa'],
    ['interno_porta_dianteira__motorista','interno_porta_traseira__motorista','interno_porta_traseira__passageiro','interno_porta_dianteira__passageiro'],
    (catalog?.items??[]).filter(p=>p.code&&['interno_porta_malas','painel_lateral_interno','assoalho_porta_malas','bojo_estepe','cofre_motor_dianteiro'].includes(p.code.split('__')[0])).map(p=>p.code!)
  ]
  const paintDiagnosis=catalog?.items.find(p=>p.kind==='diagnostico'&&usable(p)&&fold(p.name).trim()==='pintura comprometida')
  const paintCodes=[...new Set(paintGroups.flatMap((codes,i)=>paintRegions[i]?codes:[]))].filter(code=>(catalog?.items??[]).some(p=>p.code===code&&p.kind==='peca'&&usable(p)&&!workspace?.items.some(item=>item.pieceId===p.id)))
  return <div className={'commercial-workspace'+(tab==='confirmacao'&&!versionId&&!production?' commercial-overview':'')}>{removal&&<RemovalConfirmation review={removal} onAnswer={answerRemoval}/>}{scenarioSlot && tab!=='resumo' && tab!=='diagnosticos' && tab!=='confirmacao' && createPortal(scenarioControl,scenarioSlot)}{tab==='resumo'&&!screen?<div className="detail-page data-page tab-surface">{data()}</div>:tab==='chat'&&!screen?<div className="chat-with-scenarios tab-surface">{(failure || scenarioGone)&&<div className="chat-commercial-alert">{feedback}{scenarioGone&&<p role="alert">Cenário anterior excluído. Selecione um cenário no menu para continuar.</p>}</div>}{reauth&&<div className="commercial-reauth"><p>Entre novamente. Os campos em edição foram preservados.</p><Login session={{authenticated:false,configured:true}} error="" refresh={()=>{}} onSession={()=>setReauth(false)}/></div>}{chat}</div>:<div className={`detail-page commercial-page ${screen?'internal-page':'tab-surface'} ${tab === 'mapa' && !screen ? 'map-page' : ''}`}>

    <div className="diagnostics-body" ref={body} onScroll={e=>{if(loaded)scrollPositions.set(viewKey,{top:e.currentTarget.scrollTop,left:0})}}>
      {scenarioGone && <p className="form-error" role="alert">O cenário anterior foi excluído. Seus campos locais foram preservados. Selecione um cenário no menu superior antes de continuar.</p>}
      {reauth && <div className="commercial-reauth"><p>Entre novamente. Os campos em edição foram preservados.</p><Login session={{ authenticated: false, configured: true }} error="" refresh={() => {}} onSession={() => setReauth(false)} /></div>}
      {!mapSelecting && !sheetSelecting && feedback}
      {production ? <ProductionPanel at={atendimentoId} onBusy={onManagerBusy} onAuthRequired={()=>setReauth(true)} onOpenBudget={id=>onView('orcamentos',id)} onScheduleSaved={onScheduleSaved} onExperienceScheduled={setScheduledExperience}/> : !catalog ? <p className="at-form-hint">{failure ? 'A seleção ficará disponível após atualizar os dados.' : 'Carregando catálogos e diagnósticos…'}</p> : budget && workspace ? (tab==='confirmacao'&&!versionId?data(<BudgetPanel hideSchedule key={scenarioId} inConfirmation={tab==='confirmacao'} at={atendimentoId} refresh={emissionRevision} onScheduleSaved={onScheduleSaved} onBusy={onManagerBusy} onAuthRequired={()=>setReauth(true)} externalBusy={busy || refreshNeeded || scenarioGone} versionId={versionId} onOpenProduction={()=>onView('experiencia')} onOpenVersion={id=>onView('orcamentos',id)} onTitle={onTitle}/>):<BudgetPanel key={scenarioId} inConfirmation={tab==='confirmacao'} at={atendimentoId} refresh={emissionRevision} onScheduleSaved={onScheduleSaved} onBusy={onManagerBusy} onAuthRequired={()=>setReauth(true)} externalBusy={busy || refreshNeeded || scenarioGone} versionId={versionId} onOpenProduction={()=>onView('experiencia')} onOpenVersion={id=>onView('orcamentos',id)} onTitle={onTitle}/>) : matrix ? <><label className="commercial-check"><input type="checkbox" checked={differences} onChange={e=>setDifferences(e.target.checked)} /> Só diferenças</label>{comparison}</> : draft && workspace ? <><DiagnosisEditor initialNoteOpen={noteEntry===draft.id} headerSlot={pieceHeaderSlot} noteSlot={diagnosisNoteSlot} pricingConfiguration={pricingConfiguration} key={draft.id+':'+scenarioId} initial={draft} workspace={workspace} catalog={catalog.items} onDirty={onManagerDirty} onBusy={onManagerBusy} onSync={()=>load()} onAuthRequired={()=>setReauth(true)} onCalculationState={setCalculationState} parameterState={parameterState}/></> : screen==='peca'?<p role="alert">A peça não está disponível neste Atendimento. Use Voltar para retornar.</p> : <>
        {tab === 'mapa' ? <div className="map-stage" ref={mapStage}>

          <div className="interactive-map" onClick={event => {
            const region = (event.target as Element).closest('[data-region]')?.getAttribute('data-region')
            if (region) openRegion(region)
          }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { const region = (event.target as Element).closest('[data-region]')?.getAttribute('data-region'); if (region) { event.preventDefault(); openRegion(region) } } }} dangerouslySetInnerHTML={{ __html: mapMarkup }} />
          {mapSelecting && <PieceDialog closeOutsideDisk busy={baseBusy} onClose={() => {setQuick(null);setSelecting(false)}} returnFocus={returnMapFocus}>
            
            {feedback}
            <div className="disc-wrap" data-region-key={regionKey} data-depth={path.length}>
              <strong className="disc-name">{path.at(-1)?.nome??'Regiões'}</strong>
              <div className="disc-ring piece-options" data-count={visibleNodes.length}>{visibleNodes.map(node=>option(node,true))}</div>
              <button className="disc-center" data-initial-focus disabled={baseBusy} aria-label={path.length>1?'Voltar ao nível anterior':'Fechar seleção central'} onClick={()=>{if(quick||quickBusy)return;if(path.length>1){setPath(p=>p.slice(0,-1));setDiscPage(0)}else setSelecting(false)}}>{path.length>1?'←':'×'}</button>
            </div>
            {quick&&<section className="map-quick-shade" role="dialog" aria-label="Diagnóstico rápido" aria-modal="true" onClick={e=>e.stopPropagation()}>
              <div className="map-quick-card">
                <h2>{byCode(quick.code)?.name??'Peça'}</h2>
                <label>Diagnóstico<select autoFocus aria-label="Diagnóstico rápido" value={quick.diagnosis} disabled={quickBusy} onChange={e=>setQuick(q=>q?{...q,diagnosis:e.target.value}:q)}><option value="">Selecionar…</option>{catalog.items.filter(item=>item.kind==='diagnostico'&&(item.active||item.id===quick.diagnosis)).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label>Intensidade<select aria-label="Intensidade rápida" value={quick.intensity??''} disabled={quickBusy} onChange={e=>setQuick(q=>q?{...q,intensity:e.target.value?e.target.value as DiagnosisIntensity:null}:q)}><option value="">Selecionar…</option><option value="leve">Leve</option><option value="moderado">Moderado</option><option value="severo">Severo</option></select></label>
                {quickError&&<p role="alert">{quickError}</p>}
                <div className="map-quick-actions"><button type="button" disabled={quickBusy} onClick={()=>{setQuick(null);setQuickError('')}}>Cancelar</button><button type="button" disabled={quickBusy||!quick.diagnosis||!quick.intensity||refreshNeeded} onClick={()=>void confirmQuick()}>{quickBusy?'Salvando…':'Confirmar'}</button></div>
              </div>
            </section>}
            {page.pages>1&&<button className="disc-more" disabled={baseBusy} onClick={()=>{setQuick(null);setDiscPage((page.page+1)%page.pages)}}>{page.page+1<page.pages?'Ver mais opções':'Voltar ao início'}</button>}
          </PieceDialog>}
        </div> : <>
          <div className="diagnosis-heading"><h1>Diagnósticos</h1><span>{items.length} peça{items.length !== 1 ? 's' : ''}</span>{scenarioControl}</div>
          <div className="diagnosis-list">{reviewRows.map(({item,included,relatedComponents,pendingFields}) => {
            const components=relatedComponents.length
            const name=byId(item.pieceId)?.name??'Peça'
            const summaryLabel=diagnosisListLabel(name,byId(item.diagnosisId)?.name??null,item.intensity)
            const enabledServices=included?item.services.filter(service=>Boolean(active?.serviceFlags[service.id])).length:0
            const enabledComponents=included?relatedComponents.filter(component=>Boolean(active?.componentFlags[component.id])).length:0
            const categoryTotals=workspace?.pieceCategoryTotals?.[scenarioId]?.[item.id]
            const totalsPending=selectionSaving||selectionBlocked||refreshNeeded||scenarioGone||parameterState!=='current'||editorDirty||financeDirty
            const serviceAmount=totalsPending?'Calculando…':!categoryTotals?'Valor indisponível':categoryTotals.serviceTotal===null?'Configuração pendente':categoryTotals.servicesNonBillableOnly?'Sem cobrança':money(categoryTotals.serviceTotal)
            const componentAmount=totalsPending?'Calculando…':!categoryTotals?'Valor indisponível':categoryTotals.componentTotal===null?'Configuração pendente':money(categoryTotals.componentTotal)
            const remove=()=>{const code=byId(item.pieceId)?.code;if(code&&workspace)void selectionQueue.enqueueRemoval([code],workspace,pieceIdentities)}
            return <DiagnosisSwipeRow key={item.id} name={name} revealed={revealedPiece===item.id} onReveal={open=>setRevealedPiece(open?item.id:null)} onRemove={remove} disabled={busy||pieceLocked}><article className={`diagnosis-card diagnosis-row ${included ? '' : 'excluded'}`} key={item.id}>
              <button type="button" role="switch" className="piece-inclusion-toggle" aria-label={`Habilitar peça ${byId(item.pieceId)?.name} neste cenário`} aria-checked={byId(item.pieceId)?.code?selectedCode(byId(item.pieceId)!.code!):included} aria-describedby="piece-selection-status" data-pending={selectionState.intents.has(byId(item.pieceId)?.code??'')} disabled={pieceLocked||!active||!byId(item.pieceId)||(!included&&!usable(byId(item.pieceId)!))} onClick={()=>{const code=byId(item.pieceId)?.code;if(code)select([code])}}><ApprovedIcon name={(byId(item.pieceId)?.code?selectedCode(byId(item.pieceId)!.code!):included)?'toggle':'off'}/></button>
              <button className="diagnosis-open" disabled={busy} onClick={() => {if(selectionQueue.status==='idle'){setNoteEntry(null);onView('peca',item.id);setMessage('')}}}><span className="diagnosis-text"><span className="diagnosis-title"><strong>{summaryLabel.piece}:</strong> <span>{summaryLabel.diagnosis}</span></span>{pendingFields.length>0&&<span className="diagnosis-pending-indicator">{pendingFields.length} pendência(s): {pendingFields[0]?.label}{pendingFields.length>1?' e outras':''}</span>}<span className="diagnosis-category-summary"><span aria-label={`Serviços ${enabledServices} de ${item.services.length}; ${serviceAmount}`}><Icon name="service" /> {enabledServices}/{item.services.length} · {serviceAmount}</span><span aria-label={`Componentes ${enabledComponents} de ${components}; ${componentAmount}`}><Icon name="component" /> {enabledComponents}/{components} · {componentAmount}</span><span className="sr-only">{included?'Habilitada':'Desabilitada'} neste cenário</span></span></span><strong className="piece-total">{selectionSaving?'Calculando…':selectionBlocked?'Não atualizado':calculation?.pieceTotals?.find(p=>p.pieceId===item.id)?.total==null?'—':calculation.pieceTotals.find(p=>p.pieceId===item.id)?.nonBillableOnly?'Sem cobrança':money(calculation.pieceTotals.find(p=>p.pieceId===item.id)!.total)}</strong></button>
              <button type="button" className="piece-list-note" aria-label={`Anotação da peça ${name}${item.notes.trim()?", possui anotação":""}`} disabled={busy||pieceLocked} onClick={()=>{if(selectionQueue.status==='idle'){setNoteEntry(item.id);onView('peca',item.id);setMessage('')}}}><ApprovedIcon name={item.notes.trim()?'note-filled':'note'}/></button><button type="button" className="piece-delete" aria-label={`Excluir peça ${byId(item.pieceId)?.name} de todos os cenários`} disabled={busy||pieceLocked} onClick={remove}><ApprovedIcon name="trash"/></button>
            </article></DiagnosisSwipeRow>
          })}</div>
          <section className="diagnosis-inclusion-footer">
            <div className="diagnosis-inclusion-menu" hidden={!inclusionOpen}>
              <strong>Pintura completa</strong>
              {['Pintura externa','Interno das portas','Interno veicular'].map((label,i)=><button type="button" key={label} disabled={busy||pieceLocked} aria-pressed={paintRegions[i]} onClick={()=>setPaintRegions(old=>old.map((v,j)=>i===j?!v:v))}>{label}<span aria-hidden="true">{paintRegions[i]?'✓':'○'}</span></button>)}
              {batchSelected&&!paintDiagnosis&&<p role="alert">Condição Pintura comprometida indisponível no catálogo.</p>}{batchSelected&&<details><summary>{paintCodes.length} peças novas · conferir lista</summary><ul>{paintCodes.map(code=><li key={code}>{catalog.items.find(p=>p.code===code)?.name}</li>)}</ul></details>}
              {workspace&&<GuidedMap key={scenarioId} catalog={catalog.items} items={workspace.items} disabled={busy||pieceLocked||selectionQueue.status!=="idle"} choose={code=>mapPiece([code])}/>}
            </div>
            <div className="diagnosis-split-action">
              <button type="button" ref={sheetOpener} aria-haspopup={batchSelected?undefined:"dialog"} disabled={baseBusy||pieceLocked||(batchSelected&&(!paintCodes.length||!paintDiagnosis||busy||selectionQueue.status!=="idle"))} onClick={()=>{if(batchSelected){if(!workspace||!paintDiagnosis)return;void selectionQueue.enqueue(paintCodes,true,workspace,pieceIdentities,{initialDiagnosisId:paintDiagnosis.id,initialIntensity:'moderado'});setPaintRegions([false,false,false]);setMoreInclusion(false);return}if(!selecting){setPath([]);setQuery('');setDiscPage(0)}setSelecting(v=>!v)}}>{batchSelected?'Adicionar selecionadas':'Adicionar peça'}</button>
              <button type="button" aria-label="Outras formas de inclusão" aria-expanded={inclusionOpen} onClick={()=>{setMoreInclusion(!inclusionOpen);if(inclusionOpen)setPaintRegions([false,false,false])}}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d={inclusionOpen?"m6 9 6 6 6-6":"m6 15 6-6 6 6"}/></svg></button>
            </div>
          </section>
          {sheetSelecting&&<PieceSheet busy={baseBusy} onClose={()=>setSelecting(false)} returnFocus={returnSheetFocus}>{feedback}{picker}</PieceSheet>}

        </>}
      </>}
    </div>
  </div>}{workspace && !matrix && !production && (!budget||!versionId) && <FinancialPanel showEmit={Boolean(emitSlot)} emitSlot={emitSlot} emissionBlocked={emissionBlocked} onEmitted={()=>setEmissionRevision(v=>v+1)} onConfiguration={setPricingConfiguration} parameterState={parameterState} onParameterState={setParameterState} calculationState={refreshNeeded||scenarioGone||selectionBlocked||calculationState==='error'?'error':calculationState==='incomplete'?'incomplete':localBusy||editorBusy||selectionSaving?'pending':calculationState} at={atendimentoId} workspace={workspace} state={dealState} onState={setDealState} negotiationPending={negotiationDirty||dealSaving} negotiationInputBusy={localBusy||editorBusy||editorDirty||selectionSaving||selectionBlocked||refreshNeeded||scenarioGone} negotiationSaveError={dealSaveError} onRetryNegotiation={()=>{void (async()=>{
    try{
      const refreshed=await load(undefined,workspace.selectedId)
      if(!refreshed)throw new Error('Leitura não confirmada.')
      const remote=refreshed.scenarios.find(v=>v.id===workspace.selectedId)?.negotiationDraft
      if(remote&&JSON.stringify(remote)===draftSignature){
        dealSavedRef.current={scenarioId:workspace.selectedId,signature:draftSignature}
        setDealSaved(dealSavedRef.current)
        setDealSaveError('')
      }else{setDealSaveError('');setDealRetry(v=>v+1)}
    }catch(cause){setDealSaveError('A conferência do rascunho falhou. Dados digitados preservados. '+(cause as Error).message)}
   })()}} fresh={previewFresh} onSync={()=>load()} onBusy={onFinanceBusy} onDirty={onFinanceDirty} externalBusy={localBusy||editorBusy||editorDirty||selectionSaving||selectionBlocked||refreshNeeded||scenarioGone||dealSaving}/>}</div>

}

export function CatalogManager({ catalog, onChanged, onDirty, onBusy, onAuthRequired }: {
  catalog: CatalogResponse; onChanged: () => Promise<void>; onDirty: (value: boolean) => void; onBusy: (value: boolean) => void; onAuthRequired: () => void
}) {
  const [kind, setKind] = useState<CatalogKind>('peca'), [query, setQuery] = useState('')
  const [old, setOld] = useState<CatalogItem | null>(null), [form, setForm] = useState(false)
  const [name, setName] = useState(''), [code, setCode] = useState(''), [serviceId, setServiceId] = useState('')
  const [active, setActive] = useState(true)
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [history, setHistory] = useState<{ revision: number; changedAt: string }[]>([])
  const dirty = form && (name !== (old?.name ?? '') || code !== (old?.code ?? '') || active !== (old?.active ?? true) || serviceId !== (old?.serviceId ?? ''))
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  useEffect(() => () => { onDirty(false); onBusy(false) }, [onDirty, onBusy])
  async function refreshCatalogs() {
    if (busy) return
    setBusy(true); onBusy(true); setFailure('')
    try { await onChanged() }
    catch (cause) { setFailure((cause as Error).message); if ((cause as RequestFailure).status === 401) onAuthRequired() }
    finally { setBusy(false); onBusy(false) }
  }
  function edit(item: CatalogItem | null) {
    setOld(item); setForm(true); setName(item?.name ?? ''); setCode(item?.code ?? ''); setServiceId(item?.serviceId ?? ''); setActive(item?.active ?? true); setFailure(''); setHistory([])
  }
  return <section aria-label="Manutenção de catálogos"><p className="at-form-hint">Catálogo único. Itens ativos e identificados ficam disponíveis imediatamente. Nenhum preço ou fator é criado aqui.</p>
    {failure && <p className="form-error" role="alert">{failure}</p>}
    {form ? <form aria-label="Editar catálogo" onSubmit={async event => {
      event.preventDefault(); if (busy) return
      setBusy(true); onBusy(true); setFailure('')
      try {
        await api(old ? `/api/catalogos/${encodeURIComponent(old.id)}` : '/api/catalogos', { method: old ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(old ? { revision: old.revision, name, active } : { kind, name, ...(kind === 'peca' ? { code } : {}), ...(kind === 'dimensao' ? { serviceId } : {}) }) })
        onDirty(false); setForm(false); await onChanged()
      } catch (cause) { setFailure((cause as Error).message); if ((cause as RequestFailure).status === 401) onAuthRequired() }
      finally { setBusy(false); onBusy(false) }
    }}><fieldset disabled={busy}>
      <h2>{kindNames[kind]} · {old ? 'Editar' : 'Novo cadastro'}</h2>
      <label className="at-field">Nome do catálogo<input autoFocus required maxLength={250} value={name} onChange={e => setName(e.target.value)} /></label>
      {kind === 'peca' && <label className="at-field">Código da peça<input aria-label="Código da peça" required maxLength={150} readOnly={Boolean(old)} value={code} onChange={e => setCode(e.target.value)} /><small>{old ? 'Código preservado como identidade física.' : 'Informe o código real que identifica a peça.'}</small></label>}
      {kind === 'dimensao' && <label className="at-field">Serviço da dimensão<select aria-label="Serviço da dimensão" required disabled={Boolean(old)} value={serviceId} onChange={e => setServiceId(e.target.value)}><option value="">Selecionar serviço</option>{catalog.items.filter(item => item.kind === 'servico' && (usable(item) || item.id === serviceId)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      {old && <><label className="commercial-check"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Ativo para novas seleções</label><p className="at-form-hint">Revisão {old.revision} · {new Date(old.updatedAt).toLocaleString('pt-BR')}</p></>}
      <div className="commercial-toolbar"><button type="button" className="fh-filter" onClick={() => { if (!dirty || window.confirm('Há alterações não salvas. Deseja descartá-las?')) { setForm(false); onDirty(false); void refreshCatalogs() } }}>Cancelar edição</button><button className="primary-btn" type="submit">{busy ? 'Salvando…' : 'Salvar catálogo'}</button></div>
      {old && <button type="button" className="codex-add" onClick={async () => { try { setHistory(await api(`/api/catalogos/${encodeURIComponent(old.id)}/historico`)) } catch (cause) { setFailure((cause as Error).message) } }}>Ver histórico de alterações</button>}
      {history.map(entry => <p className="at-form-hint" key={entry.revision}>Revisão {entry.revision} · {new Date(entry.changedAt).toLocaleString('pt-BR')}</p>)}
    </fieldset></form> : <>
      <label className="at-field">Tipo de catálogo<select aria-label="Tipo de catálogo" value={kind} onChange={e => setKind(e.target.value as CatalogKind)}>{Object.entries(kindNames).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label className="at-field">Buscar no catálogo<input value={query} onChange={e => setQuery(e.target.value)} maxLength={150} /></label>
      <div className="commercial-toolbar"><button className="fh-filter" disabled={busy} onClick={() => edit(null)}>+ Novo cadastro</button><button className="fh-filter" disabled={busy} onClick={refreshCatalogs}>Atualizar catálogos</button></div>
      {catalog.items.filter(item => item.kind === kind && fold(`${item.name} ${item.code ?? ''}`).includes(fold(query))).map(item => <button className="catalog-row" key={item.id} disabled={busy} onClick={() => edit(item)}><strong>{item.name}</strong><small>{stateLabel(item)} · {item.code ?? kindNames[item.kind]}</small></button>)}
      {!catalog.items.some(item => item.kind === kind) && <p className="at-form-hint">Catálogo vazio. Aguarda dados próprios da FUNIX.</p>}
    </>}
  </section>
}
