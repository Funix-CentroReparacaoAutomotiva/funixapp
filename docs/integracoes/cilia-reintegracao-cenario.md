# Cilia — criação de cenário (reintegração V52)

Recuperação do importador transacional e da trilha técnica da PR #433. Este incremento não registra migrações, não conecta apply às rotas e não habilita nenhuma gravação em HML ou produção. DDL somente em bancos sintéticos descartáveis nos testes.

O importador preserva os cenários existentes e documentos emitidos, verifica a revisão do Atendimento e da configuração, valida a composição contra o catálogo e registra recibo imutável e idempotente. A negociação opcional usa o motor oficial: somente mão de obra verificada, placa correspondente e operações atribuídas; componentes seguem custo próprio. O valor original fica no recibo, e o ajuste efetivo é salvo como rascunho do cenário. Resíduo ou erro de cálculo bloqueiam o ajuste, não a revisão. Nenhuma emissão automática.

Próximo passo: vincular a projeção da Central às configurações e revisão reais do Atendimento, confirmar inclusões de componentes e exclusões, registrar migração explícita após a última versão disponível, testar API/UI em cópia e coordenar com #458. Não tratar a simulação genérica da Central como autorização de criação de orçamento.
