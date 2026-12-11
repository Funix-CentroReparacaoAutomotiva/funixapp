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

test('traços conciliam apenas o agregado quando o subtotal independente fecha',async()=>{
 const result=await read({dash:true}),source=result.pdfSource!
 assert.equal(source.reconciliation.total,'658.50',JSON.stringify(source.issues))
 assert.equal(source.reconciliation.hours,null)
 assert.equal(source.reconciliation.knownHours,'6.80')
 assert.equal(source.reconciliation.hoursState,'partial')
 assert.equal(source.reconciliation.undisclosedOperations,2)
 assert.equal(source.reconciliation.undisclosedCharge,'verified-zero')
 assert.deepEqual(source.items.flatMap(row=>row.operations.filter(op=>op.hours===null).map(op=>[op.kind,op.hours,op.amount])),
  [['T',null,null],['RI',null,null]])
 assert.notEqual(result.pdfLabor?.state,'verified')
 assert.equal(result.canWrite,false)

 for(const options of [{omitHourly:true},{fixed:'352,49'},{coverage:'SEM COBERTURA (DNC)'},{discount:'49%'}] as const){
  const review=(await read({dash:true,...options})).pdfSource!
  assert.equal(review.reconciliation.undisclosedCharge,'review')
  assert.equal(review.reconciliation.total,null)
 }
})

test('Serviços com traço ou com subtotal distante preserva a declaração impressa',async()=>{
 const dash=(await read({servicesLayout:'dash'})).pdfSource!
 assert.equal(dash.totals.fixed,null)
 assert.equal(dash.totalEvidence.fixed?.[0]?.value,'-')
 assert.equal(dash.reconciliation.fixed,'0.00')
 assert.equal(dash.reconciliation.total,'306.00')
 const uncertain=(await read({servicesLayout:'dash',omitHourly:true})).pdfSource!
 assert.equal(uncertain.reconciliation.total,null)
 const distant=(await read({servicesLayout:'inline'})).pdfSource!
 assert.equal(distant.totals.fixed,'352.50')
 assert.equal(distant.reconciliation.total,'658.50')
})

test('revisão marcada com valor vigente conciliado e sem delta histórico',async()=>{
 const result=await read({noHistory:true}),source=result.pdfSource!
 assert.equal(source.revision.kind,'revision')
 assert.equal(source.revision.history,'unavailable')
 assert.equal(source.reconciliation.total,'658.50')
 assert.equal(source.totals.previous,null)
 assert.equal(source.totals.difference,null)
 assert.equal(source.reconciliation.difference,null)
 assert.equal(source.revisions.length,0)
 assert.ok(source.items.some(row=>row.revisionMarker==='EDITADA'))
 assert.equal(result.canWrite,false)
 const highlighted=(await read({noHistory:true,highlightCurrent:true})).pdfSource!
 assert.equal(highlighted.reconciliation.total,'658.50')
 assert.equal(highlighted.revision.history,'unavailable')
 assert.ok(highlighted.revisionReview?.some(candidate=>candidate.reason==='REVISION_VISUAL_UNPAIRED'))
})

test('conclusão continua na terceira página e respeita os limites da seção',async()=>{
 const authorized=(await read({carryConclusion:true,conclusions:['Tipo de Conclusão: Autorizado | Motivo: Autorizado']})).pdfSource!
 assert.equal(authorized.authorization.state,'authorized')
 assert.equal(authorized.authorization.evidence?.page,3)
 assert.equal(authorized.identity.status?.page,3)
 assert.ok(authorized.identity.status!.line>10)
 const conflicting=(await read({carryConclusion:true,conclusions:['Tipo de Conclusão: Autorizado','Tipo de Conclusão: Não autorizado']})).pdfSource!
 assert.equal(conflicting.authorization.state,'unknown')
 const outside=(await read({carryConclusion:true,conclusions:['OBSERVAÇÕES','Tipo de Conclusão: Autorizado']})).pdfSource!
 assert.equal(outside.authorization.state,'unknown')
 const afterBoundary=(await read({carryConclusion:true,conclusions:['Tipo de Conclusão: Autorizado','OBSERVAÇÕES','Tipo de Conclusão: Não autorizado']})).pdfSource!
 assert.equal(afterBoundary.authorization.state,'authorized')
})

test('rodapé misto da associação preserva a dedução e o risco das colunas laterais',async()=>{
 const source=(await read({mixedPartner:true,carryConclusion:true,servicesLayout:'inline'})).pdfSource!
 assert.equal(source.reconciliation.total,'718.50',JSON.stringify(source.issues))
 assert.equal(source.totals.net,'658.50')
 assert.equal(source.totals.deduction,'60.00')
 assert.equal(source.totals.partnerIncluded,'60.00')
 assert.equal(source.totalEvidence.deduction?.[0]?.page,2)
 assert.deepEqual(source.revisions.filter(revision=>revision.page===2).map(revision=>[
  revision.previous.struck,revision.current.value,
 ]),[[true,'718.50'],[true,'658.50']])
 const unstruck=(await read({mixedPartner:true,strike:false})).pdfSource!
 assert.equal(unstruck.reconciliation.total,null)
})

