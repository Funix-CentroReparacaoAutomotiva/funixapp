import{createHash}from'node:crypto'
import{COMMERCIAL_CURATION}from'../shared/commercial-curation.ts'
export const CURATION_STAMP={version:COMMERCIAL_CURATION.version,digest:createHash('sha256').update(JSON.stringify(COMMERCIAL_CURATION)).digest('hex')}

// Accepted only for upgrading an existing configuration. Never used for calculation.
export const LEGACY_CURATION_STAMP={
 version:'funix-commercial-2026-11-01-v1',
 digest:'6f982cffccc7a573f209f3fd625f4482b6225840ea23b075190ad513b424c5ea'
}
export function knownCurationStamp(value:unknown){
 return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===2 &&
  'version' in value && 'digest' in value &&
  [CURATION_STAMP,LEGACY_CURATION_STAMP].some(s=>value.version===s.version && value.digest===s.digest)
}
