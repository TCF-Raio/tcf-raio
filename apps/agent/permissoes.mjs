// Permissões que o dono do computador dá ao TCF Raio: quais pastas, se pode alterar
// arquivos, se pode usar o terminal e o navegador. Ficam só neste computador, em
// permissoes.json na pasta interna do agente (que as próprias ferramentas recusam), e
// são conferidas pelo agente a cada ação. Sem o arquivo vale o padrão do sistema (no Linux,
// o acesso total de sempre; no Windows, terminal desligado), mas só quando a pasta de estado
// prova que é a certa (existe, é do usuário e tem o vinculo.json); senão nada é liberado.
import { createHash, randomUUID } from "node:crypto";
import { lstat, open, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { sistema } from "./sistema/index.mjs";

export const PERMISSIONS_FILE = "permissoes.json";
// The binding (written by agent.mjs): its presence proves the state folder is the right one.
export const BINDING_FILE = "vinculo.json";
// While the owner has the permissions page open, the agent does not drive the browser:
// the page lives in the same browser, and the assistant must never reach it.
export const PAGE_LOCK_FILE = "permissoes-aberta.json";
export const PAGE_LOCK_MAX_AGE_MS = 20 * 60_000;
export const MAX_FOLDERS = 50;
const MAX_BYTES = 64 * 1024;
// Onde liberar, com o caminho exato na janela: o ChatGPT repete isso para a pessoa.
const liberar = (onde) => "Para liberar: o titular abre «TCF Raio — Configurações» no menu deste computador, " + onde + " (vale na hora) e pede de novo aqui.";
export const WHERE = liberar("muda essa opção");

export const FULL = Object.freeze({ pastas: null, somenteLeitura: false, terminal: true, navegador: true, ilegivel: false });
/** The default in force with no file on `camada`: FULL on Linux, terminal off on Windows. */
export function fullFor(camada = sistema) {
  const terminal = camada.padraoPermissoes().terminal === true && camada.terminalDisponivel === true;
  return terminal === FULL.terminal ? FULL : Object.freeze({ ...FULL, terminal });
}
// Arquivo ilegível ou inválido: nada é liberado até o dono salvar de novo.
export const NONE = Object.freeze({ pastas: Object.freeze([]), somenteLeitura: true, terminal: false, navegador: false, ilegivel: true });
// No file, and the state folder does not prove it is the right one (missing, someone else's,
// or without vinculo.json): a wrong path must never become full access. Nothing is released.
export const UNPROVEN = Object.freeze({ ...NONE, semProva: true });

/**
 * What is in force for what the owner chose. The terminal reaches the whole computer and
 * can change anything, so it only stays on with every folder open and writing allowed.
 */
export function effective(saved, camada = sistema) {
  const pastas = saved.arquivos === "pastas" ? [...saved.pastas] : null;
  const somenteLeitura = saved.somenteLeitura === true;
  return {
    pastas,
    somenteLeitura,
    // A system without a terminal guard yet (Windows) never turns it on.
    terminal: saved.terminal !== false && !pastas && !somenteLeitura && camada.terminalDisponivel === true,
    navegador: saved.navegador !== false,
    ilegivel: false,
  };
}

/** Checks the stored shape; throws on anything else. Folders are checked by `camada`. */
export function parseSaved(value, camada = sistema) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.versao !== 1) throw Error("formato");
  const { arquivos, pastas = [], somenteLeitura = false, terminal = true, navegador = true } = value;
  if (arquivos !== "tudo" && arquivos !== "pastas") throw Error("arquivos");
  if (
    !Array.isArray(pastas) ||
    pastas.length > MAX_FOLDERS ||
    pastas.some((dir) => typeof dir !== "string" || dir.includes("\0") || dir.length > 4096)
  )
    throw Error("pastas");
  for (const flag of [somenteLeitura, terminal, navegador]) if (typeof flag !== "boolean") throw Error("opções");
  // Each folder in the system's own complete form (Linux: absolute; Windows: C:\… or
  // \\servidor\pasta, never C:pasta, a device, a reserved name or a stream).
  let absolutas;
  try {
    absolutas = pastas.map((dir) => camada.caminhoAbsoluto(dir));
  } catch {
    throw Error("pastas");
  }
  return { versao: 1, arquivos, pastas: absolutas, somenteLeitura, terminal, navegador };
}

