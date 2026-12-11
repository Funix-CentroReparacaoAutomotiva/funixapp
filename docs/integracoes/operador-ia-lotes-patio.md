# Conciliação e lotes do Operador IA

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

Use a credencial existente do Operador IA, em HTTPS, com o respectivo ambiente e escopo. A aplicação continua a usar os repositórios e as transições que atendem a interface Web. As escritas do pátio abaixo são exclusivas de planos aprovados. A disponibilidade é informada por `operacoes.listar` em `data.batch`. Esta entrega não publica o formulário manual de produção.

## Conciliar e revisar

Faça `POST /api/integrations/ai-tools/v1` com `operation: "oficina.conciliar_patio"` e `arguments: { "plates": ["QAZ1B23"] }`. A consulta aceita até 500 placas, agrupa formatos com e sem hífen e retorna presença física, Atendimento e etapa comercial, revisões, Experiência, estados dos orçamentos e referências de OS. Veículos presentes só no sistema ficam em `presentOnlyInSystem`. Revise duplicidades e vínculos antes de propor escritas. Compare novamente o pátio após o lote.

## Preparar, aprovar e acompanhar

Use `POST /api/integrations/ai-tools/v1/lotes` com o mesmo cabeçalho `X-Funix-AI-Token` e um destes corpos:

| Operação | Campos em `arguments` | Comportamento |
| --- | --- | --- |
| `lote.preparar` | `id` UUID do plano, `actions` | Salva o rascunho imutável e retorna o digest. Repetir o UUID com o mesmo plano é seguro. |
| `lote.confirmar` | `id`, `digest` | Exige `confirmation: "user-confirmed"` no corpo, após a aprovação explícita do plano. A fila roda no servidor. |
| `lote.consultar` | `id`, `offset` opcional | Retorna contagens e até 25 ações. Use `nextOffset` até acabar. |

Use o mesmo `group` para ações dependentes de um veículo. A ação contém identificador `id` único, `group`, `operation`, `arguments` e um mapa opcional `recordFrom`. O mapa permite usar o identificador retornado por uma ação anterior do mesmo grupo em `id`, `atendimentoId`, `experienceId`, `budgetVersionId` ou `budgetIds`. No último caso, o servidor monta uma lista de um único ID. Selecione a versão e a revisão explicitamente. Uma referência transfere apenas o identificador e não substitui requisitos ou revisões.

Exiba as ações de todas as páginas ao responsável antes de confirmar, incluindo argumentos e referências. O cliente deve registrar a aprovação humana no canal autorizado antes de enviar a confirmação. Um plano admite 1.000 ações e até 2 MiB. O mesmo UUID e digest podem ser reenviados após timeout. Use um novo plano para decisões diferentes ou para corrigir falhas. A credencial que preparou o plano é a única que pode consultá-lo e confirmá-lo.

O servidor registra o recibo e a mutação síncrona na mesma transação. Emissão de orçamento usa o renderer e a idempotência nativos, sem manter transação durante a chamada ao jsreport. Após interrupção, o servidor retoma a fila no SQLite. Em caso de falha de validação, as ações pendentes daquele grupo são puladas. Revogação da credencial bloqueia a fila. Os recibos do lote expõem identificadores, códigos e estados, sem reproduzir dados de negócio. Os argumentos necessários à execução ficam no banco, disponíveis no rascunho autenticado. Use o mesmo nível de proteção aplicado aos backups do ERP e inclua apenas os argumentos necessários.

## Ações do pátio disponíveis nos planos

| Operação | Argumentos e condições principais |
| --- | --- |
| `patio.atendimento.criar` | Placa e identificação conhecida. Rejeita outro Atendimento ativo ou veículo presente com a mesma placa. Usa as validações existentes de cadastro e referências. |
| `orcamento.emitir` | Atendimento e revisão, cenário, negociação, token de `orcamento.previa`. Usa a emissão e o renderer oficiais. |
| `orcamento.registrar_consentimento` | Atendimento e revisão, versão, total exato retornado pelo orçamento, `commercialConfirmed: true` e `approvalSource`. Confirma só a versão indicada. |
| `experiencia.criar` | Atendimento e revisão, partes quando necessário, `scheduledEntry` com a data confirmada ou `null`, e previsão opcional. Informe obrigatoriamente `entryPurpose` como `evaluation` ou `repair`. Quando fornecido, `budgetIds` aceita versões já consentidas. Reutilize a Experiência existente. |
| `experiencia.registrar_entrada` | Experiência, placa, revisão da movimentação e `presenceConfirmed: true`. Exige `entryPurpose` quando a finalidade ainda não consta na Experiência. Aceita `originalArrivalAt` e `presenceConfirmedAt` em ISO 8601 UTC quando conhecidos. O recibo de auditoria distingue esses valores do horário do registro. Chegada desconhecida fica nula. |
| `os.autorizar_tecnicamente` | Atendimento e revisão, versão, valor exato, supervisor e `technicalConfirmed: true`. A autorização técnica deve existir e ser registrada no plano. O FunixApp exige entrada física e reaplica as verificações da emissão oficial. |

`oficina.conciliar_patio` retorna a finalidade, os estados por orçamento e os bloqueios operacionais de reparação da Experiência. Uma lista de orçamentos vazia indica apenas que nenhum orçamento foi emitido. A conciliação não gera saída, entrega, reabertura ou cancelamento. Continue usando as transições próprias da interface para essas decisões. Um inventário fotográfico serve para confirmar a presença e diagnosticar divergências. A emissão comercial ou técnica depende de dados e autorizações da versão correspondente.

Clientes da versão preliminar da PR #483 devem consultar `budgets[].state` para exibir informações comerciais e `repairBlockers` para os impedimentos operacionais. Chamadas de criação devem enviar a finalidade. Experiências legadas que já passaram pela recepção continuam consultáveis com a finalidade histórica ausente.

## Homologação

Execute `node --test server/tests/ai-batches.test.ts`. Os fixtures exercitam um lote de 320 ações, uma interrupção no meio de uma transação, reabertura do SQLite sem duplicar as ações confirmadas, separação do grupo com conflito e um fluxo pela API com Experiência e entrada antes da emissão do orçamento, seguido de consentimento, autorização técnica, OS e releitura. Use somente placas e registros inventados nos ensaios executáveis.
