# FUNIX #176 - candidate for a single restricted issuance from a reviewed local checkout.
# Defining these functions does not execute them. Never call from CI with a real certificate.
. (Join-Path $PSScriptRoot 'nfse-windows-sign.ps1')
Add-Type -AssemblyName System.Net.Http

function Assert-FunixTrialXsd([string]$Xml,[string]$XsdFolder) {
    # Official 24/11/2026 reference; do not accept arbitrary schema files or remote imports.
    $expected=@{
      'DPS_v1.01.xsd'='fe45e5250a48e519aba89fc6a472863b8e602ed957778fb64692804933a00d0c'
      'tiposComplexos_v1.01.xsd'='3e72f4d443dfefb6c9eb97c97719261e2c0bba7a1542193729a1799ac3abdb96'
      'tiposSimples_v1.01.xsd'='e20074f552b2000227adcc89492ed9485b776ea96695b693444001d70c441e0c'
      'xmldsig-core-schema.xsd'='8c9792a056aedcadfc95bf16f2d7448a35da40df71533e20aea37d0329980c48'
    }
    foreach($name in $expected.Keys) {
      $p=Join-Path $XsdFolder $name
      if ((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected[$name]) {throw 'XSD_HASH_MISMATCH'}
    }
    # Trusted local directory, containing only the verified relative imports above.
    $schemas=New-Object System.Xml.Schema.XmlSchemaSet
    $schemas.XmlResolver=New-Object System.Xml.XmlUrlResolver
    [void]$schemas.Add($script:NsNfse,(Join-Path $XsdFolder 'DPS_v1.01.xsd'))
    $schemas.Compile()
    $schemas.XmlResolver=$null
    $doc=Read-FunixXml $Xml
    $doc.Schemas=$schemas
    $doc.Validate([System.Xml.Schema.ValidationEventHandler]{param($sender,$e) throw 'DPS_XSD_INVALID'})
}
function Assert-FunixTrialCertificate($Certificate,[string]$Issuer) {
    # Conservative subject match, not an assertion that every ICP-Brasil certificate has this form.
    if (-not $Certificate.HasPrivateKey -or $Certificate.NotBefore -gt (Get-Date) -or $Certificate.NotAfter -le (Get-Date) -or
        $Certificate.Subject -notmatch (':'+[regex]::Escape($Issuer)+'(?=,|$)')) {throw 'CERTIFICATE_ISSUER_UNCONFIRMED'}
    $chain=New-Object System.Security.Cryptography.X509Certificates.X509Chain
    try {
      $chain.ChainPolicy.RevocationMode=[System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online
      $chain.ChainPolicy.UrlRetrievalTimeout=[TimeSpan]::FromSeconds(15)
      [void]$chain.ChainPolicy.ApplicationPolicy.Add((New-Object System.Security.Cryptography.Oid('1.3.6.1.5.5.7.3.2')))
      if (-not $chain.Build($Certificate)) {throw 'CERTIFICATE_CHAIN_UNVERIFIED'}
    } finally {$chain.Dispose()}
}
function Invoke-FunixTrialHttp($Certificate,[string]$Mode,[string]$DpsId,[string]$Body) {
    if ($DpsId -cnotmatch '^DPS[0-9]{42}$' -or $DpsId.Length -ne 45) {throw 'INVALID_DPS'}
    $base='https://sefin.producaorestrita.nfse.gov.br/SefinNacional/'
    if ($Mode -ceq 'lookup') {
        $uri=$base+'dps/'+$DpsId.Substring(3)
        $method=[System.Net.Http.HttpMethod]::Get
    } elseif ($Mode -ceq 'note') {
        if ($Body -cnotmatch '^[0-9]{50}
        if ([string]::IsNullOrWhiteSpace($Body) -or [Text.Encoding]::UTF8.GetByteCount($Body) -gt 2097152) {throw 'INVALID_BODY'}
        $uri=$base+'nfse'
        $method=[System.Net.Http.HttpMethod]::Post
    } else {throw 'INVALID_MODE'}
    $handler=New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false
    $handler.ClientCertificateOptions=[System.Net.Http.ClientCertificateOption]::Manual
    [void]$handler.ClientCertificates.Add($Certificate)
    # Keep OS server-certificate and TLS verification. No bypass, no app-level retry.
    $client=New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout=[TimeSpan]::FromSeconds(30)
    $cts=New-Object System.Threading.CancellationTokenSource(30000)
    $req=New-Object System.Net.Http.HttpRequestMessage($method,$uri)
    $res=$null;$stream=$null;$buffer=$null
    try {
      [void]$req.Headers.Accept.ParseAdd('application/json')
      if($Mode -ceq 'submit') {
        $req.Content=New-Object System.Net.Http.StringContent($Body,[Text.UTF8Encoding]::new($false),'application/json')
      }
      $res=$client.SendAsync($req,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,$cts.Token).GetAwaiter().GetResult()
      $stream=$res.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
      $buffer=New-Object IO.MemoryStream
      $chunk=New-Object byte[] 8192
      while(($n=$stream.ReadAsync($chunk,0,$chunk.Length,$cts.Token).GetAwaiter().GetResult()) -gt 0){
        if ($buffer.Length+$n -gt 3145728) {throw 'RESPONSE_TOO_LARGE'}
        $buffer.Write($chunk,0,$n)
      }
      return @{status=[int]$res.StatusCode;body=[Text.UTF8Encoding]::new($false,$true).GetString($buffer.ToArray())}
    } finally {
      if($buffer){$buffer.Dispose()};if($stream){$stream.Dispose()};if($res){$res.Dispose()}
      $req.Dispose();$cts.Dispose();$client.Dispose()
    }
}
function Test-FunixTrialUnused($Response) {
    if ($Response.status -ne 404) {return $false}
    try {
      $body=$Response.body | ConvertFrom-Json -ErrorAction Stop
      return (($body.tipoAmbiente -eq 0 -or $body.tipoAmbiente -eq 2) -and $body.erro.codigo -ceq 'E2404')
    } catch {return $false}
}
function Invoke-FunixRestrictedTrial([string]$XsdFolder) {
    # DO NOT invoke until reviewed Windows CI, fiscal parameters and authorization confirmed.
    $ErrorActionPreference='Stop'
    try {
      if ([DateTimeOffset]::UtcNow -ge [DateTimeOffset]::Parse('2026-12-07T00:00:00-03:00')) {throw 'REVALIDATE_OFFICIAL_CONTRACT'}
      $db=Join-Path $env:LOCALAPPDATA 'FUNIX-Fiscal-Teste\primeiro-ensaio\trial.sqlite'
      if(-not [IO.File]::Exists($db)){throw 'PREPARE_TRIAL_FIRST'}
      $node=(Get-Command node.exe -ErrorAction Stop).Source
      $bridge=Join-Path $PSScriptRoot 'nfse-local-dispatch.mjs'
      $OutputEncoding=[Text.UTF8Encoding]::new($false)
      # Set console decoder for native UTF-8 output; restore on exit.
      $previous=[Console]::OutputEncoding
      [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
      try {
        $local=& $node $bridge read $db
        if($LASTEXITCODE -ne 0){throw 'READ_FAILED'}
        $row=$local | ConvertFrom-Json
        if($row.state -cne 'reserved'){throw 'RECONCILIATION_REQUIRED'}
        Assert-FunixTrialXsd $row.draft $XsdFolder
        $certs=New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        foreach($c in (Get-ChildItem Cert:\CurrentUser\My,Cert:\LocalMachine\My -ErrorAction SilentlyContinue)){
          if($c.HasPrivateKey -and $c.NotBefore -le (Get-Date) -and $c.NotAfter -gt (Get-Date)){[void]$certs.Add($c)}
        }
        $selected=[System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection($certs,'FUNIX - homologacao','Selecione o A1 da FUNIX.',[System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
        if($selected.Count -ne 1){throw 'CANCELLED'}
        Assert-FunixTrialCertificate $selected[0] $row.issuer
        Write-Host 'Confira o documento local. R$ 100,00; somente ambiente de testes.'
        Write-Host $row.draft
        if((Read-Host 'Autoriza a consulta e UMA emissao em homologacao? Digite EMITIR HOMOLOGACAO') -cne 'EMITIR HOMOLOGACAO'){throw 'CANCELLED'}
        $signed=Sign-FunixRestrictedDps $row.draft $row.issuer $selected[0]
        Assert-FunixTrialXsd $signed $XsdFolder
        $lookup=Invoke-FunixTrialHttp $selected[0] 'lookup' $row.dpsId ''
        if(-not (Test-FunixTrialUnused $lookup)){throw 'DPS_AVAILABILITY_UNCONFIRMED'}
        $claim=@{draftHash=$row.draftHash;signedXml=$signed} | ConvertTo-Json -Compress | & $node $bridge claim $db
        if($LASTEXITCODE -ne 0){throw 'CLAIM_FAILED'}
        $claimed=$claim | ConvertFrom-Json
        # Reservation is durably blocked BEFORE this call. Send precisely the stored JSON.
        $response=Invoke-FunixTrialHttp $selected[0] 'submit' $claimed.dpsId $claimed.requestJson
        $result=$response | ConvertTo-Json -Compress | & $node $bridge record $db
        if($LASTEXITCODE -ne 0){throw 'RESULT_PERSISTENCE_FAILED'}
        Write-Host ('RESULTADO: '+$result)
        Write-Host 'Nao reenviar. Mesmo HTTP 201 requer verificacao independente da NFS-e retornada.'
      } finally {[Console]::OutputEncoding=$previous}
    } catch {Write-Host 'RESULTADO: procedimento interrompido; verificar reserva e reconciliar antes de qualquer nova tentativa.'}
}
 -or $Body.Length -ne 50) {throw 'INVALID_NFSE_KEY'}
        $uri=$base+'nfse/'+$Body
        $method=[System.Net.Http.HttpMethod]::Get
    } elseif ($Mode -ceq 'submit') {
        if ([string]::IsNullOrWhiteSpace($Body) -or [Text.Encoding]::UTF8.GetByteCount($Body) -gt 2097152) {throw 'INVALID_BODY'}
        $uri=$base+'nfse'
        $method=[System.Net.Http.HttpMethod]::Post
    } else {throw 'INVALID_MODE'}
    $handler=New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false
    $handler.ClientCertificateOptions=[System.Net.Http.ClientCertificateOption]::Manual
    [void]$handler.ClientCertificates.Add($Certificate)
    # Keep OS server-certificate and TLS verification. No bypass, no app-level retry.
    $client=New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout=[TimeSpan]::FromSeconds(30)
    $cts=New-Object System.Threading.CancellationTokenSource(30000)
    $req=New-Object System.Net.Http.HttpRequestMessage($method,$uri)
    $res=$null;$stream=$null;$buffer=$null
    try {
      [void]$req.Headers.Accept.ParseAdd('application/json')
      if($Mode -ceq 'submit') {
        $req.Content=New-Object System.Net.Http.StringContent($Body,[Text.UTF8Encoding]::new($false),'application/json')
      }
      $res=$client.SendAsync($req,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,$cts.Token).GetAwaiter().GetResult()
      $stream=$res.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
      $buffer=New-Object IO.MemoryStream
      $chunk=New-Object byte[] 8192
      while(($n=$stream.ReadAsync($chunk,0,$chunk.Length,$cts.Token).GetAwaiter().GetResult()) -gt 0){
        if ($buffer.Length+$n -gt 3145728) {throw 'RESPONSE_TOO_LARGE'}
        $buffer.Write($chunk,0,$n)
      }
      return @{status=[int]$res.StatusCode;body=[Text.UTF8Encoding]::new($false,$true).GetString($buffer.ToArray())}
    } finally {
      if($buffer){$buffer.Dispose()};if($stream){$stream.Dispose()};if($res){$res.Dispose()}
      $req.Dispose();$cts.Dispose();$client.Dispose()
    }
}
function Test-FunixTrialUnused($Response) {
    if ($Response.status -ne 404) {return $false}
    try {
      $body=$Response.body | ConvertFrom-Json -ErrorAction Stop
      return (($body.tipoAmbiente -eq 0 -or $body.tipoAmbiente -eq 2) -and $body.erro.codigo -ceq 'E2404')
    } catch {return $false}
}
function Invoke-FunixRestrictedTrial([string]$XsdFolder) {
    # DO NOT invoke until reviewed Windows CI, fiscal parameters and authorization confirmed.
    $ErrorActionPreference='Stop'
    try {
      if ([DateTimeOffset]::UtcNow -ge [DateTimeOffset]::Parse('2026-12-07T00:00:00-03:00')) {throw 'REVALIDATE_OFFICIAL_CONTRACT'}
      $db=Join-Path $env:LOCALAPPDATA 'FUNIX-Fiscal-Teste\primeiro-ensaio\trial.sqlite'
      if(-not [IO.File]::Exists($db)){throw 'PREPARE_TRIAL_FIRST'}
      $node=(Get-Command node.exe -ErrorAction Stop).Source
      $bridge=Join-Path $PSScriptRoot 'nfse-local-dispatch.mjs'
      $OutputEncoding=[Text.UTF8Encoding]::new($false)
      # Set console decoder for native UTF-8 output; restore on exit.
      $previous=[Console]::OutputEncoding
      [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
      try {
        $local=& $node $bridge read $db
        if($LASTEXITCODE -ne 0){throw 'READ_FAILED'}
        $row=$local | ConvertFrom-Json
        if($row.state -cne 'reserved'){throw 'RECONCILIATION_REQUIRED'}
        Assert-FunixTrialXsd $row.draft $XsdFolder
        $certs=New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        foreach($c in (Get-ChildItem Cert:\CurrentUser\My,Cert:\LocalMachine\My -ErrorAction SilentlyContinue)){
          if($c.HasPrivateKey -and $c.NotBefore -le (Get-Date) -and $c.NotAfter -gt (Get-Date)){[void]$certs.Add($c)}
        }
        $selected=[System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection($certs,'FUNIX - homologacao','Selecione o A1 da FUNIX.',[System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
        if($selected.Count -ne 1){throw 'CANCELLED'}
        Assert-FunixTrialCertificate $selected[0] $row.issuer
        Write-Host 'Confira o documento local. R$ 100,00; somente ambiente de testes.'
        Write-Host $row.draft
        if((Read-Host 'Autoriza a consulta e UMA emissao em homologacao? Digite EMITIR HOMOLOGACAO') -cne 'EMITIR HOMOLOGACAO'){throw 'CANCELLED'}
        $signed=Sign-FunixRestrictedDps $row.draft $row.issuer $selected[0]
        Assert-FunixTrialXsd $signed $XsdFolder
        $lookup=Invoke-FunixTrialHttp $selected[0] 'lookup' $row.dpsId ''
        if(-not (Test-FunixTrialUnused $lookup)){throw 'DPS_AVAILABILITY_UNCONFIRMED'}
        $claim=@{draftHash=$row.draftHash;signedXml=$signed} | ConvertTo-Json -Compress | & $node $bridge claim $db
        if($LASTEXITCODE -ne 0){throw 'CLAIM_FAILED'}
        $claimed=$claim | ConvertFrom-Json
        # Reservation is durably blocked BEFORE this call. Send precisely the stored JSON.
        $response=Invoke-FunixTrialHttp $selected[0] 'submit' $claimed.dpsId $claimed.requestJson
        $result=$response | ConvertTo-Json -Compress | & $node $bridge record $db
        if($LASTEXITCODE -ne 0){throw 'RESULT_PERSISTENCE_FAILED'}
        Write-Host ('RESULTADO: '+$result)
        Write-Host 'Nao reenviar. Mesmo HTTP 201 requer verificacao independente da NFS-e retornada.'
      } finally {[Console]::OutputEncoding=$previous}
    } catch {Write-Host 'RESULTADO: procedimento interrompido; verificar reserva e reconciliar antes de qualquer nova tentativa.'}
}

# Separate recovery path: only GET, never signs, reserves or submits again.
function Recover-FunixRestrictedTrial {
    $ErrorActionPreference='Stop'
    $previous=[Console]::OutputEncoding
    try {
        $db=Join-Path $env:LOCALAPPDATA 'FUNIX-Fiscal-Teste\primeiro-ensaio\trial.sqlite'
        if(-not [IO.File]::Exists($db)){throw 'NO_LOCAL_TRIAL'}
        $node=(Get-Command node.exe -ErrorAction Stop).Source
        $bridge=Join-Path $PSScriptRoot 'nfse-local-dispatch.mjs'
        $OutputEncoding=[Text.UTF8Encoding]::new($false)
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        $local=& $node $bridge recoveryState $db
        if($LASTEXITCODE -ne 0){throw 'NO_DISPATCH'}
        $row=$local | ConvertFrom-Json
        $certs=New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        foreach($c in (Get-ChildItem Cert:\CurrentUser\My,Cert:\LocalMachine\My -ErrorAction SilentlyContinue)){
            if($c.HasPrivateKey -and $c.NotBefore -le (Get-Date) -and $c.NotAfter -gt (Get-Date)){[void]$certs.Add($c)}
        }
        $selected=[System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection($certs,'FUNIX - recuperar teste','Selecione o A1 da FUNIX. Somente consulta.',[System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
        if($selected.Count -ne 1){throw 'CANCELLED'}
        Assert-FunixTrialCertificate $selected[0] $row.issuer
        if((Read-Host 'Autoriza consulta da DPS ja transmitida, sem reenvio? Digite CONSULTAR') -cne 'CONSULTAR'){throw 'CANCELLED'}
        $lookup=Invoke-FunixTrialHttp $selected[0] 'lookup' $row.dpsId ''
        if($lookup.status -ne 200){Write-Host ('RESULTADO: consulta DPS HTTP '+$lookup.status+'; reenvio bloqueado.');return}
        $body=$lookup.body | ConvertFrom-Json
        if($body.tipoAmbiente -ne 2 -or ($body.idDps -cne $row.dpsId -and $body.idDps -cne $row.dpsId.Substring(3)) -or $body.chaveAcesso -cnotmatch '^[0-9]{50}$' -or $body.chaveAcesso.Length -ne 50){throw 'UNCONFIRMED_LOOKUP'}
        $note=Invoke-FunixTrialHttp $selected[0] 'note' $row.dpsId $body.chaveAcesso
        $result=@{lookupStatus=$lookup.status;lookupBody=$lookup.body;noteStatus=$note.status;noteBody=$note.body} | ConvertTo-Json -Compress | & $node $bridge recordRecovery $db
        if($LASTEXITCODE -ne 0){throw 'RECOVERY_NOT_SAVED'}
        Write-Host ('RESULTADO: '+$result)
        Write-Host 'Nao reenviar. Documento recuperado ainda requer verificacao independente.'
    } catch {Write-Host 'RESULTADO: recuperacao inconclusiva. Nenhum reenvio permitido.'}
    finally {[Console]::OutputEncoding=$previous}
}
