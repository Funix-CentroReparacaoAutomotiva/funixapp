# FUNIX — Gate de homologação fiscal (#176 / PR #411)

Data da revisão: 04/12/2026. Proposta técnica, não autorização de uso de A1, infraestrutura ou transmissão.

## Evidência já obtida

Revisão 311322764384596a0880a2fd931b19487a746990: 11 workflows aprovados. Execução fiscal 47283651026: 53/53 testes Node, 7/7 testes adicionais do fluxo assinado em loopback mTLS, 4 DPS assinadas + verificação independente e 4 controles de adulteração; XSD 24/11 validado. Swagger restrito obtido posteriormente pelo proprietário no Chrome (ver evidência abaixo). Não equivale a autorização fiscal ou validação de cadeia ICP-Brasil.

## Evidência de 04/12/2026 — acesso pelo Windows e contrato OpenAPI

Direção informa A1 instalado e arquivo disponível no Windows da empresa. Consulta HEAD via PowerShell retornou HTTP 403 (relato do proprietário), usando identificador fictício, sem emissão. Chrome solicitou seleção de certificado; proprietário selecionou o A1 correto e abriu a documentação de produção restrita. Isso confirma acesso à documentação, não autorização da operação fiscal.

OpenAPI 2.0, API NFS-e - Sefin Nacional v1, JSON fornecido pelo proprietário a partir do download da documentação oficial, exemplo de data 2026-12-04T11:12:22.538609-03:00. SHA-256 da linha JSON UTF-8 recebida, sem delimitadores Markdown e sem newline: cc545a437d631c4dbb705f5634ecc153b14f205cf18bc4328ee6d089252e3aa6. O conteúdo público não inclui credenciais.

- host: sefin.producaorestrita.nfse.gov.br; basePath: /SefinNacional; schemes: ["http"]. O teste anterior usou HTTPS com /API/SefinNacional/. Não trocar para HTTP: a descrição exige mTLS. GET via Chrome confirmou a rota HTTPS declarada, sem /API; ver resultados abaixo.
- GET /dps/{id}: 200, 400, 404. HEAD /dps/{id}: 200, 400, 404. 403 não está listado para HEAD, portanto não interpretar como prova de certificado inválido.
- POST /nfse: JSON dpsXmlGZipB64; 201, 400, 403, 500. Sucesso exige tipoAmbiente, versaoAplicativo, dataHoraProcessamento, idDps, chaveAcesso, nfseXmlGZipB64; alertas opcional. Erro exige tipoAmbiente, versaoAplicativo, dataHoraProcessamento, erros; idDPS (maiúsculas distintas) opcional.
- GET /dps/{id} sucesso exige tipoAmbiente, versaoAplicativo, dataHoraProcessamento, idDps, chaveAcesso; GET /nfse/{chaveAcesso} sucesso exige tipoAmbiente, versaoAplicativo, dataHoraProcessamento, chaveAcesso, nfseXmlGZipB64. Chave v1: 50 números. Erro de consulta: objeto erro (singular).
- POST /nfse/{chaveAcesso}/eventos: pedidoRegistroEventoXmlGZipB64; 201, 400, 401. Cancelamento depende do leiaute e regras de evento, não apenas do endpoint.
- Documentação confirma TLS com autenticação mútua, A1/A3 ICP-Brasil com autenticação cliente, XMLDSIG, XML 1.0 UTF-8, JSON, GZip/Base64. Não especifica nesta descrição o algoritmo de assinatura DPS; segue pendente.
- DANFSe e parâmetros municipais aparecem como serviços movidos para ADN; validar situação atual antes de implementação. Não deduzir disponibilidade pelo índice.

