#!/bin/sh
# Instala por usuário com cópia ao lado, diário e volta em qualquer falha observada.
set -eu
here=$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")" && pwd)
[ "$#" = 0 ] || { echo 'Uso: /bin/sh instalar.sh (sem sudo)' >&2; exit 1; }
TCF_MAC_BIBLIOTECA=1
# shellcheck source=scripts/macos/desinstalar.sh
. "$here/desinstalar.sh"
unset TCF_MAC_BIBLIOTECA
tcf_ambiente
tcf_conferir_destinos
source="$here/programa"
# A cópia em programa serve para remover; reinstale a partir do pacote extraído.
[ -x "$source/node" ] && [ -f "$source/pacote-macos.json" ] || { tcf_erro 'Pacote incompleto: use instalar.sh ao lado de programa/.'; exit 1; }
arquitetura=$("$uname_cmd" -m)
traduzido=$("$sysctl_cmd" -n sysctl.proc_translated 2>/dev/null) || traduzido=0
[ "$traduzido" != 1 ] || { tcf_erro 'Rosetta detectado: abra um Terminal nativo e use o pacote da arquitetura física.'; exit 1; }
versao_macos=$("$sw_cmd" -productVersion)
# Confere a máquina antes de tentar executar um Mach-O que ela não suporta.
arch_pacote=$(/usr/bin/sed -n 's/^.*"arquitetura"[[:space:]]*:[[:space:]]*"\([^"]*\)".*$/\1/p' "$source/pacote-macos.json")
case "$arch_pacote:$arquitetura" in x64:x86_64|arm64:arm64) ;; *) tcf_erro 'arquitetura do pacote incompatível com o computador.'; exit 1 ;; esac
major=${versao_macos%%.*}
case "$major" in ''|*[!0-9]*) tcf_erro 'Versão do macOS inválida.'; exit 1 ;; esac
# macOS 12 é o mínimo do Electron 38 (a janela de vidro) e o único caminho testado. Recusa antes de criar qualquer pasta.
[ "$major" -ge 12 ] || { tcf_erro "precisa do macOS 12 (Monterey) ou mais novo; este Mac está no macOS $versao_macos. Atualize em Ajustes do Sistema › Atualização de Software. Nada foi instalado."; exit 1; }
# A versão mínima e o Node são metadados do build; não vêm do serviço nem do vínculo.
"$source/node" --input-type=module - "$source/pacote-macos.json" "$arquitetura" "$versao_macos" <<'PLATAFORMA'
import{readFileSync}from'node:fs';
const [arquivo,maquina,sistema]=process.argv.slice(2),p=JSON.parse(readFileSync(arquivo));
const esperado={x64:'x86_64',arm64:'arm64'}[p.arquitetura];
if(!esperado||maquina!==esperado)throw Error('arquitetura do pacote incompatível com o computador');
if(p.minimo!=='12.0'||!/^22\.\d+\.\d+$/.test(p.node)||p.node!==process.versions.node)throw Error('Metadados de runtime inválidos');
if(!/^\d+\.\d+(?:\.\d+)?$/.test(sistema)||Number(sistema.split('.')[0])<12)throw Error('Precisa do macOS 12 ou mais novo');
PLATAFORMA
# Trava do KERNEL (lockf): sem ela, roda de novo segurando-a; outra instalação ou remoção viva = recusa clara.
# Morte abrupta (kill -9, queda de energia) solta a trava sozinha; o que ficou pela metade é decidido pelo disco,
# já com a trava na mão (tcf_recuperar_instalacao), como o recover do Linux.
if [ "${TCF_MAC_SOB_TRAVA:-}" != 1 ]; then tcf_sob_trava "$0"; fi
/bin/mkdir -p "$base"
tcf_recuperar_instalacao
work=
quantidade=0
sucesso=0
parado=0
finalizar() {
  resultado=$?
  trap - EXIT HUP INT TERM
  recuperado=1
  if [ "$sucesso" = 0 ] && [ -n "$work" ]; then
    if [ "$parado" = 1 ]; then "$launchctl_cmd" bootout "$dominio" "$plist" >/dev/null 2>&1 || :; fi
    indice=$quantidade
    while [ "$indice" -gt 0 ]; do
      entrada="$work/troca.$indice"
      # Corte entre contar a troca e gravar o destino: nada foi trocado nesta entrada.
      if [ ! -f "$entrada/destino" ]; then indice=$((indice - 1)); continue; fi
      destino=$(/bin/cat "$entrada/destino")
      if [ -f "$entrada/novo" ]; then /bin/rm -rf "$destino" || recuperado=0; fi
      if [ -e "$entrada/anterior" ]; then /bin/mv "$entrada/anterior" "$destino" || recuperado=0; fi
      indice=$((indice - 1))
    done
    if [ "$parado" = 1 ] && [ -f "$plist" ]; then
      "$launchctl_cmd" bootstrap "$dominio" "$plist" >/dev/null 2>&1 || printf '%s\n' 'Aviso: versão anterior restaurada; abra o TCF Raio pelo Finder para retomar.' >&2
    fi
    printf '%s\n' 'Instalação não concluída; restauração da versão anterior solicitada.' >&2
  fi
  if [ "$recuperado" = 1 ]; then
    [ -z "$work" ] || /bin/rm -rf "$work"
  else
    printf '%s\n' "Falha na volta: cópia anterior preservada em $work. Não apague essa pasta." >&2
  fi
  exit "$resultado"
}
trap finalizar EXIT
trap 'exit 1' HUP INT TERM
work=$(/usr/bin/mktemp -d "$base/.instalacao.XXXXXX")
/bin/mkdir "$work/programa"
/bin/cp -R "$source/." "$work/programa/"
# Como no Linux, o agente sempre inicia com a sessão; quem desliga é a pessoa,
# em Ajustes do Sistema › Geral › Itens de Início (o launchd respeita essa escolha).
iniciar=true
/bin/mkdir -p "$state" "$HOME/Applications" "$HOME/Library/LaunchAgents" "$logs"
/bin/chmod 700 "$state" "$logs"
/bin/cp -R "$here/TCF Raio.app" "$work/app"
# Gera XML/JSON com escape correto mesmo se HOME tiver espaços, acentos, & ou aspas.
"$source/node" --input-type=module - "$work" "$lib" "$logs" "$iniciar" <<'PREPARAR'
import{readFileSync,writeFileSync}from'node:fs';import{join}from'node:path';
const [work,lib,logs,iniciar]=process.argv.slice(2),xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
let modelo=readFileSync(join(work,'programa/br.com.tcfraio.agente.plist'),'utf8');
modelo=modelo.replaceAll('@LANCADOR@',()=>xml(join(lib,'tcf-raio-agent'))).replaceAll('@LOGS@',()=>xml(logs)).replaceAll('@HOME@',()=>xml(process.env.HOME));
// O fonte usa marcador; o pacote contém true para continuar sendo plist válido.
modelo=modelo.replaceAll('@RUN_AT_LOAD@',`<${iniciar}/>`).replace(/(<key>RunAtLoad<\/key>\s*)<(?:true|false)\/>/,`$1<${iniciar}/>`);
writeFileSync(join(work,'agente.plist'),modelo);
const host=JSON.parse(readFileSync(join(work,'programa/br.com.tcfraio.navegador.json'),'utf8'));
if(host.name!=='br.com.tcfraio.navegador'||host.type!=='stdio'||!Array.isArray(host.allowed_origins)||host.allowed_origins.length!==1||host.allowed_origins[0]!=='chrome-extension://iioleahgjhiimbndaibfojkkbddpdloi/')throw Error('Modelo Native Messaging inválido');
host.path=join(lib,'tcf-raio-navegador-nativo');writeFileSync(join(work,'nativo.json'),JSON.stringify(host,null,2)+'\n');
PREPARAR
tcf_trocar() {
  novo=$1
  destino=$2
  tcf_sem_links "$destino"
  quantidade=$((quantidade + 1))
  entrada="$work/troca.$quantidade"
  /bin/mkdir "$entrada"
  printf '%s\n' "$destino" >"$entrada/destino"
  if [ -e "$destino" ]; then /bin/mv "$destino" "$entrada/anterior"; fi
  # Marca antes do mv novo: um sinal logo após a renomeação ainda permite desfazer.
  : >"$entrada/novo"
  /bin/mv "$novo" "$destino"
}

