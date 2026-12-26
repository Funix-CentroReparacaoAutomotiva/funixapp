import {ComponentPendencies} from './ComponentPendencies'
import { useEffect, useImperativeHandle, useState, type Ref } from 'react'
import { taskStatuses, type Task } from '../../shared/erp-tasks'
import {useAutoRefresh} from './useAutoRefresh'
import { api } from '../api'
import Tasks, { newTask, saveTask, TaskEditor } from './Tasks'
import { WorkspaceDialog, WorkspaceIcon } from './Navigation'

const pendingTask = (task: Task) => task.status !== 'done' && task.status !== 'approved'
const highPriority = (task: Task) => /^(alt[ao]|urgent[ea]|crític[ao]|imediat[ao]|p0|p1)$/i.test(task.priority.trim())

export function TaskCenter({ inline = false, journeyRef, recordId, openRecord, recordLinkLabel = 'Abrir Atendimento vinculado', openComponent }: { inline?:boolean; journeyRef?:Ref<()=>void>; recordId?: string; openRecord: (id: string) => boolean | Promise<boolean>; recordLinkLabel?: string; openComponent?: (href:string)=>boolean | Promise<boolean> }) {
  const [items, setItems] = useState<Task[] | null>(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(inline?'jornada':'rapida')
  const [editing, setEditing] = useState<Task | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [request, setRequest] = useState(0)
  useImperativeHandle(journeyRef,()=>()=>{
    if(!recordId)return
    setView('jornada')
    setRequest(value=>value+1)
    setOpen(true)
  },[recordId])
  const polling=useAutoRefresh(!busy&&!editing)
  useEffect(() => {
    const controller = new AbortController()
    api<{ items: Task[] }>('/api/erp/tasks/items', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setItems(data.items); setError('') } })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message) })
    return () => controller.abort()
  }, [request,polling])
  useEffect(() => {
    const refresh = () => setRequest(value => value + 1)
    window.addEventListener('funix:task-saved', refresh)
    return () => window.removeEventListener('funix:task-saved', refresh)
  }, [])

  const pending = items?.filter(pendingTask) ?? []
  const contextual = view === 'jornada' && !!recordId
  const visible = contextual ? (items ?? []).filter(task => task.linkedIds?.includes(recordId) || task.atendimentoId === recordId) : pending
  const priority = pending.filter(highPriority).length
  async function complete(task: Task) {
    if (busy) return
    setBusy(task.id)
    setError('')
    try { await saveTask({ ...task, status: 'done' }) }
    catch (cause) { setError((cause as Error).message) }
    finally { setBusy('') }
  }
  async function openLinked(id: string) {
    if (busy) return
    setBusy(id); setError('')
    try { if (await openRecord(id)) close() }
    catch (cause) { setError((cause as Error).message) }
    finally { setBusy('') }
  }
  function close() {
    setOpen(false)
    setEditing(null)
  }

  const body = <>
      {!inline && <div className="workspace-dialog-heading"><h2>Central de tarefas</h2>
        <button className="workspace-icon" aria-label="Fechar central" onClick={close}><WorkspaceIcon name="close" /></button></div>}
      {!inline && <div className="workspace-task-links" role="group" aria-label="Visões de tarefas">
        {[['rapida', 'Pendentes'], ...(recordId ? [['jornada', 'Nesta jornada']] : []), ['painel', 'Painel'], ['catalogo', 'Catálogo']].map(([id, title]) =>
          <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>{title}</button>)}
      </div>}
      {view === 'rapida' || view === 'jornada' ? <>
        {inline&&<h2 className="journey-pane-heading">Tarefas <small>{visible.filter(pendingTask).length} {visible.filter(pendingTask).length===1?'pendente':'pendentes'}</small></h2>}
        {!inline&&<button className="primary-btn" onClick={() => setEditing(contextual ? {...newTask(), atendimentoId:recordId} : newTask())}>Nova tarefa</button>}
        {error && <p role="alert">{error} <button onClick={() => setRequest(value => value + 1)}>Atualizar</button></p>}
        {!items && !error && <p role="status">Carregando tarefas…</p>}
        {items && !visible.length && (inline?<div className="journey-task-empty"><span className="journey-empty-icon"><WorkspaceIcon name="tarefas"/></span><strong>Nenhuma tarefa nesta jornada</strong><small>Organize as próximas ações do atendimento.</small></div>:<p>{contextual ? 'Nenhuma tarefa nesta jornada.' : 'Nenhuma tarefa manual pendente.'}</p>)}
        {!contextual && <ComponentPendencies onOpen={openComponent?async href=>{if(await openComponent(href)){close();return true}return false}:undefined}/>}
        <ul className="workspace-task-list">{[...visible].sort((a, b) => Number(highPriority(b)) - Number(highPriority(a))).map(task =>
          <li key={task.id}><div><button className="workspace-task-record" type="button" onClick={() => setEditing(task)}>{task.title}</button>
            {!inline&&(task.priority || task.owner) && <small>{[task.priority, task.owner].filter(Boolean).join(' · ')}</small>}
            {contextual && <small>{taskStatuses[task.status]}</small>}
            {!contextual && task.atendimentoId && <button className="workspace-task-record" type="button" disabled={Boolean(busy)} onClick={() => {
              if (task.atendimentoId) void openLinked(task.atendimentoId)
            }}>{recordLinkLabel}</button>}
          </div>
          {pendingTask(task) && <button type="button" disabled={Boolean(busy)} aria-label={`Concluir ${task.title}`} onClick={() => void complete(task)}>
            {busy === task.id ? 'Salvando…' : 'Concluir'}
          </button>}</li>)}</ul>
        {inline&&<div className="journey-task-add"><button className="primary-btn" onClick={()=>setEditing({...newTask(),atendimentoId:recordId})}>Nova tarefa</button></div>}
      </> : <Tasks key={view} view={view} recordId={recordId} />}
      {editing && <TaskEditor simple={inline} initial={editing} quick={!editing.revision} recordId={recordId} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />}
  </>
  if(inline)return <section className="journey-inline-tasks">{body}</section>
  return <><button className="workspace-icon workspace-task-button" type="button" aria-haspopup="dialog" aria-label="Central de tarefas" onClick={()=>{setView('rapida');setRequest(value=>value+1);setOpen(true)}}><WorkspaceIcon name="tarefas"/>{items&&!error&&priority>0&&<span className="workspace-task-count" aria-hidden="true">{priority}</span>}</button>{open&&<WorkspaceDialog className="workspace-task-dialog" label="Central de tarefas" close={close}>{body}</WorkspaceDialog>}</>
}
