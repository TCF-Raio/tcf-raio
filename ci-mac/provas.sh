#!/bin/bash
# Funções de prova do teste do Mac. Uso: provas.sh <ação> <nome>
# Grava em $PROVAS. Nunca imprime o conteúdo de vinculo.json (chave do aparelho).
set -u
acao=$1
nome=${2:-sem-nome}
base="$HOME/Library/Application Support/TCF Raio"
mkdir -p "$PROVAS"
case "$acao" in
  foto)
    /usr/sbin/screencapture -x "$PROVAS/foto-$nome.png" 2>"$PROVAS/foto-$nome.err" && echo "foto: $PROVAS/foto-$nome.png" || echo "foto $nome falhou: $(cat "$PROVAS/foto-$nome.err")"
    "$JANELAS" > "$PROVAS/janelas-$nome.txt" 2>&1 || true
    frente=$(/usr/bin/lsappinfo front 2>/dev/null)
    echo "app na frente: $(/usr/bin/lsappinfo info -only name "$frente" 2>/dev/null | tr -d '\n')" >> "$PROVAS/janelas-$nome.txt"
    for pid in $(awk -F'\t' '$3=="\"TCF Raio\"" {print $1}' "$PROVAS/janelas-$nome.txt"); do
      echo "nome registrado do pid $pid (Dock/menus): $(/usr/bin/lsappinfo info -only name "$(/usr/bin/lsappinfo find pid="$pid" 2>/dev/null)" 2>/dev/null | tr -d '\n')" >> "$PROVAS/janelas-$nome.txt"
    done
    echo "--- janelas na tela ($nome) ---"; wc -l < "$PROVAS/janelas-$nome.txt"
    ;;
  processos)
    {
      echo "### $(date -u +%FT%TZ) processos ($nome)"
      /bin/ps -axo pid,ppid,etime,command | /usr/bin/grep -Ei 'tcf|electron|desktop\.mjs|painel\.cjs|Chromium|Safari' | /usr/bin/grep -v grep
      echo "### launchctl list"
      /bin/launchctl list | /usr/bin/grep -i tcfraio || echo '(nenhum br.com.tcfraio no launchctl list)'
      echo "### launchctl print"
      /bin/launchctl print "gui/$(id -u)/br.com.tcfraio.agente" 2>&1 | /usr/bin/head -n 60
    } > "$PROVAS/processos-$nome.txt" 2>&1
    wc -l < "$PROVAS/processos-$nome.txt"
    ;;
  estado)
    {
      echo "### $(date -u +%FT%TZ) estado ($nome)"
      echo "### ~/Applications"; ls -la "$HOME/Applications" 2>&1
      echo "### LaunchAgent"; ls -la "$HOME/Library/LaunchAgents" 2>&1 | /usr/bin/grep -i tcf; /usr/bin/plutil -p "$HOME/Library/LaunchAgents/br.com.tcfraio.agente.plist" 2>&1
      echo "### Application Support/TCF Raio (sem o interior do Electron.app)"
      [ -d "$base" ] && /usr/bin/find "$base" -path '*/Electron.app/*' -prune -o -path '*/node_modules/*' -prune -o -path '*/perfil/*' -prune -o -path '*-perfil/*' -prune -o -print 2>&1 | /usr/bin/sed "s|$HOME|~|" | /usr/bin/sort
      echo "### estado: nomes e tamanhos"; ls -la "$base/estado" 2>&1
      for f in agente-fim.txt pareamento.json primeiros-passos-mostrados vidro-falhou; do
        [ -f "$base/estado/$f" ] && { echo "### estado/$f"; /usr/bin/head -c 2000 "$base/estado/$f"; echo; }
      done
      echo "### Logs"; ls -la "$HOME/Library/Logs/TCF Raio" 2>&1
      for f in "$HOME/Library/Logs/TCF Raio"/*; do [ -f "$f" ] && { echo "### $f"; /usr/bin/tail -n 80 "$f"; }; done
      echo "### NativeMessagingHosts"; /usr/bin/find "$HOME/Library/Application Support" -maxdepth 4 -name 'br.com.tcfraio*' 2>/dev/null
    } > "$PROVAS/estado-$nome.txt" 2>&1
    wc -l < "$PROVAS/estado-$nome.txt"
    ;;
  *) echo "ação desconhecida: $acao" >&2; exit 2 ;;
esac
exit 0
