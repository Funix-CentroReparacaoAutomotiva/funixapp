import {ciliaOriginNote} from '../shared/cilia-validation.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {CiliaPreview} from '../shared/cilia-preview.ts'
import {ciliaPendingExclusions} from '../shared/cilia-import.ts'
import type {CiliaApplyResult,CiliaExclusion,CiliaImportAudit,CiliaImportReceipt} from '../shared/cilia-import.ts'
import {Q} from './exact.ts'
import type {Negotiation,PricedLine} from '../shared/pricing.ts'
import {readCiliaComparisonRequest,compareCiliaScope} from './cilia-comparison.ts'
import {readCiliaPreviewUpload} from './cilia-preview.ts'
import {CommercialRepository} from './commercial.ts'
import {ComponentRepository} from './components.ts'
import {AtendimentoRepository} from './atendimentos.ts'
import {PricingConfigurationRepository} from './pricing-config.ts'
import {calculate} from './pricing-engine.ts'
import {ScenarioRepository,touchComposition,transaction} from './scenarios.ts'
import {ServiceError} from './errors.ts'
import {ciliaCommercialEvidence,ciliaCommercialPartners} from './cilia-commercial-history.ts'
import {ciliaCalibratableService,ciliaTechnicalEvidence} from './cilia-technical-history.ts'

