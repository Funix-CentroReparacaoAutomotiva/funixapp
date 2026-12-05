import {useMemo,useState} from 'react'
import {DIAGNOSIS_INTENSITIES} from '../shared/commercial'
import type {DiagnosisIntensity} from '../shared/commercial'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import type {CiliaPreparedGroup} from '../shared/cilia-grouped-review'
import {ciliaDimensionOptions,ciliaGroupEvidence} from '../shared/cilia-dimension-assistance'
import {ciliaHistoryForGroup,CILIA_HISTORY_MIN_CASES} from '../shared/cilia-technical-history'
const intensityLabels:Record<DiagnosisIntensity,string>={leve:'Leve',moderado:'Moderado',severo:'Severo'}

export function CiliaDimensionAssistance({preview,group,disabled,onUse}:{preview:CiliaReviewPreview;group:CiliaPreparedGroup;disabled:boolean;onUse:(dimensionId:string)=>void}){
 const [diagnosis,setDiagnosis]=useState(''),[intensity,setIntensity]=useState<DiagnosisIntensity|''>('')
 const evidence=useMemo(()=>ciliaGroupEvidence(preview.rows,group),[preview.rows,group]),reference=preview.dimensionReference
 const history=ciliaHistoryForGroup(preview.dimensionHistory,group),historicalDimension=history?.dimensionId?preview.reviewCatalog.services.find(s=>s.id===group.serviceId)?.dimensions.find(d=>d.id===history.dimensionId&&!d.configurationIssue):null
 const available=reference?.diagnoses.filter(d=>reference.sets.some(s=>s.diagnosisId===d.id&&s.rules.some(r=>r.serviceId===group.serviceId)))??[]
 const options=ciliaDimensionOptions(reference,preview.reviewCatalog,group.serviceId,diagnosis,intensity)
 const methods=[evidence.replacement?evidence.replacement+' troca(s)':null,evidence.removal?evidence.removal+' R&I':null,evidence.repair?evidence.repair+' reparação(ões)':null,evidence.paint?evidence.paint+' pintura(s)':null].filter(Boolean).join(' · ')
 return <div className="cilia-dimension-assist">
  <small><b>Referência técnica Cilia:</b> {methods} · {evidence.hours===null?'Sem tempo elegível':evidence.hours.replace('.',',')+' h ('+(evidence.timeCount===evidence.operations?'total das operações':'parcial')+')'} · {evidence.timeCount}/{evidence.operations} operações com tempo elegível.</small>
  {(evidence.unknownTime>0||evidence.zeroTime>0||evidence.quantityReview>0)&&<small className="cilia-warning">{[evidence.unknownTime?evidence.unknownTime+' sem tempo verificável':null,evidence.zeroTime?evidence.zeroTime+' com tempo zero':null,evidence.quantityReview?evidence.quantityReview+' com quantidade a revisar':null].filter(Boolean).join(' · ')}. Sem conversão automática.</small>}
  {evidence.linksToReview>0&&<small className="cilia-warning">{evidence.linksToReview} vínculo(s) de peça a confirmar antes de dimensionar.</small>}
  <small>{evidence.prompt}</small>
  {history&&<small className="cilia-notice"><b>Histórico técnico FUNIX:</b> {history.cases} atendimento(s) com escopo e tempo idênticos. {history.state==='consistent'&&historicalDimension?'Dimensão recorrente: '+historicalDimension.name+'. Apenas referência; avalie independentemente.':history.state==='divergent'?'Avaliações divergentes; nenhuma dimensão sugerida.':'Histórico insuficiente ou dimensão indisponível; são necessários pelo menos '+CILIA_HISTORY_MIN_CASES+' atendimentos consistentes e atuais.'}</small>}
  <details>
   <summary>Consultar padrão técnico FUNIX (opcional)</summary>
   <div className="cilia-review-body">
    <small>Use uma avaliação técnica própria, a partir do veículo ou das fotos. O diagnóstico e a intensidade abaixo servem apenas para consultar regras nativas; não são lançados automaticamente. Ao usar uma dimensão diferente, revise novamente a quantidade e a justificativa.</small>
    {available.length===0?<small>Nenhuma recomendação nativa configurada para este serviço. Selecione a dimensão manualmente.</small>:<>
     <div className="cilia-review-grid">
      <label>Diagnóstico observado<select value={diagnosis} disabled={disabled} onChange={e=>{setDiagnosis(e.target.value);setIntensity('')}}><option value="">Selecionar diagnóstico</option>{available.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label>Intensidade observada<select value={intensity} disabled={disabled||!diagnosis} onChange={e=>setIntensity(e.target.value as DiagnosisIntensity|'')}><option value="">Selecionar intensidade</option>{DIAGNOSIS_INTENSITIES.map(i=><option key={i} value={i}>{intensityLabels[i]}</option>)}</select></label>
     </div>
     {diagnosis&&intensity&&(options.length?<div className="cilia-dimension-options">{options.map(o=><div key={o.dimensionId}><small>{o.name} · {o.selectedByDefault?'Padrão nativo':'Alternativa nativa'}</small><button type="button" disabled={disabled} className="primary-btn" onClick={()=>onUse(o.dimensionId)}>Usar dimensão {o.name}</button></div>)}</div>:<small>Não há dimensão recomendada e configurada para esta combinação. Avalie manualmente.</small>)}
    </>}
   </div>
  </details>
 </div>
}
