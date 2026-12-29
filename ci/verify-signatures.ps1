$ErrorActionPreference = 'Stop'
if (!$env:SIGN_SUBJECT -or !$env:SIGN_PUBLISHER) { throw 'Missing approved signing identity' }
foreach ($file in @('release/Kernel-Setup.exe','release/win-unpacked/Kernel.exe','release/win-unpacked/resources/updates/KernelHello.exe')) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate -or
      $sig.SignerCertificate.Subject -cne $env:SIGN_SUBJECT -or
      $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -cne $env:SIGN_PUBLISHER) {
    throw "Signature or publisher mismatch for $file"
  }
}
