import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase,backupDatabase} from '../database.ts'
import {TvAccess,tvSessionSeconds} from '../tv-access.ts'

test('TV01: SQLite V36, credencial persistente, backup e revogação sem migração global',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-tv-'))
  const path=join(dir,'test.sqlite'),copy=join(dir,'backup.sqlite')
  let db=openDatabase(path)
  let time=Date.parse('2026-12-03T15:00:00Z')
  const access=()=>new TvAccess(db,()=>time)
  try{
    const schema=()=>db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v
    assert.equal(schema(),36)
    assert.deepEqual(access().list(),[])
    assert.equal(access().redeem('a'.repeat(64)),null)
    assert.equal(access().authorized('a'.repeat(64)),false)
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tv_devices'").get(),undefined)
    const grant=access().issue('TV sintética')
    const session=access().redeem(grant.token)!
    assert.ok(session)
    assert.equal(access().redeem(grant.token),null)
    assert.equal(schema(),36)
    db.close()
    db=openDatabase(path)
    assert.equal(access().authorized(session),true)
    assert.equal(schema(),36)
    await backupDatabase(db,copy)
    const restored=openDatabase(copy)
    try{
      assert.equal(new TvAccess(restored,()=>time).authorized(session),true)
      assert.equal(restored.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
      assert.equal(restored.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v,36)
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
    assert.equal(schema(),36)
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
