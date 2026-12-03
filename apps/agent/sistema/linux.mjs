// O que é específico do Linux no agente TCF Raio, movido sem mudar comportamento de
// agent.mjs, files.mjs, tools.mjs, history.mjs, command.mjs e permissoes.mjs (lote S1).
// Pastas (XDG), abrir endereço (xdg-open), marca da máquina (/etc/machine-id), sessão
// (boot_id), caminhos com "/" e sensíveis a maiúsculas, identidade dev:ino, links mágicos
// do /proc, «é programa» (bit x) e «roda sozinho» (arquivos de início), montagens de rede
// (/proc/self/mountinfo) e o shell (/bin/bash -lc).
import { spawn } from "node:child_process";
import { renovarExtensaoNoPerfil, gravarProgramaNaExtensao, gravarConfiguracaoNaExtensao, copiarExtensaoParaPerfil } from "./perfil-navegador.mjs";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { lstat, open, readFile, readlink, realpath as realpathFs, rm, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const nome = "linux";
export const programaGit = "git";
export const suportado = true;
// As ferramentas de arquivo, o terminal e o navegador funcionam neste sistema.
export const ferramentasLiberadas = true;
// O terminal pode ser ligado pelo titular (a guarda do bash existe).
export const terminalDisponivel = true;
export const separador = "/";
// Bandeiras de open() que as ferramentas usam. Se faltarem (undefined) a camada não passa
// no contrato e o agente não inicia: a proteção nunca some calada em «flags | undefined».
export const O_NAO_SEGUIR = constants.O_NOFOLLOW;
export const O_NAO_BLOQUEAR = constants.O_NONBLOCK;
export const BANDEIRAS_EXIGIDAS = Object.freeze(["O_NAO_SEGUIR", "O_NAO_BLOQUEAR"]);

/**
 * O git do PATH só vale se estiver instalado pelo sistema: caminho real fora da pasta pessoal,
 * dono root, sem escrita para grupo/outros, numa pasta também do root. Nunca um nome solto
 * executado de dentro da pasta do projeto.
 */
export async function localizarGit({ env = process.env, home = homedir() } = {}) {
  const homeReal = await realpathFs(home).catch(() => home);
  const doSistema = (info) => info.uid === 0 && (info.mode & 0o022) === 0;
  for (const dir of String(env?.PATH ?? "").split(":")) {
    if (!dir || !isAbsolute(dir)) continue;
    try {
      const real = await realpathFs(join(dir, "git"));
      if (dentroDe(real, homeReal)) continue;
      const [info, pasta] = await Promise.all([stat(real), stat(dirname(real))]);
      if (!info.isFile() || !doSistema(info) || !doSistema(pasta) || (info.mode & 0o111) === 0) continue;
      return real;
    } catch {}
  }
  return null;
}

export function descricao() {
  return { nome: "Linux", shell: "bash", separador: "/" };
}

// ---------- Pastas ----------

export function pastaPessoal() {
  return homedir();
}

export function pastaEstado(env = process.env) {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local/state"), "tcf-cloud-desktop");
}

export function pastaCapturas(home) {
  return join(home, ".cache/tcf-raio/capturas");
}

/** Os lugares em que o programa é instalado (além da pasta do pacote em execução). */
export function pastasDoPrograma(home) {
  return [join(home, ".local/lib/tcf-raio"), join(home, ".local/bin/tcf-raio-agent"), "/usr/lib/tcf-raio", "/usr/bin/tcf-raio-agent"];
}

/** Arquivos de origem do servidor: ao lado do programa e o do .deb. */
export function arquivosDeOrigem(pastaDoPrograma) {
  return [join(pastaDoPrograma, "origin"), "/usr/share/tcf-raio/origin"];
}

/** O caminho que o usuário escreveu, a partir da pasta pessoal ("~" e "~/…"). */
export function expandirTil(input, home) {
  if (input === "~") return home;
  if (input.startsWith("~/")) return resolve(home, input.slice(2));
  return resolve(home, input);
}

// ---------- Caminhos ----------

export const dentroDe = (path, dir) => path === dir || path.startsWith(dir === "/" ? "/" : dir + "/");
// O Linux já distingue maiúsculas: liberar e recusar usam a mesma comparação.
export const dentroDeLiberado = dentroDe;
export const mesmoCaminho = (a, b) => a === b;

/** Um caminho gravado (pastas liberadas): absoluto, com "." e ".." aplicados; lança se não for. */
export function caminhoAbsoluto(texto) {
  if (typeof texto !== "string" || !isAbsolute(texto)) throw new Error("caminho não absoluto");
  return resolve(texto);
}

/** Identidade de um arquivo como o kernel o vê (st_dev:st_ino). */
export const identidade = (info) => info.dev + ":" + info.ino;

/** A identidade de `path` (seguindo links, ou não), ou null se não existir. */
export function identidadeDoCaminho(path, { seguir = true } = {}) {
  return (seguir ? stat : lstat)(path).then((info) => identidade(info), () => null);
}

// What canonical() gives for links in a cycle: a path that is inside nothing.
export const CICLO = "\0ciclo";
// What canonical() gives for a path through a "magic" link of /proc (a process's root,
// cwd, exe, fd or map_files). The kernel follows those into the other process's view of
// the files (even another container's), not to the text readlink returns, so where they
// lead cannot be checked: they are always refused.
export const PROC_LINK = "\0proc";
export const RECUSA_LINK_INTERNO =
  "Caminho recusado: ele passa por um link interno de outro processo (/proc/…/root, cwd, exe ou fd), que leva para fora do que o TCF Raio consegue conferir: ";
const MAGIC_LINK = /^\/proc\/(?:\d+|self|thread-self)(?:\/task\/\d+)?\/(?:root|cwd|exe|fd\/[^/]+|map_files\/[^/]+)$/;
const MAGIC_NAME = /\/(?:root|cwd|exe|fd\/[^/]+|map_files\/[^/]+)$/;
const PROC_SUPER_MAGIC = 0x9fa0;

// Identity of every existing prefix of a path, as the kernel resolves it (st_dev:st_ino).
// Two names for the same folder (a bind mount, the host root seen from a container, a
// /proc mounted somewhere else) have the same identity, so the protected folders and the
// home folder are recognized under any name.
export async function identidades(path) {
  const found = [];
  let current = resolve(path);
  for (;;) {
    const info = await stat(current).catch(() => null);
    if (info) found.push({ path: current, id: identidade(info), info });
    const parent = dirname(current);
    if (parent === current) return found;
    current = parent;
  }
}

/**
 * Where `path` really leads, resolved as the system would when opening or creating it:
 * one component at a time, following every link (also one whose target does not exist
 * yet, since writing through it would create the target) and applying ".." to the real
 * path reached so far. A name that does not exist stays as written.
 */
export async function canonico(path) {
  let pending = resolve(path).split(sep).filter(Boolean);
  let current = sep;
  let hops = 0;
  while (pending.length) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, name);
    if (MAGIC_LINK.test(next)) return PROC_LINK;
    // Fails for anything that is not a link, including a name that does not exist.
    const target = await readlink(next).catch(() => null);
    if (target === null) {
      current = next;
      continue;
    }
    // The same internal links of a /proc mounted somewhere else (a container's /run/host/proc,
    // a chroot): recognized by the kind of file system, not by the name.
    if (MAGIC_NAME.test(next) && (await statfs(dirname(next)).then((info) => info.type === PROC_SUPER_MAGIC, () => false)))
      return PROC_LINK;
    if (++hops > 40) return CICLO;
    if (isAbsolute(target)) current = sep;
    pending = [...target.split(sep).filter(Boolean), ...pending];
  }
  return current;
}

