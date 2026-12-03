#!/bin/bash
# Instala o agente TCF Raio só para o usuário atual, sem sudo, a partir do .deb.
# Uso: scripts/install-user.sh [--nao-iniciar] [tcf-raio-agent_X_amd64.deb]
#      scripts/install-user.sh --desinstalar [--manter-vinculo]
# Reinstalar atualiza o programa e preserva o vínculo (~/.local/state/tcf-cloud-desktop).
# --desinstalar remove programa, atalhos, início automático e estado, sem perguntar;
# com --manter-vinculo, o estado (vínculo e registros) fica.
set -euo pipefail
start=1
remove=0
keep_state=0
deb=
for arg in "$@"; do
  case "$arg" in
    --nao-iniciar) start=0 ;;
    --desinstalar) remove=1 ;;
    --manter-vinculo) keep_state=1 ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    -*) echo "Opção desconhecida: $arg" >&2; exit 1 ;;
    *) deb=$arg ;;
  esac
done
if (( keep_state && !remove )); then
  echo '--manter-vinculo só vale junto com --desinstalar.' >&2
  exit 1
fi

lib="$HOME/.local/lib/tcf-raio"
bin="$HOME/.local/bin"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
state="${XDG_STATE_HOME:-$HOME/.local/state}/tcf-cloud-desktop"
launcher="$bin/tcf-raio-agent"

running() { # running <pid> <padrão da linha de comando>
  [[ $1 =~ ^[0-9]+$ ]] && { tr '\0' ' ' <"/proc/$1/cmdline"; } 2>/dev/null | grep -q -- "$2"
}

# Processes whose parent is $1 (the supervisor's sleep or agent).
children_of() {
  local p stat ppid
  for p in /proc/[0-9]*; do
    { stat=$(<"$p/stat"); } 2>/dev/null || continue
    read -r _ ppid _ <<<"${stat##*) }"
    if [[ $ppid == "$1" ]]; then echo "${p#/proc/}"; fi
  done
  return 0
}

lock_free() {
  [[ ! -e $state/instance.lock ]] || flock -n "$state/instance.lock" true 2>/dev/null
}

# Stops the running agent (system or user install) and its supervisor, so the
# supervisor never restarts a program that is being replaced or removed, and waits
# until the single-instance lock is free for the next launch.
stop_agent() {
  local agent super pids= i
  agent=$(cat "$state/agente.pid" 2>/dev/null || true)
  super=$(cat "$state/supervisor.pid" 2>/dev/null || true)
  if running "$agent" 'tcf-raio.*desktop\.mjs'; then
    kill -TERM "$agent" 2>/dev/null || true
    for _ in $(seq 50); do running "$agent" 'tcf-raio.*desktop\.mjs' || break; sleep 0.1; done
  fi
  for _ in $(seq 10); do running "$super" 'tcf-raio-agent.*--supervisionado' || break; sleep 0.1; done
  if running "$super" 'tcf-raio-agent.*--supervisionado'; then
    # A supervisor waiting to restart sleeps in a child; older launchers left the lock with it.
    pids=$(children_of "$super")
    kill -TERM "$super" $pids 2>/dev/null || true
  fi
  if running "$agent" 'tcf-raio.*desktop\.mjs'; then kill -KILL "$agent" 2>/dev/null || true; fi
  for i in $(seq 50); do
    if ! running "$super" 'tcf-raio-agent.*--supervisionado' && lock_free; then return 0; fi
    if (( i == 30 )); then kill -KILL "$super" $pids 2>/dev/null || true; fi
    sleep 0.1
  done
  echo 'Aviso: o agente anterior ainda segura a trava de instância única; se o TCF Raio não iniciar, abra-o pelo menu em alguns segundos.' >&2
}

# Drops the tcfraio:// handler left by older versions: the agent no longer takes
# the service from a link, and no page should be able to start it.
forget_scheme() {
  local list
  for list in "${XDG_CONFIG_HOME:-$HOME/.config}/mimeapps.list" "$apps/mimeapps.list"; do
    if [[ -f $list ]] && grep -q '^x-scheme-handler/tcfraio=' "$list"; then
      sed -i --follow-symlinks '/^x-scheme-handler\/tcfraio=/d' "$list"
    fi
  done
}

refresh_menu() {
  command -v update-desktop-database >/dev/null && update-desktop-database -q "$apps" 2>/dev/null || true
}

if (( remove )); then
  stop_agent
  rm -rf -- "$lib" "$lib.novo" "$lib.antigo"
  rm -f -- "$launcher" "$launcher.novo" "$apps/tcf-raio.desktop" "$apps/tcf-raio.desktop.novo" \
    "$apps/tcf-raio-permissoes.desktop" "$apps/tcf-raio-permissoes.desktop.novo" \
    "$autostart/tcf-raio.desktop" "$autostart/tcf-raio.desktop.novo"
  forget_scheme
  refresh_menu
  if (( keep_state )); then
    rm -f -- "$state/agente.pid" "$state/supervisor.pid" "$state/instance.lock" "$state/reabrir-vinculo"
    echo "TCF Raio removido. O vínculo e os registros continuam em $state."
  else
    rm -rf -- "$state"
    echo 'TCF Raio removido, com o vínculo e os registros deste usuário. Se o computador ainda aparece no painel, use Revogar aparelho.'
  fi
  if [[ -e /usr/bin/tcf-raio-agent ]]; then
    echo 'O pacote do sistema continua instalado; para removê-lo: sudo apt purge tcf-raio-agent'
  fi
  exit 0
fi

here=$(cd "$(dirname "$0")" && pwd)
if [[ -z $deb ]]; then
  deb=$(ls -1 "$here"/tcf-raio-agent_*_amd64.deb "$here"/../dist/tcf-raio-agent_*_amd64.deb 2>/dev/null | sort -V | tail -n 1 || true)
