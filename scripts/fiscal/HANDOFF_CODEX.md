# FUNIX — NFS-e: continuidade consolidada (#176 / PR #411)

Data: 04/12/2026. Escopo de desenvolvimento isolado, sem merge, deploy ou emissão produtiva.

## Objetivo da próxima entrega

Transformar os ensaios existentes em um motor fiscal Node 24/TypeScript verificável, capaz de gerar, validar, assinar e preparar a transmissão de DPS à SEFIN Nacional em produção restrita, com recuperação segura de resposta indeterminada. Marco funcional final desta fase: autorização oficial em produção restrita e consulta da NFS-e correspondente, **condicionadas** à disponibilização segura do A1 e autorização específica para teste externo. Se isso não estiver disponível, entregar todos os testes offline e o procedimento mínimo de homologação, sem simular autorização.

Não construir telas nesta fase. A entrega de produto posterior é XP → Emitir NFS-e → conferência única dos dados variáveis → Confirmar e emitir → XML/DANFSe na XP. Clientes particulares e associações, sem cadastro fiscal paralelo, Configurações fiscais UI, emissor avulso, NF-e produtos ou alterações automáticas no financeiro.

## Base e trabalho já realizado

- Repositório Funix-CentroReparacaoAutomotiva/funixapp.
- Issue #176 contém decisões funcionais atualizadas; PR #411 draft, branch poc/176-nfse-consulta-hml; último HEAD de código observado 263e44429c44ef3ba74f4c24ba49febbfc6014d7. Este documento é novo commit de instruções. Conferir HEAD, AGENTS.md e política docs/governanca/politica-uso-chatgpt-codex.md antes de modificar. GitHub informou mergeable=false na leitura; investigar sem fazer merge/rebase destrutivo, não confundir com falha comprovada de código. Branch baseada em main apenas para ensaios independentes; antes de integrar a XP coordenar base HML atual e demais PRs.
- scripts/fiscal/nfse-poc.mjs: identificador DPS, gzip/base64, consulta HEAD restrita.
- scripts/fiscal/nfse-confirmation.mjs: snapshot preliminar, centavos, retenção e digest. Digest não é autorização. Perfil e endereço ainda externos à confirmação integral.
- scripts/fiscal/nfse-dps-draft.mjs: XML não assinado baseado em dois exemplos históricos v1.01, não validado por XSD.
- scripts/fiscal/nfse-signature.test.py: experimento de assinatura sintética PFX e verificação; não é biblioteca genérica de produção e não justifica adicionar Python ao runtime.
- Testes informados na PR: 26 Node 22 + 5 Python, todos aprovados em ambiente local anterior. GitHub Actions da revisão 263e444: 10 workflows completos com sucesso; CI principal 47261128526 (validate aprovado, publish/deploy skipped). Não pressupor que npm run check inclui os novos scripts fiscais: verificar e incluir teste fiscal explícito em Node 24.

## Perfil observado (referência histórica, não aprovação contábil)

Simples Nacional ME/EPP, certificado A1, Contagem/MG 3118601 fixo no backend, NFS-e nacional, aproximadamente 20/mês. XMLs de novembro/2026: opSimpNac=3, regApTribSN=1, regEspTrib=0, cTribNac=141201, tribISSQN=1, pTotTribSN=6.00. Caso retido pelo tomador: tpRetISSQN=2, pAliq=2.01, vServ=2460.00, ISS=49.45, líquido=2410.55. Caso não retido: tpRetISSQN=1, sem pAliq, vServ=783.00; cNBS=120013110 e grupo tribFed/piscofins CST=00, tpRetPisCofins=0 presentes nesse exemplo. Não inferir que NBS/grupo federal dependam exclusivamente da retenção. Outro DANFSe histórico apresentou alíquota ISS 2.00. Não fixar alíquota ou pTotTribSN como regra geral; validar com contabilidade e competência. Sem dados identificáveis de clientes nem XMLs reais no Git.

