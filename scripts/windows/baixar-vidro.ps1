# O instalador mantém o mutex por usuário até a janela abrir e o preparo terminar.
function Save-TcfVidroZip($Config, [string]$Zip) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $request = [Net.HttpWebRequest]::Create($Config.url)
    $request.UserAgent = 'TCF Raio'
    $request.Timeout = 30000
    $request.ReadWriteTimeout = 30000
    $response = $request.GetResponse()
    try {
        if ($response.ContentLength -ge 0 -and $response.ContentLength -ne $Config.bytes) { throw 'Tamanho inesperado.' }
        $stream = $response.GetResponseStream()
        $out = [IO.File]::Open($Zip, 'CreateNew', 'Write', 'None')
        try {
            $buffer = New-Object byte[] 262144
            $ultimo = -1
            while (($n = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                if ($out.Position + $n -gt $Config.bytes) { throw 'Tamanho excedido.' }
                $out.Write($buffer, 0, $n)
                $pct = [int][math]::Floor(100.0 * $out.Position / $Config.bytes)
                if ($pct -ne $ultimo) { "Baixando a janela: $pct%"; $ultimo = $pct }
            }
        } finally { $out.Dispose(); $stream.Dispose() }
    } finally { $response.Dispose() }
}

function Assert-TcfPastaVidro([string]$Root) {
    $perfil = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd([IO.Path]::DirectorySeparatorChar)
    if (!$Root.StartsWith($perfil + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Pasta fora do perfil.' }
    # Confere os ancestrais também acima da raiz do TCF, antes de enumerar seus filhos.
    $dir = [IO.DirectoryInfo]::new($Root)
    while ($dir) {
        if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Pasta redirecionada.' }
        $dir = $dir.Parent
    }
}

function Install-TcfVidro([string]$Root) {
    $ErrorActionPreference = 'Stop'
    Assert-TcfPastaVidro $Root
    $vidro = Join-Path $Root 'vidro'
    $null = @(Get-TcfTree $vidro)
    $config = Get-Content -LiteralPath (Join-Path $Root 'programa/vidro.json') -Raw | ConvertFrom-Json
    $v = $config.versao
    if ($v -isnot [string] -or $v -cnotmatch '^38\.[0-9]+\.[0-9]+\z' -or
        $config.url -cne "https://github.com/electron/electron/releases/download/v$v/electron-v$v-win32-x64.zip" -or
        $config.sha256 -isnot [string] -or $config.sha256 -cnotmatch '^[a-f0-9]{64}\z' -or
        ($config.bytes -isnot [int] -and $config.bytes -isnot [long]) -or $config.bytes -le 0) { throw 'Manifesto inválido.' }
    $marca = "$v $($config.sha256)"
    $destino = Join-Path $vidro 'electron'
    $anterior = Join-Path $vidro 'electron-anterior'
    $preparo = Join-Path $vidro 'preparo'
    [void][IO.Directory]::CreateDirectory($vidro)
    # Retoma inclusive se o processo morreu entre os dois renames no mesmo volume.
    if ([IO.Directory]::Exists($anterior)) {
        if (![IO.Directory]::Exists($destino)) { [IO.Directory]::Move($anterior, $destino) }
        else { Remove-Item -LiteralPath $anterior -Recurse -Force }
    }
    if (Test-Path -LiteralPath $preparo) { Remove-Item -LiteralPath $preparo -Recurse -Force }
    $versao = Join-Path $destino 'version'
    $selo = Join-Path $destino 'tcf-runtime.txt'
    if ((Test-Path -LiteralPath (Join-Path $destino 'electron.exe') -PathType Leaf) -and
        (Test-Path -LiteralPath $versao -PathType Leaf) -and ([IO.File]::ReadAllText($versao).Trim() -ceq $v) -and
        (Test-Path -LiteralPath $selo -PathType Leaf) -and ([IO.File]::ReadAllText($selo) -ceq $marca)) { return }

    New-Item -Path $preparo -ItemType Directory | Out-Null
    try {
        $zip = Join-Path $preparo 'electron.zip'
        $novo = Join-Path $preparo 'novo'
        'Baixando a janela: 0%'
        Save-TcfVidroZip $config $zip
        'Conferindo a janela'
        $null = @(Get-TcfTree $preparo)
        if ((Get-Item -LiteralPath $zip).Length -ne $config.bytes -or
            (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $config.sha256) { throw 'Arquivo incompleto ou alterado.' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            foreach ($entry in $archive.Entries) {
                # O ZIP oficial usa nomes relativos simples. Recusa também dispositivos, ADS e links.
                if ($entry.FullName -cnotmatch '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*/?\z' -or
                    $entry.FullName -match '\.(?:/|$)|(?:^|/)(?:con|prn|nul|aux|com[1-9]|lpt[1-9])(?:\.|/|$)' -or
                    ($entry.ExternalAttributes -band [int][IO.FileAttributes]::ReparsePoint) -or
                    (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) { throw 'Entrada inválida no pacote.' }
            }
        } finally { $archive.Dispose() }
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $novo)
        $null = @(Get-TcfTree $novo)
        if (!(Test-Path -LiteralPath (Join-Path $novo 'electron.exe') -PathType Leaf) -or
            ([IO.File]::ReadAllText((Join-Path $novo 'version')).Trim() -cne $v)) { throw 'Runtime incompleto.' }
        [IO.File]::WriteAllText((Join-Path $novo 'tcf-runtime.txt'), $marca)
        Assert-TcfPastaVidro $Root
        $null = @(Get-TcfTree $vidro)
        if ([IO.Directory]::Exists($destino)) { [IO.Directory]::Move($destino, $anterior) }
        try { [IO.Directory]::Move($novo, $destino) }
        catch {
            if ([IO.Directory]::Exists($anterior)) { [IO.Directory]::Move($anterior, $destino) }
            throw
        }
        if ([IO.Directory]::Exists($anterior)) { Remove-Item -LiteralPath $anterior -Recurse -Force }
    } finally {
        Assert-TcfPastaVidro $Root
        $null = @(Get-TcfTree $vidro)
        Remove-Item -LiteralPath $preparo -Recurse -Force
    }
}

function Install-TcfVidroComJanela([string]$Root, [scriptblock]$Abrir, [int]$EsperaSegundos = 50) {
    $aviso = 'AVISO: A janela comum está disponível. Tentaremos preparar o vidro na próxima instalação.'
    $job = $null
    $falhou = $false
    Write-Host 'Verificando a janela'
    try {
        try {
            $relogio = [Diagnostics.Stopwatch]::StartNew()
            $job = Start-Job -ArgumentList $Root, $PSScriptRoot -ScriptBlock {
                param($raiz, $origem)
                $ErrorActionPreference = 'Stop'
                . (Join-Path (Split-Path -Parent $origem) 'seguranca-instalacao.ps1')
                . (Join-Path $origem 'baixar-vidro.ps1')
                Install-TcfVidro $raiz
            }
            while ($job.State -in 'NotStarted', 'Running' -and $relogio.Elapsed.TotalSeconds -lt $EsperaSegundos) {
                Receive-Job $job -ErrorAction Stop | ForEach-Object { Write-Host $_ }
                $null = Wait-Job $job -Timeout 1
            }
        } catch { $falhou = $true }
        & $Abrir
        if ($job) {
            try { Receive-Job $job -Wait -ErrorAction Stop | ForEach-Object { Write-Host $_ } }
            catch { $falhou = $true }
        }
    } finally {
        if ($job) { Remove-Job $job -Force -ErrorAction SilentlyContinue }
        if ($falhou) { Write-Host $aviso }
    }
}
