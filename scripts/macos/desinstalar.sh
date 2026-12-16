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
  lockf_cmd=/usr/bin/lockf
  if [ "${TCF_MAC_TESTE:-}" = 1 ]; then
    [ "$kernel" != Darwin ] || { tcf_erro 'TCF_MAC_TESTE é recusado no Darwin.'; return 1; }
    uname_cmd=${TCF_MAC_TESTE_UNAME:-$uname_cmd}
    sw_cmd=${TCF_MAC_TESTE_SW_VERS:-$sw_cmd}
    sysctl_cmd=${TCF_MAC_TESTE_SYSCTL:-$sysctl_cmd}
    launchctl_cmd=${TCF_MAC_TESTE_LAUNCHCTL:-$launchctl_cmd}
    ps_cmd=${TCF_MAC_TESTE_PS:-$ps_cmd}
    sleep_cmd=${TCF_MAC_TESTE_SLEEP:-$sleep_cmd}
    lockf_cmd=${TCF_MAC_TESTE_LOCKF:-$lockf_cmd}
  fi
  for ferramenta in "$uname_cmd" "$sw_cmd" "$sysctl_cmd" "$launchctl_cmd" "$ps_cmd" "$sleep_cmd" "$lockf_cmd"; do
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
  # Travas do KERNEL (lockf(1) do macOS, flock por baixo — o mesmo mecanismo do flock(1) que o lançador do Linux
  # usa): o sistema solta sozinho quando o processo morre (kill -9, queda de energia). Sem dono, sem identidade,
  # sem colheita por tempo. -k: o arquivo nunca é apagado (apagar trava em uso criaria duas).
  trava_instalacao="$base/instalacao.lock"
  trava_instancia="$state/instance.lock"
}

# Mesma saída de ps em qualquer idioma ou fuso (o instalador roda no Terminal da pessoa, o lançador pelo launchd).
# No Mac a pasta pessoal é ASCII (nome curto da conta). Só no ensaio Linux, cujo HOME tem acentos de propósito, o
# idioma é C.UTF-8: o ps do Linux troca bytes não ASCII por «?» no C puro.
tcf_ps() {
  if [ "${TCF_MAC_TESTE:-}" = 1 ]; then LC_ALL=C.UTF-8 TZ=UTC0 "$ps_cmd" "$@"; else LC_ALL=C TZ=UTC0 "$ps_cmd" "$@"; fi
}

