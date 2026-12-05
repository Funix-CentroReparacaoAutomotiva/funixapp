import {useEffect,useEffectEvent,useRef,useState} from 'react'
import type {ReactNode} from 'react'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import type {CiliaPreviewCapabilities,CiliaPreviewRow,CiliaSteering,CiliaPdfFinancial,CiliaPdfLaborReconciliation} from '../shared/cilia-preview'
import './cilia-preview.css'
import {CiliaScopeEditor} from './CiliaScopeEditor'
import {CiliaImportHistory} from './CiliaApplyPanel'
import type {CiliaDictionary} from '../shared/cilia-dictionary'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'

const labels={T:'Troca',RI:'Remoção e instalação',R:'Reparação',P:'Pintura',manual:'Serviço manual'} as const
const issueLabels:Record<string,string>={
 UNKNOWN_TITLE:'Nome ainda sem equivalência no catálogo',NATIVE_CATALOG_GAP_REVIEW:'Componente sem correspondência específica no catálogo observado',SOURCE_SCOPE_AMBIGUOUS:'Descrição sem identidade ou posição suficiente',SOURCE_MULTI_PIECE_REVIEW:'Conjunto ou múltiplas peças: definir composição individualmente',SOURCE_SERVICE_NOT_PART_REVIEW:'Descrição de serviço: revisar classificação e peça de referência',SOURCE_CANCELLED_PART_REVIEW:'Peça indicada como cancelada: conferir revisão e escopo',STEERING_REVIEW:'Confirme a posição do volante para definir o lado',
 GROUP_SCOPE_REVIEW:'Revisar agrupamento da peça',IDENTITY_REVIEW:'Identidade da peça a conferir',SCOPE_REVIEW:'Conferir cobertura',
 ITEM_TYPE_REVIEW:'Tipo de item não confirmado',SUPPLY_REVIEW:'Fornecimento a conferir',STRUCTURAL_METHOD_REVIEW:'Método estrutural a conferir',
 SPECIALTY_METHOD_REVIEW:'Especialidade a conferir',SPECIALTY_TITLE_REVIEW:'Especialidade sugerida pela nomenclatura, não informada no PDF; confirme a operação',MANUAL_OPERATION_REVIEW:'Operação ou tipo de item a conferir',
 REMOVAL_METHOD_REVIEW:'Método de desmontagem/montagem a definir',REPAIR_METHOD_REVIEW:'Método de reparação a definir',
 PAINT_SCOPE_REVIEW:'Escopo de pintura a revisar',AMOUNT_UNKNOWN:'Valor da operação não informado',
 ZERO_TIME_SCOPE_REVIEW:'Tempo zero: confirmar escopo',PDF_SOURCE_REVIEW:'Origem PDF: confira com o documento',
 FINANCIAL_INTEGRITY_UNVERIFIED:'Valores por operação não conciliados',MANUAL_OR_UNSPECIFIED_OPERATION_REVIEW:'Nenhuma operação explícita; conferir item',
 PRICE_NOT_DISCLOSED:'Preço omitido no documento',PART_CODE_NOT_DISCLOSED:'Código não informado',
 OPERATION_TIME_UNKNOWN:'Tempo não informado',DISCOUNT_UNIT_UNCONFIRMED:'Unidade do desconto não comprovada',
 REVISION_MARKER_REVIEW:'Marcador de revisão a conferir',NO_RECOGNIZED_ITEM_TABLE:'Nenhuma tabela Cilia reconhecida',
 NO_PARSED_ITEMS:'Nenhum item reconhecido',UNRESOLVED_SOURCE_BLOCKS:'Há linhas não interpretadas',
 TABLE_END_UNCONFIRMED:'Fim da tabela não confirmado',CONTINUATION_LAYOUT_REVIEW:'Conferir linha recuperada em página com largura diferente',MANUAL_SERVICE_REVIEW:'Serviço manual a revisar',
 FINANCIAL_COMPARISON_UNAVAILABLE:'Conciliação da origem indisponível'
}
function issueLabel(code:string){
 const key=code.split(':')[0]!
 if(key.startsWith('TABLE_CONTINUATION_REVIEW_PAGE_'))return 'Conferir continuação de tabela na página '+key.split('_').at(-1)
 if(key.startsWith('SERVICE_CATALOG_UNAVAILABLE'))return 'Serviço candidato indisponível no catálogo'
 if(key.startsWith('CATALOG_CODE_'))return 'Código candidato indisponível ou ambíguo no catálogo'
 if(key.startsWith('PDF_SUMMARY_')){
  const what=code.split(':')[1]
  const names:Record<string,string>={labor:'mão de obra',workshopParts:'peças da oficina',partnerParts:'peças de terceiros',workshopGross:'bruto da oficina',workshopDiscount:'desconto da oficina',partnerGross:'bruto de terceiros',partnerDiscount:'desconto de terceiros',generalTotal:'total geral',partnerIncluded:'fornecimento de terceiros incluído',uncoveredIncluded:'sem cobertura',parts:'seção de peças',workshop_parts:'peças da oficina',partner_parts:'peças de terceiros',workshop_discount:'desconto da oficina',partner_discount:'desconto de terceiros',general:'total geral',repeated_total:'total geral repetido',net:'líquido geral',partner_adjustment:'dedução de peças de terceiros',uncovered_adjustment:'dedução sem cobertura'}
  const suffix=what?': '+(names[what]??'campo financeiro'):''
  const messages:Record<string,string>={PDF_SUMMARY_UNAVAILABLE:'Resumo financeiro fora do perfil reconhecido',PDF_SUMMARY_FOOTER_REVIEW:'Valores finais ausentes, sobrepostos ou ambíguos',PDF_SUMMARY_FIELD_MISSING:'Campo não localizado',PDF_SUMMARY_FIELD_REVIEW:'Valor não confirmado',PDF_SUMMARY_DUPLICATE:'Campo duplicado',PDF_SUMMARY_ADDITION_REVIEW:'Valor adicional não confirmado',PDF_SUMMARY_MISMATCH:'Divergência aritmética'}
  return (messages[key]??'Resumo financeiro a conferir')+suffix
 }
 if(key==='TOTAL_MISMATCH')return 'Diferença nos totais da origem: '+code.split(':').slice(1).join(':')
 return issueLabels[key]??'Conferir: '+code
}
export function Issues({issues}:{issues:string[]}){return issues.length>0?<details className="cilia-issues"><summary>Pendências ({new Set(issues).size})</summary><ul>{[...new Set(issues)].map(i=><li key={i}>{issueLabel(i)}</li>)}</ul></details>:null}
const value=(v:string|null)=>v===null?'Não informado':money(v)
function Row({row,matches}:{row:CiliaPreviewRow;matches:CiliaReviewPreview['dictionary']['matches']}){
 return <article className="cilia-row" aria-label={row.name}>
  <div className="cilia-source"><span className="cilia-kicker">CILIA · ORIGEM</span><strong>{row.name}</strong>
   <span className="cilia-muted">{[row.code?'Código '+row.code:'Sem código', 'Qtd. '+row.quantity,row.scope,row.area?'Área '+row.area:null,row.sourceType,row.revisionMarker,row.page?'Pág. '+row.page:null].filter(Boolean).join(' · ')}</span>
   <span>Fornecimento: <b>{row.supply}</b>{row.supplyKind==='partner'?' (terceiro)':row.supplyKind==='unknown'?' (a conferir)':''}</span>
   <span>Preço líquido informado: <b>{value(row.netPrice)}</b></span>
   <details><summary>Dados de preço</summary><div>Preço bruto: {value(row.grossPrice)}</div><div>Desconto: {row.discount.value===null?'Não informado':row.discount.raw+(row.discount.unit==='percent'&&!row.discount.raw.endsWith('%')?'%':row.discount.unit==='unspecified'?' (unidade a conferir)':'')}</div></details>
   {row.operations.length?<ul className="cilia-ops">{row.operations.map(op=><li key={op.sourceId}><b>{labels[op.kind]}</b> · {op.hours===null?'Tempo não informado':op.hours.replace('.',',')+' h'}{op.rate!==null?' · '+money(op.rate)+'/h':''}{op.amount!==null?' · '+money(op.amount):''}</li>)}</ul>:<span className="cilia-muted">Nenhuma operação explícita.</span>}
  </div>
  <div className="cilia-native"><span className="cilia-kicker">FUNIX · SUGESTÕES</span>
   {row.piece.candidates.length?<><strong>{row.piece.candidates.map(p=>p.name).join(' / ')}</strong><small>{row.piece.state==='candidate'?'Equivalência candidata':'Equivalência a revisar'} · Não aprovada</small></>:<strong className="cilia-warning">Peça sem equivalência confirmada</strong>}
   {row.grouping&&<small className="cilia-notice">Agrupamento sugerido: {row.grouping.name}. {row.grouping.reason}</small>}
   {row.operations.map(op=><div key={op.sourceId} className="cilia-service"><b>{labels[op.kind]}</b>{op.candidates.length?op.candidates.map(c=><div key={c.serviceId}><span>{c.name}</span>{c.dimensions.length?<details><summary>Dimensões possíveis ({c.dimensions.length})</summary><ul>{c.dimensions.map(d=><li key={d.dimensionId}>{d.name}</li>)}</ul></details>:<small>Sem dimensão disponível</small>}</div>):<small>Serviço a definir</small>}<Issues issues={op.issues}/></div>)}
   <Issues issues={[...row.issues,...row.piece.issues]}/>
   {matches.filter(m=>row.operations.some(op=>op.sourceId===m.operationId)).map(m=><p key={m.operationId} className={m.entry.state==='active'?'cilia-notice':'cilia-warning'}>{m.entry.state==='active'?'Dicionário revisado: '+m.entry.pieceName+' · '+m.entry.serviceName+' (sugestão)':'Dicionário desatualizado — não reutilizado'}</p>)}
   <span className="cilia-muted">Preço FUNIX: aguardando revisão técnica</span>
  </div>
 </article>
}
function PdfFinancialSummary({summary}:{summary:CiliaPdfFinancial}){
 const v=summary.values,verified=summary.state==='summary-verified'
 const entries:[string,string|null][]=[
  ['Mão de obra líquida',v.labor],['Peças da oficina (líquido)',v.workshopParts],
  ['Peças de terceiros (líquido)',v.partnerParts],['Total geral informado',v.generalTotal],
  ...(summary.adjustmentKind?[[summary.adjustmentKind==='participation'?'Participação':summary.adjustmentKind==='uncovered'?'Sem cobertura (DNC)':'Dedução de peças de terceiros',v.adjustment] as [string,string|null]]:[]),
  ['Líquido geral informado',v.netTotal]
 ]
 return <section className="cilia-totals" aria-label="Resumo financeiro do PDF">
  <h4>Resumo financeiro do PDF {summary.page?'· pág. '+summary.page:''}</h4>
  <p className={verified?'cilia-notice':'cilia-warning'}>{verified?'Aritmética do resumo conciliada.':'Resumo financeiro a conferir.'} Valores ausentes não são zero. O líquido geral não representa necessariamente a receita da oficina.</p>
  <dl>{entries.map(([label,val])=><div key={label}><dt>{label}</dt><dd>{value(val)}</dd></div>)}</dl>
  <details><summary>Brutos, descontos e valores adicionais informados</summary><dl>{([
   ['Bruto de peças da oficina',v.workshopGross],['Desconto de peças da oficina',v.workshopDiscount],
   ['Bruto de peças de terceiros',v.partnerGross],['Desconto de peças de terceiros',v.partnerDiscount],
   ['Peças de terceiros incluídas no total',v.partnerIncluded],['Sem cobertura incluída no total',v.uncoveredIncluded]
  ] as [string,string|null][]).map(([label,val])=><div key={label}><dt>{label}</dt><dd>{value(val)}</dd></div>)}</dl></details>
  <Issues issues={summary.issues}/>
 </section>
}
const laborIssues:Record<string,string>={SUMMARY_NOT_VERIFIED:'Resumo financeiro não conciliado',RATES_NOT_VERIFIED:'Tarifas não comprovadas',NO_OPERATIONS:'Nenhuma operação explícita',TABLE_REVIEW:'Tabela de itens a conferir',COVERAGE_REVIEW:'Cobertura diferente de impacto ou dedução DNC',REVISION_REVIEW:'Marcadores de revisão de itens',UNCLASSIFIED_OR_MANUAL:'Item sem operação explícita ou serviço manual',OPERATION_REVIEW:'Quantidade, tempo ou tarifa a conferir',LABOR_SUM_MISMATCH:'Soma conhecida difere da mão de obra declarada',TIME_NOT_DISCLOSED:'Tempo individual não declarado'}
function PdfLaborSummary({labor}:{labor:CiliaPdfLaborReconciliation}){
 return <section className="cilia-totals" aria-label="Conciliação de mão de obra do PDF">
  <h4>Conciliação de mão de obra do PDF</h4>
  <p className={labor.state==='verified'?'cilia-notice':'cilia-warning'}>{labor.state==='verified'?'Todas as operações conciliadas exatamente com a mão de obra declarada. A comparação exige placa coincidente e revisão nativa.':labor.state==='partial-match'?'A soma dos valores conhecidos fecha com o resumo, mas há tempos não declarados. Não foram presumidos como zero.':labor.state==='unavailable'?'Evidência insuficiente para conciliar a mão de obra.':'A mão de obra requer conferência.'}</p>
  <dl><div><dt>Operações com valor horário conhecido</dt><dd>{labor.pricedCount}/{labor.operationCount}</dd></div><div><dt>Soma conhecida (horas × tarifa)</dt><dd>{value(labor.knownLabor)}</dd></div><div><dt>Mão de obra declarada</dt><dd>{value(labor.reportedLabor)}</dd></div><div><dt>Diferença (declarada menos conhecida)</dt><dd>{value(labor.difference)}</dd></div></dl>
  {labor.issues.length>0&&<details><summary>Motivos da pendência</summary><ul>{labor.issues.map(issue=><li key={issue}>{laborIssues[issue]??issue}</li>)}</ul></details>}
  <small>Somente mão de obra. Não certifica peças, líquido geral, execução ou autorização de reparo.</small>
 </section>
}
function Results({r,children}:{r:CiliaReviewPreview;children:ReactNode}){
 const [onlyPending,setOnlyPending]=useState(false)
 const pending=(row:CiliaPreviewRow)=>row.issues.length>0||row.piece.state!=='candidate'||row.operations.some(op=>op.issues.length>0||!op.candidates.length||op.candidates.every(c=>!c.dimensions.length))
 const rows=onlyPending?r.rows.filter(pending):r.rows
 return <section className="cilia-results" aria-label="Prévia do orçamento Cilia">
  <h3>Prévia · {r.format.toUpperCase()}</h3>
  {r.identity&&<p>{r.identity.issuerName} · Orçamento {r.identity.number} · Revisão {r.identity.revision} · {r.identity.status}</p>}
  <p role="status" className={'cilia-status'+(r.plateComparison==='match'?'':' cilia-warning')}>{r.plateComparison==='match'?'Placas coincidentes (confirme a identidade).':r.plateComparison==='mismatch'?'Atenção: placa do arquivo diverge do Atendimento.':'Placa da origem não comprovada. Confira o veículo.'} {(r.identity?.plate??r.pdfVehicle?.plate)&&'Arquivo: '+(r.identity?.plate??r.pdfVehicle?.plate)+'. '}{r.attendance.plate&&'Atendimento: '+r.attendance.plate+'.'}</p>
  <div className="cilia-summary"><div><strong>{r.rows.length}</strong><small>Itens lidos</small></div><div><strong>{r.rows.reduce((n,row)=>n+row.operations.length,0)}</strong><small>Operações</small></div><div><strong>{r.unresolved.length}</strong><small>Blocos a conferir</small></div><div><strong>{r.rows.filter(row=>row.piece.candidates.length===1).length}</strong><small>Peças candidatas</small></div></div>
  {r.reportedTotals&&<div className="cilia-totals"><h4>Valores informados pelo Cilia</h4><dl>{[
   ['Total geral',r.reportedTotals.global],['Total líquido informado',r.reportedTotals.workshopNet],['Mão de obra',r.reportedTotals.labor],['Peças da oficina',r.reportedTotals.workshopParts],['Franquia',r.reportedTotals.deductible],['Dedução',r.reportedTotals.deduction]
  ].map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{money(amount)}</dd></div>)}</dl></div>}
  {r.pdfFinancial&&<PdfFinancialSummary summary={r.pdfFinancial}/>}
  {r.pdfLabor&&<PdfLaborSummary labor={r.pdfLabor}/>}
  <p className="cilia-notice">{r.financialIntegrity==='verified'?'A origem XML conciliou no perfil suportado. Isso não valida o orçamento FUNIX.':r.format==='pdf'?'O resumo do PDF não comprova valores líquidos individuais. A placa, quando lida, exige confirmação do veículo. É possível comparar somente mão de obra integralmente conciliada; a comparação do total e o desconto permanecem indisponíveis.':'A conciliação da origem XML requer revisão.'} A prévia não altera o Atendimento, não cria cenário ou orçamento e não aprova nenhuma composição.</p>
  {children}
  <Issues issues={r.issues}/>
  {r.unresolved.length>0&&<details className="cilia-unresolved"><summary>Linhas não interpretadas ({r.unresolved.length})</summary>{r.unresolved.map(b=><div key={b.page+':'+b.line}><strong>Página {b.page} · linha {b.line}</strong><Issues issues={b.issues}/><pre>{b.rawLines.join('\n')}</pre></div>)}</details>}
  <label className="cilia-filter"><input type="checkbox" checked={onlyPending} onChange={e=>setOnlyPending(e.target.checked)}/> Só itens com pendências</label>
  {!rows.length&&<p>Nenhum item para exibir neste filtro.</p>}
  {rows.map(row=><Row key={row.id} row={row} matches={r.dictionary.matches}/>)}
 </section>
}
export function CiliaPreviewPanel({at,disabled,onAuthRequired,onBusy,onOpenScenario}:{at:string;disabled:boolean;onAuthRequired:()=>void;onBusy:(v:boolean)=>void;onOpenScenario:(id:string)=>void}){
 const [capability,setCapability]=useState<CiliaPreviewCapabilities|null>(null),[open,setOpen]=useState(false)
 const [file,setFile]=useState<File|null>(null),[steering,setSteering]=useState<CiliaSteering>('unknown')
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<CiliaReviewPreview|null>(null)
 const pending=useRef<AbortController|null>(null)
 const auth=useEffectEvent(onAuthRequired)
 const url='/api/atendimentos/'+encodeURIComponent(at)+'/importar-cilia'
 useEffect(()=>{
  const controller=new AbortController()
  api<CiliaPreviewCapabilities>(url,{signal:controller.signal}).then(c=>{if(!controller.signal.aborted)setCapability(c)})
   .catch((e:RequestFailure)=>{if(!controller.signal.aborted&&e.status===401)auth()})
  return()=>{controller.abort();pending.current?.abort()}
 },[url])
 function close(){pending.current?.abort();pending.current=null;setOpen(false);setFile(null);setResult(null);setError('');setBusy(false);setSteering('unknown')}
 async function consult(){
  if(disabled||busy||!file||!capability)return
  const format=file.name.toLowerCase().endsWith('.xml')?'xml':file.name.toLowerCase().endsWith('.pdf')?'pdf':null
  if(!format||!file.size||file.size>capability.maxBytes){setError('Selecione um arquivo XML ou PDF de até 512 KiB.');return}
  const controller=new AbortController();pending.current?.abort();pending.current=controller
  setBusy(true);setError('');setResult(null)
  try{
   const bytes=new Uint8Array(await file.arrayBuffer())
   let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   if(controller.signal.aborted)return
   const r=await api<CiliaReviewPreview>(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format,fileBase64:btoa(binary),steering}),signal:controller.signal})
   if(!controller.signal.aborted)setResult(r)
  }catch(e){if(!controller.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!controller.signal.aborted)setBusy(false)}
 }
 if(!capability?.enabled)return null
 return <section className="cilia-panel" aria-label="Importação Cilia">
  <div className="cilia-heading"><button type="button" className="primary-btn" disabled={disabled} aria-expanded={open} onClick={()=>open?close():setOpen(true)}>{open?'Fechar prévia':'Importar orçamento Cilia'}</button><span className="cilia-tag">{capability.canApply?'Criar cenário revisado · sem emissão':'Sem gravar orçamento'}</span></div>
  {open&&<>{capability.canApply&&<CiliaImportHistory url={url} disabled={disabled||busy} onOpenScenario={onOpenScenario} onAuthRequired={onAuthRequired}/>}<CiliaDictionaryManager url={url} disabled={disabled||busy} onChange={()=>setResult(null)} onAuthRequired={onAuthRequired}/><p className="cilia-muted">Selecione o XML ou PDF original (até 512 KiB). {capability.canApply?'Após revisão, você poderá criar um cenário separado, sem emitir orçamento.':'O orçamento não é gravado. Somente equivalências explicitamente memorizadas são persistidas.'}</p>
   <div className="cilia-fields"><label>Arquivo Cilia<input type="file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" disabled={busy||disabled} onChange={e=>{setFile(e.target.files?.[0]??null);setResult(null);setError('')}}/></label>
    <label>Posição do volante<select value={steering} disabled={busy||disabled} onChange={e=>{setSteering(e.target.value as CiliaSteering);setResult(null)}}><option value="unknown">Não confirmado</option><option value="left">Esquerdo</option><option value="right">Direito</option></select></label></div>
   <button type="button" className="primary-btn" disabled={!file||busy||disabled} onClick={()=>void consult()}>{busy?'Analisando arquivo…':'Conferir prévia'}</button>
   {error&&<p className="form-error" role="alert">{error}</p>}
   {result&&file&&<Results key={result.evidenceSha256} r={result}><CiliaScopeEditor preview={result} file={file} steering={steering} url={url} disabled={disabled||busy} onAuthRequired={onAuthRequired} canApply={capability.canApply===true} onBusy={onBusy} onOpenScenario={onOpenScenario}/></Results>}
  </>}
 </section>
}

