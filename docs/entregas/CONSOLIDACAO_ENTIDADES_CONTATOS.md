# Entidades e Contatos — consolidação do domínio

## Entrega anterior — base e diagnóstico

Branch local `fix/consolidacao-entidades-contatos`, a partir de `6136b60f56e1d3fbedaab0c3f5dd571524889ed5`. A comparação com `4d6c087af0cc242651d151a04192b870dd5b1903` mostra que, nos caminhos investigados, as diferenças de `customers.ts` eram a exposição da consulta por placa e participação da gravação numa transação existente. O `HEAD` remoto consultado, `1b034f42c9ef8cb2c623333f56fc6690dc0b7331`, não alterou os caminhos investigados na branch. A revisão instalada permanece sem confirmação.

- `customer_records`, com `kind='contact'`, fornece o telefone civil. `phone_normalized` é a chave de identidade telefônica. `atendimento_references` guarda as referências selecionadas. A V25 impede colisões de chaves e exige identidade canônica de canal para associações comerciais ativas.
- `conversation_id`, pares PN/LID e o telefone observado representam evidência do canal. O teste de número histórico curto na revisão analisada foi reproduzido com a entrada equivalente exata, preservando o registro original. A divergência relatada na instalação requer comparação do build e da forma de entrada, incluindo o estado do canal e o caminho de gravação usado.
- A projeção plana do Atendimento tinha dois critérios de seleção. Fichas agrupadas usavam a chave do participante e fichas legadas usavam a posição global do telefone. Orçamento chama essa projeção e o adaptador jsreport usa o telefone do snapshot da emissão. A divergência pode, portanto, chegar ao PDF novo.
- O bloqueio de titular definitivo é estrutural. O trigger V25 exige autorização específica e restringe a mudança ao titular provisório elegível. Além disso, o histórico do provedor é consultado pelo PN/LID, e uma simples troca de `entity_id` ou de handle poderia atribuir o mesmo histórico à nova pessoa. Uma verificação positiva do WhatsApp comprova disponibilidade técnica do número.

## Implementação

- Busca de Contatos no próprio campo de telefone com o mecanismo compartilhado pelo Atendimento e pelo editor de Entidade. A sugestão reaproveita ID, valor e revisão do cadastro selecionado. Cada Contato tem uma linha com campo e ações de canal. O telefone observado, quando apresentado, fica identificado como evidência de WhatsApp.
- A projeção do Atendimento seleciona o primeiro telefone preenchido entre os Contatos selecionados para a primeira Entidade. Em legado com vários participantes sem chave de agrupamento, exige titular cadastrado correspondente. A compatibilidade de ficha plana com um responsável continua aceitando o terceiro explicitamente vinculado e o valor livre existente. A ordem de seleção é suficiente para preservar o comportamento comercial atual. Um destinatário independente do primeiro responsável precisaria de seleção própria na ficha e no snapshot.
- A retirada explícita de telefone sem vínculo ou histórico conhecido exige revisão otimista e confirmação no editor. A mesma transação conserva o UUID, titular, payload e horário de retirada, limpa a chave ativa e invalida a verificação de canal. Uma resposta tardia de verificação fica sem lease válido. Telefones retirados saem da ficha e da busca. Referências existentes, conversa registrada e evidências locais PN/LID impedem a retirada por essa operação.
- A confirmação no próprio campo permite transferir um telefone válido e sem vínculos ou histórico conhecido. A transação confere revisão e titular anterior, guarda o registro anterior com data e IDs de destino, cria um Contato atual com nova revisão e invalida o cache anterior. O destino fica em revisão de canal. A consulta de disponibilidade e a vinculação ao WhatsApp requerem uma solução para o recorte histórico antes da liberação de leitura e envio pelo novo cadastro.
- A edição de um telefone sem conversa continua no cadastro canônico. A operação de troca protege números com conversa. Vincular um novo Contato e retirar a referência do Atendimento são operações distintas.

## Validação sintética

- `npm run check` passou com 1.276 testes de servidor e 8 testes de custo de voz. O novo teste de recebimento em revisão passou na rodada focada de 55 testes.

