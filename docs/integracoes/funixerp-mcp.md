# Integração ChatGPT com o FUNIX ERP

ChatGPT → MCP FUNIX com OAuth → adaptadores internos n8n de rotina e supervisão → API de integração do FunixApp → serviços de negócio e ERP.

A API publica o catálogo efetivo em `operacoes.listar` e aplica autorização, validação de domínio, revisões, idempotência e transações. O n8n gera as ferramentas a partir desse catálogo e restringe cada operação ao adaptador e à credencial do perfil correspondente. A configuração de HML e PROD é independente.

## Geração e controles

Execute `node scripts/operador-n8n/catalogo-integrado.mjs bundle config.json < descoberta.json`. Forneça em `descoberta.json` as duas respostas de `operacoes.listar`, no mesmo ambiente, em `routine` e `supervised`. O primeiro perfil possui `delegate` e uma concessão explícita de operações. O segundo possui `supervise` e os escopos de leitura e lote pertinentes. A configuração recebe `parentId`, `routine` e `supervised` com `childId`, `credentialId` e `credentialName`. Use credenciais distintas, mantidas no n8n. Os três workflows são gerados inativos. Vincule e autorize a execução apenas com IDs revisados e `activationAuthorized: true`. Os adaptadores aceitam chamadas apenas do pai OAuth. Mantenha o acesso administrativo separado do MCP operacional.

- Rotinas usam a concessão revogável. Em uma repetição da mesma tentativa, reutilize o UUID e os argumentos. Se a resposta de replay não contiver o registro, consulte o ERP antes de iniciar outra tentativa.
- O supervisor expõe descoberta, preparação e consulta do lote. Encaminhe o `approvalUrl` ao responsável. A sessão do ERP, a mesma origem e o digest do plano são necessários para aprovação. O worker revalida autorização e evidência persistida. A sessão ERP é compartilhada e seu acesso depende de controle operacional pela FUNIX. Mantenha senha e sessão fora do agente.
- Respostas protegidas usam RSA-OAEP-256 e AES-256-GCM, com chave efêmera em memória e resposta vinculada à requisição. Ative `protectedTransportVerified` após validar o runtime com retenção e pinagem desabilitadas e execução restrita. O HTTP tem timeout e bloqueia redirecionamento e retry automático.
- O MCP pesquisa documentos e prepara links privados de entrega. A sessão ERP confere acesso e a entrega respeita formato original, PDF ou ZIP, conforme a seleção. Verifique validade e revogação do link. O bundle dispensa tabelas n8n para resultados, envelopes e recibos. Recibos de mutação, evidências de aprovação e auditoria do ERP continuam necessários.

## Inventário observado em 04/12/2026

Produção e HML apresentaram as mesmas 53 operações delegadas, 33 de leitura e 20 de escrita. Cada MCP expõe 58 ferramentas, incluindo duas documentais e três de gerenciamento de lote. Produção anunciou 36 escritas em lote e HML 37. A diferença nominal foi `servico.editar`. Essa operação está no conjunto de composição, e a matriz produtiva tem allowlist própria. Preserve essa diferença até decisão explícita de alçada. A geração antes e depois desta alteração produziu bundles idênticos usando as duas respostas reais de descoberta, em ambos os ambientes.

| Ambiente | MCP OAuth | Rotinas | Supervisão |
| --- | --- | --- | --- |
| PROD | `TpQ9YD3GZBlV7gcA` | `8bIXtS23Wryk6af9` | `aq9hipk8CHXYb0HM` |
| HML | `vZBoIKSqz8JW85Xn` | `D4MEBRwAYk4yn1w8` | `cau3cZxMU17RiGc1` |

A busca administrativa retornou 135 workflows, 18 ativos. Os seis acima apareciam ativos. Apenas o MCP HML constava como disponível no MCP administrativo entre esses seis. Os dois MCPs responderam à descoberta pelo ChatGPT. O detalhe administrativo confirmou revisão ativa para o MCP HML e para os dois expurgos. O conector recusou os detalhes dos workflows fora do seu escopo, inclusive os do piloto #417. Estado ativo, revisão publicada, disponibilidade administrativa e exposição operacional devem ser verificados separadamente. O nome contendo OFF não comprova desativação.

## Encerramento operacional após aprovação

