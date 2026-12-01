# Experiência operacional da Oficina

## Navegação

- Pátio → veículo → `/oficina/experiencias/:id?aba=dados` (tela integral, mesma estrutura visual de registro de Vendas, sem acessar a tela do Atendimento).
- Abas inferiores: Dados, OSs, Componentes e Pendências. A URL guarda a aba; o retorno conserva o filtro do Pátio.
- Dados: identificação, cliente/pagador, datas existentes, etapas com as cores compartilhadas, movimentações e histórico. Etapas puladas não são registradas como concluídas.
- OSs: lista de ordens vinculadas, PDFs e revisões emitidas, autorização/rejeição técnica de orçamento consentido. Não exibe negociação ou preços; a autorização usa o mesmo serviço de emissão já existente. Reemissão segue o fluxo anterior, sem duplicar a regra.
- Componentes: visão da mesma lista de aquisições da Experiência, sem duplicar cadastros; alterações de aquisição e recebimento permanecem no fluxo de Comercial/Estoque.
- Pendências: criação, edição e conclusão de tarefas vinculadas ao Atendimento da Experiência, com responsável e/ou setor. A Central de tarefas abre a experiência operacional vinculada quando disponível.

## Compatibilidade

A consulta de detalhe é autenticada, usa a projeção da Oficina por `experienceId` e não depende de a saída ter ocorrido hoje. Os comandos de movimentação mantêm as mesmas validações e controle de revisão. Não há nova migração, novas tabelas, alteração de dados reais nem processamento automático adicional. A interface de Atendimento permanece distinta da Oficina.

## Testes

- Testes de servidor: detalhe por experiência, controle de movimentação, histórico, aquisição e tarefas.
- Navegador: fluxo sintético de aquisição e saída, Pátio → experiência, entrada, emissão e PDF de OS, tarefas compartilhadas, abas/URL/retorno e ausência de transbordamento em 320, 390 e 1366 px.
- Publicação deve ocorrer somente após aprovação do candidato de homologação.