- Os testes específicos cobrem índice de identidade, número curto observado, corrida de verificação, retirada com revisão obsoleta, rejeição com referência de Atendimento, preservação do payload e renderização comercial. A regressão de orçamento emite um PDF, troca o telefone selecionado e compara o snapshot e os bytes da emissão anterior.
- O roteiro `node scripts/entity-contacts-browser.mjs` passou em Chromium a 320, 390 e 1440 px com frontend e API reais, banco descartável e provedor sintético. Reaproveitou um Contato pelo próprio campo, verificou retirada, transferência sem vínculos, múltiplas Entidades, conversas independentes, rascunhos, envio sintético só após confirmação e ausência de overflow e erros JavaScript. A execução gera o JSON e as capturas em `artifacts/customer-experience/entities`.
- O roteiro de emissão documental passou em Chromium a 320, 390 e 1440 px com jsreport sintético e comparou o documento emitido, a recuperação e a integridade após reinício.
- Nenhuma operação foi executada em banco instalado ou em um provedor de WhatsApp real.

## Inventário e estratégia de migração

O comando `node server/inventory-customer-copy.ts CAMINHO` abre somente leitura. Os relatórios usam IDs e contagens, incluindo colisões, números incompletos, prefixos legados, titulares inválidos, participantes sem correspondência e casos de divergência de posição. Os registros retirados e números transferidos com canal pendente são reportados separadamente. Uma cópia V36 sintética com uma transferência retornou um registro retirado, um canal em revisão, zero colisões e código 2 de revisão necessária. A versão desta branch não acrescenta migração de schema. A reversão de versão precisa considerar os marcadores JSON de retirada e de revisão de canal, que a versão anterior desconhece. A verificação do inventário e as migrações V22, V23 e V25 foram exercitadas em bases sintéticas.

1. Em uma cópia autorizada, registrar SHA de backend e frontend, versão do schema e versão da Evolution. Reproduzir o caso de telefone observado sem enviar mensagens. Capturar IDs internos, estado e forma da entrada com dados sensíveis omitidos.
2. Usar a API de backup do SQLite para incluir WAL. Conferir integridade e hash. Executar o inventário somente leitura antes e depois de ensaiar qualquer alteração numa segunda cópia.
3. Propor vínculos somente quando IDs de Contato e Entidade concordarem e apontarem para um único participante. Colisões, telefones ambíguos, conflitos de titular e associações PN/LID contraditórias exigem revisão individual. Persistir propostas com IDs, revisões de origem e resultados em transação, com chave idempotente. Preservar binários emitidos e impedir reescrita das mensagens e snapshots.
4. Para reversão em desenvolvimento, restaurar o backup para outro arquivo ou reaplicar os valores anteriores com guarda de revisão. Depois de novas escritas, reconciliar atividades posteriores antes da reversão. A proposta futura precisa passar por execução repetida, falha intermediária provocada, restauração e comparação de hashes dos documentos.

## Pendências registradas em ad07d05

A transferência, a retirada e a substituição no cadastro atual de telefones com vínculos ou histórico continuam pendentes. A transferência de telefone sem vínculos ou histórico conhecido está implementada, com o canal do novo titular suspenso até revisão. Uma mensagem que chega durante a revisão fica preservada no histórico técnico. O teste cobre a ausência de associação e de novo Atendimento nesse estado. A próxima alteração precisa representar os períodos de titularidade do telefone e vincular as autorizações de envio ao período ativo. A associação antiga deve reter seu titular e acesso legítimo ao histórico anterior. Quando o provedor entregar uma conversa única por número, será preciso impor o limite de leitura para o período atual também na paginação, em mídias e nos caminhos legados. A transição deve registrar autor, motivo, revisões e recibo idempotente, revogar contextos anteriores e exigir revalidação antes de autorizar a nova interação.

Os campos planos de compatibilidade ainda possuem caminhos de escrita legados. A retirada integral desses caminhos depende do inventário autorizado dos consumidores e da substituição dos fluxos que ainda enviam telefone e nome livres. Vale medir o custo da projeção por referências em listas com volume representativo. A interface foi validada por tamanhos de viewport em Chromium, com homologação em aparelho físico pendente.

## Continuidade sobre ad07d05 — V37

