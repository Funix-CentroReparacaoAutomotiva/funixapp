import {fieldsAt,pdfPages,pdfVehicleLines} from './cilia-preview.ts'

export const toroTitles=[
 'Lanterna de ré traseira direita','Para-choque traseiro','Engate traseiro','Instalação do silencioso traseiro',
 'Ponteira do escapamento','Diagnóstico eletrônico sistema estacionamento','Presilha de fixação dos conduítes dos sensores','Rem e inst sensores/coxins/suportes',
]
export function ciliaComplementPdf(options:{
 previous?:string;current?:string;difference?:string;strike?:boolean;orange?:boolean;net?:string;
 conflictingRevision?:boolean;fixed?:string;offset?:number;inlineMetadata?:boolean;wrongHours?:boolean;fixedRevision?:boolean;participation?:string;fixedDiscount?:string;
 separateRevisionValues?:boolean;omitDifference?:boolean;combinedStatus?:boolean;staleFooter?:boolean;thirdRevision?:boolean;servicesSection?:boolean;vehicleMetadata?:readonly string[]
}={}){
 const {previous='58,50',current='658,50',difference='600,00',strike,orange,net=current,offset}=options
 const col=fieldsAt
 const rate=(label:string)=>col([[65,'Mão de obra'],[96,'Reparação'],[130,label]])
 const table=col([[0,'OPERAÇÕES'],[30,'QTD.'],[40,'CÓDIGO'],[53,'TIPO'],[64,'TÍTULO'],[120,'FORNECIMENTO'],[140,'PREÇO'],[160,'DESCONTO'],[180,'PREÇO LÍQUIDO']])
 const row=(op:string,type:string,title:string,supply:string,price='-',code='-',discount=price==='-'?'-':'0%',netPrice=price)=>col([
  [0,op],[30,'1'],[40,code],[53,type],[64,title],[120,supply],[140,price],[160,discount],[180,netPrice],
 ])
 const lastFixed='R$ '+(options.fixed??'250,00')
 const service=options.servicesSection?'':'Serviço'
 const third=options.thirdRevision?[{column:37,previous:'R$ 410,00',current:'R$ 700,00',offset:21}]:[]
 return pdfPages([[
  'CILIA - ORÇAMENTO COMPLEMENTAR',...(options.vehicleMetadata??['Veículo: Fiat Toro']),'Associação: Associação QA','Evento: QA-EVT-481',
  'Orçamento: QA-ORC-481',...(options.inlineMetadata?['Nº da versão: 2    Status da autorização: Não autorizado']:['Revisão: 2',...(options.combinedStatus?[]:['Autorização: Não autorizado'])]),
  ...(options.combinedStatus?['Status: Não autorizado / Em orçamentação']:['Status do orçamento: Em orçamentação']),...pdfVehicleLines(),
  rate('Pintura (Comum)'),col([[65,'R$ 45,00/h'],[96,'R$ 45,00/h'],[130,'R$ 45,00/h']]),
  'ITENS DO TIPO IMPACTO - ÁREA DE IMPACTO 1',
  table,
  row('T 0,30','Peça',toroTitles[0]!,'Associação','-','QA-TORO-1'),'',
  row('T 1,00','Peça',toroTitles[1]!,'Associação','-','QA-TORO-2'),'',
  row('R&I 2,00','Operação',toroTitles[2]!,'Oficina'),'',
  row('R&I 0,50','Operação',toroTitles[3]!,'Oficina'),'',
  row('R 3,00','Operação',toroTitles[4]!,'Oficina'),'',
  ...(options.servicesSection?['SERVIÇOS',table]:[]),
  row('',service,toroTitles[5]!,'Oficina','R$ 22,50'),'',
  row('',service,toroTitles[6]!,'Oficina','R$ 80,00'),'',
  options.fixedRevision?{text:row('',service,toroTitles[7]!,'Oficina',lastFixed,'-',options.fixedDiscount??'0%',''),revisions:[{column:180,previous:'R$ 100,00',current:lastFixed}]}:
   row('',service,toroTitles[7]!,'Oficina',options.fixedDiscount?'R$ 500,00':lastFixed,'-',options.fixedDiscount,lastFixed),'',
  'Troca / R&I     Pintura     Reparação',
  'RESUMO GERAL', 'Mão de obra horária: R$ 306,00','Serviços de valor fixo: R$ 352,50',
  'Peças pela Oficina: R$ 0,00','Total de horas: '+(options.wrongHours?'7,80':'6,80'),
  'Valor anterior: R$ '+previous,
  ...(options.omitDifference?[]:['Complemento: '+(difference.startsWith('-')?'- R$ '+difference.slice(1):'R$ '+difference)]),
  options.separateRevisionValues?'Total vigente: R$ '+current:{text:'Total atualizado:',revisions:[{column:34,previous:'R$ '+previous,current:'R$ '+current,strike,orange,offset},...third]},
  ...(options.conflictingRevision?['Total vigente: R$ 700,00']:[]),
 ],[
  col([[25,'R$ '+(options.staleFooter?previous:current)],...(options.participation?[[65,'R$ '+options.participation] as [number,string]]:[]),[100,net.startsWith('-')?'-R$ '+net.slice(1):'R$ '+net]]),
  col([[25,'Total Geral'],...(options.participation?[[65,'Participação'] as [number,string]]:[]),[100,'Líquido Geral']]),
 ]],950,1560)
}
