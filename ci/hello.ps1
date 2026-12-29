$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'MSVC and Windows 11 SDK are required' }
Import-Module (Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
New-Item -ItemType Directory -Force release | Out-Null
cl.exe /nologo /EHsc /std:c++20 /O2 /MT /guard:cf /DUNICODE /D_UNICODE /Fo:release\hello.obj /Fe:updates\KernelHello.exe native\hello.cpp /link /SUBSYSTEM:WINDOWS /DYNAMICBASE /NXCOMPAT user32.lib windowsapp.lib
if ($LASTEXITCODE) { throw 'KernelHello build failed' }
