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
