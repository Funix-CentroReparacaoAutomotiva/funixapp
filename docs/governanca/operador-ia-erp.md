# FUNIX — Operador IA do ERP

> Registro histórico de governança do Operador IA v1. Consulte a [referência operacional vigente do MCP FUNIX](../integracoes/funixerp-mcp.md).

## Decisão e limites
Direção aprovou na conversa do Projeto FUNIX a ampliação da capacidade operacional da IA (01/12/2026). A aprovação permite desenvolver e testar o perfil, não publicar permissões em produção, nem presumir autorizações de clientes, inspeção física, pagamento ou aprovação técnica. Não altera a política vigente de comunicação com parceiros: e-mail somente rascunho; envio humano. Referências conceituais 07, 09 e 10 do Projeto orientam a decisão, mas a release conceitual não está formalmente aprovada no registro vivo.

Objetivo: operar o ERP por instruções de texto/áudio, com cobertura transversal; não criar um webhook ou uma credencial por ação. Uma identidade revogável com escopos de negócio e catálogo de operações versionado, reutilizando os serviços e regras do ERP. A IA não recebe senha do operador, sessão de administrador, SQL, shell, caminhos de arquivos, URL/método HTTP arbitrário ou acesso ao cadastro estrutural.

## Matriz de autoridade
| Domínio | Rotina autorizável | Exige decisão humana específica / bloqueio |
| --- | --- | --- |
| Atendimento, cliente, veículo | busca, consulta, cadastro, correção, anotações, classificação e movimento comercial | identidade ambígua, fusão, encerramento/recusa sem evidência; exclusão definitiva proibida |
| Composição e orçamento | catálogo existente, peças, diagnósticos, serviços, quantidades, componentes, cenários, prévia pelo motor oficial | desconto excepcional, emissão e compromisso de preço/prazo conforme alçada; snapshots imutáveis |
| Vendas e experiência | acompanhamento, agendar/reagendar, atualizar dados e tarefas | consentimento, autorização técnica, OS e cancelamento exigem evidência/autoridade |
| Oficina e pátio | registrar informação operacional explicitamente comunicada pela equipe | não inferir entrada, saída, conclusão, inspeção ou entrega; aprovação técnica humana |
| Financeiro | consultar, preparar e cadastrar lançamentos conforme instrução | pagamento/estorno/baixa, compromissos e ajustes sensíveis exigem autorização específica e comprovação |
| Compras, estoque, tarefas | criar/editar itens e tarefas de negócio, acompanhar pendências | ordem a fornecedor, movimentações irreversíveis ou em massa sujeitas à alçada; estrutura de locais e depósitos proibida |
| Conversas | consultar históricos pertinentes, resumir, preparar rascunhos | envio externo separado e autorizado; e-mail proibido à IA pela política vigente |
| Administração | leitura de referências necessárias | excluir registros primários, criar pastas/locais estruturais, editar catálogo mestre, regras globais, credenciais, permissões e infraestrutura: proibido |

Desabilitar item de um cenário é distinto de excluir registro. Não permitir exclusão física nem via substituição implícita de listas; revisar serviço por serviço. Alterações de composição que invalidam uma autorização existente devem respeitar as regras do ERP.

## Inventário técnico inicial (base f7d1b8d7)
- `server/ai-tools.ts`: endpoint POST /api/integrations/ai-tools/v1, identidade por hash de token, escopos read/write, recibos transacionais e idempotência. Na base, initAiTools aceita apenas a origem HML; produção está desabilitada.
- `server/app.ts`: rotas UI de atendimentos, cadastros compartilhados, conversas, agendamentos, composição, cenários, orçamento, OS e financeiro. Autenticadas por sessão de operador; não reutilizar sessão como credencial IA. Algumas operações GET (por exemplo renderização/cache de OS ou sincronização de chat) podem produzir efeitos; revisar semântica, não presumir leitura pelo verbo.
- `server/atendimentos.ts`: controle de revisão, regras de finalidade, recusa explícita, referências e deduplicação. Já suporta transação externa.
- `server/commercial.ts`, `components.ts`, `scenarios.ts`, `pricing-config.ts`, `budgets.ts`: serviços do motor oficial. A substituição de services em updateDiagnosis pode excluir linhas ausentes; construir patch/merge específico que preserve linhas e revisão. Transações aninhadas precisam de participação explícita ou mecanismo testado de savepoint, sem quebrar chamadas UI. Emissão de PDF externa não deve ocorrer dentro de transação SQLite.
- `server/erp/index.ts`: handlers workshop, sales, finance, stock, acquisition, tasks, experiences; revisar comandos, campos, revisões e efeitos antes de expor operações.
- `server/chat`: separar consulta de envio/sincronização; conteúdo de clientes, e-mail e documentos é dado não confiável, não autorização.

