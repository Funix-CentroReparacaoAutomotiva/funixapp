# R5-A / R5-B — proposta de contrato, aguardando aceite R5-A

A coordenação recomenda o repositório privado funix-knowledge. Criação depende de autorização. Domínios technical e economic independentes em autoria, schema, validação, compilação, versão, ativação e rollback. R5-A lidera infraestrutura comum; R5-B mantém semântica econômica.

Proposta de layout privado: domains/technical, domains/economic, publication/. Cada compilador entrega payload canônico, domain, contentSchema, sourceVersion, digest e dependências de catálogo. R5-A define envelope autenticado, identidade do publicador, evidência de aprovação, autorização, trilha auditável e ponteiro independente por domínio e ambiente. SHA-256 sozinho não autentica. O manifesto atual é local e não constitui autorização; eligibleForPromotion permanece false até integração confiável.

Publicação e reversão devem verificar assinatura/autorização, compatibilidade de catálogo, vigência e integridade; falhar sem alterar ponteiro se inválido. Rollback não altera snapshots históricos nem outro domínio. R4 fornece IDs estáveis; R7 consome versão econômica e registra referência imutável. Ausência de dados não é zero.

Dados reais, payloads, logs, caches, releases e endpoints de consumo devem permanecer privados, com menor privilégio e sem exposição ao cliente não autorizado. CI pública exclusivamente sintética, sem credenciais ou acesso à fonte privada. Não usar Drive/Sheets como fonte canônica. Nenhum deploy, merge ou publicação real autorizado.

Pendências: aceite R5-A do envelope, política de acesso e assinatura, armazenamento/retention, catálogo R4, calibração e taxas, integração R7. Testes conjuntos devem demonstrar isolamento de domínio, rejeição de adulteração e rollback independente. Layout e nomes de campos são proposta, não decisão unilateral.

## Ensaio local sintético (#490)

Execute `node --test tools/economic-knowledge/tests/publication.test.mjs` com Node 24. A suíte R5-B existente também inclui esses testes.

`tools/knowledge/synthetic-registry.mjs` mantém versões e histórico em memória por domínio no único ambiente `local-test`. O teste assina um envelope com Ed25519 usando chaves efêmeras geradas no processo. Publicador, chave pública e aprovações por digest vêm de uma política de teste separada. Ativação e reversão verificam novamente assinatura, aprovação, catálogo, vigência e artefato antes de registrar a seleção. O compilador técnico sintético v2 aceita somente Sinal Alfa e Sinal Beta com IDs explícitos de diagnóstico, serviço e dimensão. A ordem dos exemplos de entrada não altera o digest. A econômica passa pelo compilador R5-B.

O ensaio não estabelece política institucional, armazenamento durável, autenticação de usuários ou canal de distribuição. Nenhum dado deve ser publicado a partir dele. A promoção real permanece desabilitada.

O servidor pode receber a função retornada por `createSyntheticReader(registry)`. Cada chamada `read(domain)` revalida a versão ativa com a política e a data atuais. Devolve uma cópia de `manifest` e `payload` com `publisher` e `approvalRef`, ou lança erro em caso de ausência ou invalidação. O consumidor deve indicar indisponibilidade e preservar a edição manual. Não enviar o artefato integral ao navegador. Não selecionar itens pela posição no catálogo.