A V37 mantém o cadastro em `customer_records`. Encerrar a titularidade preserva ID, Entidade, telefone e handle anterior, grava horário e limite de sequência do histórico comercial e retira o registro do índice de números ativos. A retirada, a substituição e a transferência são transacionais e verificam a revisão do Contato. Substituição e transferência registram o ID sucessor. O índice continua impondo unicidade do número normalizado entre cadastros ativos. Registros encerrados continuam resolvíveis pelas fichas históricas e ficam indisponíveis para novas referências comerciais.

A troca de titularidade registra a nova titularidade civil e conserva o vínculo histórico com o titular anterior. Autorizações associadas ao canal anterior perdem a validade e sua revisão de contexto é incrementada. A verificação pendente perde o lease. A ficha antiga consulta localmente apenas mensagens projetadas até a sequência registrada no encerramento, incluindo a validação de mídia desse recorte. Novas mensagens permanecem no histórico técnico sem compor um novo vínculo comercial. Para o mesmo PN reaproveitado, o canal do novo titular fica em revisão. A leitura comercial do histórico anterior via provedor fica indisponível quando a única fonte entrega a conversa inteira sem um recorte local verificável. O acesso técnico usa a identidade do canal. A troca para outro número pode verificar o novo canal por seus próprios meios.

Um Contato com telefone apenas observado aceita, na própria linha, um telefone civil completo fornecido pelo operador. A regularização conserva o ID, o titular e a evidência original do WhatsApp. O campo `civilPhone` integra a chave civil ativa e a projeção comercial. A confirmação civil deixa a conversa antiga disponível como histórico e suspende sua autorização de envio. O teste usa um número curto observado e outro número informado integralmente pelo operador, sem inferência de dígitos.

O destinatário passa a ser escolhido pelas referências da ficha. Com uma opção canônica, a prévia usa essa opção. Com várias, exige a escolha explícita da Entidade e de seu Contato em **Destinatário do orçamento**. O orçamento congela os IDs, nome e telefone selecionados. A posição nas linhas continua servindo à apresentação geral do Atendimento e à compatibilidade histórica. A seleção comercial não muda o titular do telefone nem a identidade que autoriza envio.

### Inventário, leituras e escritas

| Estrutura | Uso após V37 |
| --- | --- |
| `customer_records.entity_id`, `ownershipEndedAt`, `transferredToContactId`, `replacedByContactId` | Titularidade civil atual e anterior, com encadeamento da mudança. |
| `customer_records.data.text`, `civilPhone` | Telefone civil de cadastro comum ou valor regularizado em Contato observado. O valor regularizado tem precedência na busca e na projeção civil. |
| `customer_records.phone_normalized`, `conversation_id`, PN/LID e observação | Chaves técnicas legadas e evidências do canal. O índice ativo usa o telefone regularizado quando presente. |
| `atendimento_references` | Seleção comercial histórica e destinatário explícito. O Contato referenciado resolve seu registro original, inclusive após encerramento. |
| `atendimentos.name/phone/phone_normalized/search_text` | Projeção e compatibilidade escalar para fichas sem referência e clientes antigos. As buscas de ficha também consideram o telefone civil das referências. A rota escalar continua sujeita às proteções de edição de cadastro compartilhado. |
| `v20_associations` e `v20_active_context` | Vínculo histórico comercial e seleção operacional de envio, respectivamente. A revogação atua sobre o contexto. |
| `budget_versions` e cache de PDF | Snapshot e bytes de emissão. As mudanças de cadastro afetam novas prévias e emissões. |

Os relatórios offline contam titulares inválidos, telefones incompletos, colisões, divergências de posição, Contatos encerrados, regularizações e transferências com canal em revisão. A V37 altera o índice e a proteção de registros encerrados. Mantém os registros existentes e lê também as retiradas da entrega parcial. O teste usa cópia V36 descartável, verifica migração repetida, `integrity_check`, chaves estrangeiras, paridade de registros e referências, e restaura o backup em outro arquivo. Após novas gravações V37, uma reversão do aplicativo exige restauração consistente em outro arquivo e reconciliação das operações posteriores.

### Evidências e limites

- `npm run check` passou com 1.281 testes de servidor e 8 de custo de voz.

