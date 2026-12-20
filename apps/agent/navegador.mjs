// Ponte do agente para o componente de navegador do TCF Raio (motor derivado do
// Browser MCP, Apache-2.0, em navegador/). O agente fala MCP por stdio com o processo
// do componente, que sobe um daemon local; o daemon conversa com a extensão TCF Raio
// no Chrome somente por 127.0.0.1. Nada do navegador (abas, cookies, páginas) sai do
// computador por este caminho: só o texto que cada comando imprime volta ao agente.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LIMITS } from "../../packages/protocol/files.mjs";
import { FULL, nothingReleased, refusal } from "./permissoes.mjs";
import { ToolError, describeError, fit } from "./tools.mjs";

const START_TIMEOUT_MS = 15_000;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
// The engine gives up a call by itself after 5 minutes; past this the answer is lost.
const HARD_CAP_MS = 6 * 60_000;
const KILL_AFTER_MS = 2000;
const RAN_META = "tcfraio/ran";
const NOT_INSTALLED =
  "O controle do navegador não está instalado neste computador. Atualize o TCF Raio para a versão com navegador e instale a extensão TCF Raio no Chrome.";
// Before the commands are sent nothing ran and repeating is safe; after, part may have run.
const STOPPED_BEFORE =
  "O componente de navegador foi encerrado antes de os comandos serem enviados. Nada rodou: repita, ele inicia de novo sozinho.";
const STOPPED =
  "O componente de navegador parou com os comandos já enviados, e parte deles pode ter rodado. Confira a página com snapshot antes de repetir.";
const OPEN_META = "tcfraio/open";

/** Where the component's entry lives: the package keeps it beside the agent bundle. */
export function defaultBrowserEntry(env = process.env) {
  if (env.TCF_NAVEGADOR_ENTRADA) return env.TCF_NAVEGADOR_ENTRADA;
  const self = fileURLToPath(import.meta.url);
  return basename(self) === "desktop.mjs"
    ? join(dirname(self), "navegador", "index.js")
    : join(dirname(self), "../../dist/navegador/servidor/index.js");
}

/**
 * «Nada liberado» for the component's file rules: an explicit field (never a path like "/",
 * which on Windows is only the current drive). `permitidos: []` and `somenteLeitura` keep an
 * older component, which does not know `tudoRecusado`, closed too.
 */
export const REFUSE_ALL = Object.freeze({ tudoRecusado: true, negados: Object.freeze([]), permitidos: Object.freeze([]), somenteLeitura: true });

/**
 * The text that goes in TCF_NAVEGADOR_REGRAS. The variable always goes, and anything that is
 * not a plain object of rules (no policy, undefined, null, a list) becomes «refuse all»: an
 * absent variable would release every file in the component.
 */
export function browserRulesText(value) {
  return JSON.stringify(validBrowserRules(value) ? value : REFUSE_ALL);
}

const RULE_KEYS = new Set(["tudoRecusado", "negados", "permitidos", "somenteLeitura", "semAutoexecucao", "casa"]);
const pathList = (list) => Array.isArray(list) && list.every((item) => typeof item === "string" && item.length > 0 && !item.includes("\0"));
/**
 * The whole object is checked: «refuse all» exactly as REFUSE_ALL says it, or rules that
 * always deny something (the agent's own folders) with every other field of the right kind.
 * `{}`, a list of the wrong kind or an unknown field never reaches the component: in it,
 * a missing or mistyped `permitidos` would mean «every folder».
 */
function validBrowserRules(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).some((key) => !RULE_KEYS.has(key))) return false;
  if (value.tudoRecusado !== undefined)
    return value.tudoRecusado === true && pathList(value.negados) && Array.isArray(value.permitidos) && value.permitidos.length === 0 && value.somenteLeitura === true;
  if (!pathList(value.negados) || value.negados.length === 0) return false;
  if (value.permitidos !== undefined && !pathList(value.permitidos)) return false;
  for (const key of ["somenteLeitura", "semAutoexecucao"]) if (value[key] !== undefined && typeof value[key] !== "boolean") return false;
  if (value.casa !== undefined && (typeof value.casa !== "string" || !value.casa)) return false;
  return true;
}

