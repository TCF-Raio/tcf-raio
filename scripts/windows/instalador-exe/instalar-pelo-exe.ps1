# Chamado SÓ pelo TCF-Raio-Instalar.exe (NSIS), num PowerShell sem janela, com o pacote embutido no .exe.
# Faz o mesmo que o instalar.ps1 do site (apps/web/public/instalar.ps1) faz depois do download:
# recusa administrador, confere o sha256 do pacote, extrai numa pasta temporária e roda o
# instalar.ps1 DO PACOTE em outro PowerShell. Não baixa nada (o pacote já veio dentro do .exe).
# A janela do instalador recebe as linhas em UTF-16LE: o nsExec detecta e mostra os acentos.
# O resultado vai para -Resultado (UTF-16LE, uma informação por linha), lido pelo .exe:
#   ok | instalado ou atualizado | aviso (vazio se não houver)
#   erro | mensagem legível
param(
    [Parameter(Mandatory = $true)][string]$Pacote,
    [Parameter(Mandatory = $true)][string]$Sha256,
    [Parameter(Mandatory = $true)][string]$Resultado,
    # A janela do .exe (janela-instalador.ps1) recebe cada percentual do download do navegador;
    # sem isto (assistente clássico), a lista ganha uma linha a cada 10%. O registro é igual nos dois.
    [switch]$AndamentoFino
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$script:saida = [Console]::OpenStandardOutput()
$script:utf16 = New-Object System.Text.UnicodeEncoding($false, $false)
$script:primeira = $true
$script:registro = $null
function Write-TcfLinha([string]$Texto, [switch]$SoTela) {
    $bytes = $script:utf16.GetBytes($Texto + "`r`n")
    # Marca UTF-16LE (FF FE) junto da primeira linha: o nsExec decide a codificação pelo primeiro bloco.
    if ($script:primeira) { $bytes = [byte[]](@(0xFF, 0xFE) + $bytes); $script:primeira = $false }
    try { $script:saida.Write($bytes, 0, $bytes.Length); $script:saida.Flush() } catch {}
    if ($script:registro -and !$SoTela) { try { [IO.File]::AppendAllText($script:registro, $Texto + "`r`n", [Text.Encoding]::UTF8) } catch {} }
}
function Save-TcfResultado([string[]]$Linhas) {
    $texto = (($Linhas | ForEach-Object { ([string]$_) -replace '[\r\n]+', ' ' }) -join "`r`n") + "`r`n"
    [IO.File]::WriteAllText($Resultado, $texto, $script:utf16)
}
function Stop-TcfComErro([string]$Mensagem) {
    Write-TcfLinha $Mensagem
    Save-TcfResultado @('erro', $Mensagem)
    exit 1
}

$tmp = $null
try {
    # Registro desta tentativa, para o suporte: %TEMP%\tcf-raio-instalacao.log (sobrescrito a cada vez).
    if ($env:TEMP) {
        $script:registro = Join-Path $env:TEMP 'tcf-raio-instalacao.log'
        try { [IO.File]::WriteAllText($script:registro, ('TCF-Raio-Instalar.exe ' + [DateTimeOffset]::Now.ToString('o') + "`r`n"), [Text.Encoding]::UTF8) } catch { $script:registro = $null }
    }
    Write-TcfLinha 'Conferindo o computador…'

    # As mesmas recusas do instalar.ps1 do site, antes de extrair qualquer coisa.
    if ($env:OS -ne 'Windows_NT') {
        Stop-TcfComErro 'Por enquanto o TCF Raio funciona só no Windows 10/11 de 64 bits (x64).'
    }
    if (![Environment]::Is64BitOperatingSystem -or ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64')) {
        Stop-TcfComErro 'Por enquanto o TCF Raio funciona só no Windows de 64 bits (x64).'
    }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Stop-TcfComErro 'O TCF Raio não pode ser instalado como administrador. Feche esta janela e abra o instalador de novo com dois cliques, sem «Executar como administrador».'
    }

    Write-TcfLinha 'Conferindo o pacote do TCF Raio…'
    $esperado = $Sha256.Trim().ToLowerInvariant()
    if ($esperado -cnotmatch '^[0-9a-f]{64}$') {
        Stop-TcfComErro 'O instalador está com a conferência do pacote inválida. Nada foi instalado; baixe o instalador de novo em tcfraio.com.br.'
    }
    if (!(Test-Path -LiteralPath $Pacote -PathType Leaf)) {
        Stop-TcfComErro 'O pacote do TCF Raio não foi encontrado dentro do instalador. Nada foi instalado; baixe o instalador de novo em tcfraio.com.br.'
    }
    $atual = (Get-FileHash -LiteralPath $Pacote -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($atual -cne $esperado) {
        Stop-TcfComErro 'O pacote dentro do instalador não confere (sha256). Nada foi instalado; baixe o instalador de novo em tcfraio.com.br.'
    }
    Write-TcfLinha 'Pacote conferido.'
    if ($script:registro) { try { [IO.File]::AppendAllText($script:registro, ('sha256 do pacote: ' + $atual + "`r`n"), [Text.Encoding]::UTF8) } catch {} }

    # Só para o texto final, «instalado» ou «atualizado»: quem decide é o instalar.ps1 (manifesto válido, ou o
    # vínculo de uma instalação que caiu no meio), e ele diz na linha «TCF Raio atualizado.», lida abaixo.
    $atualizando = $false

    Write-TcfLinha 'Preparando os arquivos…'
    $tmp = Join-Path (Split-Path -Parent $Pacote) ('pacote-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    Expand-Archive -LiteralPath $Pacote -DestinationPath $tmp -Force
    $instalar = Join-Path $tmp 'instalar.ps1'
    if (!(Test-Path -LiteralPath $instalar -PathType Leaf)) {
        Stop-TcfComErro 'O pacote dentro do instalador veio incompleto. Nada foi instalado; baixe o instalador de novo em tcfraio.com.br.'
    }

    # O instalar.ps1 do pacote roda num PowerShell próprio, como no instalar.ps1 do site, pelo
    # executar-instalar.ps1 (que só devolve a mensagem de erro sem o texto técnico do PowerShell).
    # O console oculto passa a UTF-8 para os acentos chegarem inteiros até aqui.
    try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
    $executar = Join-Path $PSScriptRoot 'executar-instalar.ps1'
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = Join-Path $PSHOME 'powershell.exe'
    $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $executar + '" -Instalador "' + $instalar + '" -Resultado "' + $Resultado + '"'
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $info.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
    $info.WorkingDirectory = $tmp
    $processo = [Diagnostics.Process]::Start($info)
    $erros = $processo.StandardError.ReadToEndAsync()
    $aviso = ''
    $ultimaDezena = -1
    # ReadLine separa também no «\r» das linhas de progresso do download do navegador.
    while ($null -ne ($linha = $processo.StandardOutput.ReadLine())) {
        $linha = $linha.Replace([string][char]0xFEFF, '').TrimEnd()
        if (!$linha) { continue }
        # Mais de um aviso (programa anterior guardado ao lado, navegador não baixado): vão todos para o fim.
        if ($linha -match '^(AVISO|WARNING|ADVERTENCIA):\s*(.+)$') { if ($aviso) { $aviso += ' ' + $Matches[2] } else { $aviso = $Matches[2] } }
        if ($linha -cmatch '^TCF Raio atualizado\.') { $atualizando = $true }
        # O download do navegador escreve uma linha a cada 0,2 s: na janela, uma a cada 10%.
        if ($linha -match '^Baixando (?:a janela:|o navegador do TCF Raio.)\s+(\d+)%') {
            $dezena = [int][math]::Floor([int]$Matches[1] / 10)
            if ($dezena -eq $ultimaDezena) { if ($AndamentoFino) { Write-TcfLinha $linha -SoTela }; continue }
            $ultimaDezena = $dezena
        }
        Write-TcfLinha $linha
    }
    $processo.WaitForExit()
    $codigo = $processo.ExitCode
    $textoErros = $erros.Result
    # Texto técnico do PowerShell (se houver) vai só para o registro, não para a janela do cliente.
    if ($textoErros -and $script:registro) {
        try { [IO.File]::AppendAllText($script:registro, $textoErros.TrimEnd() + "`r`n", [Text.Encoding]::UTF8) } catch {}
    }
    if ($codigo -ne 0) {
        $mensagem = ''
        if (Test-Path -LiteralPath $Resultado -PathType Leaf) {
            $partes = @([IO.File]::ReadAllLines($Resultado, $script:utf16))
            if ($partes.Count -ge 2 -and $partes[0] -ceq 'erro') { $mensagem = $partes[1] }
        }
        if (!$mensagem) { $mensagem = 'A instalação parou (código ' + $codigo + ').' }
        Stop-TcfComErro $mensagem
    }
    Save-TcfResultado @('ok', $(if ($atualizando) { 'atualizado' } else { 'instalado' }), $aviso)
    exit 0
} catch {
    $mensagem = ($_.Exception.Message -replace '[\r\n]+', ' ')
    if ($script:registro) { try { [IO.File]::AppendAllText($script:registro, (($_ | Out-String) + $_.ScriptStackTrace + "`r`n"), [Text.Encoding]::UTF8) } catch {} }
    Stop-TcfComErro ('A instalação parou: ' + $mensagem)
} finally {
    if ($tmp -and (Test-Path -LiteralPath $tmp)) {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
