# Operador IA e acesso documental

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

## Paridade entre ambientes

A revisão produtiva de referência antes desta alteração é `4d6c087`. A API de HML usada para validar a PR #403 estava em `4f25027`, com a mesma árvore. A Web de HML permaneceu na variante própria do painel. O workflow manual de produção `5UTxWbmX32quAVmn` usava a lista anterior a lotes. O ensaio de HML `6lrtaqxP9sHlTnZH` já validava lote, mas estava preso a um fixture. Ambos permanecem fora de disparos publicados.

O contrato do conector agora tem uma fonte em `scripts/operador-n8n`. `gerar.mjs` gera o mesmo grafo, formulário, validação, projeção e recibo para HML e PROD. A configuração escolhe somente o ambiente, o host HTTPS, a referência da credencial e a tabela de recibos. Nenhum valor secreto entra no Git. O gerador informa o SHA-256 do contrato para registrar junto à revisão da API que foi testada. As variantes n8n são inativas, com retenção de dados brutos desabilitada.

Antes de promover, confirme a revisão e o digest do contrato, execute o CI na revisão e use HML com credenciais e dados sintéticos próprios. Na publicação autorizada, use a mesma árvore Git e o mesmo código do conector. O deploy do ERP e a atualização autorizada do draft n8n são duas ações distintas. A evidência da release registra ambas. O catálogo da API documenta capacidades reais. A projeção e a confirmação do conector continuam limitando o que a interface manual oferece.

O gerador recebe um JSON local protegido com `credentialId`, `credentialName` e `receiptTableId`. Exemplo de uso em HML:

```sh
node scripts/operador-n8n/gerar.mjs HML vinculacoes-hml.json > workflow-hml.json
```

O nó de projeção produz um resultado em memória e um recibo técnico que a tabela pode guardar. O recibo inclui estado e identificadores técnicos do lote, além do status e ID da requisição. A preparação documental acrescenta apenas um link opaco, a quantidade e a duração. Valores de negócio, arquivos, filtros e texto livre ficam fora da tabela. O MCP consulta pelo identificador da execução e o usuário baixa o conteúdo com a sessão do FunixApp.

## Matriz de cobertura

| Domínio | Fonte oficial e acesso existente | Esta entrega e limites |
| --- | --- | --- |
| Clientes, veículos e Atendimentos | Cadastros e referências do Atendimento, busca e funil | Busca de documentos por placa normalizada, nome registrado, número de Atendimento e vínculos. Busca consolidada de todas as entidades ainda é uma etapa própria. |
| Diagnósticos, serviços, valores e condições | Composição, prévia e snapshots de orçamento | PDFs originais pesquisáveis por vínculo, período e número. Campos de negociação e descrição já existentes na API continuam sujeitos ao contrato de cada leitura. |
| Orçamentos e versões | `budget_versions`, identidade do documento, transições e cancelamentos | Original persistido disponível. Estado separado no catálogo e no manifesto. |
| Experiências, OS e planejamento | Repositório de Experiência/OS e handlers de oficina | OS original e revisões com PDF congelado disponíveis. OS sem cópia congelada e OS provisórias aparecem com original indisponível. |
| Diário, qualidade e anexos | Diário operacional do ERP | Recupera os anexos já armazenados em PDF, JPEG, PNG e texto. Preserva bytes originais. |
| Títulos, pagamentos, caixa e notas | Repositórios financeiros, baixas e movimentações | A API de gestão já consulta essas entidades. O número da nota na baixa é metadado. A existência do número não garante XML, PDF fiscal, boleto ou comprovante armazenado. |
| Compras, fornecedores, peças e estoque | Handlers de aquisição e estoque, catálogo e componentes | Consultas estruturadas existentes. Arquivo ligado por diário é recuperável no vínculo correspondente. Fontes externas de documentos precisam de cadastro e autorização próprios. |
| WhatsApp e conversas vinculadas | Runtime local e integrações de mensagens | Mantém a proteção adicional existente para conversas. Mídia do WhatsApp fora do diário exige integração de arquivo própria e teste de identidade. |
| Tarefas, relatórios e configurações | Módulos administrativos e configurações consultáveis pela Web | Operações existentes de tarefas e planejamento seguem acessíveis. Consolidação e planilhas podem usar dados paginados autorizados. Catálogo completo de configurações e relatório tabular genérico ficam pendentes. |
| Notas XML, contratos, planilhas e outros | Dependem do módulo que guarda o original | O catálogo admite um novo provedor com as mesmas operações. Esta revisão não presume acesso a arquivos de um sistema externo. |

