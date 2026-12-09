// Exact observed PDF rate header. The three explicit R$/h columns are evidence;
// no inference from totals, party/contract name, or the service specialty.
import type {CiliaPdfHourlyRates} from '../shared/cilia-hourly.ts'
const norm=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().trim()
const cells=(s:string)=>[...s.matchAll(/\S+(?: \S+)*/g)].map(m=>({text:m[0],pos:m.index!}))
const rateToken=/^R\$\s*((?:\d{1,3}(?:\.\d{3})+|\d{1,12}),\d{2})\/h$/i
const isHeader=(v:ReturnType<typeof cells>)=>v.length>=3&&norm(v.at(-3)!.text)==='MAO DE OBRA'&&norm(v.at(-2)!.text)==='REPARACAO'&&/^PINTURA \((?:COMUM|METALICA|SOLIDA|PEROLIZADA|TRICOAT|TRICOT)\)$/.test(norm(v.at(-1)!.text))
export function readCiliaPdfHourlyRates(text:string):CiliaPdfHourlyRates{
 const result:CiliaPdfHourlyRates={state:'unavailable',page:null,paintType:null,rates:{assembly:null,repair:null,paint:null},issues:[]}
 if(text.length>2_000_000||text.includes('\0'))return {...result,issues:['PDF_HOURLY_UNAVAILABLE']}
 const pages=text.replace(/\r\n/g,'\n').split('\f'),lines=pages.flatMap((p,page)=>p.split('\n').map(line=>({line,page})))
 if(lines.length>20_000)return {...result,issues:['PDF_HOURLY_UNAVAILABLE']}
 const heads=lines.flatMap((x,i)=>isHeader(cells(x.line))?[i]:[])
 const hits=lines.flatMap((x,i)=>/R\$\s*\d[\d.,]*\s*\/h\b/i.test(x.line)?[i]:[])
 if(!heads.length&&!hits.length)return {...result,issues:['PDF_HOURLY_UNAVAILABLE']}
 result.state='review'
 if(heads.length!==1||hits.length!==1||heads[0]!+1!==hits[0]||lines[heads[0]!]!.page!==0||lines[hits[0]!]!.page!==0){result.issues.push('PDF_HOURLY_HEADER_REVIEW');return result}
 const header=cells(lines[heads[0]!]!.line).slice(-3),line=lines[hits[0]!]!.line,rateCells=cells(line).slice(-3)
 result.page=1
 if(rateCells.length!==3||[...line.matchAll(/R\$/g)].length!==3||rateCells.some((r,i)=>r.pos!==header[i]!.pos||!rateToken.test(r.text))){result.issues.push('PDF_HOURLY_RATE_REVIEW');return result}
 const values=rateCells.map(r=>rateToken.exec(r.text)![1]!.replace(/\./g,'').replace(',','.'))
 if(values.some(v=>v.replace(/\D/g,'').length>14)){result.issues.push('PDF_HOURLY_RATE_REVIEW');return result}
 result.rates={assembly:values[0]!,repair:values[1]!,paint:values[2]!}
 result.paintType=header[2]!.text.slice(header[2]!.text.indexOf('(')+1,-1)
 result.state='read';return result
}
