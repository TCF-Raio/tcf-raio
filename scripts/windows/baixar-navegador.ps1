# Baixa o Chromium do TCF Raio para a pasta já instalada.
# O instalador incorpora este arquivo com ponto (só define as funções) e chama
# Install-TcfChromium depois de abrir a janela. O botão «Tentar de novo» executa
# o arquivo com -File, sem texto de comando colado na linha (o Defender acusou
# Trojan:Win32/ClickFix nesse outro formato).
# A barra de progresso do cmdlet de download leva minutos num arquivo de ~200 MB
# e, silenciada, não mostra nada. Aqui o download é em blocos, com percentual na
# linha e no arquivo navegador-estado.json que a janela lê.

function Format-TcfMb([int64]$Bytes) {
    if ($Bytes -lt 0) { $Bytes = 0 }
    $inteiro = [math]::Floor($Bytes / 1MB)
    $decimo = [math]::Floor((($Bytes % 1MB) * 10) / 1MB)
    return ($inteiro.ToString() + ',' + $decimo.ToString())
}

function Write-TcfNavegadorEstado {
    param([string]$Program, [string]$Fase, [int64]$Bytes, [int64]$Total)
    if ($Fase -cnotmatch '^(baixando|verificando|extraindo|pronto|falhou)$') { return }
    if ($Bytes -lt 0) { $Bytes = 0 }
    if ($Total -lt 0) { $Total = 0 }
    $destino = Join-Path $Program 'navegador-estado.json'
    $json = '{"fase":"' + $Fase + '","bytes":' + $Bytes.ToString() + ',"total":' + $Total.ToString() + '}'
    $tmp = Join-Path $Program ('.navegador-estado-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText($tmp, $json, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tmp -Destination $destino -Force
}

function Publish-TcfDownloadProgress {
    param([string]$Program, [int64]$Bytes, [int64]$Total)
    $totalEstado = if ($Total -gt 0) { $Total } else { [int64]0 }
    Write-TcfNavegadorEstado -Program $Program -Fase 'baixando' -Bytes $Bytes -Total $totalEstado
    $mbBaix = Format-TcfMb $Bytes
    $pct = 0
    if ($Total -gt 0) { $pct = [int][math]::Min(100, [math]::Floor((100.0 * $Bytes) / $Total)) }
    if ($Total -gt 0) {
        $mbTot = Format-TcfMb $Total
        Write-Host -NoNewline "`rBaixando o navegador do TCF Raio… $pct% ($mbBaix MB de $mbTot MB)   "
        try { Write-Progress -Activity 'Baixando o navegador do TCF Raio' -Status "$mbBaix MB de $mbTot MB" -PercentComplete $pct } catch {}
    } else {
        Write-Host -NoNewline "`rBaixando o navegador do TCF Raio… ($mbBaix MB)   "
        try { Write-Progress -Activity 'Baixando o navegador do TCF Raio' -Status "$mbBaix MB" -PercentComplete 0 } catch {}
    }
}

# Retoma o arquivo parcial com Range. Se o servidor ignorar o trecho, apaga e baixa de novo.
# Um corte no meio deixa o que já chegou: a próxima tentativa continua dali. Hash errado
# não chega aqui como sucesso — quem chamou apaga o arquivo.
function Save-TcfChromiumZip {
    param([string]$Url, [string]$Destination, [string]$Program)
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $existing = [int64]0
    if (Test-Path -LiteralPath $Destination -PathType Leaf) {
        $item = Get-Item -LiteralPath $Destination -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'O arquivo parcial do navegador é um link. Nada foi acrescentado.' }
        $existing = [int64]$item.Length
    } else {
        $pasta = Split-Path -Parent $Destination
        if ($pasta -and !(Test-Path -LiteralPath $pasta)) { New-Item -ItemType Directory -Path $pasta | Out-Null }
    }
    $request = [Net.HttpWebRequest][Net.WebRequest]::Create($Url)
    $request.Method = 'GET'
    $request.UserAgent = 'TCF Raio'
    # Uma conexão parada precisa falhar antes dos 120 s observados pela janela.
    $request.Timeout = 60000
    $request.ReadWriteTimeout = 60000
    if ($existing -gt 0) { $request.AddRange($existing) }
    $response = $null
    try {
        try { $response = $request.GetResponse() }
        catch [System.Net.WebException] {
            $resp = $_.Exception.Response
            $codigo = if ($resp) { [int]$resp.StatusCode } else { 0 }
            if ($resp) { $resp.Dispose() }
            if ($codigo -eq 416 -and $existing -gt 0) {
                Write-TcfNavegadorEstado -Program $Program -Fase 'baixando' -Bytes $existing -Total $existing
                return
            }
            throw
        }
        $status = [int]$response.StatusCode
        $faixaValida = $true
        if ($status -eq 206) {
            $inicio = [int64]0
            $faixa = [string]$response.Headers['Content-Range']
            $faixaValida = $faixa -cmatch '^bytes ([0-9]+)-([0-9]+)/([0-9]+|\*)$'
            if ($faixaValida) {
                $faixaValida = [int64]::TryParse($Matches[1], [ref]$inicio) -and $inicio -eq $existing
            }
        }
        # Nunca concatena bytes de outra posição. Mesmo com 206, servidor e
        # intermediários podem devolver uma faixa incorreta ou omitir o cabeçalho.
        if (($status -eq 200 -and $existing -gt 0) -or -not $faixaValida) {
            $response.Dispose()
            $response = $null
            if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Force }
            # Sem parcial já pedimos o arquivo inteiro; não repete sem limite.
            if ($existing -eq 0) { throw 'O servidor enviou um trecho incorreto do navegador. Tente de novo.' }
            Save-TcfChromiumZip -Url $Url -Destination $Destination -Program $Program
            return
        }
        $restante = [int64]$response.ContentLength
        $total = [int64]0
        if ($status -eq 206 -and $restante -ge 0) { $total = $existing + $restante }
        elseif ($status -eq 200 -and $restante -ge 0) { $total = $restante }
        $continuar = $status -eq 206 -and $existing -gt 0
        $modo = if ($continuar) { [IO.FileMode]::Append } else { [IO.FileMode]::Create }
        $out = [IO.File]::Open($Destination, $modo, [IO.FileAccess]::Write, [IO.FileShare]::Read)
        $stream = $response.GetResponseStream()
        $baixados = if ($continuar) { $existing } else { [int64]0 }
        try {
            $buffer = New-Object byte[] 262144
            $ultimo = [DateTime]::MinValue
            try {
                while ($true) {
                    $lidos = $stream.Read($buffer, 0, $buffer.Length)
                    if ($lidos -le 0) { break }
                    $out.Write($buffer, 0, $lidos)
                    $baixados += [int64]$lidos
                    $agora = [DateTime]::UtcNow
                    if (($agora - $ultimo).TotalMilliseconds -ge 200 -or ($total -gt 0 -and $baixados -ge $total)) {
                        $ultimo = $agora
                        Publish-TcfDownloadProgress -Program $Program -Bytes $baixados -Total $total
                    }
                }
            } catch {
                throw 'O download do navegador parou no meio.'
            }
            Publish-TcfDownloadProgress -Program $Program -Bytes $baixados -Total $(if ($total -gt 0) { $total } else { $baixados })
        } finally {
            $stream.Dispose()
            $out.Dispose()
        }
        if ($total -gt 0 -and $baixados -ne $total) { throw 'O download do navegador parou no meio.' }
    } finally {
        if ($response) { $response.Dispose() }
    }
}

