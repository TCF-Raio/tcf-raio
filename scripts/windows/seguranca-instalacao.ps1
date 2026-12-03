# Shared installation checks. All filesystem traversal refuses reparse points before descending.
function Assert-TcfUserToken {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'TCF Raio nao roda como administrador. Rode sem "Executar como administrador".'
    }
}
function Get-TcfRoot {
    if (!$env:LOCALAPPDATA -or $env:LOCALAPPDATA -notmatch '^[A-Za-z]:[\\/].+') {
        throw 'LOCALAPPDATA deve apontar para uma pasta em unidade local.'
    }
    return Join-Path ([IO.Path]::GetFullPath($env:LOCALAPPDATA)) 'TCF Raio'
}
function Get-TcfTree([string]$Path) {
    $queue = New-Object 'System.Collections.Generic.Queue[string]'
    $queue.Enqueue($Path)
    while ($queue.Count) {
        $item = Get-Item -LiteralPath $queue.Dequeue() -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'A pasta interna contem link ou juncao. Operacao recusada antes de remover arquivos ou inicio automatico.'
        }
        $item
        if ($item.PSIsContainer) {
            foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force)) {
                $queue.Enqueue($child.FullName)
            }
        }
    }
}
function Read-TcfManifest([string]$Root) {
    $path = Join-Path $Root 'programa\instalacao-tcf-raio.json'
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'Esta pasta nao tem o manifesto da instalacao do TCF Raio. Nenhum arquivo, atalho ou inicio automatico foi removido.'
    }
    $manifest = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    # PowerShell 7 converte a data ISO em DateTime; o 5.1 a deixa como texto. Nunca depende do idioma.
    $date = [DateTimeOffset]::MinValue
    $dataOk = ($manifest.data -is [DateTime]) -or
        [DateTimeOffset]::TryParse([string]$manifest.data, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$date)
    if ($manifest.produto -cne 'TCF Raio' -or $manifest.versao -notmatch '^\d+\.\d+\.\d+$' -or !$dataOk) {
        throw 'Manifesto da instalacao do TCF Raio invalido. Nenhum arquivo, atalho ou inicio automatico foi removido.'
    }
    return $manifest
}
function Test-TcfCommandLine([string]$Line, [string]$Runtime, [string]$Desktop) {
    $pattern = '^"' + [regex]::Escape($Runtime) + '"\s+"' + [regex]::Escape($Desktop) + '"(?:\s+--(?:segundo-plano|permissoes|ja-em-execucao))?\s*$'
    if ($Line -imatch $pattern) { return $true }
    if ($Desktop -notmatch '^(.*[\\/])desktop\.mjs$') { return $false }
    $base = $Matches[1]
    $navIndex = $base + 'navegador\index.js'
    $navDaemon = $base + 'navegador\daemon.js'
    $navPattern = '^"?' + [regex]::Escape($Runtime) + '"?\s+"?(?:' + [regex]::Escape($navIndex) + '|' + [regex]::Escape($navDaemon) + ')"?(?:\s+--port\s+\d+)?\s*$'
    return $Line -imatch $navPattern
}
