// Recebe as chamadas do relay, executa sem confirmação local e responde com o
// resultado. Recibos por operationId impedem repetir uma ação já entregue.
// Cada ferramenta de arquivo tem tempo limite: uma pasta de rede ou FUSE travada
// libera a vaga em vez de ocupar o agente para sempre. Leitura que estoura o tempo
// responde erro (nada mudou); alteração não responde na hora (o relay a registra como
// incerta) e manda o resultado real quando a ferramenta termina.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, opendir, readFile, rename, rm, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, browserAgentLimitMs, processNames, validateFileCall } from "../../packages/protocol/files.mjs";
import { createHistory, createRecovery, redact, truncate } from "./history.mjs";
import { registrarChamadaConcluida } from "./prova-chatgpt.mjs";
import { quemFicaNaFrente, vigiarConectarNavegador, vigiarConfiguradorChatGPT } from "./configurador.mjs";
import { browserSummary, createBrowserBridge, createBrowserTool } from "./navegador.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { RESTRICAO_ARQUIVOS, ferramentaRestritaPermitida } from "../../packages/protocol/publico.mjs";
import { createPermissions, permissionsPageOpen } from "./permissoes.mjs";
import { PROCESS_NOT_AVAILABLE, ToolError, createTools, createTopologyLock, describeError } from "./tools.mjs";
import { sistema } from "./sistema/index.mjs";
import { createProcesses } from "./processos.mjs";
import { orientarMac } from "./sistema/terminal-mac.mjs";
import { processosDaCamada } from "./sistema/processos-posix.mjs";
import { revogarRetomadas, varrerRetomadas } from "./projetos.mjs";

// Marca do pedido em curso que veio da porta pública (ver permissoesDoPedido).
const restricaoDoPedido = new AsyncLocalStorage();
const RECUSA_RESTRITA =
  "Destino protegido nesta conexão do TCF Raio (só arquivos): por aqui não se grava em lugares comuns que o computador ou um programa executa sozinho (por exemplo arquivos de início do terminal e da sessão, pastas de configuração e arquivos de programa; a lista depende do sistema). Escolha outro arquivo ou pasta.";

export const FILE_TOOL_TIMEOUT_MS = 20_000;
export const RECEIPT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const SWEEP_EVERY = 500;
const READ_ONLY = new Set(["listar_pasta", "ler_arquivo", "buscar_arquivos", "buscar_conteudo", "buscar_mais", "parar_busca", "listar_buscas", "codigo_simbolos", "codigo_referencias", "codigo_diagnosticos", "documentacao", "info_arquivo", "ler_arquivos", "info_arquivos", "contexto_projeto", "retomada_ler", "ler_processo", "listar_processos"]);

/** Program locations the tools refuse: the running bundle and the known install paths. */
export function defaultProgramPaths(home, camada = sistema, env = process.env) {
  const self = fileURLToPath(import.meta.url);
  return [
    // In the package this code runs from desktop.mjs (bundled); in the source tree it does not.
    ...(basename(self) === "desktop.mjs" ? [dirname(self)] : []),
    ...camada.pastasDoPrograma(home, env),
    ...(camada.pastaVidro ? [camada.pastaVidro(env)] : []),
  ];
}

// Message for every action on a system whose tools are not ready yet (Windows before W4/W6).
export const SYSTEM_NOT_READY =
  "As ferramentas do TCF Raio ainda não funcionam neste sistema: o computador está vinculado, mas nesta versão nenhuma ação de arquivo, terminal ou navegador roda aqui. Nada foi feito.";

function timeoutMessage(tool, ms) {
  return (
    "Tempo esgotado: " + tool + " não terminou em " + Math.max(1, Math.round(ms / 1000)) +
    " s (pasta de rede, FUSE ou disco lento?). Nada foi alterado."
  );
}

