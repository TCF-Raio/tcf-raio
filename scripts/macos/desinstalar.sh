#!/bin/sh
# Também fornece rotinas locais ao instalador; compatível com sh e bash 3.2.
set -eu

tcf_erro() { printf '%s\n' "TCF Raio: $*" >&2; return 1; }
tcf_ambiente() {
  umask 077
  unset NODE_OPTIONS NODE_PATH
  kernel=$(/usr/bin/uname -s)
  uname_cmd=/usr/bin/uname
  sw_cmd=/usr/bin/sw_vers
  sysctl_cmd=/usr/sbin/sysctl
  launchctl_cmd=/bin/launchctl
  ps_cmd=/bin/ps
  sleep_cmd=/bin/sleep
  if [ "${TCF_MAC_TESTE:-}" = 1 ]; then
    [ "$kernel" != Darwin ] || { tcf_erro 'TCF_MAC_TESTE é recusado no Darwin.'; return 1; }
    uname_cmd=${TCF_MAC_TESTE_UNAME:-$uname_cmd}
    sw_cmd=${TCF_MAC_TESTE_SW_VERS:-$sw_cmd}
    sysctl_cmd=${TCF_MAC_TESTE_SYSCTL:-$sysctl_cmd}
    launchctl_cmd=${TCF_MAC_TESTE_LAUNCHCTL:-$launchctl_cmd}
    ps_cmd=${TCF_MAC_TESTE_PS:-$ps_cmd}
    sleep_cmd=${TCF_MAC_TESTE_SLEEP:-$sleep_cmd}
  fi
  for ferramenta in "$uname_cmd" "$sw_cmd" "$sysctl_cmd" "$launchctl_cmd" "$ps_cmd" "$sleep_cmd"; do
    case "$ferramenta" in /*) ;; *) tcf_erro 'Utilitário deve ter caminho absoluto.'; return 1 ;; esac
  done
  [ "$("$uname_cmd" -s)" = Darwin ] || { tcf_erro 'Instalação e remoção exigem Darwin.'; return 1; }
  case "${HOME:-}" in /*) ;; *) tcf_erro 'HOME deve ser absoluto.'; return 1 ;; esac
  # O diário de recuperação usa uma linha por caminho.
  case "$HOME" in *'
'*) tcf_erro 'HOME com quebra de linha é recusado.'; return 1 ;; esac
  base="$HOME/Library/Application Support/TCF Raio"
  lib="$base/programa"
  state="$base/estado"
  app="$HOME/Applications/TCF Raio.app"
  plist="$HOME/Library/LaunchAgents/br.com.tcfraio.agente.plist"
  logs="$HOME/Library/Logs/TCF Raio"
  uid=$(/usr/bin/id -u)
  dominio="gui/$uid"
  native_name=br.com.tcfraio.navegador.json
}

tcf_sem_links() {
  caminho=$1
  while [ "$caminho" != "$HOME" ] && [ -n "$caminho" ]; do
    [ ! -L "$caminho" ] || { tcf_erro "Destino é link: $caminho"; return 1; }
    caminho=${caminho%/*}
  done
  [ "$caminho" = "$HOME" ] || { tcf_erro 'Destino fora de HOME.'; return 1; }
  [ ! -L "$HOME" ] || { tcf_erro 'HOME é link; use o caminho real.'; return 1; }
}

tcf_navegadores() {
  printf '%s\n' 'Google/Chrome' 'Google/Chrome Beta' 'Google/Chrome Dev' 'Google/Chrome Canary' Chromium 'Microsoft Edge' 'BraveSoftware/Brave-Browser'
}

tcf_conferir_destinos() {
  for destino in "$lib" "$state" "$app" "$plist" "$logs" "$base/instalacao.lock.d" "$state/instance.lock.d"; do tcf_sem_links "$destino" || return 1; done
  tcf_navegadores | while IFS= read -r navegador; do
    tcf_sem_links "$HOME/Library/Application Support/$navegador/NativeMessagingHosts/$native_name" || exit 1
  done
}

tcf_supervisor_vivo() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  comando=$("$ps_cmd" -p "$1" -o args= 2>/dev/null) || return 1
  case "$comando" in *"$lib/tcf-raio-agent"*|*"$app/Contents/MacOS/tcf-raio-agent"*) return 0 ;; esac
  return 1
}

tcf_parar() {
  # bootout pode dizer que o serviço ainda não foi carregado. A trava decide a espera.
  "$launchctl_cmd" bootout "$dominio" "$plist" >/dev/null 2>&1 || :
  tentativa=0
  while [ -d "$state/instance.lock.d" ]; do
    pid=$(/bin/cat "$state/instance.lock.d/pid" 2>/dev/null) || pid=
    if tcf_supervisor_vivo "$pid"; then
      kill -TERM "$pid" 2>/dev/null || :
    else
      case "$pid" in ''|*[!0-9]*) ;; *)
        if ! kill -0 "$pid" 2>/dev/null; then
          /bin/rm -f "$state/instance.lock.d/pid"
          /bin/rmdir "$state/instance.lock.d" || return 1
          break
        fi ;;
      esac
    fi
    tentativa=$((tentativa + 1))
    [ "$tentativa" -lt 50 ] || { tcf_erro 'Não foi possível provar a liberação da trava; nada será trocado ou removido.'; return 1; }
    "$sleep_cmd" 0.1
  done
}

# A janela do TCF Raio (página local de Configurações e o vidro) não é filha do agente que o launchd para:
# sem isto, depois de remover, a janela continuava na tela rodando de arquivos já apagados (Mac do GitHub, 16/12).
# Só processos com o caminho exato desta instalação: o node do programa com --permissoes e o Electron da pasta vidro.
# Fora de $( ): o bash 3.2 do Mac (que é o /bin/sh de lá) lê o «)» de um case dentro de $( ) como fim da
# substituição e recusa o arquivo inteiro (rodada 3 no Mac do GitHub, 16/12).
tcf_janelas_desta_instalacao() {
  tcf_j_vidro="$base/vidro/electron/Electron.app/Contents/MacOS/Electron"
  tcf_j_pagina="$lib/node $lib/desktop.mjs --permissoes"
  "$ps_cmd" -axo pid=,args= 2>/dev/null | while IFS= read -r tcf_j_linha; do
    tcf_j_linha=${tcf_j_linha#"${tcf_j_linha%%[! ]*}"}
    tcf_j_pid=${tcf_j_linha%% *}
    tcf_j_cmd=${tcf_j_linha#* }
    case "$tcf_j_pid" in ''|*[!0-9]*) continue ;; esac
    [ "$tcf_j_pid" != "$$" ] || continue
    case "$tcf_j_cmd" in
      "$tcf_j_vidro"|"$tcf_j_vidro "*|"$tcf_j_pagina"|"$tcf_j_pagina "*) printf '%s ' "$tcf_j_pid" ;;
    esac
  done
  return 0
}

tcf_fechar_janelas() {
  tcf_j_pids=$(tcf_janelas_desta_instalacao)
  [ -n "$tcf_j_pids" ] || return 0
  for tcf_j_pid in $tcf_j_pids; do kill -TERM "$tcf_j_pid" 2>/dev/null || :; done
  # Espera saírem (até 5 s): o Electron grava o perfil ao fechar e recriava vidro/perfil depois do rm.
  tcf_j_espera=0
  while [ "$tcf_j_espera" -lt 50 ]; do
    tcf_j_vivos=0
    for tcf_j_pid in $tcf_j_pids; do kill -0 "$tcf_j_pid" 2>/dev/null && tcf_j_vivos=1; done
    [ "$tcf_j_vivos" = 1 ] || break
    tcf_j_espera=$((tcf_j_espera + 1))
    "$sleep_cmd" 0.1
  done
  return 0
}

tcf_remover() {
  manter=0
  apagar=0
  for argumento in "$@"; do
    case "$argumento" in --manter-vinculo) manter=1 ;; --apagar-dados) apagar=1 ;; *) tcf_erro "Opção desconhecida: $argumento"; return 1 ;; esac
  done
  [ "$manter:$apagar" != 1:1 ] || { tcf_erro '--manter-vinculo e --apagar-dados são incompatíveis.'; return 1; }
  tcf_ambiente
  tcf_conferir_destinos
  [ -x "$lib/node" ] && [ -f "$lib/pacote-macos.json" ] || { tcf_erro 'Programa instalado ausente ou sem identificação; remoção recusada.'; return 1; }
  # Não aceita remover outra aplicação que tenha ocupado o nome do atalho/plist.
  "$lib/node" --input-type=module - "$lib" "$app" "$plist" <<'CONFERIR'
import{readFileSync,existsSync}from'node:fs';import{join}from'node:path';
const [lib,app,plist]=process.argv.slice(2),p=JSON.parse(readFileSync(join(lib,'pacote-macos.json')));
if(!['x64','arm64'].includes(p.arquitetura)||!/^0\.\d+\.\d+/.test(p.versao))throw Error('Identificação do pacote inválida');
if(existsSync(app)&&!/<key>CFBundleIdentifier<\/key>\s*<string>br\.com\.tcfraio\.app<\/string>/.test(readFileSync(join(app,'Contents/Info.plist'),'utf8')))throw Error('Aplicativo alheio: remoção recusada');
if(existsSync(plist)&&!/<key>Label<\/key>\s*<string>br\.com\.tcfraio\.agente<\/string>/.test(readFileSync(plist,'utf8')))throw Error('LaunchAgent alheio: remoção recusada');
CONFERIR
  /bin/mkdir "$base/instalacao.lock.d" 2>/dev/null || { tcf_erro 'Instalação ou remoção já em andamento.'; return 1; }
  trap '/bin/rmdir "$base/instalacao.lock.d" 2>/dev/null || :' EXIT
  trap 'exit 1' HUP INT TERM
  if [ "$manter" = 0 ]; then
    if ! "$lib/node" "$lib/desktop.mjs" --desvincular </dev/null; then
      printf '%s\n' 'Sem confirmação de desvínculo; use Revogar aparelho no painel.' >&2
    fi
  fi
  tcf_parar
  tcf_fechar_janelas
  tcf_conferir_destinos
  tcf_navegadores | while IFS= read -r navegador; do
    manifesto="$HOME/Library/Application Support/$navegador/NativeMessagingHosts/$native_name"
    [ -f "$manifesto" ] || continue
    if "$lib/node" --input-type=module - "$manifesto" "$lib/tcf-raio-navegador-nativo" <<'NOSSO'
import{readFileSync}from'node:fs';
try{const p=JSON.parse(readFileSync(process.argv[2]));process.exit(p.name==='br.com.tcfraio.navegador'&&p.path===process.argv[3]?0:1)}catch{process.exit(1)}
NOSSO
    then /bin/rm -f "$manifesto"; fi
  done
  # vidro (runtime e perfil da janela) é programa, não dado: sai sempre, com ou sem --apagar-dados.
  /bin/rm -rf "$lib" "$app" "$base/vidro"
  /bin/rm -f "$plist"
  # --apagar-dados leva só o que é do TCF: estado, perfis próprios do navegador e da
  # janela (dentro de Application Support/TCF Raio), registros e capturas.
  if [ "$apagar" = 1 ]; then
    tcf_sem_links "$base"; tcf_sem_links "$logs"; tcf_sem_links "$HOME/Library/Caches/TCF Raio"
    /bin/rm -rf "$state" "$base/chromium-perfil" "$base/janela-perfil" "$logs" "$HOME/Library/Caches/TCF Raio"
  fi
  printf '%s\n' 'TCF Raio removido. O estado só é apagado com --apagar-dados.'
}

if [ "${TCF_MAC_BIBLIOTECA:-}" != 1 ]; then tcf_remover "$@"; fi
