import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// The input is the authenticated discovery response for the connector's own
// credential. This artifact carries descriptions and does not authorize calls.
export function operatorCatalog(discovery) {
  if (discovery?.ok !== true || discovery.operation !== 'operacoes.listar' ||
      !Array.isArray(discovery.data?.contracts)) throw new Error('Resposta de descoberta inválida.')
  return {
    operation: discovery.operation,
    contracts: discovery.data.contracts.filter(contract => contract.contractVersion === 1),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const discovery = JSON.parse(readFileSync(0, 'utf8'))
  process.stdout.write(JSON.stringify(operatorCatalog(discovery), null, 2) + '\n')
}
