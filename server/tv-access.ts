import {createHash,randomBytes,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'

const minutes=10*60*1000
export const tvSessionSeconds=365*24*60*60
const sessionMs=tvSessionSeconds*1000
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const validToken=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const secret=()=>randomBytes(32).toString('hex')
// Independent additive feature storage, created only upon authorized issuance.
// Does not change the canonical ERP migration history or legacy tools.
function createTvAccessSchema(db:DatabaseSync){
  db.exec("CREATE TABLE IF NOT EXISTS tv_devices (id TEXT PRIMARY KEY, label TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('pending','active')), expires_at INTEGER NOT NULL)")
}
export class TvAccess {
  private db:DatabaseSync
  private now:()=>number
  constructor(db:DatabaseSync,now:()=>number){this.db=db;this.now=now}
  private exists(){return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tv_devices'").get()}
  list(){
    if(!this.exists())return []
    return this.db.prepare('SELECT id,label,state,expires_at AS expiresAt FROM tv_devices WHERE expires_at>? ORDER BY label,id').all(this.now())
  }
  issue(label:unknown){
    if(typeof label!=='string'||!label.trim()||label.trim().length>80)throw new ServiceError(400,'TV_LABEL','Informe o nome do aparelho (até 80 caracteres).')
    createTvAccessSchema(this.db)
    const now=this.now()
    this.db.prepare('DELETE FROM tv_devices WHERE expires_at<=?').run(now)
    if(Number(this.db.prepare('SELECT COUNT(*) AS n FROM tv_devices').get()!.n)>=20)throw new ServiceError(409,'TV_LIMIT','Revogue uma autorização antes de cadastrar outro aparelho.')
    const id=randomUUID(),token=secret(),expiresAt=now+minutes
    this.db.prepare("INSERT INTO tv_devices(id,label,token_hash,state,expires_at) VALUES(?,?,?,'pending',?)").run(id,label.trim(),hash(token),expiresAt)
    return {id,token,expiresAt}
  }
  redeem(token:unknown){
    if(!validToken(token)||!this.exists())return null
    const next=secret(),now=this.now()
    const result=this.db.prepare("UPDATE tv_devices SET token_hash=?,state='active',expires_at=? WHERE token_hash=? AND state='pending' AND expires_at>?").run(hash(next),now+sessionMs,hash(token),now)
    return Number(result.changes)===1?next:null
  }
  authorized(token:unknown){
    return validToken(token)&&this.exists()&&!!this.db.prepare("SELECT 1 FROM tv_devices WHERE token_hash=? AND state='active' AND expires_at>?").get(hash(token),this.now())
  }
  revoke(id:unknown){
    if(typeof id!=='string'||!/^[0-9a-f-]{36}$/.test(id))throw new ServiceError(400,'TV_DEVICE','Aparelho inválido.')
    if(this.exists())this.db.prepare('DELETE FROM tv_devices WHERE id=?').run(id)
    return {revoked:true}
  }
}
