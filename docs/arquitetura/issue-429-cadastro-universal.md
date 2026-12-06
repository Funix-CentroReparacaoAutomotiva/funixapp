# Issue #429 · Cadastro universal e titularidade do WhatsApp

A primeira etapa parte da `main` em `3fd3e801502ccc6abc3a2b2ef62566ae91a7d761`, com SQLite V37. A V38 adiciona o registro civil e os papéis cadastrais, com a mesma chave usada pela ficha, e disponibiliza pesquisa comercial por fragmento. A migração de identidade técnica, conversas, mensagens e consumidores depende das etapas abaixo.

## DER físico vigente na PR · V47

As linhas identificadas como derivadas são junções lógicas. As demais representam vínculos por chave ou extensão da chave existente. O desenho acima das fases é atualizado para a V47; `contact_conversation_links` e `canonical_atendimento_conversation_links` são views desde a V46, não tabelas. As seções por versão abaixo preservam o histórico das decisões.

```mermaid
erDiagram
    CUSTOMER_RECORDS ||..o| CONTACTS : "mesmo ID por trigger"
    ENTITY_REGISTRY o|--o{ CONTACTS : "owner_entity_id"
    CUSTOMER_RECORDS o|--o{ CONTACTS : "entity_id legado"
    CHAT_PROVIDER_CONVERSATIONS o|--o| CONTACTS : "conversation_id"
    CONTACTS ||--o{ CONTACT_CONVERSATIONS : "contact_id por instancia"
    CHAT_PROVIDER_CONVERSATIONS ||--o{ CONTACT_CONVERSATIONS : "provider_conversation_id"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_CHANNEL_REACTIVATIONS : "contact_conversation_id"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_CONVERSATION_MESSAGES : "contact_conversation_id"
    CHAT_MESSAGES ||--o| CONTACT_CONVERSATION_MESSAGES : "message_sequence"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_PERIOD_SENDS : "contact_conversation_id"
    CHAT_SEND_OPERATIONS ||--o| CONTACT_PERIOD_SENDS : "request_id"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_PERIOD_READS : "contact_conversation_id"
    CONTACT_CONVERSATIONS ||--o{ ATENDIMENTO_CONVERSATION_LINKS : "contact_conversation_id"
    V20_ASSOCIATIONS o|--o| ATENDIMENTO_CONVERSATION_LINKS : "association_id opcional"
    ATENDIMENTOS o|--o{ ATENDIMENTO_CONVERSATION_LINKS : "atendimento_id nativo"
    CONTACT_CONVERSATIONS ||--o| CONTACT_PERIOD_CONTEXTS : "contact_conversation_id"
    ATENDIMENTO_CONVERSATION_LINKS ||--o| CONTACT_PERIOD_CONTEXTS : "link_id"
    CONTACT_PERIOD_SENDS ||--o| CONTACT_PERIOD_SEND_CONTEXTS : "request_id"
    ATENDIMENTO_CONVERSATION_LINKS ||--o{ CONTACT_PERIOD_SEND_CONTEXTS : "link_id"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_PERIOD_REVIEWS : "contact_conversation_id"
    CHAT_MESSAGES ||--o| CONTACT_PERIOD_REVIEWS : "message_sequence"
    CHAT_MESSAGES ||--o| CHAT_MEDIA_PROOFS : "message_sequence"
    CONTACT_CHANNEL_REACTIVATIONS ||--o| CONTACT_TECHNICAL_VERIFICATIONS : "approval_id"
    CONTACT_CHANNEL_REACTIVATIONS ||--o| CONTACT_CHANNEL_REVOCATIONS : "approval_id"
    CUSTOMER_RECORDS ||..o| ENTITY_REGISTRY : "mesmo ID por trigger"
    CUSTOMER_RECORDS ||..o| VEHICLES : "mesmo ID por trigger"
    ENTITY_REGISTRY ||--o{ ENTITY_ROLES : "entity_id"
    ROLES ||--o{ ENTITY_ROLES : "role referencia code"
    CUSTOMER_RECORDS o|--o{ ATENDIMENTO_REFERENCE_LINKS : "unresolved_id"
    ENTITY_REGISTRY o|--o{ ATENDIMENTO_REFERENCE_LINKS : "entity_id"
    CONTACTS o|--o{ ATENDIMENTO_REFERENCE_LINKS : "contact_id"
    VEHICLES o|--o{ ATENDIMENTO_REFERENCE_LINKS : "vehicle_id"
    ATENDIMENTOS ||--o{ ATENDIMENTO_REFERENCE_LINKS : "atendimento_id"
    CUSTOMER_RECORDS ||--o| CONTACT_CHANNEL_CHECKS : "contact_id"
    CHAT_PROVIDER_CONVERSATIONS o|--o{ CONTACT_CHANNEL_CHECKS : "conversation_id"
    CHAT_PROVIDER_CONVERSATIONS o|--o| CUSTOMER_RECORDS : "conversation_id"
    CHAT_PROVIDER_CONVERSATIONS }o..o{ CHAT_PROVIDER_ALIAS_EVIDENCE : "derivada por instancia e PN/LID"
    CHAT_PROVIDER_CONVERSATIONS }o..o{ V20_CONVERSATIONS : "derivada por instancia e JID/alias"
    CHAT_CONVERSATIONS }o..o{ V20_CONVERSATIONS : "derivada por instancia e JID/alias"
    V20_CONVERSATIONS ||--o{ V20_ASSOCIATIONS : "conversation_id"
    ATENDIMENTOS ||--o{ V20_ASSOCIATIONS : "atendimento_id"
    V20_ASSOCIATIONS ||--o| V20_ACTIVE_CONTEXT : "link_id e conversation_id"
    V20_CONVERSATIONS ||--o| V20_ACTIVE_CONTEXT : "conversation_id"
    CHAT_INSTANCES ||--o{ CHAT_EVENTS : "instance"
    CHAT_INSTANCES ||--o{ CHAT_CONVERSATIONS : "instance"
    CHAT_CONVERSATIONS ||--o{ CHAT_MESSAGES : "conversation_id"
    CHAT_CONVERSATIONS ||--o{ CHAT_LINKS : "conversation_id"
    ATENDIMENTOS ||--o{ CHAT_LINKS : "atendimento_id"
    CHAT_LINKS o|--o{ CHAT_MESSAGES : "link_id"
    CHAT_CONVERSATIONS ||--o{ CHAT_STATUSES : "conversation_id"
    CHAT_MESSAGES ||--o| CHAT_MESSAGE_MUTATIONS : "message_sequence"
    ATENDIMENTOS ||--o{ BUDGET_VERSIONS : "atendimento_id"
    ATENDIMENTOS ||--o{ WORK_ORDERS : "atendimento_id"
    BUDGET_VERSIONS ||--o| WORK_ORDERS : "budget_version_id"
    WORK_ORDERS ||--o{ WORK_ORDER_REVISIONS : "work_order_id"
```

### Colunas e chaves cadastrais efetivamente implementadas

