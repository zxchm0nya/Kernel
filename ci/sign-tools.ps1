# Fetch public build tools before signing credentials enter the environment.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) { throw 'Requires a Windows runner' }
$root = Join-Path $env:RUNNER_TEMP 'kernel-sign-tools'
New-Item -Path $root -ItemType Directory | Out-Null
$zip = Join-Path $root 'client.zip'
Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.trusted.signing.client/1.0.95/microsoft.trusted.signing.client.1.0.95.nupkg' -OutFile $zip
if ((Get-FileHash $zip).Hash -ne '3bfcf1e0a3cb42af1692f0a8ed45c15de070c2de86f28a59b2795d904d8a920f') { throw 'Unexpected signing client' }
Expand-Archive -LiteralPath $zip -DestinationPath $root
$dlib = Join-Path $root 'bin/x64/Azure.CodeSigning.Dlib.dll'
if ((Get-FileHash $dlib).Hash -ne 'a359b420f676bc0223a379a84ca8369588ae7f265fd4f3e761e3425cba376916') { throw 'Unexpected x64 Dlib' }
$tools = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\signtool.exe' | Sort-Object FullName -Descending
$tool = ($tools | Select-Object -First 1).FullName
$sig = Get-AuthenticodeSignature -LiteralPath $tool
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation,') { throw 'Untrusted Windows SDK' }
"KERNEL_SIGNTOOL=$tool" >> $env:GITHUB_ENV
"KERNEL_DLIB=$dlib" >> $env:GITHUB_ENV
