# Atendimento e Experiência · revisão da issue 487

Base f16372d. A chave única production_experiences.atendimento_id garante zero ou uma Experiência por Atendimento. Não houve alteração de cardinalidade. A PR #483 separou entrada e venda. A #486 já integrou preço fechado em current_commercial. O funil consulta essa visão e a última transição das propostas. Entrada, saída e avaliação isoladas não confirmam venda. O complemento pendente prevalece na fila e conserva o ID da oportunidade e o vínculo com a operação. A proposta inicial e cada complemento mantêm o histórico próprio.

## Compatibilidade e revisão

Os IDs novo-lead e rejeitados continuam válidos por compatibilidade com #485. O CHECK histórico de stage não permite Último contato. A extensão idempotente da migração recria apenas a coluna virtual e o gatilho de auditoria. sales_extension identifica Último contato ou a continuidade de uma conversa não comercial. O leitor comercial deve usar funnel_stage. A associação do chat continua usando closed_at e a etapa física. O campo purpose legado ainda é lido por cadastro, identificação, orçamento e integrações. Não há conversão em massa de motivos, prazos ou resultados.

O formulário utiliza a revisão confirmada e envia a decisão separadamente do autosave. Cada motivo ocupa uma linha de rejectionReason. Outros exige uma categoria e Motivo não informado é exclusivo. Qualquer usuário autenticado pode confirmar o encerramento a partir de qualquer etapa ativa. Último contato é uma etapa normal da cadência. A decisão comercial não altera a operação e não implica recusa explícita. A reabertura preserva os eventos e motivos anteriores.

O indicador conta uma oportunidade por encerramento comercial, independentemente do ator e da quantidade de motivos. A coluna opcional reason_version registra o formato validado no evento, sem armazenar o resultado. Textos históricos isolados não bastam para classificar perdas. As recusas explícitas legadas e as decisões anteriores documentadas em dois eventos consecutivos com os mesmos motivos continuam disponíveis.

O MCP conserva as permissões de cada credencial e a restrição de delegação para não comercial. Em atendimento.editar, somente uma instrução explícita de encerramento autoriza enviar stage igual a rejeitados e rejectionReason com motivos válidos. Anotações, passagem do tempo e mudanças de etapa não confirmam perda. A revisão do registro e a chave de idempotência continuam obrigatórias. A auditoria registra ERP na interface e o ator da credencial no MCP.

## Retornos e mensagens

Retornos futuros têm filtro próprio. Resposta posterior ao agendamento libera a fila. A régua é manual. No histórico comercial, vincular somente mensagens com recibo real. A chave única por Atendimento e etapa impede contar novamente a mesma etapa após movimentação manual. Prazos configuráveis em erp_sales_stages, inicialmente 2, 3, 5 e 2 dias. O último prazo serve para avaliar o próximo passo. Não existe disparador automático nesta entrega. Definir textos, horários, autorização, evidência de nova adesão e política de reinício após reabertura antes de automatizar. Nenhuma mensagem anterior é classificada automaticamente.

## Pontos de revisão

- Decidir a natureza de Outros isolado. Até lá, a interface não permite confirmar a opção sozinha.
- Alinhar a PR aberta #438 sobre ordenação, contato principal e apresentação do funil. Revisar #482 para complementos Cilia e valores revisados. Não recalcular snapshots. Para preço fechado, preservar a fonte da #486 e validar trocas de modo e cancelamentos na homologação.
- Conferir na HML com dados sintéticos o encerramento direto, os atalhos de operação e financeiro, a continuidade no WhatsApp e os retornos agendados. A HML não foi alterada. Não executar migração real ou publicação como parte desta revisão.

## Reversibilidade na PR #488

A [decisão da direção](https://github.com/Funix-CentroReparacaoAutomotiva/funixapp/pull/488#issuecomment-7827411000) permite trocar a modalidade na mesma Experiência. Consulte [Valor fechado](entregas/VALOR_FECHADO.md) para os contratos HTTP e MCP, a migração dos gatilhos e as regras de cobrança e regularização.