function CiliaDictionaryManager({url,disabled,onChange,onAuthRequired}:{url:string;disabled:boolean;onChange:()=>void;onAuthRequired:()=>void}){
 const [data,setData]=useState<CiliaDictionary|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState<number|null>(null)
 const pending=useRef<AbortController|null>(null)
 useEffect(()=>()=>pending.current?.abort(),[])
 async function load(revoke?:number){
  if(disabled||busy)return
  setBusy(true);setError('')
  const ctrl=new AbortController();pending.current?.abort();pending.current=ctrl
  try{
   if(revoke!==undefined&&data){
    await api(url+'/revogar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:revoke,revision:data.revision,confirmed:true}),signal:ctrl.signal})
    if(ctrl.signal.aborted)return
    onChange();setData(null);setConfirm(null)
   }
   const next=await api<CiliaDictionary>(url+'/dicionario',{signal:ctrl.signal})
   if(!ctrl.signal.aborted){setData(next);setConfirm(null)}
  }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!ctrl.signal.aborted)setBusy(false)}
 }
 return <section className="cilia-simulation" aria-label="Dicionário de equivalências">
  <button type="button" disabled={disabled||busy} onClick={()=>void load()}>{busy?'Consultando…':data?'Atualizar dicionário':'Consultar dicionário de equivalências'}</button>
  {data&&<>
   <p>{data.entries.length} equivalência(s) memorizada(s). Identificadores de origem não contêm texto do orçamento. Revogue uma regra incorreta ou desatualizada.</p>
   {data.entries.map(e=><article className="cilia-priced" key={e.id}>
    <strong>{e.pieceName} · {e.serviceName}</strong>
    <small>{e.format.toUpperCase()} · {labels[e.kind]} · volante {e.steering==='left'?'esquerdo':'direito'} · {e.fingerprint} · {e.state==='active'?'Reutilizável como sugestão':'Desatualizada'}</small>
    {confirm===e.id?<div className="cilia-review-body"><p>Revogar esta equivalência para novos orçamentos? O histórico permanece.</p><button type="button" disabled={busy||disabled} onClick={()=>void load(e.id)}>Confirmar revogação</button><button type="button" disabled={busy} onClick={()=>setConfirm(null)}>Cancelar</button></div>:<button type="button" disabled={busy||disabled} onClick={()=>setConfirm(e.id)}>Revogar equivalência</button>}
   </article>)}
   <button type="button" disabled={busy} onClick={()=>{setData(null);setConfirm(null)}}>Fechar dicionário</button>
  </>}
  {error&&<p role="alert" className="form-error">{error}</p>}
 </section>
}
