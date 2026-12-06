import type {DatabaseSync} from 'node:sqlite'

/** Authorization applies to the exact V48 image rechecked by the offline runner. */
export const auditedV48Sha='be50f673915e21e3b4f8a321e9d2868314bd5497d107a46a375a1cec08f97884'

export function auditedDiscardValues(source:DatabaseSync,verifiedSha:string) {
  const values=new Map<string,string>()
  if(verifiedSha!==auditedV48Sha)return values
  const rows=source.prepare(`SELECT a.id,a.phone,a.phone_normalized FROM atendimentos a
    JOIN atendimento_numbers n ON n.atendimento_id=a.id
    WHERE n.number IN (2,3,8,19,37,46,85)`).all()
  if(rows.length!==7||rows.some(r=>!String(r.phone??'').trim()||String(r.phone_normalized??'').trim()))
    throw Error('Os sete escalares autorizados não correspondem ao manifesto da cópia auditada.')
  for(const row of rows)values.set(String(row.id),String(row.phone))
  return values
}
