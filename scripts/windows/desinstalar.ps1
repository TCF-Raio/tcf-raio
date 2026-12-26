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
# Instalacao que caiu antes do manifesto (so com o que o TCF Raio cria): a parada da atualizacao (-SomenteParar)
# segue. Remover tudo, nao (nada dela da para conferir): a mensagem manda completar pelo instalador.
$installState = Get-TcfInstallState $root -Remocao:(!$SomenteParar)
if (!$SomenteParar -and $installState -cne 'instalada') {
    throw ((Get-TcfTexto 'A instala\u00e7\u00e3o do TCF Raio neste computador parou no meio (est\u00e1 sem o manifesto). Para n\u00e3o apagar nada que n\u00e3o d\u00e1 para conferir, a desinstala\u00e7\u00e3o parou e nenhum arquivo foi removido. Para continuar: abra o instalador do TCF Raio (TCF-Raio-Instalar.exe, em tcfraio.com.br), deixe ele terminar e rode a desinstala\u00e7\u00e3o de novo; ou apague voc\u00ea mesmo a pasta abaixo (para tirar o computador da sua conta, use Revogar aparelho no painel). Caminho: ') + $root)
}
$manifest = $null
if ($installState -ceq 'instalada') { $manifest = Read-TcfManifest $root }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
# Encerra os processos identificados do TCF Raio (Test-TcfCommandLine) pertencentes ao mesmo
# usuario com taskkill /T /F (comandos em andamento morrem junto; o Chrome da pessoa e aberto por
# PowerShell de vida curta fora da arvore do agente). Repete lista+parada+espera para pegar
# processos nascidos no meio da parada (agente, --permissoes, daemon, auxiliar nativo, etc.).
for ($tentativa = 0; $tentativa -lt 4; $tentativa++) {
    $todosNode = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -ieq $runtime })
    if (!$todosNode.Count) { break }
    $parados = @()
    foreach ($process in $todosNode) {
        if (!(Test-TcfCommandLine $process.CommandLine $runtime $desktop)) { continue }
        # O processo pode terminar entre a lista e a consulta do dono ("Not found"): o que sumiu nao conta.
        try { $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop } catch { continue }
        if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { continue }
        $current = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
        if (!$current -or $current.CreationDate -ne $process.CreationDate -or $current.ExecutablePath -ine $runtime -or $current.CommandLine -ne $process.CommandLine) { continue }
        $eapAnterior = $ErrorActionPreference
        $killExit = 0
        try {
            $ErrorActionPreference = 'Continue'
            & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID ([string]$process.ProcessId) /T /F 2>$null | Out-Null
            $killExit = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $eapAnterior
        }
        # O agente abre janelas de navegador (a janela do TCF Raio e o navegador dele), que sao filhos
        # dele: o taskkill /T pode nao conseguir encerrar um filho protegido do navegador e devolver
        # erro mesmo com o agente ja parado. So e falha se o PROPRIO agente continuar vivo.
        if ($killExit -ne 0) {
            Start-Sleep -Milliseconds 800
            # O numero do processo pode ter sido reaproveitado: so insiste se ainda for o MESMO agente.
            $again = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
            if ($again -and $again.CreationDate -eq $process.CreationDate -and $again.ExecutablePath -ieq $runtime -and $again.CommandLine -eq $process.CommandLine) {
                $eapAnterior = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID ([string]$process.ProcessId) /F 2>$null | Out-Null
                    $null = $LASTEXITCODE
                } finally {
                    $ErrorActionPreference = $eapAnterior
                }
                Start-Sleep -Milliseconds 800
                $again = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$process.ProcessId)
                if (!$SomenteParar -and $again -and $again.CreationDate -eq $process.CreationDate -and $again.ExecutablePath -ieq $runtime -and $again.CommandLine -eq $process.CommandLine) { throw 'Nao foi possivel parar o agente. Nenhum arquivo foi removido.' }
            }
        }
        $parados += [int]$process.ProcessId
    }
    # O taskkill volta antes de o Windows soltar o node.exe: espera os processos terminarem de fato.
    if ($parados.Count) { Write-Host 'Aguardando o agente anterior terminar...'; Wait-Process -Id $parados -Timeout 3 -ErrorAction SilentlyContinue }
    if (!$parados.Count -and $tentativa -lt 3) { Start-Sleep -Milliseconds 800 }
}
# Nenhum node.exe desta instalação pode continuar rodando (outro modo, outra janela): senão nada é apagado.
$restantes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -ieq $runtime })
if ($restantes.Count -and (!$SomenteParar -or @($restantes | Where-Object { !(Test-TcfCommandLine $_.CommandLine $runtime $desktop) }).Count)) { throw ('O TCF Raio ainda esta rodando (' + $restantes.Count + ' processo). Feche-o e tente de novo. Nenhum arquivo foi removido.') }

