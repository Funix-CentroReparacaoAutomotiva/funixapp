# API — MVP Comercial FUNIX V1.0 / Issue #7

API Node 24 existente com sessão de operador e banco SQLite próprio. A inicialização não instancia o adaptador Coda. O contrato antigo foi preservado em `historico/API_CODA_LEGADO.md`, sem validade como API ativa.

## Rotas

| Rota | Resposta |
|---|---|
| `GET /api/health` | Processo vivo, origem App/SQLite e capacidades; sem registros ou segredos |
| `GET /api/ready` | 200 somente com senha configurada e tabela local acessível; revisão da aplicação; sem consulta externa |
| `GET /api/session` | Estado autenticado/configurado |
| `POST /api/session` | JSON com senha, origem exata; cookie HttpOnly/SameSite=Strict e Secure quando HTTPS |
| `DELETE /api/session` | Revoga sessão; exige origem exata |
| `GET /api/atendimentos?q=&limit=50&offset=0` | Lista autenticada: `{items,total,nextOffset,stages}`; total do banco para a busca |
| `POST /api/atendimentos` | Criação autenticada e com origem exata; 201 com registro persistido |
| `GET /api/atendimentos/:id` | Registro autenticado por UUID técnico; 404 se inexistente/inválido |
| `PATCH /api/atendimentos/:id` | Atualiza campos permitidos e exige `revision`; 200 com registro persistido |
| `GET /api/workspace` e rotas `/api/experiencias*` | 410 após autenticação. A Experiência local é consultada pelo Atendimento |
| Outros métodos de negócio | 405 para métodos sem contrato explícito. As rotas de Produção V1 estão descritas abaixo |

Contrato compartilhado em `shared/contracts.ts`: `Atendimento`, `AtendimentoInput`, `AtendimentoPatch`, `AtendimentoList` e `ATENDIMENTO_STAGES`. Os tipos antigos permanecem somente para o adaptador legado isolado.

## Atendimento e validações

Desde V18, telefone é opcional na criação progressiva. Quando informado e não vazio, permanece textual e deve conter ao menos um dígito; não exige DDI/DDD ou ficha completa para salvar. Preparar um novo canal para envio exige telefone internacional inequívoco, conforme a seção V18 abaixo. Valores opcionais omitidos na criação viram texto vazio; omitidos no PATCH preservam o conteúdo anterior; texto vazio explícito limpa o campo opcional. Números/objetos/null não substituem textos. Telefone repetido é aceito, sem cadastro/vínculo ou escolha automática de outro Atendimento.

Campos graváveis: `references`, `closed` (V18, abaixo), `phone`, `name`, `vehicle`, `brand`, `model`, `plate`, `reason`, `notes`, `stage`, `rejectionReason`, `explicitRefusal`. Campos técnicos retornados: `id`, `phoneNormalized`, `createdAt`, `updatedAt`, `revision`. São calculados no backend, não aceitos livremente do navegador.

Limites em caracteres: phone/plate 100; name/vehicle/model 250; brand 150; reason/notes 8000; rejectionReason 2000. JSON de cadastro/edição limitado a 64 KiB; senha a 1 KiB. Campos desconhecidos são rejeitados.

Telefone original é preservado com limpeza das bordas; a versão E.164 só é preenchida para formato internacional inequívoco com `+` e quantidade plausível de dígitos. Um telefone nacional/ambíguo permanece válido sem normalização inventada. Não há consulta a provedor ou Coda.

Fases: `novo-lead`, `aguardando-dados`, `em-negociacao`, `morno`, `frio`, `rejeitados`. A criação padrão é Novo lead. A navegação V18 agrupa recusa histórica e encerramento explícito na lane Encerrados; os IDs anteriores permanecem compatíveis. Operadores e agentes delegados podem mover em ambos os sentidos. Rejeitados exige motivo preenchido. Só registre `explicitRefusal: true` se a recusa foi confirmada. Outra etapa reabre e limpa os campos atuais de encerramento, preservando o histórico. Não há exclusão e nenhum job avança fase por tempo.

A atualização é SQL condicional pela revisão técnica; se o registro mudou, retorna 409 `VERSION_CONFLICT` sem sobrescrever. Essa revisão não é versão A/B/C de orçamento. Emissões de orçamento têm sequência e imutabilidade próprias, descritas abaixo.

## Segurança, pesquisa e erros

Todas as operações de dados exigem sessão. POST/PATCH também exigem `Origin` idêntico a `FUNIX_APP_ORIGIN` e Content-Type JSON. A UI continua na mesma origem, inclusive por proxy local de desenvolvimento. Sem CORS permissivo.

Consultas parametrizadas; busca simples em textos normalizados para ignorar acentos/caixa e em ID. Busca por telefone tolera formatação; pesquisa alfanumérica de placa/ID não é ampliada por dígitos de telefones não relacionados. `limit` 1–100 e `offset` inteiro não negativo; `q` até 150 caracteres.

Erros usam `{error:{code,message,requestId}}`, sem SQL, caminhos de banco, senhas ou stack na resposta. Casos: 400 dados inválidos; 401 autenticação; 403 origem; 404 registro; 409 revisão; 413 tamanho; 415 JSON; 500 erro interno; 503 readiness indisponível. Nunca retornar sucesso vazio como recuperação de falha de armazenamento.

Sessões permanecem em memória e reiniciar API exige novo login. Não há usuários/alçadas/SaaS. O limitador de login herdado usa endereço do peer, com as limitações atrás de proxy já documentadas. O banco persistido é independente da sessão.


## M1.2 — catálogos e diagnósticos

### Confirmação de autosave (Issue #22)

`PATCH /api/atendimentos/:id/diagnosticos/:diagnosticoId` e `POST/PATCH /api/atendimentos/:id/componentes[/:componenteId]` aceitam o header opcional `X-Funix-Include-Revision: 1`. Com ele, a resposta de sucesso é `{item,scenarioRevision}` (`CommercialSave<T>`); sem ele, o item e os status HTTP anteriores são preservados. A revisão retornada é a revisão efetiva do cenário, lida dentro da mesma transação da gravação, inclusive na recuperação idempotente de componente. Não é uma revisão estimada pelo navegador. Os corpos continuam exigindo as revisões existentes; conflitos permanecem 409 atômicos.

O editor usa essa confirmação para encadear gravações sem GET intermediário. Flags isoladas usam o PATCH existente de cenário, que já retorna sua revisão. O GET final do workspace continua atualizando cálculos e comparação de todos os cenários. Após falha de transporte, resposta ilegível/inválida ou conflito, o editor preserva o rascunho e exige tentativa explícita, com leitura de reconciliação antes de qualquer nova escrita. Um POST confirmado no banco não é repetido cegamente.

O catálogo é reutilizado somente durante a instância aberta do painel comercial. `Atualizar dados`, remontagem do painel e recarga da página voltam a consultá-lo; a API continua validando itens ativos em toda escrita. Não há cache persistente nem alteração dos endpoints de manutenção.

Todos os endpoints abaixo exigem sessão. POST, PATCH e DELETE exigem origem exata, JSON e corpo de até 64 KiB. Sem acesso externo. Tipos em `shared/commercial.ts`.

| Endpoint | Contrato |
|---|---|
| `GET /api/catalogos` | `{items,hierarchy}`: todos os metadados comerciais locais e árvore V2 original |
| `GET /api/catalogos/:id` | Item local; IDs V2 devem ser URL-encoded (`v2%3Acapo`) |
| `POST /api/catalogos` | `{kind,name,status?,code?,serviceId?}`; 201. `kind`: peca/diagnostico/servico/dimensao; status padrão proposta |
| `PATCH /api/catalogos/:id` | `{revision,name?,status?,active?}`; código, fonte, lado e serviço pai são imutáveis |
| `GET /api/catalogos/:id/historico` | Revisões com data e metadados registrados; não é versão de orçamento |
| `GET /api/atendimentos/:id/diagnosticos` | Itens da composição com serviços filhos |
| `POST /api/atendimentos/:id/diagnosticos` | `{pieceCodes:[codigo]}` ou dois códigos em seleção conjunta; transacional/idempotente por peça física; retorna lista atual |
| `PATCH /api/atendimentos/:id/diagnosticos/:itemId` | `{revision,diagnosisId?,notes?,enabled?,services?}`; substitui lista de serviços somente se fornecida |
| `DELETE /api/atendimentos/:id/diagnosticos/:itemId` | `{revision,compositionRevision,scenarios}`; remove globalmente item/filhos com guard transacional; ver Etapa 2 abaixo |
| `DELETE /api/atendimentos/:id/diagnosticos` | `{pieces,compositionRevision,scenarios}`; até dois itens em transação única, inclusive Ambos |

