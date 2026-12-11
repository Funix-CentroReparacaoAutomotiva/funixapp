# #422 — Competência permanente e execução direta

Reorientação solicitada pela direção em 04/12/2026: autorização da competência, não uma confirmação a cada execução. Esta revisão é candidata de desenvolvimento; não constitui liberação produtiva. A HML instalada ainda tem 23 escritas delegadas. A proposta leva a 33 das 37 escritas do inventário HML, sob concessões exatas e revogáveis. As atuais 23 são preservadas.

| Operação hoje supervisionada | Destino candidato | Controle |
| --- | --- | --- |
| patio.atendimento.criar | D | Placa confirmada, sem duplicidade, sem registrar presença; não substituir identidade compartilhada. |
| cadastro.salvar | D limitado | Criação individual com identidade inequívoca, sem edição de cadastro existente nem contatos em massa; correções compartilhadas requerem contrato específico. |
| cadastro.atendimento.completar | D | Vincular registros existentes sem remover/substituir; bloquear Experiência/OS. |
| peca.substituir | D limitado | Rascunho e revisões de todos os cenários; bloquear peça ativa em múltiplas alternativas. |
| componente.editar | D | Rascunho; bloquear alteração de componente ativo em outro cenário. |
| recomendacoes.aplicar | D | Diagnóstico conhecido e regras explicitamente selecionadas, sem inspeção inferida. |
| cenario.consolidar_orcamentos | D | Somente versões inequívocas e compatíveis, sem alterar documentos. |
| experiencia.criar | D | Finalidade obrigatória e orçamento opcional. As versões informadas exigem consentimento registrado. O agendamento registra o compromisso; a presença é confirmada em ação própria. |
| financeiro.recebimento.pendencia | D | Tarefa interna, deduplicação; não movimentar saldo. |
| orcamento.emitir | D | Instrução do gestor ou política econômica aprovada, prévia oficial, revisão e total final exato; novo PDF imutável e recibo atômico; não envia, não aceita e não cria OS. |
| orcamento.registrar_consentimento | S | Evidência externa de aceite da versão e valor, autoridade real do cliente; não inferir. |
| experiencia.registrar_entrada | S | Fato físico confirmado; desenvolver caminho de evidência verificável sem confirmação redundante. |
| os.autorizar_tecnicamente | S | Autoridade técnica e inspeção; não confundir pedido gerencial com aprovação técnica. |
| financeiro.recebimento.registrar | S | Fato financeiro ocorrido, evidência e conciliação; avaliar delegação apenas com fonte verificável. |

D = elegível a concessão direta explícita, revogável, limitada por campos e efeitos. S = preservar canal existente até existir fonte de evidência/autoridade suficiente. Não ampliar lote supervisor nem permissões de credenciais existentes por mero deploy. No PROD, preservar gates cadastral/comercial/recebimentos para novas concessões. Não inventar limite de desconto, valor ou prazo: a emissão segue o valor instruído ou regras econômicas já aprovadas; a credencial é de serviço, não prova identidade individual do gestor. Não atribuir ao agente discricionariedade econômica ilimitada. Antes de liberar emissão em PROD, registrar a política aplicável e testar o contrato, sem exigir clique por documento quando estiver dentro dela.

Leituras, documentos autenticados e as 23 rotinas anteriores seguem contratos e proteções existentes. Pagamento/estorno, exclusão, liberação técnica/entrega, envio externo, estrutura, catálogo mestre, credenciais e alçadas não são acrescentados. E-mail a parceiros permanece rascunho. Conflitos são tratados automaticamente quando inequívocos; perguntas ao gestor são para decisões materiais ou fatos faltantes, não revisão de JSON.

## Aceitação

Testar em banco sintético: criação, busca, composição, total 4500, emissão interna sem lote nem sessão humana, replay, conflito de chave, prévia desatualizada, valor divergente, revogação durante render, atomicidade documento/recibo, histórico/PDF imutável, negações a credenciais antigas e supervisor, bloqueios de Experiência e OS. Validar via MCP instalado em HML depois de CI integral e revisão de segurança. Sem merge, publicação em produção ou alterações de dados reais nesta etapa. Não continuar aprimorando a tela de aprovação como objetivo principal.
