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

# Identidade de um processo que resiste a PID reaproveitado: sessão de boot + hora de início (ps lstart).
tcf_identidade() {
  tcf_id_inicio=$("$ps_cmd" -o lstart= -p "$1" 2>/dev/null) || return 1
  [ -n "$tcf_id_inicio" ] || return 1
  tcf_id_boot=$("$sysctl_cmd" -n kern.bootsessionuuid 2>/dev/null) || tcf_id_boot=
  printf '%s|%s\n' "$tcf_id_boot" "$tcf_id_inicio"
}

# Trava de instalação/remoção com dono: «PID identidade», gravado inteiro (arquivo pronto e mv).
tcf_trava_tomar() {
  /bin/mkdir "$1" 2>/dev/null || return 1
  tcf_tt_id=$(tcf_identidade "$$") || tcf_tt_id=
  printf '%s %s\n' "$$" "$tcf_tt_id" >"$1/dono.novo" && /bin/mv -f "$1/dono.novo" "$1/dono"
  return 0
}

tcf_trava_liberar() {
  /bin/rm -f "$1/dono" "$1/dono.novo" 2>/dev/null || :
  /bin/rmdir "$1" 2>/dev/null || :
}

# Pasta parada há mais de 1 minuto (o dono morreu entre criá-la e gravar o nome dentro).
tcf_velha() {
  [ -n "$(/usr/bin/find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]
}

# 0 = a trava existe e o dono já não existe (morreu sem passar pela volta, ou o PID agora é de outro processo).
tcf_trava_orfa() {
  [ -d "$1" ] || return 1
  if [ ! -f "$1/dono" ]; then
    tcf_velha "$1"
    return
  fi
  tcf_to_linha=$(/usr/bin/head -n 1 "$1/dono" 2>/dev/null) || tcf_to_linha=
  tcf_to_pid=${tcf_to_linha%% *}
  tcf_to_id=
  [ "$tcf_to_pid" = "$tcf_to_linha" ] || tcf_to_id=${tcf_to_linha#* }
  case "$tcf_to_pid" in ''|*[!0-9]*) return 0 ;; esac
  kill -0 "$tcf_to_pid" 2>/dev/null || return 0
  tcf_to_atual=$(tcf_identidade "$tcf_to_pid") || tcf_to_atual=
  [ "$tcf_to_atual" != "$tcf_to_id" ]
}

# Como o recover do Linux: o que uma instalação morta deixou pela metade é completado (o que já foi
# trocado fica; onde o destino sumiu, a cópia anterior volta). Estado/vínculo nunca entram no diário.
tcf_recuperar_instalacao() {
  tcf_ri_reap="$base/instalacao.reap.d"
  if [ -d "$tcf_ri_reap" ] && tcf_velha "$tcf_ri_reap"; then /bin/rmdir "$tcf_ri_reap" 2>/dev/null || :; fi
  /bin/mkdir "$tcf_ri_reap" 2>/dev/null || return 1
  if ! tcf_trava_orfa "$base/instalacao.lock.d"; then /bin/rmdir "$tcf_ri_reap"; return 1; fi
  for tcf_ri_work in "$base"/.instalacao.*; do
    [ -d "$tcf_ri_work" ] && [ ! -L "$tcf_ri_work" ] || continue
    tcf_ri_i=1
    while [ -d "$tcf_ri_work/troca.$tcf_ri_i" ]; do
      tcf_ri_e="$tcf_ri_work/troca.$tcf_ri_i"
      if [ -f "$tcf_ri_e/destino" ] && [ -e "$tcf_ri_e/anterior" ]; then
        tcf_ri_d=$(/bin/cat "$tcf_ri_e/destino")
        if [ -n "$tcf_ri_d" ] && [ ! -e "$tcf_ri_d" ] && tcf_sem_links "$tcf_ri_d" 2>/dev/null; then
          /bin/mv "$tcf_ri_e/anterior" "$tcf_ri_d" || :
        fi
      fi
      tcf_ri_i=$((tcf_ri_i + 1))
    done
    /bin/rm -rf "$tcf_ri_work"
  done
  [ -L "$base/vidro" ] || /bin/rm -rf "$base/vidro/preparo"
  tcf_trava_liberar "$base/instalacao.lock.d"
  /bin/rmdir "$tcf_ri_reap" 2>/dev/null || :
  printf '%s\n' 'TCF Raio: uma instalação anterior parou no meio; o que ficou pela metade foi arrumado.' >&2
  return 0
}

# Toma a trava; se o dono morreu, arruma o que ele deixou e toma de novo (2ª tentativa).
tcf_trava_instalacao() {
  tcf_trava_tomar "$base/instalacao.lock.d" && return 0
  if tcf_trava_orfa "$base/instalacao.lock.d"; then
    tcf_recuperar_instalacao || :
    tcf_trava_tomar "$base/instalacao.lock.d" && return 0
  fi
  return 1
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
      # Sem supervisor deste programa: dono morto, PID de outro processo (reaproveitado depois de um boot)
      # ou PID vazio que continua vazio (corte entre o mkdir e a gravação). A trava é colhida.
      colher=1
      case "$pid" in ''|*[!0-9]*) [ "$tentativa" -ge 20 ] || colher=0 ;; esac
      if [ "$colher" = 1 ]; then
        /bin/rm -f "$state/instance.lock.d/pid" "$state/instance.lock.d/pid.novo"
        /bin/rmdir "$state/instance.lock.d" || return 1
        break
      fi
    fi
    tentativa=$((tentativa + 1))
    [ "$tentativa" -lt 50 ] || { tcf_erro 'Não foi possível provar a liberação da trava; nada será trocado ou removido.'; return 1; }
    "$sleep_cmd" 0.1
  done
}