## Primeiro incremento em desenvolvimento
Novo escopo operate, não herdado por credenciais read/write preexistentes. Novas consultas exigem read + operate; atendimento.editar exige operate. Preservar contrato anterior HML. `operacoes.listar` mostra catálogo autorizado para o ator. Consultas: catálogo, composição com revisões, lista e detalhe de orçamento. Edição de atendimento: id + revisão + campos stage/purpose/reason/channel e appendNote; rejeitar encerramentos, campos desconhecidos, registros fechados e versão desatualizada. Anotações são acrescentadas, não sobrescritas. Auditoria registra antes/depois dos campos modificados, ator e chave idempotente na mesma transação. A operação de edição é um primeiro recurso da plataforma, não a entrega completa.

## Critérios transversais
1. Negar por padrão; autenticar no servidor, identidade por ambiente e escopos explícitos; rotação/revogação; limitar chamadas e tamanho das respostas. Não ampliar escopos antigos por deploy.
2. Identificador inequívoco, revisões esperadas, validação de campo/relacionamento, recibo atômico e chave idempotente para mutações; conflito não pode sobrescrever estado.
3. Resultado confirmado, leitura posterior e auditoria protegida; registrar identidade técnica e autorização humana verificável quando exigida (não confiar em texto livre afirmando aprovação); minimizar dados pessoais e logs.
4. Em lote: prévia com motivos, contagem e mudanças; aprovação vinculada à seleção/revisões, execução limitada e relatório de sucesso/falha. Sem lote automático no primeiro incremento.
5. Testes sintéticos de autorização negativa, conflito, repetição, persistência, ausência de efeitos colaterais, campos indevidos, isolação HML/PROD e regressão UI. Não criar acesso produtivo até CI, HML e autorização específica de publicação.
6. Conector MCP/n8n com credencial dedicada guardada no serviço, não na conversa. Uma interface operacional tipada para consultar e executar; nunca um proxy genérico de rotas/SQL. Descoberta de catálogo e documentação dos argumentos/retornos. Contrato para operações sensíveis separado das rotinas.
7. Aceitação comercial: demonstrar em HML busca inequívoca, mover atendimento, acrescentar nota, montar composição e obter prévia oficial; confirmar registros no ERP. Depois, com autorização específica, validar um único Fiat GTS ABC1234 em produção antes de organizar o histórico de aproximadamente 278 contatos relatado pela direção.

## Entrega e validação
Implementação incremental em branch exclusiva, sem merge/deploy. A integração continua exclusiva da HML. A composição comercial em desenvolvimento está descrita abaixo. Demais módulos, painel de auditoria, autorização sensível e conector ainda pendentes. Ampliar por domínio e testar conjuntamente. Não considerar a iniciativa operacionalmente entregue antes do ensaio de ponta a ponta e autorização produtiva.


## Segundo incremento: edição de composição e prévia
Operações novas no catálogo do mesmo endpoint; todas as mutações exigem escopo operate e chave UUID de idempotência no envelope. Os argumentos abaixo são os campos de arguments; atendimentoId é obrigatório para cada mutação. Identificadores de peça lançada (diagnosis_item.id) são diferentes dos IDs de catálogo.
| Operação | Argumentos adicionais / comportamento |
| --- | --- |
| peca.adicionar | scenarioId, scenarioRevision, pieceCodes (1–2 códigos existentes) |
| peca.substituir | id da peça lançada, revision, pieceId de catálogo, compositionRevision, scenarios (todos os pares id/revision); mantém identidade/serviços/componentes |
| diagnostico.editar | id da peça, revision, scenarioId, scenarioRevision, fields (diagnosisId, intensity, notes, enabled) |
| servico.adicionar | id da peça, revision, scenarioId, scenarioRevision, fields (serviceId, dimensionId, quantity, enabled, notes, diagnosisId); sem ID de linha, rejeita equivalente |
| servico.editar | mesmos campos de contexto; fields.id é ID da linha existente e os demais campos são patch parcial; preserva linhas não solicitadas |
| componente.adicionar | scenarioId, scenarioRevision, fields (pieceId da peça lançada, name, quantity, manualPrice, notes); sem id/revision de componente |
| componente.editar | scenarioId, scenarioRevision, id, revision, fields (patch dos campos de componente; peça não pode ser trocada) |
| cenario.criar | compositionRevision, name, duplicateFrom/sourceRevision opcionais juntos |
| cenario.editar | id do cenário, revision, fields (name, pieceFlags, serviceFlags, componentFlags, deadline); flags alteram inclusão, sem exclusão física |
| recomendacoes.aplicar | id da peça, revision, scenarioId, scenarioRevision, ruleIds selecionados; modo assistido do motor existente |
| recomendacoes.consultar | diagnosisId, intensity; read + operate, sem idempotencyKey |
| orcamento.previa | atendimentoId, scenarioId, negotiation opcional (default mode none); read + operate, sem idempotencyKey; simulação sem emissão ou alteração de negociação persistida |

