# Ensaio conjunto #461 — V51 → V52 → V53

O ensaio original #461 unia #458 na revisão 6e59615 e #460; sua candidata foi superada. A entrega reconciliada utiliza a main 36c9cc799db9c3b2894fc378c1d4147df6c2b898 (gestão cadastral 95eb067, sem escrita cadastro.unificar) e a branch da #460 como candidata única. Os testes históricos são evidência, não aprovação automática desta revisão. Não é autorização para publicação. O protocolo de ISSUE453_ATIVACAO_V52.md continua aplicável, com a adição da V53.

## Ensaio reproduzível

O novo teste utiliza orçamento emitido, OS e cache PDF sintéticos. A ferramenta server/rehearse-cilia-v53.ts recebe apenas o caminho de um snapshot V51 independente, fechado, sem WAL/journal/SHM, e seu SHA-256 esperado. Abre a origem read-only, cria duas cópias privadas descartáveis, verifica pré-condições V52 e migra explicitamente cada uma a V52 e V53. Compara todas as tabelas pré-existentes (exclui apenas recibos de migração e coluna redundante contacts.entity_id), quatro projeções cadastrais estáveis e objetos SQL não afetados. Confere integridade, FKs, inicialização sem upgrade automático, reexecução e origem intacta. Saída agregada, sem linhas nem identificadores. Cópias temporárias apagadas ao encerrar. A execução exige espaço para uma cópia de trabalho e SQLite; reservar capacidade e avaliar tempo em ambiente privado.

## Ensaio privado da nova revisão pendente

Obter snapshot independente autorizado da HML atual e respectivo hash, sem acessar o volume ativo pelo script. Executar em ambiente isolado sem credenciais de produção nem rede externa; não copiar o banco para GitHub. Conferir o relatório e testar imagens exatas da candidata com cópia adicional. Nenhum envio WhatsApp, emissão real ou alteração de flags. Se houver divergência, bloquear a publicação. A migração e troca de volume em ambiente ativo exigem autorização específica e preservação do snapshot final V51 com o protocolo de escritores/fila durável e reconciliação de rollback. Não usar o script para corte; ele apaga as cópias de ensaio.
