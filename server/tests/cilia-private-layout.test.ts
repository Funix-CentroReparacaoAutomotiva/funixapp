import assert from 'node:assert/strict'
import test from 'node:test'
import {previewCiliaDocument} from '../cilia-preview.ts'
import {privateLayoutPdf,privateLayoutTitles} from './fixtures/cilia-private-layout.ts'

const read=(options?:Parameters<typeof privateLayoutPdf>[0])=>previewCiliaDocument(
 {format:'pdf',bytes:privateLayoutPdf(options),steering:'unknown'},[],{id:'qa',plate:'ZZZ0Z00',revision:0},
)
test('complemento sintético com geometria da homologação privada',async()=>{
 const preview=await read(),source=preview.pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.totals.net,'658.50')
 assert.equal(source.totals.previous,'58.50')
 assert.equal(source.totals.difference,'600.00')
 assert.equal(source.reconciliation.hourly,'306.00')
 assert.equal(source.reconciliation.fixed,'352.50')
 assert.equal(source.reconciliation.hours,'6.80')
 assert.deepEqual(source.items.map(row=>row.title),privateLayoutTitles)
 assert.deepEqual(source.items.filter(row=>row.fixed!==null).map(row=>row.type),['unknown','unknown','unknown'])
 assert.equal(source.parts.length,2)
 assert.ok(source.parts.every(part=>part.responsibility==='partner'&&part.net===null))
 assert.equal(source.authorization.state,'not-authorized')
 assert.equal(source.authorization.evidence?.page,2)
 assert.equal(source.identity.status?.value,'Em orçamentação')
 assert.equal(source.identity.vehicle?.value,'Fiat Toro 2020/2021')
 assert.equal(source.identity.revision?.value,'2')
 assert.equal(source.identity.model,undefined)
 assert.equal(source.revisions.length,3)
 assert.equal(preview.canWrite,false)
})

test('rodapé revisado aceita redução e preserva a dedução do líquido',async()=>{
 const source=(await read({previous:'720,00',difference:'-61,50',deduction:'10,00',net:'648,50'})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.reconciliation.difference,'-61.50')
 assert.equal(source.totals.deduction,'10.00')
 assert.equal(source.totals.net,'648.50')
 assert.deepEqual(source.revisions.filter(r=>r.page===2).map(r=>r.current.value),['658.50','648.50'])
})

test('sem risco, com cobertura divergente ou sem subtotal fechado, mantém revisão',async()=>{
 for(const [options,issue] of [
  [{strike:false},'REVISION_VISUAL_AMBIGUOUS'],
  [{coverage:'SEM COBERTURA (DNC)'},'PDF_SOURCE_COVERAGE_REVIEW'],
  [{fixed:'352,49'},'PDF_SOURCE_FIXED_MISMATCH'],
  [{deduction:'10,00'},'PDF_SOURCE_NET_MISMATCH'],
 ] as const){
  const source=(await read(options)).pdfSource!
  assert.ok(source.issues.includes(issue),JSON.stringify(source.issues))
  assert.equal(source.reconciliation.state,'review')
  assert.equal(source.reconciliation.total,null)
  if('coverage' in options||'fixed' in options)assert.equal(source.items.filter(row=>row.fixed!==null).length,0)
 }
})

test('desconto correto preserva a atribuição financeira e desconto divergente a bloqueia',async()=>{
 const valid=(await read({discount:'50%'})).pdfSource!
 assert.equal(valid.reconciliation.total,'658.50',JSON.stringify(valid.issues))
 assert.deepEqual(valid.items.at(-1)?.price,{gross:'500.00',net:'250.00',discount:{raw:'50%',value:'50',unit:'percent'}})
 const conflict=(await read({discount:'49%'})).pdfSource!
 assert.equal(conflict.reconciliation.state,'review')
 assert.equal(conflict.items.at(-1)?.fixed,null)
})

