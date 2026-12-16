// Documentação local (fase 6, lote 4). Só o que já está instalado no projeto.
// Este módulo não abre arquivo, não fala com a rede e não sobe interpretador:
// quem chama injeta a leitura já guardada.
import { dirname, join, relative, sep } from "node:path";

export class OrcamentoDocumentacao extends Error {
  constructor(message = "orçamento de documentação") {
    super(message);
    this.name = "OrcamentoDocumentacao";
    this.orcamento = true;
  }
}

const ROTULO_ORDEM = Object.freeze({
  readme: 0,
  docs: 1,
  assinatura: 2,
  docstring: 3,
  metadata: 4,
});
const PROFUNDIDADE_MAX = 8;
const TIPOS_DEPENDENCIA = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function pep503(nome) {
  return String(nome ?? "").toLowerCase().replace(/[-_.]+/g, "-");
}

function cortar(texto, max) {
  const s = String(texto ?? "");
  if (s.length <= max) return s;
  let fim = max;
  const c = s.charCodeAt(fim - 1);
  if (c >= 0xd800 && c <= 0xdbff) fim -= 1;
  return s.slice(0, Math.max(0, fim));
}

function linhaDe(texto, indice) {
  let n = 1;
  const ate = Math.max(0, Math.min(indice, texto.length));
  for (let i = 0; i < ate; i++) if (texto[i] === "\n") n++;
  return n;
}

function casaTexto(texto, topico) {
  return String(texto ?? "").toLowerCase().includes(topico);
}

