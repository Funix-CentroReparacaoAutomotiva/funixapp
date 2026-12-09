import { DatabaseSync, backup } from 'node:sqlite'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { migrate } from './migrations.ts'

/** Explicit target lets historical fixtures and maintenance callers keep their supported schema. */
export function openDatabase(filename: string, targetVersion:47|48|49|50|51|52|'application'=47) {
  const memory = filename === ':memory:'
  const path = memory ? filename : resolve(filename)
  if (!memory) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('Arquivo de banco não pode ser link simbólico.')
    if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
  }
  const db = new DatabaseSync(path)
  try {
    if (!memory) chmodSync(path, 0o600)
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA synchronous = FULL;')
    // Normal startup upgrades an already prepared V49 to V51.
    // It must never silently execute the audited V48 -> V49 reconciliation.
    const selectedVersion = targetVersion === 'application'
      ? (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'").get()
        && [49,50,51].includes(Number(db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version)) ? 51 : 48)
      : targetVersion
    migrate(db,selectedVersion)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export async function backupDatabase(db: DatabaseSync, destination: string) {
  const path = resolve(destination)
  if (existsSync(path)) throw new Error('O destino do backup já existe.')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  closeSync(openSync(path, 'wx', 0o600))
  try { await backup(db, path) }
  catch (error) { unlinkSync(path); throw error }
}
