param([Parameter(Mandatory=$true)][int]$ProcessoId)
if ($ProcessoId -le 0) { exit 1 }
$ErrorActionPreference='SilentlyContinue'
Add-Type -Namespace Tcf -Name Janela -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool FlashWindow(IntPtr h, bool invert);'
$h=[IntPtr]::Zero
foreach ($i in 1..400) {
    $p=Get-Process -Id $ProcessoId
    if (!$p) { break }
    $h=$p.MainWindowHandle
    if ($h -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 300
}
if ($h -ne [IntPtr]::Zero) {
    if ([Tcf.Janela]::IsIconic($h)) { [void][Tcf.Janela]::ShowWindow($h,9) }
    if (![Tcf.Janela]::SetForegroundWindow($h)) { [void][Tcf.Janela]::FlashWindow($h,$true) }
}
