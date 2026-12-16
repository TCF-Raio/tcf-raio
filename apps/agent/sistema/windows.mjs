// Camada Windows EXPERIMENTAL (W1–W8 mínimos).
// Falha fechada sem arquivo experimental-windows no pacote; o teste em Windows real
// ainda precisa confirmar ACL, NTFS, portas, subprocessos e instalação.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, realpathSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renovarExtensaoNoPerfil, gravarProgramaNaExtensao, gravarConfiguracaoNaExtensao, extensaoEmPerfisChrome } from "./perfil-navegador.mjs";
import { createHash } from "node:crypto";
import { lstat as lstatFs, open, readdir as readdirFs, readFile, realpath, rm, stat as statFs } from "node:fs/promises";
import { uptime } from "node:os";
import { setTimeout as esperarMs } from "node:timers/promises";
import path from "node:path";
import manifestoVidro from "../../../scripts/windows/vidro.json" with { type: "json" };
import { SEM_IDENTIDADE, SistemaNaoSuportado } from "./contrato.mjs";
import { criarProvaResidente, socketValido } from "./prova-conexao-windows.mjs";

const w = path.win32;
export { checkCommand } from "./guarda-powershell.mjs";

export const nome = "windows";
export const programaGit = "git.exe";
export const suportado = true;
/** Só o arquivo local do pacote libera o experimento; nenhuma variável o substitui. */
export function experimentalHabilitado(pasta, { lstatSyncImpl = lstatSync, pathImpl = w } = {}) {
  try {
    const info = lstatSyncImpl(pathImpl.join(pasta, "experimental-windows"));
    return info.isFile() && !info.isSymbolicLink();
  } catch { return false; }
}
// No bundle, import.meta.url é desktop.mjs: mesma pasta de origin.
export let ferramentasLiberadas = false;
export let terminalDisponivel = false;
/** Nenhum I/O na importação: somente a camada Windows selecionada consulta o pacote. */
export function ativarExperimento({ plataforma = process.platform, pasta = path.dirname(fileURLToPath(import.meta.url)), lstatSyncImpl = lstatSync } = {}) {
  ferramentasLiberadas = plataforma === "win32" && experimentalHabilitado(pasta, { pathImpl: path, lstatSyncImpl });
  terminalDisponivel = ferramentasLiberadas;
}
export const separador = "\\";
// Sem O_NOFOLLOW nem O_NONBLOCK no Windows (no Node elas são undefined): 0 declarado. A
// leitura sem seguir link é feita por abrirSemSeguirLink (lstat + identidade); o arquivo
// temporário das ferramentas é criado com O_EXCL (CREATE_NEW falha se o nome já existe,
// link ou não). A homologação dessas garantias em NTFS ainda depende da VM.
export const O_NAO_SEGUIR = 0;
export const O_NAO_BLOQUEAR = 0;
export const BANDEIRAS_EXIGIDAS = Object.freeze([]);

export function descricao() {
  return { nome: "Windows", shell: terminalDisponivel ? "PowerShell 5.1" : "PowerShell (experimental desligado)", separador: "\\" };
}

export class CaminhoRecusado extends Error {
  constructor(message) {
    super(message);
    this.code = "TCF_CAMINHO_RECUSADO";
    // Uma recusa, não uma falha: a ferramenta responde «bloqueado» com esta mensagem.
    this.blocked = true;
  }
}

// ---------- Caminhos ----------

// Nomes que o Windows trata como dispositivos em qualquer pasta, também com extensão
// ("nul.txt", "COM1.log") e com espaços antes do ponto ("CON .txt").
const RESERVADO = /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
// Caracteres que o Windows não aceita num nome (":" abre um fluxo alternativo do NTFS).
const PROIBIDO = /[<>:"|?*\x00-\x1f]/;
const MAX_CAMINHO = 32_767;

/** Por que um nome de arquivo ou pasta é recusado, ou null. */
export function nomeRecusado(nomeItem) {
  if (nomeItem === "." || nomeItem === "..") return null;
  if (nomeItem.includes(":")) return "fluxo alternativo do NTFS (nome com «:»)";
  if (PROIBIDO.test(nomeItem)) return "caractere que o Windows não aceita em nomes";
  // "pasta." e "pasta " são o mesmo arquivo que "pasta" para o Windows: um apelido.
  if (/[. ]$/.test(nomeItem)) return "nome terminado em ponto ou espaço";
  const base = nomeItem.split(".")[0].replace(/ +$/, "");
  if (RESERVADO.test(base)) return "nome reservado de dispositivo do Windows (" + base.toUpperCase() + ")";
  return null;
}

/**
 * O caminho absoluto em forma única (barras invertidas, "." e ".." aplicados, sem barra no
 * fim a não ser na raiz). Aceita só `C:\…` e `\\servidor\pasta\…`; recusa (lança
 * CaminhoRecusado) caminhos de dispositivo (`\\.\`, `\\?\`, `\??\`), `C:pasta` (relativo à
 * pasta atual da unidade), `\pasta` (relativo à unidade atual), UNC incompleto, nomes
 * reservados, fluxos e caracteres inválidos.
 */
export function normalizar(entrada) {
  if (typeof entrada !== "string" || !entrada || entrada.length > MAX_CAMINHO || entrada.includes("\0"))
    throw new CaminhoRecusado("Caminho inválido.");
  const s = entrada.replaceAll("/", "\\");
  if (/^\\\\[.?]\\/.test(s) || /^\\\\[.?]$/.test(s) || /^\\\?\?\\/.test(s))
    throw new CaminhoRecusado("Caminho de dispositivo do Windows (\\\\.\\, \\\\?\\) é sempre recusado: " + entrada);
  let raiz;
  if (/^[A-Za-z]:\\/.test(s)) raiz = s.slice(0, 2).toUpperCase() + "\\";
  else if (/^[A-Za-z]:/.test(s))
    throw new CaminhoRecusado("Caminho relativo à pasta atual de uma unidade (como C:pasta) é recusado; escreva o caminho completo, como C:\\pasta: " + entrada);
  else if (/^\\\\[^\\]+\\[^\\]+/.test(s)) {
    const [, servidor, pasta] = s.match(/^\\\\([^\\]+)\\([^\\]+)/);
    for (const parte of [servidor, pasta]) if (nomeRecusado(parte) || parte === "." || parte === "..") throw new CaminhoRecusado("Caminho de rede inválido: " + entrada);
    // \\servidor\pipe\… e \\servidor\mailslot\… são canais entre programas (IPC), não pastas.
    if (/^(?:pipe|mailslot)$/i.test(pasta)) throw new CaminhoRecusado("Caminho de rede recusado: " + pasta + " é um canal entre programas do Windows, não uma pasta: " + entrada);
    raiz = "\\\\" + servidor + "\\" + pasta + "\\";
  } else throw new CaminhoRecusado("Caminho incompleto: use o caminho completo, com a unidade (C:\\…) ou o servidor (\\\\servidor\\pasta\\…): " + entrada);
  const resto = s.slice(raiz.length);
  const partes = [];
  for (const item of resto.split("\\")) {
    if (!item || item === ".") continue;
    const motivo = nomeRecusado(item);
    if (motivo) throw new CaminhoRecusado("Caminho recusado (" + motivo + "): " + entrada);
    if (item === "..") partes.pop();
    else partes.push(item);
  }
  return raiz + partes.join("\\");
}

const MARCA = (texto) => typeof texto === "string" && texto.startsWith("\0");
// Comparação sem diferença de maiúsculas, como o NTFS faz por padrão. Pastas marcadas como
// sensíveis a maiúsculas (recurso do WSL) ficam mais largas aqui: só a máquina real prova.
const chave = (texto) => {
  const n = normalizar(texto);
  return (n.endsWith("\\") ? n : n + "\\").toUpperCase();
};

/** `caminho` é `pasta` ou está dentro dela. Lança CaminhoRecusado para caminho inválido. */
export function dentroDe(caminho, pasta) {
  if (MARCA(caminho) || MARCA(pasta)) return false;
  return chave(caminho).startsWith(chave(pasta));
}

/**
 * «Dentro de» para LIBERAR: a grafia exata do caminho real (o realpath devolve a do disco),
 * só a letra da unidade sem diferença. Numa pasta NTFS sensível a maiúsculas, liberar
 * «Dados» não libera a irmã «dados». A recusa continua com dentroDe (sem diferença).
 */
export function dentroDeLiberado(caminho, pasta) {
  if (MARCA(caminho) || MARCA(pasta)) return false;
  const exata = (texto) => {
    const n = normalizar(texto);
    return n.endsWith("\\") ? n : n + "\\";
  };
  return exata(caminho).startsWith(exata(pasta));
}

/** Caminho gravado (pastas liberadas): só a forma completa e válida do Windows. */
export function caminhoAbsoluto(texto) {
  return normalizar(texto);
}

export function mesmoCaminho(a, b) {
  if (MARCA(a) || MARCA(b)) return a === b;
  return chave(a) === chave(b);
}

/**
 * Identidade de um arquivo (volume:FileId). O FileId do NTFS tem 64 bits e perde precisão
 * como Number: só vale lido com `{ bigint: true }`. Sem identidade confiável (FAT/exFAT
 * dão 0, ou Number grande demais), devolve null e quem chama recusa o que dependeria dela.
 */
export function identidade(info) {
  if (!info) return null;
  const { dev, ino } = info;
  if (typeof ino === "bigint") return ino === 0n ? null : String(dev) + ":" + String(ino);
  if (typeof ino !== "number" || !Number.isSafeInteger(ino) || ino === 0) return null;
  return String(dev) + ":" + String(ino);
}

/**
 * A identidade de `caminho` lida com bigint: string; null se não existe; SEM_IDENTIDADE se
 * existe (ou não dá para saber) sem identidade confiável. Quem chama recusa o que dependeria dela.
 */
export async function identidadeDoCaminho(caminho, { seguir = true, stat = statFs, lstat = lstatFs } = {}) {
  let info;
  try {
    info = await (seguir ? stat : lstat)(caminho, { bigint: true });
  } catch (error) {
    return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? null : SEM_IDENTIDADE;
  }
  return identidade(info) ?? SEM_IDENTIDADE;
}

export async function identidades(caminho, { stat = statFs } = {}) {
  const found = [];
  let current = normalizar(caminho);
  for (;;) {
    const info = await stat(current, { bigint: true }).catch(() => null);
    const id = identidade(info);
    if (id) found.push({ path: current, id, info });
    const parent = normalizar(w.dirname(current));
    if (parent === current) return found;
    current = parent;
  }
}

export const CICLO = "\0ciclo";
export const PROC_LINK = "\0dispositivo";
export const LINK_QUEBRADO = "\0link";
export const RECUSA_LINK_INTERNO = "Caminho recusado: ele leva a um dispositivo ou a um caminho interno do Windows que o TCF Raio não consegue conferir: ";

/**
 * Onde o caminho leva de verdade: o realpath nativo do maior pedaço que existe (resolve
 * junções, links e nomes 8.3 com a grafia do disco), mais o resto como foi escrito. Um
 * nome que existe mas não resolve (link ou junção quebrada: gravar por ele criaria o
 * destino em outro lugar) dá LINK_QUEBRADO; um caminho inválido dá PROC_LINK (recusado).
 */
// O realpath de node:fs/promises já é o nativo (uv_fs_realpath: GetFinalPathNameByHandle no
// Windows); `realpath.native` só existe no realpath de node:fs, não no de fs/promises.
export const PADRAO_CANONICO = Object.freeze({ realpathNative: realpath, lstat: lstatFs });

export async function canonico(caminho, { realpathNative = PADRAO_CANONICO.realpathNative, lstat = PADRAO_CANONICO.lstat } = {}) {
  let atual;
  try {
    atual = normalizar(caminho);
  } catch {
    return PROC_LINK;
  }
  const resto = [];
  for (;;) {
    try {
      const real = normalizar(await realpathNative(atual));
      return resto.length ? normalizar(w.join(real, ...resto.reverse())) : real;
    } catch (error) {
      if (error instanceof CaminhoRecusado) return PROC_LINK;
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return PROC_LINK;
      // Só «não existe» deixa subir para o pai; existir sem resolver é link quebrado, e
      // qualquer outro erro (acesso negado, por exemplo) não decide nada: recusa.
      let existe;
      try {
        await lstat(atual);
        existe = true;
      } catch (falha) {
        if (falha?.code !== "ENOENT" && falha?.code !== "ENOTDIR") return PROC_LINK;
        existe = false;
      }
      if (existe) return LINK_QUEBRADO;
    }
    const pai = normalizar(w.dirname(atual));
    // Chegou à raiz (unidade ou \\servidor\pasta) sem confirmá-la: nada foi provado.
    if (pai === atual) return PROC_LINK;
    resto.push(w.basename(atual));
    atual = pai;
  }
}

// ---------- Pastas ----------

function pastaRaio(env) {
  const base = env.LOCALAPPDATA;
  if (!base)
    throw new SistemaNaoSuportado(
      "A variável LOCALAPPDATA não existe neste ambiente; sem ela o TCF Raio não sabe onde fica a sua pasta interna e não inicia.",
    );
  let normal;
  try {
    normal = normalizar(base);
  } catch {
    throw new SistemaNaoSuportado("A variável LOCALAPPDATA não é um caminho completo válido (" + base + "); o TCF Raio não inicia.");
  }
  if (!/^[A-Z]:\\./.test(normal)) throw new SistemaNaoSuportado("A variável LOCALAPPDATA precisa estar numa unidade local (" + base + "); o TCF Raio não inicia.");
  return w.join(normal, "TCF Raio");
}

export function pastaPessoal(env = process.env) {
  if (!env.USERPROFILE) throw new SistemaNaoSuportado("A variável USERPROFILE não existe neste ambiente; o TCF Raio não inicia.");
  return normalizar(env.USERPROFILE);
}

export function pastaEstado(env = process.env) {
  return w.join(pastaRaio(env), "estado");
}

export function pastaVidro(env = process.env) {
  return w.join(pastaRaio(env), "vidro");
}

export function pastaCapturas(_home, env = process.env) {
  return w.join(pastaRaio(env), "capturas");
}

export function pastasDoPrograma(_home, env = process.env) {
  return [w.join(pastaRaio(env), "programa")];
}

export function arquivosDeOrigem(pastaDoPrograma) {
  return [w.join(pastaDoPrograma, "origin")];
}

/** "~", "~\…", "~/…" e "%USERPROFILE%\…" a partir da pasta pessoal; relativo também. */
export function expandirTil(entrada, home) {
  if (entrada === "~") return normalizar(home);
  const til = entrada.match(/^(?:~|%USERPROFILE%)(?:[\\/](.*))?$/is);
  // Concatenado, não w.join: o join aplicaria ".." antes de normalizar() conferir cada nome
  // ("~\CON\..\a" sumiria com o CON); normalizar() confere item por item, em ordem.
  if (til) return normalizar(normalizar(home) + "\\" + (til[1] ?? ""));
  const s = entrada.replaceAll("/", "\\");
  // Caminho com unidade, de rede, de dispositivo ou "\pasta": decide normalizar() (que recusa os ambíguos).
  if (/^[A-Za-z]:/.test(s) || s.startsWith("\\")) return normalizar(s);
  return normalizar(normalizar(home) + "\\" + s);
}

// ---------- Proteções ----------

const EXECUTAVEIS = ".ps1 .psm1 .psd1 .vbs .vbe .js .jse .wsf .wsh .hta .lnk .url .msi .msp .scr .cpl .dll .sys .reg .bat .cmd .com .exe .jar .appref-ms".split(" ");
export async function ehPrograma(caminho, info, { env = process.env, abrir = open } = {}) {
  if (info && !info.isFile?.()) return false;
  const extensoes = new Set([...EXECUTAVEIS, ...(env.PATHEXT || "").toLowerCase().split(";").map(e => e.trim()).filter(e => /^\.[a-z0-9]+$/.test(e))]);
  if (extensoes.has(w.extname(caminho).toLowerCase())) return true;
  if (!info) return false;
  let handle;
  try {
    handle = await abrir(caminho, "r");
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(2), 0, 2, 0);
    return bytesRead === 2 && buffer.toString("latin1", 0, 2) === "MZ";
  } catch { return true; } // Sem conseguir inspecionar, nunca liberar como simples texto.
  finally { await handle?.close().catch(() => {}); }
}