test('uma coluna monetária vizinha sem risco não concorre com a revisão vertical',async()=>{
 const {resolveCiliaVisualRevisions}=await import('../cilia-pdf-visual.ts')
 const layout='     R$ 90,00\n     R$ 63,00   R$ 26,00'
 const amounts=new Map([[1,[
  {raw:'R$ 90,00',x:120,y:44,width:38,height:9,color:'#000000'},
  {raw:'R$ 63,00',x:120,y:54,width:38,height:9,color:'#ed600c'},
  {raw:'R$ 26,00',x:166,y:54,width:38,height:9,color:'#000000'},
 ]]])
 const svg=new Map([[1,'<path fill="rgb(0%, 0%, 0%)" d="M 120 48 L 158 48 L 158 49 L 120 49 Z"/>']])
 const result=resolveCiliaVisualRevisions(layout,amounts,svg)
 assert.deepEqual(result.issues,[])
 assert.equal(result.revisions[0]?.previous.value,'90.00')
 assert.match(result.layout,/R\$ 63,00\s+R\$ 26,00/)
 assert.equal(resolveCiliaVisualRevisions(layout,amounts,new Map([[1,'']])).revisions.length,0)
})


test('risco preto com escala e translação preserva o vínculo em coordenadas da página',async()=>{
 const {resolveCiliaVisualRevisions}=await import('../cilia-pdf-visual.ts')
 const layout='     R$ 90,00\n  Rótulo de ensaio\n     R$ 63,00'
 const amounts=new Map([[1,[
  {raw:'R$ 90,00',x:120,y:44,width:38,height:9,color:'#000000'},
  {raw:'R$ 63,00',x:120,y:54,width:38,height:9,color:'#ed600c'},
 ]]])
 const path='<path fill="none" stroke="rgb(0%, 0%, 0%)" stroke-width="2" d="M 220 76 L 296 76" transform="matrix(0.5, 0, 0, 0.5, 10, 10)"/>'
 const result=resolveCiliaVisualRevisions(layout,amounts,new Map([[1,path]]))
 assert.deepEqual(result.issues,[])
 assert.equal(result.revisions[0]?.previous.value,'90.00')
 assert.equal(result.revisions[0]?.line,3)
 for(const invalid of [path.replace('0.5, 0, 0, 0.5','0.5, 0.2, 0, 0.5'),path.replace('rgb(0%, 0%, 0%)','rgb(100%, 0%, 0%)'),path.replace('stroke-width="2"','stroke-width="20"')]){
  assert.equal(resolveCiliaVisualRevisions(layout,amounts,new Map([[1,invalid]])).revisions.length,0)
 }
})

test('dedução em linha anterior e quantidade de peça fornecida sem horas individuais',async()=>{
 const options={mixedPartner:true,splitPartner:true,dash:true,partnerQuantity:2,servicesLayout:'inline'} as const
 const result=await read(options),source=result.pdfSource!
 assert.equal(source.reconciliation.total,'718.50',JSON.stringify(source.issues))
 assert.equal(source.totals.net,'658.50')
 assert.equal(source.totals.deduction,'60.00')
 assert.equal(source.reconciliation.undisclosedCharge,'verified-zero')
 assert.equal(source.parts[0]?.quantity,'2')
 assert.equal(source.items[0]?.operations[0]?.hours,null)
 assert.equal(source.items[0]?.operations[0]?.amount,null)
 assert.equal(result.canWrite,false)
 const badPrice=(await read({...options,partnerGross:'5,00'})).pdfSource!
 assert.equal(badPrice.reconciliation.total,null)
 assert.ok(badPrice.issues.includes('PDF_SOURCE_PARTNER_TOTAL_REVIEW'))
 const noStrike=(await read({...options,strike:false})).pdfSource!
 assert.equal(noStrike.reconciliation.total,null)
})


test('subtotal de mão de obra com rótulo separado e par riscado comprova a cobrança agregada',async()=>{
 const options={mixedPartner:true,splitPartner:true,dash:true,partnerQuantity:2,servicesLayout:'inline',omitHourly:true,splitLabor:true} as const
 const source=(await read(options)).pdfSource!
 assert.equal(source.totals.labor,'658.50',JSON.stringify(source.issues))
 assert.equal(source.reconciliation.total,'718.50',JSON.stringify(source.issues))
 assert.equal(source.reconciliation.undisclosedCharge,'verified-zero')
 const withoutEvidence=(await read({...options,splitLabor:false})).pdfSource!
 assert.equal(withoutEvidence.reconciliation.total,null)
})
