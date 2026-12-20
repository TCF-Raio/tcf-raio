#!/bin/bash
# Compila o componente de navegador do TCF Raio a partir do Browser MCP (Apache-2.0),
# no commit fixado em navegador/ORIGEM, com as mudanças de navegador/tcf.patch.
# Saída (dist/navegador):
#   extensao/                 sabor desktop: a extensão que os pacotes levam para o navegador do
#                             TCF Raio (com a `key` do ID fixo e a ligação por arquivo do programa)
#   tcf-raio-navegador-loja.zip   sabor loja (TCF_STORE_BUILD=1), para a Chrome Web Store: sem `key`,
#                             sem a ligação por arquivo do programa e sem a concessão da configuração
#   servidor/                 o que o pacote do agente leva (index.js, daemon.js, playwright-core)
# Uso: scripts/build-navegador.sh [pasta de saída]
# Precisa de git, Node 24 (NODE24=/caminho/do/bin, ou ~/.nvm/versions/node/v24.*) e rede
# na primeira vez. O Node 24 só compila: o servidor roda no Node 22 do agente.
set -euo pipefail
umask 022
repo=$(cd "$(dirname "$0")/.." && pwd)
# Caminhos absolutos sem resolver links: a saída é trocada pelo nome dado, nunca pelo
# lugar para onde um link aponte.
absolute() { case $1 in /*) printf '%s' "$1" ;; *) printf '%s/%s' "$PWD" "$1" ;; esac; }
out=$(absolute "${1:-"$repo/dist/navegador"}")
src=$(absolute "${TCF_NAVEGADOR_FONTE:-"$repo/dist/navegador-fonte"}")
out=${out%/}
if [[ -L $out ]]; then
  echo "Recusado: a saída $out é um link. Dê uma pasta de verdade." >&2
  exit 1
fi
mkdir -p "$(dirname "$out")"
read -r origin commit <"$repo/navegador/ORIGEM"
node24=${NODE24:-$(ls -d "$HOME"/.nvm/versions/node/v24.*/bin 2>/dev/null | sort -V | tail -1)}
[[ -x "$node24/node" ]] || { echo 'É necessário o Node 24 para compilar (defina NODE24=/caminho/do/bin).' >&2; exit 1; }
esbuild="$repo/node_modules/.bin/esbuild"
[[ -x "$esbuild" ]] || { echo 'Rode npm ci na raiz do repositório.' >&2; exit 1; }

# A pasta da fonte é deste script: ele desfaz tudo o que houver nela a cada build. Só
# mexe numa pasta que ele mesmo criou (marca em .git/tcf-build), nunca num checkout seu.
if [[ ! -e "$src" ]]; then
  git clone --quiet "$origin" "$src"
  : >"$src/.git/tcf-build"
elif [[ ! -f "$src/.git/tcf-build" ]]; then
  echo "Recusado: $src não foi criada por este script (ele descartaria as alterações que houver nela). Aponte TCF_NAVEGADOR_FONTE para uma pasta nova." >&2
  exit 1
fi
git -C "$src" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$src" fetch --quiet origin
# Fonte sempre igual à origem fixada mais o patch do TCF: nada do que sobrou de outro build entra.
git -C "$src" checkout --quiet --force --detach "$commit"
git -C "$src" clean --quiet -fd -e node_modules
git -C "$src" apply --whitespace=nowarn "$repo/navegador/tcf.patch"
install -m 644 "$repo/apps/web/public/logo.png" "$src/apps/extension/src/assets/logo.png"

(
  cd "$src"
  export PATH="$node24:$PATH"
  # O primeiro build é o sabor desktop (o dos pacotes), mesmo que o ambiente traga a variável.
  unset TCF_STORE_BUILD
  corepack enable >/dev/null 2>&1 || true
  pnpm install --frozen-lockfile >/dev/null
  pnpm typecheck >/dev/null
  pnpm build >/dev/null
)

