// Historical scope only. No quantities, dimensions, monetary values or
// incident identity are inferred from a group-key coincidence.
export type CiliaIssuedGroup={pieceId:string;serviceId:string;pieceName:string;serviceName:string;lineCount:number}
export type CiliaIssuedScope={documentNumber:string;createdAt:string;cancelled:boolean;state:'read'|'unavailable';groups:CiliaIssuedGroup[];components:number;unresolved:number}
export type CiliaIssuedScopes={versions:CiliaIssuedScope[];truncated:boolean}
type SourceGroup={pieceId:string;serviceId:string;pieceName:string;category:string}
const key=(g:{pieceId:string;serviceId:string})=>JSON.stringify([g.pieceId,g.serviceId])
export function compareCiliaIssuedScope<T extends SourceGroup>(source:readonly T[],issued:CiliaIssuedScope){
 const native=new Map(issued.groups.map(g=>[key(g),g])),sourceKeys=new Set(source.map(key))
 return {matched:source.filter(g=>native.has(key(g))),sourceOnly:source.filter(g=>!native.has(key(g))),issuedOnly:issued.groups.filter(g=>!sourceKeys.has(key(g))),duplicateNative:issued.groups.filter(g=>g.lineCount>1).length}
}
