import type {CiliaPdfEvidence,CiliaPdfIdentityField,CiliaPdfSource,CiliaPdfTotalField} from '../shared/cilia-pdf-source.ts'
import {ciliaHourlyCategory,type CiliaPdfHourlyRates} from '../shared/cilia-hourly.ts'
import type {CiliaPdfFinancial,CiliaPdfVehicle} from '../shared/cilia-preview.ts'
import {Q,sum} from './exact.ts'
import {addMoney,attributeFixed,cents,decimal,financialScope,isPartContribution,laborContribution,money,norm,partnerDiscount,roundCents,sameMoney,validNetPrice} from './cilia-pdf-contributions.ts'
import {ciliaPdfMoney} from './cilia-pdf-visual.ts'
import type {extractCiliaPdfLayout} from './cilia-pdf-extract.ts'
import type {readCiliaPdfLayout} from './cilia-pdf-text.ts'

const hours=(v:Q)=>{const [whole,fraction='']=v.toString().split('.');return whole+'.'+fraction.padEnd(2,'0')}
type Line={page:number;line:number;raw:string}
const evidence=(line:Line,value:string):CiliaPdfEvidence=>({page:line.page,line:line.line,value})

const identityLabels:Record<string,CiliaPdfIdentityField|'authorization'>={
 'VEICULO':'vehicle','MODELO':'model','PLACA':'plate','CHASSI':'chassis','COR':'color',
 'ASSOCIACAO':'partner','SEGURADORA':'partner','EVENTO':'event','SINISTRO':'event','NUMERO DO EVENTO':'event','NUMERO DO SINISTRO':'event',
 'ORCAMENTO':'number','NUMERO DO ORCAMENTO':'number','NO DO ORCAMENTO':'number',
 'REVISAO':'revision','VERSAO':'revision','NO DA VERSAO':'revision','NUMERO DA REVISAO':'revision',
 'STATUS DO ORCAMENTO':'status','SITUACAO DO ORCAMENTO':'status','STATUS':'status',
 'AUTORIZACAO':'authorization','STATUS DA AUTORIZACAO':'authorization','SITUACAO DA AUTORIZACAO':'authorization',
}
const totalLabels:Record<string,CiliaPdfTotalField>={
 'TOTAL ATUALIZADO':'current','TOTAL VIGENTE':'current','VALOR ATUAL':'current','TOTAL DO ORCAMENTO ATUALIZADO':'current','VALOR ATUALIZADO':'current',
 'VALOR ANTERIOR':'previous','TOTAL ANTERIOR':'previous','ORCAMENTO ANTERIOR':'previous',
 'COMPLEMENTO':'difference','VALOR DO COMPLEMENTO':'difference','DIFERENCA DA REVISAO':'difference','DIFERENCA':'difference',
 'TOTAL GERAL':'general','LIQUIDO GERAL':'net','TOTAL LIQUIDO':'net','TOTAL DE HORAS':'hours','HORAS':'hours',
 'LIQUIDO DE MAO DE OBRA':'labor','MAO DE OBRA HORARIA':'hourly','OPERACOES HORARIAS':'hourly','SERVICOS DE VALOR FIXO':'fixed','SERVICOS FIXOS':'fixed','SERVICOS':'fixed',
 'BRUTO DE PECAS (ASSOCIACAO)':'partnerGross','BRUTO DE PECAS (SEGURADORA)':'partnerGross',
 'LIQUIDO DE PECAS (ASSOCIACAO)':'partnerNet','LIQUIDO DE PECAS (SEGURADORA)':'partnerNet',
 'DESCONTOS (ASSOCIACAO)':'partnerDiscount','DESCONTOS (SEGURADORA)':'partnerDiscount',
 'PECAS PELA OFICINA':'workshopParts','PECAS PELA ASSOCIACAO':'partnerIncluded','PECAS PELA SEGURADORA':'partnerIncluded',
 'SEM COBERTURA (DNC)':'uncovered',
}
function labeledCells(line:string){
 const cells=line.trim().split(/\s{2,}/)
 const monetaryTail=(raw:string,index:number)=>{
  const tail:string[]=[]
  for(const cell of cells.slice(index)){
   if(!/^[+-]?\s*R\$/.test(cell))break
   tail.push(cell)
  }
  return [raw,...tail].filter(Boolean).join(' ')
 }
 return cells.flatMap((cell,i)=>{
  const m=/^([^:]+):\s*(.*)$/.exec(cell)
  if(m){
   const label=norm(m[1]!)
   if(Object.hasOwn(totalLabels,label)&&label!=='HORAS'&&label!=='TOTAL DE HORAS')
    return [{label,raw:monetaryTail(m[2]!,i+1)}]
   return [{label,raw:m[2]||(!cells[i+1]?.includes(':')?cells[i+1]??'':'')}]
  }
  if(Object.hasOwn(totalLabels,norm(cell))&&cells[i+1]&&/^[-+R\d]/.test(cells[i+1]!))
   return [{label:norm(cell),raw:monetaryTail(cells[i+1]!,i+2)}]
  const inline=/^(.+?)\s+([+-]?\s*R\$.*)$/.exec(cell)
  return inline&&Object.hasOwn(totalLabels,norm(inline[1]!))?[{label:norm(inline[1]!),raw:monetaryTail(inline[2]!,i+1)}]:[]
 })

}
const columns=(raw:string)=>[...raw.matchAll(/\S+(?: \S+)*/g)].map(m=>({value:m[0],column:m.index!}))
const authorizationStates:Record<string,CiliaPdfSource['authorization']['state']>={
  AUTORIZADO:'authorized','NAO AUTORIZADO':'not-authorized','REPARO NAO AUTORIZADO':'not-authorized',
  'AGUARDANDO AUTORIZACAO':'pending','PENDENTE DE AUTORIZACAO':'pending',
 }