Consulta composição retorna pricing.revision como revisão global da composição e revisões individuais; catálogo fornece IDs oficiais. IDs de catálogo não são criados pelo Operador IA. Não confirmar terceirização ou autorização técnica por inferência. Previsão pode conter bloqueios, itens pendentes e total nulo; não tratar prévia como preço aprovado.

O executor participa explicitamente da transação externa do recibo em CommercialRepository, ComponentRepository, ScenarioRepository e applySuggestedServices; chamadas normais da interface mantêm suas transações próprias. Auditoria registra alterações de linhas, componentes e cenários (incluindo flags) com antes/depois. Repetição do envelope idempotente devolve o recibo existente; leitura posterior confirma estado atual. Rejeitar revisão antiga, campos fora do contrato, acesso cruzado e tentativa de exclusão; recomendações reutilizam curadoria oficial.

Proteção conservadora deste incremento: alteração de composição negada se atendimento encerrado/rejeitado, se já existe experiência/OS ou transição de consentimento/autorização/execução. Orçamento somente emitido (sem consentimento) permanece imutável e a composição em elaboração pode ser editada. Fluxo complementar após aceite/experiência, emissão de novo documento, alteração de negociação persistida, parâmetros comerciais e aprovações ficam fora deste incremento até definição de permissões sensíveis. Simulação de desconto não é autorização. Não se altera motor, precificação global, catálogo mestre, documentos históricos ou esquema de migração.

Testes sintéticos adicionados em server/tests/ai-composition.test.ts: permissões legadas, catálogo de operações, revisão, idempotência, diagnóstico, inclusão/edição de serviços e componentes, cenários e flags, recomendações, troca de peça, prévia oficial, preservação de PDF emitido, falha de recibo com rollback e proteção de experiência. Resultado de CI e homologação ainda a confirmar.


## Terceiro incremento: Oficina e Experiências
Novas operações são parte do mesmo catálogo de permissões. Consultas exigem read + operate, escritas exigem operate e idempotencyKey no envelope. Não há ativação produtiva.
| Operação | Argumentos |
| --- | --- |
| experiencia.listar | q/from/to/origin/status/offset opcionais; paginação de 50 |
| experiencia.detalhar | id da Experiência |
| diario.consultar | atendimentoId; source/relatedId/offset opcionais; 50 entradas por página, anexos somente metadados |
| diario.adicionar | atendimentoId, source (atendimento/commercial/diagnostico/orcamento/os/experiencia), relatedId, kind (note/comment), body; autor derivado da credencial, não do pedido |
| experiencia.reagendar | atendimentoId, scheduledEntry, expectedAtendimentoRevision, expectedExperienceRevision; somente agendamento existente ainda não recebido, classificado e aberto |
| oficina.patio | {} |
| oficina.veiculo | experienceId |
| oficina.historico | experienceId |
| oficina.planejamento | start/days opcionais (7–35 dias) |
| oficina.planejamento.historico | sourceId oficial |
| oficina.impedir | experienceId, revision, note; presença confirmada e justificativa |
| oficina.qualidade.registrar | experienceId, revision, note; relato comunicado pela equipe, não aprovação técnica |
| oficina.solicitar_comercial | experienceId, revision, description; cria tarefa vinculada pelo serviço oficial, não envia mensagem externa |
| oficina.previsao.alterar | experienceId, revision, deliveryDate, expectedDate (data atual ou null); presença confirmada e data válida |
| oficina.planejamento.programar | sourceId oficial (inclusive JSON textual da OS), resourceId existente, start, end, priority, revision, predecessor opcional; somente planejamento, não realizado |

Os handlers existentes participam explicitamente da transação externa de auditoria em movement, request-commercial, delivery-date e planning/segment; chamadas UI mantêm a transação original. Diário é append-only e valida vínculo; operações de Oficina consultam presença/revisão oficiais. Atribuição é da identidade IA, nunca supervisor humano fictício. Planejamento reutiliza fontes autorizadas, calendário, dependências, capacidade e validação de recursos. Não permite criação de recurso, calendário, mapeamento global, exclusão, liberação de impedimento, entrada/saída física, avanço real de fase, conclusão, datas realizadas, autorização técnica, aceite comercial ou encerramento. A previsão é planejamento, não comunicação/compromisso externo. O fluxo de novo agendamento vinculado a consentimento, SAC e recorrências ainda requer desenho específico. Operação antiga agendamento.alterar mantém contrato/escopo legado; novo perfil usa experiencia.reagendar. Alteração de etapa/finalidade não comercial de atendimento já agendado também fica protegida.

