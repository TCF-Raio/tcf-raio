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
. (Join-Path $source 'baixar-vidro.ps1')
$version = (Get-Content -LiteralPath (Join-Path $source 'versao.txt') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Versao do pacote invalida.' }
function Install-TcfRaio {
    # Reinstallation only modifies a recognized installation and preserves estado.
    # Instalacao que caiu antes do manifesto (so o que o TCF Raio cria) segue; outra coisa: recusa clara.
    $updating = $false
    $installState = $null
    if (Test-Path -LiteralPath $root) {
        $null = @(Get-TcfTree $root)
        if (!(Test-Path -LiteralPath $program)) {
            $null = Get-TcfInstallState $root
            Restore-TcfInterruptedSwap $root
        }
        $installState = Get-TcfInstallState $root
        # Sem manifesto, o vinculo preservado decide: com ele, e uma atualizacao (Configuracoes, agente em segundo plano).
        $updating = ($installState -ceq 'instalada') -or (Test-Path -LiteralPath (Join-Path $state 'vinculo.json') -PathType Leaf)
    }
    # O preparo fica no mesmo volume, fora da raiz que o reparo sem manifesto inspeciona.
    $preparo = [guid]::NewGuid().ToString('N')
    $work = $root + ' - preparando ' + $preparo
    $staged = Join-Path $work 'novo'
    $backup = Join-Path $work 'programa'
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $launcher = Join-Path $program 'lancar.vbs'
    $stopping = $false
    $moved = $false
    $swapOk = $false
    $restored = $false
    $keepBackup = $false
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        New-Item -ItemType Directory -Path $staged | Out-Null
        foreach ($item in $sourceItems) { if (!$item.PSIsContainer) { Unblock-File -LiteralPath $item.FullName } }
        Get-ChildItem -LiteralPath $source -Force | Copy-Item -Destination $staged -Recurse -Force
        foreach ($item in $sourceItems) {
            if ($item.PSIsContainer) { continue }
            $dest = Join-Path $staged $item.FullName.Substring($sourceFull.Length + 1)
            if (!(Test-Path -LiteralPath $dest -PathType Leaf) -or (Get-Item -LiteralPath $dest -Force).Length -ne $item.Length) {
                throw ('A copia do pacote esta incompleta: ' + $item.Name)
            }
        }
        $manifest = @{ produto = 'TCF Raio'; versao = $version; data = [DateTimeOffset]::UtcNow.ToString('o'); atalhos = @() }
        $manifestPath = Join-Path $staged 'instalacao-tcf-raio.json'

        New-Item -ItemType Directory -Path $root, $state -Force | Out-Null
        $marker = Get-TcfMarkerPath $root
        @{ produto = 'TCF Raio'; versao = $version; data = $manifest.data; preparo = $preparo } | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8
        $stopping = $true
        & (Join-Path $PSScriptRoot 'desinstalar.ps1') -SomenteParar
        $encodedState = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($state))
        $protected = & (Join-Path $source 'proteger-estado.ps1') -CaminhoBase64 $encodedState
        if ($protected -cne 'TCF_ESTADO_PRIVADO') { throw 'Nao foi possivel proteger a chave do aparelho pela DACL.' }
        # Sem manifesto, so o estado fica; o resto vai para uma pasta ao lado (Move-TcfIncompleteLeftovers).
        if ($installState -ceq 'incompleta') {
            $kept = Move-TcfIncompleteLeftovers $root
            # Uma linha so (o Write-Warning quebra a linha na largura do console e o .exe so mostraria o comeco).
            if ($kept) { Write-Host ((Get-TcfTexto 'AVISO: A instala\u00e7\u00e3o anterior do TCF Raio tinha parado no meio. Nada do que ela deixou foi apagado: o v\u00ednculo ficou e o resto foi guardado em \u00ab') + $kept + (Get-TcfTexto '\u00bb. Se n\u00e3o precisar de nada de l\u00e1, pode apagar essa pasta.')) }
        }
        foreach ($file in @('desinstalar.ps1', 'seguranca-instalacao.ps1')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $root -Force }
        $run = '"' + $wscript + '" "' + $launcher + '" --segundo-plano'
        $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
        if (!(Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey | Out-Null }
        New-ItemProperty -LiteralPath $runKey -Name 'TCF Raio' -PropertyType String -Value $run -Force | Out-Null
        # Auxiliar nativo da extensao TCF Raio Navegador: o Chrome, o Chromium, o Edge e o Brave do usuario
        # acham o manifesto pela chave do HKCU (o .bat do manifesto e relativo a ele). Registrado antes de
        # iniciar o agente; a extensao atualizada exige a identidade local para oferecer o codigo.
        $nativeManifest = Join-Path $program 'br.com.tcfraio.navegador.json'
        if ((Test-Path -LiteralPath (Join-Path $staged 'br.com.tcfraio.navegador.json') -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $staged 'tcf-raio-navegador-nativo.bat') -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $staged 'navegador-nativo.mjs') -PathType Leaf)) {
            foreach ($key in @(Get-TcfNativeHostKeys)) {
                try { Write-TcfRegistryDefault $key $nativeManifest }
                catch { Write-Warning ('Nao foi possivel registrar o auxiliar do navegador (HKCU\' + $key + '); atualize ou repare a instalacao antes de reconectar a extensao.') }
            }
        }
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
        }
        $manifest | ConvertTo-Json | Set-Content -LiteralPath $manifestPath -Encoding UTF8
        if (Test-Path -LiteralPath $program) {
            # Se a pessoa guardou algo em programa fora do conteudo do pacote, conservar a copia.
            foreach ($item in (Get-TcfTree $program)) {
                if ($item.PSIsContainer) { continue }
                $rel = $item.FullName.Substring($program.Length + 1)
                if ($rel -ieq 'navegador-estado.json') { continue }
                if (!(Test-Path -LiteralPath (Join-Path $staged $rel) -PathType Leaf)) {
                    $keepBackup = $true
                    break
                }
            }
            [IO.Directory]::Move($program, $backup)
            $moved = $true
        }
        [IO.Directory]::Move($staged, $program)
        $swapOk = $true
        if ($keepBackup) { Write-Host ('AVISO: Arquivos da versao anterior foram preservados em ' + $backup) }
    } catch {
        $reason = $_.Exception.Message
        $keepBackup = $false
        if ($moved) {
            try { [IO.Directory]::Move($backup, $program); $restored = $true }
            catch { $keepBackup = $true; throw ("O programa anterior esta inteiro em " + $backup + ". Feche as janelas do TCF Raio e abra o instalador de novo. " + $_.Exception.Message) }
        }
        if ($stopping -and $installState -ceq 'instalada' -and (Test-Path -LiteralPath $launcher -PathType Leaf)) {
            Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '" --segundo-plano') -WorkingDirectory $program -ErrorAction Continue
        }
        throw ($reason + ' Feche as janelas do TCF Raio e abra o instalador de novo.')
    } finally {
        # Nunca apagar a unica copia anterior quando a restauracao tambem falhou.
        # Interrupcao (Ctrl+C, console fechado) entre as duas trocas: o catch nao roda, mas este finally roda.
        # A copia anterior esta em $backup e a nova ainda nao entrou: conservar para a proxima execucao restaurar.
        # A decisao olha o DISCO, nao so as marcas: entre a troca terminar e a marca ser ligada tambem pode haver corte.
        # So conserva uma copia que e programa de verdade: a pasta vazia de uma instalacao que parou no meio
        # nao tem o que recuperar e, conservada, travaria a proxima tentativa (revisao do Sol).
        if (!$swapOk -and !$restored -and (Test-Path -LiteralPath (Join-Path $backup 'desktop.mjs') -PathType Leaf)) { $keepBackup = $true }
        if (!$keepBackup) {
            try {
                $null = @(Get-TcfTree $work)
                Remove-Item -LiteralPath $work -Recurse -Force
            } catch { Write-Warning ('O Windows manteve a pasta temporaria ' + $work) }
        }
    }
    # Manifesto e atalhos gravados: o marcador sai (se nao sair, o manifesto valido decide).
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
    try { [IO.File]::Delete((Join-Path $state 'vidro-falhou')) }
    catch { Write-Warning 'O Windows manteve a marca de falha do vidro. O TCF Raio usara a janela comum.' }
    Install-TcfVidroComJanela -Root $root -Abrir {
        if ($updating) {
            # Sem vinculo confirmado, um pareamento.json da mesma sessao faria o agente --segundo-plano sair
            # sem atender a janela.
            # So com vinculo PENDENTE (vinculo.json com verification): desvinculado/revogado continua exigindo o menu.
            $pendingPair = if ($state) { Join-Path $state 'vinculo.json' } else { $null }
            if ($pendingPair -and (Test-Path -LiteralPath $pendingPair -PathType Leaf) -and ((Get-Content -LiteralPath $pendingPair -Raw) -match '"verification"\s*:\s*"')) {
                New-Item -ItemType File -Path (Join-Path $state 'reabrir-vinculo') -Force | Out-Null
            }
            Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '" --atualizado') -WorkingDirectory $program
            Write-Host 'TCF Raio atualizado. Abrindo Configuracoes para voce continuar.'
        } else {
            Start-Process -FilePath $wscript -ArgumentList ('"' + $launcher + '" --instalacao') -WorkingDirectory $program
            Write-Host 'Abrindo a janela do TCF Raio. Volte a aba de instalacao e clique em Vincular este computador.'
        }
    }
    Write-Host 'Conferindo o navegador'
    Install-TcfChromium -Root $root -Program $program
    Write-Host 'Pronto. Pode fechar esta janela.'
}
# O nome depende da raiz por usuario, inclusive em duas sessoes do mesmo computador.
$bytes = [Text.Encoding]::UTF8.GetBytes($programFull.ToUpperInvariant())
$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))
$mutex = [Threading.Mutex]::new($false, ('Global\TCFRaio-Instalar-' + $hash))
try {
    try { $acquired = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { throw 'Outra instalacao do TCF Raio esta em andamento. Aguarde e abra o instalador de novo.' }
    Install-TcfRaio
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
