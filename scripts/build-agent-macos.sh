#!/bin/bash
# Build offline experimental. O operador fornece Node oficial e SHASUMS locais.
set -euo pipefail
umask 022
repo=$(cd "$(dirname "$0")/.." && pwd)
[[ $# -ge 1 && $# -le 2 ]] || { echo 'Uso: build-agent-macos.sh <darwin-x64|darwin-arm64> [pasta-saida]' >&2; exit 1; }
case "$1" in darwin-x64) arch=x64 ;; darwin-arm64) arch=arm64 ;; *) echo 'Arquitetura inválida: use darwin-x64 ou darwin-arm64.' >&2; exit 1 ;; esac
out=${2:-"$repo/dist"}
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
origin=${TCF_DESKTOP_AUTH_ORIGIN:-}
if ! node -e 'try{const v=process.argv[1],u=new URL(v);if(u.protocol!=="https:"||u.origin!==v)process.exit(1)}catch{process.exit(1)}' "$origin"; then
  echo 'Defina TCF_DESKTOP_AUTH_ORIGIN como origem HTTPS sem barra final.' >&2; exit 1
fi
node_version=$(tr -d '\r\n' <"$repo/.nvmrc")
[[ $node_version == 22.* && $(node -p 'process.versions.node.split(".")[0]') == 22 ]] || { echo 'Use Node 22 e .nvmrc fixado em 22.x.' >&2; exit 1; }
input=${TCF_NODE_MACOS_TARBALL:-}
sums=${TCF_NODE_SHASUMS:-}
[[ -f $input && -f $sums ]] || { echo 'Forneça TCF_NODE_MACOS_TARBALL e TCF_NODE_SHASUMS locais; nenhum download será feito.' >&2; exit 1; }
input=$(cd "$(dirname "$input")" && pwd)/$(basename "$input")
sums=$(cd "$(dirname "$sums")" && pwd)/$(basename "$sums")
runtime="node-v$node_version-darwin-$arch"
node --input-type=module - "$input" "$sums" "$runtime.tar.gz" <<'VERIFICAR'
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';
const [arquivo,somas,nome]=process.argv.slice(2);
const linhas=readFileSync(somas,'utf8').split(/\r?\n/).map(l=>l.match(/^([a-f\d]{64})[ \t]+\*?(.+)$/i)).filter(m=>m?.[2]===nome);
if(basename(arquivo)!==nome || linhas.length!==1 || createHash('sha256').update(readFileSync(arquivo)).digest('hex')!==linhas[0][1].toLowerCase()) {
  console.error('SHA-256 inválido: nome, versão, arquitetura ou SHASUMS ausente/divergente/duplicado.');process.exit(1);
}
VERIFICAR
[[ -x "$repo/node_modules/.bin/esbuild" ]] || { echo 'Falta esbuild local; nenhum pacote será instalado.' >&2; exit 1; }
stage=$(mktemp -d)
stage=$(cd "$stage" && pwd -P)
trap 'rm -rf -- "$stage"' EXIT
pkg="$stage/TCF Raio"
lib="$pkg/programa"
mkdir -p "$lib" "$pkg/TCF Raio.app/Contents/MacOS" "$pkg/TCF Raio.app/Contents/Resources"
# Extração só por stdout de membros exatos: nenhum caminho do tarball é extraído.
tar -tzf "$input" >"$stage/membros.txt"
node --input-type=module - "$stage/membros.txt" "$runtime" <<'MEMBROS'
import{readFileSync}from'node:fs';
const [lista,raiz]=process.argv.slice(2),membros=readFileSync(lista,'utf8').trimEnd().split('\n');
for(const nome of ['bin/node','LICENSE'])if(membros.filter(m=>m===`${raiz}/${nome}`).length!==1)throw Error('Membro oficial ausente ou duplicado: '+nome);
MEMBROS
tar -xOzf "$input" "$runtime/bin/node" >"$lib/node"
tar -xOzf "$input" "$runtime/LICENSE" >"$lib/LICENSE-node"
node --input-type=module - "$lib/node" "$arch" <<'MACHO'
import{readFileSync}from'node:fs';
const [arquivo,arch]=process.argv.slice(2),b=readFileSync(arquivo),cpu=arch==='x64'?0x01000007:0x0100000c;
function fino(inicio,tamanho) {
  return tamanho>=32 && inicio>=0 && inicio+tamanho<=b.length && b.readUInt32LE(inicio)===0xfeedfacf && b.readUInt32LE(inicio+4)===cpu;
}
let ok=fino(0,b.length);
if(!ok && b.length>=8) {
  const magic=b.readUInt32BE(0),fat64=magic===0xcafebabf || magic===0xbfbafeca;
  const fat=magic===0xcafebabe || magic===0xbebafeca || fat64;
  if(fat) {
    const le=magic===0xbebafeca||magic===0xbfbafeca;
    const u32=p=>le?b.readUInt32LE(p):b.readUInt32BE(p);
    const u64=p=>Number(le?b.readBigUInt64LE(p):b.readBigUInt64BE(p));
    const n=u32(4),passo=fat64?32:20;
    if(n>0 && n<=64 && 8+n*passo<=b.length)for(let i=0;i<n;i++) {
      const p=8+i*passo;
      const inicio=fat64?u64(p+8):u32(p+8), tamanho=fat64?u64(p+16):u32(p+12);
      if(u32(p)===cpu && Number.isSafeInteger(inicio) && Number.isSafeInteger(tamanho) && fino(inicio,tamanho))ok=true;
    }
  }
}
if(!ok){console.error('Runtime deve ser Mach-O da arquitetura '+arch+' (ELF e fat sem fatia válida recusados).');process.exit(1)}
MACHO
chmod 755 "$lib/node"
cd "$repo"
version=$(node --input-type=module -e 'import{readFileSync}from"node:fs";const v=readFileSync("apps/agent/agent.mjs","utf8").match(/^export const VERSION = "(\d+\.\d+\.\d+)";/m)?.[1];if(!v)process.exit(1);console.log(v)')
app_version=$version
banner='import { createRequire as __tcfCriarRequire } from "node:module";const require=__tcfCriarRequire(import.meta.url);'
node_modules/.bin/esbuild apps/agent/desktop.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$lib/desktop.mjs" --banner:js="$banner" --external:bufferutil --external:utf-8-validate
node_modules/.bin/esbuild apps/agent/processo-executor.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$lib/processo-executor.mjs"
node_modules/.bin/esbuild apps/agent/codigo-worker.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$lib/codigo-worker.mjs" --banner:js="$banner"
node_modules/.bin/esbuild apps/agent/navegador-nativo.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$lib/navegador-nativo.mjs"
node_modules/.bin/esbuild apps/agent/planilha-cli.mjs --bundle --platform=node --target=node22 --format=esm --outfile="$lib/planilha-cli.mjs" --banner:js="$banner"
for modulo in desktop processo-executor codigo-worker navegador-nativo planilha-cli; do
  node --check "$lib/$modulo.mjs"
