# #422 — Autonomia operacional: primeiro incremento de composição

Proposta em desenvolvimento, sem autorização de publicação, merge, deploy ou concessão PROD. A arquitetura continua sendo a de [funixerp-mcp.md](funixerp-mcp.md). Não modifica motor comercial, tabelas, catálogo de serviços, preços, históricos, credenciais ou workflows instalados.

## Alteração de alçada proposta

| Operação | Antes (PROD, descoberta 04/12/2026) | Candidata à delegação explícita |
| --- | --- | --- |
| servico.editar | não disponível | sim, somente composição em elaboração e sem alteração de atributos de linhas habilitadas em outros cenários |
| cenario.criar | lote supervisionado | sim, criação/duplicação com revisão |
| cenario.editar | lote supervisionado | sim, nome, flags e prazo de rascunho |
| orcamento.previa | consulta | inalterada |
| orcamento.emitir | lote supervisionado | inalterada até definição da alçada econômica e aprovação de negócio |
| demais operações | matriz atual | inalteradas neste incremento |

Cada nova operação exige concessão nominal à operação no perfil delegado. Credenciais existentes não recebem automaticamente operações novas. A lista de fallback do supervisor produtivo permanece a original; em especial não libera servico.editar por lote em PROD. Não há confirmação textual nem aprovação de lote pelo agente. Revisão, idempotência, recibo atômico e proteção de atendimento encerrado, aceite, Experiência/OS continuam aplicados.

Atributos das linhas são mestres compartilhados; flags são específicas de cenário. Se outra alternativa tiver a linha habilitada, a alteração de seus atributos via edição delegada é rejeitada com AI_COMPOSITION_REVIEW_REQUIRED. Use inclusão de uma alternativa de serviço e desligamento da linha antiga apenas no cenário pretendido; equivalentes não são duplicados. O comportamento de edição supervisionada não é alterado.

## Verificação e entrega

Testes de composição existentes passam a exercitar criação/edição de cenários e edição de serviço por HTTP delegado. Testam rejeição de mudança compartilhada, manutenção do histórico, revisão e recibos. A matriz de delegação verifica 23 candidatas à escrita direta (antes 20), manutenção das 20 rotinas originais de fallback, concessão antiga não ampliada e ausência de edição de serviço no supervisor PROD. Resultados de CI devem ser confirmados na PR; estes são testes escritos, não resultados.

Pendências da #422: prova sintética completa de três peças e lavagem com alvo R$ 4.500,00, auditoria dos demais contratos/domínios, interface de aprovação em linguagem empresarial, definição de limites de emissão, revisão independente, homologação e autorização específica de publicação/concessões. Não reabrir #420/#421.

Rollback: não conceder novas operações; após eventual publicação autorizada, revogar concessões nominais no servidor e regenerar catálogo/adaptador pelo fluxo vigente. Nenhuma migração de dados requerida.
