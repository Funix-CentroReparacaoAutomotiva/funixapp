import {createRemoteJWKSet, jwtVerify} from 'jose'

type Keys = Parameters<typeof jwtVerify>[1]
export type OAuthOptions = {
  resource: string
  issuer: string
  jwks: string
  clients: {clientId: string, readerSubject: string, writerSubject: string}[]
}

function httpsUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== value) {
    throw new Error('Configure URLs HTTPS canônicas para a prova OAuth.')
  }
  return url
}

export function proofOAuth(options: OAuthOptions, testKeys?: Keys) {
  const resource = httpsUrl(options.resource)
  const issuer = httpsUrl(options.issuer)
  const jwks = httpsUrl(options.jwks)
  const clients = options.clients
  if (resource.pathname !== '/mcp' || issuer.origin !== jwks.origin ||
      !Array.isArray(clients) || clients.length < 1 || clients.length > 2 ||
      clients.some(c => !c || ![c.clientId, c.readerSubject, c.writerSubject].every(v => typeof v === 'string' && v.trim())) ||
      new Set(clients.map(c => c.clientId)).size !== clients.length ||
      new Set(clients.flatMap(c => [c.readerSubject, c.writerSubject])).size !== clients.length * 2) {
    throw new Error('Recurso, emissor, clientes ou sujeitos sintéticos inválidos.')
  }
  const grants = clients.flatMap((client, index) => [
    {clientId: client.clientId, subject: client.readerSubject, actor: `proof-${index + 1}-reader`, write: false},
    {clientId: client.clientId, subject: client.writerSubject, actor: `proof-${index + 1}-writer`, write: true},
  ])
  const keys = testKeys ?? createRemoteJWKSet(jwks)
  const metadataPath = '/.well-known/oauth-protected-resource/mcp'
  return {
    grants,
    host: resource.host,
    metadataPath,
    challenge: `Bearer resource_metadata="${resource.origin}${metadataPath}", scope="funix.proof"`,
    metadata: {
      resource: resource.href,
      authorization_servers: [options.issuer],
      scopes_supported: ['funix.proof'],
      bearer_methods_supported: ['header'],
    },
    async actor(token: string): Promise<string | undefined> {
      const {payload} = await jwtVerify(token, keys, {
        issuer: options.issuer, audience: options.resource, algorithms: ['RS256'],
        typ: 'at+jwt', requiredClaims: ['sub', 'iat', 'exp', 'client_id'], maxTokenAge: '10m',
      })
      if (payload.aud !== options.resource || payload.exp! - payload.iat! > 600 ||
          typeof payload.scope !== 'string' || !payload.scope.split(' ').includes('funix.proof')) return
      return grants.find(grant => grant.clientId === payload.client_id && grant.subject === payload.sub)?.actor
    },
  }
}
