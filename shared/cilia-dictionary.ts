import type {CiliaFormat,CiliaSteering,CiliaPreviewRow} from './cilia-preview.ts'
export type CiliaDictionaryEntry={
 id:number;format:CiliaFormat;steering:Exclude<CiliaSteering,'unknown'>;kind:Exclude<CiliaPreviewRow['operations'][number]['kind'],'manual'>
 fingerprint:string;pieceId:string;pieceName:string;serviceId:string;serviceName:string;state:'active'|'stale';savedAt:string
}
export type CiliaDictionary={revision:number;entries:CiliaDictionaryEntry[]}
export type CiliaDictionaryPreview={revision:number;learnableOperationIds:string[];matches:{operationId:string;entry:CiliaDictionaryEntry}[]}