export function rodaSozinho(real, homeReal, { env = process.env } = {}) {
  const n = normalizar(real);
  const partes = n.toLowerCase().split("\\");
  if (partes.some(p => [".ssh", ".git", ".vscode", ".config"].includes(p) || p.endsWith(".git"))) return true;
  if (dentroDe(n, homeReal)) {
    const relative = w.relative(homeReal.toLowerCase(), n.toLowerCase()).split("\\");
    if (relative[0].startsWith(".") || relative.slice(0, -1).some(p => p.startsWith("."))) return true;
  }
  const pastas = [
    env.APPDATA || w.join(homeReal, "AppData", "Roaming"),
    env.LOCALAPPDATA || w.join(homeReal, "AppData", "Local"),
    w.join(homeReal, "Documents", "WindowsPowerShell"), w.join(homeReal, "Documents", "PowerShell"),
    env.SystemRoot || "C:\\Windows", "C:\\Windows", "C:\\ProgramData", env.ProgramData,
    env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432,
  ].filter(Boolean);
  if (pastas.some(p => dentroDe(n, p))) return true;
  return /^[a-z]:\\program files[^\\]*(?:\\|$)/i.test(n);
}

/**
 * O git só vale de Arquivos de Programas (instalado por administrador). Nunca um git.exe solto:
 * o Windows procuraria primeiro na pasta do projeto, onde o ChatGPT pode ter gravado um.
 */
export async function localizarGit({ env = process.env, home = pastaPessoal(env) } = {}) {
  const homeReal = normalizar(await realpath(home).catch(() => home));
  const raizes = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(Boolean).map(normalizar);
  const doPrograma = (n) => raizes.some((p) => dentroDe(n, p)) || /^[a-z]:\\program files[^\\]*\\/i.test(n);
  for (const bruto of String(env.Path ?? env.PATH ?? "").split(";")) {
    const dir = bruto.trim().replace(/^"(.*)"$/, "$1");
    if (!/^[a-z]:\\/i.test(dir)) continue;
    try {
      const real = normalizar(await realpath(w.join(dir, "git.exe")));
      if (dentroDe(real, homeReal) || !doPrograma(real)) continue;
      if (!(await statFs(real)).isFile()) continue;
      return real;
    } catch {}
  }
  return null;
}

export const pastasQueBuscaPula = Object.freeze([]);
export const montagemDaSessao = () => false;
export const montagensRemotas = () => new Set();
export const lerTabelaMontagens = async () => "";

// ---------- Arquivo ----------

/**
 * No Windows não há fsync de pasta (abrir uma pasta para gravar falha). O fsync do
 * ARQUIVO continua; a troca de nome fica com o journal do NTFS. Diferença declarada
 * (crítica 2.1): só um teste de queda na máquina real prova os recibos.
 */
export async function sincronizarPasta() {}

/**
 * Sem O_NOFOLLOW no Windows: confere com lstat que o nome é um arquivo comum (não link nem
 * junção), abre, e confere que o aberto é o mesmo arquivo (mesma identidade). Recusa se a
 * identidade não for confiável ou tiver mudado entre o lstat e o open.
 */
