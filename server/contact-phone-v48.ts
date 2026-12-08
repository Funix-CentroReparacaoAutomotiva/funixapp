import type {DatabaseSync} from 'node:sqlite'
import {canonicalPhoneCompactionInventory,compactCanonicalContactPhones} from './contact-phone-storage.ts'
import {separateRegularizedContactPhones} from './contact-phone-regularization.ts'

/** Complete V48 transformation. Caller owns the transaction and the version
 * receipt. Registered for explicit target V48 in migrate(); V47 remains the startup default. */
export function applyContactPhoneV48(db:DatabaseSync) {
 if(!db.isTransaction)throw Error('V48 requires a caller-owned transaction')
 const inventory=canonicalPhoneCompactionInventory(db)
 const {compacted}=compactCanonicalContactPhones(db)
 const {regularized}=separateRegularizedContactPhones(db)
 if(compacted!==inventory.eligible||regularized!==inventory.civilRegularizations)
   throw Error('V48 transformation diverges from inventory')
 if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||
   db.prepare('PRAGMA foreign_key_check').all().length)
   throw Error('V48 integrity check failed')
 return {compacted,regularized}
}

/** Read-only lineage check shared by startup and offline inspection. */
export function assertContactPhoneV48Lineage(db:DatabaseSync) {
 const required=[['view','contact_channel_identity'],['trigger','contact_historical_phone_immutable'],
   ['trigger','contact_canonical_text_insert'],['trigger','contact_canonical_text_update'],
   ['trigger','customer_phone_key_insert'],['trigger','customer_phone_key_update'],
   ['trigger','customer_ended_contact_immutable'],['trigger','customer_contact_owner_transfer'],
   ['index','customer_contact_phone_unique']]
 const exists=db.prepare('SELECT 1 FROM sqlite_schema WHERE type=? AND name=?')
 if(required.some(([type,name])=>!exists.get(type!,name!))||
   !db.prepare('PRAGMA table_info(contacts)').all().some(c=>c.name==='historical_phone_normalized'))
   throw Error('A versão 48 deste banco pertence a outra trilha de migrações. Use uma revisão compatível.')
}
