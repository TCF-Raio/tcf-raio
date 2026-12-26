# Instala o TCF Raio no Windows 10/11 x64 so para o seu usuario, sem administrador:
#   irm https://tcfraio.com.br/instalar.ps1 | iex
# TCF_RAIO_ORIGEM troca o site so para testes (https, ou http em 127.0.0.1/localhost).
# Tudo fica dentro de Install-TcfRaio, chamada na ultima linha: um download cortado nao executa nada pela metade.

function Install-TcfRaio {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    # Forca TLS 1.2 (TLS12) no PowerShell 5.1.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    if ($env:OS -ne 'Windows_NT') {
        throw 'TCF Raio: por enquanto este instalador funciona so no Windows 10/11 64 bits (x64).'
    }
    if (![Environment]::Is64BitOperatingSystem -or ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64')) {
        throw 'TCF Raio: por enquanto o TCF Raio funciona so em Windows 64 bits (x64).'
    }

    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'TCF Raio: nao rode como administrador. Feche esta janela e abra o PowerShell normal, sem "Executar como administrador".'
    }

    # Sinal de vida: cada etapa demorada diz o que esta fazendo e, sem texto novo por alguns segundos,
    # uma linha "ainda ..." aparece sozinha (escrita por outra linha de execucao, que so le este quadro).
    # E so aviso: se o vigia nao puder ser criado, a instalacao segue igual, sem ele.
    $inicioSinal = [DateTime]::UtcNow
    $sinal = [hashtable]::Synchronized(@{ ativo = $true; intervalo = 10; etapa = ''; arquivo = ''; feitos = 0; total = 0; inicio = $inicioSinal; desde = $inicioSinal; ultimo = $inicioSinal })
    function Set-TcfEtapa([string]$Etapa, [string]$Arquivo) {
        $agora = [DateTime]::UtcNow
        $sinal.etapa = $Etapa
        $sinal.arquivo = $Arquivo
        $sinal.feitos = 0
        $sinal.total = 0
        $sinal.desde = $agora
        $sinal.ultimo = $agora
    }
    function Get-TcfMotivo($Erro) {
        $e = $Erro.Exception
        while ($e.InnerException) { $e = $e.InnerException }
        return (([string]$e.Message) -replace '[\r\n]+', ' ').Trim()
    }
    function Get-TcfVolume([string]$Caminho) {
        return [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Caminho))
    }
    function Get-TcfLivre([string]$Volume) {
        try { return [int64](New-Object IO.DriveInfo ($Volume)).AvailableFreeSpace } catch { return [int64]::MaxValue }
    }
    # Descompacta arquivo por arquivo com o .NET (o mesmo usado no navegador do TCF Raio), contando o
    # andamento. So recebe o pacote ja conferido por sha256 e ja aberto. Antes de escrever qualquer
    # arquivo confere TODOS os caminhos: um que saia da pasta de destino ENCERRA a instalacao (erro de
    # seguranca nunca cai no metodo de reserva, que no PowerShell 5.1 nao faz essa conferencia).
    function Expand-TcfPacote($ArquivoZip, [string]$Destino) {
        $raiz = [IO.Path]::GetFullPath($Destino).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        $tamanho = [int64]0
        $alvos = New-Object 'System.Collections.Generic.List[string]'
        foreach ($entrada in $ArquivoZip.Entries) {
            $alvo = ''
            try { $alvo = [IO.Path]::GetFullPath([IO.Path]::Combine($raiz, $entrada.FullName)) } catch { $alvo = '' }
            if (!$alvo -or !$alvo.StartsWith($raiz, [StringComparison]::OrdinalIgnoreCase)) {
                throw ('TCF Raio: o pacote baixado tem um caminho fora da pasta de instalacao e foi recusado por seguranca. Nada foi instalado. O que fazer: nao tente de novo agora; fale com o suporte em ' + $origem + '/suporte.html.')
            }
            $alvos.Add($alvo)
            $tamanho += [int64]$entrada.Length
        }
        # Espaco livre, disco por disco: a pasta temporaria recebe o programa descompactado e a pasta
        # final (LOCALAPPDATA) recebe a copia. No mesmo disco as duas necessidades se somam.
        $precisa = @{}
        $volTemp = Get-TcfVolume $raiz
        $precisa[$volTemp.ToUpperInvariant()] = $tamanho + 25MB
        if ($env:LOCALAPPDATA) {
            $volFinal = $null
            try { $volFinal = Get-TcfVolume $env:LOCALAPPDATA } catch { $volFinal = $null }
            if ($volFinal) {
                $chave = $volFinal.ToUpperInvariant()
                if ($precisa.ContainsKey($chave)) { $precisa[$chave] = $precisa[$chave] + $tamanho + 25MB }
                else { $precisa[$chave] = $tamanho + 25MB }
            }
        }
        foreach ($volume in @($precisa.Keys)) {
            $livre = Get-TcfLivre $volume
            if ($livre -lt $precisa[$volume]) {
                throw ('TCF Raio: pouco espaco no disco ' + $volume + '. Faltam cerca de ' + [math]::Ceiling(($precisa[$volume] - $livre) / 1MB) + ' MB livres (o programa precisa de ' + [math]::Ceiling($precisa[$volume] / 1MB) + ' MB nesse disco para instalar). Nada foi instalado. O que fazer: apague arquivos que nao usa (ou esvazie a Lixeira) e cole o comando de novo.')
            }
        }
        $sinal.total = $ArquivoZip.Entries.Count
        $indice = 0
        foreach ($entrada in $ArquivoZip.Entries) {
            $alvo = $alvos[$indice]
            $indice = $indice + 1
            if ($entrada.FullName -match '[\\/]$') {
                [void][IO.Directory]::CreateDirectory($alvo)
            } else {
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($alvo))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entrada, $alvo, $true)
            }
            $sinal.feitos = $sinal.feitos + 1
        }
    }

    $origem = 'https://tcfraio.com.br'
    if ($env:TCF_RAIO_ORIGEM) {
        $origem = $env:TCF_RAIO_ORIGEM
        if ($origem.Contains("`n") -or $origem.Contains("`r") -or (
            $origem -notmatch '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' -and
            $origem -notmatch '^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?$'
        )) {
            throw 'TCF Raio: TCF_RAIO_ORIGEM invalida; use https://host ou http://127.0.0.1:porta (so para testes).'
        }
        Write-Host ('TCF Raio: usando origem de teste ' + $origem)
    }

    if (!$env:TEMP) {
        throw 'TCF Raio: pasta temporaria ($env:TEMP) nao definida.'
    }
    $tmp = Join-Path $env:TEMP ('tcf-raio-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $vigia = $null
    try {
        $vigia = [powershell]::Create()
        $null = $vigia.AddScript({
            param($s, $ui)
            while ($s.ativo) {
                Start-Sleep -Milliseconds 250
                $agora = [DateTime]::UtcNow
                # Nunca fica para tras: para sozinho depois de 1 hora.
                if (!$s.ativo -or ($agora - $s.inicio).TotalMinutes -gt 60) { break }
                if (!$s.etapa -or ($agora - $s.ultimo).TotalSeconds -lt $s.intervalo) { continue }
                $s.ultimo = $agora
                $extra = ''
                if ($s.arquivo) {
                    try {
                        $mb = [math]::Floor((New-Object IO.FileInfo ($s.arquivo)).Length / 1MB)
                        if ($mb -gt 0) { $extra = ', ' + $mb + ' MB recebidos' }
                    } catch {}
                } elseif ($s.total -gt 0) {
                    $extra = ', ' + $s.feitos + ' de ' + $s.total + ' arquivos'
                }
                try { $ui.WriteLine('  ... ainda ' + $s.etapa + ' (' + [int]($agora - $s.desde).TotalSeconds + ' s' + $extra + '). Nao feche esta janela.') } catch {}
            }
        }.ToString()).AddArgument($sinal).AddArgument($Host.UI)
        $null = $vigia.BeginInvoke()
    } catch { $vigia = $null }
    try {
        $zip = Join-Path $tmp 'tcf-raio-windows-latest.zip'
        $sha = Join-Path $tmp 'tcf-raio-windows-latest.zip.sha256'
        Write-Host ('Baixando o TCF Raio de ' + $origem + ' ...')
        Write-Host 'Sao cerca de 40 MB; em internet lenta pode levar alguns minutos. Nao feche esta janela.'
        Write-Host 'Dica: se esta janela parecer parada, clique nela e aperte Enter uma vez (um clique na janela pausa o texto).'
        Set-TcfEtapa 'baixando o TCF Raio' $zip
        try {
            Invoke-WebRequest -UseBasicParsing -Uri ($origem + '/download/tcf-raio-windows-latest.zip') -OutFile $zip
            Invoke-WebRequest -UseBasicParsing -Uri ($origem + '/download/tcf-raio-windows-latest.zip.sha256') -OutFile $sha
        } catch {
            throw ('TCF Raio: nao consegui baixar o pacote de ' + $origem + ' (' + (Get-TcfMotivo $_) + '). Nada foi instalado. O que fazer: confira a internet e cole o comando de novo; se continuar, baixe o instalador pelo botao em ' + $origem + '/instalar.html.')
        }
        Set-TcfEtapa 'conferindo o pacote' ''

        $linhaSha = (Get-Content -LiteralPath $sha -Raw)
        if ($null -eq $linhaSha) { $linhaSha = '' }
        $partes = $linhaSha.Trim() -split '\s+'
        $esperado = if ($partes.Count -ge 1) { $partes[0].ToLowerInvariant() } else { '' }
        if ($esperado -notmatch '^[0-9a-f]{64}$') {
            throw 'TCF Raio: a conferencia sha256 do site veio invalida. Nada foi instalado.'
        }
        $atual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($atual -ne $esperado) {
            throw 'TCF Raio: o sha256 do pacote nao confere com o do site. Nada foi instalado; tente de novo em alguns minutos.'
        }
        Write-Host ('Pacote conferido (sha256 ' + $atual + ').')

        $pasta = Join-Path $tmp 'pacote'
        New-Item -ItemType Directory -Path $pasta -Force | Out-Null
        Write-Host 'Descompactando o programa... isto pode levar alguns minutos se o antivirus estiver conferindo os arquivos. Nao feche esta janela.'
        Set-TcfEtapa 'descompactando o programa' ''
        try {
            # So falha de AMBIENTE (o .NET de descompactar nao carrega ou nao abre o arquivo) usa a reserva.
            # Aberto o pacote, recusa de caminho, falta de espaco e erro de gravacao encerram a instalacao.
            $arquivoZip = $null
            try {
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                $arquivoZip = [IO.Compression.ZipFile]::OpenRead($zip)
            } catch { $arquivoZip = $null }
            if ($arquivoZip) {
                try { Expand-TcfPacote $arquivoZip $pasta } finally { $arquivoZip.Dispose() }
            } else {
                # Reserva: o metodo de antes (mais lento).
                Write-Host 'Descompactando pelo metodo de reserva (mais lento)...'
                Set-TcfEtapa 'descompactando o programa pelo metodo de reserva' ''
                Expand-Archive -LiteralPath $zip -DestinationPath $pasta -Force
            }
        } catch {
            if ($_.Exception.Message -like 'TCF Raio:*') { throw }
            throw ('TCF Raio: nao consegui descompactar o programa (' + (Get-TcfMotivo $_) + '). Nada foi instalado. O que fazer: 1) cole o comando de novo; 2) se o antivirus mostrou um alerta, anote o que ele diz e fale com o suporte em ' + $origem + '/suporte.html antes de liberar qualquer arquivo; 3) se nao houve alerta e o erro continuar, baixe o instalador pelo botao em ' + $origem + '/instalar.html.')
        }
        if (!(Test-Path -LiteralPath (Join-Path $pasta 'instalar.ps1') -PathType Leaf)) {
            throw 'TCF Raio: o pacote baixado veio incompleto. Nada foi instalado.'
        }
        Write-Host 'Instalando o programa (fechando a versao anterior, se houver, e copiando os arquivos)... pode levar alguns minutos com antivirus. Nao feche esta janela.'
        Set-TcfEtapa 'instalando o programa' ''
        # O pacote tambem pode ser instalado sozinho. Deixe a despedida para depois da limpeza.
        # Cada linha do instalador do pacote zera a espera do sinal de vida; no download do navegador
        # (linha unica, sem quebra) o aviso passa a dizer que a janela do programa ja abriu.
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$pasta\instalar.ps1" |
            Where-Object {
                $sinal.ultimo = [DateTime]::UtcNow
                if ($_ -match '^Baixando o navegador') { $sinal.etapa = 'baixando o navegador do TCF Raio (a janela do TCF Raio ja abriu; pode continuar por ela)' }
                $_ -cne 'Pronto. Pode fechar esta janela.'
            } | Out-Host
        $codigo = $LASTEXITCODE
        Set-TcfEtapa '' ''
        # throw, e nao exit: colado com irm | iex, exit fecharia a janela do cliente sem mostrar o erro.
        if ($null -ne $codigo -and $codigo -ne 0) {
            throw ('TCF Raio: a instalacao parou (codigo ' + $codigo + '). Leia a mensagem acima. O que fazer: cole o comando de novo; se continuar, baixe o instalador pelo botao em ' + $origem + '/instalar.html.')
        }
    } finally {
        $sinal.ativo = $false
        if ($vigia) {
            try { $vigia.Stop() } catch {}
            try { $vigia.Dispose() } catch {}
        }
        if (Test-Path -LiteralPath $tmp) {
            Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    Write-Host 'Se a janela do TCF Raio nao apareceu, abra o atalho "TCF Raio" na area de trabalho.'
    Write-Host 'Pronto. Pode fechar esta janela.'
}

Install-TcfRaio
