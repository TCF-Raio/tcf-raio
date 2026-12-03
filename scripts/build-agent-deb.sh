#!/bin/bash
# Gera o pacote .deb do agente TCF Raio: sem janelas, início automático na sessão.
# Uso: TCF_DESKTOP_AUTH_ORIGIN=https://servico.exemplo scripts/build-agent-deb.sh [pasta]
# A origem do serviço é obrigatória e vai em /usr/share/tcf-raio/origin: o agente
# nunca aceita o serviço vindo de um link. Para laboratório, passe uma origem de teste.
set -euo pipefail
umask 022
repo=$(cd "$(dirname "$0")/.." && pwd)
outdir=${1:-"$repo/dist"}
version=0.4.10
origin=${TCF_DESKTOP_AUTH_ORIGIN:-}
command -v node >/dev/null || { echo 'Use Linux amd64 com Node 22 e npm ci.' >&2; exit 1; }
if [[ -z $origin ]] || ! node -e '
  const v = process.argv[1];
  let u;
  try { u = new URL(v); } catch { process.exit(1); }
  if (u.protocol !== "https:" || u.origin !== v) process.exit(1);
' "$origin"; then
  echo 'Defina TCF_DESKTOP_AUTH_ORIGIN com a origem HTTPS do serviço, sem barra no final (ex.: https://tcf-cloud-web.vercel.app).' >&2
  exit 1
fi
if [[ $(uname -m) != x86_64 || $(node -p 'process.versions.node.split(".")[0]') != 22 ]]; then
  echo 'Use Linux amd64 com Node 22 e npm ci.' >&2
  exit 1
fi
node_bin=$(node -p 'process.execPath')
runtime_license="$(dirname "$(dirname "$node_bin")")/LICENSE"
[[ -f "$runtime_license" ]] || { echo 'É necessário o runtime Node com o arquivo LICENSE completo.' >&2; exit 1; }
stage=$(mktemp -d)
chmod 755 "$stage"
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$outdir" "$stage"/{DEBIAN,usr/bin,usr/lib/tcf-raio,usr/share/tcf-raio,usr/share/applications,usr/share/doc/tcf-raio-agent,etc/xdg/autostart}
cat >"$stage/DEBIAN/control" <<PKG
Package: tcf-raio-agent
Version: $version
Section: utils
Priority: optional
Architecture: amd64
Maintainer: TCF Raio <piloto@localhost>
Depends: libc6 (>= 2.28), libstdc++6, libgcc-s1, bash, xdg-utils, util-linux, ca-certificates
Description: Agente TCF Raio: acesso total do ChatGPT a este computador
 Depois de vinculado uma vez pelo navegador, roda em segundo plano, sem janelas,
 e dá ao ChatGPT acesso aos arquivos e ao terminal do usuário Linux, sem
 confirmação a cada ação. A revogação é feita no painel do TCF.
PKG
echo /etc/xdg/autostart/tcf-raio.desktop >"$stage/DEBIAN/conffiles"
# Atualização: o agente que já está rodando continua com o código antigo na memória (visto em
# 03/12/2026: 0.4.1 rodando depois de instalar a 0.4.10). O supervisor reinicia sozinho, em 10 s,
# quando o agente morre por sinal que não é pedido de parada; aqui só encerramos o agente antigo.
cat >"$stage/DEBIAN/postinst" <<'POST'
#!/bin/sh
set -e
if [ "$1" = configure ] && [ -n "${2:-}" ]; then
  pkill -KILL -f '^/usr/lib/tcf-raio/node /usr/lib/tcf-raio/desktop\.mjs( --segundo-plano)?$' 2>/dev/null || true