| Tabela | Campos físicos | Chaves e cardinalidade |
|---|---|---|
| `customer_records` | `id`, `kind`, `data`, `revision`, `conversation_id`, `entity_id`, `phone_normalized` | PK `id`. FK anulável `entity_id → customer_records.id` permite vários contatos por Entidade. FK anulável e única `conversation_id → chat_provider_conversations.id`. |
| `entity_registry` | `id`, `data`, `revision`, `person_type`, `tax_id` | PK `id`, sem FK para a tabela legada. O vínculo de compatibilidade por ID é 1:1, mantido por triggers. Tipo e documento são opcionais. |
| `vehicles` | `id`, `data`, `revision` | PK `id`, sem FK para a tabela legada. O vínculo de compatibilidade por ID é 1:1, mantido por triggers. |
| `contacts` | `id`, `kind`, `data`, `revision`, `conversation_id`, `entity_id`, `phone_normalized`, `owner_entity_id`, `ownership_started_at`, `ownership_ended_at` | PK `id`. FKs `conversation_id → chat_provider_conversations.id` (única), `entity_id → customer_records.id` e `owner_entity_id → entity_registry.id`. Datas geradas a partir do registro canônico. |
| `roles` | `code`, `label` | PK `code`. Criado na V39. O código continua sendo o identificador no contrato da API. |
| `entity_roles` | `entity_id`, `role` | PK composta `(entity_id, role)`. FKs `entity_id → entity_registry.id` e `role → roles.code`. Entidades e papéis relacionam-se em N:N. |

Na V40, `entity_registry` e `vehicles` guardam o conteúdo e a revisão cadastral. As linhas correspondentes em `customer_records` guardam as chaves para FKs existentes. Nessas linhas `data` vale `{}` e `revision` vale `1`, protegidos por trigger. `customer_catalog` recompõe as leituras polimórficas a partir das fontes físicas. As FKs legadas permanecem em `customer_records`. A V41 move dados e controles dos Contatos para `contacts`. O FK tipado do titular reflete a referência válida a uma Entidade. Referências antigas sem Entidade correspondente preservam o ID original e ficam sem titular tipado. Na transferência explícita, a data de início registrada para o novo Contato coincide com a data de encerramento do anterior. Datas iniciais desconhecidas permanecem ausentes. A confirmação de substituição de titular provisório consulta a Entidade pela mesma projeção e continua sujeita ao recibo e à autorização transacional V37.

A V39 preserva as atribuições existentes. A ficha de Entidade carrega as opções de papel do catálogo pelo endpoint autenticado `GET /api/entity-roles`. O mesmo endpoint aceita `POST` autenticado e de mesma origem para cadastrar um código e rótulo. O catálogo serve exclusivamente ao cadastro.

| Fato | Fonte atual e consumidores |
|---|---|
| Nome e identificador cadastral | `entity_registry` e `vehicles` guardam Entidades e Veículos. `contacts` guarda Contatos e `customer_records` guarda as chaves legadas. `CustomerRepository`, sugestões e editor de Entidade usam os IDs existentes. |
| Tipo civil, documento e papéis | `entity_registry.id` é a PK da Entidade. `entity_roles(entity_id, role)` é PK composta. A API autenticada expõe esses dados no detalhe da ficha. Os papéis são declarados na edição. A migração deixa os papéis vazios e o tipo e documento ausentes. |
| Participação comercial | `atendimento_reference_links(atendimento_id, kind, position)` mantém referências explícitas a pessoa, pagador, contato e veículo. `atendimentos` mantém campos de compatibilidade para os fluxos comerciais e busca. A escolha de destinatário continua no contexto do Atendimento. |
| Disponibilidade do WhatsApp | `contact_channel_checks.contact_id` mantém resultado, telefone, instância, prazo, lease e handle da consulta. `ContactChannels` decide a disponibilidade exibida. A autorização de envio depende dos controles existentes do contato e do contexto. |
| Titularidade histórica | A V37 encerra o contato com `ownershipEndedAt`, registra o limite de sequência e congela o conjunto de aliases e a revisão de mutações. A pesquisa usa contatos vigentes e, em Conversas, vínculos comerciais ativos para a busca por fragmento. |
| Identidade, conversa e eventos | `ConversationIdentities`, `ConversationStore`, associações V20, ingestão, mídia, recuperação de aliases e integrações usam handles por instância e JID. `chat_messages.sequence` é a PK e `(conversation_id,message_id)` identifica a projeção técnica. O vínculo de leitura/autorização passa pelos serviços V37. |
| Documentos emitidos | Orçamentos e PDFs mantêm snapshots e identidades de emissão. OS e revisões mantêm seus registros e referências operacionais. `BudgetRepository`, renderização de PDF, `WorkOrderRepository`, ERP e MCP são consumidores a reconciliar antes de trocar a fonte cadastral. |

### Conversas, eventos e reativação V41

| Tabela | Campos físicos e chaves |
|---|---|
| `contact_conversations` | PK `id`, FK `contact_id → contacts.id`, FK `provider_conversation_id → chat_provider_conversations.id`, `instance`. A unicidade de `(contact_id, instance)` fixa o identificador local do período. |
| `contact_conversation_messages` | PK/FK `message_sequence → chat_messages.sequence` e FK `contact_conversation_id → contact_conversations.id`. Uma mensagem técnica tem zero ou uma atribuição. |
| `contact_channel_reactivations` | PK `id`, FK `contact_conversation_id → contact_conversations.id`, `contact_revision`, `provider_instance`, `phone`, `aliases`, `authorized_at`, `valid_until`, `reason`. Cada revalidação registra uma autorização. |
| `contact_period_sends` | PK/FK `request_id → chat_send_operations.request_id`, FK `contact_conversation_id → contact_conversations.id`, `kind`, `text`. Exibe apenas operações aceitas do período. |

O vínculo automático de mensagens técnicas exige evento comercial gravado, referência explícita ao Contato e titular, mensagem exata no handle comprovado e ausência de conflito PN/LID. Em períodos encerrados também exige limite de sequência e alias congelado. As consultas históricas V37 continuam aplicando o limite de mutações. O vínculo gravado é imutável por atualização.

A reativação exige confirmação humana com motivo e verificação vigente do canal. Na V41, a autorização expirava em 24 horas e fica vinculada à revisão do Contato, à instância e ao conjunto exato de aliases. A conversa reativada envia apenas pelo endpoint do Contato, usa o recibo idempotente existente e exibe os envios aceitos daquele período. Eventos do provedor que não comprovam a titularidade ficam no histórico técnico em revisão. O envio e o acesso técnico genéricos mantêm os bloqueios existentes. A projeção `atendimento_catalog_references` resolve os alvos por tipo em cada catálogo e preserva `atendimento_references` como fonte de relacionamentos e dados contextuais.

### Relacionamentos e revisão V42

