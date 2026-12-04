# FunixERP — catálogo de capacidades da Fase 2A

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

A descoberta continua em `POST /api/integrations/ai-tools/v1`, com `operation: "operacoes.listar"` e `arguments: {}`. A resposta v1 conserva as coleções existentes. Os cinco contratos do piloto incluem `contractVersion: 1`, finalidade, argumentos, efeito, retorno, erros e acesso efetivo. As listas de operações e de lote continuam filtradas pela credencial. A API verifica a autorização de novo na execução. Um contrato recebido anteriormente não é uma concessão.

As definições da fatia estão em `server/ai-contracts.ts`. Os handlers consultam as chaves admitidas e reaproveitam os limites de busca e nota. A validação de domínio continua nos serviços existentes. `mode` e `requiresIdempotencyKey` usam a classificação da execução. `access` descreve o contexto da descoberta, as alternativas de escopo, a elegibilidade para lote e a confirmação exigida em chamada direta. O lote mantém sua própria aprovação.

| Capacidade | Composição e limites |
| --- | --- |
| `atendimento.buscar` | Busca por referência, como nome, telefone ou número AT. Até 20 resultados. A resposta pode indicar mais itens, mas a entrada v1 não aceita paginação. Refine o termo e confira a identidade antes de escrever. |
| `atendimento.consultar` | Use `items[].id`, o identificador técnico, para obter a revisão corrente, notas e referências. O número de exibição serve à busca e à comunicação. |
| `experiencia.consultar` | Use o mesmo identificador técnico em `atendimentoId`. `experience: null` indica que o Atendimento ainda não tem Experiência. As revisões da Experiência e do Atendimento têm usos distintos. |
| `oficina.patio` | Sem argumentos ou paginação. Cruze `vehicles[].experienceId` com `experience.id` e confira `atendimentoId`. Ausência desta visão não encerra nenhuma operação. |
| `atendimento.editar` | Para acrescentar nota interna, envie `id`, `revision` e `appendNote` com UUID idempotente no envelope. Os campos opcionais já existentes continuam disponíveis com as regras vigentes. |

Exemplo de tarefa composta em laboratório: localizar o Atendimento por referência, consultar seu estado, encontrar a Experiência e a entrada correspondente na visão do pátio, acrescentar uma nota interna e reler o Atendimento. Em uma repetição idempotente, compare `mutationRequestId` e releia o estado porque `data` pode vir nulo. Depois de um timeout, repita o mesmo comando e a mesma chave. Em `VERSION_CONFLICT`, releia e decida a partir do estado atual. Em `AI_IDEMPOTENCY_CONFLICT`, a chave já identifica outro comando. `AI_SCOPE_REQUIRED` exige competência concedida. Em PROD, `AI_CONFIRMATION_REQUIRED` continua aplicável.

## Representação para adaptadores

`node scripts/operador-n8n/catalogo.mjs < descoberta-sintetica.json` gera um JSON com os contratos ricos a partir da resposta filtrada de descoberta. Um futuro adaptador MCP pode consumir os mesmos contratos e manter o efeito de escrita ao anunciar a ferramenta. A exportação é descritiva. O gerador instalado do n8n ainda aplica suas próprias restrições de argumentos e projeção, inclusive a visão limitada dos resultados. Nenhuma instalação ou atualização de workflow faz parte desta fase.

## Cobertura e lacunas

- Cinco contratos completos no piloto. Orçamentos, conversas, diário, financeiro, documentos, demais operações de oficina e lote preservam a descoberta anterior.
- Próxima prioridade é unificar filtros e paginação de busca entre domínios, mantendo os vínculos e as restrições atuais. O limite fixo da busca de Atendimento v1 permanece.
- Consolidar a representação de argumentos no gerador do n8n quando for possível compatibilizar os limites e a projeção existentes. Validar cada nova capacidade no canal correspondente.
- Concessões persistentes e aprovações verificáveis ficam para a fase de autorização. A habilitação comercial/financeira produtiva continua na PR #415.

A evidência desta entrega é um cliente HTTP local com SQLite sintético. O teste começa pela descoberta, exporta os contratos para o formato do adaptador, percorre os vínculos, confirma a escrita por releitura e verifica erros de escopo, parâmetros, revisão e idempotência. O teste não usa ChatGPT, n8n ativo ou dados reais.