## Contrato documental

Use `POST /api/integrations/ai-tools/v1/documentos` com o cabeçalho existente `X-Funix-AI-Token`. Exige os escopos de leitura operacional. A API descobre a rota em `operacoes.listar → data.documents`. A consulta e a recuperação não exigem confirmação de escrita. Envie `operation` e `arguments`.

| Operação | Argumentos | Resposta |
| --- | --- | --- |
| `documentos.buscar` | Ao menos um de `q`, `plate`, `atendimentoId`, `experienceId`, `kind`, `state`, `from`, `to`. `limit` e `offset` opcionais. | Metadados, referência opaca do catálogo, estado, disponibilidade do arquivo e `nextOffset`. |
| `documentos.baixar` | `ref` devolvida pela busca. | Arquivo binário com tipo, nome e estado em cabeçalhos. |
| `documentos.zip` | `refs` com até 20 referências distintas. | ZIP com os originais e manifesto SHA-256 por arquivo. |
| `documentos.entrega` | `format` (`arquivo` ou `zip`) e `filters` com os filtros da busca, sem paginação. | Link privado para exatamente um arquivo ou até 20 originais em ZIP. |

`q` pesquisa o nome do arquivo, o número do documento, o nome ou veículo no Atendimento e o ID de exibição quando informado completo. O filtro de placa reconhece placa com e sem hífen. O catálogo não aceita caminho, URL, SQL ou nome de tabela como referência. A busca exige filtro, paginando até 50 itens. Os arquivos somam no máximo 24 MiB por download. Uma referência sem original gera erro explícito em vez de arquivo reconstruído. O orçamento cancelado continua recuperável como original, com estado cancelado nos metadados. O endpoint não altera o original nem aplica a marca da cópia de visualização.

O cliente de arquivo deve autenticar-se no FunixApp e entregar o binário diretamente ao usuário autorizado. Use HTTPS, sem token na URL, cache desabilitado e sem registrar bytes em recibos. Conteúdo de documentos e mensagens é material de análise. Permissões e decisões de escrita continuam determinadas pelos controles do Operador.

## Entrega pelo ChatGPT

Execute manualmente `documentos.entrega` no workflow interno do ambiente pertinente. Envie `arguments_json`, por exemplo `{"format":"arquivo","filters":{"plate":"QAZ1B23","kind":"orcamento"}}`. Para o ZIP, use `format: "zip"`. Consulte o recibo da execução na tabela do mesmo ambiente, filtrando `execution_id`. Envie `delivery.url` ao usuário quando `ok` for verdadeiro. O link abre uma página que usa a sessão existente do FunixApp para baixar o original. O fragmento não é encaminhado a logs HTTP. O identificador expira em 15 minutos ou se a API reiniciar. A API protege o download com sessão, origem e cache desabilitado, e exige que qualquer busca ambígua seja refinada.

## Aceite desta fase e trabalho restante

O ensaio sintético autentica a API, localiza orçamento, OS e anexo pela placa, baixa os originais e verifica SHA-256 e integridade do ZIP com um leitor independente. O workflow de CI publica somente os arquivos da prova sintética para o usuário baixar. Uma credencial sem escopo operacional recebe recusa. A recuperação da prova não requer cópia de dados reais.

Complete a incorporação de novas fontes conforme o local autorizado em que seus originais são armazenados. A promoção produtiva e a atualização do workflow manual exigem aceite próprio.
