# FUNIX - verificacao local antes da primeira emissao em homologacao.
# Windows PowerShell 5.1. Sem instalacao, assinatura, POST ou exportacao do A1.
& {
    $ErrorActionPreference = 'Stop'
    $nodeOk = $false; $certOk = $false; $chainOk = $false
    $http = 'NAO_EXECUTADO'; $api = 'NAO_CONFIRMADA'
    $handler=$null; $client=$null; $request=$null; $response=$null; $chain=$null; $cts=$null; $stream=$null; $buf=$null
    try {
        $node = Get-Command node.exe -ErrorAction SilentlyContinue
        if ($node) {
            $v = & $node.Source --version
            if ($LASTEXITCODE -eq 0 -and $v -match '^v24\.') {
                & $node.Source --no-warnings -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(':memory:'); db.close()" 2>$null
                $nodeOk = ($LASTEXITCODE -eq 0)
            }
        }
        Write-Host ('Node 24 e SQLite: ' + $(if($nodeOk){'OK'}else{'PENDENTE'}))
        Add-Type -AssemblyName System.Security
        Add-Type -AssemblyName System.Net.Http
        $certs = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        $now = Get-Date
        foreach ($c in (Get-ChildItem Cert:\CurrentUser\My,Cert:\LocalMachine\My -ErrorAction SilentlyContinue)) {
            if ($c.HasPrivateKey -and $c.NotBefore -le $now -and $c.NotAfter -gt $now) { [void]$certs.Add($c) }
        }
        if ($certs.Count -eq 0) { throw 'NO_CERT' }
        $selected = [System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection($certs,'FUNIX - preflight','Selecione somente o A1 da FUNIX.',[System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
        if ($selected.Count -ne 1) { throw 'CANCELLED' }
        $issuer = (Read-Host 'CNPJ da FUNIX, somente numeros (fica no computador)').Trim()
        if ($issuer -cnotmatch '^[0-9]{14}$' -or $issuer.Length -ne 14) { throw 'INVALID_CNPJ' }
        $cert = $selected[0]
        $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
        if ($rsa) { try { $certOk = ($rsa.KeySize -ge 2048 -and $cert.Subject -match (':'+[regex]::Escape($issuer)+'(?=,|$)')) } finally { $rsa.Dispose() } }
        if (-not $certOk) { throw 'CERT_IDENTITY_NOT_CONFIRMED' }
        if ((Read-Host 'Autoriza verificar cadeia/revogacao do certificado e UMA consulta GET ficticia na SEFIN de testes? Digite SIM') -cne 'SIM') { throw 'CANCELLED' }
        $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
        $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online
        $chain.ChainPolicy.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(15)
        [void]$chain.ChainPolicy.ApplicationPolicy.Add((New-Object System.Security.Cryptography.Oid('1.3.6.1.5.5.7.3.2')))
        $chainOk = $chain.Build($cert)
        if (-not $chainOk) { throw 'CHAIN_NOT_VERIFIED' }
        # Same HTTP client, TLS defaults and route as the candidate transmitter.
        $handler = New-Object System.Net.Http.HttpClientHandler
        $handler.AllowAutoRedirect = $false
        $handler.UseCookies = $false
        $handler.ClientCertificateOptions = [System.Net.Http.ClientCertificateOption]::Manual
        [void]$handler.ClientCertificates.Add($cert)
        $client = New-Object System.Net.Http.HttpClient($handler)
        $client.Timeout = [TimeSpan]::FromSeconds(30)
        $cts=New-Object System.Threading.CancellationTokenSource(30000)
        $id='3118601'+'2'+('0'*14)+'00123'+'000000000000001'
        if ($id.Length -ne 42) { throw 'INVALID_TEST_ID' }
        $url='https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/'+$id
        $request=New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get,$url)
        [void]$request.Headers.Accept.ParseAdd('application/json')
        $response=$client.SendAsync($request,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,$cts.Token).GetAwaiter().GetResult()
        $http=[int]$response.StatusCode
        $stream=$response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $buf=New-Object IO.MemoryStream
        $chunk=New-Object byte[] 4096
        while(($n=$stream.ReadAsync($chunk,0,$chunk.Length,$cts.Token).GetAwaiter().GetResult()) -gt 0){
            if($buf.Length+$n -gt 65536){throw 'RESPONSE_TOO_LARGE'}
            $buf.Write($chunk,0,$n)
        }
        $body=[Text.UTF8Encoding]::new($false,$true).GetString($buf.ToArray()) | ConvertFrom-Json
        if($http -eq 404 -and ($body.tipoAmbiente -eq 0 -or $body.tipoAmbiente -eq 2) -and $body.erro.codigo -ceq 'E2404'){$api='E2404_OK'}
        elseif($body.erro.codigo -is [string] -and $body.erro.codigo -cmatch '^E[0-9]{4}$'){$api=$body.erro.codigo}
    } catch { Write-Host 'Uma verificacao ficou pendente. Nenhum documento fiscal foi emitido.' }
    finally {
        foreach($obj in @($buf,$stream,$response,$request,$cts,$client,$chain)){if($obj){$obj.Dispose()}}
        if($handler -and -not $client){$handler.Dispose()}
        Write-Host ('RESULTADO: NODE24='+$(if($nodeOk){'OK'}else{'PENDENTE'})+'; A1='+$(if($certOk){'OK'}else{'PENDENTE'})+'; CADEIA_WINDOWS='+$(if($chainOk){'OK'}else{'PENDENTE'})+'; HTTP='+$http+'; API='+$api)
    }
}
