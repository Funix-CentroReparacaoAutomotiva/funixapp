# R4 · Avaliação livre

Base `7f3a32b99e2cab92624a932dcadcc3021a0159aa` · branch `r4/nucleo-avaliacao-livre` · #490 e #297

## Fluxo existente e limites

O editor mantém uma composição por Atendimento. A seleção de peças usa a fila existente. Trocar a peça preserva o ID do diagnóstico. Desabilitar uma linha altera o cenário ativo. A lixeira remove a linha globalmente após confirmação para registros persistidos. O servidor continua validando catálogo, dimensão vinculada ao serviço, curadoria, autoria, revisões e escopo. A avaliação manual usa os catálogos atuais e pode ter pendências de configuração para calcular ou emitir.

A API de composição em `server/ai-composition.ts` já usa os repositórios comerciais. A R4 não exige chamada a ela. O editor envia o diagnóstico, intensidade, observações e serviços pelo PATCH existente e mantém os componentes em operações próprias. O servidor calcula os valores, o painel de orçamento consulta a prévia e a emissão congela o documento. Nenhuma referência econômica é inferida pelo editor.

## Correções

- Como o PATCH substitui a lista de serviços, omitir uma linha persistida equivale a excluí-la. O adaptador local `src/free-assessment.ts` mantém a última versão confirmada de uma linha com serviço ou quantidade incompletos. Uma linha nova incompleta fica local. Outros campos válidos podem ser salvos. Uma dimensão pendente continua admitida conforme a API. O rascunho incompleto continua sinalizado e não sobrevive a recarga forçada.
- O envio seleciona os campos aceitos e normaliza a vírgula decimal. A confirmação compara Atendimento, peça, dados e flags, preserva IDs existentes e associa IDs novos pelo conteúdo. Linhas novas indistinguíveis seguem a ordem de inserção da API. Uma resposta divergente exige conferência. Uma resposta perdida exige leitura antes de nova escrita. A anotação aberta acompanha o ID confirmado.
- A exclusão de componente avança as revisões dos cenários e retorna apenas a confirmação de remoção. O editor reconcilia a revisão antes da escrita seguinte. A exclusão e a gravação da peça continuam transações distintas.

## Autonomia e coordenação

A inicialização de veículo completo e a aplicação automática da Fase 4 foram preservadas. Esta última pode preencher uma peça vazia após a gravação de uma escolha de diagnóstico ou intensidade. A montagem do editor e a recarga não devem disparar a aplicação. Com conteúdo existente a inclusão é assistida. Cabe à coordenação decidir se a primeira aplicação deverá depender de aceite explícito. A PR #494 trabalha na identidade cadastral e abertura do Atendimento, sem arquivos comuns com esta implementação.

## Contratos propostos para discussão

| Frente | Entrada e retorno propostos | Limite |
| --- | --- | --- |
| R5-A | Contexto da peça, diagnóstico e intensidade para sugestões com IDs de serviço e dimensão e origem rastreável | Preservar escolhas manuais e curadoria. Não aplicar sugestões indisponíveis. |
| R5-B | Identificadores e contexto para referências econômicas com origem e validade | Ausência de referência permanece explícita. Nenhuma alteração automática do preço manual ou de documentos. |
| R6 | Proposta de alterações identificando Atendimento, cenário, peça, revisões e campos sugeridos | Exibir diferenças para aceite. Compor o rascunho existente e passar pelo mesmo adaptador e operações de componentes. Sem avaliação paralela ou gravação direta. |
| R7 | Cenário e prévia oficial vinculados às respectivas revisões | Usar o fluxo de negociação vigente e preservar as versões emitidas. |

Essas propostas não criam endpoints, schema ou autorização de integração.

## Reprodução local sintética

1. Executar `npm run check` com Node 24.
2. Executar `python tests/browser/r4_free_assessment.py` com Playwright, Chromium em /usr/bin/chromium e portas locais 5173, 8787 e 8788 livres. Para guardar as capturas, definir R4_SCREENSHOTS como diretório de saída. O teste usa SQLite temporário e simulação local da renderização.
3. Conferir os testes em `server/tests/free-assessment.test.ts`. Cobrem associação de IDs, reabertura de arquivo SQLite, isolamento de cenários, cálculo, emissão e leitura do snapshot após excluir um serviço. O navegador verifica rascunho parcial, recarga, exclusão de componente seguida de edição, resposta perdida, dimensionamento e remoção de serviço, com capturas em 1440, 390 e 320 px.
