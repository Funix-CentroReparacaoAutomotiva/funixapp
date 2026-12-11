import assert from 'node:assert/strict'
import test from 'node:test'
import {previewCiliaDocument} from '../cilia-preview.ts'
import {readCiliaPdfSource} from '../cilia-pdf-source.ts'
import {readCiliaPdfLayout} from '../cilia-pdf-text.ts'
import {readCiliaPdfFinancial} from '../cilia-pdf-financial.ts'
import {readCiliaPdfHourlyRates} from '../cilia-pdf-hourly.ts'
import {readCiliaPdfVehicle} from '../cilia-pdf-vehicle.ts'
import {isCiliaUncovered,requiresCiliaPdfCommercialReview} from '../../shared/cilia-pdf-source.ts'
import {projectCiliaValidation,ciliaScenarioBlockers} from '../cilia-validation.ts'
import {CiliaImportRepository,createCiliaImportSchema} from '../cilia-import.ts'
import {openDatabase} from '../database.ts'
import {ciliaBatchFixture} from './fixtures/cilia-batch.ts'
import {privateLayoutPdf} from './fixtures/cilia-private-layout.ts'
import {fieldsAt,pdf,pdfHourlyRateLines,pdfLines} from './fixtures/cilia-preview.ts'

const at={id:'qa',plate:'ZZZ0Z00',revision:0}
const read=(bytes:Buffer)=>previewCiliaDocument({format:'pdf',bytes,steering:'unknown'},[],at)
const casePdf=(options?:Parameters<typeof privateLayoutPdf>[0])=>read(privateLayoutPdf(options))

test('peça da oficina e serviço com código fecham em contribuições distintas mesmo com operações em traço',async()=>{
 const source=(await casePdf({codedWorkshop:true,dash:true})).pdfSource!
 assert.equal(source.reconciliation.total,'683.50',JSON.stringify(source.issues))
 assert.equal(source.contributions.covered.workshopParts,'25.00')
 assert.equal(source.contributions.covered.fixed,'352.50')
 assert.equal(source.reconciliation.undisclosedCharge,'verified-zero')
 assert.ok(source.items.filter(row=>row.fixed!==null).every(row=>row.type==='unknown'&&row.code!==null))
 assert.equal(source.parts.filter(row=>row.responsibility==='workshop').length,1)
 const contradiction=(await casePdf({codedWorkshop:true,dash:true,workshopPartNet:'24,99'})).pdfSource!
 assert.equal(contradiction.reconciliation.total,null)
 assert.ok(contradiction.issues.includes('PDF_SOURCE_WORKSHOP_PARTS_MISMATCH'))
 assert.equal(contradiction.items.filter(row=>row.fixed!==null).length,0)
})

test('DNC fecha separadamente, integra o geral uma vez e fica fora da proposta coberta',async()=>{
 const preview=await casePdf({dnc:true}),source=preview.pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.totals.net,'408.50')
 assert.equal(source.contributions.covered.total,'408.50')
 assert.equal(source.contributions.covered.fixed,'102.50')
 assert.equal(source.contributions.uncovered.total,'250.00')
 assert.equal(source.contributions.uncovered.fixed,'250.00')
 const combined=(await casePdf({dnc:true,combinedServices:true})).pdfSource!
 assert.equal(combined.totals.fixed,'352.50')
 assert.equal(combined.contributions.covered.fixed,'102.50')
 assert.equal(combined.reconciliation.total,'658.50')
 const db=openDatabase(':memory:')
 try{
  const f=ciliaBatchFixture(db)
  const result=projectCiliaValidation(preview,[],f.pricing.get(),{matches:[],learnableOperationIds:[],revision:0},{pieces:{},services:{}},{})
  assert.ok(result.pieces.flatMap(p=>p.services.flatMap(s=>s.rows)).every(row=>!isCiliaUncovered(row.scope)))
  assert.ok(ciliaScenarioBlockers(preview,result,null).some(reason=>reason.includes('sem cobertura')))
 }finally{db.close()}
 const conflict=(await casePdf({dnc:true,dncSubtotal:'249,99'})).pdfSource!
 assert.equal(conflict.reconciliation.total,null)
 assert.ok(conflict.issues.includes('PDF_SOURCE_COVERAGE_REVIEW'))
 assert.equal(conflict.contributions.uncovered.total,null)
})