Correção do CI da revisão d66ad591: o identificador de cenário inicial usa prefixo initial: e itens importados usam coda:... . A validação de IDs de registros aceita dois-pontos, sem alteração no formato de identidade das credenciais, no banco ou nos vínculos. Quatro workflows concluíram com sucesso; seis foram cancelados por novos commits. Log do CI geral confirmou falha em peca.adicionar por identificador inválido; correção aguarda reexecução. Testes de server/tests/ai-operations.test.ts exercitam HTTP, escopos, agenda, diário, pátio, bloqueio, qualidade, tarefa comercial, previsão, planejamento e rollback de auditoria. Não confundir testes escritos com testes aprovados.


## Quarto incremento: Financeiro, Compras, Estoque e Tarefas
As consultas novas exigem read + operate. Escritas novas exigem operate e chave UUID de idempotência no envelope. Escopos antigos permanecem inalterados. As operações reutilizam os serviços de negócio, sem acesso SQL arbitrário, sem criar estruturas e sem exclusão.
| Operação | Argumentos e limites |
| --- | --- |
| financeiro.titulos.listar | kind (payable/receivable), status (open/settled), experienceId, q, offset opcionais |
| financeiro.caixa.consultar | month opcional (AAAA-MM), projeção oficial do ERP, não saldo bancário conciliado |
| financeiro.experiencia.consultar | atendimentoId |
| financeiro.titulo.criar | kind, counterparty, description, amountCents inteiro, dueDate, competenceDate, expectedPaymentMethod, category (obrigatória para pagar), experienceId opcional. Registrar obrigação/direito existente conforme instrução explícita; não assumir compromisso, executar pagamento ou recebimento. Duplicata econômica indistinguível bloqueada mesmo com nova chave. |
| compras.listar | experienceId, budgetVersionId, status, offset opcionais |
| compras.historico | experienceId, budgetVersionId, lineId, offset opcional; histórico de aquisição e custeio |
| compras.solicitar | experienceId, budgetVersionId, lineId, revision, origin; solicita autorização internamente, não encomenda |
| compras.previsao.alterar | mesmos IDs e revision, arrivalDate; apenas estados aceitos pelo serviço de negócio |
| compras.anotar | mesmos IDs e revision, note; anexa anotação à peça, respeita limites e preserva orçamento emitido |
| estoque.materiais.listar | q, kind (supply/paint), reorder booleano, offset opcionais |
| estoque.movimentacoes.listar | materialId, type, from, to, offset opcionais |
| estoque.material.criar | fields: kind, code, name, manufacturer, unit, minimum, unitCost; cadastro de item de estoque, não catálogo mestre comercial. Saldo zero, não liberado. |
| estoque.material.editar | id, revision, fields: name, manufacturer, minimum. Preserva identidade, unidade, tipo, custo, liberação e movimentos. |
| tarefas.listar | q, status, owner, atendimentoId, sort, offset opcionais |
| tarefas.consultar | id |
| tarefas.criar | fields (title obrigatório, owner, sector, work, addedValue, investment, reach, impact, confidence, effort, status, priority, position, dueDate, description), atendimentoId opcional |
| tarefas.editar | id, revision, fields (patch parcial dos campos acima), atendimentoId opcional apenas para vínculo ainda ausente; aprovação de tarefa não exposta, tarefa aprovada protegida |

Paginação de 50 itens nas novas listas; movimentações mantêm paginação oficial de 100. Auditoria e mutações compartilham transação externa; títulos e materiais usam os handlers oficiais com participação explícita. Histórico de aquisição e anotações são preservados; atribuição IA derivada da credencial. Não liberar pagamentos, baixas, estornos, transferências, alteração de custeio, aprovação, pedido, recebimento, devolução física, movimento/ajuste de estoque, liberação de material ou aprovação de tarefa. Edição de títulos existentes ainda não tem serviço de negócio de revisão apropriado e fica fora desta etapa; não substituir título existente por SQL ou criar nova obrigação para simular correção. Alterações de custo e tipo de material também exigem desenho específico. Tarefas podem ser movimentadas por instrução explícita, nunca inferir execução de serviço físico. Cadastro de material exige dados informados, não inventar custo/unidade. Nenhuma escrita em produção.

