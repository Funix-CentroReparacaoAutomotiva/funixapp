# FUNIX #176 - local signature candidate for Windows PowerShell 5.1.
# No network, no certificate export, no transmission. Not a production signer.
# Only accepts an unsigned restricted-environment DPS prepared by the fiscal motor.
Add-Type -AssemblyName System.Security
$script:NsNfse = 'http://www.sped.fazenda.gov.br/nfse'
$script:NsDs = 'http://www.w3.org/2000/09/xmldsig#'

function Read-FunixXml([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text) -or [Text.Encoding]::UTF8.GetByteCount($Text) -gt 1048576) { throw 'INVALID_XML_SIZE' }
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 1048576
    $reader = [System.Xml.XmlReader]::Create((New-Object System.IO.StringReader($Text)), $settings)
    try {
        $doc = New-Object System.Xml.XmlDocument
        $doc.PreserveWhitespace = $true
        $doc.XmlResolver = $null
        $doc.Load($reader)
        return ,$doc
    } finally { $reader.Dispose() }
}
function Get-FunixDpsInfo([System.Xml.XmlDocument]$Doc, [string]$Issuer) {
    $ns = New-Object System.Xml.XmlNamespaceManager($Doc.NameTable)
    $ns.AddNamespace('n',$script:NsNfse)
    $ns.AddNamespace('d',$script:NsDs)
    if ($Issuer -cnotmatch '^[0-9]{14}$' -or $Doc.DocumentElement.LocalName -cne 'DPS' -or
        $Doc.DocumentElement.NamespaceURI -cne $script:NsNfse -or
        $Doc.DocumentElement.GetAttribute('versao') -cne '1.01') { throw 'INVALID_DPS' }
    $infos = $Doc.SelectNodes('/n:DPS/n:infDPS',$ns)
    if ($infos.Count -ne 1) { throw 'INVALID_DPS' }
    $inf = $infos[0]
    $id = $inf.GetAttribute('Id')
    if ($id -cnotmatch '^DPS31186012[0-9]{34}$' -or $id.Length -ne 45 -or
        $id.Substring(11,14) -cne $Issuer -or
        $Doc.SelectNodes('//*[@Id or @ID or @id]').Count -ne 1 -or
        $inf.SelectNodes('n:tpAmb',$ns).Count -ne 1 -or $inf.SelectSingleNode('n:tpAmb',$ns).InnerText -cne '2' -or
        $inf.SelectNodes('n:prest/n:CNPJ',$ns).Count -ne 1 -or $inf.SelectSingleNode('n:prest/n:CNPJ',$ns).InnerText -cne $Issuer -or
        $inf.SelectSingleNode('n:cLocEmi',$ns).InnerText -cne '3118601' -or
        $inf.SelectSingleNode('n:serv/n:locPrest/n:cLocPrestacao',$ns).InnerText -cne '3118601') { throw 'INVALID_DPS_IDENTITY' }
    $series = $inf.SelectSingleNode('n:serie',$ns).InnerText
    $number = $inf.SelectSingleNode('n:nDPS',$ns).InnerText
    if ($series -cnotmatch '^[1-9][0-9]{0,4}$' -or [int]$series -gt 89999 -or
        $number -cnotmatch '^[1-9][0-9]{0,14}$' -or $id -cne ('DPS31186012'+$Issuer+$series.PadLeft(5,'0')+$number.PadLeft(15,'0'))) { throw 'INVALID_DPS_SEQUENCE' }
    return @{ Id=$id; Inf=$inf; Ns=$ns }
}

