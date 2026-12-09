# Issue #453 — consolidação física da titularidade de Contatos (V52)

## Incremento 1: pré-validação
Base main `adf65e5272da5c93307d89f17836e4c87ebf1aa3`, incluindo #454. Branch exclusiva; referências #450 (1ff176f7) e #452 (7c0015ab) permanecem independentes, sem duplicação de commits nesta etapa.

Este incremento não altera o schema, o runtime nem a versão de startup. Introduz uma função de pré-validação V51, destinada à futura transação V52, e testes sintéticos. Rejeita divergência null-safe dos dois ponteiros, titular inexistente, FK/integridade inválidas, escolhas principais inconsistentes e contextos de período ativos incompatíveis. Não tenta reconciliar identidades nem invalida períodos históricos por estarem encerrados.

Ainda não é a migração V52. Faltam a conferência exaustiva de consumidores, inventário antes/depois via #452, reconstrução da tabela e objetos dependentes, adaptação dos leitores/escritores, integração experimental da #450, fingerprints, regressões, rollback intermediário e restauração/reexecução. A análise de vínculos ativos além dos contextos selecionados ainda precisa ser completada de acordo com a semântica de histórico.

## Validação e limites
Checkout direto neste ambiente indisponível (DNS GitHub e Node 22 local). A validação integrada usa o CI existente em PR draft, com checkout Node 24 e npm run check. O resultado deve ser conferido no GitHub Actions antes de qualquer aceite. Nenhuma cópia privada foi acessada. Nenhuma autorização de merge, deploy, HML, produção, bancos reais ou recuperação de contatos. Não fechar #453 por este incremento.

## Incremento 2: candidato físico, ainda não registrado
A remoção experimental utiliza ALTER TABLE contacts DROP COLUMN entity_id com foreign_keys=ON em transação e savepoint. Recria somente índice, duas views e quatro guardas mapeados, retira três triggers de espelhamento. O alias customer_catalog.entity_id é mantido; outras colunas entity_id não são alteradas. Objetos não mapeados devem bloquear o DDL, inclusive guardas UPDATE OF com coluna desconhecida. A validação inclui fingerprints de todas as tabelas sintéticas, FK, integrity_check, preservação do alias, guardas de transferência, falha intermediária por dependência desconhecida, rollback e reexecução. Não há registro V52, mudança de startup, alteração de consumidores ou execução fora de testes. Resultados do CI ainda precisam ser conferidos.

## Incremento 3: consumidores e alvo explícito V52
- A função contactOwnerColumn seleciona coluna física por schema, preservando os caminhos anteriores, inclusive V48. Os consumidores de cadastro e Chat mapeados foram adaptados; o alias externo continua estável.
- Portados os dois trechos de proteção da #450 (marcador channelVerificationRequired na edição e verificação de envio independente), sem alterar a recuperação V51 nem os branches de origem. Integração experimental: antes de tornar esta PR definitiva, reconciliar com a #450 para não duplicar as mudanças.
- Registrada V52 como alvo explícito em migrate/openDatabase. O default e a seleção application permanecem inalterados. Testes novos: múltiplos participantes, edição, criação com/sem titular, reexecução, rejeição de downgrade, marcador de verificação e bloqueio de envio. Não se declara execução bem-sucedida antes do CI.
- Ainda faltam inventário #452 comparativo, mapa exaustivo de consumidores, recuperação/regressões da #450, histórico transferido e aliases, ensaio de restauração e validação completa. Não promover a PR a pronta para revisão.

## Incrementos 4–5: evidência e reforço das invariantes
- CI da #455, revisão 30d3505f: 11/11 workflows aprovados; job 147962333193, run 48203750481: 1.224 + 8 testes Node, zero falhas, verificações adicionais aprovadas, publish/deploy skipped.
- Ensaio descartável #457, revisão ec2a6f7f, run 48203781834: 1.232 + 8 testes Node aprovados, zero falhas, job completo aprovado, publish/deploy skipped. Recuperação original #450, inventário #452, replay e restauração sintética aprovados. O ensaio não deve ser mesclado como duplicação das PRs de origem.
- Novo incremento adiciona verificação da linhagem V52 no reopen, validações estruturais dos vínculos fixados e seleções legadas inválidas e regressões com titular transferido/reativado, contexto nativo, segunda transferência, rollback de seleção inconsistente e recibo V52 falso. Vínculos históricos preservados, inclusive ativos para leitura; não exigir participante atual em cada vínculo histórico. CI deste incremento ainda pendente.
- Mapa dirigido ampliado (comentário #455 7536936249): customers/chat runtime adaptados; customer_catalog é alias; primary-entity/app já usam owner_entity_id; historical-dialing e recuperações V25–51 limitados à sua versão. Busca exaustiva de checkout e cópia privada não disponíveis neste ambiente. Não liberar V52 nem fechar a issue até nova validação e decisão sobre ensaio privado.

## Incremento 6: fechamento das evidências sintéticas
- Revisão e109e382 (#455): 11/11 workflows aprovados; run 48204760731, job 147965718945, 1.227 + 8 testes Node e 24 + 185 testes Python, zero falhas; publicação e deploy ignorados.
- Revisão 198f1268 (#457): run 48204808432, job 147965883500, 1.235 + 8 testes Node e 24 + 185 testes Python, zero falhas; publicação e deploy ignorados. Aprovadas as regressões de titularidade transferida, seleção histórica, recuperação V51, PN/LID, replay, falso recibo V52 e restauração sintética.
- Incremento atual: teste adicional com orçamento emitido, OS autorizada e PDF em cache, fingerprints de todas as tabelas (exceto recibo V52), comparação integral de colunas e FKs de Contatos, objetos de schema não relacionados e identidade projetada. Resultado ainda pendente.
- A busca de código do conector permanece inconclusiva. No ensaio #457 será produzido mapa textual de candidatos no checkout completo do CI, sem mudança de workflow. Ocorrência textual não demonstra dependência física: classificar antes do aceite.
- A V52 continua um alvo explícito de desenvolvimento, sem promoção automática no startup. Após aprovação, revisar as dependências #450/#452, compatibilidade de main e protocolo de rollback; somente depois, se autorizado, ensaiar cópia privada independente. Nenhuma operação em banco real nem release.

## Reconciliação após integração autorizada de #452 e #450
- Direção autorizou exclusivamente os merges #452 e #450 em main, mantendo proibidos deploy, HML, produção e bancos reais. Merge commits 2f2f6899 e 244e6ef2. O workflow existente publica imagens por SHA após CI da main; não aciona deploy automaticamente. Nenhuma alteração de release/workflow.
- A branch exclusiva #455 incorpora a nova base main 244e6ef2 sem alterar a main e sem promover esta PR. Árvore resultante mantém a implementação aprovada e os arquivos originais de #450/#452, sem duplicação. Os testes de integração/rollback da #457 passam a integrar a #455; o scanner textual e documentação experimental permanecem apenas na #457.
- CI da revisão anterior 86f4940b: 11/11 workflows, 1.228 + 8 Node, 24 + 185 Python; #457 96f60d85: 1.237 + 8 Node, 24 + 185 Python. Zero falhas. Mapa de 66 candidatos registrado na #455 (comentário 7537796090); revisão pré-integração #453 (7545377878). Nova revisão precisa de CI próprio; não inferir aprovação antes dos resultados. Não habilitar startup V52, não executar recuperação/migração real e não mesclar #455/#457 sem nova autorização.
