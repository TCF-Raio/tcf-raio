// Ferramentas de arquivo em Node puro, com as permissões do usuário Linux.
// Substituir e editar gravam num temporário da mesma pasta e trocam por rename:
// uma falha no meio nunca deixa o arquivo pela metade. A pasta de estado do
// agente (chave do vínculo) e a do programa são recusadas, contra acidentes e
// injeção de instruções; não é um isolamento, porque executar_comando tem
// acesso total.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  chmod,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readlink,
  realpath,
  rename,
  stat,
  symlink,
  unlink,
  utimes,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { LIMITS } from "../../packages/protocol/files.mjs";
import { criarCodigo } from "./codigo.mjs";
import { CommandError, runCommand } from "./command.mjs";
import { criarProjetos } from "./projetos.mjs";
import { FULL, nothingReleased, refusal } from "./permissoes.mjs";
import { sistema } from "./sistema/index.mjs";
import { SEM_IDENTIDADE } from "./sistema/contrato.mjs";

// "As pastas /proc, /sys e /dev não são pesquisadas: "
const skippedMessage = (dirs) =>
  "As pastas " + (dirs.length > 1 ? dirs.slice(0, -1).join(", ") + " e " + dirs.at(-1) : dirs.join("")) + " não são pesquisadas: ";

const AVISO_PERMISSOES = "As permissões mudaram; a busca foi interrompida. Comece outra.";
const AVISO_MOVE = "Interrompida porque um arquivo foi movido; comece outra busca.";
const MAX_SEARCH_LINE_BYTES = 1024 * 1024;
const MAX_RG_PENDING_LINES = 32;
const LIST_FIELD_CHARS = 300;

const remoteSkippedMessage = (root, rootReal) =>
  "Montagens de rede ou FUSE não são pesquisadas: " + (rootReal && rootReal !== root ? root + " -> " + rootReal : root);

const regrasDaBusca = (rules) => ({
  ilegivel: rules?.ilegivel === true,
  pastas: Array.isArray(rules?.pastas) ? [...rules.pastas] : null,
});

const mesmasRegras = (antes, agora) => {
  if (!antes || !agora || Boolean(antes.ilegivel) !== Boolean(agora.ilegivel)) return false;
  if (antes.pastas === null || agora.pastas === null) return antes.pastas === agora.pastas;
  if (antes.pastas.length !== agora.pastas.length) return false;
  const left = [...antes.pastas].sort();
  const right = [...agora.pastas].sort();
  return left.every((item, index) => item === right[index]);
};

const clipListField = (value) => {
  const clean = String(value ?? "").replace(/[\u0000-\u001F\u007F]/g, "");
  return clean.length > LIST_FIELD_CHARS ? clean.slice(0, LIST_FIELD_CHARS) : clean;
};

export class ToolError extends Error {
  constructor(message, { blocked = false, osCode, timedOut = false } = {}) {
    super(message);
    this.blocked = blocked;
    // Preserva só o sinal necessário quando a exceção do sistema vira texto para a pessoa.
    if (osCode === "EPERM" || osCode === "EACCES") this.permissionDenied = true;
    if (timedOut) this.timedOut = true;
  }
}
export const PROCESS_NOT_AVAILABLE = "Processos longos ainda não estão disponíveis no Windows nesta versão. Use executar_comando.";

const ERRORS = {
  ENOENT: "não existe",
  EACCES: "sem permissão",
  EPERM: "operação não permitida",
  EISDIR: "é uma pasta",
  ENOTDIR: "um dos componentes não é uma pasta",
  EEXIST: "já existe",
  ENOTEMPTY: "a pasta não está vazia",
  ENOSPC: "disco cheio",
  EROFS: "sistema de arquivos somente leitura",
  ELOOP: "links simbólicos em ciclo",
  ENAMETOOLONG: "nome longo demais",
  EBUSY: "recurso ocupado",
  EINVAL: "operação inválida",
  EXDEV: "origem e destino estão em discos diferentes",
  ETXTBSY: "arquivo em uso",
  EMFILE: "arquivos abertos demais",
  EFBIG: "arquivo maior que o limite permitido pelo sistema",
  EDQUOT: "cota de disco esgotada",
  EIO: "erro de entrada e saída no disco",
};

export function describeError(error, path) {
  if (error instanceof ToolError || error instanceof CommandError) return error.message;
  const reason = ERRORS[error?.code] ?? "falha " + (error?.code ?? "inesperada");
  return path ? reason[0].toUpperCase() + reason.slice(1) + ": " + path : reason;
}

export function resolvePath(input, home) {
  return sistema.expandirTil(input, home);
}

// Linux-specific pieces live in sistema/linux.mjs (moved without change, lote S1). These
// use this computer's layer; createTools takes the layer as a parameter (tests inject one).
const unique = (values) => [...new Set(values)];
export const looksLikeProgram = (path, info) => sistema.ehPrograma(path, info);
export const runsByItself = (real, homeReal) => sistema.rodaSozinho(real, homeReal);

/**
 * Lets many actions run together and gives one action the place to itself (see
 * files.mjs). Requests are served in order, so a waiting exclusive one holds back the
 * shared ones that come after it. `exclusive(waitMs)` gives up after `waitMs` (and
 * leaves the queue) instead of waiting forever behind an action that never ends.
 */
export function createTopologyLock() {
  let readers = 0,
    writer = false;
  const queue = [];
  const advance = () => {
    while (queue.length) {
      const head = queue[0];
      if (head.exclusive ? readers || writer : writer) return;
      queue.shift();
      if (head.exclusive) writer = true;
      else readers++;
      head.go();
      if (head.exclusive) return;
    }
  };
  const acquire = (exclusive, waitMs) =>
    new Promise((resolveLock, rejectLock) => {
      let released = false,
        timer;
      const entry = {
        exclusive,
        go: () => {
          clearTimeout(timer);
          resolveLock(() => {
            if (released) return;
            released = true;
            if (exclusive) writer = false;
            else readers--;
            advance();
          });
        },
      };
      queue.push(entry);
      if (waitMs !== undefined)
        timer = setTimeout(() => {
          const at = queue.indexOf(entry);
          if (at < 0) return;
          queue.splice(at, 1);
          advance();
          rejectLock(new ToolError("Há outras ações em andamento neste computador, e mover espera elas terminarem. Nada foi movido; tente de novo em instantes."));
        }, waitMs);
      advance();
    });
  return { shared: () => acquire(false), exclusive: (waitMs) => acquire(true, waitMs) };
}

/**
 * Glob with * and ? matched in O(name × pattern) without backtracking blow-up
 * (a RegExp built from "*a*a*a…b" takes exponential time).
 */
export function globMatcher(pattern) {
  const p = Array.from(pattern.replace(/\*{2,}/g, "*"));
  return (name) => {
    const s = Array.from(name);
    let i = 0,
      j = 0,
      star = -1,
      mark = 0;
    while (i < s.length) {
      if (j < p.length && (p[j] === "?" || p[j] === s[i])) {
        i++;
        j++;
      } else if (j < p.length && p[j] === "*") {
        star = j++;
        mark = i;
      } else if (star !== -1) {
        j = star + 1;
        i = ++mark;
      } else return false;
    }
    while (j < p.length && p[j] === "*") j++;
    return j === p.length;
  };
}

function fileGlobMatcher(rawPattern) {
  const trimmed = String(rawPattern ?? "").trim();
  if (!trimmed) return null;
  const negated = trimmed.startsWith("!");
  const body = negated ? trimmed.slice(1) : trimmed;
  const parts = [];
  const brace = body.match(/^(.*)\{([^{}]+)\}(.*)$/);
  if (brace) {
    for (const alt of brace[2].split(",")) parts.push(brace[1] + alt + brace[3]);
  } else {
    parts.push(body);
  }
  const matchers = parts.map((part) => {
    const clean = part.replace(/^\.\//, "");
    const hasSlash = clean.includes("/") || clean.includes("\\");
    const norm = clean.replaceAll("\\", "/").toLowerCase();
    const fn = globMatcher(norm);
    return (name, relPath) => fn((hasSlash ? relPath.replaceAll("\\", "/") : name).toLowerCase());
  });
  return (name, relPath = name) => {
    const hit = matchers.some((m) => m(name, relPath));
    return negated ? !hit : hit;
  };
}

const JS_SEARCH_WORKER_CODE = `
const { createReadStream } = require("node:fs");
const { StringDecoder } = require("node:string_decoder");
const { parentPort, workerData } = require("node:worker_threads");
const { Buffer } = require("node:buffer");

const { padrao, regex, diferenciar_maiusculas, contexto, maxLineChars } = workerData;
const re = regex ? new RegExp(padrao, diferenciar_maiusculas ? "u" : "iu") : null;
const needle = !regex ? (diferenciar_maiusculas ? padrao : padrao.toLowerCase()) : null;

const MAX_LINE_BYTES = 1024 * 1024;

function cutToBytes(text, maxBytes) {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

function clip(line) {
  return line.length > maxLineChars ? line.slice(0, maxLineChars) : line;
}

function matchColumn(line) {
  if (re) {
    re.lastIndex = 0;
    const m = re.exec(line);
    return m ? m.index + 1 : 0;
  }
  const hay = diferenciar_maiusculas ? line : line.toLowerCase();
  const idx = hay.indexOf(needle);
  return idx >= 0 ? idx + 1 : 0;
}

async function searchFile(filePath, maxRemaining) {
  const matches = [];
  const recent = [];
  const pending = [];
  let lineNum = 0;

  const emit = (item) => {
    if (matches.length < maxRemaining) matches.push(item);
  };

  const processLine = (rawLine) => {
    lineNum++;
    const line = rawLine.endsWith("\\r") ? rawLine.slice(0, -1) : rawLine;
    const text = clip(line);
    if (contexto > 0) {
      for (const m of pending) {
        if (lineNum > m.linha && lineNum <= m.linha + contexto) m.depois.push(text);
      }
      while (pending.length && lineNum >= pending[0].linha + contexto) {
        emit(pending.shift());
      }
    }
    if (matches.length + pending.length < maxRemaining) {
      const col = matchColumn(line);
      if (col > 0) {
        if (contexto > 0) {
          pending.push({
            arquivo: filePath,
            linha: lineNum,
            coluna: col,
            texto: text,
            antes: recent.slice(),
            depois: [],
          });
        } else {
          emit({ arquivo: filePath, linha: lineNum, coluna: col, texto: text });
        }
      }
    }
    if (contexto > 0) {
      recent.push(text);
      if (recent.length > contexto) recent.shift();
    }
  };

  await new Promise((resolve) => {
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    const decoder = new StringDecoder("utf8");
    let carry = "";
    let discarding = false;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      stream.destroy();
      resolve();
    };
    const pushText = (text) => {
      let rest = text;
      while (rest) {
        if (matches.length >= maxRemaining) return finish();
        if (discarding) {
          const nl = rest.indexOf("\\n");
          if (nl === -1) return;
          discarding = false;
          if (carry) {
            processLine(carry);
            carry = "";
            if (matches.length >= maxRemaining) return finish();
          }
          rest = rest.slice(nl + 1);
          continue;
        }
        const nl = rest.indexOf("\\n");
        const piece = nl === -1 ? rest : rest.slice(0, nl);
        const room = MAX_LINE_BYTES - Buffer.byteLength(carry);
        if (Buffer.byteLength(piece) > room) {
          if (room > 0) carry += cutToBytes(piece, room);
          if (nl === -1) {
            discarding = true;
            return;
          }
          processLine(carry);
          carry = "";
          rest = rest.slice(nl + 1);
          if (matches.length >= maxRemaining) return finish();
          continue;
        }
        carry += piece;
        if (nl === -1) return;
        processLine(carry);
        carry = "";
        rest = rest.slice(nl + 1);
        if (matches.length >= maxRemaining) return finish();
      }
    };
    stream.on("data", (chunk) => pushText(decoder.write(chunk)));
    stream.on("end", () => {
      pushText(decoder.end());
      if (carry && matches.length < maxRemaining) processLine(carry);
      carry = "";
      discarding = false;
      finish();
    });
    stream.on("close", () => finish());
    stream.on("error", () => finish());
  });

  while (pending.length && matches.length < maxRemaining) {
    emit(pending.shift());
  }
  return matches;
}

parentPort.on("message", async (msg) => {
  if (msg.type === "file") {
    try {
      const matches = await searchFile(msg.path, msg.maxRemaining);
      parentPort.postMessage({ id: msg.id, ok: true, matches });
    } catch (err) {
      parentPort.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) });
    }
  }
});
`;

export const remoteMounts = (mountinfo) => sistema.montagensRemotas(mountinfo);

// Serializes writes, edits and moves of the same file, including aliases by
// symbolic link (real path) and by hard link (device and inode).
function createLocks(camada = sistema) {
  const tails = new Map();
  async function acquire(key) {
    const previous = tails.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise((done) => (release = done));
    const tail = previous.then(() => current);
    tails.set(key, tail);
    await previous;
    return () => {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    };
  }
  return async function withLocks(paths, task) {
    const keys = [];
    for (const path of paths) {
      keys.push("p:" + (await camada.canonico(path)));
      // null: the name does not exist (nothing to share). SEM_IDENTIDADE (Windows, no
      // trustworthy identity) is one key for all of them: they wait for each other.
      const id = await camada.identidadeDoCaminho(path);
      if (id) keys.push("i:" + id);
    }
    const releases = [];
    try {
      for (const key of unique(keys).sort()) releases.push(await acquire(key));
      return await task();
    } finally {
      for (const release of releases.reverse()) release();
    }
  };
}

const encoder = new TextEncoder();
const jsonBytes = (value) => encoder.encode(JSON.stringify(value)).byteLength;

/** Builds a result that fits the transport, shrinking the variable part when needed. */
export function fit(build, size, minimum = 0) {
  let current = size;
  for (let round = 0; round < 40; round++) {
    const result = build(current);
    const used = jsonBytes(result);
    if (used <= LIMITS.resultBytes || current <= minimum) return result;
    current = Math.max(minimum, Math.floor(current * Math.min(0.9, LIMITS.resultBytes / used)));
  }
  return build(minimum);
}

function kind(entry) {
  if (entry.isSymbolicLink()) return "link";
  if (entry.isDirectory()) return "pasta";
  if (entry.isFile()) return "arquivo";
  return "outro";
}

function modeString(mode) {
  const type =
    (mode & constants.S_IFMT) === constants.S_IFDIR
      ? "d"
      : (mode & constants.S_IFMT) === constants.S_IFLNK
        ? "l"
        : (mode & constants.S_IFMT) === constants.S_IFREG
          ? "-"
          : "?";
  const bits = "rwxrwxrwx"
    .split("")
    .map((ch, i) => (mode & (0o400 >> i) ? ch : "-"));
  if (mode & 0o4000) bits[2] = bits[2] === "x" ? "s" : "S";
  if (mode & 0o2000) bits[5] = bits[5] === "x" ? "s" : "S";
  if (mode & 0o1000) bits[8] = bits[8] === "x" ? "t" : "T";
  return type + bits.join("");
}

const MAGIC = [
  [[0x89, 0x50, 0x4e, 0x47], "image/png"],
  [[0xff, 0xd8, 0xff], "image/jpeg"],
  [[0x47, 0x49, 0x46, 0x38], "image/gif"],
  [[0x25, 0x50, 0x44, 0x46], "application/pdf"],
  [[0x50, 0x4b, 0x03, 0x04], "application/zip"],
  [[0x7f, 0x45, 0x4c, 0x46], "application/x-executable"],
  [[0x1f, 0x8b], "application/gzip"],
  [[0x42, 0x5a, 0x68], "application/x-bzip2"],
  [[0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], "application/x-xz"],
  [[0x37, 0x7a, 0xbc, 0xaf], "application/x-7z-compressed"],
  [[0x52, 0x61, 0x72, 0x21], "application/vnd.rar"],
  [[0x4f, 0x67, 0x67, 0x53], "audio/ogg"],
  [[0x49, 0x44, 0x33], "audio/mpeg"],
  [[0x42, 0x4d], "image/bmp"],
  [[0x00, 0x00, 0x01, 0x00], "image/x-icon"],
  [[0xca, 0xfe, 0xba, 0xbe], "application/java-vm"],
  [[0x53, 0x51, 0x4c, 0x69, 0x74, 0x65], "application/vnd.sqlite3"],
];
const EXTENSIONS = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  jar: "application/java-archive",
  epub: "application/epub+zip",
};

