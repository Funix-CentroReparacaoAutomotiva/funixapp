import {contactCatalog} from '../customer-catalog.ts'
import type {DatabaseSync} from 'node:sqlite'

export function installHistoryBoundaries(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_message_mutations (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      message_sequence INTEGER NOT NULL UNIQUE REFERENCES chat_messages(sequence) ON DELETE CASCADE
    );
  `)
  for(const [table,operation,source] of [
    ['chat_messages','UPDATE','NEW'],
    ['chat_message_state','INSERT','NEW'],
    ['chat_message_state','UPDATE','NEW'],
    ['chat_message_state','DELETE','OLD'],
  ]){
    const columns=table==='chat_messages'?['content_digest','kind','text','media','from_me','occurred_at']:
      ['revision_at','deleted','statuses','content_available']
    const when=operation==='UPDATE'? 'WHEN '+columns.map(field=>`NEW.${field} IS NOT OLD.${field}`).join(' OR '):''
    db.exec(`CREATE TRIGGER IF NOT EXISTS history_boundary_${table}_${operation}
      AFTER ${operation} ON ${table} ${when} BEGIN
      INSERT INTO chat_message_mutations(message_sequence)
      SELECT sequence FROM chat_messages WHERE conversation_id=${source}.conversation_id AND message_id=${source}.message_id
      ON CONFLICT(message_sequence) DO UPDATE SET revision=excluded.revision;
    END`)
  }
}

export function captureHistoryBoundary(db:DatabaseSync,members:string[]|null) {
  if(!members?.length||!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_message_mutations'").get())return null
  const row=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='chat_message_mutations'").get()
  return {revision:Number(row?.seq??0),members}
}

export function readHistoryBoundary(db:DatabaseSync,members:string[]) {
  const rows=db.prepare(`SELECT c.data FROM ${contactCatalog(db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE p.instance='funix_comercial' AND p.remote_jid IN (${members.map(()=>'?').join(',')})
    AND (json_extract(c.data,'$.ownershipEndedAt') IS NOT NULL OR json_extract(c.data,'$.civilPhone') IS NOT NULL)`).all(...members)
  if(!rows.length)return undefined
  let revision=Number.MAX_SAFE_INTEGER
  let proven=members
  for(const row of rows){
    const boundary=JSON.parse(String(row.data)).commercialHistoryBoundary
    if(!Number.isSafeInteger(boundary?.revision)||boundary.revision<0||!Array.isArray(boundary.members))
      return {revision:-1,members:[]}
    revision=Math.min(revision,boundary.revision)
    proven=proven.filter(member=>boundary.members.includes(member))
  }
  return {revision,members:proven}
}
