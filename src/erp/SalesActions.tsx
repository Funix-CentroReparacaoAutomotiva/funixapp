import { useRef, useState } from 'react'
import { WorkspaceIcon } from './Navigation'

export function SalesActions({term,searchEnabled,onAdd,onSearch,scope='Vendas',placeholder='Cliente, placa ou modelo'}:{term:string;searchEnabled:boolean;onAdd?:()=>void;onSearch:(value:string)=>void;scope?:string;placeholder?:string}) {
  const [expanded,setExpanded]=useState(false)
  const [draft,setDraft]=useState(term)
  const toggle=useRef<HTMLButtonElement>(null)

  function close() {
    setExpanded(false)
    requestAnimationFrame(()=>toggle.current?.focus())
  }

  return <div className="workspace-sales-actions">
    {onAdd&&<button className="workspace-new-atendimento" type="button" aria-label="+ Novo Atendimento"
      title="Novo Atendimento" onClick={onAdd}><WorkspaceIcon name="plus"/></button>}
    {searchEnabled&&(expanded?<form className="workspace-search-pill" role="search" aria-label={'Busca de '+scope}
      onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();close()}}}
      onSubmit={event=>{event.preventDefault();onSearch(draft.trim());close()}}>
      <button className="workspace-search-close" type="button" aria-label="Fechar busca" onClick={close}><WorkspaceIcon name="close"/></button>
      <input type="search" aria-label={'Pesquisar em '+scope} maxLength={150} value={draft} autoFocus autoComplete="off"
        placeholder={placeholder} onChange={event=>setDraft(event.target.value)}/>
      <button type="submit" aria-label="Buscar" title="Buscar"><WorkspaceIcon name="search"/></button>
    </form>:<div className="workspace-sales-search-trigger">
      {term&&<div className="workspace-search-term">
        <span title={term}>{term}</span>
        <button type="button" className="workspace-search-clear" title="Limpar busca" aria-label="Limpar busca"
          onClick={()=>{onSearch('');toggle.current?.focus()}}><WorkspaceIcon name="close"/></button>
      </div>}
      <button ref={toggle} className="workspace-search-toggle" type="button"
        aria-label={term?'Editar busca: '+term:'Abrir busca de '+scope}
        onClick={()=>{setDraft(term);setExpanded(true)}}>
        <WorkspaceIcon name="search"/>
      </button>
    </div>)}
  </div>
}
