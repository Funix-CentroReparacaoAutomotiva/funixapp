import { DatabaseSync, backup } from 'node:sqlite'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { migrate } from './migrations.ts'

/** Explicit target lets historical fixtures and maintenance callers keep their supported schema. */
export function openDatabase(filename: string, targetVersion:47|48|49|50|51|52|53|54|'application'=47) {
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
    // Startup accepts already prepared V52/V53/V54, never upgrades an explicitly gated schema.
    // Both physical cutovers (V48 -> V49 and V51 -> V52) require explicit maintenance.
    const recordedVersion = targetVersion === 'application'
      && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'").get()
      ? Number(db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version)
      : 0
    const selectedVersion = targetVersion === 'application'
      ? (recordedVersion === 54 ? 54 : recordedVersion === 53 ? 53 : recordedVersion === 52 ? 52 : [49,50,51].includes(recordedVersion) ? 51 : 48)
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