/** The file rules the browser component applies, from the owner's rules in force. */
export function browserPolicy(rules, { refused, home }) {
  // Nothing released (unreadable file, or no proof of the state folder): said by an
  // explicit field, never by a path like "/" (which on Windows is only one drive).
  // The other fields keep an older component (without tudoRecusado) closed too.
  // No folder released at all (pastas: []) is «nothing» too, said the same explicit way.
  if (rules.ilegivel || (Array.isArray(rules.pastas) && rules.pastas.length === 0))
    return { tudoRecusado: true, negados: refused, permitidos: [], somenteLeitura: true };
  return {
    negados: refused,
    ...(rules.pastas ? { permitidos: rules.pastas } : {}),
    ...(rules.somenteLeitura ? { somenteLeitura: true } : {}),
    // Com o terminal desligado, o navegador também não grava no que o computador roda sozinho.
    ...(!rules.terminal ? { semAutoexecucao: true, casa: home } : {}),
  };
}

// Só sinais fechados. A mensagem, o retorno e o histórico local nunca alimentam o código.
// O campo opcional não determina ok. O relay anterior ignora esta propriedade do ACK.
function failureCode(error) {
  if (error?.blocked === true) return "policy_blocked";
  if (error?.code === "EACCES" || error?.code === "EPERM" ||
      (error instanceof ToolError && error.permissionDenied === true)) return "permission_denied";
  if (error instanceof ToolError && error.timedOut === true) return "agent_timeout";
  return error instanceof ToolError ? "agent_error" : "unknown";
}

function ackOf(id, tool, outcome) {
  if (!outcome.ok) {
    const code = outcome.timedOut ? "agent_timeout" : outcome.failureCode;
    return { id, ok: false, error: outcome.error, diagnostic: { code } };
  }
  const { result } = outcome;
  const ack = { id, ok: true, result };
  if (tool === "executar_comando") {
    if (result?.tempo_esgotado === true) ack.diagnostic = { code: "agent_timeout" };
    else if (Number.isSafeInteger(result?.codigo_saida) && result.codigo_saida !== 0)
      ack.diagnostic = { code: "tool_nonzero" };
  } else if (tool === "navegador" && result?.falhou === true) {
    ack.diagnostic = { code: "tool_failed" };
  }
  return ack;
}

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export async function storeJson(file, data, camada = sistema) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const out = await open(temp, "wx", 0o600);
    try {
      await out.writeFile(JSON.stringify(data));
      await out.sync();
    } finally {
      await out.close();
    }
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  await camada.sincronizarPasta(dirname(file));
}

