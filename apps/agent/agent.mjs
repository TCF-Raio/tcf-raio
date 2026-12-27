import { consultasDoAgente } from "./consulta-chatgpt.mjs";
// Agente TCF Raio sem janelas: vincula uma vez pelo navegador e depois fica em
// segundo plano, reconectando sozinho, até ser revogado no painel.
import { RESTRICAO_ARQUIVOS } from "../../packages/protocol/publico.mjs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { deviceLoginUrl, getPairedDevice, requestPairing, getPairingClaim, decidePairingClaim, PEDIDO_DECISAO_VINCULO } from "./pair.mjs";
import { createFileAgent, storeJson } from "./files.mjs";
import { chaveDeContinuidade } from "./navegador.mjs";
import { PEDIDO_VINCULAR, PEDIDO_LIGAR_COMPUTADOR, PRIMEIROS_PASSOS_FEITOS } from "./estado-local.mjs";
import { exigirSistema, sistema } from "./sistema/index.mjs";
import { lerChamadaConcluida } from "./prova-chatgpt.mjs";
import { ORIGENS_RENOMEADAS } from "../../packages/protocol/conexao.mjs";

export const VERSION = "0.4.39";

// Mesma prova de /login/device, com audiência própria. O prazo inclui a leitura do JSON.
export async function conexaoChatGPTDesteComputador({ origin, device, privateKey, arquivos = false, origemOAuth, detalhar = false, fetch: fetchImpl = globalThis.fetch }) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, 5000); }),
      (async () => {
        const endpoint = origin + "/api/computador/chatgpt";
        const iat = Math.floor(Date.now() / 1000);
        const token = await new SignJWT(arquivos ? { consulta: "files:basic", origemOAuth } : {})
          .setProtectedHeader({ alg: "EdDSA" }).setIssuer(device).setAudience(endpoint)
          .setIssuedAt(iat).setExpirationTime(iat + 120).setJti(randomUUID()).sign(privateKey);
        if (controller.signal.aborted) return null;
        const response = await fetchImpl(new Request(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }), signal: controller.signal, redirect: "error",
        }));
        // 401 não prova que a conexão é velha (relógio do computador fora, computador revogado): «não sei».
        // Só um «conectado: false» respondido pelo site autoriza oferecer a troca (revisão Astra/Grok, 11/12/2026).
        if (detalhar && origemOAuth && [401, 403].includes(response.status)) return "recusada";
        if (response.status !== 200) return null;
        const body = await response.json();
        if (detalhar && origemOAuth && typeof body?.mesmaAutorizacao !== "boolean" &&
            (typeof body?.arquivos === "boolean" || typeof body?.conectado === "boolean")) return "incompativel";
        // Sites anteriores respondem apenas "conectado" para qualquer escopo.
        if (arquivos && origemOAuth !== undefined) return typeof body?.mesmaAutorizacao === "boolean" ? body.mesmaAutorizacao : null;
        if (arquivos) return typeof body?.arquivos === "boolean" ? body.arquivos : null;
        return typeof body?.conectado === "boolean" ? body.conectado : null;
      })(),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const DEFAULT_TIMING = {
  pairPollMs: 2000,
  maxBrowserOpens: 3,
  // After the last automatic opening, wait quietly (no browser) for a late
  // confirmation or for TCF Raio to be opened from the menu, up to this long.
  pairWaitMs: 24 * 60 * 60_000,
  activePollMs: 5 * 60_000,
  silentPollMs: 60_000,
  requestCheckMs: 1000,
  tickMs: 5000,
  wakeGapMs: 20_000,
  heartbeatMs: 30_000,
  showWindowMinMs: 20_000,
  pongTimeoutMs: 15_000,
  backoffBaseMs: 1000,
  backoffMaxMs: 60_000,
  // Ao ligar o computador a rede costuma demorar: nos primeiros minutos da espera silenciosa a
  // consulta de um convite pendente é mais frequente.
  silentStartPollMs: 10_000,
  silentStartMs: 3 * 60_000,
  // Close code 4001: another computer connected with this same binding.
  replacedMinMs: 60_000,
  maxReplaced: 3,
  requestTimeoutMs: 10_000,
};
// A menu request older than this does not make a later autostart pair.
const REQUEST_MAX_AGE_MS = 10 * 60_000;

export function defaultStatePath(env = process.env, camada = sistema) {
  return camada.pastaEstado(env);
}

export function openWithXdg(url) {
  return sistema.abrirEndereco(url);
}