| Tabela | Campos e chaves físicas |
|---|---|
| `atendimento_catalog_targets` | PK composta `(atendimento_id,kind,position)`, também FK para `atendimento_references`. FKs opcionais `entity_id → entity_registry.id`, `contact_id → contacts.id`, `vehicle_id → vehicles.id`. Cada referência válida tem um alvo tipado. Triggers recalculam esta projeção quando a referência muda. Referências incompletas conservam o registro e os dados contextuais na origem. |
| `contact_technical_verifications` | PK/FK `approval_id → contact_channel_reactivations.id`, `verified_at`, `valid_until`. Uma autorização pode ter uma verificação vigente, renovável sem nova confirmação humana enquanto o contexto permanecer igual. |
| `contact_channel_revocations` | PK/FK `approval_id → contact_channel_reactivations.id`, `revoked_at`, `reason`. Uma autorização pode ter uma revogação definitiva. |
| `contact_period_reviews` | PK/FK `message_sequence → chat_messages.sequence`, FK `contact_conversation_id → contact_conversations.id`, `request_id` único, `reason`, `reviewed_at`, `message_id`, `timestamp`, `text`, `mutation_revision`, `content_digest`. Uma mensagem pode ter uma decisão de atribuição. |

A expiração da verificação técnica e a revogação desabilitam novos envios. Os recibos aceitos e as mensagens confirmadas continuam consultáveis no próprio período. Mudanças de revisão, telefone, instância ou aliases exigem reavaliação da autorização. A triagem aparece junto ao Contato reativado quando o histórico local está habilitado. O operador confirma uma mensagem pelo identificador de versão e registra a evidência. O fluxo aceita reenvio do mesmo pedido sem repetir a atribuição e rejeita uma versão alterada. Edições e exclusões posteriores ocultam a projeção da mensagem revisada. Mensagens de mídia ainda exigem revisão por outro fluxo.

Os relacionamentos têm FKs tipadas na projeção física, com `atendimento_references` como fonte única para vínculos escritos, posição e seleção de destinatário. A leitura cadastral usa o alvo tipado e preserva a representação textual das referências incompletas. Os consumidores de histórico técnico e os vínculos históricos dependem das tabelas de compatibilidade para os casos sem evidência de titularidade consolidada.

### Fonte de vínculos, cronologia e mídia V43

| Tabela | Campos e chaves físicas |
|---|---|
| `atendimento_reference_links` | PK `(atendimento_id,kind,position)`; FKs `atendimento_id → atendimentos.id`, `entity_id → entity_registry.id`, `contact_id → contacts.id`, `vehicle_id → vehicles.id` e `unresolved_id → customer_records.id`. Campos `kind`, `position` e `data` preservam papel contextual, ordem, seleção e atributos. Uma referência tem até um alvo. |
| `chat_media_proofs` | PK/FK `message_sequence → chat_messages.sequence`, `sha256`, `mutation_revision`. Cada mensagem técnica tem no máximo uma prova da versão inicial. |

Na V43, `atendimento_reference_links` é a única tabela gravável de relacionamentos cadastrais de Atendimento. As interfaces SQL `atendimento_references` e `atendimento_catalog_targets` são views dessa tabela. A primeira preserva a forma das operações legadas por triggers e a segunda expõe somente alvos tipados. Referências antigas de tipo incompatível mantêm a chave em `unresolved_id` e o conteúdo original para revisão.

O histórico do período reativado combina as atribuições canônicas com os recibos de envio e ordena pela ocorrência original, com desempate estável para paginação. Entradas idênticas repetidas aparecem uma vez. IDs com dados conflitantes ficam fora da leitura. Para mídia de entrada revisada, a recuperação exige atribuição ao período, versão preservada, prova SHA-256 capturada na entrada autenticada e conferência do envelope e dos bytes devolvidos. Registros antigos sem prova permanecem visíveis na triagem, com o anexo indisponível. A recuperação aceita imagem, áudio e vídeo suportados pelo gateway. Documentos com a mesma prova são entregues exclusivamente como download binário, sem interpretação inline ou uso do nome fornecido pelo provedor.

### V44 · Período canônico e vínculo de Atendimento

A tabela `contact_conversation_links` tem PK/FK `association_id → v20_associations.id` e FK `contact_conversation_id → contact_conversations.id`. Um vínculo tem zero ou um período canônico e um período pode receber vários vínculos. As associações legadas mantêm o Atendimento, o contexto e os eventos de vínculo e desvínculo. O registro canônico fixa a identidade do período com evidência explícita e permanece depois do desvínculo. Uma associação desvinculada perde acesso pelo Atendimento.

```mermaid
erDiagram
    V20_ASSOCIATIONS ||--o| CONTACT_CONVERSATION_LINKS : "PK association_id"
    CONTACT_CONVERSATIONS ||--o{ CONTACT_CONVERSATION_LINKS : "FK contact_conversation_id"
```

O cadastro pode abrir pelo ID canônico. O Chat global usa esse ID no modo de Contato e na busca por períodos reativados. O Atendimento oferece leitura vinculada por período quando há um único vínculo ativo comprovado. As rotas legadas continuam aceitando o identificador anterior e as mutações de contexto conservam as revisões existentes.

O leitor local usa as atribuições canônicas quando a cobertura coincide com todas as linhas elegíveis no escopo já autorizado. O limite histórico continua considerando sequência, mutações e aliases congelados. O leitor por período inclui atribuições automáticas, revisões humanas e recibos aceitos. A equivalência incompleta conserva a leitura V37 somente no escopo previamente autorizado. Eventos ambíguos após transferência continuam em triagem.

O verificador offline `scripts/verify-v19-copy.ts` compara as linhas preservadas e informa contagens de períodos, mensagens atribuídas e sem atribuição, revisões humanas, vínculos fixados e desvinculados e evidências PN/LID em conflito. O relatório usa contagens agregadas e mantém os dois arquivos somente para leitura.

### V45 · Leitura, contexto, envio e indicadores por período

| Tabela | Campos e chaves físicas |
|---|---|
| `contact_period_reads` | PK `(contact_conversation_id,message_id)`. FK `contact_conversation_id → contact_conversations.id`. O ID externo só identifica a mensagem dentro do período. Um período pode ter vários recibos de leitura. |
| `v20_associations` | PK `id`, FKs `conversation_id → v20_conversations.id` e `atendimento_id → atendimentos.id`. Campos `linked_at`, `linked_by`, `link_reason`, `unlinked_at`, `unlinked_by`, `unlink_reason`. Guarda o ciclo de vida auditável do vínculo N:N. |
| `v20_active_context` | PK/FK `conversation_id → v20_conversations.id`, FK composta `(link_id,conversation_id) → v20_associations(id,conversation_id)`. Reutiliza o mecanismo de seleção e revogação. A operação com ID canônico exige que o vínculo pertença ao período. |
| `chat_send_operations` | PK `request_id`, `scope`, `digest`, `state`, `message_id`, `created_at`, `updated_at`. O escopo do transporte impede envios simultâneos para o mesmo destinatário, inclusive por IDs diferentes. |
| `conversation_message_reads` | PK `(conversation_id,message_id)`, FK `conversation_id → chat_provider_conversations.id`. Preserva indicadores anteriores para referências sem cobertura canônica. A V45 copia o recibo só se a mensagem técnica exata tiver atribuição inequívoca. |

A seleção no Chromium falhava porque o teste esperava o UUID técnico depois de o navegador abrir um período de titularidade. O teste verifica o ID gravado no vínculo, a URL completa, a mensagem atribuída no contexto correto, a rejeição em outro Atendimento e a ausência de efeito da leitura sobre o contexto de envio. A fixture também conserva uma mensagem sem atribuição: ela fica visível na triagem técnica autorizada e ausente da visão canônica de outro Atendimento.