done
install -m 755 scripts/macos/tcf-mac "$lib/tcf-mac"
install -m 644 node_modules/fflate/LICENSE "$lib/LICENSE-fflate"
install -m 644 node_modules/@xmldom/xmldom/LICENSE "$lib/LICENSE-xmldom"
install -m 644 node_modules/ws/LICENSE "$lib/LICENSE-ws"
install -m 644 node_modules/jose/LICENSE.md "$lib/LICENSE-jose"
install -m 644 apps/web/public/fontes/OFL-Geist.txt "$lib/OFL-Geist.txt"
install -m 644 apps/web/public/fontes/geist-latin.woff2 "$lib/geist-latin.woff2"
install -m 644 apps/web/public/logo.png "$lib/logo.png"
install -m 644 apps/web/public/icone-chatgpt.png "$lib/icone-chatgpt.png"
install -m 644 apps/web/public/logo.png "$pkg/TCF Raio.app/Contents/Resources/logo.png"
# Janela de vidro (a mesma do Windows): o programa da janela e o manifesto do runtime oficial.
# O instalador baixa o zip e não altera o Electron.app — a assinatura original continua válida.
mkdir -p "$lib/janela-vidro"
install -m 644 "$repo/apps/agent/janela-vidro/painel.cjs" "$repo/apps/agent/janela-vidro/preload.cjs" "$lib/janela-vidro/"
install -m 644 "$repo/scripts/macos/vidro.json" "$lib/vidro.json"
browser="${TCF_NAVEGADOR_COMPILADO:-$repo/dist/navegador}"
if [[ ${TCF_SEM_NAVEGADOR:-} == 1 ]]; then
  version="$version~semnavegador"
  echo 'Variante de laboratório sem componente de navegador; não publique.'
elif [[ -f "$browser/servidor/index.js" && -f "$browser/servidor/daemon.js" && -d "$browser/servidor/node_modules/playwright-core" && -f "$browser/extensao/manifest.json" ]]; then
  mkdir -p "$lib/navegador"
  cp -R "$browser/servidor/index.js" "$browser/servidor/daemon.js" "$browser/servidor/node_modules" "$lib/navegador/"
  cp -R "$browser/extensao" "$lib/navegador-extensao"
  chmod -R u=rwX,go=rX "$lib/navegador" "$lib/navegador-extensao"
  install -m 644 "$browser/servidor/LICENSE-browsermcp" "$lib/LICENSE-navegador-browsermcp"
  install -m 644 "$browser/servidor/LEIA-ME-navegador.md" "$lib/LEIA-ME-navegador.md"
  install -m 644 "$browser/servidor/node_modules/playwright-core/LICENSE" "$lib/LICENSE-playwright-core"
  install -m 644 "$browser/servidor/node_modules/playwright-core/ThirdPartyNotices.txt" "$lib/NOTICES-playwright-core.txt"
