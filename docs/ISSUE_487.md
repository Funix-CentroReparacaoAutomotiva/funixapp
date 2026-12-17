# Atendimento e Experiência · revisão da issue 487

Base f16372d. A chave única production_experiences.atendimento_id garante zero ou uma Experiência por Atendimento. Não houve alteração de cardinalidade. A PR #483 separou entrada e venda. A #486 já integrou preço fechado em current_commercial. O funil consulta essa visão e a última transição das propostas. Entrada, saída e avaliação isoladas não confirmam venda. O complemento pendente prevalece na fila e conserva o ID da oportunidade e o vínculo com a operação. A proposta inicial e cada complemento mantêm o histórico próprio.

## Compatibilidade e revisão

Os IDs novo-lead e rejeitados continuam válidos por compatibilidade com #485. O CHECK histórico de stage não permite Último contato. A extensão idempotente da migração recria apenas a coluna virtual e o gatilho de auditoria. sales_extension identifica Último contato ou a continuidade de uma conversa não comercial. O leitor comercial deve usar funnel_stage. A associação do chat continua usando closed_at e a etapa física. O campo purpose legado ainda é lido por cadastro, identificação, orçamento e integrações. Não há conversão em massa de motivos, prazos ou resultados.

O formulário utiliza a revisão confirmada e envia a decisão separadamente do autosave. Cada motivo ocupa uma linha de rejectionReason. Outros exige uma categoria e Motivo não informado é exclusivo. O vendedor encaminha motivos comerciais para Último contato. Na sessão de supervisão, a confirmação exige os mesmos motivos e revisão atual. A outra opção retorna à negociação. Não se infere recusa explícita a partir de uma perda. O indicador inclui recusas legadas explícitas e decisões auditadas da supervisão. Reabrir preserva eventos anteriores.

A sessão do ERP original tem senha compartilhada. A proposta usa FUNIX_SALES_SUPERVISOR_PASSWORD opcional, distinta da senha do operador, de 12 a 256 caracteres, com a mesma proteção do login. Nenhuma credencial foi instalada. Sem configuração a confirmação fica bloqueada. A auditoria humana identifica o papel, sem atribuir nome de pessoa. O MCP mantém o ator da credencial e a restrição de delegação para não comercial. Não aceita confirmação de perda. Validar identificação individual antes da ativação.

## Retornos e mensagens

Retornos futuros têm filtro próprio. Resposta posterior ao agendamento libera a fila. A régua é manual. No histórico comercial, vincular somente mensagens com recibo real. A chave única por Atendimento e etapa impede contar novamente a mesma etapa após movimentação manual. Prazos configuráveis em erp_sales_stages, inicialmente 2, 3, 5 e 2 dias. Não existe disparador automático nesta entrega. Definir textos, horários, autorização, evidência de nova adesão e política de reinício após reabertura antes de automatizar. Nenhuma mensagem anterior é classificada automaticamente.

## Pontos de revisão

- Decidir a natureza de Outros isolado. Até lá, a interface não permite confirmar a opção sozinha.
- Alinhar a PR aberta #438 sobre ordenação, contato principal e apresentação do funil. Revisar #482 para complementos Cilia e valores revisados. Não recalcular snapshots. Para preço fechado, preservar a fonte da #486 e validar trocas de modo e cancelamentos na homologação.
- Conferir na HML com dados sintéticos os perfis, os atalhos de operação e financeiro, a continuidade no WhatsApp e os retornos agendados. A HML não foi alterada. Não executar migração real ou publicação como parte desta revisão.
