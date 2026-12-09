import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {lookupPaintLibrary,parsePaintLibrary,paintCandidatesForExperience} from '../erp/paint-library.ts'
import {openDatabase} from '../database.ts'

const hash=(raw:Buffer)=>createHash('sha256').update(raw).digest('hex')
const source='https://example.invalid/synthetic'
const row={brand:'Montadora QA',model:'Modelo QA',year:2026,code:'00-A/2',names:['Cor QA'],finishes:['Metálica'],alerts:['REVISAR'],status:'REVISAR',sources:[source]}
const fixture={schema:1,datasetVersion:'V18',sourceSha256:'0'.repeat(64),approvals:{[source]:'Autorização sintética — somente testes'},rows:[row]}
test('catalog lookup is exact, preserves literal codes and alerts, and requires explicit deployment configuration',()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-paint-'))
 try{
  const raw=Buffer.from(JSON.stringify(fixture)),path=join(dir,'qa.json')
  writeFileSync(path,raw)
  const env={FUNIX_PAINT_LIBRARY_PATH:path,FUNIX_PAINT_LIBRARY_SHA256:hash(raw)}
  assert.deepEqual(lookupPaintLibrary(' Montadora QA ','MODELO QA',2026,env).candidates,[row])
  assert.deepEqual(lookupPaintLibrary('Montadora QA','Modelo QA',2025,env).candidates,[])
  assert.deepEqual(lookupPaintLibrary('Montadora QA','Modelo QA versão',2026,env).candidates,[])
  assert.equal(lookupPaintLibrary('Montadora QA','Modelo QA',2026,{}).status,'unconfigured')
  assert.throws(()=>parsePaintLibrary(raw,'1'.repeat(64)),/Integridade/)
  for(const invalid of [{...fixture,approvals:{}},{...fixture,rows:[row,row]}]){
   const bytes=Buffer.from(JSON.stringify(invalid))
   assert.throws(()=>parsePaintLibrary(bytes,hash(bytes)))
  }
  const db=openDatabase(':memory:')
  try{assert.throws(()=>paintCandidatesForExperience(db,'missing'),/Experiência não encontrada/)}
  finally{db.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})
