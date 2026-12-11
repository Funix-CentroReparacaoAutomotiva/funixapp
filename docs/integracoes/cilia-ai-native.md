# Importador Cilia no backend — Issue #481

A Central de Validação usa o serviço de aplicação em `server/cilia-central.ts`. A rota HTTP autentica a sessão, valida a origem e o formato da requisição, limita o tamanho e a concorrência e converte o Base64 em bytes. O serviço recebe os mesmos dados de revisão que a tela e consulta diretamente os repositórios do ERP. Uma nova fonte pode fornecer os bytes sem upload manual ou sessão de navegador.

## Contratos internos

| Contrato | Entrada | Saída |
| --- | --- | --- |
| `readCiliaDocument` | `CiliaDocument` com formato PDF ou XML, bytes e posição do volante | Documento normalizado discriminado por formato, SHA-256 dos bytes e dados da fonte. No PDF inclui posição das linhas e blocos, valores do resumo, tarifas e evidência da placa quando extraíveis. No XML inclui identidade e revisão declaradas, itens, totais e resultado de integridade. |
| `translateCiliaDocument` | Documento normalizado, catálogo FUNIX e contexto do Atendimento | `CiliaPreview` com candidatos, operações, sugestão de agrupamento, comparação de placa e reconciliação de mão de obra. |
| `createCiliaCentral` | Operação, `CiliaCentralRequest` e verificação síncrona obrigatória de autorização por operação e Atendimento | `CiliaCentralOutcome`. Revisão e memorização retornam `CiliaValidation` e metadados documentais com `contractVersion: 1`. Criação retorna `CiliaApplyResult` com recibo e indicador de criação ou reaproveitamento. |

A Central mantém a entrada PDF. A camada documental e a prévia também aceitam XML. A versão do envelope interno identifica o contrato, enquanto a revisão declarada do orçamento pertence ao documento. A revisão declarada pode faltar. A identidade PDF ainda é representada pela evidência extraível, incluindo a placa quando legível, e pelo hash dos bytes.

A revisão retorna itens e pendências, blocos sem interpretação com página e linha, evidência financeira disponível, resultados da precificação e bloqueios do cenário. Valores ausentes permanecem nulos nos campos da fonte. A simulação combina DE/PARA, correções explícitas, dimensões e configuração oficial pelo motor FUNIX. Resultado financeiro, situação documental e autorização comercial têm semânticas próprias.

## Revisão, gravação e repetição

- `review` consulta sem gravar. Um Atendimento comercial aberto pode ser informado para vincular a revisão e comparar a placa. A autorização de leitura acompanha o escopo do Atendimento quando informado.
- O envio de decisões de revisão inclui o hash do documento, o digest do catálogo, as revisões da configuração e dos parâmetros do Atendimento. Com Atendimento, leva também a revisão dele. O dicionário vincula as decisões à sua revisão e à posição do volante.
- `remember` grava apenas equivalências elegíveis identificadas na confirmação explícita. `create-scenario` exige operação e confirmação separadas e usa as verificações e a transação do repositório oficial. O recibo mantém o histórico e permite reaproveitar uma repetição idêntica. Conflitos de evidência, intenção ou destino e tentativas de recriar cenário removido permanecem bloqueados. O XML também tem prevenção de duplicidade pela identidade declarada da revisão, quando completa.
- O chamador verifica a autorização antes do acesso e após a leitura assíncrona, antes de devolver dados ou gravar. As flags e a disponibilidade do schema continuam valendo. A criação de cenário segue para os fluxos vigentes de orçamento, consentimento e OS.

## Pontos de extensão

1. Um adaptador autorizado de Gmail, Drive ou WhatsApp resolve a referência do provedor, baixa o anexo e entrega os bytes e o formato. A referência externa pode acompanhar o registro de origem no adaptador. A identidade usada para idempotência continua baseada na evidência documental e no contexto do ERP.
2. Um futuro consumidor MCP pode usar `readCiliaReviewRequest(document, raw)` para validar os campos de revisão na fronteira de entrada. O adaptador resolve a identidade delegada, as permissões por operação e Atendimento e os limites de execução do canal. A política do canal é passada ao mesmo serviço usado pela interface. Respostas de conflito exigem nova revisão ou abertura do recibo existente, conforme o código retornado.
3. A localização ou criação do Atendimento é uma etapa anterior, pelo fluxo oficial com a autorização correspondente. O ID e a revisão resultantes vinculam o preparo do cenário à confirmação seguinte. O fluxo operacional posterior continua a partir do recibo e dos contratos oficiais do ERP.

A abrangência desta etapa é o serviço interno, seus contratos e os pontos de extensão. A evolução do parser para revisões, complementos e itens fixos segue os critérios documentais da Issue #481.
