// executar_comando: o shell do sistema (no Linux, /bin/bash -lc) em um grupo de processos próprio, com tempo
// limite, captura limitada (início e fim) e lista de bloqueio contra acidentes.
// Os grupos ainda vivos são encerrados quando o agente sai (revogação, fim da
// sessão ou sinal); processos que saem do grupo com setsid não são alcançados.
import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { LIMITS } from "../../packages/protocol/files.mjs";
import { cdTargets, checkCommand } from "./command-guard.mjs";
import { prepararBashMac, orientarMac } from "./sistema/terminal-mac.mjs";
import { sistema } from "./sistema/index.mjs";

const KILL_GRACE_MS = 1500;
const DRAIN_MS = 300;
const PROBE_MS = 1000;
const PRUNE_MS = 30_000;

// Process groups started by executar_comando that may still have members alive.
const groups = new Set();
let hooked = false;

function signalGroups(signal) {
  for (const pgid of groups) {
    try {
      process.kill(-pgid, signal);
    } catch {
      groups.delete(pgid);
    }
  }
}

// Forget groups with no process left, so a recycled id is never signalled.
function pruneGroups() {
  for (const pgid of groups) {
    try {
      process.kill(-pgid, 0);
    } catch {
      groups.delete(pgid);
    }
  }
}

function hookExit() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => signalGroups("SIGKILL"));
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    const onSignal = () => {
      signalGroups("SIGTERM");
      // Alone, keep the default behaviour: stop the groups for good and terminate.
      if (process.listenerCount(name) === 1) {
        signalGroups("SIGKILL");
        process.removeListener(name, onSignal);
        process.kill(process.pid, name);
      }
    };
    process.on(name, onSignal);
  }
  setInterval(pruneGroups, PRUNE_MS).unref();
}

// Whether each folder reached by cd exists (bounded, so a stuck network mount cannot hang the check).
async function probeFolders(paths) {
  const known = new Map();
  await Promise.all(
    paths.slice(0, 16).map(async (path) => {
      let timer;
      const found = await Promise.race([
        stat(path).then((info) => info.isDirectory(), () => false),
        new Promise((resolve) => (timer = setTimeout(resolve, PROBE_MS, undefined))),
      ]);
      clearTimeout(timer);
      known.set(path, found);
    }),
  );
  return (path) => known.get(path);
}

function blockedMessage(motivo, camada) {
  if (camada.nome === "windows") return "Comando bloqueado pela lista de proteção do TCF Raio (" + motivo + "). A lista é uma proteção contra acidentes, não é um isolamento. Use o PowerShell numa pasta específica; para administração, peça ao titular para executar o comando no próprio computador.";
  const advice = /protegido/.test(motivo)
    ? "A pasta de estado e o programa do TCF Raio não são lidos nem alterados pelas ferramentas; o titular pode fazer isso no próprio computador."
    : /^(rm|find|chmod|chown|chgrp)\b/.test(motivo)
      ? "Para esvaziar ou apagar uma pasta específica, use o caminho completo dela (ex.: rm -rf ~/projeto/build ou cd ~/projeto/build && rm -rf *)."
      : "Peça ao titular para executar esse comando no próprio computador.";
  return (
    "Comando bloqueado pela lista de proteção do TCF Raio (" + motivo + "). " +
    "A lista é uma proteção contra acidentes, não é um isolamento. " + advice
  );
}

function boundaryStart(buf) {
  let i = 0;
  while (i < buf.length && i < 3 && (buf[i] & 0xc0) === 0x80) i++;
  return buf.subarray(i);
}
function boundaryEnd(buf) {
  let i = buf.length - 1,
    continuation = 0;
  while (i >= 0 && continuation < 3 && (buf[i] & 0xc0) === 0x80) {
    i--;
    continuation++;
  }
  if (i < 0) return buf;
  const lead = buf[i];
  const width = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return buf.length - i >= width ? buf : buf.subarray(0, i);
}

