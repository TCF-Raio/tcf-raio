// Chromium próprio: somente por ação explícita; nenhuma configuração de origem por ambiente.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

export const CHROMIUM_LINUX = Object.freeze({
  revisao: '1757266',
  url: 'https://commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/1757266/chrome-linux.zip',
  bytes: 263262860,
  sha256: 'c140d4b5494f7993a73a2d16c6b5cc1553edbd1f982b83ef330ae2005c1c499c',
});
const MAX_DOWNLOAD = 512 * 1024 ** 2;
const MAX_EXTRAIDO = 1024 ** 3;
const MAX_ENTRADAS = 1024;
const PRAZO_MS = 15 * 60 * 1000;

const regular = async (p, directory = false) => {
  const s = await lstat(p).catch(() => null);
  return s && !s.isSymbolicLink() && (directory ? s.isDirectory() : s.isFile()) && (s.mode & 0o022) === 0;
};
async function instalado(destino) {
  const chrome = join(destino, 'chrome-linux', 'chrome');
  if (!await regular(destino, true) || !await regular(join(destino, 'chrome-linux'), true) || !await regular(chrome)) return null;
  return (await lstat(chrome)).mode & 0o100 ? chrome : null;
}
async function bytes(file, offset, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  if (bytesRead !== length) throw Error('ZIP truncado.');
  return buffer;
}

// Lê primeiro o diretório central inteiro e valida TODOS os caminhos/tipos/limites.
// Extrai apenas arquivos regulares, sem links, com criação exclusiva numa pasta privada.
async function extrair(zip, destino, tamanho, signal) {
  const file = await open(zip, 'r');
  try {
    const tail = await bytes(file, Math.max(0, tamanho - 65557), Math.min(tamanho, 65557));
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { end = i; break; }
    }
    if (end < 0) throw Error('ZIP sem diretório central.');
    const count = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16);
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) || tail.readUInt16LE(end + 8) !== count ||
        !count || count > MAX_ENTRADAS || size > 1024 ** 2 || start + size !== tamanho - tail.length + end) throw Error('Limites do ZIP inválidos.');
    const central = await bytes(file, start, size), entries = [], names = new Set();
    let pos = 0, total = 0;
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      if (pos + 46 > size || central.readUInt32LE(pos) !== 0x02014b50) throw Error('Entrada ZIP inválida.');
      const flags = central.readUInt16LE(pos + 8), method = central.readUInt16LE(pos + 10);
      const packed = central.readUInt32LE(pos + 20), unpacked = central.readUInt32LE(pos + 24);
      const nameSize = central.readUInt16LE(pos + 28), extra = central.readUInt16LE(pos + 30), comment = central.readUInt16LE(pos + 32);
      const attrs = central.readUInt32LE(pos + 38), offset = central.readUInt32LE(pos + 42);
      const nameBytes = central.subarray(pos + 46, pos + 46 + nameSize);
      const name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
      const dir = name.endsWith('/'), clean = dir ? name.slice(0, -1) : name, parts = clean.split('/');
      const type = (attrs >>> 16) & 0xf000;
      total += unpacked;
      if (pos + 46 + nameSize + extra + comment > size || central.readUInt16LE(pos + 34) || flags & ~0x808 ||
          ![0, 8].includes(method) || total > MAX_EXTRAIDO || packed > MAX_DOWNLOAD ||
          name.length > 4096 || parts[0] !== 'chrome-linux' || (!dir && parts.length < 2) ||
          parts.some(p => !p || p === '.' || p === '..') || /[\\:\x00-\x1f\x7f]/.test(name) || isAbsolute(name) ||
          ![0, dir ? 0x4000 : 0x8000].includes(type) || (attrs & 0x400) || names.has(clean) ||
          (dir && unpacked !== 0) || offset + 30 + nameSize + packed > start) throw Error('Entrada ZIP insegura ou grande demais.');
      names.add(clean);
      entries.push({ name, nameBytes, dir, flags, method, packed, unpacked, offset, mode: attrs >>> 16 });
      pos += 46 + nameSize + extra + comment;
    }
    if (pos !== size || !entries.some(e => e.name === 'chrome-linux/chrome' && !e.dir)) throw Error('Chromium ausente no ZIP.');
    for (const e of entries) {
      signal.throwIfAborted();
      const header = await bytes(file, e.offset, 30);
      const n = header.readUInt16LE(26), x = header.readUInt16LE(28), data = e.offset + 30 + n + x;
      if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(6) !== e.flags || header.readUInt16LE(8) !== e.method ||
          data + e.packed > start || n !== e.nameBytes.length || !(await bytes(file, e.offset + 30, n)).equals(e.nameBytes)) throw Error('Cabeçalho ZIP divergente.');
      const target = join(destino, e.name);
      if (e.dir) { await mkdir(target, { recursive: true, mode: 0o700 }); continue; }
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      let actual = 0;
      const limit = new Transform({ transform(chunk, encoding, done) {
        actual += chunk.length;
        done(actual > e.unpacked ? Error('Extração excede o tamanho declarado.') : null, chunk);
      } });
      const source = e.packed ? createReadStream(zip, { start: data, end: data + e.packed - 1 }) : Readable.from([]);
      await pipeline(source, ...(e.method === 8 ? [createInflateRaw()] : []), limit,
        createWriteStream(target, { flags: 'wx', mode: e.mode & 0o111 || e.name === 'chrome-linux/chrome' ? 0o700 : 0o600 }), { signal });
      if (actual !== e.unpacked) throw Error('Tamanho extraído divergente.');
    }
  } finally { await file.close(); }
}

