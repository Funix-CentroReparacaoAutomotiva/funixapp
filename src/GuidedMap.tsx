import {useRef,useState} from 'react'
import {catalogItemUsable,type CatalogItem,type DiagnosisItem} from '../shared/commercial'
import {guideRegions} from '../shared/guide-regions'
import {mapSpecification} from './map-navigation'
import carMap from './assets/car-map.svg?raw'
import './guided.css'

const diagram = carMap.replaceAll('id="','id="guided-').replaceAll('url(#','url(#guided-')
const areas = Object.entries(mapSpecification.regions)
export function GuidedMap({catalog,items,disabled,choose}:{
  catalog:CatalogItem[];items:DiagnosisItem[];disabled:boolean;choose:(code:string)=>void
}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [regions,setRegions]=useState<string[]>([])
  const [query,setQuery]=useState('')
  const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')
  const [visible,setVisible]=useState(false)
  const toggle=(name:string)=>setRegions(old=>old.includes(name)?old.filter(r=>r!==name):[...old,name])
  function select(target:EventTarget) {
    const id=(target as Element).closest('[data-region]')?.getAttribute('data-region')
    const region=areas.find(([,key])=>key===id)
    if(region)toggle(region[0])
  }
  const pieces=mapSpecification.pieces.filter(p=>guideRegions.has(p.code)&&(!regions.length||regions.includes(p.path[0]))).flatMap(p=>{
    const item=catalog.find(c=>c.kind==='peca'&&c.code===p.code&&catalogItemUsable(c))
    return item&&normalize([item.name,...p.path,p.code].join(" ")).includes(normalize(query))?[{...p,item,existing:items.find(i=>i.pieceId===item.id)}]:[]
  })
  return <>
    <button className="guide-trigger" type="button" disabled={disabled} onClick={()=>{setVisible(true);dialog.current?.showModal()}}><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h8a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h8"/></svg><span><strong>Avaliação guiada</strong><small>Avalie o veículo passo a passo</small></span><span aria-hidden="true">›</span></button>
    <dialog className="guided-dialog" aria-label="Regiões de intervenção" ref={dialog} onClose={()=>setVisible(false)}>
      {visible&&<div className="guided">
        <div className="guide-row"><strong>Regiões de intervenção</strong><button type="button" onClick={()=>dialog.current?.close()}>Fechar</button></div>
        <label>Buscar peça ou lado
          <input type="search" placeholder="Ex. capô ou motorista" value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        <div className="guide-layout">
          <div className="interactive-map" onClick={e=>select(e.target)} onKeyDown={e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(e.target)}}}
            dangerouslySetInnerHTML={{__html:diagram.replace(/data-region="([^"]+)"/g,(original,key)=>original+' aria-pressed="'+areas.some(([name,id])=>key===id&&regions.includes(name))+'"')}}/>
          <div className="guide-options">
            <button type="button" aria-pressed={regions.length===areas.length} onClick={()=>setRegions(regions.length===areas.length?[]:areas.map(([name])=>name))}>Veículo completo</button>
            {areas.map(([name])=><button key={name} type="button" aria-pressed={regions.includes(name)} onClick={()=>toggle(name)}>{name}</button>)}
          </div>
        </div>
        <span>Escolha apenas a peça com dano. Para restringir a lista, marque regiões no mapa.</span>
        {!pieces.length&&<span>Nenhuma peça encontrada. Revise os filtros ou use o mapa livre.</span>}
        {pieces.map(({code,item,existing,path})=><button type="button" className="guide-row" key={code} disabled={disabled} onClick={()=>{
          if(existing)dialog.current?.close()
          choose(code)
        }}><span>{item.name}{!item.name.includes(path[0])&&' · '+path[0]}</span><b>{existing?(existing.enabled?'Avaliar':'Abrir · inativa'):'+ Incluir'}</b></button>)}
      </div>}
    </dialog>
  </>
}
