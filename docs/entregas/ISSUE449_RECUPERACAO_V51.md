# Issue #449 — primeira entrega da consolidação cadastral

Base V51 4f1608993bf471e6844f71ddeb2298dfe38087da. Desenvolvimento isolado, sem alteração de runtime, produção ou HML.

A V49 produtiva exigiu evidência cadastral adicional; o recuperador histórico consulta colunas removidas. O novo planejador usa apenas o schema V51, identifica PN/LID, titular, inbound, conflitos, histórico de titularidade e vínculos. Nunca cria pessoa, contato, Atendimento, alias ou associação.

## Ensaio
- `node server/rehearse-v51-contact-phones.ts SNAPSHOT_V51`: leitura, relatório agregado.
- `node server/rehearse-v51-contact-phones.ts SNAPSHOT_V51 --plan NOVO_ARQUIVO_PRIVADO`: grava IDs e motivos (sem números ou JIDs) em arquivo novo com permissão 0600 para revisão local. Não publicar o plano.
- `node server/rehearse-v51-contact-phones.ts SNAPSHOT_V51 NOVA_COPIA APROVACAO_JSON`: cópia nova, lista privada explícita de IDs de Contatos revisados e ensaio transacional. Não utilizar a origem produtiva como destino. Não versionar snapshots, listas ou telefones.
- `candidate` não equivale a autorização. Cruzar backups privados, plano de 27 adiados, recibos e titularidade antes de aprovar qualquer ID. `send_review` identifica o PN discável e exige a mesma aprovação explícita; a revisão subsequente habilita apenas a recuperação cadastral, nunca o envio. O marcador de política `channelVerificationRequired` é persistido no Contato, não contém telefone e reaproveita `contact_channel_checks` como única comprovação de disponibilidade. É preservado em edições e exige verificação atual da revisão também no caminho legado de envio. Nenhuma verificação antiga é reutilizada. Holds e vínculos revogados são deliberadamente excluídos. A classificação é por Contato sem telefone, não pelos 228 Atendimentos sem telefone principal.
- Repetir o planejamento após cada ensaio. Nenhuma migração de schema, fallback visual ou envio real. CI inicial: 8 workflows verdes, 2 falharam no mesmo teste sintético por guarda de associação ativa. A correção introduz exceção transacional limitada ao ID, PN e revisão aprovados, sem alterar titular, canal ou tipo; restaura a definição original antes do commit e verifica que a associação continua canônica. O teste de rollback força falha após a escrita e exige restauração da guarda e dos dados. Nova execução CI necessária.

## Próximas entregas (não implementadas)
1. Inventário físico integral e análise de consumidores; ensaio em cópia recente, comparação HML/V37/V48, regressões dos casos 331/334/345.
2. Validar a separação entre recuperação cadastral e autorização de envio implementada nesta PR; testar aliases tardios/replay no fluxo de recepção sem criar Atendimento duplicado (ainda não alterado).
3. Consolidar FK de titularidade, retirar âncoras de customer_records, unificar identidade técnica e vínculos V20 por IDs; preservar histórico por titular.
4. Arquivar resíduos Coda após prova de ausência de consumidores e restauração.

Não executar em produção, merge ou deploy sem aprovação específica. Esta PR é uma primeira unidade de desenvolvimento, não uma correção já homologada.
