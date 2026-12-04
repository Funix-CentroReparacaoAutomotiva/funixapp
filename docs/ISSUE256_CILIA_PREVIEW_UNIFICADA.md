# Issue #256 — Prévia unificada Cilia XML/PDF

Continuação incremental da PR #410. A entrada `Importar orçamento Cilia` está na lista de Orçamentos de um Atendimento, não na emissão nem na revisão de documento já emitido. Reaproveita o catálogo vigente e os dois leitores/dicionários da etapa anterior. Não restaura nenhum caminho legado de aplicação.

## Contrato

- `GET /api/atendimentos/:id/importar-cilia` informa disponibilidade, limite e `canWrite:false` para sessão autenticada.
- `POST` na mesma rota requer sessão, Origin exata, JSON e flag `FUNIX_CILIA_PREVIEW_ENABLED=true`. Corpo estrito: `{format:"xml"|"pdf",fileBase64:string,steering:"unknown"|"left"|"right"}`. Base64 canônico; máximo 512 KiB de arquivo em ambos os formatos (também cabe no limite padrão de 1 MiB do proxy).
- A fonte e o catálogo são lidos para uma prévia pontual. O servidor vincula o Atendimento, confere a revisão/placa após leitura e compara placa somente quando ambas são válidas. Coincidência não prova identidade nem autorização. PDF ainda não tem identificação ou totais conciliados.
- Itens, operações, preços explícitos, ausência de preço, cobertura, origem do fornecimento, marcadores e blocos ambíguos são apresentados separadamente. Cada sugestão de peça/serviço usa o dicionário versionado; dimensões são candidatas ativas do serviço pelo ID exato. Nenhuma dimensão, quantidade de trabalho, diagnóstico, agrupamento ou valor nativo é selecionado.
- Todo o fluxo é somente leitura, sem emissão, recibo, registro de origem, cenário, alterações no cálculo ou chamadas externas. A resposta tem `Cache-Control: no-store`; a interface não armazena arquivo/resultado em localStorage. Nenhum dado original é incluído em logs pela implementação.

## PDF

A imagem API passa a incluir `poppler-utils`. O runtime continua não privilegiado. O extrator usa exclusivamente `/usr/bin/pdfinfo` e `/usr/bin/pdftotext` com argumentos fixos, entrada de bytes por pipe, sem shell, caminho controlado pelo usuário, arquivo temporário ou ambiente de credenciais herdado. Um trabalho concorrente, 30 páginas, 5 s por subprocesso, saída de texto de até 2 MB. PDF protegido, sem texto, formato ilegível, excesso ou falha são bloqueados com erro sanitizado. Se o executável não estiver disponível, retorna 503; nenhum OCR ou inferência financeira. Não é uma sandbox dedicada para PDFs hostis; manter Poppler atualizado e reavaliar isolamento antes de uso amplo.

## Validação local (Node 24)

- `npm run check`: compilação web, TypeScript servidor, 1.288 testes de servidor e 8 de custos de voz aprovados, lint sem erro (avisos existentes).
- 30 testes Cilia, incluindo bytes PDF gerados programaticamente, limite de páginas, texto ausente, concorrência, base64 inválido, sessão, Origin, flag, catálogo/dimensões, placa e prova de nenhuma alteração em SQLite.
- `tests/browser/cilia_preview.py`: Chromium 1440/390/320 px com API e Web locais, banco e arquivos sintéticos; upload XML e PDF, preço ausente, troca/fechamento da prévia, composição e versões inalteradas, sem overflow horizontal, erros de página ou tráfego externo. O Chromium do ambiente estava incompleto; foi usado um binário Chromium local alternativo, sem alterar as dependências do projeto.
- Não foi possível testar localmente o build Docker (CLI não instalada); o workflow principal existente constrói e exercita a imagem API. A PR permanece draft e o gate desabilitado por padrão. Sem merge, deploy, alteração de infraestrutura instalada ou dados reais.

## Próxima etapa

Editor de revisão de escopo com escolhas explícitas (peça, agrupamento, operação, dimensão e quantidade) e comparação em memória pelo motor nativo de precificação. Preços de Cilia não viram escopo/quantidade nativa; PDF sem totais não pode ser apresentado como conciliado. Escrita, confirmação técnica/comercial, rastreabilidade persistente, homologação e exportação reversa permanecem etapas separadas.

## Especialidades T/R&I — hipóteses versionadas (v2)

- `cilia-removal-specialty.ts`: 125 títulos genéricos exatos após a normalização controlada já utilizada para peças. Somente na origem PDF, em operações T/R&I sem especialidade explícita, geram até quatro alternativas de serviço por IDs nativos. Não substituem a classificação de origem (`removalKind` permanece nulo). Títulos fora das regras não recebem alternativa genérica automática; qualificadores não são descartados.
- Montagem, elétrica, vidraçaria, tapeçaria, funilaria e mecânica são hipóteses técnicas distintas. Nos conjuntos com múltiplos métodos, a escolha e o agrupamento permanecem do operador. Serviço ausente, inativo ou ambíguo não recebe candidato; sem dimensão válida, não fica disponível na revisão calculável.
- `SPECIALTY_TITLE_REVIEW` exige justificativa na simulação; mesmo uma única hipótese não é pré-selecionada. O seletor separa sugestões de outros serviços disponíveis. Somente equivalência exata já revisada e memorizada pode ser recuperada como sugestão conforme o dicionário V37. Não se infere lado, dimensão, quantidade, preço ou execução a partir da nomenclatura.
- Leitura original, R/P, XML, componente fornecido por terceiro, política de serviços, motor financeiro e bloqueios de escrita permanecem inalterados. Fixtures sintéticas; nenhuma informação de cliente ou orçamento real no repositório.