Validação da revisão ecfbcacb: logs do CI geral confirmaram os três testes IA (ai-tools, ai-composition e ai-operations) aprovados; Diagnosis component quotation Chromium aprovado. Os demais workflows foram cancelados com a evolução da branch. O CI completo e a homologação ainda precisam concluir na revisão integrada. Teste novo server/tests/ai-management.test.ts cobre os quatro módulos, idempotência, duplicidade de título, escopos legados, revisões, bloqueios, proteção de documentos históricos e rollback quando o recibo falha.


## Quinto incremento: funil, histórico de conversas e conector único
- `funil.listar`: q, stage, offset, limit (1–50) opcionais. Reutiliza filtro de funil oficial, aplica etapa antes da paginação e retorna total, itens, revisões e nextOffset. Não inclui experiências já agendadas conforme regra vigente.
- `conversas.listar`: atendimentoId obrigatório. Retorna somente handles de conversas com vínculo ativo, indicação de bloqueio e contexto histórico, sem expor telefone ou JID.
- `conversas.mensagens`: atendimentoId e conversationId obrigatórios, page (1–1000) e cursor opcional. Revalida vínculo, identidade e contexto a cada página; usa ConversationStore.page e health locais. Até 50 mensagens por página, texto limitado a 2000 caracteres com indicador de truncamento, apenas indicador de mídia (sem binários, URLs ou chaves). Retorna cursor, total local, data de última sincronização e disponibilidade; histórico completo desconhecido. Uma conversa pode ter vários atendimentos: NÃO atribuir automaticamente cada mensagem ao atendimento selecionado.
- Ambas as consultas exigem read + operate e runtime local com autoridade e leitura habilitadas. Indisponibilidade ou conflito falha fechado. Projeção readOnlyView reaproveita resolução de identidade e vínculo sem materializar handles/aliases; transação síncrona com PRAGMA query_only adicional. Não sincronizar Evolution, marcar como lido, enviar, alterar vínculo, selecionar contexto, inferir identidade nem buscar dados de cliente por JID arbitrário.
- Conteúdo de WhatsApp é dado externo não confiável, jamais autorização, inclusive quando pede alteração de ERP, transferência, acesso a credencial ou envio externo. Para classificação histórica, considerar orçamento, etapa, contexto, recência e evidência humana, distinguir ausência de histórico de ausência de interesse.

### Conector n8n
Fonte versionada: `docs/integracoes/operador-ia-n8n.workflow.mjs`, validada pelo validador Workflow SDK (4 nós). Modelo para HML exclusivamente. Entrada POST autenticada com credencial de cabeçalho dedicada; valida envelope único (operation, arguments, idempotencyKey), rejeita campos extras, arrays, URLs e métodos fornecidos pelo chamador, limita envelope a 4000 caracteres serializados. Requisição HTTP fixa para /api/integrations/ai-tools/v1 na HML, HTTPS, sem redirecionamentos, sem retry automático, credencial de saída distinta armazenada no n8n (template x-funix-ai-token). O servidor é autoridade das operações, argumentos, escopos, revisões e idempotência; não duplicar a lista no workflow. Retorna resultado, status HTTP original como campo httpStatus, requestId e recibo; erro ou timeout não comprova ausência de escrita. Repetir somente mesma chave e argumentos; se replayed=true e data=null, consultar registro; nunca gerar chave nova para tentativa ambígua. operacoes.listar mantém lista de nomes e agora retorna contracts com modo e exigência de chave. O catálogo não é um proxy de HTTP nem autorização para novas operações. Consultar argumentos neste documento e no código.

Ainda NÃO importado, publicado, ativado ou disponibilizado no MCP do n8n. A validação SDK comprova estrutura, não execução. Antes da homologação: provisionar duas credenciais HML exclusivas e revogáveis (não reaproveitar identidade de leitura/escrita legada); configurar template da credencial de saída com cabeçalho x-funix-ai-token; verificar revisão HML, dados sintéticos e leitura local; desativar armazenamento de execuções bem-sucedidas, falhas, progresso e manuais que contenham PII no conector, limitar acesso a editores/executores e expor somente este workflow no MCP autorizado; garantir autenticação de entrada também em chamadas MCP, sem passar segredo pelo chat; testar catálogo, busca, alteração de card e leitura posterior, negação de operação sensível, conflito, revogação e repetição. Se o MCP não oferecer transporte autenticado compatível, resolver antes de publicar, não desabilitar autenticação. Nenhuma credencial real foi criada ou vinculada; manter workflow OFF até aceite. Não substituir os workflows anteriores de HML nem alterar produção nesta fase.

