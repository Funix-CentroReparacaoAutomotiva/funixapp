import {test} from 'node:test'
import {openDatabase} from '../database.ts'
import {verifyAutonomousV51} from '../verify-autonomous-v51.ts'

test('V51 has no removed routes and receives WhatsApp independently of obsolete integration variables',async()=>{
  const db=openDatabase(':memory:',51)
  try {
    await verifyAutonomousV51(db,{})
    await verifyAutonomousV51(db,{FUNIX_CODA_SYNC_ENABLED:'true',CODA_API_TOKEN:'synthetic-unused',
      FUNIX_CODA_SYNC_SECRET:'synthetic-unused',FUNIX_CODA_RECONCILIATION_ENABLED:'true'})
  } finally { db.close() }
})
