# Experiência, agendamento e entrada física

O Atendimento registra a demanda. A Experiência registra o compromisso operacional e pode ser aberta com uma data agendada ou para receber um veículo sem agendamento. A presença no Pátio começa com **Confirmar entrada**, registrando o responsável, o horário do registro e a observação informada. Na regularização, a data original permanece desconhecida se o operador não puder confirmá-la.

**Finalidade da entrada** é um único dado. Escolha **Avaliação** quando o serviço ainda precisa ser definido ou **Reparação** quando o serviço pretendido já está definido. A finalidade é obrigatória na criação, com qualquer estado de orçamento. No recebimento de uma Experiência legada sem finalidade, informe-a antes de confirmar a presença. O registro digital de vistoria mantém início, conclusão, responsável, observações e histórico. A data da entrada não equivale a uma vistoria realizada. O aceite comercial permanece na versão do orçamento. A vistoria pode ser concluída enquanto o aceite ou a autorização técnica ainda estão pendentes.

A elaboração, importação e emissão oficiais continuam pelo mesmo Atendimento. Os orçamentos aparecem na Experiência existente. O primeiro orçamento emitido depois da entrada segue o fluxo comercial inicial. O orçamento exige aceite comercial específico e a OS exige autorização técnica e presença física. A movimentação para fases de reparação exige OS vigente e continua sujeita aos impedimentos aplicáveis. A abertura e o recebimento não geram orçamento, OS, aceite ou lançamento financeiro.

## Persistência e compatibilidade

A inicialização cria a tabela aditiva `erp_entry_purpose` na transação de migração já existente. Ela aceita uma finalidade por Experiência, com chave estrangeira e valores validados. Os bancos mantêm sua trilha de versões, inclusive V54. O campo `scheduledEntry` mantém o tipo textual na leitura e devolve uma string vazia quando não há agendamento. Os registros antigos continuam legíveis com finalidade nula até que ela seja explicitamente informada, quando aplicável. O histórico de vistorias e os documentos já emitidos são preservados.

O registro digital atual é parcial. A revisão e a publicação do formulário documental [FUNIX_Vistoria_Entrada_V1.pdf](https://drive.google.com/file/d/16EKNBVg-9I3_sHChiGm9zuUjJ_PwUP4X/view), com o novo campo e os demais campos preservados, ficam como pendência documental.

## Homologação com dados sintéticos

1. Em Vendas, abra um Atendimento com cliente e veículo identificados. Em **Experiência do Atendimento**, crie uma Experiência com finalidade **Avaliação**, sem orçamento nem data agendada. Confirme que ela aguarda entrada.
2. Em **Recepção e entrega**, registre a entrada e confira a presença no Pátio. Use uma observação para registrar que se trata de regularização, quando aplicável. Verifique que nenhuma vistoria foi iniciada automaticamente. Inicie e conclua a vistoria e confirme que as fases de reparação permanecem bloqueadas.
3. Crie outra Experiência com finalidade **Reparação** e data agendada. Confira que o agendamento permanece separado da presença. Confirme a entrada. Na aba de orçamentos, confira as versões efetivamente emitidas e seus estados. Emita ou importe um orçamento pelo fluxo oficial do mesmo Atendimento. Registre o aceite da versão e depois a autorização técnica. Confira que a OS está na mesma Experiência e que a produção segue as regras de liberação.
4. Repita o fluxo comercial com um orçamento já consentido. Verifique agendamento, recebimento, OS e liberação. Reenvie uma confirmação com a mesma chave e confira o recibo e a movimentação única. Experimente uma revisão desatualizada e uma credencial sem a competência.
5. No MCP, consulte a placa com `oficina.conciliar_patio`, crie ou reutilize o Atendimento, crie a Experiência e registre a presença em uma ação própria, conforme as competências concedidas. Confira `entryPurpose`, `budgets` e `repairBlockers`. Quando houver orçamento, use os fluxos oficiais de emissão/importação e aceite da versão. [Contrato do Pátio](../integracoes/operador-ia-lotes-patio.md)
