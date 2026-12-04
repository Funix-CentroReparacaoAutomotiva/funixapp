# FunixERP — prova MCP direta da Issue #413

A prova usa MCP Streamable HTTP em loopback, porta efêmera e SDK oficial nos dois lados. O teste sobe o servidor explicitamente e cria seu próprio SQLite em diretório temporário. O entrypoint do ERP, o proxy, as imagens de runtime e os workflows existentes não carregam o servidor de prova. O servidor rejeita a ativação sem opção explícita, fora do modo sintético HML e com `NODE_ENV=production`. Ele não aceita caminho de banco, hostname ou credenciais externas. HML aqui é um perfil de execução local, sem uso do ambiente instalado.

## Executar localmente

Com Node 24, executar `npm ci` e `node --test server/tests/ai-mcp-proof.test.ts`. A prova entra na suíte de servidor que o CI existente já executa por `npm run check`. Para a regressão Web direcionada, usar o roteiro existente `node scripts/atendimento-vehicle-browser.mjs` com Playwright 1.56.1 e Chromium local.

| Ferramenta | Efeito |
| --- | --- |
| `funix_desafio` | Devolve o desafio sintético recebido e o ID da fixture concedida àquela identidade. |
| `funix_rascunho_consultar` | Retorna somente ID, revisão e estado da fixture concedida. Usa `atendimento.consultar` do Operador IA v1. |
| `funix_rascunho_alterar` | Muda o motivo da fixture entre dois valores sintéticos fixos, inclusive para restaurar o valor inicial. Usa `atendimento.editar`, revisão e recibo idempotente do Operador IA v1. Descoberta e execução exigem a competência de escrita. |

Duas credenciais aleatórias, geradas pelo teste e mantidas pelo cliente em memória, representam sujeitos diferentes. O ERP reutiliza a autenticação por hash do Operador IA. Cada concessão permite somente a fixture daquele sujeito. Revogar por meio do harness remove a concessão e seu hash. O cliente não define ator, escopo, campo livre de escrita ou confirmação. A escrita altera estado persistido e anuncia esse efeito no MCP.

A resposta é devolvida no próprio POST, com `Cache-Control: no-store`, sem sessão MCP persistida, tabela de resultados ou log de payload. O SQLite temporário conserva os registros sintéticos e recibos necessários para a prova. O encerramento normal remove banco e arquivo de hashes. Uma interrupção forçada pode deixar o diretório temporário sintético no host de teste. Credenciais, IDs aleatórios e respostas não são incluídos nos artefatos.

Os testes verificam recusa anônima, token inválido, ambiente incorreto, origem não admitida, descoberta por escopo, recusa de escrita sem competência, isolamento entre fixtures, revogação e retorno direto. Exercitam parâmetro extra, revisão obsoleta e rejeição de uma chave reutilizada com argumentos diferentes. Para simular resposta indisponível ao agente, descartam a resposta HTTP após a escrita e repetem o mesmo comando em outro cliente. O recibo original reaparece, a revisão avança uma única vez e uma escrita posterior restaura o valor inicial.

## Runbook para a prova futura no ChatGPT

**Pré-requisito humano mínimo.** A direção autoriza expressamente publicar por tempo delimitado uma instância isolada de HML sintética e designa a conta ou workspace e dois testadores. Um administrador com alçada habilita o app de teste e os testadores consentem no cliente. Usar o canal seguro suportado pelo workspace ou HTTPS com acesso restrito. O teste local desta PR usa Bearer efêmero e não valida OAuth, publicação ou prompts do ChatGPT.

