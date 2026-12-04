import test from 'node:test'
import assert from 'node:assert/strict'
import {readCiliaPdfLayout,suggestCiliaPdfRow} from '../cilia-pdf-text.ts'

// Entirely synthetic text. These helpers express layout positions, not a
// customer budget, financial sample, or official export specification.
const field=(cells:readonly [number,string][])=>{
 let line=''
 for(const [pos,value] of cells){
  assert.ok(pos>=line.length,'synthetic columns must not overlap')
  line=line.padEnd(pos)+value
 }
 return line
}
const h=(typed=false)=>field([[0,'OPERAÇÕES'],[30,'QTD.'],[40,'CÓDIGO'],...(typed?[[52,'TIPO']] as [number,string][]:[]),[64,'TÍTULO'],[110,'FORNECIMENTO'],[130,'PREÇO'],[150,'DESCONTO'],[170,'PREÇO LÍQUIDO']])
const section='ITENS DO TIPO IMPACTO - ÁREA DE IMPACTO 1'
const total='Troca / R&I     Pintura     Reparação'
const doc=(...lines:string[])=>[section,h(),...lines,total].join('\n')
const row=(ops='T 1,25 P 0,00',qty='2',code='ZZTEST1',name='CAPÔ',supply='Oficina',gross='R$ 1.234,56',discount='5%',net='R$ 1.172,83')=>field([[0,ops],[30,qty],[40,code],[64,name],[110,supply],[130,gross],[150,discount],[170,net]])
const parseOne=(value:string)=>{
 const r=readCiliaPdfLayout(value)
 assert.equal(r.rows.length,1);assert.equal(r.unresolved.length,0)
 assert.equal(r.canWrite,false);assert.equal(r.requiresOperatorReview,true);assert.equal(r.financialIntegrity,'not-verified')
 return r.rows[0]!
}

