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
// Some older PDF fonts expose the fi ligature as a private-use glyph.
// Interpret it only in the observed supplier label, never in arbitrary
// item titles or OEM codes; retain the original raw cell in the evidence.
const supplyNorm=(s:string)=>norm(s)==='O\uE053CINA'?'OFICINA':norm(s)
const decimal=(s:string):string|null=>/^\d+(?:,\d+)?$/.test(s)?s.replace(',','.'):null
const money=(s:string):string|null=>/^R\$\s+(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/.test(s)?s.replace(/^R\$\s+/,'').replace(/\./g,'').replace(',','.'):null
type Operation={kind:'T'|'RI'|'R'|'P';hours:string|null;rate:null;amount:null}
type Evidence={page:number;line:number;scope:string|null;area:string|null;rawLines:string[];sectionType?:'part'|'service'}
type Token={value:string;pos:number}
type Header={quantity:number;code:number;type:number|null;title:number;supply:number;gross:number;discount:number;net:number;page?:number;line?:number}
export type CiliaPdfRow=Evidence&{
 id:string;name:string;quantity:string;code:string|null;sourceType:string|null;
 typeKind:'unknown'|'part'|'service';removalKind:null;supply:string;supplyKind:'partner'|'workshop'|'unknown';
 rawFlags:{troca:boolean};operations:Operation[];operationsRaw:string;
 grossPrice:string|null;netPrice:string|null;
 discount:{raw:string;value:string|null;unit:'percent'|'unspecified'};
 revisionMarker:string|null;issues:string[];continuation?:{headerPage:number;headerLine:number;anchors:number};
}
export type CiliaPdfUnresolved=Evidence&{issues:string[]}
const isPdfRow=(row:CiliaPdfRow|CiliaPdfUnresolved):row is CiliaPdfRow=>'id' in row
type PdfResult={profile:typeof CILIA_PDF_PROFILE;rows:CiliaPdfRow[];unresolved:CiliaPdfUnresolved[];issues:string[];tables:number;canWrite:false;requiresOperatorReview:true;financialIntegrity:'not-verified'}
function header(line:string):Header|null{
 const q=line.search(/QTD\./i),c=line.search(/C[ÓO]DIGO/i),t=line.search(/T[ÍI]TULO/i),f=line.search(/FORNECIMENTO/i)
 const kind=line.search(/\bTIPO\b/i),p=line.search(/PRE[ÇC]O/i),d=line.search(/DESCONTO/i),n=line.search(/PRE[ÇC]O L[ÍI]QUIDO/i)
 if(!/OPERA[ÇC][ÕO]ES/i.test(line)||!(q>0&&q<c&&c<t&&t<f&&f<p&&p<d&&d<n))return null
 return {quantity:q,code:c,type:kind>c&&kind<t?kind:null,title:t,supply:f,gross:p,discount:d,net:n}
}
function tokens(line:string):Token[]{
 return [...line.matchAll(/\S+(?: \S+)*/g)].map(m=>({value:m[0],pos:m.index!}))
}
const knownSupply=(s:string)=>['OFICINA','ASSOCIACAO','SEGURADORA'].includes(supplyNorm(s))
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
  const m=/^(R&I|T|R|P)(?:\s*(-)|\s+(\d+(?:,\d+)?))(?:\s+|$)/.exec(rest)
  if(!m)return fail('UNSUPPORTED_OPERATION_SYNTAX')
  const kind=(m[1]==='R&I'?'RI':m[1]) as Operation['kind']
  if(operations.some(o=>o.kind===kind))return fail('DUPLICATE_OPERATION')
  const hours=m[2]?null:decimal(m[3]!)
  operations.push({kind,hours,rate:null,amount:null})
  if(hours===null)issues.push('OPERATION_TIME_UNKNOWN')
  rest=rest.slice(m[0].length)
 }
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
    if(/^(NOVA|EDITADA)$/.test(norm(t.value)))markers.push(norm(t.value));else titleParts.push(t.value)
   }else if(i!==a.i)return fail('NON_TITLE_CONTINUATION')
   else if(first.key==='code')codeParts.push(t.value)
   else typeParts.push(t.value)
  }
 }
 // Legacy layouts may print the revision prefix and title in one cell.
 // Keep the literal title (including its qualifier) for review and prevent
 // a numerically reconciled revision from being certified as ordinary scope.
 const inlineRevision=/^(NOVA|EDITADA)\s+\S/.exec(norm(titleParts[0]??''))
 if(inlineRevision)markers.push(inlineRevision[1]!)
 if(!titleParts.length||codeParts.length>1||typeParts.length>1||markers.length>1)return fail('AMBIGUOUS_OR_MISSING_ITEM_FIELDS')
 if(markers.length)issues.push('REVISION_MARKER_REVIEW')
 if(/^0+(?:\.0+)?$/.test(decimal(a.t.value)!))issues.push('ZERO_QUANTITY_REVIEW')
 if(!codeParts.length||codeParts[0]==='-')issues.push('PART_CODE_NOT_DISCLOSED')
 const grossPrice=money(g.value),netPrice=money(n.value)
 if(grossPrice===null||netPrice===null)issues.push('PRICE_NOT_DISCLOSED')
 const explicitType=norm(typeParts[0]??'')
 const typeKind=explicitType==='PECA'||!explicitType&&e.sectionType==='part'?'part':
  !operations.length&&(/^SERVICOS?(?: DE VALOR FIXO)?$/.test(explicitType)||!explicitType&&e.sectionType==='service')?'service':'unknown'
 if(typeKind!=='unknown')issues.splice(issues.indexOf('ITEM_TYPE_REVIEW'),1)
 if(!operations.length&&typeKind!=='service')issues.push('MANUAL_OR_UNSPECIFIED_OPERATION_REVIEW')
 const discountValue=decimal(d.value.replace(/\s*%$/,''))
 const discountUnit=d.value.endsWith('%')?'percent' as const:'unspecified' as const
 if(discountValue!==null&&discountUnit==='unspecified')issues.push('DISCOUNT_UNIT_UNCONFIRMED')
 const supplyKind=supplyNorm(s.value)==='OFICINA'?'workshop' as const:['ASSOCIACAO','SEGURADORA'].includes(supplyNorm(s.value))?'partner' as const:'unknown' as const
 if(supplyKind==='unknown')issues.push('SUPPLY_REVIEW')
 return {...e,id:'pdf-'+e.page+'-'+e.line,name:titleParts.join(' '),quantity:decimal(a.t.value)!,
  code:codeParts[0]==='-'?null:codeParts[0]??null,sourceType:typeParts[0]??null,typeKind,removalKind:null,
  supply:s.value,supplyKind,rawFlags:{troca:operations.some(o=>o.kind==='T')},operations,operationsRaw,
  grossPrice,netPrice,discount:{raw:d.value,value:discountValue,unit:discountUnit},revisionMarker:markers[0]??null,issues:[...new Set(issues)]}
}

