# Chamado SÓ pelo instalar-pelo-exe.ps1, num PowerShell próprio (como o instalar.ps1 do site faz
# com «powershell.exe -File instalar.ps1»). Roda o instalar.ps1 DO PACOTE sem mudar nada nele;
# se ele recusar ou falhar, grava só a mensagem (sem o texto técnico do PowerShell) em -Resultado.
param(
    [Parameter(Mandatory = $true)][string]$Instalador,
    [Parameter(Mandatory = $true)][string]$Resultado
)
$ErrorActionPreference = 'Stop'
# Sem barra de progresso do PowerShell: a janela do instalador mostra as linhas do instalar.ps1.
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
try {
    & $Instalador
} catch {
    $mensagem = ($_.Exception.Message -replace '[\r\n]+', ' ').Trim()
    if (!$mensagem) { $mensagem = 'A instalação parou sem mensagem.' }
    [IO.File]::WriteAllText($Resultado, ('erro' + "`r`n" + $mensagem + "`r`n"), (New-Object System.Text.UnicodeEncoding($false, $false)))
    # Detalhes técnicos só para o registro (%TEMP%\tcf-raio-instalacao.log), pela saída de erro.
    [Console]::Error.WriteLine((($_ | Out-String) + $_.ScriptStackTrace).Trim())
    exit 1
}
exit 0
