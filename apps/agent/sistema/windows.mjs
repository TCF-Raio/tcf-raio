// Camada Windows EXPERIMENTAL (W1–W8 mínimos).
// Falha fechada sem arquivo experimental-windows no pacote; o teste em Windows real
// ainda precisa confirmar ACL, NTFS, portas, subprocessos e instalação.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renovarExtensaoNoPerfil, gravarProgramaNaExtensao, gravarConfiguracaoNaExtensao } from "./perfil-navegador.mjs";
import { createHash } from "node:crypto";
import { lstat as lstatFs, open, readFile, realpath, rm, stat as statFs } from "node:fs/promises";
import { uptime } from "node:os";
import path from "node:path";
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

/** Recusa o token elevado antes de criar estado, ler chave ou abrir o terminal. */
export async function exigirTokenComum(options = {}) {
  try {
    const token = await consultar("$p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){'ELEVADO'}else{'COMUM'}", [], options);
    if (token === "COMUM") return;
  } catch {}
  throw new SistemaNaoSuportado('O TCF Raio não roda como administrador. Rode sem «Executar como administrador»; não foi possível confirmar um token comum.');
}

/** Mesma rotina do instalador, carregada apenas quando o agente Windows inicia. */
export async function protegerEstado(caminho, options = {}) {
  const scriptUrl = path.basename(fileURLToPath(import.meta.url)) === "windows.mjs"
    ? new URL("../../../scripts/windows/proteger-estado.ps1", import.meta.url)
    : new URL("./proteger-estado.ps1", import.meta.url);
  // Logo depois de instalar/atualizar, a janela e o agente partem juntos e fazem esta mesma proteção
  // enquanto o navegador ainda é extraído: o PowerShell pode falhar ou estourar o prazo por instantes
  // (VM, 07/12/2026: «agente-fim.txt» mostrou o agente desistindo aqui e ninguém ficava rodando).
  // Repete algumas vezes; só segue com a confirmação positiva, como antes.
  const tentativas = options.tentativas ?? 4, pausaMs = options.pausaMs ?? 3000;
  let causa;
  for (let tentativa = 1; tentativa <= tentativas; tentativa++) {
    try {
      const script = (await readFile(scriptUrl, "utf8")).replace(/^\uFEFF/, "");
      const resposta = await consultar("& { " + script + "\n}", [base64(caminho)], options);
      if (resposta === "TCF_ESTADO_PRIVADO") return;
      causa = undefined;
    } catch (cause) { causa = cause; }
    if (tentativa < tentativas) await new Promise((ok) => setTimeout(ok, pausaMs));
  }
  if (causa) throw new SistemaNaoSuportado("Não foi possível proteger a DACL exclusiva da pasta de estado; o agente não inicia.", { cause: causa });
  throw new SistemaNaoSuportado("A DACL exclusiva da pasta de estado não foi confirmada; o agente não inicia.");
}

/** Transfere a DACL antes de gravar conteúdo no temporário. Falha deixa o original intacto. */
export async function copiarDacl(original, temporario, options = {}) {
  const script = "& { $ErrorActionPreference='Stop'; $a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0])); $b=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[1])); $acl=Get-Acl -LiteralPath $a; $dacl=$acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access); Set-Acl -LiteralPath $b -AclObject $acl; $n={param($x) $f=if($x -match '^D:([A-Z]*)'){$matches[1]}else{''}; ($f.Contains('P')).ToString() + ($x -replace '^D:[A-Z]*','D:')}; if((& $n ((Get-Acl -LiteralPath $b).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))) -cne (& $n $dacl)){throw 'DACL divergente'}; 'TCF_DACL_COPIADA' }";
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
 * Traz para a frente a janela principal de um processo que o TCF Raio acabou de abrir. O agente
 * roda em segundo plano, e o Windows abriria a janela ATRÁS das outras (só piscando na barra).
 * Espera a janela existir e usa o toque de ALT que libera a troca de primeiro plano.
 */
function trazerParaFrente(pid, { spawnImpl, env }) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const script =
    "$ErrorActionPreference='SilentlyContinue';" +
    "Add-Type -Namespace Tcf -Name Janela -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h); [DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);';" +
    "$h=[IntPtr]::Zero; foreach($i in 1..400){ $p=Get-Process -Id " + pid + "; if(!$p){break}; $h=$p.MainWindowHandle; if($h -ne [IntPtr]::Zero){break}; Start-Sleep -Milliseconds 300 };" +
    "if($h -ne [IntPtr]::Zero){ foreach($i in 1..2){ if([Tcf.Janela]::IsIconic($h)){[void][Tcf.Janela]::ShowWindow($h,9)}; [Tcf.Janela]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [void][Tcf.Janela]::SetForegroundWindow($h); [Tcf.Janela]::keybd_event(0x12,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 1200 } }";
  // -EncodedCommand (UTF-16LE em base64): nenhuma aspa passa pela linha de comando.
  const frente = spawnImpl(powershell(env), ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    stdio: "ignore",
    windowsHide: true,
  });
  frente.on("error", () => {});
  frente.unref();
}