const authorizationState=(raw:string)=>{
 const key=norm(raw)
 return Object.hasOwn(authorizationStates,key)?authorizationStates[key]:undefined
}
function readIdentity(header:Line[],conclusion:Line[],vehicle:CiliaPdfVehicle,issues:string[]){
 const literalConclusions:CiliaPdfEvidence[]=[]
 const detected=new Map<CiliaPdfIdentityField|'authorization',CiliaPdfEvidence[]>()
 const record=(field:CiliaPdfIdentityField|'authorization',raw:string,line:Line)=>{
  if(!raw||raw.length>160||/\p{Cc}/u.test(raw))return
  const value=field==='plate'?norm(raw).replace(/[ -]/g,''):raw
  if(field==='plate'&&!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(value))return
  const hits=detected.get(field)??[]
  hits.push(evidence(line,value));detected.set(field,hits)
 }
 const fieldFor=(label:string)=>Object.hasOwn(identityLabels,label)?identityLabels[label]:undefined
 const companionLabels=new Set(['RESPONSAVEL','GRUPO DE FORNECIMENTO','CNPJ DA ASSOCIACAO','CNPJ DA SEGURADORA','NUMERO DE INTEGRACAO'])
 const nonempty=header.filter(l=>l.raw.trim())
 for(const [i,line] of nonempty.entries()){
  for(const {label,raw} of labeledCells(line.raw)){
   const field=fieldFor(label)
   if(field)record(field,raw,line)
  }
  const labels=columns(line.raw),next=nonempty[i+1],fields=labels.map(c=>fieldFor(norm(c.value)))
  const known=fields.filter(f=>f!==undefined)
  if(labels.length<2||!known.length||fields.some((f,j)=>!f&&!companionLabels.has(norm(labels[j]!.value)))||
   new Set(known).size!==known.length||!next||next.line-line.line>4)continue
  const values=columns(next.raw)
  if(values.length!==labels.length||values.some((v,j)=>Math.abs(v.column-labels[j]!.column)>3||fieldFor(norm(v.value))))continue
  fields.forEach((field,j)=>{if(field)record(field,values[j]!.value,next)})
  // The free vehicle title sits directly above the aligned budget metadata.
  // Without a masthead, require a leading title with a printed model year.
  const title=nonempty[i-1],masthead=nonempty[i-2]
  const budgetMasthead=masthead&&/^(?:CILIA\s*[-–]\s*)?ORCAMENTO(?: COMPLEMENTAR)?$/.test(norm(masthead.raw))
  const leadingVehicle=title&&i<=6&&fields.length>=3&&
   /^(?!ASSOCIACAO\b|SEGURADORA\b|CLIENTE\b|EVENTO\b|ORCAMENTO\b|RELATORIO\b)\p{L}[\p{L}\d .+/-]*\s(?:19|20)\d{2}(?:\s*[/–-]\s*(?:(?:19|20)\d{2}|\d{2}))?$/u.test(norm(title.raw))
  if(title&&fields.includes('number')&&fields.includes('partner')&&(budgetMasthead||leadingVehicle)&&
     /^\p{L}[\p{L}\d .+/-]{2,75}$/u.test(title.raw.trim())&&!fieldFor(norm(title.raw)))
   record('vehicle',title.raw.trim(),title)
 }
 const first=nonempty[0]
 // A leading title may precede multiple metadata groups. Require all
 // three independently read budget anchors, not merely their labels.
 if(first&&first.line<=3&&detected.has('partner')&&detected.has('event')&&detected.has('number')&&
  /^(?!ASSOCIACAO\b|SEGURADORA\b|CLIENTE\b|EVENTO\b|ORCAMENTO\b|RELATORIO\b)\p{L}[\p{L}\d .+()/\-]{2,100}\s(?:19|20)\d{2}(?:\s*[/–-]\s*(?:(?:19|20)\d{2}|\d{2}))?$/u.test(norm(first.raw)))
  record('vehicle',first.raw.trim(),first)
 for(const line of conclusion){
  const raw=line.raw.trim()
  if(authorizationState(raw))record('authorization',raw,line)
  const cells=labeledCells(raw.split(/\s*\|\s*|\s+(?=(?:Motivo|Tipo de Conclusão)\s*:)/iu).join('  '))
  const decisions=cells.filter(cell=>cell.label==='TIPO DE CONCLUSAO')
  const reasons=cells.filter(cell=>cell.label==='MOTIVO')
  for(const decision of decisions){
   if(decision.raw)literalConclusions.push(evidence(line,decision.raw))
   const state=authorizationState(decision.raw)
   if(state)record('authorization',decision.raw,line)
   else if(!decision.raw||norm(decision.raw).split(/\s*\/\s*/).some(part=>authorizationState(part)))
    issues.push('PDF_IDENTITY_CONFLICT:authorization')
   else issues.push('PDF_IDENTITY_UNSUPPORTED:conclusion')
   if(state&&reasons.some(reason=>{
    const reasonState=authorizationState(reason.raw)
    return (reasonState==='authorized'||reasonState==='not-authorized')&&reasonState!==state
   }))issues.push('PDF_IDENTITY_CONFLICT:authorization')
  }
  for(const cell of cells){
   if(fieldFor(cell.label)==='authorization')record('authorization',cell.raw,line)
   if(cell.label==='STATUS DO ORCAMENTO'||cell.label==='SITUACAO DO ORCAMENTO')record('status',cell.raw.split(/\s*\|\s*/)[0]!,line)
  }
 }
 if(vehicle.state==='read'&&vehicle.plate){
  const hits=detected.get('plate')??[]
  hits.push({page:vehicle.page!,line:vehicle.line??1,value:vehicle.plate});detected.set('plate',hits)
  if(vehicle.chassis&&!detected.has('chassis'))detected.set('chassis',[{page:vehicle.page!,line:vehicle.line??1,value:vehicle.chassis}])
  if(vehicle.color&&!detected.has('color'))detected.set('color',[{page:vehicle.page!,line:vehicle.line??1,value:vehicle.color}])
 }
 const identity:CiliaPdfSource['identity']={}
 let authorizationEvidence:CiliaPdfEvidence|null=null
 for(const [field,hits] of detected){
  if(new Set(hits.map(h=>field==='authorization'?authorizationState(h.value)??norm(h.value):norm(h.value))).size!==1){issues.push('PDF_IDENTITY_CONFLICT:'+field);continue}
  if(field==='authorization')authorizationEvidence=hits[0]!
  else identity[field]=hits[0]!
 }
 // Some layouts express authorization in the single status field. Only
 // recognize exact states; an operational status cannot confer approval.
 const classify=(v:CiliaPdfEvidence|null|undefined)=>{
  const states=norm(v?.value??'').split(/\s*\/\s*/).flatMap(key=>authorizationState(key)??[])
  if(states.includes('authorized')&&states.includes('not-authorized')){issues.push('PDF_IDENTITY_CONFLICT:authorization');return 'unknown'}
  return states.includes('not-authorized')?'not-authorized':states.includes('authorized')?'authorized':states[0]??'unknown'
 }
 const explicit=classify(authorizationEvidence),fallback=classify(identity.status)
 const conflict=explicit==='authorized'&&fallback==='not-authorized'||explicit==='not-authorized'&&fallback==='authorized'
 if(conflict)issues.push('PDF_IDENTITY_CONFLICT:authorization')
 const repairDenied=literalConclusions.some(entry=>norm(entry.value)==='REPARO NAO AUTORIZADO')||
  (detected.get('authorization')??[]).some(entry=>norm(entry.value)==='REPARO NAO AUTORIZADO')
 const authConflict=issues.includes('PDF_IDENTITY_CONFLICT:authorization')
 return {identity,authorization:{state:authConflict?'unknown' as const:authorizationEvidence?explicit:literalConclusions.length?'unknown' as const:fallback,
  evidence:authConflict?null:authorizationEvidence??(literalConclusions.length||fallback==='unknown'?null:identity.status!),
  ...(literalConclusions.length?{conclusions:literalConclusions}:{}),...(repairDenied?{repairDenied:true as const}:{}) }}
}

