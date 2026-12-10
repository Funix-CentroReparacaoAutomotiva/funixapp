// Conservative reading of the observed three-column Cilia PDF summary.
// The arithmetic of this summary is independent of item-level reconciliation:
// no source operation amount, unit price, coverage or payer is inferred.
import type {CiliaPdfFinancial} from '../shared/cilia-preview.ts'

type Field=keyof CiliaPdfFinancial['values']
const norm=(s:string)=>s.replace(/O\uE053cina/gi,'Oficina').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().trim()
const moneyPattern=/^([+-]?)\s*R\$\s*((?:\d{1,3}(?:\.\d{3})+|\d{1,12}),\d{2})$/
function amount(raw:string,sign:'positive'|'signed'|'discount'='positive'):string|null{
 const m=moneyPattern.exec(raw.trim())
 if(!m||m[2]!.replace(/\D/g,'').length>14||sign==='positive'&&m[1]==='-'||sign==='discount'&&m[1]!=='-')return null
 const v=m[2]!.replace(/\./g,'').replace(',','.')
 return sign==='signed'&&m[1]==='-'&&cents(v)!==0n?'-'+v:v
}
const cells=(s:string)=>[...s.matchAll(/\S+(?: \S+)*/g)].map(m=>({text:m[0],pos:m.index!}))
const cents=(v:string)=>BigInt(v==='0'?'0':v.replace('.',''))
const exact=(v:string|bigint)=>typeof v==='string'?cents(v):v
const eq=(a:string|bigint,b:string|bigint)=>exact(a)===exact(b)
const add=(...v:string[])=>v.reduce((n,s)=>n+cents(s),0n)
const sub=(a:string,b:string)=>cents(a)-cents(b)
const amountFields:Field[]=['labor','workshopParts','partnerParts','workshopGross','workshopDiscount','partnerGross','partnerDiscount','generalTotal','netTotal','partnerIncluded','uncoveredIncluded','adjustment']
const empty=():CiliaPdfFinancial=>({state:'unavailable',page:null,values:Object.fromEntries(amountFields.map(k=>[k,null])) as CiliaPdfFinancial['values'],adjustmentKind:null,issues:[]})
const exactHeader=(s:string)=>/^\s*MAO DE OBRA \(IMPACTO\)\s{2,}PECAS \(IMPACTO\)\s{2,}TOTAL DO ORCAMENTO\s*$/.test(norm(s))
const endLabels=(s:string)=>/^TOTAL GERAL(?:\s{2,}(?:PARTICIPACAO|SEM COBERTURA \(DNC\)|PECAS PELA ASSOCIACAO|PECAS PELA SEGURADORA))?\s{2,}LIQUIDO GERAL$/.test(norm(s))