function target(tool, payload, home, camada = sistema) {
  // A path the system refuses (C:pasta, a device…) goes to the history as it was typed:
  // the history and the ACK always go out, even for a refused path.
  const at = (value) => {
    try {
      return camada.expandirTil(value, home);
    } catch {
      return String(value ?? "");
    }
  };
  switch (tool) {
    case "navegador":
      // Only the command names: URLs and typed text never go to the history.
      return { comando: truncate(browserSummary(payload.comandos), 200) };
    case "executar_comando":
      // Whitespace collapsed first, so the masked text is the one that fits in 200 characters.
      return { comando: truncate(redact(payload.comando.replace(/\s+/g, " ")), 200) };
    case "iniciar_processo":
      return { processo_id: payload.processo_id, comando: truncate(redact(payload.comando.replace(/\s+/g, " ")), 200) };
    case "enviar_entrada":
      return { processo_id: payload.processo_id, bytes_entrada: Buffer.byteLength(payload.texto ?? "", "utf8") };
    case "ler_processo":
    case "encerrar_processo":
      return { processo_id: payload.processo_id };
    case "listar_processos":
      return {};
    case "mover_arquivo":
      return { caminho: truncate(at(payload.arquivo) + " -> " + at(payload.destino), 200) };
    case "listar_pasta":
    case "buscar_arquivos":
      return { caminho: truncate(at(payload.caminho), 200) };
    case "buscar_conteudo":
      return {
        caminho: truncate(
          at(payload.caminho) + " " + redact(String(payload.padrao ?? "").replace(/\s+/g, " ")),
          200,
        ),
      };
    case "buscar_mais":
    case "parar_busca":
      return { caminho: truncate(String(payload.busca_id ?? ""), 200) };
    case "listar_buscas":
      return {};
    case "codigo_simbolos":
      return { caminho: truncate(at(payload.raiz) + " " + String(payload.arquivo ?? payload.nome ?? ""), 200) };
    case "codigo_referencias":
      return {
        caminho: truncate(
          at(payload.raiz) +
            " " +
            String(payload.arquivo ?? "") +
            ":" +
            String(payload.linha ?? "") +
            ":" +
            String(payload.coluna ?? "") +
            " " +
            String(payload.modo ?? ""),
          200,
        ),
      };
    case "codigo_diagnosticos":
      return {
        caminho: truncate(
          at(payload.raiz) +
            " " +
            String(payload.arquivo ?? "") +
            (payload.nivel ? " " + String(payload.nivel) : ""),
          200,
        ),
      };
    case "documentacao":
      return {
        caminho: truncate(
          at(payload.raiz) + " " + String(payload.pacote ?? "") + " " + String(payload.topico ?? ""),
          200,
        ),
      };
    case "ler_arquivos":
    case "info_arquivos":
      return { caminho: truncate((payload.arquivos ?? []).map(at).join(", "), 200) };
    case "criar_pasta":
      return { caminho: truncate(at(payload.pasta), 200) };
    case "contexto_projeto":
      return { caminho: truncate(at(payload.pasta), 200) };
    case "retomada_gravar":
    case "retomada_ler":
    case "retomada_apagar":
      return { caminho: truncate(at(payload.raiz) + (payload.tarefa ? " " + String(payload.tarefa) : ""), 200) };
    default:
      return { caminho: truncate(at(payload.arquivo), 200) };
  }
}

/**
 * Options beyond the defaults exist for tests and special installs:
 * programPaths (refused folders besides statePath), toolTimeoutMs, receiptMaxAgeMs,
 * sweepEvery (actions between receipt sweeps), mountTable, limits, toolOverrides and
 * browser (options of the browser bridge, or a ready `bridge`).
 */