fi
exit 0
POST
chmod 0755 "$stage/DEBIAN/postinst"
cd "$repo"
node_modules/.bin/esbuild apps/agent/desktop.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/usr/lib/tcf-raio/desktop.mjs" --banner:js='import { createRequire } from "node:module";const require=createRequire(import.meta.url);' --external:bufferutil --external:utf-8-validate
node_modules/.bin/esbuild apps/agent/processo-executor.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/usr/lib/tcf-raio/processo-executor.mjs"
node_modules/.bin/esbuild apps/agent/codigo-worker.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/usr/lib/tcf-raio/codigo-worker.mjs" --banner:js='import { createRequire } from "node:module";const require=createRequire(import.meta.url);'
install -m 755 "$node_bin" "$stage/usr/lib/tcf-raio/node"
install -m 644 "$runtime_license" "$stage/usr/share/doc/tcf-raio-agent/LICENSE-node"
install -m 644 node_modules/ws/LICENSE "$stage/usr/share/doc/tcf-raio-agent/LICENSE-ws"
install -m 644 node_modules/jose/LICENSE.md "$stage/usr/share/doc/tcf-raio-agent/LICENSE-jose"
install -m 644 apps/web/public/logo.png "$stage/usr/lib/tcf-raio/logo.png"
install -m 644 apps/web/public/fontes/geist-latin.woff2 "$stage/usr/lib/tcf-raio/geist-latin.woff2"
install -m 644 apps/web/public/fontes/OFL-Geist.txt "$stage/usr/share/doc/tcf-raio-agent/OFL-Geist.txt"
# Ícone do plugin no ChatGPT (PNG 256x256, até 10 KB: limite do formulário «Adicionar servidor MCP»).
install -m 644 apps/web/public/icone-chatgpt.png "$stage/usr/lib/tcf-raio/icone-chatgpt.png"
# Componente de navegador (scripts/build-navegador.sh), quando compilado: vai ao lado do
# agente, que só o usa se o relay ligar a ferramenta e o usuário permitir na extensão.
browser="${TCF_NAVEGADOR_COMPILADO:-$repo/dist/navegador}/servidor"
if [[ -f "$browser/index.js" && -f "$browser/daemon.js" && -d "$browser/node_modules/playwright-core" ]]; then
  mkdir -p "$stage/usr/lib/tcf-raio/navegador"
  cp -r "$browser/index.js" "$browser/daemon.js" "$browser/node_modules" "$stage/usr/lib/tcf-raio/navegador/"
  chmod -R u=rwX,go=rX "$stage/usr/lib/tcf-raio/navegador"
  install -m 644 "$browser/LICENSE-browsermcp" "$stage/usr/share/doc/tcf-raio-agent/LICENSE-navegador-browsermcp"
  install -m 644 "$browser/LEIA-ME-navegador.md" "$stage/usr/share/doc/tcf-raio-agent/LEIA-ME-navegador.md"
  install -m 644 "$browser/node_modules/playwright-core/LICENSE" "$stage/usr/share/doc/tcf-raio-agent/LICENSE-playwright-core"
  install -m 644 "$browser/node_modules/playwright-core/ThirdPartyNotices.txt" "$stage/usr/share/doc/tcf-raio-agent/NOTICES-playwright-core.txt"
  echo 'Pacote com o componente de navegador.'
  # A extensão (a mesma da loja), para o navegador do TCF Raio abrir já com ela («Primeiros passos»).
  extension="${TCF_NAVEGADOR_COMPILADO:-$repo/dist/navegador}/extensao"
  if [[ -f "$extension/manifest.json" ]]; then
    cp -r "$extension" "$stage/usr/lib/tcf-raio/navegador-extensao"
    chmod -R u=rwX,go=rX "$stage/usr/lib/tcf-raio/navegador-extensao"
  fi
elif [[ ${TCF_SEM_NAVEGADOR:-} == 1 ]]; then
  # Só para laboratório e testes. O pacote sai com outra versão e outro nome de arquivo
  # (~semnavegador), para nunca passar pelo publicado.
  version="$version~semnavegador"
  sed -i "s/^Version: .*/Version: $version/" "$stage/DEBIAN/control"
  echo "Pacote de laboratório SEM o componente de navegador (versão $version): não publique."
else
  echo 'Falta o componente de navegador: rode scripts/build-navegador.sh antes. (Para um pacote de laboratório sem ele, TCF_SEM_NAVEGADOR=1.)' >&2
  exit 1
