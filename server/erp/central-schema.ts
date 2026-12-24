import type {DatabaseSync} from 'node:sqlite'

export function migrateCentral(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_experience_cancellations(
      experience_id TEXT PRIMARY KEY REFERENCES production_experiences(id),
      recorded_at TEXT NOT NULL, actor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS erp_deliveries(
      experience_id TEXT PRIMARY KEY REFERENCES production_experiences(id),
      delivered_at TEXT NOT NULL, recorded_at TEXT NOT NULL, actor TEXT NOT NULL,
      recipient_entity_id TEXT NOT NULL REFERENCES entity_registry(id),
      request_id TEXT NOT NULL UNIQUE, operator TEXT NOT NULL, divergence TEXT);
    CREATE TABLE IF NOT EXISTS erp_delivery_pending(
      experience_id TEXT PRIMARY KEY REFERENCES erp_deliveries(experience_id),
      recorded_at TEXT NOT NULL, code TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS erp_entry_requests(
      request_id TEXT PRIMARY KEY, atendimento_id TEXT NOT NULL REFERENCES atendimentos(id),
      request_hash TEXT NOT NULL, actor TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS central_entry_guard BEFORE INSERT ON erp_workshop_events
      WHEN NEW.action IN ('entry','reentry','phase','observe','awaiting-start','block','unblock')
      AND (EXISTS(SELECT 1 FROM erp_experience_cancellations WHERE experience_id=NEW.experience_id)
        OR EXISTS(SELECT 1 FROM erp_workshop_events WHERE experience_id=NEW.experience_id AND phase='departed'))
      BEGIN SELECT RAISE(ABORT,'Experience no longer in production'); END;
  `)
  for(const table of ['erp_deliveries','erp_entry_requests','erp_experience_cancellations'])
    for(const action of ['UPDATE','DELETE'])
      db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_${action} BEFORE ${action} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Immutable experience event'); END`)
}