export function readCiliaPdfFinancial(text:string):CiliaPdfFinancial{
 const result=empty(),v=result.values,i=result.issues
 if(text.length>2_000_000||text.includes('\0')){i.push('PDF_SUMMARY_UNAVAILABLE');return result}
 const pages=text.replace(/\r\n/g,'\n').split('\f')
 const lines=pages.flatMap((p,page)=>p.split('\n').map(line=>({line,page})))
 if(lines.length>20_000){i.push('PDF_SUMMARY_UNAVAILABLE');return result}
 const headings=lines.flatMap((x,j)=>norm(x.line)==='RESUMO GERAL'?[j]:[])
 const headers=lines.flatMap((x,j)=>exactHeader(x.line)?[j]:[])
 if(headings.length!==1||headers.length!==1||headers[0]!<=headings[0]!||headers[0]!-headings[0]!>24||lines[headers[0]!]!.page-lines[headings[0]!]!.page>1){i.push('PDF_SUMMARY_UNAVAILABLE');return result}
 const start=headers[0]!,head=lines[start]!,hc=cells(head.line)
 if(hc.length!==3){i.push('PDF_SUMMARY_UNAVAILABLE');return result}
 result.state='review';result.page=head.page+1
 // Require the three-column footer on the header page or a strict carry. Never
 // search for matching financial words in arbitrary later sections/pages.
 const nearby=lines.slice(start+1,start+81).filter(x=>x.page===head.page)
 const ends=nearby.flatMap((x,j)=>endLabels(x.line)?[j]:[])
 let block=nearby.slice(0,ends[0]??nearby.length),bottom=ends.length===1?cells(nearby[ends[0]!]!.line):[]
 // Observed page break: the next page begins with the amount row and its
 // label row. Require exactly those two leading nonempty lines; no search
 // through unrelated content or recovery across multiple pages.
 if(!ends.length&&lines[start+nearby.length+1]?.page===head.page+1){
  const following=pages[head.page+1]!.split('\n').filter(l=>l.trim()).slice(0,2)
  if(following.length===2&&endLabels(following[1]!)){
   block=[...nearby,{line:following[0]!,page:head.page+1}]
   bottom=cells(following[1]!)
  }
 }
 if(!bottom.length){i.push('PDF_SUMMARY_FOOTER_REVIEW');return result}
 const partStart=hc[1]!.pos,rightStart=hc[2]!.pos
 // Match explicit labels at the start of independent layout cells. Only
 // allow a single adjacent amount in the same column on the same line.
 const read=(field:Field,labels:string[],column:'parts'|'total',mode:'positive'|'discount'='positive',required=true,assign=true)=>{
  const hits:{raw:string}[]=[]
  for(const {line} of block){
   const ts=cells(line)
   for(const [j,t] of ts.entries()){
    if(column==='total'?t.pos<rightStart-10:t.pos<partStart-10||t.pos>=rightStart-10)continue
    const n=norm(t.text)
    const label=labels.find(l=>n===l||n.startsWith(l+' '))
    if(!label)continue
    const tail=n.slice(label.length).trim()
    const next=ts[j+1]
    // Cell split may follow the label, but not cross into another column.
    const own=ts.slice(j+1).filter(c=>column==='total'||c.pos<rightStart-10)
    const raw=tail?(own.length?'':tail):own.length===1?next!.text:''
    hits.push({raw})
   }
  }
  if(hits.length>1){i.push('PDF_SUMMARY_DUPLICATE:'+field);return {present:true,value:null}}
  const hit=hits[0]
  if(!hit){if(required)i.push('PDF_SUMMARY_FIELD_MISSING:'+field);return {present:false,value:null}}
  const value=amount(hit.raw,mode)
  if(assign)v[field]=value
  if(value===null&&(required||hit.raw!=='-'))i.push('PDF_SUMMARY_FIELD_REVIEW:'+field)
  return {present:true,value}
 }
 read('labor',['LIQUIDO DE MAO DE OBRA'],'total')
 read('workshopParts',['PECAS PELA OFICINA'],'total')
 const partner=read('partnerIncluded',['PECAS PELA ASSOCIACAO','PECAS PELA SEGURADORA'],'total','positive',false)
 const uncovered=read('uncoveredIncluded',['SEM COBERTURA (DNC)'],'total','positive',false)
 if(partner.present&&partner.value===null)i.push('PDF_SUMMARY_ADDITION_REVIEW:partnerIncluded')
 if(uncovered.present&&uncovered.value===null)i.push('PDF_SUMMARY_ADDITION_REVIEW:uncoveredIncluded')
 read('generalTotal',['TOTAL GERAL'],'total')
 // The net parts subtotals are independently printed in the center column.
 // Dash in gross is not zero. Discount signs are explicit, never guessed.
 const ws=read('workshopGross',['BRUTO DE PECAS (OFICINA)'],'parts','positive',false)
 read('workshopDiscount',['DESCONTOS (OFICINA)'],'parts','discount')
 const workNetField=read('workshopParts',['LIQUIDO DE PECAS (OFICINA)'],'parts','positive',true,false)
 const centerWorkshop=workNetField.value
 const pg=read('partnerGross',['BRUTO DE PECAS (ASSOCIACAO)','BRUTO DE PECAS (SEGURADORA)'],'parts','positive',false)
 read('partnerDiscount',['DESCONTOS (ASSOCIACAO)','DESCONTOS (SEGURADORA)'],'parts','discount')
 const partnerNet=read('partnerParts',['LIQUIDO DE PECAS (ASSOCIACAO)','LIQUIDO DE PECAS (SEGURADORA)'],'parts')
 const compare=(ok:boolean,check:string)=>{if(!ok)i.push('PDF_SUMMARY_MISMATCH:'+check)}
 if(workNetField.present&&v.workshopParts!==null&&centerWorkshop!==null)compare(eq(centerWorkshop,v.workshopParts),'workshop_parts')
 if(v.workshopGross!==null&&v.workshopDiscount!==null&&centerWorkshop!==null)compare(eq(sub(v.workshopGross,v.workshopDiscount),centerWorkshop),'workshop_discount')
 if(v.partnerGross!==null&&v.partnerDiscount!==null&&v.partnerParts!==null)compare(eq(sub(v.partnerGross,v.partnerDiscount),v.partnerParts),'partner_discount')
 if(partner.present&&v.partnerIncluded!==null&&v.partnerParts!==null)compare(eq(v.partnerIncluded,v.partnerParts),'partner_parts')
 if(v.generalTotal!==null&&v.labor!==null&&v.workshopParts!==null&&(!partner.present||v.partnerIncluded!==null)&&(!uncovered.present||v.uncoveredIncluded!==null))compare(eq(v.generalTotal,add(v.labor,v.workshopParts,v.partnerIncluded??'0',v.uncoveredIncluded??'0')),'general')
 // The labels are under the money cells, not beside them. Require exact
 // cardinality and horizontal order; wrapped/ambiguous footer stays review.
 const previous=block.findLast(x=>x.line.trim())
 const bc=previous?cells(previous.line):[]
 const bottomGeneral=bc.length===bottom.length?amount(bc[0]!.text):null
 v.netTotal=bc.length===bottom.length?amount(bc.at(-1)!.text,'signed'):null
 if(bottom.length===3){
  const kind=norm(bottom[1]!.text)
  result.adjustmentKind=kind==='PARTICIPACAO'?'participation':kind==='SEM COBERTURA (DNC)'?'uncovered':'partner-parts'
  v.adjustment=bc.length===3?amount(bc[1]!.text):null
 }
 if(bottomGeneral===null||v.netTotal===null||bottom.length===3&&v.adjustment===null||bc.some((c,j)=>Math.abs(c.pos-bottom[j]!.pos)>24)){
  v.netTotal=null;v.adjustment=null;i.push('PDF_SUMMARY_FOOTER_REVIEW')
 }
 else{
  if(v.generalTotal!==null)compare(eq(v.generalTotal,bottomGeneral),'repeated_total')
  compare(eq(v.netTotal,sub(bottomGeneral,v.adjustment??'0')),'net')
  if(result.adjustmentKind==='partner-parts')compare(v.partnerIncluded!==null&&eq(v.adjustment!,v.partnerIncluded),'partner_adjustment')
  if(result.adjustmentKind==='uncovered')compare(v.uncoveredIncluded!==null&&eq(v.adjustment!,v.uncoveredIncluded),'uncovered_adjustment')
 }
 if(!ws.present||!pg.present||!partnerNet.present)i.push('PDF_SUMMARY_FIELD_MISSING:parts')
 if(!i.length&&v.labor!==null&&v.workshopParts!==null&&v.partnerParts!==null&&v.generalTotal!==null&&v.netTotal!==null)result.state='summary-verified'
 return result
}
