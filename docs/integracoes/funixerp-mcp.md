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

Produção e HML apresentaram as mesmas 53 operações delegadas, 33 de leitura e 20 de escrita. Cada MCP expõe 58 ferramentas, incluindo duas documentais e três de gerenciamento de lote. Produção anunciou 36 escritas em lote e HML 37. A diferença nominal foi `servico.editar`. Essa operação está no conjunto de composição, e a matriz produtiva tem allowlist própria. Preserve essa diferença até decisão explícita de alçada. Na segunda revisão, a descoberta local com concessões e alçadas equivalentes às respostas reais manteve os mesmos catálogos. Os três workflows gerados por ambiente continuaram idênticos. Os metadados de confirmação textual foram retirados do inventário.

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
6. Execute a [verificação e transição de identidades](#verificação-e-transição-de-identidades) em cada ambiente. Só remova as entradas antigas e as credenciais n8n depois de reconciliar seus consumidores e lotes. Mantenha os gates de cadastro, comercial e recebimentos conforme as alçadas vigentes.
7. Reconfirme a descoberta dos dois MCPs, o plano de rotina/supervisão e a entrega privada. Mantenha Gmail, WhatsApp e automações de PDFs fora da intervenção. Preserve histórico de negócio e auditoria.

Para reversão, mantenha a revisão operacional anterior e o mapeamento por ambiente. Antes de revogar identidades, recupere o acesso por republicação da revisão operacional aprovada. Após revogação, provisionar credencial nova requer aprovação. Revalidar o MCP é preferível a reativar confirmações textuais. Preserve a trilha de lotes e reconcilie resultados ambíguos antes de repetir operações.

## Verificação e transição de identidades

O carregador exige exatamente um perfil por credencial. Rotinas definem `delegate` e uma concessão explícita. Supervisores definem `supervise` e `operate-write`. `read` e `operate-read` continuam granulares. Escopos `write` e `operate`, identidades sem perfil e modo `production-read` foram retirados. Em HML mantenha `FUNIX_AI_TOOLS_MODE=hml`. Em PROD mantenha `FUNIX_AI_TOOLS_MODE=production-supervised` e a origem produtiva HTTPS exata. Os arquivos `ai-tools.credentials.json` e `ai-tools.production.credentials.json` continuam separados no diretório do SQLite. A API relê o arquivo a cada autenticação, ignora entradas incompatíveis e rejeita ambiguidades entre identidades válidas. O carregamento seguro, o limite de tamanho e as permissões de arquivo continuam em vigor.

O conector administrativo registrou zero execuções visíveis para `h92MDoU0zsfA6Fzo`, `Q8fEyYr0wCL9KD1N` e `2CHABSeZGJJQ709V`. Para `5UTxWbmX32quAVmn` registrou duas execuções históricas em 01/12/2026, às 22h29 e 22h34 de São Paulo, uma com erro e uma bem-sucedida. Nenhuma estava pendente na consulta. O provisionador histórico `ZvReHkoYsMESin7w` está inativo e sem revisão publicada. Retire esse workflow junto às credenciais órfãs após confirmar ausência de consumidores. Os detalhes e as execuções do piloto #417 estão fora da visibilidade do conector. A consulta do n8n não mede tráfego direto na API nem lotes no SQLite instalado.

Em cada host autorizado, antes da implantação, use os caminhos reais correspondentes ao serviço daquele ambiente. O auditor abre o SQLite em modo somente leitura, agrupa lotes abertos e bloqueados por ator, estado e evidência humana e conta ações aplicadas e em lease. Emite também a atividade histórica de mutações por ator e operação, sem valores de negócio, tokens ou hashes.

```sh
node deploy/funix-ai-audit.mjs "$BANCO_ERP" "$ARQUIVO_DE_IDENTIDADES"
docker ps -a --filter name='^/funix-piloto-erp$' --format '{{.Names}} {{.Status}}'
docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' funix-piloto-erp
docker network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' "$REDE_PILOTO"
```

- Cruze os atores com as referências de credenciais nos workflows e com os logs de chamadas da API disponíveis no ambiente. Use apenas metadados. Antes de cortar, resolva qualquer lease ativo e reconcilie as ações aplicadas com os registros ERP. Para trabalho ainda necessário, submeta só as ações faltantes em um novo lote supervisionado e solicite nova aprovação humana. Preserve o lote antigo e seus recibos. O worker bloqueia lotes enfileirados que não comprovem aprovação humana do plano exato.
- Migre chamadores autorizados para o MCP. A criação de Atendimento usa o plano atual de pátio quando aplicável ou o fluxo do ERP. As antigas operações de reagendamento e título correspondem aos caminhos atuais `experiencia.reagendar` e `financeiro.titulo.criar`, respeitando seus contratos e alçadas. A preparação de lote usa `lote.preparar`, seguida de aprovação autenticada e `lote.consultar`.
- Liste somente metadados do arquivo para identificar as duas entradas em uso. Para preparar o arquivo limpo, mantenha os atores dos perfis MCP já válidos. Gere segredos próprios por ambiente e perfil apenas se houver nova identidade a provisionar. Evite reaproveitar o segredo de uma identidade antiga. Confirme as duas descobertas e os IDs das credenciais antes do corte. O exemplo abaixo prepara um candidato no mesmo diretório com permissão restrita. Substitua somente os dois aliases com os valores confirmados no host. A instalação efetiva exige aprovação, conferência de dono/permissões e substituição atômica.

```sh
umask 077
candidate=$(mktemp "${ARQUIVO_DE_IDENTIDADES}.mcp.XXXXXX")
jq -e --arg routine "$ATOR_ROTINA" --arg supervisor "$ATOR_SUPERVISAO" '
  map(select(type == "object")) |
  (map(select(.actor == $routine and ((.scopes // []) | index("delegate")) != null))) as $r |
  (map(select(.actor == $supervisor and ((.scopes // []) | index("supervise")) != null))) as $s |
  if ($r|length) == 1 and ($s|length) == 1 and $routine != $supervisor
  then $r + $s else error("Confirme os dois atores operacionais") end
' "$ARQUIVO_DE_IDENTIDADES" > "$candidate"
```

- Após aprovação, no n8n, despublique o piloto OAuth antes de seu adaptador, usando a interface com acesso autorizado. Retire credenciais órfãs somente após confirmar o corte e a descoberta operacional. Para o contêiner e a rede, confirme primeiro o nome retornado acima, a exclusividade da rede, o desligamento do ingresso e a ausência de consumidores. Os comandos de retirada previstos são `docker stop funix-piloto-erp`, `docker rm funix-piloto-erp` e `docker network rm "$REDE_PILOTO"`. Não use remoção em massa. Para expurgos e tabelas, siga a verificação de dependências e de expiração do passo 5.
- Após o corte, teste descoberta com os perfis atuais e negação de uma identidade legada em HML sintética. Confira na HML o lote preparado, a aprovação pela sessão e a entrega privada. Em PROD, repita a descoberta somente leitura. A reversão usa revisão, configuração e credenciais MCP conhecidas. Caso a evidência de aprovação de um lote esteja ausente, a reconciliação e a aprovação de um plano novo continuam obrigatórias.

## Pré-corte em 04/12/2026

As contagens no n8n foram obtidas por metadados, sem devolver linhas. Os únicos workflows ativos com referências a essas tabelas nas definições administrativas acessíveis eram os dois expurgos.

| Estrutura | ID | Linhas | Encaminhamento |
| --- | --- | ---: | --- |
| PROD envelopes cifrados | `OA8bVbE7CqDzzzgq` | 0 | Retirar após confirmar o corte dos produtores. |
| HML resultados temporários | `6Dp453ymIvho3FFp` | 0 | Retirar após confirmar o corte dos produtores. |
| HML envelopes cifrados | `DU4lkBxfJAONlh0o` | 0 | Retirar após confirmar o corte dos produtores. |
| PROD recibos | `V3vpq5ZkJqrQ2407` | 190 | Preservar o histórico conforme retenção definida pela FUNIX. |
| HML recibos | `7T9EF9S0FzXwYiEB` | 124 | Preservar o histórico conforme retenção definida pela FUNIX. |
| Prova de escrita HML inativa | `hYyuXxbS2fklBRd5` | 1 | Confirmar que o registro é a fixture do ensaio antes de descartar. |

Os formulários PROD `h92MDoU0zsfA6Fzo` e `5UTxWbmX32quAVmn` ainda referenciam a credencial administrativa do conector denominada `FUNIX PROD Operador IA`. Em HML as definições inativas `tyRTL26XyjXo8HCs`, `zgS5MQb4UQ3yxMdI`, `6lrtaqxP9sHlTnZH`, `FRXeqHdmSCOZQWlH` e `84KgTkeX0CRP0jt5` referenciam `FUNIX HML Operador IA - token exclusivo`. São referências em definições sem revisão publicada. Os dois workflows do piloto #417 apareceram ativos e fora do MCP administrativo. A issue #416 confirma que no ensaio o ERP sintético atendia por rede interna, sem porta publicada. A presença atual da rede, contêiner, ingresso OAuth e registro do aplicativo depende de inspeção administrativa. Preserve o OAuth dos MCPs operacionais durante essa conferência.

O acesso SSH administrativo está vinculado ao n8n. O workflow HML `2ay7vrShi3PKN6Tr` consulta release, saúde e imagens. O workflow `Rp0zWqQyIk9e0IHK` está fixado na release antiga da PR #403 e só confere o esquema de lotes. Nenhum executa o auditor atual. O workflow `ZvReHkoYsMESin7w` é de ativação, escreve credenciais e recria a API. A inspeção dos bancos e a preparação dos candidatos definitivos exigem uma sessão administrativa que possa executar o auditor e o comando de preparação do arquivo no host. Use os caminhos abaixo, conferindo a montagem SQLite antes de rodar.

```sh
# HML
node deploy/funix-ai-audit.mjs /var/lib/funix-hml/app-data/funix.sqlite /var/lib/funix-hml/app-data/ai-tools.credentials.json

# PROD
node deploy/funix-ai-audit.mjs /var/lib/funix/app-data/funix.sqlite /var/lib/funix/app-data/ai-tools.production.credentials.json
```

**Sequência de autorização.** Obtenha os resultados acima, reconcilie os lotes pendentes por ator e verifique os consumidores nos logs da API e no inventário n8n. Identifique os atores operacionais e prepare o arquivo candidato localmente no host pelo comando da seção anterior, sem transferir seu conteúdo. Depois de autorizada a implantação, homologue a revisão e a configuração em HML, valide descoberta, lote com aprovação humana e entrega documental. Só então publique em PROD e confirme a descoberta dos dois perfis. Retire os workflows e credenciais obsoletos após a validação do corte. Despublique o pai do piloto antes do adaptador e confirme quais recursos de ingresso e OAuth pertencem só ao piloto. Reconfirme as contagens e a ausência de consumidores antes de aposentar os expurgos e as tabelas temporárias.

## Decisões da consolidação

| Componente | Decisão |
| --- | --- |
| OAuth n8n, dois adaptadores e descoberta da API | Manter. São o transporte operacional e as restrições por competência. |
| Contratos projetados no formulário, recibo n8n e geradores de piloto | Eliminar. O bundle consome a descoberta e devolve respostas diretamente. Os recibos ERP continuam autoritativos para mutações. |
| Configuração HTTP do formulário | Consolidar no gerador integrado, com os mesmos parâmetros de transporte. A interface de geração publica somente o bundle. |
| Limite das escritas rotineiras e produtivas | Consolidar as duas listas idênticas em uma allowlist explícita. Os escopos, as concessões e os gates continuam decidindo o acesso efetivo. |
| API de negócio, delegação, executor de lotes e aprovação humana | Manter. São controles efetivos em descoberta e execução. |
| Criptografia em memória, busca e entrega privada de documentos | Manter. A criptografia não depende da tabela de envelopes. |
| Identidades sem perfil, escopos `write` e `operate`, modo `production-read`, confirmação textual e `lote.confirmar` | Eliminados do código. A retirada das credenciais instaladas depende da inspeção de consumidores e da reconciliação dos lotes no host. |
| Workflows de expiração, tabelas e infraestrutura do piloto | Pendente de verificação operacional conforme a sequência acima. |
| Prova MCP direta [#414](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/414) | Suspender. Está em PR separada, fora da main. |

Referências de origem: [#392](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/392), [#394](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/394), [#403](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/403), [#406](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/406), [#407](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/407), [#412](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/412), [#415](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/415) e [#417](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/417).

## Continuação da #422 — conciliação de pátio em V51

A conciliação consulta a placa do vínculo atual de Veículo, mantém as fichas
históricas visíveis e distingue duplicidade ativa de ficha já regularizada.
Ausência no inventário é uma divergência para conferir. Em uma ronda, releia
cada escrita e a visão final do pátio, identifique o que ficou pendente e conte
aprovações e perguntas separadamente.

| Operação candidata | Autoridade e condições |
| --- | --- |
| `atendimento.rejeitar_duplicado` | Concessão delegada exata, retorno cifrado e gate cadastral em PROD. Exige dois Atendimentos comerciais ativos da placa confirmada, revisões atuais e vínculos cadastrais correspondentes. Bloqueia documento emitido, emissão em andamento, Experiência ou OS no duplicado. |
| `oficina.fase.registrar` | Concessão delegada exata e retorno cifrado. Registra fase observada em veículo presente e classificado, com revisão de movimentação. Fases de entrada física, conclusão e saída ficam fora desta competência. |
| `experiencia.registrar_saida` | Lote supervisionado, com evidência da saída para conferência humana e plano vinculado ao digest. Exige presença, conclusão técnica registrada, placa e revisão atuais e ausência de impedimento. A data conhecida da saída e o instante de registro ficam separados na auditoria. |
| `experiencia.registrar_saida_patio` | Lote supervisionado. Informe `experienceId`, `revision` da movimentação, `plate`, `departureConfirmed: true` e `departedOn` (AAAA-MM-DD ou `null` se desconhecida). `reason` e `note` são opcionais. O plano exibe a confirmação física, a data e os detalhes para revisão humana. A gravação remove o veículo do Pátio, mantém a fase operacional, OS, contratação e financeiro, e registra a credencial responsável. Para nova entrada após essa saída, consulte a revisão atual e use `experiencia.registrar_entrada` na mesma Experiência, enquanto a entrega ao cliente não tiver sido confirmada em Vendas. A conciliação expõe `yardExitRecordedAt` (hora do registro) e `yardDeliveryConfirmed` separadamente da data física em `departedAt`. |

A baixa administrativa aparece em **Rejeitados** com o Atendimento principal
identificado. O servidor preserva a etapa comercial anterior, a conversa e a
composição. O encerramento usa a estrutura existente e não conta como recusa do
cliente na conversão. Uma sessão humana autorizada pode reabrir a ficha pela
ação existente no orçamento. Reavalie o pátio depois de reabrir.

Consentimento, entrada física, autorização técnica e recebimento ocorrido
continuam sujeitos aos contratos atuais. Use o orçamento oficial, sua versão e
a evidência aplicável. Cilia pode fornecer originais e evidência em etapa futura.
Divergências de identidade, pagador, escopo, valores ou autoria exigem conferência.
A entrega não instala adaptadores Cilia, não executa migração e não aplica a #451.

### Validação e reversão

Os ensaios sintéticos cobrem HTTP com retorno cifrado, catálogo gerado, V51,
placa cadastral atual com cópia legada divergente, duplicidade, revisão, replay,
revogação, orçamento/PDF preservados, agendamento, fase observada e releitura.
O ensaio HTTP de inventário usa 17 placas e quatro presenças digitais. Uma
presença coincide com a lista física, 16 placas ficam pendentes por ausência de
Atendimento e três saídas confirmadas são processadas com uma aprovação do
plano. O ensaio verifica a recusa autenticada do plano anterior, a aprovação
após conclusão técnica, a data original conhecida ou ausente e a releitura sem
presenças digitais excedentes. Os testes das duas novas rotinas delegadas
executam com zero cliques de aprovação.

A HML compartilhada respondeu `404 NOT_FOUND` na descoberta. Falta o ensaio
integral pelo ChatGPT móvel, incluindo casos Cilia e dois pagadores. Retorno por retrabalho vinculado à OS de
origem também permanece pendente.

Para reverter a exposição, revogue apenas as concessões exatas candidatas no
ambiente autorizado. A API relê a credencial e rejeita inclusive replay com a
concessão removida. Retire os adaptadores candidatos da descoberta na próxima
publicação autorizada. Para saída supervisionada, recuse planos ainda em
rascunho pelo ERP e confira recibos de planos já decididos. Preserve a revisão
compatível com V51 na reversão de binário e trate dados gravados pelo fluxo
operacional, com auditoria.

## Movimentação reversível do Funil (AI-first)

`atendimento.editar` aceita todas as seis etapas. Para `stage: rejeitados`, informe `rejectionReason` (ou `appendNote`) e somente use `explicitRefusal: true` se houver recusa expressa confirmada. Sem recusa expressa, o encerramento é administrativo, usa `closed_at` e não gera perda por recusa. A coluna virtual SQLite `funnel_stage` é a fonte da etapa pública, inclusive nos filtros antes de contar e paginar. A coluna histórica `stage` mantém o CHECK que reserva o valor bruto rejeitados para recusas. Consulte `funnel_stage` em relatórios comerciais. Não há exclusão, cancelamento de orçamento, aceite ou alteração de OS. Para reabrir, informe a revisão atual e outra etapa; motivo anterior e autoria continuam na auditoria. A proteção de Experiências, escopos e idempotência permanecem. A operação de duplicidade continua disponível para conciliação de identidades.

O agendamento sem venda continua no funil. Experiências com orçamento vigente aceito, saída ou encerramento operacional ficam protegidas. Cartões de documentos complementares têm fluxo próprio. Edições de nota não reabrem o atendimento.

### Publicação e verificação

1. Confirmar CI e imagens da mesma revisão, guardar backup SQLite e manter a versão anterior para reversão. A extensão aditiva instala a coluna virtual e atualiza o gatilho de eventos no primeiro início. Validar integridade, chaves estrangeiras e histórico após reinício.
2. Em HML, consultar `operacoes.listar` com o perfil delegado, gerar o catálogo pelo `scripts/operador-n8n/catalogo-integrado.mjs` e comparar o contrato de `funix_atendimento_editar` antes de atualizar o adaptador e o MCP. Manter OAuth, credenciais e destinos separados por ambiente.
3. Usar apenas fichas sintéticas identificadas para o ensaio. Comparar consulta, cartão e lista paginada após encerrar e reabrir. Repetir a mesma chamada com a mesma chave UUID e conferir o recibo. Repetir com outra chave e revisão antiga deve dar conflito.
4. Após homologação e autorização de produção, repetir a publicação oficial e conferir descoberta em leitura. Para uma limpeza posterior, fixar previamente os IDs elegíveis, excluir AT000003 e revalidar dados, orçamentos e revisão a cada chamada. Não avançar o offset de uma lista enquanto se removem itens dela.
