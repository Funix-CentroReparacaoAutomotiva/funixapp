import {readFileSync} from 'node:fs'
import {proofOAuth} from './oauth.ts'

try {
  const [, , config] = process.argv
  if (!config) throw new Error()
  const oauth = proofOAuth(JSON.parse(readFileSync(config, 'utf8')))
  // Pass access tokens through private stdin in grant order.
  const tokens = readFileSync(0, 'utf8').trim().split(/\r?\n/)
  if (tokens.length !== oauth.grants.length) throw new Error()
  for (const [index, grant] of oauth.grants.entries()) {
    if (await oauth.actor(tokens[index]!) !== grant.actor) throw new Error()
  }
  console.log('Tokens emitidos: assinatura, tipo, emissor, audiência única, cliente, escopo, validade e sujeitos verificados.')
} catch {
  console.error('A verificação dos tokens emitidos falhou.')
  process.exitCode = 1
}
