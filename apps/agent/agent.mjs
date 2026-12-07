// Agente TCF Raio sem janelas: vincula uma vez pelo navegador e depois fica em
// segundo plano, reconectando sozinho, até ser revogado no painel.
import { RESTRICAO_ARQUIVOS } from "../../packages/protocol/publico.mjs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { deviceLoginUrl, getPairedDevice, requestPairing, getPairingClaim, decidePairingClaim, PEDIDO_DECISAO_VINCULO } from "./pair.mjs";
import { createFileAgent, storeJson } from "./files.mjs";
import { PEDIDO_VINCULAR, PEDIDO_LIGAR_COMPUTADOR } from "./configurador.mjs";
import { exigirSistema, sistema } from "./sistema/index.mjs";
import { MCP_URL, ORIGENS_RENOMEADAS } from "../../packages/protocol/conexao.mjs";

export const VERSION = "0.4.11";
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
  pongTimeoutMs: 15_000,
  backoffBaseMs: 1000,
  backoffMaxMs: 60_000,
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

export function openPermissionsProcess({ spawnImpl = spawn, log = console.error } = {}) {
  const entry = join(dirname(fileURLToPath(import.meta.url)), "desktop.mjs");
  const child = spawnImpl(process.execPath, [entry, "--permissoes"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on?.("error", error => log("Não foi possível abrir as Configurações do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos."));
  child.on?.("exit", code => {
    if (code !== null && code !== 0) log("As Configurações do TCF Raio terminaram com código " + code + ". Abra pelo menu de aplicativos.");
  });
  child.unref?.();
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
  const timing = { ...DEFAULT_TIMING, ...options.timing };
  const background = argv.includes("--segundo-plano");
  const alreadyRunning = argv.includes("--ja-em-execucao");
  const link = argv.find((arg) => arg.startsWith("tcfraio:"));
  let offered;
  try {
    offered = activationOrigin(link);
  } catch {
    log("Link de vinculação inválido; ignorado.");
  }
  if (camada.nome === "windows") await camada.exigirTokenComum({ env });
  await mkdir(statePath, { recursive: true, mode: 0o700 });
  await chmod(statePath, 0o700);
  // Before any key is read or written there: the state folder itself, not a link (or a
  // junction) to somewhere else, and a folder.
  const folder = await lstat(statePath);
  if (folder.isSymbolicLink() || !folder.isDirectory())
    throw Error("A pasta interna do TCF Raio (" + statePath + ") não é uma pasta comum; por segurança o agente não guarda a chave do vínculo nela.");
  if (camada.nome === "windows") await camada.protegerEstado(statePath, { env });
  const configPath = join(statePath, "vinculo.json");
  const setAsidePath = configPath + ".revogado";
  const markerPath = join(statePath, "pareamento.json");
  const requestPath = join(statePath, "reabrir-vinculo");
  const windowRequestPath = join(statePath, PEDIDO_VINCULAR);
  const settingsMarkerPath = join(statePath, "configuracoes-abertas");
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
    if (isBound(config) && !foreign(config)) return openPanel(config);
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

  async function writeMarker(revoked) {
    await storeJson(markerPath, {
      revogado: revoked,
      sessao: await session(),
      data: new Date().toISOString(),
    });
  }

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
      // Para o painel mostrar o sistema certo (linux, windows).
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
  async function confirmedBinding() {
    const binding = await getPairedDevice({
      origin: config.origin,
      device: config.device,
      keys: { privateKey: await importJWK(config.privateKey, "EdDSA") },
      send,
    });
    delete config.verification;
    delete config.expires;
    delete config.shortCode;
    delete config.claim;
    delete config.pairState;
    delete config.pairMessage;
    await storeJson(configPath, config);
    for (const path of [markerPath, setAsidePath, requestPath]) await rm(path, { force: true });
    log("Computador vinculado.");
    const alreadyOpened = await stat(settingsMarkerPath).then(() => true, () => false);
    if (!alreadyOpened) {
      await writeFile(settingsMarkerPath, new Date().toISOString() + "\n", { mode: 0o600 });
      // Pela janela: ela já está aberta e passa sozinha para os «Primeiros passos»; basta vir
      // para a frente. Sem janela nossa aberta (o dono fechou, ou o sistema não sabe), abre uma.
      let naFrente = false;
      if (pairingWindow) {
        try {
          naFrente = Boolean(await bringWindow(statePath));
        } catch {}
      }
      if (!naFrente) {
        try {
          await openPermissions();
        } catch (error) {
          log("Não foi possível mostrar a janela do TCF Raio (" + error.message + "). Abra pelo menu de aplicativos.");
        }
      }
    }
    return binding;
  }

  async function pair(origin) {
    await writeMarker(false);
    // Retoma também uma confirmação gravada pela versão E1, antes deste marcador.
    if (config?.pairMessage === "Confirmando o vínculo…" && !config.pairState) {
      config.pairState = "confirming";
      await storeJson(configPath, config);
    }
    let opened = 0,
      openedAt = 0,
      lastPoll = 0,
      failures = 0,
      deadline = Date.now() + timing.pairWaitMs;
    // Pela janela: o dono clicou em «Vincular computador» e o navegador ainda não foi aberto.
    let wantBrowser = false, wantCode = false;
    const show = () => {
      opened++;
      lastPoll = 0;
      if (!pairingWindow) {
        openedAt = Date.now();
        return openBrowser(config.verification);
      }
      // A janela abre uma vez (e de novo quando o menu pede); renovar o bilhete não a reabre.
      if (opened === 1) {
        try {
          openPermissions();
        } catch {}
      }
    };
    while (!signal.aborted && Date.now() < deadline) {
      if (await takeRequest()) {
        // Opened from the menu: show the confirmation again and restart the wait.
        opened = 0;
        deadline = Date.now() + timing.pairWaitMs;
      }
      if (pairingWindow && (await takeRequest(REQUEST_MAX_AGE_MS, windowRequestPath))) {
        wantBrowser = true;
        deadline = Date.now() + timing.pairWaitMs;
        // Um bilhete vencido é renovado para este clique, sem reabrir a janela.
        if (opened >= timing.maxBrowserOpens) opened = 1;
      }
      if (pairingWindow && (await takeRequest(REQUEST_MAX_AGE_MS, join(statePath, PEDIDO_LIGAR_COMPUTADOR)))) {
        // Só um sinal local: nenhum endereço ou código fornecido pela janela é usado.
        if (config?.pairState !== "confirming" && (!config?.claim || config.expires <= Date.now())) {
          wantCode = true;
          deadline = Date.now() + timing.pairWaitMs;
          // Cancelar consome o código. O próximo clique precisa de outro pedido.
          if (config?.pairState === "cancelled") config.expires = 0;
        }
      }
      // Uma resposta perdida não autoriza trocar a identidade. Nem o vencimento nem
      // um clique atrasado podem abandonar o Permitir enviado com esta chave.
      if (config?.pairState === "confirming") {
        wantBrowser = wantCode = false;
        if (opened === 0) show();
        try {
          return { binding: await confirmedBinding() };
        } catch (error) {
          if (error.status === 404 && error.code === "not_paired") {
            try {
              const pending = await getPairingClaim({ origin: config.origin, device: config.device,
                keys: { privateKey: await importJWK(config.privateKey, "EdDSA") }, send });
              // O serviço confirma que a mesma decisão ainda pode ser feita.
              if (config.claim && pending.claim?.id === config.claim.id) {
                delete config.pairState;
                config.pairMessage = "A confirmação não chegou. Confira a conta e clique em Permitir novamente.";
                await storeJson(configPath, config);
              }
            } catch (pendingError) {
              if (pendingError.status === 410 && pendingError.code === "expired_ticket") {
                // O bilhete pode ter sido consumido entre as duas consultas. Só
                // liberar outro código após reconfirmar com a identidade original.
                try {
                  return { binding: await confirmedBinding() };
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
          await pause(Math.min(timing.requestCheckMs, deadline - Date.now()));
          continue;
        }
        try {
          // Reconciliar a chave anterior antes de qualquer renovação, inclusive legado.
          if (config?.verification) {
            try {
              return { binding: await confirmedBinding() };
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
        show();
        log(pairingWindow ? "Clique em Ligar este computador na janela do TCF Raio." : "Confirme o vínculo deste computador no navegador.");
      } else if (opened === 0) {
        show();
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
        try {
          // A origem vem do pacote/vínculo local. O código nunca vai em path ou query.
          const hasCode = typeof config.shortCode === "string" && /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(config.shortCode) && config.shortCode.length === 9;
          await openBrowser(hasCode ? config.origin + "/painel#vincular=" + config.shortCode : config.verification);
          config.pairMessage = hasCode
            ? 'Abrimos o site no seu navegador. Lá, clique em "Sim, ligar este computador". Depois volte aqui.'
            : 'Abrimos o site no seu navegador. Entre com seu e-mail e siga as instruções.';
        } catch {
          config.pairMessage = "Não foi possível abrir o navegador. Tente de novo ou copie o código abaixo.";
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
        config.shortCode || config.claim || Date.now() - openedAt <= timing.activePollMs ? timing.pairPollMs : timing.silentPollMs;
      if (Date.now() - lastPoll >= every) {
        lastPoll = Date.now();
        try {
          return { binding: await confirmedBinding() };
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
            } catch {}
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

  let relayMcpUrl = null;
  async function connectionLoop(binding) {
    const keys = { privateKey: await importJWK(config.privateKey, "EdDSA") };
    const handle = await createFileAgent({
      statePath,
      home,
      env,
      sistema: camada,
      ...fileAgentOptions,
      // O configurador usa o /mcp do MESMO relay do vínculo (produção ou bancada), nunca a página.
      browser: {
        version: VERSION,
        configuradorPollMs: timing.requestCheckMs,
        mcpUrl: () => relayMcpUrl ?? MCP_URL,
        // Login do TCF no OAuth do ChatGPT pelo próprio computador (link de 2 min, uso único).
        origemTcf: config.origin,
        // Fora da produção (bancada, prévia) o plugin tem outro nome: não se confunde com o de verdade.
        // Fora da produção cada endereço de teste tem o seu plugin: um «TCF Raio Teste» de outra
        // bancada aponta para um endereço que já não existe e não conecta.
        nomePlugin: config.origin === "https://tcfraio.com.br" ? "TCF Raio" : "TCF Raio Teste " + createHash("sha256").update(config.origin).digest("hex").slice(0, 4),
        entrarPeloComputador: (next) =>
          deviceLoginUrl({ origin: config.origin, device: config.device, privateKey: keys.privateKey, next }),
        ...fileAgentOptions.browser,
      },
    });
    // The browser component is a child process: it ends with the agent.
    signal.addEventListener("abort", () => handle.close(), { once: true });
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
          const mcp = new URL(binding.resource);
          if (
            mcp.protocol !== "https:" ||
            mcp.username ||
            mcp.password ||
            mcp.pathname !== "/devices/" + config.device + "/mcp" ||
            binding.device !== config.device
          )
            throw Error("Vínculo inválido.");
          relayMcpUrl = mcp.origin + "/mcp";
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
            headers: { Authorization: "Bearer " + proof, "X-TCF-Agent-Version": VERSION, "X-TCF-Agent-Restricao": RESTRICAO_ARQUIVOS },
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
      await handle.configurador?.close();
      if (camada.nome === "windows") await handle.close();
    }
  }

  // Owner of the lock: a menu request left while this agent was restarting counts as manual.
  const requested = await takeRequest(REQUEST_MAX_AGE_MS);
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
    try {
      binding = await confirmedBinding();
    } catch {
      binding = null;
    }
  }
  if (isBound(config)) {
    if (!background && !link) await openPanel(config);
    return connectionLoop(binding);
  }
  const origin = provisioned ?? config?.origin;
  if (!origin) {
    log("Nenhum serviço definido: reinstale o TCF Raio com o pacote oficial.");
    return "sem_origem";
  }
  if (background && !requested) {
    // Autostart pairs on the first run after installing; after a revocation, or
    // once per login session for an unconfirmed pairing, only the menu pairs.
    const marker = await readMarker();
    if (marker && (marker.revogado || marker.sessao === (await session()))) {
      log(
        marker.revogado
          ? "Este computador foi desvinculado; para vincular de novo, abra o TCF Raio pelo menu."
          : "Vínculo ainda não confirmado; para tentar de novo, abra o TCF Raio pelo menu.",
      );
      return "aguardando_execucao_manual";
    }
  }
  const paired = await pair(origin);
  if (typeof paired === "string") return paired;
  return connectionLoop(paired.binding);
}
