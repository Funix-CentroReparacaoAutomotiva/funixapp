import type {DatabaseSync} from 'node:sqlite'

export function ensureR3(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_note_revisions(
      entry_id TEXT NOT NULL REFERENCES erp_experience_diary(id),
      revision INTEGER NOT NULL CHECK(revision>=2),
      body TEXT NOT NULL, author TEXT NOT NULL, occurred_at TEXT NOT NULL,
      PRIMARY KEY(entry_id,revision)
    );
    CREATE TABLE IF NOT EXISTS erp_task_links(
      task_id TEXT NOT NULL REFERENCES erp_tasks(id),
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id),
      PRIMARY KEY(task_id,atendimento_id)
    );
    CREATE TABLE IF NOT EXISTS erp_task_history(
      task_id TEXT NOT NULL REFERENCES erp_tasks(id),
      revision INTEGER NOT NULL, actor TEXT, occurred_at TEXT NOT NULL,
      snapshot TEXT NOT NULL, PRIMARY KEY(task_id,revision)
    );
  `)
  for (const table of ['erp_note_revisions','erp_task_history']) {
    for (const action of ['UPDATE','DELETE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action} BEFORE ${action} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Histórico imutável'); END;`)
    }
  }
}