A seleção de contexto e os comandos de envio aceitam o período do vínculo. O token de envio no Atendimento inclui esse período. O envio registra o período na reserva idempotente; a leitura canônica inclui o recibo aceito e prefere o evento atribuído quando o provedor o entrega. A leitura local de um período usa atribuições automáticas válidas e revisões humanas. Os leitores de períodos encerrados continuam sujeitos ao recorte V37. O Chat global usa o período em Contatos verificados e na pesquisa de reativados. Os recibos de leitura por período alimentam os contadores onde há atribuição suficiente.

### Dependências residuais e limites do aceite

- `customer_records` guarda chaves para FKs legadas e referências que exigem revisão. `customer_catalog`, `atendimento_references`, `atendimento_catalog_references` e `atendimento_catalog_targets` são interfaces SQL de compatibilidade.
- `chat_provider_conversations`, aliases PN/LID, `v20_conversations`, `chat_conversations`, `chat_events`, `chat_messages`, `chat_message_state` e `chat_message_mutations` conservam transporte, conteúdo técnico, provas e auditoria. Os vínculos migrados fixam um único período. O seletor e o journal de vínculo V20 preservam revisões, desvínculos e compatibilidade de gravação.
- Rotas UUID antigas mantêm o escopo V37 de Atendimento vinculado ou triagem técnica autorizada. A abertura canônica consulta somente a atribuição daquele período. A exclusão total do caminho UUID depende de demonstrar equivalência para históricos sem atribuição, modos de leitura somente pelo provedor e integrações existentes.
- A busca de períodos reativados sem Atendimento e a autorização de envio são operadas pelo Contato. A criação de vínculos e o trabalho de contexto com Atendimentos após reativação ainda precisam de validação integrada em todos os consumidores.

### Matriz de aceitação desta revisão

| Critério | Evidência e situação |
|---|---|
| Entidade transversal, múltiplos papéis e Contatos, CPF/CNPJ opcional, telefone sem conversa e LID | Catálogos independentes e suíte de Entidades, Contatos e inbound. A verificação técnica pode existir sem mensagem. Confirmação de alias exige prova PN/LID. |
| Vínculos físicos de Atendimento e documentos emitidos | Escrita em `atendimento_reference_links`; referências incompletas mantêm o ID original. Ensaios de migração com snapshots, orçamentos/PDFs e OS e verificações de integridade da suíte. |
| Conversa N:N e seleção | Chromium testa a conversa com 20 Atendimentos, contatos distintos, escolha sem envio, mudança explícita de contexto e o isolamento por período. O vínculo mantém o ciclo de vida V20 e a identidade canônica fixa. |
| Transferência, A→B→A, replays e mutações | Casos automatizados de confirmação humana, revalidação, revogação, mudança de aliases, edições/exclusões, concorrência e imutabilidade do período. Atribuição incerta permanece em triagem. |
| Mídia | Testes de texto e mídia no fluxo ordinário e da prova de bytes no período reativado. Anexos antigos sem prova suficiente continuam indisponíveis nesse período. |
| Busca por fragmento | Casos HTTP e Chromium para fragmentos nas conversas autorizadas e nos Contatos, inclusive verificados sem Atendimento. Resolução de identidade e envio exigem evidência exata. |
| Reconciliação e restauração | Ensaio sintético V37→V45 do schema original com 80 tabelas preservadas, 2 mensagens técnicas, 1 atribuição, 1 sem atribuição e 1 vínculo fixado. Reabertura idempotente, restauração da V37 em arquivo separado, `integrity_check` e `foreign_key_check`. No ensaio V44→V45, 94 tabelas preservadas e 1 de 2 recibos copiado para o período. Os dois recibos permaneceram registrados na origem técnica. |
| Corte integral de consumidores e frentes concorrentes | A visão canônica está nos fluxos descritos acima. Permanecem os adaptadores UUID e pontos de integração documentados. As branches Cilia #410/#425 reservam V37/V38 para dicionário/importação, enquanto a base desta PR usa V37 para titularidade e V38 para Entidades. A #431 ainda usa V39 para titularidade, número reservado a papéis nesta PR. A colisão torna inseguro abrir um SQLite de uma linha na outra. O candidato integrado precisa reconciliar as migrações pela origem antes de qualquer homologação conjunta. |

## DER de destino

```mermaid
erDiagram
    ENTIDADE ||--o{ ENTIDADE_PAPEL : "entidade_id"
    PAPEL ||--o{ ENTIDADE_PAPEL : "papel_id"
    ENTIDADE ||--o{ CONTATO : "entidade_id"
    CONTATO ||--o{ CONVERSA : "contato_id"
    CONTATO ||--o{ VERIFICACAO_CANAL : "contato_id"
    IDENTIDADE_TECNICA ||--o{ EVIDENCIA_ALIAS : "identidade_id"
    IDENTIDADE_TECNICA ||--o{ CONVERSA : "identidade_id"
    CONVERSA ||--o{ MENSAGEM : "conversa_id"
    MENSAGEM ||--o{ MUTACAO_MENSAGEM : "mensagem_id"
    IDENTIDADE_TECNICA ||--o{ EVENTO_TECNICO : "identidade_id"
    EVENTO_TECNICO ||--o| TRIAGEM : "evento_id"
    ATENDIMENTO ||--o{ ATENDIMENTO_ENTIDADE : "atendimento_id"
    ENTIDADE ||--o{ ATENDIMENTO_ENTIDADE : "entidade_id"
    ATENDIMENTO ||--o{ ATENDIMENTO_CONTATO : "atendimento_id"
    CONTATO ||--o{ ATENDIMENTO_CONTATO : "contato_id"
    ATENDIMENTO ||--o{ ATENDIMENTO_CONVERSA : "atendimento_id"
    CONVERSA ||--o{ ATENDIMENTO_CONVERSA : "conversa_id"
    ATENDIMENTO ||--o{ ATENDIMENTO_VEICULO : "atendimento_id"
    VEICULO ||--o{ ATENDIMENTO_VEICULO : "veiculo_id"
    ATENDIMENTO ||--o{ DOCUMENTO_EMITIDO : "atendimento_id"
```

Preservar as chaves de Entidade, Contato, Veículo e Atendimento. Registros técnicos ganham mapeamento explícito por PK de origem, instância e evidência. O par PN/LID só entra quando confirmado sem conflito. Um LID pode identificar canal sem telefone. A conversa canônica tem PK própria e FKs obrigatórias para contato do período e identidade técnica. Índices parciais devem impedir dois titulares ativos para o mesmo telefone e duas conversas ativas para o mesmo contato/canal/instância ou identidade. As associações usam PKs de vínculo e períodos, com contexto selecionado por Atendimento. O contato comercial selecionado permanece explícito. A mensagem deduplica por conversa canônica e ID externo, com mapeamento para o evento e mídia de origem. Uma atribuição consolidada da mensagem permanece imutável.

## Migração, reconciliação e homologação

