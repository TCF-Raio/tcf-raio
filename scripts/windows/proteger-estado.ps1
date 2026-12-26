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
    $current = $item.GetAccessControl([Security.AccessControl.AccessControlSections]'Owner,Access')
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
        # Grava pelo .NET, sem o cmdlet Set-Acl: em computador de dominio (empresa ou escola) fora da
        # rede, o Set-Acl falhava com "a relacao de confianca entre esta estacao de trabalho e o
        # dominio primario falhou" e a instalacao parava (relato real, 08/12/2026). Tudo aqui usa SID,
        # nunca nome de conta. Tres tentativas, da mais completa a mais simples; a conferencia logo
        # abaixo continua a mesma e e ela que decide.
        $gravou = $false
        $falhas = @()
        try { $item.SetAccessControl($acl); $gravou = $true } catch { $falhas += $_.Exception.Message }
        if (!$gravou) {
            # O dono ja e este usuario (a pasta foi criada por ele): grava so as permissoes.
            try {
                $soDacl = $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
                $soDacl.SetAccessRuleProtection($true, $false)
                foreach ($antiga in @($soDacl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]))) { [void]$soDacl.RemoveAccessRule($antiga) }
                $soDacl.AddAccessRule($rule)
                $item.SetAccessControl($soDacl)
                $gravou = $true
            } catch { $falhas += $_.Exception.Message }
        }
        if (!$gravou) {
            # Ultima tentativa: icacls com o SID (o asterisco evita a consulta de nome ao dominio).
            try {
                $heranca = ''
                if ($item.PSIsContainer) { $heranca = '(OI)(CI)' }
                # 'Continue' so nesta chamada: com 'Stop', o 2>&1 de um programa externo viraria erro antes de ler o codigo de saida.
                $ErrorActionPreference = 'Continue'
                $saida = & (Join-Path $env:SystemRoot 'System32\icacls.exe') $item.FullName '/inheritance:r' '/grant:r' ('*' + $sid.Value + ':' + $heranca + 'F') 2>&1
                if ($LASTEXITCODE -eq 0) { $gravou = $true } else { $falhas += ($saida | Out-String).Trim() }
            } catch { $falhas += $_.Exception.Message } finally { $ErrorActionPreference = 'Stop' }
        }
        if (!$gravou) {
            throw ('TCF Raio: o Windows nao deixou proteger a pasta do programa (' + $item.FullName + '). Se este computador e de uma empresa ou escola, conecte na rede dela (ou na VPN), saia e entre de novo no Windows e repita a instalacao. Detalhe: ' + ($falhas -join ' | '))
        }
    }
    $verified = (Get-Item -LiteralPath $item.FullName -Force).GetAccessControl([Security.AccessControl.AccessControlSections]'Owner,Access')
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