const deductionLabels:Record<string,'participation'|'partnerIncluded'|'uncovered'>={
 PARTICIPACAO:'participation','SEM COBERTURA (DNC)':'uncovered',
 'PECAS PELA ASSOCIACAO':'partnerIncluded','PECAS PELA SEGURADORA':'partnerIncluded',
}
const deductionField=(label:string)=>Object.hasOwn(deductionLabels,norm(label))?deductionLabels[norm(label)]:undefined
function footerAmountRow(raw:string){
 const cells=columns(raw)
 if(cells.length<2||ciliaPdfMoney(cells[0]!.value)===null||ciliaPdfMoney(cells.at(-1)!.value)===null)return null
 if(cells.every(cell=>ciliaPdfMoney(cell.value)!==null))
  return cells.length<=3?{amounts:cells,inlineDeduction:null}:null
 const center=cells.slice(1,-1)
 const amount=center.find(cell=>ciliaPdfMoney(cell.value)!==null)
 const label=center.find(cell=>deductionField(cell.value))
 if(center.length===2&&amount&&label)return {amounts:[cells[0]!,amount,cells.at(-1)!],inlineDeduction:deductionField(label.value)!}
 if(center.length!==1)return null
 const cell=center[0]!,inline=/^(.+?)\s+([+-]?\s*R\$.*)$/.exec(cell.value)
 const reverse=/^([+-]?\s*R\$\s*[\d.]+,\d{2})\s+(.+)$/.exec(cell.value)
 const value=inline?.[2]??reverse?.[1],kind=deductionField(inline?.[1]??reverse?.[2]??'')
 return value&&kind&&ciliaPdfMoney(value)!==null?{
  amounts:[cells[0]!,{value,column:cell.column+cell.value.indexOf(value)},cells.at(-1)!],inlineDeduction:kind,
 }:null
}

