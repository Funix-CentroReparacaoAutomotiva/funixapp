import {normalizeKnownContactPhone} from './phone.ts'

/** A rejected spelling is redundant only when all digits match independent linked evidence. */
export function normalizeWithLinkedPhone(raw:string,linkedPhone:string|null) {
  const normalized=normalizeKnownContactPhone(raw)
  if(normalized||!linkedPhone||!/^\+?[\d\s().-]+$/.test(raw))return normalized
  const digits=raw.replace(/\D/g,'')
  const national=/^\+55[1-9][0-9]{9,10}$/.test(linkedPhone)&&!raw.startsWith('+')
    &&digits===linkedPhone.slice(3)
  return digits===linkedPhone.slice(1)||national?linkedPhone:normalized
}