1. Em cópia sintética representativa, salvar backup SQLite consistente e registrar revisão e contagens por tipo. V38 insere uma ficha por Entidade existente. Comparar IDs e payloads legados, validar a cardinalidade da extensão e executar `PRAGMA foreign_key_check` e `PRAGMA integrity_check`. Reabrir a cópia e restaurar o backup em outro caminho para validar a reversão.
2. Após a etapa cadastral, introduzir mapeamentos estáveis e conversa por período. Projetar só associações com evidência explícita. Apurar proprietários ausentes ou conflitantes, LIDs sem PN, mensagens e anexos sem atribuição verificável, links revogados e lacunas de sequência. Preservar os registros em triagem com acesso restrito. A titularidade inicial vira desconhecida quando faltar evidência.
3. Testar a transição A→B→A, confirmação repetida, dois operadores concorrentes e falha no meio da transação. Injetar mensagens tardias, replays, edição, exclusão, aliases contraditórios e mídia. Validar leituras genéricas, globais e por Atendimento, inclusive com cache vazio e reinício. Manter o bloqueio V37 enquanto a fronteira de sequência, revisão de mutações e aliases congelados não tiver equivalência demonstrada.
4. Migrar UI, busca, APIs, ingestão, ERP/MCP e documentos somente após reconciliar rotas, IDs, contagens, FKs, conteúdo, mídia e histórico. Comparar bytes ou hashes dos PDFs já emitidos e snapshots de orçamento e OS. Validar emissão nova com destinatário, pagador e veículo explícitos. Ensaiar a restauração do backup e anotar as gravações posteriores ao ponto de reversão. Retenção e descarte de triagem dependem de decisão da direção.

## V46 — Registro canônico de vínculos comerciais

Decisão de escopo: a frente Cilia permanece preservada nas suas branches, fora do aceite desta PR. A sequência cadastral V37–V46 é independente; bancos da trilha Cilia continuam incompatíveis e não devem ser abertos por esta candidata.

A V46 substitui a tabela de fixação `contact_conversation_links` por uma view compatível sobre `atendimento_conversation_links`. A migração conserva cada associação já fixada com o mesmo ID e período. O registro novo admite duas origens mutuamente exclusivas: pin de associação V20 (lifecycle continua na fonte V20, sem cópia) e vínculo nativo (lifecycle persistido no próprio registro, sem associação técnica V20). A view `canonical_atendimento_conversation_links` resolve as duas origens. A unicidade de vínculo nativo ativo impede duplicação por período e Atendimento; os triggers preservam identidade, motivo, origem e revogação. Não há exclusão de vínculo histórico.

```mermaid
erDiagram
    CONTACT_CONVERSATIONS ||--o{ ATENDIMENTO_CONVERSATION_LINKS : periodo
    ATENDIMENTOS o|--o{ ATENDIMENTO_CONVERSATION_LINKS : nativo
    V20_ASSOCIATIONS o|--o| ATENDIMENTO_CONVERSATION_LINKS : compatibilidade
    ATENDIMENTO_CONVERSATION_LINKS {
        string id PK
        string contact_conversation_id FK
        string association_id FK,UK
        string atendimento_id FK
        string linked_at
        string linked_by
        string link_reason
        string unlinked_at
        string unlinked_by
        string unlink_reason
        string unlink_request_id UK
    }
```

O serviço `ContactChannels.linkReactivatedAtendimento` valida a aprovação vigente do período e as referências explícitas do Contato e da Entidade no Atendimento, além da revisão do Atendimento. A chave do pedido é o ID estável do vínculo; replay não ressuscita vínculo revogado. O desvínculo é idempotente e preserva auditoria. `linkedReactivatedContact` resolve somente vínculos nativos ativos do período exato, sem fallback pelo telefone. O teste sintético cobre dois Atendimentos, rejeição de titular anterior, revogação, replay e A→B→A. Não altera a associação V20 anterior nem envia mensagem real.

**Limite desta etapa:** a base persistente e o serviço ainda não foram conectados às rotas e à interface comercial. Não considerar concluídos o vínculo pelo Atendimento, o contexto de envio, os indicadores ou a homologação. A CI e o ensaio cumulativo V37→V46 ainda precisam ser confirmados. A compatibilidade V20 não autoriza o envio por período reativado. O próximo passo é integrar os consumidores ao registro canônico sem ampliar o escopo de leitura V37.

### V46 — conexão operacional dos vínculos nativos

O painel de vínculos do Contato e do Chat global reaproveita a interface existente e oferece a criação explícita com revisão do Atendimento salvo e motivo registrado. A API de vínculo nativo usa o ID do Contato e o ID do período (não PN/LID), valida sessão, Origin, corpo, referências e confirmação. A consulta de Atendimentos da conversa e a listagem de conversas do Atendimento passam a incluir vínculos nativos. O histórico vinculado usa exclusivamente o período, com estados e recuperação de mídia sujeitos às mesmas provas, e nega acesso após desvínculo. Não retorna token de envio nem autoriza seleção de contexto técnico para período reativado. O envio direto pelo Contato continua regido pela autorização existente.

Nesta etapa, o vínculo pelo Atendimento é deliberadamente somente para leitura. Envio e seleção de contexto comercial pelo período ainda exigem implementação e testes. A CI do commit inicial V46 apontou limites de versão desatualizados no importador Coda, na reconciliação de energia e no teste Chromium de PDF. As listas de versões das ferramentas de manutenção e a sequência esperada no teste foram atualizadas para V46 sem retirar verificações de integridade. Não houve importação nem manutenção de dados reais. Adicionado teste HTTP de sessão, Origin, revisão, criação idempotente, leitura por vínculo, ausência de token de envio, isolamento e revogação. A execução deste novo teste e da CI completa depende da revisão publicada.

## V47 — Contexto comercial nativo do período reativado

A V47 acrescenta duas estruturas, sem reescrever a V46: `contact_period_contexts` registra uma seleção explícita de Atendimento por período; `contact_period_send_contexts` fixa o vínculo e a identidade da seleção no momento da reserva de envio. O vínculo histórico permanece independente do contexto de envio.

```mermaid
erDiagram
    CONTACT_CONVERSATIONS ||--o| CONTACT_PERIOD_CONTEXTS : seleciona
    ATENDIMENTO_CONVERSATION_LINKS ||--o| CONTACT_PERIOD_CONTEXTS : contexto
    CONTACT_PERIOD_SENDS ||--o| CONTACT_PERIOD_SEND_CONTEXTS : registra
    ATENDIMENTO_CONVERSATION_LINKS ||--o{ CONTACT_PERIOD_SEND_CONTEXTS : atribui
    CONTACT_PERIOD_CONTEXTS {
        string contact_conversation_id PK,FK
        string link_id FK,UK
        int atendimento_revision
        string selection_id UK
    }
    CONTACT_PERIOD_SEND_CONTEXTS {
        string request_id PK,FK
        string link_id FK
        string selection_id
    }
```

O contexto é escolhido por ação explícita, após confirmar período ativo, titular, verificação técnica vigente, vínculo não revogado, ficha aberta e referências do Contato e Entidade. Alteração da revisão da ficha, encerramento, desvínculo, fim da titularidade ou revogação da aprovação remove a seleção, sem apagar o histórico. A nova seleção tem identidade distinta: um token anterior não volta a autorizar envio após A→B→A de contextos. O token comercial inclui período, vínculo, Atendimento, revisão e seleção; não é intercambiável com o token do Chat direto do Contato. A leitura por `scope=linked` permanece somente leitura. A seleção e o envio usam o ID canônico independentemente de seu formato, nunca o JID como identidade comercial.