// A carried table can be laid out at a different horizontal scale on the
// next page. Only recover a single, initially unanchored row before any new
// header, with explicit operations, one quantity, one title cell, and an
// exact financial tail. No OEM code or type is inferred from rescaling.
function recoverContinuation(e:Evidence,h:Header):CiliaPdfRow|null{
 if(e.rawLines.length!==1||e.line>2||h.type!==null)return null
 const ts=tokens(e.rawLines[0]!)
 if(ts.length<7)return null
 const [s,g,d,n]=ts.slice(-4) as [Token,Token,Token,Token]
 if(!knownSupply(s.value)||!validPrice(g.value)||!validDiscount(d.value)||!validPrice(n.value))return null
 const prefix=ts.slice(0,-4),a=prefix.at(-2),title=prefix.at(-1)
 if(!a||!title||prefix.length<3||decimal(a.value)===null||! /\p{L}/u.test(title.value))return null
 const scale=(s.pos-a.pos)/(h.supply-h.quantity)
 if(scale<0.8||scale>1.25)return null
 const shift=a.pos-h.quantity*scale
 if(Math.abs(shift)>8||Math.abs(a.pos-h.quantity)<=4)return null
 const project=(p:number)=>Math.round(p*scale+shift)
 if(Math.abs(title.pos-project(h.title))>4)return null
 const row=parseBlock(e,{quantity:a.pos,code:project(h.code),type:null,title:project(h.title),supply:s.pos,gross:project(h.gross),discount:project(h.discount),net:project(h.net)})
 if(!isPdfRow(row)||row.code!==null||row.sourceType!==null||!row.operations.length)return null
 row.issues.push('CONTINUATION_LAYOUT_REVIEW')
 // Quantity and supplier estimate the transform; the independent title
 // and three monetary columns must agree with the preceding header.
 if(h.page!==undefined&&h.line!==undefined&&h.page===e.page-1&&
    [g,d,n].every((cell,i)=>Math.abs(cell.pos-project([h.gross,h.discount,h.net][i]!))<=3))
  row.continuation={headerPage:h.page,headerLine:h.line,anchors:6}
 return row
}