test('desconto global da associação exige bruto unitário, quantidade, líquido, desconto e dedução',async()=>{
 const opts={mixedPartner:true,splitPartner:true,dash:true,partnerQuantity:2,partnerGross:'10,00',partnerGlobal:true,servicesLayout:'inline'} as const
 const source=(await casePdf(opts)).pdfSource!
 assert.equal(source.reconciliation.total,'718.50',JSON.stringify(source.issues))
 const discount=source.contributions.partnerDiscount!
 assert.deepEqual([discount.gross,discount.net,discount.discount],['68.00','60.00','8.00'])
 assert.equal(source.items.find(row=>row.id===discount.rowIds[0])?.price.discount.value,null)
 for(const patch of [{globalDiscount:'8,01'},{globalEvidence:false},{partnerQuantity:3},{partnerGross:'5,00'},{partnerDiscountCell:'190%'}] as const){
  const result=(await casePdf({...opts,...patch})).pdfSource!
  assert.equal(result.reconciliation.total,null)
  assert.equal(result.contributions.partnerDiscount,null)
 }
})

const line=(op:string,name:string,positions=[30,64,110,130,150,170])=>
 fieldsAt([[0,op],[positions[0]!,'1'],[positions[1]!,name],[positions[2]!,'Oficina'],[positions[3]!,'-'],[positions[4]!,'-'],[positions[5]!,'-']])
const footer=(amount:string)=>[
 fieldsAt([[25,'R$ '+amount],[100,'R$ '+amount]]),fieldsAt([[25,'Total Geral'],[100,'Líquido Geral']]),
]
test('a evidência do subtotal seleciona arredondamento exato por categoria, sem tolerância',async()=>{
 const rates=pdfHourlyRateLines()
 rates[1]=rates[1]!.replace('R$ 35,00/h','R$ 45,01/h').replace('R$ 50,00/h','R$ 30,01/h')
 const base=[...rates,...pdfLines().slice(0,4),...['R 0,50','R 0,50','R 0,50','R 0,50','R 74,00','P 1,50'].flatMap((op,i)=>[line(op,'Ensaio '+i),'']),
  'Troca / R&I     Pintura     Reparacao','RESUMO GERAL']
 const get=async(amount:string)=>(await read(pdf([...base,'Mão de obra horária: R$ '+amount,...footer(amount)]))).pdfSource!
 const source=await get('3.465,78')
 assert.equal(source.reconciliation.total,'3465.78',JSON.stringify(source.issues))
 assert.deepEqual(source.contributions.labor,{policy:'per-category',evidence:'hourly',byOperation:'3465.80',byCategory:'3465.78'})
 assert.equal(source.items[0]?.operations[0]?.amount,'22.51')
 assert.equal((await get('3.465,80')).contributions.labor.policy,'per-operation')
 const discrepancy=await get('3.465,79')
 assert.equal(discrepancy.reconciliation.total,null)
 assert.ok(discrepancy.issues.includes('PDF_SOURCE_HOURLY_MISMATCH'))
})

test('horas DNC são conciliadas no próprio escopo, fora da mão de obra coberta',async()=>{
 const layout=[
  ...pdfHourlyRateLines(),...pdfLines().slice(0,6),'Troca / R&I     Pintura     Reparacao',
  'ITENS DO TIPO SEM COBERTURA (DNC) - ÁREA DE IMPACTO 2',pdfLines()[2]!,'',
  line('R 1,00','Reparo sem cobertura'),'', 'Troca / R&I     Pintura     Reparacao','RESUMO GERAL',
  'Mão de obra horária: R$ 40,00','Sem Cobertura (DNC): R$ 35,00',
  fieldsAt([[25,'R$ 75,00'],[75,'R$ 35,00'],[125,'R$ 40,00']]),
  fieldsAt([[25,'Total Geral'],[75,'Sem Cobertura (DNC)'],[125,'Líquido Geral']]),
 ]
 const source=(await read(pdf(layout))).pdfSource!
 assert.equal(source.reconciliation.total,'75.00',JSON.stringify(source.issues))
 assert.equal(source.contributions.covered.hourly,'40.00')
 assert.equal(source.contributions.uncovered.hourly,'35.00')
 assert.equal(source.totals.net,'40.00')
})

test('rodapé de três colunas mantém ou revisa a dedução por evidência de coluna',async()=>{
 for(const footerMode of ['constant','constant-split-label','revised'] as const){
  const opts={mixedPartner:true,footerMode,splitPartnerSubtotal:footerMode==='revised',carryConclusion:true} as const
  const source=(await casePdf(opts)).pdfSource!
  assert.equal(source.reconciliation.total,'718.50',JSON.stringify(source.issues))
  assert.equal(source.totals.net,'658.50')
  assert.equal(source.totals.deduction,'60.00')
  assert.equal(source.revisions.filter(row=>row.page===2&&row.current.value==='60.00').length,footerMode==='revised'?2:0)
  assert.equal((await casePdf({...opts,strike:false})).pdfSource!.reconciliation.total,null)
 }
})