export const DEFAULT_SAVED = Object.freeze({ versao: 1, arquivos: "tudo", pastas: [], somenteLeitura: false, terminal: true, navegador: true });
/** The default saved choice on `camada` (the terminal follows the system's default). */
export function defaultSavedFor(camada = sistema) {
  return { ...DEFAULT_SAVED, pastas: [], terminal: camada.padraoPermissoes().terminal === true };
}

/**
 * The owner's choice as stored, read exactly as the agent reads it (readPermissions: no link
 * followed, the system's default when there is no file). Throws when unreadable.
 */
export async function loadSaved(file, { sistema: camada = sistema } = {}) {
  const read = await readPermissions(file, { sistema: camada });
  if (read.emVigor.ilegivel && !read.semProva) throw Error("ilegível");
  return read.salvo;
}

/**
 * Validates what the page sent and writes it (0600, temporary file + rename). Folders
 * must exist; they are stored by their real path. `refused` are the internal folders.
 */
export async function savePermissions(file, input, { home, refused = [], sistema: camada = sistema }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new PermissionError("Dados inválidos.");
  const arquivos = input.arquivos === "pastas" ? "pastas" : input.arquivos === "tudo" ? "tudo" : null;
  if (!arquivos) throw new PermissionError("Escolha entre o computador inteiro e só algumas pastas.");
  const typed = Array.isArray(input.pastas) ? input.pastas : [];
  if (typed.length > MAX_FOLDERS) throw new PermissionError("São no máximo " + MAX_FOLDERS + " pastas.");
  const pastas = [];
  for (const raw of arquivos === "pastas" ? typed : []) {
    if (typeof raw !== "string" || !raw.trim() || raw.includes("\0") || raw.length > 4096)
      throw new PermissionError("Pasta inválida.");
    const text = raw.trim();
    // The text as typed goes through the system's own rules first (on Windows a "C:pasta",
    // a device or a pipe is refused here, before anything turns it into a full path).
    let literal;
    try {
      literal = camada.expandirTil(text, home);
    } catch (error) {
      throw new PermissionError("Pasta inválida: " + (error?.message ?? text));
    }
    let real;
    try {
      real = await realpath(literal);
      if (!(await stat(real)).isDirectory()) throw Error();
    } catch {
      throw new PermissionError("Esta pasta não existe neste computador: " + text);
    }
    for (const dir of refused)
      if (camada.dentroDe(real, await realpath(dir).catch(() => resolve(dir))))
        throw new PermissionError("Esta é uma pasta interna do TCF Raio e nunca é liberada: " + text);
    if (!pastas.includes(real)) pastas.push(real);
  }
  if (arquivos === "pastas" && !pastas.length) throw new PermissionError("Escolha pelo menos uma pasta, ou volte para o computador inteiro.");
  const saved = {
    versao: 1,
    arquivos,
    pastas,
    somenteLeitura: input.somenteLeitura === true,
    terminal: input.terminal !== false,
    navegador: input.navegador !== false,
  };
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const out = await open(temp, "wx", 0o600);
    try {
      await out.writeFile(JSON.stringify(saved, null, 2) + "\n");
      await out.sync();
    } finally {
      await out.close();
    }
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  await camada.sincronizarPasta(dirname(file));
  return saved;
}

export class PermissionError extends Error {}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** Whether `pid` is a permissions page of this program (and not a reused number). */
async function isPermissionsPage(pid) {
  const args = await sistema.linhaDeComandoDoPid(pid);
  // No Mac o ps devolve a linha inteira num item só (os caminhos têm espaço: «Application
  // Support»), então ali a prova é o programa seguido de --permissoes na mesma linha.
  if (sistema.nome === "mac") return args.length === 1 && /\/(?:desktop|pagina-permissoes)\.mjs --permissoes(?: |$)/.test(args[0]);
  return args.includes("--permissoes") && args.some((arg) => /(?:desktop|pagina-permissoes)\.mjs$/.test(arg));
}

/**
 * Marks the page as open. There is one page at a time: the mark is created with an
 * exclusive create, so of two pages opening together only one gets it; the one that
 * finds a mark ends the page that owns it (if it is alive) and tries again.
 * `beat()` renews the mark while it is this page's, puts it back if it is gone, and
 * answers false when another page took over (this one then closes). `release()` removes
 * the mark only while it is this page's.
 */