# Processos desta instalação (como o stop_ours do Linux): «$lib/node $lib/…» (agente, Configurações, executor de
# processos duráveis, daemon do navegador) e o Electron da pasta vidro (com os auxiliares). Nunca um nome solto.
# Fora de $( ): o bash 3.2 do Mac lê o «)» de um case dentro de $( ) como fim da substituição.
tcf_processos_desta_instalacao() {
  tcf_j_vidro="$base/vidro/electron/Electron.app/"
  tcf_j_node="$lib/node $lib/"
  "$ps_cmd" -axo pid=,args= 2>/dev/null | while IFS= read -r tcf_j_linha; do
    tcf_j_linha=${tcf_j_linha#"${tcf_j_linha%%[! ]*}"}
    tcf_j_pid=${tcf_j_linha%% *}
    tcf_j_cmd=${tcf_j_linha#* }
    case "$tcf_j_pid" in ''|*[!0-9]*) continue ;; esac
    [ "$tcf_j_pid" != "$$" ] || continue
    case "$tcf_j_cmd" in
      "$tcf_j_vidro"*|"$tcf_j_node"*) printf '%s ' "$tcf_j_pid" ;;
    esac
  done
  return 0
}

# TERM, espera curta e KILL só para quem ficou (aos 3 s). 1 = sobrou alguém (lista em tcf_j_restam).
tcf_parar_processos() {
  tcf_j_restam=
  tcf_j_pids=$(tcf_processos_desta_instalacao)
  [ -n "$tcf_j_pids" ] || return 0
  for tcf_j_pid in $tcf_j_pids; do kill -TERM "$tcf_j_pid" 2>/dev/null || :; done
  # Espera saírem (até 5 s): o Electron grava o perfil ao fechar e recriava vidro/perfil depois do rm.
  tcf_j_espera=0
  while :; do
    tcf_j_restam=
    for tcf_j_pid in $tcf_j_pids; do kill -0 "$tcf_j_pid" 2>/dev/null && tcf_j_restam="$tcf_j_restam $tcf_j_pid"; done
    [ -n "$tcf_j_restam" ] || return 0
    [ "$tcf_j_espera" -lt 50 ] || return 1
    [ "$tcf_j_espera" != 30 ] || kill -KILL $tcf_j_restam 2>/dev/null || :
    tcf_j_espera=$((tcf_j_espera + 1))
    "$sleep_cmd" 0.1
  done
}

tcf_contem() {
  case "$1" in *"$2"*) return 0 ;; esac
  return 1
}

