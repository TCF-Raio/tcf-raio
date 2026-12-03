// Dados privados do supervisor. Este módulo não importa o agente nem suas ferramentas.
import { randomUUID } from "node:crypto";
import { open, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

export const PROCESS_MAX_LOG = 64 * 1024 * 1024;
export const PROCESS_MAX_AGE = 7 * 24 * 3600 * 1000;
export const processUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export const readJson = file => readFile(file, "utf8").then(JSON.parse);

// Cada frame cabe em PIPE_BUF (4096 no Linux): write não bloqueante escreve o
// frame inteiro ou EAGAIN. Um agente morto nunca deixa metade de um JSON no FIFO.
export function inputFrames({ id, texto = "", eof = false }) {
  const data = Buffer.from(texto);
  const frames = [], chunkBytes = 1536;
  const count = Math.max(1, Math.ceil(data.length / chunkBytes));
  for (let seq = 0; seq < count; seq++) {
    const ultimo = seq === count - 1;
    const frame = Buffer.from(JSON.stringify({ id, seq,
      dados: data.subarray(seq * chunkBytes, (seq + 1) * chunkBytes).toString("base64"),
      ultimo, eof: ultimo && Boolean(eof) }) + "\n");
    if (frame.length > 4096) throw new Error("Frame de entrada excede PIPE_BUF");
    frames.push(frame);
  }
  return frames;
}

export async function atomicJson(file, value) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, file);
    const directory = await open(dirname(file), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await rm(temporary, { force: true }); }
}

let boot;
export async function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    boot ??= readFile("/proc/sys/kernel/random/boot_id", "utf8").then(value => value.trim());
    const text = await readFile("/proc/" + pid + "/stat", "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" || fields[0] === "X") return null;
    return (await boot) + ":" + fields[19];
  } catch { return null; }
}

export async function isProcess(pid, identity) {
  return Boolean(identity) && await processIdentity(pid) === identity;
}

// A identidade do líder impede sinalizar um pid reciclado depois de reinício/reboot.
// Quando o líder já foi colhido, um pgid ainda existente conserva seu número no kernel.
export async function signalGroup(state, signal) {
  if (!Number.isInteger(state.pgid) || state.pgid <= 0 || !state.identidade_filho) return false;
  const current = await processIdentity(state.pid);
  if (current && current !== state.identidade_filho) return false;
  boot ??= readFile("/proc/sys/kernel/random/boot_id", "utf8").then(value => value.trim());
  if (!state.identidade_filho.startsWith((await boot) + ":")) return false;
  if (!current) {
    // Sem o líder, somente um membro cuja identidade já foi observada prova que
    // este ainda é o grupo original. Um pgid solto pode ter sido reutilizado.
    let known = false;
    for (const member of state.membros ?? []) {
      if (await isProcess(member.pid, member.identidade)) { known = true; break; }
    }
    if (!known) return false;
  }
  try { process.kill(-state.pgid, signal); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

export async function groupMembers(pgid) {
  const found = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const text = await readFile("/proc/" + name + "/stat", "utf8");
      const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) !== pgid || fields[0] === "Z" || fields[0] === "X") continue;
      const identidade = await processIdentity(Number(name));
      if (identidade) found.push({ pid: Number(name), identidade });
    } catch {}
  }
  return found;
}

export function groupExists(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try { process.kill(-pgid, 0); return true; } catch { return false; }
}
