# CI only: generated synthetic certificate in CurrentUser store; no real A1.
param([Parameter(Mandatory=$true)][string]$DraftPath,[Parameter(Mandatory=$true)][string]$ResultPath)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'nfse-windows-sign.ps1')
function Assert-Rejected([scriptblock]$Operation) {
    $rejected=$false
    try { & $Operation | Out-Null } catch { $rejected=$true }
    if (-not $rejected) { throw 'EXPECTED_REJECTION' }
}
$cert=$null
try {
    $cert=New-SelfSignedCertificate -Subject 'CN=FUNIX OFFLINE TEST ONLY' -CertStoreLocation 'Cert:\CurrentUser\My' -KeyAlgorithm RSA -KeyLength 2048 -KeyUsage DigitalSignature -NotAfter (Get-Date).AddDays(1)
    $draft=[IO.File]::ReadAllText($DraftPath,[Text.UTF8Encoding]::new($false,$true))
    $issuer='00000000000000'
    $signed=Sign-FunixRestrictedDps $draft $issuer $cert
    Assert-Rejected { Sign-FunixRestrictedDps ($draft.Replace('<tpAmb>2</tpAmb>','<tpAmb>1</tpAmb>')) $issuer $cert }
    Assert-Rejected { Sign-FunixRestrictedDps $draft '11111111111111' $cert }
    Assert-Rejected { Sign-FunixRestrictedDps $signed $issuer $cert }
    $changed=$signed.Replace('<vServ>3200.00</vServ>','<vServ>3200.01</vServ>')
    if ($changed -ceq $signed) { throw 'INVALID_TAMPER_FIXTURE' }
    $doc=Read-FunixXml $changed
    $info=Get-FunixDpsInfo $doc $issuer
    $verifier=New-Object System.Security.Cryptography.Xml.SignedXml($doc)
    $verifier.LoadXml($doc.SelectSingleNode('/n:DPS/d:Signature',$info.Ns))
    if ($verifier.CheckSignature($cert,$true)) { throw 'TAMPER_ACCEPTED' }
    $pem="-----BEGIN CERTIFICATE-----"+[Environment]::NewLine+[Convert]::ToBase64String($cert.RawData,[Base64FormattingOptions]::InsertLineBreaks)+[Environment]::NewLine+"-----END CERTIFICATE-----"
    $json=@{draft=$draft;signed=$signed;certificate=$pem} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($ResultPath,$json,[Text.UTF8Encoding]::new($false))
    Write-Host 'Windows XMLDSig fixture, production/issuer/double-sign/tamper rejection passed.'
} finally {
    if ($null -ne $cert) { Remove-Item -LiteralPath ('Cert:\CurrentUser\My\'+$cert.Thumbprint) -DeleteKey -ErrorAction Stop }
}
