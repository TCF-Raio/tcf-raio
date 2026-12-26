param(
    [Parameter(Mandatory=$true)][ValidateSet('aviso','sid','dono','token','copiar-dacl','dono-conexao','linha-processo')][string]$Operacao,
    [string]$A,
    [string]$B
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Decode([string]$Value) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Value)) }
switch ($Operacao) {
    'aviso' { (New-Object -ComObject WScript.Shell).Popup('O computador pode estar ocupado. Basta abrir o TCF Raio de novo.',30,'TCF Raio',48) }
    'sid' { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    'dono' { (Get-Acl -LiteralPath (Decode $A)).GetOwner([Security.Principal.SecurityIdentifier]).Value }
    'token' {
        $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
        if ($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'ELEVADO' } else { 'COMUM' }
    }
    'copiar-dacl' {
        $original = Decode $A
        $temporario = Decode $B
        $acl = Get-Acl -LiteralPath $original
        $dacl = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $i = Get-Item -LiteralPath $temporario -Force
        $novo = $i.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
        $novo.SetSecurityDescriptorSddlForm($dacl,[Security.AccessControl.AccessControlSections]::Access)
        $i.SetAccessControl($novo)
        $normalizar = { param($x) $f=if($x -match '^D:([A-Z]*)'){$matches[1]}else{''}; ($f.Contains('P')).ToString() + ($x -replace '^D:[A-Z]*','D:') }
        if ((& $normalizar ((Get-Acl -LiteralPath $temporario).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))) -cne (& $normalizar $dacl)) { throw 'DACL divergente' }
        'TCF_DACL_COPIADA'
    }
    'dono-conexao' {
        $localPort = [int]$A
        $remotePort = [int]$B
        if ($localPort -lt 1 -or $localPort -gt 65535 -or $remotePort -lt 1 -or $remotePort -gt 65535) { exit 1 }
        $c = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort $localPort -RemotePort $remotePort -State Established)
        if ($c.Count -ne 1) { exit 1 }
        $p = Get-CimInstance Win32_Process -Filter ('ProcessId='+$c[0].OwningProcess)
        $o = $p | Invoke-CimMethod -MethodName GetOwnerSid
        if ($o.ReturnValue -ne 0) { exit 1 }
        $o.Sid
    }
    'linha-processo' {
        $processId = [int]$A
        if ($processId -le 0) { exit 1 }
        (Get-CimInstance Win32_Process -Filter ('ProcessId='+$processId)).CommandLine | ConvertTo-Json -Compress
    }
}