function desquote(valor) {
  const t = String(valor ?? "").trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

function limparVersaoPnpm(valor) {
  const s = desquote(valor);
  const i = s.indexOf("(");
  return (i === -1 ? s : s.slice(0, i)).trim();
}

function normalizarChaveLock(chave) {
  let s = String(chave ?? "").replaceAll("\\", "/");
  if (s.startsWith("./")) s = s.slice(2);
  if (s.startsWith("/")) s = s.slice(1);
  return s;
}

function emNodeModules(dir) {
  return String(dir).split(sep).includes("node_modules");
}

function ancestrais(dir, ctx) {
  const saida = [];
  const vistos = new Set();
  let cur = dir;
  while (cur && (ctx.mesmo(cur, ctx.rootReal) || ctx.dentro(cur, ctx.rootReal))) {
    if (vistos.has(cur)) break;
    vistos.add(cur);
    saida.push(cur);
    if (ctx.mesmo(cur, ctx.rootReal)) break;
    const pai = dirname(cur);
    if (!pai || ctx.mesmo(pai, cur)) break;
    cur = pai;
  }
  return saida;
}

function relPosix(de, para) {
  const r = relative(de, para).split(sep).join("/");
  if (!r || r === "." || r.startsWith("..") || r.startsWith("/") || r.split("/").includes("..")) return "";
  return r;
}

export function secoesMarkdown(texto) {
  const semBom = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  const linhas = semBom.split(/\r?\n/);
  const secoes = [];
  let ini = 0;
  let titulo = "";
  const fechar = (fimExclusivo) => {
    const bloco = linhas.slice(ini, fimExclusivo);
    const corpo = bloco.join("\n");
    if (!titulo && corpo.trim() === "") return;
    const fim = Math.max(ini + 1, fimExclusivo);
    secoes.push({ titulo, inicio: ini + 1, fim, texto: corpo });
  };
  for (let i = 0; i < linhas.length; i++) {
    const m = /^(#{1,6})[ \t]+(.+?)\s*#*\s*$/.exec(linhas[i]);
    if (!m) continue;
    fechar(i);
    ini = i;
    titulo = m[2].trim();
  }
  fechar(linhas.length);
  return secoes;
}

function prioridadeTexto(titulo, corpo, topico) {
  const t = String(titulo ?? "").trim().toLowerCase();
  if (t && t === topico) return 0;
  if (t && t.includes(topico)) return 1;
  if (casaTexto(corpo, topico)) return 2;
  return -1;
}

function empurrar(estado, ctx, item) {
  if (estado.itens.length >= ctx.maxItens) {
    estado.parcial = true;
    estado.tetoItens = true;
    return false;
  }
  estado.itens.push(item);
  return true;
}

function adicionarSecoes(estado, ctx, { texto, fonte, rotulo, deslocamento = 0 }) {
  if (estado.tetoItens) return;
  for (const secao of secoesMarkdown(texto)) {
    const prio = prioridadeTexto(secao.titulo, secao.texto, ctx.topico);
    if (prio < 0) continue;
    const ok = empurrar(estado, ctx, {
      prio,
      rotulo,
      fonte,
      secao: secao.titulo,
      simbolo: "",
      inicio: { linha: secao.inicio + deslocamento },
      fim: { linha: secao.fim + deslocamento },
      trecho: cortar(secao.texto, ctx.trechoChars),
    });
    if (!ok) return;
  }
}

function chaveExataNodeModules(norm, nome) {
  const alvo = "node_modules/" + nome;
  return norm === alvo || norm.endsWith("/" + alvo);
}

function paiDaChave(norm, nome) {
  const alvo = "node_modules/" + nome;
  if (norm === alvo) return "";
  const sufixo = "/" + alvo;
  if (norm.endsWith(sufixo)) return norm.slice(0, -sufixo.length);
  return null;
}

function escolherPorPrefixo(candidatos, relConsumidor) {
  const rel = normalizarChaveLock(relConsumidor);
  let melhor = null;
  let melhorLen = -1;
  for (const c of candidatos) {
    if (typeof c.version !== "string" || !c.version) continue;
    const pai = c.pai;
    const casa = pai === "" || rel === pai || rel.startsWith(pai + "/");
    if (!casa) continue;
    if (pai.length > melhorLen) {
      melhor = c.version;
      melhorLen = pai.length;
    }
  }
  return melhor;
}

export function versaoPackageLock(texto, { nome, relInstalado, relConsumidor }) {
  let json;
  try {
    json = JSON.parse(texto);
  } catch {
    return null;
  }
  const packages = json && json.packages;
  if (packages && typeof packages === "object") {
    const exata = normalizarChaveLock(relInstalado);
    if (exata && Object.prototype.hasOwnProperty.call(packages, exata)) {
      const v = packages[exata] && packages[exata].version;
      if (typeof v === "string" && v) return v;
    }
    const candidatos = [];
    for (const [chave, val] of Object.entries(packages)) {
      const norm = normalizarChaveLock(chave);
      if (!chaveExataNodeModules(norm, nome)) continue;
      const pai = paiDaChave(norm, nome);
      if (pai == null) continue;
      candidatos.push({ pai, version: val && val.version });
    }
    const escolhida = escolherPorPrefixo(candidatos, relConsumidor);
    if (escolhida) return escolhida;
  } else if (json && json.dependencies && typeof json.dependencies === "object") {
    const candidatos = [];
    const visitar = (deps, prefixo) => {
      if (!deps || typeof deps !== "object") return;
      const direto = deps[nome];
      if (direto && typeof direto.version === "string") {
        candidatos.push({ pai: prefixo, version: direto.version });
      }
      for (const [dep, info] of Object.entries(deps)) {
        if (!info || typeof info !== "object" || !info.dependencies) continue;
        const next = prefixo ? prefixo + "/node_modules/" + dep : "node_modules/" + dep;
        visitar(info.dependencies, next);
      }
    };
    visitar(json.dependencies, "");
    return escolherPorPrefixo(candidatos, relConsumidor);
  }
  return null;
}

function escolherImporter(mapa, relConsumidor) {
  const rel = normalizarChaveLock(relConsumidor);
  let melhor = null;
  let melhorLen = -1;
  for (const chave of Object.keys(mapa)) {
    const k = chave === "." ? "" : chave.replace(/\/$/, "");
    const casa = k === "" || rel === k || rel.startsWith(k + "/");
    if (!casa) continue;
    if (k.length > melhorLen) {
      melhor = chave;
      melhorLen = k.length;
    }
  }
  return melhor == null ? null : mapa[melhor];
}

export function versaoPnpm(texto, nome, relConsumidor) {
  const linhas = String(texto ?? "").split(/\r?\n/);
  let emImporters = false;
  let importer = null;
  let emDeps = false;
  let depAtual = null;
  const mapa = {};
  for (const bruta of linhas) {
    if (!bruta.trim() || bruta.trimStart().startsWith("#")) continue;
    if (bruta[0] === "\t") return null;
    let ind = 0;
    while (bruta[ind] === " ") ind++;
    const t = bruta.trim();
    if (ind === 0) {
      emImporters = t === "importers:";
      importer = null;
      emDeps = false;
      depAtual = null;
      continue;
    }
    if (!emImporters) continue;
    if (ind === 2 && t.endsWith(":")) {
      importer = desquote(t.slice(0, -1).trim());
      mapa[importer] ??= {};
      emDeps = false;
      depAtual = null;
      continue;
    }
    if (!importer) continue;
    if (ind === 4 && /^(dependencies|devDependencies|optionalDependencies):$/.test(t)) {
      emDeps = true;
      depAtual = null;
      continue;
    }
    if (ind <= 4) {
      emDeps = false;
      depAtual = null;
      continue;
    }
    if (!emDeps) continue;
    if (ind === 6) {
      const m = /^("[^"]+"|'[^']+'|[^:]+):\s*(.*)$/.exec(t);
      if (!m) continue;
      const dep = desquote(m[1].trim());
      const resto = m[2].trim();
      if (resto) {
        mapa[importer][dep] = limparVersaoPnpm(resto);
        depAtual = null;
      } else {
        depAtual = dep;
      }
      continue;
    }
    if (ind >= 8 && depAtual && /^version:/.test(t)) {
      mapa[importer][depAtual] = limparVersaoPnpm(t.slice("version:".length));
    }
  }
  const deps = escolherImporter(mapa, relConsumidor);
  if (!deps) return null;
  return deps[nome] ?? null;
}

function specYarn(linha, nome) {
  let s = linha.trim();
  if (!s.endsWith(":")) return null;
  s = desquote(s.slice(0, -1).trim());
  const prefixo = nome + "@";
  if (!s.startsWith(prefixo)) return null;
  const spec = s.slice(prefixo.length);
  return spec || null;
}

export function versaoYarn(texto, nome, specifier) {
  const linhas = String(texto ?? "").split(/\r?\n/);
  const achados = [];
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (!linha || linha[0] === " " || linha[0] === "\t" || linha[0] === "#") continue;
    const spec = specYarn(linha, nome);
    if (spec == null) continue;
    let versao = null;
    for (let j = i + 1; j < linhas.length; j++) {
      const l = linhas[j];
      if (!l.trim()) continue;
      if (l[0] !== " " && l[0] !== "\t") break;
      const m = /^\s+version:?\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(l);
      if (m) {
        versao = m[1] || m[2] || m[3];
        break;
      }
    }
    if (versao) achados.push({ spec, versao });
  }
  if (specifier) {
    const hit = achados.find((v) => v.spec === specifier || v.spec === "npm:" + specifier);
    return hit ? hit.versao : null;
  }
  const unicas = [...new Set(achados.map((v) => v.versao))];
  return unicas.length === 1 ? unicas[0] : null;
}

function mascararCodigo(texto) {
  let out = "";
  let i = 0;
  while (i < texto.length) {
    const ch = texto[i];
    const prox = texto[i + 1];
    if (ch === "/" && prox === "/") {
      out += " ";
      i++;
      while (i < texto.length && texto[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && prox === "*") {
      out += "  ";
      i += 2;
      while (i < texto.length && !(texto[i] === "*" && texto[i + 1] === "/")) {
        out += texto[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < texto.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      out += ch;
      i++;
      while (i < texto.length && texto[i] !== ch) {
        if (texto[i] === "\\") {
          out += " ";
          i++;
          if (i < texto.length) {
            out += texto[i] === "\n" ? "\n" : " ";
            i++;
          }
          continue;
        }
        if (ch !== "`" && texto[i] === "\n") break;
        out += texto[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < texto.length && texto[i] === ch) {
        out += ch;
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out.length === texto.length ? out : texto;
}

function lerPalavra(texto, i) {
  while (i < texto.length && /[\s]/.test(texto[i])) i++;
  const m = /^[A-Za-z_$][\w$]*/.exec(texto.slice(i));
  if (!m) return null;
  return { palavra: m[0], fim: i + m[0].length };
}

function fimDeclaracao(texto, inicio) {
  let i = inicio;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let viuChave = false;
  while (i < texto.length) {
    const ch = texto[i];
    const prox = texto[i + 1];
    if (ch === "/" && prox === "/") {
      while (i < texto.length && texto[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && prox === "*") {
      i += 2;
      while (i < texto.length && !(texto[i] === "*" && texto[i + 1] === "/")) i++;
      i = Math.min(texto.length, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < texto.length && texto[i] !== q) {
        if (texto[i] === "\\") i++;
        if (texto[i] === "\n") break;
        i++;
      }
      i++;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < texto.length && texto[i] !== "`") {
        if (texto[i] === "\\") {
          i += 2;
          continue;
        }
        i++;
      }
      i++;
      continue;
    }
    if (ch === "{") {
      brace++;
      viuChave = true;
      i++;
      continue;
    }
    if (ch === "}") {
      brace = Math.max(0, brace - 1);
      i++;
      if (brace === 0 && paren === 0 && bracket === 0 && viuChave) {
        while (i < texto.length && /[ \t]/.test(texto[i])) i++;
        if (texto[i] === ";") i++;
        return i;
      }
      continue;
    }
    if (ch === "(") {
      paren++;
      i++;
      continue;
    }
    if (ch === ")") {
      paren = Math.max(0, paren - 1);
      i++;
      continue;
    }
    if (ch === "[") {
      bracket++;
      i++;
      continue;
    }
    if (ch === "]") {
      bracket = Math.max(0, bracket - 1);
      i++;
      continue;
    }
    if (ch === ";" && brace === 0 && paren === 0 && bracket === 0) return i + 1;
    i++;
  }
  return texto.length;
}

function extrairAssinaturas(texto, topico) {
  const mascara = mascararCodigo(texto);
  const re = /\bexport\b/g;
  const itens = [];
  const vistos = new Set();
  const pular = new Set(["declare", "default", "abstract", "async", "readonly"]);
  const kinds = new Set(["function", "class", "interface", "type", "enum", "const", "let", "var", "namespace"]);
  let m;
  while ((m = re.exec(mascara))) {
    if (vistos.has(m.index)) continue;
    vistos.add(m.index);
    let cursor = m.index + m[0].length;
    let palavra = lerPalavra(texto, cursor);
    while (palavra && pular.has(palavra.palavra)) {
      cursor = palavra.fim;
      palavra = lerPalavra(texto, cursor);
    }
    if (!palavra || !kinds.has(palavra.palavra)) continue;
    const nome = lerPalavra(texto, palavra.fim);
    if (!nome) continue;
    if (nome.palavra === "from" || nome.palavra === "of") continue;
    const nl = nome.palavra.toLowerCase();
    let prio = -1;
    if (nl === topico) prio = 0;
    else if (nl.includes(topico)) prio = 1;
    if (prio < 0) continue;
    const fim = fimDeclaracao(texto, m.index);
    const trecho = texto.slice(m.index, fim).replace(/\s+$/, "");
    itens.push({
      prio,
      simbolo: nome.palavra,
      secao: "",
      inicio: linhaDe(texto, m.index),
      fim: linhaDe(texto, Math.max(m.index, fim - 1)),
      trecho,
    });
  }
  return itens;
}

function lerStringPython(texto, i) {
  let j = i;
  let prefs = "";
  while (prefs.length < 2 && j < texto.length && /[rRuUbBfF]/.test(texto[j])) {
    prefs += texto[j];
    j++;
  }
  let delim = "";
  if (texto.startsWith('"""', j) || texto.startsWith("'''", j)) delim = texto.slice(j, j + 3);
  else if (texto[j] === '"' || texto[j] === "'") delim = texto[j];
  else return null;
  const raw = prefs.includes("r") || prefs.includes("R");
  let k = j + delim.length;
  while (k < texto.length) {
    if (!raw && texto[k] === "\\") {
      k += 2;
      continue;
    }
    if (texto.startsWith(delim, k)) {
      const fim = k + delim.length;
      return {
        inicio: i,
        fim,
        literal: texto.slice(i, fim),
        conteudo: texto.slice(j + delim.length, k),
      };
    }
    k++;
  }
  return null;
}

function colunaDe(texto, indice) {
  let c = 0;
  for (let k = indice - 1; k >= 0 && texto[k] !== "\n"; k--) c++;
  return c;
}

function pularEspacoComentario(texto, i) {
  while (i < texto.length) {
    const ch = texto[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f") {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < texto.length && texto[i] !== "\n") i++;
      continue;
    }
    break;
  }
  return i;
}

function fimCabecalhoPy(texto, inicio) {
  let i = inicio;
  let paren = 0;
  while (i < texto.length) {
    const ch = texto[i];
    if (ch === "#") {
      while (i < texto.length && texto[i] !== "\n") i++;
      continue;
    }
    if (ch === "'" || ch === '"' || /[rRuUbBfF]/.test(ch)) {
      const s = lerStringPython(texto, i);
      if (s && colunaDe(texto, i) >= 0) {
        i = s.fim;
        continue;
      }
    }
    if (ch === "(") {
      paren++;
      i++;
      continue;
    }
    if (ch === ")") {
      paren = Math.max(0, paren - 1);
      i++;
      continue;
    }
    if (ch === ":" && paren === 0) return i + 1;
    i++;
  }
  return i;
}

function docstringModulo(texto) {
  let i = 0;
  if (texto.charCodeAt(0) === 0xfeff) i = 1;
  i = pularEspacoComentario(texto, i);
  if (texto.startsWith("#!", i)) {
    while (i < texto.length && texto[i] !== "\n") i++;
    i = pularEspacoComentario(texto, i);
  }
  if (colunaDe(texto, i) !== 0) return null;
  const s = lerStringPython(texto, i);
  if (!s) return null;
  return s;
}

function extrairDocstringsPython(texto) {
  const itens = [];
  const mod = docstringModulo(texto);
  if (mod) {
    itens.push({
      simbolo: "",
      secao: "módulo",
      nome: "",
      corpo: mod.conteudo,
      temDoc: true,
      inicio: linhaDe(texto, mod.inicio),
      fim: linhaDe(texto, Math.max(mod.inicio, mod.fim - 1)),
      trecho: mod.literal,
    });
  }
  const re = /^([ \t]*)(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z_][\w]*)/gm;
  let m;
  while ((m = re.exec(texto))) {
    const indent = m[1].length;
    const nome = m[2];
    const fimCab = fimCabecalhoPy(texto, m.index);
    const assinatura = texto.slice(m.index, fimCab).replace(/\s+$/, "");
    const depois = pularEspacoComentario(texto, fimCab);
    let doc = null;
    if (colunaDe(texto, depois) > indent) doc = lerStringPython(texto, depois);
    const temDoc = Boolean(doc);
    const fimInd = temDoc ? doc.fim : fimCab;
    const trecho = temDoc ? assinatura + "\n" + doc.literal : assinatura;
    itens.push({
      simbolo: nome,
      secao: "",
      nome,
      corpo: temDoc ? doc.conteudo : "",
      temDoc,
      inicio: linhaDe(texto, m.index),
      fim: linhaDe(texto, Math.max(m.index, fimInd - 1)),
      trecho,
    });
  }
  return itens;
}

function separarMetadata(texto) {
  const linhas = String(texto ?? "").split(/\r?\n/);
  const headers = [];
  let i = 0;
  let atual = null;
  for (; i < linhas.length; i++) {
    const linha = linhas[i];
    if (linha === "") {
      i++;
      break;
    }
    if (/^[ \t]/.test(linha) && atual) {
      atual.valor += " " + linha.trim();
      continue;
    }
    const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(linha);
    if (!m) break;
    atual = { nome: m[1].toLowerCase(), valor: m[2].trim() };
    headers.push(atual);
  }
  const mapa = {};
  for (const h of headers) if (mapa[h.nome] == null) mapa[h.nome] = h.valor;
  return {
    mapa,
    corpo: linhas.slice(i).join("\n"),
    inicioCorpo: i,
    cabecalho: linhas.slice(0, Math.max(0, i)).join("\n"),
  };
}

function fonteSegura(fonte) {
  if (typeof fonte !== "string" || !fonte) return false;
  if (fonte.startsWith("/") || fonte.startsWith("\\") || /^[A-Za-z]:/.test(fonte)) return false;
  if (fonte.split("/").some((p) => p === "" || p === "." || p === "..")) return false;
  return true;
}

async function acharLock(dirInicio, ctx) {
  for (const dir of ancestrais(dirInicio, ctx)) {
    if (emNodeModules(dir)) continue;
    for (const [nome, tipo] of [
      ["package-lock.json", "npm"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
    ]) {
      const caminho = join(dir, nome);
      if (await ctx.existeArquivo(caminho)) return { tipo, caminho, dir };
    }
  }
  return null;
}

async function specifierDoPacote(dirInicio, nome, ctx) {
  for (const dir of ancestrais(dirInicio, ctx)) {
    if (emNodeModules(dir)) continue;
    const caminho = join(dir, "package.json");
    if (!(await ctx.existeArquivo(caminho))) continue;
    const lido = await ctx.ler(caminho);
    if (!lido) continue;
    let json;
    try {
      json = JSON.parse(lido.texto);
    } catch {
      continue;
    }
    for (const campo of TIPOS_DEPENDENCIA) {
      const valor = json?.[campo]?.[nome];
      if (typeof valor === "string" && valor) return valor;
    }
  }
  return null;
}

async function versaoDoLock(lock, { nome, relInstalado, relConsumidor, dirInicio }, ctx) {
  if (lock.tipo === "yarn") {
    const specifier = await specifierDoPacote(dirInicio, nome, ctx);
    const lido = await ctx.ler(lock.caminho);
    if (!lido) return null;
    return versaoYarn(lido.texto, nome, specifier);
  }
  const lido = await ctx.ler(lock.caminho);
  if (!lido) return null;
  if (lock.tipo === "pnpm") return versaoPnpm(lido.texto, nome, relConsumidor);
  return versaoPackageLock(lido.texto, { nome, relInstalado, relConsumidor });
}

async function cruzarLock(dirInicio, dirPacote, nome, ctx, estado) {
  const lock = await acharLock(dirInicio, ctx);
  if (!lock) return;
  const relInstalado = dirPacote ? relPosix(lock.dir, dirPacote) : "";
  const relConsumidor = relPosix(lock.dir, dirInicio);
  const versao = await versaoDoLock(
    lock,
    { nome, relInstalado, relConsumidor, dirInicio },
    ctx,
  );
  if (typeof versao === "string" && versao) estado.versaoTravada = versao;
}

async function acharNode(dirInicio, nome, ctx) {
  const partes = nome.split("/");
  for (const dir of ancestrais(dirInicio, ctx)) {
    const candidato = join(dir, "node_modules", ...partes);
    const real = await ctx.diretorioLegivel(candidato);
    if (real) return real;
  }
  return null;
}

async function resolverNode(dirInicio, nome, ctx, estado) {
  const dir = await acharNode(dirInicio, nome, ctx);
  if (!dir) return false;
  await coletarNode(dir, dirInicio, nome, ctx, estado);
  return true;
}

async function coletarMarkdownPacote(dirReal, ctx, estado) {
  const lista = await ctx.listar(dirReal);
  if (!lista) return;
  if (lista.truncado) estado.parcial = true;
  for (const e of lista.entradas) {
    if (estado.tetoItens) return;
    if (e.tipo !== "arquivo" && e.tipo !== "link") continue;
    if (!/^readme(\.(md|markdown))?$/i.test(e.name)) continue;
    const lido = await ctx.ler(join(dirReal, e.name));
    if (!lido || !fonteSegura(lido.arquivoRel)) continue;
    adicionarSecoes(estado, ctx, { texto: lido.texto, fonte: lido.arquivoRel, rotulo: "readme" });
  }
  const docs = lista.entradas.find((e) => e.name.toLowerCase() === "docs" && (e.tipo === "pasta" || e.tipo === "link"));
  if (!docs || estado.tetoItens) return;
  const docsReal = await ctx.diretorioLegivel(join(dirReal, docs.name));
  if (!docsReal) return;
  const dentro = await ctx.listar(docsReal);
  if (!dentro) return;
  if (dentro.truncado) estado.parcial = true;
  for (const e of dentro.entradas) {
    if (estado.tetoItens) return;
    if (e.tipo !== "arquivo" && e.tipo !== "link") continue;
    if (!/\.(md|markdown)$/i.test(e.name)) continue;
    const lido = await ctx.ler(join(docsReal, e.name));
    if (!lido || !fonteSegura(lido.arquivoRel)) continue;
    adicionarSecoes(estado, ctx, { texto: lido.texto, fonte: lido.arquivoRel, rotulo: "docs" });
  }
}

async function caminharArquivos(dirReal, profundidade, ctx, estado, visitados, visitar) {
  if (profundidade > PROFUNDIDADE_MAX || estado.tetoItens) return;
  if (visitados.has(dirReal)) return;
  visitados.add(dirReal);
  ctx.cancelar();
  const lista = await ctx.listar(dirReal);
  if (!lista) return;
  if (lista.truncado) estado.parcial = true;
  for (const e of lista.entradas) {
    if (estado.tetoItens) return;
    if (e.name === "node_modules" || e.name === ".git" || e.name === "__pycache__" || e.name === ".venv") continue;
    const full = join(dirReal, e.name);
    if (e.tipo === "pasta" || e.tipo === "link") {
      const real = await ctx.diretorioLegivel(full);
      if (real && !visitados.has(real)) {
        await caminharArquivos(real, profundidade + 1, ctx, estado, visitados, visitar);
        if (e.tipo === "pasta") continue;
      }
    }
    if (e.tipo === "arquivo" || e.tipo === "link") await visitar(full, e.name);
  }
}

async function coletarDts(dirReal, ctx, estado) {
  await caminharArquivos(dirReal, 0, ctx, estado, new Set(), async (full, nome) => {
    const n = nome.toLowerCase();
    if (!n.endsWith(".d.ts") && !n.endsWith(".d.mts") && !n.endsWith(".d.cts")) return;
    const lido = await ctx.ler(full);
    if (!lido || !fonteSegura(lido.arquivoRel)) return;
    for (const ass of extrairAssinaturas(lido.texto, ctx.topico)) {
      const ok = empurrar(estado, ctx, {
        prio: ass.prio,
        rotulo: "assinatura",
        fonte: lido.arquivoRel,
        secao: ass.secao,
        simbolo: ass.simbolo,
        inicio: { linha: ass.inicio },
        fim: { linha: ass.fim },
        trecho: cortar(ass.trecho, ctx.trechoChars),
      });
      if (!ok) return;
    }
  });
}

async function coletarNode(dirReal, dirInicio, nome, ctx, estado) {
  estado.encontrado = true;
  const pj = await ctx.ler(join(dirReal, "package.json"));
  if (pj) {
    try {
      const json = JSON.parse(pj.texto);
      if (typeof json.name === "string" && json.name) estado.pacote = json.name;
      if (typeof json.version === "string" && json.version) estado.versaoInstalada = json.version;
    } catch {
      /* package.json ilegível não vaza o caminho; a pasta já confirmou o pacote */
    }
  }
  await cruzarLock(dirInicio, dirReal, nome, ctx, estado);
  await coletarMarkdownPacote(dirReal, ctx, estado);
  await coletarDts(dirReal, ctx, estado);
}

function versaoPython(nome) {
  const m = /^python(\d+)\.(\d+)$/.exec(nome);
  if (!m) return [-1, -1];
  return [Number(m[1]), Number(m[2])];
}

async function sitesDoVenv(venvReal, ctx, estado) {
  const sites = [];
  for (const base of ["lib", "lib64"]) {
    const real = await ctx.diretorioLegivel(join(venvReal, base));
    if (!real) continue;
    const lista = await ctx.listar(real);
    if (!lista) continue;
    if (lista.truncado) estado.parcial = true;
    const pys = lista.entradas
      .filter((e) => /^python\d+\.\d+$/.test(e.name) && (e.tipo === "pasta" || e.tipo === "link"))
      .map((e) => e.name)
      .sort((a, b) => {
        const [a1, a2] = versaoPython(a);
        const [b1, b2] = versaoPython(b);
        return b1 - a1 || b2 - a2;
      });
    for (const py of pys) {
      const sp = await ctx.diretorioLegivel(join(real, py, "site-packages"));
      if (sp) sites.push(sp);
    }
  }
  const win = await ctx.diretorioLegivel(join(venvReal, "Lib", "site-packages"));
  if (win) sites.push(win);
  return sites;
}

async function acharVenv(dirInicio, ctx) {
  for (const dir of ancestrais(dirInicio, ctx)) {
    if (emNodeModules(dir)) continue;
    for (const nome of [".venv", "venv", "env"]) {
      const real = await ctx.diretorioLegivel(join(dir, nome));
      if (real) return real;
    }
  }
  return null;
}

function nomeVersaoDoDistInfo(nomePasta) {
  const base = nomePasta.endsWith(".dist-info") ? nomePasta.slice(0, -".dist-info".length) : nomePasta;
  const idx = base.search(/-\d/);
  if (idx <= 0) return { nome: base, versao: "" };
  return { nome: base.slice(0, idx), versao: base.slice(idx + 1) };
}

function linhasUteis(texto) {
  return String(texto ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

function importsDoRecord(texto, pacote) {
  const alvo = pacote.toLowerCase();
  const nomes = [];
  let casa = false;
  for (const linha of String(texto ?? "").split(/\r?\n/)) {
    const caminho = linha.split(",")[0]?.trim() ?? "";
    if (!caminho || caminho.includes("..")) continue;
    const primeiro = caminho.split("/")[0];
    if (!primeiro || primeiro.endsWith(".dist-info")) continue;
    const base = primeiro.replace(/\.(py|pyi)$/i, "");
    if (primeiro.toLowerCase() === alvo || base.toLowerCase() === alvo) {
      casa = true;
      if (!nomes.includes(base)) nomes.push(base);
    }
  }
  return { casa, nomes };
}

async function acharDist(site, pacote, ctx, estado) {
  const lista = await ctx.listar(site);
  if (!lista) return null;
  if (lista.truncado) estado.parcial = true;
  const norm = pep503(pacote);
  const dists = lista.entradas
    .filter((e) => e.name.endsWith(".dist-info") && (e.tipo === "pasta" || e.tipo === "link"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const porNome = [];
  const outros = [];
  for (const d of dists) {
    const info = nomeVersaoDoDistInfo(d.name);
    if (pep503(info.nome) === norm) porNome.push(d);
    else outros.push(d);
  }
  const ordem = [...porNome, ...outros];
  for (const d of ordem) {
    if (estado.tetoItens) return null;
    const dir = join(site, d.name);
    const dirReal = (await ctx.diretorioLegivel(dir)) || dir;
    const porPasta = porNome.includes(d);
    let imports = [];
    let casa = porPasta;
    const top = await ctx.ler(join(dirReal, "top_level.txt"));
    if (top) {
      imports = linhasUteis(top.texto).filter((l) => /^[A-Za-z_][\w]*$/.test(l));
      if (imports.some((l) => l.toLowerCase() === pacote.toLowerCase())) casa = true;
    } else {
      const record = await ctx.ler(join(dirReal, "RECORD"));
      if (record) {
        const achado = importsDoRecord(record.texto, pacote);
        if (achado.casa) {
          casa = true;
          imports = achado.nomes;
        }
      }
    }
    if (!casa) continue;
    const meta = await ctx.ler(join(dirReal, "METADATA"));
    if (!meta || !fonteSegura(meta.arquivoRel)) continue;
    const separado = separarMetadata(meta.texto);
    const nomeMeta = separado.mapa.name || nomeVersaoDoDistInfo(d.name).nome;
    const versaoMeta = separado.mapa.version || nomeVersaoDoDistInfo(d.name).versao;
    if (porPasta && pep503(nomeMeta) !== norm && !imports.some((l) => l.toLowerCase() === pacote.toLowerCase())) {
      continue;
    }
    if (imports.length === 0) {
      const chute = pep503(nomeMeta).replace(/-/g, "_");
      imports = [chute];
    }
    return {
      nome: nomeMeta,
      versao: versaoMeta,
      imports,
      fonte: meta.arquivoRel,
      texto: meta.texto,
      separado,
    };
  }
  return null;
}

function adicionarMetadata(dist, ctx, estado) {
  const sepMeta = dist.separado;
  const prioCab = prioridadeTexto("", sepMeta.cabecalho, ctx.topico);
  if (prioCab >= 0 && sepMeta.cabecalho.trim()) {
    empurrar(estado, ctx, {
      prio: prioCab,
      rotulo: "metadata",
      fonte: dist.fonte,
      secao: "METADATA",
      simbolo: "",
      inicio: { linha: 1 },
      fim: { linha: Math.max(1, sepMeta.inicioCorpo) },
      trecho: cortar(sepMeta.cabecalho, ctx.trechoChars),
    });
  }
  if (!sepMeta.corpo.trim() || estado.tetoItens) return;
  const secoes = secoesMarkdown(sepMeta.corpo);
  if (secoes.length === 0 && casaTexto(sepMeta.corpo, ctx.topico)) {
    empurrar(estado, ctx, {
      prio: 2,
      rotulo: "metadata",
      fonte: dist.fonte,
      secao: "",
      simbolo: "",
      inicio: { linha: sepMeta.inicioCorpo + 1 },
      fim: { linha: sepMeta.inicioCorpo + sepMeta.corpo.split(/\r?\n/).length },
      trecho: cortar(sepMeta.corpo, ctx.trechoChars),
    });
    return;
  }
  for (const secao of secoes) {
    const prio = prioridadeTexto(secao.titulo, secao.texto, ctx.topico);
    if (prio < 0) continue;
    const ok = empurrar(estado, ctx, {
      prio,
      rotulo: "metadata",
      fonte: dist.fonte,
      secao: secao.titulo,
      simbolo: "",
      inicio: { linha: secao.inicio + sepMeta.inicioCorpo },
      fim: { linha: secao.fim + sepMeta.inicioCorpo },
      trecho: cortar(secao.texto, ctx.trechoChars),
    });
    if (!ok) return;
  }
}

async function coletarPythonArquivo(full, ctx, estado) {
  const lido = await ctx.ler(full);
  if (!lido || !fonteSegura(lido.arquivoRel)) return;
  const ehPyi = lido.arquivoRel.toLowerCase().endsWith(".pyi");
  const ehPy = lido.arquivoRel.toLowerCase().endsWith(".py");
  if (!ehPyi && !ehPy) return;
  for (const doc of extrairDocstringsPython(lido.texto)) {
    if (!ehPyi && !doc.temDoc) continue;
    const nome = doc.nome.toLowerCase();
    let prio = -1;
    if (nome && nome === ctx.topico) prio = 0;
    else if (nome && nome.includes(ctx.topico)) prio = 1;
    else if (doc.temDoc && casaTexto(doc.corpo, ctx.topico)) prio = 2;
    if (prio < 0) continue;
    const ok = empurrar(estado, ctx, {
      prio,
      rotulo: "docstring",
      fonte: lido.arquivoRel,
      secao: doc.secao,
      simbolo: doc.simbolo,
      inicio: { linha: doc.inicio },
      fim: { linha: doc.fim },
      trecho: cortar(doc.trecho, ctx.trechoChars),
    });
    if (!ok) return;
  }
}

async function visitarModulo(site, nomeImport, ctx, estado, visitados) {
  if (!/^[A-Za-z_][\w]*$/.test(nomeImport) || estado.tetoItens) return;
  for (const sufixo of [".py", ".pyi"]) {
    const arquivo = join(site, nomeImport + sufixo);
    if (await ctx.existeArquivo(arquivo)) await coletarPythonArquivo(arquivo, ctx, estado);
  }
  const real = await ctx.diretorioLegivel(join(site, nomeImport));
  if (!real) return;
  await caminharArquivos(real, 0, ctx, estado, visitados, async (full, nome) => {
    if (!nome.toLowerCase().endsWith(".py") && !nome.toLowerCase().endsWith(".pyi")) return;
    await coletarPythonArquivo(full, ctx, estado);
  });
}

async function resolverPython(dirInicio, nome, ctx, estado) {
  const venv = await acharVenv(dirInicio, ctx);
  if (!venv) return false;
  const sites = await sitesDoVenv(venv, ctx, estado);
  for (const site of sites) {
    const dist = await acharDist(site, nome, ctx, estado);
    if (!dist) continue;
    estado.encontrado = true;
    estado.pacote = dist.nome || nome;
    if (dist.versao) estado.versaoInstalada = dist.versao;
    adicionarMetadata(dist, ctx, estado);
    const visitados = new Set();
    for (const imp of dist.imports) {
      await visitarModulo(site, imp, ctx, estado, visitados);
      if (estado.tetoItens) break;
    }
    return true;
  }
  return false;
}

function finalizar(estado, pedido) {
  const pedida = pedido.versao || null;
  const correspondencia =
    pedida == null || pedida === estado.versaoInstalada ? "exata" : "divergente";
  const divergencia =
    estado.versaoTravada != null &&
    estado.versaoInstalada != null &&
    estado.versaoTravada !== estado.versaoInstalada;
  let motivo;
  if (estado.parcial && !estado.encontrado) {
    motivo = "A busca parou no orçamento antes de concluir; a ausência do pacote não está confirmada.";
  } else if (!estado.encontrado && estado.versaoTravada) {
    motivo = "O pacote não está instalado; a versão travada é " + estado.versaoTravada + ".";
  } else if (!estado.encontrado) {
    motivo = "Nenhum pacote com esse nome está instalado no escopo autorizado.";
  } else if (estado.parcial && estado.itens.length === 0) {
    motivo = "A busca parou no orçamento; a ausência do tópico não está confirmada.";
  } else if (estado.parcial) {
    motivo = "A busca parou no orçamento; pode haver mais trechos.";
  } else if (estado.itens.length === 0) {
    motivo = "Nenhum trecho do pacote corresponde ao tópico.";
  }
  const itens = estado.itens
    .map((item) => {
      const saida = {
        pacote: estado.pacote,
        versao_pedida: pedida,
        versao_instalada: estado.versaoInstalada,
        fonte: item.fonte,
        secao: item.secao,
        simbolo: item.simbolo,
        inicio: item.inicio,
        fim: item.fim,
        rotulo: item.rotulo,
        correspondencia,
        trecho: item.trecho,
        prio: item.prio,
      };
      if (estado.versaoTravada != null) saida.versao_travada = estado.versaoTravada;
      if (divergencia) saida.divergencia_lock = true;
      return saida;
    })
    .sort((a, b) => {
      return (
        a.prio - b.prio ||
        (ROTULO_ORDEM[a.rotulo] ?? 9) - (ROTULO_ORDEM[b.rotulo] ?? 9) ||
        a.fonte.localeCompare(b.fonte) ||
        a.inicio.linha - b.inicio.linha
      );
    })
    .map((item) => {
      delete item.prio;
      return item;
    });
  return {
    cobertura: estado.parcial ? "parcial" : "completa_no_escopo",
    pacote: estado.encontrado ? estado.pacote : pedido.pacote,
    versao_pedida: pedida,
    versao_instalada: estado.versaoInstalada,
    ...(estado.versaoTravada != null ? { versao_travada: estado.versaoTravada } : {}),
    ...(divergencia ? { divergencia_lock: true } : {}),
    correspondencia,
    ...(motivo ? { motivo } : {}),
    itens,
    encontrado: estado.encontrado,
  };
}

export async function consultarDocumentacaoLocal(pedido, ctx) {
  const estado = {
    parcial: false,
    tetoItens: false,
    itens: [],
    pacote: pedido.pacote,
    versaoInstalada: null,
    versaoTravada: null,
    encontrado: false,
  };
  try {
    const pyPrimeiro = pedido.ext === ".py" || pedido.ext === ".pyi";
    const ordem = pyPrimeiro ? [resolverPython, resolverNode] : [resolverNode, resolverPython];
    let achou = false;
    for (const resolver of ordem) {
      ctx.cancelar();
      if (estado.parcial) break;
      const ok = await resolver(pedido.dirInicioReal, pedido.pacote, ctx, estado);
      if (ok) {
        achou = true;
        break;
      }
    }
    if (!achou && !estado.parcial && !estado.encontrado) {
      await cruzarLock(pedido.dirInicioReal, null, pedido.pacote, ctx, estado);
    }
  } catch (error) {
    if (error instanceof OrcamentoDocumentacao || error?.orcamento) estado.parcial = true;
    else throw error;
  }
  return finalizar(estado, pedido);
}