/** Keeps the first and last bytes of a stream without holding the whole output. */
export function collector(limit) {
  const headMax = Math.floor(limit / 2),
    tailMax = limit - headMax;
  const head = [];
  let headLength = 0,
    tail = Buffer.alloc(0),
    total = 0;
  return {
    push(chunk) {
      total += chunk.length;
      if (headLength < headMax) {
        const take = chunk.subarray(0, headMax - headLength);
        head.push(take);
        headLength += take.length;
        chunk = chunk.subarray(take.length);
      }
      if (chunk.length) {
        tail = tail.length ? Buffer.concat([tail, chunk]) : Buffer.from(chunk);
        if (tail.length > tailMax) tail = tail.subarray(tail.length - tailMax);
      }
    },
    result(size = limit) {
      const first = Buffer.concat(head);
      if (total <= size) {
        const whole = Buffer.concat([first, tail]);
        return { text: whole.toString("utf8"), truncated: false, total };
      }
      const half = Math.floor(size / 2);
      const start = boundaryEnd(first.subarray(0, half));
      const end = boundaryStart(tail.subarray(Math.max(0, tail.length - (size - half))));
      return {
        text:
          start.toString("utf8") +
          "\n[… " + (total - start.length - end.length) + " bytes omitidos …]\n" +
          end.toString("utf8"),
        truncated: true,
        total,
      };
    },
  };
}

export class CommandError extends Error {}
class Blocked extends Error {}

