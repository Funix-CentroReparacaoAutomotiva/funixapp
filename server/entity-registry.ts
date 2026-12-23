import type {DatabaseSync} from 'node:sqlite'
import type {EntityRegistration,EntityRole} from '../shared/customer.ts'
import {customerCatalog} from './customer-catalog.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'

/** V38. Legacy IDs and names continue to be used by issued documents and references. */
export function createEntityRegistry(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE entity_registry (
      id TEXT PRIMARY KEY REFERENCES customer_records(id) ON DELETE RESTRICT,
      person_type TEXT CHECK(person_type IN ('PF','PJ')),
      tax_id TEXT CHECK(tax_id IS NULL OR
        (person_type IS 'PF' AND length(tax_id)=11 AND tax_id NOT GLOB '*[^0-9]*') OR
        (person_type IS 'PJ' AND length(tax_id)=14 AND substr(tax_id,1,12) NOT GLOB '*[^0-9A-Z]*'
          AND substr(tax_id,13) NOT GLOB '*[^0-9]*'))
    );
    CREATE TABLE entity_roles (
      entity_id TEXT NOT NULL REFERENCES entity_registry(id) ON DELETE RESTRICT,
      role TEXT NOT NULL CHECK(role IN ('cliente','funcionario','fornecedor')),
      PRIMARY KEY(entity_id,role)
    );
    INSERT INTO entity_registry(id) SELECT id FROM customer_records WHERE kind='entity';
    CREATE TRIGGER entity_registry_create AFTER INSERT ON customer_records WHEN NEW.kind='entity'
    BEGIN INSERT INTO entity_registry(id) VALUES(NEW.id); END;
    CREATE TRIGGER entity_registry_validate BEFORE INSERT ON entity_registry
    WHEN NOT EXISTS(SELECT 1 FROM customer_records WHERE id=NEW.id AND kind='entity')
    BEGIN SELECT RAISE(ABORT,'Entity registration requires an Entity'); END;
    CREATE TRIGGER entity_registry_kind BEFORE UPDATE OF kind ON customer_records
    WHEN OLD.kind<>NEW.kind
    BEGIN SELECT RAISE(ABORT,'Customer record kind is immutable'); END;
  `)
}

/** V39. Role definitions are independent of memberships and permissions. */
export function createEntityRoleCatalog(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE roles (
      code TEXT NOT NULL PRIMARY KEY CHECK(length(code) BETWEEN 1 AND 64
        AND code GLOB '[a-z]*' AND code NOT GLOB '*[^a-z0-9_-]*'),
      label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 100)
    );
    INSERT INTO roles(code,label) VALUES
      ('cliente','Cliente'),('funcionario','Funcionário'),('fornecedor','Fornecedor');
    ALTER TABLE entity_roles RENAME TO entity_roles_v38;
    CREATE TABLE entity_roles (
      entity_id TEXT NOT NULL REFERENCES entity_registry(id) ON DELETE RESTRICT,
      role TEXT NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
      PRIMARY KEY(entity_id,role)
    );
    INSERT INTO entity_roles SELECT entity_id,role FROM entity_roles_v38;
    DROP TABLE entity_roles_v38;
  `)
}

// Materialize new institutional relationships only when assigned, in the
// same transaction as the entity. Existing codes and custom labels win.
const institutional:EntityRole[]=[{code:'parceiro',label:'Parceiro'},{code:'socio',label:'Sócio'}]

export function listEntitySegments(db:DatabaseSync):string[] {
  return db.prepare(`SELECT DISTINCT json_extract(data,'$.segment') AS segment FROM ${customerCatalog(db)}
    WHERE kind='entity' AND json_type(data,'$.segment')='text' AND json_extract(data,'$.registryInactiveAt') IS NULL
    ORDER BY segment COLLATE NOCASE`).all().map(row=>String(row.segment))
}

export function listEntityRoles(db:DatabaseSync):EntityRole[] {
  const existing=db.prepare('SELECT code,label FROM roles ORDER BY label,code').all()
    .map(row=>({code:String(row.code),label:String(row.label)}))
  return existing.concat(institutional.filter(role=>!existing.some(row=>row.code===role.code)))
}

export function addEntityRole(db:DatabaseSync,raw:unknown):EntityRole {
  const {code,label}=inputObject(raw,['code','label'])
  if(typeof code!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(code)||
    typeof label!=='string'||!label.trim()||label.trim().length>100)
    throw new ServiceError(400,'INVALID_ENTITY_ROLE','Informe código e nome válidos para o papel cadastral.')
  if(institutional.some(role=>role.code===code))throw new ServiceError(409,'ENTITY_ROLE_EXISTS','Este código de papel já existe.')
  const clean=label.trim()
  const result=db.prepare('INSERT INTO roles(code,label) VALUES(?,?) ON CONFLICT(code) DO NOTHING').run(code,clean)
  if(!result.changes)throw new ServiceError(409,'ENTITY_ROLE_EXISTS','Este código de papel já existe.')
  return {code,label:clean}
}