const invalid=(message='Confirme o escopo e justifique cada pendência excluída.'):never=>{throw new ServiceError(422,'CILIA_APPLY_INVALID',message)}
const conflict=(message='Este documento ou revisão já foi importado. Abra o cenário original; nenhuma alteração foi feita.'):never=>{throw new ServiceError(409,'CILIA_APPLY_CONFLICT',message)}
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const strict=(raw:unknown,keys:string[])=>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid()
 return raw as Record<string,unknown>
}
export function createCiliaImportSchema(db:DatabaseSync){
 db.exec(`CREATE TABLE cilia_import_receipts (
 id TEXT PRIMARY KEY, atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
 scenario_id TEXT NOT NULL UNIQUE, scenario_name TEXT NOT NULL,
 format TEXT NOT NULL CHECK(format IN ('xml','pdf')), evidence_sha TEXT NOT NULL UNIQUE CHECK(length(evidence_sha)=64),
 identity_sha TEXT UNIQUE CHECK(identity_sha IS NULL OR length(identity_sha)=64), request_sha TEXT NOT NULL CHECK(length(request_sha)=64),
 scope TEXT NOT NULL CHECK(scope IN ('complete','reviewed-partial')), created_at TEXT NOT NULL,
 original_total TEXT NOT NULL, service_count INTEGER NOT NULL, component_count INTEGER NOT NULL, excluded_count INTEGER NOT NULL,
 audit_json TEXT NOT NULL CHECK(json_valid(audit_json))
 );
 CREATE INDEX cilia_import_attendance ON cilia_import_receipts(atendimento_id,created_at);
 CREATE TRIGGER cilia_import_immutable_update BEFORE UPDATE ON cilia_import_receipts BEGIN SELECT RAISE(ABORT,'Cilia import receipts are immutable'); END;
 CREATE TRIGGER cilia_import_immutable_delete BEFORE DELETE ON cilia_import_receipts BEGIN SELECT RAISE(ABORT,'Cilia import receipts are immutable'); END;`)
}
export function hasCiliaImportSchema(db:DatabaseSync):boolean{
 const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name IN ('cilia_import_receipts','cilia_import_attendance','cilia_import_immutable_update','cilia_import_immutable_delete')").all()
 return [['table','cilia_import_receipts'],['index','cilia_import_attendance'],['trigger','cilia_import_immutable_update'],['trigger','cilia_import_immutable_delete']].every(([type,name])=>objects.some(o=>o.type===type&&o.name===name))
}
export function readCiliaApplyRequest(raw:unknown){
 const keys=['format','fileBase64','steering','review','confirmed','externalServicesReviewed','exclusions']
 const optional=['independentGroupAnchors','commercialPartnerId','negotiateLabor'].filter(k=>raw&&typeof raw==='object'&&Object.hasOwn(raw,k))
 const r=strict(raw,[...keys,...optional])
 if(r.confirmed!==true||typeof r.externalServicesReviewed!=='boolean'||!Array.isArray(r.exclusions)||r.exclusions.length>2500)return invalid()
 const request=readCiliaComparisonRequest({format:r.format,fileBase64:r.fileBase64,steering:r.steering,review:r.review})
 const exclusions:CiliaExclusion[]=r.exclusions.map(v=>{
  const o=strict(v,['kind','id','reason'])
  if(o.kind!=='operation'&&o.kind!=='component'&&o.kind!=='unclassified'||typeof o.id!=='string'||! /^[A-Za-z0-9_.:-]{1,180}$/.test(o.id)||typeof o.reason!=='string'||!o.reason.trim()||o.reason.length>300||/[\x00-\x1f\x7f]/.test(o.reason))return invalid()
  return {kind:o.kind,id:o.id,reason:o.reason.trim()}
 })
 const key=(e:CiliaExclusion)=>e.kind+':'+e.id
 if(new Set(exclusions.map(key)).size!==exclusions.length)return invalid('Pendência excluída mais de uma vez.')
 exclusions.sort((a,b)=>key(a).localeCompare(key(b)))
 const independent=Object.hasOwn(r,'independentGroupAnchors')?r.independentGroupAnchors:[]
 const eligibleAnchors=new Set(request.review.groups.filter(g=>ciliaCalibratableService(g.serviceId)).map(g=>g.operationIds[0]!))
 if(!Array.isArray(independent)||independent.length>500||independent.some(id=>typeof id!=='string'||!eligibleAnchors.has(id))||new Set(independent).size!==independent.length)return invalid('Selecione somente grupos revisados dos três serviços para a avaliação independente.')
 const independentGroupAnchors=(independent as string[]).slice().sort()
 const commercialPartnerId=r.commercialPartnerId===undefined?null:r.commercialPartnerId
 if(commercialPartnerId!==null&&(typeof commercialPartnerId!=='string'||! /^[A-Za-z0-9_.:-]{1,180}$/.test(commercialPartnerId)))return invalid('Selecione um parceiro cadastrado neste Atendimento.')
 if(r.negotiateLabor!==undefined&&typeof r.negotiateLabor!=='boolean')return invalid('Confirme o ajuste de mão de obra.')
 return {...request,externalServicesReviewed:r.externalServicesReviewed,exclusions,independentGroupAnchors,commercialPartnerId,negotiateLabor:r.negotiateLabor===true}
}
type ApplyRequest=ReturnType<typeof readCiliaApplyRequest>
type ReceiptRow={id:string;atendimento_id:string;scenario_id:string;scenario_name:string;format:'xml'|'pdf';evidence_sha:string;request_sha:string;scope:'complete'|'reviewed-partial';created_at:string;original_total:string;service_count:number;component_count:number;excluded_count:number;audit_json:string}
const xmlIdentity=(preview:CiliaPreview)=>preview.format==='xml'&&preview.identity&&[preview.identity.issuerName,preview.identity.number,preview.identity.revision].every(s=>typeof s==='string'&&s.trim())?digest(['cilia-xml-revision-v1',...([preview.identity.issuerName,preview.identity.number,preview.identity.revision].map(x=>x.normalize('NFC').trim().toUpperCase()))]):null
const financialLine=(l:PricedLine)=>JSON.stringify([l.kind,l.quantity,l.unit,l.finalUnit,l.total,l.path,l.billing??null,l.execution??null,l.discountable??null,l.factors,l.stages,l.energy])
export class CiliaImportRepository{
 private readonly db:DatabaseSync
 private readonly now:()=>number
 constructor(db:DatabaseSync,now:()=>number=Date.now){this.db=db;this.now=now}
 private receipt(r:ReceiptRow):CiliaImportReceipt{
  const audit=JSON.parse(r.audit_json) as CiliaImportAudit
  const issued=this.db.prepare("SELECT b.id,b.label,b.created_at,json_extract(b.snapshot,'$.calculation.total') total,c.cancelled_at FROM budget_versions b LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id WHERE b.atendimento_id=? AND json_extract(b.snapshot,'$.scenarioId')=? ORDER BY b.sequence DESC LIMIT 1").get(r.atendimento_id,r.scenario_id)
  const latestIssued=issued&&typeof issued.total==='string'?{id:String(issued.id),label:String(issued.label),createdAt:String(issued.created_at),total:issued.total,cancelled:issued.cancelled_at!=null}:undefined
  return {id:r.id,scenarioId:r.scenario_id,scenarioName:r.scenario_name,available:!!this.db.prepare('SELECT 1 FROM scenarios WHERE id=? AND atendimento_id=?').get(r.scenario_id,r.atendimento_id),format:r.format,evidenceSha256:r.evidence_sha,scope:r.scope,createdAt:r.created_at,originalTotal:r.original_total,serviceCount:r.service_count,componentCount:r.component_count,excludedCount:r.excluded_count,...(audit.commercialEvidence?{commercialEvidence:audit.commercialEvidence}:{}),...(latestIssued?{latestIssued}:{}),...(audit.negotiation?{negotiation:audit.negotiation}:{})}}
 list(at:string){new AtendimentoRepository(this.db).get(at);return (this.db.prepare('SELECT * FROM cilia_import_receipts WHERE atendimento_id=? ORDER BY created_at DESC,rowid DESC').all(at) as unknown as ReceiptRow[]).map(r=>this.receipt(r))}
 replayCentral(at:string,evidence:string,intent:string):CiliaApplyResult|undefined{
  const row=this.db.prepare('SELECT * FROM cilia_import_receipts WHERE evidence_sha=?').get(evidence) as unknown as ReceiptRow|undefined
  if(!row)return undefined
  if(row.atendimento_id!==at||(JSON.parse(row.audit_json) as CiliaImportAudit).centralIntent!==intent)return conflict()
  const receipt=this.receipt(row)
  if(!receipt.available)return conflict('O cenário original foi removido; não será recriado automaticamente.')
  return {receipt,created:false}
 }
 findByEvidence(at:string,evidence:string):CiliaImportReceipt|undefined{
  const row=this.db.prepare('SELECT * FROM cilia_import_receipts WHERE atendimento_id=? AND evidence_sha=?').get(at,evidence) as unknown as ReceiptRow|undefined
  return row?this.receipt(row):undefined
 }
 apply(preview:CiliaPreview,request:ApplyRequest,centralIntent?:string):CiliaApplyResult{
  const at=preview.attendance.id,{format,bytes,steering}=readCiliaPreviewUpload(request.upload)
  const evidence=createHash('sha256').update(bytes).digest('hex')
  if(format!==preview.format||evidence!==preview.evidenceSha256||evidence!==request.review.evidenceSha256)return invalid('Arquivo não corresponde à revisão.')
  const requestSha=digest(['cilia-import-v1',at,format,evidence,steering,request.review,request.exclusions,request.externalServicesReviewed,...(request.independentGroupAnchors.length?[['independent-v1',request.independentGroupAnchors]]:[]),...(request.commercialPartnerId?[['commercial-partner-v1',request.commercialPartnerId]]:[]),...(request.negotiateLabor?[['negotiate-labor-v1',true]]:[])]),identity=xmlIdentity(preview)
  return transaction(this.db,()=>{
   const old=this.db.prepare('SELECT * FROM cilia_import_receipts WHERE evidence_sha=? OR (identity_sha IS NOT NULL AND identity_sha=?)').get(evidence,identity) as unknown as ReceiptRow|undefined
   if(old){if(old.atendimento_id!==at||old.evidence_sha!==evidence||old.request_sha!==requestSha)return conflict();const receipt=this.receipt(old);if(!receipt.available)return conflict('O cenário já importado foi removido; não será recriado automaticamente.');return {receipt,created:false}}
   const commercial=new CommercialRepository(this.db,true),components=new ComponentRepository(this.db,true),scenarios=new ScenarioRepository(this.db,true),pricing=new PricingConfigurationRepository(this.db)
   const current=new AtendimentoRepository(this.db).get(at,true)
   if(current.closedAt) return invalid('Atendimento encerrado. Reabra o registro antes de criar um cenário.')
   if(current.revision!==preview.attendance.revision||current.plate!==preview.attendance.plate)return conflict('Atendimento alterado durante a importação. Atualize a prévia.')
   const partner=ciliaCommercialPartners(current.references).find(p=>p.id===request.commercialPartnerId)??null
   if(request.commercialPartnerId&&!partner)return invalid('Parceiro não está cadastrado como seguradora ou associação neste Atendimento.')
   const catalog=commercial.catalogs().items,configuration=pricing.get(),state=pricing.settings(at)
   const comparison=compareCiliaScope(preview,request.review,catalog,configuration,state)
   if(comparison.pending.unresolvedBlocks)return invalid('Há blocos não interpretados. Corrija a leitura antes de criar o cenário.')
   if(comparison.calculation.errors.length||comparison.calculation.total===null||!comparison.calculation.lines.some(l=>l.included))return invalid('Composição nativa incompleta ou sem preço configurado. Revise a simulação.')
   const pending=ciliaPendingExclusions(comparison.pending),keys=new Set(request.exclusions.map(e=>e.kind+':'+e.id))
   if(keys.size!==pending.length||pending.some(p=>!keys.has(p.kind+':'+p.id)))return invalid('Justifique exatamente todas as pendências não incluídas; revise a simulação.')
   if(comparison.calculation.lines.some(l=>l.included&&l.execution==='external_confirmation')&&!request.externalServicesReviewed)return invalid('Confirme separadamente a inclusão comercial dos serviços de terceiros.')
   let deal:Negotiation={mode:'none'}
   let negotiated:CiliaImportAudit['negotiation']
   let expected=comparison.calculation
   if(request.negotiateLabor){
    // Match only the verified labor scope; supplier parts and component costs stay independent.
    const target=preview.format==='pdf'&&preview.pdfFinancial?.state==='summary-verified'&&preview.pdfLabor?.state==='verified'?preview.pdfFinancial.values.labor:
      preview.format==='xml'&&preview.financialIntegrity==='verified'?preview.reportedTotals?.labor??null:null
    const original=expected.originalServiceSubtotal
    if(preview.plateComparison!=='match'||target===null||original===null||!/^\d{1,12}(?:\.\d{1,6})?$/.test(target)||!/^\d{1,12}(?:\.\d{1,6})?$/.test(original)||
       Q.from(original).n<=0n||comparison.pending.operationIds.length||comparison.pending.unclassifiedRowIds.length||comparison.pending.unresolvedBlocks)
      return invalid('Ajuste automático exige placa conferida, mão de obra conciliada e todas as operações atribuídas.')
    const delta=Q.from(target).sub(Q.from(original))
    deal=delta.n<0n?{mode:'discount',value:delta.abs().toString(),acknowledgeResidual:false}:delta.n>0n?{mode:'adjust',value:target,acknowledgeResidual:false}:{mode:'none'}
    expected=compareCiliaScope(preview,request.review,catalog,configuration,state,deal).calculation
    if(expected.errors.length||expected.serviceNet==null||Q.from(expected.serviceNet).cmp(Q.from(target))!==0)
      return invalid('O motor não atingiu exatamente a mão de obra solicitada. Revise desconto, dimensões ou resíduo.')
    negotiated={target,original,final:expected.serviceNet,adjustment:expected.adjustment??'0',draft:{mode:deal.mode,value:deal.mode==='none'?'':deal.value}}
   }
   const assignments=new Map(request.review.assignments.map(a=>[a.rowId,a.pieceId])),ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,r.id] as const))),rows=new Map(preview.rows.map(r=>[r.id,r]))
   const groups=request.review.groups.map((g,i)=>({g,pieceId:assignments.get(ops.get(g.operationIds[0]!)!)!,simId:comparison.groups[i]!.lineId}))
   const parts=request.review.components.map((c,i)=>({c,pieceId:assignments.get(c.rowId)!,row:rows.get(c.rowId)!,simId:comparison.components[i]!.lineId}))
   const pieces=new Set([...groups.map(g=>g.pieceId),...parts.map(c=>c.pieceId)])
   const currentPieces=new Map(commercial.list(at).map(p=>[p.pieceId,p]))
   for(const pieceId of pieces){const prev=currentPieces.get(pieceId);if(prev?.pieceReviewPending)return invalid('Peça nativa com identidade pendente. Resolva-a antes de importar.');if((prev?.services.length??0)+groups.filter(g=>g.pieceId===pieceId).length>50)return invalid('Limite de 50 serviços por peça excedido. Revise a composição.');commercial.usable(pieceId,'peca')}
   if(parts.some(p=>!p.row.name.trim()||p.row.name.length>250))return invalid('Descrição de componente excede o limite nativo. Revise a origem.')
   const scope=pending.length?'reviewed-partial' as const:'complete' as const
   const scenario=scenarios.create(at,{name:'Cilia '+format.toUpperCase()+(scope==='reviewed-partial'?' · parcial':'')})
   const native=new Map<string,string>(),simToNative=new Map<string,string>(),now=new Date(this.now()).toISOString()
   for(const pieceId of pieces){
    const existing=currentPieces.get(pieceId),id=existing?.id??randomUUID();native.set(pieceId,id)
    if(!existing)this.db.prepare('INSERT INTO diagnosis_items(id,atendimento_id,piece_id,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,at,pieceId,now,now)
    else this.db.prepare('UPDATE diagnosis_items SET revision=revision+1,updated_at=? WHERE id=?').run(now,id)
    this.db.prepare('UPDATE scenario_piece_flags SET enabled=1 WHERE scenario_id=? AND piece_id=?').run(scenario.id,id)
   }
   const sourceOps=new Map<string,string[]>()
   for(const {g} of groups)for(const operationId of g.operationIds){
    const rowId=ops.get(operationId)!,ids=sourceOps.get(rowId)??[]
    ids.push(operationId)
    sourceOps.set(rowId,ids)
   }
   const originNotes=format==='pdf'?[...new Set([...sourceOps.keys(),...parts.map(p=>p.row.id)])]
    .map(rowId=>ciliaOriginNote(evidence,rows.get(rowId)!,sourceOps.get(rowId)??[])):undefined
   const noteByRow=new Map(originNotes?.map(note=>[note.rowId,note]))
   const originText=(rowIds:string[])=>{
    if(!originNotes)return ''
    const descriptions=[...new Set(rowIds)].map(id=>{
     const note=noteByRow.get(id)!
     return [note.description,note.code,note.page===null?null:`página ${note.page}, linha ${note.line}`].filter(Boolean).join(' · ')
    }).join('\n')
    return (`Origem Cilia · SHA-256 ${evidence}\n${descriptions}`).slice(0,8000)
   }
   const serviceLinks:CiliaImportAudit['serviceLinks']=[],componentLinks:CiliaImportAudit['componentLinks']=[]
   for(const {g,pieceId,simId} of groups){
    const id=randomUUID(),parent=native.get(pieceId)!
    this.db.prepare('INSERT INTO diagnosis_services(id,diagnosis_item_id,service_id,dimension_id,quantity,enabled,notes) VALUES(?,?,?,?,?,1,?)').run(id,parent,g.serviceId,g.dimensionId,g.quantity,originText(g.operationIds.map(id=>ops.get(id)!)))
    this.db.prepare('UPDATE scenario_service_flags SET enabled=1 WHERE scenario_id=? AND service_id=?').run(scenario.id,id)
    serviceLinks.push({operationIds:g.operationIds,nativeServiceLineId:id});simToNative.set(simId,id)
   }
   for(const {c,pieceId,row,simId} of parts){
    const id=randomUUID(),parent=native.get(pieceId)!
    this.db.prepare('INSERT INTO component_items(id,atendimento_id,piece_id,name,quantity,manual_price,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,at,parent,row.name.trim(),c.quantity,c.manualCost,originText([row.id]),now,now)
    this.db.prepare('UPDATE scenario_component_flags SET enabled=1 WHERE scenario_id=? AND component_id=?').run(scenario.id,id)
    componentLinks.push({rowId:c.rowId,nativeComponentId:id});simToNative.set(simId,id)
   }
   touchComposition(this.db,at)
   let savedScenario=scenarios.list(at).find(s=>s.id===scenario.id)!
   if(negotiated)savedScenario=scenarios.update(at,scenario.id,{revision:savedScenario.revision,negotiationDraft:negotiated.draft})
   const saved=calculate(commercial.list(at,scenario.id),components.list(at),catalog,savedScenario,configuration.config,state.settings,deal)
   const actualLines=new Map(saved.lines.filter(l=>l.included).map(l=>[l.id,l]))
   if(saved.errors.length||actualLines.size!==simToNative.size||(['total','serviceSubtotal','componentSubtotal','energy','days','discount','originalServiceSubtotal','serviceNet','adjustment'] as const).some(k=>saved[k]!==expected[k])||expected.lines.filter(l=>l.included).some(l=>{const other=actualLines.get(simToNative.get(l.id)!);return !other||financialLine(l)!==financialLine(other)}))return conflict('Composição persistida diverge da simulação. Importação revertida integralmente.')
   const usedRows=new Set([...groups.flatMap(({g})=>g.operationIds.map(id=>ops.get(id)!)),...parts.map(({c})=>c.rowId)])
   const audit:CiliaImportAudit={review:request.review,exclusions:request.exclusions,externalServicesReviewed:request.externalServicesReviewed,pieceLinks:request.review.assignments.flatMap(a=>usedRows.has(a.rowId)?[{rowId:a.rowId,nativePieceId:native.get(a.pieceId)!}]:[]),serviceLinks,componentLinks,thirdPartyRows:comparison.thirdParty.map(r=>r.rowId),originNotes,technicalEvidence:ciliaTechnicalEvidence(preview,request.review,serviceLinks,catalog,steering,scope==='complete',request.independentGroupAnchors)}
   if(centralIntent)audit.centralIntent=centralIntent
   if(negotiated)audit.negotiation=negotiated
   audit.commercialEvidence=ciliaCommercialEvidence(comparison.commercial,partner,request.review,request.independentGroupAnchors)
   const id=randomUUID()
   this.db.prepare('INSERT INTO cilia_import_receipts(id,atendimento_id,scenario_id,scenario_name,format,evidence_sha,identity_sha,request_sha,scope,created_at,original_total,service_count,component_count,excluded_count,audit_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,at,scenario.id,scenario.name,format,evidence,identity,requestSha,scope,now,comparison.calculation.total!,serviceLinks.length,componentLinks.length,pending.length,JSON.stringify(audit))
   return {receipt:this.receipt(this.db.prepare('SELECT * FROM cilia_import_receipts WHERE id=?').get(id) as unknown as ReceiptRow),created:true}
  })
 }
}