// ---------- Proteções ----------

// File systems that never keep Unix permissions show every file as executable (pen drives in
// FAT, exFAT or NTFS with the kernel's own driver, VirtualBox shared folders): there a file
// only counts as a program when it looks like one (#!, an ELF or Windows MZ header, or a
// .desktop launcher). FUSE, 9p and Windows shares may carry real permissions, so they keep
// the strict rule (fail closed).
const NO_UNIX_MODES = new Set([0x4d44, 0x2011bab0, 0x5346544e, 0x7366746e, 0x786f4256]);
export async function ehPrograma(path, info) {
  if (!info?.isFile() || !(info.mode & 0o111)) return false;
  const type = await statfs(path).then((fs) => fs.type, () => null);
  if (!NO_UNIX_MODES.has(type)) return true;
  if (path.toLowerCase().endsWith(".desktop")) return true;
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return true;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(16), 0, 16, 0);
    const head = buffer.subarray(0, bytesRead).toString("latin1");
    return head.startsWith("#!") || head.startsWith("\x7fELF") || head.startsWith("MZ") || head.startsWith("[Desktop Entry]");
  } finally {
    await handle.close();
  }
}

// The most common places the computer, or a program the user opens, runs by itself:
// anything inside a hidden folder (.config/autostart, .local/share/applications, .ssh,
// .vscode, .venv, .idea, .git with its config and hooks…), hidden files right under the
// home folder (.bashrc, .profile…), git repositories (*.git), and .envrc/.npmrc/.pth files.
// With the terminal off, the file tools never write there. This is a list of the usual
// places, not all of them: the settings window says that only read-only stops every write.
// Shell and session start files, also when kept elsewhere and linked into the home folder
// (dotfiles managed by stow and the like). Names are compared the way a drive that ignores
// case does: in lowercase and without trailing dots and spaces (.NPMRC and ".npmrc." can be
// the same file as .npmrc).
const RUNS_BY_NAME = new Set([".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".bash_aliases", ".profile", ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout", ".kshrc", ".mkshrc", ".cshrc", ".tcshrc", ".login", ".logout", ".xprofile", ".xsession", ".xsessionrc", ".xinitrc", ".pam_environment", ".inputrc", ".gitconfig", ".vimrc", ".exrc", ".gdbinit", ".tmux.conf", ".screenrc", ".rprofile", ".envrc", ".npmrc"]);
export function rodaSozinho(real, homeReal) {
  if (real !== homeReal && dentroDe(real, homeReal) && relative(homeReal, real).split(sep)[0].startsWith(".")) return true;
  const parts = real.split(sep).filter(Boolean).map((part) => part.toLowerCase());
  if (parts.slice(0, -1).some((part) => part.startsWith(".") && part !== "." && part !== "..")) return true;
  for (let i = 0; i < parts.length; i++) parts[i] = parts[i].replace(/[. ]+$/, "") || parts[i];
  const name = parts.at(-1) ?? "";
  if (parts.some((part) => part === ".git" || part.endsWith(".git"))) return true;
  return RUNS_BY_NAME.has(name) || name.endsWith(".pth");
}

