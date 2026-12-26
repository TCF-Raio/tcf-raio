; TCF-Raio-Instalar.exe: instalador de dois cliques do TCF Raio (Windows 10/11 x64).
; Montado por scripts/build-instalador-exe.sh (NSIS 3.09); não compile à mão.
;
; - Só para o usuário, SEM administrador (RequestExecutionLevel user; o instalar.ps1 recusa token elevado).
; - O pacote .zip do build-agent-windows.sh vai embutido byte a byte; o sha256 dele é conferido
;   antes de extrair (instalar-pelo-exe.ps1). Nada é baixado aqui além do que o instalar.ps1 já baixa.
; - Roda o instalar.ps1 DO PACOTE num PowerShell sem janela (nsExec).
; - O que o cliente vê é a JANELA PRÓPRIA do TCF Raio (janela-instalador.ps1: WPF hospedado pelo
;   PowerShell 5.1 do Windows, sem moldura de assistente), aberta no .onInit antes de qualquer página.
;   Ela chama o MESMO instalar-pelo-exe.ps1, com os mesmos argumentos, e só fecha depois de a janela
;   do TCF Raio aparecer. Se ela cuidou de tudo (código 0), o .exe fecha sem mostrar mais nada.
; - Se a janela própria não puder ser desenhada (código 9: nada foi começado), segue o assistente
;   clássico abaixo, que faz a mesma instalação e em erro mostra a mensagem e fica aberto.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
CRCCheck force
XPStyle on
SetDateSave off
; O zip já vem comprimido: guardado como está (instala mais rápido e o antivírus enxerga o zip).
SetCompress off

!ifndef VERSAO | PACOTE | PACOTE_SHA256 | SAIDA | AUXILIARES | ICONE | IMAGEM_LATERAL | LOGO | RAIO | FONTES
  !error "Defina VERSAO, PACOTE, PACOTE_SHA256, SAIDA, AUXILIARES, ICONE, IMAGEM_LATERAL, LOGO, RAIO e FONTES (use scripts/build-instalador-exe.sh)."
!endif

!include MUI2.nsh
!include LogicLib.nsh
!include WinMessages.nsh

Name "TCF Raio"
Caption "Instalar o TCF Raio"
BrandingText "TCF Raio ${VERSAO}"
OutFile "${SAIDA}"
; A lista mostra as linhas do instalar.ps1 (frases para o cliente; o texto técnico vai só para o registro).
ShowInstDetails show

VIProductVersion "${VERSAO}.0"
VIFileVersion "${VERSAO}.0"
VIAddVersionKey /LANG=1046 "ProductName" "TCF Raio"
VIAddVersionKey /LANG=1046 "CompanyName" "TCF Raio"
VIAddVersionKey /LANG=1046 "FileDescription" "Instalador do TCF Raio"
VIAddVersionKey /LANG=1046 "FileVersion" "${VERSAO}"
VIAddVersionKey /LANG=1046 "ProductVersion" "${VERSAO}"
VIAddVersionKey /LANG=1046 "InternalName" "TCF-Raio-Instalar"
VIAddVersionKey /LANG=1046 "OriginalFilename" "TCF-Raio-Instalar.exe"
VIAddVersionKey /LANG=1046 "LegalCopyright" "© 2026 TCF Raio — tcfraio.com.br"
VIAddVersionKey /LANG=1046 "Comments" "Instala o TCF Raio só para o seu usuário do Windows, sem administrador."

Var TextoFinal
Var FechaSozinho

!define MUI_ICON "${ICONE}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${IMAGEM_LATERAL}"

!define MUI_WELCOMEPAGE_TITLE "Instalar o TCF Raio"
!define MUI_WELCOMEPAGE_TEXT "O TCF Raio vai ser instalado só para o seu usuário do Windows. Não precisa de administrador.$\r$\n$\r$\nSe ele já estiver neste computador, é atualizado para a versão ${VERSAO} e o que já estava configurado continua.$\r$\n$\r$\nClique em Instalar para começar."
!define MUI_PAGE_CUSTOMFUNCTION_SHOW BotaoInstalar
!insertmacro MUI_PAGE_WELCOME