function guessType(head, path) {
  const ext = path.split(".").pop().toLowerCase();
  for (const [signature, type] of MAGIC) {
    if (signature.every((byte, i) => head[i] === byte))
      return type === "application/zip" && EXTENSIONS[ext] ? EXTENSIONS[ext] : type;
  }
  const ascii = (offset, text) => head.subarray(offset, offset + text.length).toString("latin1") === text;
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "audio/wav";
  if (ascii(0, "RIFF") && ascii(8, "AVI ")) return "video/x-msvideo";
  if (ascii(4, "ftyp")) return "video/mp4";
  if (ascii(257, "ustar")) return "application/x-tar";
  if (ascii(0, "II*\0") || ascii(0, "MM\0*")) return "image/tiff";
  return "application/octet-stream";
}

const fatal = new TextDecoder("utf-8", { fatal: true });
// Index after the last complete UTF-8 character within buf[0..end).
function charBoundary(buf, end) {
  if (end <= 0) return 0;
  let i = end - 1,
    continuation = 0;
  while (i >= 0 && continuation < 3 && (buf[i] & 0xc0) === 0x80) {
    i--;
    continuation++;
  }
  if (i < 0) return end;
  const lead = buf[i];
  const width = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return end - i >= width ? end : i;
}

function looksBinary(head) {
  if (head.includes(0)) return true;
  try {
    fatal.decode(head.subarray(0, charBoundary(head, head.length)));
    return false;
  } catch {
    return true;
  }
}

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, position + total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

// O_NONBLOCK on Linux (a FIFO never hangs the open); 0 on Windows, declared by the layer.
async function openFileOn(camada, path, flags) {
  try {
    return await open(path, flags | camada.O_NAO_BLOQUEAR);
  } catch (error) {
    throw new ToolError(describeError(error, path), { osCode: error?.code });
  }
}

async function readWhole(handle, size) {
  return readAt(handle, 0, size);
}

async function writeAll(handle, data) {
  let written = 0;
  while (written < data.length) {
    const { bytesWritten } = await handle.write(data, written, data.length - written, written);
    if (!bytesWritten) throw Object.assign(new Error("gravação sem progresso"), { code: "EIO" });
    written += bytesWritten;
  }
}

async function readBytesOn(camada, path, size) {
  const handle = await openFileOn(camada, path, constants.O_RDONLY);
  try {
    return await readWhole(handle, size);
  } finally {
    await handle.close();
  }
}

async function syncFolderOn(camada, dir) {
  try {
    await camada.sincronizarPasta(dir);
  } catch {}
}

function tempName(real) {
  let name = Array.from(basename(real));
  while (Buffer.byteLength(name.join("")) > 100) name = name.slice(0, -1);
  return "." + name.join("") + ".tcf-" + randomBytes(6).toString("hex") + ".tmp";
}

const RECOVERY_BYTES = 5 * 1024 * 1024;
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const sameVersion = (a, b) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
const PROTECTED =
  "Caminho protegido do TCF Raio (pasta de estado do agente, com a chave do vínculo, ou pasta do programa); as ferramentas não leem nem alteram essa pasta. O titular pode fazer isso no próprio computador: ";

function stopIfCancelled(signal, path) {
  if (signal?.aborted)
    throw new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou antes de gravar; nada foi alterado: " + path);
}

/**
 * protectedPaths: folders and files refused by every tool (agent state, program).
 * readablePaths: sub-folders that read-only tools may still open (recovery copies).
 * mountTable: returns /proc/self/mountinfo (replaceable in tests).
 * limits: overrides for listCount, listCountMs and the search limits.
 */
