#!/bin/bash
# TCF Raio (vidro) – TESTE no Mac. Espelho do abrir-teste.ps1 do Windows.
# Abre o painel do TCF Raio INSTALADO neste Mac dentro da janela de vidro (Electron), com o tema novo
# (TCF_RAIO_PREVIA_VIDRO=1). Não instala nem desinstala o TCF Raio e nunca toca no programa em segundo plano:
# só fecha a página de Configurações de um teste anterior e abre a de teste no lugar.
# Esta pasta precisa ter painel.cjs e preload.cjs. O Electron (mesma versão do teste do Windows) é baixado do
# endereço oficial na primeira vez, conferido por sha256 e guardado em ./electron — o curl não marca o arquivo
# como «baixado da internet», então nada de Gatekeeper, SIP, TCC ou quarentena é alterado.
# Uso (sem sudo): /bin/bash abrir-teste-mac.sh [--prova]
# TCF_RAIO_ELECTRON_ORIGEM troca o endereço do Electron só para testes (https, ou http em 127.0.0.1).
# Compatível com o bash 3.2 do macOS.
set -euo pipefail

VERSAO=38.8.6
SHA_arm64=8a9238f83e440394f4165a3a48e67625d4d00b9d45b5264e9552c144960b7523
SHA_x64=2262b4b9b2e321c86853cfbfd0dda4a0d1788b1763e44dc7ed9b67eeb2826682

TCF_SAIDA=
TCF_PAGINA=
TCF_AQUI=

falha() { printf 'TCF Raio (vidro, teste): %s\n' "$1" >&2; exit 1; }

# Um caminho só de limpeza (fim normal, erro ou Control+C): encerra a página desta abertura, apaga os temporários
# (que podem ter o endereço de uso único) e os arquivos de pid.
limpar() {
  trap - EXIT INT TERM
  if [ -n "$TCF_PAGINA" ]; then kill "$TCF_PAGINA" 2>/dev/null || true; fi
  if [ -n "$TCF_SAIDA" ]; then rm -f -- "$TCF_SAIDA" "$TCF_SAIDA.err"; fi
  if [ -n "$TCF_AQUI" ]; then rm -f -- "$TCF_AQUI/pagina.pid" "$TCF_AQUI/janela.pid"; fi
}