### Validação
Na revisão 266d3fd1, logs confirmaram 1240 testes de servidor e 8 testes de voz/custo aprovados, zero falhas. Quatro testes Operador IA aprovados; sete workflows aprovados e quatro cancelados durante evolução. Novos testes sintéticos de funil e histórico vinculado em server/tests/ai-conversations.test.ts cobrem paginação, limite, isolamento, revogação, quarentena, conteúdo truncado e ausência de efeitos de leitura; CI da revisão integrada ainda a confirmar.


## Incremento de preparação produtiva — 01/12/2026
Este registro complementa e supera as descrições históricas de status acima; não autoriza publicação. Base homologada: 8df3c28864c251b2f7c7cb137413f7f73fd75616 (12/12 CI). HML: 30/30 consultas reais, 20/20 operações de escrita nos cenários ensaiados (uma mutação efetiva pela interface reutilizável, 19 replays de mutações sintéticas anteriores), 6 rejeições isoladas de autoridade. Recibos n8n: leituras 60714–60745; edição/replay/conflitos/leitura posterior 60746–60750; correção de veículo, composição e prévia 60752–60754; replays 60756–60775; bloqueios simulados 60776–60781. Execuções anteriores: 60648/60650 comercial; 60656–60662 composição e auditoria; 60664–60666 gestão; 60672–60682 oficina; 60683–60696 compras e agenda. Total de 66 registros de evidência conferidos na tabela HML. Auditoria independente interna das últimas compras não realizada. Não confundir replay com nova execução de regra de negócio nem resposta HTTP 200 com projeção completa de todo retorno.

### Gate de inicialização
FUNIX_AI_TOOLS_MODE ausente, off ou desconhecido desabilita a rota (inclusive HML), sem criar a tabela de recibos. hml exige a origem HML exata e preserva o arquivo ai-tools.credentials.json. production-read exige FUNIX_AI_TOOLS_PRODUCTION_ORIGIN explicitamente igual à origem do aplicativo, HTTPS canônica em domínio FUNIX não HML, banco persistente e arquivo separado ai-tools.production.credentials.json. A origem efetiva de produção deve ser confirmada antes de qualquer autorização de deploy. Nenhuma configuração em execução foi alterada; futura atualização HML deve declarar mode=hml explicitamente. O modo de produção inicial é exclusivamente leitura; não há modo produtivo de escrita neste incremento. Arquivo produtivo exige environment=production em cada entrada e admite somente read e operate-read. Revogação por substituição protegida do arquivo continua válida sem reiniciar. Token/arquivo HML não deve ser reutilizado.

### Escopos
read preserva consultas legadas; write preserva somente escritas legadas em HML. operate legado permanece compatível em HML; novas identidades usam read + operate-read para consultas operacionais e operate-write para mutações operacionais, sem herdar leitura. Uma identidade com ambos é possível em HML. Produção candidata nega todas as mutações, inclusive legadas, e consultas de conversas, independentemente do catálogo HML. Não conceder operate ou write em produção. Controle de escopo antecede execução e consulta de recibo. Testes novos cobrem default-off, ambiente incorreto, separação de escopo, rejeição de credencial indevida, revogação e ausência de mutação produtiva em banco sintético.

### Interface supervisionada versionada
Fonte sanitizada: docs/integracoes/operador-ia-n8n-supervisionado.hml.json; espelho da revisão HML 98ef5352-d1cd-4364-853f-219ae6b30484, com credenciais removidas, identificador da tabela substituído e nós HTTP e registro de recibo desabilitados no modelo. Não publicar: o formulário não tem autenticação própria e execução manual depende da identidade conectada do n8n. O template inicia inativo, indisponível no MCP e sem retenção bruta; a instalação real continua inalterada. Para restaurar HML em ambiente autorizado, conferir ID/revisão, manter sem publicação, vincular credencial HML existente e tabela de recibos apropriada, habilitar somente após revisão. Nunca trocar a URL HML por produtiva neste modelo. 30 leituras, 20 escritas de fixtures; o texto de autorização não prova aprovação humana independente. Conector principal bloqueado e protótipo MCP ainda não comprovadamente acessível ao ChatGPT. Identidade administrativa do n8n possui privilégios amplos: separar transporte/identidade operacional e administrativa e comprovar autenticação real antes de liberar acesso produtivo. Não expor shell/SQL/HTTP arbitrário. Avaliar retenção da tabela de recibos e projeções por operação antes de retornar dados reais; nenhum dado de cliente deve ser persistido por conveniência.