1. Antes de conectar o app, integrar OAuth ao adaptador isolado e verificar emissor, audiência, validade e vínculo do sujeito autenticado com a concessão e fixture no servidor. Dar escrita a um testador e somente leitura ao outro. Usar tokens e audiência exclusivos da prova. Verificar em cliente de teste que anonimato, token inválido, outro ambiente e acesso sem concessão falham.
2. Conectar pelo ChatGPT na conta autorizada. Em cada identidade, descobrir as ferramentas, enviar um desafio sintético distinto e confirmar o retorno na própria sessão. Consultar a própria fixture e tentar o ID da outra. O retorno da outra fixture deve ser indistinguível de um ID inválido. Verificar que nenhum resultado aparece na outra sessão ou fica disponível em histórico de execução do servidor.
3. Com a identidade de escrita, consultar, alterar usando a revisão e reler. Comparar o estado com o recibo. Registrar cada prompt ou recusa do ChatGPT separadamente do código do MCP/ERP. Verificar que a identidade de leitura não descobre nem executa a escrita. Restaurar o estado com a revisão nova e uma nova chave.
4. Provocar revisão obsoleta e, separadamente, interromper a resposta de uma escrita sintética. Consultar o estado. Repetir somente com a chave e os argumentos originais. Conferir retorno do recibo e uma única alteração. Testar revogação durante uma sessão e repetir descoberta e chamada. Registrar versões, resultados, latência e códigos sem tokens ou payloads.
5. Desconectar o app, revogar os acessos, retirar a exposição e apagar as fixtures. Se o cliente não suportar OAuth, escrita, resposta direta ou o canal aprovado, registrar a condição observada. Usar o cliente SDK local ou outro cliente compatível para isolar a causa. Preservar o fluxo n8n existente e os controles do ERP durante a avaliação.

Toda atividade publicada, inclusive em HML, depende de autorização posterior. Esta fase não altera o modelo de aprovação de produção ou as permissões de workflows existentes.

## Fase 1B — ingresso HTTPS e OAuth

O adaptador desta fase é um servidor de recursos OAuth. O emissor fica em um IdP de teste separado, com duas contas sintéticas. Configurar no IdP Authorization Code com PKCE S256, metadados RFC 8414, JWKS e tokens de acesso JWT RFC 9068 (`typ: at+jwt`, RS256). A autorização e a troca de código devem respeitar o parâmetro `resource` com a URL HTTPS completa de `/mcp`. O token deve conter essa URL como audiência única, o escopo `funix.proof` e validade de até dez minutos. O sujeito assinado pelo emissor determina a competência fixa do ERP. O cliente não escolhe a competência pelo escopo.

O arquivo de configuração local contém apenas `resource`, `issuer`, `jwks`, `clients` (lista de entradas com `readerSubject`, `writerSubject` e `clientId`). As URLs são HTTPS e o JWKS pertence à origem do emissor. Iniciar em terminal privado com `node server/experimental/mcp-proof/run-oauth.ts --synthetic-hml CONFIG PORTA`. O processo dura no máximo 30 minutos, fica em 127.0.0.1 e usa banco criado do zero. No terminal, `revoke proof-1-reader` e `revoke proof-1-writer` revogam as concessões imediatamente e `stop` encerra ambos os acessos e remove o banco. Encerrar também o ingresso HTTPS e desabilitar o cliente temporário no IdP. Em modo OAuth, os tokens da prova local anterior são recusados.

Antes de habilitar o ingresso, executar a suíte MCP e confirmar que a instância não tem mounts ou variáveis dos serviços produtivos. Provisionar ingresso HTTPS exclusivo que encaminhe apenas `/mcp` e `/.well-known/oauth-protected-resource/mcp` ao loopback e não registre cabeçalhos de autorização ou corpos. Confirmar externamente certificado, metadados e HTTP 401 anônimo. Em seguida, um administrador do workspace ChatGPT com suporte a MCP personalizado e escrita cria um app em rascunho, configura a URL HTTPS do recurso e escolhe OAuth. Registrar no IdP o callback exato indicado pelo ChatGPT para o cliente predefinido. Inserir eventuais credenciais diretamente na configuração privada do workspace e nunca na conversa. Conectar as duas contas sintéticas separadamente e seguir o roteiro de descoberta e recusa acima.

A suíte local usa tokens assinados com chaves efêmeras e verifica os controles do servidor de recursos. A emissão interativa, o callback, o acesso externo ao JWKS e as confirmações do ChatGPT exigem a validação ponta a ponta no IdP e no workspace escolhidos.

### Piloto Auth0 e ngrok

