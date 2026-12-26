param([Parameter(Mandatory=$true)][string]$CaminhoBase64)
$ErrorActionPreference = 'Stop'
try { & (Join-Path $PSScriptRoot 'proteger-estado.ps1') -CaminhoBase64 $CaminhoBase64 } catch {
  switch -CaseSensitive ($_.Exception.Message) {
    'Nao foi possivel garantir a DACL exclusiva do usuario; o agente nao inicia.' { 'TCF_DACL_DIVERGENTE' }
    'A pasta de estado contem link ou juncao; o agente nao inicia.' { 'TCF_ESTADO_INVALIDO' }
    'O estado nao e uma pasta.' { 'TCF_ESTADO_INVALIDO' }
    'Pasta de estado local invalida.' { 'TCF_ESTADO_INVALIDO' }
    'O agente nao roda como administrador. Rode sem "Executar como administrador".' { 'TCF_TOKEN_ELEVADO' }
    default { throw }
  }
}
