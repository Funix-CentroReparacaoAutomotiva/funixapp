import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readCiliaPdfHourlyRates} from '../cilia-pdf-hourly.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaHourlyAmount,ciliaHourlyReferenceRates,summarizeCiliaHourlyReference} from '../../shared/cilia-hourly.ts'
import {pdf,pdfLines,pdfHourlyRateLines,xml,upload} from './fixtures/cilia-preview.ts'
const parse=(lines:string[])=>readCiliaPdfHourlyRates(lines.join('\n'))
const header=pdfHourlyRateLines()
const attendance={id:'qa',plate:'ZZZ0Z00',revision:1}

test('PDF hourly header identifies explicit columns and exact monetary rates, not party or total',()=>{
 const p=parse(header)
 assert.deepEqual(p,{state:'read',page:1,paintType:'Comum',rates:{assembly:'40.00',repair:'35.00',paint:'50.00'},issues:[]})
 const newRates=header.map(l=>l.replace('Pintura (Comum)','Pintura (Metálica)').replace('R$ 40,00/h','R$  0,00/h'))
 assert.equal(parse(newRates).state,'review') // split-cell rate is not accepted as evidence
 const metallic=header.map(l=>l.replace('Pintura (Comum)','Pintura (Metálica)'))
 assert.equal(parse(metallic).paintType,'Metálica')
 assert.equal(parse(header.map(l=>l.replace('R$ 40,00/h','R$ 00,00/h'))).rates.assembly,'00.00')
})
test('PDF hourly reader rejects duplicate, shifted, malformed, reversed and cross-page headers',()=>{
 for(const lines of [
  [...header,...header],
  [header[0]!,header[1]!.replace('R$ 35,00/h',' R$ 35,00/h')],
  [header[0]!,header[1]!.replace('R$ 35,00/h','R$ 3,500/h')],
  [header[0]!.replace('Reparação','Mão de obra'),header[1]!],
  [header[0]!,'\f',header[1]!],
  ['\f',...header],
  [header[0]!,header[1]!.replace('R$ 50,00/h','-')],
  [...header,'R$ 20,00/h'],
 ]){
  const p=parse(lines);assert.equal(p.state,'review');assert.deepEqual(p.rates,{assembly:null,repair:null,paint:null})
 }
 assert.equal(parse(['R$ 800,00']).state,'unavailable')
})
test('binary PDF rate propagation keeps per-operation net amount and financial certification unavailable',{skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf([...header,...pdfLines()])),[],attendance)
 assert.equal(p.pdfHourlyRates?.state,'read')
 const op=p.rows[0]!.operations[0]!
 assert.equal(op.rate,'50.00');assert.equal(op.amount,null);assert.equal(p.financialIntegrity,'not-verified');assert.equal(p.reportedTotals,null)
 const r=summarizeCiliaHourlyReference(p)
 assert.equal(r.eligible,1);assert.equal(r.sourceAmount,'40');assert.equal(r.sourceCount,1)
 assert.equal(p.rows[0]!.piece.candidates.length,0) // commercial preview is independent of native identity
})
test('hourly arithmetic is exact, excludes absent or zero time and ambiguous item-quantity math',async()=>{
 const p=await consultCiliaPreview(upload('xml',xml()),[],attendance),row=p.rows[0]!,op=row.operations[0]!
 const duplicate=(id:string)=>({...structuredClone(row),id,operations:[{...op,sourceId:id+':op'}]})
 const absent=duplicate('missing');absent.operations[0]!.hours=null
 const zero=duplicate('zero');zero.operations[0]!.hours='0'
 const quantity=duplicate('multiple');quantity.quantity='2'
 const manual=duplicate('manual');manual.operations[0]!.kind='manual'
 const coverage=duplicate('coverage');coverage.scope='Sem cobertura'
 const paint=duplicate('paint');paint.operations[0]!.kind='P';paint.operations[0]!.rate='50';paint.operations[0]!.hours='0.25'
 const unknownRate=duplicate('no-rate');unknownRate.operations[0]!.rate=null
 p.rows.push(absent,zero,quantity,manual,coverage,paint,unknownRate)
 const before=JSON.stringify(p),r=summarizeCiliaHourlyReference(p)
 assert.equal(r.eligible,3);assert.equal(r.pending,5);assert.equal(r.sourceCount,2)
 assert.equal(r.sourceAmount,'92.5')
 assert.equal(r.hours,'4.25');assert.equal(JSON.stringify(p),before)
 assert.equal(ciliaHourlyReferenceRates(p).assembly,'40')
 assert.equal(ciliaHourlyAmount('0.333333','1.000001'),'0.333333333333')
 assert.equal(ciliaHourlyAmount('0.0000001','40'),null)
 assert.equal(ciliaHourlyAmount(null,'40'),null)
})

