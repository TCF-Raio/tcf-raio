#!/bin/bash
# Instala o TCF Raio no Mac (Intel ou Apple Silicon) só para o seu usuário, sem senha de administrador:
#   curl -fsSL https://tcfraio.com.br/instalar-mac.sh | bash
# Baixa do mesmo site o pacote da arquitetura do Mac, confere o sha256 e roda o instalar.sh do pacote.
# Não mexe em Gatekeeper, SIP, TCC nem quarentena: o curl não marca o arquivo como baixado pelo navegador.
# Opção: --nao-iniciar (instala sem abrir o TCF Raio agora).
# TCF_RAIO_ORIGEM troca o site só para testes (https, ou http em 127.0.0.1/localhost).
# Compatível com o bash 3.2 do macOS. Tudo fica dentro de main, chamada na última linha:
# um download cortado não executa nada pela metade.
set -euo pipefail

TCF_RAIO_TMP=

falha() {
  printf 'TCF Raio: %s\n' "$1" >&2
  exit 1
}

limpar() {
  if [ -n "$TCF_RAIO_TMP" ]; then rm -rf -- "$TCF_RAIO_TMP"; fi
}

baixar() { # baixar <protocolo> <url> <destino>
  curl -fsSL --proto "$1" --retry 2 -o "$3" "$2" || falha "não consegui baixar $2. Confira a internet e tente de novo."
}

main() {
  local origem="${TCF_RAIO_ORIGEM:-https://tcfraio.com.br}"
  local proto="=https"
  local iniciar=1
  local arg
  for arg in "$@"; do
    case "$arg" in
      --nao-iniciar) iniciar=0 ;;
      *) falha "opção desconhecida: $arg (use só --nao-iniciar)." ;;
    esac
  done
  if [ -n "${TCF_RAIO_ORIGEM:-}" ]; then
    if [[ $origem =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]]; then
      :
    elif [[ $origem =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?$ ]]; then
      proto="=http"
    else
      falha "TCF_RAIO_ORIGEM inválida; use https://host ou http://127.0.0.1:porta (só para testes)."
    fi
    printf 'TCF Raio: usando origem de teste %s\n' "$origem" >&2
  fi

  [ "$(uname -s)" = Darwin ] || falha "este comando é para Mac. No Linux use: curl -fsSL $origem/instalar.sh | bash"
  [ "$(id -u)" != 0 ] || falha "rode com o seu usuário, sem sudo: o TCF Raio se instala só no seu usuário."
  local arch
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    arm64) arch=arm64 ;;
    *) falha "arquitetura $(uname -m) não suportada (só Intel x86_64 e Apple Silicon arm64)." ;;
  esac
  # Terminal aberto pelo Rosetta num Mac M: o pacote certo é o arm64, não o Intel.
  if [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    falha "o Terminal está rodando pelo Rosetta. Feche-o, desmarque «Abrir com o Rosetta» no Terminal e tente de novo."
  fi
  local ferramenta
  for ferramenta in curl shasum tar; do
    command -v "$ferramenta" >/dev/null || falha "falta a ferramenta $ferramenta (o macOS já traz)."
  done

  TCF_RAIO_TMP=$(mktemp -d)
  trap limpar EXIT
  local nome="tcf-raio-macos-$arch-latest.tar.gz"
  local pacote="$TCF_RAIO_TMP/$nome"
  echo "Baixando o TCF Raio para Mac ($arch) de $origem ..."
  baixar "$proto" "$origem/download/$nome" "$pacote"
  baixar "$proto" "$origem/download/$nome.sha256" "$pacote.sha256"

  local esperado atual
  esperado=$(head -c 512 "$pacote.sha256" | awk 'NR == 1 { print tolower($1) }')
  [[ $esperado =~ ^[0-9a-f]{64}$ ]] || falha "a conferência sha256 do site veio inválida. Nada foi instalado."
  atual=$(shasum -a 256 "$pacote" | awk '{ print $1 }')
  [ "$atual" = "$esperado" ] ||
    falha "o sha256 do pacote não confere com o do site. Nada foi instalado; tente de novo em alguns minutos."
  echo "Pacote conferido (sha256 $atual)."

  # Só a pasta «TCF Raio/» pode vir no pacote (nada de caminho absoluto ou «..»).
  local entrada
  while IFS= read -r entrada; do
    case "$entrada" in
      "TCF Raio"|"TCF Raio/"|"TCF Raio/"*) ;;
      *) falha "o pacote baixado tem conteúdo inesperado. Nada foi instalado." ;;
    esac
    case "/$entrada/" in */../*) falha "o pacote baixado tem conteúdo inesperado. Nada foi instalado." ;; esac
  done < <(tar -tzf "$pacote")
  tar -xzf "$pacote" -C "$TCF_RAIO_TMP"
  [ -f "$TCF_RAIO_TMP/TCF Raio/instalar.sh" ] || falha "o pacote baixado veio incompleto. Nada foi instalado."
  /bin/sh "$TCF_RAIO_TMP/TCF Raio/instalar.sh" </dev/null

  if [ "$iniciar" = 1 ]; then
    # Sem vínculo, o próprio agente (LaunchAgent) abre a janela «Ligar este computador», como no Linux. Abrir o
    # app nesse momento fazia a 2ª instância abrir o site («Entrar ou criar conta») no navegador antes da janela
    # (Mac do GitHub, 16/12). Com vínculo (atualização) o agente religa em silêncio: aí abrir o app mostra a janela.
    local vinculo="$HOME/Library/Application Support/TCF Raio/estado/vinculo.json"
    if [ -s "$vinculo" ] && ! grep -q '"verification"' "$vinculo" 2>/dev/null; then
      open "$HOME/Applications/TCF Raio.app" >/dev/null 2>&1 ||
        printf 'Abra «TCF Raio» na pasta Aplicativos da sua pasta pessoal.\n'
    fi
  fi

  printf '\nPronto: o TCF Raio está instalado no seu usuário.\n'
  printf '1. Na janela do TCF Raio, clique em «Ligar este computador». Se ela não aparecer, abra «TCF Raio» em Aplicativos (na sua pasta pessoal).\n'
  printf '2. Conecte no ChatGPT: %s/#conectar\n' "$origem"
  printf '3. Se o Mac pedir acesso a Documentos, Mesa ou Downloads, clique em «Permitir» só se quiser que o TCF Raio use essas pastas.\n'
}

main "$@"