- A sequência sintética WhatsApp → Atendimento → Entidade → regularização no mesmo Contato → prévia → PDF está em `server/tests/customer-inbound.test.ts`. Testes adicionais verificam transferência e substituição com vínculo anterior, mensagem tardia, limite de leitura e revogação do contexto.
- O roteiro `node scripts/entity-contacts-browser.mjs` passou em Chromium a 320, 390 e 1440 px, incluindo seleção do destinatário, retirada, regularização de telefone observado e transferência com vínculo histórico. As capturas ficam em `/workspace/work/funix-v37-evidencias/com-regularizacao/entities`. [Resultados Chromium](../evidencias/consolidacao-contatos-v37/chromium.json)
- O roteiro de emissão documental com jsreport sintético passou em Chromium a 320, 390 e 1440 px, incluindo reinício, idempotência, integridade e preservação dos PDFs. A rodada focada de domínio, migração e emissão passou com 70 testes.
- A base de trabalho é `ad07d05`. A consulta HTTPS ao endpoint de saúde da HML foi bloqueada pelo proxy com HTTP 403. O endpoint de saúde conhecido expõe estado e capacidades, sem SHA. A revisão instalada permanece sem confirmação independente.
- O reuso do mesmo PN no canal de um novo titular requer verificação independente, separação de períodos também na fonte técnica e um fluxo próprio de liberação. A condição de revisão pode ser mantida enquanto esse fluxo estiver indisponível; a titularidade civil, o Atendimento e a emissão comercial seguem operacionais. Telefones de ficha legada com múltiplos candidatos sem identidade confirmada continuam sujeitos à revisão cadastral.

Nenhum merge, deploy, envio real ou migração de dados reais foi executado.

## Fechamento do recorte histórico na V37

A revisão desta branch conserva `ad07d05` e `59b793a` na sua ancestralidade. O recorte de leitura agora também vale para a regularização de um telefone observado e para a abertura somente leitura pelo cadastro do Contato. Assim que a regularização é confirmada, o limite local de sequência é persistido no próprio registro. Correções posteriores preservam o primeiro limite. Registros já regularizados na V37 são compatíveis com o fechamento por meio do horário de recebimento local e da sequência. Mensagens recebidas no instante registrado ficam fora do recorte reconstruído.

A lista técnica mostra **Canal em revisão** quando houver encerramento de titularidade ou regularização civil. A projeção omite a prévia e o Contato desse canal. O histórico acessado pela ficha usa o número observado para identificar a conversa e exige uma fonte local capaz de aplicar o limite. A consulta ativa do Atendimento, a paginação e a mídia também respeitam o recorte. O histórico técnico continua disponível separadamente segundo as permissões do canal.

As referências vinculadas ao Contato usam o titular e o estado de encerramento provenientes de `customer_records`. A gravação canônica elimina essas duas cópias do JSON da referência. Permanecem o vínculo comercial, os campos próprios da referência e a compatibilidade de leitura com dados anteriores. Uma ficha legada com várias pessoas e sem destinatário inequívoco exige regularização antes de nova emissão.

A V37 continua sendo a versão de schema vigente. O novo limite é metadado opcional do registro. Os testes exercitam a leitura de registros anteriores que ainda não o têm e a reversão da V37 em uma cópia descartável. Nenhum dado real foi consultado ou migrado nesta rodada.

Para autorizar WhatsApp no mesmo número após uma transferência, ainda é necessário comprovar o controle do número no novo período e operar com separação verificável dos períodos no canal. O bloqueio continua valendo para um retorno positivo da consulta de disponibilidade, pois esse retorno só confirma que o número existe no WhatsApp. A transferência, a retirada, a substituição e a emissão comercial funcionam enquanto essa autorização permanece em revisão.

Validação desta revisão. `npm run check` aprovou 1.282 testes de servidor e 8 testes de custo de voz. Os roteiros de Entidades e emissão de PDF passaram a 320, 390 e 1440 px, com navegador Chromium, banco descartável e provedores sintéticos. A abertura do histórico regularizado exibiu o número observado e recusou a fonte sem recorte local. [Resultados Chromium](../evidencias/consolidacao-contatos-v37/chromium.json)
