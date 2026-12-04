import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {proofOAuth} from './oauth.ts'
import {startMcpProof} from './server.ts'

const [, , flag, configPath, portText] = process.argv
const port = Number(portText)
if (flag !== '--synthetic-hml' || !configPath || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Uso: node server/experimental/mcp-proof/run-oauth.ts --synthetic-hml CONFIG PORTA')
}
const oauth = proofOAuth(JSON.parse(readFileSync(configPath, 'utf8')))
const proof = await startMcpProof({enabled: true, environment: 'hml', oauth, port})
const input = createInterface({input: process.stdin})
const deadline = setTimeout(stop, 30 * 60 * 1000)
let stopping = false

function stop() {
  if (stopping) return
  stopping = true
  clearTimeout(deadline)
  proof.revoke('proof-reader')
  proof.revoke('proof-writer')
  input.close()
  process.stdin.pause()
  void proof.close().catch(() => { process.exitCode = 1 })
}

input.on('line', line => {
  if (line === 'revoke-reader') proof.revoke('proof-reader')
  if (line === 'revoke-writer') proof.revoke('proof-writer')
  if (line === 'stop') stop()
})
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
console.log('Prova OAuth sintética iniciada em loopback por até 30 minutos.')
