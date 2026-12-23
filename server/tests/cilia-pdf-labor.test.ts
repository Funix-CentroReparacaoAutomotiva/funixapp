import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readCiliaPdfVehicle} from '../cilia-pdf-vehicle.ts'
import {reconcileCiliaPdfLabor} from '../cilia-pdf-labor.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {pdf,pdfReconciledLaborLines,pdfVehicleLines,upload} from './fixtures/cilia-preview.ts'
const poppler=existsSync('/usr/bin/pdftotext')&&existsSync('/usr/bin/pdfinfo')
const at={id:'qa',plate:'ZZZ0Z00',revision:1}
const read=(lines=pdfReconciledLaborLines())=>consultCiliaPreview(upload('pdf',pdf(lines)),[],at)
test('reads only unique aligned first-page vehicle plate; ambiguity, drift, arbitrary text and late page fail closed',()=>{
 const lines=pdfVehicleLines()
 assert.deepEqual(readCiliaPdfVehicle(lines.join('\n')),{state:'read',plate:'ZZZ0Z00',page:1,line:4,color:'BRANCA',chassis:'CHASSI QA'})
 const old=pdfVehicleLines('ABC-1234')
 assert.equal(readCiliaPdfVehicle(old.join('\n')).plate,'ABC1234')
 assert.equal(readCiliaPdfVehicle('QA ZZZ-0Z00').state,'unavailable')
 assert.equal(readCiliaPdfVehicle([...lines,'\f',...pdfVehicleLines('ABC-1234')].join('\n')).state,'review')
 assert.equal(readCiliaPdfVehicle(['\f',...lines].join('\n')).state,'review')
 assert.equal(readCiliaPdfVehicle([...lines,old.at(-1)!].join('\n')).state,'review')
 assert.equal(readCiliaPdfVehicle([...lines.slice(0,-1),' '+lines.at(-1)!].join('\n')).state,'review')
 assert.equal(readCiliaPdfVehicle(['ITENS DO TIPO IMPACTO - AREA DE IMPACTO 1',...lines].join('\n')).state,'review')
 assert.equal(readCiliaPdfVehicle([...lines.slice(0,-1),lines.at(-1)!.replace('ZZZ-0Z00','---')].join('\n')).plate,null)
})
test('binary PDF verifies plate and fully reconciles labor by exact arithmetic without granting XML financial integrity', {skip:!poppler},async()=>{
 const p=await read()
 assert.equal(p.pdfVehicle?.plate,'ZZZ0Z00');assert.equal(p.plateComparison,'match')
 assert.equal(p.identity,null);assert.equal(p.financialIntegrity,'not-verified');assert.equal(p.reportedTotals,null)
 assert.deepEqual(p.pdfLabor,{state:'verified',operationCount:1,pricedCount:1,reportedLabor:'40.00',knownLabor:'40',difference:'0',issues:[]})
 assert.equal(p.rows[0]!.operations[0]!.amount,null)
 const mismatch=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines())),[],{...at,plate:'ZZZ0Z01'})
 assert.equal(mismatch.plateComparison,'mismatch');assert.equal(mismatch.pdfLabor?.state,'verified')
 const unknown=await read(pdfReconciledLaborLines().slice(pdfVehicleLines().length));assert.equal(unknown.plateComparison,'unknown')
})
test('a subtotal that closes with undisclosed time is only partial evidence; a cent mismatch or unexpected scope blocks certification', {skip:!poppler},async()=>{
 const partial=await read(pdfReconciledLaborLines('ZZZ-0Z00','T - P 0,80'))
 assert.equal(partial.pdfLabor?.state,'partial-match');assert.equal(partial.pdfLabor?.pricedCount,1);assert.equal(partial.pdfLabor?.operationCount,2);assert.equal(partial.pdfLabor?.difference,'0');assert.equal(partial.rows[0]!.operations.find(o=>o.kind==='T')!.hours,null)
 const p=await read(pdfReconciledLaborLines('ZZZ-0Z00','P 0,80','40.01'))
 assert.equal(p.pdfLabor?.state,'review');assert.equal(p.pdfLabor?.difference,'0.01')
 const good=await read()
 for(const mutate of [
  (v:typeof good)=>{v.rows[0]!.scope='SEM COBERTURA (DNC)'},
  (v:typeof good)=>{v.rows[0]!.revisionMarker='NOVA'},
  (v:typeof good)=>{v.rows[0]!.quantity='2'},
  (v:typeof good)=>{v.issues.push('UNSUPPORTED_TABLE_HEADER_PAGE_2')},
  (v:typeof good)=>{v.rows[0]!.operations[0]!.rate='0'},
  (v:typeof good)=>{v.rows.push({...v.rows[0]!,id:'unknown',operations:[]})},
  (v:typeof good)=>{v.pdfFinancial!.adjustmentKind='uncovered'},
  (v:typeof good)=>{v.unresolved.push({page:1,line:1,scope:null,area:null,rawLines:['QA'],issues:['QA']})}
 ]){const v=structuredClone(good);mutate(v);assert.notEqual(reconcileCiliaPdfLabor(v).state,'verified')}
})

test('legacy inline revision cannot certify labor even when the subtotal reconciles', {skip:!poppler},async()=>{
 const p=await read(pdfReconciledLaborLines().map(line=>line.startsWith('P 0,80')?line.replace(/CAPÔ {5}/,'NOVA CAPÔ'):line))
 assert.equal(p.rows.length,1)
 assert.equal(p.rows[0]!.revisionMarker,'NOVA')
 assert.equal(p.pdfLabor?.difference,'0')
 assert.equal(p.pdfLabor?.state,'review')
 assert.ok(p.pdfLabor?.issues.includes('REVISION_REVIEW'))
})
