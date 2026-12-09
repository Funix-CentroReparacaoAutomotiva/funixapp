# Inventário físico V51 — pré-requisito da consolidação

Branch independente da PR #450, base V51 `4f160899`. Não altera runtime, dados, migrações, workflows, HML ou produção.

O inventário anterior `inventory-customer-copy.ts` só aceita V23–V48; consulta colunas escalares removidas na V49. O novo comando é exclusivo V51.

## Execução autorizada somente em cópia independente e conferida

```sh
node server/inventory-v51-schema-copy.ts COPIA_V51 SHA256 RELATORIO_PRIVADO_NOVO.json
```

Origem aberta read-only, transação de leitura, SHA256 antes/depois, sem WAL/journal/SHM. Saída agregada no terminal; relatório privado novo (0600) com DDL, colunas inclusive geradas, PK, FK, índices (incluindo expressão e índices parciais), views, triggers, contagem por tabela e dependências textuais. Nenhum conteúdo cadastral, mensagem, documento ou ID individual é consultado para exportação. Não publicar relatório privado em Git.

A existência de uma dependência textual não prova consumo efetivo; ausência de correspondência não prova obsolescência. Cruzar com consumidores TypeScript, rotas, jobs, scripts de manutenção, integração e testes. O inventário sintetizado não equivale ao inventário produtivo.

## Sequência de consolidação proposta

1. Conferir integridade, dependências FK de `customer_records`, divergência `contacts.entity_id/owner_entity_id`, referências não tipadas e cobertura de Contato principal.
2. Retirar a duplicidade de titularidade somente após reescrever consumidores e preservar invariantes de transferência. A âncora `customer_records` é usada por FKs e compatibilidade: não apagar antes de migrar todos os dependentes.
3. Unificar as identidades técnicas e vínculos de conversa, preservando IDs/recibos e períodos de titularidade. Views de compatibilidade não são fontes autônomas.
4. Resíduos Coda: inventariar FKs/consumidores e preservar backup/restauração; não excluir nesta entrega.
5. Comparar em cópia privada antes/depois com os mesmos dados, testes sintéticos, rollback, zero FK e ausência de escrita/efeito externo. Nenhuma migração ou retirada física aprovada nesta PR.

Testes sintéticos verificam metadados físicos, duas FKs de titularidade, guarda de canal, índice único, ausência de valores pessoais e rejeição de V48.
