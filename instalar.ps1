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
    try {
        $zip = Join-Path $tmp 'tcf-raio-windows-latest.zip'
        $sha = Join-Path $tmp 'tcf-raio-windows-latest.zip.sha256'
        Write-Host ('Baixando o TCF Raio de ' + $origem + ' ...')
        try {
            Invoke-WebRequest -UseBasicParsing -Uri ($origem + '/download/tcf-raio-windows-latest.zip') -OutFile $zip
            Invoke-WebRequest -UseBasicParsing -Uri ($origem + '/download/tcf-raio-windows-latest.zip.sha256') -OutFile $sha
        } catch {
            throw ('TCF Raio: nao consegui baixar o pacote de ' + $origem + '. Confira a internet e tente de novo.')
        }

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
        Expand-Archive -LiteralPath $zip -DestinationPath $pasta -Force
        if (!(Test-Path -LiteralPath (Join-Path $pasta 'instalar.ps1') -PathType Leaf)) {
            throw 'TCF Raio: o pacote baixado veio incompleto. Nada foi instalado.'
        }
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$pasta\instalar.ps1"
        $codigo = $LASTEXITCODE
        # throw, e nao exit: colado com irm | iex, exit fecharia a janela do cliente sem mostrar o erro.
        if ($null -ne $codigo -and $codigo -ne 0) {
            throw ('TCF Raio: a instalacao parou (codigo ' + $codigo + '). Leia a mensagem acima e tente de novo.')
        }
    } finally {
        if (Test-Path -LiteralPath $tmp) {
            Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Install-TcfRaio
