import {normalizeKnownContactPhone} from './phone.ts'

/** A rejected spelling is redundant only when all digits match independent linked evidence. */
export function normalizeWithLinkedPhone(raw:string,linkedPhone:string|null) {
  const normalized=normalizeKnownContactPhone(raw)
  if(normalized||!linkedPhone||!/^\+?[\d\s().-]+$/.test(raw))return normalized
  return raw.replace(/\D/g,'')===linkedPhone.slice(1)?linkedPhone:null
}
