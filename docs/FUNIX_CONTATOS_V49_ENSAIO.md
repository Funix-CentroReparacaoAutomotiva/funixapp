# Consolidação de Contatos V49

A V49 mantém o telefone cadastral em `contacts.phone_normalized`. O Atendimento consulta seus Contatos tipados. O recibo histórico de confirmação preserva o Contato, o Atendimento e a identidade técnica do PN observado por FK. Um recibo não autoriza envio. LID, JID e aliases continuam restritos ao protocolo e às evidências. Documentos emitidos, mensagens e tentativas idempotentes de emissão preservam seu conteúdo.

## Comparação nominal do inventário

A execução n8n 75258 informou 119 nomes da cópia isolada V48. O migrador isolado retornou 95 e a inicialização experimental retornou 121. A comparação usa os nomes devolvidos por cada procedimento. `sqlite_sequence` é uma tabela interna presente nas duas listas locais e ausente da lista enviada pelo n8n.

| Diferença | Objetos |
| --- | --- |
| HML menos migrador | `ai_batch_actions`, `ai_batch_human_approvals`, `ai_batches`, `ai_tool_mutations`, `chat_conversation_coverage`, `chat_message_mutations`, `chat_message_state`, `coda_sync_active_conversations`, `coda_sync_atendimentos`, `coda_sync_context_conflicts`, `coda_sync_context_revisions`, `coda_sync_conversation_links`, `coda_sync_receipts`, `gmail_intake_decisions`, `gmail_intake_delivery_queue`, `gmail_intake_delivery_queue_attempts`, `gmail_intake_delivery_queue_claim_requests`, `gmail_intake_notices`, `tv_devices`, `update_package_clarifications`, `update_package_decisions`, `update_package_ingest_events`, `update_package_revisions`, `update_packages`, `work_order_pdf_cache` |
| Migrador menos HML | `sqlite_sequence` |
| HML menos experimento | `ai_batch_actions`, `ai_batch_human_approvals`, `ai_batches`, `ai_tool_mutations`, `tv_devices`, `work_order_pdf_cache` |
| Experimento menos HML | `dev_coda_sync_outbox`, `dev_whatsapp_confirmed_decisions`, `dev_whatsapp_source_ledger`, `gmail_analysis_commands`, `gmail_analysis_jobs`, `gmail_analysis_pilot_scope`, `gmail_analysis_proposals`, `sqlite_sequence` |

A presença de tabelas de integração no backup comprova a inicialização histórica do armazenamento. O ensaio abaixo abre somente SQLite.

## Ensaio em segunda cópia isolada

Execute na árvore do commit de desenvolvimento com Node 24. Informe o banco V48 isolado, um segundo caminho **inexistente** e o SHA-256 do manifesto.

```sh
node server/rehearse-contact-phone-v49.ts "$ORIGEM_V48" "$NOVA_COPIA" "$SHA256_ORIGEM"
node server/inventory-cadastro-schema.ts "$ORIGEM_V48" "$NOVA_COPIA"
```

O primeiro comando abre a origem em modo somente leitura, usa a API de backup do SQLite e aplica a V49 apenas no segundo arquivo. Valida integridade e chaves estrangeiras e confere o hash da origem de novo. A saída identifica a quantidade de placeholders descartados e o critério. Se a reconciliação falhar, a transação reverte e a cópia de trabalho fica em V48. O segundo comando compara a estrutura e emite indicadores agregados do Atendimento 332 sem incluir números, JIDs ou mensagens.

Valores válidos vinculados a um Contato são comparados exatamente. Para preencher um Contato existente a partir de Chat, o ensaio exige PN inequívoco, entrada registrada, titular correspondente, vínculo ativo e ausência de conflitos. Telefones de referência sem Contato tipado exigem titular explícito e ausência de concorrência. Valores inválidos com dígitos, atribuição concorrente ou recibos sem evidência técnica exata exigem resolução específica antes de repetir o primeiro comando com outro arquivo de destino.
