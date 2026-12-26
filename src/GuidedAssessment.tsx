import {useEffect,useEffectEvent,useState} from 'react'
import {catalogItemUsable,type CatalogItem,type DiagnosisItem,type DiagnosisIntensity,type DiagnosisRecommendation} from '../shared/commercial'
import {serviceDisplayName} from '../shared/commercial-curation'
import {guideRegions,type Sizing} from '../shared/guide-regions'
import {guideOptions,guidedComposition,reviewSuggestions,uniqueDimension} from './guided-assessment'
import {api} from './api'
import './guided.css'

type Preview=(input:{code:string;diagnosisId:string;intensity:DiagnosisIntensity;zones:string[];access:string})=>{items:DiagnosisRecommendation[];sizing:Sizing}
type Props = {compact?:boolean;disabled?:boolean;preview?:Preview;piece:DiagnosisItem; catalog:CatalogItem[]; onApply:(patch:Partial<DiagnosisItem>)=>void}
type Line = {serviceId:string;dimensionId:string;selected:boolean;source:string}
const sketches:Record<string,string[]>={
  corpo:['M38 31Q120 12 202 31L194 72Q120 89 46 72Z','M38 31L15 14L20 62L46 72Z M202 31L225 14L220 62L194 72Z','M44 18h18v8H44Z M178 18h18v8h-18Z'],
  lente:['M35 35Q73 15 196 34L168 70Q94 85 35 53Z','M35 35Q73 15 196 34L207 19Q74 0 35 35Z','M23 32h12v21H23Z M183 53h18v12h-18Z'],
  capo:['M46 19Q120 30 194 19L208 82Q120 99 32 82Z','M59 21L81 89L93 90L74 22Z M181 21L159 89L147 90L166 22Z','M48 8H67V21H48Z M173 8H192V21H173Z'],
  plano:['M38 48H204L195 89H38Z M38 39L79 9H194L204 39Z M60 35H190L186 16H82Z','M38 39H204V48H38Z','M25 39H38V52H25Z M25 68H38V82H25Z'],
  arco:['M22 30Q106 2 213 32V83H190Q120-8 50 83H22Z','M50 83Q120-8 190 83H171Q120 24 69 83Z','M10 32H22V52H10Z M213 32H225V52H213Z'],
  teto:['M52 24H188V81H52Z','M32 13H208V92H32Z M52 24V81H188V24Z','M20 16H32V30H20Z M208 16H220V30H208Z']
}

export function GuidedAssessment(props:Props) {
  const [open,setOpen]=useState(false)
  const part=props.catalog.find(c=>c.kind==='peca'&&c.id===props.piece.pieceId&&catalogItemUsable(c))
  const code=part?.code??''
  const regions=guideRegions.get(code)
  if(!regions)return props.compact?<button type="button" className="piece-guide" disabled title="Guia indisponível para esta peça">Guia</button>:null
  if(!props.piece.enabled||props.piece.pieceReviewPending)return props.compact?<button type="button" className="piece-guide" disabled title="Habilite e confira a peça">Guia</button>:<p>Confira a identificação e habilite a peça para avaliar com o guia.</p>
  if(props.compact)return <><button type="button" className="piece-guide" disabled={props.disabled} aria-expanded={open} onClick={()=>setOpen(v=>!v)}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h8a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h8"/></svg>Guia</button>{open&&!props.disabled&&<div className="piece-guide-panel"><Inspection {...props} regions={regions} code={code} cancel={()=>setOpen(false)}/></div>}</>
  return open?<Inspection {...props} regions={regions} code={code} cancel={()=>setOpen(false)}/>:
    <button type="button" className="guide-trigger" onClick={()=>setOpen(true)}>Avaliação guiada · {part?.name}</button>
}

