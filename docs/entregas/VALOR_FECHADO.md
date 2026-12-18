# Contratação por valor fechado

## Decisões

A Experiência mantém seu pagador congelado no agendamento. Uma referência nominal selecionada pelo domínio pode não ter ID cadastral nas bases históricas. O operador confere o nome apresentado antes de formalizar. A API não aceita trocar o pagador no lançamento.

A extensão aditiva cria um histórico imutável de revisões comerciais. A visão current_commercial seleciona a última revisão. A ausência de evento significa Orçamentos, revisão zero. A mudança usa a mesma transação SQLite das mutações delegadas, com chave de requisição e revisão esperada. O domínio guarda centavos inteiros. Uma troca conserva os rascunhos. Retificar mantém o histórico. Voltar a Orçamentos após formalizar exige confirmação e grava uma nova revisão sem valor ou data herdados. Selecionar Valor fechado novamente exige nova formalização. O histórico fica disponível nas duas modalidades.

## Operação e cobrança

Na Experiência, abra o Atendimento em Dados ou Orçamentos. O atalho Experiência nos dados do Atendimento retorna ao mesmo vínculo. Diagnóstico, componentes, solicitações, compras, cenários, Cilia e prévias continuam disponíveis. A emissão em Valor fechado requer formalização. O PDF identifica o escopo técnico e a versão guarda `fixedPriceRevision`. Esse marcador permanece após a troca e exclui a versão do valor contratado, dos complementos comerciais e do saldo mesmo quando a Oficina autoriza a OS. A autorização técnica e os requisitos de entrada permanecem. Para cobrar detalhadamente, emita e aprove um orçamento na modalidade Orçamentos.

A migração remove explicitamente os gatilhos antigos de escrita `fixed_<tabela>_<ação>` e recria `fixed_issue` e `fixed_consent`. Uma versão pendente só aceita consentimento na modalidade compatível e, se técnica, na mesma revisão. Atualize a prévia após trocar e emita outra versão se necessário. Aguarde emissões em curso. Regularize a OS comercial ou cancele o orçamento aprovado pelos fluxos existentes antes de trocar. Verifique recebimentos ativos, títulos a receber e faturamento no Financeiro. A troca não estorna, apaga ou altera documentos. Custos a pagar e OS de escopo técnico não impedem a troca.

O funil consulta a mesma projeção usada pelo MCP. O painel contabiliza uma venda pela data efetiva ou pela primeira formalização da vigência atual quando ela é desconhecida. Uma retificação atualiza o valor dessa venda. O sistema mantém a data efetiva desconhecida como nula.

A regularização exige confirmação de execução e entrega, presença, ausência de impedimento e OS, contratação positiva e data entre a entrada e o dia local atual. A saída usa o evento departure existente. O horário da gravação permanece em happened_at e a data confirmada em departed_at com precisão de dia. Nenhuma etapa técnica é produzida.

O saldo sem título permanece explícito até que se informem vencimentos ou recebimentos. Um novo título pode representar uma parcela. A redução contratual é limitada pelo total comprometido em títulos e pelo faturamento. A receita sem composição é classificada como Serviço sem detalhamento. A opção Notas fiscais emitidas registra número, data e valor confirmados. Cada número é único na Experiência. As notas não movimentam caixa. A referência de nota em uma baixa antiga não informa sua emissão. Por isso não entra automaticamente nos indicadores de faturamento. O percentual considera somente notas explicitamente registradas no período. Não existe demonstrativo DRE próprio no módulo consultado.

## Integrações

GET /api/atendimentos/:id/experiencia expõe commercial. POST no sufixo /comercial aceita requestId e revision. A oficina e o financeiro preservam as rotas existentes.

- experiencia.consultar retorna modalidade, revisão, valor e histórico.
- experiencia.comercial aceita switch com commercialMode (detailed ou fixed-price) e confirmed=true obrigatório ao encerrar valor formalizado, formalize ou rectify com amountCents, effectiveDate e notes opcionais.
- oficina.saida_historica recebe experienceId, revisão da Oficina e executedAndDeliveredOn confirmado.
- financeiro.experiencia.consultar retorna valores e notas registradas.
- financeiro.faturamento.registrar recebe atendimentoId, date, invoiceNumber e amountCents.

As três novas escritas exigem delegação nominal, resposta protegida e UUID de idempotência. O adaptador deriva as ferramentas da descoberta. Uma instalação precisa de concessão e regeneração do catálogo no ambiente correspondente.

## Verificação

Dados sintéticos em SQLite, sem acesso ao atendimento motivador.

- node --test server/tests/fixed-price.test.ts server/tests/cilia-import.test.ts
- python tests/browser/fixed_price.py em Chromium com 1440, 390 e 320 px
- npm run build, npm run check:server, npm run lint e npm run test:server

A validação de descoberta local usa o gerador oficial operatorInventory. A verificação instalada de HML depende do candidato da revisão exata, da implantação e da atualização do inventário delegado. A entrega não autoriza publicação produtiva.