fi
printf '%s\n' "$origin" >"$stage/usr/share/tcf-raio/origin"
# Modelo único do lançador e das entradas de menu: scripts/install-user.sh copia
# estes arquivos do pacote e só troca a pasta do programa (linha lib=) e o Exec=.
# Lançador: uma instância por usuário (flock). Uma segunda abertura pelo menu
# entra no painel pelo navegador; o início automático duplicado apenas sai.
cat >"$stage/usr/bin/tcf-raio-agent" <<'LAUNCH'
#!/bin/sh
set -u
lib=/usr/lib/tcf-raio
PATH="${PATH:+$PATH:}/usr/bin:/bin"
# 16 threads de disco (padrão do Node: 4): chamadas presas numa pasta de rede
# não travam os recibos nem as outras ferramentas.
export UV_THREADPOOL_SIZE=16
self=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
state="${XDG_STATE_HOME:-$HOME/.local/state}/tcf-cloud-desktop"
mkdir -p "$state" && chmod 700 "$state" || exit 1
# Permissões: página local à parte, com ou sem o agente rodando.
if [ "${1:-}" = "--permissoes" ]; then
  exec "$lib/node" "$lib/desktop.mjs" "$@"
fi
if [ "${1:-}" = "--supervisionado" ]; then
  shift
  echo $$ >"$state/supervisor.pid"
  while :; do
    "$lib/node" "$lib/desktop.mjs" "$@"
    code=$?
    # Para na saída normal (0: revogado, encerrado, vínculo pendente) ou num pedido
    # de parada (SIGHUP 129, SIGINT 130, SIGTERM 143). Falha ou morte por outro
    # sinal (SIGKILL da falta de memória, SIGSEGV) reinicia depois de 10 s.
    case $code in 0|129|130|143) break ;; esac
    [ -x "$lib/node" ] || break
    sleep "${TCF_RAIO_REINICIO_S:-10}"
  done
  rm -f "$state/supervisor.pid"
  exit "$code"
fi
# -o: só o flock segura a trava; um sleep do supervisor que sobrar não a prende.
flock -o -n -E 75 "$state/instance.lock" "$self" --supervisionado "$@"
code=$?
if [ "$code" -eq 75 ]; then
  exec "$lib/node" "$lib/desktop.mjs" --ja-em-execucao "$@"
fi
exit "$code"
LAUNCH
chmod 755 "$stage/usr/bin/tcf-raio-agent"
# Sem MimeType: o esquema tcfraio:// não é registrado.
cat >"$stage/usr/share/applications/tcf-raio.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=TCF Raio
Comment=Acesso total do ChatGPT a este computador (abre o painel)
Exec=/usr/bin/tcf-raio-agent
Terminal=false
Icon=/usr/lib/tcf-raio/logo.png
Categories=Utility;
DESKTOP
cat >"$stage/usr/share/applications/tcf-raio-permissoes.desktop" <<'PERMISSIONS'
[Desktop Entry]
Type=Application
Name=TCF Raio — Configurações
Comment=Conecte o ChatGPT e escolha o que ele pode fazer neste computador
Exec=/usr/bin/tcf-raio-agent --permissoes
Terminal=false
Icon=/usr/lib/tcf-raio/logo.png
Categories=Utility;
PERMISSIONS
cat >"$stage/etc/xdg/autostart/tcf-raio.desktop" <<'AUTOSTART'
[Desktop Entry]
Type=Application
Name=TCF Raio
Comment=Mantém o agente TCF Raio conectado em segundo plano
Exec=/usr/bin/tcf-raio-agent --segundo-plano
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
AUTOSTART
desktop-file-validate "$stage/usr/share/applications/tcf-raio.desktop"
desktop-file-validate "$stage/usr/share/applications/tcf-raio-permissoes.desktop"
desktop-file-validate "$stage/etc/xdg/autostart/tcf-raio.desktop"
name=tcf-raio-agent_${version}_amd64.deb
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-0}
find "$stage" -exec touch -dh "@$SOURCE_DATE_EPOCH" {} +
dpkg-deb -Zgzip -z4 --root-owner-group --build "$stage" "$outdir/$name"
(cd "$outdir" && sha256sum "$name" > "$name.sha256")
