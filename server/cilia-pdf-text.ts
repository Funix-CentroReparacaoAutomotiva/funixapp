// Read-only profile for Cilia item tables extracted with pdftotext -layout.
// This is NOT a PDF binary decoder, an official Cilia specification, or a
// financial reconciliation. Blank, dash, and zero have different meanings.
// Keep source evidence private; never log it or use it as a public fixture.
import {suggestCiliaServices} from './cilia-service-rules.ts'

export const CILIA_PDF_PROFILE='cilia-pdf-layout-v1'
const MAX_TEXT=2_000_000
const MAX_LINES=20_000
const MAX_BLOCK=40
const norm=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().trim()
const decimal=(s:string):string|null=>/^\d+(?:,\d+)?$/.test(s)?s.replace(',','.'):null
const money=(s:string):string|null=>/^R\$\s+(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/.test(s)?s.replace(/^R\$\s+/,'').replace(/\./g,'').replace(',','.'):null
type Operation={kind:'T'|'RI'|'R'|'P';hours:string|null;rate:null;amount:null}
type Evidence={page:number;line:number;scope:string|null;area:string|null;rawLines:string[]}
type Token={value:string;pos:number}
type Header={quantity:number;code:number;type:number|null;title:number;supply:number}
export type CiliaPdfRow=Evidence&{
 id:string;name:string;quantity:string;code:string|null;sourceType:string|null;
 typeKind:'unknown';removalKind:null;supply:string;supplyKind:'partner'|'workshop'|'unknown';
 rawFlags:{troca:boolean};operations:Operation[];operationsRaw:string;
 grossPrice:string|null;netPrice:string|null;
 discount:{raw:string;value:string|null;unit:'percent'|'unspecified'};
 revisionMarker:string|null;issues:string[];
}
export type CiliaPdfUnresolved=Evidence&{issues:string[]}
type PdfResult={profile:typeof CILIA_PDF_PROFILE;rows:CiliaPdfRow[];unresolved:CiliaPdfUnresolved[];issues:string[];tables:number;canWrite:false;requiresOperatorReview:true;financialIntegrity:'not-verified'}
function header(line:string):Header|null{
 const q=line.search(/QTD\./i),c=line.search(/C[ÓO]DIGO/i),t=line.search(/T[ÍI]TULO/i),f=line.search(/FORNECIMENTO/i)
 const kind=line.search(/\bTIPO\b/i),p=line.search(/PRE[ÇC]O/i),d=line.search(/DESCONTO/i),n=line.search(/PRE[ÇC]O L[ÍI]QUIDO/i)
 if(!/OPERA[ÇC][ÕO]ES/i.test(line)||!(q>0&&q<c&&c<t&&t<f&&f<p&&p<d&&d<n))return null
 return {quantity:q,code:c,type:kind>c&&kind<t?kind:null,title:t,supply:f}
}
function tokens(line:string):Token[]{
 return [...line.matchAll(/\S+(?: \S+)*/g)].map(m=>({value:m[0],pos:m.index!}))
}
const knownSupply=(s:string)=>['OFICINA','ASSOCIACAO','SEGURADORA'].includes(norm(s))
const validPrice=(s:string)=>s==='-'||money(s)!==null
const validDiscount=(s:string)=>s==='-'||decimal(s.replace(/\s*%$/,''))!==null
function isFinancialTail(ts:Token[],h:Header):boolean{
 if(ts.length<4)return false
 const [s,g,d,n]=ts.slice(-4) as [Token,Token,Token,Token]
 return Math.abs(s.pos-h.supply)<=14&&knownSupply(s.value)&&validPrice(g.value)&&validDiscount(d.value)&&validPrice(n.value)
}
function parseBlock(e:Evidence,h:Header):CiliaPdfRow|CiliaPdfUnresolved{
 const fail=(...issues:string[])=>({...e,issues})
 if(e.rawLines.length>MAX_BLOCK)return fail('BLOCK_TOO_LARGE')
 const lines=e.rawLines.map(tokens)
 const anchors=lines.flatMap((ts,i)=>ts.flatMap((t,j)=>Math.abs(t.pos-h.quantity)<=4&&decimal(t.value)!==null?[{i,j,t}]:[]))
 if(anchors.length!==1)return fail(anchors.length?'MULTIPLE_QUANTITY_ANCHORS':'MISSING_QUANTITY_ANCHOR')
 const tails=lines.flatMap((ts,i)=>isFinancialTail(ts,h)?[i]:[])
 if(tails.length!==1)return fail(tails.length?'MULTIPLE_FINANCIAL_TAILS':'MISSING_OR_UNSUPPORTED_FINANCIAL_TAIL')
 const a=anchors[0]!,tailIndex=tails[0]!,tail=lines[tailIndex]!.slice(-4) as [Token,Token,Token,Token]
 const [s,g,d,n]=tail
 const operationsRaw=lines[a.i]!.slice(0,a.j).map(t=>t.value).join(' ')
 const operations:Operation[]=[]
 const issues=['PDF_SOURCE_REVIEW','ITEM_TYPE_REVIEW','FINANCIAL_INTEGRITY_UNVERIFIED']
 if(!e.scope||!e.area)issues.push('SCOPE_REVIEW')
 let rest=operationsRaw
 while(rest){
  const m=/^(R&I|T|R|P)\s+(-|\d+(?:,\d+)?)(?:\s+|$)/.exec(rest)
  if(!m)return fail('UNSUPPORTED_OPERATION_SYNTAX')
  const kind=(m[1]==='R&I'?'RI':m[1]) as Operation['kind']
  if(operations.some(o=>o.kind===kind))return fail('DUPLICATE_OPERATION')
  const hours=decimal(m[2]!)
  operations.push({kind,hours,rate:null,amount:null})
  if(hours===null)issues.push('OPERATION_TIME_UNKNOWN')
  rest=rest.slice(m[0].length)
 }
 if(!operations.length)issues.push('MANUAL_OR_UNSPECIFIED_OPERATION_REVIEW')
 const codeParts:string[]=[],typeParts:string[]=[],titleParts:string[]=[],markers:string[]=[]
 const drift=a.t.pos-h.quantity
 for(const [i,ts] of lines.entries()){
  const begin=i===a.i?a.j+1:0,end=i===tailIndex?ts.length-4:ts.length
  if(begin>end)return fail('OVERLAPPING_COLUMNS')
  for(const t of ts.slice(begin,end)){
   // Only an anchor line can establish a code or an explicit type. A
   // continuation must be located in the title column, not a different cell.
   const p=t.pos-(i===a.i?drift:0)
   const candidates=[{key:'code',pos:h.code},...(h.type===null?[]:[{key:'type',pos:h.type}]),{key:'title',pos:h.title}]
    .toSorted((a,b)=>Math.abs(a.pos-p)-Math.abs(b.pos-p))
   const first=candidates[0]!,second=candidates[1]!
   if(p>=h.supply-2||p<h.code-4||Math.abs(p-first.pos)===Math.abs(p-second.pos))return fail('AMBIGUOUS_CELL_POSITION')
   if(first.key==='title'){
    if(norm(t.value)==='NOVA')markers.push(t.value);else titleParts.push(t.value)
   }else if(i!==a.i)return fail('NON_TITLE_CONTINUATION')
   else if(first.key==='code')codeParts.push(t.value)
   else typeParts.push(t.value)
  }
 }
 if(!titleParts.length||codeParts.length>1||typeParts.length>1||markers.length>1)return fail('AMBIGUOUS_OR_MISSING_ITEM_FIELDS')
 if(markers.length)issues.push('REVISION_MARKER_REVIEW')
 if(/^0+(?:\.0+)?$/.test(decimal(a.t.value)!))issues.push('ZERO_QUANTITY_REVIEW')
 if(!codeParts.length||codeParts[0]==='-')issues.push('PART_CODE_NOT_DISCLOSED')
 const grossPrice=money(g.value),netPrice=money(n.value)
 if(grossPrice===null||netPrice===null)issues.push('PRICE_NOT_DISCLOSED')
 const discountValue=decimal(d.value.replace(/\s*%$/,''))
 const discountUnit=d.value.endsWith('%')?'percent' as const:'unspecified' as const
 if(discountValue!==null&&discountUnit==='unspecified')issues.push('DISCOUNT_UNIT_UNCONFIRMED')
 const supplyKind=norm(s.value)==='OFICINA'?'workshop' as const:norm(s.value)==='ASSOCIACAO'?'partner' as const:'unknown' as const
 if(supplyKind==='unknown')issues.push('SUPPLY_REVIEW')
 return {...e,id:'pdf-'+e.page+'-'+e.line,name:titleParts.join(' '),quantity:decimal(a.t.value)!,
  code:codeParts[0]==='-'?null:codeParts[0]??null,sourceType:typeParts[0]??null,typeKind:'unknown',removalKind:null,
  supply:s.value,supplyKind,rawFlags:{troca:operations.some(o=>o.kind==='T')},operations,operationsRaw,
  grossPrice,netPrice,discount:{raw:d.value,value:discountValue,unit:discountUnit},revisionMarker:markers[0]??null,issues:[...new Set(issues)]}
}

/** Only item-table candidates are read. Metadata, summary values and pages
 * without recognized headers are not certified. Any unresolved block remains
 * available for human review. Pass layout text, not flattened or OCR text. */
export function readCiliaPdfLayout(text:string):PdfResult{
 const result:PdfResult={profile:CILIA_PDF_PROFILE,rows:[],unresolved:[],issues:[],tables:0,canWrite:false,requiresOperatorReview:true,financialIntegrity:'not-verified'}
 if(text.length>MAX_TEXT||text.includes('\0')){result.issues.push('UNSUPPORTED_INPUT');return result}
 const pages=text.replace(/\r\n/g,'\n').split('\f')
 if(pages.reduce((count,page)=>count+page.split('\n').length,0)>MAX_LINES){result.issues.push('INPUT_LINE_LIMIT');return result}
 let h:Header|null=null,scope:string|null=null,area:string|null=null
 for(const [pi,page] of pages.entries()){
  if(!page.trim())continue
  if(h)result.issues.push('TABLE_CONTINUATION_REVIEW_PAGE_'+(pi+1))
  let block:string[]=[],start=0
  const flush=()=>{
   if(!block.length||!h)return
   const row=parseBlock({page:pi+1,line:start,scope,area,rawLines:block},h)
   if('id' in row)result.rows.push(row);else result.unresolved.push(row)
   block=[]
  }
  const lines=page.split('\n')
  for(const [i,line] of lines.entries()){
   const section=/^\s*ITENS DO TIPO\s+(.+?)\s+-\s+[ÁA]REA DE IMPACTO\s+(\d+)\s*$/i.exec(line)
   if(section){flush();if(h)result.issues.push('TABLE_END_UNCONFIRMED_PAGE_'+(pi+1));h=null;scope=section[1]!.trim();area=section[2]!;continue}
   const next=header(line)
   if(next){flush();h=next;result.tables++;continue}
   if(/^\s*Troca\s*\/\s*R&I\b/i.test(line)&&/\bPintura\b/i.test(line)&&/\bRepara[çc][ãa]o\b/i.test(line)){flush();h=null;continue}
   if(/OPERA[ÇC][ÕO]ES/i.test(line)&&/QTD\./i.test(line)){flush();h=null;result.issues.push('UNSUPPORTED_TABLE_HEADER_PAGE_'+(pi+1));continue}
   if(!h)continue
   if(!line.trim()){flush();continue}
   if(!block.length)start=i+1
   block.push(line)
  }
  flush()
 }
 if(h)result.issues.push('TABLE_END_UNCONFIRMED')
 if(!result.tables)result.issues.push('NO_RECOGNIZED_ITEM_TABLE')
 if(result.unresolved.length)result.issues.push('UNRESOLVED_SOURCE_BLOCKS')
 if(!result.rows.length)result.issues.push('NO_PARSED_ITEMS')
 return result
}

/** Share the XML path's existing candidate dictionaries, while never
 * guessing item category, removal specialty, hourly rates or amounts. */
export function suggestCiliaPdfRow(row:CiliaPdfRow,catalog:Parameters<typeof suggestCiliaServices>[1],steering:Parameters<typeof suggestCiliaServices>[2]='unknown'){
 return suggestCiliaServices({...row,scope:row.scope??''},catalog,steering)
}