## Trabalho e critérios de aceite (uma entrega coerente)

1. Obter XSD e Anexo I oficiais vigentes em produção restrita, contrato Swagger/API e nota técnica vigente. Registrar fonte, versão, data e SHA-256 dos artefatos; confirmar condições do release do Simples e evitar copiar esquema antigo não confirmado. Fontes oficiais:
   - https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita
   - https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
   - https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao
   Download anterior indisponível no ambiente ChatGPT. Se ainda bloqueado, não declarar conformidade.
2. Confirmar padrão de assinatura **da DPS** (algoritmo, canonicalização, referência, transformações e cadeia exigida). XML autorizado retornado pelo governo usa RSA-SHA256 nos exemplos, mas isso não comprova padrão da DPS; manual histórico indica SHA-1. Usar biblioteca consolidada, com versão fixada, avaliação de manutenção/segurança e teste independente de verificação. Não implementar canonicalização própria nem recorrer a algoritmo por tentativa silenciosa. Certificado sintético nos testes.
3. Consolidar gerador XML e validação XSD, binding de todos os dados transmitidos ao snapshot conferido (inclusive endereço, perfil fiscal, competência, valor, descrição, CPF/CNPJ, retenção e demais condições aplicáveis). Campos faltantes ou operação fora de perfil devem bloquear. Não assumir valor total da OS como base fiscal, nem inventar enquadramento. Testar CPF/CNPJ e ambos os casos de retenção, incluindo limites, XML escaping, inconsistências e alteração após confirmação.
4. Implementar adaptador restrito ao ambiente oficial de testes, mTLS A1, payload conforme contrato confirmado, limites, timeout total, tratamento do retorno e consultas por identificador. Não permitir produção nessa entrega. Identidade/série/numeração reservadas de forma durável antes da transmissão; isolamento e unicidade, concorrência/idempotência; estado indeterminado exige reconciliação, sem POST repetido cegamente. Não manter transação SQLite aberta durante chamada externa. Persistir XML oficial original e eventos sem fabricar autorização. Se for necessário tocar banco, usar apenas fixture sintética e migração aditiva coordenada.
5. Executar testes fiscais explícitos em Node 24, testes de integração com servidor simulado (rejeição, sucesso, timeout após aceite, perda de resposta, reconsulta, concorrência, falha de gravação, certificado/assinatura inválidos e bloqueio de produção), build/tipagem e npm run check. Registrar comando, resultado e SHA testado. Separar testes simulados de eventual autorização real em produção restrita. Testar cancelamento somente após autorização e regras confirmadas. Preparar procedimento mínimo de configuração segura A1 e série de teste, sem solicitar senha/chave no chat.
6. Entregar na mesma PR #411, ou explicar dependência concreta de outra base antes de alterar a estratégia; não criar uma sequência de protótipos sem integração. Relatório curto de testes, bloqueios reais e critérios satisfeitos. A interface XP/DANFSe permanece etapa seguinte após comprovação do motor fiscal. Nenhuma alteração em e-mail, financeiro, OR/OS ou operação.

## Autorizações e proibições

Escopo autorizado: desenvolvimento e testes offline sintéticos, branch existente e PR draft. Não fazer merge, deploy, acesso à VPS, alteração de produção, migração de dados reais, envio de e-mail, uso de certificado real ou transmissão real sem autorização específica. A autorização para desenvolver não equivale à autorização para usar A1. Não colocar segredos, certificados reais, senhas, documentos reais ou dados de terceiros em Git, terminal/logs de CI, chat ou artefatos públicos. Desabilitar operação sem configuração fiscal validada. Sem novo microsserviço ou dependência Python de produção, salvo justificativa e aprovação. Não usar n8n no caminho crítico. Não repetir levantamento concluído; usar #176, comentários #411 e estes arquivos.
