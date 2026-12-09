import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {CatalogItem} from '../shared/commercial.ts'
import type {CiliaPreview,CiliaPreviewRow,CiliaSteering} from '../shared/cilia-preview.ts'
import type {CiliaDictionary,CiliaDictionaryEntry,CiliaDictionaryPreview} from '../shared/cilia-dictionary.ts'
import type {CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {ciliaReviewCatalog,readCiliaComparisonRequest} from './cilia-comparison.ts'
import {ServiceError} from './errors.ts'

// Append-only knowledge, not a commercial document. No source text, file,
// document identifier, vehicle, time, price, quantity or free-form notes.
export function createCiliaDictionarySchema(db:DatabaseSync){
 db.exec(`CREATE TABLE cilia_dictionary_events (
   sequence INTEGER PRIMARY KEY AUTOINCREMENT,
   signature TEXT NOT NULL CHECK(length(signature)=64),
   format TEXT NOT NULL CHECK(format IN ('xml','pdf')),
   steering TEXT NOT NULL CHECK(steering IN ('left','right')),
   kind TEXT NOT NULL CHECK(kind IN ('T','RI','R','P')),
   piece_id TEXT NOT NULL, piece_revision INTEGER NOT NULL CHECK(piece_revision>0),
   service_id TEXT NOT NULL, service_revision INTEGER NOT NULL CHECK(service_revision>0),
   action TEXT NOT NULL CHECK(action IN ('remember','revoke')),
   recorded_at TEXT NOT NULL
 );
 CREATE INDEX cilia_dictionary_signature ON cilia_dictionary_events(signature,sequence DESC);
 CREATE TRIGGER cilia_dictionary_immutable_update BEFORE UPDATE ON cilia_dictionary_events BEGIN SELECT RAISE(ABORT,'Cilia dictionary events are immutable'); END;
 CREATE TRIGGER cilia_dictionary_immutable_delete BEFORE DELETE ON cilia_dictionary_events BEGIN SELECT RAISE(ABORT,'Cilia dictionary events are immutable'); END;`)
}
// Never creates or repairs schema on an HTTP request.
export function hasCiliaDictionarySchema(db:DatabaseSync):boolean{
 const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name IN ('cilia_dictionary_events','cilia_dictionary_signature','cilia_dictionary_immutable_update','cilia_dictionary_immutable_delete')").all()
 return [['table','cilia_dictionary_events'],['index','cilia_dictionary_signature'],['trigger','cilia_dictionary_immutable_update'],['trigger','cilia_dictionary_immutable_delete']].every(([type,name])=>objects.some(o=>o.type===type&&o.name===name))
}
type Op=CiliaPreviewRow['operations'][number]
type Signature={signature:string;format:CiliaPreview['format'];steering:Exclude<CiliaSteering,'unknown'>;kind:Exclude<Op['kind'],'manual'>}
type Event=Signature&{sequence:number;piece_id:string;piece_revision:number;service_id:string;service_revision:number;action:'remember'|'revoke';recorded_at:string}
const invalid=(message='Selecione equivalências técnicas individuais e confirme a reutilização.'):never=>{throw new ServiceError(422,'CILIA_DICTIONARY_INVALID',message)}
const conflict=(message='O dicionário mudou. Consulte novamente a prévia.'):never=>{throw new ServiceError(409,'CILIA_DICTIONARY_CONFLICT',message)}
const normalize=(s:string|null)=>s?.normalize('NFC').toUpperCase().replace(/\s+/g,' ').trim()??''
const positiveRevision=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
const record=(raw:unknown,keys:string[])=>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid()
 return raw as Record<string,unknown>
}
export function readCiliaRememberRequest(raw:unknown){
 const r=record(raw,['format','fileBase64','steering','review','rememberReviewed','dictionaryRevision','operationIds'])
 if(r.rememberReviewed!==true||!positiveRevision(r.dictionaryRevision)||!Array.isArray(r.operationIds)||!r.operationIds.length||r.operationIds.length>100||r.operationIds.some(x=>typeof x!=='string'||! /^[A-Za-z0-9_.:-]{1,180}$/.test(x))||new Set(r.operationIds).size!==r.operationIds.length)return invalid()
 const request=readCiliaComparisonRequest({format:r.format,fileBase64:r.fileBase64,steering:r.steering,review:r.review})
 return {...request,dictionaryRevision:r.dictionaryRevision,operationIds:r.operationIds as string[]}
}
export function readCiliaRevokeRequest(raw:unknown){
 const r=record(raw,['revision','id','confirmed'])
 if(r.confirmed!==true||!positiveRevision(r.revision)||!positiveRevision(r.id)||r.id===0)return invalid()
 return {revision:r.revision,id:r.id}
}
// Exact versioned signature. Code AND title are required; punctuation, accents,
// source type, steering, operation and removal specialty remain discriminators.
// No fuzzy matching; XML and PDF are deliberately separate.
export function ciliaDictionarySignature(preview:CiliaPreview,row:CiliaPreviewRow,op:Op,steering:CiliaSteering):Signature|null{
 const code=row.code?.normalize('NFC').trim()??'',name=normalize(row.name)
 if(steering==='unknown'||preview.plateComparison==='mismatch'||op.kind==='manual'||normalize(row.scope)!=='IMPACTO'||
  (preview.format==='xml'&&row.typeKind!=='part')||!/^[A-Za-z0-9][A-Za-z0-9._/ -]{0,159}$/.test(code)||/^(?:0+|N\/?A|N\/?D|S\/?C|SEM CODIGO)$/i.test(code)||!name||name.length>300||
  row.operations.filter(o=>o.kind===op.kind).length!==1||row.supplyKind==='unknown')return null
 const data=['cilia-equivalence-v1',preview.format,steering,code,name,normalize(row.sourceType),row.typeKind,normalize(row.scope),normalize(row.removalKind),row.replacement,row.supplyKind,op.kind,
  row.operations.map(o=>o.kind).sort()]
 return {signature:createHash('sha256').update(JSON.stringify(data)).digest('hex'),format:preview.format,steering,kind:op.kind}
}
export class CiliaDictionaryRepository{
 private db:DatabaseSync
 private now:()=>number
 constructor(db:DatabaseSync,now:()=>number=Date.now){this.db=db;this.now=now}
 private latest():Event[]{return this.db.prepare('SELECT * FROM cilia_dictionary_events WHERE sequence IN (SELECT MAX(sequence) FROM cilia_dictionary_events GROUP BY signature) ORDER BY sequence DESC').all() as unknown as Event[]}
 private revision(){return Number(this.db.prepare('SELECT COALESCE(MAX(sequence),0) AS revision FROM cilia_dictionary_events').get()!.revision)}
 private entry(e:Event,catalog:CatalogItem[],usable=ciliaReviewCatalog(catalog)):CiliaDictionaryEntry{
  const piece=usable.pieces.find(p=>p.id===e.piece_id),service=usable.services.find(s=>s.id===e.service_id)
  const live=!!piece&&!!service&&catalog.find(c=>c.id===e.piece_id)?.revision===e.piece_revision&&catalog.find(c=>c.id===e.service_id)?.revision===e.service_revision
  return {id:e.sequence,format:e.format,steering:e.steering,kind:e.kind,fingerprint:e.signature.slice(0,12),pieceId:e.piece_id,pieceName:piece?.name??'Peça indisponível',serviceId:e.service_id,serviceName:service?.name??'Serviço indisponível',state:live?'active':'stale',savedAt:e.recorded_at}
 }
 snapshot(catalog:CatalogItem[]):CiliaDictionary{
  // Single synchronous SQLite read transaction gives consistent rows/revision.
  this.db.exec('BEGIN')
  try{
   const usable=ciliaReviewCatalog(catalog),entries=this.latest().filter(e=>e.action==='remember').map(e=>this.entry(e,catalog,usable))
   const revision=this.revision();this.db.exec('COMMIT');return {revision,entries}
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
 preview(preview:CiliaPreview,steering:CiliaSteering,catalog:CatalogItem[]):CiliaDictionaryPreview{
  this.db.exec('BEGIN')
  try{
   const usable=ciliaReviewCatalog(catalog),events=new Map(this.latest().filter(e=>e.action==='remember').map(e=>[e.signature,e]))
   const matches:CiliaDictionaryPreview['matches']=[],learnableOperationIds:string[]=[]
   for(const row of preview.rows)for(const op of row.operations){
    const key=ciliaDictionarySignature(preview,row,op,steering);if(!key)continue
    learnableOperationIds.push(op.sourceId)
    const e=events.get(key.signature);if(!e)continue
    matches.push({operationId:op.sourceId,entry:this.entry(e,catalog,usable)})
   }
   const revision=this.revision();this.db.exec('COMMIT');return {revision,learnableOperationIds,matches}
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
 private append(key:Signature,pieceId:string,pieceRevision:number,serviceId:string,serviceRevision:number,action:Event['action']){
  this.db.prepare('INSERT INTO cilia_dictionary_events(signature,format,steering,kind,piece_id,piece_revision,service_id,service_revision,action,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .run(key.signature,key.format,key.steering,key.kind,pieceId,pieceRevision,serviceId,serviceRevision,action,new Date(this.now()).toISOString())
 }
 // After compareCiliaScope has revalidated the original file, attendance,
 // catalog and all choices. Optimization outputs never enter this path.
 remember(preview:CiliaPreview,steering:CiliaSteering,review:CiliaScopeReview,ids:string[],expected:number,catalog:CatalogItem[]){
  const rows=new Map(preview.rows.flatMap(row=>row.operations.map(op=>[op.sourceId,{row,op}] as const)))
  const usable=ciliaReviewCatalog(catalog),pending=new Map<string,{key:Signature;piece:CatalogItem;service:CatalogItem}>()
  for(const id of ids){
   const origin=rows.get(id),group=review.groups.find(g=>g.operationIds.length===1&&g.operationIds[0]===id)
   if(!origin||!group)return invalid('Não memorize grupos de operações, operações manuais ou escolhas não simuladas.')
   const key=ciliaDictionarySignature(preview,origin.row,origin.op,steering)
   const pieceId=review.assignments.find(a=>a.rowId===origin.row.id)?.pieceId
   const piece=catalog.find(x=>x.id===pieceId),service=catalog.find(x=>x.id===group.serviceId)
   if(!key||!piece||!service||!usable.pieces.some(p=>p.id===piece.id)||!usable.services.some(s=>s.id===service.id))return invalid('Equivalência sem contexto suficiente ou catálogo disponível.')
   const prior=pending.get(key.signature)
   if(prior&&(prior.piece.id!==piece.id||prior.service.id!==service.id))return conflict('Duas escolhas diferentes para a mesma origem. Revise antes de memorizar.')
   pending.set(key.signature,{key,piece,service})
  }
  if(!pending.size)return invalid()
  this.db.exec('BEGIN IMMEDIATE')
  try{
   if(this.revision()!==expected)return conflict()
   const latest=new Map(this.latest().map(e=>[e.signature,e]))
   let saved=0,unchanged=0
   const active=[...latest.values()].filter(e=>e.action==='remember').length
   if(active+[...pending.keys()].filter(key=>latest.get(key)?.action!=='remember').length>2000)return invalid('Limite de 2.000 equivalências ativas. Revogue regras sem uso.')
   for(const {key,piece,service} of pending.values()){
    const e=latest.get(key.signature)
    if(e?.action==='remember'){
     if(e.piece_id!==piece.id||e.service_id!==service.id||e.piece_revision!==piece.revision||e.service_revision!==service.revision)return conflict('Já existe uma equivalência diferente ou desatualizada. Revogue-a antes de memorizar outra.')
     unchanged++;continue
    }
    this.append(key,piece.id,piece.revision,service.id,service.revision,'remember');saved++
   }
   const revision=this.revision();this.db.exec('COMMIT');return {saved,unchanged,revision,canWriteBudget:false as const}
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
 revoke(id:number,expected:number){
  this.db.exec('BEGIN IMMEDIATE')
  try{
   if(this.revision()!==expected)return conflict()
   const e=this.latest().find(e=>e.sequence===id&&e.action==='remember')
   if(!e)return conflict('Equivalência já revogada ou substituída.')
   this.append(e,e.piece_id,e.piece_revision,e.service_id,e.service_revision,'revoke')
   const revision=this.revision();this.db.exec('COMMIT');return {revision,canWriteBudget:false as const}
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
}
