import test from 'node:test'
import assert from 'node:assert/strict'
import {previewCiliaDocument} from '../cilia-preview.ts'
import {ciliaComplementPdf,toroTitles} from './fixtures/cilia-complement.ts'

const read=(options?:Parameters<typeof ciliaComplementPdf>[0])=>previewCiliaDocument(
 {format:'pdf',bytes:ciliaComplementPdf(options),steering:'unknown'},[],{id:'qa',revision:0,plate:'ZZZ0Z00'},
)

test('Issue #481: Fiat Toro sintética, PDF nativo de duas páginas',async()=>{
 const result=await read(),source=result.pdfSource
 assert.ok(source)
 assert.equal(source.reconciliation.state,'reconciled')
 assert.equal(source.reconciliation.total,'658.50')
 assert.equal(source.totals.net,'658.50')
 assert.equal(source.totals.previous,'58.50')
 assert.equal(source.totals.difference,'600.00')
 assert.equal(source.reconciliation.hours,'6.80')
 assert.deepEqual(source.items.map(row=>row.title),toroTitles)
 assert.deepEqual(source.items.map(row=>row.amount),['13.50','45.00','90.00','22.50','135.00','22.50','80.00','250.00'])
 assert.equal(source.items.filter(row=>row.fixed!==null).length,3)
 assert.deepEqual(source.parts.map(part=>[part.code,part.supplier,part.quantity,part.net]),[
  ['QA-TORO-1','Associação','1',null],['QA-TORO-2','Associação','1',null],
 ])
 assert.equal(source.identity.vehicle?.value,'Fiat Toro')
 assert.equal(source.identity.plate?.value,'ZZZ0Z00')
 assert.equal(source.identity.partner?.value,'Associação QA')
 assert.equal(source.identity.event?.value,'QA-EVT-481')
 assert.equal(source.identity.number?.value,'QA-ORC-481')
 assert.equal(source.identity.revision?.value,'2')
 assert.equal(source.identity.status?.value,'Em orçamentação')
 assert.equal(source.authorization.state,'not-authorized')
 assert.equal(source.authorization.evidence?.value,'Não autorizado')
 assert.equal(source.revisions[0]?.previous.struck,true)
 assert.notEqual(source.revisions[0]?.current.color,source.revisions[0]?.previous.color)
 assert.equal(result.canWrite,false)
})

test('vehicle and model are independent identity evidence, including on the same line',async()=>{
 for(const vehicleMetadata of [
  ['Veículo: Fiat Toro','Modelo: Toro Volcano 2.0 Diesel'],
  ['Veículo: Fiat Toro    Modelo: Toro Volcano 2.0 Diesel'],
 ]){
  const source=(await read({vehicleMetadata})).pdfSource!
  assert.equal(source.identity.vehicle?.value,'Fiat Toro')
  assert.equal(source.identity.model?.value,'Toro Volcano 2.0 Diesel')
  assert.equal(source.identity.vehicle?.page,1)
  assert.equal(source.identity.model?.page,1)
  assert.ok(source.identity.model!.line>=source.identity.vehicle!.line)
  assert.ok(!source.issues.some(issue=>issue.startsWith('PDF_IDENTITY_CONFLICT:')))
  assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
  assert.equal(source.authorization.state,'not-authorized')
 }
})

test('a model alone does not invent a vehicle label; conflicting models stay unresolved',async()=>{
 const only=(await read({vehicleMetadata:['Modelo: Toro Volcano 2.0 Diesel']})).pdfSource!
 assert.equal(only.identity.vehicle,undefined)
 assert.equal(only.identity.model?.value,'Toro Volcano 2.0 Diesel')
 assert.equal(only.reconciliation.total,'658.50',JSON.stringify(only.issues))
 const conflict=(await read({vehicleMetadata:['Veículo: Fiat Toro','Modelo: Toro Volcano','Modelo: Toro Freedom']})).pdfSource!
 assert.equal(conflict.identity.vehicle?.value,'Fiat Toro')
 assert.equal(conflict.identity.model,undefined)
 assert.ok(conflict.issues.includes('PDF_IDENTITY_CONFLICT:model'))
 assert.ok(!conflict.issues.includes('PDF_IDENTITY_CONFLICT:vehicle'))
 assert.equal(conflict.reconciliation.total,'658.50',JSON.stringify(conflict.issues))
 assert.equal(conflict.authorization.state,'not-authorized')
})

