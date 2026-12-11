import {pdfPages,pdfVehicleLines} from './cilia-preview.ts'

type Command={commands:string}
const draw=(value:string,x:number,y:number,bold=false,orange=false,courier=false)=>
 `${orange?'0.93 0.38 0.05':'0 0 0'} rg BT /${bold?'F2':courier?'F1':'F3'} 10 Tf 1 0 0 1 ${x} ${y} Tm (${value.replace(/[\\()]/g,'\\$&')}) Tj ET`
export const privateLayoutTitles=['Lanterna de ensaio','Para-choque de ensaio','Engate de ensaio','Instalação de ensaio','Ponteira de ensaio','Diagnóstico de ensaio','Presilha de ensaio','Remoção de suportes de ensaio']
export function privateLayoutPdf({previous='58,50',difference='600,00',strike=true,coverage='IMPACTO',fixed='352,50',deduction,net='658,50',conclusions=['Tipo de Conclusão: Não autorizado | Motivo: Não autorizado | Nota: Ensaio','Tipo de Conclusão: Não autorizado    Motivo: Não autorizado'],discount='0%',vehicleTitle='Fiat Toro 2020/2021',fixedColumn=345,distributed=false,workshopParts='0,00'}:{
 previous?:string;difference?:string;strike?:boolean;coverage?:string;fixed?:string;deduction?:string;net?:string;conclusions?:string[];discount?:string;vehicleTitle?:string;fixedColumn?:number;distributed?:boolean;workshopParts?:string
}={}){
 const page:Command[]=[],second:Command[]=[]
 const put=(target:Command[],y:number,values:[number,string][],bold=false)=>target.push({commands:values.map(([x,v])=>draw(v,x,y,bold)).join('\n')})
 const local=(y:number,v:string)=>page.push({commands:draw(v,20,y,false,false,true)})
 const section=(y:number,scope:string,n:number)=>{
  local(y,'ITENS DO TIPO '+scope+' - ÁREA DE IMPACTO '+n)
  put(page,y-24,[[20,'OPERAÇÕES'],[180,'QTD.'],[235,'CÓDIGO'],[345,'TÍTULO'],[655,'FORNECIMENTO'],[775,'PREÇO'],[890,'DESCONTO'],[1010,'PREÇO LÍQUIDO']])
 }
 const row=(y:number,i:number,op:string,price='-',code='-',supplier='Oficina',gross=price,rebate='0%')=>
  put(page,y,[[20,op],[180,'1'],[235,code],[345,privateLayoutTitles[i]!],[655,supplier],[775,gross],[890,price==='-'?'-':rebate],[1010,price]])
 const mark=(x:number,y:number,width:number)=>strike?`0 0 0 rg ${x} ${y+2.8} ${width} 0.8 re f`:''
 const paired=(target:Command[],x:number,y:number,old:string,current:string,vertical:boolean,leftAligned=false)=>target.push({commands:[
  draw(old,x,y,true),mark(x,y,old.length*5.3),draw(current,vertical?x+(leftAligned?0:(old.length-current.length)*5.55):x+old.length*5.3,y-(vertical?10:0),true,true),
 ].join('\n')})
 if(distributed){
  put(page,940,[[20,'PICKUP (2018 A 2022) ENSAIO 2021']],true)
  local(911,'Dados de ensaio')
  put(page,878,[[20,'Associação'],[210,'Evento'],[360,'Responsável'],[505,'Grupo de Fornecimento']])
  put(page,860,[[20,'Associação QA'],[210,'QA-EVT'],[360,'Responsável QA'],[505,'-']])
  put(page,840,[[20,'CNPJ da Associação'],[210,'Orçamento'],[360,'Número de Integração']])
  put(page,822,[[20,'-'],[210,'QA-ORC'],[360,'-']])
 }else{
  if(vehicleTitle)put(page,873,[[20,vehicleTitle]],true)
  put(page,847,[[20,'Associação'],[210,'Evento'],[360,'Orçamento'],[505,'Revisão'],[635,'Status']])
  put(page,829,[[20,'Associação QA'],[210,'QA-EVT'],[360,'QA-ORC'],[505,'2'],[635,'Em orçamentação']])
 }
 for(const [i,line] of pdfVehicleLines().entries())local(803-i*14,line)
 put(page,727,[[400,'Mão de obra'],[580,'Reparação'],[785,'Pintura (Metálica)']])
 put(page,709,[[400,'R$ 45,00/h'],[580,'R$ 45,00/h'],[785,'R$ 45,00/h']])
 section(672,'IMPACTO',1)
 row(622,0,'T 0,30','-','QA-A','Associação')
 row(591,1,'T 1,00','-','QA-B','Associação')
 row(560,2,'R&I 2,00')
 local(532,'Troca / R&I     Pintura     Reparação')
 section(500,coverage,2)
 row(450,3,'R&I 0,50')
 row(419,4,'R 3,00')
 row(388,5,'','R$ 22,50',distributed?'QA-F1':'-')
 row(357,6,'','R$ 80,00',distributed?'QA-F2':'-')
 row(326,7,'','R$ 250,00',distributed?'QA-F3':'-','Oficina',discount==='0%'?'R$ 250,00':'R$ 500,00',discount)
 local(295,'Troca / R&I     Pintura     Reparação')
 local(264,'RESUMO GERAL')
 local(239,'Mão de obra horária: R$ 306,00')
 local(230,'Peças pela Oficina: R$ '+workshopParts)
 put(page,220,[[345,'R$ 0,00']])
 put(page,207,[[345,'Serviços (53,55%)']])
 if(distributed)paired(page,560,207,'R$ 0,00','R$ '+fixed,true,true)
 else put(page,189,[[fixedColumn,'R$ '+fixed]])
 local(176,'Total de horas: 6,80')
 if(!distributed)local(163,'Complemento: '+(difference.startsWith('-')?'- R$ '+difference.slice(1):'R$ '+difference))
 local(135,'Total atualizado:')
 paired(page,260,135,'R$ '+previous,'R$ 658,50',false)
 paired(second,205,868,'R$ '+previous,'R$ 658,50',true)
 if(deduction)put(second,858,[[405,'R$ '+deduction]],true)
 paired(second,635,868,'R$ '+previous,'R$ '+net,true)
 put(second,833,[[190,'Total Geral'],...(deduction?[[385,'Participação'] as [number,string]]:[]),[613,'Líquido Geral']],true)
 put(second,783,[[20,'CONCLUSÃO']],true)
 conclusions.forEach((line,i)=>put(second,756-i*18,[[20,line]],true))
 if(distributed)put(second,670,[[20,'Status do Orçamento: Em orçamentação | Relatório de ensaio']])
 return pdfPages([page,second],950,1290)
}
