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

O arquivo de configuração local contém apenas `resource`, `issuer`, `jwks`, `readerSubject` e `writerSubject`. As URLs são HTTPS e o JWKS pertence à origem do emissor. Iniciar em terminal privado com `node server/experimental/mcp-proof/run-oauth.ts --synthetic-hml CONFIG PORTA`. O processo dura no máximo 30 minutos, fica em 127.0.0.1 e usa banco criado do zero. No terminal, `revoke-reader` e `revoke-writer` revogam as concessões imediatamente e `stop` encerra ambos os acessos e remove o banco. Encerrar também o ingresso HTTPS e desabilitar o cliente temporário no IdP. Em modo OAuth, os tokens da prova local anterior são recusados.

Antes de habilitar o ingresso, executar a suíte MCP e confirmar que a instância não tem mounts ou variáveis dos serviços produtivos. Provisionar ingresso HTTPS exclusivo que encaminhe apenas `/mcp` e `/.well-known/oauth-protected-resource/mcp` ao loopback e não registre cabeçalhos de autorização ou corpos. Confirmar externamente certificado, metadados e HTTP 401 anônimo. Em seguida, um administrador do workspace ChatGPT com suporte a MCP personalizado e escrita cria um app em rascunho, configura a URL HTTPS do recurso e escolhe OAuth. Registrar no IdP o callback exato indicado pelo ChatGPT para o cliente predefinido. Inserir eventuais credenciais diretamente na configuração privada do workspace e nunca na conversa. Conectar as duas contas sintéticas separadamente e seguir o roteiro de descoberta e recusa acima.

A suíte local usa tokens assinados com chaves efêmeras e verifica os controles do servidor de recursos. A emissão interativa, o callback, o acesso externo ao JWKS e as confirmações do ChatGPT exigem a validação ponta a ponta no IdP e no workspace escolhidos.
