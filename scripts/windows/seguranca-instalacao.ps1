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
        try {
            $item = Get-Item -LiteralPath $queue.Dequeue() -Force -ErrorAction Stop
        } catch [System.Management.Automation.ItemNotFoundException], [System.IO.DirectoryNotFoundException], [System.IO.FileNotFoundException] {
            # O navegador pode apagar um temporario entre a listagem e esta leitura.
            continue
        }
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
# Textos com acento num arquivo ASCII (o PowerShell 5.1 le .ps1 sem BOM na pagina de codigo do sistema).
# So o texto fixo passa aqui; caminhos e nomes vao concatenados depois (\T de "TCF Raio" viraria tab).
function Get-TcfTexto([string]$Text) { return [regex]::Unescape($Text) }
# Marcador gravado antes de o instalador mexer na pasta e apagado depois do manifesto e dos atalhos: diz
# (para o suporte e para a proxima tentativa) que uma instalacao comecou e nao terminou. Ele e so um dos
# nomes do TCF Raio: nao autoriza nada sozinho (o que alguem pos na pasta depois dele nao e nosso).
function Get-TcfMarkerPath([string]$Root) { return Join-Path $Root 'instalacao-em-andamento.json' }
# O que, na pasta, o TCF Raio nao cria. Raiz: o instalador (programa, estado, os dois scripts e o marcador),
# o agente (capturas, perfis) e o download do navegador (chromium e temporarios). Em programa\: o que os
# pacotes 0.4.x poem la (o teste confere que todo nome do pacote esta nesta lista) e o que o programa
# grava nele (manifesto, estado do download do navegador). As pastas navegador e navegador-extensao sao
# componentes do pacote. Volta os nomes estranhos (os de programa\ com o prefixo).
function Get-TcfStrangeEntries([string]$Root) {
    if (!(Test-Path -LiteralPath $Root -PathType Container)) { return (Split-Path -Leaf $Root) }
    $pastas = '^(programa|estado|vidro|chromium|chromium-perfil|janela-perfil|capturas|navegador-parcial|\.chromium-[0-9a-f]{32})$'
    $arquivos = '^(instalacao-em-andamento\.json|seguranca-instalacao\.ps1|desinstalar\.ps1|desktop\.ini|thumbs\.db)$'
    foreach ($item in @(Get-ChildItem -LiteralPath $Root -Force)) {
        if ($item.PSIsContainer) { if ($item.Name -inotmatch $pastas) { $item.Name } }
        elseif ($item.Name -inotmatch $arquivos) { $item.Name }
    }
    $program = Join-Path $Root 'programa'
    if (!(Test-Path -LiteralPath $program -PathType Container)) { return }
    $pastasDoPrograma = '^(navegador|navegador-extensao|janela-vidro)$'
    $arquivosDoPrograma = '^(baixar-vidro\.ps1|vidro\.json|baixar-navegador\.ps1|br\.com\.tcfraio\.navegador\.json|chromium\.json|codigo-worker\.mjs|desktop\.mjs|experimental-windows|geist-latin\.woff2|icone-chatgpt\.png|lancar\.vbs|LEIA-ME-navegador\.md|LICENSE-(jose|navegador-browsermcp|node|playwright-core|ws)|logo\.png|navegador-nativo\.mjs|node\.exe|NOTICES-playwright-core\.txt|OFL-Geist\.txt|origin|proteger-estado\.ps1|agente-proteger-estado\.ps1|sistema-windows\.ps1|frente-janela\.ps1|tcf-raio\.ico|tcf-raio-navegador-nativo\.bat|TCF Raio\.html|versao\.txt|instalacao-tcf-raio\.json|navegador-estado\.json|desktop\.ini|thumbs\.db|\.navegador-estado-[0-9a-f]{32}\.tmp)$'
    $vidro = Join-Path $program 'janela-vidro'
    if (Test-Path -LiteralPath $vidro -PathType Container) {
        foreach ($item in @(Get-ChildItem -LiteralPath $vidro -Force)) {
            if ($item.PSIsContainer -or $item.Name -notin @('painel.cjs', 'preload.cjs')) { 'programa\janela-vidro\' + $item.Name }
        }
    }
    foreach ($item in @(Get-ChildItem -LiteralPath $program -Force)) {
        if ($item.PSIsContainer) { if ($item.Name -inotmatch $pastasDoPrograma) { 'programa\' + $item.Name } }
        elseif ($item.Name -inotmatch $arquivosDoPrograma) { 'programa\' + $item.Name }
    }
}
# Como esta a pasta do TCF Raio, antes de qualquer mudanca (quem chama ja passou pelo Get-TcfTree):
#  'instalada'  manifesto valido;
#  'incompleta' instalacao que caiu antes do manifesto (0.4.15 e anteriores criavam programa e estado bem
#               antes dele, e a atualizacao apagava o programa com o manifesto): so o que o TCF Raio cria,
#               na raiz e em programa\. Segue, preservando estado;
#  outra coisa  erro com o que estranhou, o proximo passo e o caminho; nada foi mexido.
# -Remocao so muda o texto (desinstalar, que alem disso so remove uma instalacao com manifesto valido).
function Get-TcfInstallState([string]$Root, [switch]$Remocao) {
    if (Test-Path -LiteralPath (Join-Path $Root 'programa\instalacao-tcf-raio.json') -PathType Leaf) {
        # Manifesto rasgado (queda no meio da gravacao) cai na conferencia dos nomes abaixo.
        try { $null = Read-TcfManifest $Root; return 'instalada' } catch {}
    }
    $strange = @(Get-TcfStrangeEntries $Root)
    if (!$strange.Count) { return 'incompleta' }
    # Ate 5 nomes, curtos: a mensagem cabe na caixa do .exe com o caminho no fim.
    $lista = ($strange | Select-Object -First 5 | ForEach-Object { if ($_.Length -gt 40) { $_.Substring(0, 37) + '...' } else { $_ } }) -join ', '
    if ($strange.Count -gt 5) { $lista += ' ...' }
    if ($Remocao) {
        throw ((Get-TcfTexto 'A pasta do TCF Raio tem itens que n\u00e3o s\u00e3o dele (') + $lista + (Get-TcfTexto '). Por seguran\u00e7a, nenhum arquivo foi removido. Para desinstalar: abra o Explorador de Arquivos, cole na barra de endere\u00e7o o caminho abaixo e tire de l\u00e1 o que for seu; depois abra o instalador do TCF Raio (TCF-Raio-Instalar.exe), deixe ele terminar e rode a desinstala\u00e7\u00e3o de novo. Caminho: ') + $Root)
    }
    throw ((Get-TcfTexto 'A pasta do TCF Raio tem itens que n\u00e3o s\u00e3o dele (') + $lista + (Get-TcfTexto '). Por seguran\u00e7a, nada foi apagado nem alterado. Para continuar: abra o Explorador de Arquivos, cole na barra de endere\u00e7o o caminho abaixo e tire de l\u00e1 o que for seu (ou renomeie a pasta TCF Raio para \u00abTCF Raio antigo\u00bb); depois abra o instalador de novo. Caminho: ') + $Root)
}
# Sem manifesto (instalacao que caiu no meio), o reparo so mantem `estado` (vinculo e permissoes) e o marcador:
# todo o resto que tenha algum arquivo (programa, navegador, perfis, capturas, temporarios, scripts) vai inteiro
# para uma pasta ao lado da do TCF Raio, fora do que a instalacao troca e do que a desinstalacao apaga, e a
# pessoa pode apaga-la depois. Pastas so com pastas vazias ficam. Devolve a pasta criada, ou nada.
function Move-TcfIncompleteLeftovers([string]$Root) {
    $items = @()
    foreach ($item in @(Get-ChildItem -LiteralPath $Root -Force)) {
        if ($item.Name -ieq 'estado' -or ($item.PSIsContainer -and $item.Name -ieq 'vidro') -or $item.Name -ieq 'instalacao-em-andamento.json') { continue }
        if (!$item.PSIsContainer -or @(Get-TcfTree $item.FullName | Where-Object { !$_.PSIsContainer }).Count) { $items += $item.FullName }
    }
    if (!$items.Count) { return $null }
    $kept = $Root + ' - instalacao incompleta ' + [DateTime]::Now.ToString('yyyy-MM-dd HHmmss')
    try {
        # Sempre uma pasta NOVA: se o nome ja existe (pasta, arquivo, link ou juncao), falha aqui e nada e movido.
        New-Item -ItemType Directory -Path $kept | Out-Null
        $null = @(Get-TcfTree $kept)
        foreach ($item in $items) { Move-Item -LiteralPath $item -Destination $kept }
    } catch {
        throw ((Get-TcfTexto 'N\u00e3o foi poss\u00edvel guardar os arquivos da instala\u00e7\u00e3o anterior do TCF Raio em \u00ab') + $kept + (Get-TcfTexto '\u00bb (') + ($_.Exception.Message -replace '[\r\n]+', ' ') + (Get-TcfTexto '). Nada foi apagado. Feche o TCF Raio e o navegador dele e abra o instalador de novo; se continuar, mova voc\u00ea mesmo para outro lugar tudo o que est\u00e1 em \u00ab') + $Root + (Get-TcfTexto '\u00bb, menos a pasta estado, e abra o instalador de novo.'))
    }
    return $kept
}
# Se o Windows reiniciou entre as duas renomeacoes, o marcador conhece somente o GUID
# do preparo. Nunca aceita um caminho fornecido pelo marcador nem usa uma copia sem manifesto.
function Restore-TcfInterruptedSwap([string]$Root) {
    $program = Join-Path $Root 'programa'
    $marker = Get-TcfMarkerPath $Root
    if ((Test-Path -LiteralPath $program) -or !(Test-Path -LiteralPath $marker -PathType Leaf)) { return }
    try { $data = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json } catch { return }
    if ($data.produto -cne 'TCF Raio' -or $data.preparo -isnot [string] -or $data.preparo -cnotmatch '^[0-9a-f]{32}$') { return }
    $work = $Root + ' - preparando ' + $data.preparo
    if (!(Test-Path -LiteralPath $work -PathType Container)) { return }
    $null = @(Get-TcfTree $work)
    $backup = Join-Path $work 'programa'
    if (!(Test-Path -LiteralPath $backup -PathType Container)) { return }
    $null = Read-TcfManifest $work
    [IO.Directory]::Move($backup, $program)
    Write-Host 'A versao anterior foi recuperada. Continuando a instalacao.'
}
# A lista de processos pode ficar vazia antes de o Windows liberar a imagem mapeada.
function Test-TcfArquivoLivre([string]$Path, [IO.FileAccess]$Access) {
    try {
        $handle = [IO.File]::Open($Path, [IO.FileMode]::Open, $Access, [IO.FileShare]::None)
        $handle.Dispose()
        return $true
    } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $true }
    catch [IO.IOException], [UnauthorizedAccessException] { return $false }
}
function Test-TcfCommandLine([string]$Line, [string]$Runtime, [string]$Desktop) {
    $pattern = '^"' + [regex]::Escape($Runtime) + '"\s+"' + [regex]::Escape($Desktop) + '"(?:\s+--[a-z0-9-]+)*\s*$'
    if ($Line -imatch $pattern) { return $true }
    if ($Desktop -notmatch '^(.*[\\/])desktop\.mjs$') { return $false }
    $base = $Matches[1]
    $navIndex = $base + 'navegador\index.js'
    $navDaemon = $base + 'navegador\daemon.js'
    $navPattern = '^"?' + [regex]::Escape($Runtime) + '"?\s+"?(?:' + [regex]::Escape($navIndex) + '|' + [regex]::Escape($navDaemon) + ')"?(?:\s+--port\s+\d+)?\s*$'
    if ($Line -imatch $navPattern) { return $true }
    $nativo = $base + 'navegador-nativo.mjs'
    $nativoPattern = '^"' + [regex]::Escape($Runtime) + '"\s+"' + [regex]::Escape($nativo) + '"(?:\s+(?:chrome-extension://[a-z0-9]{32}/|--parent-window=\d+))*\s*$'
    return $Line -imatch $nativoPattern
}
# Auxiliar nativo da extensao TCF Raio Navegador (Native Messaging): uma chave por navegador no HKCU,
# com o valor padrao apontando para o manifesto. CreateSubKey abre ou cria sem apagar as chaves
# vizinhas (New-Item -Force recriaria a chave vazia).
function Get-TcfNativeHostKeys {
    foreach ($browser in @('Google\Chrome', 'Chromium', 'Microsoft\Edge', 'BraveSoftware\Brave-Browser')) {
        'Software\' + $browser + '\NativeMessagingHosts\br.com.tcfraio.navegador'
    }
}
function Read-TcfRegistryDefault([string]$Key) {
    $handle = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Key)
    if (!$handle) { return $null }
    try { return $handle.GetValue('') } finally { $handle.Close() }
}
function Write-TcfRegistryDefault([string]$Key, [string]$Value) {
    $handle = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($Key)
    try { $handle.SetValue('', $Value, [Microsoft.Win32.RegistryValueKind]::String) } finally { $handle.Close() }
}
function Remove-TcfRegistryKey([string]$Key) {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($Key, $false)
}
# Caminho absoluto dentro de $Folder (sem diferenciar maiusculas); relativo ou invalido nunca conta.
function Test-TcfInside([string]$Path, [string]$Folder) {
    if (!$Path -or ![IO.Path]::IsPathRooted($Path)) { return $false }
    try { $full = [IO.Path]::GetFullPath($Path) } catch { return $false }
    $base = [IO.Path]::GetFullPath($Folder).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    return $full.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)
}