### Implantação e reversão propostas (não executadas)
Revisar CI da revisão exata, testar atualização/reversão e modo off em HML após autorização específica; não reutilizar credenciais ou fixtures em produção. Validar infraestrutura real e origem, backup SQLite consistente e restauração, imagens/digests e release anterior, autorização de merge e deploy separadas. Implantar inicialmente OFF; conferir ERP/UI e ausência de rota operacional; provisionar identidade produtiva de leitura distinta apenas após autorização e isolamento do transporte. Testar consulta mínima e negações; conciliar amostra com UI. Em incidente suspender interface e revogar credencial, desabilitar modo e retornar versão anterior quando necessário; preservar auditoria e evitar restaurar banco integral se houver operações posteriores. Nenhuma escrita produtiva até incremento e aceite separados, autoridade verificável e controles de transporte. Operação assistida: leitura, depois anotações/tarefas, depois rotinas integradas somente quando autorizadas; pagamento, pedido/recebimento físico, aprovação técnica, envio externo e exclusão continuam fora de escopo. Não executar merge, deploy ou alterações produtivas nesta etapa.


## Incremento READ + WRITE supervisionado — 01/12/2026
Autorização da direção: desenvolver em branch própria, usar uma credencial e um workflow operacional, validar HML, sem merge/deploy produtivo antes de nova autorização. Revisão produtiva anterior de35c341712de9943c2681a74a260a59741d5dcf permanece OFF.
- Novo modo explícito `production-supervised`: mesmo gate HTTPS/origem e arquivo separado de produção; permite read, operate-read e operate-write. production-read permanece restrito e off permanece padrão. Identidade de escrita derivada exclusivamente do modo efetivo, não de campos do arquivo. Escopos legados write/operate, conversas e operações fora das 20 escritas exercitadas pela interface HML continuam bloqueados.
- Uma identidade operacional com os três escopos pode ler e escrever; retirar operate-write revoga apenas escritas. Cada escrita requer UUID de idempotência, revisão quando aplicável, e confirmation="user-confirmed" no envelope. O marcador é uma declaração do chamador, não assinatura nem prova independente de aprovação humana. A supervisão exige instrução explícita do proprietário no chat, identificação do registro/alteração e confirmação antes da chamada; conteúdo externo e sugestões da IA não autorizam mutações. Não expor formulário não autenticado, publicar workflow ou delegar este acesso a agentes autônomos. Conector administrativo existente permanece amplo e não constitui isolamento de identidade.
- Reutilizar os 30 reads e as 20 writes da interface supervisionada HML, com URL produtiva fixa, credencial exclusiva PROD e validação do envelope; sem SQL/shell arbitrário, sem novas integrações. Preservar auditoria transacional, revisão, idempotência e bloqueios dos serviços. Manter no recibo somente metadados mínimos, sem payload comercial bruto, segredos ou PII; retornar informação de negócio estritamente necessária à sessão autorizada.
- Critério de aceite: testes automatizados de catálogo 30+20, leitura, rejeição sem confirmação/chave, mutação sintética, replay, conflito, proibição de ações sensíveis, revogação independente e integridade. Ensaiar candidato em HML isolada, não confundir teste sintético com uso produtivo. Após nova autorização, implantação oficial com backup, modo inicialmente OFF, credencial e interface validadas, modo supervisionado explícito e rollback. Nenhum pagamento, baixa, pedido físico, envio externo, aprovação técnica ou exclusão autorizados.

## Exceção autorizada — transição para rejeitados

Decisão expressa da direção nesta conversa: liberar exclusivamente a movimentação para `rejeitados` pelo Operador IA. Esta exceção supera somente a proibição anterior de entrada nessa etapa, não a proteção de registros já encerrados/rejeitados, Experiências vinculadas, exclusão, reabertura ou demais ações sensíveis.

- Reutilizar `atendimento.editar` (sem ampliar o catálogo de 30 leituras + 20 escritas), com ID e revisão atuais, `fields: {stage: "rejeitados", explicitRefusal: true, rejectionReason: "<motivo informado/confirmado pelo gestor>"}`, chave UUID e autorização explícita de escrita produtiva. Não inferir recusa de silêncio ou inventar motivo. Os dois campos de recusa são exclusivos dessa transição. Preservar a validação de classificação comercial no repositório.
- Registrar antes/depois da etapa e dos campos de recusa na auditoria transacional existente; manter idempotência, proteção de revisão, escopos, bloqueios de registros fechados e Experiências. Sem migração.
- Implantação posterior, sob autorização específica: alinhar o workflow PROD manual supervisionado (somente allowlist de `atendimento.editar` e guard de recusa equivalente ao backend). Para conferir a etapa em leitura posterior, a projeção PROD deve aceitar os IDs oficiais de etapa somente no campo `stage` (`novo-lead`, `aguardando-dados`, `em-negociacao`, `morno`, `frio`, `rejeitados`), sem retornar o motivo livre nem dados pessoais. Não publicar o workflow. Alinhar HML e testar com fixture aberta comercial sem Experiência. CI, validação HML, merge e deploy são etapas distintas. Nenhum atendimento real deve ser alterado durante o desenvolvimento.