Catálogo único: `status`, `source` e `suggestion` são metadados legados preservados por compatibilidade, sem bloquear seleção ou cálculo. Novos cadastros não exigem status nem aprovação. As 23 folhas sem código continuam apenas na navegação, bloqueadas para gravação. Cadastro manual exige código fornecido pelo operador; nunca geramos código físico. Demais catálogos começam vazios. Códigos físicos têm unicidade e não podem ser alterados pela API; nomes são textos, não chaves. Não se exclui cadastro: inativação preserva referências/histórico e impede novas seleções.

Dimensão pertence a um serviço ativo. Cada nova seleção exige tipo correto, atividade e identificação; peças precisam de código não vazio. Status e origem não participam da elegibilidade. Não se criam relações automáticas entre dano e serviço. Referências anteriores a itens depois inativados são preservadas, identificadas na tela e podem ser editadas/removidas. A precificação mantém a exigência de referências efetivas ativas e identificadas, além da configuração monetária/técnica necessária.

Uma linha de serviço recebe `{id?,serviceId,dimensionId?,quantity,enabled?}`. ID omitido cria linha; ID informado precisa já pertencer a este item. `quantity` é **string decimal positiva**, com ponto, até nove dígitos inteiros e seis casas decimais (limite técnico de entrada). Exemplo `"0.250000"` é armazenado e retornado como `"0.25"`. Não é float nem valor monetário. Números JSON, zero, negativos, notação exponencial e precisão além do limite são rejeitados. Dimensão pode ficar pendente (`null`) neste rascunho sem emissão. Máximo 50 linhas de serviço por item e 8000 caracteres de observações.

`enabled:false` mantém o diagnóstico e suas seleções; não pode liberar futuramente serviços filhos para precificação sem o pai ativo. A composição isolada não aplica preço manualmente no frontend. Cálculos, configuração e emissão usam as rotas abaixo; não há chamadas Coda. Falhas retornam os erros sanitizados existentes; 409 preserva dados sem sobrescrever.


## Issue #7 — cenários, preços, componentes e emissões

Mesma sessão de operador. Escritas exigem Origin exato e JSON; sem execução externa. JSON normal limitado a 64 KiB; manutenção da configuração comercial completa a 1 MiB. Valores financeiros de entrada são strings decimais com ponto, até 12 dígitos inteiros e 6 casas; ausência usa null, nunca zero implícito. Preços/fatores/energias configurados são não negativos; capacidade e quantidades devem ser positivas. Ajustes negativos de energia/fatores ainda exigiriam regra de catálogo explícita antes de ampliar essa validação.

Na interface compacta do PR #11, cenários são identificados pela `position` estável (1,2,3…), sem renomear cadastros existentes. O botão `+` envia `duplicateFrom` e `sourceRevision`, selecionando a cópia das flags; a UI não oferece cenário vazio nem renomeação. Esses contratos administrativos continuam compatíveis na API. Prévias e novas emissões usam `Cenário N` como rótulo; letras A,B,C… continuam exclusivas das versões emitidas. Snapshots/PDFs antigos não são regravados. Endpoints de catálogo permanecem autenticados, embora a operação não exponha acesso à manutenção de cadastros; serviços/diagnósticos/dimensões aguardam configuração pela direção, sem seed fictício.

| Endpoint | Contrato |
|---|---|
| `GET /api/atendimentos/:at/cenarios?scenarioId=` | Workspace: cenários/máscaras, composição mestre, cenário escolhido, revisão, componentes, parâmetros comuns e cálculos pré-negociação de todos os cenários |
| `POST /api/atendimentos/:at/cenarios` | `{name,duplicateFrom?,sourceRevision?}`; criação vazia ou cópia somente de flags |
| `PATCH /api/atendimentos/:at/cenarios/:id` | `{revision,name?,pieceFlags?,serviceFlags?,componentFlags?}`; mapas por ID e booleano, pertencimento verificado |
| `GET /api/precificacao` | `{revision,updatedAt,config}` inicialmente vazio |
| `PATCH /api/precificacao` | `{revision,config}` completo; valida chaves, referências, decimais, capacidade e duplicatas de especiais |
| `GET /api/atendimentos/:at/parametros` | Revisão da composição e `{tableId,colorId,riskId,mrId?}` comuns a todos cenários |
| `PATCH /api/atendimentos/:at/parametros` | `{revision,tableId?,colorId?,riskId?,mrId?}`; IDs configurados ou null; omissão preserva o campo anterior |
| `GET /api/atendimentos/:at/componentes` | Lançamentos monetários mestre, distintos das peças físicas |
| `POST /api/atendimentos/:at/componentes` | `{pieceId,name,quantity,manualPrice,notes,scenarioId?,scenarioRevision?,clientId?}`; preço null mantém pendência; zero explícito é valor. O único multiplicador é MR global; campos obsoletos são rejeitados. `clientId` UUID opcional torna a criação idempotente no reenvio do mesmo conteúdo |
| `PATCH /api/atendimentos/:at/componentes/:id` | Mesmos campos + revision; identidade/peça de origem preservadas |
| `DELETE /api/atendimentos/:at/componentes/:id` | `{revision}`; exclusão global e cascata de máscaras |
| `POST /api/atendimentos/:at/orcamentos/previa` | `{scenarioId,negotiation}`; `{snapshot,token,canEmit}`; sem emissão nem perda de rascunho |
| `POST /api/atendimentos/:at/orcamentos` | `{scenarioId,negotiation,previewToken,idempotencyKey}`; 201 com versão e snapshot; repetição idêntica retorna a mesma versão |
| `GET /api/atendimentos/:at/orcamentos` | Metadados das N versões, ordem decrescente; sem transferir PDF/snapshots de todas em cada listagem |
| `GET /api/atendimentos/:at/orcamentos/:id` | Versão imutável com snapshot |
| `GET /api/atendimentos/:at/orcamentos/:id/pdf` | Bytes `application/pdf`, attachment com rótulo da versão, protegido pela mesma sessão |

Negociação: `{mode:"none"}` ou `{mode:"discount"|"adjust",value:"decimal",acknowledgeResidual:boolean}`. Desconto é valor monetário sobre serviços; não combina com ajuste. `previewToken` precisa corresponder ao estado corrente; dados alterados causam 409. Pendências da emissão causam 422 `BUDGET_INCOMPLETE`. Chave idempotente tem 16–100 caracteres alfanuméricos/hífen/underscore e não pode ser reutilizada para outro conteúdo.

Diagnósticos aceitam adicionalmente `scenarioId`/`scenarioRevision` em inclusão/edição; GET aceita `?scenarioId=`. Sem cenário explícito, usa o primeiro para compatibilidade. `enabled` é projeção da máscara escolhida, não atributo global. Uma linha aceita `notes` e `diagnosisId` próprios. IDs de linhas existentes não são trocados ao editar atributos; repetir o mesmo serviço gera outra linha, não agregação.

`shared/pricing.ts` define configuração, componentes, cálculo, prévia e snapshot. Totais gerados mantêm precisão exata inclusive além de duas casas; nenhuma soma financeira usa floats. A matriz apresenta antes da negociação. Somente linhas com pai e filho habilitados são elegíveis; referências inativadas em uso bloqueiam emissão até correção, sem apagar dados antigos. Snapshot/PDF não consultam dados vivos na leitura.

Configuração e prévia completas, exemplos e limites: [ISSUE_7_MVP_COMERCIAL.md](ISSUE_7_MVP_COMERCIAL.md). A API não afirma aceite jurídico nem cria OS. O contrato atual do editor/painel está em [EDITOR_FINANCEIRO_APROVADO.md](EDITOR_FINANCEIRO_APROVADO.md).

