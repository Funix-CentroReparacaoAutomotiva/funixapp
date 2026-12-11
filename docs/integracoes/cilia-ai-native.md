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

## Leitura documental de complementos e revisões

A prévia PDF entrega `pdfSource` tanto pelo serviço interno quanto pela Central HTTP. O envelope v1 contém identidade, autorização declarada na origem, itens, operações, peças, responsabilidades de fornecimento, tarifas, totais informados, evidências e reconciliação. Os campos de identificação e de resumo apontam para página e linha. `identity.vehicle` (Veículo) e `identity.model` (Modelo) são evidências opcionais independentes; um rótulo não preenche o outro. Valores conflitantes dentro do mesmo campo ficam pendentes, sem alterar por si só a reconciliação financeira ou a autorização. Cada par visual resolvido preserva posição, cor, valor, estado do risco e texto original. Um preço ausente aparece como nulo. A operação de troca e o fornecimento da peça são evidências financeiras distintas, mesmo quando compartilham a linha.

O parser usa Poppler com limites de entrada, páginas, concorrência, saída e tempo. A leitura de revisões combina texto em layout, coordenadas de palavras, cores de trechos em negrito e marcas vetoriais, incluindo retângulos preenchidos. Pares horizontais ou empilhados mantêm o vínculo com página e coluna, inclusive quando o rodapé repete valores. Um par visual exige associação única na célula, valor anterior riscado e vigente em laranja sem risco correspondente. Campos rotulados de valor anterior e vigente são uma segunda forma de identificação. A conferência cruza resumo e rodapé com quantidades, horas, tarifas, valores fixos, fornecimento e deduções em centavos. Um total menor na revisão é válido quando as evidências concordam. Conflitos deixam o valor em revisão e expõem os candidatos e o motivo em `revisionReview`. O rodapé pode ficar na página seguinte e conter linhas anterior e vigente. A autorização pode vir da seção Conclusão e mantém evidência distinta da situação operacional.

Em `pdfSource.totals` ficam os valores informados. `pdfSource.reconciliation` inclui o resultado da conferência e a diferença calculada quando o par pode ser conciliado. `pdfSource.authorization` descreve o estado impresso no PDF. Uma linha sem operação e sem tipo explícito pode contribuir para o subtotal Serviços quando os valores líquidos, descontos e cobertura fecham com o subtotal impresso. Seu tipo técnico permanece desconhecido. O DE/PARA, o subtotal FUNIX e as permissões de gravação continuam nos contratos próprios. O fluxo de criação preserva os controles comerciais existentes. Revisões e serviços fixos ficam disponíveis para conferência, com a criação de cenário condicionada a uma validação comercial específica.

Layouts sem texto selecionável, marcas que o Poppler não consegue correlacionar, linhas com valores ou responsabilidades ambíguas e cobertura que exige conciliação separada continuam sujeitos à revisão. A homologação com a amostra privada prevista na Issue #481 segue separada dos ensaios sintéticos.

A seção Conclusão aceita o campo explícito Tipo de Conclusão, inclusive em linha com Motivo. Declarações contraditórias ficam sem autorização identificada. No resumo, o rótulo Serviços com percentual pode vincular-se ao valor monetário alinhado da linha imediatamente abaixo. A evidência aponta para a linha do valor e o subtotal continua sujeito à conferência dos itens. Um título livre com ano em posição de cabeçalho pode ser preservado junto aos metadados de orçamento, com o modelo separado preenchido somente quando declarado.