export async function holdPageLock(statePath) {
  const file = join(statePath, PAGE_LOCK_FILE);
  const mine = randomUUID();
  const content = JSON.stringify({ pid: process.pid, marca: mine });
  const owner = async () => {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      return error.code === "ENOENT" ? null : {};
    }
  };
  const create = async () => {
    try {
      await writeFile(file, content, { mode: 0o600, flag: "wx" });
      return true;
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    }
  };
  for (let round = 0; !(await create()); round++) {
    if (round === 5) throw new PermissionError("As configurações do TCF Raio já estão sendo abertas em outra janela. Feche-a e abra de novo.");
    const previous = await owner();
    const pid = previous?.pid;
    if (Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid && alive(pid) && (await isPermissionsPage(pid))) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
      for (let i = 0; i < 60 && alive(pid); i++) await new Promise((done) => setTimeout(done, 50));
      if (alive(pid)) throw new PermissionError("As configurações do TCF Raio já estão abertas em outra janela e não fecharam. Feche-a e abra de novo.");
    }
    // The mark of a page that is gone (or that just ended) is removed only if it is still that one.
    const now = await owner();
    if (now && now.marca === previous?.marca && now.pid === previous?.pid) await rm(file, { force: true }).catch(() => {});
  }
  return {
    file,
    beat: async () => {
      const current = await owner();
      // Gone: put it back. If another page created it first, that one took over.
      if (current === null) return create().catch(() => true);
      if (current.marca !== mine) return false;
      const now = new Date();
      await utimes(file, now, now).catch(() => {});
      return true;
    },
    release: async () => {
      if ((await owner())?.marca === mine) await rm(file, { force: true }).catch(() => {});
    },
  };
}

/** Whether a permissions page is open now: its process is alive and it renewed the mark lately. */
export async function permissionsPageOpen(statePath, { maxAgeMs = PAGE_LOCK_MAX_AGE_MS } = {}) {
  const file = join(statePath, PAGE_LOCK_FILE);
  let info, pid;
  try {
    info = await stat(file);
    pid = JSON.parse(await readFile(file, "utf8")).pid;
  } catch (error) {
    // A mark that exists but cannot be read counts as open until it ages out.
    if (error.code === "ENOENT") return false;
    return info ? Date.now() - info.mtimeMs <= maxAgeMs : true;
  }
  if (Date.now() - info.mtimeMs > maxAgeMs) return false;
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  return alive(pid);
}

/**
 * Reads the permissions file ONCE: what is saved, what is in force and a mark of that exact
 * version (inode, size, times, mode and a summary of the bytes) all come from the same read.
 * Only a name that really is absent means "no file" (FULL); a link, a folder or anything
 * else in its place, or content that does not parse, releases nothing (NONE).
 */
