# Issue #429 · Cadastro universal e titularidade do WhatsApp

A primeira etapa parte da `main` em `3fd3e801502ccc6abc3a2b2ef62566ae91a7d761`, com SQLite V37. A V38 adiciona o registro civil e os papéis cadastrais, com a mesma chave usada pela ficha, e disponibiliza pesquisa comercial por fragmento. A migração de identidade técnica, conversas, mensagens e consumidores depende das etapas abaixo.

## DER físico vigente na PR · V44

As linhas identificadas como derivadas são junções lógicas. As demais representam vínculos por chave ou extensão da chave existente.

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
    CUSTOMER_RECORDS ||..o| ENTITY_REGISTRY : "mesmo ID por trigger"
    CUSTOMER_RECORDS ||..o| VEHICLES : "mesmo ID por trigger"
    ENTITY_REGISTRY ||--o{ ENTITY_ROLES : "entity_id"
    ROLES ||--o{ ENTITY_ROLES : "role referencia code"
    CUSTOMER_RECORDS o|--o{ ATENDIMENTO_REFERENCES : "record_id"
    ATENDIMENTOS ||--o{ ATENDIMENTO_REFERENCES : "atendimento_id"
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
| Participação comercial | `atendimento_references(atendimento_id, kind, position)` mantém referências explícitas a pessoa, pagador, contato e veículo. `atendimentos` mantém campos de compatibilidade para os fluxos comerciais e busca. A escolha de destinatário continua no contexto do Atendimento. |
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

### Matriz de aceitação desta revisão

| Critério | Estado e evidência |
|---|---|
| Cadastros independentes, papéis, múltiplos Contatos, documentos opcionais e LID | Fluxos de cadastro e V37→V44 preservados. Entidades, Veículos, papéis e Contatos têm tabelas físicas próprias. |
| Relacionamentos físicos de Atendimento | Escrita em `atendimento_reference_links`, com migração de referências válidas e conservação explícita das incompatíveis. |
| Vínculos N:N por período | Atribuições com evidência fixadas ao período. Testes cobrem leitura canônica HTTP, rejeição em outro Atendimento e desvínculo sem apagar o vínculo histórico. |
| Histórico, transferência e triagem | Leituras com cobertura equivalente usam a atribuição canônica. Testes preservam os recortes V37, A→B→A, replays, mutações e recebimentos em triagem. |
| Mídia e notificações | Recuperação no período reativado depende da prova dos bytes e da versão da mensagem. A leitura e os indicadores técnicos preservam o escopo V37 quando não há equivalência. |
| Substituição integral dos identificadores técnicos | Pendente para certos consumidores de envio, contexto, notificações e históricos com cobertura incompleta. Manter os adaptadores enquanto não se comprovar equivalência. |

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

A V39 cobre cadastro explícito, papéis extensíveis e pesquisa pelos últimos quatro dígitos em contatos ativos e conversas autorizadas. A lista inclui contatos com verificação vigente mesmo sem Atendimento vinculado. A consulta exige correspondência exata na validação de identidade e aplica o controle de leitura técnica. O fragmento é usado somente para filtrar resultados. As V40 e V41 separam fisicamente Entidades, Veículos e Contatos. A reativação isolada e a atribuição por evidência exata estão implementadas. Permanecem as FKs polimórficas legadas de Atendimento e os caminhos de leitura V37. A migração integral ainda depende de manter a equivalência para consumidores e históricos legados sem atribuição suficiente.