Resultados efetivos relatados pela direção (Chrome, certificado selecionado):
- GET HTTPS /SefinNacional/dps/DPS311860120000000000000000123000000000000001, 04/12/2026 11:13:53 -03:00: tipoAmbiente=2, E2400, ID deve conter 42 números.
- GET HTTPS /SefinNacional/dps/311860120000000000000000123000000000000001, 04/12/2026 11:14:15 -03:00: tipoAmbiente=0, E2404, nenhuma NFS-e gerada para a DPS. Status HTTP não informado. Retorno de regra de negócio, não prova de permissão de emissão ou de vínculo ao titular. Nenhuma transmissão.
- Corrigidos prefixo da rota e serialização do ID para consultas; Id no XML mantém DPS + 42 dígitos. Correspondência exata aceita as duas representações de idDps em resposta de sucesso, ainda não observada em homologação. Erros, inclusive tipoAmbiente=0, não autorizam nem liberam retransmissão. HEAD corrigido ainda não executado no Windows.
- Próximo gate: preparação do emissor restrito real e definição de dados fiscais de teste, mediante autorização específica. Sem alteração da VPS, exportação de certificado ou senha.

## Pré-condições para consulta somente leitura

1. Direção identifica onde o A1 se encontra (computador controlado da FUNIX ou armazenamento seguro já existente) e autoriza explicitamente consulta HEAD no ambiente nacional de produção restrita. Não solicitar upload de PFX ou senha em chat, e-mail, GitHub, artefatos, logs ou n8n. Não procurar segredos em serviços ou diretórios sem autorização.
2. Administrador autorizado provisiona arquivo PFX e senha exata (UTF-8, sem newline acrescentado) em diretório dedicado, protegido de escrita e leitura por terceiros, fora do checkout, backup comum e volumes produtivos. Processo dedicado sem privilégios administrativos; arquivos regulares com owner do processo e modo 0600 (0400 também possível). Evitar cópia desnecessária e definir remoção/revogação do acesso após o ensaio. Não presumir que a infraestrutura atual já atende isso; verificar. A1 possui poderes além de NFS-e, e a produção restrita não limita por si só os poderes da chave privada.
3. Confirmar localmente titularidade, vigência e cadeia do A1 e identidade fiscal da FUNIX; confirmar ID de DPS de teste a consultar, sem escolher número produtivo ou criar uma nota. Se for necessário usar VPS/HML, obter autorização específica e observar docs/entregas/HML_OPERACAO_ATUALIZADOR.md. Não montar A1 real no ERP, CI, n8n ou serviços HML genéricos nesta etapa.
4. Executar somente scripts/fiscal/nfse-hml-preflight.mjs, da revisão exata verificada, com argumento head-hml-read-only e ID aprovado. As variáveis FUNIX_NFSE_PFX_FILE e FUNIX_NFSE_PASSWORD_FILE contêm apenas caminhos absolutos protegidos. O comando verifica proprietário/permissões, rejeita symlink no último componente, limita leitura, valida carregamento TLS e chama HEAD fixo da SEFIN restrita. Não loga dados ou erros brutos; retorna tipo de resultado/status HTTP/retryAllowed=false. Diretórios ancestrais confiáveis são requisito de provisionamento. Limpar acesso temporário após o teste.
5. Registrar apenas resultado sanitizado, data, ambiente e SHA. Um HTTP 404, 403 ou 200 não é prova suficiente de titularidade, aceitação de assinatura, existência fiscal ou autorização de emissão; interpretar conforme contrato confirmado. Nada de POST ou repetição automática.

## Gate seguinte: emissão oficial de teste