main() {
  local aqui programa node electron prova=0 arg
  aqui=$(cd "$(dirname "$0")" && pwd)
  for arg in "$@"; do
    case "$arg" in
      --prova) prova=1 ;;
      *) falha "opção desconhecida: $arg (use só --prova)." ;;
    esac
  done
  [ "$(uname -s)" = Darwin ] || falha "este teste é só para Mac."
  [ "$(id -u)" != 0 ] || falha "rode com o seu usuário, sem sudo."
  programa="$HOME/Library/Application Support/TCF Raio/programa"
  node="$programa/node"
  [ -x "$node" ] && [ -f "$programa/desktop.mjs" ] || falha "o TCF Raio não está instalado neste Mac."
  [ -f "$aqui/painel.cjs" ] && [ -f "$aqui/preload.cjs" ] || falha "faltam painel.cjs e preload.cjs ao lado deste arquivo."

  local arch sha
  case "$(uname -m)" in
    arm64) arch=arm64; sha=$SHA_arm64 ;;
    x86_64) arch=x64; sha=$SHA_x64 ;;
    *) falha "arquitetura $(uname -m) não suportada." ;;
  esac
  if [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    falha "o Terminal está rodando pelo Rosetta. Desmarque «Abrir com o Rosetta» no Terminal e tente de novo."
  fi

  # (a) Electron oficial, versão e sha256 fixos; baixado uma vez.
  electron="$aqui/electron/Electron.app/Contents/MacOS/Electron"
  if [ ! -x "$electron" ]; then
    local origem="${TCF_RAIO_ELECTRON_ORIGEM:-https://github.com/electron/electron/releases/download}" proto="=https"
    if [ -n "${TCF_RAIO_ELECTRON_ORIGEM:-}" ]; then
      if [[ $origem =~ ^http://127\.0\.0\.1(:[0-9]{1,5})?$ ]]; then proto="=http"
      elif [[ ! $origem =~ ^https://[A-Za-z0-9./-]+$ ]]; then falha "TCF_RAIO_ELECTRON_ORIGEM inválida."; fi
    fi
    local zip="$aqui/electron-v$VERSAO-darwin-$arch.zip" atual
    echo "Baixando o Electron $VERSAO ($arch) — só na primeira vez ..."
    curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 2 -o "$zip" "$origem/v$VERSAO/electron-v$VERSAO-darwin-$arch.zip" ||
      falha "não consegui baixar o Electron. Confira a internet e tente de novo."
    atual=$(shasum -a 256 "$zip" | awk '{ print $1 }')
    if [ "$atual" != "$sha" ]; then rm -f -- "$zip"; falha "o sha256 do Electron não confere. Nada foi aberto."; fi
    rm -rf -- "$aqui/electron.novo"
    mkdir "$aqui/electron.novo"
    # ditto preserva os links simbólicos dos frameworks (o unzip comum também; o Finder não é usado).
    if command -v ditto >/dev/null; then ditto -x -k "$zip" "$aqui/electron.novo"; else unzip -q "$zip" -d "$aqui/electron.novo"; fi
    rm -f -- "$zip"
    rm -rf -- "$aqui/electron"
    mv "$aqui/electron.novo" "$aqui/electron"
    [ -x "$electron" ] || falha "o Electron baixado veio incompleto."
  fi

  # (b) Fecha só o teste anterior: a janela Electron desta pasta e a página que ESTE script subiu.
  local antigo
  for antigo in "$aqui/janela.pid" "$aqui/pagina.pid"; do
    if [ -f "$antigo" ]; then
      local pid comando
      pid=$(head -c 16 "$antigo" | tr -cd '0-9')
      # -ww: sem isso o ps do macOS corta a linha de comando e o caminho comprido não casa.
      comando=$([ -n "$pid" ] && ps -ww -o command= -p "$pid" 2>/dev/null || true)
      case "$comando" in
        "$electron "*|"$node $programa/desktop.mjs --permissoes --sem-navegador"*) kill "$pid" 2>/dev/null || true ;;
      esac
      rm -f -- "$antigo"
    fi
  done

  # (c) Sobe a página local do programa instalado, já com o tema de vidro; ela imprime o endereço de uso único.
  local saida url="" pagina i
  saida=$(umask 077 && mktemp "${TMPDIR:-/tmp}/tcf-vidro.XXXXXX")
  TCF_SAIDA=$saida
  TCF_AQUI=$aqui
  trap limpar EXIT
  trap 'limpar; exit 130' INT TERM
  TCF_RAIO_PREVIA_VIDRO=1 "$node" "$programa/desktop.mjs" --permissoes --sem-navegador >"$saida" 2>"$saida.err" &
  pagina=$!
  TCF_PAGINA=$pagina
  echo "$pagina" >"$aqui/pagina.pid"
  i=0
  while [ "$i" -lt 300 ] && [ -z "$url" ]; do
    sleep 0.1
    url=$(grep -Eo 'http://127\.0\.0\.1:[0-9]+/entrar\?t=[a-f0-9]{16,}$' "$saida" 2>/dev/null | head -n 1 || true)
    kill -0 "$pagina" 2>/dev/null || break
    i=$((i + 1))
  done
  if [ -z "$url" ]; then
    local erro
    erro=$(tail -n 3 "$saida.err" 2>/dev/null | tr '\n' ' ' || true)
    falha "não deu para abrir o painel do TCF Raio. $erro"
  fi
  # No Mac (como no Linux) a entrada da página é /entrar; a rota /abrir é só do Windows.
  # O código de uso único não fica guardado em arquivo.
  : >"$saida"
  : >"$saida.err"

  # (d) A janela de vidro. --prova: diário e fotos em ./prova (só ensaio).
  export TCF_JANELA_VIDRO_ICONE="$programa/logo.png"
  export TCF_JANELA_VIDRO_PAGINA_PID="$pagina"
  if [ "$prova" = 1 ]; then export TCF_JANELA_VIDRO_PROVA="$aqui/prova"; fi
  "$electron" "--user-data-dir=$aqui/perfil" "$aqui/painel.cjs" "$url" >/dev/null 2>&1 &
  echo "$!" >"$aqui/janela.pid"
  echo "Janela de vidro aberta (teste). Para fechar: feche a janela ou aperte Control+C aqui."
  wait "$pagina" || true
}

main "$@"
