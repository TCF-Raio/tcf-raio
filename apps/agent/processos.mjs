// Cliente do executor durável. Encerrar o agente não encerra estes processos;
// somente revogar o vínculo chama revoke(). A guarda de terminal fica em tools.mjs.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { redact, truncate } from "./history.mjs";
import { atomicJson, inputFrames, isProcess, pause, PROCESS_MAX_AGE, processIdentity, processUuid, readJson, signalGroup } from "./processo-store.mjs";
import { processosDoSistema } from "./sistema/processos-posix.mjs";

export class ProcessError extends Error {
  constructor(message, { uncertain = false } = {}) {
    super(message);
    this.uncertain = uncertain;
  }
}
const locks = new Map();
// Compartilhado entre handlers do mesmo agente: uma consulta não transforma a
// janela entre mkdir e a primeira gravação em um pedido interrompido.
const births = new Map();
async function locked(key, task) {
  const previous = locks.get(key) ?? Promise.resolve();
  const result = previous.catch(() => {}).then(task);
  locks.set(key, result);
  try { return await result; } finally { if (locks.get(key) === result) locks.delete(key); }
}

export async function createProcesses({ statePath, env = process.env, home, processos = processosDoSistema() } = {}) {
  if (!processos) throw new ProcessError("Processos duráveis indisponíveis neste sistema.");
  const identidadeDe = (pid) => processIdentity(pid, processos);
  const aindaEh = (pid, identidade) => isProcess(pid, identidade, processos);
  const sinalizar = (estado, sinal) => signalGroup(estado, sinal, processos);
  const root = join(statePath, "processos");
  await mkdir(root, { recursive: true, mode: 0o700 });
  let revoked = false;
  const directory = id => {
    if (!processUuid.test(id)) throw new ProcessError("Identificador de processo inválido.");
    return join(root, id.toLowerCase());
  };
  const supervisorAlive = async state =>
    await aindaEh(state.pid_executor, state.identidade_executor) ||
    (!state.pid_executor && !state.pid && await aindaEh(state.pid_nascimento, state.identidade_nascimento));
  async function stateOf(id) {
    const dir = directory(id);
    let state;
    try { state = await readJson(join(dir, "estado.json")); }
    catch (error) {
      if (error.code === "ENOENT") {
        const birth = births.get(dir);
        if (birth) { await birth; return stateOf(id); }
        const folder = await stat(dir).catch(() => null);
        if (!folder?.isDirectory()) throw new ProcessError("Processo não encontrado: " + id);
        // mkdir/pedido/estado são passos separados. Um crash entre eles deixa
        // um tombstone, nunca autorização para repetir o comando daquele id.
        state = { estado: "interrompido", pid_executor: null, pid: null, pgid: null,
          inicio: folder.mtime.toISOString(), fim: new Date().toISOString(),
          codigo_saida: null, sinal: null, bytes_saida: 0, cursor_mais_antigo: 0,
          truncado_no_disco: false };
        await atomicJson(join(dir, "estado.json"), state);
        return state;
      }
      throw new ProcessError("Não foi possível ler o estado do processo: " + id);
    }
    if (state.estado === "rodando" && !await supervisorAlive(state)) {
      // O executor pode ter confirmado o fim entre a leitura acima e a consulta
      // ao /proc. Sua última gravação durável tem precedência sobre o snapshot.
      state = await readJson(join(dir, "estado.json"));
      if (state.estado !== "rodando" || await supervisorAlive(state)) return state;
      // Só o executor escreve enquanto está vivo. Nunca se inicia outro para um pedido antigo.
      await sinalizar(state, "SIGKILL");
      state = { ...state, estado: "interrompido", fim: new Date().toISOString(), codigo_saida: null, sinal: null };
      await atomicJson(join(dir, "estado.json"), state);
    }
    return state;
  }
  async function ids() {
    return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && processUuid.test(entry.name)).map(entry => entry.name);
  }
  async function request(id) {
    try { return await readJson(join(directory(id), "pedido.json")); }
    catch { throw new ProcessError("Pedido de processo não encontrado: " + id); }
  }
  function startResult(id, pedido, state, initial = false) {
    // O comando pode ter 16 KiB de caracteres de controle (6 bytes cada no JSON): a resposta
    // leva só o começo, mascarado, para caber nos 60 KiB.
    return { processo_id: id, pid: state.pid, estado: initial ? "rodando" : state.estado, cursor: 0, comando: truncate(redact(pedido.comando), 500), pasta: pedido.pasta };
  }
  async function start({ comando, pasta = home, duracao_max_s = 3600 }, { id, digest, gate } = {}) {
    return locked(root, async () => {
      if (revoked) throw new ProcessError("O aparelho foi revogado; nenhum processo foi iniciado.");
      const dir = directory(id);
      const existing = await request(id).catch(() => null);
      if (existing) {
        if (existing.digest !== digest) throw new ProcessError("Este operationId já foi usado para outro pedido.");
        return startResult(id, existing, await stateOf(id));
      }
      const states = await Promise.all((await ids()).map(stateOf));
      if (states.filter(state => state.estado === "rodando").length >= 8)
        throw new ProcessError("Limite de 8 processos rodando atingido. Encerre um processo antes de iniciar outro.");
      const pedido = { comando, pasta, duracao_max_s, digest };
      let endBirth;
      const birth = new Promise(resolve => { endBirth = resolve; });
      births.set(dir, birth);
      try {
        try { await mkdir(dir, { mode: 0o700 }); }
        catch (error) {
          if (error.code === "EEXIST") throw new ProcessError("Este operationId já tem um pedido incompleto; o processo não será repetido.");
          throw error;
        }
        await atomicJson(join(dir, "pedido.json"), pedido);
        // Durante o breve nascimento, o agente responde pelo pedido. Se morrer antes
        // do spawn, sua identidade morta torna o pedido interrompido e nunca repetido.
        await atomicJson(join(dir, "estado.json"), { estado: "rodando", pid_executor: null, pid_nascimento: process.pid, identidade_nascimento: await identidadeDe(process.pid), pid: null, pgid: null, inicio: new Date().toISOString(), fim: null, codigo_saida: null, sinal: null, bytes_saida: 0, cursor_mais_antigo: 0, truncado_no_disco: false });
      } finally {
        if (births.get(dir) === birth) births.delete(dir);
        endBirth();
      }
      let child, executorIdentity;
      try {
        await gate?.();
        if (revoked) throw new ProcessError("O aparelho foi revogado; nenhum processo foi iniciado.");
        child = spawn(process.execPath, [fileURLToPath(new URL("./processo-executor.mjs", import.meta.url)), dir], {
          detached: true, stdio: "ignore", env: { ...env, HOME: home ?? env.HOME },
        });
        await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
        child.unref();
        executorIdentity = await identidadeDe(child.pid);
      } catch (error) {
        const state = await readJson(join(dir, "estado.json"));
        await atomicJson(join(dir, "estado.json"), { ...state, estado: "interrompido", fim: new Date().toISOString() });
        throw error;
      }
      // Não chama stateOf durante o nascimento: o executor ainda está registrando sua identidade.
      while (true) {
        const state = await readJson(join(dir, "estado.json"));
        if (revoked) {
          await sinalizar(state, "SIGKILL");
          if (await aindaEh(child.pid, executorIdentity)) { try { process.kill(child.pid, "SIGKILL"); } catch {} }
          await atomicJson(join(dir, "estado.json"), { ...state, estado: "encerrado", fim: new Date().toISOString(), codigo_saida: null, sinal: "SIGKILL" });
          throw new ProcessError("O aparelho foi revogado durante o início do processo.");
        }
        if (state.pid) return startResult(id, pedido, state, true);
        if (state.estado !== "rodando") throw new ProcessError("O executor não conseguiu iniciar o comando.");
        if (!await aindaEh(child.pid, executorIdentity)) {
          const latest = await stateOf(id);
          if (latest.pid) return startResult(id, pedido, latest, true);
          await atomicJson(join(dir, "estado.json"), { ...latest, estado: "interrompido", fim: new Date().toISOString() });
          throw new ProcessError("O executor terminou antes de confirmar o início do comando.");
        }
        await pause(100);
      }
    });
  }
  async function read({ processo_id: id, cursor = 0, limite_bytes = 16384, espera_ms = 0 }) {
    const dir = directory(id);
    const deadline = Date.now() + espera_ms;
    let state, size;
    do {
      state = await stateOf(id);
      size = await stat(join(dir, "saida.log")).then(info => info.size, () => 0);
      if (size > cursor || state.estado !== "rodando" || Date.now() >= deadline) break;
      await pause(Math.min(200, Math.max(1, deadline - Date.now())));
    } while (true);
    const start = Math.max(cursor, state.cursor_mais_antigo ?? 0);
    // Lê até 3 bytes a mais para nunca cortar um caractere UTF-8 no meio: a fatia termina
    // numa fronteira de caractere, e um caractere maior que o limite pedido vem inteiro.
    let buffer = Buffer.alloc(Math.min(limite_bytes + 3, Math.max(0, size - start)));
    if (buffer.length) {
      const handle = await open(join(dir, "saida.log"), "r");
      try { const result = await handle.read(buffer, 0, buffer.length, start); buffer = buffer.subarray(0, result.bytesRead); }
      finally { await handle.close(); }
    }
    const boundary = (want) => {
      let end = Math.min(want, buffer.length);
      while (end > 0 && end < buffer.length && (buffer[end] & 0xc0) === 0x80) end--;
      if (end === 0 && buffer.length) {
        // Um único caractere maior que o limite: entrega ele inteiro (até 4 bytes).
        end = 1;
        while (end < buffer.length && end < 4 && (buffer[end] & 0xc0) === 0x80) end++;
      }
      return end;
    };
    // Sem o fim do caractere no arquivo ainda (processo escrevendo), espera a próxima leitura.
    const incompleteTail = (end) => {
      let i = end - 1, back = 0;
      while (i >= 0 && back < 3 && (buffer[i] & 0xc0) === 0x80) { i--; back++; }
      if (i < 0) return false;
      const lead = buffer[i], need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
      return end - i < need && end === buffer.length && start + end === size && state.estado === "rodando" ? i : false;
    };
    let end = boundary(limite_bytes);
    const cut = incompleteTail(end);
    if (cut !== false) end = cut;
    buffer = buffer.subarray(0, end);
    // JSON pode expandir bytes inválidos ou controles. Encurtar a fatia preserva o cursor em bytes.
    while (buffer.length && Buffer.byteLength(JSON.stringify(buffer.toString("utf8"))) > 56 * 1024)
      buffer = buffer.subarray(0, boundary(Math.floor(buffer.length * 0.8)));
    const next = start + buffer.length;
    return { processo_id: id, estado: state.estado, codigo_saida: state.codigo_saida, sinal: state.sinal, texto: buffer.toString("utf8"), cursor_inicio: start, proximo_cursor: next, ha_mais: next < size, cursor_mais_antigo: state.cursor_mais_antigo ?? 0, truncado_no_disco: state.truncado_no_disco };
  }
  async function input({ processo_id: id, texto = "", eof = false }, { id: operationId = randomUUID(), gate } = {}) {
    return locked(directory(id), async () => {
      if (revoked) throw new ProcessError("O aparelho foi revogado.");
      if (!processUuid.test(operationId)) throw new ProcessError("Identificador de entrada inválido.");
      const dir = directory(id), ackFile = join(dir, "confirmacoes", operationId + ".json");
      const previous = await readJson(ackFile).catch(() => null);
      if (previous) { if (previous.erro) throw new ProcessError(previous.erro, previous); return previous; }
      let state = await stateOf(id);
      if (state.estado !== "rodando" || state.entrada_fechada) throw new ProcessError("O processo não está rodando ou sua entrada já foi fechada.");
      const frames = inputFrames({ id: operationId, texto, eof, limite: processos.PIPE_BUF });
      const handle = await open(join(dir, "entrada.fifo"), constants.O_WRONLY | constants.O_NONBLOCK);
      let sent = 0;
      try {
        // A fila pode ter aguardado outra entrada enquanto o dono desligava o
        // Terminal. A última conferência antecede o primeiro byte no FIFO.
        await gate?.();
        if (revoked) throw new ProcessError("O aparelho foi revogado.");
        for (const frame of frames) {
          while (true) {
            try {
              const { bytesWritten } = await handle.write(frame, 0, frame.length);
              sent += bytesWritten;
              if (bytesWritten !== frame.length) throw new ProcessError("O FIFO não preservou a atomicidade do frame de entrada.");
              break;
            } catch (error) {
              if (error.code !== "EAGAIN") throw error;
              state = await stateOf(id);
              if (state.estado !== "rodando") throw new ProcessError("O processo terminou antes de receber a entrada.");
              await pause(200);
            }
          }
        }
      } catch (error) {
        if (sent > 0) throw new ProcessError("Não foi possível confirmar toda a entrada; ela não será repetida.", { uncertain: true });
        throw error;
      } finally { await handle.close(); }
      while (true) {
        const result = await readJson(ackFile).catch(() => null);
        if (result) { if (result.erro) throw new ProcessError(result.erro, result); return result; }
        state = await stateOf(id);
        if (state.estado !== "rodando") {
          const last = await readJson(ackFile).catch(() => null);
          if (last) { if (last.erro) throw new ProcessError(last.erro, last); return last; }
          throw new ProcessError("O processo terminou sem confirmar a entrada; ela não será repetida.", { uncertain: true });
        }
        await pause(200);
      }
    });
  }
  async function stop({ processo_id: id, forcado = false }) {
    const dir = directory(id);
    let state = await stateOf(id);
    if (state.estado === "rodando") {
      await atomicJson(join(dir, "controle.json"), { encerrar: true, forcado });
      const deadline = Date.now() + 7500;
      do { await pause(200); state = await stateOf(id); }
      while (state.estado === "rodando" && Date.now() < deadline);
    }
    return { processo_id: id, estado: state.estado, codigo_saida: state.codigo_saida, sinal: state.sinal };
  }
  async function list() {
    const processos = [];
    for (const id of await ids()) {
      const state = await stateOf(id), pedido = await request(id).catch(() => ({ comando: "", pasta: "" }));
      processos.push({ processo_id: id, comando: truncate(redact(pedido.comando.replace(/\s+/g, " ")), 200), pasta: pedido.pasta, estado: state.estado, pid: state.pid, inicio: state.inicio, fim: state.fim, codigo_saida: state.codigo_saida, bytes_saida: state.bytes_saida });
    }
    processos.sort((a, b) => b.inicio.localeCompare(a.inicio));
    const recent = processos.slice(0, 50);
    while (Buffer.byteLength(JSON.stringify({ processos: recent })) > 60 * 1024) recent.pop();
    return { processos: recent };
  }
  async function snapshot(id) {
    const state = await stateOf(id);
    const pedido = await request(id).catch(() => ({ comando: "", pasta: "" }));
    return startResult(id, pedido, state);
  }
  async function sweep() {
    for (const id of await ids()) {
      const state = await stateOf(id);
      if (state.estado !== "rodando" && Date.parse(state.fim) < Date.now() - PROCESS_MAX_AGE)
        await rm(directory(id), { recursive: true, force: true });
    }
  }
  async function revoke() {
    revoked = true;
    return locked(root, async () => {
      await Promise.all((await ids()).map(async id => {
        const state = await stateOf(id);
        if (state.estado !== "rodando") return;
        // KILL direto não depende do loop do executor (nem de disco funcionando).
        await sinalizar(state, "SIGKILL");
        if (state.pid_executor !== process.pid && await aindaEh(state.pid_executor, state.identidade_executor)) {
          try { process.kill(state.pid_executor, "SIGKILL"); } catch {}
        }
        await atomicJson(join(directory(id), "estado.json"), { ...state, estado: "encerrado", fim: new Date().toISOString(), codigo_saida: null, sinal: "SIGKILL" });
      }));
    });
  }
  await sweep();
  return { start, read, input, stop, list, sweep, revoke, request, snapshot };
}