# Limite conhecido: os links do zip são conferidos DEPOIS de extrair (o conteúdo já passou pelo tamanho e pelo
# SHA-256 fixos do pacote oficial; a conferência é a segunda barreira, não a única).
# Janela de vidro: baixa o Electron oficial do vidro.json, confere tamanho e SHA-256 e troca a pasta
# de uma vez. O Electron.app fica intacto (selo ao lado, fora do bundle). O zip do Mac traz links
# internos dos frameworks; link absoluto ou que saia de Electron.app é recusado. Qualquer falha só
# avisa — a instalação segue e a janela comum abre. Roda em subshell, sem set -e.
tcf_vidro_falha() {
  printf '%s\n' 'A janela comum vai abrir; a janela de vidro fica para a próxima instalação' >&2
  if [ -n "${vidro:-}" ] && [ ! -L "$vidro" ] && [ ! -L "${base:-}" ]; then
    /bin/rm -rf "$vidro/preparo"
  fi
  return 0
}

# Só em teste: http://127.0.0.1:<porta> (sem caminho). Fora isso, não troca a origem.
tcf_vidro_origem() {
  [ "${TCF_MAC_TESTE:-}" = 1 ] || return 0
  tcf_v_origem=${TCF_RAIO_VIDRO_ORIGEM:-}
  case "$tcf_v_origem" in
    http://127.0.0.1:*) ;;
    *) return 0 ;;
  esac
  tcf_v_porta=${tcf_v_origem#http://127.0.0.1:}
  case "$tcf_v_porta" in
    ''|*[!0-9]*|0*) return 0 ;;
  esac
  if [ "${#tcf_v_porta}" -gt 5 ] || [ "$tcf_v_porta" -gt 65535 ]; then return 0; fi
  printf '%s' "$tcf_v_origem"
}

