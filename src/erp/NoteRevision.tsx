import {useState} from 'react'
import {api} from '../api'

export type NoteVersions = {
  revision?:number
  revisions?:{revision:number;body:string;author:string|null;occurredAt:string}[]
}

export function NoteRevision({entry,atendimentoId,onSave}:{
  entry:NoteVersions & {id:string;body:string};atendimentoId:string;onSave:()=>void
}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  if (!entry.revision) return null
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