fi
[[ -n $deb && -f $deb ]] || { echo 'Informe o arquivo tcf-raio-agent_*_amd64.deb.' >&2; exit 1; }
[[ $(uname -m) == x86_64 ]] || { echo 'O pacote é para Linux amd64.' >&2; exit 1; }
for tool in dpkg-deb flock; do
  command -v "$tool" >/dev/null || { echo "Ferramenta necessária ausente: $tool" >&2; exit 1; }
done

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
dpkg-deb -x "$deb" "$work/pacote"
pkg="$work/pacote"
[[ -x $pkg/usr/lib/tcf-raio/node && -f $pkg/usr/lib/tcf-raio/desktop.mjs ]] ||
  { echo 'Pacote inválido: faltam usr/lib/tcf-raio/node ou desktop.mjs.' >&2; exit 1; }

# The service origin comes only from the package (one HTTPS origin, no trailing slash).
origin_file="$pkg/usr/share/tcf-raio/origin"
origin=
[[ -f $origin_file && $(wc -l <"$origin_file") -le 1 ]] && origin=$(<"$origin_file")
origin_re='^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'
if ! [[ $origin =~ $origin_re ]] || [[ $origin == *:443 ]]; then
  echo 'Pacote sem origem válida do serviço (usr/share/tcf-raio/origin). Use o pacote oficial, gerado com TCF_DESKTOP_AUTH_ORIGIN.' >&2
  exit 1
fi

# Launcher and menu entries come from the package (single model in build-agent-deb.sh).
model="$pkg/usr/bin/tcf-raio-agent"
if [[ ! -f $model || $(grep -cx 'lib=/usr/lib/tcf-raio' "$model") != 1 ||
  ! -f $pkg/usr/share/applications/tcf-raio.desktop || ! -f $pkg/etc/xdg/autostart/tcf-raio.desktop ]]; then
  echo 'Pacote inválido: faltam o lançador ou as entradas de menu do modelo atual.' >&2
  exit 1
fi

shell_quote() { printf "'%s'" "${1//\'/\'\\\'\'}"; }

# Quotes a path for the Exec key of a .desktop entry (Desktop Entry Specification).
desktop_exec() {
  local v=${1//%/%%}
  case $v in
    *[[:space:]\"\'\\\>\<~\|\&\;\$\*\?\#\(\)\`]*)
      v=${v//\\/\\\\\\\\}
      v=${v//\"/\\\\\"}
      v=${v//\`/\\\\\`}
      v=${v//\$/\\\\\$}
      printf '"%s"' "$v" ;;
    *) printf '%s' "$v" ;;
  esac
}

# user_entry <entrada do pacote> <destino>: aponta o Exec= para o lançador do usuário.
user_entry() {
  local line
  while IFS= read -r line || [[ -n $line ]]; do
    case $line in
      MimeType=*) continue ;;
      Exec=/usr/bin/tcf-raio-agent*) line="Exec=$(desktop_exec "$launcher")${line#Exec=/usr/bin/tcf-raio-agent}" ;;
      # O ícone do pacote mora na pasta do programa, que aqui é a do usuário.
      Icon=/usr/lib/tcf-raio/*) line="Icon=$lib/${line#Icon=/usr/lib/tcf-raio/}" ;;
    esac
    printf '%s\n' "$line"
  done <"$1" >"$2.novo"
  mv "$2.novo" "$2"
}

stop_agent

mkdir -p "$(dirname "$lib")" "$bin" "$apps" "$autostart"
mkdir -p "$state" && chmod 700 "$state"
rm -rf -- "$lib.novo"
cp -a "$pkg/usr/lib/tcf-raio" "$lib.novo"
printf '%s\n' "$origin" >"$lib.novo/origin"
chmod 644 "$lib.novo/origin"
rm -rf -- "$lib.antigo"
[[ -e $lib ]] && mv "$lib" "$lib.antigo"
mv "$lib.novo" "$lib"
rm -rf -- "$lib.antigo"

while IFS= read -r line || [[ -n $line ]]; do
  [[ $line == 'lib=/usr/lib/tcf-raio' ]] && line="lib=$(shell_quote "$lib")"
  printf '%s\n' "$line"
done <"$model" >"$launcher.novo"
chmod 755 "$launcher.novo"
mv "$launcher.novo" "$launcher"

user_entry "$pkg/usr/share/applications/tcf-raio.desktop" "$apps/tcf-raio.desktop"
# Pacotes a partir do 0.3 trazem a entrada «TCF Raio — Configurações».
if [[ -f $pkg/usr/share/applications/tcf-raio-permissoes.desktop ]]; then
  user_entry "$pkg/usr/share/applications/tcf-raio-permissoes.desktop" "$apps/tcf-raio-permissoes.desktop"
else
  rm -f -- "$apps/tcf-raio-permissoes.desktop"
fi
user_entry "$pkg/etc/xdg/autostart/tcf-raio.desktop" "$autostart/tcf-raio.desktop"
forget_scheme
refresh_menu
# The first run after installing asks for the pairing, even after a revocation.
rm -f -- "$state/pareamento.json" "$state/reabrir-vinculo"

echo "TCF Raio instalado em $lib (vínculo preservado em $state)."
if [[ $start -eq 1 ]]; then
  if command -v setsid >/dev/null; then
    setsid -f "$launcher" --segundo-plano </dev/null >/dev/null 2>&1
  else
    nohup "$launcher" --segundo-plano </dev/null >/dev/null 2>&1 &
  fi
  echo 'Agente iniciado em segundo plano. Se ainda não estiver vinculado, o navegador abre para confirmar.'
fi
