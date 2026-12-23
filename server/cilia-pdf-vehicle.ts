// Observed first-page vehicle header. Read only the plate, never other
// identity fields or arbitrary plate-like strings in the PDF.
import type {CiliaPdfVehicle} from '../shared/cilia-preview.ts'
const norm=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().trim()
const cells=(s:string)=>[...s.matchAll(/\S+(?: \S+)*/g)].map(m=>({text:m[0],pos:m.index!}))
const isHeader=(line:string)=>cells(line).map(c=>norm(c.text)).join('|')==='PLACA|COR|CHASSI|QUILOMETRAGEM|COMBUSTIVEL'
export function readCiliaPdfVehicle(text:string):CiliaPdfVehicle{
 const unavailable:CiliaPdfVehicle={state:'unavailable',plate:null,page:null}
 const review:CiliaPdfVehicle={state:'review',plate:null,page:null}
 if(text.length>2_000_000||text.includes('\0'))return unavailable
 const pages=text.replace(/\r\n/g,'\n').split('\f'),lines=pages.map(p=>p.split('\n'))
 if(lines.reduce((n,p)=>n+p.length,0)>20_000)return unavailable
 const heads=lines.flatMap((page,pi)=>page.flatMap((line,i)=>isHeader(line)?[{pi,i}]:[]))
 if(!heads.length)return unavailable
 if(heads.length!==1||heads[0]!.pi!==0)return review
 const first=lines[0]!,i=heads[0]!.i
 const table=first.findIndex(l=>/^\s*ITENS DO TIPO\b/i.test(l)||/OPERA[ÇC][ÕO]ES.*QTD\./i.test(l)||norm(l)==='RESUMO GERAL')
 if(i>=100||table>=0&&i>=table)return review
 const header=cells(first[i]!)
 // In observed PDFs the values are directly below, or interrupted only by
 // whitespace and one-cell metadata to the right of the vehicle columns.
 const window=first.slice(i+1,Math.min(i+9,table<0?first.length:table))
 const alignedPlate=(ts:ReturnType<typeof cells>)=>ts.length===5&&ts.every((t,j)=>t.pos===header[j]!.pos)&&/^[A-Z]{3}(?:-| )?\d[A-Z0-9]\d{2}$/.test(ts[0]!.text)
 if(window.map(cells).filter(alignedPlate).length!==1)return review
 for(const [offset,line] of window.entries()){
  const ts=cells(line)
  if(!ts.length||ts.length===1&&ts[0]!.pos>header[4]!.pos+header[4]!.text.length)continue
  if(ts.length!==5||ts.some((t,j)=>t.pos!==header[j]!.pos))return review
  const raw=ts[0]!.text
  if(!/^[A-Z]{3}(?:-| )?\d[A-Z0-9]\d{2}$/.test(raw))return review
  return {state:'read',plate:raw.replace(/[- ]/g,''),page:1,line:i+offset+2,color:ts[1]!.text,chassis:ts[2]!.text}
 }
 return review
}
