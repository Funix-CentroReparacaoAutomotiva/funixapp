# Issue #456 — evolução cadastral MCP (incremento 1, candidato)

Adiciona `cadastro.editar` como escrita direta, de concessão explícita, resposta protegida e gate cadastral de produção existente. Não muda credenciais nem workflows. Exige ID canônico, revisão atual, motivo de até 240 caracteres e exatamente um campo: `text` (nome de entidade não provisória) ou `nickname` (apelido de contato vigente). Não permite alterar telefone, titularidade, documentos, papéis, canal, históricos ou vínculos. A operação antiga `cadastro.salvar` conserva suas restrições. O recibo idempotente existente registra revisões, campo e digests dos valores e motivo, sem texto cadastral bruto no log de mutações.

Candidato a CI, não homologado. Nenhum deploy, merge, alteração de credencial ou cadastro real. Pendentes: consulta de duplicidades, vínculo controlado, estado reversível e filtros, prévia e unificação supervisionada, testes ponta a ponta. Manter PR draft. Não ativar este incremento como entrega completa.

Implantação futura somente mediante autorização: validar CI, conceder operação exata em HML, gerar catálogo pelo gerador existente, homologar leitura protegida, edição, revisão obsoleta, revogação e replay. Não publicar workflow nem modificar gate produtivo nesta PR.

## Incremento 2 — descoberta de possíveis duplicidades

`cadastro.duplicidades.buscar` é somente leitura, protegida e com concessão explícita no perfil delegado. Entrada: ID de uma entidade existente, offset opcional (0), limit opcional (20, máximo 50). Procura coincidência documental, nome normalizado igual ou nome completo contido em outro; retorna IDs, revisões, motivos e indicadores de conflito de documento e tipo, sem devolver CPF/CNPJ bruto. O resultado é uma lista de candidatos, não uma confirmação de identidade. A comparação não é uma busca fuzzy exaustiva. A consulta jamais escreve ou executa unificação. Testes adicionados, aguardando CI.

## Incremento 3 — vínculo de contato sem titular

`cadastro.contato.vincular` exige concessão exata, resposta protegida, ID e revisão do Contato, ID e revisão da Entidade e motivo. Somente aceita contato cadastral vigente, com telefone válido, sem titular, sem histórico de Atendimento, sem conversa ou verificação de canal, sem período anterior ou pendência de transferência. Mantém ID, telefone, dados e canal; muda apenas titularidade cadastral e revisões. Reutiliza os guards e transação existentes. Não transfere contato de outra entidade. Testes sintéticos V47/V51 adicionados; ainda sem execução confirmada.
