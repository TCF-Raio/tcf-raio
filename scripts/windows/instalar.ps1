# Windows 11 / PowerShell 5.1; no administrator privileges or machine policy changes.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Este instalador exige Windows.' }
if (![Environment]::Is64BitOperatingSystem) { throw 'Este pacote exige Windows x64.' }
# Refuse elevated tokens before unblocking files, loading helpers or writing anything.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'TCF Raio nao roda como administrador. Rode sem "Executar como administrador".'
}
foreach ($file in @('seguranca-instalacao.ps1', 'desinstalar.ps1')) { Unblock-File -LiteralPath (Join-Path $PSScriptRoot $file) }
. (Join-Path $PSScriptRoot 'seguranca-instalacao.ps1')
Assert-TcfUserToken
# O ponto so define a funcao. O download roda depois que a janela abrir.
# "Tentar de novo" executa este mesmo arquivo com -File, sem texto de comando.
. (Join-Path $PSScriptRoot 'programa\baixar-navegador.ps1')

$root = Get-TcfRoot
$program = Join-Path $root 'programa'
$state = Join-Path $root 'estado'
$source = Join-Path $PSScriptRoot 'programa'
$sourceFull = [IO.Path]::GetFullPath($source).TrimEnd('\')
$programFull = [IO.Path]::GetFullPath($program).TrimEnd('\')
if ($sourceFull -ieq $programFull -or $sourceFull.StartsWith($programFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Extraia o ZIP em outra pasta antes de reinstalar; a origem nao pode ser o programa instalado.'
}
foreach ($file in @('node.exe', 'desktop.mjs', 'origin', 'experimental-windows', 'lancar.vbs', 'versao.txt', 'proteger-estado.ps1', 'tcf-raio.ico', 'baixar-navegador.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) { throw ('Pacote incompleto: ' + $file) }
}
$sourceItems = @(Get-TcfTree $source)
$version = (Get-Content -LiteralPath (Join-Path $source 'versao.txt') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Versao do pacote invalida.' }
# Reinstallation only modifies a recognized installation and preserves estado.
$updating = $false
if (Test-Path -LiteralPath $root) {
    $null = @(Get-TcfTree $root)
    $null = Read-TcfManifest $root
    $updating = $true
}
& (Join-Path $PSScriptRoot 'desinstalar.ps1') -SomenteParar
if (Test-Path -LiteralPath $program) { Remove-Item -LiteralPath $program -Recurse -Force }
New-Item -ItemType Directory -Path $program, $state -Force | Out-Null
# Remove MOTW from all package files before copying or starting executable content.
foreach ($item in $sourceItems) { if (!$item.PSIsContainer) { Unblock-File -LiteralPath $item.FullName } }
$encodedState = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($state))
$protected = & (Join-Path $source 'proteger-estado.ps1') -CaminhoBase64 $encodedState
if ($protected -cne 'TCF_ESTADO_PRIVADO') { throw 'Nao foi possivel proteger a chave do aparelho pela DACL.' }
Get-ChildItem -LiteralPath $source -Force | Copy-Item -Destination $program -Recurse -Force
foreach ($file in @('desinstalar.ps1', 'seguranca-instalacao.ps1')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $root -Force }
$manifest = @{ produto = 'TCF Raio'; versao = $version; data = [DateTimeOffset]::UtcNow.ToString('o'); atalhos = @() }
$manifestPath = Join-Path $program 'instalacao-tcf-raio.json'
$manifest | ConvertTo-Json | Set-Content -LiteralPath $manifestPath -Encoding UTF8
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$launcher = Join-Path $program 'lancar.vbs'
$run = '"' + $wscript + '" "' + $launcher + '" --segundo-plano'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (!(Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey | Out-Null }
New-ItemProperty -LiteralPath $runKey -Name 'TCF Raio' -PropertyType String -Value $run -Force | Out-Null
$menu = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'
$userDesktop = [Environment]::GetFolderPath('DesktopDirectory')
New-Item -ItemType Directory -Path $menu, $userDesktop -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
foreach ($entry in @(@((Join-Path $menu 'TCF Raio.lnk'), ''), @((Join-Path $menu 'TCF Raio - Configuracoes.lnk'), ' --permissoes'), @((Join-Path $userDesktop 'TCF Raio.lnk'), ''))) {
    $shortcutPath = $entry[0]
    if (Test-Path -LiteralPath $shortcutPath) { $null = @(Get-TcfTree $shortcutPath) }
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $wscript
    $shortcut.IconLocation = (Join-Path $program 'tcf-raio.ico') + ',0'
    $shortcut.Arguments = '"' + $launcher + '"' + $entry[1]
    $shortcut.WorkingDirectory = $program
    $shortcut.Description = 'TCF Raio'
    $shortcut.Save()
    $manifest.atalhos += $shortcutPath
    $manifest | ConvertTo-Json | Set-Content -LiteralPath $manifestPath -Encoding UTF8
}
if ($updating) {
    Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '" --segundo-plano') -WorkingDirectory $program
    Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '" --permissoes') -WorkingDirectory $program
    Write-Host 'TCF Raio atualizado. Abrindo Configuracoes para voce continuar.'
} else {
    Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '"') -WorkingDirectory $program
    Write-Host 'Abrindo a janela do TCF Raio. Siga as instrucoes para vincular este computador.'
}
Install-TcfChromium -Root $root -Program $program
Write-Host 'Pronto. Pode fechar esta janela.'
