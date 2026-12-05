# Issue #256 — Dicionário reutilizável de equivalências Cilia/FUNIX

Continuação da PR #410. A prévia, comparação e otimização permanecem sem escrita comercial; somente decisões explícitas de memorização/revogação alteram o dicionário compartilhado.

## Fluxo

1. Consultar arquivo original, confirmar volante e identidade do veículo. Revisar peça, operação individual, serviço, dimensão, quantidade e simular a composição nativa.
2. Na simulação sem erros do motor, selecionar especificamente as equivalências de peça + serviço que podem ser reutilizadas e confirmar esse propósito. A otimização financeira não memoriza o vencedor e o servidor não infere equivalência por preço ou frequência.
3. Nova prévia procura correspondências exatas. Exibe a regra separadamente dos candidatos do dicionário inicial, conserva pendências de leitura e sugere peça/serviço ativos; mantém operações desmarcadas, dimensões/quantidades/justificativas em branco e exige revisão do novo reparo. Se correspondências apontarem para peças diferentes, o operador precisa escolher.
4. Consultar dicionário, ver regras vigentes/desatualizadas e confirmar revogação. Histórico não é apagado. Uma escolha divergente ou desatualizada não substitui a regra silenciosamente: revogue e memorize após nova revisão.

## Identidade e dados

- Chave de origem SHA-256 versionada: XML/PDF separados; código da peça exato, título normalizado conservadoramente (acentos e pontuação não removidos), tipo declarado, volante confirmado, cobertura Impacto, especialidade de desmontagem, fornecimento/troca, classe e conjunto de operações da linha. Não aplica aprendizagem aproximada; código ausente/placeholder, volante desconhecido, placa divergente, fornecimento desconhecido, duplicidade de classe e serviço manual não são aprendidos. Agrupamentos só podem ser revisados na simulação, nunca memorizados como equivalência individual.
- PDF com linha explícita e código pode guardar a própria equivalência revisada, isolada de XML. Isso não confere identidade nem conciliação financeira ao PDF.
- V37 aditiva: `cilia_dictionary_events` imutável, sequência, fingerprint, formato/volante/classe, IDs/revisões da peça/serviço, ação e data. Não guarda arquivo, texto do documento, plate/cliente/seguradora, número do orçamento, dimensão, tempo, quantidade, custo, preço, justificativa livre ou desconto. Hash é uma chave técnica, não promessa de anonimização. A aplicação atual autentica pela sessão de operador compartilhada; sem identidade individual atribuível ao evento.
- O catálogo atual e as revisões exatas dos dois itens devem continuar válidos; regras desatualizadas aparecem no dicionário e não preenchem o editor. Sem referências que impeçam manutenção do catálogo.
- Uma regra por assinatura; até 100 operações selecionadas por pedido e 2.000 regras ativas. Alternativas múltiplas por mesma assinatura e generalizações entre modelos/formato ficam para curadoria posterior.

## API

Mesma sessão/flag opt-in `FUNIX_CILIA_PREVIEW_ENABLED=true`; upload, Origin, hash, revisão de atendimento, catálogo e estado comercial continuam validados. No POST inicial, `dictionary` informa revisão, IDs aprendíveis e correspondências do arquivo. Nenhuma consulta persiste.

- POST `/api/atendimentos/:id/importar-cilia/memorizar`: envelope da comparação + `rememberReviewed:true`, `dictionaryRevision`, `operationIds:string[]`. O arquivo é reconstruído; comparação nativa revalidada, erros de cálculo bloqueiam, seleção individual confirmada. Transação com revisão otimista do dicionário, conflitos fail-closed, repetição idêntica na revisão atual não gera evento. Resposta `{saved,unchanged,revision,canWriteBudget:false}`.
- GET `.../dicionario`: regras atuais e revisão com nomes do catálogo; somente leitura.
- POST `.../revogar`: `{revision,id,confirmed:true}`, evento atômico, preserva histórico.
- Não cria Atendimento, peça do catálogo, cenário, orçamento, negociação, execução ou emissão. Não migra/implanta ambiente instalado neste trabalho.

## QA sintético

- V36 → V37, reabertura do banco, preservação de atendimento, integridade e histórico imutável.
- 49 testes específicos Cilia (inclui aprender, novo documento, revogar, bloqueios, inatividade e revisão antiga). Comparação/otimização seguem testadas.
- `npm run check` aprovado na base de desenvolvimento, 1.307 testes servidor + 8 voz; checagens de versões atuais e fixtures de retorno de schema ajustadas à V37.
- Chromium em 1440/390/320: aprende após confirmação explícita, reabre outro XML, serviço preenchido mas dimensão/quantidade vazias e operação desmarcada, revoga com confirmação, valida PDF e orçamento/cenário sem alteração. Banco e arquivos exclusivamente sintéticos.
