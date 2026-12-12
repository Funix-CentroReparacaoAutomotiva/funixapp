import {createHash} from 'node:crypto'
import type {CiliaComparison,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import type {CiliaApplyResult} from '../shared/cilia-import.ts'
import {CILIA_UPLOAD_MAX_BYTES,type CiliaPreview,type CiliaPreviewCapabilities} from '../shared/cilia-preview.ts'
import type {CiliaValidation} from '../shared/cilia-validation.ts'
import type {AtendimentoRepository} from './atendimentos.ts'
import type {CommercialRepository} from './commercial.ts'
import type {PricingConfigurationRepository} from './pricing-config.ts'
import {ciliaReviewContext,readCiliaScopeReview,sameCiliaContext} from './cilia-comparison.ts'
import {CiliaDictionaryRepository} from './cilia-dictionary.ts'
import {CiliaImportRepository} from './cilia-import.ts'
import {ciliaEvidenceSha256,previewCiliaDocument} from './cilia-preview.ts'
import {projectCiliaValidation,type CiliaCentralRequest,ciliaValidationLearning,ciliaValidationLearningReview,ciliaScenarioBlockers} from './cilia-validation.ts'
import {ServiceError} from './errors.ts'

export type CiliaCentralOperation='review'|'remember'|'create-scenario'
export type {CiliaCentralRequest} from './cilia-validation.ts'
type Capabilities=Required<Pick<CiliaPreviewCapabilities,'enabled'|'dictionaryAvailable'|'dictionaryCanRemember'|'scenarioAvailable'>>
type DocumentEvidence={
  contractVersion:1
  format:CiliaPreview['format']
  evidenceSha256:string
  identity:CiliaPreview['identity']
  vehicle?:CiliaPreview['pdfVehicle']
}
export type CiliaCentralOutcome=
  |{operation:'review'|'remember';document:DocumentEvidence;result:CiliaValidation}
  |{operation:'create-scenario';result:CiliaApplyResult}

export function checkCiliaOperation(capabilities:Capabilities,operation:CiliaCentralOperation):void{
  if(!capabilities.enabled)throw new ServiceError(403,'CILIA_PREVIEW_DISABLED','A prévia Cilia não está habilitada.')
  if(operation==='create-scenario'&&!capabilities.scenarioAvailable)throw new ServiceError(403,'CILIA_APPLY_DISABLED','Criação de cenário Cilia desabilitada neste ambiente.')
  if(operation==='remember'&&!capabilities.dictionaryCanRemember)throw new ServiceError(403,'CILIA_DICTIONARY_DISABLED','Memorização Cilia desabilitada neste ambiente.')
}

export function createCiliaCentral({atendimentos,commercial,pricing,capabilities}:{
  atendimentos:AtendimentoRepository
  commercial:CommercialRepository
  pricing:PricingConfigurationRepository
  capabilities:()=>Capabilities
}){
  const ciliaDictionary=new CiliaDictionaryRepository(atendimentos.db)
  const ciliaImports=new CiliaImportRepository(atendimentos.db)
  return async function execute(
    operation:CiliaCentralOperation,
    request:CiliaCentralRequest,
    authorize:(operation:CiliaCentralOperation,attendanceId:string|undefined)=>true,
  ):Promise<CiliaCentralOutcome>{
    if(authorize(operation,request.attendanceId)!==true)throw new ServiceError(403,'CILIA_OPERATION_FORBIDDEN','Operação Cilia não autorizada.')
    checkCiliaOperation(capabilities(),operation)
    if(request.document.format!=='pdf'||!(request.document.bytes instanceof Uint8Array)||
      !request.document.bytes.length||request.document.bytes.length>CILIA_UPLOAD_MAX_BYTES||
      !['left','right','unknown'].includes(request.document.steering))
      throw new ServiceError(422,'CILIA_VALIDATION_INVALID','Informe um PDF Cilia válido.')
    const create=operation==='create-scenario',remember=operation==='remember'
    if(create!==(request.createConfirmed===true)||create&&request.rememberIds)throw new ServiceError(422,'CILIA_APPLY_INVALID','Confirme a criação do cenário em uma operação separada.')
    if(remember!==!!request.rememberIds)throw new ServiceError(422,'CILIA_DICTIONARY_INVALID','Confirme explicitamente as equivalências na rota de memorização.')
    const attendance=request.attendanceId?atendimentos.get(request.attendanceId,true):undefined
    if(attendance&&(attendance.closedAt||attendance.purpose==='non_commercial'))throw new ServiceError(422,'CILIA_ATTENDANCE_INVALID','Selecione um Atendimento comercial aberto.')
    const document={...request.document,bytes:Buffer.from(request.document.bytes)}
    const intent=create?createHash('sha256').update(JSON.stringify([request.attendanceId,request.attendanceRevision,request.expected,document.steering,request.dictionaryRevision,request.reviewSteering,request.corrections,request.dimensions])).digest('hex'):undefined
    if(create&&attendance&&intent){
      const evidence=ciliaEvidenceSha256(document.bytes)
      if(request.expected?.evidenceSha256!==evidence)throw new ServiceError(409,'CILIA_REVIEW_STALE','Arquivo alterado. Releia o PDF.')
      const replay=ciliaImports.replayCentral(attendance.id,evidence,intent)
      if(replay)return {operation:'create-scenario',result:replay}
    }
    if(attendance&&request.expected&&request.attendanceRevision!==attendance.revision)throw new ServiceError(409,'CILIA_REVIEW_STALE','Atendimento alterado. Releia o PDF.')
    const attendanceState=attendance?pricing.settings(attendance.id):undefined
    const catalog=commercial.catalogs().items,configuration=pricing.get()
    const preview=await previewCiliaDocument(document,catalog,attendance?{id:attendance.id,plate:attendance.plate,revision:attendance.revision}:{id:'cilia-validation',plate:'',revision:0})
    if(authorize(operation,request.attendanceId)!==true)throw new ServiceError(403,'CILIA_OPERATION_FORBIDDEN','Operação Cilia não autorizada.')
    const available=capabilities()
    checkCiliaOperation(available,operation)
    if(attendance){
      const current=atendimentos.get(attendance.id,true)
      if(current.revision!==attendance.revision||current.plate!==attendance.plate||current.closedAt||current.purpose==='non_commercial')
        throw new ServiceError(409,'CILIA_REVIEW_STALE','Atendimento alterado durante a leitura. Tente novamente.')
      if(preview.plateComparison==='mismatch')throw new ServiceError(422,'CILIA_PLATE_REVIEW','Placa do PDF diverge do Atendimento selecionado.')
    }
    if(!sameCiliaContext(ciliaReviewContext(catalog,configuration.revision,attendanceState?.revision??0),ciliaReviewContext(commercial.catalogs().items,pricing.get().revision,attendance?pricing.settings(attendance.id).revision:0)))
      throw new ServiceError(409,'CILIA_REVIEW_STALE','Catálogo ou preços alterados durante a consulta. Tente novamente.')
    const enabled=available.dictionaryAvailable
    const steering=document.steering
    let dictionary=enabled?ciliaDictionary.preview(preview,steering,catalog):{matches:[],learnableOperationIds:[],revision:0}
    if(request.expected&&(enabled||request.dictionaryRevision!==undefined||request.reviewSteering!==undefined)&&
      (request.dictionaryRevision!==dictionary.revision||request.reviewSteering!==steering))
      throw new ServiceError(409,'CILIA_REVIEW_STALE','Dicionário ou posição do volante mudou. Releia o PDF.')
    let plan:{review:CiliaScopeReview;comparison:CiliaComparison|null}|undefined
    const result=projectCiliaValidation(preview,catalog,configuration,dictionary,request.corrections,request.dimensions,request.expected,attendanceState,(review,comparison)=>{plan={review,comparison}})
    const blockers=ciliaScenarioBlockers(preview,result,plan?.comparison??null)
    if(create){
      if(!attendance||!plan||!intent||!request.expected||request.dictionaryRevision!==dictionary.revision||request.reviewSteering!==steering||blockers.length)throw new ServiceError(422,'CILIA_APPLY_INVALID',blockers.join(' ')||'Revise e confirme o Atendimento e a composição.')
      const applied=ciliaImports.applyDocument(preview,document,{review:readCiliaScopeReview(plan.review),externalServicesReviewed:false,exclusions:[],independentGroupAnchors:[],commercialPartnerId:null,negotiateLabor:true},intent)
      return {operation:'create-scenario',result:applied}
    }
    let candidates=ciliaValidationLearning(preview,result,request.corrections,dictionary),saved:number|undefined
    if(remember&&request.rememberIds){
      if(!available.dictionaryCanRemember||steering==='unknown'||result.pricingErrors.length||!request.expected||request.dictionaryRevision!==dictionary.revision)
        throw new ServiceError(422,'CILIA_DICTIONARY_INVALID','Revise os vínculos elegíveis e a posição do volante antes de memorizar.')
      const review=ciliaValidationLearningReview(preview,result,candidates,request.rememberIds)
      const receipt=ciliaDictionary.remember(preview,steering,review,request.rememberIds,dictionary.revision,catalog)
      saved=receipt.saved
      // Only dictionary metadata changes. Do not reproject a newly learned mapping into another row of the same review.
      dictionary=ciliaDictionary.preview(preview,steering,catalog)
      candidates=ciliaValidationLearning(preview,result,request.corrections,dictionary)
    }
    const reused=dictionary.matches.filter(m=>m.entry.state==='active'&&result.pieces.some(p=>!p.residual&&p.pieceId===m.entry.pieceId&&p.services.some(s=>s.serviceId===m.entry.serviceId&&s.rows.some(r=>r.operations.some(o=>o.id===m.operationId))))).length
    return {
      operation:remember?'remember':'review',
      document:{contractVersion:1,format:preview.format,evidenceSha256:preview.evidenceSha256,identity:preview.identity,vehicle:preview.pdfVehicle},
      result:{
        ...result,
        scenario:{enabled:available.scenarioAvailable,blockers,receipt:attendance&&available.scenarioAvailable?ciliaImports.findByEvidence(attendance.id,preview.evidenceSha256):undefined},
        ...(attendance?{attendance:{id:attendance.id,revision:attendance.revision,displayNumber:attendance.displayNumber,plate:attendance.plate,plateComparison:preview.plateComparison}}:{}),
        dictionary:{enabled,revision:dictionary.revision,steering,reused,canRemember:available.dictionaryCanRemember,learnableOperationIds:available.dictionaryCanRemember?candidates.map(c=>c.operationId).slice(0,100):[],saved},
        pricingAssumptions:[...(result.pricingAssumptions??[]),...(!enabled?['Dicionário persistente não habilitado neste ambiente.']:steering==='unknown'?['Volante não informado: equivalências persistentes não aplicadas.']:[])],
      },
    }
  }
}