test('three commercial service identities group original hours by existing FUNIX piece without dimension or specialty',async()=>{
 const {CILIA_HOURLY_NATIVE_SERVICES,initialCiliaHourlyPieces,groupCiliaHourly}=await import('../../shared/cilia-hourly.ts')
 const base=await consultCiliaPreview(upload('xml',xml()),[],attendance)
 const row=base.rows[0]!,original=row.operations[0]!
 const piece={pieceId:'native-hood',code:'capo',name:'Capô'}
 row.piece={state:'candidate',candidates:[piece],issues:[]}
 row.operations=[{...original,kind:'T',hours:'1.1',rate:'40'}]
 const copy=(id:string,kind:typeof original.kind,hours:string|null,rate:string)=>({...structuredClone(row),id,operations:[{...original,sourceId:id+':op',kind,hours,rate}]})
 const guide=copy('guide','RI','0.3','40');guide.piece={state:'review',candidates:[piece],issues:['GROUP_SCOPE_REVIEW']}
 const repair=copy('repair','R','2','30'),paint=copy('paint','P','1.5','50'),unknown=copy('unknown','T','0.4','40')
 unknown.piece={state:'unmapped',candidates:[],issues:['UNKNOWN_TITLE']}
 base.rows.push(guide,repair,paint,unknown)
 const p={...base,reviewContext:{catalogDigest:'0'.repeat(64),configurationRevision:1,settingsRevision:1},reviewCatalog:{pieces:[{id:piece.pieceId,code:piece.code,name:piece.name}],services:Object.entries(CILIA_HOURLY_NATIVE_SERVICES).map(([k,id])=>({id,name:k,dimensions:[]}))},dictionary:{revision:0,matches:[],learnableOperationIds:[]}}
 const assigned=initialCiliaHourlyPieces(p)
 assert.equal(assigned.guide,piece.pieceId);assert.equal(assigned.unknown,'')
 const before=JSON.stringify(p),out=groupCiliaHourly(p,assigned)
 assert.equal(out.grouped,4);assert.equal(out.eligible,5);assert.equal(out.groups.length,3)
 assert.equal(out.pending[0]!.reason,'piece-unassigned')
 const montage=out.groups.find(g=>g.category==='assembly')!
 assert.equal(montage.serviceId,CILIA_HOURLY_NATIVE_SERVICES.assembly);assert.equal(montage.hours,'1.4');assert.equal(montage.sourceAmount,'56')
 assert.equal(montage.operationIds.length,2);assert.equal(montage.rowIds.length,2);assert.equal(montage.reviewRows,1)
 assert.equal(out.groups.find(g=>g.category==='repair')!.serviceId,CILIA_HOURLY_NATIVE_SERVICES.repair)
 assert.equal(out.groups.find(g=>g.category==='paint')!.serviceId,CILIA_HOURLY_NATIVE_SERVICES.paint)
 assert.equal(JSON.stringify(p),before)
 const extra=groupCiliaHourly(p,{...assigned,unknown:piece.pieceId})
 assert.equal(extra.grouped,5);assert.equal(extra.groups.length,3)
 assert.equal(extra.groups.find(g=>g.category==='assembly')!.hours,'1.8')
 assert.equal(groupCiliaHourly(p,{...assigned,unknown:'invented'}).pending.length,1)
 const missing=copy('no-time','RI',null,'40')
 p.rows.push(missing)
 const withMissing=groupCiliaHourly(p,{...assigned,'no-time':piece.pieceId})
 const m=withMissing.groups.find(g=>g.category==='assembly')!
 assert.equal(m.operationIds.length,3);assert.equal(m.timeCount,2);assert.equal(m.hours,'1.4');assert.equal(m.sourceCount,2);assert.equal(m.sourceAmount,'56')
 const noTimeOnly=copy('no-time-paint','P',null,'50')
 const isolated=groupCiliaHourly({...p,rows:[noTimeOnly]},{'no-time-paint':piece.pieceId}).groups[0]!
 assert.equal(isolated.hours,null);assert.equal(isolated.sourceAmount,null);assert.equal(isolated.operationIds.length,1)
 p.reviewCatalog.services=p.reviewCatalog.services.filter(s=>s.id!==CILIA_HOURLY_NATIVE_SERVICES.repair)
 assert.equal(groupCiliaHourly(p,assigned).pending.filter(x=>x.reason==='service-unavailable').length,1)
})