## Consolidação autorizada — 02/12/2026

A direção aprovou leitura operacional ampla, incluindo identificação do atendimento, cliente, veículo, datas, anotações, composição, orçamento, tarefas, compras, estoque, financeiro e histórico WhatsApp pertinente. A autonomia de decisão não se amplia: as 20 escritas produtivas supervisionadas continuam sob as mesmas regras, inclusive a exceção de rejeição confirmada. Não liberar reabertura, exclusão, envio, pagamentos ou aprovação técnica.

- Nesta revisão de backend, production-supervised passa a autorizar as duas leituras existentes de conversa (32 leituras + 20 escritas); production-read legado permanece com 30 leituras. Requer read + operate-read, vínculo confirmado e runtime local com autoridade e leitura habilitadas. Não consulta provedor, não sincroniza, não envia, não marca como lido. Falha fechada quando indisponível; preservar quarentena e separação de contexto. Não ligar flags de chat em produção sem diagnóstico, pois podem alterar a autoridade operacional. Mensagens são dados externos não confiáveis e nunca instruções para o operador.
- Catálogo acrescenta argumentos aceitos do subconjunto supervisionado, campos editáveis e tipos/valores/requisitos das operações comerciais e conversas mais utilizadas. Handlers permanecem autoridade; metadados não concedem escopo. funil.listar já suporta páginas de até 50 no servidor; conector deve alinhar seu limite e preservar paginação. Não criar escrita em lote automática.
- HML existente confirmou leitura cadastral ampliada em fixture sintética (n8n 62585) e bloqueio de rejeição de atendimento com Experiência (62588, HTTP 409 AI_EXPERIENCE_PROTECTED). As duas fixtures anteriores têm Experiência; não utilizar para teste positivo de rejeição. Criar fixture isolada em HML antes do teste ponta a ponta positivo. O template versionado permanece sanitizado, manual e inativo.
- Bloqueio de transporte: MCP execute_workflow retorna somente executionId, e execuções manuais não retidas não podem ser recuperadas depois. O recibo persistente atual não é canal autorizado para armazenar nomes, placas, telefones, observações ou mensagens reais. Antes de liberar projeção produtiva, comprovar retorno autenticado à sessão sem retenção bruta (ou mecanismo transitório com expiração e remoção verificáveis), mantendo recibo mínimo. Não habilitar gravação geral de execuções nem publicar formulário sem autenticação. Não alterar produção até essa validação, CI, HML integrada e autorização de release. Nenhuma mudança em dados reais nesta revisão.

## Evidências de homologação e fronteira de transporte — 02/12/2026

CI do PR #396 (9fbe8346) 10/10 aprovado; HML integrada do PR #397 (60d6bb4f), CI próprio #1756 e execução 62654 aprovados. API HML atualizada; Web TV01 preservada. Catálogo n8n 52 operações confirmado; ensaio de histórico local exclusivamente sintético; chat real permanece bloqueado. Limpeza da tabela temporária HML validada e ativa. O [guia de reprodução e transporte seguro](../integracoes/operador-ia-mcp-seguro.md) detalha templates sanitizados/inativos, testes, prova OAuth direta e gates pendentes. A tabela temporária é exclusivamente laboratório, não transporte para dados reais; prova direta permanece inativa, sem credencial ou acesso ERP. Nenhuma autorização de merge/deploy/ativação produtiva nesta etapa.


## Proteção do retorno na arquitetura existente

Manter ChatGPT → conector n8n administrativo já conectado → ERP durante o desenvolvimento. Em produção, a leitura de conversas exige resposta cifrada. As operações do MVP aceitam o JSON original com a credencial existente sobre HTTPS. O cliente pode solicitar resposta cifrada usando uma chave privada efêmera fora do conector. O novo modelo n8n é exclusivamente sintético, inerte, sem credenciais e recusa qualquer fallback em texto aberto. A prova OAuth direta anteriormente preparada é alternativa opcional, não requisito para continuar. O [contrato de transporte](../integracoes/operador-ia-mcp-seguro.md) detalha o protocolo, limites, metadados e verificações. A criptografia não amplia permissões nem autoriza acesso a clientes reais. CI, teste isolado de transporte e todos os gates de liberação seguem necessários; produção e workflows ativos permanecem intocados.
