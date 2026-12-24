import {DatabaseSync} from 'node:sqlite'
import {compileGuide} from '../../server/guide-effort.ts'

export function publishGuide(source:Parameters<typeof compileGuide>[0],path:string,expected:string,approval:string) {
  const {payload,digest}=compileGuide(source)
  if(/^(draft|synthetic)/i.test(payload.version)||!path||expected!==digest||!approval?.trim())throw Error('Confira base, resumo e referência de autorização.')
  const db=new DatabaseSync(path)
  try{
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name<>'guide_releases'").get())throw Error('Use uma base técnica exclusiva.')
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS guide_releases(version TEXT PRIMARY KEY, digest TEXT UNIQUE, payload TEXT, approval TEXT, active INTEGER, published TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS guide_active ON guide_releases(active) WHERE active=1;
      UPDATE guide_releases SET active=0;`)
    const old=db.prepare('SELECT digest FROM guide_releases WHERE version=?').get(payload.version)
    if(old&&old.digest!==digest)throw Error('Versão já publicada com outro conteúdo.')
    db.prepare(`INSERT INTO guide_releases VALUES(?,?,?,?,1,datetime('now'))
      ON CONFLICT(version) DO UPDATE SET active=1,approval=excluded.approval,published=excluded.published`).run(payload.version,digest,JSON.stringify(payload),approval)
    db.exec('COMMIT')
  }finally{db.close()}
}
