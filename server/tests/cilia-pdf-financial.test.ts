import test from 'node:test'
import assert from 'node:assert/strict'
import {readCiliaPdfFinancial} from '../cilia-pdf-financial.ts'
import {pdfSummaryLines} from './fixtures/cilia-preview.ts'

const parse=(lines=pdfSummaryLines())=>readCiliaPdfFinancial(lines.join('\n'))
const change=(from:string,to:string)=>pdfSummaryLines().map(l=>l.replace(from,to))
test('reads synthetic PDF totals and reconciles partner deduction separately from native revenue',()=>{
 const r=parse()
 assert.equal(r.state,'summary-verified',JSON.stringify(r.issues))
 assert.equal(r.page,1);assert.equal(r.adjustmentKind,'partner-parts')
 assert.deepEqual(r.values,{labor:'700.00',workshopParts:'100.00',partnerParts:'200.00',workshopGross:'125.00',workshopDiscount:'25.00',partnerGross:'250.00',partnerDiscount:'50.00',generalTotal:'1000.00',netTotal:'800.00',partnerIncluded:'200.00',uncoveredIncluded:null,adjustment:'200.00'})
})
test('accepts narrowly bounded heading or footer page carry, not unrelated next page',()=>{
 const lines=pdfSummaryLines()
 assert.equal(parse([lines[0]!,'\f',...lines.slice(1)]).state,'summary-verified')
 assert.equal(parse([...lines.slice(0,-2),'\f',...lines.slice(-2)]).state,'summary-verified')
 assert.equal(parse([...lines.slice(0,-2),'\f','Unrelated section',...lines.slice(-2)]).state,'review')
})
test('gross dash remains null and discounts are not inferred; absent addition is different from dash',()=>{
 const r=parse(change('R$ 125,00','-'))
 assert.equal(r.state,'summary-verified');assert.equal(r.values.workshopGross,null)
 const d=pdfSummaryLines();d[3]=d[3]!.replace('+ R$ 200,00','-')
 assert.equal(parse(d).state,'review')
 assert.equal(parse(d).values.partnerIncluded,null)
})
test('mismatches one cent in repeated total, net, gross discount or center subtotal fail closed',()=>{
 for(const [line,from,to,issue] of [
  [5,'R$ 1.000,00','R$ 1.000,01','general'],
  [9,'R$ 800,00','R$ 800,01','net'],
  [2,'R$ 125,00','R$ 125,01','workshop_discount'],
  [4,'R$ 100,00','R$ 100,01','workshop_parts'],
  [6,'R$ 50,00','R$ 50,01','partner_discount'],
  [9,'R$ 1.000,00','R$ 1.000,01','repeated_total']
 ] as const){
  const lines=pdfSummaryLines();lines[line]=lines[line]!.replace(from,to)
  const r=parse(lines)
  assert.equal(r.state,'review');assert.ok(r.issues.includes('PDF_SUMMARY_MISMATCH:'+issue),JSON.stringify(r.issues))
 }
})
test('explicit participation can yield a negative net; no false inference of partner deduction',()=>{
 const l=pdfSummaryLines()
 l[3]=l[3]!.slice(0,150)
 l[5]=l[5]!.replace('R$ 1.000,00','R$ 800,00')
 l[9]='                         R$ 800,00                                                  R$ 900,00                                                                      -R$ 100,00'
 l[10]='                         Total Geral                                                Participação                                                                   Líquido Geral'
 const r=parse(l)
 assert.equal(r.state,'summary-verified',JSON.stringify(r.issues));assert.equal(r.values.netTotal,'-100.00');assert.equal(r.adjustmentKind,'participation');assert.equal(r.values.partnerIncluded,null)
})
test('explicit DNC inclusion and deduction must agree',()=>{
 const l=pdfSummaryLines()
 l[3]=l[3]!.replace('Peças pela Associação','Sem Cobertura (DNC)')
 l[10]=l[10]!.replace('Peças pela Associação','Sem Cobertura (DNC)')
 const r=parse(l)
 assert.equal(r.state,'summary-verified',JSON.stringify(r.issues));assert.equal(r.adjustmentKind,'uncovered');assert.equal(r.values.uncoveredIncluded,'200.00')
})
test('overlapping, duplicated, malformed, unsupported or missing data is not certified',()=>{
 const summary=pdfSummaryLines()
 const samples=[
  [...summary.slice(0,5),summary[4]!,...summary.slice(5)],
  change('+ R$ 700,00','+ R$ 7.00,00'),
  change('+ R$ 700,00','+ R$ 700,00  R$ 1,00'),
  change('R$ 1.000,00','-'),
  change('R$ 800,00','-'),
  change('R$ 800,00','R$ 1234567890123,00'),
  change('R$ 800,00','R$ 800,00  R$ 800,00'),
  ['RESUMO GERAL',...summary],
  summary.slice(0,-2),
  summary.slice(1)
 ]
 for(const lines of samples)assert.notEqual(parse(lines).state,'summary-verified',JSON.stringify(lines))
 assert.equal(parse(change('R$ 800,00','-')).values.netTotal,null)
 assert.equal(parse(['R$ 800,00']).state,'unavailable')
})
test('summary reader accepts only bounded text and known office ligature in labels',()=>{
 assert.equal(parse(change('Oficina','O\uE053cina')).state,'summary-verified')
 assert.equal(readCiliaPdfFinancial('x'.repeat(2_000_001)).state,'unavailable')
 assert.equal(readCiliaPdfFinancial('x\n'.repeat(20_001)).state,'unavailable')
})