tcf_vidro_mover() {
  tcf_v_mv=/bin/mv
  if [ "${TCF_MAC_TESTE:-}" = 1 ]; then
    case "${TCF_MAC_TESTE_MV:-}" in
      /*) [ -x "${TCF_MAC_TESTE_MV}" ] && tcf_v_mv=$TCF_MAC_TESTE_MV ;;
    esac
  fi
  "$tcf_v_mv" "$1" "$2"
}

# 0 se o nome do zip é relativo, sem "..", e é Electron.app/… ou um solto oficial.
tcf_vidro_nome_ok() {
  tcf_v_item=$1
  [ -n "$tcf_v_item" ] || return 1
  case "$tcf_v_item" in
    /*|*\\*) return 1 ;;
  esac
  tcf_v_resto=$tcf_v_item
  while [ -n "$tcf_v_resto" ]; do
    tcf_v_comp=${tcf_v_resto%%/*}
    case "$tcf_v_resto" in
      */*) tcf_v_resto=${tcf_v_resto#*/} ;;
      *) tcf_v_resto= ;;
    esac
    case "$tcf_v_comp" in
      ''|..) return 1 ;;
    esac
  done
  case "$tcf_v_item" in
    Electron.app/*|LICENSE|LICENSES.chromium.html|version) return 0 ;;
  esac
  return 1
}

# 0 se o link (sem segui-lo) fica dentro de Electron.app. $1 é o link, $2 a raiz do bundle.
tcf_vidro_link_ok() {
  tcf_v_alvo=$(/usr/bin/readlink "$1") || return 1
  [ -n "$tcf_v_alvo" ] || return 1
  case "$tcf_v_alvo" in
    /*|*\\*) return 1 ;;
  esac
  case "$tcf_v_alvo" in
    *'
'*) return 1 ;;
  esac
  tcf_v_caminho=$1
  tcf_v_caminho=${tcf_v_caminho%/*}
  tcf_v_resto=$tcf_v_alvo
  while [ -n "$tcf_v_resto" ]; do
    tcf_v_comp=${tcf_v_resto%%/*}
    case "$tcf_v_resto" in
      */*) tcf_v_resto=${tcf_v_resto#*/} ;;
      *) tcf_v_resto= ;;
    esac
    case "$tcf_v_comp" in
      ''|.) ;;
      ..)
        case "$tcf_v_caminho" in
          /) return 1 ;;
        esac
        tcf_v_caminho=${tcf_v_caminho%/*}
        [ -n "$tcf_v_caminho" ] || return 1
        ;;
      *) tcf_v_caminho="$tcf_v_caminho/$tcf_v_comp" ;;
    esac
  done
  case "$tcf_v_caminho" in
    "$2"|"$2"/*) return 0 ;;
  esac
  return 1
}

# Nome «TCF Raio» na barra de menus e no Dock: o título vem do Info.plist do runtime (app.setName só muda os itens do
# menu). Troca CFBundleName/CFBundleDisplayName e refaz a assinatura ad hoc do bundle inteiro (--deep, de dentro para
# fora): o zip oficial não tem Developer ID (arm64: ad hoc do linker; Intel: nenhuma). Se algo falhar, devolve 1 e
# quem chama extrai o bundle de novo do zip já conferido (intacto, como veio) — a janela segue com «Electron».
tcf_vidro_nome() {
  tcf_n_app=$1
  tcf_n_pb=/usr/libexec/PlistBuddy
  tcf_n_cs=/usr/bin/codesign
  if [ "${TCF_MAC_TESTE:-}" = 1 ]; then
    tcf_n_pb=${TCF_MAC_TESTE_PLISTBUDDY:-/nao-existe}
    tcf_n_cs=${TCF_MAC_TESTE_CODESIGN:-/nao-existe}
  fi
  [ -x "$tcf_n_pb" ] && [ -x "$tcf_n_cs" ] || return 0
  tcf_n_plist="$tcf_n_app/Contents/Info.plist"
  [ -f "$tcf_n_plist" ] && [ ! -L "$tcf_n_plist" ] || return 0
  if "$tcf_n_pb" -c 'Set :CFBundleName TCF Raio' "$tcf_n_plist" >/dev/null 2>&1 &&
     { "$tcf_n_pb" -c 'Set :CFBundleDisplayName TCF Raio' "$tcf_n_plist" >/dev/null 2>&1 ||
       "$tcf_n_pb" -c 'Add :CFBundleDisplayName string TCF Raio' "$tcf_n_plist" >/dev/null 2>&1; } &&
     "$tcf_n_cs" --force --deep --sign - "$tcf_n_app" >/dev/null 2>&1; then
    return 0
  fi
  printf '%s\n' 'Aviso: a janela vai aparecer com o nome «Electron» na barra de menus.' >&2
  return 1
}

# ditto preserva links e a assinatura. No ensaio Linux, onde não há ditto, unzip.
tcf_vidro_extrair() {
  if [ -x /usr/bin/ditto ]; then
    /usr/bin/ditto -x -k "$1" "$2"
  else
    /usr/bin/unzip -q "$1" -d "$2"
  fi
}

tcf_vidro() {
  [ "${TCF_RAIO_SEM_VIDRO:-}" = 1 ] && return 0
  vidro="$base/vidro"
  [ -f "$lib/vidro.json" ] && [ -x "$lib/node" ] || return 0
  if [ -L "$vidro" ] || [ -L "$base" ]; then tcf_vidro_falha; return 0; fi
  tcf_v_info=$("$lib/node" -e '
const fs = require("fs");
try {
  const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const arch = process.argv[2];
  const b = m && m[arch];
  const versao = m && m.versao;
  const url = "https://github.com/electron/electron/releases/download/v" + versao + "/electron-v" + versao + "-darwin-" + arch + ".zip";
  const ok = (arch === "x64" || arch === "arm64") && typeof versao === "string" && /^38\.\d+\.\d+$/.test(versao) && b && b.url === url && typeof b.sha256 === "string" && /^[a-f0-9]{64}$/.test(b.sha256) && Number.isSafeInteger(b.bytes) && b.bytes > 0;
  if (!ok) process.exit(1);
  process.stdout.write(versao + " " + url + " " + String(b.bytes) + " " + b.sha256);
} catch (e) { process.exit(1); }
' "$lib/vidro.json" "$arch_pacote") || { tcf_vidro_falha; return 0; }
  tcf_v_versao=${tcf_v_info%% *}
  tcf_v_resto=${tcf_v_info#* }
  tcf_v_url=${tcf_v_resto%% *}
  tcf_v_resto=${tcf_v_resto#* }
  tcf_v_bytes=${tcf_v_resto%% *}
  tcf_v_sha=${tcf_v_resto#* }
  case "$tcf_v_bytes" in
    ''|*[!0-9]*|0*) tcf_vidro_falha; return 0 ;;
  esac
  case "$tcf_v_sha" in
    *[!a-f0-9]*|'') tcf_vidro_falha; return 0 ;;
  esac
  [ "${#tcf_v_sha}" -eq 64 ] || { tcf_vidro_falha; return 0; }
  tcf_v_prefixo=https://github.com/electron/electron/releases/download
  case "$tcf_v_url" in
    "$tcf_v_prefixo"/*) ;;
    *) tcf_vidro_falha; return 0 ;;
  esac
  tcf_v_origem=$(tcf_vidro_origem)
  tcf_v_proto='=https'
  if [ -n "$tcf_v_origem" ]; then
    tcf_v_url="$tcf_v_origem/${tcf_v_url#"$tcf_v_prefixo"/}"
    tcf_v_proto='=http'
  fi
  case "$tcf_v_url" in
    https://*|http://127.0.0.1:[0-9]*) ;;
    *) tcf_vidro_falha; return 0 ;;
  esac
  /bin/mkdir -p "$vidro" || { tcf_vidro_falha; return 0; }
  if [ -L "$vidro" ] || [ -L "$base" ] || [ -L "$vidro/electron" ] || [ -L "$vidro/electron-anterior" ] || [ -L "$vidro/preparo" ]; then
    tcf_vidro_falha
    return 0
  fi
  # Retoma uma troca cortada entre os dois renomear.
  if [ -d "$vidro/electron-anterior" ]; then
    if [ ! -d "$vidro/electron" ]; then
      tcf_vidro_mover "$vidro/electron-anterior" "$vidro/electron" || { tcf_vidro_falha; return 0; }
    else
      /bin/rm -rf "$vidro/electron-anterior" || { tcf_vidro_falha; return 0; }
    fi
  fi
  tcf_v_selo="$tcf_v_versao $tcf_v_sha"
  tcf_v_exe="$vidro/electron/Electron.app/Contents/MacOS/Electron"
  tcf_v_marca="$vidro/electron/tcf-runtime.txt"
  if [ ! -L "$vidro/electron" ] && [ ! -L "$vidro/electron/Electron.app" ] && [ -f "$tcf_v_exe" ] && [ ! -L "$tcf_v_exe" ] && [ -x "$tcf_v_exe" ] && [ -f "$tcf_v_marca" ] && [ ! -L "$tcf_v_marca" ]; then
    tcf_v_atual=$(/bin/cat "$tcf_v_marca" 2>/dev/null) || tcf_v_atual=
    tcf_v_tam=$(/usr/bin/wc -c < "$tcf_v_marca" 2>/dev/null) || tcf_v_tam=
    tcf_v_tam=$(printf '%s' "$tcf_v_tam" | /usr/bin/tr -d '[:space:]')
    if [ "$tcf_v_atual" = "$tcf_v_selo" ] && [ "$tcf_v_tam" = "${#tcf_v_selo}" ]; then return 0; fi
  fi
  [ -x /usr/bin/curl ] && [ -x /usr/bin/shasum ] && [ -x /usr/bin/unzip ] || { tcf_vidro_falha; return 0; }
  tcf_v_espera=${TCF_RAIO_ESPERA_VIDRO_S:-240}
  case "$tcf_v_espera" in
    ''|*[!0-9]*|0*) tcf_v_espera=240 ;;
  esac
  /bin/rm -rf "$vidro/preparo" || { tcf_vidro_falha; return 0; }
  [ ! -e "$vidro/preparo" ] || { tcf_vidro_falha; return 0; }
  tcf_v_novo="$vidro/preparo/novo"
  tcf_v_zip="$vidro/preparo/electron.zip"
  /bin/mkdir -p "$tcf_v_novo" || { tcf_vidro_falha; return 0; }
  # curl não marca quarentena. Em teste a origem local usa http; no uso normal, só https.
  printf '%s\n' 'Baixando a janela do TCF Raio (cerca de 115 MB; pode levar alguns minutos)...'
  /usr/bin/curl -fsSL --proto "$tcf_v_proto" --proto-redir "$tcf_v_proto" --tlsv1.2 --max-time "$tcf_v_espera" --speed-time 30 --speed-limit 1024 -o "$tcf_v_zip" -- "$tcf_v_url" || { tcf_vidro_falha; return 0; }
  tcf_v_tam=$(/usr/bin/wc -c < "$tcf_v_zip") || { tcf_vidro_falha; return 0; }
  tcf_v_tam=$(printf '%s' "$tcf_v_tam" | /usr/bin/tr -d '[:space:]')
  [ "$tcf_v_tam" = "$tcf_v_bytes" ] || { tcf_vidro_falha; return 0; }
  tcf_v_soma=$(/usr/bin/shasum -a 256 "$tcf_v_zip") || { tcf_vidro_falha; return 0; }
  tcf_v_soma=${tcf_v_soma%% *}
  [ "$tcf_v_soma" = "$tcf_v_sha" ] || { tcf_vidro_falha; return 0; }
  if ! /usr/bin/unzip -Z1 "$tcf_v_zip" > "$vidro/preparo/lista" 2>/dev/null; then tcf_vidro_falha; return 0; fi
  while IFS= read -r tcf_v_nome || [ -n "${tcf_v_nome:-}" ]; do
    [ -n "$tcf_v_nome" ] || continue
    tcf_vidro_nome_ok "$tcf_v_nome" || { tcf_vidro_falha; return 0; }
  done < "$vidro/preparo/lista"
  tcf_vidro_extrair "$tcf_v_zip" "$tcf_v_novo" || { tcf_vidro_falha; return 0; }
  tcf_v_app="$tcf_v_novo/Electron.app"
  [ -d "$tcf_v_app" ] && [ ! -L "$tcf_v_app" ] || { tcf_vidro_falha; return 0; }
  if ! /usr/bin/find -P "$tcf_v_novo" -type l > "$vidro/preparo/links" 2>/dev/null; then tcf_vidro_falha; return 0; fi
  while IFS= read -r tcf_v_link || [ -n "${tcf_v_link:-}" ]; do
    [ -n "$tcf_v_link" ] || continue
    tcf_vidro_link_ok "$tcf_v_link" "$tcf_v_app" || { tcf_vidro_falha; return 0; }
  done < "$vidro/preparo/links"
  [ -f "$tcf_v_novo/version" ] && [ ! -L "$tcf_v_novo/version" ] || { tcf_vidro_falha; return 0; }
  tcf_v_ver=$(/bin/cat "$tcf_v_novo/version") || { tcf_vidro_falha; return 0; }
  [ "$tcf_v_ver" = "$tcf_v_versao" ] || { tcf_vidro_falha; return 0; }
  tcf_v_bin="$tcf_v_app/Contents/MacOS/Electron"
  [ -f "$tcf_v_bin" ] && [ ! -L "$tcf_v_bin" ] && [ -x "$tcf_v_bin" ] || { tcf_vidro_falha; return 0; }
  /bin/chmod -R go-w "$tcf_v_novo" || { tcf_vidro_falha; return 0; }
  if ! tcf_vidro_nome "$tcf_v_app"; then
    # Reassinatura cortada no meio deixaria o bundle meio assinado: volta o bundle inteiro, do zip conferido.
    /bin/rm -rf "$tcf_v_novo" && /bin/mkdir -p "$tcf_v_novo" && tcf_vidro_extrair "$tcf_v_zip" "$tcf_v_novo" &&
      /bin/chmod -R go-w "$tcf_v_novo" || { tcf_vidro_falha; return 0; }
  fi
  # Selo fora do bundle, sem quebra de linha: «versão sha256».
  printf '%s' "$tcf_v_selo" > "$tcf_v_novo/tcf-runtime.txt" || { tcf_vidro_falha; return 0; }
  if [ -d "$vidro/electron" ]; then
    tcf_vidro_mover "$vidro/electron" "$vidro/electron-anterior" || { tcf_vidro_falha; return 0; }
  fi
  if ! tcf_vidro_mover "$tcf_v_novo" "$vidro/electron"; then
    if [ -d "$vidro/electron-anterior" ]; then
      tcf_vidro_mover "$vidro/electron-anterior" "$vidro/electron" || true
    fi
    tcf_vidro_falha
    return 0
  fi
  /bin/rm -rf "$vidro/electron-anterior" "$vidro/preparo"
  printf '%s\n' 'Janela do TCF Raio pronta.'
  return 0
}

# Um ocupante alheio no nome do app ou do LaunchAgent nunca é trocado: no sucesso o diário
# (com a cópia anterior) é apagado, e o arquivo de outra pessoa iria junto.
"$source/node" --input-type=module - "$app" "$plist" <<'ALHEIO'
import{readFileSync,existsSync}from'node:fs';import{join}from'node:path';
const [app,plist]=process.argv.slice(2);
if(existsSync(app)&&!/<key>CFBundleIdentifier<\/key>\s*<string>br\.com\.tcfraio\.app<\/string>/.test((()=>{try{return readFileSync(join(app,'Contents/Info.plist'),'utf8')}catch{return''}})()))throw Error('Já existe outro aplicativo chamado TCF Raio em Aplicativos; renomeie-o e instale de novo.');
if(existsSync(plist)&&!/<key>Label<\/key>\s*<string>br\.com\.tcfraio\.agente<\/string>/.test(readFileSync(plist,'utf8')))throw Error('Já existe outro serviço com o nome br.com.tcfraio.agente; nada foi trocado.');
ALHEIO
# A rotina de recuperação também fica FORA de programa/: se a máquina cair entre as duas trocas do programa, o
# lançador (dentro do .app) ainda consegue devolver a versão anterior sem depender da pasta que sumiu.
/bin/cp "$here/desinstalar.sh" "$base/recuperar.sh.novo" && /bin/chmod 644 "$base/recuperar.sh.novo" && /bin/mv -f "$base/recuperar.sh.novo" "$base/recuperar.sh"
parado=1
tcf_parar
# Como o Linux (stop_everything): a janela da versão anterior, o executor de processos duráveis e o daemon do
# navegador fecham antes da troca; se algo não fechar, nada é trocado.
if ! tcf_parar_processos; then
  tcf_erro "O TCF Raio que estava aberto não fechou (processos:$tcf_j_restam). Nada foi trocado: a versão anterior continua instalada. Reinicie o computador e rode o mesmo comando de novo."
  exit 1
fi
tcf_trocar "$work/programa" "$lib"
resposta=$("$lib/node" "$lib/desktop.mjs" --version)
esperado=$("$lib/node" --input-type=module -e 'import{readFileSync}from"node:fs";console.log("TCF Raio Desktop "+JSON.parse(readFileSync(process.argv[1])).versao.split("~")[0])' "$lib/pacote-macos.json")
[ "$resposta" = "$esperado" ] || { tcf_erro 'Resposta --version divergente; instalação recusada.'; exit 1; }
printf '%s\n' "$resposta"
tcf_trocar "$work/app" "$app"
tcf_trocar "$work/agente.plist" "$plist"
# O diário é mantido neste shell (sem pipe) para também desfazer cada manifesto.
for navegador in 'Google/Chrome' 'Google/Chrome Beta' 'Google/Chrome Dev' 'Google/Chrome Canary' Chromium 'Microsoft Edge' 'BraveSoftware/Brave-Browser'; do
  dados="$HOME/Library/Application Support/$navegador"
  [ -d "$dados" ] || continue
  tcf_sem_links "$dados/NativeMessagingHosts/$native_name"
  /bin/mkdir -p "$dados/NativeMessagingHosts"
  /bin/cp "$work/nativo.json" "$work/nativo.novo"
  tcf_trocar "$work/nativo.novo" "$dados/NativeMessagingHosts/$native_name"
done
# A nova versão tenta o vidro de novo. A marca é estado/vidro-falhou (permissoes-ui, marcaFalhaVidro).
# Subshell sem a armadilha de saída: nada do vidro (nem a limpeza da marca) desfaz a instalação ou derruba o set -e.
# ANTES de ligar o agente (como no Linux): o launchd o inicia na hora, e com o vidro ainda baixando ele abria a
# janela comum, ou desistia de esperar a instalação (20 s) numa internet lenta.
(trap - EXIT HUP INT TERM; set +e; /bin/rm -f "$state/vidro-falhou" 2>/dev/null; tcf_vidro) || true
# A primeira partida depois de instalar oferece o vínculo, mesmo depois de um desvínculo (como no Linux):
# sem isto, reinstalar na mesma sessão não mostrava a janela (pareamento.json com «oferecido»).
# Com vinculo.json (atualização, ou convite pendente/vencido) a primeira partida é --atualizado, como no Linux
# (install-user.sh: bound → --atualizado) e no Windows: a janela aparece uma vez. Religar depois segue em silêncio.
# Tudo só depois do bootstrap dar certo (uma falha devolve a versão anterior com os marcadores intactos); o lançador
# que o launchd sobe no bootstrap espera a trava de instalação, que só sai no fim.
# TCF_RAIO_NAO_INICIAR=1 (opção --nao-iniciar do comando do site): instala sem ligar agora; liga no próximo login.
if [ "${TCF_RAIO_NAO_INICIAR:-}" != 1 ]; then "$launchctl_cmd" bootstrap "$dominio" "$plist"; fi
sucesso=1
/bin/rm -f "$state/pareamento.json" "$state/reabrir-vinculo"
if [ -s "$state/vinculo.json" ] && [ "${TCF_RAIO_NAO_INICIAR:-}" != 1 ]; then : >"$state/partida-atualizada" || :; else /bin/rm -f "$state/partida-atualizada"; fi
printf '%s\n' 'TCF Raio instalado por usuário. Vínculo e permissões preservados.'
