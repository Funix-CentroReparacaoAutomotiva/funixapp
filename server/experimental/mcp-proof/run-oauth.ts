import {spawn} from 'node:child_process'
import type {ChildProcess} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {proofOAuth} from './oauth.ts'
import {startMcpProof} from './server.ts'

const [, , flag, configPath, portText, ingress, ...extra] = process.argv
const port = Number(portText)
if (flag !== '--synthetic-hml' || extra.length || (ingress !== undefined && ingress !== '--ngrok') || !configPath || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Uso: node server/experimental/mcp-proof/run-oauth.ts --synthetic-hml CONFIG PORTA [--ngrok]')
}
const oauth = proofOAuth(JSON.parse(readFileSync(configPath, 'utf8')))
const publicUrl = new URL(oauth.metadata.resource)
if (ingress && (!publicUrl.hostname.endsWith('.ngrok-free.dev') || publicUrl.port)) {
  throw new Error('Use o domínio gratuito reservado pelo ngrok para a prova.')
}
const proof = await startMcpProof({enabled: true, environment: 'hml', oauth, port})
const input = createInterface({input: process.stdin})
const deadline = setTimeout(stop, 30 * 60 * 1000)
let stopping = false
let tunnel: ChildProcess | undefined

function stop() {
  if (stopping) return
  stopping = true
  clearTimeout(deadline)
  if (tunnel && tunnel.exitCode === null && tunnel.signalCode === null) {
    tunnel.kill('SIGTERM')
    const force = setTimeout(() => tunnel?.kill('SIGKILL'), 2000)
    tunnel.once('exit', () => clearTimeout(force))
  }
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
// Open ingress only after checking the loopback authentication boundary.
try {
  const anonymous = await fetch(proof.url, {method: 'POST', signal: AbortSignal.timeout(3000)})
  if (anonymous.status !== 401 || anonymous.headers.get('www-authenticate') !== oauth.challenge) {
    throw new Error('A fronteira de autenticação local falhou.')
  }
  if (ingress && !stopping) {
    tunnel = spawn('ngrok', ['http', '--url', publicUrl.origin, '--inspect=false', '--log=false',
      `http://127.0.0.1:${port}`], {stdio: 'ignore'})
    tunnel.once('error', () => { console.error('Falha ao iniciar ngrok.'); process.exitCode = 1; stop() })
    tunnel.once('exit', () => {
      if (!stopping) { console.error('ngrok encerrou a conexão.'); process.exitCode = 1; stop() }
    })
  }
} catch {
  console.error('Falha na verificação local antes de habilitar o ingresso.')
  process.exitCode = 1
  stop()
}
if (!stopping) console.log('Prova OAuth sintética iniciada em loopback por até 30 minutos.')
