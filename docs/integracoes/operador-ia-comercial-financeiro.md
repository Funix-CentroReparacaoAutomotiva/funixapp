# Operador IA comercial e financeiro

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

A interface manual compartilha o gerador da PR #406. As novas escritas cadastrais, de consolidação e de recebimento só passam por lotes aprovados em HML. O catálogo produtivo de escrita mantém as permissões existentes.

| Fluxo | Interface humana e backend | Contrato de homologação |
| --- | --- | --- |
| Identificação | Cadastro compartilhado e referências do Atendimento | `cadastro.buscar` e `cadastro.consultar` devolvem registros pelo canal cifrado. `cadastro.salvar` e `cadastro.atendimento.completar` reutilizam os repositórios e as regras de revisão, telefone e vínculos. Pagador é entidade vinculada no Atendimento. |
| Composição | Cenários, peças, diagnósticos, serviços, componentes e recomendações | `catalogo.consultar` permite filtros e páginas. `composicao.consultar` devolve descrições, revisões, IDs e parâmetros cifrados. Cenários, substituição, flags de inclusão e recomendações reutilizam as operações do backend. |
| Histórico | Versões e PDFs congelados | `cenario.consolidar_orcamentos` cria um cenário a partir das linhas incluídas de versões do mesmo Atendimento. Coincidências são incluídas uma vez. Uma divergência ou linha ausente exige revisar a composição. A correspondência entre os dados do ERP anterior e o catálogo atual requer origem e validação explícitas. |
| Negociação | Motor oficial e PDF existente | `orcamento.previa` aceita `none`, desconto em reais, percentual e ajuste. O retorno cifrado contém cálculo, erros, prazo, condições, parcelamento, revisões e token. |
| Aprovação e oficina | Lotes da PR #403 | Emissão, consentimento da versão, Experiência, entrada e OS conservam os controles existentes. Consentimento comercial e autorização técnica são decisões distintas. Composição com Experiência ou consentimento permanece sob o fluxo específico de complementos. |
| Recebimentos | Transações e conciliação do financeiro | `financeiro.recebimento.registrar` usa a transação oficial de recebimento, exige título, saldo esperado, evidência, data, forma e conta. `financeiro.recebimento.pendencia` registra uma tarefa vinculada, sem baixa ou valor em caixa. |

## Contratos

Para atingir valor final incluindo componentes, envie na prévia `{"mode":"adjust","value":"4500","valueIncludesComponents":true}`. Confira `snapshot.calculation.total` e `canEmit`. Use os mesmos argumentos na emissão com `previewToken` e `expectedAtendimentoRevision`. A emissão por lote bloqueia um ajuste de total global se o motor devolver outro valor. O PDF emitido segue disponível pelas operações de documentos da PR #406.

O recebimento exige `titleId`, `expectedBalanceCents`, `amountCents`, `date`, `paymentMethod`, `account`, `evidence` e `receivedConfirmed:true`. Para crédito, informe `installments`. O valor deve corresponder a um recebimento já ocorrido. A transação não inicia pagamento nem acessa banco externo. Consulte `titulo.consultar` para conferir a baixa, a conta informada e o saldo. O financeiro registra uma conta textual no destino da transação. Ele não valida extratos ou titularidade bancária.

Quando faltar informação, use `financeiro.recebimento.pendencia` com `atendimentoId`, `amountCents`, `evidence` e `missing` contendo os campos faltantes entre `date`, `paymentMethod`, `account` e `title`. O recebimento efetivo tem confirmação e lote próprios. Repetir a confirmação de um mesmo lote preserva o resultado. Uma nova solicitação com evidência repetida ou baixa indistinguível exige conciliação.

## Retorno ao solicitante

Para leituras detalhadas, configure `protectedResultTableId` para a tabela de envelopes cifrados com limpeza ativa. O conector pede a chave pública efêmera em `response_encryption_json` seguindo o [protocolo existente](operador-ia-mcp-seguro.md). O recibo permanente só contém metadados. A tabela separada contém o envelope cifrado com expiração de cinco minutos. Consulte só o ID da execução e o prazo de validade. A chave privada permanece com o solicitante e nunca passa pelo n8n. Use filtros e páginas quando um retorno ultrapassar o limite do canal.

O teste sintético executa o código versionado de entrada e projeção sobre a API HTTP, descriptografa o retorno, consolida versões anteriores e emite PDF por um renderer de teste. Exercita subtotal de R$ 5.572,00, total negociado de R$ 4.500,00, recebimento de R$ 2.000,00 e saldo de R$ 2.500,00. A evidência histórica usa R$ 2.926,00. O valor de referência informado pela direção para esse item difere em R$ 36,00 e não deve sobrescrever o snapshot. O caso real permanece fora dos testes.

A operação completa com dados reais depende de aprovação de release e do cliente que possa manter a chave efêmera e interpretar o envelope. A solução preserva as permissões produtivas e a disponibilidade do conector de produção atual.

## Habilitação produtiva supervisionada (incremento posterior à PR #412)

A autorização de implantação não autoriza um lançamento real. As novas operações de composição e consolidação exigem `FUNIX_AI_COMMERCIAL_ENABLED=true`, e as duas operações de recebimento exigem separadamente `FUNIX_AI_RECEIPTS_ENABLED=true`. Ambas são false por padrão, derivadas do modo `production-supervised`, escopo `operate-write` e limitadas a lotes confirmados. O cadastro mantém `FUNIX_AI_REGISTRY_ENABLED=true`. A configuração do gerador PROD deve combinar os mesmos controles (`productionCommercialEnabled`, `productionReceiptsEnabled`) com a tabela temporária cifrada exclusiva, expiração ativa, formulário interno não publicado e retenção de execuções desabilitada. O caminho legado de leitura projetada não é ampliado; prévias negociadas e consultas detalhadas passam pelo envelope cifrado. Nunca efetuar recebimento sem comprovação e confirmação específica; nunca emitir orçamento real sem autorização do Atendimento, escopo, valor, prazo e token de prévia. O teste em origem de produção usa servidor loopback e base sintética descartável, não dados PROD. Verificar CI, homologação, backup, rollback e retorno ao cliente antes de ativar flags produtivas.
