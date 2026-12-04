import {createHash,randomBytes} from 'node:crypto'
import type {DatabaseSync,SQLInputValue,SQLOutputValue} from 'node:sqlite'
import {resolveAiCredential,type Credential} from './ai-tools.ts'
import {delegatedDocumentOperations,validDelegation} from './ai-delegation.ts'
import {documentZip} from './document-zip.ts'
import {ServiceError} from './errors.ts'
import {workOrderPdfTemplateVersion,type WorkOrderPdfCache} from './os-pdf-cache.ts'
import {inputObject} from './scenarios.ts'
import {validDeliveryDate} from '../shared/delivery-date.ts'

const maxBytes=24*1024*1024
const maxFiles=20
const kinds=['orcamento','os','os-revisao','os-provisoria','anexo'] as const
type Kind=typeof kinds[number]
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const refPattern=new RegExp('^(orcamento|os|os-revisao|os-provisoria|anexo):('+uuid+')(?::([0-2]))?$')
type Row=Record<string,SQLOutputValue>
type DocumentFile={bytes:Buffer;name:string;type:string;status:string}
const invalid=(message:string):never=>{throw new ServiceError(400,'AI_DOCUMENT_INVALID',message)}
const missing=():never=>{throw new ServiceError(404,'AI_DOCUMENT_NOT_FOUND','Documento não encontrado.')}
const unavailable=():never=>{throw new ServiceError(409,'AI_DOCUMENT_ORIGINAL_UNAVAILABLE','O registro existe, mas o arquivo original não está armazenado.')}
const pdf='application/pdf'

export function canReadAiDocuments(credential:Credential,operation?:unknown) {
  if(!credential.scopes.includes('read') ||
     !(credential.scopes.includes('operate-read') || credential.environment==='hml'&&credential.scopes.includes('operate')))return false
  if(credential.delegation===undefined&&!credential.scopes.includes('delegate'))return true
  if(!credential.scopes.includes('delegate')||!validDelegation(credential.delegation))return false
  return delegatedDocumentOperations.some(op=>(operation===undefined||operation===op)&&credential.delegation!.operations.includes(op))
}

export const aiDocumentCatalog = {
  path:'/api/integrations/ai-tools/v1/documentos',
  operations:['documentos.buscar','documentos.baixar','documentos.zip','documentos.entrega'],
  maxFiles,maxBytes,
}

export function discoverAiDocuments(credential:Credential){
  const operations=aiDocumentCatalog.operations.filter(operation=>canReadAiDocuments(credential,operation))
  return operations.length?{...aiDocumentCatalog,operations}:undefined
}