function Inspection({preview,piece,catalog,onApply,regions,code,cancel}:Props&{regions:string[];code:string;cancel:()=>void}) {
  const {services,dimensions,diagnoses}=guideOptions(piece,catalog)
  const [zones,setZones]=useState<string[]>([])
  const [diagnosisId,setDiagnosis]=useState(piece.diagnosisId??'')
  const [intensity,setIntensity]=useState<DiagnosisIntensity|''>(piece.intensity??'')
  const [access,setAccess]=useState('')
  const [lines,setLines]=useState<Line[]|null>(null)
  const [sizing,setSizing]=useState<Sizing|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const shape=['capo','tampa_porta_malas'].includes(code)?'capo':regions.includes('arco')?'arco':code==='teto_chapa'?'teto':regions[0]
  function toggle(zone:string){
    if(busy)return
    setAccess('')
    setZones(old=>old.includes(zone)?old.filter(z=>z!==zone):[...old,zone])
  }
  const [editing,setEditing]=useState(false)
  const [detailed,setDetailed]=useState(false)
  const askAccess=zones.some(z=>['plano','corpo','carcaça','arco','vinco'].includes(z))
  const available=services.filter(s=>!lines?.some(l=>l.serviceId===s.id))
  const selected=lines?.filter(l=>l.selected)??[]
  const ready=!!intensity&&diagnoses.some(d=>d.id===diagnosisId)
  async function review(){
    if(!ready)return
    setBusy(true)
    setError('')
    try{
      if(preview){
        const sample=preview({code,diagnosisId,intensity,zones:detailed?zones:[],access:detailed&&askAccess?access:''})
        setSizing(sample.sizing)
        setLines(reviewSuggestions(services,dimensions,sample.items,sample.sizing))
        return
      }
      const [rules,estimate]=await Promise.allSettled([
        api<{items:DiagnosisRecommendation[]}>('/api/recomendacoes?'+new URLSearchParams({diagnosisId,intensity})),
        detailed&&askAccess&&!!access&&access!=='unknown'?api<{sizing:Sizing|null}>('/api/avaliacao/dimensionamento?'+new URLSearchParams({code,intensity,zones:zones.join(','),access})):Promise.resolve({sizing:null})
      ])
      if(rules.status==='rejected'){setError('Não foi possível consultar as recomendações. Tente novamente ou use a avaliação livre.');return}
      const result=estimate.status==='fulfilled'?estimate.value.sizing:null
      setSizing(result)
      setLines(reviewSuggestions(services,dimensions,rules.value.items,result))
    }finally{setBusy(false)}
  }
  const autoReview=useEffectEvent(review)
  // A review is read-only. Returning to inspection opts out of automatic review.
  useEffect(()=>{
    if(editing||detailed||!ready||busy||lines||error)return
    const timer=window.setTimeout(()=>void autoReview(),0)
    return ()=>window.clearTimeout(timer)
  },[editing,detailed,ready,busy,lines,error])
  function update(id:string,changes:Partial<Line>){
    setLines(old=>old?.map(l=>l.serviceId===id?{...l,...changes}:l)??null)
  }
  function apply(){
    if(!intensity||!ready)return
    const patch=guidedComposition(piece,catalog,selected.map(({serviceId,dimensionId})=>({diagnosisId,intensity,serviceId,dimensionId,quantity:'1'})))
    if(!patch){setError('Confira dimensões, serviços disponíveis e o limite de 50 serviços.');return}
    cancel()
    onApply(patch)
  }
  return <div className="guided">
    <div className="guide-row"><strong>{lines?'2 · Revisar composição':'1 · Inspecionar a peça'}</strong><button type="button" onClick={cancel}>Cancelar</button></div>
    {!lines?<>
      <label>Diagnóstico {piece.diagnosisId&&'· mantido'}
        <select value={diagnosisId} disabled={busy||!!piece.diagnosisId} onChange={e=>setDiagnosis(e.target.value)}>
          <option value="">Selecionar…</option>{diagnoses.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <label>Intensidade {piece.intensity&&'· mantida'}
        <select value={intensity} disabled={busy||!!piece.intensity} onChange={e=>setIntensity(e.target.value as DiagnosisIntensity)}>
          <option value="">Selecionar…</option><option value="leve">Leve · localizado</option><option value="moderado">Moderado · extensão intermediária</option><option value="severo">Severo · dano amplo ou profundo</option>
        </select>
      </label>
      {intensity==='severo'&&<span>Verifique reparabilidade e danos nas peças adjacentes. A intensidade isolada não determina a troca.</span>}
      <button type="button" aria-expanded={detailed} disabled={busy} onClick={()=>setDetailed(!detailed)}>Detalhar regiões e acesso · opcional</button>
      {detailed&&<>
      <span>Onde há dano? Marque uma ou mais regiões.</span>
      {sketches[shape]&&<svg className="guide-svg" viewBox="0 0 240 100" aria-label="Regiões da peça">
        {sketches[shape].map((d,i)=><path d={d} key={regions[i]} role="button" tabIndex={0} aria-label={regions[i]} aria-pressed={zones.includes(regions[i])} onClick={()=>toggle(regions[i])} onKeyDown={e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();toggle(regions[i])}}}><title>{regions[i]}</title></path>)}
      </svg>}
      <div className="guide-options">{regions.map(z=><button key={z} type="button" disabled={busy} aria-pressed={zones.includes(z)} onClick={()=>toggle(z)}>{z}</button>)}</div>
      {zones.some(z=>['suportes','guias','fixações','dobradiças'].includes(z))&&<span>Confira pontos de montagem, folgas e encaixe com as peças vizinhas antes de definir o reparo.</span>}
      {zones.includes('lente')&&<span>Confira também a vedação e os suportes do conjunto óptico.</span>}
      {askAccess&&<label>Como é o acesso interno?
        <select disabled={busy} value={access} onChange={e=>setAccess(e.target.value)}><option value="">Selecionar…</option><option value="free">Livre</option><option value="restricted">Restrito por reforço ou obstáculo</option><option value="unknown">A verificar</option></select>
      </label>}
      </>}
      {!editing&&!detailed&&!error?<span role="status">{busy?'Consultando…':'As sugestões aparecem assim que houver diagnóstico e intensidade.'}</span>:<button className="guide-apply" type="button" disabled={!ready||busy} onClick={()=>void review()}>{busy?'Consultando…':'Revisar serviços'}</button>}
    </>:<>
      <span>{diagnoses.find(d=>d.id===diagnosisId)?.name} · {intensity}{detailed&&zones.length>0&&' · '+zones.join(', ')}</span>
      {intensity==='severo'&&<span>Verifique reparabilidade e danos nas peças adjacentes antes de aplicar.</span>}
      <span>{lines.length?'Confira as recomendações por diagnóstico e intensidade.':'Sem novas recomendações para esta combinação.'} Selecione apenas trabalhos pertinentes à peça.</span>
      {lines.map(l=>{
        const service=services.find(s=>s.id===l.serviceId)!
        const effort=sizing?.results.find(r=>r.serviceId===service.id)
        return <div className="guide-service" key={service.id}>
          <label><input type="checkbox" checked={l.selected} onChange={e=>update(service.id,{selected:e.target.checked})}/>{serviceDisplayName(service.id,service.name)} · {l.source}</label>
          {l.selected&&<label>Dimensão · quantidade 1
            <select value={l.dimensionId} onChange={e=>update(service.id,{dimensionId:e.target.value})}>
              <option value="">Selecionar…</option>
              {dimensions.filter(d=>d.serviceId===service.id).map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>}
          {effort&&<span>Esforço · {effort.raw} pts, após limite {effort.limited}, classe {effort.standard} pts ({dimensions.find(d=>d.id===effort.dimensionId)?.name}). Versão {sizing?.version}.</span>}
        </div>
      })}
      {available.length>0&&<label>Acrescentar serviço do catálogo
        <select value="" onChange={e=>{if(e.target.value)setLines([...lines,{serviceId:e.target.value,dimensionId:uniqueDimension(dimensions,e.target.value),selected:true,source:'Manual'}])}}>
          <option value="">Selecionar…</option>{available.map(s=><option key={s.id} value={s.id}>{serviceDisplayName(s.id,s.name)}</option>)}
        </select>
      </label>}
      {!sizing?.results.length&&<span>Sem pontuação disponível. Confira a dimensão no catálogo.</span>}
      <span>{preview?'Homologação local • sem gravação. Sem detalhes, exemplo de uma região sem adicional de acesso.':'Aplicar salva e pode alterar o preço. A composição continua editável.'}</span>
      <button className="guide-apply" type="button" disabled={!selected.length||selected.some(l=>!l.dimensionId)} onClick={apply}>{preview?'Aplicar ao exemplo':'Aplicar à avaliação e salvar'} ({selected.length})</button>
      <button type="button" onClick={()=>{setEditing(true);setLines(null);setError('')}}>Rever diagnóstico ou detalhar regiões</button>
    </>}
    {error&&<span role="alert">{error}</span>}
  </div>
}
