import type {CiliaPdfSource,CiliaPdfTotalField} from '../shared/cilia-pdf-source.ts'
import {ciliaHourlyCategory} from '../shared/cilia-hourly.ts'
import {Q,sum} from './exact.ts'
import type {CiliaPdfRow} from './cilia-pdf-text.ts'

export const norm=(v:string)=>v.normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().trim()
export const money=(v:string)=>/^-?\d{1,12}\.\d{2}$/.test(v)?BigInt(v.replace('.','')):null
export const cents=(v:bigint)=>{
 const sign=v<0n?'-':'',n=v<0n?-v:v
 return sign+(n/100n)+'.'+(n%100n).toString().padStart(2,'0')
}
export const decimal=(v:string|null)=>v!==null&&/^\d{1,12}(?:\.\d{1,6})?$/.test(v)?Q.from(v):null
export const addMoney=(vs:(string|null)[])=>vs.some(v=>v===null||money(v)===null)?null:cents(vs.reduce((n,v)=>n+money(v!)!,0n))
export const sameMoney=(a:string|null,b:string|null)=>a!==null&&b!==null&&money(a)!==null&&money(a)===money(b)
export const roundCents=(amount:Q)=>amount.add(new Q(1n,2n)).floor()
export const financialScope=(row:{scope:string|null;area:string|null})=>{
 if(!row.area)return 'unknown'
 switch(norm(row.scope??'')){
  case 'IMPACTO':return 'covered'
  case 'SEM COBERTURA (DNC)':case 'SEM COBERTURA':case 'DNC':return 'uncovered'
  default:return 'unknown'
 }
}
export const isPartContribution=(row:CiliaPdfRow)=>row.typeKind==='part'||row.typeKind!=='service'&&row.rawFlags.troca

export function validNetPrice(gross:string|null,net:string|null,discount:CiliaPdfRow['discount'],quantity:string,partner=false){
 const qty=decimal(quantity),grossCents=gross===null?null:money(gross),netCents=net===null?null:money(net)
 if(grossCents===null||netCents===null||grossCents<0n||netCents<0n||!qty||qty.n<=0n||
   (partner?!/^\d+$/.test(quantity):qty.cmp(Q.from('1'))!==0))return false
 const grossTotal=new Q(grossCents).mul(qty)
 if(discount.value===null)return discount.raw==='-'&&grossTotal.cmp(new Q(netCents))===0
 const percent=decimal(discount.value)
 return discount.unit==='percent'&&percent!==null&&percent.cmp(Q.from('100'))<=0&&
  netCents===roundCents(grossTotal.mul(Q.from('100').sub(percent)).div(Q.from('100')))
}

const isValidNet=(r:CiliaPdfRow)=>validNetPrice(r.grossPrice,r.netPrice,r.discount,r.quantity,r.supplyKind==='partner')
const unknownFixed=(r:CiliaPdfRow)=>r.typeKind==='unknown'&&!isPartContribution(r)&&!r.operations.length&&r.netPrice!==null

// Only assign the complete unknown set. A subset sum would let a coincidental
// match hide an unclassified charge. Workshop parts must close independently.
export function attributeFixed(
 rows:CiliaPdfRow[],totals:CiliaPdfSource['totals'],
){
 const workshopParts=rows.filter(r=>financialScope(r)==='covered'&&isPartContribution(r)&&r.supplyKind==='workshop')
 const workshopVerified=workshopParts.every(isValidNet)&&sameMoney(addMoney(workshopParts.map(r=>r.netPrice)),totals.workshopParts)
 const impact=rows.filter(r=>financialScope(r)==='covered')
 const unknown=impact.filter(r=>unknownFixed(r)&&(r.code===null||workshopVerified))
 const services=[...impact.filter(r=>r.typeKind==='service'),...unknown]
 const servicesTotal=addMoney(services.map(r=>r.netPrice))
 // DNC has one independent subtotal. Keep each type intact and allow
 // untyped fixed rows only when every row's monetary cells are validated.
 const uncovered=rows.filter(r=>financialScope(r)==='uncovered')
 const untypedDnc=uncovered.filter(r=>unknownFixed(r)&&r.supplyKind==='workshop'&&isValidNet(r))
 const dncServices=[...uncovered.filter(r=>r.typeKind==='service'),...untypedDnc]
 const dncFixed=totals.uncovered===null?null:addMoney(dncServices.map(r=>r.netPrice))
 const proven=services.every(r=>r.supplyKind==='workshop'&&isValidNet(r))&&
  (sameMoney(servicesTotal,totals.fixed)||dncServices.length>0&&dncServices.every(isValidNet)&&
   sameMoney(addMoney([servicesTotal,dncFixed]),totals.fixed))
 const verifiedFixed=new Set(proven?unknown.map(r=>r.id):[])
 if(totals.uncovered!==null)for(const r of untypedDnc)verifiedFixed.add(r.id)
 return verifiedFixed
}

type Item=CiliaPdfSource['items'][number]
export function laborContribution(items:Item[],matches:(amount:string|null)=>CiliaPdfTotalField|null){
 const operations=items.flatMap(row=>row.operations).filter(op=>op.hours!==null)
 const byOperation=addMoney(operations.map(o=>o.amount))
 const groups=new Map<string,Q[]>()
 if(byOperation!==null)for(const op of operations){
  const category=ciliaHourlyCategory(op.kind),rate=decimal(op.rate),hours=decimal(op.hours)
  if(!category||!rate||!hours)continue
  const key=JSON.stringify([category,rate.toString()])
  const group=groups.get(key)??[]
  group.push(hours.mul(rate))
  groups.set(key,group)
 }
 const byCategory=byOperation===null?null:cents([...groups.values()].reduce((total,g)=>total+roundCents(sum(g).mul(Q.from('100'))),0n))
 const operationEvidence=matches(byOperation),categoryEvidence=matches(byCategory)
 const policy=operationEvidence?'per-operation':categoryEvidence?'per-category':null
 return {amount:policy==='per-category'?byCategory:byOperation,policy,evidence:operationEvidence??categoryEvidence,byOperation,byCategory} as const
}

export function partnerDiscount(
 rows:CiliaPdfRow[],totals:CiliaPdfSource['totals'],deduction:string|null,
){
 if(!rows.some(r=>r.discount.raw==='-'&&!isValidNet(r)))return null
 const {partnerGross:gross,partnerNet:net,partnerDiscount:discount}=totals
 const grossCents=money(gross??''),discountCents=money(discount??'')
 if(!gross||!net||!discount||grossCents===null||discountCents===null||discountCents<=0n||
   !sameMoney(net,deduction)||grossCents-discountCents!==money(net))return null
 let grossSum=0n,netSum=0n
 for(const r of rows){
  const qty=/^\d+$/.test(r.quantity)?decimal(r.quantity):null
  const unit=r.grossPrice===null?null:money(r.grossPrice),line=r.netPrice===null?null:money(r.netPrice)
  if(!qty||qty.n<=0n||unit===null||line===null||line<0n||line>unit*qty.n||
   (r.discount.raw!=='-'&&!isValidNet(r)))return null
  grossSum+=unit*qty.n
  netSum+=line
 }
 return sameMoney(gross,cents(grossSum))&&sameMoney(net,cents(netSum))?
  {gross,net,discount,rowIds:rows.map(r=>r.id)}:null
}