export async function createFileAgent({
  statePath,
  // The operating system layer (sistema/); tests inject another one.
  sistema: camada = sistema,
  home = camada.pastaPessoal(),
  env = process.env,
  maxConcurrent = 4,
  history = createHistory(join(statePath, "historico.log")),
  recovery = createRecovery(join(statePath, "recuperacao"), { sistema: camada }),
  programPaths = defaultProgramPaths(home, camada, env),
  toolTimeoutMs = FILE_TOOL_TIMEOUT_MS,
  receiptMaxAgeMs = RECEIPT_MAX_AGE_MS,
  sweepEvery = SWEEP_EVERY,
  mountTable,
  limits,
  searchEngine,
  motorBusca,
  toolOverrides = {},
  browser = {},
  // How long a move waits for the actions in progress (under the tool's own time limit).
  moveWaitMs = Math.max(1000, Math.floor(toolTimeoutMs * 0.75)),
}) {
  const receipts = join(statePath, "recibos");
  await mkdir(receipts, { recursive: true, mode: 0o700 });
  const refused = [statePath, ...programPaths];
  const permissions = createPermissions({ statePath, sistema: camada }).current;
  // Linux e Mac têm processos duráveis; Windows (e camada sem o objeto) não.
  const processosSistema = processosDaCamada(camada);
  const processes = processosSistema ? await createProcesses({ statePath, home, env, sistema: camada, processos: processosSistema }) : null;
  const bridgeOptions = {
    home,
    statePath,
    env,
    // The component applies the same rules to the files the browser reads and writes.
    policy: async () => browserPolicy(await permissions(), { refused, home }),
    ...browser,
  };
  // A ponte da ferramenta navegador (o ChatGPT) leva a chave de continuidade do vínculo
  // (browser.continuidade): a mensagem seguinte continua na aba da anterior mesmo que o componente
  // reinicie entre elas.
  const bridge = browser.bridge ?? createBrowserBridge(bridgeOptions);
  // O robô de configuração tem processo, sessão e abas próprios, sem chave: nunca herda a aba do
  // ChatGPT (que não tem a permissão temporária da configuração) nem deixa a dele para o ChatGPT, e o
  // fim de uma tarefa dele (que renova o processo) não encerra a sessão do ChatGPT.
  const bridgeRobo = browser.bridgeRobo ?? browser.bridge ?? createBrowserBridge({ ...bridgeOptions, continuidade: undefined });
  // Quem está trabalhando fica na frente: o navegador enquanto o robô configura, a janela de
  // Configurações quando é a vez da pessoa. No Windows o arranjo do painel do TCF
  // só começa depois que a aba do robô aparece. Se ele não acontecer, a janela do TCF volta à
  // frente 9 s depois, com reforço do navegador no login, como na 0.4.19.
  let navegadorPid = null;
  let arranjo = null;
  let arrumando = null;
  let arrumado = false;
  let voltaDaJanela = null;
  let reforcoDoNavegador = null;
  const janelaNaFrente = async () => void (await camada.trazerJanelaParaFrente?.(statePath));
  const aoAbrirNavegador = (aberto) => {
    if (Number.isSafeInteger(aberto?.pid)) navegadorPid = aberto.pid;
  };
  const trazerNavegador = () => {
    try {
      return navegadorPid !== null
        ? camada.trazerProcessoParaFrente?.(navegadorPid)
        : camada.trazerNavegadorDaPessoaParaFrente?.();
    } catch {}
  };
  const arrumarUmaVez = async () => {
    if (arrumado) return arranjo;
    if (arrumando) return arrumando;
    if (typeof camada.arrumarJanelas !== "function") {
      arrumado = true;
      return null;
    }
    arrumando = (async () => {
      try {
        const res = await camada.arrumarJanelas({ estado: statePath });
        if (res) {
          arranjo = res;
          arrumado = true;
        }
        return res ?? null;
      } catch {
        return null;
      } finally {
        arrumando = null;
      }
    })();
    return arrumando;
  };
  const configurador = vigiarConfiguradorChatGPT({
    versaoPrograma: browser.version,
    statePath,
    bridge: bridgeRobo,
    fecharPonteNoFim: bridgeRobo !== bridge,
    permissions,
    sistema: camada,
    aoAbrir: aoAbrirNavegador,
    aoMostrarAba: async () => {
      const feito = await arrumarUmaVez();
      // Só o arranjo feito dispensa a volta de 9 s. Falha, janela incerta ou Linux mantêm o timer.
      if (feito) {
        clearTimeout(voltaDaJanela);
        voltaDaJanela = null;
        // Sem novo pedido de foco aqui: o arranjo não ativa o painel (SW_SHOWNOACTIVATE/SWP_NOACTIVATE), e sem PID a busca
        // do navegador por título podia restaurar outra janela (ex.: Edge minimizado com o ChatGPT) — revisão Astra.
      }
    },
    ...(browser.abrirNavegador !== undefined ? { abrir: browser.abrirNavegador } : {}),
    frente: () => {
      clearTimeout(voltaDaJanela);
      clearTimeout(reforcoDoNavegador);
      reforcoDoNavegador = setTimeout(() => { try { trazerNavegador(); } catch {} }, 3500);
      reforcoDoNavegador.unref?.();
      return trazerNavegador();
    },
    aoPedirLogin: () => { clearTimeout(voltaDaJanela); },
    antes: () => {
      arranjo = null;
      arrumado = false;
      if (navegadorPid !== null) {
        try { camada.trazerProcessoParaFrente?.(navegadorPid); } catch {}
      }
      clearTimeout(voltaDaJanela);
      voltaDaJanela = setTimeout(async () => {
        try { await camada.trazerJanelaParaFrente?.(statePath, { vidro: false }); } catch {}
      }, 9000);
      voltaDaJanela.unref?.();
    },
    // Terminou: retira topmost, devolve o painel se não foi movido e traz quem deve ficar na frente.
    depois: async (final) => {
      clearTimeout(voltaDaJanela);
      clearTimeout(reforcoDoNavegador);
      voltaDaJanela = null;
      reforcoDoNavegador = null;
      try { await arrumando; } catch {}
      if (arranjo) {
        const salvo = arranjo;
        arranjo = null;
        try { await camada.restaurarJanelas?.(salvo); } catch {}
      }
      arrumado = false;
      if (quemFicaNaFrente(final) === "navegador") {
        trazerNavegador();
        return;
      }
      await janelaNaFrente();
    },
    ...(browser.mcpUrl !== undefined ? { mcpUrl: browser.mcpUrl } : {}),
    ...(browser.entrarPeloComputador !== undefined ? { entrarPeloComputador: browser.entrarPeloComputador } : {}),
    ...(browser.conexaoDoComputador !== undefined ? { conexaoDoComputador: browser.conexaoDoComputador } : {}),
    ...(browser.origemTcf !== undefined ? { origemTcf: browser.origemTcf } : {}),
    ...(browser.nomePlugin !== undefined ? { nome: browser.nomePlugin } : {}),
    ...(browser.icone !== undefined ? { icone: browser.icone } : {}),
    ...(browser.esperaMs !== undefined ? { esperaMs: browser.esperaMs } : {}),
    ...(browser.configuradorPollMs !== undefined ? { intervalMs: browser.configuradorPollMs } : {}),
    ...(browser.setInterval !== undefined ? { setIntervalImpl: browser.setInterval } : {}),
    ...(browser.clearInterval !== undefined ? { clearIntervalImpl: browser.clearInterval } : {}),
  });
  // «Primeiros passos»: abre o navegador do TCF Raio e confere a extensão, a pedido da janela.
  const conectarNavegador = vigiarConectarNavegador({
    statePath,
    bridge,
    permissions,
    sistema: camada,
    aoAbrir: aoAbrirNavegador,
    depois: janelaNaFrente,
    ...(browser.abrirNavegador !== undefined ? { abrir: browser.abrirNavegador } : {}),
    ...(browser.configuradorPollMs !== undefined ? { intervalMs: browser.configuradorPollMs } : {}),
    ...(browser.setInterval !== undefined ? { setIntervalImpl: browser.setInterval } : {}),
    ...(browser.clearInterval !== undefined ? { clearIntervalImpl: browser.clearInterval } : {}),
  });
  // Pedido que chega pela porta pública do relay (restricao «arquivos»): durante ele as permissões
  // valem como se o Terminal estivesse desligado, mesmo que o dono o tenha ligado. Assim as escritas
  // recusam o que roda sozinho (arquivos de inicialização, programas, tarefas do editor) e nenhuma
  // ferramenta de terminal passa. A restrição só aperta: nunca libera o que o dono não liberou.
  const permissoesDoPedido = async () => {
    const rules = await permissions();
    return restricaoDoPedido.getStore() ? { ...rules, terminal: false, somenteLocal: true } : rules;
  };
  const baseTools = createTools({
    home,
    recovery,
    env,
    protectedPaths: refused,
    readablePaths: [recovery.dir ?? join(statePath, "recuperacao")],
    sistema: camada,
    ...(mountTable ? { mountTable } : {}),
    ...(limits ? { limits } : {}),
    ...(searchEngine ? { searchEngine } : {}),
    ...(motorBusca ? { motorBusca } : {}),
    permissions: permissoesDoPedido,
    processes,
    statePath,
  });
  const pararBuscas = baseTools.pararBuscas;
  const closeSearches = baseTools.closeSearches;
  const closeCodigo = baseTools.closeCodigo;
  const revogarCodigo = baseTools.revogarCodigo;
  const invalidarCodigo = baseTools.invalidarCodigo;
  delete baseTools.pararBuscas;
  delete baseTools.closeSearches;
  delete baseTools.closeCodigo;
  delete baseTools.revogarCodigo;
  delete baseTools.invalidarCodigo;
  const tools = {
    ...baseTools,
    navegador: createBrowserTool({
      bridge,
      capturesDir: browser.capturesDir ?? camada.pastaCapturas(home, env),
      permissions,
      pageOpen: () => permissionsPageOpen(statePath),
    }),
    ...toolOverrides,
  };
  // Moving is the one action that changes where a name leads. It always runs alone,
  // whatever the permissions are at that moment: no other action (of files or of the
  // browser) is between its own check of a path and its use of it while a move happens,
  // and no two moves interleave. The choice does not depend on reading the permissions,
  // so there is no moment in which a change of permissions leaves a move unguarded. A
  // move waits a limited time for the actions in progress and gives up cleanly after it.
  const topology = createTopologyLock();
  for (const [name, run] of Object.entries(tools))
    tools[name] = async (payload, options) => {
      // A busca de conteúdo e o índice de código soltam a trava compartilhada ao devolver
      // a primeira página e continuam lendo em fundo. Parar/invalidar antes da trava exclusiva
      // evita trocar pastas no meio.
      if (name === "mover_arquivo") {
        await pararBuscas();
        await invalidarCodigo?.();
      }
      const release = await (name === "mover_arquivo" ? topology.exclusive(moveWaitMs) : topology.shared());
      try {
        // Uma busca ou indexação que ainda se iniciava segurando a trava compartilhada pode ter
        // registrado a tarefa depois da primeira parada: com a trava exclusiva na mão, nada novo
        // começa, e o que existe para antes de mover.
        if (name === "mover_arquivo") {
          await pararBuscas();
          await invalidarCodigo?.();
        }
        return await run(payload, options);
      } finally {
        release();
      }
    };
  const running = new Set();
  // No Windows, fechar/revogar a sessão aguarda taskkill dos comandos em andamento.
  // Linux mantém sua limpeza existente de grupos na saída.
  const windowsCommands = camada.nome === "windows" ? new Map() : null;
  let windowsClosed = false, closing;
  // Actions whose tool has not settled yet (including ones that timed out).
  const inflight = new Set();
  let actions = 0,
    sweeping = null;

  // Deletes receipts and leftover .tmp files older than receiptMaxAgeMs, never
  // the receipt of an action still running.
  async function sweepOnce() {
    await processes?.sweep();
    await varrerRetomadas(statePath).catch(() => {});
    const oldest = Date.now() - receiptMaxAgeMs;
    for (const [dir, wanted] of [
      [receipts, (name) => name.endsWith(".json") || name.endsWith(".tmp")],
      [statePath, (name) => name.endsWith(".tmp")],
    ]) {
      let folder;
      try {
        folder = await opendir(dir);
      } catch {
        continue;
      }
      for await (const entry of folder) {
        if (!entry.isFile() || !wanted(entry.name)) continue;
        const id = entry.name.slice(0, 36);
        if (dir === receipts && (running.has(id) || inflight.has(id))) continue;
        const file = join(dir, entry.name);
        try {
          if ((await lstat(file)).mtimeMs < oldest) await unlink(file);
        } catch {}
      }
    }
  }
  function sweep() {
    sweeping ??= sweepOnce()
      .catch(() => {})
      .finally(() => (sweeping = null));
    return sweeping;
  }
  sweep();

  /**
   * Returns the ACK for the relay, or nothing. `late(ack)` receives the real outcome of a
   * changing tool that ran past its time limit (the relay keeps it as uncertain until then).
   */
  async function execute(message, active = () => true, late = () => {}) {
    if (!message || typeof message.id !== "string" || !uuid.test(message.id)) return;
    const { id, tool, payload } = message;
    if (!validateFileCall(tool, payload))
      return { id, ok: false, diagnostic: { code: "invalid_request" }, error: "Ferramenta ou argumentos inválidos para esta versão do agente." };
    // Restrição enviada pelo relay. Valor desconhecido ou ferramenta fora da lista: recusa (nunca
    // executa «sem restrição» um pedido que veio marcado).
    const restrita = message.restricao !== undefined;
    if (restrita && (message.restricao !== RESTRICAO_ARQUIVOS || !ferramentaRestritaPermitida(tool, payload)))
      return { id, ok: false, diagnostic: { code: "policy_blocked" }, error: "Esta ação não está disponível nesta conexão do TCF Raio (só arquivos)." };
    if (camada.nome === "windows" && processNames.includes(tool)) return { id, ok: false, diagnostic: { code: "agent_error" }, error: PROCESS_NOT_AVAILABLE };
    // A system whose tools are not ready refuses every action before anything else.
    if (camada.ferramentasLiberadas !== true) return { id, ok: false, error: SYSTEM_NOT_READY };
    if (windowsClosed || !active() || running.has(id) || inflight.has(id)) return;
    if (running.size >= maxConcurrent)
      return { id, ok: false, diagnostic: { code: "agent_error" }, error: "O agente está ocupado com outras ações; tente de novo em instantes." };
    if (++actions % sweepEvery === 0) sweep();
    running.add(id);
    const started = Date.now();
    try {
      const file = join(receipts, id + ".json");
      const fields = Object.fromEntries(
        Object.entries(payload).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
      // O recibo de um pedido restrito é outro: a mesma ação pedida pela porta completa não o reaproveita.
      const digest = createHash("sha256").update(JSON.stringify(restrita ? [tool, fields, RESTRICAO_ARQUIVOS] : [tool, fields])).digest("hex");
      let previous;
      try {
        previous = JSON.parse(await readFile(file, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (previous) {
        if (previous.digest !== digest) return;
        if (tool === "iniciar_processo" && processes && previous.status !== "failed") {
          // Mesmo um recibo pendente após queda só consulta o executor já registrado.
          const result = await processes.snapshot(id).catch(() => null);
          if (result) return { id, ok: true, result };
        }
        if (previous.status === "pending") return;
        return previous.status === "succeeded"
          ? { id, ok: true }
          : { id, ok: false, error: previous.erro ?? "A operação falhou anteriormente." };
      }
      if (!active()) return;
      await storeJson(file, { digest, status: "pending" }, camada);
      const settle = async (outcome) => {
        await storeJson(
          file,
          {
            digest,
            status: outcome.ok ? "succeeded" : "failed",
            ...(outcome.ok ? {} : { erro: outcome.error }),
          },
          camada,
        );
        // Só execuções novas e concluídas contam. Recibos repetidos retornaram antes daqui.
        if (outcome.ok && !outcome.uncertain && !outcome.result?.falhou && !outcome.result?.tempo_esgotado &&
            (outcome.result?.codigo_saida === undefined || outcome.result.codigo_saida === 0))
          await registrarChamadaConcluida(statePath, started).catch(() => {});
      };
      const controller = new AbortController();
      if (windowsClosed) controller.abort();
      inflight.add(id);
      const work = Promise.resolve()
        .then(() => restrita
          ? restricaoDoPedido.run(true, () => tools[tool](payload, { signal: controller.signal, id, digest }))
          : tools[tool](payload, { signal: controller.signal, id, digest }))
        .then(
          (result) => ({ ok: true, result }),
          (error) => {
            const known = error instanceof ToolError || error?.blocked;
            const motivo = known ? error.message : "Falha ao executar " + tool + ": " + describeError(error);
            const dica = camada.nome === "mac" && !error?.blocked && tool !== "navegador" ? orientarMac(motivo) : "";
            return {
              ok: false,
              uncertain: error?.uncertain === true,
              blocked: Boolean(error?.blocked),
              failureCode: failureCode(error),
              // Sob restrição, a recusa não manda ligar o terminal (isso não liberaria esta conexão).
              error: truncate(restrita && error?.blocked && /^(Com o terminal desligado|O terminal está desligado)/.test(error.message)
                ? RECUSA_RESTRITA
                : dica ? dica + " " + motivo : motivo, LIMITS.errorChars),
            };
          },
        );
      if (windowsCommands && tool === "executar_comando") {
        windowsCommands.set(controller, work);
        work.then(() => windowsCommands.delete(controller));
      }
      // Commands stop themselves at tempo_limite_s; the margin only frees the slot if that fails.
      const limitMs =
        tool === "ler_processo" ? (payload.espera_ms ?? 0) + 10_000 :
        tool === "navegador" ? browserAgentLimitMs(payload) :
        tool === "executar_comando"
          ? (payload.tempo_limite_s ?? LIMITS.commandDefaultS) * 1000 + 10_000
          : toolTimeoutMs;
      let timer;
      const outcome = await Promise.race([
        work,
        new Promise((resolve) => (timer = setTimeout(resolve, limitMs, null))),
      ]);
      clearTimeout(timer);
      let result = outcome;
      const readOnly = READ_ONLY.has(tool);
      if (outcome?.uncertain) {
        // O executor pode ter entregue parte da entrada antes de morrer. Sem
        // confirmação durável não há prova para liquidar falha ou repetir.
        inflight.delete(id);
        result = { ...outcome, timedOut: true };
      } else if (outcome === null) {
        // The slot is freed now; the receipt stays pending until the tool settles, so
        // the same id is never executed again and later shows the real outcome. A change
        // may still be written after this point: no ACK now, the real one follows.
        controller.abort();
        result = { ok: false, timedOut: true, error: timeoutMessage(tool, limitMs) };
        work
          .then(async (real) => {
            if (real.uncertain) return;
            await settle(real);
            if (!readOnly) late(ackOf(id, tool, real));
          })
          .catch(() => {})
          .finally(() => inflight.delete(id));
      } else {
        inflight.delete(id);
        await settle(outcome);
      }
      const resultado = result.uncertain ? "nao_confirmado" : result.timedOut
        ? "tempo_esgotado"
        : result.ok
          ? result.result?.tempo_esgotado
            ? "tempo_esgotado"
            : "ok"
          : result.blocked
            ? "bloqueado"
            : "erro";
      await history
        .append({
          data: new Date(started).toISOString(),
          id,
          ferramenta: tool,
          ...target(tool, tool === "iniciar_processo" ? { ...payload, processo_id: id } : payload, home, camada),
          resultado,
          duracao_ms: Date.now() - started,
          ...(tool === "executar_comando" && result.ok ? { codigo_saida: result.result.codigo_saida } : {}),
        })
        .catch(() => {});
      if (result.timedOut && !readOnly) return;
      return ackOf(id, tool, result);
    } catch {
      // A lost receipt write keeps the operation pending and never runs it again.
      return;
    } finally {
      running.delete(id);
    }
  }
  const handle = async (message, ...options) => {
    const ack = await execute(message, ...options);
    // Inclui recusas e recibos repetidos, que também podem chegar atrasados ao relay.
    if (ack && (message.tool === "ler_processo" || message.tool === "listar_processos")) ack.tool = message.tool;
    return ack;
  };
  handle.sweep = sweep;
  handle.configurador = configurador;
  handle.conectarNavegador = conectarNavegador;
  // Só revogação encerra executores. Fechar/reiniciar o agente os preserva.
  handle.revoke = async () => {
    pararBuscas?.();
    closeSearches?.();
    await revogarCodigo?.();
    await revogarRetomadas(statePath);
    return processes?.revoke();
  };
  handle.close = () => {
    pararBuscas?.();
    closeSearches?.();
    closeCodigo?.();
    const stopConfigurador = Promise.all([configurador.close(), conectarNavegador.close()]);
    const closeBridges = () => Promise.all([bridge.close(), ...(bridgeRobo !== bridge ? [bridgeRobo.close()] : [])]);
    if (!windowsCommands) return Promise.all([stopConfigurador, closeBridges()]).then(() => {});
    if (!closing) {
      windowsClosed = true;
      const commands = [...windowsCommands];
      for (const [controller] of commands) controller.abort();
      closing = Promise.allSettled(commands.map(([, work]) => work))
        .then(() => Promise.all([stopConfigurador, closeBridges()]))
        .then(() => {});
    }
    return closing;
  };
  return handle;
}
