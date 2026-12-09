# FUNIX - preparation of a single local restricted test, no certificate or network.
# Windows PowerShell 5.1, Node.js 24, reviewed checkout. Personal data never in arguments.
& {
  $ErrorActionPreference='Stop'
  try {
    $node=Get-Command node.exe -ErrorAction Stop
    $version=& $node.Source --version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.') { throw 'NODE24_REQUIRED' }
    $base=Join-Path $env:LOCALAPPDATA 'FUNIX-Fiscal-Teste'
    if (-not [IO.Directory]::Exists($base)) { [void][IO.Directory]::CreateDirectory($base) }
    if ((Get-Item -LiteralPath $base).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'LOCAL_FOLDER_REQUIRED' }
    Write-Host 'Preparacao de DPS: R$ 100,00, sem retencao ISS, Contagem, apenas homologacao.'
    Write-Host 'Nao informe dados se nao tiver permissao do tomador e confirmacao dos parametros fiscais.'
    if ((Read-Host 'Confirma que o teste e permitido, os dados do tomador estao autorizados e o perfil fiscal foi conferido? Digite SIM') -cne 'SIM') { return }
    $issuer=(Read-Host 'CNPJ da FUNIX (14 digitos)').Trim()
    $cpf=(Read-Host 'CPF do tomador (11 digitos)').Trim()
    $name=(Read-Host 'Nome completo do tomador').Trim()
    $cep=(Read-Host 'CEP do tomador (8 digitos)').Trim()
    $mun=(Read-Host 'Codigo IBGE de 7 digitos do municipio do endereco do tomador').Trim()
    $street=(Read-Host 'Logradouro').Trim()
    $number=(Read-Host 'Numero').Trim()
    $district=(Read-Host 'Bairro').Trim()
    $complement=(Read-Host 'Complemento (opcional)').Trim()
    $competence=(Read-Host 'Competencia (AAAA-MM-DD)').Trim()
    $tax=(Read-Host 'Percentual total de tributos confirmado, em centesimos de ponto percentual (ex.: 600 = 6,00%; nao e um valor recomendado)').Trim()
    if ($tax -notmatch '^[0-9]{1,5}$') { throw 'INVALID_TAX' }
    $nbs=(Read-Host 'Codigo NBS confirmado (9 digitos) ou NENHUM se dispensado').Trim()
    if ($nbs -ceq 'NENHUM') { $nbs=$null }
    $federal=(Read-Host 'Grupo federal confirmado: 0 = omitido; 1 = CST00 e tpRetPisCofins 0').Trim()
    if ($federal -ceq '0') {$federal='none'} elseif ($federal -ceq '1') {$federal='observed-cst00'} else {throw 'INVALID_FEDERAL_GROUP'}
    $series=(Read-Host 'Serie dedicada e livre em homologacao (nao reutilizar serie do portal)').Trim()
    if ((Read-Host 'Confirma que esta serie de teste e nova e o numero 1 esta livre? Digite SIM') -cne 'SIM') { return }
    $address=@{municipality=$mun;cep=$cep;street=$street;number=$number;district=$district}
    if ($complement) { $address.complement=$complement }
    $inputData=@{confirmedRestrictedTest=$true;confirmedTaxProfile=$true;confirmedRecipientPermission=$true;confirmedUnusedTestSeries=$true;issuerCnpj=$issuer;tomadorCpf=$cpf;tomadorName=$name;competence=$competence;totalTaxBps=[int]$tax;nbs=$nbs;federalGroup=$federal;series=$series;address=$address}
    # Use a fixed local trial directory: stop on existing attempt, never generate a new number automatically.
    $dest=Join-Path $base 'primeiro-ensaio'
    $OutputEncoding=[Text.UTF8Encoding]::new($false)
    $inputData | ConvertTo-Json -Depth 5 -Compress | & $node.Source (Join-Path $PSScriptRoot 'nfse-local-trial.mjs') --stdin $dest
    if ($LASTEXITCODE -ne 0) { throw 'LOCAL_DRAFT_FAILED' }
    Write-Host 'RESULTADO: DPS nao assinada preparada localmente; nenhum certificado usado e nenhuma nota transmitida.'
    Write-Host 'O XML e a reserva permanecem na pasta local FUNIX-Fiscal-Teste\primeiro-ensaio. Nao envie arquivos com CPF por chat.'
  } catch {
    Write-Host 'RESULTADO: preparacao interrompida. Nenhuma transmissao.'
  }
}
