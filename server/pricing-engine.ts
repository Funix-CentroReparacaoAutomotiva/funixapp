import{resolveMR}from'../shared/mr.ts'
import{serviceDisplayName,servicePolicy,TECHNICAL_ACTIVITY,newServiceSelectionIssue}from'../shared/commercial-curation.ts'
import type { CatalogItem, DiagnosisItem, Scenario } from '../shared/commercial.ts'
import { catalogItemUsable, scenarioLabel } from '../shared/commercial.ts'
import type { Calculation, ComponentItem, Negotiation, PricedLine, PricingConfig, PricingSettings, ReferenceWeight } from '../shared/pricing.ts'
import { Q,ZERO,sum } from './exact.ts'
import { inputObject,invalid } from './scenarios.ts'
import { decimal } from './pricing-config.ts'

export function negotiation(input:unknown):Negotiation {
 const n=inputObject(input,['mode','value','acknowledgeResidual','referenceWeights'])
 if(n.mode==='none') {if(n.value!==undefined || n.acknowledgeResidual!==undefined || n.referenceWeights!==undefined)invalid('Não combine modalidades de negociação.');return {mode:'none'}}
 if(n.mode!=='discount' && n.mode!=='discount_percent' && n.mode!=='adjust')invalid('Modalidade de negociação inválida.')
 if(n.acknowledgeResidual!==undefined && typeof n.acknowledgeResidual!=='boolean')invalid('Ciência do resíduo inválida.')
 const value=decimal(n.value)
 if(n.mode==='discount_percent' && Q.from(value).cmp(Q.from('100'))>0)invalid('Informe um desconto entre 0% e 100%.')
 const referenceWeights=n.referenceWeights===undefined?undefined:parseReferenceWeights(n.referenceWeights)
 if(referenceWeights&&n.mode!=='adjust')invalid('Referências comerciais exigem ajuste por valor final.')
 return {mode:n.mode,value,acknowledgeResidual:n.acknowledgeResidual===true,...(referenceWeights?{referenceWeights}:{})}
}
function parseReferenceWeights(raw:unknown):ReferenceWeight[]{
 if(!Array.isArray(raw)||!raw.length||raw.length>100)return invalid('Informe de 1 a 100 referências comerciais.')
 const id=(v:unknown):string=>typeof v==='string'&&/^[a-zA-Z0-9_:-]{1,100}$/.test(v)?v:invalid('Identificador de referência comercial inválido.')
 const rows=raw.map(value=>{const row=inputObject(value,['lineId','serviceId','dimensionId']);return{lineId:id(row.lineId),serviceId:id(row.serviceId),dimensionId:id(row.dimensionId)}})
 if(new Set(rows.map(row=>row.lineId)).size!==rows.length)return invalid('Referência comercial duplicada para a mesma linha.')
 return rows.sort((a,b)=>a.lineId<b.lineId?-1:a.lineId>b.lineId?1:0)
}
function required(value:string|null|undefined,label:string):Q {if(value===null || value===undefined)throw new Error(label+' não configurado.');return Q.from(value)}

