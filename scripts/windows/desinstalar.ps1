# Windows 11 / PowerShell 5.1; run as the same user who installed it.
param([switch]$SomenteParar)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Este desinstalador exige Windows.' }
. (Join-Path $PSScriptRoot 'seguranca-instalacao.ps1')
Assert-TcfUserToken
$root = Get-TcfRoot
$program = Join-Path $root 'programa'
$runtime = Join-Path $program 'node.exe'
$desktop = Join-Path $program 'desktop.mjs'
# Check all folders and the installation manifest before changing processes, Run or shortcuts.
if (!(Test-Path -LiteralPath $root)) {
    if ($SomenteParar) { return }
    throw 'A pasta da instalacao nao existe. Nenhum atalho ou inicio automatico foi removido.'
}
$null = @(Get-TcfTree $root)
$manifest = Read-TcfManifest $root
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$parados = @()
foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")) {
    if ($process.ExecutablePath -ine $runtime -or !(Test-TcfCommandLine $process.CommandLine $runtime $desktop)) { continue }
    # O processo pode terminar entre a lista e a consulta do dono ("Not found"): o que sumiu nao conta.
    try { $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop } catch { continue }
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { continue }
    $current = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
    if (!$current -or $current.CreationDate -ne $process.CreationDate -or $current.ExecutablePath -ine $runtime -or $current.CommandLine -ne $process.CommandLine) { continue }
    # A saida de erro do taskkill (filho que ja terminou) aparecia em vermelho na tela do cliente
    # durante a atualizacao (visto em 03/12/2026). Quem decide e o codigo de saida, logo abaixo.
    $eapAntes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID ([string]$process.ProcessId) /T /F 2>$null | Out-Null } finally { $ErrorActionPreference = $eapAntes }
    # O agente abre janelas de navegador (a janela do TCF Raio e o navegador dele), que sao filhos
    # dele: o taskkill /T pode nao conseguir encerrar um filho protegido do navegador e devolver
    # erro mesmo com o agente ja parado. So e falha se o PROPRIO agente continuar vivo.
    if ($LASTEXITCODE -ne 0) {
        Start-Sleep -Milliseconds 800
        # O numero do processo pode ter sido reaproveitado: so insiste se ainda for o MESMO agente.
        $again = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
        if ($again -and $again.CreationDate -eq $process.CreationDate -and $again.ExecutablePath -ieq $runtime -and $again.CommandLine -eq $process.CommandLine) {
            $ErrorActionPreference = 'Continue'
            try { & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID ([string]$process.ProcessId) /F 2>$null | Out-Null } finally { $ErrorActionPreference = $eapAntes }
            Start-Sleep -Milliseconds 800
            $again = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
            if ($again -and $again.CreationDate -eq $process.CreationDate -and $again.ExecutablePath -ieq $runtime) { throw 'Nao foi possivel parar o agente. Nenhum arquivo foi removido.' }
        }
    }
    $parados += [int]$process.ProcessId
}
# O taskkill volta antes de o Windows soltar o node.exe: espera os processos terminarem de fato.
if ($parados.Count) { Wait-Process -Id $parados -Timeout 15 -ErrorAction SilentlyContinue }
# Nenhum node.exe desta instalação pode continuar rodando (outro modo, outra janela): senão nada é apagado.
$restantes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -ieq $runtime })
if ($restantes.Count) { throw ('O TCF Raio ainda esta rodando (' + $restantes.Count + ' processo). Feche-o e tente de novo. Nenhum arquivo foi removido.') }