export async function readPermissions(file, { sistema: camada = sistema } = {}) {
  const fallback = () => defaultSavedFor(camada);
  let handle;
  try {
    // A link in the file's place is refused here, not followed (O_NOFOLLOW on Linux).
    handle = await camada.abrirSemSeguirLink(file);
  } catch (error) {
    if (error.code === "ENOENT")
      return (await stateFolderProven(dirname(file), camada))
        ? { salvo: fallback(), emVigor: fullFor(camada), ilegivel: false, marca: "ausente" }
        : { salvo: fallback(), emVigor: UNPROVEN, ilegivel: false, semProva: true, marca: "sem-prova" };
    return { salvo: fallback(), emVigor: NONE, ilegivel: true, marca: "ilegivel:" + (error.code ?? "erro") };
  }
  // Any failure while reading (a disk error, for instance) releases nothing, like an
  // unreadable file; it never becomes an error of the action being checked.
  try {
    const info = await handle.stat();
    const head = [info.ino, info.size, info.mtimeMs, info.ctimeMs, info.mode].join(":");
    if (!info.isFile() || info.size > MAX_BYTES) return { salvo: fallback(), emVigor: NONE, ilegivel: true, marca: head + ":outro" };
    const bytes = await handle.readFile();
    const marca = head + ":" + createHash("sha256").update(bytes).digest("hex").slice(0, 24);
    try {
      const salvo = parseSaved(JSON.parse(bytes.toString("utf8")), camada);
      return { salvo, emVigor: Object.freeze(effective(salvo, camada)), ilegivel: false, marca };
    } catch {
      return { salvo: fallback(), emVigor: NONE, ilegivel: true, marca };
    }
  } catch (error) {
    return { salvo: fallback(), emVigor: NONE, ilegivel: true, marca: "ilegivel:" + (error?.code ?? "erro") };
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Whether the folder where the permissions file was looked for is really the agent's state
 * folder: it exists, is a folder of this user, and holds vinculo.json (this computer is
 * bound). A missing permissions file only means "the default" when this holds; a wrong path
 * (an empty LOCALAPPDATA, a mixed-up folder) gives nothing instead of full access.
 */
export async function stateFolderProven(dir, camada = sistema) {
  try {
    // Without following links: a link in place of the folder, or a vinculo.json that is a
    // link to the real binding, proves nothing about THIS folder.
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory() || !(await camada.ehDoUsuario(info, dir))) return false;
    const binding = await lstat(join(dir, BINDING_FILE));
    return !binding.isSymbolicLink() && binding.isFile() && (await camada.ehDoUsuario(binding, join(dir, BINDING_FILE))) === true;
  } catch {
    return false;
  }
}

/**
 * `current()` returns the rules in force. The file is tiny and read on every call: a change
 * that keeps the times (a write through a memory map) is seen like any other.
 * An unreadable file gives NONE: nothing is allowed until the owner saves again.
 */
export function createPermissions({ statePath, file = join(statePath, PERMISSIONS_FILE), sistema: camada = sistema }) {
  async function current() {
    const { emVigor } = await readPermissions(file, { sistema: camada });
    return emVigor;
  }
  return { current, file };
}

/** The message for rules that release nothing: unreadable file or unproven state folder. */
export const nothingReleased = (rules) => (rules?.semProva ? refusal.unproven : refusal.unreadable);

/** The reason a rule refuses something, written for the model and the user. */
export const refusal = {
  unproven:
    "O TCF Raio não encontrou a pasta interna deste computador com o vínculo (ou ela não é do usuário), então não sabe onde estão as permissões e, por segurança, não faz nada. Abra o TCF Raio pelo menu do computador para vincular de novo. " + WHERE,
  unreadable: "O arquivo de permissões deste computador está ilegível; por segurança o TCF Raio não faz nada até o titular abrir «TCF Raio — Configurações» no menu do computador e salvar de novo.",
  readOnly: "As permissões deste computador são somente leitura: o TCF Raio vê e lê, mas não altera nada. " + liberar("vai em Arquivos e desliga «Somente leitura»"),
  outside: (path, pastas) =>
    "As permissões deste computador liberam ao TCF Raio só " +
    (pastas.length === 1 ? "esta pasta: " : "estas pastas: ") +
    pastas.join(", ") +
    ". Fica fora delas: " + path + ". " + liberar("vai em Arquivos e adiciona a pasta, ou escolhe «O computador inteiro»"),
  terminal: (rules) =>
    (rules.somenteLeitura
      ? "O terminal está desligado porque as permissões deste computador são somente leitura. "
      : rules.pastas
        ? "O terminal está desligado porque as permissões deste computador liberam só algumas pastas, e um comando de terminal alcança o computador inteiro. "
        : "O terminal está desligado nas permissões deste computador. ") +
    liberar(rules.somenteLeitura || rules.pastas ? "vai em Arquivos, escolhe «O computador inteiro» sem «Somente leitura» e depois liga o Terminal" : "vai em Terminal e liga «Rodar comandos no terminal»"),
  browser: "O controle do navegador está desligado nas permissões deste computador. " + liberar("vai em Navegador e liga «Usar o Chrome pela extensão TCF Raio»"),
  runsByItself: (path) =>
    "Com o terminal desligado, o TCF Raio não grava nos lugares que o computador ou um programa costumam rodar sozinhos: pastas ocultas (como .config, .vscode e .github), arquivos ocultos da pasta pessoal, arquivos de início do terminal e da sessão (como .bashrc e .profile) em qualquer pasta, a pasta .git dos repositórios, .envrc, .npmrc, *.pth e arquivos marcados como executáveis. Seria um jeito de rodar comandos sem o terminal. Fica recusado: " + path + ". Para gravar aí, o titular pode ligar o terminal (só vale com o computador inteiro liberado e sem somente leitura; com ele ligado, o ChatGPT alcança tudo o que o usuário alcança). " + liberar("vai em Terminal e liga «Rodar comandos no terminal»"),
  pageOpen: "As configurações do TCF Raio estão abertas neste computador, e enquanto estiverem abertas o navegador fica parado. Peça ao titular para fechar a janela de configurações e tente de novo.",
  pageOpened: "O titular abriu as configurações do TCF Raio e a ação do navegador foi interrompida. O que já tinha sido feito na página continua feito. O navegador fica parado até a janela de configurações ser fechada; depois, confira com snapshot antes de repetir.",
};