test('continuação com seis âncoras fecha apenas a conferência documental e rodapé vazio fica indisponível',async()=>{
 const base=[...pdfHourlyRateLines(),...pdfLines().slice(0,6)].join('\n')
 const inspect=(positions:number[])=>{
  const text=base+'\f'+[line('R 1,00','Peça de ensaio',positions),'Troca / R&I     Pintura     Reparacao',
   'RESUMO GERAL','Mão de obra horária: R$ 75,00',...footer('75,00')].join('\n')
  return readCiliaPdfSource({layout:text,original:text,revisions:[],review:[],issues:[]},readCiliaPdfLayout(text),
   readCiliaPdfHourlyRates(text),readCiliaPdfFinancial(text),readCiliaPdfVehicle(text))
 }
 const anchored=inspect([38,77,134,158,182,206])
 assert.equal(anchored.reconciliation.total,'75.00',JSON.stringify(anchored.issues))
 assert.equal(anchored.items.at(-1)?.continuation?.anchors,6)
 const uncertain=inspect([38,77,134,151,170,190])
 assert.equal(uncertain.reconciliation.total,null)
 assert.ok(uncertain.issues.includes('PDF_SOURCE_TABLE_REVIEW'))
 const empty=(await read(pdf(['RESUMO GERAL',fieldsAt([[25,'-'],[100,'-']]),fieldsAt([[25,'Total Geral'],[100,'Líquido Geral']])]))).pdfSource!
 assert.equal(empty.reconciliation.state,'unavailable')
 assert.equal(empty.totals.general,null)
 assert.equal(empty.totals.net,null)
 assert.equal(empty.items.length,0)
})

test('literal de vistoria fica sem autorização de reparo e negativa explícita bloqueia gravação',async()=>{
 for(const label of ['Não realizada','Vistoria Autorizada Final']){
  const source=(await casePdf({conclusions:['Tipo de Conclusão: '+label]})).pdfSource!
  assert.equal(source.authorization.state,'unknown')
  assert.equal(source.authorization.conclusions?.[0]?.value,label)
  assert.ok(source.issues.includes('PDF_IDENTITY_UNSUPPORTED:conclusion'))
  assert.ok(!source.issues.includes('PDF_IDENTITY_CONFLICT:authorization'))
  assert.equal(source.reconciliation.total,'658.50')
 }
 const document={format:'pdf' as const,bytes:privateLayoutPdf({servicesLayout:'dash',noHistory:true,conclusions:[
  'Tipo de Conclusão: Vistoria Autorizada Final',
  'Tipo de Conclusão: Reparo Não Autorizado | Motivo: Não autorizado',
 ]}),steering:'unknown' as const}
 const preview=await previewCiliaDocument(document,[],at)
 const denied=preview.pdfSource!
 assert.equal(denied.authorization.state,'not-authorized')
 assert.equal(denied.authorization.repairDenied,true)
 const conflict=(await casePdf({conclusions:[
  'Tipo de Conclusão: Autorizado',
  'Autorização: Reparo Não Autorizado',
 ]})).pdfSource!
 assert.equal(conflict.authorization.state,'unknown')
 assert.equal(conflict.authorization.repairDenied,true)
 const standard={...denied,revision:{...denied.revision,kind:'standard' as const}}
 assert.equal(requiresCiliaPdfCommercialReview(standard),true)
 const db=openDatabase(':memory:')
 try{
  createCiliaImportSchema(db)
  assert.throws(()=>new CiliaImportRepository(db).applyDocument({...preview,pdfSource:standard},document,{
   review:{evidenceSha256:preview.evidenceSha256,attendanceRevision:at.revision,vehicleReviewed:true,
    context:{catalogDigest:'',configurationRevision:0,settingsRevision:0},assignments:[],groups:[],components:[]},
   externalServicesReviewed:false,exclusions:[],independentGroupAnchors:[],commercialPartnerId:null,negotiateLabor:false,
  }),{code:'CILIA_APPLY_INVALID'})
  assert.equal(db.prepare('SELECT count(*) AS n FROM cilia_import_receipts').get()?.n,0)
 }finally{db.close()}
})