function readTotals(summary:Line[],legacy:CiliaPdfFinancial,revisions:CiliaPdfSource['revisions'],issues:string[]){
 const totals:CiliaPdfSource['totals']={current:null,previous:null,difference:null,net:null,general:null,hours:null,labor:null,hourly:null,fixed:null,workshopParts:null,partnerGross:null,partnerNet:null,partnerDiscount:null,partnerIncluded:null,uncovered:null,deduction:null}
 const totalEvidence:CiliaPdfSource['totalEvidence']={}
 const found=new Map<CiliaPdfTotalField,Set<string|null>>()
 const record=(field:CiliaPdfTotalField,raw:string,line:Line)=>{
  const hits=totalEvidence[field]??[],values=found.get(field)??new Set()
  hits.push(evidence(line,raw));totalEvidence[field]=hits
  values.add(field==='partnerDiscount'?ciliaPdfMoney(raw)?.replace(/^-/,'')??null:field==='hours'?/^\d{1,9}(?:,\d{1,6})?$/.test(raw)?raw.replace(',','.'):null:ciliaPdfMoney(raw))
  found.set(field,values)
 }
 const recordFixed=(raw:string,line:Line)=>{
  if(raw.trim()==='-'){(totalEvidence.fixed??=[]).push(evidence(line,'-'));return}
  record('fixed',raw,line)
 }
 let footerDeduction:'participation'|'partnerIncluded'|'uncovered'|null=null
 let footerCount=0
 for(const [i,line] of summary.entries()){
  const labelCells=columns(line.raw),labels=labelCells.map(cell=>norm(cell.value))
  if(labels[0]==='TOTAL GERAL'&&labels.at(-1)==='LIQUIDO GERAL'&&(labels.length===2||labels.length===3)){
   footerCount++
   const preceding=summary.slice(Math.max(0,i-7),i).filter(p=>p.page===line.page&&p.raw.trim())
   let previous=preceding.at(-1)
   const intermediate=previous?columns(previous.raw):[]
   const middleLabel=intermediate[0]
   if(labels.length===2&&intermediate.length===1&&middleLabel&&deductionField(middleLabel.value)&&
      middleLabel.column>labelCells[0]!.column&&middleLabel.column<labelCells[1]!.column){
    labels.splice(1,0,norm(middleLabel.value))
    labelCells.splice(1,0,middleLabel)
    previous=preceding.at(-2)
   }
   let row=previous?.page===line.page?footerAmountRow(previous.raw):null
   let deductionLine=previous
   if(!row&&previous?.page===line.page&&labels.length===2){
    const cells=columns(previous.raw),before=summary.slice(Math.max(0,i-6),summary.indexOf(previous)).findLast(p=>p.raw.trim())
    const first=cells[0],last=cells[2],kind=cells.length===3?deductionField(cells[1]!.value):undefined
    const center=before?.page===line.page?columns(before.raw):[]
    if(first&&last&&kind&&center.length===1&&ciliaPdfMoney(center[0]!.value)!==null&&
     Math.abs(center[0]!.column-cells[1]!.column)<=24&&center[0]!.column>first.column&&center[0]!.column<last.column&&
     [first,last].every(c=>revisions.some(r=>r.page===line.page&&r.line===previous.line&&r.previousLine===before!.line&&r.column===c.column&&r.previous.struck&&r.current.value===ciliaPdfMoney(c.value))))
     {row={amounts:[first,center[0]!,last],inlineDeduction:kind};deductionLine=before}
   }
   if(row?.amounts.length===2&&previous&&labels.length===3&&deductionField(labels[1]!)){
    const first=row.amounts[0]!,last=row.amounts[1]!
    const before=summary.slice(Math.max(0,i-8),summary.indexOf(previous)).findLast(p=>p.raw.trim())
    const columnsBefore=before?.page===line.page?columns(before.raw):[]
    if(columnsBefore.length===1){
     const center=columnsBefore[0]!
     if(ciliaPdfMoney(center.value)!==null&&center.column>first.column&&center.column<last.column&&
        Math.abs(center.column-labelCells[1]!.column)<=24&&
        [first,last].every(c=>revisions.some(r=>r.page===line.page&&r.line===previous.line&&r.previousLine===before!.line&&
         r.column===c.column&&r.previous.struck&&r.current.value===ciliaPdfMoney(c.value)))){
      row={amounts:[first,center,last],inlineDeduction:null}
      deductionLine=before
     }
    }
   }
   const center=labels.length===3?(row?.inlineDeduction?undefined:deductionField(labels[1]!)):row?.inlineDeduction
   const first=row?.amounts[0],last=row?.amounts.at(-1)
   const aligned=first&&last&&Math.abs(first.column-labelCells[0]!.column)<=24&&Math.abs(last.column-labelCells.at(-1)!.column)<=24
   if(previous&&row&&aligned&&row.amounts.length===(center?3:2)&&
      (labels.length===2||center&&Math.abs(row.amounts[1]!.column-labelCells[1]!.column)<=24)){
    record('general',first.value,previous);record('net',last.value,previous)
    const priorGeneral=revisions.filter(r=>r.page===line.page&&r.line===previous.line&&r.previousLine!==undefined&&r.column===first.column)
    if(priorGeneral.length===1)record('previous',priorGeneral[0]!.previous.raw,{...previous,line:priorGeneral[0]!.previousLine!})
    if(priorGeneral.length>1)issues.push('PDF_SOURCE_REVISION_CONFLICT')
    if(center){
     footerDeduction=center
     record('deduction',row.amounts[1]!.value,deductionLine!)
    }
   }else issues.push('PDF_SOURCE_FOOTER_REVIEW')
   continue
  }
  // Values and the inline party label belong to the mixed footer.
  const next=summary.slice(i+1,i+6).find(candidate=>candidate.raw.trim())
  if(next?.page===line.page&&/^TOTAL GERAL\s{2,}LIQUIDO GERAL$/.test(norm(next.raw))&&(footerAmountRow(line.raw)?.inlineDeduction||labelCells.length===3&&deductionField(labelCells[1]!.value)&&ciliaPdfMoney(labelCells[0]!.value)!==null&&ciliaPdfMoney(labelCells[2]!.value)!==null))continue
  // A visually verified pair may straddle a label on a separate layout line.
  for(const [j,label] of labelCells.entries()){
   const field=norm(label.value)==='LIQUIDO DE MAO DE OBRA'?'labor':norm(label.value)==='TOTAL GERAL'?'general':/^(?:PECAS PELA (?:ASSOCIACAO|SEGURADORA)|LIQUIDO DE PECAS \((?:ASSOCIACAO|SEGURADORA)\))$/.test(norm(label.value))?totalLabels[norm(label.value)]!:null
   if(!field)continue
   const pairs=revisions.filter(r=>r.page===line.page&&r.previousLine!==undefined&&r.previous.struck&&r.line>line.line&&r.line-line.line<=3&&r.previousLine>=line.line-1&&r.column!==undefined&&r.column>=label.column-3&&r.column<(labelCells[j+1]?.column??Infinity)&&r.column-label.column<=60)
   if(pairs.length===1){const r=pairs[0]!;record(field,r.current.raw,{...line,line:r.line});if(field==='general')record('previous',r.previous.raw,{...line,line:r.previousLine!})}
   if(pairs.length>1)record(field,'',line)
  }
  // A printed Services subtotal may be adjacent or on the next aligned row.
  const plainServicesDash=/^SERVICOS\s+-$/i.test(norm(line.raw))
  if(plainServicesDash)recordFixed('-',line)
  const summaryCells=labelCells
  const serviceLabel=/^SERVICOS(?: \(\d{1,3}(?:[,.]\d{1,2})?\s*%\))?:?$/
  const stackedServices=summaryCells.filter(cell=>serviceLabel.test(norm(cell.value)))
  if(stackedServices.length){
   const amountLine=summary.slice(i+1,i+5).find(next=>next.raw.trim())
   for(const label of stackedServices){
    const sameLine=summaryCells.slice(summaryCells.indexOf(label)+1)
    const end=sameLine.findIndex(cell=>cell.value!=='-'&&ciliaPdfMoney(cell.value)===null)
    const immediate=end<0?sameLine:sameLine.slice(0,end)
    if(immediate.length){
     recordFixed(stackedServices.length===1&&immediate.length===1?immediate[0]!.value:'',line)
     continue
    }
    if(!norm(label.value).includes('('))continue
    const candidates=amountLine?.page===line.page?columns(amountLine.raw).filter(cell=>
     (cell.value==='-'||ciliaPdfMoney(cell.value)!==null)&&(Math.abs(cell.column-label.column)<=3||
      Math.abs(cell.column+cell.value.length-label.column-label.value.length)<=3||
      revisions.some(r=>r.page===line.page&&r.previousLine===line.line&&r.line===amountLine.line&&r.column===cell.column&&
       r.current.value===ciliaPdfMoney(cell.value)&&r.previous.struck&&
       columns(r.rawLines[0]??'').some(c=>c.column===label.column&&norm(c.value)===norm(label.value))&&
       columns(r.rawLines[0]??'').filter(c=>ciliaPdfMoney(c.value)!==null).length===1))):[]
    if(stackedServices.length===1&&candidates.length===1)recordFixed(candidates[0]!.value,amountLine!)
    else recordFixed('',line)
   }
  }
  for(const {label,raw} of labeledCells(line.raw)){
   const field=Object.hasOwn(totalLabels,label)?totalLabels[label]:undefined
   if(field==='fixed'&&!stackedServices.length)recordFixed(raw,line)
   else if(field&&field!=='fixed')record(field,raw,line)
   if(field==='current'||field==='general'){
    const pairs=revisions.filter(revision=>revision.page===line.page&&revision.line===line.line&&revision.current.value===ciliaPdfMoney(raw))
    if(pairs.length===1)record('previous',pairs[0]!.previous.raw,line)
    if(pairs.length>1)issues.push('PDF_SOURCE_REVISION_CONFLICT')
   }
  }
 }
 if(footerCount>1)issues.push('PDF_SOURCE_MULTIPLE_FOOTERS')
 const legacyValues={general:legacy.values.generalTotal,net:legacy.values.netTotal,labor:legacy.values.labor,workshopParts:legacy.values.workshopParts,
  partnerGross:legacy.values.partnerGross,partnerNet:legacy.values.partnerParts,partnerDiscount:legacy.values.partnerDiscount,
  partnerIncluded:legacy.values.partnerIncluded,uncovered:legacy.values.uncoveredIncluded,deduction:legacy.values.adjustment}
 for(const [field,value] of Object.entries(legacyValues) as [keyof typeof legacyValues,string|null][]){
  if(value!==null&&!found.has(field))found.set(field,new Set([value]))
 }
 if(!footerDeduction&&legacy.adjustmentKind)footerDeduction=legacy.adjustmentKind==='partner-parts'?'partnerIncluded':legacy.adjustmentKind
 for(const [field,values] of found){
  if(values.size!==1||values.has(null)){issues.push('PDF_SOURCE_TOTAL_REVIEW:'+field);continue}
  totals[field]=[...values][0]!
 }
 if(totalEvidence.fixed?.some(cell=>cell.value==='-')&&found.has('fixed'))issues.push('PDF_SOURCE_TOTAL_REVIEW:fixed')
 const hasCurrent=found.has('current')
 if(!hasCurrent)totals.current=totals.general
 if(hasCurrent&&totals.current!==null&&totals.general!==null&&money(totals.current)!==money(totals.general))
  issues.push('PDF_SOURCE_TOTAL_CONFLICT')
 return {totals,totalEvidence,footerDeduction,footerCount,hasCurrent}
}