### Atualização editor/painel — MR único

`PricingConfig.resaleMultipliers?: {id,name,factor:string|null}[]` é mantido pelo operador, com as mesmas validações dos fatores existentes. Omitir a propriedade em PATCH legado preserva a lista; enviar `[]` a remove explicitamente. `PricingSettings.mrId?:string|null` pertence ao Atendimento e vale para todos os cenários. Não há seed nem fallback por FCT.

Componentes usam `teto_R$0,05(manualPrice × MR) × quantity`; ausência de MR/preço gera pendência. A migração V7 remove o multiplicador individual; o contrato de componentes contém somente preço manual e os demais atributos atuais, sem esse campo. Notas continuam persistidas. Repetir uma criação com o mesmo `clientId`/conteúdo retorna o componente existente sem alterar revisão; conteúdo diferente causa conflito. PATCH segue exigindo a revisão, sem reenvio automático do transporte.

`Calculation.serviceNet?:string|null` e `adjustment?:string|null` são decomposições exatas do backend: serviços líquidos e ajuste efetivo assinado em relação ao subtotal original. Opcionais para compatibilidade de leitura dos snapshots schema 1 anteriores. A UI possui somente Desconto/Negociação; entrada zero vira `{mode:'none'}`. Negociação não nula usa o contrato já existente `valueIncludesComponents:true`. A prévia técnica continua somente leitura, sem botão manual no rodapé; Emitir obtém a prévia internamente e mantém `previewToken`, confirmação expressa, ciência residual e `idempotencyKey`. Nenhuma alteração na validação financeira de `server/budgets.ts` nem na geração de PDF.

### Configurações globais e estado de cálculo (auditoria PR17)

A rota web autenticada `/configuracoes` expõe **Catálogos** e **Precificação**, reutilizando os endpoints de catálogo/histórico e `/api/precificacao` existentes. Não depende de Atendimento nem introduz permissões/cadastros SaaS. A seleção dos fatores do Atendimento continua em `/api/atendimentos/:at/parametros`, no painel financeiro. O menu do Atendimento contém apenas seu histórico de orçamentos e ações contextuais.

O editor compara os campos atuais aos campos confirmados no workspace; essa comparação não calcula preço. Uma linha alterada mostra `Calculando…` até a leitura recalculada do backend. Em falha, `Valor não atualizado` substitui o preço dessa linha. Totais afetados também deixam de aparecer como definitivos; conferência/emissão ficam indisponíveis até confirmação/recuperação. Campos e linhas não afetados continuam editáveis.

Procedimento de banco V6 → V7, sem reset nem execução produtiva nesta entrega: [MIGRACAO_V7_MR.md](MIGRACAO_V7_MR.md).

### Issue #20 — flags comerciais por serviço (V7, sem migração SQL)

`PricingConfig.services[]` admite `colorFactorEnabled?: boolean|null`, `discountable?: boolean` e `billable?: boolean|null`. Persistem no JSON da configuração global existente, com o mesmo PATCH autenticado, origem, revisão e limites. Não são campos de diagnóstico/componente nem novas flags de cenário. `billable` é informativo: não zera preço nem exclui linha e não concede desconto.

Normal: `teto_R$0,05(base × FD × FV × (FC se habilitado, senão 1) × FR) × quantidade`. FC falso dispensa seleção/configuração de cor; true exige FC válido; null bloqueia o normal como pendência. FC omitido em configuração legada preserva a aplicação global anterior; desconto omitido equivale a **sem permissão**, inclusive para serviço sem configuração. Omitir uma flag em PATCH legado preserva o valor já gravado desse serviço; não substitui false/null por default. O editor cria novas configurações com FC pendente e desconto desabilitado. Booleanos textuais são rejeitados, e desconto não aceita null.

A exceção exata continua ignorando base/FD/FV/FC/FR e exigindo energia técnica válida. A flag de desconto continua valendo para o serviço com especial. `PricedLine.discountable?` e `Calculation.discountEligibleSubtotal?` registram a elegibilidade efetiva e seu subtotal original, opcionais para leitura dos snapshots anteriores. Modo `discount` rejeita valor maior que o subtotal elegível, sem valores negativos ou redução de linhas protegidas/componentes. Preços das linhas permanecem originais e o desconto continua sendo uma linha global, limitada ao subconjunto elegível; não foi inventado rateio por linha.

`adjust`/Negociação conserva o contrato já vigente sobre o subtotal de todos os serviços (inclusive conciliação para baixo e aumento proporcional com resíduo); `valueIncludesComponents:true` continua traduzindo o total geral sem negociar componentes. A confirmação da direção sobre elegibilidade restringiu especificamente o modo Desconto. Não se modificou esse segundo contrato por inferência.