// Providers expose a common projection and retain their authoritative storage.
const sources = {
  orcamento:`SELECT 'orcamento:'||b.id AS ref,'orcamento' AS kind,b.atendimento_id AS at,b.id AS budgetId,NULL AS orderId,
      COALESCE(i.filename,'Orcamento-'||b.label||'.pdf') AS name,COALESCE('OR-'||printf('%06d',i.serial),b.label) AS number,
      'application/pdf' AS mime,b.created_at AS date, CASE WHEN c.cancelled_at IS NOT NULL THEN 'cancelled'
      ELSE COALESCE((SELECT t.state FROM production_budget_transitions t WHERE t.budget_version_id=b.id ORDER BY t.id DESC LIMIT 1),'negotiating') END AS state,
      1 AS available,b.sequence AS revision,b.id AS sourceId,NULL AS attachmentIndex
    FROM budget_versions b LEFT JOIN budget_document_identity i ON i.budget_version_id=b.id
    LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id`,
  os:`SELECT 'os:'||w.id,'os',w.atendimento_id,w.budget_version_id,w.id,printf('FUNIX-OS-%06d.pdf',w.serial),
      printf('OS-%06d',w.serial),'application/pdf',w.created_at,CASE WHEN c.cancelled_at IS NULL THEN 'issued' ELSE 'cancelled' END,
      EXISTS(SELECT 1 FROM work_order_pdf_cache f WHERE f.work_order_id=w.id AND f.template_version='${workOrderPdfTemplateVersion}'),1,w.id,NULL
    FROM work_orders w LEFT JOIN budget_cancellations c ON c.budget_version_id=w.budget_version_id`,
  'os-revisao':`SELECT 'os-revisao:'||r.id,'os-revisao',w.atendimento_id,w.budget_version_id,w.id,printf('FUNIX-OS-%06d-R%02d.pdf',w.serial,r.revision),
      printf('OS-%06d',w.serial),'application/pdf',r.created_at,CASE WHEN c.cancelled_at IS NULL THEN 'issued' ELSE 'cancelled' END,
      EXISTS(SELECT 1 FROM work_order_revision_pdf_cache f WHERE f.revision_id=r.id AND f.template_version='${workOrderPdfTemplateVersion}'),r.revision,r.id,NULL
    FROM work_order_revisions r JOIN work_orders w ON w.id=r.work_order_id
    LEFT JOIN budget_cancellations c ON c.budget_version_id=w.budget_version_id`,
  'os-provisoria':`SELECT 'os-provisoria:'||w.id,'os-provisoria',w.atendimento_id,w.budget_version_id,w.id,printf('FUNIX-OS-P-%06d.pdf',w.serial),
      printf('OS-P-%06d',w.serial),'application/pdf',w.created_at,CASE WHEN c.cancelled_at IS NULL THEN 'issued' ELSE 'cancelled' END,0,1,w.id,NULL
    FROM commercial_work_orders w LEFT JOIN budget_cancellations c ON c.budget_version_id=w.budget_version_id`,
  anexo:`SELECT 'anexo:'||e.id||':'||f.key,'anexo',e.atendimento_id,
      CASE WHEN e.source='orcamento' THEN e.origin_type END, CASE WHEN e.source='os' THEN e.origin_type END,
      json_extract(f.value,'$.name'),NULL,json_extract(f.value,'$.type'),e.occurred_at,'stored',1,NULL,e.id,f.key
    FROM erp_experience_diary e JOIN json_each(e.attachments) f WHERE f.type='object'`,
} satisfies Record<Kind,string>
const columns='ref,kind,at,budgetId,orderId,name,number,mime,date,state,available,revision,sourceId,attachmentIndex'
const references=`WITH documents(${columns}) AS (${Object.values(sources).join(' UNION ALL ')})`

function publicDocument(r:Row) {
  return {ref:r.ref,kind:r.kind,atendimentoId:r.at,budgetVersionId:r.budgetId,workOrderId:r.orderId,
    filename:r.name,number:r.number,mimeType:r.mime,createdAt:r.date,state:r.state,
    originalAvailable:r.available===1,revision:r.revision}
}

function text(value:unknown,max:number) {
  if (typeof value!=='string'||!value.trim()||value.length>max) return invalid('Confira o filtro de texto.')
  return value.trim()
}

function search(db:DatabaseSync,raw:unknown) {
  const {q,plate,atendimentoId,experienceId,kind,state,from,to,offset=0,limit=25}=inputObject(raw,
    ['q','plate','atendimentoId','experienceId','kind','state','from','to','offset','limit'])
  if(!Number.isSafeInteger(offset)||Number(offset)<0||Number(offset)>10000||!Number.isSafeInteger(limit)||Number(limit)<1||Number(limit)>50)
    return invalid('Use páginas de 1 a 50 documentos.')
  const args:SQLInputValue[]=[]
  const conditions:string[]=[]
  const filter=(sql:string,value:SQLInputValue)=>{conditions.push(sql);args.push(value)}
  if(atendimentoId!==undefined) filter('d.at=?',text(atendimentoId,100))
  if(experienceId!==undefined) filter('EXISTS(SELECT 1 FROM production_experiences e WHERE e.id=? AND e.atendimento_id=d.at)',text(experienceId,100))
  if(plate!==undefined) {
    const p=text(plate,12).toUpperCase().replace(/[ -]/g,'')
    if(!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(p))return invalid('Informe uma placa válida.')
    conditions.push(`(REPLACE(REPLACE(UPPER(a.plate),'-',''),' ','')=? OR EXISTS(
      SELECT 1 FROM production_experiences e WHERE e.atendimento_id=d.at
      AND REPLACE(REPLACE(UPPER(json_extract(e.vehicle_json,'$.plate')),'-',''),' ','')=?))`)
    args.push(p,p)
  }
  if(kind!==undefined) {
    if(!kinds.some(k=>k===kind))return invalid('Tipo de documento desconhecido.')
    filter('d.kind=?',String(kind))
  }
  if(state!==undefined){
    if(!['negotiating','consented','authorized','rejected','executed','cancelled','issued','stored'].includes(String(state)))return invalid('Situação desconhecida.')
    filter('d.state=?',String(state))
  }
  if(from!==undefined){
    if(typeof from!=='string'||!validDeliveryDate(from))return invalid('Data inicial inválida.')
    filter('d.date>=?',from)
  }
  if(to!==undefined){
    if(typeof to!=='string'||!validDeliveryDate(to)||typeof from==='string'&&from>to)return invalid('Período inválido.')
    filter('d.date<=?',to+'T23:59:59.999Z')
  }
  if(q!==undefined){
    const needle=text(q,100)
    conditions.push(`(instr(lower(d.name),lower(?))>0 OR instr(lower(d.number),lower(?))>0 OR instr(lower(a.name),lower(?))>0
      OR instr(lower(a.vehicle),lower(?))>0 OR EXISTS(SELECT 1 FROM atendimento_numbers n WHERE n.atendimento_id=a.id AND n.number=?) OR d.ref=?)`)
    const displayNumber=/^AT\s*0*(\d{1,12})$/i.exec(needle)
    args.push(needle,needle,needle,needle,displayNumber?Number(displayNumber[1]):null,needle)
  }
  if(!conditions.length)return invalid('Use pelo menos um filtro de busca documental.')
  const rows=db.prepare(`${references} SELECT d.* FROM documents d JOIN atendimentos a ON a.id=d.at
    WHERE ${conditions.join(' AND ')} ORDER BY d.date DESC,d.ref LIMIT ? OFFSET ?`).all(...args,Number(limit)+1,Number(offset))
  return {items:rows.slice(0,Number(limit)).map(publicDocument),nextOffset:rows.length>Number(limit)?Number(offset)+Number(limit):null}
}

