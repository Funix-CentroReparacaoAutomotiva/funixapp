import type {WorkOrderScope} from './work-order.ts'

export const acquisitionStatuses = ['identified','requested','approved','ordered','received','resolved'] as const
export type AcquisitionStatus = typeof acquisitionStatuses[number]
export type ComponentCustody = 'stored'|'out'
export const acquisitionLabels: Record<AcquisitionStatus,string> = {
  identified:'Identificado',requested:'Solicitado',approved:'Aprovado',ordered:'Aguardando entrega',received:'Recebido',resolved:'Resolvido',
}
export const acquisitionActions = ['track','request','approve','order','receive','validate','reopen','forecast','annotate','stock-out','stock-in'] as const
export type AcquisitionAction = typeof acquisitionActions[number]
export const acquisitionActionLabels:Record<AcquisitionAction,string>={track:'Atualizar aquisição',request:'Solicitar autorização',approve:'Registrar aprovação',order:'Registrar pedido',receive:'Registrar recebimento',validate:'Validar componente',reopen:'Devolver a Vendas',forecast:'Alterar previsão',annotate:'Anotar na peça','stock-out':'Registrar saída','stock-in':'Registrar retorno'}
export type AcquisitionSurface='sales'|'workshop'|'stock'
type AcquisitionDetails = {provider:string;supplier:string;actualCostCents:number|null;receivedAt:string|null}
export type AcquisitionEvent=AcquisitionDetails & {revision:number; action:AcquisitionAction|'legacy';status:AcquisitionStatus;origin:string;arrivalDate:string|null;custody:ComponentCustody|null;operator:string;recordedAt:string}
export const custodyLabels: Record<ComponentCustody,string> = {stored:'Armazenado',out:'Saiu'}
export const acquisitionOrigins = ['FUNIX','Cliente','Seguradora','Associação','Estoque próprio','Outro'] as const
export type ComponentPayerEvent={revision:number;payer:string;operator:string;recordedAt:string}
export type AcquisitionComponent = AcquisitionDetails & {
  experienceId:string; atendimentoId:string; budgetVersionId:string; budgetNumber:string
  orderId:string|null; orderNumber:string|null; lineId:string; code:string; name:string; pieceName:string
  quantity:string; vehicle:string; plate:string; vehicleYear?:string; experiencePayer?:string; componentPayer:string; payerRevision:number; status:AcquisitionStatus; origin:string
  seller:string; supervisor:string; identifiedAt:string; pieceId:string; pieceNotes:string; pieceNotesEditable:boolean; arrivalDate:string|null
  statusUpdatedAt:string; custody:ComponentCustody|null; custodyUpdatedAt:string|null
  revision:number; cancelled:boolean
}

/** A task is a projection of the acquisition, not an independently completed record. */
export function acquisitionPendingSector(item:Pick<AcquisitionComponent,'status'|'cancelled'>):'Vendas'|'Oficina'|null {
  return item.cancelled||item.status==='identified'||item.status==='resolved'?null:item.status==='received'?'Oficina':'Vendas'
}

export function orderPieceLetter(index:number):string {
  let text=''
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))text=String.fromCharCode(65+(n-1)%26)+text
  return text
}

/** Canonical first-seen grouping: the OS PDF and the component view use exactly this order. */
export function orderPieces(scope:WorkOrderScope) {
  const pieces=new Map<string,{diag?:WorkOrderScope['diagnostics'][number];items:WorkOrderScope['lines']}>()
  for(const diag of scope.diagnostics) if(!pieces.has(diag.pieceId))pieces.set(diag.pieceId,{diag,items:[]})
  for(const line of scope.lines) {
    let piece=pieces.get(line.pieceId)
    if(!piece){piece={items:[]};pieces.set(line.pieceId,piece)}
    piece.items.push(line)
  }
  return [...pieces.values()].map((piece,index)=>({...piece,symbol:orderPieceLetter(index)}))
}

export function orderComponents(scope:WorkOrderScope) {
  return orderPieces(scope).flatMap(({items,symbol})=>items.filter(item=>item.kind==='component')
    .map((item,index)=>({...item,code:symbol+(index+1)})))
}