- Contrato v1 da produção restrita recebido; rota HTTPS GET confirmada; revalidar versão antes da emissão. Confirmar perfil exigido para assinatura DPS e regras fiscais atuais. Obter informações por canal autorizado; nunca compartilhar segredo.
- Confirmar com contabilidade regime, código de serviço, parâmetros de tributos, ISS/competência e tomador/destinatário, inclusive associação com destinatário distinto. Dados históricos são referência, não regra.
- Revalidar XSD e contrato antes do teste. Cronograma oficial atualizado 02/12/2026: releases 1/2 produção em 07/12; release 3 restrita e produção em 07/12, com mudança anunciada de composição da chave de acesso (série DPS e quatro caracteres alfanuméricos; especificação v1.02 a publicar). A atual regex de 50 dígitos é provisória: não relaxar nem presumir o novo formato antes de documentação confirmada. Release 4 (Simples Nacional) previsto para 24/12 nos dois ambientes. Fonte https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009 .
- Implementar caminho restrito real com bloqueio explícito de produção, configuração de série/numeração de teste sem colisão, signer autorizado, persistência, verificação do documento retornado e proteção de segredo. Hoje apenas a fixture loopback tem POST; não há emissor real pronto. Não remover controles sintéticos para habilitar o A1.
- Obter autorização específica para a primeira transmissão, com dados de teste permitidos pelo ambiente governamental, valor e tomador confirmados. Um único envio, consultar em caso de incerteza, guardar evidência oficial em armazenamento protegido. A confirmação de homologação não autoriza produção.

Fontes oficiais: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao ; https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita ; https://www.gov.br/nfse/pt-br/perguntas-frequentes/teste-do-perguntas .

Sem uso do Codex, A1 real, consulta autenticada, alteração de infraestrutura, merge, deploy ou produção até autorização aplicável.

## Etapa 18 — candidato de envio local Windows (04/12/2026)

CI fiscal 47355484053 aprovou preparação local, incluindo o gerador e a reserva. Assinatura Windows e verificação independente aprovadas anteriormente no CI 47355160282. Novos arquivos: nfse-local-dispatch.mjs (diário durável), nfse-windows-submit.ps1 (candidato de transporte), nfse-local-dispatch.test.mjs e controles Windows no workflow fiscal. Não é liberação operacional.

- Usa exclusivamente a URL HTTPS restrita confirmada para GET; POST /nfse está documentado, mas ainda não exercitado na SEFIN.
- Lê o XML da reserva SQLite do primeiro ensaio, não de arquivo editável. Verifica os hashes dos quatro XSDs oficiais necessários, valida o XML antes e após assinatura, exige certificado vigente com chave privada, correspondência conservadora do CNPJ no subject e cadeia Windows com política de autenticação cliente e revogação online. A correspondência do subject é deliberadamente restritiva: se falhar, investigar OID ICP-Brasil, não remover controle.
- Requer confirmação explícita local de uma emissão em homologação. Consulta a DPS exata e só prossegue com HTTP 404 + E2404 e ambiente 0/2. O teste anterior observou E2404/ambiente 0, mas não informou status HTTP; o 404 é o status documentado. A série deve estar reservada exclusivamente para o ensaio.
- Antes do POST, uma transação SQLite grava XML assinado, SHA-256 e JSON exato de envio e altera a reserva para reconciliation_required. O transmissor envia os bytes UTF-8 do JSON persistido, sem redirecionamento ou repetição na lógica da aplicação. Resposta limitada, armazenada no diário; somente HTTP/status e códigos sanitizados aparecem no console. A resposta 201 com identidade e ambiente compatíveis é candidato não verificado, não autorização persistida. Qualquer incerteza bloqueia reenvio.
- O candidato exige revisão do contrato a partir de 07/12/2026 00:00 -03:00. Não é necessário concluir o teste antes da data; atualizar o adaptador conforme publicação oficial, sem presumir compatibilidade. Em 24/12 estão previstas alterações adicionais do Simples Nacional.
- Pendente: validação do novo CI (inclui XSD nativo Windows e regras de pré-consulta; não testa HTTPS real do Windows), confirmar algoritmo oficial de assinatura e dados fiscais com contabilidade, CNPJ/identidade do A1 e disponibilidade de série, consolidar pacote local revisado e testar recuperação/validação da NFS-e devolvida. Verificar permissões da pasta local e evitar transcrição/logs contendo CPF e XML. Não usar dados reais no CI. Sem autorização de transmissão, não executar Invoke-FunixRestrictedTrial.

## Etapa 19 — recuperação local sem reenvio (04/12/2026)

