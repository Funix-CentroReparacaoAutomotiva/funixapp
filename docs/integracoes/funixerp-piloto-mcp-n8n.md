# Piloto ChatGPT Plus → MCP OAuth do n8n → Operador IA

> Histórico. A referência operacional vigente é [Integração ChatGPT com o FUNIX ERP](funixerp-mcp.md). Os artefatos retirados estão na revisão `6136b60`.

A base é a revisão `b7622f1` da PR #417. O piloto usa duas definições n8n. O workflow pai usa MCP Server Trigger v2.1 com OAuth nativo e permissão de execução obrigatória. O filho usa a credencial de cabeçalho do Operador IA e devolve o resultado ao mesmo pedido. Não há tabela de resultados, credenciais no JSON, retry automático ou redirecionamento HTTP.

Há cinco ferramentas de negócio e `funix_descobrir`. A descoberta chama `operacoes.listar` com a credencial efetiva e só devolve a fatia canônica de HML. A interface da escrita expõe `id`, `revision`, `appendNote` e `idempotencyKey`. O filho recusa qualquer tentativa de passar `fields` ou trocar de operação para fora do catálogo. O ERP decide permissões, valida domínio e revisão, persiste e devolve o recibo. O OAuth do n8n protege a entrada. No ERP o ator é a credencial de serviço exclusiva do piloto, sem atribuição nominal ao usuário OAuth. Por isso a primeira janela fica restrita a uma pessoa autorizada a executar o workflow pai.

## O que a HML existente comprova

A [prova OAuth de escrita](https://n8n-eez8.srv2060217.hstgr.cloud/workflow/Q8fEyYr0wCL9KD1N) usa apenas ferramentas de Data Table. Ela comprova o transporte de teste. O [ensaio isolado](https://n8n-eez8.srv2060217.hstgr.cloud/workflow/v8cEQz8szlBpdvFY/executions/69553) tem registro de sucesso e usa candidata e SQLite descartáveis sem rede. Nenhuma dessas evidências atribui proveniência integral ao banco HML operacional ou identifica um destino alcançável pelo n8n para este piloto.

Para reaproveitar a infraestrutura, usar a mesma modalidade de ensaio descartável no host HML, com a versão desta branch. O comando local `scripts/operador-n8n/piloto-erp.ts` gera um SQLite novo, migra, semeia o Atendimento `FUNIX-PILOTO-SINTETICO` e a Experiência, levanta apenas a rota do Operador IA em loopback e encerra em 30 minutos. Não aceita `FUNIX_DATABASE_PATH` ou execução produtiva. Usar um host ou contêiner sem montagem de volumes instalados, sem arquivos de configuração produtivos e sem egress de integrações de negócio. Antes da exposição, registrar SHA, comando, montagens, caminho temporário, origem das fixtures, token dedicado, janela e modo de encerramento. O log de prontidão contém apenas metadados não sensíveis. Verificar 401 anônimo e 404 em outras rotas, e conferir uma única fixture na consulta autenticada. Encerrar e descartar se algum item não puder ser demonstrado.

## Preparação e validação futura

1. Gerar os dois modelos OFF localmente. Eles falham antes de qualquer requisição enquanto não houver configuração de proveniência e referências.

   ```sh
   node scripts/operador-n8n/piloto-mcp.mjs parent > piloto-mcp.off.json
   node scripts/operador-n8n/piloto-mcp.mjs child > piloto-erp.off.json
   ```

2. Após autorização específica para o ensaio remoto, iniciar a instância exclusivamente sintética com `node scripts/operador-n8n/piloto-erp.ts --synthetic-only ARQUIVO_PRIVADO PORTA`. Gerar token aleatório de 32 bytes em base64url por canal privado. Guardá-lo em arquivo privado e no n8n em uma credencial **Header Auth** com nome do cabeçalho `X-Funix-AI-Token`. Usar somente o ingresso HTTPS HML já disponível se for possível dedicar uma origem à instância descartável e encaminhar ao loopback somente `POST /api/integrations/ai-tools/v1`. Validar que a rota chega ao mesmo processo do manifesto, com certificado válido. Os hosts operacionais conhecidos são recusados pelo gerador.
3. Em projeto isolado no n8n, importar os modelos como **dois novos workflows inativos**, sem sobrescrever os existentes. Com os IDs assim obtidos, gerar os vínculos definitivos pelo mesmo comando com um segundo argumento apontando para um JSON privado com `target` (URL completa), `credentialId`, `credentialName`, `parentId`, `childId` e `provenanceVerified: true`. Aplicar os modelos gerados apenas nesses rascunhos autorizados. Conferir se a versão instalada reconhece o gatilho OAuth, o campo de inputs e a lista do único workflow autorizado a chamar o filho. Conferir que não há retenção de execuções ou de corpos no proxy, e que a saída retorna pelo MCP diretamente. Se a instância não impuser as restrições previstas, parar.
4. Para publicar temporariamente só o MCP pai, obter autorização específica para a URL, a pessoa e a janela. Com o usuário autorizado, adicionar a **URL Production** desse MCP no ChatGPT Plus com OAuth nativo e consentir. Conferir recusa para sessão sem acesso. Executar em sequência: descobrir, procurar `FUNIX-PILOTO-SINTETICO`, consultar o Atendimento, consultar sua Experiência, cruzar com o pátio e anotar `Nota sintética do piloto MCP`. Guardar somente IDs de requisição, recibo, resultado e revisão como evidência. Repetir a mesma nota com os mesmos argumentos e UUID, reler e verificar que a revisão subiu uma única vez. Repetir com nova chave e revisão obsoleta para observar `VERSION_CONFLICT`. Distinguir prompts do cliente de códigos do ERP.
5. Despublicar o pai, desconectar o app, revogar a credencial dedicada e remover o acesso temporário ao ERP. Encerrar o processo para apagar a base. Conferir que a rota publicada já não aceita chamadas. Não restaurar nem reutilizar as tabelas ou workflows de outros ensaios.

## Evidência local

`node --test server/tests/ai-operations.test.ts` executa os nós Code gerados com o HTTP real da API v1 em SQLite descartável. Confere descoberta, restrição de escrita, credencial sem competência, navegação, persistência e repetição. A inicialização do runner também foi verificada separadamente, com 401 sem token, 404 fora da rota e leitura da fixture ligada à Experiência. Esses ensaios não importaram workflows nem exerceram OAuth ou execução remota no n8n.
