import {useState} from 'react'
import {WorkspaceDialog} from './Navigation'
import {api} from '../api'

export type NoteVersions = {
  revision?:number
  revisions?:{revision:number;body:string;author:string|null;occurredAt:string}[]
}

export function NoteRevision({entry,atendimentoId,onSave,simple=false}:{
  entry:NoteVersions & {id:string;body:string};atendimentoId:string;onSave:()=>void;simple?:boolean
}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [editing,setEditing]=useState(false)
  if (!entry.revision) return null
  if(simple)return <><button type="button" className="note-edit-pencil" aria-label="Editar anotação" onClick={()=>setEditing(true)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m15 5 4 4M4 20l4-1 12-12-4-4L4 15z"/></svg></button>{editing&&<WorkspaceDialog label="Editar anotação" className="tasks-editor simple-note-editor" close={()=>{if(!busy)setEditing(false)}}><form onSubmit={async event=>{event.preventDefault();const form=new FormData(event.currentTarget);setBusy(true);setError('');try{await api('/api/erp/experiences/diario/revisar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({atendimentoId,id:entry.id,revision:entry.revision,author:form.get('author'),body:form.get('body')})});setEditing(false);onSave()}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}}><h2>Editar anotação</h2><label>Descrição<textarea autoFocus name="body" defaultValue={entry.body} maxLength={2000} rows={5} required/></label><label>Autor<input name="author" maxLength={100} required/></label>{error&&<p role="alert">{error}</p>}<footer><button type="button" disabled={busy} onClick={()=>setEditing(false)}>Cancelar</button><button className="primary-btn" disabled={busy}>Salvar</button></footer></form></WorkspaceDialog>}</>
  return <details>
    <summary>Versão vigente {entry.revision} · Histórico e revisão</summary>
    {entry.revisions?.slice(0,-1).map(v=><p key={v.revision}>v{v.revision} · {new Date(v.occurredAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})} · {v.author ?? 'Autor não identificado'} — {v.body}</p>)}
    <form className="erp-experiences-form" onSubmit={async event=>{
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setBusy(true)
      setError('')
      try {
        await api('/api/erp/experiences/diario/revisar',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({atendimentoId,id:entry.id,revision:entry.revision,author:form.get('author'),body:form.get('body')})})
        onSave()
      } catch (cause) { setError((cause as Error).message) }
      finally { setBusy(false) }
    }}>
      <label>Autor da revisão<input name="author" maxLength={100} required/></label>
      <label>Texto revisado<textarea name="body" defaultValue={entry.body} maxLength={2000} required/></label>
      <button disabled={busy}>Salvar revisão</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>
}
