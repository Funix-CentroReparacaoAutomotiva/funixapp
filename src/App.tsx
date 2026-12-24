import {formatPhoneDisplay} from './phone-mask'
import {ApprovedIcon} from './ApprovedIcon'
import Workshop, { WorkshopPhaseSettings } from './erp/Workshop'
import WorkshopExperience, { experienceTab } from './erp/WorkshopExperience'
import { workshopPhases } from '../shared/erp'
import type { ProductionOverview } from '../shared/production'
import Sales, { SalesSettings, SalesRecord } from './erp/Sales'
import { SalesActions } from './erp/SalesActions'
import Stock from './erp/Stock'
import Tasks from './erp/Tasks'
import Experiences from './erp/Experiences'
import VisualManagement from './erp/VisualManagement'
import { WorkspaceDialog, WorkspaceIcon, WorkspacePages, WorkspaceSidebar, WorkspaceTabs } from './erp/Navigation'
import { TaskCenter } from './erp/TaskCenter'
import { TaskRecordContext } from './erp/task-record'
import { erpRoute, modules, preferredPage, rememberPage, salesExperienceId, salesExperiencePath, workshopExperienceId, workshopExperiencePath, workspaceFor } from './erp/navigation'
import {ConversationContext} from './chat/ConversationContext'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {flushSync}from'react-dom'
import { ATENDIMENTO_STAGES } from '../shared/contracts'
import type { Atendimento, AtendimentoList } from '../shared/contracts'
import { api } from './api'
import type { RequestFailure, Session } from './api'
import { AtendimentoForm } from './AtendimentoForm'
import { Login, Notice, RecordButton } from './ui'
import { SettingsPage } from './SettingsPage'
import { UpdatesPage } from './UpdatesPage'
import { FinancePage } from './FinancePage'
import { OperationPanel } from './OperationPanel'
import{VoiceCopilot}from'./VoiceCopilot'
import type{VoiceCaptureContext}from'../shared/voice-input'
import { CommercialPanel } from './CommercialPanel'
import { CiliaValidationCenter } from './CiliaValidationCenter'
import {detailScreen,parentDetail,swipeTab,isTabSwipe} from './detail-navigation'
import type {DetailScreen} from './detail-navigation'
import { ChatPanel } from './chat/ChatPanel'
import { EvolutionConversationReader } from './chat/EvolutionConversationReader'
import './App.css'
import './footer-copilot.css'

type Area = 'conversas' | 'funil' | 'atualizacoes' | 'configuracoes' | 'financeiro' | 'operacao'
type Route = { path: string; search: string }
type Editor = { record?: Atendimento }
const readRoute = (): Route => ({ path: window.location.pathname, search: window.location.search })
function vehicleLabel(record: Atendimento) { return record.vehicle || [record.brand, record.model].filter(Boolean).join(' ') }

