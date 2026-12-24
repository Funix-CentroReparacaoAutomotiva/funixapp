# R5-B — Infraestrutura de conhecimento econômico

Este módulo é um compilador de referências econômicas externas, não substitui o motor de preços existente nem cria um segundo serviço global de publicação.

## Segurança

O repositório funixapp é **público**. Não armazenar nele custos, margens, tabelas privadas, taxas contratuais ou fornecedores reais. Todos os valores de fixtures/source.synthetic.json são **inventados e exclusivamente sintéticos**, sem correspondência pretendida com as decisões econômicas da FUNIX. A fonte privada e o canal de publicação autenticado dependem de aprovação institucional. Google Drive e Google Sheets não são fontes canônicas.

## Decisões da direção — 22/12/2026

As páginas do Geist 'Modelo econômico', 'Motor de orçamento e negociação', 'Motor de Cálculo', 'Tabela comercial', 'Fator de Cor', 'Fator de Risco', 'Multiplicador de Revenda', 'Orçamento', 'Negociação' e 'Dimensionamento técnico dos serviços' definem separação preço/custo/negociação, hipóteses provisórias por grupos, faixas orientativas, versionamento externo e rastreabilidade. Hipóteses aprovadas **não são resultados medidos**. As fórmulas de estimativa, taxas contratuais, critérios de calibração e distribuição de concessões ainda exigem validação. Páginas importadas com frontmatter não-validado não são prova de implantação.

## Componentes

- core.mjs: schema semântico com campos restritos; validação determinística de grupos, percentuais, dados ausentes, vigência, cobertura, mapeamento de IDs técnicos e custos; compilação canônica e SHA-256; estados de promoção explícitos; cálculo de contribuição isolado com inteiros em centavos.
- cli.mjs: compila releases imutáveis em diretório local por versão, verifica SHA e testa ativação/reversão de um ponteiro **apenas para artefatos sintéticos**. Este NÃO é o publicador global; R5-A definirá o envelope e os meios de publicação/reversão reais.
- fixtures/source.synthetic.json: dados integralmente sintéticos.
- tests/core.test.mjs: regressão determinística e proteção contra dupla contagem.
- contracts/R7.md: contrato de consumo proposto para a negociação, não integrado.

## Reprodução com Node 24

Execute na raiz do repositório:

    node --test tools/economic-knowledge/tests/*.test.mjs
    node tools/economic-knowledge/cli.mjs compile tools/economic-knowledge/fixtures/source.synthetic.json /tmp/funix-economic
    node tools/economic-knowledge/cli.mjs verify /tmp/funix-economic/synthetic-2026-12-22-v1
    node tools/economic-knowledge/cli.mjs activate-test /tmp/funix-economic/synthetic-2026-12-22-v1 /tmp/funix-economic/active.json
    node tools/economic-knowledge/cli.mjs rollback-test /tmp/funix-economic/synthetic-2026-12-22-v1 /tmp/funix-economic/active.json

Para demonstrar mudança entre versões, altere somente o version e os valores de uma cópia sintética, compile ambas e alterne o ponteiro entre elas. Não apontar para sistemas instalados. Mesmo nome de versão com conteúdo diferente gera conflito de imutabilidade.

## Modelo e condições

Os registros de grupos incluem identificação econômica, IDs técnicos externos (sem replicar catálogo), origem, data, classificação, confiança, preço neutro opcional, hipótese de contribuição, limites saudável e mínimo e estimativa de custo separada. Null indica ausência, nunca zero. Estimativa observada exige evidência e não se deduz automaticamente do preço negociado. Taxas registram método, parcelas, chave de cobertura, origem e vencimento.

Estados: synthetic (somente testes), candidate (compila, não promove), approved_calibrated (requer aprovação, calibração, mapeamentos e origem verificada). Estado aprovado é necessário mas **não suficiente** para publicação real, que requer os controles da R5-A e autorização. A unidade monetária é centavo inteiro em string; percentuais são texto decimal de até duas casas. Não há política de piso ou desconto ativada.

## Separação e dependências

**Precificação:** manter sem modificações server/pricing-engine.ts, server/pricing-config.ts e server/exact.ts. **Estimativa:** distinguir hipótese, custo observado, adicional de risco, tributo e taxa; custo não muda automaticamente com concessão. **R7:** preço negociado, condições de pagamento, projeção de taxas sobre o valor transacionado, cálculo de contribuição e registro das versões no orçamento autorizado, não alteração de documentos já emitidos.

**R5-A** lidera envelope comum de identificação, integridade, assinatura, publicação, seleção e rollback; esta frente entrega apenas domínio e adaptador. **R4** fornece categorias e mapeamentos técnicos. **R7** realiza integração contextual; contrato proposto neste módulo. **Direção/financeiro** deve autorizar local privado de autoria, validar taxas/tributos e calibrar hipóteses.

Limitações: nenhuma ingestão do catálogo real, nenhum contrato compartilhado já aprovado, nenhuma publicação em ambiente, nenhum serviço de atualização, nenhuma alteração de snapshot, schema, UI, banco ou motor. CI isolada não comprova implantação.

## Mapa integrado da configuração comercial

A API aceita um recorte privado para validação local via `FUNIX_NEGOTIATION_FILE`. Monte o arquivo fora do repositório, somente para leitura pelo servidor. O exemplo de contrato em `server/tests/negotiation-map.test.ts` usa valores fictícios. Informe versão, origem, taxas em pontos-base de PIX a 12x, faixas para componentes e grupos com IDs únicos de serviços. Cada trio de margens segue a ordem original, saudável e mínima. Confira o arquivo com `node --input-type=module -e "import {readReference} from './server/negotiation-reference.ts'; console.log(readReference(process.env.FUNIX_NEGOTIATION_FILE).digest)"`. Preserve cada versão e hash em armazenamento privado. Substitua o arquivo atomicamente para ativar ou voltar à versão anterior. Um hash diferente invalida a prévia selecionada na emissão.

A hipótese de referência neutra usa base × FD × quantidade, sem FV, FC e FR. Nos componentes vale o custo manual anterior ao MR. Limites somam custos por linha divididos pela fração de receita restante após a margem, arredondados para cima em centavos. A taxa incide apenas sobre o saldo no cartão. Tributos adicionais, custos incrementais e calibração seguem pendentes. Arquivo ausente ou inválido, serviço sem correspondência ou preço especial deixam o mapa sem classificação. A escolha permanece possível.

A versão emitida preserva a condição, o cálculo e a referência disponível. O PDF apresenta somente as condições comerciais, sem expor a estimativa interna. O aceite continua vinculado à versão emitida. A ativação fora do ambiente local depende de validação das hipóteses e do canal privado de publicação.