1. No workspace pretendido, confirmar que um administrador pode criar um app MCP em rascunho com escrita. Conferir se a opção **Tunnel** lista um Secure MCP Tunnel utilizável. Se não houver túnel disponível, usar o domínio de desenvolvimento já atribuído à conta gratuita do ngrok. Reservar a URL antes de criar a API Auth0, pois `https://DOMINIO.ngrok-free.dev/mcp` é também a audiência exata.
2. Criar um tenant Auth0 exclusivo de teste. Habilitar **Resource Parameter Compatibility Profile**. Criar uma API com a URL completa de `/mcp` como identificador, perfil RFC 9068, RS256, vida de 600 segundos inclusive em fluxos de navegador e escopo `funix.proof`. Criar duas contas sintéticas e um cliente dedicado para Authorization Code com PKCE S256. Registrar somente o callback exato mostrado pelo ChatGPT. Para o piloto, solicitar somente `funix.proof`. Conferir se a configuração emite uma única audiência e evitar escopos que acrescentem recursos como UserInfo. Se o cliente ou o provedor exigir outra audiência, registrar a incompatibilidade.
3. Registrar o `clientId` do app Auth0 dedicado na lista `clients`. Os sujeitos vêm das duas contas do Auth0. Inserir credenciais do ngrok e do cliente OAuth diretamente em mecanismos privados dos respectivos serviços. Manter Traffic Inspector e qualquer exportação de eventos de tráfego com payload ou cabeçalhos desativados na conta. O launcher desativa inspeção e logs do agente, e encaminha apenas para o servidor de prova em loopback.
4. Com emissões reais via Authorization Code + PKCE, validar os access tokens de leitura e escrita de cada cliente na ordem da lista de configuração, pelo stdin privado de `node server/experimental/mcp-proof/check-issued-tokens.ts CONFIG`. O verificador usa a mesma validação do MCP e emite somente um resultado agregado. Não registrar o token ou incluir a linha de comando que o produziu em evidências da PR.
5. Com a verificação concluída, iniciar `node server/experimental/mcp-proof/run-oauth.ts --synthetic-hml CONFIG PORTA --ngrok`. O launcher verifica o desafio 401 local antes de iniciar o ngrok. Verificar externamente HTTPS, metadados, 401 sem token e 404 fora das rotas permitidas. No ChatGPT, concluir as conexões OAuth separadas e testar descoberta, escrita autorizada e recusas. Distinguir prompts do cliente e respostas do ERP.
6. Usar `stop` para encerrar antes do limite ou aguardar 30 minutos. O supervisor termina o ngrok junto com o servidor. Verificar externamente que o endereço deixou de chegar à prova e remover a conexão e o cliente temporários.

Referências oficiais: [MCP personalizado no ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt), [Auth0 e o parâmetro resource](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0), [domínio gratuito do ngrok](https://ngrok.com/docs/gateway/endpoints/agent-cli-quickstart).


### Segundo cliente de referência — Hermes Agent

Usar a mesma URL Streamable HTTP e o mesmo catálogo MCP. Registrar uma segunda aplicação OAuth no tenant sintético para o Hermes, com o callback exato dessa instalação e dois sujeitos distintos dos usados no ChatGPT. Inserir o segundo cliente em `clients`, com as respectivas identidades. O ERP vincula cada concessão ao par `client_id` + `sub` verificado e cria uma fixture independente por identidade. As concessões do segundo registro podem ser revogadas separadamente com `revoke proof-2-reader` e `revoke proof-2-writer`.

Em um perfil dedicado do Hermes, configurar o endpoint com `auth: oauth` e o cliente predefinido na seção `oauth`, conforme a versão instalada. Usar `hermes mcp login funixerp` e `hermes mcp test funixerp`. Completar o consentimento no navegador e manter tokens e credenciais no perfil privado. Repetir a descoberta, leitura e escrita com as duas identidades do Hermes. Verificar recusa ao consultar a fixture de outro cliente e revogar uma identidade enquanto a outra continua disponível.

Validar renovação em cada cliente quando o IdP e o cliente emitirem e usarem refresh token. Aguardar a expiração do access token, consultar novamente a mesma fixture e comprovar que o novo token preserva emissor, audiência, cliente, escopo e sujeito. Revogar a concessão e verificar recusa mesmo após renovação. Caso o refresh não seja suportado pela combinação escolhida, registrar e testar a reautenticação interativa. Ao encerrar, remover as conexões e os tokens persistidos dos perfis de teste. O teste automatizado cobre a aceitação de um novo access token para a mesma concessão. A troca real de refresh token depende da execução nos dois clientes.

[Referência OAuth e MCP do Hermes Agent](https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference)
