import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase,backupDatabase} from '../database.ts'
import {TvAccess,tvSessionSeconds} from '../tv-access.ts'
import {projectTv01} from '../erp/tv01.ts'

test('TV01: SQLite V38, credencial persistente, backup e revogação sem migração global',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-tv-'))
  const path=join(dir,'test.sqlite'),copy=join(dir,'backup.sqlite')
  let db=openDatabase(path)
  let time=Date.parse('2026-12-03T15:00:00Z')
  const access=()=>new TvAccess(db,()=>time)
  try{
    const schema=()=>db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v
    assert.equal(schema(),38)
    assert.deepEqual(access().list(),[])
    assert.equal(access().redeem('a'.repeat(64)),null)
    assert.equal(access().authorized('a'.repeat(64)),false)
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tv_devices'").get(),undefined)
    const grant=access().issue('TV sintética')
    const session=access().redeem(grant.token)!
    assert.ok(session)
    assert.equal(access().redeem(grant.token),null)
    assert.equal(schema(),38)
    db.close()
    db=openDatabase(path)
    assert.equal(access().authorized(session),true)
    assert.equal(schema(),38)
    await backupDatabase(db,copy)
    const restored=openDatabase(copy)
    try{
      assert.equal(new TvAccess(restored,()=>time).authorized(session),true)
      assert.equal(restored.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
      assert.equal(restored.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v,38)
    }finally{restored.close()}
    time+=tvSessionSeconds*1000
    assert.equal(access().authorized(session),false)
    const fresh=access().issue('TV renovada')
    const renewed=access().redeem(fresh.token)!
    assert.equal(access().authorized(renewed),true)
    access().revoke(fresh.id)
    db.close()
    db=openDatabase(path)
    assert.equal(access().authorized(renewed),false)
    assert.equal(schema(),38)
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('TV01: projection contains only screen fields and excludes unrelated vehicles and plans',()=>{
  const today='2026-12-03'
  const vehicle={experienceId:'internal-id',model:'Veículo QA',plate:'QAA1A01',deliveryDate:'2026-12-04',present:true,departedAt:null,phase:'bodywork',phaseProjected:false,awaitingStart:false,blocked:false,customer:'PRIVATE',atendimentoId:'PRIVATE'}
  const yard=[vehicle,{...vehicle,experienceId:'departed',present:false,departedAt:'2026-12-03T14:00:00Z'},{...vehicle,experienceId:'scheduled',present:false}]
  const plan={today,days:[{day:today,weekend:false,holiday:false},{day:'2026-12-04',weekend:false,holiday:false},{day:'2026-12-05',weekend:true,holiday:false}],plans:[
    {sourceId:'private-source',experienceId:'internal-id',phase:'paint',start:today,end:'2026-12-05',priority:1,sourceChanged:false,actualEnd:null,resourceId:'PRIVATE'},
    {sourceId:'old',experienceId:'internal-id',phase:'bodywork',start:today,end:today,priority:2,sourceChanged:true,actualEnd:null},
    {sourceId:'done',experienceId:'internal-id',phase:'preparation',start:today,end:today,priority:2,sourceChanged:false,actualEnd:today}
  ]}
  const result=projectTv01(today,yard as unknown as Parameters<typeof projectTv01>[1],plan)
  assert.deepEqual(result,{today,deliveredToday:1,vehicles:[{name:'Veículo QA',plate:'QAA1A01',due:1,paused:false,released:false,inspection:false,tasks:[{k:'pin',d:0,e:0,s:'p'},{k:'pin',d:1,e:1,s:'p'}],group:'fun'}]})
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|internal-id|private-source/)
})
