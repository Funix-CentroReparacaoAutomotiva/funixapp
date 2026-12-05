# Issue #256 — Revisão técnica e simulação Cilia XML/PDF

Complementa a prévia unificada da PR #410. O editor permite selecionar uma ou várias operações, vincular a peça nativa, indicar serviço/dimensão/quantidade explícitos, justificar substituições e reunir operações da mesma classe e peça. A quantidade nativa nunca deriva do tempo Cilia. Operações não selecionadas, componentes pendentes, linhas sem classificação e blocos não interpretados permanecem discriminados; simulação parcial não equivale ao orçamento integral.

## Contrato e proteção

- A prévia de origem inclui catálogo revisável (IDs exatos ativos, sem novas seleções bloqueadas), hash do catálogo e revisões da configuração/estado comercial.
- POST `/api/atendimentos/:id/importar-cilia/comparar` exige a mesma sessão, Origin, flag e arquivo original da consulta, mais revisão explícita. O servidor reconstrói o arquivo e valida hash, revisão do Atendimento, catálogo e parâmetros. Placa divergente bloqueia; desconhecida requer conferência explícita. Limites: arquivo 512 KiB, até 200 KiB além do base64 para a revisão; 500 grupos, 1.000 atribuições/componentes.
- Uma operação somente pode participar de um grupo. Agrupamento de T/RI, R ou P somente dentro da mesma classe e peça; serviço manual não agrupável. Exige justificativa para pendência, substituição ou agrupamento. O operador pode escolher alternativa permitida pelo catálogo, sem aceitar preços finais do cliente.
- Componentes de terceiros permanecem evidência, fora da receita; componentes da oficina exigem troca explícita, peça revisada, quantidade, custo de aquisição e justificativa. Preço do Cilia não vira custo por inferência. Fornecimento desconhecido e PDF sem operação/classificação ficam pendentes.
- `calculate()` existente é o único motor: fatores, arredondamento, MR, elegibilidade de desconto, energia e capacidade seguem as regras vigentes. Serviços especializados podem ser simulados, sem afirmar autorização de execução. Quantidade de trabalho é explícita; nenhum diagnóstico/intensidade é inventado. Nenhuma escrita em SQLite, emissão, alteração de configuração ou criação efetiva de cenário.
- Somente XML conciliado, placa coincidente, escopo reconhecido integralmente contemplado, cobertura Impacto e motor sem erros permitem apresentar diferenças exatas de mão de obra, componentes e total. Essa comparação é matemática, não comprova identidade, autorização ou qualidade técnica. PDF permite simulação de escopo e preço FUNIX, não conciliação financeira integral.
- Quando a mão de obra FUNIX supera a referência comprovada, o motor pode simular desconto elegível, limitado aos serviços descontáveis, em centavos exatos. Não força ajuste positivo, não usa componente para absorver diferença, não aplica negociação. O resultado base é preservado.
- A interface guarda revisão somente em memória; alteração de escolha/arquivo apaga simulação visível. Não há recibo persistente ou aplicação automática.

## Evidências locais (Node 24)

- `npm run check` aprovado com 1.297 testes de servidor e 8 de custos de voz; lint sem erro. Após a suíte, adicionalmente incluído teste específico de autorização externa; os 40 testes Cilia passaram, sem skips. Build final e TypeScript do servidor verificados.
- Chromium local 1440, 390 e 320 px: upload XML/PDF, escolhas explícitas, cálculo pelo motor, invalidação ao editar quantidade, composição e versões inalteradas, sem overflow ou chamadas externas. Apenas arquivos e banco sintéticos.
- Verificação HTTP comprova `total_changes()` inalterado, autenticação, Origin, hash e revisão desatualizada. O CI do commit precedente aprovou 12 workflows; novo CI a executar.

## Próxima etapa

Aumentar a eficiência: otimizar entre alternativas técnicas aprovadas e revisar equivalências ainda sem correspondência (inclusive linhas PDF sem operação explícita). Depois homologar com amostras privadas, validar origens/identidade e definir aplicação transacional rastreável somente após autorização. Não antecipar formato nativo Cilia de retorno. PR draft, flag OFF, sem merge/deploy/dados reais.
