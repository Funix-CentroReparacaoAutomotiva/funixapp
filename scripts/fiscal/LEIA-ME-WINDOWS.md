# FUNIX — pacote local de homologação, candidato v1.01

**Não é emissor de produção.** Caminho de emissão Windows desativado. O leiaute v1.01 permanece referência histórica do ensaio, não autorização para emitir. Não alterar o bloqueio. Não usar o pacote de uma execução fiscal incompleta ou reprovada.

## Primeiro: diagnóstico sem emissão

No computador da FUNIX, abrir Windows PowerShell normal (sem administrador), abrir nfse-windows-preflight.ps1 como texto, copiar todo o conteúdo e colar na janela. Selecionar o A1 instalado, informar o CNPJ localmente e confirmar a consulta. Resultado esperado: NODE24=OK; A1=OK; CADEIA_WINDOWS=OK; HTTP=404; API=E2404_OK. Não enviar a chave privada, senha, XML, CNPJ/CPF, certificado ou logs brutos para chat ou repositório. O script não instala software, assina ou transmite DPS. A consulta é fictícia e exclusiva da produção restrita. A cadeia é verificada segundo confiança do Windows; não equivale a uma auditoria independente das raízes ICP-Brasil.

## Preparação local — sem envio

Somente depois de confirmar autorização do tomador, perfil fiscal e série dedicada livre em homologação, preparar em pasta privada local, fora de Git/sincronização/backup compartilhado. Node.js 24 com node:sqlite é pré-requisito. Python com lxml e cryptography é necessário apenas para o verificador independente do retorno. Não instalar automaticamente nada.

Em Windows PowerShell, a partir da pasta extraída, executar nfse-windows-prepare.ps1. A rotina coleta CPF/endereço e dados fiscais localmente, fixa R$100, Contagem e não retenção de ISS, usa o motor existente e reserva a primeira DPS. Não repetir ou apagar uma reserva após tentativa de envio.

## Emissão Windows desativada — somente recuperação por GET

A partir da etapa 38, Invoke-FunixRestrictedTrial e o modo submit de Invoke-FunixTrialHttp lançam LEGACY_SUBMISSION_DISABLED antes de qualquer acesso à rede. Não utilizar versões antigas para emitir nem tentar reabilitar o POST. O CLI claim do diário também está desativado. O futuro fluxo de emissão é Linux e permanece bloqueado.

Se houver uma tentativa previamente registrada, conservar o banco original. A recuperação de documentos utiliza somente GET; não repetir transmissão, não apagar a reserva e não restaurar um backup antigo diretamente sobre o diário.

nfse-verify-return.py verifica o candidato no diário em modo somente leitura. Resultado cryptographically_consistent_candidate não é autorização oficial: ainda requer identidade do assinante e cadeia confiável. Não confundir certificado do XML com certificado TLS da SEFIN, nem com A1 do prestador.

A extração do pacote não instala, executa, altera ERP/VPS ou emite nota. O manifesto SHA256SUMS.txt registra a integridade dos arquivos empacotados e REVISAO.txt identifica o checkout e execução do CI. Conferir ambos e a aprovação do workflow antes de usar. Não reutilizar após mudança de leiaute sem revisão.