test('valores horizontais concatenados e iguais em duas células preservam a coluna de origem',async()=>{
 const {resolveCiliaVisualRevisions}=await import('../cilia-pdf-visual.ts')
 const values=[
  {raw:'R$ 90,00',x:120,y:64,width:38,height:9,color:'#000000'},
  {raw:'R$ 63,00',x:158,y:64,width:38,height:9,color:'#ed600c'},
  {raw:'R$ 90,00',x:330,y:64,width:38,height:9,color:'#000000'},
  {raw:'R$ 63,00',x:368,y:64,width:38,height:9,color:'#ed600c'},
 ]
 const rect=(x:number)=>`<path fill="rgb(0%, 0%, 0%)" d="M ${x} 68 L ${x+38} 68 L ${x+38} 69 L ${x} 69 Z"/>`
 const svg=new Map([[1,rect(120)+rect(330)]])
 const original='Total     R$90,00R$63,00          R$90,00R$63,00'
 const result=resolveCiliaVisualRevisions(original,new Map([[1,values]]),svg)
 assert.equal(result.revisions.length,2)
 assert.deepEqual(result.revisions.map(r=>[r.column,r.previous.x,r.current.x]),[[10,120,158],[34,330,368]])
 assert.equal(result.issues.length,0)
 const incomplete=resolveCiliaVisualRevisions(original.replace(/R\$90,00R\$63,00$/,'R$ 63,00'),new Map([[1,values]]),svg)
 assert.ok(incomplete.issues.includes('REVISION_LAYOUT_AMBIGUOUS'))
 assert.equal(incomplete.revisions.length,0)
 assert.equal(incomplete.review[0]?.reason,'REVISION_LAYOUT_AMBIGUOUS')
})

test('subtotal percentual exige a célula da linha seguinte e preserva a evidência',async()=>{
 const source=(await read()).pdfSource!
 assert.equal(source.totals.fixed,'352.50')
 assert.deepEqual(source.totalEvidence.fixed?.map(cell=>[cell.page,cell.value]),[[1,'R$ 352,50']])
 const offColumn=(await read({fixedColumn:450})).pdfSource!
 assert.equal(offColumn.totals.fixed,null)
 assert.equal(offColumn.reconciliation.total,null)
 assert.ok(offColumn.issues.includes('PDF_SOURCE_TOTAL_REVIEW:fixed'))
 assert.equal(offColumn.items.filter(row=>row.fixed!==null).length,0)
})

test('conclusões incompatíveis ou ambíguas deixam a autorização desconhecida',async()=>{
 for(const conclusions of [
  ['Tipo de Conclusão: Não autorizado','Tipo de Conclusão: Autorizado'],
  ['Tipo de Conclusão: Autorizado | Motivo: Não autorizado'],
  ['Tipo de Conclusão: Autorizado / Não autorizado'],
  ['Tipo de Conclusão: Autorizado | Tipo de Conclusão: Não autorizado'],
 ]){
  const source=(await read({conclusions})).pdfSource!
  assert.equal(source.authorization.state,'unknown')
  assert.equal(source.authorization.evidence,null)
  assert.ok(source.issues.includes('PDF_IDENTITY_CONFLICT:authorization'))
  assert.equal(source.identity.status?.value,'Em orçamentação')
 }
 const withoutDecision=(await read({conclusions:['Motivo: Não autorizado']})).pdfSource!
 assert.equal(withoutDecision.authorization.state,'unknown')
 assert.equal(withoutDecision.authorization.evidence,null)
})

test('sem título válido os metadados do orçamento não inventam veículo ou modelo',async()=>{
 for(const vehicleTitle of ['', 'Relatório Operacional 2021','Fiat Toro']){
  const source=(await read({vehicleTitle})).pdfSource!
  assert.equal(source.identity.vehicle,undefined)
  assert.equal(source.identity.model,undefined)
  assert.equal(source.identity.number?.value,'QA-ORC')
 }
})


test('metadados distribuídos, serviços com código e revisão vertical alinhada à esquerda',async()=>{
 const source=(await read({distributed:true})).pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.totals.difference,null)
 assert.equal(source.reconciliation.difference,'600.00')
 assert.equal(source.totals.fixed,'352.50')
 assert.equal(source.reconciliation.fixed,'352.50')
 assert.deepEqual(source.items.slice(-3).map(row=>[row.code,row.type,row.fixed]),[
  ['QA-F1','unknown','22.50'],['QA-F2','unknown','80.00'],['QA-F3','unknown','250.00'],
 ])
 assert.equal(source.identity.vehicle?.value,'PICKUP (2018 A 2022) ENSAIO 2021')
 assert.equal(source.identity.partner?.value,'Associação QA')
 assert.equal(source.identity.event?.value,'QA-EVT')
 assert.equal(source.identity.number?.value,'QA-ORC')
 assert.equal(source.identity.status?.value,'Em orçamentação')
 assert.equal(source.authorization.state,'not-authorized')
 assert.equal(source.identity.model,undefined)
 const noStrike=(await read({distributed:true,strike:false})).pdfSource!
 assert.equal(noStrike.reconciliation.state,'review')
 assert.equal(noStrike.reconciliation.total,null)
 const partsConflict=(await read({distributed:true,workshopParts:'1,00'})).pdfSource!
 assert.equal(partsConflict.reconciliation.state,'review')
 assert.equal(partsConflict.items.filter(row=>row.fixed!==null).length,0)
})