// Pastas do sistema que a busca nunca percorre.
export const pastasQueBuscaPula = Object.freeze(["/proc", "/sys", "/dev"]);

// Network and FUSE mounts (sshfs, gvfs, NFS, SMB…) can hang readdir/stat for minutes.
const REMOTE_FS = /^(?:fuse(?:\..+)?|nfs4?|cifs|smb3?|smbfs|sshfs|9p|afs|ncpfs|davfs|glusterfs|ceph|lustre|gpfs|beegfs)$/;
const DESKTOP_MOUNTS = /^\/run\/user\/\d+\/(?:gvfs|doc)(?:\/|$)/;
/** Montagens da sessão gráfica (gvfs, portal de documentos) que a busca pula. */
export const montagemDaSessao = (path) => DESKTOP_MOUNTS.test(path);

export function montagensRemotas(mountinfo) {
  const points = new Set();
  for (const line of String(mountinfo).split("\n")) {
    const fields = line.split(" ");
    const dash = fields.indexOf("-");
    if (dash < 6 || !REMOTE_FS.test(fields[dash + 1] ?? "")) continue;
    points.add(fields[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))));
  }
  return points;
}

export const lerTabelaMontagens = () => readFile("/proc/self/mountinfo", "utf8");

// ---------- Arquivo ----------

