# #422 — Matriz de alçadas operacionais proposta

Estado: proposta para revisão, não é autorização de produção. Base: inventário PROD observado 04/12/2026, runbook vigente e #422. Primeira entrega implementa somente três novas candidatas de composição. Nenhum limite monetário novo é presumido.

Legenda: D = delegação explícita, revogável; S = supervisão autenticada por decisão de negócio; R = leitura conforme escopo; B = bloqueado/fora do contrato atual. A instrução do gestor não substitui evidência externa nem cria autorização técnica. D não autoriza ação sem instrução ou responsabilidade previamente concedida.

| Domínio / operações | Atual PROD | Proposta | Condições e motivo |
|---|---|---|---|
| atendimento.buscar/consultar, funil.listar | R | R | Identidade inequívoca; leitura protegida quando aplicável. |
| atendimento.editar | D/S | D campos rotineiros; S rejeição e finalidade não comercial | Revisão, nota append-only; recusa real quando exigida; sem encerramento tácito. |
| patio.atendimento.criar | S | Avaliar D em entrega própria | Placa/identidade confirmadas, deduplicação, sem inferir presença. |
| cadastro.buscar/consultar | R | R | Dados necessários e vínculo correto. |
| cadastro.salvar, cadastro.atendimento.completar | S | Avaliar D para cadastro inequívoco; S conflitos de identidade | Não fundir registros nem substituir contatos/identidades sem verificação; revisar contratos. |
| catalogo.consultar, composicao.consultar, recomendacoes.consultar | R | R | Catálogo oficial; não alterar mestre/configuração. |
| peca.adicionar, diagnostico.editar, servico.adicionar, componente.adicionar | D/S | D | Rascunho, revisão, catálogo válido, proteção de aceite/OS; diagnostico e componentes podem afetar cenários compartilhados. |
| servico.editar | B | D candidato no primeiro incremento | Bloqueio de atributos compartilhados; não duplicar equivalente; sem alterar históricos. |
| cenario.criar, cenario.editar | S | D candidato no primeiro incremento | Revisão e flags locais; prazo em rascunho não é promessa. |
| peca.substituir | S | S até validação específica | Identidade física compartilhada; impacto em todas as alternativas. |
| componente.editar | S | Avaliar D após proteger impacto compartilhado | Preço manual e quantidade não constituem aceite; preservar demais cenários. |
| recomendacoes.aplicar | S | Avaliar D | Seleção explícita, regras oficiais, sem inferir inspeção. |
| cenario.consolidar_orcamentos | S | S até prova de consistência | Reconciliar versões históricas e conflitos; não modificar documentos. |
| orcamento.listar/consultar/previa | R | R | Prévia oficial, total/resíduo, prazo e validade do token. |
| orcamento.emitir | S | S por ora; D condicionada a futura política econômica | Uma aprovação de negócio após rotinas; não inventar limites, preço ou prazo; sem envio externo. |
| orcamento.registrar_consentimento | S | S | Aceite verificável da versão e total; não inferir do pedido de orçamento. |
| experiencia.consultar/listar/detalhar | R | R | Distinguir agendamento de presença física. |
| experiencia.criar | S | S até revisão dos efeitos | Vínculos e aceite exigidos, sem inferir presença. |
| experiencia.reagendar | D/S | D | Agendamento existente, data confirmada, revisões. |
| experiencia.registrar_entrada | S | S | Presença física explicitamente comprovada. |
| os.autorizar_tecnicamente | S | S | Autoridade técnica e evidência; aprovação de lote não substitui inspeção. |
| oficina.patio/veiculo/historico/planejamento/planejamento.historico/conciliar_patio | R | R | Conciliação sem inferir saída ou conclusão. |
| oficina.impedir/qualidade.registrar/solicitar_comercial/previsao.alterar/planejamento.programar | D/S | D | Relato factual ou planejamento, não liberar entrega nem confirmar qualidade por inferência. |
| diario.consultar/adicionar | R / D/S | R / D | Vínculo, autoria técnica, append-only. |
| financeiro.consultar, titulo.consultar, financeiro.titulos.listar/caixa.consultar/experiencia.consultar | R | R | Não confundir projeção com saldo bancário. |
| financeiro.titulo.criar | D/S | D | Obrigação/direito existente conforme instrução; não assumir compromisso nem pagar; deduplicação. |
| financeiro.recebimento.registrar/pendencia | S | S | Evidência, saldo esperado, conta, data; distinguir fato registrado de transferência. |
| compras.listar/historico | R | R | Consulta de itens e histórico. |
| compras.solicitar/previsao.alterar/anotar | D/S | D | Solicitação interna e acompanhamento, não encomenda externa. |
| estoque.materiais.listar/movimentacoes.listar | R | R | Sem inventar estoque. |
| estoque.material.criar/editar | D/S | D | Cadastro limitado, saldo zero, sem alteração de movimentos, custo ou liberação fora do contrato. |
| tarefas.listar/consultar/criar/editar | R / D/S | R / D | Tarefa aprovada protegida. |
| documentos.buscar/entrega | R | R | Entrega privada autenticada, sem exposição de documentos. |
| conversas e envio externo | B no MCP PROD observado | Avaliar leitura pertinente; envio separado | E-mail somente rascunho, conforme política FUNIX; nunca envio autônomo. |
| pagamento, estorno, exclusão física, cancelamentos, liberação de OS/entrega, alterações estruturais, alçadas e credenciais | B ou não exposto | B ou S somente em fluxo específico validado | Não acrescentar handlers ou conceder privilégios nesta entrega. |

## Critério de intervenção

Rascunhos delegados: agente consulta, executa com revisão/idempotência, relê e informa diferenças. Operações críticas: uma decisão coerente, resumo de negócio baseado no estado oficial, valores/condições e impacto; divergência exige novo plano, sem aceitar aprovação textual autodeclarada. Não omitir falhas parciais. Nenhuma mudança das concessões existentes apenas por publicação de código.

## Decisões pendentes

- Limites econômicos para emissão autônoma: valor máximo, desconto/ajuste, condições, prazo, responsabilidade e evidência verificável. Até definição, emitir apenas pelo canal supervisionado.
- Regras específicas para alterações compartilhadas em diagnóstico/componente/peça e para cadastros ambíguos.
- Identidade nominal da aprovação: sessão atual compartilhada não prova autoria individual.
- Revisão da tela de supervisão e testes de homologação; aprovação e implantação PROD separadas.