/**
 * Chave de continuidade do navegador para um computador vinculado: o mesmo serviço e o mesmo
 * aparelho (o id do aparelho nasce a cada vínculo e pertence a uma conta só). O daemon usa a chave
 * para a mensagem seguinte continuar na aba da anterior mesmo quando o componente reinicia entre
 * elas; outra chave (outro vínculo, outra conta) nunca herda a aba. Não é segredo: é só um rótulo.
 */
export function chaveDeContinuidade(origem, aparelho) {
  if (typeof origem !== "string" || !origem || typeof aparelho !== "string" || !aparelho) return undefined;
  return createHash("sha256").update("tcf-raio/navegador/continuidade\0" + origem + "\0" + aparelho).digest("base64url");
}

const CHAVE_VALIDA = /^[A-Za-z0-9_-]{16,128}$/;
const chaveValida = (valor) => (typeof valor === "string" && CHAVE_VALIDA.test(valor) ? valor : "");

/**
 * Keeps one component process and forwards `browser` calls to it. The process is started
 * on the first call and again after it exits. `policy` (pastas negadas/permitidas e
 * somente leitura) goes in the environment and is enforced inside the component for
 * `upload`, `screenshot --path`, `pdf` and `download`; a changed policy starts a new
 * process, and no call is sent to a process started with other rules.
 */