// Follow the conclusion through at most the next page. A new section ends
// the scan, and a carried page must open with a conclusion field.
function readConclusion(lines:Line[],start:number){
 if(start<0)return []
 const head=lines[start]!,block:Line[]=[]
 let previousPage=head.page
 for(const line of lines.slice(start+1,start+121)){
  const value=norm(line.raw)
  if(!value)continue
  if(line.page>head.page+1||/^ITENS DO TIPO\b/.test(value)||/^(?:RESUMO GERAL|TOTAL DO ORCAMENTO|OBSERVACOES(?: GERAIS)?|HISTORICO(?: DO ORCAMENTO)?|ANEXOS|ASSINATURAS?|DADOS (?:DO|DA) .+):?$/.test(value))break
  if(line.page>previousPage){
   if(line.line>8||!/^(?:TIPO DE CONCLUSAO|MOTIVO|STATUS DO ORCAMENTO|SITUACAO DO ORCAMENTO|AUTORIZACAO)\s*:/.test(value))break
   previousPage=line.page
  }
  block.push(line)
 }
 return block
}

export function readCiliaPdfSource(
 extracted:Awaited<ReturnType<typeof extractCiliaPdfLayout>>,
 parsed:ReturnType<typeof readCiliaPdfLayout>,
 rates:CiliaPdfHourlyRates,
 legacy:CiliaPdfFinancial,
 vehicle:CiliaPdfVehicle,
):CiliaPdfSource{
 const lines=extracted.layout.split('\f').flatMap((page,i)=>page.split('\n').map((raw,j)=>({raw,page:i+1,line:j+1})))
 const header=lines.filter(l=>l.page===1&&l.line<=100)
 const table=header.findIndex(l=>/^\s*ITENS DO TIPO\b/i.test(l.raw)||/OPERA[ÇC][ÕO]ES.*QTD\./i.test(l.raw)||norm(l.raw)==='RESUMO GERAL')
 const headerLines=table<0?header:header.slice(0,table)
 const issues=[...extracted.issues]
 const conclusionHead=lines.filter(l=>norm(l.raw)==='CONCLUSAO')
 const conclusionStart=conclusionHead.length===1?lines.indexOf(conclusionHead[0]!):-1
 const conclusion=readConclusion(lines,conclusionStart)
 if(conclusionHead.length>1)issues.push('PDF_IDENTITY_CONFLICT:authorization')
 const {identity,authorization}=readIdentity(headerLines,conclusion,vehicle,issues)
 const heads=lines.filter(line=>norm(line.raw)==='RESUMO GERAL')
 if(heads.length>1)issues.push('PDF_SOURCE_MULTIPLE_SUMMARIES')
 const start=heads.length===1?lines.indexOf(heads[0]!):-1
 const summary=start<0?[]:lines.slice(start+1,start+121).filter(line=>line.page<=heads[0]!.page+1)
 const {totals,totalEvidence,footerDeduction,footerCount,hasCurrent}=readTotals(summary,legacy,extracted.revisions,issues)
 const emptyDocument=parsed.rows.length===0&&totals.current===null&&totals.general===null&&totals.net===null
 const complement=headerLines.some(line=>/\b(?:ORCAMENTO COMPLEMENTAR|COMPLEMENTO)\b/.test(norm(line.raw)))||totalEvidence.difference!==undefined
 const markedRevision=parsed.rows.some(row=>row.revisionMarker!==null)
 const revised=complement||hasCurrent||totalEvidence.previous!==undefined||extracted.revisions.length>0||markedRevision
 const items:CiliaPdfSource['items']=[],parts:CiliaPdfSource['parts']=[]
 const verifiedFixed=attributeFixed(parsed.rows,totals)
 for(const row of parsed.rows){
  // A replacement document may list a supplied part and its labor on
  // the same row. Keep the two financial contributions independent.
  const part=isPartContribution(row)
  const service=row.typeKind==='service'
  if(part)parts.push({rowId:row.id,title:row.name,code:row.code,quantity:row.quantity,supplier:row.supply,responsibility:row.supplyKind,gross:row.grossPrice,net:row.netPrice})
  const operations=row.operations.map(op=>{
   const category=ciliaHourlyCategory(op.kind),rate=category?rates.rates[category]:null
   const time=decimal(op.hours),tariff=decimal(rate)
   const calculated=time&&time.n>0n&&tariff&&tariff.n>0n&&decimal(row.quantity)?.cmp(Q.from('1'))===0?time.mul(tariff):null
   const amount=calculated===null?null:cents(roundCents(calculated.mul(Q.from('100'))))
   return {kind:op.kind,hours:op.hours,rate,amount}
  })
  const fixed=(service||verifiedFixed.has(row.id))&&row.netPrice!==null&&money(row.netPrice)!==null?row.netPrice:null
  const amount=operations.length?addMoney(operations.map(o=>o.amount)):fixed!==null?fixed:part?row.netPrice:null
  const time=operations.length&&operations.every(o=>decimal(o.hours)!==null)?hours(sum(operations.map(o=>decimal(o.hours)!))):null
  const itemIssues=[...row.issues]
  if(service&&fixed===null)itemIssues.push('FIXED_PRICE_NOT_DISCLOSED')
  items.push({id:row.id,title:row.name,code:row.code,quantity:row.quantity,scope:row.scope,area:row.area,page:row.page,line:row.line,
   supplier:row.supply,type:part?'part':service?'service':'unknown',revisionMarker:row.revisionMarker,amount,fixed,hours:time,...(row.continuation?{continuation:row.continuation}:{}),price:{gross:row.grossPrice,net:row.netPrice,discount:row.discount},operations,issues:itemIssues})
 }
 const allOperations=items.flatMap(row=>row.operations)
 const timed=allOperations.filter(o=>decimal(o.hours)!==null)
 const missing=allOperations.filter(o=>o.hours===null)
 const hoursSum=timed.length?sum(timed.map(o=>decimal(o.hours)!)):null
 const knownHours=hoursSum===null?null:hours(hoursSum)
 const computedHours=timed.length===allOperations.length?knownHours:null
 const same=sameMoney
 const scopeOf=(item:typeof items[number])=>financialScope(item)
 const impact=items.filter(row=>scopeOf(row)==='covered')
 const dnc=items.filter(row=>scopeOf(row)==='uncovered')
 const dncIds=new Set(dnc.map(row=>row.id))
 const itemsById=new Map(items.map(row=>[row.id,row]))
 const partScope=(part:typeof parts[number])=>financialScope(itemsById.get(part.rowId)!)
 const workshopParts=addMoney(parts.filter(p=>partScope(p)==='covered'&&p.responsibility==='workshop').map(p=>p.net))
 const fixedFor=(rows:typeof items)=>addMoney(rows.filter(row=>row.type==='service'||row.fixed!==null).map(row=>row.fixed))
 const fixed=fixedFor(impact)
 const labor=laborContribution(impact,amount=>{
  if(totals.hourly!==null)return same(amount,totals.hourly)?'hourly':null
  if(totals.labor!==null&&(same(addMoney([amount,fixed]),totals.labor)||same(fixed,totals.fixed)&&same(amount,totals.labor)))return 'labor'
  return null
 })
 const coveredMissing=impact.flatMap(row=>row.operations).filter(o=>o.hours===null)
 const dashEvidence=coveredMissing.length>0&&impact.some(row=>row.operations.some(o=>o.hours!==null))&&rates.state==='read'&&
  totals.workshopParts!==null&&labor.evidence!==null&&
  impact.filter(row=>row.operations.some(o=>o.hours===null)).every(row=>
   (decimal(row.quantity)?.cmp(Q.from('1'))===0||parts.some(p=>p.rowId===row.id&&p.responsibility==='partner')&&
    /^\d+$/.test(row.quantity)&&(decimal(row.quantity)?.n??0n)>0n&&row.operations.every(o=>o.hours===null))&&
   row.operations.every(o=>o.hours!==null||o.rate!==null&&(decimal(o.rate)?.n??0n)>0n))
 const hourly=coveredMissing.length&&!dashEvidence?null:labor.amount
 const dncFixed=fixedFor(dnc)
 const dncParts=addMoney(parts.filter(p=>dncIds.has(p.rowId)).map(p=>p.net))
 const dncLabor=laborContribution(dnc,amount=>same(addMoney([amount,dncFixed,dncParts]),totals.uncovered)?'uncovered':null)
 const dncTotal=addMoney([dncLabor.amount,dncFixed,dncParts])
 const dncProven=dnc.length>0&&dncLabor.evidence!==null&&dnc.every(row=>row.operations.every(op=>op.hours!==null))&&
  dnc.every(row=>row.operations.length>0||row.fixed!==null||row.type==='part')&&
  parsed.rows.filter(row=>dncIds.has(row.id)).every(row=>row.supplyKind!=='unknown'&&
   (row.operations.length>0&&!isPartContribution(row)||validNetPrice(row.grossPrice,row.netPrice,row.discount,row.quantity,row.supplyKind==='partner')))
 const partnerRows=parsed.rows.filter(row=>financialScope(row)==='covered'&&isPartContribution(row)&&row.supplyKind==='partner')
 const partnerItems=addMoney(partnerRows.map(row=>row.netPrice))
 const partnerCharge=totals.partnerIncluded??(footerDeduction==='partnerIncluded'&&
  (same(totals.deduction,partnerItems)||same(totals.deduction,totals.partnerNet))?totals.deduction:null)
 const aggregateDiscount=footerDeduction==='partnerIncluded'?partnerDiscount(partnerRows,totals,totals.deduction):null
 const coveredTotal=addMoney([hourly,fixed,workshopParts,partnerCharge??'0.00'])
 const sourceTotal=addMoney([coveredTotal,dnc.length?(dncProven?dncTotal:null):'0.00'])
 if(parsed.unresolved.length||parsed.issues.some(i=>!/^TABLE_CONTINUATION_REVIEW_PAGE_\d+$/.test(i))||
  parsed.rows.some(r=>r.issues.includes('CONTINUATION_LAYOUT_REVIEW')&&!r.continuation))issues.push('PDF_SOURCE_TABLE_REVIEW')
 if(items.some(r=>scopeOf(r)==='unknown')||dnc.length&&!dncProven||!dnc.length&&totals.uncovered!==null&&money(totals.uncovered)!==0n)issues.push('PDF_SOURCE_COVERAGE_REVIEW')
 if(items.some(r=>r.amount===null&&!(scopeOf(r)==='covered'&&dashEvidence&&r.operations.length&&r.operations.every(o=>o.hours===null||o.amount!==null))&&!(r.type==='part'&&parts.some(p=>p.rowId===r.id&&p.responsibility==='partner'))))issues.push('PDF_SOURCE_ITEM_AMOUNT_REVIEW')
 if(parts.some(p=>p.responsibility==='unknown'||p.responsibility==='workshop'&&decimal(p.quantity)?.cmp(Q.from('1'))!==0))issues.push('PDF_SOURCE_PARTS_REVIEW')
 if(parsed.rows.some(r=>decimal(r.quantity)===null||decimal(r.quantity)!.n<=0n))issues.push('PDF_SOURCE_QUANTITY_REVIEW')
 if(parsed.rows.some(r=>(r.typeKind==='service'||r.supplyKind==='workshop'&&parts.some(p=>p.rowId===r.id))&&
  !validNetPrice(r.grossPrice,r.netPrice,r.discount, r.quantity)))issues.push('PDF_SOURCE_ITEM_DISCOUNT_REVIEW')
 if(partnerCharge!==null&&money(partnerCharge)!==0n&&
    (!same(partnerCharge,partnerItems)&&(partnerItems!==null||!same(partnerCharge,totals.partnerNet))||
     totals.partnerNet!==null&&!same(partnerCharge,totals.partnerNet)||
     !aggregateDiscount&&partnerRows.some(row=>row.netPrice!==null&&!validNetPrice(row.grossPrice,row.netPrice,row.discount,row.quantity,true))))
  issues.push('PDF_SOURCE_PARTNER_TOTAL_REVIEW')
 if(totals.workshopParts!==null&&!same(workshopParts,totals.workshopParts))issues.push('PDF_SOURCE_WORKSHOP_PARTS_MISMATCH')
 if(totals.labor!==null&&!same(addMoney([hourly,fixed]),totals.labor)&&!(totals.fixed!==null&&same(hourly,totals.labor)))issues.push('PDF_SOURCE_LABOR_MISMATCH')
 if(legacy.state==='review'&&legacy.issues.some(i=>i.startsWith('PDF_SUMMARY_MISMATCH:')&&
  !(i==='PDF_SUMMARY_MISMATCH:general'&&totals.fixed!==null&&same(hourly,totals.labor)&&same(sourceTotal,totals.current))))issues.push('PDF_SOURCE_LEGACY_SUMMARY_CONFLICT')
 if(totals.hourly!==null&&!same(hourly,totals.hourly))issues.push('PDF_SOURCE_HOURLY_MISMATCH')
 if(coveredMissing.length&&!dashEvidence)issues.push('PDF_SOURCE_UNDISCLOSED_CHARGE_REVIEW')
 if(totalEvidence.fixed?.some(cell=>cell.value==='-')&&
    (!same(fixed,'0.00')||!same(hourly,totals.hourly)&&!same(hourly,totals.labor)))
  issues.push('PDF_SOURCE_FIXED_MISMATCH')
 if(totals.fixed!==null&&!same(fixed,totals.fixed)&&!(dncProven&&same(addMoney([fixed,dncFixed]),totals.fixed)))
  issues.push('PDF_SOURCE_FIXED_MISMATCH')
 if(totals.hours!==null&&(!hoursSum||decimal(totals.hours)===null||(!missing.length?decimal(totals.hours)!.cmp(hoursSum)!==0:decimal(totals.hours)!.cmp(hoursSum)<0)))issues.push('PDF_SOURCE_HOURS_MISMATCH')
 const general=totals.general===null?null:money(totals.general),deduction=totals.deduction===null?0n:money(totals.deduction)
 if(deduction===null||deduction<0n||footerDeduction==='uncovered'&&!same(totals.deduction,totals.uncovered)||
  footerDeduction==='partnerIncluded'&&!same(totals.deduction,partnerCharge))issues.push('PDF_SOURCE_DEDUCTION_REVIEW')
 if(dncProven&&money(dncTotal!)!==0n&&footerDeduction!=='uncovered')issues.push('PDF_SOURCE_DEDUCTION_REVIEW')
 if(general!==null&&(totals.net===null||deduction===null||money(totals.net)!==general-deduction))issues.push('PDF_SOURCE_NET_MISMATCH')
 if(totals.current!==null&&!same(totals.current,sourceTotal))issues.push('PDF_SOURCE_ITEM_SUM_MISMATCH')
 const old=totals.previous===null?null:money(totals.previous),current=totals.current===null?null:money(totals.current)
 const lacksHistory=totals.previous===null&&totals.difference===null&&!totalEvidence.previous&&!totalEvidence.difference
 const history=revised&&!lacksHistory?(old!==null&&current!==null&&old>=0n&&current>=0n&&
  (!totalEvidence.difference||totals.difference!==null&&money(totals.difference)===current-old)&&
  !issues.includes('PDF_SOURCE_TOTAL_CONFLICT')?'verified':'review'):'unavailable'
 if(history==='review')issues.push('PDF_SOURCE_REVISION_REVIEW')
 const hasSummary=heads.length===1&&(footerCount===1||legacy.state==='summary-verified')&&general!==null&&totals.net!==null
 if(!hasSummary)issues.push('PDF_SOURCE_SUMMARY_INCOMPLETE')
 // A solitary highlight is not historical evidence. It is compatible
 // with a marked revision when the independently read current total closes.
 const blocksCurrent=(issue:string)=>!issue.startsWith('PDF_IDENTITY_CONFLICT:')&&issue!=='PDF_IDENTITY_UNSUPPORTED:conclusion'&&
  !(issue==='REVISION_VISUAL_UNPAIRED'&&markedRevision&&lacksHistory)
 const status=emptyDocument||heads.length===0?'unavailable':totals.current===null||issues.some(blocksCurrent)?'review':'reconciled'
 return {version:1,identity,authorization,revision:{history,kind:complement?'complement':revised?'revision':'standard',state:status==='reconciled'?'reconciled':revised?'review':'read'},
  revisions:extracted.revisions,...(extracted.review.length?{revisionReview:extracted.review}:{}),totals,totalEvidence,reconciliation:{state:status,total:status==='reconciled'?sourceTotal:null,
   difference:history==='verified'&&current!==null&&old!==null?cents(current-old):null,hours:computedHours,knownHours,
   hoursState:computedHours!==null?'complete':missing.length?'partial':'unavailable',undisclosedOperations:missing.length,
   undisclosedCharge:missing.length?status==='reconciled'&&dashEvidence?'verified-zero':'review':'not-applicable',
   hourly:missing.length&&status!=='reconciled'?null:hourly,
   fixed:totalEvidence.fixed?.some(cell=>cell.value==='-')&&status!=='reconciled'?null:fixed,workshopParts},
  contributions:{
   covered:{rowIds:impact.map(row=>row.id),hourly,fixed,workshopParts,partnerParts:partnerCharge,total:coveredTotal},
   uncovered:{rowIds:[...dncIds],hourly:dncProven?dncLabor.amount:null,fixed:dncProven?dncFixed:null,parts:dncProven?dncParts:null,total:dnc.length?dncProven?dncTotal:null:'0.00'},
   labor:{policy:labor.policy,evidence:labor.evidence,byOperation:labor.byOperation,byCategory:labor.byCategory},partnerDiscount:aggregateDiscount,
  },
  rates,items:items.map(row=>dncIds.has(row.id)&&!dncProven&&row.type==='unknown'&&row.fixed!==null?
   {...row,fixed:null,amount:null}:row),parts,issues:[...new Set(issues)]}
}