const PERFIL_DA_JANELA = "janela-perfil";
const PID_DA_JANELA = "janela.pid";

/**
 * Fecha a janela de Configurações aberta antes (a de «Vincular computador», ou uma que ficou de
 * outra vez), para nunca sobrar janela morta na tela. Só encerra o processo anotado se ele ainda
 * for a NOSSA janela (o perfil próprio dela aparece na linha de comando).
 */
// O pid anotado só vale se ainda for a NOSSA janela (o perfil próprio dela na linha de comando):
// um pid reaproveitado por outro programa, ou o navegador da pessoa, nunca é tocado.
async function pidDaJanela(estado, { ler, linha, env = process.env }) {
  let pid;
  try {
    pid = Number(String(await ler(w.join(estado, PID_DA_JANELA), "utf8")).trim());
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const argumentos = await linha(pid);
  // O caminho inteiro do perfil (o mesmo que abrirJanela usa), não só o nome da pasta.
  const esperado = ("--user-data-dir=" + w.join(pastaRaio(env), PERFIL_DA_JANELA)).toLowerCase();
  return argumentos.some((a) => typeof a === "string" && a.toLowerCase() === esperado) ? pid : null;
}

export async function fecharJanelaAnterior(estado, { ler = readFile, apagar = rm, linha = linhaDeComandoDoPid, encerrar = encerrarArvore, env = process.env, esperaMs = 5000, pausa = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const pid = await pidDaJanela(estado, { ler, linha, env });
  await apagar(w.join(estado, PID_DA_JANELA), { force: true }).catch(() => {});
  if (pid === null) return false;
  const fechou = await encerrar(pid);
  // A próxima janela usa o mesmo perfil: só abre depois de o processo antigo sumir de verdade
  // (visto em Windows real: abrir no meio do encerramento perdia a janela nova).
  for (let esperou = 0; esperou < esperaMs && (await linha(pid)).length; esperou += 250) await pausa(250);
  await pausa(Math.min(700, esperaMs));
  return fechou;
}

/** Traz para a frente a janela de um processo que o TCF Raio abriu (o navegador dele). */
export function trazerProcessoParaFrente(pid, { spawnImpl = spawn, env = process.env } = {}) {
  trazerParaFrente(pid, { spawnImpl, env });
}

/** Traz para a frente a janela de Configurações que já está aberta. false: não há janela nossa. */
export async function trazerJanelaParaFrente(estado, { ler = readFile, linha = linhaDeComandoDoPid, spawnImpl = spawn, env = process.env } = {}) {
  const pid = await pidDaJanela(estado, { ler, linha, env });
  if (pid === null) return false;
  trazerParaFrente(pid, { spawnImpl, env });
  return true;
}

/**
 * Abre uma página local (as Configurações) como janela de programa: Edge ou Chrome em modo
 * aplicativo (sem abas nem barra de endereço). O Edge vem com o Windows; sem nenhum dos dois,
 * cai no navegador padrão. Só endereços do próprio computador (127.0.0.1) viram janela.
 */
export function abrirJanela(url, { spawnImpl = spawn, env = process.env, existe = existsSync } = {}) {
  const endereco = new URL(url);
  if (endereco.protocol !== "http:" || endereco.hostname !== "127.0.0.1") return abrirEndereco(url, { spawnImpl, env });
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
  const child = spawnImpl(
    programa,
    ["--app=" + endereco.href, "--window-size=900,660", "--user-data-dir=" + w.join(pastaRaio(env), PERFIL_DA_JANELA), "--no-first-run", "--no-default-browser-check", "--disable-features=Translate"],
    { stdio: "ignore", detached: true, windowsHide: false },
  );
  child.on("error", () => abrirEndereco(url, { spawnImpl, env }));
  child.unref();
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