Fiscal CI 47356221597: jobs reference e windows-signature aprovados (incluindo XSD e pré-condições). A execução não fez POST governamental nem validou transporte Windows com o A1 real.

- Recuperação separada por Recover-FunixRestrictedTrial, requer envio já registrado em reconciliation_required. Seleção local do A1, confirmação CONSULTAR, GET da DPS exata e GET da NFS-e por chave de acesso; não reserva, não assina e não invoca o caminho POST. Só aceita respostas 200, ambiente 2 e correspondência exata de DPS/chave. Chave v1 de 50 dígitos; novo formato depende da documentação oficial.
- Diário fiscal_local_recovery armazena as duas respostas, chave e SHA-256 do XML descompactado em transação. Idempotência por identidade e conteúdo, rejeição de resposta divergente da recuperação anterior ou do POST original. Recuperação ainda é unverified_candidate: não altera estado de autorização nem desbloqueia a emissão, inclusive após 404, erro de rede ou processo interrompido.
- Testes adicionais: tentativa sem envio prévio, 404 sem desbloqueio, recuperação após perda de resposta e reabertura do SQLite, identidade/ambiente/chave/compressão divergentes e conflito com resposta original. Novos commits aguardam confirmação do CI. Não foram realizados testes reais com o certificado ou a API.
- Antes do primeiro POST, validar perfil fiscal com a contabilidade (código 141201, Simples/regime municipal, percentual total de tributos, NBS e grupo federal aplicáveis, não retenção para PF, competência), série exclusiva e autorização de uso dos dados do tomador. Não registrar CPF ou endereço no repositório. Conferir também revisão oficial a partir de 07/12, aceitar apenas o leiaute confirmado.
- Ainda falta validar a NFS-e candidata (XSD, assinatura oficial/cadeia confiável, ambiente, dados fiscais e identidade da DPS reservada), consolidar procedimento local e obter autorização específica de uma emissão. Nenhum retorno 201/200 é, isoladamente, suficiente para registrar autorização no ERP.

## Etapa 20 — verificação independente da NFS-e devolvida (04/12/2026)

Revisão 3580eed: CI geral e job fiscal Linux aprovados, job Windows falhou no parser PowerShell (substituição textual introduziu bloco duplicado na rota note); reparado a partir da revisão anterior funcional, commit 7e36d5b. Nova execução ainda precisa ser confirmada.

- nfse-verify-return.py lê o diário SQLite em modo somente leitura, confere hash do XML assinado e correspondência com o corpo originalmente transmitido, recupera o candidato do POST 201 ou dos dois GETs registrados. Não altera estado, não acessa rede ou chave privada.
- Valida XSD v1.01 (hashes fixados), ambiente 2 na DPS, identidade, chave, emitente, conteúdo integral da infDPS e valor líquido de R$100 sem retenção, status 100. Comparação conservadora; normalização da SEFIN ou representação não observada exigem investigação, não flexibilização automática.
- Verifica digest e RSA-SHA256 da assinatura externa da NFS-e, com canonicalização exclusiva com comentários (perfil observado em XMLs históricos oficiais, distinto do candidato de assinatura da DPS), estrutura/referência única e ausência de IDs extras. Certificado embutido prova apenas consistência criptográfica; NÃO é fonte confiável para decidir autenticidade. Resultado cryptographically_consistent_candidate, chainVerified=false, authorizationRecorded=false, retryAllowed=false.
- Testes sintéticos de sucesso sem confiança, alteração de valores/emitente/ambiente/tomador, chave, esquema e assinatura foram adicionados ao CI. Sem XML real ou informação pessoal no Git.
- Bloqueadores: CI da nova revisão; confirmação independente da cadeia ICP-Brasil e identidade do assinante governamental, perfil oficial vigente e eventual normalização/assinatura interna da DPS retornada, revisão de leiaute e chave prevista a partir de 07/12, dados fiscais/numeração e autorização específica de transmissão. Nenhuma liberação operacional ou novo envio.