export function createTools({
  home,
  recovery,
  env = process.env,
  protectedPaths = [],
  readablePaths = [],
  // The operating system layer (sistema/); tests inject another one.
  sistema: camada = sistema,
  mountTable = () => camada.lerTabelaMontagens(),
  limits = {},
  // The owner's permissions in force, read on every action (see permissoes.mjs).
  permissions = async () => FULL,
  processes,
  searchEngine = "auto",
  motorBusca,
  statePath,
}) {
  const inside = (path, dir) => camada.dentroDe(path, dir);
  // Granting (the owner's folders) uses the layer's exact comparison; refusing uses `inside`.
  const insideReleased = (path, dir) => camada.dentroDeLiberado(path, dir);
  const looksLikeProgram = (path, info) => camada.ehPrograma(path, info, { env });
  const runsByItself = (real, homeReal) => camada.rodaSozinho(real, homeReal, { env });
  const identities = (path) => camada.identidades(path);
  const canonical = (path) => camada.canonico(path);
  const remoteMounts = (mountinfo) => camada.montagensRemotas(mountinfo);
  const idOfPath = (path, options) => camada.identidadeDoCaminho(path, options);
  const openFile = (path, flags) => openFileOn(camada, path, flags);
  const readBytes = (path, size) => readBytesOn(camada, path, size);
  const syncFolder = (dir) => syncFolderOn(camada, dir);
  const at = (input) => camada.expandirTil(input, home);
  const limit = { ...LIMITS, listCount: 20_000, listCountMs: 2_000, ...limits };
  const withLocks = createLocks(camada);
  const { uid, gid } = camada.donoDoProcesso();

  let shieldPromise;
  // Literal and real paths, so a symlinked state folder is recognized either way.
  const shield = () =>
    (shieldPromise ??= (async () => {
      const expand = async (paths) =>
        unique(
          (await Promise.all(paths.map(async (path) => [resolve(path), await canonical(resolve(path))]))).flat(),
        );
      return { blocked: await expand(protectedPaths), readable: await expand(readablePaths) };
    })());
  // Identities are taken on every check: a folder created later (the recovery copies) counts too.
  // A protected path that exists without a trustworthy identity (Windows: FAT, or an id that
  // could not be read) puts SEM_IDENTIDADE in the set: the check by identity cannot be done,
  // so the caller refuses instead of losing the protection.
  const ids = async (paths) => new Set((await Promise.all(paths.map((path) => idOfPath(path)))).filter(Boolean));
  const NO_IDENTITY =
    "Não deu para conferir a identidade de uma pasta protegida do TCF Raio neste disco, então, por segurança, a ação foi recusada: ";

  async function guardPath(path, { read = false, folder = false } = {}) {
    // Refusar UNC com liberações exclusivamente locais antes de qualquer acesso ao destino.
    // canonical/identidades poderiam iniciar SMB e autenticação integrada.
    const windowsRules = camada.nome === "windows" ? await permissions() : null;
    if (windowsRules?.pastas && windowsRules.pastas.every(dir => !/^[\\/]{2}/.test(dir)) && /^[\\/]{2}/.test(path))
      throw new ToolError(refusal.outside(path, windowsRules.pastas), { blocked: true });
    // Pedido restrito a arquivos locais (porta pública): caminho de rede do Windows (\\servidor\pasta)
    // é recusado antes de qualquer acesso, que poderia iniciar conexão e autenticação com outro servidor.
    if (camada.nome === "windows" && windowsRules?.somenteLocal && /^[\\/]{2}/.test(path))
      throw new ToolError("Esta conexão do TCF Raio recusa caminhos de rede UNC (\\\\servidor\\pasta): " + path, { blocked: true });
    const { blocked, readable } = await shield();
    const rules = windowsRules ?? await permissions();
    const real = await canonical(path);
    // Any unsafe resolution (a magic link of /proc, a device, a broken link or junction on
    // Windows) is refused before the path is used. A cycle stays as before: the system
    // itself refuses it (ELOOP) when the path is used.
    if (real.startsWith("\0") && real !== camada.CICLO) throw new ToolError(camada.RECUSA_LINK_INTERNO + path, { blocked: true });
    // The recovery copies are readable only with the whole computer released: they may
    // hold earlier versions of files from anywhere.
    const copies = read && !rules.pastas;
    for (const candidate of unique([resolve(path), real])) {
      if (copies && readable.some((dir) => inside(candidate, dir))) continue;
      if (blocked.some((dir) => inside(candidate, dir))) throw new ToolError(PROTECTED + path, { blocked: true });
    }
    // The same by identity: a protected folder reached under another name is still it. Both
    // the path as the system resolves it (links and ".." in order) and as it was written.
    const base = real.startsWith("\0") ? resolve(path) : real;
    const [blockedIds, readableIds, chain, written] = await Promise.all([
      ids(protectedPaths),
      ids(readablePaths),
      identities(base),
      base === resolve(path) ? null : identities(path),
    ]);
    if (blockedIds.has(SEM_IDENTIDADE)) throw new ToolError(NO_IDENTITY + path, { blocked: true });
    for (const items of [chain, written ?? []])
      if (!(copies && items.some((item) => readableIds.has(item.id))) && items.some((item) => blockedIds.has(item.id)))
        throw new ToolError(PROTECTED + path, { blocked: true });
    await guardRules(real, path, { read, chain, folder });
  }

  // The owner's permissions, on the real path (a link inside a released folder that
  // points outside is outside). The released folders count by the real path stored when
  // the owner saved: a name that later points somewhere else does not carry the release.
  // With only some folders released, the recovery copies are outside too: they may hold
  // earlier versions of files from anywhere.
  // `below`: the path has to be under a released folder, not the folder itself (moving
  // the folder would take its entry out of a parent the owner did not release).
  async function guardRules(real, path, { read = false, below = false, chain, folder = false } = {}) {
    const rules = await permissions();
    if (rules.ilegivel) throw new ToolError(nothingReleased(rules), { blocked: true });
    if (!read && rules.somenteLeitura) throw new ToolError(refusal.readOnly, { blocked: true });
    if (rules.pastas && !rules.pastas.some((dir) => insideReleased(real, dir) && !(below && real === dir)))
      throw new ToolError(refusal.outside(path, rules.pastas), { blocked: true });
    if (!read && !rules.terminal) {
      const homeR = await homeReal();
      const base = real.startsWith("\0") ? resolve(path) : real;
      // A folder being moved: its own name counts as a folder its files will be inside
      // (moving a folder to projeto/.vscode creates projeto/.vscode/tasks.json).
      const probe = (place) => (folder ? join(place, "x") : place);
      if (runsByItself(probe(base), homeR) || runsByItself(probe(resolve(path)), homeR))
        throw new ToolError(refusal.runsByItself(path), { blocked: true });
      // The home folder reached under another name: what comes right after it counts too.
      const items = chain ?? (await identities(base));
      const homeId = await idOfPath(homeR);
      if (homeId === SEM_IDENTIDADE) throw new ToolError(refusal.runsByItself(path), { blocked: true });
      const at = items.findIndex((item) => item.id === homeId);
      if (at >= 0 && runsByItself(probe(join(homeR, relative(items[at].path, base))), homeR))
        throw new ToolError(refusal.runsByItself(path), { blocked: true });
      // An existing program file (with the execute bit) is not changed or moved either; a link
      // is judged as itself (moving a link to a program does not change the program).
      const target = await lstat(base).catch(() => null);
      // Windows escolhe o interpretador pela extensão do nome usado para abrir o link.
      const executableName = camada.nome === "windows" && base !== path && await looksLikeProgram(path, target);
      if (executableName || await looksLikeProgram(base, target)) throw new ToolError(refusal.runsByItself(path), { blocked: true });
    }
  }
  let homeRealPromise;
  const homeReal = () => (homeRealPromise ??= realpath(home).catch(() => resolve(home)));

  /** Where a directory entry itself lives: the real folder plus the name, without following a final link. */
  const entryPath = async (path) => join(await canonical(dirname(path)), basename(path));

  async function checkWritable(path) {
    try {
      await access(path, constants.W_OK);
    } catch (error) {
      throw new ToolError(describeError(error, path), { osCode: error?.code });
    }
  }

  // Replaces an existing file without ever leaving it half written: temporary file
  // in the same folder (O_EXCL), fsync, same mode and owner, then rename over the
  // real path (symbolic links keep pointing to it). Hard links, folders without
  // write permission or another owner are written in place, and the previous
  // bytes are written back if that fails.
  async function commit(path, data, info, { before, copy, signal }) {
    const real = await realpath(path).catch(() => path);
    const folder = dirname(real);
    const tail = copy ? " Cópia anterior: " + copy + "." : "";
    const intact = (error) =>
      error instanceof ToolError ? error : new ToolError(describeError(error, path) + ". O arquivo original não foi alterado." + tail, { osCode: error?.code });
    if (info.nlink <= 1) {
      const temp = join(folder, tempName(real));
      let handle = null;
      try {
        handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | camada.O_NAO_SEGUIR, 0o600);
      } catch (error) {
        if (error.code !== "EACCES" && error.code !== "EPERM") throw intact(error);
      }
      if (handle) {
        let sameOwner = true;
        try {
          // O temporário ainda está vazio: nunca expor bytes sob a ACL herdada da pasta.
          if (camada.nome === "windows") {
            try { await camada.copiarDacl(real, temp, { env }); }
            catch { throw new ToolError("Não foi possível preservar a DACL; o arquivo original não foi alterado: " + path); }
          }
          await writeAll(handle, data);
          await handle.chmod(info.mode & 0o7777);
          if (info.uid !== uid || info.gid !== gid)
            sameOwner = await handle.chown(info.uid, info.gid).then(() => true, () => false);
          await handle.sync();
        } catch (error) {
          await handle.close().catch(() => {});
          await unlink(temp).catch(() => {});
          throw intact(error);
        }
        await handle.close();
        if (sameOwner) {
          try {
            if (!sameVersion(await stat(real), info))
              throw new ToolError("O arquivo foi alterado por outro programa durante a gravação; nada foi gravado, tente de novo: " + path);
            stopIfCancelled(signal, path);
            await rename(temp, real);
          } catch (error) {
            await unlink(temp).catch(() => {});
            throw intact(error);
          }
          await syncFolder(folder);
          return;
        }
        await unlink(temp).catch(() => {});
      }
    }
    if (!before) {
      if (info.size > LIMITS.editFileBytes)
        throw new ToolError(
          "Arquivo com mais de um nome (link rígido), de outro dono ou numa pasta sem permissão de escrita e maior que 10 MiB: não dá para substituí-lo com segurança; use executar_comando: " +
            path,
        );
      before = await readBytes(real, info.size);
    }
    stopIfCancelled(signal, path);
    const handle = await openFile(real, constants.O_WRONLY);
    try {
      if (!sameVersion(await handle.stat(), info))
        throw new ToolError("O arquivo foi alterado por outro programa durante a gravação; nada foi gravado, tente de novo: " + path);
      try {
        await handle.truncate(0);
        await writeAll(handle, data);
        await handle.sync();
      } catch (error) {
        let restored = false;
        try {
          await handle.truncate(0);
          await writeAll(handle, before);
          await handle.sync();
          restored = true;
        } catch {}
        throw new ToolError(
          describeError(error, path) +
            (restored ? ". O conteúdo anterior foi restaurado; o arquivo não foi alterado." : ". O arquivo pode ter ficado incompleto.") +
            tail,
          { osCode: error?.code },
        );
      }
    } finally {
      await handle.close();
    }
  }

  async function listar_pasta({ caminho }, { signal } = {}) {
    const dir = at(caminho);
    await guardPath(dir, { read: true });
    let folder;
    try {
      folder = await opendir(dir, { bufferSize: 256 });
    } catch (error) {
      if (error.code === "ENOTDIR") throw new ToolError("Não é uma pasta: " + dir);
      throw new ToolError(describeError(error, dir), { osCode: error?.code });
    }
    // Reads in a stream: keeps the first entries, only counts the rest and stops at
    // a ceiling, so a folder with millions of names costs neither memory nor minutes.
    const shown = [];
    let count = 0,
      exact = true;
    const stopAt = Date.now() + limit.listCountMs;
    try {
      for await (const entry of folder) {
        count++;
        if (shown.length < limit.listEntries) shown.push(entry);
        else if (count > limit.listCount || signal?.aborted || Date.now() > stopAt) {
          exact = false;
          count--;
          break;
        }
      }
    } catch (error) {
      throw new ToolError(describeError(error, dir), { osCode: error?.code });
    }
    shown.sort(byName);
    const detailed = await Promise.all(
      shown.map(async (entry) => {
        const full = join(dir, entry.name);
        const item = { nome: entry.name, tipo: kind(entry) };
        try {
          const info = await lstat(full);
          item.tamanho = info.size;
          item.modificado = info.mtime.toISOString();
          if (info.isSymbolicLink()) item.alvo = await readlink(full);
        } catch {
          item.tipo = item.tipo === "outro" ? "desconhecido" : item.tipo;
        }
        return item;
      }),
    );
    return fit(
      (size) => ({
        caminho: dir,
        ...(exact ? { total: count } : { total_minimo: Math.min(count, limit.listCount) }),
        truncado: !exact || size < count,
        entradas: detailed.slice(0, size),
      }),
      detailed.length,
    );
  }

  async function ler_arquivo({ arquivo, inicio = 0, limite = LIMITS.readBytes }) {
    const path = at(arquivo);
    await guardPath(path, { read: true });
    const handle = await openFile(path, constants.O_RDONLY);
    try {
      const info = await handle.stat();
      if (info.isDirectory()) throw new ToolError("É uma pasta; use listar_pasta: " + path);
      if (!info.isFile()) throw new ToolError("Não é um arquivo comum (dispositivo, fila ou socket): " + path);
      const head = await readAt(handle, 0, 8192);
      const utf16 = camada.nome === "windows" && head.length >= 2 &&
        (head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : null);
      if (utf16) {
        if (info.size % 2) throw new ToolError("O arquivo não é texto UTF-16 válido (cauda incompleta): " + path);
        const decoder = new TextDecoder(utf16, { fatal: true });
        const aligned = inicio + inicio % 2;
        const raw = await readAt(handle, aligned, limite + 6);
        const unit = offset => utf16 === "utf-16le" ? raw.readUInt16LE(offset) : raw.readUInt16BE(offset);
        const skip = aligned > 0 && raw.length >= 2 && unit(0) >= 0xdc00 && unit(0) <= 0xdfff ? 2 : 0;
        const start = aligned + skip;
        const build = size => {
          let end = Math.min(raw.length, skip + size);
          end -= end % 2;
          if (end >= skip + 2 && unit(end - 2) >= 0xd800 && unit(end - 2) <= 0xdbff) end -= 2;
          const next = aligned + end;
          const more = info.size > next;
          if (more && next <= inicio) throw new ToolError("O limite não acomoda o próximo caractere UTF-16; aumente limite: " + path);
          return { arquivo: path, tamanho_total: info.size, inicio: start, bytes_lidos: end - skip,
            ha_mais: more, ...(more ? { proximo_inicio: next } : {}), texto: decoder.decode(raw.subarray(skip, end)) };
        };
        try { return fit(build, limite, 4); }
        catch (error) { if (error instanceof ToolError) throw error; throw new ToolError("O arquivo não é texto UTF-16 válido: " + path); }
      }
      if (looksBinary(head))
        return { arquivo: path, binario: true, tamanho_total: info.size, tipo: guessType(head, path) };
      // Read a few bytes more to realign the start and detect what remains.
      const raw = await readAt(handle, inicio, limite + 4);
      let skip = 0;
      while (inicio > 0 && skip < 3 && skip < raw.length && (raw[skip] & 0xc0) === 0x80) skip++;
      const start = inicio + skip;
      const body = raw.subarray(skip);
      const build = (size) => {
        const end = charBoundary(body, Math.min(size, body.length));
        const slice = body.subarray(0, end);
        let texto;
        try {
          texto = fatal.decode(slice);
        } catch {
          return null;
        }
        const next = start + end;
        const more = end < body.length || info.size > next;
        return {
          arquivo: path,
          tamanho_total: info.size,
          inicio: start,
          bytes_lidos: end,
          ha_mais: more,
          ...(more ? { proximo_inicio: next } : {}),
          texto,
        };
      };
      const probe = build(limite);
      if (probe === null)
        return { arquivo: path, binario: true, tamanho_total: info.size, tipo: guessType(head, path) };
      return fit(build, limite, 1);
    } finally {
      await handle.close();
    }
  }

  async function appendTo(path, data, modo) {
    const existed = await lstat(path).then(() => true, () => false);
    const handle = await openFile(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new ToolError("Não é um arquivo comum: " + path);
      try {
        let written = 0;
        while (written < data.length) written += (await handle.write(data, written)).bytesWritten;
        await handle.sync();
      } catch (error) {
        // Undo a partial append so the file ends exactly as before.
        const restored = await handle.truncate(info.size).then(() => true, () => false);
        if (restored && !existed) await unlink(path).catch(() => {});
        throw new ToolError(
          describeError(error, path) +
            (restored ? ". Nada foi acrescentado; o arquivo ficou como estava." : ". O final do arquivo pode ter ficado com parte do texto."),
          { osCode: error?.code },
        );
      }
      return {
        arquivo: path,
        modo,
        bytes_escritos: data.length,
        tamanho_final: (await handle.stat()).size,
        criado: !existed,
      };
    } finally {
      await handle.close();
    }
  }

  async function createNew(path, data, modo) {
    let handle;
    try {
      handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | camada.O_NAO_BLOQUEAR, 0o666);
    } catch (error) {
      throw new ToolError(
        error.code === "EEXIST"
          ? "O arquivo já existe (use modo 'substituir' ou 'acrescentar'): " + path
          : describeError(error, path),
        { osCode: error?.code },
      );
    }
    try {
      await writeAll(handle, data);
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => {});
      await unlink(path).catch(() => {});
      throw new ToolError(describeError(error, path) + ". O arquivo novo não foi criado.", { osCode: error?.code });
    }
    await handle.close();
    await syncFolder(dirname(path));
    return {
      arquivo: path,
      modo,
      bytes_escritos: data.length,
      tamanho_final: data.length,
      criado: true,
      copia_anterior: null,
    };
  }

  async function escrever_arquivo({ arquivo, conteudo, modo }, { signal } = {}) {
    const path = at(arquivo);
    await guardPath(path);
    const data = Buffer.from(conteudo, "utf8");
    try {
      await mkdir(dirname(path), { recursive: true });
    } catch (error) {
      throw new ToolError(describeError(error, dirname(path)), { osCode: error?.code });
    }
    return withLocks([path], async () => {
      stopIfCancelled(signal, path);
      if (modo === "acrescentar") return appendTo(path, data, modo);
      let info = null;
      try {
        info = await stat(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw new ToolError(describeError(error, path), { osCode: error?.code });
        if (await lstat(path).then(() => true, () => false))
          throw new ToolError(
            modo === "criar"
              ? "O arquivo já existe (use modo 'substituir' ou 'acrescentar'): " + path
              : "O link aponta para um destino que não existe: " + path,
          );
      }
      if (!info) return createNew(path, data, modo);
      if (modo === "criar") throw new ToolError("O arquivo já existe (use modo 'substituir' ou 'acrescentar'): " + path);
      if (info.isDirectory()) throw new ToolError("É uma pasta: " + path);
      if (!info.isFile()) throw new ToolError("Não é um arquivo comum: " + path);
      await checkWritable(path);
      let before = null,
        copy = null,
        warning;
      if (info.size <= RECOVERY_BYTES) {
        before = await readBytes(path, info.size);
        copy = await recovery.save(path, before);
      } else warning = "Arquivo anterior maior que 5 MiB: sem cópia de recuperação.";
      await commit(path, data, info, { before, copy, signal });
      return {
        arquivo: path,
        modo,
        bytes_escritos: data.length,
        tamanho_final: data.length,
        criado: false,
        copia_anterior: copy,
        ...(warning ? { aviso: warning } : {}),
      };
    });
  }

  async function editar_arquivo({ arquivo, trecho_antigo, trecho_novo }, { signal } = {}) {
    const path = at(arquivo);
    if (trecho_antigo === trecho_novo)
      throw new ToolError("trecho_novo é igual a trecho_antigo; nada a alterar.");
    await guardPath(path);
    return withLocks([path], async () => {
      stopIfCancelled(signal, path);
      const handle = await openFile(path, constants.O_RDONLY);
      let info, before;
      try {
        info = await handle.stat();
        if (info.isDirectory()) throw new ToolError("É uma pasta: " + path);
        if (!info.isFile()) throw new ToolError("Não é um arquivo comum: " + path);
        await checkWritable(path);
        if (info.size > LIMITS.editFileBytes)
          throw new ToolError("Arquivo grande demais para editar por trecho (máximo 10 MiB); use executar_comando: " + path);
        before = await readWhole(handle, info.size);
      } finally {
        await handle.close();
      }
      let text, encoding = "utf8", bom = Buffer.alloc(0);
      if (camada.nome === "windows") {
        if (before[0] === 0xff && before[1] === 0xfe) { encoding = "utf16le"; bom = before.subarray(0, 2); }
        else if (before[0] === 0xfe && before[1] === 0xff) { encoding = "utf16be"; bom = before.subarray(0, 2); }
        else if (before.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) bom = before.subarray(0, 3);
      }
      try {
        text = encoding === "utf8" ? fatal.decode(before) : new TextDecoder(encoding === "utf16le" ? "utf-16le" : "utf-16be", { fatal: true }).decode(before);
      } catch {
        throw new ToolError("O arquivo não é texto " + (encoding === "utf8" ? "UTF-8" : "UTF-16") + ": " + path);
      }
      const index = text.indexOf(trecho_antigo);
      if (index === -1)
        throw new ToolError(
          "Trecho não encontrado (0 ocorrências) em " + path + ". Confira espaços, acentos e quebras de linha.",
        );
      let count = 1;
      for (let at = text.indexOf(trecho_antigo, index + 1); at !== -1; at = text.indexOf(trecho_antigo, at + 1)) count++;
      if (count > 1)
        throw new ToolError(
          "O trecho aparece " + count + " vezes em " + path + "; inclua mais contexto para que ele seja único. Nada foi alterado.",
        );
      const edited = text.slice(0, index) + trecho_novo + text.slice(index + trecho_antigo.length);
      const encoded = Buffer.from(edited, encoding === "utf8" ? "utf8" : "utf16le");
      if (encoding === "utf16be") encoded.swap16();
      const after = bom.length ? Buffer.concat([bom, encoded]) : encoded;
      const copy = info.size <= RECOVERY_BYTES ? await recovery.save(path, before) : null;
      await commit(path, after, info, { before, copy, signal });
      return {
        arquivo: path,
        substituicoes: 1,
        linha: text.slice(0, index).split("\n").length,
        tamanho_final: after.length,
        copia_anterior: copy,
        ...(copy ? {} : { aviso: "Arquivo maior que 5 MiB: sem cópia de recuperação." }),
      };
    });
  }

  async function mover_arquivo({ arquivo, destino }, { signal } = {}) {
    const source = at(arquivo);
    let target = at(destino);
    // A recovery copy may be moved out (restore); nothing may move into or carry a protected folder.
    await guardPath(source, { read: true });
    // Moving takes the entry out of its folder: the owner's rules apply to where the
    // entry is (not to where a link points), as a change.
    await guardRules(await entryPath(source), source, { below: true });
    const { blocked } = await shield();
    const sourceReal = await canonical(source);
    if (blocked.some((dir) => inside(dir, resolve(source)) || inside(dir, sourceReal)))
      throw new ToolError(PROTECTED + source, { blocked: true });
    let sourceInfo;
    try {
      sourceInfo = await lstat(source);
    } catch (error) {
      throw new ToolError(describeError(error, source), { osCode: error?.code });
    }
    // A link counts as a folder here: moving a link to a folder to projeto/.vscode would make
    // a .vscode whose files are written through the folder it points to.
    const asFolder = sourceInfo.isDirectory() || sourceInfo.isSymbolicLink();
    if (asFolder) {
      // Renaming a folder out of a hidden name, changing it and naming it back would get
      // around the rule: the folder's own name counts as well.
      await guardRules(await entryPath(source), source, { below: true, folder: true });
    }
    if (sourceInfo.isDirectory()) {
      // A protected folder inside the one being moved, recognized by identity (the same
      // folder under another name, such as a bind mount, still counts).
      // Without a trustworthy identity (Windows) nothing can be told apart: refused.
      const sourceId = await idOfPath(source, { seguir: false });
      if (!sourceId || sourceId === SEM_IDENTIDADE) throw new ToolError(NO_IDENTITY + source, { blocked: true });
      for (const dir of protectedPaths) {
        for (let up = resolve(dir); ; up = dirname(up)) {
          const id = await idOfPath(up);
          if (id === SEM_IDENTIDADE || (id && id === sourceId)) throw new ToolError(PROTECTED + source, { blocked: true });
          if (dirname(up) === up) break;
        }
      }
    }
    // O destino passa pela guarda ANTES do primeiro acesso a ele (um caminho de rede recusado
    // não chega a ser consultado); o destino final é conferido de novo logo abaixo.
    await guardPath(target, { read: true });
    try {
      const existing = await stat(target);
      if (existing.isDirectory() && target !== source) target = join(target, basename(source));
    } catch (error) {
      if (error.code !== "ENOENT") throw new ToolError(describeError(error, target), { osCode: error?.code });
    }
    if (target === source) throw new ToolError("Origem e destino são o mesmo caminho: " + source);
    if (sourceInfo.isDirectory() && (target + sep).startsWith(source + sep))
      throw new ToolError("Não é possível mover uma pasta para dentro dela mesma: " + target);
    await guardPath(target, { folder: sourceInfo.isDirectory() || sourceInfo.isSymbolicLink() });
    return withLocks([source, target], () => moveLocked(source, target, sourceInfo, signal));
  }

  async function moveLocked(source, target, sourceInfo, signal) {
    stopIfCancelled(signal, source);
    const taken = await lstat(target).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw new ToolError(describeError(error, target), { osCode: error?.code });
    });
    if (taken) throw new ToolError("O destino já existe; nada foi sobrescrito: " + target);
    try {
      await mkdir(dirname(target), { recursive: true });
    } catch (error) {
      throw new ToolError(describeError(error, dirname(target)), { osCode: error?.code });
    }
    const moved = { arquivo: source, destino: target, tipo: kind(sourceInfo) };
    if (!sourceInfo.isDirectory()) {
      // link() refuses an existing destination atomically; unlink() finishes the move.
      try {
        await link(source, target);
        try {
          await unlink(source);
        } catch (error) {
          await unlink(target).catch(() => {});
          throw new ToolError(describeError(error, source), { osCode: error?.code });
        }
        return moved;
      } catch (error) {
        if (error instanceof ToolError) throw error;
        if (error.code === "EEXIST")
          throw new ToolError("O destino já existe; nada foi sobrescrito: " + target);
        if (error.code === "EXDEV") {
          // Copy, then delete the source; any failure removes the copy this call made.
          let created = false;
          const undo = () => (created ? unlink(target).catch(() => {}) : undefined);
          try {
            if (sourceInfo.isSymbolicLink()) await symlink(await readlink(source), target);
            else await copyFile(source, target, constants.COPYFILE_EXCL);
            created = true;
            if (!sourceInfo.isSymbolicLink()) {
              await chmod(target, sourceInfo.mode & 0o7777);
              await utimes(target, sourceInfo.atime, sourceInfo.mtime);
            }
          } catch (copyError) {
            await undo();
            throw new ToolError(describeError(copyError, target), { osCode: copyError?.code });
          }
          if (signal?.aborted) {
            await undo();
            stopIfCancelled(signal, source);
          }
          try {
            await unlink(source);
          } catch (unlinkError) {
            await undo();
            throw new ToolError(describeError(unlinkError, source), { osCode: unlinkError?.code });
          }
          return moved;
        }
        // Filesystems without hard links fall back to rename after the existence check.
      }
    }
    try {
      await rename(source, target);
    } catch (error) {
      if (error.code === "EXDEV")
        throw new ToolError("Mover pastas entre discos diferentes não é suportado aqui; use executar_comando com mv: " + source);
      throw new ToolError(describeError(error, target), { osCode: error?.code });
    }
    return moved;
  }

  async function buscar_arquivos({ caminho, padrao }, { signal } = {}) {
    const root = at(caminho);
    const ignored = camada.pastasQueBuscaPula;
    if (ignored.some((dir) => inside(root, dir)))
      throw new ToolError(skippedMessage(ignored) + root);
    await guardPath(root, { read: true });
    try {
      if (!(await stat(root)).isDirectory()) throw new ToolError("Não é uma pasta: " + root);
    } catch (error) {
      throw new ToolError(describeError(error, root), { osCode: error?.code });
    }
    const needle = padrao.normalize("NFC").toLowerCase();
    const glob = /[*?]/.test(needle) ? globMatcher(needle) : null;
    const matches = (name) => {
      const value = name.normalize("NFC").toLowerCase();
      return glob ? glob(value) : value.includes(needle);
    };
    const deadline = Date.now() + limit.searchMs;
    const expired = () => Date.now() > deadline || Boolean(signal?.aborted);
    // The search never enters network/FUSE mounts, desktop mounts (gvfs, portal) or
    // protected folders on its own; starting inside one of them is allowed.
    const remote = remoteMounts(await Promise.resolve().then(mountTable).catch(() => ""));
    const { blocked } = await shield();
    const blockedIds = await ids(protectedPaths);
    if (blockedIds.has(SEM_IDENTIDADE)) throw new ToolError(NO_IDENTITY + root, { blocked: true });
    const rootReal = await realpath(root).catch(() => root);
    if (ignored.some((dir) => inside(rootReal, dir)))
      throw new ToolError(skippedMessage(ignored) + root + " -> " + rootReal);
    const skip = (full) => {
      const real = rootReal === root ? full : join(rootReal, relative(root, full));
      return [full, real].some(
        (path) =>
          remote.has(path) || camada.montagemDaSessao(path) || ignored.includes(path) || blocked.some((dir) => inside(path, dir)),
      );
    };
    const queue = [{ dir: root, depth: 0 }];
    const results = [];
    let visited = 0,
      skipped = 0,
      passed = 0,
      truncated = false,
      stopped = null;
    outer: for (let q = 0; q < queue.length; q++) {
      if (expired()) {
        stopped = "tempo";
        break;
      }
      const { dir, depth } = queue[q];
      queue[q] = null;
      // A protected folder reached under another name is skipped too (by identity).
      const dirId = q > 0 ? await idOfPath(dir) : null;
      if (q > 0 && (dirId === SEM_IDENTIDADE || blockedIds.has(dirId))) {
        skipped++;
        continue;
      }
      let folder;
      try {
        folder = await opendir(dir, { bufferSize: 256 });
      } catch {
        skipped++;
        continue;
      }
      try {
        for await (const entry of folder) {
          if (++visited > limit.searchVisited) {
            stopped = "itens";
            break outer;
          }
          if ((visited & 63) === 0 && expired()) {
            stopped = "tempo";
            break outer;
          }
          const full = join(dir, entry.name);
          if (matches(entry.name)) {
            if (results.length >= limit.searchResults) {
              truncated = true;
              break outer;
            }
            results.push({ caminho: full, tipo: kind(entry) });
          }
          if (entry.isDirectory() && depth + 1 < limit.searchDepth) {
            if (skip(full)) passed++;
            else queue.push({ dir: full, depth: depth + 1 });
          }
        }
      } catch {
        skipped++;
      }
    }
    results.sort((a, b) => (a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0));
    return fit(
      (count) => ({
        caminho: root,
        padrao,
        resultados: results.slice(0, count),
        truncado: truncated || count < results.length,
        ...(stopped ? { interrompido: stopped } : {}),
        pastas_sem_acesso: skipped,
        ...(passed ? { pastas_ignoradas: passed } : {}),
      }),
      results.length,
    );
  }

  const defaultSearchEngine = motorBusca ?? searchEngine;
  const searchSessions = new Map();

  async function findRgBinary() {
    if (camada.nome !== "linux") return null;
    const self = fileURLToPath(import.meta.url);
    const bundleDir = basename(self) === "desktop.mjs" ? [dirname(self)] : [];
    let progPaths = [];
    try {
      progPaths = camada.pastasDoPrograma(home, env);
    } catch {}
    const progCandidates = unique([...bundleDir, ...progPaths, ...protectedPaths]);
    for (const baseDir of progCandidates) {
      for (const candidate of [join(baseDir, "bin", "rg"), join(dirname(baseDir), "bin", "rg")]) {
        try {
          await access(candidate, constants.X_OK);
          if ((await stat(candidate)).isFile()) return candidate;
        } catch {}
      }
    }
    // Do PATH, só um rg instalado pelo sistema: caminho real fora da pasta pessoal, dono root,
    // sem escrita para grupo/outros, numa pasta também do root. Um rg plantado numa pasta do
    // usuário (o ChatGPT pode gravar arquivos mesmo com o terminal desligado) nunca é executado;
    // nesse caso vale o motor em JavaScript.
    const pathEnv = env?.PATH ?? process.env.PATH ?? "";
    const homeReal = await realpath(home).catch(() => home);
    const doSistema = (info) => info.uid === 0 && (info.mode & 0o022) === 0;
    for (const dir of pathEnv.split(":")) {
      if (!dir || !dir.startsWith("/")) continue;
      const candidate = join(dir, "rg");
      try {
        const real = await realpath(candidate);
        if (inside(real, homeReal)) continue;
        const [info, folder] = await Promise.all([stat(real), stat(dirname(real))]);
        if (!info.isFile() || !doSistema(info) || !doSistema(folder)) continue;
        await access(real, constants.X_OK);
        return real;
      } catch {}
    }
    return null;
  }

  // Devolve uma promessa que só resolve quando o rg saiu de fato (ou já tinha saído).
  function killSearchChild(child) {
    if (!child) return Promise.resolve();
    const exited = child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise((resolveExit) => { child.once("exit", resolveExit); child.once("error", resolveExit); });
    try { child.stdout?.destroy(); } catch {}
    try { child.stderr?.destroy(); } catch {}
    try { child.kill("SIGKILL"); } catch {}
    return exited;
  }

  function stopSearchSession(sessao, { keepExpiry = true } = {}) {
    if (!sessao) return;
    sessao.parada = true;
    sessao.terminou = true;
    if (sessao.durationTimer) {
      clearTimeout(sessao.durationTimer);
      sessao.durationTimer = null;
    }
    if (!keepExpiry && sessao.expiryTimer) {
      clearTimeout(sessao.expiryTimer);
      sessao.expiryTimer = null;
    }
    const child = sessao.child;
    sessao.child = null;
    const stops = [killSearchChild(child)];
    const worker = sessao.worker;
    sessao.worker = null;
    if (worker) {
      try { stops.push(Promise.resolve(worker.terminate()).catch(() => {})); } catch {}
    }
    notifySearchWaiters(sessao);
    return Promise.all(stops);
  }

  function notifySearchWaiters(sessao) {
    for (const wake of [...sessao.waiters]) wake();
  }

  function armExpiry(sessao) {
    if (sessao.expiryTimer) clearTimeout(sessao.expiryTimer);
    const ttl = limit.contentSearchTtlMs ?? 10 * 60 * 1000;
    const delay = Math.max(0, ttl - (Date.now() - sessao.lastUsedAt));
    sessao.expiryTimer = setTimeout(() => {
      if (!searchSessions.has(sessao.id)) return;
      if (Date.now() - sessao.lastUsedAt >= ttl) {
        stopSearchSession(sessao, { keepExpiry: false });
        searchSessions.delete(sessao.id);
        return;
      }
      armExpiry(sessao);
    }, delay);
    sessao.expiryTimer.unref?.();
  }

  function touchSearch(sessao) {
    sessao.lastUsedAt = Date.now();
    armExpiry(sessao);
  }

  function pruneExpiredSearches() {
    const now = Date.now();
    const ttl = limit.contentSearchTtlMs ?? 10 * 60 * 1000;
    for (const [id, sessao] of searchSessions) {
      if (now - sessao.lastUsedAt > ttl) {
        stopSearchSession(sessao, { keepExpiry: false });
        searchSessions.delete(id);
      }
    }
  }

  // Espera o rg e o Worker saírem de verdade: quem move só segue com nada mais lendo.
  async function pararBuscas() {
    const stops = [];
    for (const sessao of searchSessions.values()) {
      if (sessao.terminou && !sessao.child && !sessao.worker) continue;
      if (!sessao.terminou) sessao.aviso = AVISO_MOVE;
      stops.push(stopSearchSession(sessao));
    }
    await Promise.all(stops);
  }

  function closeSearches() {
    for (const sessao of searchSessions.values()) stopSearchSession(sessao, { keepExpiry: false });
    searchSessions.clear();
  }

  function waitForSearchPage(sessao, targetCount, waitMs, signal) {
    if (sessao.erro || sessao.terminou || sessao.resultados.length >= targetCount || waitMs <= 0 || signal?.aborted)
      return Promise.resolve();
    return new Promise((resolveWait) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        sessao.waiters.delete(check);
        signal?.removeEventListener("abort", done);
        resolveWait();
      };
      const check = () => {
        if (sessao.erro || sessao.terminou || sessao.resultados.length >= targetCount) done();
      };
      sessao.waiters.add(check);
      signal?.addEventListener("abort", done, { once: true });
      timer = setTimeout(done, waitMs);
    });
  }

  async function emitirPagina(sessao, cursor) {
    const agora = regrasDaBusca(await permissions());
    if (!mesmasRegras(sessao.regras, agora)) {
      sessao.aviso = AVISO_PERMISSOES;
      stopSearchSession(sessao);
    }
    const pageLimit = limit.contentSearchPage ?? 100;
    const start = Math.min(Math.max(0, cursor), sessao.resultados.length);
    const fatia = sessao.resultados.slice(start, start + pageLimit);
    const permitidos = [];
    const origem = [];
    for (let i = 0; i < fatia.length; i++) {
      const item = fatia[i];
      let allowed = false;
      try {
        allowed = await sessao.arquivoPermitido(item.arquivo);
      } catch {
        allowed = false;
      }
      if (allowed) {
        permitidos.push(item);
        origem.push(i);
      }
    }
    return fit(
      (count) => {
        const entregues = permitidos.slice(0, count);
        const proximo = count >= permitidos.length
          ? start + fatia.length
          : start + (count > 0 ? origem[count - 1] + 1 : 0);
        return {
          busca_id: sessao.id,
          terminou: sessao.terminou,
          resultados: entregues,
          arquivos_lidos: sessao.arquivosLidos,
          ocorrencias_total_ate_agora: sessao.resultados.length,
          pastas_ignoradas: sessao.pastasIgnoradas,
          linhas_ignoradas: sessao.linhasIgnoradas,
          proximo_cursor: proximo,
          ...(sessao.aviso ? { aviso: sessao.aviso } : {}),
        };
      },
      permitidos.length,
    );
  }

  async function buscar_conteudo(
    {
      caminho,
      padrao,
      regex = false,
      diferenciar_maiusculas = false,
      arquivos,
      contexto = 0,
      espera_ms = limit.contentSearchDefaultWaitMs ?? 8_000,
    },
    { signal, id: operationId, engine } = {},
  ) {
    pruneExpiredSearches();
    if (typeof padrao !== "string" || padrao.length < 1 || padrao.length > limit.patternChars || padrao.includes("\0"))
      throw new ToolError("O padrão deve ter entre 1 e " + limit.patternChars + " caracteres.");
    if (arquivos !== undefined && (typeof arquivos !== "string" || arquivos.length < 1 || arquivos.length > limit.patternChars || arquivos.includes("\0")))
      throw new ToolError("O filtro de arquivos deve ter entre 1 e " + limit.patternChars + " caracteres.");
    if (!Number.isSafeInteger(contexto) || contexto < 0 || contexto > (limit.contentSearchContext ?? 3))
      throw new ToolError("O contexto deve ser um inteiro entre 0 e " + (limit.contentSearchContext ?? 3) + ".");
    if (!Number.isSafeInteger(espera_ms) || espera_ms < 0 || espera_ms > (limit.contentSearchWaitMs ?? 15_000))
      throw new ToolError("espera_ms deve ser um inteiro entre 0 e " + (limit.contentSearchWaitMs ?? 15_000) + ".");
    if (regex) {
      try {
        new RegExp(padrao, diferenciar_maiusculas ? "u" : "iu");
      } catch (error) {
        throw new ToolError("Expressão regular inválida: " + error.message);
      }
    }

    const root = at(caminho);
    const ignored = camada.pastasQueBuscaPula;
    if (ignored.some((dir) => inside(root, dir)))
      throw new ToolError(skippedMessage(ignored) + root);
    await guardPath(root, { read: true });
    let rootInfo;
    try {
      rootInfo = await stat(root);
    } catch (error) {
      throw new ToolError(describeError(error, root), { osCode: error?.code });
    }
    if (!rootInfo.isDirectory() && !rootInfo.isFile())
      throw new ToolError("Não é uma pasta nem um arquivo comum: " + root);

    const remote = remoteMounts(await Promise.resolve().then(mountTable).catch(() => ""));
    const { blocked } = await shield();
    const blockedIds = await ids(protectedPaths);
    if (blockedIds.has(SEM_IDENTIDADE)) throw new ToolError(NO_IDENTITY + root, { blocked: true });
    const rootReal = await realpath(root).catch(() => root);
    if (ignored.some((dir) => inside(rootReal, dir)))
      throw new ToolError(skippedMessage(ignored) + root + " -> " + rootReal);
    const remotePoints = [...remote];
    const onRemote = (candidate) => remotePoints.some((point) => inside(candidate, point));
    if (onRemote(root) || onRemote(rootReal))
      throw new ToolError(remoteSkippedMessage(root, rootReal));

    const chosenEngine = engine ?? defaultSearchEngine;
    let rgBin = null;
    if (chosenEngine === "rg") {
      rgBin = await findRgBinary();
      if (!rgBin) throw new ToolError("Motor ripgrep (rg) não disponível neste computador.");
    } else if (chosenEngine === "auto" && camada.nome === "linux") {
      rgBin = await findRgBinary();
    }

    const maxActive = limit.contentSearchActive ?? 4;
    // Lidas antes de conferir o limite: entre a conferência e o set() não pode haver await,
    // senão buscas simultâneas passam do máximo de sessões.
    const regrasIniciais = regrasDaBusca(await permissions());
    while (searchSessions.size >= maxActive) {
      const oldestKey = searchSessions.keys().next().value;
      const oldest = searchSessions.get(oldestKey);
      stopSearchSession(oldest, { keepExpiry: false });
      searchSessions.delete(oldestKey);
    }

    const buscaId = operationId && !searchSessions.has(operationId) ? operationId : randomUUID();
    const now = Date.now();
    const sessao = {
      id: buscaId,
      caminho: root,
      padrao,
      terminou: false,
      parada: false,
      erro: null,
      aviso: null,
      regras: regrasIniciais,
      resultados: [],
      arquivosLidos: 0,
      pastasIgnoradas: 0,
      linhasIgnoradas: 0,
      ignoredDirs: new Set(),
      inicio: new Date(now).toISOString(),
      lastUsedAt: now,
      waiters: new Set(),
      child: null,
      worker: null,
      durationTimer: null,
      expiryTimer: null,
      arquivoPermitido: async () => false,
    };

    const maxDurationMs = limit.contentSearchDurationMs ?? 120_000;
    sessao.durationTimer = setTimeout(() => stopSearchSession(sessao), maxDurationMs);
    sessao.durationTimer.unref?.();
    searchSessions.set(buscaId, sessao);
    armExpiry(sessao);

    const maxResults = limit.contentSearchMaxResults ?? 5_000;
    const maxLineChars = limit.contentSearchLineChars ?? 300;
    const clipLine = (text) => {
      const clean = String(text).replace(/\r?\n$/, "");
      return clean.length > maxLineChars ? clean.slice(0, maxLineChars) : clean;
    };

    const markIgnoredDir = (dirPath) => {
      const key = rootReal !== root && inside(dirPath, rootReal)
        ? join(root, relative(rootReal, dirPath))
        : dirPath;
      sessao.ignoredDirs.add(key);
      sessao.pastasIgnoradas = sessao.ignoredDirs.size;
    };

    const isSkippedPath = (candidate) =>
      onRemote(candidate) ||
      camada.montagemDaSessao(candidate) ||
      ignored.some((dir) => inside(candidate, dir)) ||
      blocked.some((dir) => inside(candidate, dir));

    const isSkippedDir = (full) => {
      const real = rootReal === root || !inside(full, root) ? full : join(rootReal, relative(root, full));
      return isSkippedPath(full) || isSkippedPath(real);
    };

    const checkedFiles = new Map();
    const checkResultFile = async (filePath) => {
      if (rootInfo.isDirectory()) {
        let cur = dirname(filePath);
        while (inside(cur, root) && cur !== root) {
          if (isSkippedDir(cur)) {
            markIgnoredDir(cur);
            return false;
          }
          const parent = dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
      }
      if (isSkippedDir(filePath)) return false;
      try {
        const real = await canonical(filePath);
        if (real.startsWith("\0")) return false;
        if (isSkippedPath(real) || isSkippedPath(resolve(filePath))) return false;
        if (rootInfo.isDirectory()) {
          let cur = dirname(real);
          while (inside(cur, rootReal) && cur !== rootReal) {
            if (isSkippedPath(cur)) {
              markIgnoredDir(cur);
              return false;
            }
            const parent = dirname(cur);
            if (parent === cur) break;
            cur = parent;
          }
        }
        const [chain, written] = await Promise.all([
          identities(real),
          real === resolve(filePath) ? null : identities(filePath),
        ]);
        for (const items of [chain, written ?? []]) {
          const hit = items.find((item) => blockedIds.has(item.id));
          if (hit) {
            markIgnoredDir(hit.path);
            return false;
          }
        }
        await guardRules(real, filePath, { read: true, chain });
        return true;
      } catch {
        return false;
      }
    };
    const allowResultFile = (filePath) => {
      let cached = checkedFiles.get(filePath);
      if (!cached) {
        cached = checkResultFile(filePath);
        checkedFiles.set(filePath, cached);
      }
      return cached;
    };
    sessao.arquivoPermitido = checkResultFile;

    const addMatch = (item) => {
      if (sessao.parada || sessao.terminou) return;
      if (sessao.resultados.length >= maxResults) {
        stopSearchSession(sessao);
        return;
      }
      sessao.resultados.push(item);
      notifySearchWaiters(sessao);
      if (sessao.resultados.length >= maxResults) {
        stopSearchSession(sessao);
      }
    };

    if (rgBin) {
      startRgSearch({
        rgBin,
        sessao,
        root,
        rootReal,
        rootInfo,
        padrao,
        regex,
        diferenciar_maiusculas,
        arquivos,
        contexto,
        blocked,
        ignored,
        remote,
        markIgnoredDir,
        allowResultFile,
        addMatch,
        clipLine,
        maxResults,
      });
    } else {
      startJsSearch({
        sessao,
        root,
        rootReal,
        rootInfo,
        padrao,
        regex,
        diferenciar_maiusculas,
        arquivos,
        contexto,
        blockedIds,
        isSkippedDir,
        markIgnoredDir,
        allowResultFile,
        addMatch,
        maxResults,
        maxLineChars,
      });
    }

    await waitForSearchPage(sessao, limit.contentSearchPage ?? 100, espera_ms, signal);
    if (sessao.erro && sessao.resultados.length === 0) {
      const err = sessao.erro;
      stopSearchSession(sessao, { keepExpiry: false });
      searchSessions.delete(buscaId);
      throw err;
    }
    return emitirPagina(sessao, 0);
  }

  function startRgSearch({
    rgBin,
    sessao,
    root,
    rootReal,
    rootInfo,
    padrao,
    regex,
    diferenciar_maiusculas,
    arquivos,
    contexto,
    blocked,
    ignored,
    remote,
    markIgnoredDir,
    allowResultFile,
    addMatch,
    clipLine,
    maxResults,
  }) {
    (async () => {
      const excludedRels = new Set();
      if (rootInfo.isDirectory()) {
        for (const candidate of unique([...blocked, ...ignored, ...remote])) {
          for (const baseDir of unique([root, rootReal])) {
            if (candidate !== baseDir && inside(candidate, baseDir)) {
              const rel = relative(baseDir, candidate).split(sep).join("/");
              if (rel && !rel.startsWith("..")) {
                excludedRels.add(rel);
                const fullInRoot = join(root, rel);
                if ([...remote].some((point) => inside(candidate, point)) || (await lstat(fullInRoot).then(() => true, () => false))) {
                  markIgnoredDir(fullInRoot);
                }
              }
            }
          }
        }
      }
      if (sessao.parada || sessao.terminou) return;

      const args = [
        "--json",
        "--no-config",
        "--max-columns",
        String(limit.contentSearchLineChars ?? 300),
        "--max-filesize",
        "10M",
        "--hidden",
        "--one-file-system",
        "--max-depth",
        String(limit.searchDepth),
        "--max-count",
        "200",
      ];
      if (!regex) args.push("-F");
      if (!diferenciar_maiusculas) args.push("-i");
      if (arquivos !== undefined) args.push("-g", arquivos);
      if (contexto > 0) args.push("-C", String(contexto));
      for (const rel of excludedRels) {
        args.push("--glob", "!" + rel, "--glob", "!" + rel + "/**");
      }
      args.push("--", padrao, root);

      const cwd = rootInfo.isDirectory() ? root : dirname(root);
      let child;
      try {
        child = spawn(rgBin, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        sessao.erro = new ToolError("Não foi possível iniciar o ripgrep: " + describeError(error), { osCode: error?.code });
        stopSearchSession(sessao);
        return;
      }
      sessao.child = child;
      if (sessao.parada || sessao.terminou) {
        killSearchChild(child);
        if (sessao.child === child) sessao.child = null;
        return;
      }

      let stderrText = "";
      child.stderr.on("data", (chunk) => {
        if (stderrText.length < 2048) stderrText += String(chunk);
      });

      const pendingLines = [];
      let waking = null;
      let streamEnded = false;
      let processClosed = false;
      let exitCode = null;
      let acceptedFiles = 0;
      let rejectedFiles = 0;
      let summarySearches = null;

      let currentFile = null;
      let currentAllowed = false;
      let linesByNum = new Map();
      let pendingMatches = [];

      const flushPendingMatches = () => {
        while (pendingMatches.length) {
          addMatch(pendingMatches.shift());
        }
        linesByNum.clear();
      };

      const decodeText = (field) => {
        if (!field) return "";
        if (typeof field.text === "string") return field.text;
        if (typeof field.bytes === "string") return Buffer.from(field.bytes, "base64").toString("utf8");
        return "";
      };

      const processRgLine = async (raw) => {
        if (!raw.trim() || sessao.parada || sessao.terminou) return;
        if (Buffer.byteLength(raw) > MAX_SEARCH_LINE_BYTES) {
          sessao.linhasIgnoradas++;
          return;
        }
        let evt;
        try {
          evt = JSON.parse(raw);
        } catch {
          return;
        }
        const type = evt?.type;
        const data = evt?.data;
        if (!type || !data) return;

        if (type === "begin") {
          flushPendingMatches();
          const filePath = resolve(cwd, decodeText(data.path));
          currentFile = filePath;
          currentAllowed = await allowResultFile(filePath);
          if (currentAllowed) {
            acceptedFiles++;
            sessao.arquivosLidos = Math.max(sessao.arquivosLidos, acceptedFiles);
          } else {
            rejectedFiles++;
          }
          return;
        }

        if (type === "end") {
          flushPendingMatches();
          currentFile = null;
          currentAllowed = false;
          return;
        }

        if (type === "summary") {
          flushPendingMatches();
          const searches = data.stats?.searches;
          if (Number.isSafeInteger(searches)) {
            summarySearches = Math.max(acceptedFiles, searches - rejectedFiles);
            sessao.arquivosLidos = summarySearches;
          }
          return;
        }

        if (type !== "match" && type !== "context") return;
        const filePath = resolve(cwd, decodeText(data.path));
        if (filePath !== currentFile) {
          flushPendingMatches();
          currentFile = filePath;
          currentAllowed = await allowResultFile(filePath);
          if (currentAllowed) {
            acceptedFiles++;
            sessao.arquivosLidos = Math.max(sessao.arquivosLidos, acceptedFiles);
          } else {
            rejectedFiles++;
          }
        }
        if (!currentAllowed) return;

        const lineNum = data.line_number ?? 1;
        const rawLine = decodeText(data.lines);
        const text = clipLine(rawLine);

        if (contexto > 0) {
          linesByNum.set(lineNum, text);
          for (const m of pendingMatches) {
            if (lineNum > m.linha && lineNum <= m.linha + contexto) {
              m.depois.push(text);
            }
          }
          while (pendingMatches.length && lineNum >= pendingMatches[0].linha + contexto) {
            addMatch(pendingMatches.shift());
          }
        }

        if (type === "match" && !sessao.terminou) {
          const firstSubmatch = Array.isArray(data.submatches) ? data.submatches[0] : undefined;
          const startByte = firstSubmatch?.start ?? 0;
          const col = startByte > 0
            ? Buffer.from(rawLine, "utf8").subarray(0, startByte).toString("utf8").length + 1
            : 1;
          if (contexto > 0) {
            const antes = [];
            for (let k = lineNum - contexto; k < lineNum; k++) {
              if (linesByNum.has(k)) antes.push(linesByNum.get(k));
            }
            pendingMatches.push({
              arquivo: filePath,
              linha: lineNum,
              coluna: col,
              texto: text,
              antes,
              depois: [],
            });
          } else {
            addMatch({
              arquivo: filePath,
              linha: lineNum,
              coluna: col,
              texto: text,
            });
          }
        }
      };

      let pendingBuf = Buffer.alloc(0);
      let discardingLine = false;
      const noteIgnoredLine = () => {
        sessao.linhasIgnoradas++;
      };
      const ingestRgChunk = (chunk) => {
        if (!chunk || chunk.length === 0) return;
        let offset = 0;
        while (offset < chunk.length) {
          if (discardingLine) {
            const nl = chunk.indexOf(0x0a, offset);
            if (nl === -1) return;
            discardingLine = false;
            offset = nl + 1;
            continue;
          }
          const nl = chunk.indexOf(0x0a, offset);
          const end = nl === -1 ? chunk.length : nl;
          const add = end - offset;
          if (pendingBuf.length + add > MAX_SEARCH_LINE_BYTES) {
            noteIgnoredLine();
            pendingBuf = Buffer.alloc(0);
            if (nl === -1) {
              discardingLine = true;
              return;
            }
            offset = nl + 1;
            continue;
          }
          if (add > 0) {
            const piece = chunk.subarray(offset, end);
            pendingBuf = pendingBuf.length === 0 ? Buffer.from(piece) : Buffer.concat([pendingBuf, piece]);
          }
          if (nl === -1) return;
          pendingLines.push(pendingBuf.toString("utf8"));
          pendingBuf = Buffer.alloc(0);
          offset = nl + 1;
        }
      };
      const pauseStdout = () => {
        try { child.stdout.pause(); } catch {}
      };
      const resumeStdout = () => {
        if (sessao.parada || sessao.terminou || sessao.resultados.length >= maxResults) return;
        if (pendingLines.length >= MAX_RG_PENDING_LINES) return;
        try { child.stdout.resume(); } catch {}
      };
      child.stdout.on("data", (chunk) => {
        ingestRgChunk(chunk);
        if (sessao.resultados.length >= maxResults || pendingLines.length >= MAX_RG_PENDING_LINES) pauseStdout();
        waking?.();
      });
      child.stdout.on("end", () => {
        if (!discardingLine && pendingBuf.length > 0) {
          if (pendingBuf.length > MAX_SEARCH_LINE_BYTES) noteIgnoredLine();
          else pendingLines.push(pendingBuf.toString("utf8"));
        }
        pendingBuf = Buffer.alloc(0);
        streamEnded = true;
        waking?.();
      });
      child.on("error", (error) => {
        if (!sessao.parada) sessao.erro = new ToolError("Falha ao executar ripgrep: " + describeError(error), { osCode: error?.code });
        processClosed = true;
        streamEnded = true;
        waking?.();
      });
      child.on("close", (code) => {
        exitCode = code;
        processClosed = true;
        streamEnded = true;
        waking?.();
      });

      while (!sessao.parada && !sessao.terminou) {
        while (pendingLines.length && !sessao.parada && !sessao.terminou) {
          const line = pendingLines.shift();
          await processRgLine(line);
          if (sessao.resultados.length >= maxResults) {
            pauseStdout();
            stopSearchSession(sessao);
            break;
          }
        }
        if ((streamEnded && processClosed && pendingLines.length === 0) || sessao.parada || sessao.terminou) break;
        resumeStdout();
        if (pendingLines.length) continue;
        await new Promise((resolveWake) => {
          waking = resolveWake;
        });
        waking = null;
      }

      flushPendingMatches();
      if (!sessao.parada && exitCode === 2 && sessao.resultados.length === 0 && /regex parse error|error parsing glob/i.test(stderrText)) {
        sessao.erro = new ToolError("Padrão ou filtro inválido na busca: " + stderrText.trim().slice(0, 300));
      }
      if (sessao.child === child) sessao.child = null;
      if (sessao.durationTimer) {
        clearTimeout(sessao.durationTimer);
        sessao.durationTimer = null;
      }
      sessao.terminou = true;
      notifySearchWaiters(sessao);
    })().catch((error) => {
      if (!sessao.parada) sessao.erro = error instanceof ToolError ? error : new ToolError(describeError(error), { osCode: error?.code });
      stopSearchSession(sessao);
    });
  }

  function startJsSearch({
    sessao,
    root,
    rootReal,
    rootInfo,
    padrao,
    regex,
    diferenciar_maiusculas,
    arquivos,
    contexto,
    blockedIds,
    isSkippedDir,
    markIgnoredDir,
    allowResultFile,
    addMatch,
    maxResults,
    maxLineChars,
  }) {
    (async () => {
      const fileMatcher = arquivos !== undefined ? fileGlobMatcher(arquivos) : null;
      let worker;
      try {
        worker = new Worker(JS_SEARCH_WORKER_CODE, {
          eval: true,
          workerData: { padrao, regex, diferenciar_maiusculas, contexto, maxLineChars },
        });
      } catch (error) {
        sessao.erro = new ToolError("Não foi possível iniciar o worker de busca: " + describeError(error), { osCode: error?.code });
        stopSearchSession(sessao);
        return;
      }
      sessao.worker = worker;
      if (sessao.parada || sessao.terminou) {
        try { worker.terminate(); } catch {}
        if (sessao.worker === worker) sessao.worker = null;
        return;
      }
      let reqSeq = 0;
      const pendingReqs = new Map();
      worker.on("message", (msg) => {
        const entry = pendingReqs.get(msg.id);
        if (entry) {
          pendingReqs.delete(msg.id);
          entry.resolve(msg);
        }
      });
      worker.on("error", (err) => {
        for (const entry of pendingReqs.values()) entry.reject(err);
        pendingReqs.clear();
      });
      worker.on("exit", () => {
        for (const entry of pendingReqs.values()) entry.resolve({ ok: false, exited: true });
        pendingReqs.clear();
      });

      const regexFileTimeoutMs = limit.contentSearchRegexMs ?? 2_000;
      const scanFileInWorker = (filePath) =>
        new Promise((resolveScan, rejectScan) => {
          if (sessao.parada || sessao.terminou || !sessao.worker) return resolveScan([]);
          const id = ++reqSeq;
          const maxRemaining = Math.max(0, maxResults - sessao.resultados.length);
          if (maxRemaining === 0) return resolveScan([]);
          const timer = setTimeout(() => {
            pendingReqs.delete(id);
            rejectScan(new ToolError("Tempo limite excedido ao avaliar o padrão no arquivo (possível expressão regular catastrófica)."));
          }, regexFileTimeoutMs);
          pendingReqs.set(id, {
            resolve: (msg) => {
              clearTimeout(timer);
              if (msg?.ok && Array.isArray(msg.matches)) resolveScan(msg.matches);
              else resolveScan([]);
            },
            reject: (err) => {
              clearTimeout(timer);
              rejectScan(err);
            },
          });
          worker.postMessage({ type: "file", id, path: filePath, maxRemaining });
        });

      const inspectAndScanFile = async (full) => {
        if (sessao.parada || sessao.terminou) return;
        if (!(await allowResultFile(full))) return;
        let handle;
        let info;
        let head;
        try {
          handle = await openFile(full, constants.O_RDONLY);
          info = await handle.stat();
          if (!info.isFile() || info.size > limit.editFileBytes) return;
          head = await readAt(handle, 0, 8192);
        } catch {
          return;
        } finally {
          await handle?.close().catch(() => {});
        }
        if (head.includes(0)) return;
        sessao.arquivosLidos++;
        if (info.size === 0) return;
        const matches = await scanFileInWorker(full);
        for (const item of matches) {
          addMatch(item);
          if (sessao.parada || sessao.terminou) break;
        }
      };

      if (rootInfo.isFile()) {
        if (!fileMatcher || fileMatcher(basename(root), basename(root))) {
          await inspectAndScanFile(root);
        }
      } else {
        const queue = [{ dir: root, depth: 0 }];
        let visited = 0;
        outer: for (let q = 0; q < queue.length; q++) {
          if (sessao.parada || sessao.terminou) break;
          const { dir, depth } = queue[q];
          queue[q] = null;
          if (q > 0) {
            const dirId = await idOfPath(dir);
            if (dirId === SEM_IDENTIDADE || blockedIds.has(dirId)) {
              markIgnoredDir(dir);
              continue;
            }
          }
          let folder;
          try {
            folder = await opendir(dir, { bufferSize: 256 });
          } catch {
            continue;
          }
          const entries = [];
          try {
            for await (const entry of folder) {
              if (sessao.parada || sessao.terminou) break outer;
              if (++visited > limit.searchVisited) break outer;
              entries.push(entry);
            }
          } catch {
            continue;
          }
          entries.sort(byName);
          for (const entry of entries) {
            if (sessao.parada || sessao.terminou) break outer;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
              if (depth + 1 < limit.searchDepth) {
                if (isSkippedDir(full)) markIgnoredDir(full);
                else queue.push({ dir: full, depth: depth + 1 });
              }
            } else if (entry.isFile() || entry.isSymbolicLink()) {
              const rel = relative(root, full);
              if (fileMatcher && !fileMatcher(entry.name, rel)) continue;
              await inspectAndScanFile(full);
            }
          }
        }
      }

      if (sessao.worker) {
        try {
          await sessao.worker.terminate();
        } catch {}
        sessao.worker = null;
      }
      if (sessao.durationTimer) {
        clearTimeout(sessao.durationTimer);
        sessao.durationTimer = null;
      }
      sessao.terminou = true;
      notifySearchWaiters(sessao);
    })().catch((error) => {
      if (!sessao.parada) sessao.erro = error instanceof ToolError ? error : new ToolError(describeError(error), { osCode: error?.code });
      stopSearchSession(sessao);
    });
  }

  async function buscar_mais(
    { busca_id, cursor, espera_ms = limit.contentSearchMoreWaitMs ?? 5_000 },
    { signal } = {},
  ) {
    pruneExpiredSearches();
    if (typeof busca_id !== "string" || !searchSessions.has(busca_id))
      throw new ToolError("Busca não encontrada ou expirada: " + busca_id);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new ToolError("O cursor deve ser um inteiro maior ou igual a 0.");
    if (!Number.isSafeInteger(espera_ms) || espera_ms < 0 || espera_ms > (limit.contentSearchWaitMs ?? 15_000))
      throw new ToolError("espera_ms deve ser um inteiro entre 0 e " + (limit.contentSearchWaitMs ?? 15_000) + ".");
    const sessao = searchSessions.get(busca_id);
    touchSearch(sessao);
    const targetCount = cursor + (limit.contentSearchPage ?? 100);
    await waitForSearchPage(sessao, targetCount, espera_ms, signal);
    if (sessao.erro && sessao.resultados.length <= cursor) {
      throw sessao.erro;
    }
    return emitirPagina(sessao, cursor);
  }

  async function parar_busca({ busca_id }) {
    pruneExpiredSearches();
    if (typeof busca_id !== "string" || !searchSessions.has(busca_id))
      throw new ToolError("Busca não encontrada ou expirada: " + busca_id);
    const sessao = searchSessions.get(busca_id);
    touchSearch(sessao);
    stopSearchSession(sessao);
    return {
      busca_id: sessao.id,
      parada: true,
      ocorrencias_total: sessao.resultados.length,
    };
  }

  async function listar_buscas() {
    pruneExpiredSearches();
    const buscas = [];
    for (const sessao of searchSessions.values()) {
      buscas.push({
        id: sessao.id,
        caminho: clipListField(sessao.caminho),
        padrao: clipListField(sessao.padrao),
        terminou: sessao.terminou,
        ocorrencias: sessao.resultados.length,
        inicio: sessao.inicio,
      });
    }
    return fit((count) => {
      const entregues = buscas.slice(0, count);
      const omitidas = buscas.length - entregues.length;
      return {
        buscas: entregues,
        ...(omitidas > 0 ? { omitidas } : {}),
      };
    }, buscas.length);
  }

  async function info_arquivo({ arquivo }) {
    const path = at(arquivo);
    await guardPath(path, { read: true });
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      throw new ToolError(describeError(error, path), { osCode: error?.code });
    }
    const result = {
      caminho: path,
      tipo: info.isSymbolicLink()
        ? "link"
        : info.isDirectory()
          ? "pasta"
          : info.isFile()
            ? "arquivo"
            : info.isFIFO()
              ? "fila"
              : info.isSocket()
                ? "socket"
                : "dispositivo",
      tamanho: info.size,
      modificado: info.mtime.toISOString(),
      acessado: info.atime.toISOString(),
      alterado: info.ctime.toISOString(),
      ...(info.birthtimeMs > 0 ? { criado: info.birthtime.toISOString() } : {}),
      permissoes: modeString(info.mode),
      modo: "0" + (info.mode & 0o777).toString(8).padStart(3, "0"),
      uid: info.uid,
      gid: info.gid,
      links: info.nlink,
    };
    if (info.isSymbolicLink()) {
      result.alvo = await readlink(path);
      try {
        const target = await stat(path);
        result.tipo_do_alvo = target.isDirectory() ? "pasta" : target.isFile() ? "arquivo" : "outro";
      } catch {
        result.alvo_existe = false;
      }
    }
    return result;
  }

  const caminhoPedido = (arquivo) => {
    try {
      return at(arquivo);
    } catch {
      return String(arquivo);
    }
  };
  const itemErro = (arquivo, error) => {
    const bloqueado = error?.blocked === true;
    const texto = error instanceof ToolError ? error.message : describeError(error, caminhoPedido(arquivo));
    return {
      arquivo: caminhoPedido(arquivo),
      erro: texto.slice(0, LIMITS.errorChars),
      ...(bloqueado ? { bloqueado: true } : {}),
    };
  };

  // Vários arquivos dividem os 60 KiB da resposta. A fatia de cada um encolhe
  // (ha_mais e proximo_inicio) e o que ainda não cabe fica em omitidos.
  async function ler_arquivos({ arquivos, limite_por_arquivo = LIMITS.readBytes }) {
    const pedidos = [];
    const vistos = new Set();
    for (const arquivo of arquivos) {
      if (vistos.has(arquivo)) continue;
      vistos.add(arquivo);
      pedidos.push(arquivo);
    }
    const cotaInicial = Math.min(limite_por_arquivo, Math.max(1, Math.floor(LIMITS.resultBytes / pedidos.length)));
    const itens = pedidos.map((arquivo) => ({
      arquivo,
      limite: cotaInicial,
      omitido: false,
      entrada: null,
      encolhe: false,
      lidoEm: null,
    }));
    const saidaDe = () => {
      const lista = [];
      const omitidos = [];
      for (const item of itens) {
        if (item.omitido) omitidos.push(item.entrada?.arquivo ?? caminhoPedido(item.arquivo));
        else lista.push(item.entrada);
      }
      return { arquivos: lista, ...(omitidos.length ? { omitidos } : {}) };
    };
    const lerUm = async (item) => {
      try {
        const resultado = await ler_arquivo({ arquivo: item.arquivo, limite: item.limite });
        item.bytesLidos = resultado.bytes_lidos ?? 0;
        item.haMais = resultado.ha_mais === true;
        // Texto que ainda ocupa mais de um byte pode encolher. Se a fatia pedida
        // foi maior que o arquivo, o próximo limite parte do que foi lido de fato.
        item.encolhe = typeof resultado.texto === "string" && item.bytesLidos > 1;
        return { arquivo: item.arquivo, ...resultado };
      } catch (error) {
        item.encolhe = false;
        return itemErro(item.arquivo, error);
      }
    };
    for (let rodada = 0; rodada < 60; rodada++) {
      for (const item of itens) {
        if (item.omitido || item.lidoEm === item.limite) continue;
        item.entrada = await lerUm(item);
        item.lidoEm = item.limite;
      }
      const corpo = saidaDe();
      if (jsonBytes(corpo) <= LIMITS.resultBytes) return corpo;
      const fator = Math.min(0.9, LIMITS.resultBytes / jsonBytes(corpo));
      let encolheu = false;
      for (const item of itens) {
        if (item.omitido || !item.encolhe || item.limite <= 1) continue;
        const base = !item.haMais && item.bytesLidos < item.limite ? item.bytesLidos : item.limite;
        const novo = Math.max(1, Math.floor(base * fator));
        if (novo < item.limite) {
          item.limite = novo;
          encolheu = true;
        }
      }
      if (encolheu) continue;
      return empacotar();
    }
    return empacotar();

    function empacotar() {
      const caminhoDeItem = (item) => item.entrada?.arquivo ?? caminhoPedido(item.arquivo);
      const erros = [];
      const leituras = [];
      itens.forEach((item, i) => (item.entrada?.erro ? erros : leituras).push(i));
      const montar = (escolhidos) => {
        const fica = new Set(escolhidos);
        const lista = [];
        const omitidos = [];
        for (let i = 0; i < itens.length; i++) {
          if (fica.has(i)) lista.push(itens[i].entrada);
          else omitidos.push(caminhoDeItem(itens[i]));
        }
        return { arquivos: lista, ...(omitidos.length ? { omitidos } : {}) };
      };
      // Cabe o lote inteiro na resposta: erros ficam, e o maior prefixo de leituras que ainda
      // deixa os outros caminhos em omitidos.
      for (let n = leituras.length; n >= 0; n--) {
        const corpo = montar([...erros, ...leituras.slice(0, n)]);
        if (jsonBytes(corpo) <= LIMITS.resultBytes) return corpo;
      }
      // A lista de caminhos sozinha não cabe: entrega o que couber e omite o resto do registro.
      const fica = itens.map(() => false);
      const cabe = (omitidosN) => {
        const lista = [];
        const fora = [];
        itens.forEach((item, i) => (fica[i] ? lista : fora).push(item));
        const omitidos = fora.slice(0, omitidosN).map(caminhoDeItem);
        return { arquivos: lista.map((item) => item.entrada), ...(omitidos.length ? { omitidos } : {}) };
      };
      const guarda = (indices) => {
        for (const i of indices) {
          fica[i] = true;
          if (jsonBytes(cabe(0)) > LIMITS.resultBytes) fica[i] = false;
        }
      };
      guarda(erros);
      guarda(leituras);
      let omitidosN = 0;
      const sobra = fica.filter((marcado) => !marcado).length;
      while (omitidosN < sobra && jsonBytes(cabe(omitidosN + 1)) <= LIMITS.resultBytes) omitidosN++;
      return cabe(omitidosN);
    }
  }

  async function info_arquivos({ arquivos }) {
    const lista = [];
    for (const arquivo of arquivos) {
      try {
        lista.push({ arquivo: caminhoPedido(arquivo), ...(await info_arquivo({ arquivo })) });
      } catch (error) {
        lista.push(itemErro(arquivo, error));
      }
    }
    // Caminhos longos (até 4096 caracteres cada) podem passar dos 60 KiB: entra o que cabe,
    // com folga para a lista de omitidos, que leva no máximo 10 caminhos encurtados.
    const folga = 4 * 1024;
    let cabem = lista.length;
    while (cabem > 0 && jsonBytes({ arquivos: lista.slice(0, cabem) }) > LIMITS.resultBytes - folga) cabem--;
    if (cabem === lista.length) return { arquivos: lista };
    const fora = lista.slice(cabem).map((item) => item.arquivo);
    return {
      arquivos: lista.slice(0, cabem),
      omitidos: fora.slice(0, 10).map((caminho) => (caminho.length > 300 ? caminho.slice(0, 299) + "…" : caminho)),
      omitidos_total: fora.length,
    };
  }

  async function criar_pasta({ pasta }, { signal } = {}) {
    const path = at(pasta);
    await guardPath(path, { folder: true });
    return withLocks([path], async () => {
      stopIfCancelled(signal, path);
      const existente = await stat(path).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw new ToolError(describeError(error, path), { osCode: error?.code });
      });
      if (existente?.isDirectory()) return { pasta: path, criada: false };
      // Link pendurado ou arquivo: o caminho existe e não é pasta. stat segue o link.
      if (existente || (await lstat(path).then(() => true, () => false)))
        throw new ToolError("Já existe e não é uma pasta: " + path);
      let primeiro;
      try {
        primeiro = await mkdir(path, { recursive: true });
      } catch (error) {
        if (error.code === "EEXIST") {
          const deNovo = await stat(path).catch(() => null);
          if (deNovo?.isDirectory()) return { pasta: path, criada: false };
          throw new ToolError("Já existe e não é uma pasta: " + path);
        }
        throw new ToolError(describeError(error, path), { osCode: error?.code });
      }
      if (primeiro === undefined) return { pasta: path, criada: false };
      await syncFolder(path);
      await syncFolder(dirname(path));
      return { pasta: path, criada: true };
    });
  }

  async function executar_comando({ comando, pasta, tempo_limite_s = LIMITS.commandDefaultS }, { signal, launch } = {}) {
    const windows = camada.nome === "windows";
    const started = Date.now();
    let timer, expired = false;
    const controller = windows ? new AbortController() : null;
    const cancelled = () => controller.abort();
    if (windows) {
      signal?.addEventListener("abort", cancelled, { once: true });
      if (signal?.aborted) cancelled();
      timer = setTimeout(() => { expired = true; controller.abort(); }, tempo_limite_s * 1000);
    }
    const wait = work => !windows ? work : new Promise((resolve, reject) => {
      const abort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", abort, { once: true });
      Promise.resolve(work).then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", abort));
      if (controller.signal.aborted) abort();
    });
    try {
      const rules = await wait(permissions());
      if (rules.ilegivel) throw new ToolError(nothingReleased(rules), { blocked: true });
      if (!rules.terminal) throw new ToolError(refusal.terminal(rules), { blocked: true });
      const cwd = pasta === undefined ? home : at(pasta);
      await wait(guardPath(cwd, { read: true }));
      try {
        if (!(await wait(stat(cwd))).isDirectory()) throw new ToolError("A pasta de trabalho não é uma pasta: " + cwd);
      } catch (error) {
        if (error instanceof ToolError) throw error;
        throw new ToolError("A pasta de trabalho " + describeError(error) + ": " + cwd, { osCode: error?.code });
      }
      const { blocked, readable } = await wait(shield());
      return await runCommand({
        statePath,
        // Again at the last moment before the shell starts: the owner may have turned the
        // terminal off while the command was being checked.
        gate: async () => {
          const latest = await wait(permissions());
          if (latest.ilegivel) throw new ToolError(nothingReleased(latest), { blocked: true });
          if (!latest.terminal) throw new ToolError(refusal.terminal(latest), { blocked: true });
          // A guarda e a última leitura das permissões ainda fazem parte da preparação.
          // O executor assume o prazo e repete a guarda após preparar o .ps1.
          if (windows) controller.signal.throwIfAborted();
          clearTimeout(timer);
        },
        comando,
        cwd,
        home,
        env,
        seconds: windows ? Math.max(0.001, tempo_limite_s - (Date.now() - started) / 1000) : tempo_limite_s,
        signal: windows ? controller.signal : signal,
        protectedPaths: blocked,
        readablePaths: readable,
        sistema: camada,
        ...(launch ? { launch: () => launch(cwd, async () => {
          const latest = await permissions();
          if (latest.ilegivel) throw new ToolError(nothingReleased(latest), { blocked: true });
          if (!latest.terminal) throw new ToolError(refusal.terminal(latest), { blocked: true });
        }) } : {}),
      });
    } catch (error) {
      if (!windows || !controller.signal.aborted && !error.tempo_esgotado) throw error;
      expired ||= error.tempo_esgotado === true;
      return { comando, pasta: pasta === undefined ? home : at(pasta), codigo_saida: null, sinal: null,
        cancelado: !expired, tempo_esgotado: expired, duracao_ms: Date.now() - started,
        stdout: "", stderr: "", aviso: expired ? "Tempo limite atingido durante a preparação; nenhum comando iniciou." : "Comando cancelado durante a preparação; nenhum comando iniciou." };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancelled);
    }
  }

  const processCall = run => async (...args) => {
    if (camada.nome === "windows") throw new ToolError(PROCESS_NOT_AVAILABLE);
    if (!processes) throw new ToolError("O executor de processos não está disponível nesta versão.");
    try { return await run(...args); }
    catch (error) {
      if (error?.uncertain) throw error;
      if (error instanceof ToolError || error?.blocked) throw error;
      throw new ToolError(error.message, { osCode: error?.code });
    }
  };
  const iniciar_processo = processCall((payload, { id, digest, signal } = {}) =>
    executar_comando(payload, { signal, launch: (pasta, gate) => processes.start({ ...payload, pasta }, { id, digest, gate }) }));
  const enviar_entrada = processCall(async (payload, { id, signal } = {}) => {
    // Verifica Terminal antes de consultar o pedido, com a mesma mensagem do comando.
    const rules = await permissions();
    if (rules.ilegivel) throw new ToolError(nothingReleased(rules), { blocked: true });
    if (!rules.terminal) throw new ToolError(refusal.terminal(rules), { blocked: true });
    const request = await processes.request(payload.processo_id);
    // A entrada é dado do programa, e só o comando original passa pela guarda. Exceção: um
    // shell ou interpretador interativo lê comandos da entrada; aí o texto enviado passa
    // pela mesma lista de bloqueio, linha por linha, para «bash» + «sudo …» não escapar dela.
    // Vale para qualquer processo, não só os que parecem shell: a guarda deixa passar dados
    // comuns (respostas, JSON, SQL) e só barra comandos perigosos.
    const texto = payload.texto ?? "";
    const alvo = texto.trim() ? { ...request, comando: texto } : request;
    return executar_comando(alvo, { signal, launch: (_pasta, gate) => processes.input(payload, { id, gate }) });
  });

  return {
    iniciar_processo,
    enviar_entrada,
    ler_processo: processCall(payload => processes.read(payload)),
    listar_processos: processCall(() => processes.list()),
    encerrar_processo: processCall(payload => processes.stop(payload)),
    listar_pasta,
    ler_arquivo,
    escrever_arquivo,
    editar_arquivo,
    mover_arquivo,
    buscar_arquivos,
    buscar_conteudo,
    buscar_mais,
    parar_busca,
    listar_buscas,
    pararBuscas,
    closeSearches,
    info_arquivo,
    ler_arquivos,
    info_arquivos,
    criar_pasta,
    executar_comando,
    ...criarProjetos({
      home,
      statePath,
      env,
      camada,
      guardPath,
      permissions,
      at,
      ToolError,
      describeError,
      limit,
      pastasProtegidas: async () => (await shield()).blocked,
    }),
    ...criarCodigo({
      home,
      statePath,
      camada,
      guardPath,
      guardRules,
      permissions,
      shield,
      protectedPaths,
      idOfPath,
      identities,
      inside,
      canonical,
      insideReleased,
      openFile,
      readWhole,
      at,
      mountTable,
      remoteMounts,
      ToolError,
      describeError,
      limit,
      fit,
    }),
  };
}
