# Issue #456 — evolução cadastral MCP (incremento 1, candidato)

Adiciona `cadastro.editar` como escrita direta, de concessão explícita, resposta protegida e gate cadastral de produção existente. Não muda credenciais nem workflows. Exige ID canônico, revisão atual, motivo de até 240 caracteres e exatamente um campo: `text` (nome de entidade não provisória) ou `nickname` (apelido de contato vigente). Não permite alterar telefone, titularidade, documentos, papéis, canal, históricos ou vínculos. A operação antiga `cadastro.salvar` conserva suas restrições. O recibo idempotente existente registra revisões, campo e digests dos valores e motivo, sem texto cadastral bruto no log de mutações.

Candidato a CI, não homologado. Nenhum deploy, merge, alteração de credencial ou cadastro real. Pendentes: consulta de duplicidades, vínculo controlado, estado reversível e filtros, prévia e unificação supervisionada, testes ponta a ponta. Manter PR draft. Não ativar este incremento como entrega completa.

Implantação futura somente mediante autorização: validar CI, conceder operação exata em HML, gerar catálogo pelo gerador existente, homologar leitura protegida, edição, revisão obsoleta, revogação e replay. Não publicar workflow nem modificar gate produtivo nesta PR.