export async function abrirSemSeguirLink(arquivo, { lstat = lstatFs, abrir = open } = {}) {
  // Dispositivos e nomes reservados nunca chegam ao lstat nem ao open.
  const texto = String(arquivo);
  if (/^[\\/]{2}[.?][\\/]/.test(texto) || /^\\\?\?\\/.test(texto) || texto.includes("\0"))
    throw Object.assign(new CaminhoRecusado("Caminho de dispositivo recusado: " + texto), { code: "ELOOP" });
  for (const parte of texto.replace(/^[A-Za-z]:/, "").split(/[\\/]/))
    if (parte && nomeRecusado(parte)) throw Object.assign(new CaminhoRecusado("Nome recusado: " + texto), { code: "ELOOP" });
  // Só a ausência no lstat é «não existe» (ENOENT de verdade).
  const antes = await lstat(arquivo, { bigint: true });
  if (antes.isSymbolicLink() || !antes.isFile()) throw Object.assign(new Error("não é um arquivo comum: " + arquivo), { code: "ELOOP" });
  let handle;
  try {
    handle = await abrir(arquivo, "r");
  } catch (error) {
    // Visto pelo lstat e sumido (ou trocado) antes do open: mudou no meio, não «ausente».
    throw Object.assign(new Error("o arquivo mudou ao ser aberto: " + arquivo, { cause: error }), { code: "TCF_MUDOU" });
  }
  try {
    const depois = await handle.stat({ bigint: true });
    const id = identidade(antes);
    if (!id || id !== identidade(depois)) throw Object.assign(new Error("o arquivo mudou ao ser aberto: " + arquivo), { code: "ELOOP" });
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

// Só SID confirmado permanece no cache; uma falha transitória permite nova consulta.
const sids = new WeakMap();
const SID = /^S-1-\d+(?:-\d+)+$/i;
function powershell(env) { return w.join(sistema32(env), "WindowsPowerShell", "v1.0", "powershell.exe"); }
async function consultar(script, args = [], { execFileImpl = execFile, env = process.env, timeout = 10_000, signal } = {}) {
  return new Promise((done, fail) => execFileImpl(powershell(env),
    ["-NoProfile", "-NonInteractive", "-Command", script, ...args],
    { windowsHide: true, timeout, maxBuffer: 1024 * 1024, encoding: "utf8", ...(signal ? {signal} : {}) },
    (error, stdout) => error ? fail(error) : done(String(stdout).trim())));
}
async function sidAtual(options = {}) {
  const executor = options.execFileImpl || execFile;
  const root = sistema32(options.env || process.env);
  if (!sids.has(executor)) sids.set(executor, new Map());
  const cache = sids.get(executor);
  if (!cache.has(root)) cache.set(root, consultar("[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value", [], options)
    .then(s => SID.test(s) ? s : null, () => null).then(s => { if (!s) cache.delete(root); return s; }));
  return cache.get(root);
}

const donos = new WeakMap();
const DONO_TTL_MS = 30_000;
// Prazo estourado na consulta (PowerShell lento com a máquina carregada) não é resposta «outro dono».
// Só nesse caso, e só se o objeto relido agora tiver a mesma identidade e o mesmo ctime de um «sim»
// de até 2 min atrás, o «sim» continua valendo. Qualquer outro erro (acesso negado, caminho sumido),
// resposta de outro dono ou falta de «sim» anterior nega como antes. A chave não prova que o dono
// não mudou (quem pode regravar atributos regrava o ctime): é a mesma confiança do cache de 30 s,
// esticada só enquanto a consulta não responde. Medido na VM em 06/12/2026: a negação passageira
// trocava as regras do navegador para «nada liberado» e derrubava a sessão do robô.
const DONO_TOLERANCIA_MS = 2 * 60_000;
const base64 = texto => "'" + Buffer.from(texto, "utf8").toString("base64") + "'";

/** Aceita caminho direto; chamadores portáveis passam (stat, caminho).
 * O cache positivo dura 30 s, por executor, instalação, SID, caminho e identidade.
 * lstat/identidade continuam sendo lidos pelo chamador em cada ação.
 */
export async function ehDoUsuario(infoOuCaminho, caminhoOuOpcoes, opcoes = {}) {
  const direto = typeof infoOuCaminho === "string";
  const caminho = direto ? infoOuCaminho : caminhoOuOpcoes;
  const options = direto ? (caminhoOuOpcoes || {}) : opcoes;
  if (typeof caminho !== "string" || caminho.includes("\0")) return false;
  try {
    const sid = await sidAtual(options);
    if (!sid) return false;
    let info = direto ? await (options.stat || statFs)(caminho, { bigint: true }).catch(() => null) : infoOuCaminho;
    // Os chamadores portáveis usam stat Number; um FileId NTFS de 64 bits precisa
    // ser relido como bigint para a chave de cache nunca usar um valor arredondado.
    if (!identidade(info) && !direto) info = await (options.lstat || lstatFs)(caminho, { bigint: true }).catch(() => null);
    const id = identidade(info);
    const executor = options.execFileImpl || execFile;
    if (!donos.has(executor)) donos.set(executor, new Map());
    const cache = donos.get(executor);
    const key = id ? JSON.stringify([sistema32(options.env || process.env), sid, normalizar(caminho), id, String(info.ctimeNs ?? info.ctimeMs ?? "")]) : null;
    const agora = (options.agora || Date.now)();
    if (key && cache.get(key)?.ate > agora) return true;
    // PS 5.1 reinterpreta os argumentos após -Command como texto. Base64 em argumento
    // separado impede que aspas, $, ; ou crases do nome virem código. O script é fixo.
    const script = "& { $ErrorActionPreference='Stop'; $args[0]=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0])); (Get-Acl -LiteralPath $args[0]).GetOwner([System.Security.Principal.SecurityIdentifier]).Value }";
    let owner;
    try { owner = await consultar(script, ["'" + Buffer.from(caminho, "utf8").toString("base64") + "'"], options); }
    catch (erro) {
      const visto = key ? cache.get(key)?.visto : undefined;
      if (erro?.killed !== true || visto === undefined || (options.agora || Date.now)() - visto > DONO_TOLERANCIA_MS) return false;
      // O stat do chamador é anterior à consulta: relê e exige o mesmo objeto, sem link no lugar.
      // Mesma leitura (e mesma precisão) que gerou a chave, para os valores serem comparáveis.
      const reler = direto ? (options.stat || statFs) : (options.lstat || lstatFs);
      const depois = await reler(caminho, { bigint: typeof info.ino === "bigint" }).catch(() => null);
      const idDepois = identidade(depois);
      return !!idDepois && !depois.isSymbolicLink?.() && JSON.stringify(idDepois) === JSON.stringify(id) &&
        String(depois.ctimeNs ?? depois.ctimeMs ?? "") === String(info.ctimeNs ?? info.ctimeMs ?? "");
    }
    const ok = SID.test(owner) && owner === sid;
    if (key) {
      if (!ok) cache.delete(key);
      else {
        if (cache.size >= 256) cache.clear();
        cache.set(key, { ate: agora + DONO_TTL_MS, visto: agora });
      }
    }
    return ok;
  } catch { return false; }
}

const tokensComuns = new WeakMap();
const agoraMs = () => Math.floor(performance.now());
export const prazoVerificacoesPartida = (agora = agoraMs) => agora() + 80_000;

class PartidaOcupada extends SistemaNaoSuportado {}
const ORIENTACAO_PARTIDA = "O computador pode estar ocupado. Basta abrir o TCF Raio de novo.";
const TOKEN_ELEVADO = "O TCF Raio não roda como administrador. Rode sem «Executar como administrador».";

// Token, DACL e eventuais releituras pelo mesmo processo compartilham o prazo monotônico.
async function confirmarNaPartida(options, descricao, verificar) {
  const { agora = agoraMs, esperar = esperarMs, signal, tentativas = Infinity } = options;
  const fim = options.prazoPartida ?? prazoVerificacoesPartida(agora);
  let pausa = options.pausaMs ?? 1_000;
  let limite = options.timeout > 0 ? options.timeout : 15_000;
  let causa;
  // A leitura do .ps1 e o agendamento sob carga também consomem tempo. Recalcule
  // no instante do execFile: no Node, passar timeout zero desativaria o limite.
  const consultarAntesDoFim = (script, args = []) => {
    const restante = Math.floor(fim - agora());
    if (restante <= 0) return "";
    return consultar(script, args, { ...options, timeout: Math.min(limite, restante) });
  };
  for (let n = 1; n <= tentativas && agora() < fim; n++) {
    signal?.throwIfAborted();
    try {
      if (await verificar(consultarAntesDoFim)) {
        if (agora() <= fim) return;
        break;
      }
      causa = undefined;
    } catch (erro) {
      if (erro instanceof SistemaNaoSuportado) throw erro;
      causa = erro;
    }
    signal?.throwIfAborted();
    const espera = Math.min(pausa, fim - agora());
    if (n === tentativas || espera < 0) break;
    if (espera > 0) await esperar(espera, undefined, { signal });
    pausa = Math.min(2 * pausa, 8_000);
    if (options.timeout === undefined) limite = Math.min(2 * limite, 45_000);
  }
  const detalhe = causa?.killed || causa?.code === "ETIMEDOUT" ? " O PowerShell excedeu o prazo." : "";
  throw new PartidaOcupada("O Windows não conseguiu confirmar " + descricao + " a tempo." + detalhe + " " + ORIENTACAO_PARTIDA, { cause: causa });
}

/** Recusa o token elevado antes de criar estado, ler chave ou abrir o terminal. */
export async function exigirTokenComum(options = {}) {
  const executor = options.execFileImpl || execFile;
  const root = sistema32(options.env || process.env);
  if (tokensComuns.get(executor)?.has(root)) return;
  await confirmarNaPartida(options, "as permissões da sessão", async consultarAntesDoFim => {
    const token = await consultarAntesDoFim(
      "$ErrorActionPreference='Stop'; $p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){'ELEVADO'}else{'COMUM'}",
    );
    if (token === "ELEVADO") throw new SistemaNaoSuportado(TOKEN_ELEVADO);
    return token === "COMUM";
  });
  if (!tokensComuns.has(executor)) tokensComuns.set(executor, new Set());
  tokensComuns.get(executor).add(root);
}

/** Mesma rotina do instalador, carregada apenas quando o agente Windows inicia. */
export async function protegerEstado(caminho, options = {}) {
  const scriptUrl = path.basename(fileURLToPath(import.meta.url)) === "windows.mjs"
    ? new URL("../../../scripts/windows/proteger-estado.ps1", import.meta.url)
    : new URL("./proteger-estado.ps1", import.meta.url);
  let comando;
  await confirmarNaPartida(options, "a DACL exclusiva da pasta de estado", async consultarAntesDoFim => {
    if (!comando) {
      const script = (await readFile(scriptUrl, "utf8")).replace(/^\uFEFF/, "");
      // O .ps1 compartilhado usa throw também para recusas verificadas. Traduza só as
      // mensagens literais controladas pelo script; erros do Windows continuam exceções.
      comando = `& { try { & { ${script}
} @args } catch {
  switch -CaseSensitive ($_.Exception.Message) {
    'Nao foi possivel garantir a DACL exclusiva do usuario; o agente nao inicia.' { 'TCF_DACL_DIVERGENTE' }
    'A pasta de estado contem link ou juncao; o agente nao inicia.' { 'TCF_ESTADO_INVALIDO' }
    'O estado nao e uma pasta.' { 'TCF_ESTADO_INVALIDO' }
    'Pasta de estado local invalida.' { 'TCF_ESTADO_INVALIDO' }
    'O agente nao roda como administrador. Rode sem "Executar como administrador".' { 'TCF_TOKEN_ELEVADO' }
    default { throw }
  }
} }`;
    }
    const resposta = await consultarAntesDoFim(comando, [base64(caminho)]);
    if (resposta === "TCF_DACL_DIVERGENTE") throw new SistemaNaoSuportado("A DACL da pasta de estado está divergente após a proteção. O TCF Raio não iniciou por segurança.");
    if (resposta === "TCF_ESTADO_INVALIDO") throw new SistemaNaoSuportado("A pasta de estado é inválida ou contém link ou junção. O TCF Raio não iniciou por segurança.");
    if (resposta === "TCF_TOKEN_ELEVADO") throw new SistemaNaoSuportado(TOKEN_ELEVADO);
    return resposta === "TCF_ESTADO_PRIVADO";
  });
}

/** Aviso independente da pasta de estado, só para a pessoa que aguardava a janela. */
export async function avisarPartidaOcupada(erro, argv, options = {}) {
  if (!(erro instanceof PartidaOcupada)) return;
  if (argv.length && !(argv.length === 1 && argv[0] === "--permissoes")) return;
  await consultar("(New-Object -ComObject WScript.Shell).Popup('" + ORIENTACAO_PARTIDA + "',30,'TCF Raio',48)", [],
    { ...options, timeout: 45_000 }).catch(() => {});
}

/** Transfere a DACL antes de gravar conteúdo no temporário. Falha deixa o original intacto. */
export async function copiarDacl(original, temporario, options = {}) {
  const script = "& { $ErrorActionPreference='Stop'; $a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0])); $b=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[1])); $acl=Get-Acl -LiteralPath $a; $dacl=$acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access); $i=Get-Item -LiteralPath $b -Force; $novo=$i.GetAccessControl([Security.AccessControl.AccessControlSections]::Access); $novo.SetSecurityDescriptorSddlForm($dacl,[Security.AccessControl.AccessControlSections]::Access); $i.SetAccessControl($novo); $n={param($x) $f=if($x -match '^D:([A-Z]*)'){$matches[1]}else{''}; ($f.Contains('P')).ToString() + ($x -replace '^D:[A-Z]*','D:')}; if((& $n ((Get-Acl -LiteralPath $b).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))) -cne (& $n $dacl)){throw 'DACL divergente'}; 'TCF_DACL_COPIADA' }";
  const resposta = await consultar(script, [base64(original), base64(temporario)], options);
  if (resposta !== "TCF_DACL_COPIADA") throw new Error("Não foi possível preservar a DACL do arquivo original.");
}

/** Node no Windows dá uid e gid 0 em todo arquivo: com 0 aqui, nunca se tenta chown. */
export function donoDoProcesso() {
  return { uid: 0, gid: 0 };
}

/** Nome plano para a cópia de recuperação, sem «:» nem «\» ("C:\a\b" → "C__a__b"). */
export function nomeDaCopia(caminho) {
  const s = String(caminho).replaceAll("/", "\\");
  const unc = s.startsWith("\\\\");
  const partes = s.replace(/^([A-Za-z]):/, "$1").split("\\").filter(Boolean);
  const plano = (unc ? ["UNC", ...partes] : partes).join("__").replace(/[<>:"|?*\\/\x00-\x1f]/g, "_");
  return plano || "raiz";
}

// ---------- Permissões ----------

/** O instalador experimental habilita o padrão; sem marcador o terminal fica desligado. */
export function padraoPermissoes() {
  return { terminal: terminalDisponivel };
}

// ---------- Terminal ----------

export function shell(comando, env = process.env) {
  return { programa: powershell(env), argumentos: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $global:LASTEXITCODE=$null; & {\n" + comando + "\n}; $tcfOk=$?; if($null -ne $LASTEXITCODE){exit $LASTEXITCODE}; if($tcfOk){exit 0}else{exit 1}"] };
}

/** Nenhum grupo POSIX; taskkill encerra a árvore no Windows. */
export function encerrarArvore(pid, { execFileImpl = execFile, env = process.env } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(false);
  return new Promise(resolve => {
    try {
      execFileImpl(w.join(sistema32(env), "taskkill.exe"), ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 10_000 }, error => resolve(!error));
    } catch { resolve(false); }
  });
}

// ---------- Processo ----------

/**
 * A pasta System32, só de uma unidade local. SystemRoot/windir que apontem para a rede, para
 * um caminho relativo ou inválido param a ação (o vínculo não continua com um reg.exe ou um
 * rundll32.exe de fora da instalação). [máquina real] obter a pasta pelo próprio Windows.
 */
const sistema32 = (env) => {
  const valor = env.SystemRoot || env.windir || "C:\\Windows";
  let raiz;
  try {
    raiz = normalizar(valor);
  } catch {
    raiz = "";
  }
  if (!/^[A-Z]:\\[^\\]/.test(raiz))
    throw new SistemaNaoSuportado("A pasta do Windows (SystemRoot) não está numa unidade local (" + valor + "); o TCF Raio não continua.");
  return w.join(raiz, "System32");
};

/** Abre um endereço http(s) no navegador padrão, sem console e sem passar por um shell. */
export function abrirEndereco(url, { spawnImpl = spawn, env = process.env } = {}) {
  const endereco = new URL(url);
  if (endereco.protocol !== "https:" && endereco.protocol !== "http:") throw new Error("Só endereços http e https são abertos.");
  // Vai a forma normalizada pelo URL (sem espaços nem aspas soltas), nunca o texto recebido.
  const child = spawnImpl(w.join(sistema32(env), "rundll32.exe"), ["url.dll,FileProtocolHandler", endereco.href], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

/**
 * Abre um endereço https no Google Chrome da pessoa (no perfil normal dela, onde a extensão da loja
 * é instalada). Sem Chrome instalado, cai no navegador padrão. Devolve se foi o Chrome.
 */
function chromeInstalado(env, existe = existsSync) {
  const pastas = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((p) => typeof p === "string" && /^[A-Z]:\\/i.test(p));
  return pastas.map((base) => w.join(base, "Google", "Chrome", "Application", "chrome.exe")).find((c) => {
    try {
      return existe(c);
    } catch {
      return false;
    }
  });
}

export function abrirNoChrome(url, { spawnImpl = spawn, env = process.env, existe = existsSync } = {}) {
  const endereco = new URL(url);
  if (endereco.protocol !== "https:") throw new Error("Só endereços https são abertos.");
  const programa = chromeInstalado(env, existe);
  if (!programa || /[\0\r\n]/.test(programa)) {
    abrirEndereco(endereco.href, { spawnImpl, env });
    return { chrome: false };
  }
  // Abre o Chrome por um PowerShell de vida curta que escreve só o PID e sai após Start-Process:
  // depois que esse lançador sai, o navegador fica sem ancestral vivo no agente e um taskkill /T
  // no agente já não o alcança (mas ainda pode alcançá-lo enquanto o lançador não termina).
  let caiu = false;
  let finalizou = false;
  const cair = () => {
    if (caiu || finalizou) return;
    caiu = true;
    finalizou = true;
    abrirEndereco(endereco.href, { spawnImpl, env });
  };
  const script =
    "$ErrorActionPreference='Stop';" +
    "(Start-Process -FilePath '" + aspasPowerShell(programa) + "' -ArgumentList '" + aspasPowerShell(endereco.href) + "' -PassThru).Id";
  let child;
  try {
    child = spawnImpl(
      powershell(env),
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      // Sem `detached`: no Windows ele cria o PowerShell sem console e o Start-Process falha em silêncio
      // (código 0, saída vazia, Chrome não abre — prova em VM de 11/12/2026). O lançador sai logo do mesmo jeito.
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
  } catch {
    cair();
    return { chrome: false };
  }
  let saida = "";
  let estourou = false;
  let stdoutFim = !(child.stdout && typeof child.stdout.on === "function");
  const concluir = (code) => {
    if (finalizou || caiu) return;
    if (code !== 0) {
      cair();
      return;
    }
    finalizou = true;
    const texto = saida.trim();
    const numero = !estourou && /^\d+$/.test(texto) ? Number(texto) : null;
    const pid = Number.isSafeInteger(numero) && numero > 0 ? numero : null;
    // Sem PID o lançador não abriu nada (Start-Process -PassThru sempre escreve o número quando abre):
    // abre pelo navegador padrão, uma vez só.
    if (pid === null) {
      finalizou = false;
      cair();
      return;
    }
    // O agente roda em segundo plano: sem isto o Chrome recém-aberto nasce atrás da janela do TCF Raio.
    // Com PID válido traz pelo processo (e cai na busca por executável se ele só entregou a aba);
    // sem PID válido procura direto pelo executável (excluindo --type=, --app= e janela-perfil).
    trazerParaFrente(pid, { spawnImpl, env, navegador: programa });
  };
  if (!stdoutFim) {
    child.stdout.on("data", (pedaco) => {
      const parte = String(pedaco);
      if (saida.length + parte.length > 64) {
        estourou = true;
        return;
      }
      saida += parte;
    });
    child.stdout.on("end", () => { stdoutFim = true; });
    child.stdout.on("error", () => { stdoutFim = true; });
  }
  child.on("error", cair);
  child.on("close", concluir);
  child.on("exit", (code) => {
    if (code !== 0) cair();
    else if (stdoutFim) concluir(code);
  });
  child.unref();
  return { chrome: true };
}

/** Verifica (só listando pastas, sem seguir links) se a extensão da loja está em algum perfil do Chrome. */
export async function extensaoChromeInstalada({ env = process.env, id, lstat = lstatFs, readdir = readdirFs } = {}) {
  let base;
  try {
    if (!env?.LOCALAPPDATA) return null;
    base = normalizar(env.LOCALAPPDATA);
    if (!/^[A-Z]:\\./.test(base)) return null;
  } catch {
    return null;
  }
  return extensaoEmPerfisChrome({ base, subpastas: ["Google", "Chrome", "User Data"], id, pathImpl: w, lstatImpl: lstat, readdirImpl: readdir });
}

/**
 * Traz para a frente a janela principal de um processo que o TCF Raio acabou de abrir. O agente
 * roda em segundo plano, e o Windows abriria a janela ATRÁS das outras (só piscando na barra).
 * Espera a janela existir e usa o toque de ALT que libera a troca de primeiro plano.
 */
const PERFIL_DA_JANELA_TEXTO = "janela-perfil";
// Dentro de aspas simples do PowerShell, as aspas tipográficas (‘ ’ ‚ ‛) também fecham a string: todas dobram.
const aspasPowerShell = (texto) => String(texto).replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c);
function executarParaFrente(buscaHandle, { spawnImpl = spawn, env = process.env } = {}) {
  const script =
    "$ErrorActionPreference='SilentlyContinue';" +
    "Add-Type -Namespace Tcf -Name Janela -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h); [DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);';" +
    buscaHandle +
    "if($h -ne [IntPtr]::Zero){ foreach($i in 1..2){ if([Tcf.Janela]::IsIconic($h)){[void][Tcf.Janela]::ShowWindow($h,9)}; [Tcf.Janela]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [void][Tcf.Janela]::SetForegroundWindow($h); [Tcf.Janela]::keybd_event(0x12,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 1200 } }";
  // -EncodedCommand (UTF-16LE em base64): nenhuma aspa passa pela linha de comando.
  const frente = spawnImpl(powershell(env), ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    stdio: "ignore",
    windowsHide: true,
  });
  frente.on("error", () => {});
  frente.unref();
}

function trazerParaFrente(pid, { spawnImpl, env, navegador }) {
  const temPid = Number.isSafeInteger(pid) && pid > 0;
  const temNavegador = typeof navegador === "string" && navegador && !/[\0\r\n]/.test(navegador);
  if (!temPid && !temNavegador) return;
  // Com PID: espera a janela daquele processo. Se ele só entregou a aba a um Chrome já aberto e
  // saiu ($h continua zero), ou sem PID válido, procura a janela pelo executável (tentando por
  // até ~15 s) — nunca a do TCF Raio (--app, perfil próprio) nem a do navegador do TCF Raio (outro executável).
  // Só traz a janela se houver UMA candidata: com dois Chromes (diretórios de dados diferentes) não dá para saber qual
  // recebeu a aba, e trazer a errada seria pior que não trazer nenhuma (revisão de Codex e Astra, rodada 7).
  const buscaPid = temPid
    ? "foreach($i in 1..400){ $p=Get-Process -Id " + pid + "; if(!$p){break}; $h=$p.MainWindowHandle; if($h -ne [IntPtr]::Zero){break}; Start-Sleep -Milliseconds 300 };"
    : "";
  const buscaNavegador = temNavegador
    ? "if($h -eq [IntPtr]::Zero){ foreach($i in 1..30){ $hs=@(); foreach($c in @(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\")){ if($c.ExecutablePath -ne '" + aspasPowerShell(navegador) + "' -or $c.CommandLine -match '--type=' -or $c.CommandLine -match '--app=' -or $c.CommandLine -match '" + PERFIL_DA_JANELA_TEXTO + "'){continue}; $q=Get-Process -Id $c.ProcessId; if($q -and $q.MainWindowHandle -ne [IntPtr]::Zero){ $hs+=$q.MainWindowHandle } }; $u=@($hs | Select-Object -Unique); if($u.Count -eq 1){$h=$u[0]; break}; if($u.Count -gt 1){break}; Start-Sleep -Milliseconds 500 } };"
    : "";
  executarParaFrente("$h=[IntPtr]::Zero;" + buscaPid + buscaNavegador, { spawnImpl, env });
}

const PERFIL_DA_JANELA = "janela-perfil";
const PID_DA_JANELA = "janela.pid";

const PERFIL_VIDRO = w.join("vidro", "perfil");

/** Só aceita o executável regular no lugar previsto, sem desvios por links ou junções. */
export function localizarElectron({ env = process.env, ler = readFileSync, lstatImpl = lstatSync, realpathImpl = realpathSync.native } = {}) {
  if (env.TCF_RAIO_SEM_VIDRO === "1") return null;
  try {
    const home = pastaPessoal(env);
    const homeReal = normalizar(realpathImpl(home));
    // No produto, só a pasta do próprio programa (que o instalador controla e o agente de arquivos protege).
    // A pasta de ensaio fora dela só vale com a variável da prévia: nunca carregar executável de pasta solta.
    const instalado = w.join(pastaVidro(env), "electron", "electron.exe");
    const lugares = [instalado];
    if (env.TCF_RAIO_PREVIA_VIDRO === "1") lugares.push(w.join(home, "TCF-Raio-vidro-teste", "electron", "electron.exe"));
    for (const arquivo of lugares) {
      if (!dentroDeLiberado(arquivo, home)) continue;
      try {
        const info = lstatImpl(arquivo);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        const real = normalizar(realpathImpl(arquivo));
        if (real !== w.join(homeReal, w.relative(home, arquivo))) continue;
        if (arquivo === instalado) {
          const selo = w.join(w.dirname(arquivo), "tcf-runtime.txt");
          if (normalizar(realpathImpl(selo)) !== w.join(w.dirname(real), "tcf-runtime.txt") ||
              !lstatImpl(selo).isFile() || ler(selo, "utf8") !== `${manifestoVidro.versao} ${manifestoVidro.sha256}`) continue;
        }
        return real;
      } catch {}
    }
  } catch {}
  return null;
}

/**
 * Fecha a janela de Configurações aberta antes (a de «Vincular computador», ou uma que ficou de
 * outra vez), para nunca sobrar janela morta na tela. Só encerra o processo anotado se ele ainda
 * for a NOSSA janela (o perfil próprio dela aparece na linha de comando).
 */
// O pid anotado só vale se ainda for a NOSSA janela (o perfil próprio dela na linha de comando):
// um pid reaproveitado por outro programa, ou o navegador da pessoa, nunca é tocado.
async function janelaRegistrada(estado, { ler, linha, env = process.env }) {
  let pid;
  try {
    pid = Number(String(await ler(w.join(estado, PID_DA_JANELA), "utf8")).trim());
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const perfil = await perfilDaJanela(pid, linha, env);
  return perfil ? { pid, perfil } : null;
}

async function perfilDaJanela(pid, linha, env) {
  const args = (await linha(pid)).filter(a => typeof a === "string").map(a => a.toLowerCase());
  return [PERFIL_DA_JANELA, PERFIL_VIDRO].find(perfil =>
    args.includes("--user-data-dir=" + w.join(pastaRaio(env), perfil).toLowerCase()));
}

export async function fecharJanelaAnterior(estado, { pidEsperado, ler = readFile, apagar = rm, linha = linhaDeComandoDoPid, encerrar = encerrarArvore, env = process.env, esperaMs = 30_000, pausa = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const pid = (await janelaRegistrada(estado, { ler, linha, env }))?.pid ?? null;
  if (pidEsperado !== undefined && pid !== pidEsperado) return false;
  if (pid !== null) {
    await encerrar(pid);
    for (let esperou = 0; await perfilDaJanela(pid, linha, env); esperou += 250) {
      if (esperou >= esperaMs) throw Error("A janela anterior ainda está fechando. Abra o TCF Raio de novo pelo menu.");
      await pausa(250);
    }
  }
  // A rotina de saída nunca apaga o registro compartilhado: ele pode já ser de outra abertura.
  if (pidEsperado === undefined) await apagar(w.join(estado, PID_DA_JANELA), { force: true }).catch(() => {});
  return pid !== null;
}

/**
 * Traz para a frente o navegador da própria pessoa (Chrome, Edge ou Brave com a extensão), quando
 * é nele que ela precisa clicar. Só escolhe uma janela comum de navegador: a janela de
 * Configurações do TCF Raio (modo aplicativo) fica de fora pelo título. Prefere a janela que
 * mostra o ChatGPT ou a aba «TCF Raio»; nenhum dado sai desta máquina.
 */
export function trazerNavegadorDaPessoaParaFrente({ spawnImpl = spawn, env = process.env, existe = existsSync } = {}) {
  const chrome = chromeInstalado(env, existe);
  const preferirChrome = typeof chrome === "string" && chrome && !/[\0\r\n]/.test(chrome)
    ? "@($j | Where-Object { $_.Path -eq '" + aspasPowerShell(chrome) + "' }) + "
    : "";
  // Reaproveita o mesmo filtro de processos de trazerParaFrente para nunca puxar a janela --app nem o Chromium próprio.
  const busca =
    "$h=[IntPtr]::Zero;" +
    "$alvos=@(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '--app=' -and $_.CommandLine -notmatch '" + PERFIL_DA_JANELA_TEXTO + "' -and $_.ExecutablePath -notmatch 'TCF Raio\\\\chromium' });" +
    "$j=@(foreach($c in $alvos){ $q=Get-Process -Id $c.ProcessId; if($q -and $q.MainWindowHandle -ne [IntPtr]::Zero -and $q.MainWindowTitle -notmatch '^Configura.{1,6}es . TCF Raio'){ $q } });" +
    "$p=@($j | Where-Object { $_.MainWindowTitle -match 'ChatGPT|OpenAI|TCF Raio|Plugins' }) + " + preferirChrome + "@($j | Where-Object { $_.ProcessName -eq 'chrome' }) + $j | Select-Object -First 1;" +
    "if($p){ $h=$p.MainWindowHandle };";
  executarParaFrente(busca, { spawnImpl, env });
  return true;
}

/** Traz para a frente a janela de um processo que o TCF Raio abriu (o navegador dele). */
export function trazerProcessoParaFrente(pid, { spawnImpl = spawn, env = process.env } = {}) {
  trazerParaFrente(pid, { spawnImpl, env });
}

/** Traz para a frente a janela de Configurações que já está aberta. false: não há janela nossa. */
export async function trazerJanelaParaFrente(estado, { vidro, ler = readFile, linha = linhaDeComandoDoPid, spawnImpl = spawn, env = process.env } = {}) {
  const janela = await janelaRegistrada(estado, { ler, linha, env });
  if (!janela || (vidro !== undefined && (janela.perfil === PERFIL_VIDRO) !== vidro)) return false;
  trazerParaFrente(janela.pid, { spawnImpl, env });
  return true;
}

const TIPO_ARRANJO =
  "if(-not('Tcf.Arranjo' -as [type])){Add-Type -Namespace Tcf -Name Arranjo -MemberDefinition '" +
  "[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; } " +
  "[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; } " +
  "[StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; } " +
  "[StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT { public int length; public int flags; public int showCmd; public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition; } " +
  "[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); " +
  "[DllImport(\"user32.dll\")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v); " +
  "[DllImport(\"user32.dll\")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f); " +
  "[DllImport(\"user32.dll\")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i); " +
  "[DllImport(\"user32.dll\")] public static extern uint GetDpiForWindow(IntPtr h); " +
  "[DllImport(\"shcore.dll\")] public static extern int GetDpiForMonitor(IntPtr m, int t, out uint x, out uint y); " +
  "[DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr h, out RECT r); " +
  "[DllImport(\"user32.dll\")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT w); " +
  "[DllImport(\"user32.dll\")] public static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT w); " +
  "[DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int X, int Y, int cx, int cy, uint f); " +
  "[DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int c); " +
  "[DllImport(\"user32.dll\")] public static extern int GetWindowLong(IntPtr h, int i); " +
  "[DllImport(\"user32.dll\")] public static extern int SetWindowLong(IntPtr h, int i, int v); " +
  "[DllImport(\"user32.dll\")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint c, byte a, uint f); " +
  "[DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr h); " +
  "[DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h); " +
  "[DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h); " +
  "[DllImport(\"user32.dll\")] public static extern bool IsZoomed(IntPtr h); " +
  "public delegate bool EnumWindowsProc(IntPtr h, IntPtr l); " +
  "[DllImport(\"user32.dll\")] public static extern bool EnumWindows(EnumWindowsProc f, IntPtr l); " +
  "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); " +
  "'};" +
  "try{[void][Tcf.Arranjo]::SetProcessDpiAwarenessContext([IntPtr](-4))}catch{try{[void][Tcf.Arranjo]::SetProcessDPIAware()}catch{}};";

// 0–255. ~72%: o texto do painel continua legível e dá para ver o navegador por trás.
const OPACIDADE_PAINEL = 185;
const retanguloValido = (r) => r && ["left", "top", "right", "bottom"].every((k) => Number.isFinite(r[k]));
const handleValido = (v) => {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v.trim() : "";
  return /^-?\d+$/.test(s) && s !== "0" ? s : null;
};

/** Calcula o retângulo do painel do TCF na área útil do monitor (respeitando DPI). */
export function calcularArranjoJanelas(monitor) {
  if (!retanguloValido(monitor)) return null;
  const dpi = Number.isFinite(monitor.dpi) && monitor.dpi > 0 ? monitor.dpi : 96;
  const workLeft = Math.trunc(monitor.left);
  const workTop = Math.trunc(monitor.top);
  const workW = Math.trunc(monitor.right) - workLeft;
  const workH = Math.trunc(monitor.bottom) - workTop;
  if (workW <= 0 || workH <= 0) return null;
  const escala = dpi / 96;
  const estreita = workW / escala < 1100;
  if (estreita) {
    const painelH = Math.min(Math.round(260 * escala), Math.max(1, Math.floor(workH / 2)));
    const acimaDoPainel = workH - painelH;
    return {
      estreita: true,
      painel: { x: workLeft, y: workTop + acimaDoPainel, width: workW, height: painelH },
    };
  }
  const painelW = Math.min(Math.round(340 * escala), Math.max(1, Math.floor(workW / 2)));
  const esquerdaDoPainel = workW - painelW;
  return {
    estreita: false,
    painel: { x: workLeft + esquerdaDoPainel, y: workTop, width: painelW, height: workH },
  };
}

const retanguloAplicado = (lido, plano) => (retanguloValido(lido)
  ? { left: Math.trunc(lido.left), top: Math.trunc(lido.top), right: Math.trunc(lido.right), bottom: Math.trunc(lido.bottom) }
  : { left: plano.x, top: plano.y, right: plano.x + plano.width, bottom: plano.y + plano.height });

/**
 * Arruma uma vez somente o painel do TCF, no monitor onde ele está: 340 px lógicos
 * à direita ou faixa inferior em tela estreita. O navegador mantém sua geometria.
 * Sem confirmação de aplicação, limpa o topmost e devolve null para manter o fallback.
 */
export async function arrumarJanelas({
  estado,
  ler = readFile,
  linha = linhaDeComandoDoPid,
  execFileImpl = execFile,
  env = process.env,
  timeout = 15_000,
} = {}) {
  let salvo = null;
  const opcoes = { execFileImpl, env, timeout };
  try {
    const janela = estado && await janelaRegistrada(estado, { ler, linha, env });
    if (!janela) return null;
    // O configurador dispensa a volta por timer. A cápsula restaura seus próprios limites.
    if (janela.perfil === PERFIL_VIDRO) return { vidro: true };
    const pidJanela = janela.pid;
    const scriptLeitura =
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
      TIPO_ARRANJO +
      "$lerWin={param($h)if($h -eq [IntPtr]::Zero){return $null};$r=New-Object Tcf.Arranjo+RECT;if(-not [Tcf.Arranjo]::GetWindowRect($h,[ref]$r)){return $null};$wp=New-Object Tcf.Arranjo+WINDOWPLACEMENT;$wp.length=[System.Runtime.InteropServices.Marshal]::SizeOf($wp);if(-not [Tcf.Arranjo]::GetWindowPlacement($h,[ref]$wp)){return $null};$est=if([Tcf.Arranjo]::IsIconic($h)){'minimizada'}elseif([Tcf.Arranjo]::IsZoomed($h)){'maximizada'}else{'normal'};@{handle=\"$h\";rect=@{left=$r.Left;top=$r.Top;right=$r.Right;bottom=$r.Bottom};normal=@{left=$wp.rcNormalPosition.Left;top=$wp.rcNormalPosition.Top;right=$wp.rcNormalPosition.Right;bottom=$wp.rcNormalPosition.Bottom};showCmd=$wp.showCmd;flags=$wp.flags;estado=$est}};" +
      "$pidJanela=" + pidJanela + ";$lista=New-Object System.Collections.ArrayList;" +
      "$cb=[Tcf.Arranjo+EnumWindowsProc]{param($hw,$l)if([Tcf.Arranjo]::IsWindowVisible($hw)){[uint32]$p=0;[void][Tcf.Arranjo]::GetWindowThreadProcessId($hw,[ref]$p);if($p -eq $pidJanela){[void]$lista.Add($hw)}};$true};" +
      "[void][Tcf.Arranjo]::EnumWindows($cb,[IntPtr]::Zero);$hPainel=[IntPtr]::Zero;if($lista.Count -eq 1){$hPainel=$lista[0]};" +
      "$mon=$null;if($hPainel -ne [IntPtr]::Zero){$m=[Tcf.Arranjo]::MonitorFromWindow($hPainel,2);$mi=New-Object Tcf.Arranjo+MONITORINFO;$mi.cbSize=[System.Runtime.InteropServices.Marshal]::SizeOf($mi);if([Tcf.Arranjo]::GetMonitorInfo($m,[ref]$mi)){[uint32]$dx=0;[uint32]$dy=0;$dpi=96;try{if([Tcf.Arranjo]::GetDpiForMonitor($m,0,[ref]$dx,[ref]$dy) -eq 0 -and $dx -gt 0){$dpi=[int]$dx}}catch{};if($dpi -eq 96){try{$w=[Tcf.Arranjo]::GetDpiForWindow($hPainel);if($w -gt 0){$dpi=[int]$w}}catch{}};$mon=@{left=$mi.rcWork.Left;top=$mi.rcWork.Top;right=$mi.rcWork.Right;bottom=$mi.rcWork.Bottom;dpi=$dpi}}};" +
      "@{monitor=$mon;painel=(& $lerWin $hPainel)} | ConvertTo-Json -Compress -Depth 4";
    const bruto = await consultar(scriptLeitura, [], opcoes);
    const lido = bruto ? JSON.parse(bruto) : null;
    const hPainel = handleValido(lido?.painel?.handle);
    const plano = calcularArranjoJanelas(lido?.monitor);
    if (!hPainel || !plano || !retanguloValido(lido?.painel?.rect) || !retanguloValido(lido?.painel?.normal)) return null;
    const pos = plano.painel;
    salvo = {
      pid: pidJanela, plano, monitor: lido.monitor,
      painel: { handle: hPainel, anterior: lido.painel, aplicado: retanguloAplicado(null, pos) },
    };
    const scriptAplicar =
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + TIPO_ARRANJO +
      `$hp=[IntPtr]::new(${hPainel});[uint32]$pidAtual=0;[void][Tcf.Arranjo]::GetWindowThreadProcessId($hp,[ref]$pidAtual);` +
      `if([Tcf.Arranjo]::IsWindow($hp) -and $pidAtual -eq ${pidJanela}){` +
      // Maximizado/minimizado: volta ao normal pela WINDOWPLACEMENT com SW_SHOWNOACTIVATE (4) — o ShowWindow(…, SW_RESTORE)
      // ATIVAVA o painel e tirava o foco do Chrome (revisão Astra, desenho novo). RECT montado à parte e atribuído inteiro.
      "if([Tcf.Arranjo]::IsIconic($hp) -or [Tcf.Arranjo]::IsZoomed($hp)){$wq=New-Object Tcf.Arranjo+WINDOWPLACEMENT;" +
      "$wq.length=[System.Runtime.InteropServices.Marshal]::SizeOf($wq);[void][Tcf.Arranjo]::GetWindowPlacement($hp,[ref]$wq);" +
      `$rq=New-Object Tcf.Arranjo+RECT;$rq.Left=${pos.x};$rq.Top=${pos.y};$rq.Right=${pos.x + pos.width};$rq.Bottom=${pos.y + pos.height};` +
      "$wq.rcNormalPosition=$rq;$wq.flags=0;$wq.showCmd=4;[void][Tcf.Arranjo]::SetWindowPlacement($hp,[ref]$wq)};" +
      // HWND_TOPMOST; SWP_SHOWWINDOW | SWP_NOACTIVATE preserva o foco do navegador.
      `$ok=[Tcf.Arranjo]::SetWindowPos($hp,[IntPtr](-1),${pos.x},${pos.y},${pos.width},${pos.height},0x0050);` +
      // Painel meio transparente enquanto o robô trabalha: a pessoa vê o navegador por trás (pedido do dono, 13/12).
      // WS_EX_LAYERED (0x80000) + LWA_ALPHA (2). Falhar aqui não desfaz o arranjo.
      `if($ok){try{$ex=[Tcf.Arranjo]::GetWindowLong($hp,-20);[void][Tcf.Arranjo]::SetWindowLong($hp,-20,($ex -bor 0x80000));` +
      `[void][Tcf.Arranjo]::SetLayeredWindowAttributes($hp,0,${OPACIDADE_PAINEL},2)}catch{}};` +
      "$r=New-Object Tcf.Arranjo+RECT;$leu=[Tcf.Arranjo]::GetWindowRect($hp,[ref]$r);" +
      "$rect=if($leu){@{left=$r.Left;top=$r.Top;right=$r.Right;bottom=$r.Bottom}}else{$null};" +
      "@{ok=$ok;painel=$rect}|ConvertTo-Json -Compress -Depth 3}";
    const saida = await consultar(scriptAplicar, [], opcoes);
    const aplicado = saida ? JSON.parse(saida) : null;
    if (aplicado?.ok === true && retanguloValido(aplicado.painel)) {
      salvo.painel.aplicado = retanguloAplicado(aplicado.painel, pos);
      return salvo;
    }
  } catch {}
  // Inclusive timeout/saída inválida depois de SetWindowPos: não deixar topmost abandonado.
  // A restauração usa os prazos dela (NOTOPMOST curto + 30 s), não os 15 s do arranjo (revisão Astra).
  if (salvo) await restaurarJanelas(salvo, { execFileImpl, env });
  return null;
}

/** Retira SEMPRE topmost do painel; só devolve sua geometria/estado se a pessoa não mexeu. */
// Só o essencial para tirar o «sempre no topo» (compila rápido): roda ANTES e separado da devolução do tamanho, com
// uma nova tentativa — se o PowerShell grande estourar o prazo, o painel não fica por cima (revisão Astra, desenho novo).
const TIPO_TOPO =
  "if(-not('Tcf.Topo' -as [type])){Add-Type -Namespace Tcf -Name Topo -MemberDefinition '" +
  "[DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int X, int Y, int cx, int cy, uint f); " +
  "[DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr h); " +
  "[DllImport(\"user32.dll\")] public static extern int GetWindowLong(IntPtr h, int i); " +
  "[DllImport(\"user32.dll\")] public static extern int SetWindowLong(IntPtr h, int i, int v); " +
  "[DllImport(\"user32.dll\")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint c, byte a, uint f); " +
  "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'};";
export function scriptTirarDoTopo(hPainel, pid) {
  return "$ErrorActionPreference='Stop';" + TIPO_TOPO +
    `$hp=[IntPtr]::new(${hPainel});[uint32]$pidAtual=0;[void][Tcf.Topo]::GetWindowThreadProcessId($hp,[ref]$pidAtual);` +
    `if([Tcf.Topo]::IsWindow($hp) -and $pidAtual -eq ${pid}){` +
    // Devolve a opacidade (o painel fica meio transparente só enquanto o robô trabalha). O retorno das APIs é conferido:
    // só vale «ok» com o alpha 255 aplicado ou o estilo em camadas já retirado; senão quem chama tenta de novo (revisão Sol).
    "$op=$false;try{$a=[Tcf.Topo]::SetLayeredWindowAttributes($hp,0,255,2);$ex=[Tcf.Topo]::GetWindowLong($hp,-20);" +
    "[void][Tcf.Topo]::SetWindowLong($hp,-20,($ex -band (-bnot 0x80000)));" +
    "$op=$a -or (([Tcf.Topo]::GetWindowLong($hp,-20) -band 0x80000) -eq 0)}catch{};" +
    // HWND_NOTOPMOST; SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE. Tira do topo mesmo se a opacidade falhou.
    "$topo=[Tcf.Topo]::SetWindowPos($hp,[IntPtr](-2),0,0,0,0,0x0013);if($topo -and $op){'ok'}else{'falhou'}}else{'sem-janela'}";
}

export async function restaurarJanelas(arranjo, { execFileImpl = execFile, env = process.env, timeout = 30_000, pausa = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const resultado = { painel: false };
  try {
    const hPainel = handleValido(arranjo?.painel?.handle);
    if (!hPainel || !Number.isSafeInteger(arranjo.pid) || arranjo.pid <= 1) return resultado;
    for (let vez = 0; vez < 2; vez++) {
      let r = null;
      try { r = await consultar(scriptTirarDoTopo(hPainel, arranjo.pid), [], { execFileImpl, env, timeout: 10_000 }); } catch {}
      if (/^(ok|sem-janela)\s*$/.test(String(r ?? ""))) break;
      if (vez === 0) await pausa(1000);
    }
    const { anterior, aplicado } = arranjo.painel;
    const comandos = [];
    if (anterior?.estado === "minimizada" || anterior?.estado === "maximizada") {
      const showCmd = anterior.estado === "minimizada" ? 7 : 3;
      const norm = retanguloValido(anterior.normal) ? anterior.normal : null;
      if (norm) {
        const flags = Number.isInteger(anterior.flags) ? anterior.flags : 0;
        comandos.push(
          "$wp_hp=New-Object Tcf.Arranjo+WINDOWPLACEMENT;" +
          "$wp_hp.length=[System.Runtime.InteropServices.Marshal]::SizeOf($wp_hp);" +
          `$wp_hp.flags=${flags};$wp_hp.showCmd=${showCmd};` +
          // Struct aninhada: montar RECT à parte e atribuir inteiro (não alterar uma cópia).
          `$rn_hp=New-Object Tcf.Arranjo+RECT;$rn_hp.Left=${Math.trunc(norm.left)};$rn_hp.Top=${Math.trunc(norm.top)};` +
          `$rn_hp.Right=${Math.trunc(norm.right)};$rn_hp.Bottom=${Math.trunc(norm.bottom)};$wp_hp.rcNormalPosition=$rn_hp;` +
          "[void][Tcf.Arranjo]::SetWindowPlacement($hp,[ref]$wp_hp);" +
          `[void][Tcf.Arranjo]::ShowWindow($hp,${showCmd});`
        );
      }
    } else if (retanguloValido(anterior?.rect)) {
      const r = anterior.rect;
      const left = Math.trunc(r.left), top = Math.trunc(r.top);
      const width = Math.trunc(r.right) - left, height = Math.trunc(r.bottom) - top;
      if (width > 0 && height > 0) comandos.push(`[void][Tcf.Arranjo]::SetWindowPos($hp,[IntPtr]::Zero,${left},${top},${width},${height},0x0014);`);
    }
    const comparar = retanguloValido(aplicado)
      ? ['Left', 'Top', 'Right', 'Bottom'].map(k => `$r.${k} -eq ${Math.trunc(aplicado[k.toLowerCase()])}`).join(' -and ')
      : '$false';
    const scriptRestaurar =
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + TIPO_ARRANJO +
      `$hp=[IntPtr]::new(${hPainel});$devolvido=$false;[uint32]$pidAtual=0;[void][Tcf.Arranjo]::GetWindowThreadProcessId($hp,[ref]$pidAtual);` +
      `if([Tcf.Arranjo]::IsWindow($hp) -and $pidAtual -eq ${arranjo.pid}){try{` +
      "$r=New-Object Tcf.Arranjo+RECT;" +
      `if([Tcf.Arranjo]::GetWindowRect($hp,[ref]$r) -and (${comparar})){` +
      comandos.join("") + (comandos.length ? "$devolvido=$true;" : "") +
      "}}catch{}finally{" +
      // HWND_NOTOPMOST; SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE: inclusive se a pessoa moveu.
      "try{[void][Tcf.Arranjo]::SetLayeredWindowAttributes($hp,0,255,2);$ex=[Tcf.Arranjo]::GetWindowLong($hp,-20);" +
      "[void][Tcf.Arranjo]::SetWindowLong($hp,-20,($ex -band (-bnot 0x80000)))}catch{};" +
      "[void][Tcf.Arranjo]::SetWindowPos($hp,[IntPtr](-2),0,0,0,0,0x0013);}};" +
      "@{painel=$devolvido}|ConvertTo-Json -Compress";
    const bruto = await consultar(scriptRestaurar, [], { execFileImpl, env, timeout });
    return { painel: JSON.parse(bruto)?.painel === true };
  } catch {
    return resultado;
  }
}

/**
 * Abre uma página local (as Configurações) como janela de programa: Edge ou Chrome em modo
 * aplicativo (sem abas nem barra de endereço). O Edge vem com o Windows; sem nenhum dos dois,
 * cai no navegador padrão. Só endereços do próprio computador (127.0.0.1) viram janela.
 */
export function abrirJanela(url, opcoes = {}) {
  const { spawnImpl = spawn, env = process.env, localizar = localizarElectron } = opcoes;
  const endereco = new URL(url);
  if (endereco.protocol !== "http:" || endereco.hostname !== "127.0.0.1") return abrirEndereco(url, { spawnImpl, env });
  const electron = opcoes.electronPrevisto !== null && env.TCF_RAIO_SEM_VIDRO !== "1" && localizar({ env });
  if (!electron) {
    const comum = opcoes.electronPrevisto ? opcoes.entradaReserva() : url;
    return comum ? abrirJanelaComum(comum, opcoes) : undefined;
  }
  return abrirJanelaVidro(url, electron, { ...opcoes, spawnImpl, env });
}

function abrirJanelaVidro(url, electron, opcoes) {
  const { spawnImpl, env, registrarPid, entradaReserva, aoFecharVidro } = opcoes;
  const raiz = pastaRaio(env);
  const programa = w.join(raiz, "programa");
  const args = ["--user-data-dir=" + w.join(raiz, PERFIL_VIDRO), w.join(programa, "janela-vidro", "painel.cjs"), url];
  // A primeira entrada pode já ter sido consumida. A página encerrada não abre uma reserva.
  const abrirReserva = () => {
    const reserva = entradaReserva ? entradaReserva() : url;
    return reserva ? abrirJanelaComum(reserva, opcoes) : undefined;
  };
  let filho;
  try {
    filho = spawnImpl(electron, args, { stdio: "ignore", detached: true, windowsHide: false,
      env: { ...env, TCF_JANELA_VIDRO_ICONE: w.join(programa, "logo.png"),
        TCF_JANELA_VIDRO_PAGINA_PID: String(process.pid), TCF_JANELA_VIDRO_GERENCIADA: "1" } });
  } catch { return abrirReserva(); }

  const registro = { pid: filho.pid, arquivo: PID_DA_JANELA, vidro: true };
  function terminou(codigo, sinal) {
    if (!registro.vidro) return; // error pode ser seguido de exit.
    registro.vidro = false;
    registro.pid = undefined;
    if (codigo === 0 && !sinal) return aoFecharVidro?.();
    try { registro.pid = abrirReserva()?.pid; }
    catch { aoFecharVidro?.(); }
  }
  filho.once("error", terminou);
  filho.once("exit", terminou);
  filho.unref();
  if (filho.pid) {
    try { registrarPid?.(filho.pid); }
    catch (erro) { registro.vidro = false; filho.kill(); throw erro; }
    try { trazerParaFrente(filho.pid, { spawnImpl, env }); } catch {}
  }
  return registro;
}

function abrirJanelaComum(url, { spawnImpl = spawn, env = process.env, existe = existsSync, registrarPid } = {}) {
  const pastas = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((p) => typeof p === "string" && /^[A-Z]:\\/i.test(p));
  const candidatos = [];
  for (const base of pastas) candidatos.push(w.join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
  for (const base of pastas) candidatos.push(w.join(base, "Google", "Chrome", "Application", "chrome.exe"));
  const programa = candidatos.find((c) => {
    try {
      return existe(c);
    } catch {
      return false;
    }
  });
  if (!programa) return abrirEndereco(url, { spawnImpl, env });
  // Perfil próprio: a janela é um processo só do TCF Raio (dá para trazer para a frente e fechar
  // depois), sem as perguntas e extensões do navegador da pessoa.
  // A janela nasce pela entrada HTTP do próprio programa. Nascer por arquivo local foi provado na
  // VM em 15/12/2026 e ficou pior (branco igual, caminho do arquivo no título, «Translate» do Edge).
  const app = new URL(url).href;
  const child = spawnImpl(
    programa,
    ["--app=" + app, "--window-name=TCF Raio", "--force-dark-mode", "--window-size=900,660", "--user-data-dir=" + w.join(pastaRaio(env), PERFIL_DA_JANELA), "--no-first-run", "--no-default-browser-check", "--disable-features=Translate,TranslateUI,msEdgeTranslate"],
    { stdio: "ignore", detached: true, windowsHide: false },
  );
  child.on("error", () => abrirEndereco(url, { spawnImpl, env }));
  child.unref();
  if (child.pid) { try { registrarPid?.(child.pid); } catch {} }
  trazerParaFrente(child.pid, { spawnImpl, env });
  return Number.isSafeInteger(child.pid) && child.pid > 0 ? { pid: child.pid, arquivo: PID_DA_JANELA } : undefined;
}

// O navegador do TCF Raio só é aberto no ChatGPT (a aba do Permitir é a extensão que abre).
const PAGINA_DO_NAVEGADOR = "https://chatgpt.com/";
// O robô trabalha com o navegador ATRÁS da janela do TCF Raio. Coberta, a janela do Chromium era dada
// como escondida: a página parava de desenhar e cada clique esperava até o tempo-limite (visto no
// Windows real em 01/12/2026: «Add» do ChatGPT não clicava e cada etapa levava minutos).
export const SEM_CONGELAR = Object.freeze([
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--hide-crash-restore-bubble",
]);

const FASES_NAVEGADOR = new Set(["baixando", "verificando", "extraindo", "pronto", "falhou"]);

/** Fase gravada pelo instalador, ou null se o arquivo não existe (aí vale o comportamento de hoje). */
export function lerFaseNavegador(env = process.env, ler = readFileSync) {
  try {
    const texto = ler(w.join(pastaRaio(env), "programa", "navegador-estado.json"), "utf8");
    const dado = JSON.parse(String(texto).replace(/^\uFEFF/, ""));
    return FASES_NAVEGADOR.has(dado?.fase) ? dado.fase : null;
  } catch {
    return null;
  }
}

/**
 * Roda só o download do navegador, pelo arquivo já instalado na pasta do programa.
 * Argumentos fixos: nada de -Command nem -EncodedCommand (o Defender acusou ClickFix nesse formato).
 */
export function tentarBaixarNavegador({ programa, spawnImpl = spawn, env = process.env } = {}) {
  if (typeof programa !== "string" || !programa || programa.includes("\0")) return false;
  const script = path.join(programa, "baixar-navegador.ps1");
  let info;
  try {
    info = lstatSync(script);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  let child;
  try {
    child = spawnImpl(powershell(env), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
  } catch {
    return false;
  }
  child?.on?.("error", () => {});
  child?.unref?.();
  return true;
}

/**
 * Inicia o agente manualmente pelo lançador instalado na pasta do programa (wscript.exe + lancar.vbs,
 * sem --segundo-plano). Só deve ser chamado quando o agente não está rodando: lancar.vbs sem
 * argumentos e com o agente já vivo abre apenas a janela de configurações.
 */
export function iniciarAgente({ programa, spawnImpl = spawn, env = process.env, lstatSyncImpl = lstatSync } = {}) {
  let pasta = programa;
  if (pasta === undefined) {
    pasta = path.dirname(fileURLToPath(import.meta.url));
    try {
      const info = lstatSyncImpl(path.join(pasta, "lancar.vbs"));
      if (!info.isFile() || info.isSymbolicLink?.()) pasta = undefined;
    } catch {
      pasta = undefined;
    }
    if (!pasta && env?.LOCALAPPDATA) {
      try {
        pasta = w.join(pastaRaio(env), "programa");
      } catch {
        return false;
      }
    }
  }
  if (typeof pasta !== "string" || !pasta || pasta.includes("\0")) return false;
  const script = path.join(pasta, "lancar.vbs");
  let info;
  try {
    info = lstatSyncImpl(script);
  } catch {
    return false;
  }
  if (!info.isFile() || info.isSymbolicLink?.()) return false;
  let child;
  try {
    child = spawnImpl(w.join(sistema32(env), "wscript.exe"), [script], {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
  } catch {
    return false;
  }
  child?.on?.("error", () => {});
  child?.unref?.();
  return true;
}

/**
 * Abre o navegador do TCF Raio (Chromium de código aberto, ao lado do programa, com perfil próprio)
 * já com a extensão carregada, no ChatGPT, e traz a janela para a frente. Devolve false quando o Chromium ou a
 * extensão não estão neste computador: quem chamou explica o que fazer.
 * Enquanto o arquivo de estado existe e a fase não é pronto, também devolve false: o download ainda não acabou.
 */
// O lstat do Node reconhece links e junções no Windows, inclusive nos pais.
// Outros tipos de reparse point e trocas concorrentes do caminho não têm garantia aqui.
export function gravarProgramaWindows({ extensao, publicKey, abertura }) {
  return gravarProgramaNaExtensao({ extensao, publicKey, abertura });
}

export function gravarConfiguracaoNavegador({ extensao, tarefa, gravar = gravarConfiguracaoNaExtensao }) {
  return gravar({ extensao, ...tarefa });
}

export function abrirNavegadorTcf({ extensao, publicKey, abertura, gravarPrograma = gravarProgramaWindows, pagina, spawnImpl = spawn, env = process.env, existe = existsSync, renovar = renovarExtensaoNoPerfil, lerEstado } = {}) {
  if (pagina !== PAGINA_DO_NAVEGADOR) throw new Error("Página inválida para o navegador do TCF Raio.");
  const raio = pastaRaio(env);
  const fase = typeof lerEstado === "function" ? lerEstado() : lerFaseNavegador(env);
  if (typeof fase === "string" && fase !== "pronto") return false;
  const programa = w.join(raio, "chromium", "chrome-win", "chrome.exe");
  const tem = (caminho) => {
    try {
      return existe(caminho);
    } catch {
      return false;
    }
  };
  if (typeof extensao !== "string" || !tem(programa) || !tem(w.join(extensao, "manifest.json"))) return false;
  const perfil = w.join(raio, "chromium-perfil");
  renovar({ extensao, perfil });
  if (publicKey !== undefined) gravarPrograma({ extensao, publicKey, abertura });
  const child = spawnImpl(
    programa,
    ["--user-data-dir=" + perfil, "--load-extension=" + extensao, "--no-first-run", "--no-default-browser-check", ...SEM_CONGELAR, pagina],
    { stdio: "ignore", detached: true, windowsHide: false },
  );
  // O erro de spawn chega no próximo ciclo; PID ausente nunca confirma abertura.
  let falhou = false;
  child.on("error", () => { falhou = true; });
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return false;
  return new Promise((resolve) => setImmediate(() => {
    if (falhou) return resolve(false);
    child.unref();
    trazerParaFrente(child.pid, { spawnImpl, env });
    resolve({ pid: child.pid });
  }));
}

/** Sessão de login: a hora do boot (em minutos) e o nome da sessão. Só a máquina real prova. */
export async function sessaoLogin(env = process.env, { segundosLigado = uptime, agora = Date.now } = {}) {
  const boot = Math.floor((agora() / 1000 - segundosLigado()) / 60);
  return "boot-" + boot + "/" + (env.SESSIONNAME ?? "");
}

/** MachineGuid do Registro, com o mesmo resumo (sha256) do Linux, em outro escopo. */
export async function marcaMaquina({ execFileImpl = execFile, env = process.env } = {}) {
  const programa = w.join(sistema32(env), "reg.exe");
  const saida = await new Promise((done, fail) =>
    execFileImpl(
      programa,
      ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"],
      { windowsHide: true, timeout: 10_000 },
      (error, stdout) => (error ? fail(error) : done(String(stdout))),
    ),
  );
  // A linha inteira: "    MachineGuid    REG_SZ    <guid>" e nada mais nela.
  const guid = saida.match(/^[ \t]*MachineGuid[ \t]+REG_SZ[ \t]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[ \t]*\r?$/im)?.[1];
  if (!guid) throw Error("Identificador de instalação indisponível.");
  return createHash("sha256").update("tcf-cloud-windows-v1\0" + guid.toLowerCase()).digest("base64url");
}

// Com o Windows recém-ligado (o navegador abrindo pela primeira vez), o PowerShell e o
// Get-NetTCPConnection frios passaram de 10 s na VM de teste e a página abriu recusada.
const PROVA_CONEXAO_MS = 30_000;

/** Escopo de uma janela: warmup antecipado, fallback original e cancelamento no close. */
export function criarProvaDeConexao(options = {}) {
  const controller = new AbortController();
  const env = options.env ?? process.env;
  const filhos = new Map();
  let closing = false, finish;
  const closed = new Promise(resolve => { finish = resolve; });
  const executar = options.execFileImpl ?? execFile;
  const execFileImpl = (programa, args, opcoes, callback) => {
    if (closing) { queueMicrotask(() => callback(new Error('janela encerrada'))); return; }
    const child = executar(programa,args,opcoes,callback);
    if (child?.once) {
      const saiu = new Promise(resolve => child.once('close', () => { filhos.delete(child); resolve(); }));
      filhos.set(child,saiu);
    }
    return child;
  };
  const consulta = {...options, execFileImpl, timeout:PROVA_CONEXAO_MS, signal:controller.signal};
  const prova = criarProvaResidente({ ...options, env, programa:powershell(env), spawnImpl:options.spawnImpl ?? spawn,
    avulsa:socket => mesmoUsuarioDaConexao(socket,consulta) });
  return {...prova, closed, close() {
    if (closing) return;
    closing = true;
    controller.abort(); prova.close();
    // O callback de abort não prova que o processo já saiu. Aguarda também os pipes.
    const esperando = [...filhos.values()];
    for (const child of filhos.keys()) { try { child.kill('SIGKILL'); } catch {} }
    Promise.all([prova.closed,...esperando]).then(finish);
  }};
}

/** Prova o dono da ponta cliente exata; falha e resultados ambíguos recusam. */
export async function mesmoUsuarioDaConexao(socket, options = {}) {
  options = { ...options, timeout: PROVA_CONEXAO_MS };
  if (!socketValido(socket)) return false;
  try {
    const sid = await sidAtual(options);
    if (!sid) return false;
    const script = "& { param([int]$localPort,[int]$remotePort) $ErrorActionPreference='Stop'; $c=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort $localPort -RemotePort $remotePort -State Established); if($c.Count -ne 1){exit 1}; $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$c[0].OwningProcess); $o=$p | Invoke-CimMethod -MethodName GetOwnerSid; if($o.ReturnValue -ne 0){exit 1}; $o.Sid }";
    const owner = await consultar(script, [String(socket.remotePort),String(socket.localPort)], options);
    return SID.test(owner) && owner === sid;
  } catch { return false; }
}

/** Argumentos nativos: espaços fora de aspas e barras antes de aspas. */
function argumentosWindows(texto) {
  const args = [];
  let i = 0;
  while (i < texto.length) {
    while (/\s/.test(texto[i] || "") && i < texto.length) i++;
    if (i >= texto.length) break;
    let arg = "", quoted = false;
    while (i < texto.length && (quoted || !/\s/.test(texto[i]))) {
      let slashes = 0;
      while (texto[i] === "\\") { slashes++; i++; }
      if (texto[i] === '"') {
        arg += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2) { arg += '"'; i++; }
        else if (quoted && texto[i+1] === '"') { arg += '"'; i += 2; }
        else { quoted = !quoted; i++; }
      } else {
        arg += "\\".repeat(slashes);
        if (i < texto.length && (quoted || !/\s/.test(texto[i]))) arg += texto[i++];
      }
    }
    args.push(arg);
  }
  return args;
}
export async function linhaDeComandoDoPid(pid, options = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return [];
  try {
    const script = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter \"ProcessId=" + pid + "\").CommandLine | ConvertTo-Json -Compress";
    const text = JSON.parse(await consultar(script, [], options));
    return typeof text === "string" ? argumentosWindows(text) : [];
  } catch { return []; }
}