!define MUI_PAGE_HEADER_TEXT "Instalando o TCF Raio"
!define MUI_PAGE_HEADER_SUBTEXT "Pode levar alguns minutos. Deixe esta janela aberta."
!define MUI_INSTFILESPAGE_ABORTHEADER_TEXT "A instalação não terminou"
!define MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT "Leia a mensagem abaixo. Você pode fechar e tentar de novo."
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ProgressoContinuo
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Pronto"
!define MUI_FINISHPAGE_TEXT "$TextoFinal"
; Sem aviso para ler, o instalador fecha sozinho: a janela do TCF Raio já está na frente e a pessoa
; não fica com um «Concluir» esquecido atrás dela (teste de usuário de 10/12/2026).
!define MUI_PAGE_CUSTOMFUNCTION_PRE PularProntoSemAviso
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_LANGUAGE "PortugueseBR"
; Em erro a janela fica aberta e o único botão que resta é este: «Fechar» diz o que ele faz.
LangString ^CancelBtn ${LANG_PORTUGUESEBR} "&Fechar"

; A página antes da instalação diz «Instalar», e não «Avançar».
Function BotaoInstalar
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:&Instalar"
FunctionEnd

; Barra em movimento enquanto o instalar.ps1 trabalha (o NSIS não sabe o andamento dele).
Function ProgressoContinuo
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $0 1004
  System::Call "user32::GetWindowLong(p r1, i ${GWL_STYLE}) i .r2"
  IntOp $2 $2 | 0x8 ; PBS_MARQUEE
  System::Call "user32::SetWindowLong(p r1, i ${GWL_STYLE}, i r2)"
  SendMessage $1 ${PBM_SETMARQUEE} 1 40
FunctionEnd

Function ParaBarra ; $0 = estado da barra (1 normal, 2 erro)
  FindWindow $1 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $1 1004
  SendMessage $1 ${PBM_SETMARQUEE} 0 0
  System::Call "user32::GetWindowLong(p r1, i ${GWL_STYLE}) i .r2"
  IntOp $2 $2 & 0xFFFFFFF7
  System::Call "user32::SetWindowLong(p r1, i ${GWL_STYLE}, i r2)"
  SendMessage $1 ${PBM_SETRANGE32} 0 100
  SendMessage $1 ${PBM_SETPOS} 100 0
  SendMessage $1 ${PBM_SETSTATE} $0 0
FunctionEnd

; Lê uma linha UTF-16LE do arquivo aberto em $R9, sem o fim de linha. Saída em $R8.
Function LerLinha
  ClearErrors
  FileReadUTF16LE $R9 $R8
  ${If} ${Errors}
    StrCpy $R8 ""
    Return
  ${EndIf}
  ${Do}
    StrCpy $R7 $R8 1 -1
    ${If} $R7 == "$\n"
    ${OrIf} $R7 == "$\r"
      StrCpy $R8 $R8 -1
    ${Else}
      ${ExitDo}
    ${EndIf}
  ${Loop}
FunctionEnd

; Instalação sem aviso: pula a página «Pronto» (o instalador fecha e a janela do TCF Raio fica na frente).
Function PularProntoSemAviso
  ${If} $FechaSozinho == 1
    Abort
  ${EndIf}
FunctionEnd

