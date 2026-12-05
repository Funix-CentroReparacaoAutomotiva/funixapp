import type {FiscalCommercialScope} from '../shared/production.ts'
import {Q,ZERO,sum} from './exact.ts'

type Source={budgetId:string;atendimentoId:string;snapshot:string}
type AuthorizedScope={order:{scope:{sourceBudgetIds?:string[]};budgetId:string}|null;sources:Source[];requiresConsolidation:boolean}
const decimal=(v:unknown)=>{
  if(typeof v!=='string'||!/^\d{1,24}(?:\.\d{1,24})?$/.test(v))throw Error('Invalid frozen decimal')
  const [w,f='']=v.split('.')
  return new Q(BigInt(w+f),10n**BigInt(f.length))
}

// The latest consolidated OS defines the exact set of still authorized ORs.
// Each OR contributes once, using its immutable calculation, not the live
// price engine or the consolidated OS's price-free technical lines.
export function fiscalCommercialScope(active:AuthorizedScope,atendimentoId:string):FiscalCommercialScope{
  if(active.requiresConsolidation)return {status:'requires-consolidation',sources:[]}
  if(!active.order)return {status:'no-authorized-order',sources:[]}
  try{
    const ids=active.order.scope.sourceBudgetIds??[active.order.budgetId]
    const actual=active.sources.map(s=>s.budgetId)
    if(!ids.length||!ids.includes(active.order.budgetId)||new Set(ids).size!==ids.length||new Set(actual).size!==actual.length||ids.length!==actual.length||actual.some(id=>!ids.includes(id)))throw Error('Inconsistent scope')
    const rows=active.sources.map(source=>{
      if(source.atendimentoId!==atendimentoId)throw Error('Cross-atendimento source')
      const snapshot=JSON.parse(source.snapshot)
      const c=snapshot.calculation
      if(snapshot.schema!==1||!c||!Array.isArray(c.errors)||c.errors.length||!Array.isArray(c.lines)||!c.lines.length)throw Error('Incomplete frozen calculation')
      const included=c.lines.filter((l:Record<string,unknown>)=>l.included===true)
      if(!included.length||included.some((l:Record<string,unknown>)=>!['service','component'].includes(String(l.kind))))throw Error('Invalid included lines')
      const service=decimal(c.serviceSubtotal),parts=decimal(c.componentSubtotal),discount=decimal(c.discount),total=decimal(c.total)
      const actualServices=sum(included.filter((l:Record<string,unknown>)=>l.kind==='service'&&l.billing!=='not_billed').map((l:Record<string,unknown>)=>decimal(l.total)))
      const actualParts=sum(included.filter((l:Record<string,unknown>)=>l.kind==='component').map((l:Record<string,unknown>)=>decimal(l.total)))
      const net=service.sub(discount)
      if(actualServices.cmp(service)!==0||actualParts.cmp(parts)!==0||net.cmp(ZERO)<0||net.add(parts).cmp(total)!==0||c.serviceNet!==undefined&&decimal(c.serviceNet).cmp(net)!==0)throw Error('Frozen totals disagree')
      return {budgetId:source.budgetId,serviceNet:net.toString(),componentSubtotal:parts.toString(),commercialTotal:total.toString()}
    })
    const total=(key:'serviceNet'|'componentSubtotal'|'commercialTotal')=>sum(rows.map(row=>decimal(row[key]))).toString()
    return {status:'verified-commercial-scope',sources:rows,serviceNet:total('serviceNet'),componentSubtotal:total('componentSubtotal'),commercialTotal:total('commercialTotal')}
  }catch{
    // A historical malformed or incomplete snapshot must not break the XP,
    // nor silently turn missing money into zero.
    return {status:'incomplete',sources:[]}
  }
}
