import {createRemoteJWKSet, jwtVerify} from 'jose'

type Keys = Parameters<typeof jwtVerify>[1]
export type OAuthOptions = {
  resource: string
  issuer: string
  jwks: string
  readerSubject: string
  writerSubject: string
  clientId: string
}
export type ProofActor = 'proof-reader' | 'proof-writer'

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
  if (resource.pathname !== '/mcp' || issuer.origin !== jwks.origin ||
      !options.clientId || !options.readerSubject || !options.writerSubject || options.readerSubject === options.writerSubject) {
    throw new Error('Recurso, emissor e sujeitos sintéticos inválidos.')
  }
  const keys = testKeys ?? createRemoteJWKSet(jwks)
  const metadataPath = '/.well-known/oauth-protected-resource/mcp'
  return {
    host: resource.host,
    metadataPath,
    challenge: `Bearer resource_metadata="${resource.origin}${metadataPath}", scope="funix.proof"`,
    metadata: {
      resource: resource.href,
      authorization_servers: [options.issuer],
      scopes_supported: ['funix.proof'],
      bearer_methods_supported: ['header'],
    },
    async actor(token: string): Promise<ProofActor | undefined> {
      const {payload} = await jwtVerify(token, keys, {
        issuer: options.issuer, audience: options.resource, algorithms: ['RS256'],
        typ: 'at+jwt', requiredClaims: ['sub', 'iat', 'exp', 'client_id'], maxTokenAge: '10m',
      })
      if (payload.client_id !== options.clientId || payload.aud !== options.resource || payload.exp! - payload.iat! > 600 ||
          typeof payload.scope !== 'string' || !payload.scope.split(' ').includes('funix.proof')) return
      if (payload.sub === options.readerSubject) return 'proof-reader'
      if (payload.sub === options.writerSubject) return 'proof-writer'
    },
  }
}
