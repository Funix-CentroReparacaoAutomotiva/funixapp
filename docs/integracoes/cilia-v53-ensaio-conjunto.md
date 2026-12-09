# Ensaio conjunto #461 — V51 → V52 → V53

A candidata une #458 (já em HML conforme registro da PR) e #460. Não é autorização para publicação. O protocolo de ISSUE453_ATIVACAO_V52.md continua aplicável, com a adição da V53.

## Ensaio reproduzível

O novo teste utiliza orçamento emitido, OS e cache PDF sintéticos. A ferramenta server/rehearse-cilia-v53.ts recebe apenas o caminho de um snapshot V51 independente, fechado, sem WAL/journal/SHM, e seu SHA-256 esperado. Abre a origem read-only, cria duas cópias privadas descartáveis, verifica pré-condições V52 e migra explicitamente cada uma a V52 e V53. Compara todas as tabelas pré-existentes (exclui apenas recibos de migração e coluna redundante contacts.entity_id), quatro projeções cadastrais estáveis e objetos SQL não afetados. Confere integridade, FKs, inicialização sem upgrade automático, reexecução e origem intacta. Saída agregada, sem linhas nem identificadores. Cópias temporárias apagadas ao encerrar. A execução exige espaço para uma cópia de trabalho e SQLite; reservar capacidade e avaliar tempo em ambiente privado.

## Ensaio privado pendente

Obter snapshot independente autorizado da HML atual e respectivo hash, sem acessar o volume ativo pelo script. Executar em ambiente isolado sem credenciais de produção nem rede externa; não copiar o banco para GitHub. Conferir o relatório e testar imagens exatas da candidata com cópia adicional. Nenhum envio WhatsApp, emissão real ou alteração de flags. Se houver divergência, bloquear a publicação. A migração e troca de volume em ambiente ativo exigem autorização específica e preservação do snapshot final V51 com o protocolo de escritores/fila durável e reconciliação de rollback. Não usar o script para corte; ele apaga as cópias de ensaio.