function file(db:DatabaseSync,cache:WorkOrderPdfCache,value:unknown):DocumentFile {
  const ref=typeof value==='string'&&refPattern.exec(value)
  if(!ref||((ref[1]==='anexo')!==(ref[3]!==undefined)))return invalid('Referência documental inválida.')
  const [,kind,id,index]=ref
  const r=db.prepare(`${references} SELECT * FROM documents WHERE ref=?`).get(String(value))
  if(!r)return missing()
  let bytes:Buffer|null
  if(kind==='orcamento'){
    const row=db.prepare('SELECT pdf FROM budget_versions WHERE id=?').get(id!)
    bytes=row?Buffer.from(row.pdf as Uint8Array):null
  }else if(kind==='os'||kind==='os-revisao'){
    bytes=cache.get(String(r.orderId),kind==='os-revisao'?id:undefined)
  }else if(kind==='anexo'){
    const attachment=db.prepare('SELECT json_extract(attachments,?) AS encoded FROM erp_experience_diary WHERE id=?')
      .get('$['+index+'].data',id!)
    bytes=typeof attachment?.encoded==='string'?Buffer.from(attachment.encoded,'base64'):null
  }else return unavailable()
  if(!bytes?.length)return unavailable()
  if(bytes.length>maxBytes)throw new ServiceError(413,'AI_DOCUMENT_TOO_LARGE','O original excede o limite de download.')
  const type=String(r.mime)
  if(![pdf,'image/jpeg','image/png','text/plain'].includes(type))return unavailable()
  const name=String(r.name).replace(/[\\/\u0000-\u001f\u007f]/g,'_').slice(0,150)
  return {bytes,name:name&&name!=='.'&&name!=='..'?name:'documento',type,status:String(r.state)}
}

export function executeAiDocuments(db:DatabaseSync,cache:WorkOrderPdfCache,credential:Credential,raw:unknown) {
  const {operation,arguments:args}=inputObject(raw,['operation','arguments'])
  if(!canReadAiDocuments(credential,operation))throw new ServiceError(403,'AI_SCOPE_REQUIRED','Credencial sem escopo para documentos.')
  if(operation==='documentos.buscar')return {data:search(db,args)}
  return {archive:documentArchive(db,cache,operation,args)}
}

