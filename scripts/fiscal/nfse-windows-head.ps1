# FUNIX - teste de conectividade SEFIN restrita, Windows PowerShell 5.1.
# Nao exporta certificado, nao usa senha, nao emite NFS-e.
# Execute como usuario normal, no computador autorizado da empresa.
& {
    $ErrorActionPreference = 'Stop'
    $response = $null
    try {
        Add-Type -AssemblyName System.Security
        $now = Get-Date
        $certs = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        foreach ($c in (Get-ChildItem Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue)) {
            if ($c.HasPrivateKey -and $c.NotBefore -le $now -and $c.NotAfter -gt $now) {
                [void]$certs.Add($c)
            }
        }
        if ($certs.Count -eq 0) {
            Write-Host 'RESULTADO: nenhum certificado instalado com chave privada e vigencia encontrada.'
            return
        }
        $selected = [System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection(
            $certs, 'FUNIX - consulta de teste', 'Selecione somente o certificado A1 da FUNIX.',
            [System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
        if ($selected.Count -ne 1) {
            Write-Host 'RESULTADO: cancelado, nenhuma consulta realizada.'
            return
        }
        $ok = Read-Host 'Autoriza UMA consulta HEAD no ambiente de testes da SEFIN? Digite SIM'
        if ($ok -cne 'SIM') {
            Write-Host 'RESULTADO: cancelado, nenhuma consulta realizada.'
            return
        }
        # Identificador deliberadamente ficticio. Nenhum documento de cliente.
        $id = 'DPS' + '3118601' + '2' + ('0' * 14) + '00123' + '000000000000001'
        $url = 'https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/dps/' + $id
        $req = [System.Net.HttpWebRequest][System.Net.WebRequest]::Create($url)
        $req.Method = 'HEAD'
        $req.AllowAutoRedirect = $false
        $req.Timeout = 20000
        $req.ReadWriteTimeout = 20000
        $req.KeepAlive = $false
        [void]$req.ClientCertificates.Add($selected[0])
        try {
            $response = $req.GetResponse()
            Write-Host ('RESULTADO: HTTP ' + [int]$response.StatusCode)
        } catch [System.Net.WebException] {
            $response = $_.Exception.Response
            if ($null -ne $response -and $response -is [System.Net.HttpWebResponse]) {
                Write-Host ('RESULTADO: HTTP ' + [int]$response.StatusCode)
            } else {
                Write-Host ('RESULTADO: ' + $_.Exception.Status.ToString())
            }
        }
    } catch {
        Write-Host 'RESULTADO: falha local ao preparar a consulta.'
    } finally {
        if ($null -ne $response) { $response.Close() }
    }
}
