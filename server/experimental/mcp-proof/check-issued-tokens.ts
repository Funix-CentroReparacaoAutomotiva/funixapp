import {readFileSync} from 'node:fs'
import {proofOAuth} from './oauth.ts'

try {
  const [, , config] = process.argv
  if (!config) throw new Error()
  const oauth = proofOAuth(JSON.parse(readFileSync(config, 'utf8')))
  // Pass two access tokens through private stdin, one per line, reader first.
  const [reader, writer, ...extra] = readFileSync(0, 'utf8').trim().split(/\r?\n/)
  if (!reader || !writer || extra.length ||
      await oauth.actor(reader) !== 'proof-reader' ||
      await oauth.actor(writer) !== 'proof-writer') throw new Error()
  console.log('Tokens emitidos: assinatura, tipo, emissor, audiência única, cliente, escopo, validade e sujeitos verificados.')
} catch {
  console.error('A verificação dos dois tokens emitidos falhou.')
  process.exitCode = 1
}