Textos e mídias passam pelo mesmo mecanismo de idempotência e exclusão concorrente do transporte. A reserva fixa o vínculo antes do efeito externo; o recibo aceito registra contato comercial no Atendimento selecionado na reserva, não em um contexto posterior. Envio direto pelo Contato continua sem atribuição comercial implícita. A CI ainda deve confirmar a implementação e os testes HTTP sintéticos (seleção, texto, mídia, replay, troca, edição, revogação, isolamento). O comportamento de seleção após qualquer alteração da ficha é conservador: exige nova seleção explícita, não nova confirmação da titularidade.

O aceite integral ainda depende de validar os consumidores da interface, notificações/listagem global, migração cumulativa e dependências remanescentes; nenhuma alteração em produção ou envio real foi autorizado. Cilia segue fora do escopo.

### V47 — projeção do Chat global

A listagem global incorpora os períodos reativados do titular atual mesmo sem consulta de telefone. Busca por nome cadastral (sem distinção de acentos), fragmento telefônico e Atendimento efetivamente vinculado. Prévia, atividade, contagem de não lidas e contexto ativo são derivados do período exato, não de uma consulta ao histórico técnico do número. Revogação ou expiração da autorização não remove o histórico atribuído da listagem; fim da titularidade retira o período da busca atual, mantendo o acesso histórico previamente autorizado. Os períodos são apresentados primeiro, ordenados por atividade entre si; a paginação restante utiliza o deslocamento e limite corretos da fonte técnica, sem descartar registros. Não representa ainda uma ordenação cronológica única de todas as fontes ou uma migração integral dos consumidores de notificações. Adicionado teste sintético de paginação, busca, prévia, vínculo, revogação e ausência de leitura remota. Nenhuma nova migração.

### V47 — isolamento dos indicadores e verificação cumulativa

A revisão identificou que a projeção técnica de um canal transferido ainda apresentava data da última atividade e total de mensagens não lidas do JID compartilhado. Esses indicadores não comprovam titularidade. A entrada técnica em revisão mantém o acesso histórico já autorizado, mas deixa de publicar nome de provedor, prévia, foto, data de atividade, contador bruto e contexto ativo. O acesso direto ao endpoint de foto também é recusado quando há fronteira histórica, inclusive se a transferência ocorrer durante a consulta. A entrada canônica do período atual mantém exclusivamente seus próprios indicadores.

O verificador offline passa a discriminar vínculos nativos ativos/revogados, pins legados, contextos selecionados e reservas de envio por período. Na migração, não admite criação implícita de vínculo nativo ou contexto de envio, e verifica a concordância entre o período da reserva e o vínculo comercial. Os testes sintéticos V37→V47 e V46→V47 verificam esses indicadores; o segundo compara snapshots completos e preserva vínculos e recibos existentes. Novo teste de isolamento de indicadores técnicos e foto. Sem nova versão de schema. Evidências desta revisão dependem da execução da CI; não substituem homologação em cópia representativa autorizada. A ordenação unificada e a avaliação final dos consumidores remanescentes continuam pendentes.

## Matriz de encerramento V47 — revisão independente

A autorização atual da direção exclui a Cilia: não reconciliar nem abrir bancos da trilha Cilia neste escopo. Preservar branches e dados de homologação existentes. Base de migração V37 cadastral, sequência V38–V47. Sem merge ou deploy.

| Critério | Evidência disponível | Limite residual |
|---|---|---|
| Cadastro físico e papéis | Catálogos tipados, referências explícitas, testes cadastrais | JSON de domínio e chaves de compatibilidade mantidos; não são segunda autoridade de payload |
| Titularidade, reativação e mídias | A→B→A, triagem, verificação técnica, prova de bytes e recusas | Não atribuir retroativamente conteúdo ambíguo; retenção ainda não aprovada |
| Vínculos e contexto de envio | V46/V47: APIs, testes de replay, troca e revogação; teste Chromium móvel acrescentado | Confirmar execução do novo Chromium; não declarar aceite antes da CI |
| Consumidores e indicadores | V47: listagem, busca e contagem por período reativado, projeção técnica isolada | Caminhos ordinários sem atribuição suficiente continuam no escopo V37; não declarar corte integral; ordenação unificada e inventário de notificações pendentes |
| Migração e reversão | Testes V37→V47 e V46→V47, verificador read-only, backup e comparação de registros/PDFs | Confirmar CI da revisão e ensaio representativo autorizado; não abrir SQLite Cilia |
| Homologação | PR draft e testes sintéticos sem fornecedor real | Aprovação específica para ambiente isolado, backup, teste funcional, evidências e reversão |

O cenário Chromium usa apenas fixture sintética, sem WhatsApp real. Exercita descoberta do período atual no Chat global, criação de vínculo pela interface, abertura do Atendimento somente para leitura, seleção explícita, envio sintético atribuído ao vínculo e revogação sem apagar o histórico. As fases anteriores deste documento são registros históricos, não uma declaração de conclusão integral da issue.

### V47 — atalho de WhatsApp na ficha e fronteiras de consumidores

A abertura pelo Contato salvo do Atendimento (`POST /api/atendimentos/:id/prepare-conversation`) deve consultar o período reativado pelo ID cadastral explícito antes do preparador V20. Para o período nativo, só retorna o ID canônico se houver vínculo vigente com a ficha. Não cria vínculo por telefone, não altera V20, não seleciona contexto e não libera envio; o operador continua escolhendo o contexto comercial na tela. Sem vínculo ou após desvínculo, retorna conflito e orienta a vinculação pela conversa. Teste Chromium sintético complementado com as três condições e preservação de associações legadas.

Inventário direcionado na árvore da revisão 9dcaa75: `server/erp/sales.ts` lê `erp_sales_contacts` por Atendimento no prazo do funil, último envio do acompanhamento e linha do tempo. `src/erp/Sales.tsx` apresenta essas projeções. A confirmação de envio nativo registra esse evento pela reserva comercial, não pelo JID; envio direto de Contato sem contexto não é um evento de Atendimento. `src/App.tsx` usa ConversationContext e ChatPanel na ficha e na Experiência; EvolutionConversationReader consome a listagem. `server/chat/repository.ts` conserva leitura histórica v1 pelo vínculo chat_links; `server/app.ts` recusa essa rota com 410 quando runtime de conversas está instalado. Não remover esse adaptador nem presumir equivalência para todo registro antigo. `ConversationStore.coveredPeriod` só adota um período por cobertura integral; caso contrário conserva a fronteira V37. A árvore não apresenta módulo com nome de notificação/push; isso não comprova ausência de consumidores internos. Inventário direcionado, não auditoria exaustiva de todo código. Sem nova migração.


### Transição do telefone cadastral — redução de consultas legadas

