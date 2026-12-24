import {schedule} from '../shared/negotiation-map.ts'
import {formatPhoneDisplay} from '../shared/phone-display.ts'
import{pdfExpression,pdfDiagnosis}from'./pdf-text.ts'
import{technicalGroups,categoryCents}from'./stage-allocation.ts'
// Presentation only, from frozen values. Never reprice or infer technical activities.
import{exactAmount,centAmount,budgetBlockingErrors,optionalTechnicalWarning}from'./budget-terms.ts'
import{Q}from'./exact.ts'
import type{BudgetSnapshot,BudgetVersion,PricedLine}from'../shared/pricing.ts'
import type{JsreportDocument,JsreportTerms}from'../shared/budget-terms.ts'
import{INSTALLMENT_PLANS}from'../shared/budget-terms.ts'
export type{JsreportDocument,JsreportTerms}from'../shared/budget-terms.ts'

function money(value:string|null|undefined):string{
 if(value==null)throw Error('Valor monetário do orçamento inválido.')
 const formatted=centAmount(exactAmount(value)),negative=formatted.startsWith('-'),[whole,fraction]=(negative?formatted.slice(1):formatted).split('.')
 return(negative?'-':'')+'R$ '+whole.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+fraction
}
function sumLines(lines:PricedLine[]):string{return lines.filter(l=>l.billing!=='not_billed').reduce((sum,l)=>sum.add(exactAmount(l.total!)),new Q(0n)).toString()}
export function frozenTerms(snapshot:BudgetSnapshot):JsreportTerms{
 if(!snapshot.installments||!snapshot.executionDeadline?.effectiveDays)throw Error('Condições de emissão incompletas.')
 const parcelamento={}as JsreportTerms['parcelamento']
 for(const[key]of INSTALLMENT_PLANS){const plan=snapshot.installments.plans[key];parcelamento[key]={valorParcela:money(plan.unit),total:money(plan.total)}}
 return{prazoDiasUteis:String(snapshot.executionDeadline.effectiveDays),parcelamento}
}
export function toJsreportData(version:BudgetVersion,terms:JsreportTerms=frozenTerms(version.snapshot)):JsreportDocument{
 const s=version.snapshot,c=s.calculation
 if(!version.documentNumber||budgetBlockingErrors(s).length||c.total==null||c.serviceSubtotal==null||c.serviceNet==null||c.componentSubtotal==null)throw Error('Emissão sem identificação ou cálculo completo.')
 if(!/^\d+$/.test(terms.prazoDiasUteis)||!Number.isSafeInteger(Number(terms.prazoDiasUteis))||Number(terms.prazoDiasUteis)<1)throw Error('Prazo comercial em dias úteis não informado.')
 for(const[key]of INSTALLMENT_PLANS){const plan=terms.parcelamento[key];if(!plan||!/^R\$ ?[\d.,]+$/.test(plan.valorParcela)||!/^R\$ ?[\d.,]+$/.test(plan.total))throw Error('Condições de parcelamento incompletas.')}
 const included=c.lines.filter(l=>l.included)
 if(included.some(l=>l.billing!=='not_billed'&&(l.total==null||l.finalUnit==null)))throw Error('Linha de orçamento incompleta.')
 const technical=technicalGroups(s)
 if(technical.errors.some(error=>!optionalTechnicalWarning(error)))throw Error(technical.errors.filter(error=>!optionalTechnicalWarning(error)).join(' '))
 const diagnostics:JsreportDocument['diagnosticos']=technical.groups.map(group=>{
  const rows=group.rows,item=s.composition.items.find(i=>i.id===group.pieceId)
  const rawDiagnosis=s.composition.catalog.find(x=>x.id===group.diagnosisId)?.name??rows.find(x=>x.diagnosis)?.diagnosis??''
  const resumo=pdfDiagnosis(rawDiagnosis,item?.intensity)
  const services=rows.filter(l=>l.kind==='service'),components=rows.filter(l=>l.kind==='component'),cents=categoryCents(group.categories)
  const clusters:JsreportDocument['diagnosticos'][number]['clusters']=group.categories.map(category=>({tipo:'servico',nome:category.name,valor:category.billable?money(cents.get(category.name)!.toString()):'Sem cobrança',descricaoTexto:category.descriptions}))
  // Fallback preserves real service prices, without inventing technical stages.
  if(group.unallocated.length){
   const billable=group.unallocated.some(line=>line.billing!=='not_billed')
   clusters.push({tipo:'servico',nome:'Serviços',valor:billable?money(sumLines(group.unallocated)):'Sem cobrança',descricaoTexto:[...new Set(group.unallocated.map(line=>pdfExpression(line.name)))]})
  }
  if(components.length)clusters.push({tipo:'itens',nome:'Itens',valor:money(sumLines(components)),itensDetalhados:components.map(line=>({nome:line.name,valorUnitario:money(line.finalUnit),quantidade:line.quantity,valorTotal:money(line.total)}))})
  return{nome:pdfExpression(rows[0]!.pieceName),resumo,totalServicos:services.some(l=>l.billing!=='not_billed')?money(sumLines(services)):'',totalComponentes:components.length?money(sumLines(components)):'',clusters}
 })
 // The supplied template has four fixed alternative plans. Use its last
 // repeating row for the selected terms, outside the technical calculation.
 if(s.offer&&!s.fixedPriceRevision){
  const {payment}=s.offer
  diagnostics.push({nome:'Condição negociada',resumo:'Prevalece sobre as opções padrão',totalServicos:'',totalComponentes:'',
    clusters:[{tipo:'pagamento',nome:schedule(payment),valor:money(payment.total)}]})
 }
 return{
  meta:{id:s.fixedPriceRevision?version.documentNumber+" · ESCOPO TÉCNICO SEM COBRANÇA ADICIONAL":version.documentNumber,dataCriacao:new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date(version.createdAt))},
  cliente:{nome:s.atendimento.name,contato:formatPhoneDisplay(s.atendimento.phone)},
  veiculo:{modelo:s.atendimento.vehicle||[s.atendimento.brand,s.atendimento.model].filter(Boolean).join(' '),placa:s.atendimento.plate},
  diagnosticos:diagnostics,condicoes:{prazo:terms.prazoDiasUteis},parcelamento:structuredClone(terms.parcelamento),
  // The supplied template prints services + components = total. Discount is already included in serviceNet.
  financeiro:{servicos:money(c.serviceNet),pecas:money(c.componentSubtotal),desconto:exactAmount(c.discount).n===0n?'':money(c.discount),totalVista:money(c.total)}
 }
}