export function calculate(items:DiagnosisItem[],components:ComponentItem[],catalog:CatalogItem[],scenario:Scenario,config:PricingConfig,settings:PricingSettings,deal:Negotiation={mode:'none'}):Calculation {
 const lines:PricedLine[]=[],errors:string[]=[],byId=(id:string|null|undefined)=>catalog.find(c=>c.id===id)
 const table=config.tables.find(t=>t.id===settings.tableId),color=config.colors.find(t=>t.id===settings.colorId),risk=config.risks.find(t=>t.id===settings.riskId)
 const eligible=(id:string|null|undefined,kind:string)=>{const c=byId(id);if(!c || c.kind!==kind || !catalogItemUsable(c))throw new Error(`${kind} inativo ou sem identificação no catálogo.`);return c}
 for(const item of items){
  const piece=byId(item.pieceId),parent=Boolean(scenario.pieceFlags[item.id])
  for(const service of item.services){
   const enabled=parent && Boolean(scenario.serviceFlags[service.id])
   const line:PricedLine={id:service.id,pieceId:item.id,kind:'service',name:byId(service.serviceId)?.name ?? 'Serviço ausente',pieceName:piece?.name ?? 'Peça ausente',dimension:byId(service.dimensionId)?.name ?? 'Pendente',diagnosis:byId(service.diagnosisId ?? item.diagnosisId)?.name ?? '',notes:service.notes ?? '',quantity:service.quantity,included:enabled,unit:null,finalUnit:null,total:null,path:null,factors:{},stages:[],energy:null}
   const policy=servicePolicy(service.serviceId)
   if(policy){line.billing=policy.billing;line.execution=policy.execution;line.name=serviceDisplayName(service.serviceId,line.name)}
   lines.push(line)
   if(!enabled)continue
   try {
    eligible(item.pieceId,'peca');eligible(service.serviceId,'servico')
    const dimension=eligible(service.dimensionId,'dimensao')
    if(dimension.serviceId!==service.serviceId)throw new Error('Dimensão não pertence ao serviço.')
    if(service.diagnosisId || item.diagnosisId)eligible(service.diagnosisId ?? item.diagnosisId,'diagnostico')
    // Including an external service is the commercial decision to use a third party.
    // Legacy confirmations remain readable, but never gate calculation or PDF emission.
    if(policy?.execution==='external_confirmation')line.executionConfirmed=true
    if(policy?.billing!=='not_billed' && !table)throw new Error('Tabela comercial não selecionada/configurada.')
    const special=config.specialPrices.filter(p=>p.tableId===table?.id && p.serviceId===service.serviceId && p.dimensionId===service.dimensionId)
    if(special.length>1)throw new Error('Preço especial duplicado para a chave exata.')
    let unit:Q
    const pricing=config.services.find(p=>p.serviceId===service.serviceId),dim=pricing?.dimensions.find(d=>d.dimensionId===service.dimensionId)
    line.discountable=pricing?.discountable===true
    if(policy?.billing!=='not_billed'){
    if(special.length){unit=Q.from(special[0]!.unit).ceilUnit();line.path='special';line.factors={specialUnit:special[0]!.unit}}
    else {
     if(pricing?.colorFactorEnabled===null)throw new Error('Habilitação de FC do serviço pendente.')
     const base=required(pricing?.base,'Preço base'),fd=required(dim?.fd,'FD'),fv=required(table?.factor,'FV'),fc=pricing?.colorFactorEnabled===false?Q.from('1'):required(color?.factor,'FC'),fr=required(risk?.factor,'FR')
     unit=base.mul(fd).mul(fv).mul(fc).mul(fr).ceilUnit();line.path='normal';line.factors={base:base.toString(),FD:fd.toString(),FV:fv.toString(),FC:fc.toString(),FR:fr.toString()}
    }
    line.unit=unit.toString();line.finalUnit=line.unit;line.total=unit.mul(Q.from(service.quantity)).toString()
    }
    // Energy is independent of commercial multipliers and special prices.
    // Missing stage configuration does not invalidate the commercial price.
    if(!dim?.stages.length){
     errors.push(`${line.pieceName} / ${line.name} (${line.id}): Etapas técnicas de serviço/dimensão não configuradas.`)
     line.energy='0'
    }else{
     line.stages=structuredClone(dim.stages)
     if(dim.stages.some(stage=>!stage.baseEnergy||!stage.dimensionEnergy)){
      errors.push(`${line.pieceName} / ${line.name} (${line.id}): Energia técnica não configurada; considerada zero para este serviço.`)
      line.energy='0'
     }else{
      const energy=sum(dim.stages.map(stage=>Q.from(stage.baseEnergy!).add(Q.from(stage.dimensionEnergy!)))).mul(Q.from(service.quantity))
      line.energy=energy.toString()
     }
    }
   }catch(cause){errors.push(`${line.pieceName} / ${line.name} (${line.id}): ${(cause as Error).message}`)}
  }
  for(const component of components.filter(c=>c.pieceId===item.id)){
   const enabled=parent && Boolean(scenario.componentFlags[component.id])
   const line:PricedLine={id:component.id,pieceId:item.id,kind:'component',name:component.name,pieceName:piece?.name ?? 'Peça ausente',dimension:'',diagnosis:'',notes:component.notes,quantity:component.quantity,included:enabled,unit:null,finalUnit:null,total:null,path:'manual',factors:{},stages:[],energy:'0'}
   lines.push(line)
   if(!enabled)continue
   try {
    eligible(item.pieceId,'peca')
    const price=required(component.manualPrice,'Preço manual do componente'),resolved=resolveMR(settings,config)
    if(resolved.factor===null)throw new Error('MR do Atendimento não configurado.')
    const [whole,fraction='']=resolved.factor.split('.'),mr=new Q(BigInt(whole!+fraction),10n**BigInt(fraction.length))
    line.factors={manualPrice:price.toString(),MR:mr.toString(),...(resolved.source==='percent'?{MRPercent:resolved.percent!}:{})}
    const unit=price.mul(mr).ceilUnit();line.unit=unit.toString();line.finalUnit=line.unit;line.total=unit.mul(Q.from(component.quantity)).toString()
   }catch(cause){errors.push(`${line.name}: ${(cause as Error).message}`)}
  }
  if(parent && !lines.some(l=>l.pieceId===item.id && l.included))errors.push(`${piece?.name ?? 'Peça'}: nenhum serviço ou componente incluído.`)
 }
 const technicalAliases=new Set(items.filter(i=>scenario.pieceFlags[i.id]).flatMap(i=>i.services.filter(l=>scenario.serviceFlags[l.id] && servicePolicy(l.serviceId)?.group===TECHNICAL_ACTIVITY).map(l=>l.serviceId)))
 if(technicalAliases.size>1)errors.push('Atividade técnica possui duas origens equivalentes neste cenário; revise as referências antes de emitir. Nenhuma origem foi removida.')
 const included=lines.filter(l=>l.included),services=included.filter(l=>l.kind==='service' && l.billing!=='not_billed'),parts=included.filter(l=>l.kind==='component')
 if(!included.length)errors.push('Cenário sem linhas efetivas para emissão.')
 // Exact calculated outputs may have >6 decimal places; parse them without narrowing precision.
 const exact=(value:string)=>{const [w,f='']=value.split('.');return new Q(BigInt(w+f),10n**BigInt(f.length))}
 const totalRows=(rows:PricedLine[])=>rows.some(l=>l.total===null)?null:sum(rows.map(l=>exact(l.total!)))
 // The input parser is intentionally bounded; generated exact values use `exact` above.
 const serviceGross=totalRows(services),componentSubtotal=totalRows(parts)
 const discountEligibleSubtotal=totalRows(services.filter(l=>l.discountable===true))
 let discount=ZERO,residual=ZERO,target:Q|null=null
 if(deal.mode!=='none' && deal.referenceWeights!==undefined){
  // Explicit commercial override. The normal technical calculation above remains authoritative
  // for energy, stages, original unit, scope, eligibility and component prices.
  if(deal.mode!=='adjust')errors.push('Referências comerciais exigem ajuste por valor final.')
  else if(serviceGross!==null){
   target=exact(deal.value)
   try {
    const references=parseReferenceWeights(deal.referenceWeights),mapped=new Map(references.map(ref=>[ref.lineId,ref]))
    const selected=new Set(services.map(line=>line.id))
    if(references.some(ref=>!selected.has(ref.lineId)))throw Error('Referência comercial fora das linhas faturáveis incluídas.')
    if(!services.length||services.some(line=>line.quantity!=='1'))throw Error('Rateio por referência exige quantidade unitária em todas as linhas faturáveis.')
    const grid=target.mul(new Q(20n))
    if(grid.n<0n||grid.d!==1n)throw Error('Alvo do rateio fora da grade monetária de R$ 0,05.')
    for(const ref of references){
     const issue=newServiceSelectionIssue(ref.serviceId)
     if(issue)throw Error(issue)
     if(servicePolicy(ref.serviceId)?.billing==='not_billed')throw Error('Serviço de referência não faturável.')
     eligible(ref.serviceId,'servico')
     if(eligible(ref.dimensionId,'dimensao').serviceId!==ref.serviceId)throw Error('Dimensão de referência não pertence ao serviço.')
    }
    // Run the existing price rules on an in-memory reference-only copy. Do not persist it
    // or copy its energy/stages into the actual priced lines.
    const referenceItems=items.map(item=>({...item,services:item.services.map(line=>{
     const ref=mapped.get(line.id)
     return ref?{...line,serviceId:ref.serviceId,dimensionId:ref.dimensionId}:line
    })}))
    const referenceCalculation=calculate(referenceItems,components,catalog,scenario,config,settings,{mode:'none'})
    const masters=new Map(referenceItems.flatMap(item=>item.services.map(line=>[line.id,line] as const)))
    const rows=services.map((line,index)=>{
     const ref=referenceCalculation.lines.find(row=>row.id===line.id&&row.kind==='service'&&row.included),master=masters.get(line.id)
     if(!ref||!master?.dimensionId||ref.billing==='not_billed'||ref.unit===null||(ref.path!=='normal'&&ref.path!=='special'))throw Error('Preço de referência indisponível.')
     const weight=exact(ref.unit)
     if(weight.n<=0n)throw Error('Peso comercial de referência deve ser positivo.')
     return{line,index,weight,basis:{serviceId:master.serviceId,dimensionId:master.dimensionId,unit:ref.unit,path:ref.path,factors:structuredClone(ref.factors)}}
    })
    const denominator=sum(rows.map(row=>row.weight))
    const apportioned=rows.map(row=>{const share=row.weight.mul(grid).div(denominator),units=share.floor();return{...row,units,remainder:share.sub(new Q(units))}})
    let missing=grid.n-apportioned.reduce((acc,row)=>acc+row.units,0n)
    // Stable largest-remainder distribution in the existing five-cent unit grid.
    for(const row of [...apportioned].sort((a,b)=>b.remainder.cmp(a.remainder)||a.index-b.index)){
     if(missing<=0n)break
     row.units++;missing--
    }
    if(missing!==0n)throw Error('Rateio comercial não reconciliado.')
    for(const row of apportioned){
     row.line.referenceWeight=row.basis
     row.line.finalUnit=new Q(row.units,20n).toString()
     row.line.total=row.line.finalUnit
    }
   }catch(cause){errors.push('Rateio por referência: '+(cause as Error).message)}
  }
 }else if(deal.mode!=='none' && serviceGross){
  const value=exact(deal.value)
  if(deal.mode==='discount'){
   if(discountEligibleSubtotal===null || value.cmp(discountEligibleSubtotal)>0)errors.push('Desconto supera o subtotal dos serviços descontáveis.');else discount=value
  }else if(deal.mode==='discount_percent'){
   if(value.cmp(Q.from('100'))>0 || value.cmp(ZERO)<0)errors.push('Informe um desconto entre 0% e 100%.')
   else if(discountEligibleSubtotal===null)errors.push('Subtotal dos serviços descontáveis pendente.')
   else {
    // Monetary discounts are rounded to cents, without ever exceeding eligible services.
    const rounded=new Q(discountEligibleSubtotal.mul(value).add(Q.from('0.5')).floor(),100n)
    discount=rounded.cmp(discountEligibleSubtotal)>0?discountEligibleSubtotal:rounded
   }
  }else {
   target=value
   if(value.cmp(serviceGross)<=0)discount=serviceGross.sub(value)
   else if(serviceGross.n===0n || !services.length)errors.push('Ajuste positivo sem referência positiva de serviços exige revisão manual.')
   else {
    for(const line of services){const unit=exact(line.unit!).mul(value).div(serviceGross).ceilUnit();line.finalUnit=unit.toString();line.total=unit.mul(Q.from(line.quantity)).toString()}
    const last=services.at(-1)!,others=sum(services.slice(0,-1).map(l=>exact(l.total!))),desired=value.sub(others)
    // A positive adjustment must never reduce any original service unit.
    // If earlier unit ceilings overshoot the target, keep the last line at
    // its original unit and report the real residual for explicit acceptance.
    const minimum=exact(last.unit!),quantity=Q.from(last.quantity)
    if(desired.n>=0n){
     const grid=desired.div(quantity).mul(new Q(20n)),low=grid.floor(),high=grid.ceil()
     const choices=[minimum,...[low,high].filter(n=>n>=0n).map(n=>new Q(n,20n)).filter(n=>n.cmp(minimum)>=0)]
     choices.sort((a,b)=>a.mul(quantity).sub(desired).abs().cmp(b.mul(quantity).sub(desired).abs()))
     last.finalUnit=choices[0]!.toString();last.total=choices[0]!.mul(quantity).toString()
    } else {last.finalUnit=minimum.toString();last.total=minimum.mul(quantity).toString()}
    residual=value.sub(totalRows(services)!)
    if(residual.abs().cmp(Q.from('0.50'))>0)errors.push('Resíduo superior a R$ 0,50. Revise o valor ou os lançamentos manualmente.')
    else if(residual.n!==0n && !deal.acknowledgeResidual)errors.push('Confirme ciência explícita do resíduo e do total efetivo antes de emitir.')
   }
  }
 }
 const serviceSubtotal=totalRows(services),total=serviceSubtotal && componentSubtotal?serviceSubtotal.sub(discount).add(componentSubtotal):null
 const energy=included.some(l=>l.energy===null)?null:sum(included.map(l=>exact(l.energy!)))
 let days:string|null=null
 if(energy){if(config.capacity===null || Q.from(config.capacity).n===0n)errors.push('Capacidade diária global positiva não configurada.');else days=energy.div(Q.from(config.capacity)).ceil().toString()}
 const serviceNet=serviceSubtotal?.sub(discount)??null,adjustment=serviceNet&&serviceGross?serviceNet.sub(serviceGross):null
 const pieceTotals=items.map(item=>{const rows=included.filter(l=>l.pieceId===item.id&&l.billing!=='not_billed');const activities=included.some(l=>l.pieceId===item.id&&l.billing==='not_billed');return {...(activities&&!rows.length?{nonBillableOnly:true}:{}),pieceId:item.id,total:!scenario.pieceFlags[item.id]?'0':!rows.length?(activities?'0':null):totalRows(rows)?.toString()??null}})
 return {...(included.some(l=>l.billing==='not_billed')?{nonBillableOnly:!included.some(l=>l.billing!=='not_billed')}:{}),scenarioId:scenario.id,scenarioName:scenarioLabel(scenario),lines,pieceTotals,discountEligibleSubtotal:discountEligibleSubtotal?.toString()??null,serviceNet:serviceNet?.toString()??null,adjustment:adjustment?.toString()??null,errors:[...new Set(errors)],originalServiceSubtotal:serviceGross?.toString()??null,serviceSubtotal:serviceSubtotal?.toString()??null,componentSubtotal:componentSubtotal?.toString()??null,discount:discount.toString(),total:total?.toString()??null,energy:energy?.toString()??null,days,negotiation:deal,residual:residual.toString(),target:target?.toString()??null}
}