/** Grava no disco a troca de nome feita na pasta (rename durável). Falha = erro. */
export async function sincronizarPasta(dir) {
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Abre para leitura recusando um link no lugar do arquivo (O_NOFOLLOW) e sem travar num FIFO. */
export function abrirSemSeguirLink(file) {
  return open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
}

/** O dono dos arquivos que o agente cria (para devolver o dono original ao substituir). */
export function donoDoProcesso() {
  return { uid: process.getuid(), gid: process.getgid() };
}

/** Se a pasta (ou o arquivo) é do usuário que roda o agente. */
export const ehDoUsuario = (info) => info.uid === process.getuid();

/** Nome plano de um caminho para a cópia de recuperação ("/home/a/b" → "home__a__b"). */
export function nomeDaCopia(path) {
  return path.replace(/^\/+/, "").split("/").join("__") || "raiz";
}

// ---------- Permissões ----------

/** O padrão quando o titular ainda não salvou nada: acesso total, terminal ligado. */
export function padraoPermissoes() {
  return { terminal: true };
}

// ---------- Terminal ----------

export function shell(comando) {
  return { programa: "/bin/bash", argumentos: ["-lc", comando] };
}

// ---------- Processo ----------

export function abrirEndereco(url) {
  const child = spawn("/usr/bin/xdg-open", [url], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

const PERFIL_DA_JANELA = "janela-perfil";
const PID_DA_JANELA = "janela.pid";

/** Fecha a janela anterior somente se o pid ainda usar o perfil próprio das Configurações. */
export async function fecharJanelaAnterior(estado, { ler = readFile, apagar = rm, linha = linhaDeComandoDoPid, matar = process.kill, esperaMs = 5000, pausa = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  let pid;
  try {
    pid = Number(String(await ler(join(estado, PID_DA_JANELA), "utf8")).trim());
  } catch {}
  await apagar(join(estado, PID_DA_JANELA), { force: true }).catch(() => {});
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  const nossaJanela = async () => (await linha(pid)).some((a) =>
    typeof a === "string" && a.startsWith("--user-data-dir=") && a.endsWith("/tcf-raio/" + PERFIL_DA_JANELA));
  try {
    if (!(await nossaJanela())) return false;
    await matar(pid, "SIGTERM");
    // A próxima janela usa o mesmo perfil: aguarda a saída antes de abri-la.
    for (let esperou = 0; esperou < esperaMs; esperou += 250) {
      if (!(await nossaJanela())) return true;
      await pausa(250);
    }
    // Confere de novo: um pid reaproveitado por outro programa nunca recebe SIGKILL.
    if (await nossaJanela()) await matar(pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/** Página local (Configurações) como janela de programa: Chromium/Chrome/Edge com --app; senão, xdg-open. */
export function abrirJanela(url, { spawnImpl = spawn, env = process.env, existe = existsSync } = {}) {
  const endereco = new URL(url);
  if (endereco.protocol !== "http:" || endereco.hostname !== "127.0.0.1") return abrirEndereco(url);
  const programa = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/microsoft-edge", "/snap/bin/chromium"].find((c) => {
    try {
      return existe(c);
    } catch {
      return false;
    }
  });
  if (!programa) return abrirEndereco(url);
  const perfil = join(env.XDG_DATA_HOME || join(homedir(), ".local/share"), "tcf-raio", PERFIL_DA_JANELA);
  const child = spawnImpl(programa, ["--app=" + endereco.href, "--window-size=900,660", "--user-data-dir=" + perfil, "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--disable-features=Translate", "--class=tcf-raio"], { stdio: "ignore", detached: true });
  child.on("error", () => abrirEndereco(url));
  child.unref();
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

/**
 * Abre o Chromium (o Chrome estável não carrega extensão por fora da loja) com perfil próprio do
 * TCF Raio, a extensão carregada, no ChatGPT. Devolve false sem Chromium ou sem a extensão.
 */
export function abrirNavegadorTcf({ extensao, publicKey, abertura, gravarPrograma = gravarProgramaNaExtensao, copiar = copiarExtensaoParaPerfil, pagina, spawnImpl = spawn, env = process.env, existe = existsSync, renovar = renovarExtensaoNoPerfil } = {}) {
  if (pagina !== PAGINA_DO_NAVEGADOR) throw new Error("Página inválida para o navegador do TCF Raio.");
  const tem = (caminho) => {
    try {
      return existe(caminho);
    } catch {
      return false;
    }
  };
  const programa = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"].find(tem);
  if (typeof extensao !== "string" || !programa || !tem(join(extensao, "manifest.json"))) return false;
  const perfil = join(env.XDG_DATA_HOME || join(homedir(), ".local/share"), "tcf-raio", "chromium-perfil");
  if (publicKey !== undefined) extensao = copiar({ extensao, perfil });
  renovar({ extensao, perfil });
  if (publicKey !== undefined) gravarPrograma({ extensao, publicKey, abertura });
  const child = spawnImpl(programa, ["--user-data-dir=" + perfil, "--load-extension=" + extensao, "--no-first-run", "--no-default-browser-check", "--password-store=basic", ...SEM_CONGELAR, pagina], { stdio: "ignore", detached: true });
  // O erro de spawn chega no próximo ciclo; PID ausente nunca confirma abertura.
  let falhou = false;
  child.on("error", () => { falhou = true; });
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return false;
  return new Promise((resolve) => setImmediate(() => {
    if (falhou) return resolve(false);
    child.unref();
    resolve(true);
  }));
}

/**
 * No Linux o TCF Raio usa o Chromium do sistema (o Chrome estável não carrega extensão por fora da
 * loja). Sem ele, reinstalar o TCF Raio não adianta: a mensagem diz o que instalar (03/12/2026).
 */
export function mensagemSemNavegador({ existe = existsSync } = {}) {
  const tem = (caminho) => {
    try {
      return existe(caminho);
    } catch {
      return false;
    }
  };
  if (["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"].some(tem)) return undefined;
  return "O navegador do TCF Raio não abriu: falta o Chromium neste computador (o Google Chrome não serve para esta etapa). Abra o Terminal, rode «sudo snap install chromium» (ou «sudo apt install chromium») e clique de novo.";
}

export function gravarConfiguracaoNavegador({ tarefa, env = process.env, gravar = gravarConfiguracaoNaExtensao }) {
  const extensao = join(env.XDG_DATA_HOME || join(homedir(), ".local/share"), "tcf-raio", "chromium-perfil", "tcf-extensao");
  return gravar({ extensao, ...tarefa });
}

/** Identifies the login session: autostart asks for a pairing at most once per session. */
export async function sessaoLogin(env = process.env) {
  let boot = "";
  try {
    boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
  } catch {}
  return boot + "/" + (env.XDG_SESSION_ID ?? "");
}

export async function marcaMaquina() {
  // Scoped pseudonymous identifier; reinstallation and VM behavior must be considered in anti-abuse.
  const machine = (await readFile("/etc/machine-id", "utf8")).trim();
  if (!/^[a-f0-9]{32}$/i.test(machine)) throw Error("Identificador de instalação indisponível.");
  return createHash("sha256").update("tcf-cloud-linux-v1\0" + machine).digest("base64url");
}

/** Os argumentos com que o processo `pid` foi iniciado ([] se não der para saber). */
export async function linhaDeComandoDoPid(pid) {
  return (await readFile("/proc/" + pid + "/cmdline", "utf8").catch(() => "")).split("\0");
}

// Mesmas regras Linux, agora declaradas também no contrato.
export { checkCommand } from "../command-guard.mjs";
export async function mesmoUsuarioDaConexao(socket, { uid = process.getuid() } = {}) {
  if (uid === undefined || !socket.remotePort || !socket.localPort) return false;
  if (socket.remoteAddress !== "127.0.0.1" || socket.localAddress !== "127.0.0.1") return false;
  // The server listens on 127.0.0.1 (IPv4) only. The client's end of this connection is
  // the line whose local side is 127.0.0.1:<the connection's remote port> and whose
  // remote side is 127.0.0.1:<the server's port>; addresses are little-endian hex.
  const end = (port) => "0100007F:" + port.toString(16).toUpperCase().padStart(4, "0");
  const text = await readFile("/proc/net/tcp", "utf8").catch(() => "");
  const owners = [];
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length >= 8 && fields[1] === end(socket.remotePort) && fields[2] === end(socket.localPort)) owners.push(Number(fields[7]));
  }
  // Exactly one line is expected; anything else is not confirmed.
  return owners.length === 1 && owners[0] === uid;
}
/** O executor Linux usa sua rotina existente de grupos POSIX. */
export async function encerrarArvore(pid) {
  try { process.kill(-pid, "SIGKILL"); return true; } catch { return false; }
}
