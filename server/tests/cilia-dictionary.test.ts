import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openDatabase} from '../database.ts'
import {CiliaDictionaryRepository,ciliaDictionarySignature,createCiliaDictionarySchema} from '../cilia-dictionary.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewContext,compareCiliaScope} from '../cilia-comparison.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {xml,pdf,upload} from './fixtures/cilia-preview.ts'
import type {CiliaScopeReview} from '../../shared/cilia-comparison.ts'

test('Cilia dictionary DDL rehearsed explicitly on disposable V52, persists across restart and preserves immutable history',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'qa-cilia-dict-')),path=join(dir,'qa.sqlite')
 let db=openDatabase(path,52)
 try{
  const attendance=new AtendimentoRepository(db).create({name:'QA Dicionário sem telefone'},false,true)
  const f=commercialFixture(db,true,attendance.id)
  const before=db.prepare('SELECT * FROM atendimentos').all()
  const schemaBefore=db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all()
  // Only a disposable fixture: no migration receipts or startup activation.
  db.exec('BEGIN IMMEDIATE')
  try{createCiliaDictionarySchema(db);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
  assert.deepEqual(db.prepare('SELECT * FROM atendimentos').all(),before)
  assert.deepEqual(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE 'cilia_%' ORDER BY name").all(),schemaBefore)
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get()!.v,52)
  const catalog=f.commercial.catalogs().items,config=f.pricing.get(),state=f.pricing.settings(f.at.id)
  const preview=await consultCiliaPreview(upload('xml',xml()),catalog,{id:f.at.id,plate:'ZZZ0Z00',revision:f.at.revision})
  const row=preview.rows[0]!,op=row.operations[0]!
  const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:f.at.revision,context:ciliaReviewContext(catalog,config.revision,state.revision),vehicleReviewed:true,
   assignments:[{rowId:row.id,pieceId:row.piece.candidates[0]!.pieceId,reason:'QA'}],
   groups:[{operationIds:[op.sourceId],serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',reason:'QA'}],components:[]}
  const dict=new CiliaDictionaryRepository(db)
  assert.equal(compareCiliaScope(preview,review,catalog,config,state).calculation.errors.length,0)
  assert.equal(dict.remember(preview,'left',review,[op.sourceId],0,catalog).saved,1)
  assert.throws(()=>db.prepare('UPDATE cilia_dictionary_events SET action=\'revoke\'').run(),/immutable/)
  assert.throws(()=>db.prepare('DELETE FROM cilia_dictionary_events').run(),/immutable/)
  db.close();db=openDatabase(path,52)
  const reopened=new CiliaDictionaryRepository(db)
  assert.equal(reopened.preview(preview,'left',catalog).matches[0]!.entry.state,'active')
  const changed=catalog.map(c=>c.id===f.service.id?{...c,revision:c.revision+1}:c)
  assert.equal(reopened.preview(preview,'left',changed).matches[0]!.entry.state,'stale')
  assert.throws(()=>reopened.remember(preview,'left',review,[op.sourceId],1,changed),{code:'CILIA_DICTIONARY_CONFLICT'})
  const grouped=structuredClone(review);grouped.groups[0]!.operationIds.push('another')
  assert.throws(()=>reopened.remember(preview,'left',grouped,[op.sourceId],1,catalog),{code:'CILIA_DICTIONARY_INVALID'})
  reopened.revoke(1,1)
  assert.equal(reopened.snapshot(catalog).entries.length,0)
  assert.equal(reopened.remember(preview,'left',review,[op.sourceId],2,changed).saved,1)
  assert.equal(reopened.preview(preview,'left',changed).matches[0]!.entry.state,'active')
  assert.deepEqual(db.prepare('SELECT * FROM atendimentos').all(),before)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('signature keeps code/title, format, steering, specialty, coverage and operation distinct; ignores price, quantity and hours',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),catalog=f.commercial.catalogs().items,at={id:f.at.id,plate:'ZZZ0Z00',revision:f.at.revision}
  const p=await consultCiliaPreview(upload('xml',xml()),catalog,at),row=p.rows[0]!,op=row.operations[0]!
  const sign=(row2= row,op2=op,steering:'left'|'right'|'unknown'='left')=>ciliaDictionarySignature(p,row2,op2,steering)?.signature??null
  const key=sign();assert.ok(key)
  assert.equal(sign({...row,quantity:'9',netPrice:'999'},{...op,hours:'12',amount:'999'}),key)
  for(const change of [{code:'QA-2'},{name:'CAPÔ INTERNO'},{removalKind:'Mecânica'},{supplyKind:'workshop'},{replacement:false}])assert.notEqual(sign({...row,...change}),key)
  assert.equal(sign({...row,code:null}),null);assert.equal(sign({...row,scope:'Sem cobertura'}),null)
  assert.equal(sign(row,op,'unknown'),null);assert.notEqual(sign(row,op,'right'),key)
  assert.notEqual(ciliaDictionarySignature({...p,format:'pdf'},row,op,'left')?.signature,key)
  assert.equal(ciliaDictionarySignature({...p,plateComparison:'mismatch'},row,op,'left'),null)
 }finally{db.close()}
})
test('dictionary signature works for actual PDF extraction when Poppler is installed',{skip:!existsSync('/usr/bin/pdfinfo')||!existsSync('/usr/bin/pdftotext')},async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),catalog=f.commercial.catalogs().items,at={id:f.at.id,plate:'ZZZ0Z00',revision:f.at.revision}
  const preview=await consultCiliaPreview(upload('pdf',pdf()),catalog,at)
  assert.ok(ciliaDictionarySignature(preview,preview.rows[0]!,preview.rows[0]!.operations[0]!,'left'))
 }finally{db.close()}
})
