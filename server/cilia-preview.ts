import {createHash} from 'node:crypto'
import {CILIA_UPLOAD_MAX_BYTES} from '../shared/cilia-preview.ts'
import type {CiliaFormat,CiliaSteering,CiliaPreview,CiliaPreviewRow} from '../shared/cilia-preview.ts'
import type {CatalogItem} from '../shared/commercial.ts'
import {catalogItemUsable} from '../shared/commercial.ts'
import {ServiceError} from './errors.ts'
import {readCiliaBudgetXml} from './cilia-xml.ts'
import {readCiliaPdfLayout,suggestCiliaPdfRow} from './cilia-pdf-text.ts'
import {suggestCiliaServices} from './cilia-service-rules.ts'
import {suggestCiliaGrouping} from './cilia-grouping-rules.ts'
import {readCiliaPdfHourlyRates} from './cilia-pdf-hourly.ts'
import {ciliaHourlyCategory} from '../shared/cilia-hourly.ts'
import {readCiliaPdfFinancial} from './cilia-pdf-financial.ts'
import {readCiliaPdfVehicle} from './cilia-pdf-vehicle.ts'
import {reconcileCiliaPdfLabor} from './cilia-pdf-labor.ts'
import {extractCiliaPdfLayout} from './cilia-pdf-extract.ts'
import {readCiliaPdfSource} from './cilia-pdf-source.ts'

const invalid=():never=>{throw new ServiceError(422,'CILIA_UPLOAD_INVALID','Selecione um XML ou PDF Cilia válido de até 512 KiB.')}
export type CiliaDocument={format:CiliaFormat;bytes:Uint8Array;steering:CiliaSteering}
export const ciliaEvidenceSha256=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
export function readCiliaPreviewUpload(raw:unknown):CiliaDocument{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid()
 const r=raw as Record<string,unknown>
 if(Object.keys(r).length!==3||!Object.hasOwn(r,'format')||!Object.hasOwn(r,'fileBase64')||!Object.hasOwn(r,'steering'))return invalid()
 const {format,fileBase64,steering}=r
 if((format!=='xml'&&format!=='pdf')||(steering!=='left'&&steering!=='right'&&steering!=='unknown')||typeof fileBase64!=='string'||!fileBase64.length||fileBase64.length>4*Math.ceil(CILIA_UPLOAD_MAX_BYTES/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64))return invalid()
 const bytes=Buffer.from(fileBase64,'base64')
 if(!bytes.length||bytes.length>CILIA_UPLOAD_MAX_BYTES||bytes.toString('base64')!==fileBase64)return invalid()
 return {format,bytes,steering}
}
const plate=(v:string|null)=>v?.toUpperCase().replace(/[\s-]/g,'')??''
function comparePlate(expected:string|null,actual:string|null):CiliaPreview['plateComparison']{
 const a=plate(expected),b=plate(actual),valid=(v:string)=>/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(v)
 return valid(a)&&valid(b)?a===b?'match':'mismatch':'unknown'
}
type Suggestions=ReturnType<typeof suggestCiliaServices>
function presentation(catalog:readonly CatalogItem[]){
 // Do not elevate an ambiguous or inactive entry to a candidate. Dimensions
 // are linked by native service ID, never by name or the Cilia time.
 const counts=new Map<string,number>()
 for(const item of catalog)counts.set(item.id,(counts.get(item.id)??0)+1)
 const usable=catalog.filter(c=>catalogItemUsable(c)&&!!c.id.trim()&&counts.get(c.id)===1)
 const byId=new Map(usable.map(c=>[c.id,c]))
 const safeCatalog=usable.filter(c=>c.kind==='peca'||c.kind==='servico')
 // Preserve duplicate native piece-code ambiguity even when an entry is inactive.
 const codeCounts=new Map<string,number>()
 for(const c of catalog)if(c.kind==='peca'&&c.code)codeCounts.set(c.code,(codeCounts.get(c.code)??0)+1)
 const ruleCatalog=safeCatalog.filter(c=>c.kind!=='peca'||codeCounts.get(c.code!)===1)
 const dimensions=new Map<string,{dimensionId:string;name:string}[]>()
 for(const c of usable)if(c.kind==='dimensao'&&c.serviceId&&byId.get(c.serviceId)?.kind==='servico'){
  const list=dimensions.get(c.serviceId)??[]
  list.push({dimensionId:c.id,name:c.name});dimensions.set(c.serviceId,list)
 }
 function decorate(suggestion:Suggestions):Pick<CiliaPreviewRow,'piece'|'operations'>{
  const piece={state:suggestion.piece.state,candidates:suggestion.piece.candidates.map(c=>({...c,name:byId.get(c.pieceId)!.name})),issues:suggestion.piece.issues}
  const operations=suggestion.operations.map(o=>({sourceId:o.sourceId,kind:o.kind,hours:o.hours,rate:o.rate,amount:o.amount,issues:o.issues,candidates:o.candidates.map(c=>({serviceId:c.serviceId,name:byId.get(c.serviceId)!.name,dimensions:dimensions.get(c.serviceId)??[]}))}))
  return {piece,operations}
 }
 return {ruleCatalog,decorate}
}
type Attendance=CiliaPreview['attendance']
export async function consultCiliaPreview(raw:unknown,catalog:readonly CatalogItem[],attendance:Attendance):Promise<CiliaPreview>{
 return previewCiliaDocument(readCiliaPreviewUpload(raw),catalog,attendance)
}
// The normalized source is independent of Atendimento, catalog and pricing.
export async function readCiliaDocument(document:CiliaDocument){
 const {format,steering}=document
 if((format!=='xml'&&format!=='pdf')||(steering!=='left'&&steering!=='right'&&steering!=='unknown')||!(document.bytes instanceof Uint8Array)||!document.bytes.length||document.bytes.length>CILIA_UPLOAD_MAX_BYTES)return invalid()
 const bytes=Buffer.from(document.bytes)
 const evidenceSha256=ciliaEvidenceSha256(bytes)
 if(format==='xml')return {format,steering,evidenceSha256,source:readCiliaBudgetXml(bytes)}
 const extracted=await extractCiliaPdfLayout(bytes)
 const source=readCiliaPdfLayout(extracted.layout)
 if(source.rows.length+source.unresolved.length>1000)throw new ServiceError(422,'CILIA_PDF_ITEM_LIMIT','O PDF excede o limite de 1.000 itens/blocos nesta prévia.')
 const pdfFinancial=readCiliaPdfFinancial(extracted.original),pdfHourlyRates=readCiliaPdfHourlyRates(extracted.layout),pdfVehicle=readCiliaPdfVehicle(extracted.layout)
 const sourceSummary=extracted.layout===extracted.original?pdfFinancial:readCiliaPdfFinancial(extracted.layout)
 const pdfSource=readCiliaPdfSource(extracted,source,pdfHourlyRates,sourceSummary,pdfVehicle)
 return {format,steering,evidenceSha256,source,pdfSource,pdfFinancial,pdfHourlyRates,pdfVehicle}
}
export type CiliaNormalizedDocument=Awaited<ReturnType<typeof readCiliaDocument>>