function criarObtencao({ origem, transporte, prazoMs = PRAZO_MS }) {
  const downloads = new Map();
  async function baixar(raiz, destino, signal, fimDownload) {
    const temp = await mkdtemp(join(raiz, '.chromium-'));
    try {
      await chmod(temp, 0o700);
      const response = await transporte(origem.url, { redirect: 'error', signal });
      const length = response.headers.get('content-length');
      if (response.status !== 200 || response.redirected || !response.body ||
          (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_DOWNLOAD || Number(length) !== origem.bytes))) throw Error('Download do Chromium recusado.');
      const zip = join(temp, 'chromium.zip'), hash = createHash('sha256');
      let size = 0;
      const check = new Transform({ transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > MAX_DOWNLOAD || size > origem.bytes) return done(Error('Download grande demais.'));
        hash.update(chunk); done(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body), check, createWriteStream(zip, { flags: 'wx', mode: 0o600 }), { signal });
      fimDownload();
      if (size !== origem.bytes || hash.digest('hex') !== origem.sha256) throw Error('SHA256 ou tamanho do Chromium divergente.');
      const unpacked = join(temp, 'pronto');
      await mkdir(unpacked, { mode: 0o700 });
      await extrair(zip, unpacked, size, signal);
      signal.throwIfAborted();
      // Outra instância do programa pode ter terminado primeiro; nunca sobrepõe arquivos.
      try { await rename(unpacked, destino); }
      catch (error) { if (!await instalado(destino)) throw error; }
      return await instalado(destino);
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
  return async ({ env = process.env, arch = process.arch, acaoUsuario = false, aviso, signal } = {}) => {
    if (arch !== 'x64') return null;
    signal?.throwIfAborted();
    const data = env.XDG_DATA_HOME || join(homedir(), '.local/share');
    if (!isAbsolute(data)) return null;
    const raiz = join(data, 'tcf-raio'), destino = join(raiz, `chromium-${origem.revisao}-${origem.sha256}`);
    if (await regular(raiz, true)) { const cached = await instalado(destino); if (cached) return cached; }
    if (acaoUsuario !== true) return null;
    await mkdir(raiz, { recursive: true, mode: 0o700 });
    if (!await regular(raiz, true)) throw Error('Pasta do Chromium insegura.');
    signal?.throwIfAborted();
    await aviso?.({ estado: 'em_andamento', mensagem: `Baixando o navegador do TCF Raio (${Math.round(origem.bytes / 1e6)} MB)…` });
    let job = downloads.get(destino);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(Error('Prazo de download esgotado.')), Math.min(prazoMs, PRAZO_MS));
      job = { controller, users: 0 };
      job.promise = baixar(raiz, destino, controller.signal, () => clearTimeout(timer)).finally(() => {
        clearTimeout(timer);
        if (downloads.get(destino) === job) downloads.delete(destino);
      });
      downloads.set(destino, job);
    }
    job.users++;
    let abort;
    try {
      return await Promise.race([job.promise, new Promise((resolve, reject) => {
        abort = () => reject(signal.reason ?? Error('Download cancelado.'));
        if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
      })]);
    } finally {
      signal?.removeEventListener('abort', abort);
      if (--job.users === 0) job.controller.abort();
    }
  };
}

export const obterChromium = criarObtencao({ origem: CHROMIUM_LINUX, transporte: (...args) => fetch(...args) });
// Injeção explícita para fixtures; o caminho de produção usa exclusivamente a constante acima.
export const criarObtencaoChromiumParaTeste = options => criarObtencao(options);
