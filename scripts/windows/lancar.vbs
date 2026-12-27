' Windows Script Host keeps the Node console hidden without changing execution policy.
Option Explicit
Dim fs, shell, program, runtime, desktop, command, processes, process, mode, already
Set fs = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
program = fs.GetParentFolderName(WScript.ScriptFullName)
runtime = fs.BuildPath(program, "node.exe")
desktop = fs.BuildPath(program, "desktop.mjs")
mode = ""
If WScript.Arguments.Count > 0 Then
  Select Case WScript.Arguments(0)
    Case "--segundo-plano", "--permissoes", "--atualizado", "--instalacao": mode = WScript.Arguments(0)
    Case Else: WScript.Quit 1
  End Select
End If
If Not fs.FileExists(runtime) Or Not fs.FileExists(desktop) Then WScript.Quit 1
' Best effort duplicate detection. A mutex/supervisor is pending for this experiment.
already = False
Set processes = GetObject("winmgmts:\\.\root\cimv2").ExecQuery("SELECT ExecutablePath, CommandLine FROM Win32_Process WHERE Name='node.exe'")
For Each process In processes
  If Not IsNull(process.ExecutablePath) And Not IsNull(process.CommandLine) Then
    If LCase(process.ExecutablePath) = LCase(runtime) And InStr(1, process.CommandLine, Chr(34) & desktop & Chr(34), vbTextCompare) > 0 Then
      If InStr(1, process.CommandLine, "--permissoes", vbTextCompare) = 0 Then already = True
    End If
  End If
Next
If already And mode = "--segundo-plano" Then WScript.Quit 0
' Já rodando: o ícone abre a janela do TCF Raio (Configurações), nunca uma aba nova do navegador.
If already And (mode = "" Or mode = "--atualizado" Or mode = "--instalacao") Then mode = "--permissoes"
shell.CurrentDirectory = program
shell.Environment("PROCESS")("UV_THREADPOOL_SIZE") = "16"
command = Chr(34) & runtime & Chr(34) & " " & Chr(34) & desktop & Chr(34)
If mode <> "" Then command = command & " " & mode
shell.Run command, 0, False
