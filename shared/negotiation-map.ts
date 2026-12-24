import {money} from './format.ts'
// All public money fields are decimal strings. Estimates use integer cents.
export interface PaymentChoice {deposit:string; installments:number}
export interface EconomicReference {
  version:string; digest:string; source:string; fees:number[]
  cost:string|null; healthy:string|null; minimum:string|null
  lines:{id:string;group:string;neutral:string|null;cost:string;basis:'manual'|'neutral';margins:number[]}[]
}
export function cents(value:string) {
  const [w,f='']=value.split('.')
  return (BigInt(w+f.padEnd(3,'0').slice(0,3))+5n)/10n
}
export function reais(value:bigint) {
  const digits=(value<0n?-value:value).toString().padStart(3,'0')
  return (value<0n?'-':'')+digits.slice(0,-2)+'.'+digits.slice(-2)
}
export function pct(value:bigint,base:bigint){
  const n=value<0n?-value:value
  return base>0n?reais((value<0n?-1n:1n)*((n*10000n+base/2n)/base)):null
}
export function condition(total:bigint, choice:PaymentChoice, ref?:EconomicReference) {
  const {deposit,installments}=choice
  const balance=total-cents(deposit),count=BigInt(installments||1)
  if(total<=0n||balance<count||(!installments&&cents(deposit)!==0n))return null
  const rate=ref?.fees[installments]??null
  const fee=rate===null?null:(balance*BigInt(rate)+5000n)/10000n
  const net=fee===null?null:total-fee
  const contribution=net===null||ref?.cost==null?null:net-cents(ref.cost)
  const health=net===null||contribution===null||!ref?.healthy||!ref.minimum?'Sem referência':
    contribution<0n?'Negativa':net>=cents(ref.healthy)?'Saudável':net>=cents(ref.minimum)?'Apertada':'Crítica'
  return {...choice,total:reais(total),unit:reais(balance/count),extraCentCount:Number(balance%count),
    feeBps:rate,fee:fee===null?null:reais(fee),health,contribution:contribution===null?null:reais(contribution),
    contributionPercent:contribution===null?null:pct(contribution,total)}
}
export type NegotiatedOffer={salesOwner?:string;payment:NonNullable<ReturnType<typeof condition>>;reference?:EconomicReference;original:string}
export function schedule(p:NegotiatedOffer['payment']){
  if(!p.installments)return 'PIX à vista'
  const extra=p.extraCentCount
  return (cents(p.deposit)?money(p.deposit)+' no PIX + ':'')+
    (extra?extra+' × '+money(reais(cents(p.unit)+1n))+' + ':'')+(p.installments-extra)+' × '+money(p.unit)
}

// Preserve the selected plan first. Integer thresholds include the fee's half-cent rounding.
export function healthyOptions(p:NegotiatedOffer['payment'],ref?:EconomicReference){
  if(!ref?.healthy||p.health==='Saudável'||p.health==='Sem referência'||p.feeBps===null)return []
  const total=cents(p.total),target=cents(ref.healthy),rate=BigInt(p.feeBps)
  const deposit=cents(p.deposit),room=total-target
  const options:NegotiatedOffer['payment'][]=[]
  function suggest(value:bigint,entry:bigint,installments:number){
    if(value>99999999999999n)return
    const result=condition(value,{deposit:reais(entry),installments},ref)
    if(result?.health==='Saudável')options.push(result)
  }
  if(rate>0n&&room>=0n){
    const maxBalance=(room*10000n+4999n)/rate
    if(maxBalance>=BigInt(p.installments))suggest(total,total-maxBalance,p.installments)
  }
  for(let n=p.installments-1;n>=0;n--){
    const count=options.length
    suggest(total,n?deposit:0n,n)
    if(options.length>count)break
  }
  const divisor=10000n-rate
  const revised=(target*10000n-deposit*rate-4999n+divisor-1n)/divisor
  if(revised>total)suggest(revised,deposit,p.installments)
  return options
}