export async function runCommand({
  comando,
  cwd,
  home,
  statePath,
  env = process.env,
  seconds = LIMITS.commandDefaultS,
  protectedPaths = [],
  readablePaths = [],
  // Called right before the shell starts; throwing here means nothing runs.
  gate,
  // Processos longos reaproveitam toda a preparação e a guarda; só o lançamento muda.
  launch,
  // The operating system layer and the spawn used (tests inject them to see what really runs).
  sistema: camada = sistema,
  spawnImpl = spawn,
  execFileImpl = execFile,
  signal,
}) {
  const windows = camada.nome === "windows";
  const cancellation = windows ? signal : undefined;
  const preparationStarted = Date.now();
  const deadline = preparationStarted + seconds * 1000;
  const paths = windows ? new Set([home, cwd, ...protectedPaths, ...readablePaths].filter(Boolean).map(p => path.win32.resolve(p))) : null;
  const canonical = windows ? new Map() : null;
  const guard = { home, cwd, env, protectedPaths, readablePaths,
    ...(windows ? { caminhosEncontrados: paths, caminhosCanonicos: canonical } : {}) };
  const deny = motivo => {
    const error = new Blocked(blockedMessage(motivo, camada));
    error.blocked = true;
    throw error;
  };
  // Esperas Windows anteriores ao spawn também obedecem ao prazo e à revogação.
  const prepare = operation => !windows ? operation() : new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => { clearTimeout(timer); cancellation?.removeEventListener("abort", abort); };
    const abort = () => { cleanup(); reject(cancellation.reason); };
    if (cancellation?.aborted) { abort(); return; }
    timer = setTimeout(() => {
      cleanup();
      reject(Object.assign(new CommandError("Tempo limite durante a preparação; nenhum comando iniciou."), { tempo_esgotado: true }));
    }, Math.max(1, deadline - Date.now()));
    cancellation?.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(operation).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
  const isDirectory = windows ? undefined : await probeFolders(cdTargets(comando, guard));
  // A camada Windows nunca usa a guarda bash se a sua peça estiver ausente.
  if (windows && typeof camada.checkCommand !== "function")
    throw new CommandError("A guarda de comandos do Windows está indisponível; nenhum comando foi iniciado.");
  const inspect = () => {
    const blocked = (camada.checkCommand || checkCommand)(comando, { ...guard, isDirectory });
    if (blocked) deny(blocked.motivo);
  };
  let prepared, abandoned = false;
  try {
    inspect();
    if (windows) {
      if (typeof camada.canonico !== "function") throw new CommandError("A resolução de caminhos Windows está indisponível; nenhum comando iniciou.");
      // Uma junção usada em cd muda também a base dos relativos seguintes. Repetir até
      // estabilizar; limites impedem que uma consulta enorme prenda o fechamento.
      for (let pass = 0; ; pass++) {
        const pending = [...paths].filter(p => !canonical.has(p.toLowerCase()));
        if (!pending.length) break;
        if (pass >= 6 || paths.size > 128) deny("caminhos demais ou resolução de junções instável");
        await prepare(() => Promise.all(pending.map(async literal => {
          const real = await camada.canonico(literal);
          if (typeof real !== "string" || real.startsWith("\0")) deny("não foi possível conferir o destino real do caminho Windows");
          canonical.set(literal.toLowerCase(), real);
        })));
        inspect();
      }
    }
    if (!windows && !launch) { hookExit(); pruneGroups(); }
    await prepare(() => gate?.());
    if (!launch && camada.prepararShell) {
      await prepare(async () => {
        const temporary = await camada.prepararShell(comando, env, { statePath, signal: cancellation });
        if (abandoned) await temporary.limpar?.();
        else prepared = temporary;
      });
      // A criação do arquivo esperou I/O; confere de novo antes de executar.
      await prepare(() => gate?.());
    }
    cancellation?.throwIfAborted();
  } catch (error) {
    abandoned = true;
    await prepared?.limpar?.();
    if (!windows || !error.tempo_esgotado) throw error;
    return { comando, pasta: cwd, sistema: camada.nome, codigo_saida: null, sinal: null, cancelado: false, tempo_esgotado: true,
      encerramento_falhou: false, duracao_ms: Date.now() - preparationStarted, stdout: "", stderr: "", aviso: error.message };
  }
  if (launch) return launch();
  if (windows) seconds = Math.max(0.001, (deadline - Date.now()) / 1000);
  const started = Date.now();
  const out = collector(LIMITS.stdoutBytes),
    err = collector(LIMITS.stderrBytes);
  prepared ??= camada.shell(camada.nome === "mac" ? prepararBashMac(comando) : comando, env);
  try {
    if (cancellation?.aborted) throw new CommandError("Comando cancelado antes de iniciar.");
    if (windows && Date.now() >= deadline) throw new CommandError("Tempo limite ao preparar o comando.");
    if (windows) seconds = Math.max(0.001, (deadline - Date.now()) / 1000);
    const { programa, argumentos } = prepared;
    const child = spawnImpl(programa, argumentos, {
      cwd,
      env: { ...env, HOME: home, PAGER: "cat", GIT_PAGER: "cat", SYSTEMD_PAGER: "" },
      stdio: ["ignore", "pipe", "pipe"],
      ...(windows ? { windowsHide: true } : { detached: true }),
    });
    if (!windows && child.pid) groups.add(child.pid);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    const ended = (stream) =>
      new Promise((resolve) => {
        if (stream.readableEnded || stream.destroyed) return resolve();
        stream.once("close", resolve);
        stream.once("end", resolve);
      });
    let timedOut = false,
      cancelled = false,
      killTimer;
    let killing, stopError;
    let failStop, observedExit;
    // Uma falha de encerramento ainda devolve os bytes recebidos. Também libera a
    // espera se o PowerShell não sair; a incerteza é explícita no resultado.
    const stopFailure = windows ? new Promise(resolve => { failStop = resolve; }) : null;
    const group = (signal) => {
      if (windows) {
        const failedStop = () => {
          stopError ||= new CommandError("O taskkill falhou; não foi possível encerrar a árvore do PowerShell. O comando pode continuar rodando; confira no Gerenciador de Tarefas.");
          failStop({ code: null, signal: null });
        };
        killing ||= Promise.resolve().then(() => camada.encerrarArvore(child.pid, { execFileImpl, env })).then(ok => {
          if (!ok) failedStop();
        }, failedStop);
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    const cancel = () => { cancelled = true; group("SIGKILL"); };
    cancellation?.addEventListener("abort", cancel, { once: true });
    if (cancellation?.aborted) cancel();
    const timer = setTimeout(() => {
      timedOut = true;
      group("SIGTERM");
      if (!windows) killTimer = setTimeout(() => group("SIGKILL"), KILL_GRACE_MS);
    }, seconds * 1000);
    let exit;
    try {
      const exited = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(observedExit = { code, signal }));
      });
      exit = windows ? await Promise.race([exited, stopFailure]) : await exited;
    } catch (error) {
      clearTimeout(timer);
      cancellation?.removeEventListener("abort", cancel);
      if (windows) { child.stdout.destroy(); child.stderr.destroy(); }
      throw error;
    }
    clearTimeout(timer);
    cancellation?.removeEventListener("abort", cancel);
    if (killing) await killing;
    // Background processes may keep the pipes open: wait briefly, then stop reading.
    const drained = Promise.all([ended(child.stdout), ended(child.stderr)]);
    await Promise.race([drained, new Promise((r) => setTimeout(r, timedOut && !stopError ? KILL_GRACE_MS : DRAIN_MS))]);
    // O exit pode chegar após a resposta do taskkill, enquanto drenamos a saída.
    if (observedExit) exit = observedExit;
    clearTimeout(killTimer);
    if (timedOut) group("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
    if (!windows) pruneGroups();
    const build = (scale) => {
      const o = out.result(Math.max(256, Math.floor(LIMITS.stdoutBytes * scale)));
      const e = err.result(Math.max(256, Math.floor(LIMITS.stderrBytes * scale)));
      const orientacao = camada.nome === "mac" && exit.code !== 0 ? orientarMac(e.text) : "";
      return {
        comando: comando.length > 500 ? comando.slice(0, 499) + "…" : comando,
        pasta: cwd,
        sistema: camada.nome,
        codigo_saida: stopError ? exit.code : timedOut || cancelled ? null : exit.code,
        ...(windows ? { cancelado: cancelled, encerramento_falhou: Boolean(stopError) } : {}),
        sinal: exit.signal ?? null,
        tempo_esgotado: timedOut,
        duracao_ms: Date.now() - started,
        stdout: o.text,
        stderr: e.text,
        stdout_truncado: o.truncated,
        stderr_truncado: e.truncated,
        bytes_stdout: o.total,
        bytes_stderr: e.total,
        ...(stopError
          ? { aviso: stopError.message }
          : cancelled
            ? { aviso: "Comando cancelado: PowerShell e sua árvore receberam taskkill /T /F. Serviços ou processos independentes podem continuar rodando; confira no Gerenciador de Tarefas." }
            : timedOut
          ? {
              aviso: windows
                ? "Tempo limite de " + seconds + " s atingido: PowerShell e sua árvore receberam taskkill /T /F. Serviços ou processos independentes podem continuar rodando; confira no Gerenciador de Tarefas."
                : "Tempo limite de " + seconds + " s atingido: o comando e os subprocessos do mesmo grupo foram encerrados. " +
                "Processos que se separaram do grupo (setsid, daemons, serviços iniciados pelo systemd) podem continuar rodando; confira com ps.",
            }
          : orientacao ? { aviso: orientacao }
          : o.truncated || e.truncated
            ? { aviso: "Saída grande: foram mantidos o começo e o fim." }
            : {}),
      };
    };
    for (const scale of [1, 0.75, 0.5, 0.3, 0.15, 0.05, 0]) {
      const result = build(scale);
      if (Buffer.byteLength(JSON.stringify(result)) <= LIMITS.resultBytes) return result;
    }
    return build(0);
  } finally { await prepared.limpar?.(); }
}
