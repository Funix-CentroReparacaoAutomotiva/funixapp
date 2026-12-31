# Reconciliação comercial de 2027 na HML

## Fontes e limites

O arquivo `config/pricing-2027-reference.json` contém os 276 valores da matriz `serviceCalibration.target.matrix.rows` em `technical/solution-economics-review.json` do funix-conhecimento, blob `9330da15a47b3af4ed726e4b67e09e677072ddd9`. Os códigos técnicos dm, pintura_roda e revitalizacao_couro foram associados a desmontagem_e_montagem, pintura_de_roda e revitalizacao_de_couro. As faixas das rodas receberam o separador do candidato. Os valores foram preservados.

O cotejo com `technical/service-review.json`, blob `8edab246009429609442ea8fc7e52784ed42ce1d`, confirmou 24 identidades de serviços e 60 identidades históricas de dimensões. Os IDs de serviços aposentados e dimensões legadas retiradas estão no candidato. A retirada desativa e registra a revisão do cadastro. A aplicação mantém a configuração histórica dos itens desativados e preserva o ID de Ducha, cuja oferta é bloqueada na seleção.

Para Funilaria 3G/4G/5G, Desmontagem e Montagem PP, Pintura Degradê e HH de Elétrica, Mecânica, Tapeçaria e Vidraçaria, a auditoria procura uma única dimensão do mesmo serviço pelo nome normalizado. Cadastro inativo ou ambíguo exige conciliação. Sem cadastro correspondente, o plano reserva a identidade `funix:2027:<serviceCode>:<dimensionCode>`. O relatório distingue identidades encontradas (`matched`) das propostas (`additions`). Nenhum ID histórico é reaproveitado para outra finalidade.

As execuções n8n 111069 e 111098 de 25/12/2026 trazem esquema e contagens, insuficientes para confirmar as nove relações atuais ou suas energias. A execução 119788 não obteve a consulta HML. O conector ERP HML retornou erro de interpretação JSON. A validação local usou SQLite sintético. As nove identidades e respectivos parâmetros dependem da conferência operacional.

## Verificação e aplicação

Executar no checkout da mesma revisão da API, com Node 24. Conferir o volume efetivo da API no Compose do projeto funix-hml antes de definir `FUNIX_DATABASE_PATH`. A referência antiga indica app-data e a conferência institucional de dezembro usa persistent-data. Usar exclusivamente o banco efetivo da HML.

```sh
node --test --test-isolation=none scripts/tests/pricing-2027-catalog.test.mjs
node scripts/check-pricing-2027.mjs
node scripts/audit-pricing-2027.mjs
```

A auditoria abre o banco em leitura. Saída 2 indica pendências. Para dimensões sem etapas, `FUNIX_PRICING_STAGES` pode indicar um arquivo JSON local validado pela área técnica. Usar lista de objetos com `serviceId`, `dimensionId` exato do plano e `stages` no formato TechnicalStage da aplicação. Não inferir energias por porte, preço ou similaridade de nome. Uma divergência de etapas existentes bloqueia a aplicação. Corrigir divergências na fonte antes de prosseguir. Preço especial nas linhas alvo, FC explicitamente pendente de serviço remunerado, identidades ou fatores ambíguos e itens ativos não conciliados também impedem a atualização.

Com auditoria limpa e a API HML em manutenção, definir `BACKUP_HML` como arquivo novo em diretório protegido no servidor da HML. Executar apenas nesta janela.

```sh
node scripts/audit-pricing-2027.mjs --apply-hml "${BACKUP_HML:?}"
node scripts/audit-pricing-2027.mjs
```

O processo mantém bloqueio de escrita SQLite, copia o banco pela API de backup, confere quick_check e a configuração original, registra o histórico do catálogo e atualiza a revisão em uma transação. Valida as 276 referências antes e após a escrita. A conferência posterior deve informar 69 correspondências, nenhuma pendência e changed=false. Guardar revisão e resultado da conferência, sem publicar o banco ou seus dados. Após reinício, validar fluxos comerciais na aplicação antes de liberar novos lançamentos.

## Recuperação

Erro na transação desfaz automaticamente as alterações. Confirmar a revisão anterior e a integridade do banco. Se a falha for posterior ao commit, manter a HML sem escritas, preservar o banco afetado com seus arquivos WAL e SHM e verificar se houve lançamentos posteriores ao backup. Havendo novas escritas, reconciliar em cópia isolada antes de qualquer restauração. Sem novas escritas, com todos os processos parados, restaurar uma cópia do backup conferido em diretório limpo com as permissões originais, sem WAL ou SHM da versão posterior. Restaurar também a versão compatível da aplicação conforme HML_OPERACAO_ATUALIZADOR.md. Validar integridade, revisão, contagens e vínculos antes de reabrir.