export function createBrowserBridge({
  entry = defaultBrowserEntry(),
  node = process.execPath,
  home,
  statePath,
  env = process.env,
  version = "0",
  // No policy given: the component refuses every file.
  policy = async () => REFUSE_ALL,
  // A chave de continuidade (chaveDeContinuidade) lida a cada partida, como as regras. Sem chave
  // (o robô de configuração, testes), nada continua entre processos do componente.
  continuidade = () => undefined,
  port,
  extensionIds = [],
  spawnImpl = spawn,
  startTimeoutMs = START_TIMEOUT_MS,
  hardCapMs = HARD_CAP_MS,
  killAfterMs = KILL_AFTER_MS,
}) {
  // One record per process: its rules, its pending requests and its own lifetime.
  let current = null;
  // Counts the calls to close(): a call that was still getting ready when the bridge was
  // closed is dropped instead of starting a new process behind the closer's back.
  let closes = 0;

  function launch(rules, chave) {
    // `sent`: the requests the component said it was about to pass on to the engine. Only
    // those may have run; for any other, the process ending means nothing happened.
    const run = { rules, chave, pending: new Map(), sent: new Set(), nextId: 1, dead: false, proc: null, exited: Promise.resolve() };
    const retire = () => {
      run.dead = true;
      for (const [id, { reject }] of run.pending) reject(new ToolError(run.sent.has(id) ? STOPPED : STOPPED_BEFORE));
      run.pending.clear();
      if (current === run) current = null;
    };
    run.send = (message) => {
      if (!run.dead) run.proc?.stdin.write(JSON.stringify(message) + "\n");
    };
    run.request = (method, params) => {
      const id = run.nextId++;
      // A process already retired never receives the message: fail now instead of waiting.
      if (run.dead) return { id, promise: Promise.reject(new ToolError(STOPPED_BEFORE)) };
      const promise = new Promise((resolve, reject) => run.pending.set(id, { resolve, reject }));
      run.send({ jsonrpc: "2.0", id, method, params });
      return { id, promise };
    };
    /** Ends the process: end of input, then SIGTERM, then SIGKILL. Resolves when it is gone. */
    run.end = () => {
      retire();
      const proc = run.proc;
      if (!proc) return Promise.resolve();
      const term = setTimeout(() => proc.kill("SIGTERM"), killAfterMs);
      const kill = setTimeout(() => proc.kill("SIGKILL"), killAfterMs * 2);
      term.unref();
      kill.unref();
      try {
        proc.stdin.end();
      } catch {}
      return run.exited.then(() => {
        clearTimeout(term);
        clearTimeout(kill);
      });
    };
    const receive = (message) => {
      if (!message || message.jsonrpc !== "2.0") return;
      if (message.method) {
        if (message.method === "notifications/tcfraio/enviado") return void run.sent.add(message.params?.requestId);
        if (message.id === undefined) return;
        // Requests from the component: where relative paths resolve, and pings.
        if (message.method === "roots/list")
          return run.send({
            jsonrpc: "2.0",
            id: message.id,
            result: { roots: [{ uri: pathToFileURL(home).href, name: "pasta pessoal" }] },
          });
        if (message.method === "ping") return run.send({ jsonrpc: "2.0", id: message.id, result: {} });
        return run.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
      }
      const waiting = run.pending.get(message.id);
      if (!waiting) return;
      run.pending.delete(message.id);
      if (message.error) waiting.reject(new ToolError("Falha do componente de navegador: " + String(message.error.message ?? "erro")));
      else waiting.resolve(message.result);
    };
    run.ready = (async () => {
      try {
        await access(entry);
      } catch {
        throw new ToolError(NOT_INSTALLED);
      }
      const stateDir = join(statePath, "navegador");
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      // Closed while getting ready: the process is never started.
      if (run.dead) throw new ToolError(STOPPED_BEFORE);
      const childEnv = {
        ...env,
        BROWSER_MCP_HOME: stateDir,
        ...(extensionIds.length ? { BROWSER_MCP_EXTENSION_IDS: extensionIds.join(",") } : {}),
        TCF_NAVEGADOR_REGRAS: rules,
      };
      // Só a chave desta ponte vale: uma herdada do ambiente nunca passa adiante, em nenhuma grafia
      // (no Windows o nome da variável não distingue maiúsculas de minúsculas).
      for (const nome of Object.keys(childEnv)) if (nome.toUpperCase() === "TCF_NAVEGADOR_CONTINUIDADE") delete childEnv[nome];
      if (chave) childEnv.TCF_NAVEGADOR_CONTINUIDADE = chave;
      const proc = spawnImpl(node, [entry, ...(port ? ["--port", String(port)] : [])], {
        cwd: home,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
        env: childEnv,
      });
      run.proc = proc;
      run.exited = new Promise((done) => {
        proc.once("exit", done);
        proc.once("error", done);
      });
      run.exited.then(retire);
      proc.stdin.on("error", () => {});
      // One JSON message per line; the limit is in bytes and per message.
      let parts = [],
        size = 0;
      proc.stdout.on("data", (chunk) => {
        let start = 0,
          end;
        while ((end = chunk.indexOf(0x0a, start)) >= 0) {
          const piece = chunk.subarray(start, end);
          start = end + 1;
          if (size + piece.length > MAX_FRAME_BYTES) return proc.kill("SIGKILL");
          const line = Buffer.concat([...parts, piece]).toString("utf8").trim();
          parts = [];
          size = 0;
          if (!line) continue;
          try {
            receive(JSON.parse(line));
          } catch {}
        }
        const rest = chunk.subarray(start);
        if (!rest.length) return;
        size += rest.length;
        if (size > MAX_FRAME_BYTES) return proc.kill("SIGKILL");
        parts.push(rest);
      });
      let timer;
      try {
        await Promise.race([
          run.request("initialize", {
            protocolVersion: "2025-03-26",
            capabilities: { roots: {} },
            clientInfo: { name: "TCF Raio", title: "TCF Raio", version },
          }).promise,
          new Promise((_, reject) => {
            timer = setTimeout(reject, startTimeoutMs, new ToolError("O componente de navegador não respondeu ao iniciar.", { timedOut: true }));
          }),
        ]);
      } catch (error) {
        await end(run);
        throw error;
      } finally {
        clearTimeout(timer);
      }
      run.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    })();
    // A start that fails retires this record, so the next call starts again.
    run.ready.catch(retire);
    return run;
  }

  /** The process that is ready and was started with the rules in force now. */
  async function ready() {
    let seen = closes;
    const dropped = () => {
      if (seen !== closes) throw new ToolError(STOPPED_BEFORE);
    };
    for (let round = 0; round < 3; round++) {
      const wanted = browserRulesText(await policy());
      const chave = chaveValida(await continuidade());
      dropped();
      // Regras novas ou outra chave (vínculo trocado): o processo antigo sai e nada é enviado a ele.
      if (current && (current.rules !== wanted || current.chave !== chave)) {
        await retire(current);
        dropped();
      }
      current ??= launch(wanted, chave);
      const run = current;
      await run.ready;
      dropped();
      // The rules may have changed, or the process ended, while this call waited.
      const now = browserRulesText(await policy());
      const chaveAgora = chaveValida(await continuidade());
      dropped();
      if (!run.dead && run.rules === now && run.chave === chaveAgora) return run;
    }
    throw new ToolError("As permissões deste computador mudaram durante o pedido. Repita.");
  }

  // Every process being ended, so that close() only resolves when all of them are gone.
  const ending = new Set();
  function end(run) {
    const done = run.end();
    ending.add(done);
    done.then(() => ending.delete(done));
    return done;
  }

  /** Ends one process because its rules are old; calls still getting ready go on with a new one. */
  function retire(run) {
    if (current === run) current = null;
    return end(run);
  }

  /**
   * Runs command lines; resolves `{ texto, falhou, rodou, imagens }` or rejects with a
   * ToolError. `rodou` is the engine's own statement of whether any step ran (absent
   * when the answer did not come from the engine).
   */
  async function call(comandos, { timeoutMs = hardCapMs, before, antesDeEnviar, configuracao } = {}) {
    // The caller's last word (`before`: the switch and the permissions page) and the
    // file rules are asked together; once both answer, the comparison and the sending
    // happen with nothing awaited in between. Nothing is sent if `before` throws.
    let run;
    for (let round = 0; ; round++) {
      run = await ready();
      const [, now, chave] = await Promise.all([before?.(), policy(), continuidade()]);
      if (!run.dead && run.rules === browserRulesText(now) && run.chave === chaveValida(chave)) break;
      if (round === 2) throw new ToolError("As permissões deste computador mudaram durante o pedido. Repita.");
    }
    // O configurador relê Parar aqui, depois de todas as consultas assíncronas.
    antesDeEnviar?.();
    const { id, promise } = run.request("tools/call", configuracao
      ? { name: "tcf_programa", _meta: { "tcfraio/origin": "local-robot" }, arguments: { configuracao: { action: "execute", taskId: configuracao, commands: comandos } } }
      : { name: "browser", _meta: { "tcfraio/origin": "relay" }, arguments: { commands: comandos } });
    let timer;
    try {
      return await Promise.race([
        promise.then((result) => {
          const parts = Array.isArray(result?.content) ? result.content : [];
          const ran = result?._meta?.[RAN_META];
          return {
            texto: parts
              .filter((part) => part?.type === "text" && typeof part.text === "string")
              .map((part) => part.text)
              .join("\n"),
            falhou: result?.isError === true,
            ...(typeof ran === "boolean" ? { rodou: ran } : {}),
            // The engine may still be running these commands (it stopped answering).
            ...(result?._meta?.[OPEN_META] === true ? { aberto: true } : {}),
            imagens: parts.filter(
              (part) => part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string",
            ),
          };
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            run.pending.delete(id);
            run.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "sem resposta" } });
            // The component is ended as well: whatever it was still about to do with
            // these commands (send them late, read or write a file) stops here.
            if (current === run) current = null;
            end(run);
            reject(
              new ToolError(
                run.sent.has(id)
                  ? "O navegador não respondeu em " + Math.round(timeoutMs / 1000) +
                    " s. O que já tinha sido feito na página continua feito. Confira com snapshot antes de repetir."
                  : "O componente de navegador não respondeu em " + Math.round(timeoutMs / 1000) + " s e os comandos não chegaram a ser enviados. Nada rodou: repita.",
                { timedOut: true },
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      // Only when the component said the commands were leaving for the engine may they
      // have run, in whole or in part. Without that notice nothing ran.
      if (error instanceof ToolError && run.sent.has(id)) error.dispatched = true;
      throw error;
    } finally {
      clearTimeout(timer);
      run.sent.delete(id);
    }
  }

  /** Ends the component; resolves once every process it started is gone. */
  async function close() {
    closes++;
    const run = current;
    current = null;
    if (run) end(run);
    await Promise.all([...ending]);
  }

  // Metadados do daemon pelo mesmo canal stdio. Texto de página nunca é prova.
  async function programa({ timeoutMs = 20_000, renovarAntesDe, abertura, configuracao } = {}) {
    const run = await ready();
    const { id, promise } = run.request("tools/call", { name: "tcf_programa", _meta: { "tcfraio/origin": "local-robot" }, arguments: { ...(abertura !== undefined ? { abertura } : {}), ...(renovarAntesDe !== undefined ? { renovarAntesDe } : {}), ...(configuracao !== undefined ? { configuracao } : {}) } });
    let timer;
    try {
      const result = await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new ToolError("O navegador não confirmou a conexão a tempo.")), timeoutMs);
      })]);
      if (result?.isError) {
        // O motivo vem do próprio daemon (textos fixos dele, nunca da página): mostrar ajuda a saber
        // o que aconteceu (ex.: «O navegador está ocupado»), em vez de um aviso genérico.
        const motivo = (Array.isArray(result.content) ? result.content : []).filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
        const erro = new ToolError("Não deu para conferir a conexão do navegador." + (motivo ? " (" + motivo + ")" : ""));
        erro.ocupado = /ocupado/i.test(motivo);
        throw erro;
      }
      const prova = result?._meta?.["tcfraio/programa"];
      if (!prova || typeof prova.publicKey !== "string" || !Array.isArray(prova.sessoes)) throw new ToolError("O componente de navegador precisa ser atualizado.");
      return prova;
    } finally { clearTimeout(timer); run.pending.delete(id); run.sent.delete(id); }
  }

  return { call, close, programa };
}