function validTaxId(taxId:string,personType:'PF'|'PJ') {
  const pattern=personType==='PF'?/^\d{11}$/:/^[A-Z0-9]{12}\d{2}$/
  if(!pattern.test(taxId))return false
  const digits=[...taxId].map(character=>character.charCodeAt(0)-48)
  const first=personType==='PF'?[10,9,8,7,6,5,4,3,2]:[5,4,3,2,9,8,7,6,5,4,3,2]
  const second=personType==='PF'?[11,...first]:[6,...first]
  if(digits.length!==second.length+1||digits.every(digit=>digit===digits[0]))return false
  const check=(weights:number[])=>{
    const remainder=weights.reduce((sum,weight,index)=>sum+weight*digits[index]!,0)%11
    return digits[weights.length]===(remainder<2?0:11-remainder)
  }
  return check(first)&&check(second)
}

export function validateEntityRegistration(db:DatabaseSync,raw:unknown):EntityRegistration {
  const {personType,taxId,roles,segment}=inputObject(raw,['personType','taxId','roles','segment'])
  if(segment!==undefined&&segment!==null&&(typeof segment!=='string'||segment.length>100||!segment.trim()))
    throw new ServiceError(400,'INVALID_ENTITY_SEGMENT','Informe um segmento de até 100 caracteres.')
  const normalized=typeof taxId==='string'&&/^[A-Za-z\d.\/\s-]{1,32}$/.test(taxId)
    ?taxId.toUpperCase().replace(/[.\/\s-]/g,''):null
  const roleExists=db.prepare('SELECT 1 FROM roles WHERE code=?')
  if((personType!==null&&personType!=='PF'&&personType!=='PJ')||
    (taxId!==null&&(!normalized||personType===null||!validTaxId(normalized,personType)))||
    !Array.isArray(roles)||!roles.every(role=>typeof role==='string'&&(!!roleExists.get(role)||institutional.some(item=>item.code===role)))||new Set(roles).size!==roles.length)
    throw new ServiceError(400,'INVALID_ENTITY_REGISTRATION','Informe um tipo de pessoa, documento válido e papéis cadastrais válidos.')
  return {personType,taxId:normalized,roles,...(segment!==undefined?{segment:typeof segment==='string'?segment.trim():null}:{})}
}

export function readEntityRegistration(db:DatabaseSync,id:string):EntityRegistration|undefined {
  const row=db.prepare('SELECT person_type,tax_id FROM entity_registry WHERE id=?').get(id)
  if(!row)return undefined
  const roles=db.prepare('SELECT role FROM entity_roles WHERE entity_id=? ORDER BY role').all(id)
  const segment=db.prepare(`SELECT json_extract(data,'$.segment') AS segment FROM ${customerCatalog(db)} WHERE id=?`).get(id)?.segment
  return {...(typeof segment==='string'?{segment}:{}),personType:row.person_type as EntityRegistration['personType'],taxId:row.tax_id as string|null,
    roles:roles.map(({role})=>role as EntityRegistration['roles'][number])}
}

export function saveEntityRegistration(db:DatabaseSync,id:string,registration:EntityRegistration) {
  const current=db.prepare('SELECT tax_id FROM entity_registry WHERE id=?').get(id)
  if(registration.taxId&&current?.tax_id!==registration.taxId&&db.prepare('SELECT 1 FROM entity_registry WHERE tax_id=? AND id<>?').get(registration.taxId,id))
    throw new ServiceError(409,'ENTITY_DOCUMENT_CONFLICT','Documento já cadastrado. Confira o cadastro existente.')
  db.prepare('UPDATE entity_registry SET person_type=?,tax_id=? WHERE id=?')
    .run(registration.personType,registration.taxId,id)
  db.prepare('DELETE FROM entity_roles WHERE entity_id=?').run(id)
  const insert=db.prepare('INSERT INTO entity_roles(entity_id,role) VALUES(?,?)')
  for(const role of registration.roles){
    const fallback=institutional.find(item=>item.code===role)
    if(fallback)db.prepare('INSERT INTO roles(code,label) VALUES(?,?) ON CONFLICT(code) DO NOTHING').run(role,fallback.label)
    insert.run(id,role)
  }
}
