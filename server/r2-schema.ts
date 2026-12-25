import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'

export function ensureR2(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS entity_primary_contacts(
    entity_id TEXT PRIMARY KEY REFERENCES entity_registry(id),
    contact_id TEXT NOT NULL REFERENCES contacts(id));
    CREATE TABLE IF NOT EXISTS entity_segments(
    normalized TEXT PRIMARY KEY, label TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN(0,1)));
    CREATE VIEW IF NOT EXISTS entity_current_preference AS
      SELECT p.* FROM entity_primary_contacts p JOIN contacts c ON c.id=p.contact_id
      WHERE c.owner_entity_id=p.entity_id AND c.ownership_ended_at IS NULL
      AND json_extract(c.data,'$.retiredContact') IS NULL AND json_extract(c.data,'$.canonicalContactId') IS NULL
      AND json_extract(c.data,'$.registryInactiveAt') IS NULL;
    CREATE VIEW IF NOT EXISTS entity_atendimento_identity AS
      SELECT a.id,a.entity_id,a.name,a.needs_entity,
        p.entity_id IS NULL AS legacy_primary,
        CASE WHEN p.entity_id IS NULL THEN a.contact_id ELSE e.contact_id END contact_id,
        CASE WHEN p.entity_id IS NULL THEN a.phone_normalized ELSE e.phone_normalized END phone_normalized
      FROM atendimento_principal_identity a LEFT JOIN entity_current_preference p ON p.entity_id=a.entity_id
      LEFT JOIN eligible_atendimento_contacts e ON e.atendimento_id=a.id AND e.contact_id=p.contact_id AND e.owner_entity_id=p.entity_id;
    CREATE VIEW IF NOT EXISTS entity_atendimento_identity_current AS
      SELECT a.id,a.entity_id,a.name,a.needs_entity,0 AS legacy_primary,
        c.id AS contact_id,c.phone_normalized
      FROM atendimento_principal_identity a
      LEFT JOIN entity_current_preference p ON p.entity_id=a.entity_id
      LEFT JOIN contacts c ON c.id=coalesce(p.contact_id,
        (SELECT n.id FROM contacts n WHERE n.owner_entity_id=a.entity_id AND n.ownership_ended_at IS NULL
          AND n.phone_normalized IS NOT NULL
          AND json_extract(n.data,'$.retiredContact') IS NULL AND json_extract(n.data,'$.canonicalContactId') IS NULL
          AND json_extract(n.data,'$.registryInactiveAt') IS NULL ORDER BY n.rowid LIMIT 1))
        AND c.owner_entity_id=a.entity_id; `)
}
export const r2Ready=(db:DatabaseSync)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='entity_atendimento_identity'").get()
export const identityView=(db:DatabaseSync)=>r2Ready(db)?(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='entity_atendimento_identity_current'").get()?'entity_atendimento_identity_current':'entity_atendimento_identity'):'atendimento_principal_identity'

export function preferContact(db:DatabaseSync,owner:string,id:unknown){
  if(typeof id!=='string'||!r2Ready(db)||!db.prepare(`SELECT 1 FROM contacts WHERE id=? AND owner_entity_id=?
    AND ownership_ended_at IS NULL AND json_extract(data,'$.retiredContact') IS NULL
    AND json_extract(data,'$.canonicalContactId') IS NULL AND json_extract(data,'$.registryInactiveAt') IS NULL`).get(id,owner))
    throw new ServiceError(400,'INVALID_PRIMARY_CONTACT','Selecione um contato ativo da entidade.')
  db.prepare('INSERT INTO entity_primary_contacts VALUES(?,?) ON CONFLICT(entity_id) DO UPDATE SET contact_id=excluded.contact_id').run(owner,id)
}
export function preference(db:DatabaseSync,id:string){
  return r2Ready(db)?{preferredContactId:db.prepare('SELECT contact_id FROM entity_current_preference WHERE entity_id=?').get(id)?.contact_id??null}:{}
}

const clean=(s:string)=>s.trim().replace(/\s+/gu,' ').normalize('NFC')
const key=(s:string)=>clean(s).toLocaleLowerCase('pt-BR')
export function segmentCatalog(db:DatabaseSync,legacy:string[]){
  const labels=new Map<string,string>()
  if(r2Ready(db))for(const name of ['Seguradora','Proteção veicular','Locadora','Gestão de frotas','Intermediação','Comércio de autopeças','Serviços automotivos','Comércio geral','Serviços gerais','Instituição financeira','Órgão público'])labels.set(key(name),name)
  for(const name of legacy)if(!labels.has(key(name)))labels.set(key(name),name)
  const archived:string[]=[]
  if(r2Ready(db))for(const row of db.prepare('SELECT * FROM entity_segments ORDER BY label').all()){
    if(row.active)labels.set(String(row.normalized),String(row.label))
    else {labels.delete(String(row.normalized));archived.push(String(row.label))}
  }
  return {segments:[...labels.values()].sort((a,b)=>a.localeCompare(b,'pt-BR')),archived}
}
export function manageSegment(db:DatabaseSync,raw:unknown){
  const {name,active}=inputObject(raw,['name','active'])
  if(typeof name!=='string'||!clean(name)||name.length>100||typeof active!=='boolean'||!r2Ready(db))
    throw new ServiceError(400,'INVALID_ENTITY_SEGMENT','Informe um segmento válido.')
  db.prepare('INSERT INTO entity_segments VALUES(?,?,?) ON CONFLICT(normalized) DO UPDATE SET active=excluded.active').run(key(name),clean(name),Number(active))
}
export function canonicalSegment(db:DatabaseSync,name:string,legacy:string[]){
  if(!r2Ready(db))return name
  const value=legacy.find(s=>key(s)===key(name))??clean(name)
  db.prepare('INSERT OR IGNORE INTO entity_segments VALUES(?,?,1)').run(key(value),value)
  return String(db.prepare('SELECT label FROM entity_segments WHERE normalized=?').get(key(value))!.label)
}
