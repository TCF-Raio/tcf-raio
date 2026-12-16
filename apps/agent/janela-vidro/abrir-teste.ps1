# TCF Raio (vidro) – TESTE no Windows.
# Abre o painel do TCF Raio INSTALADO neste computador dentro da janela de vidro (Electron), com o tema novo
# (TCF_RAIO_PREVIA_VIDRO=1). Não instala nem desinstala nada e nunca toca no programa em segundo plano: só fecha
# a JANELA de Configurações que estiver aberta e abre a de teste no lugar.
# Esta pasta precisa ter: electron\electron.exe (Electron 38 para Windows), janela-vidro\painel.cjs e preload.cjs.
# Uso (sem administrador): powershell -ExecutionPolicy Bypass -File abrir-teste.ps1 [-Prova] [-SemVivo] [-SemProtecao]
param([switch]$Prova, [switch]$SemVivo, [switch]$SemProtecao)
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
$programa = Join-Path $env:LOCALAPPDATA 'TCF Raio\programa'
$node = Join-Path $programa 'node.exe'
$electron = Join-Path $aqui 'electron\electron.exe'
$log = Join-Path $aqui 'abrir.log'
function Diz($texto) { Add-Content -Encoding UTF8 $log ((Get-Date -Format 'dd/MM/yyyy HH:mm:ss') + ' ' + $texto) }
function Avisar($texto) {
  Diz $texto
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($texto, 'TCF Raio (vidro) – TESTE') | Out-Null
}
Diz '=== abrir o painel de vidro (teste) ==='
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($admin) { Avisar 'Abra este atalho sem «Executar como administrador»: o TCF Raio só funciona no seu usuário comum.'; exit 1 }
if (-not (Test-Path $node) -or -not (Test-Path (Join-Path $programa 'desktop.mjs'))) { Avisar 'O TCF Raio não está instalado neste computador.'; exit 1 }
if (-not (Test-Path $electron)) { Avisar "Faltou a pasta do Electron: $electron"; exit 1 }

# (a) Fecha só JANELAS: a de teste anterior, a página de Configurações aberta («desktop.mjs --permissoes») e a
#     janela dela (o navegador em modo aplicativo com o perfil «janela-perfil»). O programa em segundo plano fica.
$processos = Get-CimInstance Win32_Process
$processos | Where-Object { $_.ExecutablePath -eq $electron } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$processos | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'desktop\.mjs"?\s+--permissoes' -and $_.CommandLine -notmatch '--segundo-plano' } | ForEach-Object { Diz "fechando a página anterior (pid $($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$processos | Where-Object { $_.CommandLine -like '*TCF Raio\janela-perfil*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { Diz "fechando a janela anterior (pid $($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 600

# (b) Sobe a página local do programa instalado, já com o tema de vidro; ela imprime o endereço com o código de uso único.
$saida = Join-Path $env:TEMP ('tcf-vidro-' + [guid]::NewGuid().ToString('N') + '.txt')
$env:TCF_RAIO_PREVIA_VIDRO = '1'
$pagina = Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $programa 'desktop.mjs') + '"'), '--permissoes', '--sem-navegador' -WindowStyle Hidden -RedirectStandardOutput $saida -RedirectStandardError ($saida + '.err') -PassThru
Remove-Item Env:TCF_RAIO_PREVIA_VIDRO
$url = ''
for ($i = 0; $i -lt 300 -and -not $url; $i++) {
  Start-Sleep -Milliseconds 100
  $achado = Select-String -Path $saida -Pattern 'http://127\.0\.0\.1:[0-9]+/entrar\?t=[a-f0-9]+' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($achado) { $url = $achado.Matches[0].Value.Replace('/entrar?', '/abrir?') }
  if ($pagina.HasExited) { break }
}
if (-not $url) {
  $erro = (Get-Content ($saida + '.err') -ErrorAction SilentlyContinue | Select-Object -Last 3) -join ' '
  Remove-Item -LiteralPath $saida, ($saida + '.err') -ErrorAction SilentlyContinue
  Avisar "Não deu para abrir o painel do TCF Raio. $erro"; exit 1
}
# O código de uso único não fica guardado em arquivo (a página continua escrevendo nele; por isso só esvazia).
Clear-Content $saida -ErrorAction SilentlyContinue

# (c) A janela de vidro. Variáveis só de ensaio: -Prova (diário e fotos em .\prova), -SemVivo (finge Windows antigo),
#     -SemProtecao (anuncia o fundo ao vivo sem tirar a janela da captura; a página tem de recusar).
$env:TCF_JANELA_VIDRO_ICONE = Join-Path $programa 'logo.png'
$env:TCF_JANELA_VIDRO_PAGINA_PID = [string]$pagina.Id
# Ensaio sem mexer no atalho: cada linha «VARIAVEL=valor» de .\ensaio.txt (só TCF_JANELA_VIDRO_*) vale para esta abertura.
if (Test-Path (Join-Path $aqui 'ensaio.txt')) {
  foreach ($linha in Get-Content (Join-Path $aqui 'ensaio.txt')) { if ($linha -match '^(TCF_JANELA_VIDRO_[A-Z_]+)=(.*)$') { Set-Item ("Env:" + $Matches[1]) $Matches[2]; Diz ("ensaio: " + $linha) } }
}
if ($Prova) { $env:TCF_JANELA_VIDRO_PROVA = Join-Path $aqui 'prova' }
if ($SemVivo) { $env:TCF_JANELA_VIDRO_SEM_VIVO = '1' }
if ($SemProtecao) { $env:TCF_JANELA_VIDRO_SEM_PROTECAO = '1' }
$opcoes = @('--user-data-dir="' + (Join-Path $aqui 'perfil') + '"')
# Ensaio de escala: TCF_JANELA_VIDRO_ESCALA=1.5 faz a janela se comportar como num monitor a 150 %.
if ($env:TCF_JANELA_VIDRO_ESCALA -match '^[0-9.]+$') { $opcoes += '--force-device-scale-factor=' + $env:TCF_JANELA_VIDRO_ESCALA }
$env:TCF_RAIO_PREVIA_VIDRO = '1'
try { Start-Process -FilePath $electron -ArgumentList ($opcoes + @(('"' + (Join-Path $aqui 'janela-vidro\painel.cjs') + '"'), $url)) }
finally { Remove-Item Env:TCF_RAIO_PREVIA_VIDRO }
Diz ('janela aberta' + $(if ($Prova) { ' (ensaio)' } else { '' }))
# Os redirecionamentos ficam abertos enquanto a página roda. Limpa apenas os dois arquivos desta abertura.
$pagina.WaitForExit()
Remove-Item -LiteralPath $saida, ($saida + '.err') -Force -ErrorAction SilentlyContinue