Nenhum snapshot/PDF emitido é recalculado ou regravado. Detalhes, matriz e limitações da carga: [Issue #20](ISSUE20_REGRAS_COMERCIAIS.md).

## Finalização Issue #20 — decisões de FC/MR

O importador offline aplica a decisão da direção do comentário PR #21 `6500884942`: FC desabilitado para os IDs de Interna, Lavagem e Inspeção técnica; opção MR `Padrão`, fator decimal canônico `1.2` (= `1.20`). Não infere MR de `fator_curadoria`. O cadastro da opção não seleciona `mrId`: continua sendo PATCH explícito de parâmetros por Atendimento. MR local equivalente é reutilizado pelo próprio ID; divergências/duplicidades são reportadas sem sobrescrita. FR, Desconto, Negociação, especial exato e a API de orçamento permanecem nos contratos acima. Nenhuma execução na inicialização ou migração nova.

### Curadoria comercial — Issue #31 / schema V8

**Decisão posterior — Fase 1 (V8):** os seletores da lista de Diagnósticos, Mapa e Adicionar peça representam habilitação no cenário ativo. Para peça ausente, o frontend usa o POST existente e a habilita nesse cenário. Para peça já existente, usa `PATCH /api/atendimentos/:at/cenarios/:id` com `revision` e `pieceFlags`, sem criar nova identidade. Desabilitar não envia DELETE e não modifica `serviceFlags`/`componentFlags`. Exclusão global é ação explícita da lixeira, sempre confirmada na interface, usando a rota DELETE de composição e os mesmos guardas de revisão. Não há mudança de schema ou dos endpoints; essa decisão substitui a antiga semântica global dos seletores da Etapa 2. [Relatório](FASE1_HABILITACAO_EXCLUSAO.md).

Complemento posterior ao contrato V7 acima. [Relatório e decisões](CURADORIA_COMERCIAL_IMPLEMENTACAO.md). O manifesto por IDs Coda em `shared/commercial-curation.ts` distingue visibilidade de atividade: Interna/Encantamento ficam fora de novas inclusões, sem apagar/desativar referências antigas. Novas inclusões de serviço oculto, de origem Coda desconhecida ou da atividade técnica sem identidade canônica aprovada recebem `409 CURATION_SELECTION_BLOCKED`, antes de gravar. Diagnóstico Técnico/Inspeção técnica são uma oferta bloqueada para novas linhas, com ambos os IDs históricos preservados. Dimensões incompletas e os 16 diagnósticos não são filtrados por calculabilidade.

Confirmação de terceiros:

```http
PATCH /api/atendimentos/:at/cenarios/:scenario/servicos/:line/confirmacao
Content-Type: application/json

{"revision":2,"pieceRevision":3,"scope":"<executionScope da linha confirmada pelo servidor>","confirmed":true}
```

`scope` é a string JSON gerada por `executionScope` do contrato compartilhado (versão, política, serviço, dimensão e quantidade canônica). Exige sessão, mesma origem, linha pertencente ao Atendimento/cenário e revisões atuais. A confirmação exige peça/serviço habilitados e dimensão selecionada. Resposta: cenário atualizado, com revisão incrementada e mapa opcional `serviceConfirmations: { [lineId]: scope }`. Rejeita escopo/revisões obsoletos com `409 VERSION_CONFLICT`; linha de outro contexto resulta em 404; formato inválido em 400.

`DiagnosisItem.services[].executionConfirmed` é derivado/read-only e aparece somente em terceiros; não reenviar esse campo no PATCH genérico de serviços. O mapa de confirmações não é aceito no PATCH genérico de cenário. `confirmed:false` revoga a confirmação daquela linha/cenário. Cópia de cenário não copia autorização; mudar serviço/dimensão/quantidade revoga todos os escopos daquela linha; desabilitar peça/serviço revoga no cenário afetado. Resposta perdida exige reconciliar por GET antes de decidir novo PATCH, sem replay automático.

`Calculation.lines[]` pode conter `billing: 'billable' | 'not_billed'`, `execution: 'internal' | 'external_confirmation'` e `executionConfirmed`. Sem cobrança implica `unit/finalUnit/total: null`, não preço zero. A linha fica fora de subtotal, desconto e negociação, mas mantém energia/prazo e respectivas pendências. Cenário só com atividades sem cobrança pode emitir com total agregado zero quando tecnicamente válido; `nonBillableOnly: true` permite apresentá-lo como “Sem cobrança”. Terceiro sem confirmação e atividade sem energia válida bloqueiam emissão, mesmo com preço matematicamente disponível.

Novos snapshots guardam `commercialCuration: { version, digest }` e os escopos confirmados do cenário. Leituras de versões/PDFs anteriores continuam usando os registros imutáveis existentes. V8 acrescenta somente `scenario_service_confirmations` (FKs de cenário e linha, chave composta). O CLI de importação exige schema **exatamente V8**, não executa migração, inclui o manifesto no hash/relatório e recusa conflitos de curadoria/configuração local. Nenhum dado real foi importado como parte desta implementação.

## Issue #31 — presença global de peça (Etapa 2)

Os seletores de peças representam presença em `diagnosis_items`, compartilhada pelos cenários. `pieceFlags`, `serviceFlags` e `componentFlags` continuam sendo habilitação por cenário, manipulada pelo editor/comparação. Selecionar uma peça já presente não a recria nem modifica suas flags. Remover da composição apaga a peça e seus filhos dos rascunhos de todos os cenários, preservando catálogo e versões/PDFs emitidos.

`DELETE /api/atendimentos/:id/diagnosticos` aceita um ou dois IDs, para remover também Ambos em uma transação:

```json
{
  "pieces": [{"id": "ID_MESTRE", "revision": 1}],
  "compositionRevision": 5,
  "scenarios": [{"id": "ID_CENARIO", "revision": 4}]
}
```

As revisões vêm do último workspace confirmado; `scenarios` deve conter o conjunto completo de cenários atuais. Retorno: `{removed:true, removedIds:[...]}`. O servidor revalida composição, conjunto/revisões dos cenários e cada peça dentro da transação antes de qualquer exclusão. Conteúdo ou cenário alterados geram conflito, sem exclusão parcial. Requisição sem guard é inválida. O DELETE individual permanece disponível com `revision`, `compositionRevision` e `scenarios`, sujeito à mesma proteção.

A UI pede confirmação antes de enfileirar remoção quando há outros cenários habilitados ou conteúdo configurado, incluindo diagnóstico/anotação, serviços ou componentes. Cancelar não faz consulta nem gravação para essa remoção. Em resposta perdida/ilegível, a fila interrompe e oferece leitura/reconciliação explícita; não repete DELETE cegamente. Se o mesmo código reaparecer com outro ID, a intenção antiga não remove esse novo registro. Recriar uma peça após remoção global confirmada é uma nova inclusão vazia, não restauração de filhos apagados.

## Fase 2 — padrões financeiros e MR percentual

Decisão posterior da direção: novos Atendimentos recebem Tabela `Padrão`, FC `C1`, FR `R1` e MR `20%`. Os nomes identificam os cadastros inicialmente; depois, `config.defaults = {tableId,colorId,riskId,mrPercent}` preserva suas identidades estáveis, sem comparar fatores. IDs ausentes/ambíguos ficam pendentes. A manutenção existente pode alterar os fatores sem mudar seus IDs; a revisão da configuração continua invalidando prévias e rascunhos, nunca emissões.

- `POST /api/atendimentos` persiste os padrões na mesma transação de criação. Padrões posteriores não sobrescrevem escolhas existentes. Os quatro parâmetros continuam compartilhados entre cenários do Atendimento.
- `GET /api/atendimentos/:at/parametros` permanece estritamente de leitura. O estado acrescenta `mrPercent?: string|null` e `defaultsInitialized?: boolean`.
- `POST /api/atendimentos/:at/parametros/inicializar`, JSON `{}`, autenticado e protegido por Origin, inicializa uma única vez os campos realmente ausentes e converte MR legado inequívoco. Não repete alterações/revisões se já inicializado. `null` explícito é preservado; não se presume que uma limpeza antiga foi involuntária. A UI solicita esse POST somente para Atendimentos ainda não inicializados.
- `PATCH /api/atendimentos/:at/parametros` aceita `mrPercent`, decimal não negativo em **string**, com ponto, até 12 dígitos inteiros e seis casas decimais. `"0"` é válido; `null` é pendência explícita. Entrada inválida não altera o estado. Mantém revisão otimista e atualiza as revisões dos cenários. `mrId` legado continua aceito, mas não junto de `mrPercent`: gravar percentual limpa `mrId`; gravar identidade legada remove a representação percentual.
- O painel exibe nomes FC/FR. MR é um campo percentual, salvo ao sair do campo ou pressionar Enter; aceita vírgula/ponto na UI, preservando o texto durante edição. Até confirmação, totais não são apresentados como atuais. Falha/revisão divergente exige leitura explícita antes de nova tentativa; a intenção digitada é conservada.
- Multiplicador exato: `1 + percentual/100`. O motor usa racional BigInt, mantém o teto unitário de R$ 0,05 **antes** de multiplicar pela quantidade e registra `factors.MR` e `factors.MRPercent` nas novas linhas/snapshots. Não existe MR por componente nem criação de cadastro global a cada edição.
- `resaleMultipliers` e `mrId` existentes não são apagados. MR legado abaixo de 1 não pode ser convertido em percentual não negativo: conserva a interpretação original até substituição explícita, sem aplicar padrão ou um segundo MR. Snapshots e PDFs emitidos permanecem imutáveis.
- Esquema SQLite continua V8: parâmetros em `commercial_state.settings_json` e padrões em `pricing_configuration.data`; nenhuma tabela/migração nova.

Esta seção substitui exclusivamente as orientações anteriores de seleção manual obrigatória de `mrId`; os demais contratos comerciais permanecem vigentes.

## Fase 3 — intensidade mestre e regras de recomendação (V9)

Decisão posterior da direção: cada `DiagnosisItem` acrescenta `intensity: 'leve'|'moderado'|'severo'|null`, compartilhada por todos os cenários como `diagnosisId`. O campo é opcional **apenas nos tipos de leitura histórica**; os registros atuais retornam null quando não informados. O PATCH de diagnóstico existente aceita `intensity`, valida o enum e preserva o valor quando omitido. Null é uma limpeza explícita. Não altera serviços, dimensões, quantidades, componentes ou máscaras automaticamente. Revisões e recuperação do editor continuam no fluxo existente. Novos snapshots incluem a intensidade na composição; snapshots/PDFs antigos não são reescritos.

V9 acrescenta somente a coluna nullable/check de intensidade e `diagnosis_recommendations`. Não recria o banco. A nova tabela guarda ID estável de origem, tabela/linha Coda, diagnóstico, intensidade, serviço, dimensão, seleção padrão e status/reason da validação. FK aponta para o catálogo, não para Atendimentos. O par serviço–dimensão é conferido integralmente na carga e novamente na consulta; divergências são preservadas como `pending/DIMENSION_SERVICE_MISMATCH` e jamais retornadas como recomendações válidas. ID repetido, relação semântica duplicada, origem inválida, referência ausente ou alteração conflitante de regra existente impedem toda a gravação.

`GET /api/recomendacoes?diagnosisId=ID&intensity=leve` usa a sessão autenticada existente, não grava e retorna `{items:[{id,sourceRowId,sourceTable,serviceId,dimensionId,selectedByDefault}]}`. Somente regras válidas, com cadastros ativos/identificados e dimensão pertencente ao serviço. Não filtra `selectedByDefault=false`. Consulta vazia não insere nada. Métodos de escrita são recusados. Consulta não promete calculabilidade, não substitui a curadoria comercial nem concede autorização de seleção/execução: esses contratos continuam nos endpoints existentes. Nenhuma lista de sugestões nem inclusão automática foi criada nesta fase.

Carga administrativa: `node server/import-recommendations.ts --source ARQUIVO --database SQLITE_EXISTENTE` produz dry-run estritamente read-only; `--confirm-plan HASH` aplica o plano exato em transação, revalidando fonte e estado atual. O comando não carrega `.env`, não presume banco, não cria arquivo, não migra, não acessa rede nem roda no startup. Exige schema exatamente V9 e histórico contínuo. Relatório separa válidas, não selecionadas por padrão, pendências, conflitos, inserções e inalteradas. Repetição não duplica nem substitui regras. Mudanças de fonte/catálogo/regras invalidam o hash anterior. Pendências não são convertidas automaticamente em válidas quando a origem muda: divergência com registro existente exige revisão.

Contrato local normalizado, conferido com `funix-fase3-regras-importacao-v9.json` (SHA-256 `bcc58f8242825cae68486a61b4cdb40751c80977f0c9c6a3424692a2490da8af`) em SQLite V9 isolado: 77 relações, 74 válidas, três pendências, 16 false e zero conflitos. Evidência em `docs/evidencias/fase3/validacao-fonte-real.json`. O exemplo abaixo permanece exclusivamente estrutural/sintético:

```json
{
  "format": "funix-diagnosis-recommendations-v1",
  "documentId": "2zsjI-nqWr",
  "tableId": "grid-bfhEBGqPTC",
  "rows": [
    {
      "id": "i-EXEMPLO-SINTETICO",
      "diagnosisId": "coda:2zsjI-nqWr:grid-2ANpptuaKz:i-DIAGNOSTICO-SINTETICO",
      "intensity": "leve",
      "serviceId": "coda:2zsjI-nqWr:grid-lhdFxol6x-:i-SERVICO-SINTETICO",
      "dimensionId": "coda:2zsjI-nqWr:grid-7521QzZOVd:i-DIMENSAO-SINTETICA",
      "selectedByDefault": false
    }
  ]
}
```

Exemplo estrutural, não dados para carga. IDs FUNIX seguem `sourceId(tabela,rowId)` da importação anterior; são conferidos contra tabela/documento/tipo, sem associação por nome. Intensidades do arquivo podem vir com capitalização Leve/Moderado/Severo; são normalizadas exclusivamente para os três valores do enum. Seleção padrão precisa ser boolean. O original não é modificado. Se seu formato real divergir, a carga deve parar para adaptar/testar somente a leitura, sem deduzir relações.

Compatibilidade: o importador comercial atualizado aceita V8 **ou** V9 com histórico contínuo e não altera a tabela de recomendações. Continua sem migrar o alvo. O importador anterior mantém seu bloqueio exatamente V8 e não deve ser usado sobre V9. A API V8 também recusa banco futuro V9: eventual recuperação exige a combinação compatível de imagem e banco, não apenas trocar a imagem.

## Fase 4 — aplicação de serviços sugeridos (V10)

Decisão posterior da direção, base `b0995ae5795719f7ebbe853a44f166a7becda65f`: após uma escolha de diagnóstico/intensidade ser persistida, uma peça realmente sem serviços **e** componentes pode receber a composição inicial automaticamente. Abrir/recarregar não gera esse comando; peça vazia já salva oferece aplicação explícita. Com qualquer serviço/componente, somente consulta/aplicação assistida por escolha do operador. Ausência de diagnóstico/intensidade, inclusive Cuidados operacionais sem intensidade, não inventa dados.

`POST /api/atendimentos/:at/diagnosticos/:piece/recomendacoes` usa a sessão, Origin e JSON existentes. Corpo:

```ts
{
  revision: number; scenarioId: string; scenarioRevision: number;
  diagnosisId: string; intensity: 'leve'|'moderado'|'severo';
  mode: 'automatic'|'assisted'; ruleIds?: string[]; idempotencyKey: string
}
```

`automatic` reconsulta todas as regras da combinação e exige ausência de serviços/componentes. Se já houver conteúdo, devolve `notEmpty:true` e nenhuma linha é inserida. `assisted` exige a lista explícita de IDs únicos; inclui somente regras válidas/ativas, autorizadas pela curadoria e cujo serviço ainda não existe na peça. Não cria segunda linha de um serviço existente, mesmo com dimensão diferente; a edição manual continua aceitando repetições conscientes. Regras não disponíveis são reportadas como `NOT_AVAILABLE`; curadoria negada como `CURATION_BLOCKED`; existentes como `ALREADY_PRESENT`. Esses casos não impedem as outras regras elegíveis. Pendências de origem jamais são recuperadas por aproximação.

Transação verifica Atendimento/peça/cenário, revisões e combinação, revalida política/referências, calcula a quantidade de linhas antes de gravar e insere tudo ou nada. Mais de 50 linhas resulta em 422 `RECOMMENDATION_LIMIT`, sem inserção parcial. Novas linhas usam quantidade textual `"1"`, dimensão exata da regra e flags iniciais de `selectedByDefault` **somente no cenário solicitado**; demais cenários começam false. Componentes, peça pai, linhas existentes e suas flags/confirmações não são alterados. Terceiros permanecem sem confirmação até ação explícita de contratação/execução.

Prioridade por IDs estáveis: Montagem → Funilaria → Pintura → Degradê → Alinhamento → Outros. Novas linhas são anexadas nessa ordem; a ordem manual anterior é preservada. Sem decisão inequívoca entre várias dimensões do mesmo serviço ausente, o automático reporta `CHOOSE_DIMENSION` em vez de escolher por nome/ordem; o assistido permite uma escolha explícita por serviço. Escolher uma recomendação opcional significa incluí-la na composição; sua flag inicial continua false, identificada como tal na lista e editável pelo toggle existente.

Retorno `RecommendationApplication`: `{item,scenarioRevision,idempotencyKey,created:[{lineId,ruleId}],skipped:[{ruleId,reason}],notEmpty}`. A confirmação é conferida contra o workspace atual antes de adotar os dados. Resposta perdida/ilegível ou conflito preserva a intenção, bloqueia os controles da operação e exige leitura antes de repetir o mesmo corpo/chave; alterações concorrentes após ACK também impedem adoção silenciosa. Carregar versão salva é uma ação explícita de recuperação.

V10 é estritamente aditiva: `diagnosis_services.recommendation_rule_id` nullable/FK e `recommendation_applications` para recibos por peça/cenário/chave. Mesma chave/corpo retorna o recibo original sem recriar/excluir/habilitar linhas, inclusive se o operador já ajustou ou removeu as sugestões. Mesma chave com outro corpo é conflito. Origem é somente leitura para o cliente: PATCH manual não pode forjá-la; editar uma linha preserva a origem histórica da sua criação. Novos snapshots podem contê-la; versões/PDFs existentes não são recalculados.

Importador comercial atualizado aceita V8/V9/V10; importador de recomendações aceita V9/V10, sempre com histórico contínuo e sem aplicar migrações no alvo. Nenhum catálogo/regra é importado pelo startup ou pela aplicação de serviços. Migração V9→V10 preserva as relações já instaladas. Ferramentas/imagens antigas que recusam o esquema novo exigem banco compatível para rollback.


### PR39 — condições e emissão assíncrona jsreport (decisão vigente)

Esta seção prevalece sobre descrições anteriores de geração síncrona/PDF alternativo e prazo exclusivamente técnico. Detalhes: [PR39_EMISSAO_PDF.md](PR39_EMISSAO_PDF.md).

- `GET /api/parcelamento` retorna `{revision,updatedAt,rates:{tres,seis,nove,doze}}`, percentuais como textos decimais exatos. `PATCH` recebe `{revision,rates}` completo, autenticado, JSON, mesma Origin; revisão obsoleta é 409. Sem taxa por Atendimento/cenário.
- `Scenario.deadline = {mode:'automatic'|'manual', manualDays:number|null}`. `PATCH /api/atendimentos/:at/cenarios/:id` aceita `deadline` junto da revisão existente. Manual exige inteiro positivo seguro; automático exige null. Duplicação não copia a substituição.
- Prévia inclui `snapshot.executionDeadline` e `snapshot.installments`; token cobre esses dados. Ausência de prazo efetivo bloqueia emissão. Prazo manual pode substituir somente sugestão ausente por capacidade; não elimina erros de preço/energia.
- Emissão usa POST/previewToken/idempotencyKey existentes e só retorna 201 após persistir snapshot + PDF + identidade. Sem transação durante HTTP. Número global reservado não é reutilizado; falha pode deixar lacuna. Mesma chave/corpo retorna o mesmo documento; outro corpo é `IDEMPOTENCY_CONFLICT`. Em andamento: 409 `PDF_RENDER_IN_PROGRESS`; executor expirado: `PDF_LEASE_EXPIRED`; recuperar com a mesma solicitação.
- Falhas do gerador: `PDF_NOT_CONFIGURED`, `PDF_CONFIGURATION_INVALID`, `PDF_RENDER_UNAVAILABLE`, `PDF_RENDER_FAILURE`, `PDF_INVALID_RESPONSE`, `PDF_INCOMPLETE`, `PDF_TOO_LARGE`. Não criam versão parcial. Revisão/token divergente continuam bloqueados.
- Snapshot opcionalmente inclui `document:{template,data}` com JSON exato entregue ao jsreport, taxas/resultados racionais e apresentação congelados, prazo efetivo e avisos. Nunca contém conexão/credenciais. Campos opcionais preservam leitura de snapshots históricos schema1.
- GET PDF retorna BLOB original, Content-Type PDF e Content-Disposition com nome amigável UTF-8 congelado. GET não chama jsreport e não cria versão. Versões antigas sem OR não recebem número retroativo.

### PR39 — template fornecido pela direção

`document.data.financeiro.servicos` apresenta `calculation.serviceNet` para a igualdade “Serviços + Componentes = Total” do HTML recebido. `desconto` permanece destacado, sem segunda dedução; detalhamento por peça continua bruto. Nenhum cálculo oficial nem JSON/PDF já congelado é reescrito. Referência e limitações: `docs/PR39_CONFERENCIA_TEMPLATE.md`.

### PR39 — categorias técnicas e pendências PDF

`TechnicalStage.presentation` opcional preserva `stageId`, `stageDimensionId`, `clusterId`, `cluster` e `order`. Categorias são as cinco opções de `shared/stage-clusters.ts`; ausência/valor desconhecido nunca vira Serviços complementares. Configuração antiga é resolvida somente por IDs exatos da referência offline, sem escrita no getter. PATCH antigo sem o objeto preserva metadados existentes.

`BudgetSnapshot.pdfPresentation = {version:"technical-stage-v1",errors:string[]}` identifica pendências que bloqueiam `canEmit` e a confirmação, preservando os valores do motor. Os clusters agrupam etapas por categoria e contexto peça/diagnóstico; rateio racional usa `line.total × energiaEtapa / energiaServiço`. Categorias representam subtotal bruto efetivo; desconto global não é redistribuído. Centavos de apresentação por maiores restos fecham o subtotal de cada diagnóstico, sem alterar parcelamento, total oficial ou snapshots/PDFs existentes. Detalhes: `docs/PR39_AGRUPAMENTO_ETAPAS.md`.

### Prévia real de PDF e histórico por cenário

- `POST /api/atendimentos/:id/orcamentos/previa` permanece o cálculo JSON existente.
- Novo `POST /api/atendimentos/:id/orcamentos/previa-pdf`: JSON `{scenarioId, negotiation, previewToken}`; requer sessão e mesma origem, JSON até 64 KiB. Recalcula e compara o token antes/depois do HTTP ao jsreport. Somente uma configuração emitível é renderizada, pelo mesmo adaptador/template/cliente autenticado, com `meta.id = "PRÉVIA"`. Resposta PDF binária, `inline`, `Cache-Control: no-store`; timeout e limite de 15 MiB existentes. Não reserva OR, não insere tentativas/versões/documentos nem guarda PDF temporário. O cliente conserva apenas um Blob URL, revogado ao fechar/desmontar.
- Confirmação mantém o POST definitivo existente e a mesma chave até obter resultado confirmado. Revalida token, inclusive revisões comerciais, prazo e parcelamento, e persiste PDF/snapshot imutáveis como antes. Resposta perdida ou `PDF_RENDER_IN_PROGRESS` mantém a tentativa recuperável; falha de download depois de gravar oferece somente novo GET do documento original. Voltar de uma prévia não emitida não gera efeitos persistentes.
- GET da lista acrescenta `scenarioId` extraído **do snapshot**, sem depender dos cenários atuais. O frontend agrupa por esse ID, ordena pelo número congelado em `scenarioName` e deriva A/B/C pela sequência de emissões de cada grupo. `sequence`, `label`, OR e PDFs persistidos ficam intactos. Ausência de ID em algum legado não é inferida pela lista atual: documento fica identificado como histórico, sem agrupamento arbitrário. Links por UUID mantidos.
- Nenhuma migração ou mudança de esquema. `executionDeadline` foi movida literalmente para o módulo compartilhado e reexportada pelo backend, permitindo mostrar o prazo efetivo sem duplicar regra financeira.

### Copiloto de voz — interpretação sem aplicação (PR 2)

`POST /api/atendimentos/:id/copiloto/interpretar?scenarioId=:scenarioId`

Autenticação por sessão e `Origin` exata já existentes. Corpo binário completo (não JSON/multipart), `Content-Type` de áudio permitido:
`audio/webm;codecs=opus`, `audio/webm`, `audio/ogg;codecs=opus`, `audio/ogg`, `audio/mp4`. O backend também verifica a assinatura inicial do contêiner. Headers:

- `X-Funix-Audio-Duration-Ms`: duração positiva declarada pelo gravador, até 180000 ms.
- `X-Funix-Voice-Revisions`: JSON `{"composition":N,"configuration":N,"scenario":N}` capturado no início (a ordem das chaves não importa).

Até 12 MiB, upload até 15 s, processamento até 110 s; um processamento por instância e 12 tentativas/minuto. O limite de duração é aplicado pelo gravador e validado como metadado; não há decodificação independente da duração no servidor. O limite de bytes é obrigatório também em transferência chunked. A API Node preserva requestTimeout=15 s e headersTimeout=10 s dos demais endpoints: requestTimeout cobre recebimento, não a duração do processamento após o corpo completo.

Resposta `{requestId, transcription, plan, applied:false}`. Áudio e transcrição não são persistidos pelo app. Envelope, revisões, destino, chave e identificação técnica são construídos pelo backend. Catálogo e composição mínima seguem para a OpenAI; contatos, placas, notas existentes, valores financeiros e outros Atendimentos não seguem. Responses usa `store:false`; políticas de retenção do provedor dependem da conta OpenAI e não são configuradas por este PR.

Erros estruturados com requestId: `VOICE_UNAVAILABLE` (503), `VOICE_AUDIO_FORMAT` (415), `VOICE_AUDIO_TOO_LARGE` (413), `VOICE_INVALID_INPUT` (400), `VOICE_UPLOAD_TIMEOUT` (408), `VOICE_TIMEOUT` (504), `VOICE_BUSY/VOICE_RATE_LIMIT` (429), `VOICE_CONTEXT_STALE` (409), `VOICE_TRANSCRIPTION_FAILED/VOICE_INTERPRETATION_FAILED/VOICE_PROVIDER_UNAVAILABLE/VOICE_MODEL_INVALID/VOICE_MODEL_INCOMPLETE` (502), `VOICE_MODEL_REFUSED` (422). Contexto alterado é distinto de erro de IA e de conflito comercial de gravação. Autenticação/origem/pertencimento mantêm os erros existentes.

Configuração exclusivamente backend: `OPENAI_API_KEY`, `FUNIX_VOICE_TRANSCRIPTION_MODEL=gpt-transcribe`, `FUNIX_VOICE_INTERPRETATION_MODEL=gpt-6.1-terra`. Sem chave: indisponível, nenhuma chamada externa. Nenhum segredo VITE. Não há fallback silencioso de modelo. O Compose existente já injeta runtime.env; não foi modificado. Homologação dos modelos/chave no smartphone e implantação dependem de autorização posterior.

### MVP01 — análise contextual Gmail, somente revisão

Disponível com `GmailAnalysisService` explicitamente configurado. Bootstrap normal
permanece desligado. `FUNIX_GMAIL_ANALYSIS_MODE=synthetic` admite fixture somente em
desenvolvimento; a configuração legada `SYNTHETIC=true` continua aceita sem MODE.
`MODE=real-pilot` exige configuração completa de Gmail/Coda/IA, UUID único e corte de
ativação, inclusive em produção. Modos conflitantes ou configuração incompleta abortam
a inicialização antes do worker. Não existe fallback de credenciais ou de modo.
Nenhum executor é habilitado.

- `GET /api/atualizacoes/analises-gmail?ids=<UUIDs separados por vírgula>`: sessão
  obrigatória; máximo 100 IDs. Sem `ids`, últimas 100 análises; `ids=` retorna vazio.
  Resposta `{enabled,items,scope?}`. `ids=` permite verificar somente o escopo ativo
  (modo, UUID, corte, hash de configuração, validade e autorização) sem conteúdo de e-mail.
  Isso atesta configuração local, não saúde remota de credenciais. Cada item traz estado, tentativas, falha sanitizada,
  próxima tentativa, geração, resultado congelado e proposta relacionada.
- `POST /api/atualizacoes/avisos-gmail/:id/analisar`: sessão, mesma origem e JSON;
  `{revision,snapshotHash,requestId}` do aviso já autorizado. Retorna 202. Idempotente;
  reativa somente falha ou agenda aviso autorizado ainda sem job. Não concede autorização.
- A decisão inicial existente é persistida antes do agendamento. Recuperação detecta
  autorizações/complementações confirmadas sem agendamento. No modo real, somente o
  UUID vinculado e criado/autorizado a partir do corte pode entrar na análise. Gate
  também aplicado em claim, retry, complementação e antes/depois de cada IO.
  `denied` nunca entra na análise. Autorizar outro aviso continua persistindo a decisão,
  mas não cria job; retomada direta fora do piloto retorna 403 `GMAIL_ANALYSIS_NOT_ELIGIBLE`.
- Decisão/complementação da proposta reutilizam os endpoints existentes e suas flags,
  controle de revisão/hash, ator, data e recibo idempotente. Complementação inicia nova
  geração, conserva a anterior e exige nova revisão. Aprovação anterior nunca é sobrescrita.
- Pacotes internos deste fluxo recebem `reviewOnly:true` e `analysisNoticeId` pela
  relação persistida, não por declaração de um produtor. Mantêm o status compatível
  `approved_pending_execution`, apresentado como **proposta aprovada, sem execução**.
  O simulador de execução recusa esses pacotes. O MVP não possui dispatcher.
- Com análise configurada, a listagem de Atualizações agrupa esses pacotes no aviso
  Gmail e os omite da lista independente para não duplicar cards/contagem. Histórico
  permanece consultável no card; snapshots anteriores permanecem no banco.

Schema aditivo opt-in: `gmail_analysis_jobs` (estado/lease/checkpoint),
`gmail_analysis_proposals` (vínculo único por aviso/geração e snapshot imutável com hash),
`gmail_analysis_commands` (recibos), `gmail_analysis_pilot_scope` (vínculo singleton
imutável do piloto, sem segredos). Reinício com outro UUID/corte/conta/contexto/modelo
falha fechado; não há endpoint de rotação/reset de escopo nesta entrega. Não altera a versão global nem a fila de entrega Gmail.
Contrato: `shared/gmail-analysis.ts`. Evidências citam offsets UTF-16 e trecho literal
no assunto/corpo, com origem da conta/mensagem, digest e inventário de anexos. Ausência
é `unknown`; inferências nunca são identificadores de consulta. Contexto conserva
candidatos, conflitos, momento/digest da consulta e seleção humana. Conflito não recebe
vínculo automático. Somente correspondência forte ou escolha humana explícita pode
estabelecer correspondência contextual; isso não aprova reparo ou operação.

Limites: 50 mil caracteres de corpo, 500 de assunto, 16 campos, 40 anexos (somente
metadados), 20 candidatos Coda. Respostas fora do contrato falham fechadas. Adapters
Gmail/Coda fazem somente GET em hosts fixos, sem redirects; provedor IA não recebe
ferramentas. Não há leitura de anexos binários nem arquivamento no Drive.
Detalhes e roteiro: [MVP01_GMAIL_ANALISE_CONTEXTUAL.md](integracoes/MVP01_GMAIL_ANALISE_CONTEXTUAL.md).


Configuração real exclusiva `FUNIX_GMAIL_ANALYSIS_*`: `MODE=real-pilot`,
`PILOT_NOTICE_ID`, `PILOT_ACTIVATED_AT` (ISO UTC canônico com milissegundos),
`GMAIL_ACCOUNT`, `GMAIL_TOKEN`, `CODA_TOKEN`, `CODA_DOC_ID`, `CODA_TABLE_ID`,
`CODA_COLUMNS_JSON`, `CODA_READ_ONLY_CONFIRMED=true`, `OPENAI_API_KEY`, `OPENAI_MODEL`.
O JSON de colunas exige exatamente processId/experienceId/plate/vehicle/partner/budgetId/
budgetVersion, cada qual com ID c-... único e auditado. Ver `.env.example` e o roteiro.

Nenhuma consulta remota é feita no bootstrap/health. Na etapa de fonte do caso
explicitamente elegível e autorizado, o backend verifica o grant via Google tokeninfo
(exige gmail.readonly e recusa escopos de escrita/outros serviços), validade do token e
identidade via Gmail profile antes de buscar a mensagem. Tokens expirados/incorretos
aguardam intervenção sem perder autorização. Não há refresh automático. Coda utiliza
somente GET; privilégios do token/documento devem ser conferidos no provedor, pois a
confirmação de configuração não é uma introspecção remota de permissões. A chave IA
é exclusiva deste fluxo, com modelo explícito, sem ferramentas e `store:false`.
Desabilitar `ENABLED` e reiniciar não apaga jobs, decisões ou escopo.

## V18 — Funil, Conversas e Atendimento autônomos

Esta decisão substitui as restrições anteriores de telefone obrigatório e de não criar ficha por inbound. Especificação, política de ciclo comercial e evidências: [entrega integrada](entregas/FUNIL_CONVERSAS_ATENDIMENTO.md). Contratos tipados em `shared/customer.ts` e `shared/contracts.ts`.

- `AtendimentoInput` aceita `{}` e `references?: {person,contact,vehicle,payer}`, cada grupo com até 100 linhas `{id:string|null,text:string,plate?,fabricationYear?,modelYear?}`. Texto livre não cria cadastro. IDs são selecionados explicitamente e o backend exige o tipo de registro correspondente. Campos primários são derivados no servidor. As duas datas de veículo permanecem independentes. O PATCH exige revisão e conserva atomicamente os vínculos e dados.
- `closed?: boolean` grava/limpa `closed_at` pelo relógio do servidor, somente por ação explícita. `closedAt` é de leitura; rejeição comercial continua exigindo recusa/motivo. A ingestão nunca reabre uma ficha.
- `GET /api/atendimentos` acrescenta `lastContactAt` e `commercialValue: {min,max}|null`, com decimais exatos calculados pelo motor vigente. Edição cadastral não reinicia contato. Negociações salvas usam a prévia oficial; cenários/versões alternativas não são somados e bases incompletas não são apresentadas como completas.
- `GET /api/entity-roles` retorna `items` (relacionamentos) e `segments` (sugestões distintas usadas por entidades ativas). O editor exibe Colaborador para o código histórico `funcionario`. Parceiro e Sócio usam `parceiro` e `socio`, cadastrados na primeira atribuição. Em `registration`, `segment` aceita até 100 caracteres. Omissão preserva o valor e `null` o remove.
- A entidade pode ter nome vazio se mantiver telefone válido após as alterações. Na busca, `displayPhone` é apenas apresentação e não substitui `text`. A remoção ou transferência que deixaria um titular sem nome nem telefone retorna `ENTITY_IDENTITY_REQUIRED` e desfaz a escrita.
- Veículos centrais exigem placa válida e única. A edição por ID e revisão preserva os campos omitidos. No Atendimento, descrição sem placa pode permanecer local, sem criar cadastro central.
- Na V52 e posteriores, a abertura manual por `POST /api/atendimentos` verifica a entidade principal e o contato elegível ao final da transação. Falha com `PRIMARY_CONTACT_REQUIRED` se a identidade não for resolvida. Ao criar vários participantes, envie `makePrincipalEntity: true` em um deles. Para um rascunho novo, `participantKey` agrupa os números até a resolução do ID pelo servidor. O mesmo comando em edição requer ID.
- `GET /api/customer-records?kind=entity|contact|vehicle&q=...`: até 20 sugestões. `POST /api/customer-records` cria cadastro somente por ação explícita; `GET/PATCH /api/customer-records/:id` consulta/edita com revisão. Contato admite `nickname` e associação explícita `entityId`; nenhuma semelhança de nome confirma identidade. Telefone de Contato com histórico não é editado diretamente.
- `GET /api/chat/conversations?skip=...`: até 50 conversas, `commercial: {names:[{name,entityId}],contactId?,atendimentoCount,preview,profilePhoto}`. Apelido explícito precede pessoas dos Atendimentos; ausência gera Sem nome. `unreadCount` é quantidade de inbound ainda não retornado como lido. URL de foto é local/autenticada; credenciais e URL externa ficam no backend.
- `GET/POST/DELETE /api/chat/conversations/:id/atendimentos[/:linkId]` e `POST /context` mantêm o contrato N:N e seus recibos/revisões. O escopo de aliases é calculado no servidor por evidência PN/LID única; clientes não enviam esse escopo. Mudanças de contexto invalidam comandos antigos, inclusive A→B→A.
- `GET /api/atendimentos/:id/conversations` retorna somente contatos associados explicitamente. `POST /api/atendimentos/:id/prepare-conversation`, `{contactIndex,revision}`, prepara contexto de um contato salvo sem enviar. Igualdade textual com canal que já possui histórico exige associação explícita; destinatário/JID/URL nunca é recebido do navegador.
- `GET /api/chat/conversations/:id/profile-photo` devolve JPEG validado ou 404, com cache privado e cache backend positivo/negativo. Indisponibilidade não bloqueia a lista.

Todos esses endpoints de dados exigem a sessão existente; escritas exigem Origin exata e JSON. Inbound continua exigindo relay HMAC/allowlist independente de cookie. Primeiro inbound elegível, mensagem e decisão de criação/reutilização são confirmados juntos. Retries não refazem snapshot nem criam nova ficha. LID sem PN conserva telefone desconhecido; conflitos permanecem bloqueados para leitura/envio. Preparação e recebimento não autorizam mensagem automática; o composer exige ação e confirmação do vendedor, além dos gates de envio.

### Entidades, N telefones e Chat por Contato (V22)

`POST /api/customer-records` e `PATCH /api/customer-records/:entityId` aceitam em Entidade `contacts?: Array<{id?:UUID,text:string,revision?:number}>` (máximo 50). Cadastro e números são transacionais; verifica-se WhatsApp apenas depois do commit. Omissão não remove telefones anteriores. Novo número completo duplicado retorna `409 CONTACT_PHONE_CONFLICT`. Seleção por ID de Contato sem titular é explícita; Contato de outra Entidade retorna `409 CONTACT_OWNER_CONFLICT`. UUIDs/históricos não são fundidos. `GET` de Entidade retorna `contacts`, cada qual com `whatsapp:{state,checkedAt,conversationId}`; estados `incomplete|pending|available|unavailable|conflict`. Indisponibilidade do provedor preserva o cadastro e retorna `pending`.

Nome apresentado na Conversa é o da Entidade explicitamente ligada ao Contato. Não é necessário copiar esse nome para nickname. `references.person` admite várias Entidades no mesmo Atendimento; seus Contatos são obtidos do cadastro. Selecionar Entidades não cria `v20_associations`.

Novas rotas autenticadas:

| Rota | Contrato |
| --- | --- |
| `POST /api/customer-records/:contactId/verify-whatsapp` | `{}`; verifica número salvo, respeita lease/cache/limites, sem enviar |
| `POST /api/customer-records/:contactId/open-chat` | `{}`; revalida e retorna `{conversationId}` opaco; sem Atendimento obrigatório, vínculo ou mensagem automática |
| `GET /api/customer-records/:contactId/chat/:conversationId/messages?page=1&cursor=...` | Mesma projeção de mensagens, token e capacidades do Chat; cursor somente na fonte local já habilitada |
| `POST /api/customer-records/:contactId/chat/:conversationId/message-states` | `{messages:[{messageId,version?}]}`, 1–50; revalida Contato e consulta estados locais |
| `POST /api/customer-records/:contactId/chat/:conversationId/send-text` | `{text,requestId,contextToken,confirmed:true}`; flag existente de envio, Origin e sessão |
| `POST /api/customer-records/:contactId/chat/:conversationId/send-media` | `{kind,mimeType,base64,caption?,requestId,contextToken,confirmed:true}`; gateway/limites/flag existentes de mídia |
| `GET /api/customer-records/:contactId/chat/:conversationId/messages/:messageId/media?page=1` | Mídia validada pelo gateway existente; revalidação antes/depois da consulta e recuperação |

Não se aceita destinatário, JID ou Entidade como autoridade de envio vinda do navegador. O token vincula Contato, revisão, titular, telefone exato, conversa, evidência de verificação e instância. Repetições usam o ledger durável existente por PN, inclusive entre texto e mídia. Conflito ou identidade alterada revoga leitura/envio. Relatório e procedimento DEV: [Entidades, Contatos e WhatsApp](entregas/ENTIDADES_CONTATOS_WHATSAPP.md).

## Produção V1

As rotas abaixo usam a sessão existente. Escritas exigem JSON e a mesma `Origin`. O prefixo é `/api/atendimentos/:at`. [Decisões e validação](PRODUCAO_V1.md)

| Método e sufixo | Contrato |
| --- | --- |
| `GET /experiencia` | Retorna `{experience, atendimentoRevision, deliveryDate, references, budgets}`. `experience` é `null` até o agendamento. Cada orçamento inclui estado, histórico e número da OS quando houver. Uma OS histórica sem ciclo registrado indica `legacyOrder: true`. |
| `POST /agendamento` | Aceita `{budgetIds, parties, scheduledEntry, deliveryDate, expectedAtendimentoRevision, expectedExperienceRevision}`. `parties` exige as referências `customer`, `vehicle` e `payer` da ficha, ou as referências da Experiência existente. A primeira confirmação requer ao menos um orçamento emitido e `expectedExperienceRevision: null`. `scheduledEntry` usa `AAAA-MM-DDTHH:mm` no horário de Brasília e `deliveryDate` é `AAAA-MM-DD` ou `null`. Retorna a consulta atualizada com HTTP 200. |
| `POST /orcamentos/:versao/autorizacao-tecnica` | Aceita `{confirmed: true}`. Requer consentimento da versão na Experiência do Atendimento. Retorna a OS com `experienceId` e HTTP 200, inclusive no reenvio após confirmação. |
| `POST /orcamentos/:versao/rejeicao-tecnica` | Passa de Consentido a Rejeitado. Aceita `{reason}` de 5 a 500 caracteres após aparar espaços. Retorna a consulta atualizada. |
| `POST /orcamentos/:versao/rejeicao-comercial` | Mesmo contrato de motivo. Passa de Negociando a Rejeitado. |
| `POST /orcamentos/:versao/cancelamento` | Preserva a API de cancelamento e os documentos históricos. O novo cancelamento entra no histórico transacional da versão. |
| `POST /orcamentos/:versao/os` | Retorna `409 DIRECT_OS_DISABLED`. Consultas, PDFs e revisões de OS existentes continuam nas rotas anteriores. |

Conflitos de revisão, estado ou referência recebem HTTP 409. Uma versão pertencente a outro Atendimento recebe HTTP 404. Os eventos registram `actorSource: "authenticated-session-confirmation"` e `operatorId: null` sob o modelo de sessão atual.
