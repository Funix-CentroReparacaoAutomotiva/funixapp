# Cilia V53 — migração explícita (candidata)

Base V52. V53 adiciona exclusivamente duas tabelas Cilia e índices/gatilhos próprios. Não altera registros existentes nem inicializa funcionalidades. A aplicação abre V53 somente quando previamente preparada; V52 continua V52. A preparação explícita deve ser executada inicialmente em cópia isolada com comparação de todas as tabelas existentes, integrity_check e foreign_key_check. Objetos Cilia preexistentes impedem migração automática: inventariar e reconciliar a trilha antes de qualquer importação de dados históricos.

Flags de prévia, consulta ao dicionário, memorização e criação de cenário permanecem desabilitadas por padrão. Não executar migração ou publicar enquanto a base atual e a PR #458 não estiverem conciliadas e os testes da candidata aprovados. Para retorno de aplicação anterior, manter a cópia V52 anterior e não tentar downgrade in-place. A autorização de publicação e de ativação dos fluxos de escrita é independente da inclusão deste código.

Pendências: testes reais de navegador da Central; verificação de integração com o ERP atual; tratamento do valor global com peças sem transferir custo ou margem automaticamente; homologação com documentos autorizados. Nenhuma alteração de banco ativo neste incremento.
