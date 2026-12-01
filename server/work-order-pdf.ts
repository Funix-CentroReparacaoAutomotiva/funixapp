import type {WorkOrder} from '../shared/work-order.ts'
import {documentPdf} from './pdf.ts'
import {deliveryDateLabel} from '../shared/delivery-date.ts'

/** No prices, financial fields, calculated energy or commercial terms. */
export function operationalParagraphs(order:WorkOrder):string[] {
  const scope=order.scope
  const paragraphs=[
    'FUNIX | ORDEM DE SERVIÇO '+(order.purpose==='commercial-provisional'?'PROVISÓRIA ':'')+order.number+(!order.scope.sourceBudgetIds&&(order.scope.deliveryDate!==undefined||order.revision)?' R'+String(order.revision??1).padStart(2,'0'):''),
    order.purpose==='commercial-provisional'
      ?'Via comercial provisória. A liberação da Oficina segue o fluxo operacional.'
      :'Via operacional para execução. Não é proposta comercial.',
    '',
    'Orçamento de origem: '+(order.budgetNumber||'sem número comercial')+
      ' | Versão '+order.budgetLabel+' | ID '+order.budgetVersionId,
    'Criada em: '+new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}).format(new Date(order.createdAt)),
    'Autorização: confirmada no aplicativo em '+new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}).format(new Date(order.authorization.confirmedAt))+
      '. Operador individual não identificado pela autenticação atual.',
    '',
    'Cliente: '+(scope.customer.name||'Não informado'),
    'Veículo: '+(scope.vehicle.description||'Não informado')+
      ' | Placa: '+(scope.vehicle.plate||'Não informada'),
    '',
    ...(scope.deliveryDate!==undefined?['Data prevista de entrega: '+deliveryDateLabel(scope.deliveryDate),'']:[]),
  ]
  const pieceNotes=scope.diagnostics.filter(item=>item.notes?.trim())
  if(pieceNotes.length){
    paragraphs.push('OBSERVAÇÕES DAS PEÇAS')
    for(const item of pieceNotes)paragraphs.push(item.pieceName+' | Observação: '+item.notes)
  }
  paragraphs.push('','SERVIÇOS E COMPONENTES AUTORIZADOS')
  for(const item of scope.lines) {
    paragraphs.push('',item.pieceName+' | '+(item.kind==='service'?'Serviço: ':'Componente: ')+item.name,
      'Quantidade: '+item.quantity+(item.dimension?' | Dimensão: '+item.dimension:''))
    if(item.notes)paragraphs.push('Observação: '+item.notes)
    for(const stage of item.stages)
      paragraphs.push('Etapa técnica: '+stage.name+(stage.dimension?' | Dimensão: '+stage.dimension:''))
  }
  if(scope.deadlineDays!==null)
    paragraphs.push('','Prazo de execução previsto na versão emitida: '+scope.deadlineDays+
      ' dias úteis. Não representa data de entrega confirmada.')
  paragraphs.push('','Qualquer alteração material de escopo depende de nova autorização.')
  return paragraphs
}

export function workOrderPdf(order:WorkOrder):Buffer {
  return documentPdf(operationalParagraphs(order),order.number,{wrapAtWords:true,cancelled:order.purpose==='commercial-provisional'&&!!order.cancellation})
}