// Quem diz se algum passo rodou é o motor (`rodou`), não o texto: erro de sintaxe,
// navegador desconectado, falta Permitir e Parar voltam com `rodou: false` e viram erro
// da ferramenta, sem consumir a franquia. Sem essa informação (resposta que não veio do
// motor), vale a presença de uma linha de passo (✓ ou ✗).
const ranSomething = ({ rodou, texto }) => (typeof rodou === "boolean" ? rodou : /^[✓✗]/m.test(texto));

const EXTENSIONS = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" };

/**
 * The `navegador` tool. `permissions()` gives the owner's rules, read on every call.
 * Screenshots without `--path` are saved under `capturesDir` and named in the result;
 * with files limited (read-only or only some folders) they are not saved.
 * `pageOpen()` tells whether the owner has the permissions page open: the browser is
 * refused then, and an action already running is cut off, so the assistant never drives
 * the browser where the owner is changing the permissions.
 */
export function createBrowserTool({
  bridge,
  capturesDir,
  permissions = async () => FULL,
  pageOpen = async () => false,
  pageOpenPollMs = 400,
}) {
  return async function navegador({ comandos }) {
    const rules = await permissions();
    if (rules.ilegivel) throw new ToolError(nothingReleased(rules), { blocked: true });
    if (!rules.navegador) throw new ToolError(refusal.browser, { blocked: true });
    if (await pageOpen()) throw new ToolError(refusal.pageOpen, { blocked: true });
    let cut = false,
      checking = false;
    const watch = setInterval(async () => {
      if (checking || cut) return;
      checking = true;
      try {
        if (await pageOpen()) {
          cut = true;
          // Ending the component ends its session: the tabs are released at once.
          bridge.close();
        }
      } catch {
      } finally {
        checking = false;
      }
    }, pageOpenPollMs);
    let outcome;
    try {
      // `tempo_limite_s` is how long the relay and the agent wait for the answer; the
      // commands themselves are never cut off here. Past the limit the action is
      // reported as not confirmed and its real result follows when the engine answers.
      outcome = await bridge.call(comandos, {
        // Right before the commands are sent: the switch and the permissions page again.
        before: async () => {
          const latest = await permissions();
          if (latest.ilegivel) throw new ToolError(nothingReleased(latest), { blocked: true });
          if (!latest.navegador) throw new ToolError(refusal.browser, { blocked: true });
          if (await pageOpen()) throw new ToolError(refusal.pageOpen, { blocked: true });
        },
      });
    } catch (error) {
      clearInterval(watch);
      // Once the commands were sent they may have run in part and may still be running:
      // the component is ended (which ends its session and its access to files), and the
      // answer comes back as a result (it counts, and the model is told to check), never
      // as "nothing happened". Before sending, nothing ran: it is a plain refusal.
      if (error?.dispatched) {
        await bridge.close();
        return { saida: cut ? refusal.pageOpened : error.message, falhou: true };
      }
      if (cut) throw new ToolError(refusal.pageOpen, { blocked: true });
      throw error;
    } finally {
      clearInterval(watch);
    }
    // The engine gave up waiting but the commands may go on: end the component too.
    if (outcome.aberto) await bridge.close();
    const { texto, falhou, imagens } = outcome;
    if (falhou && !ranSomething(outcome)) throw new ToolError(texto.slice(0, LIMITS.errorChars) || "O navegador não executou os comandos.");
    // The rules in force now decide whether the pictures are kept: the owner may have
    // limited the files while the commands ran.
    const saved = [];
    let unsaved = null;
    for (const image of imagens) {
      const extension = EXTENSIONS[image.mimeType];
      if (!extension) continue;
      // Asked again for each picture: the owner may limit the files at any moment.
      const now = await permissions();
      if (now.ilegivel || now.somenteLeitura || !now.navegador)
        unsaved = "As permissões deste computador não deixam gravar: a imagem não foi guardada.";
      else if (now.pastas)
        unsaved = "As permissões deste computador liberam só algumas pastas: para guardar a imagem use screenshot --path <arquivo> numa pasta liberada.";
      else {
        try {
          await mkdir(capturesDir, { recursive: true, mode: 0o700 });
          const file = join(capturesDir, "captura-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8) + extension);
          // With the folder ready, the permissions once more, and then the file at once.
          const last = await permissions();
          if (last.ilegivel || last.somenteLeitura || !last.navegador || last.pastas) {
            unsaved = "As permissões deste computador mudaram: a imagem não foi guardada.";
            continue;
          }
          await writeFile(file, Buffer.from(image.data, "base64"), { mode: 0o600, flag: "wx" });
          saved.push(file);
        } catch (error) {
          unsaved = "Não foi possível guardar a imagem no computador (" + describeError(error) + ").";
        }
      }
    }
    return fit(
      (size) => {
        const cut = texto.length > size;
        return {
          saida: cut ? texto.slice(0, size) : texto,
          ...(cut ? { cortado: true, total_caracteres: texto.length } : {}),
          ...(falhou ? { falhou: true } : {}),
          ...(saved.length ? { capturas: saved } : {}),
          ...(unsaved ? { capturas_nao_salvas: unsaved } : {}),
        };
      },
      texto.length,
      1024,
    );
  };
}

/** For the history: the command names only, never URLs or typed text. */
export function browserSummary(comandos) {
  const names = String(comandos)
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 1)[0])
    .filter((name) => /^[a-z]{1,16}$/.test(name));
  return names.slice(0, 12).join("; ") + (names.length > 12 ? "; … (" + names.length + " passos)" : "");
}