; Antes de qualquer página: extrai o pacote e os auxiliares para a pasta temporária do usuário e abre a
; janela própria. O que ela devolve decide: 0 instalado, 10 cancelado, 11 falhou, 8 interrompido, 9 reserva.
Function .onInit
  SetOutPath "$TEMP"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\tcf-raio-windows.zip" "${PACOTE}"
  File "/oname=$PLUGINSDIR\instalar-pelo-exe.ps1" "${AUXILIARES}\instalar-pelo-exe.ps1"
  File "/oname=$PLUGINSDIR\executar-instalar.ps1" "${AUXILIARES}\executar-instalar.ps1"
  File "/oname=$PLUGINSDIR\janela-instalador.ps1" "${AUXILIARES}\janela-instalador.ps1"
  File "/oname=$PLUGINSDIR\logo.png" "${LOGO}"
  File "/oname=$PLUGINSDIR\raio.png" "${RAIO}"
  File "/oname=$PLUGINSDIR\tcf-raio.ico" "${ICONE}"
  File "/oname=$PLUGINSDIR\Geist-Regular.ttf" "${FONTES}\Geist-Regular.ttf"
  File "/oname=$PLUGINSDIR\Geist-SemiBold.ttf" "${FONTES}\Geist-SemiBold.ttf"
  ${If} ${Silent}
    Return
  ${EndIf}
  ; Instalador de 32 bits: o PowerShell de 64 bits fica em Sysnative (só existe no Windows x64).
  ; Sem ele, o assistente clássico mostra a recusa de 64 bits.
  StrCpy $R0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${IfNot} ${FileExists} "$R0"
    Return
  ${EndIf}
  Delete "$PLUGINSDIR\resultado.txt"
  nsExec::Exec '"$R0" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\janela-instalador.ps1" -Pacote "$PLUGINSDIR\tcf-raio-windows.zip" -Sha256 ${PACOTE_SHA256} -Resultado "$PLUGINSDIR\resultado.txt" -Versao ${VERSAO}'
  Pop $R2
  ${If} $R2 == "0"
    SetErrorLevel 0
    Quit
  ${EndIf}
  ${If} $R2 == "10"
    SetErrorLevel 1
    Quit
  ${EndIf}
  ${If} $R2 == "11"
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $R2 == "8"
    MessageBox MB_OK|MB_ICONEXCLAMATION "A janela do instalador fechou antes da hora.$\r$\n$\r$\nAbra o atalho «TCF Raio» na área de trabalho. Se ele não existir, abra o instalador de novo.$\r$\n$\r$\nSe o problema continuar, fale com o suporte em tcfraio.com.br/suporte." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "TCF Raio"
  ; Assistente clássico (reserva): sem pastas nem nomes de arquivo na janela, só a frase da linha de status.
  ; O pacote e os auxiliares já foram extraídos no .onInit.
  SetDetailsPrint textonly
  DetailPrint "Instalando o TCF Raio…"
  SetDetailsPrint none

  ; Instalador de 32 bits: o PowerShell de 64 bits fica em Sysnative (só existe no Windows x64).
  StrCpy $R0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${IfNot} ${FileExists} "$R0"
    StrCpy $R1 "Por enquanto o TCF Raio funciona só no Windows 10/11 de 64 bits (x64)."
    Goto falhou
  ${EndIf}

  Delete "$PLUGINSDIR\resultado.txt"
  nsExec::ExecToLog '"$R0" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\instalar-pelo-exe.ps1" -Pacote "$PLUGINSDIR\tcf-raio-windows.zip" -Sha256 ${PACOTE_SHA256} -Resultado "$PLUGINSDIR\resultado.txt"'
  Pop $R2

  StrCpy $R3 ""
  StrCpy $R4 ""
  StrCpy $R5 ""
  ClearErrors
  FileOpen $R9 "$PLUGINSDIR\resultado.txt" r
  ${IfNot} ${Errors}
    Call LerLinha
    StrCpy $R3 $R8
    Call LerLinha
    StrCpy $R4 $R8
    Call LerLinha
    StrCpy $R5 $R8
    FileClose $R9
  ${EndIf}

  ${If} $R2 == "0"
  ${AndIf} $R3 == "ok"
    ${If} $R4 == "atualizado"
      StrCpy $TextoFinal "O TCF Raio foi atualizado para a versão ${VERSAO}. O que já estava configurado neste computador foi mantido.$\r$\n$\r$\nA janela de Configurações do TCF Raio já abriu."
    ${Else}
      StrCpy $TextoFinal "O TCF Raio foi instalado para o seu usuário do Windows.$\r$\n$\r$\nA janela do TCF Raio já abriu: siga as instruções nela para ligar este computador à sua conta."
    ${EndIf}
    ${If} $R5 != ""
      StrCpy $TextoFinal "$TextoFinal$\r$\n$\r$\nAviso: $R5"
    ${Else}
      StrCpy $FechaSozinho 1
      SetAutoClose true
    ${EndIf}
    StrCpy $TextoFinal "$TextoFinal$\r$\n$\r$\nClique em Concluir para fechar."
    StrCpy $0 1
    Call ParaBarra
    SetDetailsPrint textonly
    DetailPrint "Pronto."
    Return
  ${EndIf}

  ${If} $R3 == "erro"
  ${AndIf} $R4 != ""
    StrCpy $R1 $R4
  ${Else}
    StrCpy $R1 "A instalação parou sem dizer o motivo (código $R2). Feche esta janela e tente de novo."
  ${EndIf}

falhou:
  StrCpy $0 2
  Call ParaBarra
  ; A lista já tem a mensagem (o instalar-pelo-exe.ps1 escreveu); aqui vai só para a linha de status.
  SetDetailsPrint textonly
  MessageBox MB_OK|MB_ICONEXCLAMATION "$R1$\r$\n$\r$\nSe o problema continuar, fale com o suporte em tcfraio.com.br/suporte." /SD IDOK
  Abort "$R1"
SectionEnd
