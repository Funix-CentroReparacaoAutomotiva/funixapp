# FUNIX — Gate de homologação fiscal (#176 / PR #411)

Data da revisão: 04/12/2026. Proposta técnica, não autorização de uso de A1, infraestrutura ou transmissão.

## Evidência já obtida

Revisão 311322764384596a0880a2fd931b19487a746990: 11 workflows aprovados. Execução fiscal 47283651026: 53/53 testes Node, 7/7 testes adicionais do fluxo assinado em loopback mTLS, 4 DPS assinadas + verificação independente e 4 controles de adulteração; XSD 24/11 validado. Swagger público restrito não obtido. Não equivale a autorização fiscal ou validação de cadeia ICP-Brasil.

## Pré-condições para consulta somente leitura

1. Direção identifica onde o A1 se encontra (computador controlado da FUNIX ou armazenamento seguro já existente) e autoriza explicitamente consulta HEAD no ambiente nacional de produção restrita. Não solicitar upload de PFX ou senha em chat, e-mail, GitHub, artefatos, logs ou n8n. Não procurar segredos em serviços ou diretórios sem autorização.
2. Administrador autorizado provisiona arquivo PFX e senha exata (UTF-8, sem newline acrescentado) em diretório dedicado, protegido de escrita e leitura por terceiros, fora do checkout, backup comum e volumes produtivos. Processo dedicado sem privilégios administrativos; arquivos regulares com owner do processo e modo 0600 (0400 também possível). Evitar cópia desnecessária e definir remoção/revogação do acesso após o ensaio. Não presumir que a infraestrutura atual já atende isso; verificar. A1 possui poderes além de NFS-e, e a produção restrita não limita por si só os poderes da chave privada.
3. Confirmar localmente titularidade, vigência e cadeia do A1 e identidade fiscal da FUNIX; confirmar ID de DPS de teste a consultar, sem escolher número produtivo ou criar uma nota. Se for necessário usar VPS/HML, obter autorização específica e observar docs/entregas/HML_OPERACAO_ATUALIZADOR.md. Não montar A1 real no ERP, CI, n8n ou serviços HML genéricos nesta etapa.
4. Executar somente scripts/fiscal/nfse-hml-preflight.mjs, da revisão exata verificada, com argumento head-hml-read-only e ID aprovado. As variáveis FUNIX_NFSE_PFX_FILE e FUNIX_NFSE_PASSWORD_FILE contêm apenas caminhos absolutos protegidos. O comando verifica proprietário/permissões, rejeita symlink no último componente, limita leitura, valida carregamento TLS e chama HEAD fixo da SEFIN restrita. Não loga dados ou erros brutos; retorna tipo de resultado/status HTTP/retryAllowed=false. Diretórios ancestrais confiáveis são requisito de provisionamento. Limpar acesso temporário após o teste.
5. Registrar apenas resultado sanitizado, data, ambiente e SHA. Um HTTP 404, 403 ou 200 não é prova suficiente de titularidade, aceitação de assinatura, existência fiscal ou autorização de emissão; interpretar conforme contrato confirmado. Nada de POST ou repetição automática.

## Gate seguinte: emissão oficial de teste

- Confirmar contrato do Swagger da produção restrita (a obtenção anônima via CI não funcionou), perfil exigido para assinatura DPS e regras fiscais atuais. Obter informações por canal autorizado; nunca compartilhar segredo.
- Confirmar com contabilidade regime, código de serviço, parâmetros de tributos, ISS/competência e tomador/destinatário, inclusive associação com destinatário distinto. Dados históricos são referência, não regra.
- Revalidar XSD e contrato antes do teste. Cronograma oficial atualizado 02/12/2026: releases 1/2 produção em 07/12; release 3 restrita e produção em 07/12, com mudança anunciada de composição da chave de acesso (série DPS e quatro caracteres alfanuméricos; especificação v1.02 a publicar). A atual regex de 50 dígitos é provisória: não relaxar nem presumir o novo formato antes de documentação confirmada. Release 4 (Simples Nacional) previsto para 24/12 nos dois ambientes. Fonte https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009 .
- Implementar caminho restrito real com bloqueio explícito de produção, configuração de série/numeração de teste sem colisão, signer autorizado, persistência, verificação do documento retornado e proteção de segredo. Hoje apenas a fixture loopback tem POST; não há emissor real pronto. Não remover controles sintéticos para habilitar o A1.
- Obter autorização específica para a primeira transmissão, com dados de teste permitidos pelo ambiente governamental, valor e tomador confirmados. Um único envio, consultar em caso de incerteza, guardar evidência oficial em armazenamento protegido. A confirmação de homologação não autoriza produção.

Fontes oficiais: https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao ; https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita ; https://www.gov.br/nfse/pt-br/perguntas-frequentes/teste-do-perguntas .

Sem uso do Codex, A1 real, consulta autenticada, alteração de infraestrutura, merge, deploy ou produção até autorização aplicável.
