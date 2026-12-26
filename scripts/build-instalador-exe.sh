#!/bin/bash
# Gera o TCF-Raio-Instalar.exe, o instalador de dois cliques do Windows, a partir do MESMO
# pacote .zip de scripts/build-agent-windows.sh (embutido byte a byte no .exe). O comando do
# PowerShell (irm .../instalar.ps1 | iex) continua valendo como segunda opção.
#
# Uso:   bash scripts/build-instalador-exe.sh dist/windows/tcf-raio-windows-experimental-<versão>.zip
# Exige: <zip>.sha256 ao lado (o build-agent-windows.sh já gera), node, unzip, sha256sum, curl e dpkg-deb.
# Saída: TCF-Raio-Instalar.exe e TCF-Raio-Instalar.exe.sha256 na pasta do zip (ou em TCF_WINDOWS_OUTDIR).
#
# O que o .exe faz (scripts/windows/instalador-exe/): NÃO pede administrador (RequestExecutionLevel
# user), extrai o pacote numa pasta temporária do usuário, confere o sha256 dele e roda o instalar.ps1
# DO PACOTE num PowerShell sem janela. O cliente vê a janela própria do TCF Raio
# (janela-instalador.ps1, WPF pelo PowerShell 5.1): uma frase, uma barra, e ela só fecha depois de a
# janela do programa aparecer; em erro diz o que aconteceu e o que fazer. Se ela não puder ser
# desenhada, o assistente clássico do NSIS faz a mesma instalação.
#
# Ferramenta: NSIS 3.09 (makensis e stubs) dos pacotes .deb oficiais do Ubuntu 24.04, com versão e
# sha256 fixos abaixo. São baixados uma vez de archive.ubuntu.com para o cache (sem sudo; nada é
# instalado no sistema). Com o cache conferido, o build não usa a rede. Mesmo zip + mesmo NSIS =
# mesmo .exe (sem datas de arquivo no .exe; conferido gerando duas vezes).
#
# Assinatura (opcional; hoje não há certificado e o .exe sai SEM assinatura):
#   TCF_ASSINATURA_PFX=/caminho/certificado.pfx      certificado de assinatura de código (PKCS#12)
#   TCF_ASSINATURA_SENHA_ARQUIVO=/caminho/senha.txt  senha do .pfx num arquivo (nunca na linha de comando)
#   TCF_ASSINATURA_CARIMBO=http://timestamp.digicert.com   carimbo de tempo RFC 3161 (o da autoridade do certificado)
#   TCF_ASSINATURA_CAFILE=/etc/ssl/certs/ca-certificates.crt  cadeia usada para conferir a assinatura
# Assina com o osslsigncode do sistema ou com o .deb oficial fixo abaixo, DEPOIS de compilar (o
# controle de integridade do NSIS ignora a assinatura anexada), confere e só então grava o .sha256.
set -euo pipefail
umask 022
repo=$(cd "$(dirname "$0")/.." && pwd)
erro() { printf '%s\n' "$*" >&2; exit 1; }
# Em locale UTF-8 a faixa [0-9] do bash aceita dígitos de outras escritas: confere em C.
casa() { local LC_ALL=C; [[ $1 =~ $2 ]]; }
[[ $# == 1 && -f $1 ]] || erro 'Uso: scripts/build-instalador-exe.sh <tcf-raio-windows-experimental-<versão>.zip>'
pacote=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
for ferramenta in node unzip sha256sum; do command -v "$ferramenta" >/dev/null || erro "Falta ferramenta local: $ferramenta"; done

# --- NSIS fixo (Ubuntu 24.04 noble, universe) ---
NSIS_VERSAO=3.09-4ubuntu1
NSIS_URL=https://archive.ubuntu.com/ubuntu/pool/universe/n/nsis
NSIS_DEB=nsis_${NSIS_VERSAO}_amd64.deb
NSIS_DEB_SHA256=9e061bef1a8b611aeb2ea76d9a3bd7722b960ca1a9dff8e38d2ab51e5a8f5e5b
NSIS_COMMON_DEB=nsis-common_${NSIS_VERSAO}_all.deb
NSIS_COMMON_DEB_SHA256=49471b9debdee4751ebb4caf6b705cc4c678eebfaecefbe56362258893f85859
OSSLSIGNCODE_VERSAO=2.8-2
OSSLSIGNCODE_URL=https://archive.ubuntu.com/ubuntu/pool/universe/o/osslsigncode
OSSLSIGNCODE_DEB=osslsigncode_${OSSLSIGNCODE_VERSAO}_amd64.deb
OSSLSIGNCODE_DEB_SHA256=1aee7be603102633e80b4c67cd939bba2e16a62813e4a3035696727783f632b0
cache=${TCF_FERRAMENTAS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/tcf-raio-ferramentas}

# Baixa (se faltar) e confere um .deb fixo. Um arquivo com hash errado é apagado e nunca usado.
obter_deb() { # url nome sha256
  local destino="$cache/debs/$2"
  mkdir -p "$cache/debs"
  if [[ ! -f $destino ]]; then
    command -v curl >/dev/null || erro "Falta curl para baixar $2 (ou coloque o arquivo em $cache/debs)."
    echo "Baixando $2 de $1 ..." >&2
    curl -fsSL --proto '=https' --tlsv1.2 -o "$destino.parcial" "$1/$2" || { rm -f "$destino.parcial"; erro "Não consegui baixar $1/$2"; }
    mv "$destino.parcial" "$destino"
  fi
  if [[ $(sha256sum "$destino" | cut -d' ' -f1) != "$3" ]]; then
    rm -f "$destino"
    erro "sha256 diferente do fixado para $2: arquivo apagado; nada foi gerado."
  fi
  printf '%s\n' "$destino"
}
extrair_deb() { # deb pasta
  command -v dpkg-deb >/dev/null || erro 'Falta dpkg-deb para abrir os pacotes do NSIS.'
  dpkg-deb -x "$1" "$2"
}
preparar_nsis() {
  local pasta="$cache/nsis-$NSIS_VERSAO"
  if [[ ! -x $pasta/usr/bin/makensis || ! -f $pasta/.conferido ]]; then
    local a b
    a=$(obter_deb "$NSIS_URL" "$NSIS_DEB" "$NSIS_DEB_SHA256")
    b=$(obter_deb "$NSIS_URL" "$NSIS_COMMON_DEB" "$NSIS_COMMON_DEB_SHA256")
    rm -rf "$pasta" && mkdir -p "$pasta"
    extrair_deb "$a" "$pasta" && extrair_deb "$b" "$pasta"
    printf '%s %s\n%s %s\n' "$NSIS_DEB_SHA256" "$NSIS_DEB" "$NSIS_COMMON_DEB_SHA256" "$NSIS_COMMON_DEB" > "$pasta/.conferido"
  fi
  makensis=$pasta/usr/bin/makensis
  export NSISDIR=$pasta/usr/share/nsis
  [[ $("$makensis" -VERSION) == v3.09* ]] || erro 'makensis do cache não é a 3.09; apague a pasta do cache e rode de novo.'
}

# --- confere o pacote antes de embutir ---
[[ -f $pacote.sha256 ]] || erro "Falta $pacote.sha256 (o build-agent-windows.sh gera junto com o zip)."
read -r esperado nome_sha < "$pacote.sha256" || true
nome_sha=${nome_sha#\*}
esperado=${esperado,,}
casa "$esperado" '^[0-9a-f]{64}$' && [[ $nome_sha == "$(basename "$pacote")" ]] || erro "O $pacote.sha256 não é a linha «<sha256>  $(basename "$pacote")»."
atual=$(sha256sum "$pacote" | cut -d' ' -f1)
[[ $atual == "$esperado" ]] || erro 'O sha256 do zip não confere com o .sha256: nada foi gerado.'
membros=$(unzip -Z1 "$pacote")
for membro in instalar.ps1 desinstalar.ps1 seguranca-instalacao.ps1 programa/versao.txt programa/node.exe programa/navegador/index.js; do
  grep -qxF "$membro" <<<"$membros" || erro "Pacote sem $membro: use o zip completo do build-agent-windows.sh (com o navegador), nunca o de laboratório."
done
if grep -qE '(^/|^\\|(^|/)\.\.(/|$)|:)' <<<"$membros"; then erro 'Pacote com caminho absoluto ou «..»: recusado.'; fi
versao=$(unzip -p "$pacote" programa/versao.txt | tr -d '\r\n')
casa "$versao" '^[0-9]+\.[0-9]+\.[0-9]+$' || erro "Versão do pacote inválida: $versao"

outdir=${TCF_WINDOWS_OUTDIR:-$(dirname "$pacote")}
mkdir -p "$outdir"
outdir=$(cd "$outdir" && pwd)
saida=$outdir/TCF-Raio-Instalar.exe

preparar_nsis
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
# PowerShell 5.1 lê UTF-8 sem BOM como ANSI: os auxiliares vão com BOM e CRLF (como no pacote).
mkdir -p "$stage/auxiliares"
node --input-type=module - "$repo/scripts/windows/instalador-exe" "$stage/auxiliares" <<'TEXTO'
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [origem, destino] = process.argv.slice(2);
for (const nome of ['instalar-pelo-exe.ps1', 'executar-instalar.ps1', 'janela-instalador.ps1']) {
  writeFileSync(join(destino, nome), '﻿' + readFileSync(join(origem, nome), 'utf8').replace(/^﻿/, '').replace(/\r?\n/g, '\r\n'));
}
TEXTO
node "$repo/scripts/windows/instalador-exe/imagem-lateral.mjs" "$repo/marca/tcf-raio-logo-256.png" "$stage/lateral.bmp"
# Janela própria: a logo oficial, o raio tirado dela e a letra do site (Geist, OFL; ver fontes/LEIA-ME.txt).
node "$repo/scripts/windows/instalador-exe/raio-da-janela.mjs" "$repo/marca/tcf-raio-logo-1024.png" "$stage/raio.png"
for fonte in Geist-Regular.ttf Geist-SemiBold.ttf; do [[ -s $repo/scripts/windows/instalador-exe/fontes/$fonte ]] || erro "Falta a fonte $fonte da janela do instalador."; done

"$makensis" -NOCONFIG -INPUTCHARSET UTF8 -V2 \
  "-DVERSAO=$versao" "-DPACOTE=$pacote" "-DPACOTE_SHA256=$atual" "-DSAIDA=$stage/TCF-Raio-Instalar.exe" \
  "-DAUXILIARES=$stage/auxiliares" "-DICONE=$repo/scripts/windows/tcf-raio.ico" "-DIMAGEM_LATERAL=$stage/lateral.bmp" \
  "-DLOGO=$repo/marca/tcf-raio-logo-256.png" "-DRAIO=$stage/raio.png" "-DFONTES=$repo/scripts/windows/instalador-exe/fontes" \
  "$repo/scripts/windows/instalador-exe/tcf-raio-instalar.nsi"
[[ -s $stage/TCF-Raio-Instalar.exe ]] || erro 'O makensis não gerou o .exe.'

if [[ -n ${TCF_ASSINATURA_PFX:-} ]]; then
  [[ -f $TCF_ASSINATURA_PFX ]] || erro "Certificado não encontrado: $TCF_ASSINATURA_PFX"
  [[ -n ${TCF_ASSINATURA_SENHA_ARQUIVO:-} && -f $TCF_ASSINATURA_SENHA_ARQUIVO ]] || erro 'Defina TCF_ASSINATURA_SENHA_ARQUIVO com o arquivo da senha do certificado.'
  if command -v osslsigncode >/dev/null; then
    ossl=osslsigncode
  else
    deb=$(obter_deb "$OSSLSIGNCODE_URL" "$OSSLSIGNCODE_DEB" "$OSSLSIGNCODE_DEB_SHA256")
    extrair_deb "$deb" "$stage/osslsigncode"
    ossl=$stage/osslsigncode/usr/bin/osslsigncode
  fi
  "$ossl" sign -pkcs12 "$TCF_ASSINATURA_PFX" -readpass "$TCF_ASSINATURA_SENHA_ARQUIVO" \
    -n 'TCF Raio' -i https://tcfraio.com.br -h sha256 \
    -ts "${TCF_ASSINATURA_CARIMBO:-http://timestamp.digicert.com}" \
    -in "$stage/TCF-Raio-Instalar.exe" -out "$stage/assinado.exe"
  "$ossl" verify -CAfile "${TCF_ASSINATURA_CAFILE:-/etc/ssl/certs/ca-certificates.crt}" -in "$stage/assinado.exe" >&2 || erro 'A assinatura não conferiu: nada foi gravado.'
  mv "$stage/assinado.exe" "$stage/TCF-Raio-Instalar.exe"
  echo 'Instalador ASSINADO.'
else
  echo 'Instalador SEM assinatura (defina TCF_ASSINATURA_PFX para assinar).'
fi

install -m 644 "$stage/TCF-Raio-Instalar.exe" "$saida"
(cd "$outdir" && sha256sum TCF-Raio-Instalar.exe > TCF-Raio-Instalar.exe.sha256)
printf 'Instalador Windows %s: %s (%s bytes)\nsha256 %s\nPacote embutido: %s (sha256 %s)\n' \
  "$versao" "$saida" "$(stat -c %s "$saida")" "$(cut -d' ' -f1 "$outdir/TCF-Raio-Instalar.exe.sha256")" "$(basename "$pacote")" "$atual"
