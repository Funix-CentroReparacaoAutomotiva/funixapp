import {ServiceError} from './errors.ts'
import {atypicalPhone,normalizeCadastralPhone} from './phone.ts'

export function confirmedPhones(input:unknown):string[] {
  if(input===undefined)return []
  if(!Array.isArray(input)||input.length>100||input.some(v=>typeof v!=='string'||v.length>250))
    throw new ServiceError(400,'INVALID_CONTACT_PHONE','Confirmação de telefone inválida.')
  return input
}

export function checkNewPhone(raw:string,confirmed:string[],previous?:string) {
  if(!raw.trim()||raw.trim()===previous)return
  const normalized=normalizeCadastralPhone(raw)
  if(!normalized)throw new ServiceError(400,'INVALID_CONTACT_PHONE','Informe um telefone com pelo menos um dígito.')
  if(normalized===previous)return
  if(atypicalPhone(raw)&&!confirmed.includes(raw.trim()))
    throw new ServiceError(422,'ATYPICAL_CONTACT_PHONE','Este número está fora do formato habitual. Deseja salvar assim mesmo?')
}
