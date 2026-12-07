export function normalizePhone(phone: string): string | null {
  const clean = phone.replace(/[\s().-]/g, '')
  return /^\+[1-9]\d{7,14}$/.test(clean) ? clean : null
}

/** Only complete Brazilian national numbers or explicit country code without '+'.
 * Never add a subscriber digit, guess DDD, strip extensions, or repair a different number.
 */
export function normalizeCustomerPhone(raw:string):string|null {
  const exact=normalizePhone(raw)
  if(exact && !exact.startsWith('+55'))return exact
  if(raw.trim().startsWith('+')&&!exact)return null
  if(!/^[0-9\s().-]+$/.test(exact?.slice(1)??raw.trim()))return null
  const digits=(exact?.slice(1)??raw).replace(/[\s().-]/g,'')
  const national=(digits.length===12||digits.length===13)&&digits.startsWith('55')?digits.slice(2):digits
  if(exact&&national===digits)return null
  const ddd=/^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])$/
  if(!ddd.test(national.slice(0,2))||! /^(?:[2-5]\d{7}|9\d{8})$/.test(national.slice(2)))return null
  return '+55'+national
}

/** Civil input only: accept the Brazilian national trunk prefix or a two-digit
 * carrier selection prefix. Do not use for provider JIDs or SQLite V25 keys.
 * Existing stored text is not implicitly rewritten. */
export function normalizeCustomerInputPhone(raw:string):string|null {
  const canonical=normalizeCustomerPhone(raw)
  if(canonical)return canonical
  const value=raw.trim()
  if(!/^0[0-9\s().-]+$/.test(value))return null
  const digits=value.replace(/[\s().-]/g,'')
  if(digits.length===11||digits.length===12)return normalizeCustomerPhone(digits.slice(1))
  if((digits.length===13||digits.length===14)&&/^[1-9]\d$/.test(digits.slice(1,3)))
    return normalizeCustomerPhone(digits.slice(3))
  return null
}

/** Only rewrite the newly accepted dialing prefixes, not legacy presentation
 * of already valid numbers. The persisted key uses the unchanged V25 rules. */
export function canonicalizeCustomerInputPhone(raw:string):string {
  return normalizeCustomerPhone(raw)?raw:normalizeCustomerInputPhone(raw)??raw
}

/** Display search only. Callers that resolve identities must use exact normalization. */
export function phoneSearchFragment(value:string) {
  if(!/^[+\d().\s-]+$/.test(value))return null
  const digits=value.replace(/\D/g,'')
  return digits.length>=4?digits:null
}

/** A known international number can be stored independently of local dialing rules. */
export function normalizeKnownContactPhone(raw:string):string|null {
  const dialable=normalizeCustomerInputPhone(raw)
  if(dialable)return dialable
  const compact=raw.trim().replace(/[\s().-]/g,'')
  if(/^55\d{10}$/.test(compact))return '+'+compact
  return normalizePhone(raw.trim())
}

/** Store known values using the existing national/international conventions.
 * For atypical values, strip only visual separators from an unambiguous number. */
export function normalizeCadastralPhone(raw:string):string|null {
  const value=raw.trim()
  if(!/\d/.test(value)||value.length>250||/[\p{Cc}\p{Cf}]/u.test(value))return null
  const compact=/^[+\d\s().-]+$/.test(value)?value.replace(/[\s().-]/g,''):value
  return normalizeCustomerPhone(value)??normalizePhone(value)??(/^55\d{10}$/.test(compact)?'+'+compact:compact)
}

export function atypicalPhone(raw:string) {
  return !!normalizeCadastralPhone(raw)&&!normalizeCustomerPhone(raw)
}
