import type {DatabaseSync} from 'node:sqlite'
import {entityRoles, type EntityRegistration} from '../shared/customer.ts'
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

export function validateEntityRegistration(raw:unknown):EntityRegistration {
  const {personType,taxId,roles}=inputObject(raw,['personType','taxId','roles'])
  const normalized=typeof taxId==='string'&&/^[A-Za-z\d.\/\s-]{1,32}$/.test(taxId)
    ?taxId.toUpperCase().replace(/[.\/\s-]/g,''):null
  if((personType!==null&&personType!=='PF'&&personType!=='PJ')||
    (taxId!==null&&(!normalized||personType===null||!validTaxId(normalized,personType)))||
    !Array.isArray(roles)||!roles.every(role=>entityRoles.includes(role))||new Set(roles).size!==roles.length)
    throw new ServiceError(400,'INVALID_ENTITY_REGISTRATION','Informe um tipo de pessoa, documento válido e papéis cadastrais válidos.')
  return {personType,taxId:normalized,roles}
}

export function readEntityRegistration(db:DatabaseSync,id:string):EntityRegistration|undefined {
  const row=db.prepare('SELECT person_type,tax_id FROM entity_registry WHERE id=?').get(id)
  if(!row)return undefined
  const roles=db.prepare('SELECT role FROM entity_roles WHERE entity_id=? ORDER BY role').all(id)
  return {personType:row.person_type as EntityRegistration['personType'],taxId:row.tax_id as string|null,
    roles:roles.map(({role})=>role as EntityRegistration['roles'][number])}
}

export function saveEntityRegistration(db:DatabaseSync,id:string,registration:EntityRegistration) {
  db.prepare('UPDATE entity_registry SET person_type=?,tax_id=? WHERE id=?')
    .run(registration.personType,registration.taxId,id)
  db.prepare('DELETE FROM entity_roles WHERE entity_id=?').run(id)
  const insert=db.prepare('INSERT INTO entity_roles(entity_id,role) VALUES(?,?)')
  for(const role of registration.roles)insert.run(id,role)
}
