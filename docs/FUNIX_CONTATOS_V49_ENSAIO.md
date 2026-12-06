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

## Repetição após o diagnóstico real

O novo inventário agrupa Contatos vazios pelo identificador interno antes de somar as fichas. A saída separa a quantidade recuperável via PN e identifica Atendimentos que exigem decisão. A ausência de telefone no Atendimento não impede a recuperação quando o próprio Contato está ligado à conversa inequívoca e o restante das evidências passa pelas mesmas guardas da migração.

A criação de cadastro provisório é revalidada dentro da transação. Nomes iguais entre fichas ou cadastros não conflitam por si só. Um nome confirmado ausente fica vazio. Telefone compartilhado, atribuição concorrente e vínculo comercial não esclarecido continuam impedindo a criação.

No diretório do ensaio anterior, atualize somente o checkout de código para a revisão autorizada. Preserve o arquivo da tentativa anterior. O seguinte roteiro cria um terceiro arquivo de trabalho com nome novo. A montagem da origem é somente leitura.

```bash
(
  set -euo pipefail
  umask 077
  DIR=/var/lib/funix-v49-ensaio-UuKfQ8
  ORIGEM=/var/lib/funix-hml-v48-audit-472lae0w/hml-v48.sqlite
  SHA256=be50f673915e21e3b4f8a321e9d2868314bd5497d107a46a375a1cec08f97884
  SAIDA=$(mktemp -d "$DIR/reensaio-XXXXXX")
  IMG=$(docker inspect -f '{{.Image}}' funix-hml-api-1)
  printf 'Resultados em %s\n' "$SAIDA"

  node_isolado() {
    docker run --rm --pull never --network none --read-only \
      --cap-drop ALL --security-opt no-new-privileges --user 0:0 \
      -v "$DIR/codigo:/codigo:ro" -v "$ORIGEM:/origem.sqlite:ro" \
      -v "$SAIDA:/ensaio:rw" -w /codigo --entrypoint node "$IMG" "$@"
  }

  node_isolado server/inventory-v49-reconciliation.ts /origem.sqlite \
    | tee "$SAIDA/diagnostico.json"
  node_isolado server/rehearse-contact-phone-v49.ts \
    /origem.sqlite /ensaio/hml-v49.sqlite "$SHA256" 2>&1 \
    | tee "$SAIDA/migracao.log"
  node_isolado server/inventory-cadastro-schema.ts /origem.sqlite /ensaio/hml-v49.sqlite \
    > "$SAIDA/inventario-fisico.json"
)
```

Se a migração bloquear, o log identifica apenas os Atendimentos pendentes e as decisões necessárias, sem incluir telefone, nome ou JID. Quando o commit da migração conclui com sucesso, o resumo apresenta quantos Contatos foram recuperados via PN e quantos recibos históricos migraram para a referência técnica. O inventário físico final confirma também o caso 332.

O descarte dos sete escalares autorizados só é habilitado pelo ensaio com a imagem V48 de SHA-256 auditado. O executor coleta os valores da origem em modo somente leitura, reconfere o hash após o backup e verifica a igualdade literal de cada escalar antes de descartá-lo na transação do destino. A saída informa apenas a quantidade consolidada.

A recuperação dos Contatos tipados sem proprietário mantém seus IDs e as associações de conversa. A recuperação de um cadastro com bloqueio mantém o bloqueio. Quando um vínculo comercial exato passa a ganhar Contato, o ensaio também impede que esse cadastro autorize envio automaticamente. O vínculo de pagador é preservado como papel separado.

Uma diferença no nono dígito, desacompanhada de evidência de titularidade, permanece no diagnóstico individual. A equivalência nacional/internacional exige um telefone brasileiro já comprovado no vínculo e comparação de todos os dígitos nacionais.

### Decisões finais sobre a cópia auditada

O executor lê da origem as 17 decisões autorizadas, exclusivamente quando o SHA-256 coincide com o da V48 auditada. Confere novamente campos e referências na transação do destino. Em 12 fichas, o telefone legado vai para um Contato provisório sem redefinir a identidade técnica da conversa. Em cinco fichas, saem apenas as atribuições legadas equivalentes. A autorização anterior para os sete escalares permanece restrita à mesma cópia. O relatório divulga somente contagens de descarte.