# Apenas os navegadores do TCF Raio: perfil da janela ou executavel no Chromium privado.
function Test-TcfBrowserProcess($Process, [string]$Root) {
    if ($Process.Name -ieq 'electron.exe') {
        if (!$env:USERPROFILE -or !$Process.ExecutablePath) { return $false }
        $perfil = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\', '/')
        $exe = $Process.ExecutablePath
        if ($exe -ine (Join-Path $Root 'vidro\electron\electron.exe') -and
            $exe -ine (Join-Path $perfil 'TCF-Raio-vidro-teste\electron\electron.exe')) { return $false }
        if (!$exe.StartsWith($perfil + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { return $false }
        # No ensaio, a pasta fica fora da arvore ja conferida por Get-TcfTree.
        $item = Get-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue
        if (!$item -or $item.PSIsContainer) { return $false }
        while ($item -and $item.FullName -ine $perfil) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
            $item = Get-Item -LiteralPath (Split-Path -Parent $item.FullName) -Force -ErrorAction SilentlyContinue
        }
        return [bool]$item
    }
    if ($Process.Name -ine 'chrome.exe' -and $Process.Name -ine 'msedge.exe') { return $false }
    $browserRoot = (Join-Path $Root 'chromium').TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if ($Process.Name -ieq 'chrome.exe' -and $Process.ExecutablePath -and
        $Process.ExecutablePath.StartsWith($browserRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $profile = [regex]::Escape((Join-Path $Root 'janela-perfil'))
    $argument = '(?:^|\s)(?:"--user-data-dir=' + $profile + '"|--user-data-dir="' + $profile + '"|--user-data-dir=' + $profile + ')(?=\s|$)'
    return $Process.CommandLine -imatch $argument
}
try {
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe' OR Name='electron.exe'")) {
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
function Wait-TcfArquivosLivres {
    $tempo = [Diagnostics.Stopwatch]::StartNew()
    $aviso = 0
    $arquivos = @()
    if (Test-Path -LiteralPath $program -PathType Container) {
        $arquivos = @(Get-TcfTree $program | Where-Object { !$_.PSIsContainer -and $_.FullName -ine $runtime })
    }
    $scripts = @('lancar.vbs', 'baixar-navegador.ps1', 'proteger-estado.ps1') | ForEach-Object { [regex]::Escape((Join-Path $program $_)) }
    $argumento = '"(?:' + ($scripts -join '|') + ')"(?:\s|$)'
    do {
        $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -ieq $runtime })
        # Na remoção, um navegador protegido pode deixar o perfil para depois se o programa já está livre.
        $filtro = if ($SomenteParar) { "Name='msedge.exe' OR Name='chrome.exe' OR Name='electron.exe'" } else { "Name='electron.exe'" }
        $browsers = @(Get-CimInstance Win32_Process -Filter $filtro | Where-Object {
            ($SomenteParar -or $_.Name -ieq 'electron.exe') -and (Test-TcfBrowserProcess $_ $root)
        })
        $auxiliares = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='powershell.exe'" | Where-Object { $_.CommandLine -imatch $argumento })
        if (!$nodes.Count -and !$browsers.Count -and !$auxiliares.Count -and (Test-TcfArquivoLivre $runtime ReadWrite)) {
            $ocupado = $false
            foreach ($item in $arquivos) {
                if (!(Test-TcfArquivoLivre $item.FullName Read)) { $ocupado = $true; break }
            }
            if (!$ocupado) { return }
        }
        if ($tempo.Elapsed.TotalSeconds -ge $aviso) {
            Write-Host 'Aguardando o Windows liberar os processos e arquivos do TCF Raio...'
            $aviso += 10
        }
        Start-Sleep -Milliseconds 500
    } while ($tempo.Elapsed.TotalSeconds -lt 120)
    if ($SomenteParar) { throw 'O Windows ainda nao liberou o TCF Raio. Feche as janelas dele e abra o instalador de novo.' }
    throw 'O Windows ainda não liberou os arquivos do TCF Raio. Nenhum arquivo foi removido. Feche as janelas do TCF Raio, aguarde e tente desinstalar novamente.'
}
Wait-TcfArquivosLivres
if ($SomenteParar) { return }
# Recheck before the destructive effects in case a folder changed while stopping the agent.
$null = @(Get-TcfTree $root)
$null = Read-TcfManifest $root
# Desinstalar tira o computador da conta: o programa assina com a chave do vinculo e chama o
# servico, antes de apagar o programa e a chave. Nunca no -SomenteParar (toda atualizacao passa por
# ele) e so com programa que tem o modo (um antigo subiria o agente). Falha nao impede a remocao.
$desvinculado = $false
$linhaDesvincular = ''
if ((Test-Path -LiteralPath $runtime -PathType Leaf) -and (Test-Path -LiteralPath $desktop -PathType Leaf) -and
    (Select-String -LiteralPath $desktop -SimpleMatch -Pattern '"--desvincular"' -Quiet)) {
    # O Node escreve em UTF-8; o PowerShell 5.1 leria na pagina de codigo do console. Sem console,
    # a troca falha e a chamada segue assim mesmo.
    $codificacao = $null
    try { $codificacao = [Console]::OutputEncoding; [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
    try {
        $linhaDesvincular = [string](@(& $runtime $desktop --desvincular) | Select-Object -First 1)
        $desvinculado = ($LASTEXITCODE -eq 0)
    } catch {
        $desvinculado = $false
    } finally {
        if ($codificacao) { try { [Console]::OutputEncoding = $codificacao } catch {} }
    }
}
if ($desvinculado) { Write-Host 'Este computador saiu da sua conta.' }
elseif ($linhaDesvincular) { Write-Warning $linhaDesvincular }
else { Write-Warning 'Se o computador ainda aparece no painel, use Revogar aparelho.' }
Remove-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'TCF Raio' -ErrorAction SilentlyContinue
# Chaves do auxiliar nativo: so as que apontam para dentro deste programa (uma copia de teste ou
# outro programa com o mesmo nome ficam).
foreach ($key in @(Get-TcfNativeHostKeys)) {
    try { if (Test-TcfInside (Read-TcfRegistryDefault $key) $program) { Remove-TcfRegistryKey $key } }
    catch { Write-Warning ('Não foi possível remover HKCU\' + $key + ': ' + ($_.Exception.Message -replace '[\r\n]+', ' ')) }
}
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
foreach ($name in @('janela-perfil', 'chromium', 'chromium-perfil', 'vidro')) {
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