# Monta numa pasta ao lado e só troca a saída no fim: um build que falha no meio não
# deixa a saída anterior pela metade.
final=$out
out=$(mktemp -d "$final.montando.XXXXXX")
trap 'rm -rf -- "$out"' EXIT
mkdir -p "$out/servidor/node_modules"
cp -r "$src/apps/extension/.output/chrome-mv3" "$out/extensao"
# Apache-2.0, seção 4: a licença e o aviso de que é uma versão modificada vão dentro da extensão.
install -m 644 "$repo/navegador/LICENSE" "$out/extensao/LICENSE"
install -m 644 "$repo/apps/web/public/fontes/OFL-Geist.txt" "$out/extensao/OFL-Geist.txt"
cat >"$out/extensao/AVISO.txt" <<'AVISO'
TCF Raio Navegador
Versao modificada do Browser MCP (https://github.com/BrowserMCP/mcp), licenca Apache-2.0 (arquivo LICENSE).
Modificado pelo TCF Raio: nome, marca, identidade da extensao, portas locais, regras de abas e de arquivos.
Nao e o Browser MCP oficial nem e endossado por ele.
AVISO
# Chrome Web Store: o SABOR LOJA, compilado de novo com TCF_STORE_BUILD=1 (até a 2.2.6 o ZIP saía
# do sabor desktop só sem a `key`; docs/X1 já avisava). Sem `key` (a loja dá o ID dela), sem a
# ligação por arquivo do programa (tcf-programa.json, programPaired) e sem a concessão da
# configuração automática, que só existem no navegador do TCF Raio.
(
  cd "$src"
  export PATH="$node24:$PATH"
  TCF_STORE_BUILD=1 pnpm --filter @browsermcp/extension build >/dev/null
)
store=$(mktemp -d)
cp -r "$src/apps/extension/.output/chrome-mv3/." "$store/"
install -m 644 "$out/extensao/LICENSE" "$out/extensao/OFL-Geist.txt" "$out/extensao/AVISO.txt" "$store/"
# Confere os dois sabores antes de montar: o pacote leva a `key`; a loja, nada do programa.
node -e '
  const fs = require("node:fs"), path = require("node:path");
  const [desktop, loja] = process.argv.slice(1);
  const manifesto = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const codigo = (dir) => fs.readdirSync(dir, { recursive: true }).filter((n) => n.endsWith(".js"))
    .map((n) => fs.readFileSync(path.join(dir, n), "utf8")).join("\n");
  const erros = [];
  if (!manifesto(desktop).key) erros.push("sabor desktop sem key");
  if ("key" in manifesto(loja)) erros.push("sabor loja com key");
  if (manifesto(loja).version !== manifesto(desktop).version) erros.push("versões diferentes");
  for (const marca of ["tcf-programa.json", "tcf-configuracao.json", "programPaired", "configurationSiteGrantV1"])
    if (codigo(loja).includes(marca)) erros.push("sabor loja cita " + marca);
  if (fs.existsSync(path.join(loja, "tcf-programa.json"))) erros.push("tcf-programa.json no sabor loja");
  if (erros.length) { console.error("Sabores da extensão inválidos: " + erros.join("; ")); process.exit(1); }
' "$out/extensao" "$store"
(cd "$store" && find . -type f | LC_ALL=C sort | zip -q -X -@ "$out/tcf-raio-navegador-loja.zip")
rm -rf -- "$store"
# A extensão carregada da pasta (navegador do TCF Raio) leva um 4º número de versão tirado do
# conteúdo: o Chromium guarda o código antigo da extensão enquanto a versão não muda, e sem isso
# uma atualização do TCF Raio continuaria rodando a extensão velha. (O zip da loja fica com a
# versão limpa: lá quem sobe a versão é o envio.)
"$node24/node" -e '
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const dir = process.argv[1], file = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const hash = crypto.createHash("sha256");
  const walk = (d) => fs.readdirSync(d).sort().forEach((n) => {
    const f = path.join(d, n);
    if (fs.statSync(f).isDirectory()) return walk(f);
    hash.update(path.relative(dir, f) + "\0").update(fs.readFileSync(f)).update("\0");
  });
  walk(dir);
  const base = String(manifest.version).split(".").slice(0, 3);
  while (base.length < 3) base.push("0");
  manifest.version = base.join(".") + "." + ((parseInt(hash.digest("hex").slice(0, 8), 16) % 65000) + 1);
  fs.writeFileSync(file, JSON.stringify(manifest));
' "$out/extensao"
# A raiz relativa dos módulos deve coincidir com a usada no pacote instalado.
(
cd "$src"
for entry in index daemon; do
  "$esbuild" "$src/packages/mcp/dist/$entry.js" --bundle --platform=node --target=node22 --format=esm \
    --outfile="$out/servidor/$entry.js" --log-level=warning \
    --banner:js='import { createRequire as __tcfRequire } from "node:module";const require=__tcfRequire(import.meta.url);' \
    --external:bufferutil --external:utf-8-validate --external:playwright-core
done
)
# O playwright-core não aceita ser empacotado num arquivo só (procura a própria pasta): vai ao lado.
core=$(readlink -f "$src/packages/mcp/node_modules/playwright-core")
cp -rL "$core" "$out/servidor/node_modules/playwright-core"
rm -rf "$out/servidor/node_modules/playwright-core/node_modules" "$out/servidor/node_modules/playwright-core/types"
install -m 644 "$repo/navegador/LICENSE" "$out/servidor/LICENSE-browsermcp"
install -m 644 "$repo/navegador/LEIA-ME.md" "$out/servidor/LEIA-ME-navegador.md"
node -e '
  const m = require(process.argv[1] + "/extensao/manifest.json");
  console.log("Extensão: " + m.name + " " + m.version + " (pacotes); ZIP da loja: sabor loja");
' "$out"
chmod -R u=rwX,go=rX "$out"
# Troca por renomeação: a saída anterior só é apagada depois de a nova estar no lugar.
# A saída anterior vai para dentro de uma pasta nova e vazia criada agora (nunca para um
# nome que já pudesse existir), e só essa pasta é apagada.
old=
if [[ -e $final ]]; then
  old=$(mktemp -d "$final.anterior.XXXXXX")
  mv -- "$final" "$old/saida"
fi
mv -- "$out" "$final"
trap - EXIT
[[ -z $old ]] || rm -rf -- "$old"
echo "Componente de navegador em $final"
