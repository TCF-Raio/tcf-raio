#!/bin/bash
# Instala o TCF Raio no Linux amd64 só para o seu usuário, sem sudo:
#   curl -fsSL https://tcfraio.com.br/instalar.sh | bash
# Baixa o pacote do mesmo site, confere o sha256 e roda o install-user.sh.
# Opção: --nao-iniciar (instala sem abrir o agente agora).
# TCF_RAIO_ORIGEM troca o site só para testes (https, ou http em 127.0.0.1/localhost).
# Tudo fica dentro de main, chamada na última linha: um download cortado não executa nada pela metade.
set -euo pipefail

TCF_RAIO_TMP=

falha() {
  printf 'TCF Raio: %s\n' "$1" >&2
  exit 1
}

limpar() {
  if [[ -n $TCF_RAIO_TMP ]]; then rm -rf -- "$TCF_RAIO_TMP"; fi
}

baixar() { # baixar <protocolo> <url> <destino>
  curl -fsSL --proto "$1" --retry 2 -o "$3" "$2" || falha "não consegui baixar $2. Confira a internet e tente de novo."
}

main() {
  local origem="${TCF_RAIO_ORIGEM:-https://tcfraio.com.br}"
  local proto="=https"
  local opcoes=()
  local arg
  for arg in "$@"; do
    case "$arg" in
      --nao-iniciar) opcoes=(--nao-iniciar) ;;
      *) falha "opção desconhecida: $arg (use só --nao-iniciar)." ;;
    esac
  done
  if [[ -n ${TCF_RAIO_ORIGEM:-} ]]; then
    if [[ $origem =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]]; then
      :
    elif [[ $origem =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?$ ]]; then
      proto="=http"
    else
      falha "TCF_RAIO_ORIGEM inválida; use https://host ou http://127.0.0.1:porta (só para testes)."
    fi
    printf 'TCF Raio: usando origem de teste %s\n' "$origem" >&2
  fi

  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] ||
    falha "por enquanto o TCF Raio funciona só em Linux amd64 (x86_64)."
  [[ $(id -u) != 0 ]] ||
    falha "rode com o seu usuário, sem sudo e fora do root: o TCF Raio se instala só no seu usuário."
  local ferramenta
  for ferramenta in curl sha256sum dpkg-deb flock; do
    command -v "$ferramenta" >/dev/null || falha "falta a ferramenta $ferramenta (Debian e Ubuntu já trazem)."
  done

  TCF_RAIO_TMP=$(mktemp -d)
  trap limpar EXIT
  local deb="$TCF_RAIO_TMP/tcf-raio-agent_latest_amd64.deb"
  echo "Baixando o TCF Raio de $origem ..."
  baixar "$proto" "$origem/download/tcf-raio-agent_latest_amd64.deb" "$deb"
  baixar "$proto" "$origem/download/tcf-raio-agent_latest_amd64.deb.sha256" "$deb.sha256"

  local esperado atual
  esperado=$(head -c 512 "$deb.sha256" | awk 'NR == 1 { print tolower($1) }')
  [[ $esperado =~ ^[0-9a-f]{64}$ ]] || falha "a conferência sha256 do site veio inválida. Nada foi instalado."
  atual=$(sha256sum "$deb" | awk '{ print $1 }')
  [[ $atual == "$esperado" ]] ||
    falha "o sha256 do pacote não confere com o do site. Nada foi instalado; tente de novo em alguns minutos."
  echo "Pacote conferido (sha256 $atual)."

  baixar "$proto" "$origem/download/install-user.sh" "$TCF_RAIO_TMP/install-user.sh"
  [[ $(head -c 2 "$TCF_RAIO_TMP/install-user.sh") == '#!' ]] || falha "o instalador baixado veio inválido. Nada foi instalado."
  bash "$TCF_RAIO_TMP/install-user.sh" ${opcoes[@]+"${opcoes[@]}"} "$deb" </dev/null

  printf '\nPronto: o TCF Raio está instalado no seu usuário.\n'
  printf '1. Confirme este computador no navegador. Se ele não abrir, abra "TCF Raio" no menu de aplicativos.\n'
  printf '2. Conecte no ChatGPT: %s/#conectar\n' "$origem"
}

main "$@"
