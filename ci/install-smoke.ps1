param([switch]$SignedReview)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'Only for a disposable, GitHub-hosted Windows runner'
}
if ($SignedReview) {
  $receipt = Get-Content -Raw -LiteralPath 'release/verified/kernel-artifacts.json' | ConvertFrom-Json
  $expected = $receipt.files.'Kernel-Setup.exe'
  $installer = (Get-Item -LiteralPath 'release/verified/Kernel-Setup.exe').FullName
  if ($expected -cnotmatch '^[a-f0-9]{64}$' -or !$env:SIGN_SUBJECT -or !$env:SIGN_PUBLISHER) { throw 'Missing signed receipt or identity' }
} else {
  $setup = @(Get-ChildItem release -Filter 'Kernel Setup *.exe' -File)
  if ($setup.Count -ne 1) { throw 'Expected one NSIS installer' }
  $installer = $setup[0].FullName
  $expected = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
}
function Assert-Installer {
  if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $expected) { throw 'Installer hash mismatch' }
  if ($SignedReview) {
    $sig = Get-AuthenticodeSignature -LiteralPath $installer
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate -or
        $sig.SignerCertificate.Subject -cne $env:SIGN_SUBJECT -or
        $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -cne $env:SIGN_PUBLISHER) {
      throw 'Untrusted review installer'
    }
  }
}
$target = Join-Path $env:RUNNER_TEMP ('Kernel-' + [guid]::NewGuid().ToString('N'))
function Install-KernelFixture {
  Assert-Installer
  $p = Start-Process -FilePath $installer -ArgumentList "/S /D=$target" -PassThru
  if (!$p.WaitForExit(120000) -or $p.ExitCode -ne 0) { throw 'Installation failed' }
  foreach ($name in 'Kernel.exe','resources\licenses\THIRD-PARTY-NOTICES.txt','resources\licenses\dependencies.json','LICENSE.electron.txt','LICENSES.chromium.html','resources\app.asar','resources\updates\KernelHello.exe','resources\updates\restart.cjs') {
    if (!(Test-Path -LiteralPath (Join-Path $target $name))) { throw "Missing installed file $name" }
  }
  foreach ($path in 'Kernel.exe','resources/app.asar','resources/updates/config.json','resources/updates/KernelHello.exe') {
    if ((Get-FileHash -LiteralPath (Join-Path $target $path)).Hash -ne (Get-FileHash -LiteralPath "release/win-unpacked/$path").Hash) { throw "Installed bytes differ for $path" }
  }
}
Install-KernelFixture
if ($SignedReview) {
  # Keep the production feed offline. Only modify the disposable installed copy.
  Set-Content -LiteralPath (Join-Path $target 'resources/updates/config.json') -Value '{}' -Encoding ascii
}
$folders = @('models','workspace','skills','projects','data')
foreach ($folder in $folders) {
  New-Item -ItemType Directory -Path (Join-Path $target $folder) -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $target "$folder\sentinel.txt") -Value $folder
}
$env:KERNEL_CI_INSTALLED = $target
& (Join-Path $target 'resources/llama/llama-server.exe') --version
if ($LASTEXITCODE) { throw 'Installed CPU runtime failed' }
$env:KERNEL_TEST_EXECUTABLE = Join-Path $target 'Kernel.exe'
node scripts/package-smoke.mjs $env:KERNEL_TEST_EXECUTABLE
if ($LASTEXITCODE) { throw 'Installed terminal failed' }
node --test scripts/attachments.e2e.mjs
if ($LASTEXITCODE) { throw 'Installed attachments failed' }
Remove-Item Env:KERNEL_TEST_EXECUTABLE
node --test scripts/skills.e2e.mjs
if ($LASTEXITCODE) { throw "Installed skills acceptance failed" }
node --test --test-name-pattern "Electron account panel" scripts/desktop.e2e.mjs
if ($LASTEXITCODE) { throw 'Installed Electron account or update check failed' }
Install-KernelFixture
foreach ($folder in $folders) {
  $value = Get-Content -LiteralPath (Join-Path $target "$folder\sentinel.txt")
  if ($value -ne $folder) { throw "Lost data in $folder" }
}
Assert-Installer
Write-Output "Tested installer SHA256 $expected"
