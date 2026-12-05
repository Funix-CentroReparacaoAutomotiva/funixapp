> **Histórico — funcionalidade descontinuada em 04/12/2026.** A direção decidiu preservar a avaliação técnica independente do preço parceiro; a busca por aproximação de preço não existe mais na UI nem no backend. A rota anterior retorna 410. Consulte a decisão vigente em [ISSUE256_CILIA_IMPORTACAO.md](ISSUE256_CILIA_IMPORTACAO.md).

# Issue #256 — Otimização de alternativas tecnicamente revisadas

Incremento da PR #410, sobre a prévia e comparação unificadas. Não é importação efetiva, homologação de seguradora, nem geração de formato nativo Cilia.

## Uso
1. Conferir o XML e o veículo, revisar a peça/agrupamento, operações, serviço, dimensão e quantidade FUNIX, e custo de componentes da oficina.
2. Simular a composição inicial. Somente referência financeira comprovada e escopo reconhecido integral liberam a otimização. PDF permanece disponível para simulação técnica, sem inventar alvo financeiro.
3. Selecionar grupos e acrescentar alternativas explicitamente justificadas (serviço, dimensão, quantidade). Confirmar equivalência técnica de todas as opções. Nenhuma alternativa é inferida por preço ou gerada automaticamente.
4. Buscar combinação. A original participa, os grupos e peças de origem, componentes/custos e classificação de execução/faturamento permanecem fixos. A proposta é separada da composição original; editar insumos invalida o resultado e exige nova confirmação.

## Contrato
POST `/api/atendimentos/:id/importar-cilia/otimizar` usa o mesmo envelope e revisões da comparação com dois campos a mais:
- `alternativesReviewed: true`
- `alternatives: [{groupIndex,options:[{serviceId,dimensionId,quantity,reason}]}]`, índice de grupo zero-based no review. Quantidade decimal de entrada positiva, até seis casas. Opções únicas, justificativa obrigatória, serviço/dimensão ativos e vinculados. Não aceita valores monetários, ID de operação alternativo ou alterações em componentes.

Flag padrão desligada, sessão/Origin, mesmo limite de upload/revisão, exclusão mútua, hash e revisões conferidos no servidor. A prévia original é reconstruída dos bytes. Cada alternativa recebe preço, energia e elegibilidade calculados por `calculate()`; opções inválidas bloqueiam o pedido. Não modifica a configuração ou a composição existente.

Busca exata sobre até 12 grupos variáveis, 7 alternativas adicionais por grupo, 48 adicionais no conjunto e 20.000 combinações completas. Preços e critérios em aritmética racional exata. Acima do limite retorna `search-limit`, sem eleger resultado parcial.

Uma combinação é elegível se o bruto da mão de obra for igual ao alvo Cilia ou o superar em desconto integralmente elegível, com diferença em centavos exatos. Não há ajuste positivo nem compensação com peças. A função minimiza a soma dos desvios absolutos dos preços brutos dos grupos em relação aos valores certificados das operações de origem; desempata por menor desconto elegível, depois mantém a composição original na ordem da busca. O vencedor é recalculado integralmente no motor, incluindo a hipótese de desconto. Se falhar, não é eleito.

Estados: `matched` (sugestão), `no-match`, `unverified`, `search-limit`, `native-conflict`. Resultado informa combinações examinadas e preço das escolhas; mantém comparação completa (mão de obra, peças, energia, etapas, diferenças). A igualdade de mão de obra não afirma conciliação do total com componentes diferentes. Nenhum estado autoriza escrita ou execução.

## Evidências locais
- 46 testes específicos Cilia aprovados; incluem busca conjunta, desconto exato/inelegível, ausência de solução, limite, identidade, opções inválidas e classificação de execução/faturamento.
- Teste HTTP autenticado, Origin, parâmetros desatualizados, resultado no motor e `total_changes()` inalterado.
- Chromium local 1440/390/320 px: XML conciliado com alternativa explícita, aprovação obrigatória, cálculo, invalidação ao editar, PDF bloqueado para otimização, composição/versões intactas, sem dados reais.
- CI anterior apresentou falha na suíte de Atualizações (asserção no script de browser), não homologado; novo CI necessário.

## Próximos passos
Curadoria de equivalências e alternativas reutilizáveis por operação e peça, testada com exemplos privados, sem transformar frequência/preço em autorização técnica. Depois definir aplicação rastreável da proposta em cenário FUNIX, somente após homologação e autorização explícita. A importação Cilia de retorno depende do contrato de versão/formato aceito pelo fornecedor.
