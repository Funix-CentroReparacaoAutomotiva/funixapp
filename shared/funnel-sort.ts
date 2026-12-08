import type { FunnelCard } from './sales.ts'
import type { Atendimento } from './contracts.ts'

export const funnelSorts = {
  age: {label:'Idade do Atendimento', directions:['Mais antigos','Mais novos']},
  contact: {label:'Tempo sem contato', directions:['Mais tempo','Menos tempo']},
  followup: {label:'Próximo retorno', directions:['Mais próximo','Mais distante']},
  value: {label:'Valor comercial', directions:['Maior valor','Menor valor']},
  name: {label:'Nome', directions:['A–Z','Z–A']},
  vehicle: {label:'Veículo', directions:['A–Z','Z–A']},
  plate: {label:'Placa', directions:['Crescente','Decrescente']},
  number: {label:'Número do Atendimento', directions:['Crescente','Decrescente']},
  activity: {label:'Última atividade', directions:['Mais recente','Mais antiga']},
} as const
export type FunnelSort = keyof typeof funnelSorts
const collator=new Intl.Collator('pt-BR',{sensitivity:'base'})
const text=(s:string|undefined)=>s?.trim()||null
const date=(s:string|null|undefined)=>s&&Number.isFinite(Date.parse(s))?Date.parse(s):null
const number=(s:string|undefined)=>{
  const digits=s?.match(/^(?:AT)?(\d+)$/i)?.[1]
  return digits?BigInt(digits):null
}
// Compare the official decimal strings exactly, including values above double precision.
function decimal(s:string) {
  const [whole,fraction='']=s.split('.')
  return BigInt(whole+fraction.padEnd(6,'0'))
}
export const funnelName=(card:FunnelCard)=>text(card.identity?.name ?? (card.record.name||card.record.references?.person[0]?.text))
export const funnelVehicle=(record:Atendimento)=>text([record.brand,record.model].filter(Boolean).join(' ')||record.vehicle)

type SortValue=string|number|bigint|null
function compare(a:SortValue,b:SortValue,direction=1):number {
  if(a===null||b===null)return a===b?0:a===null?1:-1
  return direction*(typeof a==='string'&&typeof b==='string'?collator.compare(a,b):a<b?-1:a>b?1:0)
}

export function sortFunnelCards(cards:FunnelCard[],key:FunnelSort|null,reverse:boolean) {
  if(!key)return cards
  const fields:Record<FunnelSort,(card:FunnelCard)=>SortValue[]> = {
    age: c=>[date(c.record.createdAt)],
    contact: c=>[date(c.record.lastContactAt)],
    followup: c=>[date(c.nextContactAt)],
    value: c=>c.record.commercialValue?[decimal(c.record.commercialValue.max),decimal(c.record.commercialValue.min)]:[null,null],
    name: c=>[funnelName(c)],
    vehicle: c=>[funnelVehicle(c.record)],
    plate: c=>[text(c.record.plate)],
    number: c=>[number(c.record.displayNumber)],
    activity: c=>[date(c.lastActivityAt)],
  }
  const direction=(reverse?-1:1)*(key==='value'||key==='activity'?-1:1)
  return cards.map(card=>({card,values:fields[key](card)})).sort((a,b)=>{
    for (let i=0;i<a.values.length;i++) {
      const result=compare(a.values[i]!,b.values[i]!,direction)
      if(result)return result
    }
    return compare(number(a.card.record.displayNumber),number(b.card.record.displayNumber))
      || (a.card.record.id<b.card.record.id?-1:a.card.record.id>b.card.record.id?1:0)
  }).map(({card})=>card)
}