function App() {
  const [route, setRoute] = useState(() => {
    const destination = window.location.pathname === '/' ? preferredPage() + window.location.search : window.location.href
    window.history.replaceState({...window.history.state,funixIndex:window.history.state?.funixIndex??0},'',destination)
    return readRoute()
  })
  const routeRef = useRef(route), historyState = useRef(window.history.state), restoringHistory = useRef(false)
  const params = new URLSearchParams(route.search)
  const erp = erpRoute(route.path)
  const module = workspaceFor(route.path) ?? workspaceFor(String(window.history.state?.returnTo ?? '').split('?')[0] ?? '') ??
    workspaceFor(preferredPage()) ?? modules[0]
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const journeyTasks=useRef<(()=>void)|null>(null)
  const [taskRecord, setTaskRecord] = useState('')
  const [dashboardQuery,setDashboardQuery]=useState('')
  useEffect(() => { rememberPage(route.path) }, [route.path])
  const isFinance = route.path === '/financeiro', isOperation = route.path === '/operacao'
  const area: Area = isFinance ? 'financeiro' : isOperation ? 'operacao' : (route.path === '/configuracoes' || route.path === '/gestao/configuracoes') ? 'configuracoes' : route.path === '/conversas' ? 'conversas' : route.path === '/atualizacoes' ? 'atualizacoes' : 'funil'
  const mode = params.get('modo') === 'lista' ? 'lista' : 'quadro', query = params.get('q') || ''
  const isDetail = /^\/atendimentos\/[^/]+$/.test(route.path), detailId = isDetail ? route.path.split('/')[2] : ''
  const salesId=salesExperienceId(route.path),workshopId=workshopExperienceId(route.path),experienceId=salesId??workshopId,isRecordContext=isDetail||Boolean(experienceId)
  const workshopDiagnosis=isDetail&&window.history.state?.workshopDiagnostic===true&&Boolean(workshopExperienceId(String(window.history.state?.returnTo??'').split('?')[0]??''))
  const yardPhase=workshopPhases.find(item=>item.id===params.get('fase'))?.id??null
  const removedRoute = route.path.startsWith('/veiculos') || route.path.startsWith('/experiencias')
  // Mapa descontinuado na interface; componentes preservados para eventual reativação.
  const requestedTab=params.get('aba')||'chat'
  const tab = requestedTab==='mapa'?'diagnosticos':['chat','diagnosticos','resumo','confirmacao'].includes(requestedTab)?requestedTab:'chat'
  const explicitScreen=isDetail?detailScreen(route.search):null
  const screen=explicitScreen??(isDetail&&tab==='confirmacao'?'orcamentos':null)
  const commercialSummary=isDetail&&tab==='resumo'&&!screen
  const internalScreen=Boolean(explicitScreen&&(explicitScreen!=='orcamentos'||params.has('versao')))
  const quoteWorkspace=!commercialSummary&&!screen&&tab==='diagnosticos'
  const confirmation=screen==='orcamentos'&&!params.has('versao')
  useEffect(()=>{if(isDetail&&requestedTab==='mapa'){const next=new URLSearchParams(window.location.search);next.set('aba','diagnosticos');window.history.replaceState(window.history.state,'',window.location.pathname+'?'+next);setRoute(readRoute())}},[isDetail,requestedTab])
  const [contextTitle,setContextTitle]=useState<{key:string;title:string}|null>(null)
  const key = query, routeKey = route.path + route.search
  const onContextTitle=useCallback((title:string)=>setContextTitle({key:routeKey,title}),[routeKey])
  const mapClickUntil=useRef(0)
  const tabTransition=useRef<ViewTransition|null>(null)
  const touch=useRef<{x:number;y:number;time:number}|null>(null)
  const [session, setSession] = useState<Session | null>(null), [sessionError, setSessionError] = useState(''), [sessionVersion, setSessionVersion] = useState(0)
  const [storedList, setList] = useState<AtendimentoList | null>(null), [listKey, setListKey] = useState('')
  const [storedRecord, setRecord] = useState<Atendimento | null>(null)
  const list = listKey === key ? storedList : null
  const record = storedRecord?.id === detailId ? storedRecord : null
  const [failure, setFailure] = useState(''), [loading, setLoading] = useState(false), [loadingMore, setLoadingMore] = useState(false), [reload, setReload] = useState(0)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [copilotOpen, setCopilotOpen] = useState(false), [editor, setEditor] = useState<Editor | null>(null), [savedMessage, setSavedMessage] = useState('')
  const [chatContextVersion,setChatContextVersion]=useState(0)
  const [chatDrafts]=useState(()=>new Map<string,string>())
  const [commercialVersion, setCommercialVersion] = useState(0)
  const [voiceRefreshVersion,setVoiceRefreshVersion] = useState(0)
  const[voiceContext,setVoiceContext]=useState<VoiceCaptureContext|null>(null)
  const[voiceCaptureBlocked,setVoiceCaptureBlocked]=useState(false)
  const[voiceReviewActive,setVoiceReviewActive]=useState(false)
  const [scenarioContext] = useState(() => new Map<string,string>())
  const dirty = useRef(false), negotiationDirty = useRef(false), saving = useRef(false), commercialDirty=useRef(false), commercialBusy=useRef(false)
  const [diagnosisNoteSlot,setDiagnosisNoteSlot]=useState<HTMLElement|null>(null)
  const [pieceHeaderSlot,setPieceHeaderSlot]=useState<HTMLDivElement|null>(null)
  const [emitSlot,setEmitSlot]=useState<HTMLSpanElement|null>(null)
  const [recordEditBlocked,setRecordEditBlocked]=useState(false)
  const [scenarioSlot, setScenarioSlot] = useState<HTMLDivElement | null>(null)
  const viewport = useRef<HTMLDivElement>(null), board = useRef<HTMLDivElement>(null), modal = useRef<HTMLDivElement>(null)
  const [positions] = useState(() => new Map<string, { top: number; left: number }>())
  const cache = useRef(new Map<string, AtendimentoList>())
  const pageRequest = useRef<AbortController | null>(null)
  const currentKey = useRef(key)
  useLayoutEffect(() => { currentKey.current = key; routeRef.current = route; historyState.current=window.history.state }, [key, route])
  const onDirty = useCallback((value: boolean) => { dirty.current = value;setRecordEditBlocked(value||saving.current) }, [])
  const onBusy = useCallback((value: boolean) => { saving.current = value;setRecordEditBlocked(value||dirty.current) }, [])
  const onCommercialDirty=useCallback((v:boolean)=>{commercialDirty.current=v},[])
  const onCommercialBusy=useCallback((v:boolean)=>{commercialBusy.current=v},[])
  const onNegotiationDirty = useCallback((value: boolean) => { negotiationDirty.current = value;setVoiceCaptureBlocked(value) }, [])
  function canLeaveEditor(preserveNegotiation = false) {
    if (saving.current||commercialBusy.current) return false
    if ((dirty.current || commercialDirty.current || (!preserveNegotiation && negotiationDirty.current)) && !window.confirm('Há alterações não salvas. Deseja descartá-las?')) return false
    if (dirty.current || commercialDirty.current || (!preserveNegotiation && negotiationDirty.current)) { setCommercialVersion(value => value + 1); negotiationDirty.current = false }
    if (editor?.record && dirty.current) setReload(value => value + 1)
    dirty.current = false;setRecordEditBlocked(false); commercialDirty.current=false; setEditor(null); return true
  }
  function navigate(href: string, replace = false, state?: unknown) {
    const target=new URL(href,window.location.origin)
    if(isDetail&&target.pathname===route.path&&params.has('cenario')&&!target.searchParams.has('cenario')){
      target.searchParams.set('cenario',scenarioContext.get(detailId)??params.get('cenario')!)
      href=target.pathname+target.search+target.hash
    }
    if (query && !salesExperienceId(target.pathname) && target.pathname !== route.path && workspaceFor(route.path)?.id === 'vendas' &&
        workspaceFor(target.pathname)?.id === 'vendas' && !target.searchParams.has('q')) {
      target.searchParams.set('q',query)
      href=target.pathname+target.search+target.hash
    }
    if (!canLeaveEditor(isDetail && target.pathname===route.path)) return false
    const index=historyState.current?.funixIndex??0
    const nextState={...(state??window.history.state),funixIndex:replace?index:index+1}
    if (replace) window.history.replaceState(nextState, '', href)
    else window.history.pushState(nextState, '', href)
    historyState.current=nextState
    const nextRoute=readRoute(),nextTab=new URLSearchParams(nextRoute.search).get('aba')??'chat'
    const tabs=['resumo','chat','diagnosticos','confirmacao'],animated=isDetail&&!internalScreen&&tabs.includes(nextTab)&&nextRoute.path===route.path&&nextTab!==tab&&nextTab!=='resumo'&&tab!=='resumo'&&!new URLSearchParams(nextRoute.search).has('tela')&&!matchMedia('(prefers-reduced-motion: reduce)').matches
    const update=()=>{if(window.location.pathname!==nextRoute.path||window.location.search!==nextRoute.search)return;setRoute(nextRoute);setSavedMessage('')}
    tabTransition.current?.skipTransition()
    if(animated&&document.startViewTransition){
      document.documentElement.setAttribute('data-tab-direction',tabs.indexOf(nextTab)>tabs.indexOf(tab)?'forward':'back')
      const transition=document.startViewTransition(()=>flushSync(update));tabTransition.current=transition
      void transition.ready.catch(()=>{}) // Superseded navigation intentionally skips the animation.
      void transition.finished.catch(()=>{}).finally(()=>{if(tabTransition.current===transition)tabTransition.current=null})
    }else update()
    return true
  }
  function updateParams(values: Record<string, string>) {
    const next = new URLSearchParams(route.search)
    Object.entries(values).forEach(([name, value]) => value ? next.set(name, value) : next.delete(name))
    navigate(`${route.path}${next.size ? '?' + next.toString() : ''}`, true)
  }
  function openRecord(item: Atendimento) {
    const returnTo = isDetail ? window.history.state?.returnTo : routeKey
    navigate(`/atendimentos/${encodeURIComponent(item.id)}?aba=chat`, false, { returnTo })
    setCopilotOpen(false)
  }
  function openCommercial(id:string) {
    const returnTo=isDetail?window.history.state?.returnTo||'/vendas/funil':window.location.pathname+window.location.search
    if(navigate('/atendimentos/'+encodeURIComponent(id)+'?comercial=1&aba=resumo',false,{returnTo}))setCopilotOpen(false)
  }
  function openSalesExperience(id:string,componentKey?:string) {
    const search=new URLSearchParams({aba:componentKey?'componentes':'dados'})
    if(componentKey)search.set('componente',componentKey)
    return navigate(salesExperiencePath(id)+'?'+search,false,{returnTo:routeKey})
  }
  function openComplement(id:string) {
    return navigate(salesExperiencePath(id)+'?aba=orcamentos',false,{returnTo:routeKey})
  }
  function openView(next:DetailScreen,id?:string) {
    const values=new URLSearchParams(route.search)
    if(next==='experiencia'||next==='orcamentos')values.set('aba','confirmacao')
    values.set('tela',next);values.delete('peca');values.delete('versao')
    if(next==='peca'&&id)values.set('peca',id)
    if(next==='orcamentos'&&id)values.set('versao',id)
    return navigate(route.path+'?'+values,false,{...window.history.state,detailParent:routeKey})
  }
  function goBack() {
    if(internalScreen){
      if(workshopDiagnosis&&!window.history.state?.detailParent){navigate(window.history.state.returnTo,true,{returnTo:window.history.state?.workshopParent??'/oficina/patio'});return}
      if(window.history.state?.detailParent && historyState.current?.funixIndex>0)window.history.back()
      else if(salesExperienceId(String(window.history.state?.returnTo??'').split('?')[0]??''))navigate(window.history.state.returnTo,true)
      else {const search=parentDetail(route.search);navigate(route.path+(search?'?'+search:''),true)}
      return
    }
    if (!canLeaveEditor()) return
    if(workshopDiagnosis){navigate(window.history.state.returnTo,true,{returnTo:window.history.state?.workshopParent??'/oficina/patio'});return}
    navigate(window.history.state?.returnTo||preferredPage(module),true)
  }
  const expireSession = useCallback(() => {
    setSession(previous => previous ? { ...previous, authenticated: false } : null)
    chatDrafts.clear()
    cache.current.clear(); setList(null); setRecord(null)
  }, [chatDrafts])
  useEffect(() => {
    const onPop = () => {
      if(restoringHistory.current){restoringHistory.current=false;return}
      const changedRecord=window.location.pathname!==routeRef.current.path
      const leavingQuote=changedRecord
      const unsaved=dirty.current||commercialDirty.current||(negotiationDirty.current&&leavingQuote)
      if (saving.current || commercialBusy.current || (unsaved&&!window.confirm('Há alterações não salvas. Deseja descartá-las?'))) {
        const delta=(historyState.current?.funixIndex??0)-(window.history.state?.funixIndex??0)
        if(delta){restoringHistory.current=true;window.history.go(delta)}
        else window.history.pushState(historyState.current,'',routeRef.current.path+routeRef.current.search)
        return
      }
      if(unsaved)setCommercialVersion(value=>value+1)
      if(leavingQuote)negotiationDirty.current=false
      tabTransition.current?.skipTransition()
      dirty.current=false;setRecordEditBlocked(false);commercialDirty.current=false;setEditor(null);historyState.current=window.history.state;setRoute(readRoute());setSavedMessage('')
    }
    const onUnload = (event: BeforeUnloadEvent) => { if (dirty.current || commercialDirty.current || negotiationDirty.current || saving.current || commercialBusy.current) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('popstate', onPop); window.addEventListener('beforeunload', onUnload)
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('beforeunload', onUnload) }
  }, [])
  useEffect(() => {
    const controller = new AbortController(); setSessionError('')
    api<Session>('/api/session', { signal: controller.signal }).then(setSession).catch(cause => { if (cause.name !== 'AbortError') setSessionError(cause.message) })
    return () => controller.abort()
  }, [sessionVersion])
  useEffect(() => {
    if (!session?.authenticated || isDetail || area !== 'funil' || removedRoute || erpRoute(route.path)) return
    const controller = new AbortController(), cached = cache.current.get(key)
    setListKey(key); setList(cached ?? null); setFailure(''); setLoading(!cached)
    const timer = window.setTimeout(() => {
      const search = new URLSearchParams({ q: query, funil: '1', limit: '50', offset: '0' })
      api<AtendimentoList>(`/api/atendimentos?${search}`, { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted && currentKey.current === key) { cache.current.set(key, result); setList(result) }
      }).catch((cause: RequestFailure) => {
        if (cause.name === 'AbortError') return
        if (cause.status === 401) expireSession()
        setFailure(cause.message)
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, cached ? 0 : 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [session?.authenticated, key, isDetail, area, removedRoute, reload, query, expireSession, route.path])
  const detailConversation=params.get('conversa')
  const selectedChat=!commercialSummary&&tab==='chat'&&!!detailConversation
  const chatIdentity=record?.chatIdentity?.conversationId===detailConversation?record?.chatIdentity:undefined
  const principalPhone=formatPhoneDisplay(record?.principalIdentity?record.principalIdentity.phone:record?.phone)
  const principalName=record?.principalIdentity?.entityId?record.principalIdentity.name:record?.name
  const detailName=selectedChat?(chatIdentity?.name||'Identidade do Chat pendente'):(principalName||principalPhone||'Sem nome')
  const detailPhone=selectedChat?(formatPhoneDisplay(chatIdentity?.phone)||(chatIdentity?.observedPhone?formatPhoneDisplay(chatIdentity.observedPhone)+' · observado':'Telefone pendente')):(principalPhone||'Não informado')
  const reloadScheduledRecord=useCallback(()=>{
    cache.current.clear()
    const path=`/api/atendimentos/${encodeURIComponent(detailId)}`
    const query=detailConversation?'?conversa='+encodeURIComponent(detailConversation):''
    void api<Atendimento>(path+query).then(fresh=>{
      setRecord(current=>current?.id===fresh.id&&current.revision<=fresh.revision&&
        new URLSearchParams(routeRef.current.search).get('conversa')===detailConversation?fresh:current)
    }).catch((cause:RequestFailure)=>{if(cause.status===401)expireSession()})
  },[detailId,detailConversation,expireSession])
  useEffect(() => {
    if (!session?.authenticated || !isDetail) { setRecord(null); return }
    const controller = new AbortController(); setRecord(current=>current?.id===detailId?current:null); setFailure(''); setLoading(storedRecord?.id!==detailId)
    api<Atendimento>(`/api/atendimentos/${encodeURIComponent(detailId)}${detailConversation?'?conversa='+encodeURIComponent(detailConversation):''}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setRecord(current=>current?.id===result.id&&current.revision>result.revision?current:result)
    }).catch((cause: RequestFailure) => {
      if (cause.name === 'AbortError') return
      if (cause.status === 401) expireSession()
      setFailure(cause.message)
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [session?.authenticated, isDetail, detailId, detailConversation, reload, expireSession])
  useLayoutEffect(() => {
    if (isRecordContext || loading) return
    const position = positions.get(routeKey)
    if (viewport.current) viewport.current.scrollTop = position?.top || 0
    if (board.current) board.current.scrollLeft = position?.left || 0
  }, [isRecordContext, loading, routeKey, list, positions])
  useEffect(() => {
    pageRequest.current?.abort(); setLoadingMore(false)
    return () => pageRequest.current?.abort()
  }, [key, isDetail, session?.authenticated])
  useLayoutEffect(()=>{
    if(screen)document.querySelector<HTMLElement>('.detail-header h1')?.focus({preventScroll:true})
  },[screen,routeKey])
  useEffect(()=>{
    const root=viewport.current,shell=root?.closest<HTMLElement>('.app-shell')
    if(!root||!shell)return
    let frame=0,observed=new Set<Element>()
    const measure=()=>{
      const finance=root.querySelector('.approved-finance')
      const nav=root.querySelector('.workspace-record-pages')
      const composer=root.querySelector('.chat-with-scenarios [data-chat-composer]')
      const targets=new Set([finance,nav,composer].filter((element): element is Element=>element!==null))
      for(const element of observed)if(!targets.has(element))resize.unobserve(element)
      for(const element of targets)if(!observed.has(element))resize.observe(element)
      observed=targets
      const bottom=shell.getBoundingClientRect().bottom
      const offsetFromBottom=(element:Element|null)=>element?Math.max(0,bottom-element.getBoundingClientRect().top):0
      const financeOffset=offsetFromBottom(finance)
      shell.style.setProperty('--finance-height',financeOffset+'px')
      const anchor=Math.max(financeOffset,nav?.getBoundingClientRect().height??0,offsetFromBottom(composer))
      shell.style.setProperty('--copilot-anchor-height',anchor+'px')
    }
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure)}
    const resize=new ResizeObserver(measure);resize.observe(root)
    const mutations=new MutationObserver(schedule);mutations.observe(root,{childList:true,subtree:true})
    measure();return()=>{resize.disconnect();mutations.disconnect();cancelAnimationFrame(frame)}
  },[isDetail,tab,screen])
  function touchStart(event:React.TouchEvent<HTMLDivElement>){
    touch.current=null;mapClickUntil.current=0
    if(!isDetail||workshopDiagnosis||internalScreen||editor||event.touches.length!==1||document.querySelector('dialog[open]')||copilotOpen)return
    const target=event.target as Element
    const onMap=Boolean(target.closest('.interactive-map'))
    if(!onMap&&target.closest('input,textarea,select,button,[role="button"],a,label,summary,details,[role="menu"],[role="dialog"],.view-switch,.detail-header,.approved-finance,.scenario-matrix,[data-row-gesture],.disc-wrap,.interactive-map,[contenteditable=true],[role=slider],[role=switch],[role=checkbox]'))return
    for(let node:Element|null=target;node&&node!==event.currentTarget;node=node.parentElement){
      if(node.scrollWidth>node.clientWidth+1&&/auto|scroll/.test(getComputedStyle(node).overflowX))return
    }
    const t=event.touches[0];touch.current={x:t.clientX,y:t.clientY,time:event.timeStamp}
  }
  function touchEnd(event:React.TouchEvent<HTMLDivElement>){
    const start=touch.current;touch.current=null
    if(!start||internalScreen||editor||event.changedTouches.length!==1)return
    const t=event.changedTouches[0],dx=t.clientX-start.x,dy=t.clientY-start.y,elapsed=event.timeStamp-start.time
    if(isTabSwipe(dx,dy,elapsed)&&(event.target as Element).closest('.interactive-map')){mapClickUntil.current=event.timeStamp+500;if(event.cancelable)event.preventDefault()}
    const next=swipeTab(confirmation?'confirmacao':tab,dx,dy,elapsed)
    if(next)updateParams({aba:next,tela:'',peca:'',versao:''})
  }
  function mapClickCapture(event:React.MouseEvent<HTMLDivElement>){
    const pointer=event.nativeEvent as PointerEvent
    if(event.detail!==0&&pointer.pointerType!=='mouse'&&event.timeStamp<mapClickUntil.current&&(event.target as Element).closest('.interactive-map')){event.preventDefault();event.stopPropagation()}
  }
  async function loadMore() {
    if (list?.nextOffset == null || loadingMore) return
    pageRequest.current?.abort()
    const controller = new AbortController(); pageRequest.current = controller
    setLoadingMore(true); setFailure('')
    try {
      const search = new URLSearchParams({ q: query, funil: '1', limit: '50', offset: String(list.nextOffset) })
      const result = await api<AtendimentoList>(`/api/atendimentos?${search}`, { signal: controller.signal })
      if (controller.signal.aborted || currentKey.current !== key) return
      const combined = { ...result, items: [...list.items, ...result.items.filter(item => !list.items.some(old => old.id === item.id))] }
      cache.current.set(key, combined); setList(combined)
    } catch (cause) {
      if ((cause as Error).name === 'AbortError' || currentKey.current !== key) return
      if ((cause as RequestFailure).status === 401) expireSession()
      setFailure((cause as Error).message)
    } finally { if (!controller.signal.aborted && currentKey.current === key) setLoadingMore(false) }
  }
  async function logout() {
    if (!canLeaveEditor()) return
    try { await api('/api/session', { method: 'DELETE' }); setAccountOpen(false); expireSession(); setCopilotOpen(false) }
    catch (cause) { setFailure((cause as Error).message) }
  }
  function autosaved(savedRecord: Atendimento, contactsChanged: boolean) {
    // Persistência de edição não encerra o modal nem recria o formulário.
    setRecord(previous=>!contactsChanged&&previous?.id===savedRecord.id?{...savedRecord,chatIdentity:previous.chatIdentity}:savedRecord);cache.current.clear();setList(null)
    if(contactsChanged){
      chatDrafts.clear();setChatContextVersion(v=>v+1)
      const next=new URL(window.location.href);next.searchParams.delete('conversa')
      window.history.replaceState(window.history.state,'',next.pathname+next.search);setRoute(readRoute())
    }
  }
  function saved(savedRecord: Atendimento) {
    const creating = !editor?.record
    dirty.current = false;setRecordEditBlocked(false); setEditor(null); cache.current.clear(); setList(null); setRecord(savedRecord)
    if (creating) {
      window.history.pushState({ funixIndex:(historyState.current?.funixIndex??0)+1,returnTo: module.id === 'vendas' && !isDetail ? routeKey : '/vendas/funil' }, '', `/atendimentos/${savedRecord.id}?aba=chat`)
      setRoute(readRoute())
    }
    setReload(value => value + 1); setSavedMessage('Atendimento salvo no aplicativo.')
  }
  const newAtendimento = () => {
    if (canLeaveEditor()) { setSavedMessage(''); setEditor({}) }
  }
  const showNewAtendimento = Boolean(session?.authenticated) && !isRecordContext && !editor && module.id === 'vendas' &&
    (workspaceFor(route.path)?.id === 'vendas')
  const login = <Login session={session} error={sessionError} refresh={() => setSessionVersion(value => value + 1)} onSession={setSession} />
  if (session?.authenticated && route.path === '/gestao/gestao-a-vista' && params.get('tv') === '1') return <VisualManagement tv onAuthRequired={expireSession}/>
  return <div className={`app-shell workspace-shell ${session?.authenticated ? 'workspace-authenticated' : ''}`}>
    <div className={`workspace-layout ${sidebarCollapsed ? 'is-collapsed' : ''} ${isRecordContext?'workspace-record-context':''}`} inert={Boolean(editor)}>
      {session?.authenticated && !isRecordContext && <>
        <WorkspaceSidebar module={module} collapsed={sidebarCollapsed} toggle={() => setSidebarCollapsed(value => !value)} navigate={navigate} onAccount={() => setAccountOpen(true)}>
          <WorkspacePages module={module} path={route.path} navigate={navigate} />
        </WorkspaceSidebar>
        <header className="workspace-header">
          <div className="workspace-title"><WorkspaceIcon name={module.icon} /><strong>{module.label}</strong></div>
          <WorkspaceTabs module={module} navigate={navigate} />
          <div className="workspace-header-actions">
            <TaskCenter journeyRef={journeyTasks} recordId={isDetail ? record?.id : taskRecord || undefined} openComponent={href=>navigate(href,false,{returnTo:routeKey})} openRecord={id => {
              if (id === detailId) return true
              return navigate('/atendimentos/' + encodeURIComponent(id), false, {
                returnTo: isDetail ? window.history.state?.returnTo || preferredPage(module) : routeKey,
              })
            }} />
            <button className="workspace-icon workspace-mobile-account" type="button" aria-haspopup="dialog"
              aria-label="Minha conta" title="Minha conta" onClick={() => setAccountOpen(true)}><WorkspaceIcon name="conta" /></button>
          </div>
        </header>
        {accountOpen && <WorkspaceDialog label="Minha conta" className="workspace-picker" close={() => setAccountOpen(false)}>
          <div className="workspace-dialog-heading"><h2>Minha conta</h2><button className="workspace-icon" aria-label="Fechar conta" onClick={() => setAccountOpen(false)}><WorkspaceIcon name="close" /></button></div>
          {session?.knowledge&&<KnowledgeAccess/>}
          <button className="workspace-account-exit" onClick={() => void logout()}><WorkspaceIcon name="sair" /> Sair</button>
          {failure && <p role="alert">{failure}</p>}
        </WorkspaceDialog>}
      </>}
      <div className={`app-viewport ${isRecordContext ? 'detail-viewport' : ''}`} ref={viewport}
        onClickCapture={mapClickCapture} onTouchStart={touchStart} onTouchEnd={touchEnd} onTouchCancel={()=>{touch.current=null}}
        onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          const link = event.target instanceof Element ? event.target.closest('a') : null
          if (!link || link.target || link.hasAttribute('download') || link.origin !== window.location.origin) return
          if (link.hash && link.pathname === route.path && link.search === route.search) return
          if (!link.pathname.startsWith('/atendimentos/') && !workspaceFor(link.pathname) && !erpRoute(link.pathname)) return
          event.preventDefault()
          navigate(link.pathname + link.search + link.hash, false, {
            returnTo: isDetail ? window.history.state?.returnTo || preferredPage(module) : routeKey,
          })
        }} onScroll={event => {
          if (!isRecordContext) positions.set(routeKey, { top: event.currentTarget.scrollTop, left: board.current?.scrollLeft || 0 })
        }}>
      <TaskRecordContext.Provider value={setTaskRecord}>
      {experienceId ? session?.authenticated ? <WorkshopExperience key={route.path} id={experienceId} mode={salesId?'sales':'workshop'} tab={experienceTab(params.get('aba'),!!salesId)}
        openAtendimento={(id,aba,version,scenario)=>{if(scenario)scenarioContext.set(id,scenario);const target=new URLSearchParams({aba});if(scenario)target.set('cenario',scenario);if(version){target.set('tela','orcamentos');target.set('versao',version)}return navigate('/atendimentos/'+encodeURIComponent(id)+'?'+target,false,{returnTo:routeKey,...(workshopId?{workshopDiagnostic:true,workshopParent:window.history.state?.returnTo??'/oficina/patio'}:{})})}}
        renderChat={at=><div className="chat-with-scenarios experience-chat-surface"><ConversationContext key={at+':'+chatContextVersion} atendimentoId={at} conversationId={params.get('conversa')} linkedHistory={params.get('leitura')==='1'} lockAtendimento onSelect={(selected,cid,linkedHistory,automatic)=>{if(selected!==at||(automatic&&editor))return;const q=new URLSearchParams({aba:'chat',conversa:cid});if(linkedHistory)q.set('leitura','1');navigate(route.path+'?'+q,true,window.history.state)}}/><ChatPanel key={at+':'+(params.get('conversa')??'')+':'+chatContextVersion} atendimentoId={at} evolutionConversationId={params.get('conversa')} linkedHistory={params.get('leitura')==='1'} drafts={chatDrafts} onUnauthorized={expireSession}><div className="record-summary at-record-summary"><p>Consulte os dados do veículo na aba Dados da Experiência.</p></div></ChatPanel></div>}
        onTab={next=>{if(experienceTab(params.get('aba'),!!salesId)!==next){const q=new URLSearchParams({aba:next});if(salesId)for(const key of ['conversa','leitura']){const value=params.get(key);if(value)q.set(key,value)}navigate(route.path+'?'+q,true,window.history.state)}}}
        onBack={()=>{const target=String(window.history.state?.returnTo??'');const fallback=salesId?'/vendas/acompanhamento':'/oficina/patio';navigate(salesId&&target.startsWith('/atendimentos/')?target:salesId?(target.startsWith('/vendas/')&&!salesExperienceId(target.split('?')[0]!)?target:fallback):(target==='/oficina/patio'||target.startsWith('/oficina/patio?'))?target:fallback,true,{})}}
        onBusy={onBusy} onAuthRequired={expireSession} componentFocus={params.get('componente')??''} openComponent={href=>navigate(href,false,{returnTo:routeKey})} openTaskRecord={async id=>{
          const overview=await api<ProductionOverview>('/api/atendimentos/'+encodeURIComponent(id)+'/experiencia')
          if(routeRef.current.path!==route.path)return false
          if(!overview.experience)throw Error('O vínculo desta tarefa não possui uma experiência de Oficina.')
          return navigate((salesId?salesExperiencePath(overview.experience.id):workshopExperiencePath(overview.experience.id))+'?aba=pendencias',true,{returnTo:window.history.state?.returnTo??(salesId?'/vendas/acompanhamento':'/oficina/patio')})
        }}/>
        : <div className="detail-content">{login}</div> : !isDetail ? <main className="fh-work">
        {!session?.authenticated && <header className="workspace-login-brand">FUNIX ERP</header>}
        {!session?.authenticated ? login : removedRoute ? <div className="fh-surface"><Notice title="Área fora do aplicativo Comercial" retry={() => navigate('/vendas/funil', true)} actionLabel="Abrir Funil">Os Atendimentos são gerenciados no Funil.</Notice></div> : erp && erp.view !== 'configuracoes' ? <>
          <div key={route.path} className="erp-view">
            {erp.area === 'inicio' && <h1>Início</h1>}
            {erp.area === 'oficina' && <Workshop view={erp.view} onOpen={id=>{navigate(workshopExperiencePath(id)+'?aba=dados',false,{returnTo:routeKey})}} phase={yardPhase} onPhase={phase=>updateParams({fase:phase??''})}/>}
            {erp.area === 'vendas' && erp.view === 'validacao-cilia' && <CiliaValidationCenter onAuthRequired={expireSession}/>}
            {erp.area === 'vendas' && erp.view !== 'validacao-cilia' && <Sales view={erp.view} openRecord={openCommercial} openExperience={openSalesExperience} openComplement={openComplement} search={route.search} updateFilters={updateParams}
              dashboardQuery={dashboardQuery} setDashboardQuery={setDashboardQuery} onBusy={onBusy}/>}
            {erp.area === 'estoque' && <Stock view={erp.view} onBusy={onBusy} term={query}/>}
            {erp.area === 'tarefas' && <Tasks view={erp.view} />}
            {erp.area === 'financeiro' && <FinancePage search={route.search} view={erp.view} onAuthRequired={expireSession} onBusy={onBusy} />}
            {erp.area === 'gestao' && erp.view === 'gestao-a-vista' ? <VisualManagement onAuthRequired={expireSession}/> : (erp.area === 'biblioteca' || erp.area === 'gestao') && <Experiences view={erp.view} />}
          </div>
        </> : isFinance ? <><FinancePage key={routeKey} search={route.search} onAuthRequired={expireSession} onBusy={onBusy} /></> : isOperation ? <><OperationPanel onAuthRequired={expireSession} /></> : area==='configuracoes'?<><SettingsPage key={commercialVersion} onDirty={onDirty} onBusy={onBusy}/>{erp && <><SalesSettings /><WorkshopPhaseSettings /></>}</>:area==='atualizacoes'?<><UpdatesPage onUnauthorized={expireSession}/></>:<>
          {area !== 'conversas' && <div className="fh-tools"><label className="fh-search"><span aria-hidden="true">⌕</span><input aria-label="Buscar nome, telefone, placa ou Atendimento" autoComplete="off" placeholder="Buscar nome, telefone, placa…" value={query} onChange={event => updateParams({ q: event.target.value })} /></label><div className="fh-tools-right">
            {area === 'funil' && <div className="fh-listtoggle" aria-label="Visualização"><button className={mode === 'quadro' ? 'active' : ''} onClick={() => updateParams({ modo: 'quadro' })} aria-pressed={mode === 'quadro'}>▥ Quadro</button><button className={mode === 'lista' ? 'active' : ''} onClick={() => updateParams({ modo: 'lista' })} aria-pressed={mode === 'lista'}>☷ Lista</button></div>}
          </div></div>}
          {area === 'conversas' ? <EvolutionConversationReader searchTerm={query} onUnauthorized={expireSession} onOpenAtendimento={(id, selectedTab, conversationId, readOnly) => {
              const query = new URLSearchParams({ aba: selectedTab })
              if (selectedTab === 'chat' && conversationId) query.set('conversa', conversationId)
              if (readOnly) query.set('leitura','1')
              if (navigate(`/atendimentos/${encodeURIComponent(id)}?${query}`, false, { returnTo: routeKey })) setCopilotOpen(false)
            }} /> : <>
            {loading && <div className="fh-surface"><Notice title="Carregando Atendimentos…" /></div>}{failure && <div className="fh-surface"><Notice title="Não foi possível carregar" error retry={() => setReload(value => value + 1)}>{failure}</Notice></div>}
            {!loading && list && <><div className="query-meta"><span>{list.items.length} de {list.total} Atendimento{list.total !== 1 ? 's' : ''}</span><button onClick={() => setReload(value => value + 1)}>Atualizar</button></div>
              {!list.items.length && <div className="fh-surface"><Notice title={query ? 'Nenhum Atendimento encontrado' : 'Nenhum Atendimento cadastrado'}>{query ? 'Tente outro nome, telefone, placa ou identificador.' : 'Use Novo Atendimento para registrar o primeiro contato.'}</Notice></div>}
              {mode === 'lista' ? <div className="fh-surface fh-board-list">{list.items.map(item => <RecordButton key={item.id} item={item} list onOpen={openRecord} />)}</div> : <div className="fh-kboard" ref={board} onScroll={event => positions.set(routeKey, { top: viewport.current?.scrollTop || 0, left: event.currentTarget.scrollLeft })} aria-label="Funil de Atendimentos">
                 {ATENDIMENTO_STAGES.filter(stage=>stage.id!=='rejeitados').map(stage => {
                  const closed = collapsed.has(stage.id), items = list.items.filter(item=>item.stage===stage.id)
                  return <section key={stage.id} className={`fh-lane ${closed ? 'collapsed' : ''}`} aria-label={stage.name}><button className="fh-lanehead" aria-expanded={!closed} title={`${closed ? 'Expandir' : 'Recolher'} ${stage.name}`} onClick={() => setCollapsed(previous => { const next = new Set(previous); if (next.has(stage.id)) next.delete(stage.id); else next.add(stage.id); return next })}><span className="fh-toggle" aria-hidden="true">{closed ? '▸' : '▾'}</span><span className="fh-lane-title">{stage.name}</span><em aria-label={`${items.length} registros carregados`}>{items.length}</em></button>{!closed && <div className="fh-lane-items">{items.map(item => <RecordButton key={item.id} item={item} onOpen={openRecord} />)}</div>}</section>
                })}
              </div>}
              {list.nextOffset != null && <button className="load-more fh-filter" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Carregando…' : 'Carregar mais Atendimentos'}</button>}
              <p className="read-only-note">Atendimentos salvos no aplicativo. Fases alteradas manualmente; os prazos não geram movimentação automática.</p>
            </>}
          </>}
        </>}
      </main> : <>
        <header className="detail-header">{internalScreen?<><button aria-label={screen==='peca'?'Voltar aos Diagnósticos':'Voltar à tela anterior'} title="Voltar" className="back-detail" onClick={goBack}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m11 5-7 7 7 7M4 12h16"/></svg></button>{screen==='peca'?<div className="piece-header-slot" ref={setPieceHeaderSlot}/>:<h1 tabIndex={-1}>{(contextTitle?.key===routeKey?contextTitle.title:'')||(screen==='comparacao'?'Comparação de cenários':screen==='experiencia'?'Agendamento e experiência':'Orçamentos emitidos')}</h1>}{screen==='peca'&&<span className="diagnosis-note-slot" ref={setDiagnosisNoteSlot}/>}</>:<>
          <button aria-label={workshopDiagnosis?"Voltar à experiência da Oficina":"Voltar à visão anterior"} title={workshopDiagnosis?"Voltar à experiência da Oficina":"Voltar"} className="back-detail" onClick={goBack}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m11 5-7 7 7 7M4 12h16"/></svg></button>
          {record?.displayNumber&&<span className="detail-number">{record.displayNumber}</span>}<div className="detail-contact"><span className="detail-contact-lines"><strong title={record?detailName:undefined}>{record?detailName:'Atendimento'}</strong>{session?.authenticated&&record&&(selectedChat||principalName||!principalPhone)&&<span className="detail-phone" title={detailPhone}>{detailPhone}</span>}</span></div>
          <div className="detail-identity"><strong>{record?.plate||'—'}</strong><span title={record?vehicleLabel(record):undefined}>{record?vehicleLabel(record)||'Veículo não informado':loading?'Carregando…':''}</span></div>
          {session?.authenticated&&record&&<div className="scenario-slot" ref={setScenarioSlot}/>}
          {!workshopDiagnosis&&session?.authenticated&&record&&<button type="button" className="workspace-icon record-notes-button" aria-label="Anotações" onClick={()=>{if(commercialSummary){document.querySelector('.sales-comments')?.scrollIntoView({block:'start'});return}navigate(route.path+'?aba=resumo&notas=1',true,{returnTo:window.history.state?.returnTo||preferredPage(module)})}}><ApprovedIcon name="note"/></button>}
          {session?.authenticated&&record&&<TaskCenter journeyRef={journeyTasks} recordId={record.id} openComponent={href=>navigate(href,false,{returnTo:routeKey})} openRecord={id=>id===detailId||navigate('/atendimentos/'+encodeURIComponent(id)+'?aba=resumo',false,{returnTo:window.history.state?.returnTo||preferredPage(module)})}/>}
        </>}</header>
        {!session?.authenticated ? <div className="detail-content">{login}</div> : loading ? <Notice title="Carregando Atendimento…" /> : failure ? <Notice title="Não foi possível abrir o Atendimento" error retry={() => setReload(value => value + 1)}>{failure}</Notice> : record && <>
          {savedMessage && <p className="at-save-success" role="status">{savedMessage}</p>}
          {<CommercialPanel key={`${record.id}:${commercialVersion}`} atendimentoId={record.id} onScheduleSaved={reloadScheduledRecord} onExperienceScheduled={id=>navigate(salesExperiencePath(id)+'?aba=dados',true,{returnTo:'/vendas/acompanhamento'})} refreshVersion={voiceRefreshVersion} onVoiceContext={setVoiceContext} voiceReviewActive={voiceReviewActive} tab={tab} scenarioContext={scenarioContext} initialScenario={params.get('cenario')??undefined} onDirty={onCommercialDirty} onBusy={onCommercialBusy} onNegotiationDirty={onNegotiationDirty} scenarioSlot={scenarioSlot} emitSlot={emitSlot} emissionBlocked={recordEditBlocked||Boolean(editor)} pieceHeaderSlot={pieceHeaderSlot} diagnosisNoteSlot={diagnosisNoteSlot} screen={screen} pieceId={params.get('peca')} versionId={params.get('versao')} onView={openView} onBack={goBack} onTitle={onContextTitle} scrollPositions={positions} data={<SalesRecord openTasks={()=>journeyTasks.current?.()} key={record.id} scrollNotes={params.get('notas')==='1'} id={record.id} onDirty={onDirty} onBusy={onBusy} onOpen={openCommercial} openExperience={(id,tab)=>navigate(salesExperiencePath(id)+'?aba='+tab,false,{returnTo:routeKey})} onAutoSaved={autosaved} onMessage={cid=>navigate(route.path+'?aba=chat&conversa='+encodeURIComponent(cid),true,{returnTo:window.history.state?.returnTo||preferredPage(module)})} onAuthRequired={expireSession}/>} chat={<><ConversationContext key={record.id + ':' + chatContextVersion} atendimentoId={record.id} conversationId={params.get('conversa')} linkedHistory={params.get('leitura')==='1'} onSelect={(id,cid,linkedHistory,automatic)=>{if(automatic&&editor)return;navigate(`/atendimentos/${id}?aba=chat&conversa=${cid}${linkedHistory?'&leitura=1':''}`,automatic)}}/><ChatPanel key={record.id + ':' + (params.get('conversa') ?? '') + ':' + chatContextVersion} atendimentoId={record.id} evolutionConversationId={params.get('conversa')} drafts={chatDrafts} linkedHistory={params.get('leitura')==='1'} onUnauthorized={expireSession}>
            <div className="record-summary at-record-summary"><p>Consulte as informações do cliente e do veículo na aba Dados.</p></div>
          </ChatPanel></>} />}
        </>}
        {(!internalScreen||screen==='peca')&&session?.authenticated&&record&&<nav className="workspace-record-pages" aria-label={workshopDiagnosis?"Diagnóstico e orçamento da Oficina":"Ações do Atendimento"}>
          {([{label:'Dados',icon:'conta',query:'aba=resumo',active:commercialSummary},{label:'WhatsApp',icon:'conversas',query:'aba=chat',active:!commercialSummary&&tab==='chat'&&!screen},
            {label:'Diagnóstico',icon:'document',query:'aba=diagnosticos',active:quoteWorkspace||screen==='peca'},{label:'Confirmação',icon:'calendar',query:'aba=confirmacao',active:confirmation}] as const).filter(item=>!workshopDiagnosis||item.label==='Diagnóstico'||item.label==='Confirmação').map(item=>
            <button key={item.label} type="button" aria-current={item.active?'page':undefined} onClick={()=>{if(screen==='peca'||!item.active||window.location.pathname+window.location.search!==routeKey){const next=new URLSearchParams(item.query);for(const key of ['conversa','leitura']){const value=params.get(key);if(value)next.set(key,value)}if(navigate(route.path+'?'+next,true,{returnTo:window.history.state?.returnTo||preferredPage(module),...(workshopDiagnosis?{workshopDiagnostic:true,workshopParent:window.history.state?.workshopParent}:{})}))setCopilotOpen(false)}}}><WorkspaceIcon name={item.icon}/><span>{workshopDiagnosis&&item.label==='Confirmação'?'Orçamentos':item.label}</span></button>)}
          <span className="record-emit-slot" ref={setEmitSlot}><button type="button" className="record-emit-placeholder" disabled aria-label="Emitir" title="Carregando valores do cenário"><ApprovedIcon name="receipt-text"/><span>Emitir</span></button></span>
        </nav>}
      </>}
      </TaskRecordContext.Provider>
      </div>
    </div>
    {showNewAtendimento && <SalesActions key={route.path} term={query} searchEnabled={route.path!=='/funil'}
      scope={erp?.view==='acompanhamento'&&params.get('visao')==='componentes'?'Componentes':'Vendas'}
      placeholder={erp?.view==='acompanhamento'&&params.get('visao')==='componentes'?'Placa, peça ou OS':undefined}
      onSearch={value=>updateParams({q:value})} onAdd={newAtendimento}/>}
    {session?.authenticated&&!isRecordContext&&!editor&&erp?.area==='estoque'&&erp.view==='componentes'&&<SalesActions key={route.path} term={query} searchEnabled scope="Componentes" placeholder="Placa, peça ou OS" onSearch={value=>updateParams({q:value})}/>}
    <VoiceCopilot captureBlocked={voiceCaptureBlocked} onReviewActive={setVoiceReviewActive} onClose={()=>setCopilotOpen(false)} navigationKey={routeKey} context={session?.authenticated&&record&&voiceContext?.atendimentoId===record.id&&(!internalScreen||screen==='peca')?voiceContext:null} open={copilotOpen} onToggle={()=>setCopilotOpen(value=>!value)} onOpen={()=>setCopilotOpen(true)} visible={Boolean(session?.authenticated && isDetail && record && (!internalScreen||screen==='peca'))} disabled={Boolean(editor)} onApplied={()=>{setVoiceRefreshVersion(v=>v+1)}}/>
    {editor && <div className="at-editor-shade" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); canLeaveEditor() }
      if (event.key === 'Tab') {
        const focusable = Array.from(modal.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)') ?? []).filter(element => element.offsetParent !== null)
        const first = focusable[0], last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}><section className="at-editor" role="dialog" aria-modal="true" aria-labelledby="at-editor-title" ref={modal}><header><h1 id="at-editor-title">{editor.record ? 'Editar Atendimento' : 'Novo Atendimento'}</h1><button type="button" aria-label="Fechar formulário" onClick={()=>canLeaveEditor()}>×</button></header>
      {!session?.authenticated && <div className="at-reauth"><p>Sua sessão expirou. Entre novamente para continuar; as alterações do formulário foram mantidas.</p>{login}</div>}
      <div className="at-editor-body" hidden={!session?.authenticated}><AtendimentoForm record={editor.record} conversationId={detailConversation} onSaved={saved} onOpenExisting={id=>{void navigate(`/atendimentos/${id}?aba=chat`)}} onAutoSaved={autosaved} onDirty={onDirty} onBusy={onBusy} onAuthRequired={expireSession} onMessage={conversationId=>{if(editor.record&&canLeaveEditor()){const id=editor.record.id;setEditor(null);navigate(`/atendimentos/${id}?aba=chat&conversa=${conversationId}`)}}} /></div>
    </section></div>}
  </div>
}
export default App

function KnowledgeAccess(){
  const [message,setMessage]=useState('')
  return <details><summary>Conhecimento · homologação</summary>
    <form onSubmit={async event=>{
      event.preventDefault()
      const form=event.currentTarget
      const password=new FormData(form).get('password')
      form.reset()
      try{
        await api('/api/conhecimento',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})})
        window.location.assign('/api/conhecimento')
      }catch(error){setMessage((error as Error).message)}
    }}>
      <label>Senha administrativa <input required type="password" name="password" autoComplete="off"/></label>
      <button type="submit">Abrir revisão privada</button>
      {message&&<p role="alert">{message}</p>}
    </form>
  </details>
}