/** Only item-table candidates are read. Metadata, summary values and pages
 * without recognized headers are not certified. Any unresolved block remains
 * available for human review. Pass layout text, not flattened or OCR text. */
export function readCiliaPdfLayout(text:string):PdfResult{
 const result:PdfResult={profile:CILIA_PDF_PROFILE,rows:[],unresolved:[],issues:[],tables:0,canWrite:false,requiresOperatorReview:true,financialIntegrity:'not-verified'}
 if(text.length>MAX_TEXT||text.includes('\0')){result.issues.push('UNSUPPORTED_INPUT');return result}
 const pages=text.replace(/\r\n/g,'\n').split('\f')
 if(pages.reduce((count,page)=>count+page.split('\n').length,0)>MAX_LINES){result.issues.push('INPUT_LINE_LIMIT');return result}
 let h:Header|null=null,scope:string|null=null,area:string|null=null,sectionType:Evidence['sectionType']
 for(const [pi,page] of pages.entries()){
  if(!page.trim())continue
  if(h)result.issues.push('TABLE_CONTINUATION_REVIEW_PAGE_'+(pi+1))
  let block:string[]=[],start=0,carried=!!h
  const flush=()=>{
   if(!block.length||!h)return
   const evidence={page:pi+1,line:start,scope,area,rawLines:block,...(sectionType?{sectionType}:{})}
   const original=parseBlock(evidence,h)
   const row=carried&&!isPdfRow(original)&&original.issues.includes('MISSING_QUANTITY_ANCHOR')?recoverContinuation(evidence,h)??original:original
   if(isPdfRow(row))result.rows.push(row);else result.unresolved.push(row)
   block=[];carried=false
  }
  const lines=page.split('\n')
  for(const [i,line] of lines.entries()){
   const section=/^\s*ITENS DO TIPO\s+(.+?)\s+-\s+[ÁA]REA DE IMPACTO\s+(\d+)\s*$/i.exec(line)
   if(section){flush();if(h)result.issues.push('TABLE_END_UNCONFIRMED_PAGE_'+(pi+1));h=null;carried=false;scope=section[1]!.trim();area=section[2]!;sectionType=undefined;continue}
   const group=norm(line)
   if((group==='SERVICOS'||group==='PECAS')&&scope&&lines.slice(i+1,i+4).some(candidate=>header(candidate))){
    flush();h=null;carried=false;sectionType=group==='SERVICOS'?'service':'part';continue
   }
   const next=header(line)
   if(next){flush();h={...next,page:pi+1,line:i+1};carried=false;result.tables++;continue}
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
 return suggestCiliaServices({...row,scope:row.scope??''},catalog,steering,'pdf')
}