function documentArchive(db:DatabaseSync,cache:WorkOrderPdfCache,operation:unknown,args:unknown):DocumentFile {
  if(operation==='documentos.baixar'){
    const {ref}=inputObject(args,['ref'])
    return file(db,cache,ref)
  }
  if(operation!=='documentos.zip')return invalid('Operação documental desconhecida.')
  const {refs}=inputObject(args,['refs'])
  if(!Array.isArray(refs)||!refs.length||refs.length>maxFiles||new Set(refs).size!==refs.length)
    return invalid('Indique de 1 a 20 referências distintas.')
  let size=0
  const files=refs.map((ref,index)=>{
    const doc=file(db,cache,ref)
    size+=doc.bytes.length
    if(size>maxBytes)throw new ServiceError(413,'AI_DOCUMENT_TOO_LARGE','Arquivos excedem o limite do ZIP.')
    return {ref,name:`${index+1}-${doc.name}`,bytes:doc.bytes,type:doc.type,status:doc.status}
  })
  const manifest=files.map(f=>({ref:f.ref,filename:f.name,contentType:f.type,state:f.status,
    sha256:createHash('sha256').update(f.bytes).digest('hex')}))
  return {bytes:documentZip([...files,{name:'manifesto.json',bytes:Buffer.from(JSON.stringify(manifest,null,2))}]),
    name:'FUNIX-documentos.zip',type:'application/zip',status:'originals'}
}

export const documentDeliveryPath='/api/documentos/entrega'
const deliveryLifetime=15*60*1000
const maxDeliveries=256

export function documentDeliveries(db:DatabaseSync,cache:WorkOrderPdfCache,now:()=>number,credentials?:()=>unknown) {
  const pending=new Map<string,{refs:unknown[],format:'arquivo'|'zip',expires:number,delegation?:{sha256:string,actor:string,id:string}}>()
  return {
    prepare(credential:Credential,raw:unknown){
      if(!canReadAiDocuments(credential,'documentos.entrega'))throw new ServiceError(403,'AI_SCOPE_REQUIRED','Credencial sem escopo para documentos.')
      const {format,filters}=inputObject(raw,['format','filters'])
      if(format!=='arquivo'&&format!=='zip')return invalid('Use arquivo ou zip.')
      const query=inputObject(filters,['q','plate','atendimentoId','experienceId','kind','state','from','to'])
      const result=search(db,{...query,limit:maxFiles})
      if(!result.items.length)return missing()
      if(result.nextOffset!==null||format==='arquivo'&&result.items.length!==1)
        throw new ServiceError(409,'AI_DOCUMENT_REFINE_SEARCH','Refine os filtros para um arquivo ou até 20 itens no ZIP.')
      if(result.items.some(item=>!item.originalAvailable))return unavailable()
      const clock=now()
      for(const [key,value] of pending)if(value.expires<=clock)pending.delete(key)
      if(pending.size>=maxDeliveries)throw new ServiceError(503,'AI_DOCUMENT_DELIVERY_LIMIT','Limite temporário de entregas. Tente novamente mais tarde.')
      const ticket=randomBytes(32).toString('base64url'),expires=clock+deliveryLifetime
      pending.set(ticket,{refs:result.items.map(item=>item.ref),format,expires,
        ...(credential.delegation?{delegation:{sha256:credential.sha256,actor:credential.actor,id:credential.delegation.id}}:{})})
      return {path:documentDeliveryPath+'#'+ticket,count:result.items.length,expiresInSeconds:deliveryLifetime/1000}
    },
    redeem(raw:unknown){
      const {ticket}=inputObject(raw,['ticket'])
      if(typeof ticket!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(ticket))return invalid('Link de entrega inválido.')
      const delivery=pending.get(ticket)
      if(!delivery||delivery.expires<=now()){
        pending.delete(ticket)
        throw new ServiceError(404,'AI_DOCUMENT_DELIVERY_EXPIRED','Link expirado. Solicite outro no Operador IA.')
      }
      if(delivery.delegation){
        const grant=delivery.delegation
        let authorized=false
        try{
          if(credentials){const current=resolveAiCredential(grant.sha256,credentials)
            authorized=current.actor===grant.actor&&current.delegation?.id===grant.id&&canReadAiDocuments(current,'documentos.entrega')}
        }catch{authorized=false}
        if(!authorized){pending.delete(ticket);throw new ServiceError(403,'AI_SCOPE_REQUIRED','Concessão documental revogada.')}
      }
      return delivery.format==='arquivo'?documentArchive(db,cache,'documentos.baixar',{ref:delivery.refs[0]}):
        documentArchive(db,cache,'documentos.zip',{refs:delivery.refs})
    }
  }
}