test('reads observed operations, codes, exact decimal strings, and explicit discount unit without accounting guesses',()=>{
 const r=parseOne(doc(row()))
 assert.equal(r.name,'CAPÔ');assert.equal(r.quantity,'2');assert.equal(r.code,'ZZTEST1')
 assert.deepEqual(r.operations,[{kind:'T',hours:'1.25',rate:null,amount:null},{kind:'P',hours:'0.00',rate:null,amount:null}])
 assert.equal(r.grossPrice,'1234.56');assert.equal(r.netPrice,'1172.83')
 assert.deepEqual(r.discount,{raw:'5%',value:'5',unit:'percent'})
 assert.equal(r.typeKind,'unknown');assert.equal(r.rawFlags.troca,true);assert.equal(r.supplyKind,'workshop')
})
test('dash is missing, not zero; numeric discount without unit stays unconfirmed',()=>{
 const r=parseOne(doc(row('T -','1','','PEÇA DE TESTE','Associação','-','0,00','-')))
 assert.equal(r.code,null);assert.equal(r.operations[0]?.hours,null)
 assert.equal(r.grossPrice,null);assert.equal(r.netPrice,null);assert.equal(r.supplyKind,'partner')
 assert.equal(r.discount.unit,'unspecified');assert.equal(r.discount.value,'0.00')
 assert.ok(r.issues.includes('OPERATION_TIME_UNKNOWN'));assert.ok(r.issues.includes('DISCOUNT_UNIT_UNCONFIRMED'))
 const zero=parseOne(doc(row('R&I 0,00','1','ZZTEST2','PEÇA','Oficina','R$ 0,00','-','R$ 0,00')))
 assert.equal(zero.operations[0]?.hours,'0.00');assert.equal(zero.netPrice,'0.00');assert.equal(zero.rawFlags.troca,false)
})
test('preserves multi-line title, NOVA marker, optional source type and normalized ligature supplier',()=>{
 const r=parseOne([section,h(true),field([[64,'NOVA'],[76,'COMPONENTE']]),field([[0,'R 0,75'],[30,'1'],[40,'ZZTEST3'],[52,'PO'],[110,'Oﬁcina'],[130,'-'],[150,'-'],[170,'-']]),field([[76,'DE TESTE']]),total].join('\n'))
 assert.equal(r.name,'COMPONENTE DE TESTE');assert.equal(r.revisionMarker,'NOVA');assert.equal(r.sourceType,'PO');assert.equal(r.typeKind,'unknown');assert.equal(r.supplyKind,'workshop')
})
test('legacy revision prefix in the same title cell retains the source title and requires revision review',()=>{
 for(const marker of ['NOVA','EDITADA']){
  const title=marker+' LANTERNA TRASEIRA DIR'
  const actual=row('R&I 0,40','1','ZZTEST4',title,'Oficina','-','-','-')
  const r=parseOne(doc(actual))
  assert.equal(r.name,title);assert.equal(r.revisionMarker,marker)
  assert.ok(r.issues.includes('REVISION_MARKER_REVIEW'));assert.deepEqual(r.rawLines,[actual])
 }
 assert.equal(parseOne(doc(row('R 0,40','1','ZZTEST4','PEÇA NOVA DE TESTE'))).revisionMarker,null)
})
test('recognizes separately wrapped financial tail and small column drift',()=>{
 const r=parseOne(doc(field([[0,'R&I 0,40'],[28,'1'],[40,'ZZTEST4'],[64,'ITEM DEMO']]),field([[110,'Oficina'],[130,'-'],[150,'-'],[170,'-']])))
 assert.equal(r.name,'ITEM DEMO');assert.equal(r.code,'ZZTEST4');assert.equal(r.operations[0]?.kind,'RI')
})
test('accepts the narrowly recognized private-use supplier ligature, preserves the source cell',()=>{
 const supplier='O\uE053cina'
 const r=parseOne(doc(row('R&I 0,25','1','','ITEM SINTÉTICO',supplier,'-','-','-')))
 assert.equal(r.supply,supplier);assert.equal(r.supplyKind,'workshop')
 assert.equal(readCiliaPdfLayout(doc(row('P 1,00','1','','ITEM','O\uE054cina','-','-','-'))).rows.length,0)
})
test('recovers a narrowly scoped rescaled continuation without inventing code or specialty',()=>{
 const scaled=field([[0,'R 0,25 P 0,75'],[38,'1'],[77,'PEÇA SINTÉTICA'],[134,'Oficina'],[151,'-'],[170,'-'],[190,'-']])
 const r=readCiliaPdfLayout([section,h(),row(),'\f',scaled,total].join('\n'))
 assert.equal(r.rows.length,2);assert.equal(r.unresolved.length,0)
 const recovered=r.rows[1]!
 assert.equal(recovered.name,'PEÇA SINTÉTICA');assert.equal(recovered.code,null);assert.equal(recovered.removalKind,null)
 assert.equal(recovered.page,2);assert.ok(recovered.issues.includes('CONTINUATION_LAYOUT_REVIEW'));assert.deepEqual(recovered.rawLines,[scaled])
 // No rescaling in a regular table or with ambiguous extra column cells.
 assert.equal(readCiliaPdfLayout(doc(scaled)).rows.length,0)
 const ambiguous=field([[0,'R 0,25'],[38,'1'],[49,'CÓDIGO'],[77,'PEÇA SINTÉTICA'],[134,'Oficina'],[151,'-'],[170,'-'],[190,'-']])
 assert.equal(readCiliaPdfLayout([section,h(),row(),'\f',ambiguous,total].join('\n')).unresolved.length,1)
})
test('retains document sections and carries table until summary across a page break',()=>{
 const r=readCiliaPdfLayout([section,h(),row(),'\f',row('P 0,50','1','ZZTEST5'),total,'ITENS DO TIPO SEM COBERTURA (DNC) - ÁREA DE IMPACTO 2',h(),row(),total].join('\n'))
 assert.equal(r.rows.length,3);assert.equal(r.tables,2);assert.equal(r.unresolved.length,0)
 assert.deepEqual(r.rows.map(x=>[x.page,x.scope,x.area]),[[1,'IMPACTO','1'],[2,'IMPACTO','1'],[2,'SEM COBERTURA (DNC)','2']])
 assert.equal(new Set(r.rows.map(x=>x.id)).size,3)
 assert.ok(r.issues.includes('TABLE_CONTINUATION_REVIEW_PAGE_2'))
})
test('no operation is not an invented service or replacement',()=>{
 const r=parseOne(doc(row('','1','ZZTEST6','SERVIÇO DEMO')))
 assert.equal(r.operations.length,0);assert.equal(r.typeKind,'unknown');assert.equal(r.rawFlags.troca,false)
 assert.ok(r.issues.includes('MANUAL_OR_UNSPECIFIED_OPERATION_REVIEW'))
})
test('ambiguous blocks remain intact and are not suggested as parsed rows',()=>{
 const a=row(),b=row('P 0,40','1','ZZTEST7')
 const r=readCiliaPdfLayout(doc(a,b))
 assert.equal(r.rows.length,0);assert.deepEqual(r.unresolved[0]?.rawLines,[a,b]);assert.deepEqual(r.unresolved[0]?.issues,['MULTIPLE_QUANTITY_ANCHORS'])
})
test('unknown operation, supplier, malformed monetary values and incomplete row fail closed',()=>{
 for(const line of [row('X 2,00'),row('T 0,40','1','ZZTEST8','PEÇA','Outra origem'),row('T 0,40','1','ZZTEST8','PEÇA','Oficina','R$ 12.34,56'),field([[30,'1'],[64,'PEÇA']])]){
  const r=readCiliaPdfLayout(doc(line));assert.equal(r.rows.length,0);assert.equal(r.unresolved.length,1);assert.ok(r.issues.includes('UNRESOLVED_SOURCE_BLOCKS'))
 }
})
test('unsupported headers, missing table/summary and oversized input are not certified',()=>{
 assert.ok(readCiliaPdfLayout('texto sem tabela').issues.includes('NO_RECOGNIZED_ITEM_TABLE'))
 assert.ok(readCiliaPdfLayout('OPERAÇÕES   QTD.').issues.includes('UNSUPPORTED_TABLE_HEADER_PAGE_1'))
 assert.ok(readCiliaPdfLayout([section,h(),row()].join('\n')).issues.includes('TABLE_END_UNCONFIRMED'))
 assert.deepEqual(readCiliaPdfLayout('x'.repeat(2_000_001)).issues,['UNSUPPORTED_INPUT'])
})
test('shares existing XML dictionary suggestions with no write permission or synthetic operation amounts',()=>{
 const r=parseOne(doc(row('P 0,80','1','ZZTEST9','CAPÔ','Oficina','-','-','-')))
 const candidates=suggestCiliaPdfRow(r,[{id:'piece-synthetic',code:'capo',kind:'peca',name:'Capô',active:true}])
 assert.equal(candidates.piece.candidates[0]?.pieceId,'piece-synthetic')
 assert.equal(candidates.canWrite,false);assert.equal(candidates.operations[0]?.hours,'0.80');assert.equal(candidates.operations[0]?.amount,null)
 assert.equal(candidates.operations[0]?.requiresOperatorReview,true)
})
