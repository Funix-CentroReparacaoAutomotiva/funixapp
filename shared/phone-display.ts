/** Presentation only. Never change persisted values, infer a missing DDD or
 * add a subscriber digit. Unknown/incomplete legacy values remain untouched. */
export function formatPhoneDisplay(value:string|null|undefined):string {
  if(!value)return ''
  const trimmed=value.trim()
  if(/@(?:s\.whatsapp\.net|lid|c\.us|g\.us|broadcast)$/i.test(trimmed))return ''
  if(!/^\+?[0-9\s().-]+$/.test(trimmed))return value
  const digits=trimmed.replace(/\D/g,'')
  const national=trimmed.startsWith('+')
    ?digits.startsWith('55')?digits.slice(2):''
    :digits.startsWith('55')&&(digits.length===12||digits.length===13)?digits.slice(2):digits
  if(/^[1-9][0-9][0-9]{8,9}$/.test(national)) {
    const local=national.slice(2)
    return '('+national.slice(0,2)+') '+local.slice(0,-4)+'-'+local.slice(-4)
  }
  if(/^351[0-9]{9}$/.test(digits)&&trimmed.startsWith('+'))
    return '+351 '+digits.slice(3,6)+' '+digits.slice(6,9)+' '+digits.slice(9)
  return value
}