test('real horizontal overlap and a second revised cell retain both original and effective values',async()=>{
 const source=(await read({offset:20,fixedRevision:true})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.items.at(-1)?.fixed,'250.00')
 assert.deepEqual(source.revisions.map(revision=>[revision.previous.value,revision.current.value]),[
  ['100.00','250.00'],['58.50','658.50'],
 ])
})

test('revision may reduce the total, independent of numeric order',async()=>{
 const source=(await read({previous:'720,00',difference:'-61,50',offset:20,inlineMetadata:true})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.totals.previous,'720.00')
 assert.equal(source.totals.difference,'-61.50')
 assert.equal(source.identity.revision?.value,'2')
 assert.equal(source.authorization.state,'not-authorized')
})

test('explicit previous/current fields and a Services section work without revision coloring',async()=>{
 const source=(await read({separateRevisionValues:true,omitDifference:true,servicesSection:true,combinedStatus:true})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.revisions.length,0)
 assert.equal(source.totals.difference,null)
 assert.equal(source.reconciliation.difference,'600.00')
 assert.equal(source.items.filter(row=>row.type==='service').length,3)
 assert.equal(source.authorization.state,'not-authorized')
})

test('reconciliation distinguishes the updated total from participation and net',async()=>{
 const source=(await read({participation:'700,00',net:'-41,50',fixedDiscount:'50%'})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.totals.deduction,'700.00')
 assert.equal(source.totals.net,'-41.50')
})

test('visual ambiguity, stale or inconsistent footer, hours and fixed prices remain reviewable',async()=>{
 for(const [options,expected] of [
  [{strike:false},'REVISION_VISUAL_AMBIGUOUS'],
  [{orange:false},'PDF_SOURCE_TOTAL_REVIEW:current'],
  [{thirdRevision:true},'REVISION_VISUAL_AMBIGUOUS'],
  [{conflictingRevision:true},'PDF_SOURCE_TOTAL_REVIEW:current'],
  [{staleFooter:true},'PDF_SOURCE_TOTAL_CONFLICT'],
  [{difference:'599,99'},'PDF_SOURCE_REVISION_REVIEW'],
  [{net:'658,49'},'PDF_SOURCE_NET_MISMATCH'],
  [{participation:'10,00',net:'658,50'},'PDF_SOURCE_NET_MISMATCH'],
  [{wrongHours:true},'PDF_SOURCE_HOURS_MISMATCH'],
  [{fixed:'249,99'},'PDF_SOURCE_FIXED_MISMATCH'],
  [{fixedDiscount:'49%'},'PDF_SOURCE_ITEM_DISCOUNT_REVIEW'],
 ] as const){
  const source=(await read(options)).pdfSource!
  assert.equal(source.reconciliation.state,'review',JSON.stringify({options,source:source.issues}))
  assert.equal(source.reconciliation.total,null)
  assert.ok(source.issues.includes(expected),JSON.stringify({options,expected,issues:source.issues}))
 }
})

test('overlap can split both currency symbols from their numeric parts',async()=>{
 const {resolveCiliaVisualRevisions}=await import('../cilia-pdf-visual.ts')
 const amounts=new Map([[1,[
  {raw:'R$ 87,00',x:220,y:44,width:48,height:8,color:'#000000'},
  {raw:'R$ 63,00',x:240,y:44,width:48,height:8,color:'#ed600c'},
 ]]])
 const strokes=new Map([[1,'<path fill="none" stroke="#000000" stroke-width="0.65" d="M 220 47 L 268 47 "/>']])
 const layout='Total vigente:                       R$ R$\n                                        87,00\n                                           63,00'
 const result=resolveCiliaVisualRevisions(layout,amounts,strokes)
 assert.deepEqual(result.issues,[])
 assert.match(result.layout,/Total vigente:\s+R\$ 63,00/)
 assert.deepEqual(result.revisions[0]?.rawLines,layout.split('\n'))
 const conflict=resolveCiliaVisualRevisions(layout.replace('87,00','88,00'),amounts,strokes)
 assert.deepEqual(conflict.issues,['REVISION_LAYOUT_AMBIGUOUS'])
 assert.equal(conflict.revisions.length,0)
})