function Sign-FunixRestrictedDps(
    [string]$Draft,
    [string]$Issuer,
    [System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate
) {
    $doc = Read-FunixXml $Draft
    $info = Get-FunixDpsInfo $doc $Issuer
    if ($doc.DocumentElement.SelectNodes('*').Count -ne 1 -or $doc.GetElementsByTagName('Signature',$script:NsDs).Count -ne 0) { throw 'EXPECTED_UNSIGNED_DPS' }
    if (-not $Certificate.HasPrivateKey -or $Certificate.NotBefore -gt (Get-Date) -or $Certificate.NotAfter -le (Get-Date)) { throw 'INVALID_CERTIFICATE' }
    $original = $info.Inf.OuterXml
    $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($Certificate)
    if ($null -eq $rsa) { throw 'RSA_REQUIRED' }
    try {
        $sig = New-Object System.Security.Cryptography.Xml.SignedXml($doc)
        $sig.SigningKey = $rsa
        $sig.SignedInfo.CanonicalizationMethod = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
        $sig.SignedInfo.SignatureMethod = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
        $ref = New-Object System.Security.Cryptography.Xml.Reference
        $ref.Uri = '#' + $info.Id
        $ref.DigestMethod = 'http://www.w3.org/2001/04/xmlenc#sha256'
        $ref.AddTransform((New-Object System.Security.Cryptography.Xml.XmlDsigEnvelopedSignatureTransform))
        $ref.AddTransform((New-Object System.Security.Cryptography.Xml.XmlDsigC14NTransform))
        $sig.AddReference($ref)
        $ki = New-Object System.Security.Cryptography.Xml.KeyInfo
        $x509 = New-Object System.Security.Cryptography.Xml.KeyInfoX509Data($Certificate)
        $ki.AddClause($x509)
        $sig.KeyInfo = $ki
        $sig.ComputeSignature()
        [void]$doc.DocumentElement.AppendChild($doc.ImportNode($sig.GetXml(),$true))
        # Reload serialized result and verify with a NEW instance and the independently selected certificate.
        $signed = $doc.OuterXml
        $reloaded = Read-FunixXml $signed
        $check = Get-FunixDpsInfo $reloaded $Issuer
        if ($check.Inf.OuterXml -cne $original -or $reloaded.DocumentElement.SelectNodes('*').Count -ne 2) { throw 'SIGNED_DATA_CHANGED' }
        $nodes = $reloaded.SelectNodes('/n:DPS/d:Signature',$check.Ns)
        if ($nodes.Count -ne 1) { throw 'INVALID_SIGNATURE_STRUCTURE' }
        $verifier = New-Object System.Security.Cryptography.Xml.SignedXml($reloaded)
        $verifier.LoadXml($nodes[0])
        if ($verifier.SignedInfo.References.Count -ne 1 -or $verifier.SignedInfo.References[0].Uri -cne ('#'+$check.Id) -or
            -not $verifier.CheckSignature($Certificate,$true)) { throw 'SIGNATURE_INVALID' }
        return $signed
    } finally { $rsa.Dispose() }
}

# Interactive preparation only. Confirm certificate ownership locally before use.
# XML/XSD and fiscal review must be done before approval; signature verification alone is not trust validation.
function Prepare-FunixWindowsDps([string]$DraftPath,[string]$OutputPath,[string]$Issuer) {
    if (-not [IO.Path]::IsPathRooted($DraftPath) -or -not [IO.Path]::IsPathRooted($OutputPath) -or
        [IO.File]::Exists($OutputPath)) { throw 'PROTECTED_NEW_OUTPUT_REQUIRED' }
    $draft = [IO.File]::ReadAllText($DraftPath,[Text.UTF8Encoding]::new($false,$true))
    $doc = Read-FunixXml $draft
    $info = Get-FunixDpsInfo $doc $Issuer
    $certs = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
    $now=Get-Date
    foreach ($c in (Get-ChildItem Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue)) {
        if ($c.HasPrivateKey -and $c.NotBefore -le $now -and $c.NotAfter -gt $now) { [void]$certs.Add($c) }
    }
    $selected=[System.Security.Cryptography.X509Certificates.X509Certificate2UI]::SelectFromCollection(
        $certs,'FUNIX - assinatura local','Selecione o A1 da FUNIX; nenhum envio sera realizado.',
        [System.Security.Cryptography.X509Certificates.X509SelectionFlag]::SingleSelection)
    if ($selected.Count -ne 1) { throw 'CANCELLED' }
    # Display actual local XML for human review; never send it to CI or a chat.
    Write-Host $draft
    Write-Host ('Certificado selecionado: '+$selected[0].Subject)
    if ((Read-Host 'Confirma os dados fiscais e autoriza APENAS assinar localmente? Digite ASSINAR') -cne 'ASSINAR') { throw 'CANCELLED' }
    $signed=Sign-FunixRestrictedDps $draft $Issuer $selected[0]
    $bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes($signed)
    $stream=[IO.File]::Open($OutputPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    Write-Host 'RESULTADO: assinatura local preparada; nenhuma transmissao.'
}
