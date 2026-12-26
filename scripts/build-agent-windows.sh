#!/bin/bash
# Build offline do Windows EXPERIMENTAL; o ZIP oficial do Node e opcional SHASUMS sao locais.
set -euo pipefail
umask 022
repo=$(cd "$(dirname "$0")/.." && pwd)
[[ $# == 1 && -f $1 ]] || { echo 'Uso: scripts/build-agent-windows.sh <node-v22.x.y-win-x64.zip>' >&2; exit 1; }
input=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
# Revisao e hash sao fornecidos pelo operador; o build nunca consulta a rede.
chromium_revision=${TCF_CHROMIUM_REVISAO:-}
chromium_sha256=${TCF_CHROMIUM_SHA256:-}
if [[ ${TCF_CHROMIUM_REVISAO+x} || ${TCF_CHROMIUM_SHA256+x} ]]; then
  # Em locale UTF-8 a faixa [0-9] do bash aceita dígitos de outras escritas: confere em C.
  chromium_valido() { local LC_ALL=C; [[ $1 =~ ^[0-9]+$ && $2 =~ ^[0-9a-fA-F]{64}$ ]]; }
  if ! chromium_valido "$chromium_revision" "$chromium_sha256"; then
    echo 'Defina TCF_CHROMIUM_REVISAO (so digitos) e TCF_CHROMIUM_SHA256 (64 hexadecimais) juntas e validas.' >&2
    exit 1
  fi
  chromium_sha256=${chromium_sha256,,}
else
  echo 'Pacote sem programa/chromium.json: revisao e SHA256 do Chromium nao foram fornecidos.'
fi
origin=${TCF_DESKTOP_AUTH_ORIGIN:-}
if [[ -z $origin ]] || ! node -e '
  try { const v=process.argv[1], u=new URL(v); if(u.protocol!=="https:" || u.origin!==v) process.exit(1); }
  catch { process.exit(1); }
' "$origin"; then
  echo 'Defina TCF_DESKTOP_AUTH_ORIGIN com a origem HTTPS, sem barra final.' >&2
  exit 1
fi
# Esta candidata unificada aceita a origem oficial ou um laboratório .test explícito.
if [[ $origin != https://tcfraio.com.br && ( ${TCF_TESTE_MULTIPLATAFORMA:-} != 1 || ! $origin =~ ^https://[a-zA-Z0-9.-]+[.]test(:[0-9]+)?$ ) ]]; then
  echo 'Origem não aprovada para o pacote unificado.' >&2
  exit 1
fi
version=$(node "$repo/scripts/versao-agente.mjs")
[[ $(node -p 'process.versions.node.split(".")[0]') == 22 ]] || { echo 'Use Node 22 para gerar o bundle.' >&2; exit 1; }
for tool in unzip zip sha256sum; do command -v "$tool" >/dev/null || { echo "Falta ferramenta local: $tool" >&2; exit 1; }; done
[[ -x "$repo/node_modules/.bin/esbuild" ]] || { echo 'Falta esbuild local (nenhum pacote sera instalado).' >&2; exit 1; }
# Aceita hash puro ou uma linha do SHASUMS256.txt referente ao nome exato do ZIP.
node --input-type=module - "$input" <<'VERIFY'
import { readFileSync, existsSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
const input=process.argv[2], sums=input+'.sha256';
if (existsSync(sums)) {
  const text=readFileSync(sums,'utf8').trim();
  let expected;
  if (/^[a-f\d]{64}$/i.test(text)) expected=text;
  else {
    const matches=text.split(/\r?\n/).map(line=>line.match(/^([a-f\d]{64})[ \t]+\*?(.+)$/i)).filter(m=>m && m[2]===basename(input));
    if (matches.length===1) expected=matches[0][1];
  }
  if (!expected || createHash('sha256').update(readFileSync(input)).digest('hex')!==expected.toLowerCase()) {
    writeSync(2, 'SHA256 invalido ou ZIP ausente/duplicado no SHASUMS.\n'); process.exit(1);
  }
} else console.error('Aviso: sem <zip>.sha256; procedencia do runtime deve ser conferida pelo operador.');
VERIFY
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
unzip -Z1 "$input" > "$stage/membros.txt"
# Nunca extrai caminhos recebidos do ZIP no disco: apenas dois membros exatos por stdout.
root=$(node --input-type=module - "$stage/membros.txt" <<'MEMBERS'
import {readFileSync,writeSync} from 'node:fs';
const entries=readFileSync(process.argv[2],'utf8').trimEnd().split('\n');
const roots=[...new Set(entries.map(v=>v.split('/')[0]))];
if(roots.length!==1 || !/^node-v22\.\d+\.\d+-win-x64$/.test(roots[0])) { writeSync(2,'Esperado ZIP oficial Node 22 win-x64.\n'); process.exit(1); }
for(const member of ['node.exe','LICENSE']) if(entries.filter(v=>v===roots[0]+'/'+member).length!==1) { writeSync(2,'Membro ausente ou duplicado: '+member+' (node.exe e LICENSE obrigatorios).\n'); process.exit(1); }
console.log(roots[0]);
MEMBERS
)
mkdir -p "$stage/pacote/programa/janela-vidro"
install -m 644 "$repo/apps/agent/janela-vidro/"{painel,preload}.cjs "$stage/pacote/programa/janela-vidro/"
if [[ -n $chromium_revision ]]; then
  printf '{"revisao":"%s","sha256":"%s"}\n' "$chromium_revision" "$chromium_sha256" > "$stage/pacote/programa/chromium.json"
fi
unzip -p "$input" "$root/node.exe" > "$stage/pacote/programa/node.exe"
unzip -p "$input" "$root/LICENSE" > "$stage/pacote/programa/LICENSE-node"
node -e 'const b=require("node:fs").readFileSync(process.argv[1]);if(b[0]!==77 || b[1]!==90) {require("node:fs").writeSync(2,"Runtime sem cabecalho MZ.\n");process.exit(1)}' "$stage/pacote/programa/node.exe"
# O node.exe embutido precisa da troca de chaves pós-quântica (OpenSSL 3.5+), lida no próprio binário.
node "$repo/scripts/conferir-openssl-pq.mjs" "$stage/pacote/programa/node.exe" || exit 1
cd "$repo"
node_modules/.bin/esbuild apps/agent/desktop.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/pacote/programa/desktop.mjs" --banner:js='import { createRequire } from "node:module";const require=createRequire(import.meta.url);' --external:bufferutil --external:utf-8-validate
node_modules/.bin/esbuild apps/agent/codigo-worker.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/pacote/programa/codigo-worker.mjs" --banner:js='import { createRequire } from "node:module";const require=createRequire(import.meta.url);'
# Auxiliar nativo da extensão «TCF Raio Navegador» (Native Messaging): só usa o Node. O Chrome
# chama o .bat pelo manifesto (caminho relativo a ele); o instalar.ps1 grava a chave do HKCU.
node_modules/.bin/esbuild apps/agent/navegador-nativo.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$stage/pacote/programa/navegador-nativo.mjs"
install -m 644 scripts/windows/br.com.tcfraio.navegador.json "$stage/pacote/programa/br.com.tcfraio.navegador.json"
# O cmd.exe lê o .bat na página de código do console: CRLF e SEM BOM. Um BOM viraria parte do
# «@echo off», o eco ficaria ligado e as linhas iriam para a saída que o Chrome lê.
node -e 'const f=require("node:fs"),[,a,b]=process.argv;f.writeFileSync(b,f.readFileSync(a,"utf8").replace(/^\ufeff/,"").replace(/\r?\n/g,"\r\n"))' scripts/windows/tcf-raio-navegador-nativo.bat "$stage/pacote/programa/tcf-raio-navegador-nativo.bat"
install -m 644 node_modules/ws/LICENSE "$stage/pacote/programa/LICENSE-ws"
install -m 644 node_modules/jose/LICENSE.md "$stage/pacote/programa/LICENSE-jose"
install -m 644 recursos/logo.png "$stage/pacote/programa/logo.png"
install -m 644 recursos/fontes/geist-latin.woff2 "$stage/pacote/programa/geist-latin.woff2"
install -m 644 recursos/fontes/OFL-Geist.txt "$stage/pacote/programa/OFL-Geist.txt"
install -m 644 "scripts/windows/TCF Raio.html" "$stage/pacote/programa/TCF Raio.html"
# Ícone dos atalhos e da página de abertura (gerado de recursos/logo.png).
install -m 644 scripts/windows/tcf-raio.ico "$stage/pacote/programa/tcf-raio.ico"
install -m 644 scripts/windows/lancar.vbs "$stage/pacote/programa/lancar.vbs"
install -m 644 scripts/windows/sistema-windows.ps1 "$stage/pacote/programa/sistema-windows.ps1"
install -m 644 scripts/windows/agente-proteger-estado.ps1 "$stage/pacote/programa/agente-proteger-estado.ps1"
install -m 644 scripts/windows/frente-janela.ps1 "$stage/pacote/programa/frente-janela.ps1"
install -m 644 scripts/windows/proteger-estado.ps1 "$stage/pacote/programa/proteger-estado.ps1"
# «Tentar de novo» executa este arquivo com -File, já na pasta do programa.
install -m 644 scripts/windows/baixar-navegador.ps1 "$stage/pacote/programa/baixar-navegador.ps1"
install -m 644 scripts/windows/vidro.json "$stage/pacote/programa/vidro.json"
install -m 644 scripts/windows/baixar-vidro.ps1 "$stage/pacote/programa/baixar-vidro.ps1"
printf '%s\n' "$version" > "$stage/pacote/programa/versao.txt"
# Componente de navegador (scripts/build-navegador.sh), ao lado do agente em programa/navegador/.
browser="${TCF_NAVEGADOR_COMPILADO:-$repo/dist/navegador}/servidor"
if [[ -f "$browser/index.js" && -f "$browser/daemon.js" && -d "$browser/node_modules/playwright-core" ]]; then
  mkdir -p "$stage/pacote/programa/navegador"
  cp -r "$browser/index.js" "$browser/daemon.js" "$browser/node_modules" "$stage/pacote/programa/navegador/"
  chmod -R u=rwX,go=rX "$stage/pacote/programa/navegador"
  install -m 644 "$browser/LICENSE-browsermcp" "$stage/pacote/programa/LICENSE-navegador-browsermcp"
  install -m 644 "$repo/navegador/LEIA-ME.md" "$stage/pacote/programa/LEIA-ME-navegador.md"
  install -m 644 "$browser/node_modules/playwright-core/LICENSE" "$stage/pacote/programa/LICENSE-playwright-core"
  install -m 644 "$browser/node_modules/playwright-core/ThirdPartyNotices.txt" "$stage/pacote/programa/NOTICES-playwright-core.txt"
  echo 'Pacote com o componente de navegador.'
  # A extensão (a mesma da loja), para o navegador do TCF Raio abrir já com ela («Primeiros passos»).
  extension="${TCF_NAVEGADOR_COMPILADO:-$repo/dist/navegador}/extensao"
  if [[ -f "$extension/manifest.json" ]]; then
    cp -r "$extension" "$stage/pacote/programa/navegador-extensao"
    chmod -R u=rwX,go=rX "$stage/pacote/programa/navegador-extensao"
    echo 'Pacote com a extensão do navegador.'
  fi
elif [[ ${TCF_SEM_NAVEGADOR:-} == 1 ]]; then
  version="$version~semnavegador"
  echo "Pacote de laboratório SEM o componente de navegador (versão $version): não publique."
else
  echo 'Falta o componente de navegador: rode scripts/build-navegador.sh antes. (Para um pacote de laboratório sem ele, TCF_SEM_NAVEGADOR=1.)' >&2
  exit 1
fi
install -m 644 scripts/windows/instalar.ps1 scripts/windows/desinstalar.ps1 scripts/windows/LEIA-ME.txt scripts/windows/seguranca-instalacao.ps1 "$stage/pacote/"
printf '%s\n' "$origin" > "$stage/pacote/programa/origin"
: > "$stage/pacote/programa/experimental-windows"
# PS5.1 interpreta UTF-8 sem BOM como ANSI. Empacota scripts e texto com BOM + CRLF.
node --input-type=module - "$stage/pacote" <<'TEXT'
import{readFileSync,writeFileSync}from'node:fs';import{join}from'node:path';
for(const name of ['instalar.ps1','desinstalar.ps1','seguranca-instalacao.ps1','programa/sistema-windows.ps1','programa/agente-proteger-estado.ps1','programa/frente-janela.ps1','programa/proteger-estado.ps1','programa/baixar-navegador.ps1','programa/baixar-vidro.ps1','LEIA-ME.txt']) { const file=join(process.argv[2],name); writeFileSync(file,'\ufeff'+readFileSync(file,'utf8').replace(/^\ufeff/,'').replace(/\r?\n/g,'\r\n')); }
TEXT
outdir=${TCF_WINDOWS_OUTDIR:-"$repo/dist/windows"}
mkdir -p "$outdir"
outdir=$(cd "$outdir" && pwd)
name=tcf-raio-windows-experimental-$version.zip
(cd "$stage/pacote" && zip -q -r "$stage/$name" .)
install -m 644 "$stage/$name" "$outdir/$name"
(cd "$outdir" && sha256sum "$name" > "$name.sha256")
printf 'Pacote Windows EXPERIMENTAL: %s/%s\n' "$outdir" "$name"
