# syntax=docker/dockerfile:1
FROM node:24.19.0-bookworm-slim AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
# Optional CA mount for managed development environments; not stored in layers.
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npm ci --no-audit --no-fund
COPY tsconfig*.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
COPY shared ./shared
RUN npm run build
ARG APP_REVISION=development
RUN APP_REVISION="$APP_REVISION" node --input-type=module -e \
    'import {writeFileSync} from "node:fs"; const revision=process.env.APP_REVISION; if (!/^(development|[a-f0-9]{40})$/.test(revision)) process.exit(1); writeFileSync("dist/release.json", JSON.stringify({revision}));'

FROM nginxinc/nginx-unprivileged:1.28-alpine AS web
COPY --chmod=0644 deploy/nginx.conf /etc/nginx/nginx.conf
COPY --from=web-build /app/dist /usr/share/nginx/html
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -Y off -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
# Avoid entrypoint scripts that try to modify the read-only filesystem.
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]

# Only the homologation Web image contains the read-only orchestration dashboard.
# The standard 'web' target above is unchanged and remains dashboard-free.
FROM web AS web-hml-painel
# Preserve the unprivileged runtime while creating a traversable static directory.
# COPY --chmod=0644 on files can otherwise create /painel with mode 0644 (HTTP 403).
USER 0:0
RUN mkdir -p /usr/share/nginx/html/painel && chmod 0755 /usr/share/nginx/html/painel
COPY --chmod=0644 deploy/painel-hml-nginx.conf /etc/nginx/nginx.conf
COPY --chmod=0644 docs/design/painel-orquestracao/index.html /usr/share/nginx/html/painel/index.html
COPY --chmod=0644 docs/design/painel-orquestracao/styles.css /usr/share/nginx/html/painel/styles.css
COPY --chmod=0644 docs/design/painel-orquestracao/app.mjs /usr/share/nginx/html/painel/app.mjs
COPY --chmod=0644 docs/design/painel-orquestracao/model.mjs /usr/share/nginx/html/painel/model.mjs
COPY --chmod=0644 docs/design/painel-orquestracao/snapshot.json /usr/share/nginx/html/painel/snapshot.json
USER 101:101

FROM node:24.19.0-bookworm-slim AS api
ENV NODE_ENV=production FUNIX_API_HOST=0.0.0.0 FUNIX_API_PORT=8787
WORKDIR /app
# Node 24 runs the erasable TypeScript directly; no runtime npm dependencies.
COPY --chown=node:node package.json ./
COPY --chown=node:node server/*.ts ./server/
COPY --chown=node:node server/chat/*.ts ./server/chat/
COPY --chown=node:node server/erp/*.ts ./server/erp/
# Opt-in Evolution read adapter is imported by the backend bootstrap, even when disabled.
COPY --chown=node:node server/experimental/evolution-read/*.ts ./server/experimental/evolution-read/
COPY --chown=node:node server/data ./server/data
COPY --chown=node:node server/templates ./server/templates
COPY --chown=node:node shared ./shared
# Exact local dependencies of the fiscal reservation library; no signer or sender.
COPY --chown=node:node scripts/fiscal/nfse-confirmation.mjs scripts/fiscal/nfse-dps-draft.mjs scripts/fiscal/nfse-poc.mjs ./scripts/fiscal/
USER node
# Import the inactive library at build time to catch missing runtime modules.
# No database, credentials, network operation or fiscal transmission.
RUN --network=none node --input-type=module -e 'await import("./server/fiscal-experience-reservations.ts")'
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
    CMD node -e 'fetch("http://127.0.0.1:8787/api/ready",{signal:AbortSignal.timeout(2000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))'
CMD ["node", "--use-env-proxy", "server/index.ts"]