# O navegador é opcional: qualquer falha fica restrita a esta etapa.
# Extração rápida só pelo tar.exe do próprio Windows (pasta do sistema, Windows 10 1803+).
# Devolve $false sem tar ou em falha, sem deixar nada pela metade; quem chama usa o Expand-Archive.
function Expand-TcfZipRapido([string]$Zip, [string]$Destino) {
    $sistema = [Environment]::GetFolderPath('System')
    if (-not $sistema) { return $false }
    $tar = Join-Path $sistema 'tar.exe'
    if (!(Test-Path -LiteralPath $tar -PathType Leaf)) { return $false }
    $ok = $false
    try {
        New-Item -ItemType Directory -Path $Destino | Out-Null
        & $tar -xf $Zip -C $Destino | Out-Null
        $ok = $LASTEXITCODE -eq 0
    } catch { $ok = $false }
    if (-not $ok -and (Test-Path -LiteralPath $Destino)) {
        $null = @(Get-TcfTree $Destino)
        Remove-Item -LiteralPath $Destino -Recurse -Force
    }
    return $ok
}

function Install-TcfChromium([string]$Root, [string]$Program) {
    $temporary = $null
    $parcial = $null
    $apagarParcial = $false
    $mutex = $null
    $segurou = $false
    try {
        $configPath = Join-Path $Program 'chromium.json'
        if (!(Test-Path -LiteralPath $configPath -PathType Leaf)) { return }
        $null = @(Get-TcfTree $Root)
        $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
        if ($config.revisao -isnot [string] -or $config.revisao -cnotmatch '^\d+$' -or
            $config.revisao -cmatch '[^0-9]' -or $config.sha256 -isnot [string] -or
            $config.sha256.Length -ne 64 -or $config.sha256 -cnotmatch '^[0-9a-f]{64}$') {
            throw 'configuração de revisão ou SHA256 inválida'
        }
        $chromium = Join-Path $Root 'chromium'
        $executable = Join-Path $chromium 'chrome-win\chrome.exe'
        $revisionFile = Join-Path $chromium 'revisao.txt'
        if ((Test-Path -LiteralPath $executable -PathType Leaf) -and
            (Test-Path -LiteralPath $revisionFile -PathType Leaf) -and
            (Get-Content -LiteralPath $revisionFile -Raw).Trim() -ceq $config.revisao) {
            Write-TcfNavegadorEstado -Program $Program -Fase 'pronto' -Bytes 0 -Total 0
            return
        }
        $mutex = New-Object System.Threading.Mutex($false, 'TCFRaioNavegador')
        try { $segurou = $mutex.WaitOne(0) }
        catch [System.Threading.AbandonedMutexException] { $segurou = $true }
        if (-not $segurou) { throw 'TCF_NAVEGADOR_OCUPADO' }
        $parcial = Join-Path $Root 'navegador-parcial'
        if (Test-Path -LiteralPath $parcial) { $null = @(Get-TcfTree $parcial) }
        else { New-Item -ItemType Directory -Path $parcial | Out-Null }
        $zip = Join-Path $parcial 'chrome-win.zip'
        $url = 'https://commondatastorage.googleapis.com/chromium-browser-snapshots/Win_x64/' + $config.revisao + '/chrome-win.zip'
        Write-Host 'Baixando o navegador do TCF Raio (uns 200 MB)…'
        Write-TcfNavegadorEstado -Program $Program -Fase 'baixando' -Bytes 0 -Total 0
        Save-TcfChromiumZip -Url $url -Destination $zip -Program $Program
        Write-Host ''
        try { Write-Progress -Activity 'Baixando o navegador do TCF Raio' -Completed } catch {}
        # O arquivo chegou inteiro. Se o hash ou o ZIP falhar, não retomamos um arquivo ruim.
        $apagarParcial = $true
        $null = @(Get-TcfTree $parcial)
        $tam = [int64](Get-Item -LiteralPath $zip).Length
        Write-TcfNavegadorEstado -Program $Program -Fase 'verificando' -Bytes $tam -Total $tam
        $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($hash -cne $config.sha256) { throw 'SHA256 diferente do esperado' }
        $temporary = Join-Path $Root ('.chromium-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $temporary | Out-Null
        $extracted = Join-Path $temporary 'extraido'
        Write-TcfNavegadorEstado -Program $Program -Fase 'extraindo' -Bytes $tam -Total $tam
        # Recusa caminhos que escapem da pasta temporaria, streams e links do ZIP.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            foreach ($entry in $archive.Entries) {
                if ($entry.FullName -cnotmatch '^chrome-win[\\/]' -or
                    $entry.FullName -match ':|(^|[\\/])\.\.([\\/]|$)' -or
                    ($entry.ExternalAttributes -band [int][IO.FileAttributes]::ReparsePoint) -or
                    (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
                    throw 'ZIP contém caminho ou link não permitido'
                }
            }
        } finally { $archive.Dispose() }
        # tar.exe do Windows: ~3x mais rápido que a extração do PowerShell e com bem menos trabalho do
        # antivírus (VM do teste: 7 s x 20 s no Chromium de 366 MB). As entradas já foram conferidas
        # acima e a árvore é conferida de novo logo abaixo. Sem tar, ou se ele falhar, extrai como antes.
        $extraiu = Expand-TcfZipRapido -Zip $zip -Destino $extracted
        if (-not $extraiu) { Expand-Archive -LiteralPath $zip -DestinationPath $extracted }
        $null = @(Get-TcfTree $extracted)
        if (!(Test-Path -LiteralPath (Join-Path $extracted 'chrome-win\chrome.exe') -PathType Leaf)) {
            throw 'ZIP não contém chrome-win\chrome.exe'
        }
        Set-Content -LiteralPath (Join-Path $extracted 'revisao.txt') -Value $config.revisao -Encoding ASCII
        # Revalida a arvore antes da troca e da remocao da versao anterior.
        $null = @(Get-TcfTree $Root)
        if (Test-Path -LiteralPath $chromium) { Remove-Item -LiteralPath $chromium -Recurse -Force }
        Move-Item -LiteralPath $extracted -Destination $chromium
        Write-TcfNavegadorEstado -Program $Program -Fase 'pronto' -Bytes $tam -Total $tam
        $apagarParcial = $false
        if (Test-Path -LiteralPath $parcial) {
            $null = @(Get-TcfTree $Root)
            Remove-Item -LiteralPath $parcial -Recurse -Force
        }
    } catch {
        $reason = ($_.Exception.Message -replace '[\r\n]+', ' ')
        if ($reason -eq 'TCF_NAVEGADOR_OCUPADO') { return }
        Write-Host ''
        try { Write-TcfNavegadorEstado -Program $Program -Fase 'falhou' -Bytes 0 -Total 0 } catch {}
        Write-Warning ('O navegador do TCF Raio não foi instalado agora: ' + $reason + '; o TCF Raio funciona sem ele e tenta de novo na próxima instalação')
    } finally {
        try {
            if ($temporary -and (Test-Path -LiteralPath $temporary)) {
                $null = @(Get-TcfTree $Root)
                Remove-Item -LiteralPath $temporary -Recurse -Force
            }
            if ($apagarParcial -and $parcial -and (Test-Path -LiteralPath $parcial)) {
                $null = @(Get-TcfTree $Root)
                Remove-Item -LiteralPath $parcial -Recurse -Force
            }
        } catch {
            Write-Warning 'Não foi possível limpar o temporário do navegador com segurança; o TCF Raio funciona sem ele e tenta de novo na próxima instalação.'
        } finally {
            # Outra tentativa só pode usar as pastas depois desta limpeza.
            if ($segurou -and $mutex) { try { [void]$mutex.ReleaseMutex() } catch {} }
            if ($mutex) { $mutex.Dispose() }
        }
    }
}

# --- entrada -File (nao incorporar) ---
if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $programa = $PSScriptRoot
    $raiz = Split-Path -Parent $programa
    . (Join-Path $raiz 'seguranca-instalacao.ps1')
    Assert-TcfUserToken
    Install-TcfChromium -Root $raiz -Program $programa
}
