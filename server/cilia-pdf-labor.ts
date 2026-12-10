// Reconcile labor, never the total payable or native service prices. The
// printed summary and per-operation hourly evidence are independent reads.
import type {CiliaPreview,CiliaPdfLaborReconciliation} from '../shared/cilia-preview.ts'
import {summarizeCiliaHourlyReference} from '../shared/cilia-hourly.ts'
import {Q,sum} from './exact.ts'
const exact=(v:string)=>{const [w,f='']=v.split('.');return new Q(BigInt(w+f),10n**BigInt(f.length))}
const impact=(scope:string|null)=>scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'
export function reconcileCiliaPdfLabor(preview:CiliaPreview):CiliaPdfLaborReconciliation{
 const hourly=summarizeCiliaHourlyReference(preview),p=preview.pdfFinancial
 const priced=hourly.lines.filter(l=>l.eligible&&l.sourceAmount!==null&&l.sourceRate!==null&&exact(l.sourceRate).n>0n)
 const result:CiliaPdfLaborReconciliation={state:'unavailable',operationCount:hourly.lines.length,pricedCount:priced.length,reportedLabor:p?.values.labor??null,
  knownLabor:priced.length?sum(priced.map(l=>exact(l.sourceAmount!))).toString():null,difference:null,issues:[]}
 const issues=result.issues
 if(preview.format!=='pdf'||p?.state!=='summary-verified'||p.values.labor===null)issues.push('SUMMARY_NOT_VERIFIED')
 if(preview.pdfHourlyRates?.state!=='read')issues.push('RATES_NOT_VERIFIED')
 if(!hourly.lines.length)issues.push('NO_OPERATIONS')
 if(preview.unresolved.length||preview.issues.some(x=>!/^TABLE_CONTINUATION_REVIEW_PAGE_\d+$/.test(x))||preview.rows.some(r=>r.issues.includes('CONTINUATION_LAYOUT_REVIEW')))issues.push('TABLE_REVIEW')
 if(preview.rows.some(r=>!impact(r.scope)||!r.area)||p?.adjustmentKind==='uncovered'||p?.values.uncoveredIncluded!==null&&p?.values.uncoveredIncluded!==undefined&&exact(p.values.uncoveredIncluded).n!==0n)issues.push('COVERAGE_REVIEW')
 if(preview.rows.some(r=>r.revisionMarker!==null))issues.push('REVISION_REVIEW')
 if(preview.rows.some(r=>!r.operations.length)||hourly.lines.some(l=>!l.category))issues.push('UNCLASSIFIED_OR_MANUAL')
 if(hourly.lines.some(l=>l.reason!==null&&l.reason!=='unknown-time')||hourly.lines.some(l=>l.eligible&&(l.sourceRate===null||l.sourceAmount===null||exact(l.sourceRate).n<=0n)))issues.push('OPERATION_REVIEW')
 if(p?.state==='summary-verified'&&result.reportedLabor!==null&&result.knownLabor!==null){
  result.difference=exact(result.reportedLabor).sub(exact(result.knownLabor)).toString()
  if(result.difference!=='0')issues.push('LABOR_SUM_MISMATCH')
 }
 const missing=hourly.lines.some(l=>l.reason==='unknown-time')
 // An exact subtotal with a dash is useful evidence, not proof that the
 // missing time is zero. It cannot enter the certified comparison/history.
 if(missing)issues.push('TIME_NOT_DISCLOSED')
 if(!hourly.lines.length||!priced.length||p?.state!=='summary-verified'||preview.pdfHourlyRates?.state!=='read'){result.state='unavailable';return result}
 if(!issues.length&&result.difference==='0'&&priced.length===hourly.lines.length)result.state='verified'
 else if(issues.length===1&&missing&&result.difference==='0')result.state='partial-match'
 else result.state='review'
 return result
}
