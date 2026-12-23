// R5-B v1: one slot per coverage, integer cents, symmetric rounding in basis points.
// No lookup of real economic parameters. Missing hypotheses never imply zero.
export type Hypotheses = {
  proposal: string
  direct: string
  deposit: string
  installments: string
  fee: string
  tax: string
}

function hundredths(raw: string) {
  const match = /^(\d{1,14})(?:[.,](\d{1,2}))?$/.exec(raw.trim())
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : null
}

export function decimal(value: bigint) {
  const digits = (value < 0n ? -value : value).toString().padStart(3, '0')
  return (value < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2)
}

export function simulate(draft: Hypotheses) {
  const revenue = hundredths(draft.proposal)
  const direct = hundredths(draft.direct)
  const deposit = hundredths(draft.deposit)
  const feeRate = hundredths(draft.fee)
  const taxRate = hundredths(draft.tax)
  if (revenue === null || direct === null || deposit === null || feeRate === null || taxRate === null)
    return {error: 'Preencha todos os valores sem milhares e com até duas casas decimais. Informe zero quando aplicável.'} as const
  if (feeRate > 10000n || taxRate > 10000n)
    return {error: 'Informe percentuais entre 0 e 100.'} as const
  if (deposit > revenue) return {error: 'A entrada supera a proposta.'} as const
  if (!/^\d{1,3}$/.test(draft.installments)) return {error: 'Informe o número inteiro de parcelas com até três dígitos.'} as const
  const count = BigInt(draft.installments)
  const balance = revenue - deposit
  if (balance === 0n && count !== 0n) return {error: 'Sem saldo, informe zero parcelas.'} as const
  if (balance > 0n && (count === 0n || count > balance))
    return {error: 'Divida o saldo em parcelas de pelo menos um centavo.'} as const

  const fee = (balance * feeRate + 5000n) / 10000n
  const tax = (revenue * taxRate + 5000n) / 10000n
  const totalCosts = direct + fee + tax
  const contribution = revenue - totalCosts
  const magnitude = contribution < 0n ? -contribution : contribution
  const basisPoints = revenue === 0n ? null :
    (contribution < 0n ? -1n : 1n) * ((magnitude * 20000n + revenue) / (2n * revenue))
  return {
    error: null, fee, tax, totalCosts, contribution, basisPoints,
    installment: count ? balance / count : 0n,
    extraCentCount: count ? balance % count : 0n,
    count,
  } as const
}