O guardião `hasUnindexedDialingContact`, compartilhado pelas entradas manuais e pela confirmação de canal, passa a avaliar a mesma normalização civil dentro do SQLite, com `SELECT 1 ... LIMIT 1`. Não carrega todos os registros legados no Node para procurar uma coincidência. Preserva os filtros de titularidade encerrada, retirada, alias e exceção do próprio Contato. A função V25 e a estrutura V47 permanecem intactas; não há nova migração nem índice nesta etapa. A busca residual ainda pode percorrer os candidatos sem chave; só poderá desaparecer após saneamento e verificação da base legada. Testes sintéticos devem verificar equivalência do bloqueio e ausência de mutações/envios. A mudança não torna `phone_normalized` a fonte única, não regulariza dados reais nem substitui as verificações técnicas de canal.


### Entrada de novos Contatos e busca no catálogo físico

Novos Contatos completos gravados por `CustomerRepository.saveRecord` passam a usar E.164 também no texto de compatibilidade, a mesma representação usada na entrada confirmada do canal. A normalização civil continua sem inferir DDD ou nono dígito. Contatos existentes e entradas incompletas não são reescritos automaticamente. A busca de Atendimentos por telefone vinculado passa a consultar `contactCatalog(db)`, não a tabela de âncoras vazias V41, preservando compatibilidade com versões anteriores. Testes sintéticos cobrem reutilização manual→canal e canal→manual e busca do telefone secundário. Ainda existem dois campos para números comuns e a representação excepcional `civilPhone`; isto é um passo de transição, não a migração definitiva. Não alterar snapshots, registros reais, controles de envio ou histórico por titularidade.


### Preparação da V48 — normalização em cópia isolada

A ferramenta existente `server/normalize-phones-copy.ts` passa a aceitar a linhagem cadastral V47, além da V25, sem migração automática. A prévia abre a origem em leitura; uma aplicação só escreve em um destino novo gerado por backup SQLite. O plano admite também números já indexados cuja apresentação não seja E.164, desde que sem evidência de canal, sem conflito e com relações explícitas coerentes. Considera números históricos e o telefone civil excepcional na detecção de colisões, preserva Contatos encerrados/retirados/aliases, regularizações, transferências em revisão e verificações/períodos do canal. A conversão não atribui titular nem conversa e não muda mensagens ou documentos emitidos. Teste sintético de cópia V47 exige origem intocada, preservação de IDs, relações e histórico e integridade SQLite.

Esta preparação não registra a V48 nem torna `phone_normalized` a única representação física. A próxima unidade integrada deve separar o telefone civil da identidade técnica do provedor (inclusive `civilPhone`), substituir leituras e escritas dos consumidores, eliminar campos redundantes somente após provar equivalência, atualizar verificadores de upgrade/restauração e fixtures versionadas. Preservar histórico por titularidade, documentos congelados, idempotência e controles de envio. Indicador WhatsApp não pode converter ausência de verificação ou falha de provedor em confirmação negativa. Sem execução em dados reais, Cilia, HML, merge ou deploy.


### Autoridade de leitura durante a transição

A leitura pública de um Contato comum no catálogo separado usa a chave `phone_normalized`. O texto original permanece no armazenamento de compatibilidade e não é reescrito quando se recebe a mesma numeração em outra apresentação. A escrita de um telefone efetivamente novo usa a normalização civil. O caminho de confirmação do canal preserva o texto armazenado quando já existe. Regularizações civis e contatos incompletos mantêm as regras excepcionais anteriores; esta mudança não elimina campos nem registra V48. Teste sintético cobre leitura, busca, vínculo e edição sem troca de número.


### Indicador cadastral WhatsApp

A ficha da Entidade projeta o resultado existente da verificação de canal, sem nova tabela, campo gravado ou chamada externa adicional: `WhatsApp: SIM` para disponibilidade confirmada; `WhatsApp: NÃO` para indisponibilidade confirmada; `WhatsApp: não confirmado` para pendência, conflito, número incompleto ou histórico isolado. O detalhe técnico continua visível nas situações que exigem ação. O indicador não altera autorização, seleção de contexto, prazo de validade, reativação ou envio. Os testes sintéticos cobrem confirmação positiva/negativa, expiração/indisponibilidade do provedor e apresentação em Chromium. A consolidação física V48 continua pendente.


### Candidata V48 — compactação física inicial (branch isolada)

A função `compactCanonicalContactPhones` remove a chave JSON `text` quando ela repete exatamente a chave E.164 do Contato ativo comum. A view cadastral recompõe o contrato de leitura sem persistir outra representação. Os guardas continuam recusando chaves divergentes ou não canônicas; novas gravações equivalentes são compactadas por gatilhos. A conversão exclui formatos legados divergentes, períodos encerrados, aliases, retiradas, revisões de número e regularizações civis. Os testes exercitam a alteração real em SQLite sintético, preservação de relações e reversão transacional. Não está inscrita no array automático de migrações e não altera a versão instalada. Antes de integrar, revisar todos os consumidores diretos do JSON, conversão das exceções e formatos legados, compatibilidade do verificador de cópia, migração versionada e testes completos. Nenhum dado real acessado.

#### Compatibilidade dos consumidores offline

O inventário em cópia e o contador de números na consolidação legada reconhecem a chave física quando a representação JSON não existe. A consulta de número observado e o inventário devem continuar distinguindo texto legado de número válido. Teste sintético verifica a disponibilidade já confirmada, a busca e a execução do inventário offline em uma cópia após compactação, sem reconsulta ou envio. Seletores do navegador de identidade compartilhada passam a utilizar a máscara visual comum. A candidata permanece isolada e não registrada nas migrações automáticas.

#### Prova offline de preservação da compactação

O verificador existente passa a reconhecer o ensaio V47→V47 compactado pela presença dos gatilhos candidatos. Para contatos, compara o resultado físico esperado de `json_remove(data,'$.text')` exclusivamente nas linhas elegíveis; todos os demais campos e linhas continuam sujeitos à comparação exata. As âncoras físicas e os catálogos separados também são verificados. A prova recusa compactação incompleta, regressão para estrutura anterior ou alteração de outro dado. Teste sintético usa três backups e demonstra rejeição de alteração de apelido. Ainda não autoriza V48 automática ou migração real.

#### Ampliação conservadora para máscaras legadas

A compactação inclui também texto de telefone com máscara cuja normalização V25 seja exatamente a chave E.164 existente, mas somente sem conversa, referência de Atendimento, verificação de canal ou período de conversa. Contatos com regularização civil, titularidade encerrada, aliases, retiradas e revisões continuam excluídos. A prova offline utiliza o mesmo predicado e registra a função determinística de normalização em conexões somente leitura; não modifica a origem. Teste distingue formato equivalente livre de histórico e casos protegidos. `civilPhone` não é uma duplicata quando difere da chave histórica do canal: sua mudança exige separação explícita da evidência técnica e preservação das regras de envio. A candidata permanece fora do array automático de migrações.

#### Simulação e execução em cópia independente

O comando `node server/compact-phones-copy.ts COPIA_V47_EXISTENTE` apresenta somente contagens, sem gravar na origem. Com um segundo caminho novo, cria backup SQLite, compacta em transação e exige prova offline de preservação antes de declarar sucesso. Recusa origem já compactada, destino existente e divergências; elimina o destino criado se a prova falhar. Deve ser usado apenas em cópias offline autorizadas e quiescentes; permanece um ensaio V47, sem inscrição automática de V48. Corrigidos o inventário pré-V22 (coluna ausente) e a comparação de protótipo do objeto retornado pelo SQLite, regressões observadas no CI de 0cd9016.

