import {useState} from 'react'
import type {CatalogItem, DiagnosisItem} from '../shared/commercial'
import {serviceDisplayName} from '../shared/commercial-curation'
import {guideOptions, guidedPatch, samples} from './guided-assessment'

type Props = {piece:DiagnosisItem; catalog:CatalogItem[]; onApply:(patch:Partial<DiagnosisItem>)=>void}

export function GuidedAssessment({piece,catalog,onApply}:Props) {
  const [sample,setSample] = useState<typeof samples[number] | null>(null)
  const [service,setService] = useState('')
  const [dimension,setDimension] = useState('')
  const [diagnosis,setDiagnosis] = useState('')
  if (!sample) return <details>
    <summary style={{cursor:'pointer'}}>Avaliação guiada · exemplo sintético</summary>
    <p>Qual sinal deseja simular? Os itens são escolhidos pela ordem do catálogo, sem relação técnica com a peça.</p>
    <div style={{display:"flex",gap:16}}>{samples.map(s => <button key={s.name} type="button" className="suggestion-link" onClick={()=>setSample(s)}>{s.name}</button>)}</div>
  </details>

  const {services,dimensions,diagnoses} = guideOptions(piece,catalog)
  const pick = (items:CatalogItem[]) => items[sample.slot]?.id ?? items[0]?.id ?? ''
  const diagnosisId = piece.diagnosisId || diagnosis || pick(diagnoses)
  const serviceId = service || pick(services)
  const sizes = dimensions.filter(d => d.serviceId === serviceId)
  const dimensionId = dimension || pick(sizes)
  const intensity = piece.intensity ?? sample.intensity
  const ready = diagnoses.some(d => d.id === diagnosisId) && services.some(s => s.id === serviceId)
    && sizes.some(d => d.id === dimensionId) && piece.services.length < 50
  function cancel() {
    setSample(null)
    setService('')
    setDimension('')
    setDiagnosis('')
  }
  return <div style={{display:'grid',gap:8,marginBlock:12,gridTemplateColumns:'minmax(0,1fr)'}}>
    <strong>{sample.name} · simulação sintética</strong>
    <span>Sem validade técnica. Use em Atendimento de teste. Aplicar salva na composição e pode alterar o preço.</span>
    {ready ? <>
      <label>Diagnóstico {piece.diagnosisId ? '(mantido)' : '(sugerido)'}
        <select value={diagnosisId} disabled={!!piece.diagnosisId} onChange={e=>setDiagnosis(e.target.value)}>
          {diagnoses.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <span>Intensidade {piece.intensity ? 'mantida' : 'sugerida'}: {intensity}</span>
      <label>Serviço a acrescentar
        <select value={serviceId} onChange={e=>{setService(e.target.value);setDimension('')}}>
          {services.map(s=><option key={s.id} value={s.id}>{serviceDisplayName(s.id,s.name)}</option>)}
        </select>
      </label>
      <label>Dimensão sugerida
        <select value={dimensionId} onChange={e=>setDimension(e.target.value)}>
          {sizes.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <span>Quantidade sugerida: {sample.quantity}. Edite livremente após aplicar.</span>
      <button type="button" className="suggestion-link" onClick={()=>{
        const patch = guidedPatch(piece,catalog,{diagnosisId,intensity,serviceId,dimensionId,quantity:sample.quantity})
        if (patch) {cancel(); onApply(patch)}
      }}>Aplicar à avaliação e salvar</button>
    </> : <p>Sem combinação disponível. Confira o diagnóstico, o limite de serviços e se há um serviço novo com dimensão ativa.</p>}
    <button type="button" className="suggestion-link" onClick={cancel}>Cancelar simulação</button>
  </div>
}