// Só quem escreveu o agente.pid o apaga: outro agente pode ter gravado o dele por cima.
export async function removeOwnPidFile(pidFile, pid = process.pid) {
  try {
    if ((await readFile(pidFile, "utf8")).trim() !== String(pid)) return false;
    await rm(pidFile, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function openPermissionsProcess({ spawnImpl = spawn, log = console.error, instalacao = false } = {}) {
  const entry = join(dirname(fileURLToPath(import.meta.url)), "desktop.mjs");
  const child = spawnImpl(process.execPath, [entry, "--permissoes"], {
    ...(instalacao && { env: { ...process.env, TCF_INICIO_INSTALADOR: "1" } }),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on?.("error", error => log("Não foi possível abrir as Configurações do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos."));
  child.on?.("exit", code => {
    if (code !== null && code !== 0) log("As Configurações do TCF Raio terminaram com código " + code + ". Abra pelo menu de aplicativos.");
  });
  child.unref?.();
  // Quem chama espera saber se o processo da janela chegou a nascer: falha ao criá-lo (limite de
  // processos, executável ausente) chega pelo evento «error» e é uma abertura que falhou.
  if (typeof child.once !== "function") return;
  const nasceu = new Promise((resolve, reject) => {
    const prazo = setTimeout(resolve, 2000);
    prazo.unref?.();
    child.once("spawn", () => { clearTimeout(prazo); resolve(); });
    child.once("error", error => { clearTimeout(prazo); reject(error); });
  });
  // Quem não espera a resposta (uso antigo) não vira rejeição sem tratamento; o aviso já foi registrado acima.
  nasceu.catch(() => {});
  return nasceu;
}

/** Identifies the login session: autostart asks for a pairing at most once per session. */
export async function loginSession(env = process.env) {
  return sistema.sessaoLogin(env);
}

function defaultOriginFiles() {
  // User installs keep the origin next to the program; the .deb uses /usr/share.
  return sistema.arquivosDeOrigem(dirname(fileURLToPath(import.meta.url)));
}

function validOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password)
    throw Error("Origem HTTPS inválida.");
  return url.origin;
}

function activationOrigin(arg) {
  if (!arg) return;
  const url = new URL(arg);
  if (url.protocol !== "tcfraio:" || url.host !== "vincular" || url.pathname || url.hash)
    throw Error("Link de ativação inválido.");
  return validOrigin(url.searchParams.get("origem"));
}

async function machineTag() {
  // Scoped pseudonymous identifier; reinstallation and VM behavior must be considered in anti-abuse.
  return sistema.marcaMaquina();
}

async function readOrigin(files) {
  for (const file of files) {
    try {
      return validOrigin((await readFile(file, "utf8")).trim());
    } catch {}
  }
}

async function loadConfig(path) {
  try {
    const config = JSON.parse(await readFile(path, "utf8"));
    return config?.origin && config.device && config.privateKey ? config : null;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function validarVinculo(binding, device) {
  const mcp = new URL(binding.resource);
  if (typeof binding.owner !== "string" || !binding.owner || binding.device !== device ||
      mcp.protocol !== "https:" || mcp.username || mcp.password || mcp.search || mcp.hash ||
      mcp.pathname !== "/devices/" + device + "/mcp") throw Error("Vínculo inválido.");
  return mcp;
}

const isBound = (config) => Boolean(config && !config.verification);

/**
 * Runs the agent until it is revoked, stopped or stops waiting for a pairing.
 * Returns "revogado", "encerrado", "pareamento_pendente", "sem_origem",
 * "aguardando_execucao_manual" or "em_uso_em_outro_computador"; a second
 * instance returns "login_aberto", "painel_aberto", "pedido_de_vinculo" or
 * "ja_em_execucao".
 */
export async function runAgent(options = {}) {
  // Sistema sem camada (ou com camada incompleta): o agente não inicia.
  const camada = exigirSistema(options.sistema ?? sistema);
  // The environment first: the state folder and the home folder come from the one injected.
  const env = options.env ?? process.env;
  const {
    argv = [],
    statePath = defaultStatePath(env, camada),
    home = camada.pastaPessoal(env),
    fetch: fetchImpl = globalThis.fetch,
    openBrowser = openWithXdg,
    openPermissions = options.openBrowser ? () => {} : openPermissionsProcess,
    // Vínculo pela janela do TCF Raio: depois de instalar abre a JANELA («Computador não
    // vinculado»), e o navegador só abre quando o dono clica em «Vincular computador» nela.
    // Quem injeta o próprio navegador (testes, uso embutido) fica com o fluxo direto.
    pairingWindow = !options.openBrowser,
    bringWindow = (path) => camada.trazerJanelaParaFrente?.(path) ?? false,
    connect = (url, init) => new WebSocket(url, init),
    originFiles = defaultOriginFiles(),
    hardwareTag = machineTag,
    label = hostname(),
    session = () => loginSession(env),
    log = (...parts) => console.info("TCF Raio:", ...parts),
    signal = new AbortController().signal,
    fileAgentOptions = {},
  } = options;
  // Durante o vínculo, o Windows entrega o endereço ao navegador padrão. Não há
  // procura tardia por um Chrome que possa encobrir o pedido de consentimento.
  const openPairBrowser = options.openBrowser ?? (camada.nome === "windows"
    ? url => camada.abrirEndereco(url, { confirmarPartida: true })
    : camada.abrirNoChrome ?? openBrowser);
  const timing = { ...DEFAULT_TIMING, ...options.timing };
  const inicioDaPartida = Date.now();
  const atualizado = argv.includes("--atualizado");
  const background = atualizado || argv.includes("--segundo-plano");
  const alreadyRunning = argv.includes("--ja-em-execucao");
  const link = argv.find((arg) => arg.startsWith("tcfraio:"));
  let offered;
  try {
    offered = activationOrigin(link);
  } catch {
    log("Link de vinculação inválido; ignorado.");
  }
  let verificacaoWindows;
  if (camada.nome === "windows") {
    verificacaoWindows = { env, signal, prazoPartida: options.prazoPartida ?? camada.prazoVerificacoesPartida?.() };
    await camada.exigirTokenComum(verificacaoWindows);
  }
  await mkdir(statePath, { recursive: true, mode: 0o700 });
  await chmod(statePath, 0o700);
  // Before any key is read or written there: the state folder itself, not a link (or a
  // junction) to somewhere else, and a folder.
  const folder = await lstat(statePath);
  if (folder.isSymbolicLink() || !folder.isDirectory())
    throw Error("A pasta interna do TCF Raio (" + statePath + ") não é uma pasta comum; por segurança o agente não guarda a chave do vínculo nela.");
  if (verificacaoWindows) await camada.protegerEstado(statePath, verificacaoWindows);
  const configPath = join(statePath, "vinculo.json");
  const setAsidePath = configPath + ".revogado";
  const markerPath = join(statePath, "pareamento.json");
  const requestPath = join(statePath, "reabrir-vinculo");
  const windowRequestPath = join(statePath, PEDIDO_VINCULAR);
  const settingsMarkerPath = join(statePath, "configuracoes-abertas");
  // Sessão de login em que a janela já foi mostrada sozinha por causa dos «Primeiros passos» pendentes.
  const firstStepsShownPath = join(statePath, "primeiros-passos-mostrados");
  let windowShownThisRun = false, lastShowWindow = 0;
  // A janela do TCF Raio na tela: a que já existe vem para a frente; sem ela, abre uma.
  async function showWindow(instalacao = false) {
    let naFrente = false;
    try {
      naFrente = Boolean(await bringWindow(statePath));
    } catch {}
    if (!naFrente) {
      try {
        if (instalacao) await openPermissions({ instalacao:true });
        else await openPermissions();
      } catch (error) {
        log("Não foi possível mostrar a janela do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos.");
        return false;
      }
    }
    windowShownThisRun = true;
    return true;
  }
  // Vinculado e ainda sem concluir os «Primeiros passos»: a janela aparece sozinha uma vez por
  // sessão de login (o supervisor que reinicia o agente não a reabre). Concluídos, nunca.
  async function showPendingFirstSteps() {
    if (!pairingWindow || windowShownThisRun) return false;
    if (await stat(join(statePath, PRIMEIROS_PASSOS_FEITOS)).then(() => true, () => false)) return false;
    // Quem já usa pelo ChatGPT (vinculou antes de existir o marcador dos primeiros passos, ou
    // ligou pelo guia do site) não recebe a janela a cada login.
    if (await lerChamadaConcluida(statePath).catch(() => null)) return false;
    let current;
    try {
      current = String((await session()) ?? "");
    } catch {
      current = "";
    }
    current = current.slice(0, 200) || "sem-sessao";
    const shown = await readFile(firstStepsShownPath, "utf8").then((text) => text.trim(), () => null);
    if (shown === current) return false;
    // O marcador antes da janela: uma falha ao abrir não vira tentativa a cada reinício.
    await writeFile(firstStepsShownPath, current + "\n", { mode: 0o600 });
    return showWindow();
  }
  let config = await loadConfig(configPath);
  const provisioned = await readOrigin(originFiles);
  // The same service moved to a new address (ORIGENS_RENOMEADAS): keep the binding, only the
  // address changes. Never the other way round, and only towards the package origin.
  const renamed = (saved) =>
    saved && provisioned && saved.origin !== provisioned && ORIGENS_RENOMEADAS[saved.origin] === provisioned
      ? { ...saved, origin: provisioned }
      : saved;
  if (config && renamed(config) !== config) {
    log("O serviço mudou de endereço (" + config.origin + " → " + provisioned + "); o vínculo deste computador continua o mesmo.");
    config = renamed(config);
    await storeJson(configPath, config);
  }
  // The service comes only from the package or from the existing binding: a
  // tcfraio:// link never chooses it, so a web page cannot redirect the agent.
  if (offered && offered !== provisioned && offered !== config?.origin)
    log("O link aponta para outro serviço (" + offered + ") e foi ignorado.");
  // With a package origin, a binding made with another service is never used again
  // (nor restored): it is set aside and this computer pairs with the package origin.
  const foreign = (saved) => Boolean(provisioned && saved && saved.origin !== provisioned);
  const pause = (ms) => sleep(Math.max(0, ms), undefined, { signal }).catch(() => {});
  const backoff = (attempt) =>
    Math.min(timing.backoffMaxMs, timing.backoffBaseMs * 2 ** Math.min(attempt, 6)) *
    (0.8 + Math.random() * 0.4);
  const send = (request) =>
    fetchImpl(request, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(timing.requestTimeoutMs)]),
    });

  async function openPanel(bound) {
    // Device-signed login: the browser reopens the paired account, even without a cookie.
    try {
      openBrowser(
        await deviceLoginUrl({
          origin: bound.origin,
          device: bound.device,
          privateKey: await importJWK(bound.privateKey, "EdDSA"),
        }),
      );
      return "login_aberto";
    } catch (error) {
      log("Não foi possível assinar a entrada no painel (" + (error?.message ?? error) + ").");
      openBrowser(bound.origin + "/painel");
      return "painel_aberto";
    }
  }

  if (alreadyRunning) {
    // Another instance holds the lock; the session autostart duplicate just leaves.
    if (background) return "ja_em_execucao";
    if (isBound(config) && !foreign(config)) {
      // Já rodando: o ícone do menu mostra a janela do TCF Raio (como no Windows), não outra aba do site.
      if (pairingWindow && (await showWindow())) return "janela_aberta";
      return openPanel(config);
    }
    if (config?.verification && !foreign(config)) {
      // The running agent waits for a confirmation: it opens the browser again.
      await writeFile(requestPath, "", { mode: 0o600 });
      log("O agente em execução vai abrir o navegador para confirmar o vínculo.");
      return "pedido_de_vinculo";
    }
    if (!provisioned) {
      log("O agente já está em execução.");
      return "sem_origem";
    }
    openBrowser(provisioned + "/painel");
    return "painel_aberto";
  }

  async function readMarker() {
    try {
      return JSON.parse(await readFile(markerPath, "utf8"));
    } catch {
      return null;
    }
  }

  // `oferecido`: a tela do vínculo (janela ou navegador) chegou a ser mostrada. Só então o início
  // automático das próximas sessões fica em silêncio; uma tentativa que caiu antes disso é refeita.
  async function writeMarker(revoked, oferecido = false) {
    await storeJson(markerPath, {
      revogado: revoked,
      oferecido,
      sessao: await session(),
      data: new Date().toISOString(),
    });
  }

  // A tela do vínculo já foi mostrada alguma vez? Marcador de versão anterior (sem o campo): com
  // convite guardado em vinculo.json, a tela foi mostrada.
  const foiOferecido = (marker) => Boolean(marker && (marker.oferecido ?? Boolean(config?.verification)));

  // Consumes the request left by TCF Raio opened from the menu (second instance).
  async function takeRequest(maxAgeMs = Infinity, path = requestPath) {
    try {
      const { mtimeMs } = await stat(path);
      await unlink(path);
      return Date.now() - mtimeMs <= maxAgeMs;
    } catch {
      return false;
    }
  }

  async function forget(reason) {
    await rm(configPath, { force: true });
    await writeMarker(true);
    log(reason + " O vínculo local foi apagado; para vincular de novo, abra o TCF Raio pelo menu.");
    return "revogado";
  }

  async function setAside(reason) {
    // The key is kept: if the service database is restored, the same key reconnects.
    await rename(configPath, setAsidePath).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await writeMarker(true);
    log(reason + " A chave foi guardada em vinculo.json.revogado; para vincular de novo, abra o TCF Raio pelo menu.");
    return "revogado";
  }

  async function startPairing(origin) {
    const keys = await generateKeyPair("EdDSA", { extractable: true });
    const pair = await requestPairing({
      origin,
      keys,
      label: (label || camada.descricao?.().nome || "Linux").slice(0, 80),
      hardwareHash: await hardwareTag(),
      // Para o painel mostrar o sistema certo (linux, windows, mac).
      sistema: ["linux", "windows", "mac"].includes(camada.nome) ? camada.nome : undefined,
      send,
    });
    const pending = {
      origin,
      device: pair.device,
      publicKey: await exportJWK(keys.publicKey),
      privateKey: await exportJWK(keys.privateKey),
      verification: pair.verification_uri,
      ...(pair.short_code ? { shortCode: pair.short_code } : {}),
      expires: Date.now() + Number(pair.expires_in) * 1000,
    };
    await storeJson(configPath, pending);
    return pending;
  }

  // Asks the service whether the pending ticket was confirmed; on success the binding is final.
  // `emSilencio`: confirmação encontrada ao ligar o computador — vincula e conecta sem mostrar nada.
  async function confirmedBinding({ emSilencio = false } = {}) {
    const binding = await getPairedDevice({
      origin: config.origin,
      device: config.device,
      keys: { privateKey: await importJWK(config.privateKey, "EdDSA") },
      send,
    });
    // Nem uma resposta 200 de outra instalação pode liberar a interface local.
    validarVinculo(binding, config.device);
    const confirmado = { ...config };
    delete confirmado.verification;
    delete confirmado.expires;
    delete confirmado.shortCode;
    delete confirmado.claim;
    delete confirmado.pairState;
    delete confirmado.pairMessage;
    await storeJson(configPath, confirmado);
    config = confirmado;
    // Um clique no menu que chegou durante a consulta silenciosa vale: a janela aparece como sempre.
    // Esse clique mostra a janela mesmo que as Configurações já tenham sido abertas num vínculo anterior.
    const pedidoDoMenu = emSilencio && (await takeRequest(REQUEST_MAX_AGE_MS));
    if (pedidoDoMenu) emSilencio = false;
    for (const path of [markerPath, setAsidePath, requestPath]) await rm(path, { force: true });
    log("Computador vinculado.");
    const alreadyOpened = !pedidoDoMenu && (emSilencio || await stat(settingsMarkerPath).then(() => true, () => false));
    if (!alreadyOpened) {
      await writeFile(settingsMarkerPath, new Date().toISOString() + "\n", { mode: 0o600 });
      windowShownThisRun = true;
      // Pela janela: ela já está aberta e passa sozinha para os «Primeiros passos»; basta vir
      // para a frente. Sem janela nossa aberta (o dono fechou, ou o sistema não sabe), abre uma.
      let naFrente = false;
      if (pairingWindow) {
        try {
          naFrente = Boolean(await bringWindow(statePath));
        } catch {}
      }
      if (!naFrente && !janelaDaAtualizacao) {
        try {
          await openPermissions();
        } catch (error) {
          log("Não foi possível mostrar a janela do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos.");
        }
      }
    }
    return binding;
  }

  // `silencioso`: início automático com um vínculo já oferecido e ainda não confirmado. A espera é
  // a mesma (consulta o serviço, atende a decisão e os botões da janela, o pedido do menu), mas
  // nada aparece sozinho na tela; um pedido do menu ou da janela encerra o silêncio.
  async function pair(origin, { silencioso = false, pedido = false } = {}) {
    const confirmar = () => confirmedBinding({ emSilencio: silencioso });
    // Uma oferta já mostrada antes continua valendo: entrar de novo aqui não a apaga. Um computador
    // desvinculado só deixa de estar «revogado» quando a tela do vínculo aparece (show()): um pedido
    // do menu que caiu antes disso não faz o próximo início automático abrir janela.
    const anterior = await readMarker();
    if (!anterior?.revogado) await writeMarker(false, foiOferecido(anterior));
    // Retoma também uma confirmação gravada pela versão E1, antes deste marcador.
    if (config?.pairMessage === "Confirmando o vínculo…" && !config.pairState) {
      config.pairState = "confirming";
      await storeJson(configPath, config);
    }
    let aproveitarJanela = janelaDaAtualizacao;
    // Em silêncio a tela conta como já mostrada: nem janela, nem navegador, nem convite novo.
    let opened = silencioso ? timing.maxBrowserOpens : 0,
      openedAt = 0,
      lastPoll = 0,
      failures = 0,
      deadline = Date.now() + timing.pairWaitMs;
    // Pela janela: o dono clicou em «Vincular computador» e o navegador ainda não foi aberto.
    let renovarSemAbrir = false;
    let wantBrowser = false, wantCode = false, vencidoSemVinculo = false;
    const emSilencioDesde = Date.now();
    const esperaSilenciosa = () =>
      Date.now() - emSilencioDesde <= timing.silentStartMs ? Math.min(timing.silentPollMs, timing.silentStartPollMs) : timing.silentPollMs;
    if (silencioso) {
      // Cliques da janela gravados antes desta partida (computador desligado em seguida) não valem
      // ao religar: só os desta execução abrem o navegador.
      for (const path of [windowRequestPath, join(statePath, PEDIDO_LIGAR_COMPUTADOR)]) {
        const antigo = await stat(path).then(({ mtimeMs }) => mtimeMs < inicioDaPartida, () => false);
        if (antigo) await rm(path, { force: true });
      }
    }
    // A tela do vínculo apareceu nesta partida: janela aberta com sucesso (ou a da atualização,
    // aproveitada) ou navegador aberto. Renovar o convite sem mostrar nada não conta.
    let telaMostrada = false;
    const show = async () => {
      const resultado = await mostrar();
      if (telaMostrada) await writeMarker(false, true).catch(() => {});
      return resultado;
    };
    const mostrar = async () => {
      opened++;
      lastPoll = 0;
      if (!pairingWindow) {
        openedAt = Date.now();
        telaMostrada = true;
        return openBrowser(config.verification);
      }
      // A janela abre uma vez (e de novo quando o menu pede); renovar o bilhete não a reabre.
      // Quando já existe janela do TCF Raio aberta (ex.: partida manual pela janela), traz para a frente.
      if (aproveitarJanela) { aproveitarJanela = false; telaMostrada = true; return; }
      if (opened === 1) {
        const abriu = await showWindow(camada.nome === "windows" && argv.includes("--instalacao") && !config?.claim && Boolean(config?.shortCode));
        if (abriu) telaMostrada = true;
        return abriu;
      }
    };
    // Aberto pela pessoa (ícone/menu, inclusive um clique consumido durante a partida) com o convite vencido: nada
    // abaixo mostra a tela (a espera fica calada), então a janela aparece aqui — lá ela gera outro código. É o mesmo
    // que o pedido do menu faz durante a espera silenciosa logo abaixo.
    // Um pedido que veio da própria janela («Ligar este computador», «Vincular») mostra que ela já está aberta.
    // Só um pedido RECENTE (o mesmo limite dos pedidos do menu): um arquivo velho que sobrou no disco não prova janela
    // aberta nenhuma e não pode esconder a janela no clique do ícone.
    const recente = (path) => stat(path).then(({ mtimeMs }) => Date.now() - mtimeMs <= REQUEST_MAX_AGE_MS, () => false);
    const daJanela = async () => (await recente(windowRequestPath)) || (await recente(join(statePath, PEDIDO_LIGAR_COMPUTADOR)));
    if (pedido && pairingWindow && config?.pairState === "expired" && !(await daJanela())) await showWindow();
    while (!signal.aborted && Date.now() < deadline) {
      if (await takeRequest()) {
        // Opened from the menu: show the confirmation again and restart the wait.
        // Com o pedido expirado nada mais abaixo mostra a tela: o menu mostra a janela (lá a pessoa
        // gera outro código).
        // Vale com ou sem silêncio: a espera não silenciosa com o convite vencido também fica calada (achado 3; Mac
        // do GitHub, cenário d0, 16/12) — sem isto, o ícone não mostrava nada.
        if (pairingWindow && config?.pairState === "expired") await showWindow();
        silencioso = false;
        aproveitarJanela = false;
        opened = 0;
        deadline = Date.now() + timing.pairWaitMs;
      }
      if (pairingWindow && (await takeRequest(REQUEST_MAX_AGE_MS, windowRequestPath))) {
        if (config?.claim && config.expires > Date.now()) continue;
        wantBrowser = true;
        silencioso = false;
        deadline = Date.now() + timing.pairWaitMs;
        // Um bilhete vencido é renovado para este clique, sem reabrir a janela.
        if (opened >= timing.maxBrowserOpens) opened = 1;
      }
      const renovar = camada.nome === "windows" && pairingWindow && await takeRequest(REQUEST_MAX_AGE_MS, join(statePath,"renovar-para-aba"));
      if (pairingWindow && (renovar || await takeRequest(REQUEST_MAX_AGE_MS, join(statePath, PEDIDO_LIGAR_COMPUTADOR)))) {
        renovarSemAbrir = renovar;
        // Só um sinal local: nenhum endereço ou código fornecido pela janela é usado.
        if (config?.pairState !== "confirming" && (!config?.claim || config.expires <= Date.now())) {
          wantBrowser = false;
          wantCode = true;
          silencioso = false;
          deadline = Date.now() + timing.pairWaitMs;
          // Cancelar consome o código. O próximo clique precisa de outro pedido.
          if (config?.pairState === "cancelled") config.expires = 0;
        }
      }
      // Uma resposta perdida não autoriza trocar a identidade. Nem o vencimento nem
      // um clique atrasado podem abandonar o Permitir enviado com esta chave.
      if (config?.pairState === "confirming") {
        wantBrowser = wantCode = false;
        if (opened === 0) await show();
        try {
          return { binding: await confirmar() };
        } catch (error) {
          if (error.status === 404 && error.code === "not_paired") {
            try {
              const pending = await getPairingClaim({ origin: config.origin, device: config.device,
                keys: { privateKey: await importJWK(config.privateKey, "EdDSA") }, send });
              // O serviço confirma que a mesma decisão ainda pode ser feita.
              if (pending.claim && pending.claim.id !== config.claim?.id) {
                // A tentativa mudou durante a reconciliação. A decisão anterior não vale.
                config.claim = pending.claim;
                delete config.shortCode;
                delete config.pairState;
                config.pairMessage = "O pedido mudou. Confira novamente a conta e os quatro dígitos.";
                await storeJson(configPath, config);
                if (pairingWindow && !silencioso) await showWindow();
              } else if (config.claim && pending.claim?.id === config.claim.id) {
                delete config.pairState;
                config.pairMessage = "A confirmação não chegou. Confira a conta e clique em Permitir novamente.";
                await storeJson(configPath, config);
              }
            } catch (pendingError) {
              if (pendingError.status === 410 && pendingError.code === "expired_ticket") {
                // O bilhete pode ter sido consumido entre as duas consultas. Só
                // liberar outro código após reconfirmar com a identidade original.
                try {
                  return { binding: await confirmar() };
                } catch (statusError) {
                  if (statusError.status === 404 && statusError.code === "not_paired") {
                    delete config.claim;
                    delete config.shortCode;
                    config.expires = 0;
                    config.pairState = "expired";
                    config.pairMessage = "Este pedido expirou sem concluir o vínculo. Clique em Gerar novo código.";
                    await storeJson(configPath, config);
                  }
                  // Sem resposta definitiva, continuar confirmando com a mesma chave.
                }
              }
            }
          }
        }
        await pause(Math.min(timing.pairPollMs, timing.requestCheckMs));
        continue;
      }
      const pending =
        config?.verification && config.origin === origin && config.expires > Date.now();
      if (!pending) {
        if ((opened >= timing.maxBrowserOpens && !wantCode) || (config?.pairState === "expired" && !wantCode && !wantBrowser)) {
          // Quiet: no browser and no network until the menu asks again or the wait ends.
          // Em silêncio, um convite vencido pode ter sido confirmado antes de vencer: a consulta
          // continua, espaçada, com a mesma chave.
          if (silencioso && !vencidoSemVinculo && config?.verification && Date.now() - lastPoll >= esperaSilenciosa()) {
            lastPoll = Date.now();
            try {
              return { binding: await confirmar() };
            } catch (error) {
              // Resposta definitiva do serviço (404 not_paired): este convite vencido não foi
              // confirmado. Para de consultar. Qualquer outra falha é passageira.
              if (error?.status === 404 && error.code === "not_paired") vencidoSemVinculo = true;
            }
          }
          await pause(Math.min(timing.requestCheckMs, deadline - Date.now()));
          continue;
        }
        try {
          // Reconciliar a chave anterior antes de qualquer renovação, inclusive legado.
          if (config?.verification) {
            try {
              return { binding: await confirmar() };
            } catch (error) {
              if (error.status !== 404 || error.code !== "not_paired") throw error;
            }
          }
          config = await startPairing(origin);
          failures = 0;
        } catch (error) {
          log("Não foi possível pedir o vínculo (" + error.message + "); nova tentativa em instantes.");
          await pause(Math.min(backoff(failures++), deadline - Date.now()));
          continue;
        }
        await show();
        log(pairingWindow && camada.nome === "windows" ? "Volte à aba de instalação e clique em Vincular este computador." : pairingWindow ? "Clique em Ligar este computador na janela do TCF Raio." : "Confirme o vínculo deste computador no navegador.");
      } else if (opened === 0) {
        await show();
      }
      if (wantBrowser && config?.verification && config.expires > Date.now()) {
        wantBrowser = false;
        openedAt = Date.now();
        lastPoll = 0;
        openBrowser(config.verification);
      }
      if (wantCode && config?.verification && config.expires > Date.now()) {
        wantCode = false;
        openedAt = Date.now();
        lastPoll = 0;
        if (renovarSemAbrir) {
          renovarSemAbrir = false;
          config.pairMessage = "Na aba de instalação, clique em Vincular este computador.";
        } else try {
          // A origem vem do pacote/vínculo local. O código nunca vai em path ou query.
          const hasCode = typeof config.shortCode === "string" && /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(config.shortCode) && config.shortCode.length === 9;
          if (await openPairBrowser(hasCode ? config.origin + "/painel#vincular=" + config.shortCode : config.verification) === false)
            throw Error("Navegador indisponível.");
          config.pairMessage = hasCode
            ? 'Abrimos o site no seu navegador. Lá, clique em "Sim, ligar este computador". Aguarde o pedido nesta janela.'
            : 'Abrimos o site no seu navegador. Entre com seu e-mail e siga as instruções.';
        } catch {
          config.pairMessage = "Não foi possível abrir o navegador. Tente de novo ou use o código abaixo no painel.";
        }
        await storeJson(configPath, config);
      }
      // A janela grava apenas a decisão exibida; a chave fica no agente. Um clique
      // atrasado de outro pedido ou de outra conta nunca ganha uma assinatura.
      const decisionPath = join(statePath, PEDIDO_DECISAO_VINCULO);
      let decision;
      try {
        decision = JSON.parse(await readFile(decisionPath, "utf8"));
      } catch {}
      if (decision) {
        await rm(decisionPath, { force: true });
        if (decision.device === config.device && decision.claim === config.claim?.id && ["allow", "cancel"].includes(decision.action)) {
          try {
            if (decision.action === "allow") {
              config.pairState = "confirming";
              config.pairMessage = "Confirmando o vínculo…";
              await storeJson(configPath, config);
            }
            await decidePairingClaim({ origin: config.origin, device: config.device,
              keys: { privateKey: await importJWK(config.privateKey, "EdDSA") }, send,
              claim: decision.claim, action: decision.action });
            delete config.claim;
            delete config.shortCode;
            config.pairState = decision.action === "allow" ? "confirming" : "cancelled";
            config.pairMessage = decision.action === "cancel" ? "Pedido cancelado. Clique em Gerar novo código para tentar de novo." : "Confirmando o vínculo…";
          } catch (error) {
            if (error.status >= 400 && error.status < 500 && error.status !== 410) delete config.pairState;
            config.pairMessage = config.pairState === "confirming" ? "Confirmando o vínculo… Aguarde a conexão voltar."
              : error.code === "device_limit" ? "Sua conta atingiu o limite de computadores. Revogue um no painel e tente de novo."
              : error.code === "paid_hardware_conflict" ? "Este computador já foi usado em outra conta. Entre na conta original ou fale com o suporte."
              : "Não foi possível confirmar. Tente de novo ou use Outro jeito de ligar.";
          }
          await storeJson(configPath, config);
          lastPoll = 0;
        }
      }
      // Com código visível, a consulta é frequente mesmo sem abrir uma aba.
      const every =
        config.shortCode || config.claim || Date.now() - openedAt <= timing.activePollMs ? timing.pairPollMs
          : silencioso ? esperaSilenciosa() : timing.silentPollMs;
      if (Date.now() - lastPoll >= every) {
        lastPoll = Date.now();
        try {
          return { binding: await confirmar() };
        } catch {
          // O status antigo só retorna um vínculo concluído. A reivindicação é
          // consultada separadamente e nunca é tratada como computador vinculado.
          if (config.pairState !== "confirming" && (config.shortCode || config.claim)) {
            try {
              const pending = await getPairingClaim({ origin: config.origin, device: config.device,
                keys: { privateKey: await importJWK(config.privateKey, "EdDSA") }, send });
              if (JSON.stringify(config.claim) !== JSON.stringify(pending.claim)) {
                // A reivindicação já consumiu o código. Se Cancelar chegou ao serviço,
                // mas a resposta se perdeu, a consulta não pode ressuscitar esse código.
                delete config.shortCode;
                if (pending.claim) {
                  config.claim = pending.claim;
                  delete config.pairMessage;
                } else {
                  delete config.claim;
                  config.pairState = "cancelled";
                  config.pairMessage = "Pedido cancelado. Clique em Gerar novo código para tentar de novo.";
                }
                await storeJson(configPath, config);
                if (pending.claim && pairingWindow) {
                  // Persistir antes de mostrar: a janela deve ler exatamente esta conta/conferência.
                  let naFrente = false;
                  try { naFrente = Boolean(await bringWindow(statePath)); } catch {}
                  if (!naFrente) {
                    try { await openPermissions(); }
                    catch (error) { log("Não foi possível mostrar a janela do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos."); }
                  }
                }
              }
            } catch (erro) {
              if (erro.status === 410 && erro.code === "expired_ticket") {
                // Uma aprovação pode ter corrido com esta leitura. A chave é mantida
                // para a reconciliação de /pair/status antes de aceitar uma renovação.
                delete config.claim;
                delete config.shortCode;
                config.pairState = "expired";
                config.expires = 0;
                config.pairMessage = "Pedido vencido. Clique em Gerar novo código.";
                await storeJson(configPath, config);
              }
            }
          }
        }
      }
      await pause(Math.min(timing.pairPollMs, timing.requestCheckMs));
    }
    if (signal.aborted) return "encerrado";
    log("Vínculo não confirmado; para tentar de novo, abra o TCF Raio pelo menu.");
    return "pareamento_pendente";
  }

  // Real outcome of a change that ran past its time limit: goes out on the connection
  // that is open when it finishes (or the next one), with the same operation id.
  let liveSocket = null;
  const lateAcks = [];
  function sendLate(ack) {
    if (liveSocket?.readyState === WebSocket.OPEN && !signal.aborted) {
      try {
        liveSocket.send(JSON.stringify(ack));
        return;
      } catch {}
    }
    lateAcks.push(ack);
    if (lateAcks.length > 100) lateAcks.shift();
  }

  function serve(socket, handle) {
    return new Promise((resolve) => {
      let opened = false,
        lastSeen = Date.now(),
        lastPing = Date.now(),
        lastTick = Date.now();
      const stop = () => socket.terminate();
      const timer = setInterval(() => {
        const now = Date.now();
        // A long gap between ticks means the computer was suspended: reconnect at once.
        if (now - lastTick > timing.wakeGapMs) return stop();
        lastTick = now;
        if (!opened) return;
        if (now - lastSeen > timing.heartbeatMs + timing.pongTimeoutMs) return stop();
        if (now - lastPing >= timing.heartbeatMs) {
          lastPing = now;
          try {
            socket.send("ping");
          } catch {}
        }
      }, timing.tickMs);
      signal.addEventListener("abort", stop, { once: true });
      const active = () => socket.readyState === WebSocket.OPEN && !signal.aborted;
      socket.on("open", () => {
        opened = true;
        lastSeen = lastPing = Date.now();
        liveSocket = socket;
        log("Conectado.");
        for (const ack of lateAcks.splice(0)) sendLate(ack);
      });
      async function receive(raw, isBinary) {
        lastSeen = Date.now();
        if (isBinary) return;
        const text = String(raw);
        if (text === "pong") return;
        let message;
        try {
          message = JSON.parse(text);
        } catch {
          return;
        }
        if (message?.type === "show_window") {
          // Pedido do painel («Abrir o TCF Raio neste computador»): só o tipo conta, nenhum dado
          // da mensagem é lido; no máximo uma vez a cada showWindowMinMs.
          if (Date.now() - lastShowWindow < timing.showWindowMinMs) return;
          lastShowWindow = Date.now();
          // O painel só mostra o botão para quem ainda não ligou ao ChatGPT: a janela volta aos
          // «Primeiros passos» mesmo para quem tinha clicado em «Fazer isso depois».
          if (!(await lerChamadaConcluida(statePath).catch(() => null))) await rm(join(statePath, PRIMEIROS_PASSOS_FEITOS), { force: true }).catch(() => {});
          await showWindow();
          return;
        }
        if (message?.type === "quota_reached") {
          log("Franquia de ações atingida (" + message.used + "/" + message.limit + ")." +
            (message.upgradeUrl ? " Gerencie o plano em " + message.upgradeUrl : ""));
          return;
        }
        const ack = await handle(message, active, sendLate);
        if (ack && active()) socket.send(JSON.stringify(ack));
      }
      socket.on("message", (raw, isBinary) => {
        receive(raw, isBinary).catch((error) => log("Falha ao responder a uma ação:", error?.message ?? error));
      });
      socket.on("error", () => {});
      socket.on("close", (code) => {
        if (liveSocket === socket) liveSocket = null;
        clearInterval(timer);
        signal.removeEventListener("abort", stop);
        resolve({ code, opened });
      });
    });
  }

  async function connectionLoop(binding) {
    const keys = { privateKey: await importJWK(config.privateKey, "EdDSA") };
    const conexaoDoComputador = origemOAuth =>
      conexaoChatGPTDesteComputador({ arquivos: true, origemOAuth, detalhar: true, origin: config.origin, device: config.device, privateKey: keys.privateKey, fetch: fetchImpl });
    const consultas = await consultasDoAgente(statePath,
      () => !signal.aborted && liveSocket?.readyState === WebSocket.OPEN ? liveSocket : null, conexaoDoComputador);
    const handle = await createFileAgent({
      statePath,
      home,
      env,
      sistema: camada,
      ...fileAgentOptions,
      browser: {
        version: VERSION,
        navegadorPollMs: timing.requestCheckMs,
        // Não retomar uma solicitação de Chrome de antes da confirmação ou de outro aparelho.
        pedidoAtual: async raw => {
          try {
            const enviado = Date.parse(JSON.parse(raw).data);
            const atual = await loadConfig(configPath);
            return isBound(atual) && atual.device === config.device && atual.origin === config.origin &&
              enviado >= Math.floor((await stat(configPath)).mtimeMs);
          } catch { return false; }
        },
        // A mensagem seguinte do ChatGPT continua na aba da anterior, mesmo com o componente reiniciado
        // entre elas; a chave é deste vínculo (aparelho novo a cada vínculo), então outra conta não herda.
        continuidade: () => chaveDeContinuidade(config?.origin, config?.device),
        ...fileAgentOptions.browser,
      },
    });
    // The browser component is a child process: it ends with the agent.
    signal.addEventListener("abort", () => handle.close(), { once: true });
    const timerConsulta = timing.requestCheckMs > 0 ? setInterval(consultas.verificar, timing.requestCheckMs) : null;
    timerConsulta?.unref();
    let retry = 0,
      replaced = 0;
    try {
      while (!signal.aborted) {
        let outcome = null;
        try {
          binding ??= await getPairedDevice({
            origin: config.origin,
            device: config.device,
            keys,
            send,
          });
          const mcp = validarVinculo(binding, config.device);
          mcp.pathname = mcp.pathname.replace(/mcp$/, "bridge");
          const proof = await new SignJWT({ device: config.device, scope: "device:connect" })
            .setProtectedHeader({ alg: "EdDSA" })
            .setIssuer(config.device)
            .setSubject(binding.owner)
            .setAudience(mcp.href)
            .setJti(randomUUID())
            .setIssuedAt()
            .setExpirationTime("2m")
            .sign(keys.privateKey);
          if (signal.aborted) break;
          mcp.protocol = "wss:";
          const socket = connect(mcp.href, {
            // A versão vai junto: o relay pode exigir uma versão mínima (MIN_AGENT_VERSION).
            // O programa anuncia que sabe aplicar a restrição «só arquivos» da porta pública do relay.
            headers: { Authorization: "Bearer " + proof, "X-TCF-Agent-Version": VERSION, "X-TCF-Agent-OS": camada.nome, "X-TCF-Agent-Restricao": RESTRICAO_ARQUIVOS },
            handshakeTimeout: 10_000,
            perMessageDeflate: false,
            maxPayload: 1024 * 1024,
          });
          outcome = await serve(socket, handle);
          if (outcome.code === 4003) {
            await handle.revoke();
            return forget("O aparelho foi revogado no painel.");
          }
          if (outcome.code === 4001 && ++replaced >= timing.maxReplaced) {
            log(
              "Este vínculo está em uso em outro computador: a conexão foi substituída " +
                replaced +
                " vezes seguidas. O agente foi encerrado aqui; revogue o outro computador no painel ou abra o TCF Raio pelo menu para tentar de novo.",
            );
            return "em_uso_em_outro_computador";
          }
          if (outcome.code !== 4001) replaced = 0;
          if (!signal.aborted)
            log(
              outcome.code === 4001
                ? "Conexão substituída por outro computador com o mesmo vínculo; nova tentativa em " +
                  Math.round(timing.replacedMinMs / 1000) +
                  " s ou mais."
                : "Conexão encerrada (" + outcome.code + "); reconectando.",
            );
        } catch (error) {
          if (error?.status === 404 && error?.code === "not_paired") {
            await handle.revoke();
            return setAside("O serviço informou que este aparelho não está mais vinculado.");
          }
          replaced = 0;
          log("Sem conexão (" + (error?.message ?? error) + "); nova tentativa.");
        }
        // A connection that opened proves the binding: reuse it. A refused handshake
        // (for example, revoked while offline) asks the service again.
        if (!outcome?.opened) binding = null;
        if (signal.aborted) break;
        if (outcome?.opened) retry = 0;
        const wait = backoff(retry++);
        await pause(outcome?.code === 4001 ? Math.max(timing.replacedMinMs, wait) : wait);
      }
      return "encerrado";
    } finally {
      clearInterval(timerConsulta);
      consultas.fechar();
      if (camada.nome === "windows") await handle.close();
    }
  }

  // Owner of the lock: a menu request left while this agent was restarting counts as manual.
  const requested = await takeRequest(REQUEST_MAX_AGE_MS);
  const janelaDaAtualizacao = atualizado && await showWindow();
  let binding = null;
  if (foreign(config)) {
    await rename(configPath, configPath + ".outro-servico");
    log(
      "O vínculo deste computador era com outro serviço (" + config.origin + "), e o pacote instalado usa " +
        provisioned + ". A chave antiga foi guardada em vinculo.json.outro-servico e não será usada; este computador será vinculado de novo.",
    );
    config = null;
  }
  if (!config) {
    // After not_paired the key was set aside: if the service knows it again
    // (for example, after a database restore), reconnect with it.
    const previous = renamed(await loadConfig(setAsidePath));
    if (isBound(previous) && !foreign(previous)) {
      try {
        binding = await getPairedDevice({
          origin: previous.origin,
          device: previous.device,
          keys: { privateKey: await importJWK(previous.privateKey, "EdDSA") },
          send,
        });
        validarVinculo(binding, previous.device);
        await rename(setAsidePath, configPath);
        await rm(markerPath, { force: true });
        config = previous;
        log("O serviço voltou a reconhecer este computador; o vínculo anterior foi restaurado.");
      } catch {
        binding = null;
      }
    }
  } else if (config.verification) {
    // A ticket confirmed while no agent was waiting (crash, logout) still binds this computer.
    // Found when the computer is turned on (autostart, no menu request): bound without any window.
    // Sem resposta do serviço (rede ainda subindo depois de ligar) a espera de pair(), em silêncio,
    // continua consultando com a mesma chave e atende menu, botões e decisão da janela.
    try {
      binding = await confirmedBinding({ emSilencio: background && !atualizado && !requested });
    } catch {
      binding = null;
    }
  }
  if (isBound(config)) {
    if (!background && !link) await openPanel(config);
    // Ao ligar o computador (início automático) nenhuma janela abre sozinha: os «Primeiros passos»
    // pendentes esperam a pessoa abrir o TCF Raio pelo menu. Instalação e atualização mostram a janela
    // por conta própria (janelaDaAtualizacao, pair()).
    // Um pedido do menu que esta partida consumiu conta como abertura pelo menu.
    if (!background || requested) await showPendingFirstSteps().catch(() => {});
    return connectionLoop(binding);
  }
  const origin = provisioned ?? config?.origin;
  if (!origin) {
    log("Nenhum serviço definido: reinstale o TCF Raio com o pacote oficial.");
    return "sem_origem";
  }
  let pedidoNaPartida = false;
  if (background && !requested) {
    // Autostart pairs on the first run after installing (the installer removes the marker);
    // after a revocation, or once a pairing was already offered on screen and left unconfirmed —
    // in this login session or in an earlier one — only the menu pairs: turning the computer on
    // never opens a window by itself. An attempt that stopped before anything was shown (no
    // network, crash) is made again. An update (--atualizado) already shows its window, so there
    // an unconfirmed pairing from an earlier session is offered again.
    const marker = await readMarker();
    const oferecido = foiOferecido(marker);
    // Um clique no menu que chegou durante a espera acima ainda vale: conta como pedido manual.
    if (marker && (marker.revogado || (oferecido && (!atualizado || marker.sessao === (await session())))) && !(pedidoNaPartida = await takeRequest(REQUEST_MAX_AGE_MS))) {
      if (marker.revogado) {
        log("Este computador foi desvinculado; para vincular de novo, abra o TCF Raio pelo menu.");
        return "aguardando_execucao_manual";
      }
      // Já oferecido e ainda não confirmado: o agente segue esperando a confirmação como antes,
      // só que sem mostrar nada sozinho.
      log("Vínculo ainda não confirmado; o TCF Raio espera em silêncio. Para ver a tela, abra o TCF Raio pelo menu.");
      const emEspera = await pair(origin, { silencioso: true });
      if (typeof emEspera === "string") return emEspera;
      return connectionLoop(emEspera.binding);
    }
  }
  // Partida manual, ou início automático com um clique do menu já recebido: é a pessoa pedindo a janela.
  const paired = await pair(origin, { pedido: !background || requested || pedidoNaPartida });
  if (typeof paired === "string") return paired;
  return connectionLoop(paired.binding);
}