export async function previewCiliaDocument(document:CiliaDocument,catalog:readonly CatalogItem[],attendance:Attendance):Promise<CiliaPreview>{
 return translateCiliaDocument(await readCiliaDocument(document),catalog,attendance)
}

export function translateCiliaDocument(document:CiliaNormalizedDocument,catalog:readonly CatalogItem[],attendance:Attendance):CiliaPreview{
 const {format,steering,evidenceSha256,source:s}=document
 const {ruleCatalog,decorate}=presentation(catalog)
 const common={format,evidenceSha256,attendance,requiresOperatorReview:true as const,canWrite:false as const}
 if(format==='xml'){
  const {number,revision,plate,issuerName,status}=s.identity
  const rows=s.items.map(i=>({id:i.id,name:i.name,code:i.code,quantity:i.quantity,scope:i.scope,area:null,sourceType:i.type,typeKind:i.typeKind,removalKind:i.removalKind,replacement:i.typeKind==='part'&&i.rawFlags.troca,supply:i.supply,supplyKind:i.supplyKind,
   grossPrice:i.grossPrice,netPrice:i.netPrice,discount:{raw:i.discountPercent,value:i.discountPercent,unit:'percent' as const},
   revisionMarker:null,page:null,line:null,issues:s.issues.filter(issue=>issue.endsWith(':'+i.id)),...decorate(suggestCiliaServices(i,ruleCatalog,steering))}))
  return {...common,identity:{number,revision,plate,issuerName,status},plateComparison:comparePlate(attendance.plate,plate),
   financialIntegrity:s.financialIntegrity?'verified':'review',reportedTotals:{global:s.totals.valor_total_geral,workshopNet:s.totals.valor_total_liquido_geral,labor:s.totals.valor_liquido_mao_de_obra,workshopParts:s.totals.valor_pecas_pela_oficina,deductible:s.totals.valor_franquia,deduction:s.totals.valor_deducao},rows:suggestCiliaGrouping(rows,ruleCatalog,steering),unresolved:[],issues:s.issues}
 }
 const {pdfSource,pdfFinancial,pdfHourlyRates,pdfVehicle}=document
 const rows=s.rows.map(i=>({id:i.id,name:i.name,code:i.code,quantity:i.quantity,scope:i.scope,area:i.area,sourceType:i.sourceType,typeKind:i.typeKind,removalKind:i.removalKind,replacement:i.rawFlags.troca,supply:i.supply,supplyKind:i.supplyKind,
  grossPrice:i.grossPrice,netPrice:i.netPrice,discount:i.discount,revisionMarker:i.revisionMarker,page:i.page,line:i.line,issues:i.issues,...decorate(suggestCiliaPdfRow(i,ruleCatalog,steering))}))
 // Attach the explicitly stated document rate, not the unproven net
 // amount. Existing PDF comparison/discount guarantees remain unchanged.
 if(pdfHourlyRates.state==='read')for(const row of rows)for(const op of row.operations){
  const category=ciliaHourlyCategory(op.kind)
  if(category)op.rate=pdfHourlyRates.rates[category]
 }
 const result:CiliaPreview={...common,identity:null,plateComparison:comparePlate(attendance.plate,pdfSource.identity.plate?.value??null),financialIntegrity:'not-verified',pdfSource,pdfFinancial,pdfHourlyRates,pdfVehicle,reportedTotals:null,rows:suggestCiliaGrouping(rows,ruleCatalog,steering),unresolved:s.unresolved,issues:s.issues}
 return {...result,pdfLabor:reconcileCiliaPdfLabor(result)}
}