1. Reconfirme a revisão publicada, os vínculos pelos IDs e a descoberta em PROD e HML. Exporte as revisões necessárias para recuperação em armazenamento restrito, sem incluir segredos ou dados de execução. Confira consumidores das credenciais, endpoints, tabelas e aliases do piloto. Consulte somente metadados de lotes por ator e estado. Reconcilie rascunhos, enfileirados, em execução ou com estado incerto pelos procedimentos do ERP antes de retirar identidades.
2. Valide o bundle em HML com dados sintéticos, incluindo acesso OAuth, negação de chamada interna, replay, conflito de revisão, sessão humana e entrega. Valide o catálogo e a separação das identidades em PROD por descoberta somente leitura. Como o bundle permaneceu idêntico, basta manter as revisões operacionais equivalentes já instaladas. Se houver divergência, revise-a antes de importar ou publicar qualquer workflow.
3. Confirme que os formulários `h92MDoU0zsfA6Fzo` e `5UTxWbmX32quAVmn`, ambos inativos e sem revisão publicada na consulta, continuam sem endpoint publicado nem chamadores legítimos. Examine também as provas HML `Q8fEyYr0wCL9KD1N` e `2CHABSeZGJJQ709V`, também inativas. Arquive os artefatos com acesso restrito e remova a exposição administrativa sem afetar os seis workflows operacionais. Para o piloto #417, retire a publicação de `iwa6oNuM5zIFQMcg` antes do adaptador `vVZLMS4aLX8hhfHU`. Ambos apareciam ativos e fora do MCP administrativo. Use uma interface administrativa autorizada com visibilidade dos workflows. Reconfirme ausência de tráfego e mantenha descoberta operacional disponível.
4. Confirme no host autorizado se existem `funix-piloto-erp`, a rede interna associada, ingresso temporário e aplicativo OAuth experimental, conforme [#416](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/issues/416) e [#418](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/issues/418). Verifique os membros da rede e referências de rota para determinar exclusividade. Revogue a credencial sintética, retire o ingresso e o aplicativo dedicados e remova o contêiner e a rede somente após confirmar essa exclusividade. A existência atual no host ainda requer verificação.
5. Verifique as tabelas referenciadas pelos expurgos `uJN7rHt3pINBKTem` (PROD) e `09OimDlyfjCGZ1s3` (HML), ambos ativos e publicados. O expurgo PROD referencia a tabela `OA8bVbE7CqDzzzgq`. O de HML referencia `6Dp453ymIvho3FFp` e `DU4lkBxfJAONlh0o`. Os dois formulários PROD também referenciam `V3vpq5ZkJqrQ2407` e a prova HML `Q8fEyYr0wCL9KD1N` referencia `hYyuXxbS2fklBRd5`. Confira por metadados os produtores, consumidores, contagens, expirações e execuções pendentes, sem ler payloads. Após cortar os produtores, aguarde a janela de validade e verifique a ausência de resultados e envelopes legítimos. Só então despublique cada expurgo e retire tabelas estritamente temporárias. Defina retenção e destino de recibos históricos antes de remover qualquer armazenamento.
6. Termine a migração da identidade produtiva pré-`delegate`/`supervise`. Confirme ausência de chamadores e lotes pendentes antes de revogar e excluir credenciais n8n órfãs. Revise os modos `production-read`, `operate` e `write` de HML e os consumidores de confirmação textual na API direta e em `lote.confirmar`. Use a revisão de configuração por ambiente, referências de credenciais e metadados de execução. Após confirmar ausência de consumidores, retire esses caminhos do código em uma mudança curta. Preserve os gates de cadastro, comercial e recebimentos enquanto representarem alçadas efetivas.
7. Reconfirme a descoberta dos dois MCPs, o plano de rotina/supervisão e a entrega privada. Mantenha Gmail, WhatsApp e automações de PDFs fora da intervenção. Preserve histórico de negócio e auditoria.

Para reversão, mantenha a revisão operacional anterior e o mapeamento por ambiente. Antes de revogar identidades, recupere o acesso por republicação da revisão operacional aprovada. Após revogação, provisionar credencial nova requer aprovação. Revalidar o MCP é preferível a reativar confirmações textuais. Preserve a trilha de lotes e reconcilie resultados ambíguos antes de repetir operações.

## Decisões da consolidação

| Componente | Decisão |
| --- | --- |
| OAuth n8n, dois adaptadores e descoberta da API | Manter. São o transporte operacional e as restrições por competência. |
| Contratos projetados no formulário, recibo n8n e geradores de piloto | Eliminar. O bundle consome a descoberta e devolve respostas diretamente. Os recibos ERP continuam autoritativos para mutações. |
| Configuração HTTP do formulário | Consolidar no gerador integrado, com os mesmos parâmetros de transporte. A interface de geração publica somente o bundle. |
| Limite das escritas rotineiras e produtivas | Consolidar as duas listas idênticas em uma allowlist explícita. Os escopos, as concessões e os gates continuam decidindo o acesso efetivo. |
| API de negócio, delegação, executor de lotes e aprovação humana | Manter. São controles efetivos em descoberta e execução. |
| Criptografia em memória, busca e entrega privada de documentos | Manter. A criptografia não depende da tabela de envelopes. |
| Autorização prévia à separação de competências, escopos e flag de leitura legados, `user-confirmed` | Pendente de verificação. A descoberta operacional usa os perfis atuais, mas a ausência de outros consumidores e lotes não foi demonstrada. |
| Workflows de expiração, tabelas e infraestrutura do piloto | Pendente de verificação operacional conforme a sequência acima. |
| Prova MCP direta [#414](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/414) | Suspender. Está em PR separada, fora da main. |

Referências de origem: [#392](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/392), [#394](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/394), [#403](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/403), [#406](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/406), [#407](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/407), [#412](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/412), [#415](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/415) e [#417](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/417).