else
  echo 'Falta o componente de navegador e extensão: compile antes, ou use TCF_SEM_NAVEGADOR=1 para laboratório.' >&2; exit 1
fi
printf '%s\n' "$origin" >"$lib/origin"
for script in instalar.sh desinstalar.sh; do
  install -m 755 "scripts/macos/$script" "$pkg/$script"
  install -m 755 "scripts/macos/$script" "$lib/$script"
done
for script in tcf-raio-agent tcf-raio-navegador-nativo; do install -m 755 "scripts/macos/$script" "$lib/$script"; done
install -m 755 scripts/macos/tcf-raio-agent "$pkg/TCF Raio.app/Contents/MacOS/tcf-raio-agent"
install -m 644 scripts/macos/LEIA-ME.txt "$pkg/LEIA-ME.txt"
node --input-type=module - "$lib" "$pkg" "$arch" "$version" "$app_version" "$node_version" <<'MODELOS'
import{readFileSync,writeFileSync}from'node:fs';
import{join}from'node:path';
const [lib,pkg,arquitetura,versao,appVersao,node]=process.argv.slice(2);
writeFileSync(join(lib,'pacote-macos.json'),JSON.stringify({arquitetura,versao,node,minimo:'12.0'})+'\n');
writeFileSync(join(pkg,'TCF Raio.app/Contents/Info.plist'),readFileSync('scripts/macos/Info.plist','utf8').replaceAll('@VERSAO@',appVersao));
// O modelo incluído também é um plist válido; o instalador usa os marcadores para caminhos absolutos.
writeFileSync(join(lib,'br.com.tcfraio.agente.plist'),readFileSync('scripts/macos/br.com.tcfraio.agente.plist','utf8').replaceAll('@RUN_AT_LOAD@','<true/>'));
const fonte=readFileSync('apps/agent/navegador-nativo.mjs','utf8');
const origens=JSON.parse(fonte.match(/export const ORIGENS_PERMITIDAS = (\[[^;]+\]);/)[1]);
writeFileSync(join(lib,'br.com.tcfraio.navegador.json'),JSON.stringify({name:'br.com.tcfraio.navegador',description:'TCF Raio: auxiliar da extensão',path:'@INVOLUCRO@',type:'stdio',allowed_origins:origens},null,2)+'\n');
MODELOS
# O runtime oficial NÃO recebe codesign -s -: preserva sua assinatura original.
# Futuro Developer ID/notarização deve assinar apenas a aplicação própria no macOS.
name="TCF-Raio-$version-darwin-$arch-experimental"
mkdir -p "$out"
node --input-type=module - "$stage" "$out/MANIFESTO-$name.txt" <<'MANIFESTO'
import{readFileSync,readdirSync,realpathSync,writeFileSync,lstatSync}from'node:fs';
import{join,relative,sep}from'node:path';import{createHash}from'node:crypto';
const [base,saida]=process.argv.slice(2),linhas=[];
function andar(pasta){for(const nome of readdirSync(pasta).sort()){
  const arquivo=join(pasta,nome),s=lstatSync(arquivo);
  if(s.isDirectory())andar(arquivo);
  else {
    const real=realpathSync(arquivo);
    if(!real.startsWith(base+sep))throw Error('Link fora do pacote: '+arquivo);
    if(!s.isFile()&&!s.isSymbolicLink())throw Error('Tipo de arquivo recusado: '+arquivo);
    linhas.push(createHash('sha256').update(readFileSync(arquivo)).digest('hex')+'  '+relative(base,arquivo));
  }
}}
andar(join(base,'TCF Raio'));writeFileSync(saida,linhas.join('\n')+'\n');
MANIFESTO
tar -czf "$out/$name.tar.gz" -C "$stage" 'TCF Raio'
node --input-type=module - "$out/$name.tar.gz" <<'SOMA'
import{readFileSync,writeFileSync}from'node:fs';import{basename}from'node:path';import{createHash}from'node:crypto';
const arquivo=process.argv[2];writeFileSync(arquivo+'.sha256',createHash('sha256').update(readFileSync(arquivo)).digest('hex')+'  '+basename(arquivo)+'\n');
SOMA
echo "Pacote experimental: $out/$name.tar.gz"
