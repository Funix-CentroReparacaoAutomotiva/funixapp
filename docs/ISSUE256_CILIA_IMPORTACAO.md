# Issue 256 — criação revisada de cenário Cilia (one-way)

Esta etapa acrescenta à prévia existente uma gravação explícita de uma composição revisada no Atendimento. Não emite orçamento, não aprova reparo, não envia informações ao Cilia e não altera os valores ou a composição de cenários anteriores.

## Habilitação e operação

- `FUNIX_CILIA_PREVIEW_ENABLED=true` mantém a prévia disponível.
- `FUNIX_CILIA_APPLY_ENABLED=true` habilita adicionalmente a criação revisada e o histórico de recibos. O padrão é desabilitado. A aplicação depende da prévia habilitada.
- No Atendimento → Orçamento → Cilia, carregar XML/PDF, revisar equivalências de peças e serviços, revisar componentes e simular a composição. Valores e tempos FUNIX são calculados pelo motor nativo, e valores monetários Cilia não se tornam preços automaticamente.
- Confirmar separadamente serviços externos que serão incluídos comercialmente. Pendências de operação, classificação ou componente só podem ficar de fora mediante justificativa individual; o cenário e o recibo registram o escopo parcial. Bloqueios de validação ou cálculo impedem a gravação.
- Confirmar a composição e criar o cenário. O cenário novo pode então ser aberto e revisado pelo fluxo nativo. A criação não é emissão.

## Contrato e integridade

A rota autenticada `POST /api/atendimentos/:id/importar-cilia/aplicar` recebe o documento original, a revisão vinculada à evidência e ao estado da precificação/catálogo, as exclusões e as confirmações explícitas. O servidor refaz a leitura, comparação e cálculo antes da criação. Recalcula o cenário salvo dentro da mesma transação; qualquer divergência provoca rollback integral.

A migração V38 adiciona recibos imutáveis de importação (hash da evidência, identidade XML quando disponível, hash da solicitação, referências das linhas/serviços/componentes, revisão, exclusões e total original). O recibo não guarda o anexo original. O histórico do Atendimento apresenta a existência do cenário e o total registrado no momento da importação; esse valor não muda com edições futuras.

A mesma evidência não pode ser importada novamente em outro Atendimento. Repetição exata de solicitação bem-sucedida retorna o recibo existente; outra revisão ou arquivo com identidade XML já registrada é bloqueado. Se o cenário for removido, o recibo permanece e não permite recriação silenciosa.

As peças de diagnóstico são compartilhadas nativamente pelo Atendimento; novas linhas mantêm participação habilitada somente no cenário novo. Participações e valores anteriores são preservados; as revisões de composição nativas refletem a alteração. A gravação utiliza o repositório de cenários e as validações do modelo nativo. Componentes de oficina exigem custo explicitamente revisado; componentes de terceiros permanecem rastreados sem cobrança indevida.

## Homologação

Usar banco sintético antes de habilitar a criação em ambiente de homologação. Os testes cobrem migração aditiva, isolamento de cenários, preservação de orçamento emitido, recibo durável, repetição e conflito, pré-condições desatualizadas, rollback em divergência, exclusões parciais e custo explicitamente informado para componente. A integração reversa (FUNIX → formato aceito pelo Cilia) permanece fora deste escopo.
