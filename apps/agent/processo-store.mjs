// Dados privados do supervisor. Este módulo não importa o agente nem suas ferramentas.
import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { processosDoSistema } from "./sistema/processos-posix.mjs";

export const PROCESS_MAX_LOG = 64 * 1024 * 1024;
export const PROCESS_MAX_AGE = 7 * 24 * 3600 * 1000;
export const processUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export const readJson = file => readFile(file, "utf8").then(JSON.parse);

// O leitor do executor recusa dados com mais de 2048 caracteres (1536 bytes em base64).
const DADOS_BASE64_MAX = 2048;
const BYTES_MAX_PEDACO = Math.floor(DADOS_BASE64_MAX / 4) * 3;
// Folga abaixo de PIPE_BUF para o write do frame continuar atômico.
const FOLGA_FRAME = 32;

// sistema === undefined usa o deste computador. null (sem objeto, como no Windows)
// não confirma identidade e não sinaliza.
function processosDe(sistema) {
  return sistema === undefined ? processosDoSistema() : sistema;
}

function limiteDoFrame(limite) {
  if (limite === undefined) return processosDoSistema()?.PIPE_BUF ?? 4096;
  if (!Number.isInteger(limite) || limite < 1) throw new Error("Frame de entrada excede PIPE_BUF");
  return limite;
}

function bytesPorPedaco(id, teto) {
  // Pior envelope: seq com 6 dígitos e booleanos "false" (mais longos que "true").
  const envelope = JSON.stringify({ id, seq: 999999, dados: "", ultimo: false, eof: false }) + "\n";
  const disponivel = teto - Buffer.byteLength(envelope) - FOLGA_FRAME;
  if (disponivel < 4) return 0;
  return Math.min(BYTES_MAX_PEDACO, Math.floor(disponivel / 4) * 3);
}

// Cada frame cabe em PIPE_BUF (4096 no Linux, 512 no macOS): write não bloqueante
// escreve o frame inteiro ou EAGAIN. Um agente morto nunca deixa metade de um JSON no FIFO.
export function inputFrames({ id, texto = "", eof = false, limite }) {
  const teto = limiteDoFrame(limite);
  const data = Buffer.from(texto);
  const chunkBytes = bytesPorPedaco(id, teto);
  if (data.length > 0 && chunkBytes < 1) throw new Error("Frame de entrada excede PIPE_BUF");
  const frames = [];
  const count = Math.max(1, chunkBytes < 1 ? 1 : Math.ceil(data.length / chunkBytes));
  for (let seq = 0; seq < count; seq++) {
    const ultimo = seq === count - 1;
    const parte = chunkBytes < 1 ? Buffer.alloc(0) : data.subarray(seq * chunkBytes, (seq + 1) * chunkBytes);
    const frame = Buffer.from(JSON.stringify({ id, seq,
      dados: parte.toString("base64"),
      ultimo, eof: ultimo && Boolean(eof) }) + "\n");
    if (frame.length > teto) throw new Error("Frame de entrada excede PIPE_BUF");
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

export async function processIdentity(pid, sistema) {
  const processos = processosDe(sistema);
  if (!processos) return null;
  return processos.identidade(pid);
}

export async function isProcess(pid, identity, sistema) {
  return Boolean(identity) && await processIdentity(pid, sistema) === identity;
}

// A identidade do líder impede sinalizar um pid reciclado depois de reinício/reboot.
// Quando o líder já foi colhido, um pgid ainda existente conserva seu número no kernel.
// Sem a identidade do líder ou de um membro já observado, não se sinaliza um pgid solto.
// Identidade de outra geração (outro boot) nunca vale.
export async function signalGroup(state, signal, sistema) {
  if (!Number.isInteger(state.pgid) || state.pgid <= 0 || !state.identidade_filho) return false;
  const processos = processosDe(sistema);
  if (!processos) return false;
  const current = await processos.identidade(state.pid);
  if (current && current !== state.identidade_filho) return false;
  const geracao = await processos.geracao();
  if (typeof geracao !== "string" || !state.identidade_filho.startsWith(geracao + ":")) return false;
  if (!current) {
    // Sem o líder, somente um membro cuja identidade já foi observada prova que
    // este ainda é o grupo original. Um pgid solto pode ter sido reutilizado.
    let known = false;
    for (const member of state.membros ?? []) {
      if (await isProcess(member.pid, member.identidade, processos)) { known = true; break; }
    }
    if (!known) return false;
  }
  try { process.kill(-state.pgid, signal); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

export async function groupMembers(pgid, sistema) {
  const processos = processosDe(sistema);
  if (!processos) return [];
  return processos.membrosDoGrupo(pgid);
}

export function groupExists(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try { process.kill(-pgid, 0); return true; } catch { return false; }
}