# Programa já apagado (remoção anterior cortada no fim): só o que é comprovadamente nosso sai.
tcf_remover_sobras() {
  /bin/mkdir -p "$base"
  tcf_trava_instalacao || { tcf_erro 'Instalação ou remoção já em andamento.'; return 1; }
  if [ -f "$plist" ]; then
    tcf_s_texto=$(/bin/cat "$plist" 2>/dev/null) || tcf_s_texto=
    tcf_contem "$tcf_s_texto" '<string>br.com.tcfraio.agente</string>' || { tcf_trava_liberar "$base/instalacao.lock.d"; tcf_erro 'LaunchAgent alheio: remoção recusada'; return 1; }
    "$launchctl_cmd" bootout "$dominio" "$plist" >/dev/null 2>&1 || :
    /bin/rm -f "$plist"
  fi
  if [ -d "$app" ]; then
    tcf_s_texto=$(/bin/cat "$app/Contents/Info.plist" 2>/dev/null) || tcf_s_texto=
    tcf_contem "$tcf_s_texto" '<string>br.com.tcfraio.app</string>' || { tcf_trava_liberar "$base/instalacao.lock.d"; tcf_erro 'Aplicativo alheio: remoção recusada'; return 1; }
    /bin/rm -rf "$app"
  fi
  [ -L "$base/vidro" ] || /bin/rm -rf "$base/vidro"
  tcf_trava_liberar "$base/instalacao.lock.d"
  printf '%s\n' 'TCF Raio removido. O estado só é apagado com --apagar-dados.'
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
  if [ ! -e "$lib" ]; then
    # Remoção interrompida depois de apagar o programa (ele sai por último): termina o que sobrou, sem node.
    tcf_remover_sobras
    return
  fi
  [ -x "$lib/node" ] && [ -f "$lib/pacote-macos.json" ] || { tcf_erro 'Programa instalado ausente ou sem identificação; remoção recusada.'; return 1; }
  # Não aceita remover outra aplicação que tenha ocupado o nome do atalho/plist.
  "$lib/node" --input-type=module - "$lib" "$app" "$plist" <<'CONFERIR'
import{readFileSync,existsSync}from'node:fs';import{join}from'node:path';
const [lib,app,plist]=process.argv.slice(2),p=JSON.parse(readFileSync(join(lib,'pacote-macos.json')));
if(!['x64','arm64'].includes(p.arquitetura)||!/^0\.\d+\.\d+/.test(p.versao))throw Error('Identificação do pacote inválida');
if(existsSync(app)&&!/<key>CFBundleIdentifier<\/key>\s*<string>br\.com\.tcfraio\.app<\/string>/.test(readFileSync(join(app,'Contents/Info.plist'),'utf8')))throw Error('Aplicativo alheio: remoção recusada');
if(existsSync(plist)&&!/<key>Label<\/key>\s*<string>br\.com\.tcfraio\.agente<\/string>/.test(readFileSync(plist,'utf8')))throw Error('LaunchAgent alheio: remoção recusada');
CONFERIR
  tcf_trava_instalacao || { tcf_erro 'Instalação ou remoção já em andamento.'; return 1; }
  trap 'tcf_trava_liberar "$base/instalacao.lock.d"' EXIT
  trap 'exit 1' HUP INT TERM
  if [ "$manter" = 0 ]; then
    # 3 = este computador não estava vinculado: a própria linha já diz isso, sem o aviso do painel.
    tcf_r_codigo=0
    "$lib/node" "$lib/desktop.mjs" --desvincular </dev/null || tcf_r_codigo=$?
    case "$tcf_r_codigo" in 0|3) ;; *) printf '%s\n' 'Sem confirmação de desvínculo; use Revogar aparelho no painel.' >&2 ;; esac
  fi
  tcf_parar
  # Como o Linux: nada é apagado com processo desta instalação rodando (janela, executor de processo
  # durável, daemon do navegador) — ele ficaria rodando de arquivos sumidos.
  if ! tcf_parar_processos; then
    tcf_erro "O TCF Raio não fechou (processos:$tcf_j_restam). Nenhum arquivo foi removido. Reinicie o computador e rode o mesmo comando de novo."
    return 1
  fi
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
  # O programa sai por último: uma remoção cortada antes disso pode ser repetida com o mesmo comando.
  /bin/rm -f "$plist"
  /bin/rm -rf "$app" "$base/vidro" "$lib"
  # --apagar-dados leva só o que é do TCF: estado, perfis próprios do navegador e da
  # janela (dentro de Application Support/TCF Raio), registros e capturas.
  if [ "$apagar" = 1 ]; then
    tcf_sem_links "$base"; tcf_sem_links "$logs"; tcf_sem_links "$HOME/Library/Caches/TCF Raio"
    /bin/rm -rf "$state" "$base/chromium-perfil" "$base/janela-perfil" "$logs" "$HOME/Library/Caches/TCF Raio"
  fi
  printf '%s\n' 'TCF Raio removido. O estado só é apagado com --apagar-dados.'
}

if [ "${TCF_MAC_BIBLIOTECA:-}" != 1 ]; then tcf_remover "$@"; fi
