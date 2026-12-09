# Issue #456 — evolução cadastral MCP (incremento 1, candidato)

Adiciona `cadastro.editar` como escrita direta, de concessão explícita, resposta protegida e gate cadastral de produção existente. Não muda credenciais nem workflows. Exige ID canônico, revisão atual, motivo de até 240 caracteres e exatamente um campo: `text` (nome de entidade não provisória) ou `nickname` (apelido de contato vigente). Não permite alterar telefone, titularidade, documentos, papéis, canal, históricos ou vínculos. A operação antiga `cadastro.salvar` conserva suas restrições. O recibo idempotente existente registra revisões, campo e digests dos valores e motivo, sem texto cadastral bruto no log de mutações.

Candidato a CI, não homologado. Nenhum deploy, merge, alteração de credencial ou cadastro real. Os incrementos abaixo acrescentam busca de duplicidades e vínculo controlado de contato sem titular. Pendentes: estado reversível e filtros, prévia e unificação supervisionada, cobertura integrada de histórico e validação operacional. Manter PR draft. Não ativar como entrega completa.

Implantação futura somente mediante autorização: validar CI, conceder operação exata em HML, gerar catálogo pelo gerador existente, homologar leitura protegida, edição, revisão obsoleta, revogação e replay. Não publicar workflow nem modificar gate produtivo nesta PR.

## Incremento 2 — descoberta de possíveis duplicidades

`cadastro.duplicidades.buscar` é somente leitura, protegida e com concessão explícita no perfil delegado. Entrada: ID de uma entidade existente, offset opcional (0), limit opcional (20, máximo 50). Procura coincidência documental, nome normalizado igual ou nome completo contido em outro; retorna IDs, revisões, motivos e indicadores de conflito de documento e tipo, sem devolver CPF/CNPJ bruto. O resultado é uma lista de candidatos, não uma confirmação de identidade. A comparação não é uma busca fuzzy exaustiva. A consulta jamais escreve ou executa unificação. Testes adicionados, aguardando CI.

## Incremento 3 — vínculo de contato sem titular

`cadastro.contato.vincular` exige concessão exata, resposta protegida, ID e revisão do Contato, ID e revisão da Entidade e motivo. Somente aceita contato cadastral vigente, com telefone válido, sem titular, sem histórico de Atendimento, sem conversa ou verificação de canal, sem período anterior ou pendência de transferência. Mantém ID, telefone, dados e canal; muda apenas titularidade cadastral e revisões. Reutiliza os guards e transação existentes. Não transfere contato de outra entidade. Testes sintéticos V47/V51 adicionados; ainda sem execução confirmada.

## Validação integrada

Incluído ensaio sintético do executor oficial de AI tools: concessão e revogação de credencial de teste, criação, edição, replay da mesma chave, rejeição de payload diferente com a mesma chave, bloqueio de campo não delegado e inexistência de operação de exclusão. O teste verifica estado persistido, recibo único e FKs. Executar pelo CI; nenhuma evidência de sucesso é presumida antes do resultado.

## Incremento 4 — ciclo cadastral e unificação restrita

Apenas em HML, mediante flag `FUNIX_AI_REGISTRY_LIFECYCLE_HML_ENABLED=true` e aprovação de lote independente por sessão ERP. Flag desligada por padrão e nunca habilita produção. Prévia protegida de ciclo e unificação contém revisão, dependências físicas e snapshots identificados, bloqueios e digest. Executa novamente a prévia dentro da transação. Mantém IDs e dados originais; estado inativo em metadados separados da titularidade do canal; busca comum não lista inativos e telefone permanece reservado. Unificação deste incremento somente para entidade duplicada sem dependências e com dados da origem já preservados no destino, evidência explícita e decisão humana. Não redireciona referências: casos com Atendimento, contatos, documentos ou outros vínculos são bloqueados e aguardam implementação específica. Reativação comum não desfaz unificação. Não habilitar a flag nem fazer deploy sem homologação autorizada.

A prévia inclui até 100 referências de Atendimento e contatos por lado (indicador de truncamento), mais contagens de dependências. O digest inclui o estado bruto e a inscrição de cada entidade sem expor documento fiscal. Destinos com duplicatas apontando para eles não podem ser desativados ou consolidados novamente nesta etapa. Testes sintéticos incluem dois cadastros de associação já referenciados e uma pessoa distinta com nome parecido, que permanecem intocados. O ensaio de lote cobre aprovação e mudança concorrente antes e depois da aprovação.

## Incremento 5 — redirecionamento limitado de pagador

Substitui a limitação de origem completamente sem vínculos apenas para referências de pagador em Atendimentos abertos, não rejeitados, sem qualquer orçamento emitido/tentativa de emissão, Experiência ou OS. A classificação do pagador é preservada. Duplicidade de pagador na mesma ficha, outras referências, documentos ou dependências bloqueiam toda a operação. A prévia lista ID, posição e revisão de cada ficha; o digest inclui o payload exato das referências. Na transação, revalida a ficha, atualiza a referência tipada e revisão do Atendimento, recalcula busca e só depois marca a origem inativa. O lote continua sujeito à confirmação humana e gate HML. Testes cobrem duas associações vinculadas a rascunhos, uma pessoa distinta intocada e bloqueio quando há orçamento emitido, com comparação da linha imutável completa. Vínculos de pessoa/contato e cadastros com operação ou documentos continuam pendentes de tratamento específico.

## Incremento 6 — participante isolado e auditoria por referência

A unificação supervisionada permite também redirecionar um único participante de uma ficha aberta, sem outros participantes, contatos, qualquer vínculo físico de chat com a ficha ou documentos/Experiência/OS. Entidade principal V51 é revalidada antes e após o redirecionamento. Preserva chave de participante, atualiza nome derivado, índice e revisão. A auditoria registra ID de cada ficha, tipo, posição, origem, destino e revisões anterior/posterior; a revisão do destino também é registrada. A confirmação não autoriza transferir contato nem altera identidade de canal. O teste de lote foi corrigido para encerrar explicitamente o lote anterior falho e conferir estado/recibo da ação nova. Todos os novos testes ainda dependem de CI.

## Incremento 7 — consulta de histórico cadastral

`cadastro.historico`: leitura protegida por ID exato, paginada (20 por padrão, máximo 50). Inclui estado, ID canônico, aliases e recibos de desativação, reativação e unificação em que o registro seja origem ou destino, com identificação da ação, lote e aprovação quando comprovados. Recupera motivo do plano aprovado apenas se o digest coincidir, sem copiar prova bruta de identidade, credenciais, hashes de sessão ou outras ações do lote. Não resolve automaticamente ID histórico em cadastro operacional; não concede acesso a mensagens. Mantém o gate HML e a exigência de concessão exata na delegação. Testes verificam consulta pelos dois IDs e separação de permissões. Não confundir histórico cadastral MCP com trilha completa de todos os fluxos manuais do ERP.
