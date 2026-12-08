# Retirada do Coda no corte V51

A Issue #447 substitui a Issue #445 e a PR #446. Use exclusivamente a revisão aprovada da PR #448 e suas imagens oficiais por digest. O publicador convencional aplica imagens sobre o volume configurado e é inadequado para a passagem de V37 a V51.

## Preparação e evidências

1. Faça o inventário somente leitura dos serviços, mounts e configurações HML e produção. Identifique nomes de variáveis e referências a credenciais, sem registrar valores. Confira na Evolution todos os destinos de webhook e o relay n8n. Confirme que a recepção autônoma `TylR9G9YHwWYG6NT` grava antes do ACK e que seu consumidor opera com o endpoint assinado do FunixApp.
2. Identifique quem chama o classificador legado `21wpOido7t5OHb7i` e quais execuções desse fluxo ainda estão em trânsito. Cruze os IDs de evento, em ambiente privado, com os recibos da recepção nativa e com o histórico local. Retenha os originais e investigue lacunas antes de retirar o webhook. Havendo mensagens ainda ausentes, só reprocesse envelopes originais recuperáveis pelo relay assinado, com a chave de idempotência original. Pare o corte se houver eventos não contabilizados.
3. Mantenha entrada durável de WhatsApp e pause apenas o consumidor. Suspenda operadores, envio e outros escritores pelo procedimento autorizado. Faça o backup final consistente do V37, proteja contra escrita e revalide o plano de reconciliação por evidências e hash. Execute `server/rehearse-production-v51.ts SNAPSHOT_V37 PLANO_JSON NOVO_DIRETÓRIO` sem rede externa. Exija integridade, zero violações de chaves estrangeiras, preservação das tabelas históricas e o smoke HTTP autônomo. Guarde o V37 intacto, o arquivo histórico V48 restrito e os dados de rollback.
4. Retire do novo runtime as variáveis exclusivas do Coda, inclusive aliases de credenciais, flags `FUNIX_CODA_*`, token `CODA_API_TOKEN` e as antigas variáveis do piloto Gmail que consultava o Coda. Preserve as configurações nativas de Gmail Intake, Evolution, jsreport, WhatsApp e IA. Valide que backups da configuração anterior continuam privados e disponíveis para a reversão autorizada.
5. Troque coordenadamente a API, a Web e o volume já migrado, mantendo as escritas suspensas. Confirme digests, versão 51, saúde e sessão, consulta de ficha, histórico autorizado, emissão existente e rotas retiradas com 404. Valide a entrega da fila nativa sem enviar mensagens externas de teste. Reative os escritores somente após o aceite. Confira pendências da fila, recibos e duplicidades por contagens e IDs protegidos.

## Desativação definitiva

- Desative o classificador legado, retire o registro de webhook e os roteamentos da Evolution ou intermediários destinados exclusivamente a ele, após comprovar a cobertura da recepção autônoma. Arquive a trilha de auditoria e preserve as execuções necessárias à conciliação. Revise a cobertura de outros sistemas antes de revogar credenciais ou retirar webhooks compartilhados.
- Arquive os fluxos DEV exclusivos da Issue #445, captura `TQDmknBpG1e50zWz`, recuperação `Der9q7USu6JyfDNi`, consumidor `jKEyZWWSzejyBjnh`, prova isolada `js9lAkAVaITSBegV` e tabela `FUNIX_DEV_CODA_PIPELINE_445`, bem como o importador HML `ZRw1LHhZsee1Qvq1`. Inventarie outros workflows e consumidores produtivos antes de retirar credenciais de uso compartilhado.
- As chaves de origem do catálogo e os registros históricos SQLite mantêm seus identificadores. Migrações antigas podem ler evidências locais para preservar vínculos. O runtime não abre integração com o Coda. Mantenha o arquivo histórico protegido, fora dos fluxos ativos.

## Reversão

Antes da retomada das escritas, restaure juntos os digests anteriores, a configuração e o volume V37 preservado. Mantenha a recepção durável durante a reversão. Após qualquer escrita na V51, reconcilie explicitamente a atividade nova antes de restaurar o V37. Retomar o consumo contra um banco desatualizado pode perder alterações e reenviar eventos.