# Processos SÓ desta conta («pid args»): a coluna uid é conferida com o uid de quem roda. Processo de outra conta,
# mesmo com argv parecido, nunca é parado nem segura a remoção. ps ilegível = 1 («não sei»).
tcf_listar_processos() {
  # -ww: linha inteira mesmo num Terminal estreito (sem isso o ps corta na largura da janela e nada casa).
  tcf_lp_saida=$(tcf_ps -ww -axo pid=,uid=,args= 2>/dev/null) || return 1
  [ -n "$tcf_lp_saida" ] || return 1
  while IFS= read -r tcf_lp_linha; do
    tcf_lp_linha=${tcf_lp_linha#"${tcf_lp_linha%%[! ]*}"}
    tcf_lp_pid=${tcf_lp_linha%% *}
    tcf_lp_resto=${tcf_lp_linha#* }
    tcf_lp_resto=${tcf_lp_resto#"${tcf_lp_resto%%[! ]*}"}
    tcf_lp_uid=${tcf_lp_resto%% *}
    tcf_lp_args=${tcf_lp_resto#* }
    [ "$tcf_lp_uid" = "$uid" ] || continue
    printf '%s %s\n' "$tcf_lp_pid" "$tcf_lp_args"
  done <<FIM
$tcf_lp_saida
FIM
}

# 0 = a trava está livre agora (tomada e solta na hora); 75 = alguém vivo a segura.
tcf_trava_livre() {
  [ -e "$1" ] || return 0
  "$lockf_cmd" -k -s -t 0 "$1" /bin/sh -c : >/dev/null 2>&1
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
  for destino in "$lib" "$state" "$app" "$plist" "$logs" "$trava_instalacao" "$trava_instancia"; do tcf_sem_links "$destino" || return 1; done
  tcf_navegadores | while IFS= read -r navegador; do
    tcf_sem_links "$HOME/Library/Application Support/$navegador/NativeMessagingHosts/$native_name" || exit 1
  done
}

# Roda este roteiro de novo segurando a trava de instalação (instalar.sh, desinstalar.sh e o lançador usam a mesma).
# 75 do lockf = outra instalação ou remoção viva: recusa com mensagem clara, sem tocar em nada.
# O lockf do sistema existe e responde? (TCF_RAIO_SEM_LOCKF=1 simula a falta, para o teste no Mac de verdade.)
tcf_lockf_ok() {
  [ "${TCF_RAIO_SEM_LOCKF:-}" != 1 ] && [ -x "$lockf_cmd" ]
}

tcf_sem_lockf() {
  tcf_erro "este Mac não tem o utilitário de travas do sistema ($lockf_cmd) ou ele não respondeu${1:+ (código $1)}. Nada foi alterado. Mande esta mensagem e a versão do macOS (menu Apple › Sobre Este Mac) ao suporte do TCF Raio." || :
}

tcf_sob_trava() {
  tcf_ambiente
  /bin/mkdir -p "$base"
  tcf_sem_links "$trava_instalacao"
  tcf_lockf_ok || { tcf_sem_lockf; exit 1; }
  tcf_st_codigo=0
  TCF_MAC_SOB_TRAVA=1 "$lockf_cmd" -k -s -t 2 "$trava_instalacao" /bin/sh "$@" || tcf_st_codigo=$?
  case "$tcf_st_codigo" in
    75) tcf_erro 'Outra instalação ou remoção do TCF Raio está em andamento. Espere ela terminar e rode o comando de novo.' || : ;;
    # Códigos do próprio lockf (sysexits): uso, sistema, criar o arquivo — o roteiro nem chegou a rodar.
    64|71|73|126|127) tcf_sem_lockf "$tcf_st_codigo" ;;
  esac
  exit "$tcf_st_codigo"
}

# Com a trava de instalação NA MÃO, um diário .instalacao.* só pode ser de uma instalação que morreu sem passar
# pela volta (kill -9, queda de energia). Decidido pelo estado em disco, como o recover do Linux: o que já foi
# trocado fica; onde o destino sumiu, a cópia anterior volta. Estado/vínculo nunca entram no diário.
tcf_recuperar_instalacao() {
  tcf_ri_arrumou=0
  for tcf_ri_work in "$base"/.instalacao.*; do
    [ -d "$tcf_ri_work" ] && [ ! -L "$tcf_ri_work" ] || continue
    tcf_ri_falhou=0
    tcf_ri_i=1
    while [ -d "$tcf_ri_work/troca.$tcf_ri_i" ]; do
      tcf_ri_e="$tcf_ri_work/troca.$tcf_ri_i"
      if [ -f "$tcf_ri_e/destino" ] && [ -e "$tcf_ri_e/anterior" ]; then
        tcf_ri_d=$(/bin/cat "$tcf_ri_e/destino")
        if [ -n "$tcf_ri_d" ] && [ ! -e "$tcf_ri_d" ] && tcf_sem_links "$tcf_ri_d" 2>/dev/null; then
          /bin/mv "$tcf_ri_e/anterior" "$tcf_ri_d" || tcf_ri_falhou=1
        fi
      fi
      tcf_ri_i=$((tcf_ri_i + 1))
    done
    if [ "$tcf_ri_falhou" = 1 ]; then
      # A devolução falhou: a cópia anterior fica onde está, para não perder nada.
      tcf_erro "não consegui devolver a versão anterior; ela continua guardada em $tcf_ri_work. Não apague essa pasta." || :
    else
      /bin/rm -rf "$tcf_ri_work"
    fi
    tcf_ri_arrumou=1
  done
  # Remoção cortada no meio do rm: o que já tinha sido renomeado para lixo (nunca o nome «TCF Raio.app») sai agora.
  for tcf_ri_lixo in "$HOME/Applications/.TCF Raio.app.lixo."* "$base/.lixo."*; do
    [ -e "$tcf_ri_lixo" ] && [ ! -L "$tcf_ri_lixo" ] || continue
    /bin/rm -rf "$tcf_ri_lixo"; tcf_ri_arrumou=1
  done
  # Download do vidro cortado: o preparo é sempre refeito.
  if [ ! -L "$base/vidro" ] && [ -e "$base/vidro/preparo" ]; then /bin/rm -rf "$base/vidro/preparo"; tcf_ri_arrumou=1; fi
  # Travas da versão anterior (pastas mkdir): sem uso; saem.
  for tcf_ri_velha in "$base/instalacao.lock.d" "$base/instalacao.reap.d" "$state/instance.lock.d" "$state/instance.reap.d"; do
    [ ! -L "$tcf_ri_velha" ] && [ -d "$tcf_ri_velha" ] && /bin/rm -rf "$tcf_ri_velha"
  done
  [ "$tcf_ri_arrumou" = 0 ] || printf '%s\n' 'TCF Raio: uma instalação anterior parou no meio; o que ficou pela metade foi arrumado.' >&2
  return 0
}

# Supervisores desta instalação pelo ps (LC_ALL=C): também os que ficaram sem o lockf (o lockf(1) do macOS solta a
# trava se ele próprio morrer, mesmo com o filho vivo — igual ao flock -o do Linux).
tcf_supervisores() {
  tcf_sv_saida=$(tcf_listar_processos) || return 0
  while IFS= read -r tcf_sv_linha; do
    tcf_sv_linha=${tcf_sv_linha#"${tcf_sv_linha%%[! ]*}"}
    tcf_sv_pid=${tcf_sv_linha%% *}
    case "$tcf_sv_pid" in ''|*[!0-9]*) continue ;; esac
    [ "$tcf_sv_pid" != "$$" ] || continue
    case "${tcf_sv_linha#* }" in
      # Só o próprio supervisor («/bin/sh <lançador> --supervisionado»), nunca o lockf que o chamou.
      "/bin/sh $lib/tcf-raio-agent --supervisionado"|"/bin/sh $lib/tcf-raio-agent --supervisionado "*|\
      "/bin/sh $app/Contents/MacOS/tcf-raio-agent --supervisionado"|"/bin/sh $app/Contents/MacOS/tcf-raio-agent --supervisionado "*) printf '%s ' "$tcf_sv_pid" ;;
    esac
  done <<FIM
$tcf_sv_saida
FIM
  return 0
}

tcf_parar() {
  # O do launchd: bootout. O aberto pelo ícone (fora do launchd): SIGTERM no supervisor, conferido pela linha de comando.
  "$launchctl_cmd" bootout "$dominio" "$plist" >/dev/null 2>&1 || :
  tentativa=0
  while ! tcf_trava_livre "$trava_instancia" || [ -n "$(tcf_supervisores)" ]; do
    if [ $((tentativa % 20)) = 0 ]; then
      for pid in $(tcf_supervisores); do kill -TERM "$pid" 2>/dev/null || :; done
    fi
    tentativa=$((tentativa + 1))
    [ "$tentativa" -lt 60 ] || { tcf_erro "O TCF Raio continua ligado (trava de instância ocupada; supervisor desta conta: $(tcf_supervisores)). Nada será trocado ou removido. Reinicie o computador e rode o mesmo comando de novo."; return 1; }
    "$sleep_cmd" 0.1
  done
}

# Processos desta instalação (como o our_process do Linux): «$lib/node $lib/…» (agente, Configurações, executor de
# processos duráveis, daemon do navegador) e o Electron da pasta vidro (com os auxiliares). Nunca um nome solto.
# ps ilegível = «não sei»: devolve 1 e ninguém é morto. Fora de $( ) o case (bash 3.2).
tcf_processos_desta_instalacao() {
  tcf_j_so_principais=${1:-}
  tcf_j_saida=$(tcf_listar_processos) || return 1
  tcf_j_vidro="$base/vidro/electron/Electron.app/"
  tcf_j_node="$lib/node $lib/"
  while IFS= read -r tcf_j_linha; do
    tcf_j_linha=${tcf_j_linha#"${tcf_j_linha%%[! ]*}"}
    tcf_j_pid=${tcf_j_linha%% *}
    tcf_j_cmd=${tcf_j_linha#* }
    case "$tcf_j_pid" in ''|*[!0-9]*) continue ;; esac
    [ "$tcf_j_pid" != "$$" ] || continue
    case "$tcf_j_cmd" in
      "$tcf_j_vidro"*|"$tcf_j_node"*) ;;
      *) continue ;;
    esac
    # Os auxiliares do Electron (GPU, renderer…) não levam TERM: morrem com o processo principal. TERM direto neles
    # derrubava o Electron com «Electron quit unexpectedly» na tela (visto no Mac do GitHub, fase 5).
    if [ -n "$tcf_j_so_principais" ]; then
      case "$tcf_j_cmd" in "$tcf_j_vidro"Contents/Frameworks/*) continue ;; esac
    fi
    printf '%s ' "$tcf_j_pid"
  done <<EOF
$tcf_j_saida
EOF
  return 0
}

# TERM, espera curta e KILL só para quem ficou (aos 3 s). A cada volta a lista é REFEITA e só conta quem ainda
# aparece nela com o caminho desta instalação (PID reaproveitado por outro programa não leva KILL), como o Linux.
# 1 = sobrou alguém (lista em tcf_j_restam) ou o ps não pôde ser lido.
tcf_parar_processos() {
  tcf_j_restam=
  tcf_j_pids=$(tcf_processos_desta_instalacao) || { tcf_j_restam=' (lista de processos ilegível)'; return 1; }
  [ -n "$tcf_j_pids" ] || return 0
  tcf_j_principais=$(tcf_processos_desta_instalacao principais) || { tcf_j_restam=' (lista de processos ilegível)'; return 1; }
  for tcf_j_pid in $tcf_j_principais; do kill -TERM "$tcf_j_pid" 2>/dev/null || :; done
  # Espera saírem (até 5 s): o Electron grava o perfil ao fechar e recriava vidro/perfil depois do rm.
  tcf_j_espera=0
  while :; do
    tcf_j_agora=$(tcf_processos_desta_instalacao) || { tcf_j_restam=' (lista de processos ilegível)'; return 1; }
    tcf_j_restam=
    for tcf_j_pid in $tcf_j_pids; do
      case " $tcf_j_agora " in *" $tcf_j_pid "*) kill -0 "$tcf_j_pid" 2>/dev/null && tcf_j_restam="$tcf_j_restam $tcf_j_pid" ;; esac
    done
    [ -n "$tcf_j_restam" ] || return 0
    [ "$tcf_j_espera" -lt 50 ] || return 1
    [ "$tcf_j_espera" != 30 ] || kill -KILL $tcf_j_restam 2>/dev/null || :
    tcf_j_espera=$((tcf_j_espera + 1))
    "$sleep_cmd" 0.1
  done
}

# Tarefas iniciadas pelo TCF Raio (processos duráveis) que ainda rodam: «pgid» por linha. O comando do usuário não
# é morto na remoção (igual ao Linux); a remoção avisa quantas continuam e como encerrar.
tcf_tarefas_vivas() {
  [ -x "$lib/node" ] && [ -d "$state/processos" ] || return 0
  "$lib/node" -e '
    const fs = require("fs"), path = require("path"), raiz = process.argv[1];
    for (const id of fs.readdirSync(raiz)) {
      try {
        const e = JSON.parse(fs.readFileSync(path.join(raiz, id, "estado.json"), "utf8"));
        if (e.estado !== "rodando" || !Number.isSafeInteger(e.pgid) || e.pgid <= 1) continue;
        process.kill(-e.pgid, 0);
        console.log(e.pgid);
      } catch {}
    }' "$state/processos" 2>/dev/null || :
}

tcf_avisar_tarefas() {
  [ -n "$1" ] || return 0
  tcf_at_n=$(printf '%s\n' "$1" | /usr/bin/wc -l | /usr/bin/tr -d ' ')
  tcf_at_cmd=
  for tcf_at_g in $1; do tcf_at_cmd="$tcf_at_cmd -$tcf_at_g"; done
  printf '%s\n' "Aviso: $tcf_at_n tarefa(s) iniciada(s) pelo TCF Raio continua(m) rodando neste Mac (o TCF Raio não encerra o que você pediu para rodar)." \
    "Para encerrar agora, cole no Terminal: kill -TERM --$tcf_at_cmd" >&2
}

# Apaga uma pasta NOSSA sem nunca deixá-la pela metade no nome dela: primeiro renomeia (atômico, mesma pasta-mãe)
# para um nome de lixo, depois apaga. Uma remoção cortada deixa só o lixo, que a próxima instalação/remoção tira.
tcf_apagar() {
  [ -e "$1" ] || [ -L "$1" ] || return 0
  tcf_ap_lixo="${1%/*}/.$(/usr/bin/basename "$1").lixo.$$"
  case "$1" in "$base"/*) tcf_ap_lixo="$base/.lixo.$(/usr/bin/basename "$1").$$" ;; esac
  /bin/mv "$1" "$tcf_ap_lixo" && /bin/rm -rf "$tcf_ap_lixo"
}

tcf_contem() {
  case "$1" in *"$2"*) return 0 ;; esac
  return 1
}

# Programa já apagado (remoção anterior cortada no fim): só o que é comprovadamente nosso sai — inclusive os
# dados, quando a pessoa pediu --apagar-dados.
tcf_remover_sobras() {
  if [ -f "$plist" ]; then
    tcf_s_texto=$(/bin/cat "$plist" 2>/dev/null) || tcf_s_texto=
    tcf_contem "$tcf_s_texto" '<string>br.com.tcfraio.agente</string>' || { tcf_erro 'LaunchAgent alheio: remoção recusada'; return 1; }
    "$launchctl_cmd" bootout "$dominio" "$plist" >/dev/null 2>&1 || :
    /bin/rm -f "$plist"
  fi
  if [ -d "$app" ]; then
    tcf_s_texto=$(/bin/cat "$app/Contents/Info.plist" 2>/dev/null) || tcf_s_texto=
    tcf_contem "$tcf_s_texto" '<string>br.com.tcfraio.app</string>' || { tcf_erro 'Aplicativo alheio: remoção recusada'; return 1; }
    tcf_apagar "$app"
  fi
  [ -L "$base/vidro" ] || tcf_apagar "$base/vidro"
  /bin/rm -f "$base/recuperar.sh"
  tcf_apagar_dados_se_pedido
  tcf_final_removido
}

# --apagar-dados leva só o que é do TCF: estado, perfis próprios do navegador e da janela (dentro de Application
# Support/TCF Raio), registros e capturas.
tcf_religar() {
  [ -f "$plist" ] || return 0
  "$launchctl_cmd" bootstrap "$dominio" "$plist" >/dev/null 2>&1 || :
  printf '%s\n' 'O TCF Raio foi ligado de novo (nada foi removido).' >&2
}

tcf_apagar_dados_se_pedido() {
  [ "$apagar" = 1 ] || return 0
  tcf_sem_links "$base"; tcf_sem_links "$logs"; tcf_sem_links "$HOME/Library/Caches/TCF Raio"
  /bin/rm -rf "$state" "$base/chromium-perfil" "$base/janela-perfil" "$logs" "$HOME/Library/Caches/TCF Raio"
}

# Nunca diz «removido» com o vínculo ainda no disco quando a pessoa pediu para apagar.
tcf_final_removido() {
  if [ "$apagar" = 1 ]; then
    [ ! -e "$state/vinculo.json" ] || { tcf_erro "Os dados não puderam ser apagados: $state continua no disco."; return 1; }
    printf '%s\n' 'TCF Raio removido, com os dados.'
  else
    printf '%s\n' 'TCF Raio removido. O estado só é apagado com --apagar-dados.'
  fi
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
  # Com a trava na mão (tcf_sob_trava): o que uma instalação morta deixou pela metade é arrumado antes de decidir.
  tcf_recuperar_instalacao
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
  trap 'exit 1' HUP INT TERM
  if [ "$manter" = 0 ]; then
    # 3 = este computador não estava vinculado: a própria linha já diz isso, sem o aviso do painel.
    tcf_r_codigo=0
    "$lib/node" "$lib/desktop.mjs" --desvincular </dev/null || tcf_r_codigo=$?
    case "$tcf_r_codigo" in 0|3) ;; *) printf '%s\n' 'Sem confirmação de desvínculo; use Revogar aparelho no painel.' >&2 ;; esac
  fi
  tcf_tarefas=$(tcf_tarefas_vivas)
  # Recusa depois de desligar: religa o que foi desligado (o agente não fica parado até o próximo login).
  if ! tcf_parar; then tcf_religar; return 1; fi
  # Como o Linux: nada é apagado com processo desta instalação rodando (janela, executor de processo
  # durável, daemon do navegador) — ele ficaria rodando de arquivos sumidos.
  if ! tcf_parar_processos; then
    tcf_erro "O TCF Raio não fechou (processos:$tcf_j_restam). Nenhum arquivo foi removido. Reinicie o computador e rode o mesmo comando de novo." || :
    tcf_religar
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
  tcf_apagar "$app"
  [ -L "$base/vidro" ] || tcf_apagar "$base/vidro"
  tcf_apagar "$lib"
  /bin/rm -f "$base/recuperar.sh"
  tcf_apagar_dados_se_pedido
  tcf_final_removido
  tcf_avisar_tarefas "$tcf_tarefas"
}

# Entrada: sem a trava de instalação, roda de novo sob ela (lockf). TCF_MAC_ARRUMAR=1 (lançador): só arruma uma
# instalação morta pela metade e sai.
if [ "${TCF_MAC_BIBLIOTECA:-}" != 1 ]; then
  if [ "${TCF_MAC_SOB_TRAVA:-}" != 1 ]; then tcf_sob_trava "$0" "$@"; fi
  if [ "${TCF_MAC_ARRUMAR:-}" = 1 ]; then tcf_ambiente; tcf_recuperar_instalacao; exit 0; fi
  apagar=0
  tcf_remover "$@"
fi