# Apenas os navegadores do TCF Raio: perfil da janela ou executavel no Chromium privado.
function Test-TcfBrowserProcess($Process, [string]$Root) {
    if ($Process.Name -ine 'chrome.exe' -and $Process.Name -ine 'msedge.exe') { return $false }
    $browserRoot = (Join-Path $Root 'chromium').TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if ($Process.Name -ieq 'chrome.exe' -and $Process.ExecutablePath -and
        $Process.ExecutablePath.StartsWith($browserRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $profile = [regex]::Escape((Join-Path $Root 'janela-perfil'))
    $argument = '(?:^|\s)(?:"--user-data-dir=' + $profile + '"|--user-data-dir="' + $profile + '"|--user-data-dir=' + $profile + ')(?=\s|$)'
    return $Process.CommandLine -imatch $argument
}
try {
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'")) {
        if (!(Test-TcfBrowserProcess $process $root)) { continue }
        try {
            $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
            if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { continue }
            $current = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
            if (!$current -or $current.CreationDate -ne $process.CreationDate -or
                $current.Name -ine $process.Name -or $current.ExecutablePath -ine $process.ExecutablePath -or
                $current.CommandLine -cne $process.CommandLine -or !(Test-TcfBrowserProcess $current $root)) { continue }
            Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
            if (Get-Process -Id ([int]$process.ProcessId) -ErrorAction SilentlyContinue) {
                Wait-Process -Id ([int]$process.ProcessId) -Timeout 5 -ErrorAction Stop
            }
        } catch {
            # O processo que ja saiu sozinho (os filhos do navegador caem junto com o principal) nao e falha.
            if (($_.Exception.Message -match '^\s*Not found|Cannot find a process|nao foi encontrado|não foi encontrado') -or ($_.FullyQualifiedErrorId -match 'NoProcessFoundForGivenId')) { continue }
            Write-Warning ('Não foi possível encerrar um navegador do TCF Raio; a desinstalação continua: ' + ($_.Exception.Message -replace '[\r\n]+', ' '))
        }
    }
} catch {
    Write-Warning 'Não foi possível consultar os navegadores do TCF Raio; a desinstalação continua.'
}
if ($SomenteParar) { return }
# Recheck before the destructive effects in case a folder changed while stopping the agent.
$null = @(Get-TcfTree $root)
$null = Read-TcfManifest $root
Remove-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'TCF Raio' -ErrorAction SilentlyContinue
$menu = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'
$userDesktop = [Environment]::GetFolderPath('DesktopDirectory')
# Manifestos antigos nao listam atalhos: mantem a remocao dos dois atalhos do menu.
# O manifesto nunca autoriza remover um caminho fora desta lista fixa.
foreach ($shortcutPath in @((Join-Path $menu 'TCF Raio.lnk'), (Join-Path $menu 'TCF Raio - Configuracoes.lnk'), (Join-Path $userDesktop 'TCF Raio.lnk'))) {
    if ($shortcutPath -eq (Join-Path $userDesktop 'TCF Raio.lnk') -and $manifest.atalhos -notcontains $shortcutPath) { continue }
    if (Test-Path -LiteralPath $shortcutPath) {
        $null = @(Get-TcfTree $shortcutPath)
        Remove-Item -LiteralPath $shortcutPath -Force -ErrorAction SilentlyContinue
    }
}
# Remove primeiro o programa: um perfil bloqueado por navegador nao pode preserva-lo.
if (Test-Path -LiteralPath $program) { Remove-Item -LiteralPath $program -Recurse -Force }
$state = Join-Path $root 'estado'
if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state -Recurse -Force }
$browserPending = $false
foreach ($name in @('janela-perfil', 'chromium', 'chromium-perfil')) {
    $path = Join-Path $root $name
    try {
        $null = @(Get-TcfTree $root)
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    } catch {
        $browserPending = $true
        Write-Warning ('Não foi possível remover ' + $name + '; o programa foi desinstalado. Feche o navegador e remova essa pasta depois.')
    }
}
try {
    $null = @(Get-TcfTree $root)
    Remove-Item -LiteralPath $root -Recurse -Force
} catch {
    if (!$browserPending) { throw }
    Write-Warning 'O programa foi desinstalado, mas restaram dados na pasta do TCF Raio. Feche o navegador e remova a pasta depois.'
    return
}
Write-Host 'TCF Raio removido deste usuario, inclusive a chave do aparelho.'
