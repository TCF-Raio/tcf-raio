// Perfil do navegador do TCF Raio: quando a extensão que vai junto do programa muda, o Chromium
// continua rodando o código ANTIGO dela, guardado no perfil (o service worker de uma extensão
// carregada da pasta só é relido quando a extensão é recarregada à mão). Visto em Windows real
// (29/11/2026): versão nova no disco, código velho em execução, e a aba do Permitir não abria.
// Aqui, antes de abrir o navegador, o cache de service workers do perfil é apagado sempre que a
// versão da extensão mudou. Só cache: login, cookies e histórico ficam.
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync, cpSync, mkdtempSync } from "node:fs";
import { lstat as lstatFs, readdir as readdirFs } from "node:fs/promises";
import { createPublicKey, randomUUID } from "node:crypto";
import { dirname, resolve, join } from "node:path";

const MARCA = "tcf-extensao-versao.txt";

export function renovarExtensaoNoPerfil({ extensao, perfil, ler = readFileSync, apagar = rmSync, gravar = writeFileSync, criarPasta = mkdirSync, lstat = lstatSync }) {
  let versao;
  try {
    versao = String(JSON.parse(ler(join(extensao, "manifest.json"), "utf8")).version ?? "");
  } catch {
    return false;
  }
  if (!/^[0-9.]{1,40}$/.test(versao)) return false;
  let anterior = null;
  try {
    anterior = String(ler(join(perfil, MARCA), "utf8")).trim();
  } catch {}
  if (anterior === versao) return false;
  // O perfil, a pasta Default e a pasta de service workers têm de ser pastas de verdade: se
  // qualquer uma for um link (ou junção), nada é apagado — a limpeza nunca sai do perfil.
  for (const pasta of [perfil, join(perfil, "Default"), join(perfil, "Default", "Service Worker")]) {
    try {
      const info = lstat(pasta);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
    } catch (error) {
      if (error?.code !== "ENOENT") return false;
    }
  }
  try {
    // Com o navegador aberto os arquivos estão em uso: a limpeza falha, a marca não é gravada e a
    // próxima abertura tenta de novo.
    apagar(join(perfil, "Default", "Service Worker"), { recursive: true, force: true });
    criarPasta(perfil, { recursive: true });
    gravar(join(perfil, MARCA), versao + "\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * A chave pública vem do daemon pelo canal do programa, nunca do arquivo de identidade.
 * Quem escreve nesta pasta já pode trocar o código da extensão: não há fronteira nova.
 * O Chrome pessoal (loja) continua protegido pelo Permitir, pois sua pasta não é nossa.
 */
export function gravarProgramaNaExtensao({ extensao, publicKey, abertura, porta, verificarReparse = () => {} }) {
  if (typeof publicKey !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey)) throw Error("Chave pública do navegador inválida.");
  const der = Buffer.from(publicKey, "base64");
  const chave = createPublicKey({ key: der, format: "der", type: "spki" });
  if (der.toString("base64") !== publicKey || chave.asymmetricKeyType !== "ec" || chave.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw Error("Chave pública do navegador inválida.");
  if (typeof abertura !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(abertura)) throw Error("Número de abertura do navegador inválido.");
  const pasta = resolve(extensao), destino = join(pasta, "tcf-programa.json");
  const conferir = () => {
    // Examina também os pais: um destino comum dentro de uma junção ainda sairia da pasta.
    for (let atual = pasta;; atual = dirname(atual)) {
      const info = lstatSync(atual);
      if (info.isSymbolicLink() || !info.isDirectory()) throw Error("A pasta da extensão não pode ser um link.");
      if (dirname(atual) === atual) break;
    }
    try {
      const info = lstatSync(destino);
      if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw Error("O arquivo do navegador não pode ser um link.");
    } catch (error) { if (error?.code !== "ENOENT") throw error; }
    // Permite uma conferência adicional do chamador antes da troca atômica.
    verificarReparse(destino);
  };
  conferir();
  const temporario = join(pasta, `.tcf-programa-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporario, JSON.stringify({ publicKey, abertura, ...(Number.isInteger(porta) && porta >= 19710 && porta <= 19721 && { porta }) }) + "\n", { flag: "wx", mode: 0o600 });
    conferir();
    renameSync(temporario, destino);
  } finally { rmSync(temporario, { force: true }); }
}

/** Recurso efêmero independente do arquivo antigo, que pode incluir a pista de porta no Windows. */
export function gravarConfiguracaoNaExtensao({ extensao, publicKey, taskId, nonce, connectionId, browserId, tcfOrigin, expiresAt }) {
  const chave = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  if (chave.asymmetricKeyType !== "ec" || chave.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
      chave.export({ format: "der", type: "spki" }).toString("base64") !== publicKey)
    throw Error("Chave pública do navegador inválida.");
  if (![taskId, connectionId, browserId].every(v => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v)) ||
      typeof nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 900_000)
    throw Error("Tarefa de configuração inválida.");
  const origem = new URL(tcfOrigin);
  if (origem.protocol !== "https:" || origem.origin !== tcfOrigin || origem.username || origem.password || origem.hostname.includes("*"))
    throw Error("Origem da configuração inválida.");
  const pasta = resolve(extensao), destino = join(pasta, "tcf-configuracao.json");
  const conferir = () => {
    for (let atual = pasta;; atual = dirname(atual)) {
      const info = lstatSync(atual);
      if (info.isSymbolicLink() || !info.isDirectory()) throw Error("A pasta da extensão não pode ser um link.");
      if (dirname(atual) === atual) break;
    }
    try {
      const info = lstatSync(destino);
      if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw Error("O arquivo da tarefa não pode ser um link.");
    } catch (erro) { if (erro?.code !== "ENOENT") throw erro; }
  };
  conferir();
  const temporario = join(pasta, `.tcf-configuracao-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporario, JSON.stringify({ publicKey, taskId, nonce, connectionId, browserId, tcfOrigin, expiresAt }) + "\n", { flag: "wx", mode: 0o600 });
    conferir();
    renameSync(temporario, destino);
  } finally { rmSync(temporario, { force: true }); }
  return () => {
    conferir();
    try {
      if (JSON.parse(readFileSync(destino, "utf8")).taskId === taskId) rmSync(destino);
    } catch (erro) { if (erro?.code !== "ENOENT") throw erro; }
  };
}

/** No Linux a instalação é só de leitura; o Chromium carrega esta cópia do programa. */
export function copiarExtensaoParaPerfil({ extensao, perfil }) {
  const conferirPasta = (pasta, podeFaltar = false) => {
    for (let atual = resolve(pasta);; atual = dirname(atual)) {
      try {
        const info = lstatSync(atual);
        if (info.isSymbolicLink() || !info.isDirectory()) throw Error("A pasta do navegador não pode ser um link.");
      } catch (error) { if (!podeFaltar || error?.code !== "ENOENT") throw error; }
      if (dirname(atual) === atual) break;
    }
  };
  conferirPasta(extensao);
  conferirPasta(perfil, true);
  mkdirSync(perfil, { recursive: true, mode: 0o700 });
  const destino = join(perfil, "tcf-extensao");
  conferirPasta(destino, true);
  const montagem = mkdtempSync(join(perfil, ".tcf-extensao-"));
  const nova = join(montagem, "nova"), anterior = join(montagem, "anterior");
  let guardou = false;
  try {
    cpSync(extensao, nova, { recursive: true, filter: (origem) => {
      const info = lstatSync(origem);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Error("A extensão não pode conter links.");
      return origem !== join(extensao, "tcf-programa.json") && origem !== join(extensao, "tcf-configuracao.json");
    } });
    conferirPasta(destino, true);
    try { renameSync(destino, anterior); guardou = true; }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    try { renameSync(nova, destino); }
    catch (error) { if (guardou) renameSync(anterior, destino); throw error; }
  } finally { rmSync(montagem, { recursive: true, force: true }); }
  return destino;
}

/** Extrai o ID de 32 letras da extensão a partir do endereço da loja usado pelo programa. */
export function idExtensaoDaLoja(url) {
  try {
    return new URL(url).pathname.match(/\/([a-p]{32})(?:\/|$)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Confere (só listando pastas, sem seguir links) se a extensão existe em algum perfil do Chrome.
 * Devolve true (achou), false (não existe) ou null (não deu para saber com segurança).
 */
export async function extensaoEmPerfisChrome({ base, subpastas, id, pathImpl, lstatImpl = lstatFs, readdirImpl = readdirFs }) {
  if (typeof id !== "string" || !/^[a-p]{32}$/.test(id) || typeof base !== "string" || !base || base.includes("\0")) return null;
  try {
    const infoBase = await lstatImpl(base);
    if (infoBase.isSymbolicLink?.() || !infoBase.isDirectory?.()) return null;
  } catch {
    return null;
  }
  let atual = base;
  for (const parte of subpastas) {
    atual = pathImpl.join(atual, parte);
    try {
      const info = await lstatImpl(atual);
      if (info.isSymbolicLink?.() || !info.isDirectory?.()) return null;
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return false;
      return null;
    }
  }
  let entradas;
  try {
    entradas = await readdirImpl(atual, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return false;
    return null;
  }
  let indeciso = false;
  for (const entrada of entradas) {
    const nome = typeof entrada === "string" ? entrada : entrada?.name;
    if (!nome || nome === "." || nome === "..") continue;
    if (typeof entrada !== "string") {
      if (entrada.isSymbolicLink?.()) {
        // Ignora Singleton* do Chrome rodando; só um perfil com nome conhecido em link deixa dúvida.
        if (nome === "Default" || /^Profile \d+$/i.test(nome)) indeciso = true;
        continue;
      }
      if (typeof entrada.isDirectory === "function" && !entrada.isDirectory()) continue;
    }
    const perfilDir = pathImpl.join(atual, nome);
    try {
      const infoPerfil = await lstatImpl(perfilDir);
      if (infoPerfil.isSymbolicLink?.()) {
        if (nome === "Default" || /^Profile \d+$/i.test(nome)) indeciso = true;
        continue;
      }
      if (!infoPerfil.isDirectory?.()) continue;
    } catch {
      indeciso = true;
      continue;
    }
    const extDir = pathImpl.join(perfilDir, "Extensions");
    try {
      const infoExt = await lstatImpl(extDir);
      if (infoExt.isSymbolicLink?.() || !infoExt.isDirectory?.()) { indeciso = true; continue; }
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") indeciso = true;
      continue;
    }
    try {
      const infoAlvo = await lstatImpl(pathImpl.join(extDir, id));
      if (infoAlvo.isSymbolicLink?.()) { indeciso = true; continue; }
      if (infoAlvo.isDirectory?.()) return true;
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") indeciso = true;
    }
  }
  return indeciso ? null : false;
}
