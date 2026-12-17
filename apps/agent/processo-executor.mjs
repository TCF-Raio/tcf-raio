// Um supervisor por processo: não mantém descritores nem IPC ligados ao agente.
// FIFO carrega apenas mensagens em memória; confirmações duráveis nunca incluem texto.
import { execFileSync, spawn } from "node:child_process";
import { constants, closeSync, openSync, readSync, writeSync, fsyncSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicJson, groupExists, groupMembers, PROCESS_MAX_LOG, processIdentity, processUuid, readJson, signalGroup } from "./processo-store.mjs";
import { prepararBashMac } from "./sistema/terminal-mac.mjs";
import { processosDoSistema } from "./sistema/processos-posix.mjs";

export async function executeProcess(dir, processos = processosDoSistema()) {
  const pedido = await readJson(join(dir, "pedido.json"));
  const processo_id = basename(dir);
  if (!processUuid.test(processo_id)) throw new Error("Identificador de processo inválido");
  let state = await readJson(join(dir, "estado.json"));
  // Mesmo uma execução manual duplicada não repete um pedido confirmado.
  if (state.pid || state.estado !== "rodando") return;
  // O filho resolve o sistema aqui. O pai tem de usar o mesmo algoritmo: a identidade
  // gravada neste processo é a que o agente confere depois de reiniciar.
  if (!processos) throw new Error("Processos duráveis indisponíveis neste sistema");
  const identidadeDe = (pid) => processIdentity(pid, processos);
  const membrosDe = (pgid) => groupMembers(pgid, processos);
  const sinalizar = (sinal) => signalGroup(state, sinal, processos);
  state = { ...state, pid_executor: process.pid, identidade_executor: await identidadeDe(process.pid), entrada_fechada: false };
  await atomicJson(join(dir, "estado.json"), state);
  await mkdir(join(dir, "confirmacoes"), { mode: 0o700 });
  execFileSync(processos.mkfifo, ["-m", "600", join(dir, "entrada.fifo")], { stdio: "ignore" });
  // O_RDWR|O_NONBLOCK no Linux faz o mesmo descritor contar como leitor e escritor:
  // read devolve EAGAIN, não EOF, enquanto ninguém manda frame. No Darwin esse efeito
  // não está provado neste Linux (confirmar no runner macOS). Se O_RDWR não segurar o
  // lado escritor, a alternativa é abrir O_RDONLY|O_NONBLOCK e manter um O_WRONLY
  // guardado no mesmo processo, para o read não ver EOF.
  const fifo = openSync(join(dir, "entrada.fifo"), constants.O_RDWR | constants.O_NONBLOCK);
  const log = openSync(join(dir, "saida.log"), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  let savedBytes = 0;
  let stateWrites = Promise.resolve();
  const save = () => {
    const snapshot = { ...state };
    stateWrites = stateWrites.then(() => atomicJson(join(dir, "estado.json"), snapshot));
    return stateWrites;
  };
  // O launcher só executa o comando depois de duas confirmações em fd3. Entre
  // elas nasce uma sentinela no mesmo grupo, ignorando TERM. Ela conserva o pgid
  // original até o KILL final, mesmo se bash sair antes da primeira varredura.
  // Assim nenhuma recuperação precisa adivinhar a identidade de um pgid solto.
  // bash 3.2 (o /bin/bash do macOS) já tem read -t com prazo inteiro, $!, exec,
  // trap '' e o grupo { }. Não usar [[, arrays, ${var,,}, read -d, mapfile nem |&.
  // No bash 3.2 o read -t estourado devolve status 1; no bash 4+ devolve >128.
  // O `||` cobre os dois, então o script não depende da versão.
  const launcher = `
IFS= read -r -t 10 _ <&3 || exit 125
(trap '' TERM; exec ${processos.sleep} 172800) </dev/null >/dev/null 2>&1 3<&- 4>&- &
sentinela=$!
printf '%s\\n' "$sentinela" >&4
IFS= read -r -t 10 _ <&3 || { kill -KILL "$sentinela" 2>/dev/null; exit 125; }
exec 3<&- 4>&-
exec ${processos.bash} -lc "$1"
`;
  const child = spawn(processos.bash, ["-c", launcher, "tcf-processo", process.platform === "darwin" ? prepararBashMac(pedido.comando) : pedido.comando], {
    detached: true, cwd: pedido.pasta,
    env: { ...process.env, PAGER: "cat", GIT_PAGER: "cat", SYSTEMD_PAGER: "" },
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  // Rejeições de stdin (o programa pode fechar a entrada) são confirmadas como erro.
  child.stdin.on("error", () => {});
  let childResult = null, reason = null, grace = null, finished = false, dirty = false;
  let interval, duration;
  let inputQueue = Promise.resolve(), fifoBuffer = Buffer.alloc(0), partialInput = null;
  const rememberMembers = async () => {
    const sentinel = state.membros?.find(member => member.pid === state.sentinela_pid);
    const observed = await membrosDe(state.pgid);
    // Uma leitura transitória de /proc não apaga a identidade durável da
    // sentinela; sinalizar depois ainda reconfirma essa identidade no kernel.
    state.membros = sentinel
      ? [sentinel, ...observed.filter(member => member.pid !== sentinel.pid)]
      : observed;
  };
  let complete;
  const completion = new Promise(resolve => { complete = resolve; });
  const collect = chunk => {
    state.bytes_saida += chunk.length;
    const remaining = PROCESS_MAX_LOG - savedBytes;
    if (remaining > 0) {
      const part = chunk.subarray(0, remaining);
      // Chamadas síncronas pequenas preservam a ordem dos eventos stdout/stderr.
      let offset = 0;
      while (offset < part.length) offset += writeSync(log, part, offset, part.length - offset);
      savedBytes += part.length;
    }
    if (chunk.length > remaining) state.truncado_no_disco = true;
    dirty = true;
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  async function finish() {
    if (finished || !childResult) return;
    finished = true;
    clearInterval(interval); clearTimeout(duration); clearTimeout(grace);
    // Filhos ainda no grupo não ficam sem supervisor depois que o shell termina.
    await sinalizar("SIGKILL");
    state = { ...state, estado: reason ?? "terminou", fim: new Date().toISOString(), codigo_saida: childResult.code, sinal: childResult.signal };
    await inputQueue;
    fsyncSync(log);
    await save();
    closeSync(fifo); closeSync(log);
    child.stdin.destroy();
    child.stdio[3].destroy(); child.stdio[4].destroy();
    complete();
  }
  async function stop(why, force) {
    if (finished) return;
    const firstStop = reason === null;
    reason ??= why;
    if (firstStop && await identidadeDe(state.pid) === state.identidade_filho)
      await rememberMembers();
    await sinalizar(force ? "SIGKILL" : "SIGTERM");
    if (force) {
      clearTimeout(grace); grace = null;
      if (childResult) await finish();
    } else if (!grace) {
      grace = setTimeout(async () => {
        grace = null;
        await sinalizar("SIGKILL");
        if (childResult) await finish();
      }, 5000);
      // Se o grupo inteiro já saiu, não precisa gastar os cinco segundos.
      if (childResult && !groupExists(state.pgid)) await finish();
    }
  }
  child.once("error", async error => {
    childResult = { code: null, signal: null };
    reason = "interrompido";
    state.erro = "Não foi possível iniciar o shell: " + error.code;
    await finish();
  });
  child.once("close", async (code, signal) => {
    childResult = { code, signal };
    if (!reason || !grace || !groupExists(state.pgid)) await finish();
    else if (state.sentinela_pid) {
      const remaining = await membrosDe(state.pgid);
      if (remaining.every(member => member.pid === state.sentinela_pid)) await finish();
    }
  });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  state.pid = child.pid; state.pgid = child.pid;
  state.identidade_filho = await identidadeDe(child.pid);
  if (!state.identidade_filho) throw new Error("O launcher saiu antes da confirmação de nascimento");
  await save();
  const sentinelPid = new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(new Error("Sentinela não confirmou nascimento")), 8000);
    child.stdio[4].on("data", chunk => {
      text += chunk.toString("utf8");
      if (text.includes("\n")) { clearTimeout(timer); resolve(Number(text.trim())); }
    });
    child.stdio[4].once("error", error => { clearTimeout(timer); reject(error); });
  });
  child.stdio[3].write("iniciar-sentinela\n");
  const sentinel = await sentinelPid;
  const sentinelIdentity = await identidadeDe(sentinel);
  if (!sentinelIdentity) throw new Error("Sentinela saiu antes da confirmação durável");
  state.membros = [{ pid: sentinel, identidade: sentinelIdentity }];
  state.sentinela_pid = sentinel;
  await save();
  child.stdio[3].end("iniciar-comando\n");

  async function applyInput(message) {
    if (!processUuid.test(message.id)) return;
    const file = join(dir, "confirmacoes", message.id + ".json");
    if (await readFile(file).then(() => true, () => false)) return;
    let result;
    if (finished || state.entrada_fechada || child.stdin.destroyed || child.stdin.writableEnded) {
      result = { erro: "O processo não está rodando ou sua entrada já foi fechada." };
    } else {
      const text = typeof message.texto === "string" ? message.texto : "";
      try {
        if (text.length) await new Promise((resolve, reject) => child.stdin.write(text, error => error ? reject(error) : resolve()));
        if (message.eof) { child.stdin.end(); state.entrada_fechada = true; }
        result = { processo_id, bytes_enviados: Buffer.byteLength(text), eof: Boolean(message.eof), estado: "rodando" };
      } catch { result = { erro: "O programa fechou a entrada antes de confirmar o texto.", uncertain: text.length > 0 }; }
    }
    await atomicJson(file, result);
    dirty = true;
  }
  function receiveFrame(frame) {
    if (!processUuid.test(frame.id) || !Number.isSafeInteger(frame.seq) || frame.seq < 0 ||
        typeof frame.ultimo !== "boolean" || typeof frame.eof !== "boolean" ||
        typeof frame.dados !== "string" || frame.dados.length > 2048 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.dados))
      throw new Error("Frame de entrada inválido");
    // Há um escritor lógico por processo. seq0 de outro id é a próxima ação
    // após reinício: o fragmento abandonado nunca foi entregue ao programa.
    if (frame.seq === 0) partialInput = { id: frame.id, next: 0, bytes: 0, chunks: [] };
    if (!partialInput || partialInput.id !== frame.id || partialInput.next !== frame.seq)
      throw new Error("Sequência de entrada inválida");
    const chunk = Buffer.from(frame.dados, "base64");
    partialInput.bytes += chunk.length;
    if (partialInput.bytes > 16384) throw new Error("Entrada excede 16 KiB");
    partialInput.chunks.push(chunk); partialInput.next++;
    if (frame.ultimo) {
      const message = { id: partialInput.id, texto: Buffer.concat(partialInput.chunks).toString("utf8"), eof: frame.eof };
      partialInput = null;
      inputQueue = inputQueue.then(() => applyInput(message));
    }
  }
  let ticking = false;
  interval = setInterval(async () => {
    if (ticking || finished) return;
    ticking = true;
    try {
      const buffer = Buffer.alloc(65536);
      for (let i = 0; i < 16; i++) {
        let count;
        try { count = readSync(fifo, buffer, 0, buffer.length, null); }
        catch (error) { if (error.code === "EAGAIN") break; throw error; }
        if (!count) break;
        fifoBuffer = Buffer.concat([fifoBuffer, buffer.subarray(0, count)]);
        for (let line; (line = fifoBuffer.indexOf(10)) !== -1;) {
          const raw = fifoBuffer.subarray(0, line).toString("utf8");
          fifoBuffer = fifoBuffer.subarray(line + 1);
          receiveFrame(JSON.parse(raw));
        }
        if (fifoBuffer.length > processos.PIPE_BUF) throw new Error("Frame de entrada incompleto excede PIPE_BUF");
      }
      const control = await readJson(join(dir, "controle.json")).catch(() => null);
      if (control?.encerrar) await stop("encerrado", control.forcado);
      if (dirty && !finished) { dirty = false; await save(); }
    } catch {
      // Falha de disco não pode deixar o shell sem supervisão.
      await stop("interrompido", true);
    } finally { ticking = false; }
  }, 200);
  duration = setTimeout(() => { stop("tempo_esgotado", false).catch(() => {}); }, pedido.duracao_max_s * 1000);
  if (finished) { clearInterval(interval); clearTimeout(duration); }
  // Se o programa já saiu enquanto registrávamos a identidade, conclui agora.
  if (childResult && !finished) await finish();
  await completion;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  executeProcess(process.argv[2]).then(() => process.exit(0), async () => {
    // Um supervisor que não conseguiu nascer deixa o pedido incerto, nunca repetível.
    try {
      const file = join(process.argv[2], "estado.json"), state = await readJson(file);
      await signalGroup(state, "SIGKILL");
      await atomicJson(file, { ...state, estado: "interrompido", fim: new Date().toISOString() });
    } catch {}
    process.exit(1);
  });
}
