import {pdfPages,pdfVehicleLines} from './cilia-preview.ts'

type Command={commands:string}
const draw=(value:string,x:number,y:number,bold=false,orange=false,courier=false)=>
 `${orange?'0.93 0.38 0.05':'0 0 0'} rg BT /${bold?'F2':courier?'F1':'F3'} 10 Tf 1 0 0 1 ${x} ${y} Tm (${value.replace(/[\\()]/g,'\\$&')}) Tj ET`
export const privateLayoutTitles=['Lanterna de ensaio','Para-choque de ensaio','Engate de ensaio','Instalação de ensaio','Ponteira de ensaio','Diagnóstico de ensaio','Presilha de ensaio','Remoção de suportes de ensaio']
export function privateLayoutPdf({previous='58,50',difference='600,00',strike=true,coverage='IMPACTO',fixed='352,50',deduction,net='658,50',conclusions=['Tipo de Conclusão: Não autorizado | Motivo: Não autorizado | Nota: Ensaio','Tipo de Conclusão: Não autorizado    Motivo: Não autorizado'],discount='0%',vehicleTitle='Fiat Toro 2020/2021',fixedColumn=345,distributed=false,workshopParts='0,00',dash=false,noHistory=false,servicesLayout='stack',carryConclusion=false,mixedPartner=false,omitHourly=false,highlightCurrent=false,splitPartner=false,partnerQuantity=1,partnerGross='6,00',splitLabor=false, codedWorkshop=false, dnc=false, partnerGlobal=false, footerMode, globalDiscount='8,00', globalEvidence=true, splitPartnerSubtotal=false,dncSubtotal='250,00',workshopPartNet='25,00',combinedServices=false,partnerDiscountCell='-'}:{
 previous?:string;difference?:string;strike?:boolean;coverage?:string;fixed?:string;deduction?:string;net?:string;conclusions?:string[];discount?:string;vehicleTitle?:string;fixedColumn?:number;distributed?:boolean;workshopParts?:string;dash?:boolean;noHistory?:boolean;servicesLayout?:'stack'|'inline'|'dash';carryConclusion?:boolean;mixedPartner?:boolean;omitHourly?:boolean;highlightCurrent?:boolean;splitPartner?:boolean;partnerQuantity?:number;partnerGross?:string;splitLabor?:boolean;codedWorkshop?:boolean;dnc?:boolean;partnerGlobal?:boolean;footerMode?:'constant'|'constant-split-label'|'revised';globalDiscount?:string;globalEvidence?:boolean;splitPartnerSubtotal?:boolean;dncSubtotal?:string;workshopPartNet?:string;combinedServices?:boolean;partnerDiscountCell?:string
}={}){
 const page:Command[]=[],second:Command[]=[],third:Command[]=[]
 const current=codedWorkshop?'683,50':mixedPartner?'718,50':servicesLayout==='dash'?'306,00':'658,50'
 const currentNet=dnc?'408,50':codedWorkshop?'683,50':mixedPartner?'658,50':servicesLayout==='dash'?'306,00':net
 const put=(target:Command[],y:number,values:[number,string][],bold=false)=>target.push({commands:values.map(([x,v])=>draw(v,x,y,bold)).join('\n')})
 const local=(y:number,v:string)=>page.push({commands:draw(v,20,y,false,false,true)})
 const section=(y:number,scope:string,n:number)=>{
  local(y,'ITENS DO TIPO '+scope+' - ÁREA DE IMPACTO '+n)
  put(page,y-24,[[20,'OPERAÇÕES'],[180,'QTD.'],[235,'CÓDIGO'],[345,'TÍTULO'],[655,'FORNECIMENTO'],[775,'PREÇO'],[890,'DESCONTO'],[1010,'PREÇO LÍQUIDO']])
 }
 const row=(y:number,i:number,op:string,price='-',code='-',supplier='Oficina',gross=price,rebate='0%',quantity=1)=>
  put(page,y,[[20,op],[180,String(quantity)],[235,code],[345,(noHistory&&i===2?'EDITADA ':'')+privateLayoutTitles[i]!],[655,supplier],[775,gross],[890,price==='-'?'-':rebate],[1010,price]])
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
  put(page,847,[[20,'Associação'],[210,'Evento'],[360,'Orçamento'],[505,'Revisão'],...(carryConclusion?[]:[[635,'Status'] as [number,string]])])
  put(page,829,[[20,'Associação QA'],[210,'QA-EVT'],[360,'QA-ORC'],[505,'2'],...(carryConclusion?[]:[[635,'Em orçamentação'] as [number,string]])])
 }
 for(const [i,line] of pdfVehicleLines().entries())local(803-i*14,line)
 put(page,727,[[400,'Mão de obra'],[580,'Reparação'],[785,'Pintura (Metálica)']])
 put(page,709,[[400,'R$ 45,00/h'],[580,'R$ 45,00/h'],[785,'R$ 45,00/h']])
 section(672,'IMPACTO',1)
 row(622,0,dash?'T -':'T 0,30',mixedPartner?'R$ 12,00':'-','QA-A','Associação',splitPartner?'R$ '+partnerGross:mixedPartner?'R$ 12,00':'-',splitPartner?partnerDiscountCell:'0%',partnerQuantity)
 row(591,1,dash?'T 1,00 R 0,30':'T 1,00',mixedPartner?'R$ 48,00':'-','QA-B','Associação')
 row(560,2,codedWorkshop?(dash?'T -':'T 2,00'):dash?'R&I -':'R&I 2,00',codedWorkshop?'R$ '+workshopPartNet:'-',codedWorkshop?'QA-OF':'-')
 local(532,'Troca / R&I     Pintura     Reparação')
 section(500,coverage,2)
 row(450,3,dash?'R&I 2,50':'R&I 0,50')
 row(419,4,'R 3,00')
 if(servicesLayout!=='dash'){
 row(388,5,'','R$ 22,50',distributed||codedWorkshop?'QA-F1':'-')
 row(357,6,'','R$ 80,00',distributed||codedWorkshop?'QA-F2':'-')
 if(dnc){local(340,'Troca / R&I     Pintura     Reparação');section(326,'SEM COBERTURA (DNC)',3)}
 row(dnc?280:326,7,'','R$ 250,00',distributed||codedWorkshop?'QA-F3':'-','Oficina',discount==='0%'?'R$ 250,00':'R$ 500,00',discount)
 }
 local(dnc?250:295,'Troca / R&I     Pintura     Reparação')
 const summaryY=(y:number)=>dnc?y-39:y
 local(summaryY(264),'RESUMO GERAL')
 if(!omitHourly)local(summaryY(239),'Mão de obra horária: R$ 306,00')
 local(summaryY(230),'Peças pela Oficina: R$ '+(codedWorkshop?'25,00':workshopParts))
 put(page,summaryY(220),[[345,'R$ 0,00']])
 if(servicesLayout==='inline')put(page,summaryY(207),[[345,'Serviços (53,55%)'],[560,'R$ '+(dnc&&!combinedServices?'102,50':fixed)]])
 else if(servicesLayout==='dash')put(page,summaryY(207),[[345,'Serviços'],[560,'-']])
 else{
  put(page,summaryY(207),[[345,'Serviços (53,55%)']])
  if(distributed)paired(page,560,summaryY(207),'R$ 0,00','R$ '+fixed,true,true)
  else put(page,summaryY(189),[[fixedColumn,'R$ '+(dnc&&!combinedServices?'102,50':fixed)]])
 }
 local(summaryY(176),'Total de horas: 6,80')
 if(mixedPartner&&!splitPartnerSubtotal)local(summaryY(161),'Peças pela Associação: R$ 60,00')
 if(dnc)local(summaryY(161),'Sem Cobertura (DNC): R$ '+dncSubtotal)
 if(partnerGlobal&&globalEvidence){
  put(page,summaryY(242),[[720,'Bruto de Peças (Associação): R$ 68,00']])
  put(page,summaryY(225),[[720,'Descontos (Associação): - R$ '+globalDiscount]])
  put(page,summaryY(207),[[720,'Líquido de Peças (Associação): R$ 60,00']])
 }
 if(!distributed&&!noHistory)local(summaryY(145),'Complemento: '+(codedWorkshop?'R$ 625,00':mixedPartner?'R$ 660,00':servicesLayout==='dash'?'R$ 247,50':difference.startsWith('-')?'- R$ '+difference.slice(1):'R$ '+difference))
 if(!noHistory){
  local(summaryY(122),'Total atualizado:')
  paired(page,260,summaryY(122),'R$ '+previous,'R$ '+current,false)
  paired(second,205,868,'R$ '+previous,'R$ '+current,true)
  paired(second,635,868,'R$ '+previous,'R$ '+currentNet,true)
 }else if(highlightCurrent)second.push({commands:draw('R$ '+current,205,858,true,true)+'\n'+draw('R$ '+currentNet,635,858,true,true)})
 else put(second,858,[[205,'R$ '+current],[635,'R$ '+currentNet]],true)
 if(splitLabor){
  put(second,936,[[780,'Líquido de Mão de Obra']])
  paired(second,1000,925,'R$ 58,50','R$ 658,50',true,true)
 }
 if(deduction||dnc)put(second,858,[[405,'R$ '+(dnc?'250,00':deduction)]],true)
 if(splitPartnerSubtotal){
  paired(second,440,925,'R$ 20,00','R$ 60,00',true,true)
  put(second,919,[[280,'Peças pela Associação']])
 }
 if(mixedPartner){
  if(footerMode==='constant'||footerMode==='constant-split-label')put(second,868,[[440,'R$ 60,00']],true)
  else if(footerMode==='revised')paired(second,440,868,'R$ 27,00','R$ 60,00',true,true)
  else if(splitPartner){put(second,868,[[440,'R$ 60,00']],true);put(second,858,[[410,'Peças pela Associação']],true)}
  else put(second,858,[[303,'Peças pela Associação'],[440,'R$ 60,00']],true)
 }
 if(footerMode==='constant-split-label')put(second,845,[[405,'Peças pela Associação']],true)
 put(second,833,[[190,'Total Geral'],...(dnc?[[385,'Sem Cobertura (DNC)'] as [number,string]]:footerMode&&footerMode!=='constant-split-label'?[[405,'Peças pela Associação'] as [number,string]]:deduction?[[385,'Participação'] as [number,string]]:[]),[613,'Líquido Geral']],true)
 put(second,carryConclusion?44:783,[[20,'CONCLUSÃO']],true)
 const destination=carryConclusion?third:second
 conclusions.forEach((line,i)=>put(destination,(carryConclusion?920:756)-i*18,[[20,line]],true))
 if(carryConclusion){
  for(let i=0;i<12;i++)put(third,860-i*18,[[20,'Observação de ensaio '+(i+1)]])
  put(third,625,[[20,'Status do Orçamento: Em orçamentação | Relatório de ensaio']])
 }else if(distributed)put(second,670,[[20,'Status do Orçamento: Em orçamentação | Relatório de ensaio']])
 return pdfPages(carryConclusion?[page,second,third]:[page,second],950,1290)
}