#### Candidata V48 — separação dos telefones regularizados

O ensaio `separateRegularizedContactPhones`, após a compactação, transfere a autoridade cadastral corrigida de `data.civilPhone` para `contacts.phone_normalized`. O número técnico anterior (inclusive ausência de chave em LID) fica em `historical_phone_normalized`; o texto original é evidência `historicalText`. O marcador `civilRegularized` diferencia o caso de uma simples ausência de evidência. Uma view de leitura recompõe o contrato histórico dos consumidores de canal e do catálogo cadastral, sem persistir outra cópia do número civil. O índice de unicidade ativo passa a incidir sobre a chave cadastral física. Guardas conservam o número técnico, a titularidade encerrada, os limites históricos e os vínculos; a nova regularização usa o mesmo modelo apenas quando a estrutura está instalada. O ensaio permanece restrito a testes sintéticos V47 e não integra o array automático nem a ferramenta offline. Antes de liberar, validar o CI, completar o verificador de cópias para esta segunda transformação, revisar consumidores restantes, cobrir regularização pós-migração e atualizar a linhagem versionada.

#### Prova física da separação histórica e ensaio completo

O verificador calcula a transformação esperada diretamente da origem: para cada regularização, `phone_normalized` recebe a chave civil, `historical_phone_normalized` recebe a chave anterior (inclusive NULL) e o JSON conserva os demais campos, retirando `civilPhone` e `text` e incluindo `civilRegularized` e `historicalText`. A prova compara as colunas físicas, inclusive a nova, sem confiar na projeção de compatibilidade. A opção explícita `--separate-history` do comando offline une as duas etapas na mesma transação em destino novo e exige ambas as provas antes de reportar sucesso. Sem a opção, permanece o comportamento anterior. Teste de ponta a ponta cobre simulação, cópia independente, contagens, preservação da origem e rejeição de alteração posterior da chave civil. A versão continua V47 no ensaio; não é migração automática nem autorização de execução sobre dados reais.

#### Regressões de autorização após a separação

A autorização canônica de envio passa a exigir a correspondência cadastral única e ativa, recusando expressamente regularizações civis e períodos encerrados mesmo quando um bloqueio de contexto esperado está ausente. O número técnico preservado não autoriza novo envio. Novos testes exercitam a ausência sintética do bloqueio e duas regularizações sucessivas de um contato LID sem número, após instalar a candidata, preservando titular, handle, ausência da chave técnica, texto histórico e limite de histórico. Ainda não há registro automático V48.

#### Registro versionado do ensaio completo

A função `applyContactPhoneV48` concentra as duas transformações, as contagens de conferência e as verificações de integridade numa unidade reutilizável pelo futuro registro automático. O modo offline `--separate-history` passa a gravar a versão 48 **somente no destino novo**, na mesma transação, e exige que o verificador reconheça a versão e a estrutura completas. A origem permanece V47; o ensaio parcial continua V47. O verificador aceita V47→V48 e V48→V48, mas rejeita um recibo V48 sem os dois conjuntos de estruturas esperadas. O teste de ponta a ponta passa a conferir também os números de versão de origem e destino. A lista automática em `migrations.ts` permanece inalterada; o aplicativo anterior recusa abrir o destino V48. Não utilizar o destino em serviço ou ambiente real. Antes da inscrição automática, a suíte deve confirmar a separação, os guardas de canal, a compatibilidade das rotinas de migração e os fixtures de versões anteriores.

#### Registro oficial V48 em alvo explícito de desenvolvimento

A entrada V48 passa a integrar a lista oficial de migrações. `migrate(db,48)` aplica a transformação e o recibo na transação padrão do migrador; `migrate(db)` continua deliberadamente com alvo V47. Nenhuma configuração de execução do aplicativo foi alterada. Uma base V48 sem os guardas, a view ou a coluna histórica esperados é recusada; uma base mais nova que o alvo também é recusada. Testes adicionais cobrem atualização V47→V48 com prova de cópia, repetição e reabertura, rollback integral em chave civil inválida, criação de banco vazio na V48 e rejeição de linhagem divergente. Antes de mudar o alvo padrão, executar a suíte e adaptar os testes e utilitários que pressupõem V47; não se trata de autorização de deploy.

#### Inventário somente leitura da V48

O inventário offline aceita a V48 com histórico de versões contínuo e verifica a mesma linhagem mínima de objetos usada pelo migrador. O teste confere leitura da cópia sem alterações, contagens das chaves e rejeição de recibo V48 sem as estruturas correspondentes. Os utilitários que escrevem dados (normalização histórica, consolidação legada, agrupamento e recuperação) mantêm seus limites anteriores até testes próprios; não devem ser usados sobre V48. A abertura padrão segue V47.

#### Matriz de regressão dos fluxos de Entidades e Contatos

Os cenários de integração existentes de `entity-contacts.test.ts` passam a ser exercitados em V47 e V48 usando a mesma fixture e os mesmos provedores sintéticos. A fixture opta explicitamente por `migrate(db,48)`; o padrão do aplicativo não muda. Dos 38 cenários existentes, 36 são duplicados na V48 (incluindo cadastro manual/canal, consulta, identificação PN/LID, verificação de disponibilidade, envio, revogação, transferência, histórico, contexto comercial e HTTP). A regressão que rebaixa intencionalmente a estrutura para antes da V25 e o teste puro do indicador permanecem únicos. Apenas asserções sobre a representação física redundante são condicionadas à versão: a V48 não persiste `data.text` para contatos compactados. Os contratos públicos continuam idênticos. A matriz ainda necessita de resultado de CI; não constitui ativação em serviço.

#### Candidata de inicialização do aplicativo na V48

A entrada `server/index.ts` passa a abrir o banco com `openDatabase(databasePath,48)`. A abertura usa o mesmo migrador transacional já validado em alvo explícito. O parâmetro da função genérica preserva o alvo V47 para fixtures e ferramentas legadas que não foram adaptadas; o migrador continua recusando downgrade de banco. Teste de arquivo em disco cobre abertura de V47, migração, reabertura V48, invariância de dados e recibos e recusa da abertura V47 depois da atualização. O código permanece na branch de desenvolvimento; não autoriza executar em HML ou produção. Antes de incorporar, conferir matriz operacional da V48 e executar novo CI, incluindo as imagens Docker de teste. A reversão operacional continua por restauração de backup compatível, não por downgrade do arquivo migrado.

#### Contratos de navegador da candidata V48

O workflow `Customer experience Chromium` passa a abranger PRs cujo destino seja a branch de integração do cadastro universal, além da main. Os cenários existentes de Entidades/Contatos e identidade compartilhada são repetidos com `--v48`, usando exclusivamente o banco em memória e o provedor sintético das fixtures, nas larguras 320, 390 e 1440 px. Evidências da V48 são gravadas em caminhos separados das da V47. Não há publicação, envio real, acesso a HML ou produção. A alteração de CI acompanha a candidata de inicialização e deve ser validada antes da entrega.
