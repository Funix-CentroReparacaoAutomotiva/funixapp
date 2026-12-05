# Vínculos cadastrais pelo Operador IA

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

Use `cadastro.buscar` com `kind` igual a `entity`, `contact`, `vehicle` ou `payer`, mais `q`. Use `cadastro.consultar` com o ID encontrado. Pagador é uma entidade vinculada à ficha, com classificação própria. As duas leituras exigem o envelope cifrado da integração.

`cadastro.salvar` grava um cadastro compartilhado pelos serviços atuais do ERP. Edições exigem a revisão do cadastro. Se a entidade, o número ou a placa já existirem, pesquise e selecione o cadastro correto. Contatos vinculados a um titular e contatos protegidos por histórico seguem as regras do ERP.

`cadastro.atendimento.completar` recebe o ID da ficha, a revisão atual e `references`. Cada lista informada acrescenta vínculos existentes. A lista de pagadores pode, por exemplo, conter apenas `{"id":"ID_DO_PAGADOR","payerType":"Terceiro"}`. Uma referência legada equivalente pode ser completada na mesma posição. Um contato exige seu titular cadastrado na ficha. Um segundo veículo incompatível, remoção ou substituição de vínculo exige revisão pelo fluxo apropriado. Enviar um vínculo que já existe com a revisão atual mantém a revisão e evita duplicidade. Ambas as escritas exigem lote com UUID e confirmação do plano.

## Contrato para produção

Use o mesmo gerador do n8n em HML e PROD. O formulário produtivo oferece o cadastro quando a configuração inclui `protectedResultTableId` dedicado a envelopes cifrados com expiração e separado dos recibos. A API também exige habilitação explícita por `FUNIX_AI_REGISTRY_ENABLED=true` no modo produtivo supervisionado. Os escopos de leitura, escrita supervisionada e o fluxo de confirmação são os existentes. As baixas financeiras da PR #407 conservam seu controle separado.

A liberação produtiva depende de validar a operação sintética em HML e a entrega cifrada no cliente que usará a integração. O Atendimento real fornecido pela direção é reservado para validação posterior.
