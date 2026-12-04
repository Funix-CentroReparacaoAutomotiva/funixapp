import {useState,useEffect,useEffectEvent} from 'react'
import {api} from './api'
import type {RequestFailure} from './api'
import type {CiliaComparison,CiliaReviewPreview,CiliaScopeReview} from '../shared/cilia-comparison'
import type {CiliaSteering} from '../shared/cilia-preview'
import {ciliaPendingExclusions} from '../shared/cilia-import'
import type {CiliaApplyResult,CiliaImportReceipt,CiliaExclusionKind} from '../shared/cilia-import'
import {money} from './money'
import {ciliaHourlyLabels,CILIA_HOURLY_NATIVE_SERVICES} from '../shared/cilia-hourly'
const labels={operation:'Operação não incluída',component:'Componente não incluído',unclassified:'Item sem classificação'} as const
export function CiliaApplyPanel({comparison,review,preview,file,steering,url,disabled,onAuthRequired,onBusy,onOpenScenario}:{comparison:CiliaComparison;review:CiliaScopeReview;preview:CiliaReviewPreview;file:File;steering:CiliaSteering;url:string;disabled:boolean;onAuthRequired:()=>void;onBusy:(value:boolean)=>void;onOpenScenario:(id:string)=>void}){
 const [reasons,setReasons]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[external,setExternal]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<CiliaImportReceipt|null>(null),[independent,setIndependent]=useState<string[]>([]),[partnerId,setPartnerId]=useState('')
 const calibrationGroups=review.groups.flatMap((g,i)=>{const line=comparison.calculation.lines.find(l=>l.id===comparison.groups[i]?.lineId);return line&&Object.values(CILIA_HOURLY_NATIVE_SERVICES).includes(g.serviceId)?[{anchor:g.operationIds[0]!,line}]:[]})
 const pending=ciliaPendingExclusions(comparison.pending),externalCount=comparison.calculation.lines.filter(l=>l.included&&l.execution==='external_confirmation').length
 const key=(kind:CiliaExclusionKind,id:string)=>kind+':'+id
 const complete=pending.every(p=>!!reasons[key(p.kind,p.id)]?.trim())
 const blocked=!!comparison.pending.unresolvedBlocks||!!comparison.calculation.errors.length||comparison.calculation.total===null||!comparison.calculation.lines.some(l=>l.included)
 const label=(kind:CiliaExclusionKind,id:string)=>{const row=preview.rows.find(r=>r.id===id||kind==='operation'&&r.operations.some(o=>o.sourceId===id));const op=row?.operations.find(o=>o.sourceId===id);return (row?.name??id)+(op?' · '+op.kind:'')}
 async function apply(){
  if(disabled||busy||blocked||!confirmed||!complete||(externalCount>0&&!external)||receipt)return
  setBusy(true);onBusy(true);setError('')
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   const r=await api<CiliaApplyResult>(url+'/aplicar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:preview.format,fileBase64:btoa(binary),steering,review,confirmed:true,externalServicesReviewed:external,independentGroupAnchors:independent,commercialPartnerId:partnerId||null,exclusions:pending.map(p=>({...p,reason:reasons[key(p.kind,p.id)]!}))})})
   setReceipt(r.receipt);onOpenScenario(r.receipt.scenarioId)
  }catch(e){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}
  finally{setBusy(false);onBusy(false)}
 }
 return <section className="cilia-simulation" aria-label="Criar cenário Cilia"><h3>Criar cenário FUNIX</h3>
  <p>Será criado um cenário separado, com as inclusões revisadas. Nenhum orçamento será emitido. As composições anteriores serão preservadas.</p>
  {blocked?<p className="cilia-warning">Corrija a leitura e a configuração do cálculo antes de importar.</p>:<>
   {pending.length>0&&<details open><summary>Escopo parcial · Justifique {pending.length} pendências que ficarão de fora</summary>{pending.map(p=><label key={key(p.kind,p.id)}>{labels[p.kind]} — {label(p.kind,p.id)}<input value={reasons[key(p.kind,p.id)]??''} maxLength={300} disabled={disabled||busy||!!receipt} onChange={e=>{setConfirmed(false);setReasons(prev=>({...prev,[key(p.kind,p.id)]:e.target.value}))}} placeholder="Motivo da exclusão"/></label>)}</details>}
   {externalCount>0&&<label className="cilia-checkbox"><input type="checkbox" checked={external} disabled={disabled||busy||!!receipt} onChange={e=>{setConfirmed(false);setExternal(e.target.checked)}}/> Confirmo a inclusão comercial de {externalCount} serviço(s) de terceiros; não é ordem de execução.</label>}
   {calibrationGroups.length>0&&<details><summary>Registrar avaliações independentes (opcional) · {independent.length} grupo(s)</summary><p>Marque apenas os grupos cuja dimensão e quantidade você avaliou no veículo ou nas fotos, sem copiar sugestões nem ajustar ao valor do parceiro. Só casos completos, diretos e com tempo elegível poderão contribuir para o histórico.</p>{calibrationGroups.map(({anchor,line})=><label className="cilia-checkbox" key={anchor}><input type="checkbox" checked={independent.includes(anchor)} disabled={disabled||busy||!!receipt} onChange={e=>{setConfirmed(false);setIndependent(prev=>e.target.checked?[...prev,anchor]:prev.filter(id=>id!==anchor))}}/> {line.pieceName} · {line.name} · {line.dimension} · Qtd. {line.quantity}</label>)}</details>}
   <div className="cilia-totals"><h4>Registrar proposta recebida</h4>
    {preview.identity?.issuerName&&<p>Emitente informado no XML: {preview.identity.issuerName}</p>}
    {(preview.commercialPartners?.length??0)>0?<label>Parceiro que enviou esta proposta (opcional)<select value={partnerId} disabled={disabled||busy||!!receipt} onChange={e=>{setPartnerId(e.target.value);setConfirmed(false)}}><option value="">Não vincular a parceiro</option>{preview.commercialPartners!.map(p=><option key={p.id} value={p.id}>{p.name} · {p.type}</option>)}</select></label>:<small>Nenhuma seguradora/associação cadastrada como pagadora neste Atendimento. O documento será registrado sem vínculo comercial.</small>}
    <p>Selecione somente o parceiro que efetivamente apresentou a proposta. A base FUNIX e os valores de origem serão congelados separadamente. Nenhum preço será alterado.</p>
   </div>
   <label className="cilia-checkbox"><input type="checkbox" checked={confirmed} disabled={disabled||busy||!!receipt||!complete||(externalCount>0&&!external)} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo a composição e {pending.length?'as exclusões justificadas':'o escopo revisado'}. Criar um novo cenário, sem emitir orçamento.</label>
   <button type="button" className="primary-btn" disabled={disabled||busy||!!receipt||!confirmed||!complete||(externalCount>0&&!external)} onClick={()=>void apply()}>{busy?'Criando cenário…':'Criar cenário Cilia'}</button>
  </>}
  {error&&<p role="alert" className="form-error">{error} Se houve falha de comunicação, repita a mesma solicitação; o documento não será duplicado.</p>}
  {receipt&&<p className="cilia-notice">Cenário registrado · {receipt.scenarioName} · {money(receipt.originalTotal)}. <button type="button" className="primary-btn" disabled={disabled} onClick={()=>onOpenScenario(receipt.scenarioId)}>Abrir cenário</button></p>}
 </section>
}
export function CiliaImportHistory({url,disabled,onOpenScenario,onAuthRequired}:{url:string;disabled:boolean;onOpenScenario:(id:string)=>void;onAuthRequired:()=>void}){
 const [entries,setEntries]=useState<CiliaImportReceipt[]|null>(null),[error,setError]=useState('')
 const auth=useEffectEvent(onAuthRequired)
 useEffect(()=>{let active=true;api<CiliaImportReceipt[]>(url+'/recibos').then(r=>{if(active)setEntries(r)}).catch((e:RequestFailure)=>{if(active){setError(e.message);if(e.status===401)auth()}});return()=>{active=false}},[url])
 return <details className="cilia-simulation"><summary>Importações anteriores ({entries?.length??'…'})</summary>{error&&<p role="alert">{error}</p>}{entries?.map(r=><article key={r.id} className="cilia-priced"><strong>{r.scenarioName} · {r.format.toUpperCase()}</strong><span>{r.serviceCount} serviços · {r.componentCount} componentes · {r.excludedCount} exclusões · Total original: {money(r.originalTotal)}</span>{r.commercialEvidence&&<><small>{r.commercialEvidence.partner?('Parceiro confirmado: '+r.commercialEvidence.partner.name):'Sem parceiro confirmado'} · {r.commercialEvidence.source.state==='xml-verified'?'XML conciliado':r.commercialEvidence.source.state==='pdf-summary-verified'?'Resumo PDF conciliado':'Origem não conciliada'}</small><small>Proposta Cilia (mão de obra do documento): {r.commercialEvidence.source.labor===null?'Indisponível':money(r.commercialEvidence.source.labor)} · Base FUNIX (mão de obra): {r.commercialEvidence.native.labor===null?'Indisponível':money(r.commercialEvidence.native.labor)} · {r.commercialEvidence.laborPercent===null?'Sem aderência certificada':r.commercialEvidence.laborPercent.replace('.',',')+'% de aderência'}</small><small>Peças da oficina na origem: {r.commercialEvidence.source.workshopParts===null?'—':money(r.commercialEvidence.source.workshopParts)} · Total geral Cilia: {r.commercialEvidence.source.global===null?'—':money(r.commercialEvidence.source.global)} · {r.format==='xml'?'Líquido da oficina':'Líquido informado no PDF'}: {(r.commercialEvidence.source.workshopNet??r.commercialEvidence.source.pdfNetTotal)===null?'—':money((r.commercialEvidence.source.workshopNet??r.commercialEvidence.source.pdfNetTotal)!)}</small>{r.commercialEvidence.categories.filter(c=>c.operationCount||c.nativeLabor!==null).map(c=><small key={c.category}>{ciliaHourlyLabels[c.category]}: {c.sourceGross===null?'—':money(c.sourceGross)} / {c.nativeLabor===null?'—':money(c.nativeLabor)} · {c.percent!==null?c.percent.replace('.',',')+'%':'sem comparação certificada'}</small>)}<small>{r.commercialEvidence.independentlyReviewed?'Avaliação independente confirmada':'Avaliação independente não confirmada integralmente'}</small></>}{r.latestIssued&&<small>Última emissão deste cenário: {money(r.latestIssued.total)} · {r.latestIssued.label}{r.latestIssued.cancelled?' · Cancelada':''}. Pode ter escopo alterado; não significa pagamento ou aprovação.</small>}<small>Hash do arquivo: {r.evidenceSha256.slice(0,16)}…</small>{r.available?<button type="button" disabled={disabled} onClick={()=>onOpenScenario(r.scenarioId)}>Abrir cenário</button>:<small>Cenário removido; recibo preservado.</small>}</article>)}{entries?.length===0&&<p>Nenhuma importação registrada.</p>}</details>
}
