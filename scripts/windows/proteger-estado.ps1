param([Parameter(Mandatory=$true)][string]$CaminhoBase64)
# The installer and the agent run this same routine before accessing a binding key.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'A protecao do estado exige Windows.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'O agente nao roda como administrador. Rode sem "Executar como administrador".'
}
$state = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CaminhoBase64))
if ($state -notmatch '^[A-Za-z]:[\\/].+' -or $state.IndexOf([char]0) -ge 0) { throw 'Pasta de estado local invalida.' }
$sid = $identity.User
$queue = New-Object 'System.Collections.Generic.Queue[string]'
$queue.Enqueue($state)
while ($queue.Count) {
    $item = Get-Item -LiteralPath $queue.Dequeue() -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'A pasta de estado contem link ou juncao; o agente nao inicia.' }
    if ($item.FullName -eq $state -and !$item.PSIsContainer) { throw 'O estado nao e uma pasta.' }
    $expectedInheritance = [Security.AccessControl.InheritanceFlags]::None
    if ($item.PSIsContainer) { $expectedInheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit' }
    $current = Get-Acl -LiteralPath $item.FullName
    $rules = @($current.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $private = $current.AreAccessRulesProtected -and $current.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value -and $rules.Count -eq 1 -and
        $rules[0].IdentityReference.Value -eq $sid.Value -and $rules[0].AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
        $rules[0].FileSystemRights -eq [Security.AccessControl.FileSystemRights]::FullControl -and
        $rules[0].InheritanceFlags -eq $expectedInheritance -and $rules[0].PropagationFlags -eq [Security.AccessControl.PropagationFlags]::None
    if (!$private) {
        if ($item.PSIsContainer) {
            $acl = New-Object Security.AccessControl.DirectorySecurity
            $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
        } else {
            $acl = New-Object Security.AccessControl.FileSecurity
            $inheritance = [Security.AccessControl.InheritanceFlags]::None
        }
        $acl.SetOwner($sid)
        $acl.SetAccessRuleProtection($true, $false)
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $item.FullName -AclObject $acl
    }
    $verified = Get-Acl -LiteralPath $item.FullName
    $rules = @($verified.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (!$verified.AreAccessRulesProtected -or $verified.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        $rules[0].InheritanceFlags -ne $expectedInheritance -or $rules[0].PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None) {
        throw 'Nao foi possivel garantir a DACL exclusiva do usuario; o agente nao inicia.'
    }
    if ($item.PSIsContainer) {
        foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force)) { $queue.Enqueue($child.FullName) }
    }
}
'TCF_ESTADO_PRIVADO'
