# FunixERP AI Native — delegação de rotinas

Implementação em desenvolvimento (#418). Não cria credenciais nem libera o runtime de produção. O arquivo de credenciais por ambiente continua sob controle do gestor/administrador. O perfil delegado exige escopo explícito `delegate` e concessão `delegation: {id, operations}`, com lista de operações exatas (não aceita curingas); os escopos de leitura/escrita e gates existentes continuam obrigatórios.

- Cada identidade técnica delegada tem ator exclusivo. Não atribuir identidade nominal OAuth sem evidência.
- A concessão é verificada na autenticação e a operação na execução, antes de consultar recibo. Escopo sem concessão não herda o perfil legado. Revogar removendo a entrada inteira ou esvaziando a lista de operações; nunca converter uma credencial delegada em legado. Nenhum agente tem acesso ao arquivo.
- Há 20 escritas diretas rotineiras elegíveis, abrangendo Atendimento, composição em elaboração, diário, experiência, oficina, financeiro (cadastro de título, não pagamento/baixa), compras internas, estoque e tarefas. Atendimento não permite rejeição, encerramento, recusa explícita ou finalidade não comercial pela delegação. Regras de revisão, idempotência e proteções de domínio permanecem.
- O servidor registra o ID da concessão no recibo de mutação e não exige confirmação repetitiva para rotinas delegadas. Não aceita confirmação autodeclarada nesse perfil. Perfis legados continuam com o mesmo contrato supervisionado.
- Lotes, emissão, aceite, autorização técnica, recebimentos e documentos permanecem nos canais próprios; não estão liberados pelo perfil delegado. O gerador do MCP não oferece ferramentas de retorno protegido até que o transporte correspondente seja integrado e validado. Nenhuma alteração nas regras de produção da #415.
- Catálogo e gerador são aditivos. A lista de concessões não substitui a validação do ERP. Verificar testes HML/PROD simulados em SQLite sintético; ausência de ativação real.
