import test from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {xml,upload} from './fixtures/cilia-preview.ts'
import {projectCiliaIssuedScope,ciliaIssuedScopes} from '../cilia-issued-scope.ts'
import {compareCiliaIssuedScope} from '../../shared/cilia-issued-scope.ts'
import type {BudgetSnapshot} from '../../shared/pricing.ts'
const meta={documentNumber:'OR-QA',createdAt:'QA',cancelled:false}
test('read exact included service keys from frozen issuance and never return dimensions, rates, customer or prices',()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),at=f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'}),attendance={id:at.id,plate:at.plate,revision:at.revision}
  const budget=new BudgetRepository(db).preview(at.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'}}).snapshot
  const projection=projectCiliaIssuedScope(budget,attendance,meta)
  assert.equal(projection.state,'read');assert.equal(projection.groups.length,1);assert.equal(projection.unresolved,0)
  assert.deepEqual(Object.keys(projection.groups[0]!).sort(),['lineCount','pieceId','pieceName','serviceId','serviceName'])
  assert.equal(projection.groups[0]!.pieceId,f.item.pieceId)
  assert.equal(projection.groups[0]!.serviceId,f.service.id)
  const source=[{pieceId:f.item.pieceId,serviceId:f.service.id,pieceName:'QA',category:'paint'},{pieceId:'other-side',serviceId:f.service.id,pieceName:'QA outro lado',category:'paint'}]
  const compared=compareCiliaIssuedScope(source,projection)
  assert.equal(compared.matched.length,1);assert.equal(compared.sourceOnly.length,1);assert.equal(compared.issuedOnly.length,0)
  assert.equal(compareCiliaIssuedScope(source.slice(1),projection).issuedOnly.length,1)
  for(const changed of [{...attendance,plate:'ZZZ0Z01'},{...attendance,id:'another'},{...attendance,plate:''}])assert.equal(projectCiliaIssuedScope(budget,changed,meta).state,'unavailable')
  const excluded=structuredClone(budget);excluded.calculation.lines[0]!.included=false
  assert.equal(projectCiliaIssuedScope(excluded,attendance,meta).groups.length,0)
  const broken=structuredClone(budget);broken.calculation.lines[0]!.pieceId='bad'
  assert.equal(projectCiliaIssuedScope(broken,attendance,meta).unresolved,1)
  const component=structuredClone(budget);component.calculation.lines.push({...component.calculation.lines[0]!,id:'component-QA',kind:'component'})
  assert.equal(projectCiliaIssuedScope(component,attendance,{...meta,cancelled:true}).components,1)
  assert.equal(projectCiliaIssuedScope(component,attendance,{...meta,cancelled:true}).cancelled,true)
  const multiple=structuredClone(budget),l=multiple.calculation.lines[0]!,p=multiple.composition.items[0]!,s=p.services[0]!
  p.services.push({...s,id:'another-line'})
  multiple.calculation.lines.push({...l,id:'another-line'})
  const m=projectCiliaIssuedScope(multiple,attendance,meta);assert.equal(m.groups[0]!.lineCount,2)
  assert.equal(compareCiliaIssuedScope(source,m).duplicateNative,1)
  assert.equal(projectCiliaIssuedScope({...budget,composition:{...budget.composition,items:null}} as unknown as BudgetSnapshot,attendance,meta).state,'unavailable')
 }finally{db.close()}
})
test('historical projection is same-attendance, plate-gated, bounded and read-only',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),at=f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'}),attendance={id:at.id,plate:at.plate,revision:at.revision}
  const budget=new BudgetRepository(db).preview(at.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'}}).snapshot
  const other=f.atendimentos.create({name:'QA other',plate:'ZZZ0Z00'})
  const add=db.prepare('INSERT INTO budget_versions(id,atendimento_id,sequence,label,created_at,snapshot,pdf,idempotency_key,request_hash) VALUES (?,?,?,?,?,?,?,?,?)')
  for(let i=1;i<=11;i++)add.run('qa-'+i,at.id,i,'QA '+i,'QA',JSON.stringify(i===11?{...budget,atendimento:{...budget.atendimento,plate:'ZZZ0Z01'}}:budget),Buffer.from('QA'),'qa-'+i,'QA')
  add.run('other',other.id,1,'Other','QA',JSON.stringify(budget),Buffer.from('QA'),'other','QA')
  const preview=await consultCiliaPreview(upload('xml',xml()),f.commercial.catalogs().items,attendance)
  assert.equal(preview.plateComparison,'match')
  const before=db.prepare('SELECT * FROM budget_versions ORDER BY id').all()
  const r=ciliaIssuedScopes(db,preview)!
  assert.equal(r.versions.length,10);assert.equal(r.truncated,true)
  assert.equal(r.versions[0]!.documentNumber,'Versão QA 11');assert.equal(r.versions[0]!.state,'unavailable')
  assert.ok(r.versions.slice(1).every(v=>v.state==='read'))
  assert.equal(ciliaIssuedScopes(db,{...preview,plateComparison:'unknown'}),undefined)
  assert.equal(ciliaIssuedScopes(db,{...preview,plateComparison:'mismatch'}),undefined)
  assert.deepEqual(db.prepare('SELECT * FROM budget_versions ORDER BY id').all(),before)
 }finally{db.close()}
})
