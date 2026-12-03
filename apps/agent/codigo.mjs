// Inteligência de código (lotes 1 e 2):
// - Com `arquivo`: símbolos JS/TS por arquivo, sem índice prévio (lote 1).
// - Sem `arquivo` e com `nome`: índice SQLite local por raiz (via node:sqlite no Worker)
//   construído e reconciliado em segundo plano, com busca nominal em todo o projeto (lote 2).
// O Worker nunca acessa o projeto diretamente: o agente enumera e lê os arquivos pelas guardas.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, opendir, rmdir, stat, unlink } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
  CODIGO_MODOS_REFERENCIAS,
  CODIGO_NIVEIS_DIAGNOSTICOS,
  CODIGO_TIPOS_SIMBOLO,
  LIMITS,
} from "../../packages/protocol/files.mjs";
import { OrcamentoDocumentacao, consultarDocumentacaoLocal } from "./documentacao-local.mjs";
import { nothingReleased, refusal } from "./permissoes.mjs";
import { SEM_IDENTIDADE } from "./sistema/contrato.mjs";

const EXTENSOES_JS_TS = Object.freeze({
  ".ts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".jsx": "jsx",
  ".mts": "mts",
  ".cts": "cts",
  ".mjs": "mjs",
  ".cjs": "cjs",
});

const EXTENSOES_CONFIG_JSON = Object.freeze({
  ".json": "json",
});

const EXTENSOES_TIPOS_DTS = Object.freeze({
  ".ts": "ts",
  ".mts": "mts",
  ".cts": "cts",
  ".json": "json",
});

// README, METADATA e RECORD não têm extensão. A mensagem padrão da leitura
// guardada fala só de JS/TS; aqui o mapa libera o que a documentação local lê.
const EXTENSOES_DOCUMENTACAO = Object.freeze({
  "": "texto",
  ".md": "md",
  ".markdown": "md",
  ".txt": "txt",
  ".py": "py",
  ".pyi": "pyi",
  ".ts": "ts",
  ".mts": "mts",
  ".cts": "cts",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yml",
  ".lock": "lock",
});

function ehArquivoDeclaracaoTipos(caminho) {
  const lower = String(caminho ?? "").toLowerCase();
  return lower.endsWith(".d.ts") || lower.endsWith(".d.mts") || lower.endsWith(".d.cts");
}

const PASTAS_IGNORADAS_CODIGO = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  "vendor",
]);

const PROTECTED =
  "Caminho protegido do TCF Raio (pasta de estado do agente, com a chave do vínculo, ou pasta do programa); as ferramentas não leem nem alteram essa pasta. O titular pode fazer isso no próprio computador: ";
const NO_IDENTITY =
  "Não deu para conferir a identidade de uma pasta protegida do TCF Raio neste disco, então, por segurança, a ação foi recusada: ";

const skippedMessage = (dirs) =>
  "As pastas " +
  (dirs.length > 1 ? dirs.slice(0, -1).join(", ") + " e " + dirs.at(-1) : dirs.join("")) +
  " não são pesquisadas: ";

const remoteSkippedMessage = (root, rootReal) =>
  "Montagens de rede ou FUSE não são pesquisadas: " +
  (rootReal && rootReal !== root ? root + " -> " + rootReal : root);

const CURSOR_MAXIMO = 200;
const utf8ComBom = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const unique = (values) => [...new Set(values)];

const cederThread = () => new Promise((resolveYield) => setImmediate(resolveYield));
const dormir = (ms) =>
  ms > 0
    ? new Promise((resolveSleep) => {
        const t = setTimeout(resolveSleep, ms);
        t.unref?.();
      })
    : cederThread();

function resolverScriptWorker() {
  return fileURLToPath(new URL("./codigo-worker.mjs", import.meta.url));
}

function caminhoRelativoNaRaiz(rootReal, fileReal, camada) {
  if (camada.nome === "windows") {
    const r = rootReal.replaceAll("/", "\\").replace(/\\+$/, "");
    const f = fileReal.replaceAll("/", "\\");
    if (f.toUpperCase().startsWith((r + "\\").toUpperCase())) {
      return f.slice(r.length + 1).replaceAll("\\", "/");
    }
  }
  return relative(rootReal, fileReal).replaceAll("\\", "/");
}

function hashTexto(texto, len = 64) {
  return createHash("sha256").update(String(texto)).digest("hex").slice(0, len);
}

// Impressão do conteúdo sincronizado: caminho, tamanho, mtime_ns e ctime_ns de cada
// arquivo carregado, mais o hash da configuração. Não depende de contador da instância.
function impressaoConteudoSincronizado(itens, configHash) {
  const linhas = [];
  for (const item of itens) {
    if (!item) continue;
    linhas.push(
      [
        String(item.arquivoRel ?? ""),
        String(item.tamanho ?? ""),
        String(item.mtimeNs ?? ""),
        String(item.ctimeNs ?? ""),
      ].join("\0"),
    );
  }
  linhas.sort();
  return hashTexto(linhas.join("\n") + "\n" + String(configHash ?? ""), 32);
}

async function tipoDiretorio(caminho) {
  const info = await lstat(caminho).catch((error) =>
    error.code === "ENOENT" ? null : Promise.reject(error),
  );
  if (!info) return "ausente";
  if (info.isSymbolicLink() || !info.isDirectory()) return "outro";
  return "real";
}

async function removerSemSeguir(caminho) {
  const info = await lstat(caminho).catch((error) =>
    error.code === "ENOENT" ? null : Promise.reject(error),
  );
  if (!info) return;
  if (!info.isDirectory()) {
    await unlink(caminho).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    return;
  }
  const dir = await opendir(caminho);
  try {
    for await (const entrada of dir) {
      await removerSemSeguir(join(caminho, entrada.name));
    }
  } finally {
    await dir.close().catch(() => {});
  }
  await rmdir(caminho).catch((error) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error;
  });
}

function codificarCursor({ chaveRaiz, nomeMinusculo, tipo, geracao, id, ToolError }) {
  const texto = Buffer.from(
    JSON.stringify({
      v: 2,
      g: geracao,
      i: id,
      r: chaveRaiz.slice(0, 16),
      n: hashTexto(nomeMinusculo, 16),
      t: tipo ?? null,
    }),
    "utf8",
  ).toString("base64url");
  if (texto.length > CURSOR_MAXIMO) {
    throw new ToolError("O cursor da busca por nome excedeu 200 caracteres.");
  }
  return texto;
}

function decodificarCursor(cursorTexto, { chaveRaiz, nomeMinusculo, tipo, ToolError }) {
  if (typeof cursorTexto !== "string" || cursorTexto.length > CURSOR_MAXIMO) {
    throw new ToolError("O cursor da busca por nome deve ser uma string opaca válida.");
  }
  let obj;
  try {
    obj = JSON.parse(Buffer.from(cursorTexto, "base64url").toString("utf8"));
  } catch {
    throw new ToolError("O cursor informado para codigo_simbolos é inválido.");
  }
  if (
    !obj ||
    obj.v !== 2 ||
    obj.r !== chaveRaiz.slice(0, 16) ||
    obj.n !== hashTexto(nomeMinusculo, 16) ||
    obj.t !== (tipo ?? null) ||
    !Number.isSafeInteger(obj.g) ||
    obj.g < 0 ||
    !Number.isSafeInteger(obj.i) ||
    obj.i < 1
  ) {
    throw new ToolError("O cursor informado não corresponde a esta busca de símbolos.");
  }
  return { geracao: obj.g, id: obj.i };
}

export function criarCodigo({
  home,
  statePath,
  camada,
  guardPath,
  guardRules,
  permissions = async () => ({ pastas: null, somenteLeitura: false, terminal: true }),
  shield = async () => ({ blocked: [], readable: [] }),
  protectedPaths = [],
  idOfPath = (p, opts) => camada.identidadeDoCaminho(p, opts),
  identities = (p) => camada.identidades(p),
  inside = (p, dir) => camada.dentroDe(p, dir),
  canonical,
  insideReleased,
  openFile,
  readWhole,
  at,
  mountTable = () => camada.lerTabelaMontagens(),
  remoteMounts = (m) => camada.montagensRemotas(m),
  ToolError,
  describeError,
  limit,
  fit,
}) {
  let worker = null;
  // Depois de close/revoke nenhum Worker novo nasce (nem de uma chamada que já estava lendo).
  let fechado = false;
  let revogado = false;
  // Teto da consulta semântica em curso. O Worker nasce com resourceLimits proporcionais a ele.
  let tetoRssAtivo =
    limit.codigoSemanticaRssMiB ?? LIMITS.codigoSemanticaRssMiB ?? 900;
  // Estouro pendente de uma tentativa de recuperação, por raiz. Não é global.
  const rssPendentePorChave = new Map();
  const consultasRssAtivas = new Set();
  const preparacoesAtivas = new Set();
  let reqSeq = 0;
  // Versão do conteúdo, carimbada na leitura — não no envio.
  let contadorLeitura = 0;
  // Recuperação de RSS já tentada e falha: não sobe outro Worker enquanto o processo
  // seguir acima do teto. O pendente do aviso só sai numa consulta que o entrega.
  const rssRecuperacaoEsgotada = new Set();
  // Fila única das consultas semânticas desta instância.
  let portaSemantica = Promise.resolve();
  const esperaSemantica = new Set();
  // Consulta que já saiu da fila e ainda prepara ou fala com o Worker. O idle não mata o Worker no meio.
  let consultasSemanticasEmCurso = 0;
  const pending = new Map();
  let idleTimer = null;
  let consultasInterativasAtivas = 0;
  const estadosPorRaiz = new Map();
  const estadosSemantica = new Map();

  const ids = async (paths) =>
    new Set((await Promise.all(paths.map((path) => idOfPath(path)))).filter(Boolean));

  function temTarefaEmFundo() {
    for (const est of estadosPorRaiz.values()) {
      if (est.tarefaAtual) return true;
    }
    return false;
  }

  function limparIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function armarIdleTimer() {
    limparIdleTimer();
    if (!worker || pending.size > 0 || temTarefaEmFundo() || consultasSemanticasEmCurso > 0) return;
    const idleMs = limit.codigoWorkerIdleMs ?? LIMITS.codigoWorkerIdleMs ?? 5 * 60 * 1000;
    idleTimer = setTimeout(() => {
      if (pending.size === 0 && !temTarefaEmFundo() && consultasSemanticasEmCurso === 0) {
        encerrarWorker();
      }
    }, idleMs);
    idleTimer.unref?.();
  }

  function encerrarWorker(motivoErro = null) {
    limparIdleTimer();
    estadosSemantica.clear();
    const atual = worker;
    worker = null;
    if (motivoErro && pending.size > 0) {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(motivoErro);
      }
      pending.clear();
    }
    if (atual) {
      try {
        return Promise.resolve(atual.terminate()).catch(() => {});
      } catch {}
    }
    return Promise.resolve();
  }

  function rssMiBAtual() {
    return process.memoryUsage().rss / (1024 * 1024);
  }

  function mensagemTetoRss(rssMiB, maxRssMiB) {
    return (
      "O uso de memória RSS do processo (" +
      Math.round(rssMiB) +
      " MiB) ultrapassou o limite de " +
      maxRssMiB +
      " MiB; o serviço semântico foi encerrado."
    );
  }

  function resourceLimitsDoWorker(maxRssMiB) {
    const teto = Number(maxRssMiB);
    const base = Number.isFinite(teto) && teto > 0 ? teto : 900;
    const young = Math.max(16, Math.min(64, Math.round(base * 0.15)));
    const old = Math.max(48, Math.round(base * 0.6));
    return {
      maxYoungGenerationSizeMb: young,
      maxOldGenerationSizeMb: old,
      stackSizeMb: 4,
    };
  }

  function marcarOuLimparRss(chaveRss, recuperacao) {
    if (!chaveRss) return;
    // Falha por RSS mantém o aviso. Se a própria recuperação estourou, a próxima
    // consulta acima do teto responde na hora, sem criar outro Worker.
    rssPendentePorChave.set(chaveRss, true);
    if (recuperacao) rssRecuperacaoEsgotada.add(chaveRss);
  }

  function limparPendenteRecuperacao(chaveRss) {
    if (!chaveRss) return;
    rssPendentePorChave.delete(chaveRss);
    rssRecuperacaoEsgotada.delete(chaveRss);
  }

  function carimbarLeitura(lido) {
    if (!lido) return lido;
    if (!Number.isInteger(lido.versao) || lido.versao < 1) {
      contadorLeitura += 1;
      lido.versao = contadorLeitura;
    }
    return lido;
  }

  function erroMemoriaDoWorker(err) {
    const code = err && typeof err === "object" ? err.code : "";
    const bruto = err instanceof Error ? err.message : String(err ?? "");
    if (
      code === "ERR_WORKER_OUT_OF_MEMORY" ||
      /ERR_WORKER_OUT_OF_MEMORY|out of memory|heap out of memory/i.test(bruto)
    ) {
      for (const reg of consultasRssAtivas) marcarOuLimparRss(reg.chave, reg.recuperacao);
      return new ToolError(mensagemTetoRss(rssMiBAtual(), tetoRssAtivo));
    }
    return null;
  }

  function obterWorker() {
    if (fechado) throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    if (worker) return worker;
    const scriptPath = resolverScriptWorker();
    const instance = new Worker(scriptPath, {
      workerData: { tcfCodigoWorker: true },
      resourceLimits: resourceLimitsDoWorker(tetoRssAtivo),
      execArgv: process.execArgv.filter(
        (arg) => !arg.startsWith("--input-type") && arg !== "-e" && arg !== "--eval",
      ),
    });
    instance.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      armarIdleTimer();
      if (msg.ok) entry.resolve(msg.resultado);
      else
        entry.reject(
          new ToolError("Falha ao analisar símbolos: " + (msg.error ?? "erro desconhecido")),
        );
    });
    instance.on("error", (err) => {
      if (worker === instance) {
        encerrarWorker(
          erroMemoriaDoWorker(err) ??
            new ToolError("Falha no worker de código: " + describeError(err)),
        );
      }
    });
    instance.on("exit", (code) => {
      if (worker !== instance) return;
      const rss = rssMiBAtual();
      if (tetoRssAtivo > 0 && rss > tetoRssAtivo) {
        for (const reg of consultasRssAtivas) marcarOuLimparRss(reg.chave, reg.recuperacao);
        encerrarWorker(new ToolError(mensagemTetoRss(rss, tetoRssAtivo)));
        return;
      }
      encerrarWorker(
        new ToolError("O worker de código encerrou inesperadamente (código " + code + ")."),
      );
    });
    worker = instance;
    observarSemantica({
      tipo: "worker",
      resourceLimits: {
        maxYoungGenerationSizeMb: instance.resourceLimits?.maxYoungGenerationSizeMb,
        maxOldGenerationSizeMb: instance.resourceLimits?.maxOldGenerationSizeMb,
        stackSizeMb: instance.resourceLimits?.stackSizeMb,
      },
      tetoRssMiB: tetoRssAtivo,
    });
    return instance;
  }

  function observarSemantica(info) {
    if (typeof limit.codigoObservarSemantica !== "function") return;
    limit.codigoObservarSemantica(info);
  }

  function armarMonitorRss(maxRssMiB, aoEstourar) {
    let erro = null;
    const timer = setInterval(() => {
      const rss = rssMiBAtual();
      if (rss <= maxRssMiB || erro) return;
      erro = new ToolError(mensagemTetoRss(rss, maxRssMiB));
      aoEstourar?.();
      encerrarWorker(erro);
    }, 250);
    timer.unref?.();
    return {
      parar() {
        clearInterval(timer);
      },
      consumir() {
        return erro;
      },
    };
  }

  function monitorRssInerte() {
    return {
      parar() {},
      consumir() {
        return null;
      },
    };
  }

  function decidirRssDaConsulta(maxRssMiB, chaveRss) {
    const pendente = Boolean(chaveRss && rssPendentePorChave.has(chaveRss));
    const rss = rssMiBAtual();
    const acima = maxRssMiB > 0 && rss > maxRssMiB;
    // Já acima do teto: no máximo uma tentativa de recuperação cria Worker.
    // Depois que essa tentativa também estoura, a consulta seguinte responde na hora.
    if (acima) {
      if (pendente && !rssRecuperacaoEsgotada.has(chaveRss)) {
        return { recuperacao: true, monitorar: true, estourado: false, rss };
      }
      return { recuperacao: false, monitorar: false, estourado: true, rss };
    }
    return { recuperacao: pendente, monitorar: maxRssMiB > 0, estourado: false, rss };
  }

  async function abrirConsultaRss(raiz) {
    const maxRssMiB = limit.codigoSemanticaRssMiB ?? LIMITS.codigoSemanticaRssMiB ?? 900;
    tetoRssAtivo = maxRssMiB;
    const { rootReal, rootId } = await validarRaizParaBusca(raiz);
    const chaveRss = createHash("sha256").update(rootReal + "\0" + rootId).digest("hex");
    const rssDecisao = decidirRssDaConsulta(maxRssMiB, chaveRss);
    return { maxRssMiB, rootReal, chaveRss, rssDecisao };
  }

  function monitorDaConsulta(rssDecisao, maxRssMiB, chaveRss) {
    if (!rssDecisao.monitorar) return monitorRssInerte();
    return armarMonitorRss(maxRssMiB, () => marcarOuLimparRss(chaveRss, rssDecisao.recuperacao));
  }

  function respostaParcialPorRss({ ferramenta, raiz, arquivo, rssMiB, maxRssMiB }) {
    const aviso =
      "O uso de memória RSS do processo (" +
      Math.round(rssMiB) +
      " MiB) ultrapassou o limite de " +
      maxRssMiB +
      " MiB; o serviço semântico foi descartado.";
    if (ferramenta === "ref") {
      return {
        raiz,
        motor: "typescript",
        versao_motor: "6.0.3",
        cobertura: "parcial",
        arquivos_carregados: 0,
        itens: [],
        aviso,
      };
    }
    return {
      raiz,
      arquivo,
      motor: "typescript",
      versao_motor: "6.0.3",
      cobertura: "parcial",
      configuracao: { tsconfig: null, opcoes_relevantes: {} },
      diagnosticos: [],
      aviso,
    };
  }

  function descartarServicosPorRssJaEstourado() {
    estadosSemantica.clear();
    if (worker) {
      chamarWorker({ acao: "semantica_limpar" }, { rotulo: "limpar semântica" }).catch(() => {});
    }
  }

  function prazoDaConsultaSemantica(simulateHang) {
    const normal =
      limit.codigoSemanticaPrazoMs ??
      limit.codigoWorkerTimeoutMs ??
      LIMITS.codigoSemanticaPrazoMs ??
      20_000;
    if (!simulateHang) return normal;
    const travado = Number(limit.codigoSemanticaPrazoTravadoMs);
    if (Number.isFinite(travado) && travado > 0) return travado;
    return Math.min(1500, normal);
  }

  function erroPrazoSemantica(prazoMs, rotulo = "código") {
    return new ToolError(
      "Tempo esgotado ao analisar os símbolos do arquivo (" +
        Math.max(1, Math.round(prazoMs / 1000)) +
        " s): " +
        rotulo,
    );
  }

  function erroConsultaEncerrada() {
    return new ToolError("O agente foi encerrado; a análise foi cancelada.");
  }

  function erroConsultaCancelada() {
    return new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou: código");
  }

  function ehErroDeRss(erro) {
    const msg = erro instanceof Error ? erro.message : String(erro ?? "");
    return /RSS do processo|ultrapassou o limite de/i.test(msg);
  }

  function recusarEsperaSemantica(erro) {
    for (const item of [...esperaSemantica]) item.recusar(erro);
  }

  // Uma consulta por vez. A espera entra no prazo; close/revoke recusa quem ainda não começou.
  function comFilaSemantica(signal, executar) {
    const prazoMs = prazoDaConsultaSemantica(false);
    const inicio = Date.now();
    let liberarPorta = () => {};
    const porta = new Promise((resolve) => {
      liberarPorta = resolve;
    });
    const anterior = portaSemantica;
    portaSemantica = porta;

    let feito = false;
    let resolveResultado;
    let rejectResultado;
    const resultado = new Promise((resolve, reject) => {
      resolveResultado = resolve;
      rejectResultado = reject;
    });
    const recusar = (erro) => {
      if (feito) return;
      feito = true;
      rejectResultado(erro);
    };
    const aceitar = (valor) => {
      if (feito) return;
      feito = true;
      resolveResultado(valor);
    };
    const item = { recusar };
    const timer = setTimeout(() => recusar(erroPrazoSemantica(prazoMs)), Math.max(0, prazoMs));
    timer.unref?.();
    const aoAbortar = () => recusar(erroConsultaCancelada());

    if (fechado || revogado) {
      clearTimeout(timer);
      recusar(erroConsultaEncerrada());
    } else if (signal?.aborted) {
      clearTimeout(timer);
      recusar(erroConsultaCancelada());
    } else {
      esperaSemantica.add(item);
      signal?.addEventListener("abort", aoAbortar, { once: true });
    }

    anterior.then(
      async () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aoAbortar);
        esperaSemantica.delete(item);
        if (feito || fechado || revogado || signal?.aborted) {
          if (!feito) {
            recusar(
              fechado || revogado
                ? erroConsultaEncerrada()
                : signal?.aborted
                  ? erroConsultaCancelada()
                  : erroPrazoSemantica(prazoMs),
            );
          }
          liberarPorta();
          return;
        }
        const restante = prazoMs - (Date.now() - inicio);
        if (restante <= 0) {
          recusar(erroPrazoSemantica(prazoMs));
          liberarPorta();
          return;
        }
        try {
          aceitar(await executar(restante));
        } catch (erro) {
          recusar(erro);
        } finally {
          liberarPorta();
        }
      },
      (erro) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aoAbortar);
        esperaSemantica.delete(item);
        recusar(erro);
        liberarPorta();
      },
    );
    return resultado;
  }

  function jsonBytesSemantica(value) {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  }

  function limitarOpcoesRelevantes(opcoes) {
    const src = opcoes && typeof opcoes === "object" ? opcoes : {};
    const out = {};
    for (const [chave, valor] of Object.entries(src)) {
      if (chave === "paths" || chave === "paths_omitidos") continue;
      if (typeof valor === "string") {
        out[chave] = valor.length > 300 ? valor.slice(0, 300) : valor;
      } else if (Array.isArray(valor)) {
        out[chave] = valor.slice(0, 50).map((item) =>
          typeof item === "string" && item.length > 300 ? item.slice(0, 300) : item,
        );
      } else if (valor == null || typeof valor === "number" || typeof valor === "boolean") {
        out[chave] = valor;
      }
    }
    const bruto = Array.isArray(src.paths) ? src.paths.map((p) => String(p)) : [];
    const jaOmitidos = Number.isFinite(Number(src.paths_omitidos))
      ? Number(src.paths_omitidos)
      : 0;
    const paths = [];
    for (const chave of bruto) {
      if (paths.length >= 50) break;
      paths.push(chave.length > 300 ? chave.slice(0, 300) : chave);
    }
    const omitidos = jaOmitidos + Math.max(0, bruto.length - paths.length);
    if (paths.length > 0) out.paths = paths;
    if (omitidos > 0) out.paths_omitidos = omitidos;
    return out;
  }

  function encolherOpcoesAteCaber(opcoes, montar) {
    let atuais = limitarOpcoesRelevantes(opcoes);
    let corpo = montar(atuais);
    let guard = 0;
    while (jsonBytesSemantica(corpo) > LIMITS.resultBytes && guard < 24) {
      guard++;
      const paths = Array.isArray(atuais.paths) ? atuais.paths : [];
      if (paths.length === 0) break;
      const manter = Math.floor(paths.length / 2);
      const cortados = paths.length - manter;
      const prox = {
        ...atuais,
        paths_omitidos: (Number(atuais.paths_omitidos) || 0) + cortados,
      };
      if (manter > 0) prox.paths = paths.slice(0, manter);
      else delete prox.paths;
      atuais = prox;
      corpo = montar(atuais);
    }
    return corpo;
  }

  function chamarWorker(payload, { signal, rotulo = "código", timeoutMs } = {}) {
    return new Promise((resolveCall, rejectCall) => {
      if (signal?.aborted) {
        return rejectCall(
          new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou: " + rotulo),
        );
      }
      limparIdleTimer();
      let instance;
      try {
        instance = obterWorker();
      } catch (error) {
        return rejectCall(
          new ToolError("Não foi possível iniciar o worker de código: " + describeError(error)),
        );
      }
      const id = ++reqSeq;
      const prazoMs =
        timeoutMs ?? limit.codigoWorkerTimeoutMs ?? LIMITS.codigoWorkerTimeoutMs ?? 10_000;
      const onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        clearTimeout(timer);
        encerrarWorker(
          new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou: " + rotulo),
        );
        rejectCall(
          new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou: " + rotulo),
        );
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        if (!pending.has(id)) return;
        pending.delete(id);
        const err = new ToolError(
          "Tempo esgotado ao analisar os símbolos do arquivo (" +
            Math.max(1, Math.round(prazoMs / 1000)) +
            " s): " +
            rotulo,
        );
        encerrarWorker(err);
        rejectCall(err);
      }, prazoMs);

      signal?.addEventListener("abort", onAbort, { once: true });

      pending.set(id, {
        timer,
        resolve: (res) => {
          signal?.removeEventListener("abort", onAbort);
          resolveCall(res);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          rejectCall(err);
        },
      });

      instance.postMessage({
        id,
        ...payload,
      });
    });
  }

  function analisarNoWorker({ texto, arquivo, linguagem, simulateHang = false }, signal) {
    return chamarWorker(
      {
        acao: "extrair_arquivo",
        texto,
        arquivo,
        linguagem,
        maxAssinatura: limit.codigoAssinaturaChars ?? LIMITS.codigoAssinaturaChars ?? 200,
        ...(simulateHang ? { simulateHang: true } : {}),
      },
      { signal, rotulo: arquivo },
    );
  }

  // Leitura única do lote 1, da indexação (lote 2) e da semântica (lote 3): guardas atuais,
  // caminho real ainda dentro da raiz, abertura sem seguir link e dev/ino do aberto contra o lstat.
  async function lerArquivoCodigoNaRaiz({
    rootReal,
    filePath,
    blockedIds = null,
    extensoesPermitidas = EXTENSOES_JS_TS,
    maxBytesOverride = null,
  }) {
    await guardPath(filePath, { read: true });
    const fileReal = await canonical(filePath);
    if (typeof fileReal !== "string" || fileReal.startsWith("\0")) {
      throw new ToolError(camada.RECUSA_LINK_INTERNO + filePath, { blocked: true });
    }
    if (!insideReleased(fileReal, rootReal) || camada.mesmoCaminho(fileReal, rootReal)) {
      throw new ToolError(
        "O arquivo está fora da raiz do projeto (" + rootReal + "): " + filePath,
        { blocked: true },
      );
    }

    const ext = extname(fileReal).toLowerCase();
    const linguagem = extensoesPermitidas[ext];
    if (!linguagem) {
      throw new ToolError(
        "Extensão não suportada (" +
          (ext || "sem extensão") +
          "): por enquanto só JS/TS (.ts, .tsx, .js, .jsx, .mts, .cts, .mjs, .cjs); a outra linguagem prevista (.py) vem no lote 5.",
      );
    }

    const maxBytes =
      maxBytesOverride ??
      limit.codigoArquivoBytes ??
      LIMITS.codigoArquivoBytes ??
      2 * 1024 * 1024;
    let handle;
    try {
      handle = await camada.abrirSemSeguirLink(fileReal);
    } catch (error) {
      throw new ToolError(describeError(error, filePath));
    }
    let raw;
    let tamanho;
    let mtimeNs;
    let ctimeNs;
    try {
      const info = await handle.stat();
      const aberto = await handle.stat({ bigint: true });
      const [depois, doCaminho] = await Promise.all([
        canonical(filePath).catch(() => null),
        lstat(fileReal, { bigint: true }).catch(() => null),
      ]);
      const mesmo =
        doCaminho &&
        aberto.ino !== 0n &&
        aberto.dev === doCaminho.dev &&
        aberto.ino === doCaminho.ino;
      if (
        !mesmo ||
        typeof depois !== "string" ||
        !camada.mesmoCaminho(depois, fileReal) ||
        !insideReleased(depois, rootReal)
      ) {
        throw new ToolError("O arquivo mudou durante a leitura; tente de novo: " + filePath, {
          blocked: true,
        });
      }
      await guardPath(fileReal, { read: true });
      // Sempre confere a identidade do aberto contra os protegidos: um link rígido para um
      // arquivo protegido do TCF dentro do projeto tem outro caminho, mas o mesmo dev/ino.
      const bloqueados = blockedIds ?? (await ids(protectedPaths));
      if (bloqueados.has(SEM_IDENTIDADE)) {
        throw new ToolError(NO_IDENTITY + filePath, { blocked: true });
      }
      const idAberto = camada.identidade(aberto);
      if (!idAberto || bloqueados.has(idAberto)) {
        throw new ToolError(PROTECTED + filePath, { blocked: true });
      }
      if (info.isDirectory()) throw new ToolError("É uma pasta: " + filePath);
      if (!info.isFile()) throw new ToolError("Não é um arquivo comum: " + filePath);
      tamanho = Number(info.size);
      mtimeNs = String(aberto.mtimeNs);
      ctimeNs = String(aberto.ctimeNs);
      if (tamanho > maxBytes) {
        const grande = new ToolError(
          "Arquivo maior que o limite de 2 MiB para codigo_simbolos (" +
            tamanho +
            " bytes): " +
            filePath,
        );
        grande.puladoTamanho = true;
        grande.tamanho = tamanho;
        grande.mtimeNs = mtimeNs;
        grande.ctimeNs = ctimeNs;
        throw grande;
      }
      raw = await readWhole(handle, tamanho);
    } finally {
      await handle.close();
    }

    if (raw.includes(0)) {
      throw new ToolError("O arquivo parece binário e não pôde ser analisado: " + filePath);
    }
    let texto;
    try {
      texto = utf8ComBom.decode(raw);
    } catch {
      throw new ToolError("O arquivo não é texto UTF-8 válido: " + filePath);
    }
    const arquivoRel = caminhoRelativoNaRaiz(rootReal, fileReal, camada);
    return {
      fileReal,
      arquivoRel,
      linguagem,
      texto,
      tamanho,
      mtimeNs,
      ctimeNs,
      hash: createHash("sha256").update(raw).digest("hex"),
      bytes: raw.byteLength,
    };
  }

  async function codigoSimbolosPorArquivo({ raiz, arquivo, nome, tipo, cursor = 0 }, { signal } = {}) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      throw new ToolError("O cursor deve ser um inteiro maior ou igual a 0.");
    }
    if (
      nome !== undefined &&
      (typeof nome !== "string" ||
        nome.length < 1 ||
        nome.length > limit.patternChars ||
        nome.includes("\0"))
    ) {
      throw new ToolError("O filtro nome deve ter entre 1 e " + limit.patternChars + " caracteres.");
    }
    if (tipo !== undefined && !CODIGO_TIPOS_SIMBOLO.includes(tipo)) {
      throw new ToolError("Tipo de símbolo inválido: " + String(tipo));
    }

    const rootPath = at(raiz);
    await guardPath(rootPath, { read: true });
    const rootReal = await canonical(rootPath);
    if (typeof rootReal !== "string" || rootReal.startsWith("\0")) {
      throw new ToolError(camada.RECUSA_LINK_INTERNO + rootPath, { blocked: true });
    }
    let rootInfo;
    try {
      rootInfo = await stat(rootReal);
    } catch (error) {
      throw new ToolError(describeError(error, rootPath));
    }
    if (!rootInfo.isDirectory()) {
      throw new ToolError("A raiz não é uma pasta: " + rootPath);
    }

    const usaHome = /^(?:~|%USERPROFILE%)(?:[\\/]|$)/i.test(arquivo);
    const filePath = camada.expandirTil(arquivo, usaHome ? home : rootPath);
    if (!insideReleased(filePath, rootPath) && !insideReleased(filePath, rootReal)) {
      throw new ToolError(
        "O arquivo está fora da raiz do projeto (" + rootReal + "): " + arquivo,
        { blocked: true },
      );
    }

    const lido = await lerArquivoCodigoNaRaiz({ rootReal, filePath });
    const { arquivoRel, linguagem, texto } = lido;
    const simulateHang =
      typeof limit.codigoSimularTravamento === "function"
        ? Boolean(limit.codigoSimularTravamento({ raiz: rootReal, arquivo: arquivoRel, texto }))
        : limit.codigoSimularTravamento === true;

    const analise = await analisarNoWorker(
      { texto, arquivo: arquivoRel, linguagem, simulateHang },
      signal,
    );

    const filtro = nome !== undefined ? nome.toLowerCase() : null;
    const filtrados = analise.simbolos.filter((item) => {
      if (filtro && !item.nome.toLowerCase().includes(filtro)) return false;
      if (tipo !== undefined && item.tipo !== tipo) return false;
      return true;
    });

    const maxPagina = limit.codigoSimbolosPagina ?? LIMITS.codigoSimbolosPagina ?? 200;
    const inicio = Math.min(cursor, filtrados.length);
    const candidatos = filtrados.slice(inicio, inicio + maxPagina);

    return fit(
      (count) => {
        const entregues = candidatos.slice(0, count);
        const proximo = inicio + entregues.length;
        const haMais = proximo < filtrados.length;
        return {
          raiz: rootReal,
          arquivo: arquivoRel,
          linguagem,
          motor: analise.motor,
          versao_motor: analise.versao_motor,
          cobertura: analise.cobertura,
          simbolos: entregues,
          ...(haMais ? { proximo_cursor: proximo } : {}),
        };
      },
      candidatos.length,
      candidatos.length > 0 ? 1 : 0,
    );
  }

  // ---------- Índice SQLite por raiz (lote 2) ----------

  async function validarRaizParaBusca(raizEntrada) {
    const rootPath = at(raizEntrada);
    const ignored = camada.pastasQueBuscaPula;
    if (ignored.some((dir) => inside(rootPath, dir))) {
      throw new ToolError(skippedMessage(ignored) + rootPath);
    }
    const windowsRules = camada.nome === "windows" ? await permissions() : null;
    if (
      windowsRules?.pastas &&
      windowsRules.pastas.every((dir) => !/^[\\/]{2}/.test(dir)) &&
      /^[\\/]{2}/.test(rootPath)
    ) {
      throw new ToolError(refusal.outside(rootPath, windowsRules.pastas), { blocked: true });
    }
    const { blocked } = await shield();
    const rules = windowsRules ?? (await permissions());
    const rootReal = await canonical(rootPath);
    if (typeof rootReal !== "string" || rootReal.startsWith("\0")) {
      throw new ToolError(camada.RECUSA_LINK_INTERNO + rootPath, { blocked: true });
    }
    for (const candidate of unique([resolve(rootPath), rootReal])) {
      if (blocked.some((dir) => inside(candidate, dir))) {
        throw new ToolError(PROTECTED + rootPath, { blocked: true });
      }
    }
    const [blockedIds, chain, written] = await Promise.all([
      ids(protectedPaths),
      identities(rootReal),
      rootReal === resolve(rootPath) ? null : identities(rootPath),
    ]);
    if (blockedIds.has(SEM_IDENTIDADE)) {
      throw new ToolError(NO_IDENTITY + rootPath, { blocked: true });
    }
    for (const items of [chain, written ?? []]) {
      if (items.some((item) => blockedIds.has(item.id))) {
        throw new ToolError(PROTECTED + rootPath, { blocked: true });
      }
    }
    if (rules.ilegivel) {
      throw new ToolError(nothingReleased(rules), { blocked: true });
    }
    if (rules.pastas) {
      // Aceita a raiz se ela estiver dentro de uma pasta liberada OU contiver ao menos uma
      // pasta liberada (caso em que o titular restringiu as permissões a uma subpasta depois
      // da construção do índice e cada arquivo retornado será filtrado pelas regras atuais).
      const intersecta = rules.pastas.some(
        (dir) => insideReleased(rootReal, dir) || insideReleased(dir, rootReal),
      );
      if (!intersecta) {
        throw new ToolError(refusal.outside(rootPath, rules.pastas), { blocked: true });
      }
    }
    if (ignored.some((dir) => inside(rootReal, dir))) {
      throw new ToolError(skippedMessage(ignored) + rootPath + " -> " + rootReal);
    }
    const remote = remoteMounts(await Promise.resolve().then(mountTable).catch(() => ""));
    const remotePoints = [...remote];
    if (
      remotePoints.some((point) => inside(rootPath, point) || inside(rootReal, point))
    ) {
      throw new ToolError(remoteSkippedMessage(rootPath, rootReal));
    }
    let rootInfo;
    try {
      rootInfo = await stat(rootReal);
    } catch (error) {
      throw new ToolError(describeError(error, rootPath));
    }
    if (!rootInfo.isDirectory()) {
      throw new ToolError("A raiz não é uma pasta: " + rootPath);
    }
    const rootId = await idOfPath(rootReal);
    if (!rootId || rootId === SEM_IDENTIDADE) {
      throw new ToolError(NO_IDENTITY + rootPath, { blocked: true });
    }
    return { rootPath, rootReal, rootId };
  }

  function indiceEncerrado() {
    return revogado || fechado;
  }

  async function prepararArquivoBanco(chaveRaiz) {
    if (!statePath) {
      throw new ToolError("A pasta de estado do aparelho não está disponível para o índice de código.");
    }
    if (indiceEncerrado()) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }
    const pastaBase = join(statePath, "indices-codigo");
    const pastaRaiz = join(pastaBase, chaveRaiz);
    if ((await tipoDiretorio(pastaBase)) === "outro") {
      throw new ToolError("A pasta de índices de código deste aparelho está inválida.");
    }
    if (indiceEncerrado()) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }
    await mkdir(pastaRaiz, { recursive: true, mode: 0o700 });
    if (indiceEncerrado()) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }
    await chmod(pastaBase, 0o700).catch(() => {});
    await chmod(pastaRaiz, 0o700).catch(() => {});
    if ((await tipoDiretorio(pastaRaiz)) !== "real") {
      throw new ToolError("A pasta do índice de código desta raiz está inválida.");
    }
    const dbPath = join(pastaRaiz, "indice.sqlite");
    const infoAntes = await lstat(dbPath).catch((err) =>
      err.code === "ENOENT" ? null : Promise.reject(err),
    );
    if (infoAntes && (infoAntes.isSymbolicLink() || !infoAntes.isFile())) {
      throw new ToolError("O arquivo de índice SQLite desta raiz está inválido.");
    }
    const fh = await open(dbPath, "a", 0o600);
    try {
      await fh.chmod(0o600).catch(() => {});
    } finally {
      await fh.close();
    }
    await chmod(dbPath, 0o600).catch(() => {});
    return dbPath;
  }

  async function obterOuCriarEstadoRaiz({ chaveRaiz, rootReal, rootId }) {
    if (indiceEncerrado()) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }
    let estado = estadosPorRaiz.get(chaveRaiz);
    if (estado) return estado;

    const preparacao = (async () => {
      if (typeof limit.codigoAtrasarPreparacaoIndice === "function") {
        await limit.codigoAtrasarPreparacaoIndice({ chaveRaiz, raiz: rootReal });
      }
      if (indiceEncerrado()) {
        throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
      }
      const dbPath = await prepararArquivoBanco(chaveRaiz);
      if (indiceEncerrado()) {
        throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
      }
      const aberto = await chamarWorker(
        { acao: "indice_abrir", dbPath },
        { rotulo: rootReal },
      );
      if (indiceEncerrado()) {
        throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
      }
      await chmod(dbPath, 0o600).catch(() => {});
      return { dbPath, aberto };
    })();
    preparacoesAtivas.add(preparacao);
    // O finally devolve outra promessa. Sem o catch, a recusa da preparação
    // (revogação no meio do atraso) vira rejeição sem tratamento.
    preparacao.finally(() => preparacoesAtivas.delete(preparacao)).catch(() => {});

    const { dbPath, aberto } = await preparacao;
    if (indiceEncerrado()) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }

    estado = {
      chaveRaiz,
      rootReal,
      rootId,
      dbPath,
      motor: aberto.motor ?? "typescript",
      versao_motor: aberto.versao_motor ?? "6.0.3",
      geracao: aberto.geracao ?? 0,
      indexados: aberto.indexados ?? 0,
      pendentes: 0,
      pulados: 0,
      construindo: false,
      reconciliando: false,
      concluidoUmaVez: (aberto.geracao ?? 0) > 0,
      invalidado: (aberto.geracao ?? 0) > 0,
      ultimaReconciliacaoMs: 0,
      truncadoPorArquivos: false,
      truncadoPorBytes: false,
      falhaReconciliacao: false,
      arquivosComErro: new Set(),
      arquivosGrandes: new Set(),
      cancelarTarefaAtual: false,
      tarefaAtual: null,
      enumeracaoPronta: Promise.resolve(),
    };
    estadosPorRaiz.set(chaveRaiz, estado);
    return estado;
  }

  async function enumerarArquivosRaiz(estado, modo = "construir") {
    if (typeof limit.codigoDuranteEnumeracaoIndice === "function") {
      await limit.codigoDuranteEnumeracaoIndice({ raiz: estado.rootReal, modo });
    }
    if (revogado || fechado || estado.cancelarTarefaAtual) {
      return { arquivos: [], truncadoPorArquivos: false, abortado: true, blockedIds: new Set() };
    }
    const { rootReal, rootId } = estado;
    const maxArquivos =
      limit.codigoIndiceMaxArquivos ?? LIMITS.codigoIndiceMaxArquivos ?? 60_000;
    const ignored = camada.pastasQueBuscaPula;
    const remote = remoteMounts(await Promise.resolve().then(mountTable).catch(() => ""));
    const remotePoints = [...remote];
    const onRemote = (candidate) => remotePoints.some((point) => inside(candidate, point));
    const { blocked } = await shield();
    const blockedIds = await ids(protectedPaths);
    if (blockedIds.has(SEM_IDENTIDADE)) {
      return { arquivos: [], truncadoPorArquivos: false, abortado: true };
    }
    const rules = await permissions();
    if (rules.ilegivel) {
      return { arquivos: [], truncadoPorArquivos: false, abortado: true };
    }

    const isSkippedPath = (candidate) =>
      onRemote(candidate) ||
      camada.montagemDaSessao(candidate) ||
      ignored.some((dir) => inside(candidate, dir)) ||
      blocked.some((dir) => inside(candidate, dir));

    const isAllowedByRules = (realPath) => {
      if (!rules.pastas) return true;
      return rules.pastas.some((dir) => insideReleased(realPath, dir));
    };

    const dirIntersectsRules = (dirReal) => {
      if (!rules.pastas) return true;
      return rules.pastas.some(
        (dir) => insideReleased(dirReal, dir) || insideReleased(dir, dirReal),
      );
    };

    const visitadosDirs = new Set([rootId]);
    const vistosRel = new Set();
    const filaDirs = [rootReal];
    const arquivos = [];
    let truncadoPorArquivos = false;
    let entradasVistas = 0;

    outer: for (let q = 0; q < filaDirs.length; q++) {
      if (fechado || estado.cancelarTarefaAtual) {
        return { arquivos: [], truncadoPorArquivos: false, abortado: true };
      }
      const dirReal = filaDirs[q];
      filaDirs[q] = null;

      let folder;
      try {
        folder = await opendir(dirReal, { bufferSize: 256 });
      } catch {
        continue;
      }
      const entries = [];
      try {
        for await (const entry of folder) {
          if (fechado || estado.cancelarTarefaAtual) {
            return { arquivos: [], truncadoPorArquivos: false, abortado: true };
          }
          entries.push(entry);
          if ((++entradasVistas & 127) === 0) {
            await cederThread();
          }
        }
      } catch {
        continue;
      }

      entries.sort(byName);
      for (const entry of entries) {
        if (fechado || estado.cancelarTarefaAtual) {
          return { arquivos: [], truncadoPorArquivos: false, abortado: true };
        }
        const nomeLower = entry.name.toLowerCase();
        const full = join(dirReal, entry.name);

        if (entry.isSymbolicLink()) {
          // Links simbólicos: nunca seguimos link para pasta e nunca seguimos link para fora da raiz
          // ou para pasta protegida.
          if (PASTAS_IGNORADAS_CODIGO.has(nomeLower)) continue;
          const alvoReal = await canonical(full).catch(() => null);
          if (!alvoReal || typeof alvoReal !== "string" || alvoReal.startsWith("\0")) continue;
          if (!insideReleased(alvoReal, rootReal) || camada.mesmoCaminho(alvoReal, rootReal)) {
            continue;
          }
          if (isSkippedPath(full) || isSkippedPath(alvoReal)) continue;
          const ext = extname(alvoReal).toLowerCase();
          const linguagem = EXTENSOES_JS_TS[ext];
          if (!linguagem) continue;
          try {
            await guardPath(full, { read: true });
            await guardPath(alvoReal, { read: true });
          } catch {
            continue;
          }
          const infoAlvo = await lstat(alvoReal, { bigint: true }).catch(() => null);
          if (!infoAlvo || !infoAlvo.isFile() || infoAlvo.isSymbolicLink()) continue;
          const idAlvo = camada.identidade(infoAlvo);
          if (!idAlvo || blockedIds.has(idAlvo)) continue;
          const arquivoRel = caminhoRelativoNaRaiz(rootReal, alvoReal, camada);
          if (!arquivoRel || vistosRel.has(arquivoRel)) continue;
          if (arquivos.length >= maxArquivos) {
            truncadoPorArquivos = true;
            break outer;
          }
          vistosRel.add(arquivoRel);
          arquivos.push({
            full,
            fileReal: alvoReal,
            arquivoRel,
            linguagem,
            viaLink: true,
          });
          continue;
        }

        if (entry.isDirectory()) {
          if (PASTAS_IGNORADAS_CODIGO.has(nomeLower)) continue;
          if (isSkippedPath(full)) continue;
          if (!dirIntersectsRules(full)) continue;
          const subId = await idOfPath(full, { seguir: false });
          if (!subId || subId === SEM_IDENTIDADE || blockedIds.has(subId)) continue;
          if (visitadosDirs.has(subId)) continue;
          visitadosDirs.add(subId);
          filaDirs.push(full);
          continue;
        }

        if (entry.isFile()) {
          const ext = extname(entry.name).toLowerCase();
          const linguagem = EXTENSOES_JS_TS[ext];
          if (!linguagem) continue;
          if (isSkippedPath(full)) continue;
          if (!isAllowedByRules(full)) continue;
          const arquivoRel = caminhoRelativoNaRaiz(rootReal, full, camada);
          if (!arquivoRel || vistosRel.has(arquivoRel)) continue;
          if (arquivos.length >= maxArquivos) {
            truncadoPorArquivos = true;
            break outer;
          }
          vistosRel.add(arquivoRel);
          arquivos.push({
            full,
            fileReal: full,
            arquivoRel,
            linguagem,
            viaLink: false,
          });
        }
      }
    }

    return { arquivos, truncadoPorArquivos, abortado: false, blockedIds };
  }

  async function lerArquivoParaIndice(item, estado, blockedIds) {
    try {
      const lido = await lerArquivoCodigoNaRaiz({
        rootReal: estado.rootReal,
        filePath: item.full,
        blockedIds,
      });
      return {
        status: "ok",
        arquivo: lido.arquivoRel,
        linguagem: lido.linguagem,
        tamanho: lido.tamanho,
        mtime_ns: lido.mtimeNs,
        hash: lido.hash,
        texto: lido.texto,
        bytes: lido.bytes,
      };
    } catch (error) {
      if (error?.puladoTamanho) {
        return {
          status: "pulado_tamanho",
          tamanho: error.tamanho,
          mtime_ns: error.mtimeNs,
        };
      }
      return { status: "ignorado" };
    }
  }

  function aplicarRespostaIndice(estado, res) {
    if (!res || typeof res !== "object") return;
    if (res.geracao != null) estado.geracao = res.geracao;
    if (res.indexados != null) estado.indexados = res.indexados;
    if (res.motor) estado.motor = res.motor;
    if (res.versao_motor) estado.versao_motor = res.versao_motor;
    if (!estado.arquivosComErro) estado.arquivosComErro = new Set();
    for (const arq of res.arquivosGravados ?? []) estado.arquivosComErro.delete(String(arq));
    for (const arq of res.arquivosRemovidos ?? []) estado.arquivosComErro.delete(String(arq));
    for (const arq of res.arquivosComErro ?? []) estado.arquivosComErro.add(String(arq));
    if (!estado.arquivosGrandes) estado.arquivosGrandes = new Set();
    for (const arq of res.arquivosGravados ?? []) estado.arquivosGrandes.delete(String(arq));
    for (const arq of res.arquivosRemovidos ?? []) estado.arquivosGrandes.delete(String(arq));
    for (const arq of res.arquivosGrandes ?? []) estado.arquivosGrandes.add(String(arq));
    if (res.truncadoPorBytes) estado.truncadoPorBytes = true;
  }

  async function aguardarVezDoFundo(estado) {
    while (consultasInterativasAtivas > 0 && !fechado && !estado.cancelarTarefaAtual) {
      await cederThread();
    }
  }

  async function pausaEntreLotes(estado) {
    const pausaMs = limit.codigoIndicePausaLoteMs ?? 0;
    if (pausaMs > 0) await dormir(pausaMs);
    else await cederThread();
    await aguardarVezDoFundo(estado);
  }

  function iniciarConstrucaoEmFundo(estado) {
    if (estado.tarefaAtual) return estado.tarefaAtual;
    estado.construindo = true;
    estado.cancelarTarefaAtual = false;
    estado.pulados = 0;
    estado.truncadoPorArquivos = false;
    estado.truncadoPorBytes = false;

    let resolverEnumeracao;
    estado.enumeracaoPronta = new Promise((r) => {
      resolverEnumeracao = r;
    });

    const maxLoteArquivos =
      limit.codigoIndiceLoteArquivos ?? LIMITS.codigoIndiceLoteArquivos ?? 200;
    const maxLoteBytes =
      limit.codigoIndiceLoteBytes ?? LIMITS.codigoIndiceLoteBytes ?? 4 * 1024 * 1024;
    const maxBancoBytes =
      limit.codigoIndiceMaxBytes ?? LIMITS.codigoIndiceMaxBytes ?? 256 * 1024 * 1024;
    const maxAssinatura =
      limit.codigoAssinaturaChars ?? LIMITS.codigoAssinaturaChars ?? 200;

    const tarefa = (async () => {
      try {
        const enumRes = await enumerarArquivosRaiz(estado, "construir");
        if (enumRes.abortado || revogado || fechado || estado.cancelarTarefaAtual) {
          resolverEnumeracao();
          return;
        }
        const fila = enumRes.arquivos;
        const blockedIds = enumRes.blockedIds;
        estado.truncadoPorArquivos = enumRes.truncadoPorArquivos;
        estado.pendentes = fila.length;
        if (typeof limit.codigoAposEnumerarIndice === "function") {
          await limit.codigoAposEnumerarIndice({ raiz: estado.rootReal, total: fila.length });
        }
        if (revogado || fechado || estado.cancelarTarefaAtual) {
          resolverEnumeracao();
          return;
        }
        resolverEnumeracao();

        if (fila.length === 0) {
          await aguardarVezDoFundo(estado);
          if (!fechado && !estado.cancelarTarefaAtual) {
            const res = await chamarWorker(
              {
                acao: "indice_aplicar_lote",
                dbPath: estado.dbPath,
                arquivos: [],
                removidos: [],
                apenasMtime: [],
                maxAssinatura,
                maxBancoBytes,
                forcarCommitGeracao: estado.geracao === 0,
              },
              { rotulo: estado.rootReal, timeoutMs: 30_000 },
            );
            aplicarRespostaIndice(estado, res);
            estado.concluidoUmaVez = true;
            estado.invalidado = false;
            estado.ultimaReconciliacaoMs = Date.now();
          }
          return;
        }

        let cursorFila = 0;
        while (cursorFila < fila.length && !fechado && !estado.cancelarTarefaAtual) {
          const infoDb = await stat(estado.dbPath).catch(() => null);
          if (infoDb && maxBancoBytes > 0 && infoDb.size >= maxBancoBytes) {
            estado.truncadoPorBytes = true;
            estado.pendentes = 0;
            break;
          }

          const lote = [];
          let bytesNoLote = 0;
          let processadosNestaRodada = 0;

          while (
            cursorFila < fila.length &&
            lote.length < maxLoteArquivos &&
            bytesNoLote < maxLoteBytes &&
            !fechado &&
            !estado.cancelarTarefaAtual
          ) {
            const item = fila[cursorFila++];
            processadosNestaRodada++;
            const lido = await lerArquivoParaIndice(item, estado, blockedIds);
            if (lido.status === "pulado_tamanho") {
              estado.pulados++;
            } else if (lido.status === "ok") {
              lote.push(lido);
              bytesNoLote += lido.bytes;
            }
            if ((processadosNestaRodada & 15) === 0) {
              await cederThread();
            }
          }

          if (fechado || estado.cancelarTarefaAtual) break;

          await aguardarVezDoFundo(estado);
          if (fechado || estado.cancelarTarefaAtual) break;

          if (lote.length > 0 || (cursorFila >= fila.length && estado.geracao === 0)) {
            const res = await chamarWorker(
              {
                acao: "indice_aplicar_lote",
                dbPath: estado.dbPath,
                arquivos: lote,
                removidos: [],
                apenasMtime: [],
                maxAssinatura,
                maxBancoBytes,
                forcarCommitGeracao: estado.geracao === 0 && cursorFila >= fila.length,
              },
              { rotulo: estado.rootReal, timeoutMs: 30_000 },
            );
            aplicarRespostaIndice(estado, res);
            if (res.truncadoPorBytes) {
              estado.truncadoPorBytes = true;
              estado.pendentes = 0;
              break;
            }
          }

          estado.pendentes = Math.max(0, fila.length - cursorFila);

          const infoDbDepois = await stat(estado.dbPath).catch(() => null);
          if (infoDbDepois && maxBancoBytes > 0 && infoDbDepois.size >= maxBancoBytes) {
            estado.truncadoPorBytes = true;
            estado.pendentes = 0;
            break;
          }

          if (cursorFila < fila.length) {
            await pausaEntreLotes(estado);
          }
        }

        if (!fechado && !estado.cancelarTarefaAtual) {
          estado.pendentes = 0;
          estado.concluidoUmaVez = true;
          estado.invalidado = false;
          estado.ultimaReconciliacaoMs = Date.now();
        }
      } catch {
        // Falha em fundo preserva o que já foi comitado e permite nova tentativa na próxima busca.
      } finally {
        resolverEnumeracao();
        estado.construindo = false;
        if (estado.tarefaAtual === tarefa) {
          estado.tarefaAtual = null;
        }
        armarIdleTimer();
      }
    })();

    estado.tarefaAtual = tarefa;
    return tarefa;
  }

  function iniciarReconciliacaoEmFundo(estado) {
    if (estado.tarefaAtual) return estado.tarefaAtual;
    estado.reconciliando = true;
    estado.cancelarTarefaAtual = false;

    const maxLoteArquivos =
      limit.codigoIndiceLoteArquivos ?? LIMITS.codigoIndiceLoteArquivos ?? 200;
    const maxLoteBytes =
      limit.codigoIndiceLoteBytes ?? LIMITS.codigoIndiceLoteBytes ?? 4 * 1024 * 1024;
    const maxBancoBytes =
      limit.codigoIndiceMaxBytes ?? LIMITS.codigoIndiceMaxBytes ?? 256 * 1024 * 1024;
    const maxAssinatura =
      limit.codigoAssinaturaChars ?? LIMITS.codigoAssinaturaChars ?? 200;
    const maxArquivoBytes =
      limit.codigoArquivoBytes ?? LIMITS.codigoArquivoBytes ?? 2 * 1024 * 1024;

    const tarefa = (async () => {
      try {
        const [atuaisNoBanco, enumRes] = await Promise.all([
          chamarWorker(
            { acao: "indice_listar_arquivos", dbPath: estado.dbPath },
            { rotulo: estado.rootReal, timeoutMs: 30_000 },
          ),
          enumerarArquivosRaiz(estado, "reconciliar"),
        ]);
        if (enumRes.abortado || fechado || estado.cancelarTarefaAtual) return;

        estado.truncadoPorArquivos = enumRes.truncadoPorArquivos;
        const blockedIds = enumRes.blockedIds;
        const mapaBanco = new Map();
        for (const row of atuaisNoBanco.arquivos ?? []) {
          mapaBanco.set(row.arquivo, row);
        }

        const vistosAgora = new Set();
        const candidatosMudanca = [];
        let puladosAgora = 0;
        let verificados = 0;

        for (const item of enumRes.arquivos) {
          if (fechado || estado.cancelarTarefaAtual) return;
          vistosAgora.add(item.arquivoRel);
          if ((++verificados & 31) === 0) await cederThread();

          const anterior = mapaBanco.get(item.arquivoRel);
          if (!anterior) {
            candidatosMudanca.push({ item, anterior: null });
            continue;
          }

          const info = await lstat(item.fileReal, { bigint: true }).catch(() => null);
          if (!info || !info.isFile() || info.isSymbolicLink()) {
            vistosAgora.delete(item.arquivoRel);
            continue;
          }
          const tamanho = Number(info.size);
          if (tamanho > maxArquivoBytes) {
            puladosAgora++;
            vistosAgora.delete(item.arquivoRel);
            continue;
          }
          const mtimeNs = String(info.mtimeNs);
          if (tamanho === Number(anterior.tamanho) && mtimeNs === String(anterior.mtime_ns)) {
            continue;
          }
          candidatosMudanca.push({ item, anterior });
        }

        const removidos = [];
        for (const arqAntigo of mapaBanco.keys()) {
          if (!vistosAgora.has(arqAntigo)) {
            removidos.push(arqAntigo);
          }
        }
        // Arquivo que falhou na extração nunca entra no banco: se sumiu, deixa de contar como erro.
        for (const arqErro of [...(estado.arquivosComErro ?? [])]) {
          if (!vistosAgora.has(arqErro)) estado.arquivosComErro.delete(arqErro);
        }
        for (const arqGrande of [...(estado.arquivosGrandes ?? [])]) {
          if (!vistosAgora.has(arqGrande)) estado.arquivosGrandes.delete(arqGrande);
        }

        estado.pulados = puladosAgora;
        estado.pendentes = candidatosMudanca.length;

        if (removidos.length === 0 && candidatosMudanca.length === 0) {
          estado.pendentes = 0;
          estado.invalidado = false;
          estado.falhaReconciliacao = false;
          estado.ultimaReconciliacaoMs = Date.now();
          return;
        }

        let cursorCand = 0;
        let removidosPendentes = removidos;

        while (
          (cursorCand < candidatosMudanca.length || removidosPendentes.length > 0) &&
          !fechado &&
          !estado.cancelarTarefaAtual
        ) {
          const loteArquivos = [];
          const loteApenasMtime = [];
          let bytesNoLote = 0;

          while (
            cursorCand < candidatosMudanca.length &&
            loteArquivos.length + loteApenasMtime.length < maxLoteArquivos &&
            bytesNoLote < maxLoteBytes &&
            !fechado &&
            !estado.cancelarTarefaAtual
          ) {
            const { item, anterior } = candidatosMudanca[cursorCand++];
            const lido = await lerArquivoParaIndice(item, estado, blockedIds);
            if (lido.status === "pulado_tamanho") {
              estado.pulados++;
              if (anterior) removidosPendentes.push(item.arquivoRel);
            } else if (lido.status === "ignorado") {
              if (anterior) removidosPendentes.push(item.arquivoRel);
            } else if (lido.status === "ok") {
              if (anterior && anterior.hash === lido.hash) {
                loteApenasMtime.push({
                  arquivo: lido.arquivo,
                  tamanho: lido.tamanho,
                  mtime_ns: lido.mtime_ns,
                });
              } else {
                loteArquivos.push(lido);
                bytesNoLote += lido.bytes;
              }
            }
            if ((cursorCand & 15) === 0) await cederThread();
          }

          if (fechado || estado.cancelarTarefaAtual) break;
          await aguardarVezDoFundo(estado);
          if (fechado || estado.cancelarTarefaAtual) break;

          if (
            removidosPendentes.length > 0 ||
            loteArquivos.length > 0 ||
            loteApenasMtime.length > 0
          ) {
            const res = await chamarWorker(
              {
                acao: "indice_aplicar_lote",
                dbPath: estado.dbPath,
                arquivos: loteArquivos,
                removidos: removidosPendentes,
                apenasMtime: loteApenasMtime,
                maxAssinatura,
                maxBancoBytes,
                forcarCommitGeracao: false,
              },
              { rotulo: estado.rootReal, timeoutMs: 30_000 },
            );
            removidosPendentes = [];
            aplicarRespostaIndice(estado, res);
            if (res.truncadoPorBytes) {
              estado.truncadoPorBytes = true;
              estado.pendentes = 0;
              break;
            }
          }

          estado.pendentes = Math.max(0, candidatosMudanca.length - cursorCand);
          if (cursorCand < candidatosMudanca.length) {
            await pausaEntreLotes(estado);
          }
        }

        if (!revogado && !fechado && !estado.cancelarTarefaAtual) {
          estado.pendentes = 0;
          estado.invalidado = false;
          estado.falhaReconciliacao = false;
          estado.ultimaReconciliacaoMs = Date.now();
        }
      } catch {
        estado.falhaReconciliacao = true;
      } finally {
        estado.reconciliando = false;
        if (estado.tarefaAtual === tarefa) {
          estado.tarefaAtual = null;
        }
        armarIdleTimer();
      }
    })();

    estado.tarefaAtual = tarefa;
    return tarefa;
  }

  async function verificarArquivoResultadoAtual(rootReal, arquivoRel) {
    const partes = String(arquivoRel).split("/").filter(Boolean);
    if (partes.length === 0 || partes.some((p) => p === "." || p === "..")) return false;
    const full = join(rootReal, ...partes);
    try {
      const real = await canonical(full);
      if (typeof real !== "string" || real.startsWith("\0")) return false;
      if (!insideReleased(real, rootReal) || camada.mesmoCaminho(real, rootReal)) return false;
      await guardPath(full, { read: true });
      if (!camada.mesmoCaminho(real, full)) {
        await guardPath(real, { read: true });
      }
      // guardPath confere a identidade de cada componente (link rígido para protegido incluso).
      return true;
    } catch {
      return false;
    }
  }

  async function codigoSimbolosPorNome({ raiz, nome, tipo, cursor }, { signal } = {}) {
    const minNome = limit.codigoBuscaNomeMinChars ?? LIMITS.codigoBuscaNomeMinChars ?? 2;
    const maxNome = limit.codigoBuscaNomeMaxChars ?? LIMITS.codigoBuscaNomeMaxChars ?? 200;
    const maxCursor = Math.min(
      limit.codigoCursorChars ?? LIMITS.codigoCursorChars ?? CURSOR_MAXIMO,
      CURSOR_MAXIMO,
    );

    if (
      typeof nome !== "string" ||
      nome.length < minNome ||
      nome.length > maxNome ||
      nome.includes("\0")
    ) {
      throw new ToolError(
        "Na busca por nome no projeto, o parâmetro nome é obrigatório e deve ter entre " +
          minNome +
          " e " +
          maxNome +
          " caracteres.",
      );
    }
    if (tipo !== undefined && !CODIGO_TIPOS_SIMBOLO.includes(tipo)) {
      throw new ToolError("Tipo de símbolo inválido: " + String(tipo));
    }
    if (
      cursor !== undefined &&
      (typeof cursor !== "string" ||
        cursor.length < 1 ||
        cursor.length > maxCursor ||
        cursor.includes("\0"))
    ) {
      throw new ToolError("O cursor da busca por nome deve ser uma string opaca válida.");
    }

    const { rootReal, rootId } = await validarRaizParaBusca(raiz);
    const chaveRaiz = createHash("sha256")
      .update(rootReal + "\0" + rootId)
      .digest("hex");
    const nomeMinusculo = nome.toLowerCase();

    const cursorPagina =
      cursor !== undefined
        ? decodificarCursor(cursor, { chaveRaiz, nomeMinusculo, tipo, ToolError })
        : null;

    const estado = await obterOuCriarEstadoRaiz({ chaveRaiz, rootReal, rootId });
    const reconciliarMs =
      limit.codigoIndiceReconciliarMs ??
      limit.codigoReconciliarMs ??
      LIMITS.codigoIndiceReconciliarMs ??
      30_000;
    const esperaMs = limit.codigoIndiceEsperaMs ?? LIMITS.codigoIndiceEsperaMs ?? 100;

    if (!estado.tarefaAtual) {
      if (!estado.concluidoUmaVez) {
        iniciarConstrucaoEmFundo(estado);
      } else if (
        estado.invalidado ||
        Date.now() - estado.ultimaReconciliacaoMs >= reconciliarMs
      ) {
        iniciarReconciliacaoEmFundo(estado);
      }
    }

    if (estado.tarefaAtual) {
      await estado.enumeracaoPronta;
      if (esperaMs > 0 && estado.tarefaAtual) {
        await Promise.race([estado.tarefaAtual, dormir(esperaMs)]);
      }
    }

    if (cursorPagina && cursorPagina.geracao !== estado.geracao) {
      throw new ToolError("O índice mudou desde a página anterior; refaça a busca.");
    }

    const maxPagina = limit.codigoBuscaPagina ?? LIMITS.codigoBuscaPagina ?? 100;
    const loteSql = Math.max(maxPagina * 2, 200);
    const cachePermissao = new Map();
    const arquivoPermitido = (arqRel) => {
      let prom = cachePermissao.get(arqRel);
      if (!prom) {
        prom = verificarArquivoResultadoAtual(rootReal, arqRel);
        cachePermissao.set(arqRel, prom);
      }
      return prom;
    };

    const candidatos = [];
    let haMaisNoBanco = false;
    let aposChave = null;
    let aposId = cursorPagina?.id ?? null;
    let geracaoConsulta = cursorPagina?.geracao ?? null;

    consultasInterativasAtivas++;
    try {
      while (candidatos.length <= maxPagina) {
        const buscaRes = await chamarWorker(
          {
            acao: "indice_buscar",
            dbPath: estado.dbPath,
            nomeMinusculo,
            tipo: tipo ?? null,
            aposChave,
            aposId,
            geracaoEsperada: geracaoConsulta,
            limite: loteSql,
          },
          { signal, rotulo: rootReal },
        );
        if (
          buscaRes.geracaoAlterada ||
          buscaRes.ancoraAusente ||
          (geracaoConsulta != null && buscaRes.geracao !== geracaoConsulta)
        ) {
          throw new ToolError("O índice mudou desde a página anterior; refaça a busca.");
        }
        aposId = null;
        estado.geracao = buscaRes.geracao ?? estado.geracao;
        estado.indexados = buscaRes.indexados ?? estado.indexados;
        estado.motor = buscaRes.motor ?? estado.motor;
        estado.versao_motor = buscaRes.versao_motor ?? estado.versao_motor;
        if (geracaoConsulta == null) geracaoConsulta = estado.geracao;

        const linhas = buscaRes.linhas ?? [];
        if (linhas.length === 0) break;

        for (const row of linhas) {
          const chaveRow = [
            Number(row.ordem_match),
            String(row.arquivo),
            Number(row.inicio_linha),
            Number(row.inicio_coluna),
            Number(row.nome_linha),
            Number(row.nome_coluna),
            Number(row.id),
          ];
          aposChave = chaveRow;
          if (!(await arquivoPermitido(row.arquivo))) continue;

          if (candidatos.length >= maxPagina) {
            haMaisNoBanco = true;
            break;
          }
          candidatos.push({
            _id: Number(row.id),
            simbolo: {
              arquivo: row.arquivo,
              nome: row.nome,
              tipo: row.tipo,
              nome_qualificado: row.nome_qualificado,
              assinatura: row.assinatura,
              exportado: Boolean(row.exportado),
              inicio: { linha: Number(row.inicio_linha), coluna: Number(row.inicio_coluna) },
              fim: { linha: Number(row.fim_linha), coluna: Number(row.fim_coluna) },
              nome_em: { linha: Number(row.nome_linha), coluna: Number(row.nome_coluna) },
            },
          });
        }

        if (haMaisNoBanco || linhas.length < loteSql) break;
      }
    } finally {
      consultasInterativasAtivas = Math.max(0, consultasInterativasAtivas - 1);
    }

    const maxArquivos =
      limit.codigoIndiceMaxArquivos ?? LIMITS.codigoIndiceMaxArquivos ?? 60_000;
    const comErro = estado.arquivosComErro?.size ?? 0;
    const totalConhecido = estado.indexados + estado.pendentes;

    let cobertura = "completa_no_escopo";
    let aviso;
    if (estado.reconciliando) {
      cobertura = "parcial";
      aviso =
        "O índice está sendo reconciliado; a cobertura é parcial e uma lista vazia não significa ausência.";
    } else if (estado.construindo || estado.pendentes > 0 || !estado.concluidoUmaVez) {
      cobertura = "parcial";
      aviso =
        "O índice ainda está sendo construído (" +
        estado.indexados +
        " de " +
        totalConhecido +
        " arquivos); repita em alguns segundos.";
    } else if (estado.falhaReconciliacao) {
      cobertura = "parcial";
      aviso =
        "A reconciliação do índice falhou; a cobertura é parcial. Repita em alguns segundos.";
    } else if (estado.truncadoPorArquivos) {
      cobertura = "parcial";
      aviso =
        "O índice atingiu o limite de " +
        maxArquivos +
        " arquivos JS/TS nesta raiz; a cobertura é parcial.";
    } else if (estado.truncadoPorBytes) {
      cobertura = "parcial";
      aviso =
        "O índice atingiu o limite de tamanho de banco SQLite nesta raiz; a cobertura é parcial.";
    } else if ((estado.arquivosGrandes?.size ?? 0) > 0) {
      cobertura = "parcial";
      aviso =
        estado.arquivosGrandes.size +
        " arquivo(s) não couberam no limite de tamanho de banco SQLite do índice; a cobertura é parcial.";
    } else if (comErro > 0) {
      cobertura = "parcial";
      aviso =
        "Não foi possível extrair símbolos de " +
        comErro +
        " arquivo(s); a cobertura é parcial.";
    }

    return fit(
      (count) => {
        const escolhidos = candidatos.slice(0, count);
        const entregues = escolhidos.map((c) => c.simbolo);
        const haMais = count < candidatos.length || haMaisNoBanco;
        const proximoCursor =
          haMais && escolhidos.length > 0
            ? codificarCursor({
                chaveRaiz,
                nomeMinusculo,
                tipo,
                geracao: estado.geracao,
                id: escolhidos[escolhidos.length - 1]._id,
                ToolError,
              })
            : undefined;
        return {
          raiz: rootReal,
          motor: estado.motor,
          versao_motor: estado.versao_motor,
          geracao: estado.geracao,
          cobertura,
          indexados: estado.indexados,
          pendentes: estado.pendentes,
          pulados: estado.pulados,
          com_erro: comErro,
          simbolos: entregues,
          ...(proximoCursor ? { proximo_cursor: proximoCursor } : {}),
          ...(aviso ? { aviso } : {}),
        };
      },
      candidatos.length,
      candidatos.length > 0 ? 1 : 0,
    );
  }

  async function codigo_simbolos(payload, options = {}) {
    if (payload && payload.arquivo !== undefined) {
      return codigoSimbolosPorArquivo(payload, options);
    }
    return codigoSimbolosPorNome(payload ?? {}, options);
  }

  // ---------- Semântica JS/TS com Language Service em host virtual (lote 3) ----------

  function parseJsonComComentarios(texto) {
    if (typeof texto !== "string") return null;
    const s = texto.replace(/^\uFEFF/, "");
    let limpo = "";
    let i = 0;
    let emString = false;
    while (i < s.length) {
      const ch = s[i];
      if (emString) {
        limpo += ch;
        if (ch === "\\" && i + 1 < s.length) {
          limpo += s[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') emString = false;
        i++;
        continue;
      }
      if (ch === '"') {
        emString = true;
        limpo += ch;
        i++;
        continue;
      }
      if (ch === "/" && s[i + 1] === "/") {
        i += 2;
        while (i < s.length && s[i] !== "\n") i++;
        continue;
      }
      if (ch === "/" && s[i + 1] === "*") {
        i += 2;
        while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
        i += 2;
        continue;
      }
      limpo += ch;
      i++;
    }
    // Remove vírgulas pendentes antes de } ou ] fora de strings
    let semVirgulaFinal = "";
    i = 0;
    emString = false;
    while (i < limpo.length) {
      const ch = limpo[i];
      if (emString) {
        semVirgulaFinal += ch;
        if (ch === "\\" && i + 1 < limpo.length) {
          semVirgulaFinal += limpo[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') emString = false;
        i++;
        continue;
      }
      if (ch === '"') {
        emString = true;
        semVirgulaFinal += ch;
        i++;
        continue;
      }
      if (ch === ",") {
        let j = i + 1;
        while (j < limpo.length && /\s/.test(limpo[j])) j++;
        if (limpo[j] === "}" || limpo[j] === "]") {
          i++;
          continue;
        }
      }
      semVirgulaFinal += ch;
      i++;
    }
    try {
      const obj = JSON.parse(semVirgulaFinal);
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch {
      return null;
    }
  }

  function normalizarCaminhoRelativo(rel) {
    const str = String(rel ?? "").replaceAll("\\", "/");
    const partes = [];
    for (const seg of str.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (partes.length === 0) return null;
        partes.pop();
      } else {
        partes.push(seg);
      }
    }
    return partes.join("/");
  }

  function dirRelativoDe(arquivoRel) {
    const idx = arquivoRel.lastIndexOf("/");
    return idx > 0 ? arquivoRel.slice(0, idx) : "";
  }

  async function tentarLerConfigNaRaiz({ rootReal, filePath, blockedIds }) {
    const info = await lstat(filePath).catch(() => null);
    if (!info || (!info.isFile() && !info.isSymbolicLink())) return null;
    try {
      return await lerArquivoCodigoNaRaiz({
        rootReal,
        filePath,
        blockedIds,
        extensoesPermitidas: EXTENSOES_CONFIG_JSON,
      });
    } catch {
      return null;
    }
  }

  async function descobrirTsconfigNaRaiz({ rootReal, fileReal, blockedIds }) {
    let dirAtual = dirname(fileReal);
    let configPrincipal = null;

    while (true) {
      if (!insideReleased(dirAtual, rootReal)) break;
      for (const nomeConfig of ["tsconfig.json", "jsconfig.json"]) {
        const candidato = join(dirAtual, nomeConfig);
        const lido = await tentarLerConfigNaRaiz({
          rootReal,
          filePath: candidato,
          blockedIds,
        });
        if (lido) {
          configPrincipal = lido;
          break;
        }
      }
      if (configPrincipal || camada.mesmoCaminho(dirAtual, rootReal)) break;
      const pai = dirname(dirAtual);
      if (camada.mesmoCaminho(pai, dirAtual)) break;
      dirAtual = pai;
    }

    if (!configPrincipal) {
      return {
        tsconfigRel: null,
        tsconfigDirRel: "",
        cadeia: [],
        configHash: "default",
        baseUrlRel: null,
        pathsBaseRel: "",
        pathsMap: null,
        typesPacotes: [],
        extendsForaDaRaiz: false,
      };
    }

    const visitados = new Set();
    const cadeia = [];
    let extendsForaDaRaiz = false;

    const carregarRecursivo = async (lidoAtual, nivel) => {
      if (nivel > 8 || visitados.has(lidoAtual.fileReal)) return;
      visitados.add(lidoAtual.fileReal);

      const jsonObj = parseJsonComComentarios(lidoAtual.texto);
      const rawExtends = jsonObj?.extends;
      const listaExtends = Array.isArray(rawExtends)
        ? rawExtends.filter((x) => typeof x === "string" && x.trim())
        : typeof rawExtends === "string" && rawExtends.trim()
          ? [rawExtends.trim()]
          : [];

      const pastaBase = dirname(lidoAtual.fileReal);
      for (const extSpec of listaExtends) {
        const candidatos = [
          resolve(pastaBase, extSpec),
          ...(extSpec.toLowerCase().endsWith(".json")
            ? []
            : [resolve(pastaBase, extSpec + ".json"), resolve(pastaBase, extSpec, "tsconfig.json")]),
        ];
        const algumDentro = candidatos.some(
          (c) => insideReleased(c, rootReal) && !camada.mesmoCaminho(c, rootReal),
        );
        if (!algumDentro) {
          extendsForaDaRaiz = true;
          continue;
        }
        let baseLido = null;
        for (const cand of candidatos) {
          if (!insideReleased(cand, rootReal) || camada.mesmoCaminho(cand, rootReal)) {
            continue;
          }
          baseLido = await tentarLerConfigNaRaiz({
            rootReal,
            filePath: cand,
            blockedIds,
          });
          if (baseLido) break;
        }
        if (baseLido) {
          await carregarRecursivo(baseLido, nivel + 1);
        } else {
          // Pode ser que o extends apontasse para um link para fora da raiz recusado pela guarda
          const primeiro = candidatos[0];
          const realCand = await canonical(primeiro).catch(() => null);
          if (realCand && (!insideReleased(realCand, rootReal) || camada.mesmoCaminho(realCand, rootReal))) {
            extendsForaDaRaiz = true;
          }
        }
      }

      const dirRel = dirRelativoDe(lidoAtual.arquivoRel);
      cadeia.push({
        arquivoRel: lidoAtual.arquivoRel,
        dirRel,
        texto: lidoAtual.texto,
        hash: lidoAtual.hash,
        jsonObj,
        baseUrlOriginal:
          typeof jsonObj?.compilerOptions?.baseUrl === "string"
            ? jsonObj.compilerOptions.baseUrl
            : undefined,
      });
    };

    await carregarRecursivo(configPrincipal, 0);

    let baseUrlRel = null;
    let pathsBaseRel = dirRelativoDe(configPrincipal.arquivoRel);
    let pathsMap = null;
    let typesPacotes = [];

    for (const item of cadeia) {
      const co = item.jsonObj?.compilerOptions;
      if (!co || typeof co !== "object") continue;
      if (typeof co.baseUrl === "string" && co.baseUrl.trim()) {
        const combinado = item.dirRel
          ? item.dirRel + "/" + co.baseUrl.trim()
          : co.baseUrl.trim();
        baseUrlRel = normalizarCaminhoRelativo(combinado) ?? "";
      }
      if (co.paths && typeof co.paths === "object" && !Array.isArray(co.paths)) {
        pathsMap = co.paths;
        pathsBaseRel = item.dirRel;
      }
      if (Array.isArray(co.types)) {
        const lista = [];
        for (const entrada of co.types) {
          if (typeof entrada !== "string") continue;
          const pkg = nomePacoteDeTypes(entrada.trim());
          if (pkg) lista.push(pkg);
        }
        typesPacotes = lista;
      }
    }

    const configHash = hashTexto(
      cadeia.map((c) => c.arquivoRel + ":" + c.hash).join("|"),
      32,
    );

    return {
      tsconfigRel: configPrincipal.arquivoRel,
      tsconfigDirRel: dirRelativoDe(configPrincipal.arquivoRel),
      cadeia: cadeia.map(({ arquivoRel, dirRel, texto, baseUrlOriginal }) => ({
        arquivoRel,
        dirRel,
        texto,
        baseUrlOriginal,
      })),
      configHash,
      baseUrlRel,
      pathsBaseRel,
      pathsMap,
      typesPacotes,
      extendsForaDaRaiz,
    };
  }

  function extrairSpecifiersDeCodigo(texto) {
    const specs = new Set();
    const s = String(texto ?? "");
    const padroes = [
      /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"'\r\n]+)["']/g,
      /\b(?:import|require)\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g,
      /\/\/\/\s*<reference\s+(?:path|types)\s*=\s*["']([^"'\r\n]+)["']/g,
    ];
    for (const re of padroes) {
      let m;
      while ((m = re.exec(s)) !== null) {
        const val = m[1]?.trim();
        if (val && !val.includes("\0")) specs.add(val);
      }
    }
    return [...specs];
  }

  function nomePacoteDeSpecifier(spec) {
    if (!spec || spec.startsWith(".") || spec.startsWith("/")) return null;
    // "node:fs" não é um pacote em node_modules; os tipos vivem em @types/node.
    if (spec.startsWith("node:")) {
      const resto = spec.slice("node:".length);
      if (!resto || resto.startsWith("/") || resto.includes(":")) return null;
      return "@types/node";
    }
    const partes = spec.split("/");
    if (spec.startsWith("@")) {
      if (partes.length < 2 || !partes[0] || !partes[1]) return null;
      return partes[0] + "/" + partes[1];
    }
    return partes[0] || null;
  }

  function extrairReferenciasTripleSlash(texto) {
    const refs = [];
    const re = /\/\/\/\s*<reference\s+(path|types)\s*=\s*["']([^"'\r\n]+)["']/gi;
    const s = String(texto ?? "");
    let m;
    while ((m = re.exec(s)) !== null) {
      const spec = m[2]?.trim();
      if (!spec || spec.includes("\0")) continue;
      refs.push({ tipo: m[1].toLowerCase() === "types" ? "types" : "path", spec });
    }
    return refs;
  }

  function nomePacoteDeTypes(spec) {
    const nome = String(spec ?? "").trim();
    if (
      !nome ||
      nome.startsWith(".") ||
      nome.startsWith("/") ||
      nome.includes("\0") ||
      nome.includes("\\")
    ) {
      return null;
    }
    if (nome.startsWith("node:")) return "@types/node";
    if (nome.startsWith("@")) {
      const partes = nome.split("/");
      if (partes.length < 2 || !partes[0] || !partes[1]) return null;
      return partes[0] + "/" + partes[1];
    }
    if (nome.includes("/")) return null;
    return "@types/" + nome;
  }

  function expandirCandidatosExtensao(baseRel, mapaArquivos) {
    const encontrar = (rel) => {
      if (rel === null || rel === undefined) return null;
      if (mapaArquivos.has(rel)) return rel;
      return null;
    };

    const direto = encontrar(baseRel);
    if (direto) return direto;

    const exts = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".cts", ".d.mts", ".d.cts", ".mjs", ".cjs"];
    for (const ext of exts) {
      const hit = encontrar(baseRel + ext);
      if (hit) return hit;
    }

    // Em ESM TypeScript é comum importar "./mod.js" ou "./mod.mjs" quando o fonte é "./mod.ts" ou "./mod.mts"
    const matchJsExt = baseRel.match(/\.(m?js|cjs|jsx)$/i);
    if (matchJsExt) {
      const semExt = baseRel.slice(0, -matchJsExt[0].length);
      for (const ext of [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"]) {
        const hit = encontrar(semExt + ext);
        if (hit) return hit;
      }
    }

    const prefixoIndex = baseRel ? baseRel + "/index" : "index";
    for (const ext of exts) {
      const hit = encontrar(prefixoIndex + ext);
      if (hit) return hit;
    }
    return null;
  }

  function resolverSpecifierParaArquivoLocal(
    spec,
    deArquivoRel,
    { baseUrlRel, pathsBaseRel, pathsMap },
    mapaArquivos,
  ) {
    const candidatosBase = [];

    if (spec.startsWith("./") || spec.startsWith("../")) {
      const dirDe = dirRelativoDe(deArquivoRel);
      const norm = normalizarCaminhoRelativo(dirDe ? dirDe + "/" + spec : spec);
      if (norm !== null) candidatosBase.push(norm);
    } else {
      if (pathsMap && typeof pathsMap === "object") {
        const baseParaPaths = baseUrlRel !== null ? baseUrlRel : (pathsBaseRel ?? "");
        for (const [padrao, alvos] of Object.entries(pathsMap)) {
          if (!Array.isArray(alvos)) continue;
          const idxStar = padrao.indexOf("*");
          let capturado = null;
          if (idxStar === -1) {
            if (spec === padrao) capturado = "";
          } else {
            const pre = padrao.slice(0, idxStar);
            const pos = padrao.slice(idxStar + 1);
            if (
              spec.startsWith(pre) &&
              spec.endsWith(pos) &&
              spec.length >= pre.length + pos.length
            ) {
              capturado = spec.slice(pre.length, spec.length - pos.length);
            }
          }
          if (capturado !== null) {
            for (const alvo of alvos) {
              if (typeof alvo !== "string") continue;
              const substituido = idxStar === -1 ? alvo : alvo.replace("*", capturado);
              const combinado = baseParaPaths
                ? baseParaPaths + "/" + substituido
                : substituido;
              const norm = normalizarCaminhoRelativo(combinado);
              if (norm !== null) candidatosBase.push(norm);
            }
          }
        }
      }
      if (baseUrlRel !== null) {
        const combinado = baseUrlRel ? baseUrlRel + "/" + spec : spec;
        const norm = normalizarCaminhoRelativo(combinado);
        if (norm !== null) candidatosBase.push(norm);
      }
    }

    for (const cand of candidatosBase) {
      const resolvido = expandirCandidatosExtensao(cand, mapaArquivos);
      if (resolvido) return resolvido;
    }
    return null;
  }

  function extrairIdentificadorNaPosicao(texto, linha1Based, coluna1Based) {
    const linhas = String(texto ?? "").split(/\r?\n/);
    const idx = Number(linha1Based) - 1;
    if (idx < 0 || idx >= linhas.length) return null;
    const linha = linhas[idx];
    const col = Math.max(0, Math.min(Number(coluna1Based) - 1, linha.length));
    const ehCharId = (ch) => Boolean(ch && /[\p{ID_Continue}$_]/u.test(ch));
    let ini = col;
    if (ini > 0 && !ehCharId(linha[ini]) && ehCharId(linha[ini - 1])) {
      ini--;
    }
    while (ini > 0 && ehCharId(linha[ini - 1])) ini--;
    let fim = col;
    while (fim < linha.length && ehCharId(linha[fim])) fim++;
    const token = linha.slice(ini, fim).trim();
    return token.length >= 2 ? token : null;
  }

  function extrairNomePacoteDeCaminhoNodeModules(arquivoRel) {
    const partes = String(arquivoRel ?? "").split("/");
    const idx = partes.lastIndexOf("node_modules");
    if (idx === -1 || idx + 1 >= partes.length) return null;
    const p1 = partes[idx + 1];
    if (p1 === "@types" && idx + 2 < partes.length) {
      const tName = partes[idx + 2];
      // @types/escopo__pacote continua sendo @escopo/pacote; o resto fica @types/<nome>.
      return tName.includes("__") ? "@" + tName.replace("__", "/") : "@types/" + tName;
    }
    if (p1.startsWith("@") && idx + 2 < partes.length) {
      return p1 + "/" + partes[idx + 2];
    }
    return p1;
  }

  async function coletarTiposDePacoteNodeModules({
    rootReal,
    pkgDir,
    pkgName,
    blockedIds,
    orcamentoRestanteBytes,
  }) {
    const resultados = [];
    let bytesUsados = 0;
    let recusado = false;

    const infoRoot = await lstat(pkgDir).catch(() => null);
    if (!infoRoot) return { resultados, bytesUsados, truncado: false, recusado: false };
    const pkgDirReal = await canonical(pkgDir).catch(() => null);
    if (
      !pkgDirReal ||
      typeof pkgDirReal !== "string" ||
      pkgDirReal.startsWith("\0") ||
      !insideReleased(pkgDirReal, rootReal) ||
      camada.mesmoCaminho(pkgDirReal, rootReal)
    ) {
      return { resultados, bytesUsados, truncado: false, recusado: false };
    }
    try {
      await guardPath(pkgDir, { read: true });
      await guardPath(pkgDirReal, { read: true });
    } catch {
      return { resultados, bytesUsados, truncado: false, recusado: true };
    }

    const pkgJsonPath = join(pkgDirReal, "package.json");
    let lidoPkgJson = null;
    try {
      lidoPkgJson = carimbarLeitura(
        await lerArquivoCodigoNaRaiz({
          rootReal,
          filePath: pkgJsonPath,
          blockedIds,
          extensoesPermitidas: EXTENSOES_TIPOS_DTS,
        }),
      );
    } catch (error) {
      if (error?.blocked) recusado = true;
    }
    if (lidoPkgJson) {
      if (bytesUsados + lidoPkgJson.bytes <= orcamentoRestanteBytes) {
        bytesUsados += lidoPkgJson.bytes;
        resultados.push({
          ...lidoPkgJson,
          ehDts: false,
          ehPkgJson: true,
          pacote: pkgName,
        });
      }
    }

    const fila = [pkgDirReal];
    const visitados = new Set();
    let truncado = false;

    while (fila.length > 0) {
      const dir = fila.shift();
      const dirId = await idOfPath(dir, { seguir: false }).catch(() => null);
      if (!dirId || dirId === SEM_IDENTIDADE || blockedIds.has(dirId) || visitados.has(dirId)) {
        continue;
      }
      visitados.add(dirId);

      let handleDir;
      try {
        handleDir = await opendir(dir);
      } catch (error) {
        if (error?.code === "EACCES" || error?.code === "EPERM") recusado = true;
        continue;
      }
      const entradas = [];
      try {
        for await (const e of handleDir) entradas.push(e);
      } catch (error) {
        if (error?.code === "EACCES" || error?.code === "EPERM") recusado = true;
        continue;
      }
      entradas.sort(byName);

      for (const e of entradas) {
        const nomeLower = e.name.toLowerCase();
        if (nomeLower === "node_modules" || nomeLower === ".git") continue;
        const full = join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          fila.push(full);
          continue;
        }
        if (e.isFile() && ehArquivoDeclaracaoTipos(e.name)) {
          let lidoDts = null;
          try {
            lidoDts = carimbarLeitura(
              await lerArquivoCodigoNaRaiz({
                rootReal,
                filePath: full,
                blockedIds,
                extensoesPermitidas: EXTENSOES_TIPOS_DTS,
              }),
            );
          } catch (error) {
            if (error?.blocked) recusado = true;
          }
          if (!lidoDts) continue;
          if (bytesUsados + lidoDts.bytes > orcamentoRestanteBytes) {
            truncado = true;
            return { resultados, bytesUsados, truncado, recusado };
          }
          bytesUsados += lidoDts.bytes;
          resultados.push({
            ...lidoDts,
            ehDts: true,
            ehPkgJson: false,
            pacote: pkgName,
          });
        }
      }
    }

    return { resultados, bytesUsados, truncado, recusado };
  }

  function codificarCursorSemantica({
    ferramenta,
    chaveRaiz,
    hashConsulta,
    geracao,
    offset,
    ToolError: ErroClasse,
  }) {
    const texto = Buffer.from(
      JSON.stringify({
        v: 3,
        f: ferramenta,
        r: chaveRaiz.slice(0, 12),
        q: hashConsulta.slice(0, 12),
        g: geracao,
        o: offset,
      }),
      "utf8",
    ).toString("base64url");
    if (texto.length > CURSOR_MAXIMO) {
      throw new ErroClasse("O cursor da análise semântica excedeu 200 caracteres.");
    }
    return texto;
  }

  function decodificarCursorSemantica(
    cursorTexto,
    { ferramenta, chaveRaiz, hashConsulta, ToolError: ErroClasse },
  ) {
    if (
      typeof cursorTexto !== "string" ||
      cursorTexto.length < 1 ||
      cursorTexto.length > CURSOR_MAXIMO ||
      cursorTexto.includes("\0")
    ) {
      throw new ErroClasse("O cursor informado deve ser uma string opaca válida.");
    }
    let obj;
    try {
      obj = JSON.parse(Buffer.from(cursorTexto, "base64url").toString("utf8"));
    } catch {
      throw new ErroClasse("O cursor informado é inválido.");
    }
    if (
      !obj ||
      obj.v !== 3 ||
      obj.f !== ferramenta ||
      obj.r !== chaveRaiz.slice(0, 12) ||
      obj.q !== hashConsulta.slice(0, 12) ||
      typeof obj.g !== "string" ||
      !/^[0-9a-f]{32}$/.test(obj.g) ||
      !Number.isSafeInteger(obj.o) ||
      obj.o < 1
    ) {
      throw new ErroClasse("O cursor informado não corresponde a esta consulta.");
    }
    return { geracao: obj.g, offset: obj.o };
  }

  async function prepararAmbienteSemantica(
    { raiz, arquivo, linha, coluna, paraReferencias = false },
    { signal, antesDoWorker } = {},
  ) {
    const { rootPath, rootReal, rootId } = await validarRaizParaBusca(raiz);
    const usaHome = /^(?:~|%USERPROFILE%)(?:[\\/]|$)/i.test(arquivo);
    const filePath = camada.expandirTil(arquivo, usaHome ? home : rootPath);
    if (!insideReleased(filePath, rootPath) && !insideReleased(filePath, rootReal)) {
      throw new ToolError(
        "O arquivo está fora da raiz do projeto (" + rootReal + "): " + arquivo,
        { blocked: true },
      );
    }

    const blockedIds = await ids(protectedPaths);
    if (blockedIds.has(SEM_IDENTIDADE)) {
      throw new ToolError(NO_IDENTITY + rootPath, { blocked: true });
    }

    // 1. Lê o arquivo pedido usando obrigatoriamente lerArquivoCodigoNaRaiz
    const lidoAlvo = carimbarLeitura(
      await lerArquivoCodigoNaRaiz({
        rootReal,
        filePath,
        blockedIds,
      }),
    );

    const chaveRaiz = createHash("sha256")
      .update(rootReal + "\0" + rootId)
      .digest("hex");

    // 2. Descobre o tsconfig.json/jsconfig.json mais próximo dentro da raiz e resolve extends na raiz
    const configInfo = await descobrirTsconfigNaRaiz({
      rootReal,
      fileReal: lidoAlvo.fileReal,
      blockedIds,
    });

    const chaveServico =
      chaveRaiz + "::" + (configInfo.tsconfigRel ?? "__padrao__");
    let estadoSem = estadosSemantica.get(chaveServico);
    if (!estadoSem) {
      estadoSem = {
        chaveServico,
        chaveRaiz,
        rootReal,
        configHash: "",
        geracao: "",
        jaSincronizado: false,
        arquivosNoWorker: new Map(), // arquivoRel -> { tamanho, mtimeNs, versao, hash, bytes, texto, specs, ehDts, ehPkgJson, pacote }
        mapaPacotes: new Map(), // arquivoRel -> nomePacote
        cachePacotesNodeModules: new Map(), // pkgName -> { arquivosRel: string[], truncado: boolean }
      };
      estadosSemantica.set(chaveServico, estadoSem);
    }

    // 3. Enumera os arquivos JS/TS autorizados da raiz (mesma enumeração guardada do lote 2)
    const enumRes = await enumerarArquivosRaiz(
      { rootReal, rootId, cancelarTarefaAtual: false },
      "semantica",
    );
    if (enumRes.abortado) {
      throw new ToolError("A enumeração dos arquivos da raiz foi interrompida.");
    }

    const mapaEnumerados = new Map();
    for (const item of enumRes.arquivos) {
      mapaEnumerados.set(item.arquivoRel, item);
    }
    if (!mapaEnumerados.has(lidoAlvo.arquivoRel)) {
      mapaEnumerados.set(lidoAlvo.arquivoRel, {
        full: lidoAlvo.fileReal,
        fileReal: lidoAlvo.fileReal,
        arquivoRel: lidoAlvo.arquivoRel,
        linguagem: lidoAlvo.linguagem,
      });
    }

    const maxArquivos =
      limit.codigoSemanticaMaxArquivos ?? LIMITS.codigoSemanticaMaxArquivos ?? 3_000;
    const maxBytes =
      limit.codigoSemanticaMaxBytes ??
      LIMITS.codigoSemanticaMaxBytes ??
      48 * 1024 * 1024;
    const maxNiveisImports =
      limit.codigoImportsNiveis ?? LIMITS.codigoImportsNiveis ?? 3;
    const maxTiposBytes =
      limit.codigoSemanticaTiposBytes ??
      LIMITS.codigoSemanticaTiposBytes ??
      16 * 1024 * 1024;

    // Lê um arquivo do projeto reaproveitando o cache por tamanho + mtime_ns quando inalterado,
    // mas toda leitura de conteúdo do disco passa por lerArquivoCodigoNaRaiz.
    // O cache da rodada não fica com os candidatos descartados na triagem: o orçamento de bytes
    // também limita o que permanece na memória do agente.
    const cacheLeituraRodada = new Map([[lidoAlvo.arquivoRel, lidoAlvo]]);
    let picoBytesRetidos = 0;
    // package.json lidos nesta consulta. .d.ts e sobras de arquivosNoWorker ficam de fora.
    let pkgsContadosNaRetencao = [];
    const bytesDeItemRetido = (item) => {
      if (!item) return 0;
      const n = Number(item.bytes);
      if (Number.isFinite(n) && n >= 0) return n;
      return Buffer.byteLength(String(item.texto ?? ""), "utf8");
    };
    const somarRetencaoAgente = () => {
      const vistos = new Set();
      let bytes = 0;
      let arquivos = 0;
      const considerar = (rel, item) => {
        if (!rel || !item || vistos.has(rel) || item.ehDts) return;
        if (String(rel).includes("node_modules")) return;
        vistos.add(rel);
        bytes += bytesDeItemRetido(item);
        arquivos += 1;
      };
      for (const [rel, item] of cacheLeituraRodada) considerar(rel, item);
      for (const item of pkgsContadosNaRetencao) considerar(item.arquivoRel, item);
      return { bytesRetidos: bytes, arquivosRetidos: arquivos };
    };
    const registrarPicoRetencao = () => {
      const agora = somarRetencaoAgente().bytesRetidos;
      if (agora > picoBytesRetidos) picoBytesRetidos = agora;
    };
    registrarPicoRetencao();
    const liberarLeituraSeNaoSelecionada = (arqRel) => {
      if (!arqRel || selecionados.has(arqRel)) return;
      cacheLeituraRodada.delete(arqRel);
    };
    const descartarLeiturasNaoSelecionadas = () => {
      for (const rel of [...cacheLeituraRodada.keys()]) {
        if (!selecionados.has(rel)) cacheLeituraRodada.delete(rel);
      }
      let ret = somarRetencaoAgente();
      if (ret.bytesRetidos <= maxBytes) return ret;
      for (const rel of [...cacheLeituraRodada.keys()]) {
        if (rel === lidoAlvo.arquivoRel) continue;
        const item = selecionados.get(rel);
        cacheLeituraRodada.delete(rel);
        if (item && selecionados.delete(rel)) {
          bytesAcumulados = Math.max(0, bytesAcumulados - bytesDeItemRetido(item));
          truncadoPorBytes = true;
        }
        ret = somarRetencaoAgente();
        if (ret.bytesRetidos <= maxBytes) break;
      }
      return somarRetencaoAgente();
    };
    const obterOuLerArquivoProjeto = async (arqRel) => {
      if (cacheLeituraRodada.has(arqRel)) return cacheLeituraRodada.get(arqRel);
      const itemEnum = mapaEnumerados.get(arqRel);
      if (!itemEnum) return null;

      const emCache = estadoSem.arquivosNoWorker.get(arqRel);
      if (emCache && !emCache.ehDts && !emCache.ehPkgJson) {
        const info = await lstat(itemEnum.fileReal, { bigint: true }).catch(() => null);
        const permitido = await verificarArquivoResultadoAtual(rootReal, arqRel);
        if (
          permitido &&
          info &&
          info.isFile() &&
          !info.isSymbolicLink() &&
          Number(info.size) === emCache.tamanho &&
          String(info.mtimeNs) === emCache.mtimeNs &&
          String(info.ctimeNs) === emCache.ctimeNs
        ) {
          cacheLeituraRodada.set(arqRel, emCache);
          registrarPicoRetencao();
          return emCache;
        }
      }

      const lido = await lerArquivoCodigoNaRaiz({
        rootReal,
        filePath: itemEnum.full,
        blockedIds,
      })
        .then((item) => carimbarLeitura(item))
        .catch(() => null);
      if (lido) {
        lido.specs = extrairSpecifiersDeCodigo(lido.texto);
      }
      cacheLeituraRodada.set(arqRel, lido);
      registrarPicoRetencao();
      return lido;
    };
    lidoAlvo.specs = extrairSpecifiersDeCodigo(lidoAlvo.texto);

    const selecionados = new Map();
    let bytesAcumulados = 0;
    let truncadoPorArquivos = false;
    let truncadoPorBytes = false;
    let pkgsProjeto = [];
    const pacotesExternos = new Set();

    const tentarIncluirProjeto = (lido) => {
      if (!lido || selecionados.has(lido.arquivoRel)) return true;
      if (selecionados.size >= maxArquivos) {
        truncadoPorArquivos = true;
        return false;
      }
      if (bytesAcumulados + lido.bytes > maxBytes && selecionados.size > 0) {
        truncadoPorBytes = true;
        return false;
      }
      selecionados.set(lido.arquivoRel, lido);
      bytesAcumulados += lido.bytes;
      return true;
    };

    tentarIncluirProjeto(lidoAlvo);

    // 4. Prioridade 1: arquivo pedido + o que ele importa (relativo e paths do tsconfig) até 3 níveis
    let fronteira = [lidoAlvo];
    for (let nivel = 0; nivel < maxNiveisImports && fronteira.length > 0; nivel++) {
      const proximaFronteira = [];
      for (const arqAtual of fronteira) {
        const specs = arqAtual.specs ?? extrairSpecifiersDeCodigo(arqAtual.texto);
        for (const spec of specs) {
          const localRel = resolverSpecifierParaArquivoLocal(
            spec,
            arqAtual.arquivoRel,
            configInfo,
            mapaEnumerados,
          );
          if (localRel) {
            if (!selecionados.has(localRel)) {
              const lidoImp = await obterOuLerArquivoProjeto(localRel);
              if (lidoImp && tentarIncluirProjeto(lidoImp)) {
                proximaFronteira.push(lidoImp);
              } else {
                liberarLeituraSeNaoSelecionada(localRel);
              }
            }
          } else {
            const pkg = nomePacoteDeSpecifier(spec);
            if (pkg) pacotesExternos.add(pkg);
          }
        }
      }
      fronteira = proximaFronteira;
    }

    // 5. Se for consulta de referências/implementações e precisarmos priorizar candidatos com o nome do símbolo
    const nomeSimboloAlvo =
      paraReferencias && linha !== undefined && coluna !== undefined
        ? extrairIdentificadorNaPosicao(lidoAlvo.texto, linha, coluna)
        : null;

    const arquivosDoIndiceComSimbolo = new Set();
    if (nomeSimboloAlvo) {
      const estadoIndice = estadosPorRaiz.get(chaveRaiz);
      if (estadoIndice?.dbPath && estadoIndice.indexados > 0) {
        if (antesDoWorker) await antesDoWorker();
        const resIdx = await chamarWorker(
          {
            acao: "indice_buscar",
            dbPath: estadoIndice.dbPath,
            nomeMinusculo: nomeSimboloAlvo.toLowerCase(),
            tipo: null,
            aposChave: null,
            aposId: null,
            geracaoEsperada: null,
            limite: 200,
          },
          { signal, rotulo: rootReal },
        ).catch(() => null);
        for (const row of resIdx?.linhas ?? []) {
          if (row?.arquivo) arquivosDoIndiceComSimbolo.add(String(row.arquivo));
        }
      }
    }

    // 6. Ordena os demais arquivos da raiz por prioridade:
    // (a) indicados pelo índice com o nome do símbolo;
    // (b) dentro do subdiretório do tsconfig mais próximo;
    // (c) demais arquivos da raiz.
    const prefixoTsconfig = configInfo.tsconfigDirRel
      ? configInfo.tsconfigDirRel + "/"
      : "";
    const restantes = [];
    for (const arqRel of mapaEnumerados.keys()) {
      if (selecionados.has(arqRel)) continue;
      const prioIndice = arquivosDoIndiceComSimbolo.has(arqRel) ? 0 : 1;
      const prioEscopo =
        !prefixoTsconfig || arqRel.startsWith(prefixoTsconfig) ? 0 : 1;
      restantes.push({ arqRel, prioIndice, prioEscopo });
    }
    restantes.sort((a, b) => {
      if (a.prioIndice !== b.prioIndice) return a.prioIndice - b.prioIndice;
      if (a.prioEscopo !== b.prioEscopo) return a.prioEscopo - b.prioEscopo;
      return a.arqRel < b.arqRel ? -1 : a.arqRel > b.arqRel ? 1 : 0;
    });

    // Se o projeto inteiro tem mais arquivos que maxArquivos e temos nomeSimboloAlvo,
    // fazemos uma triagem rápida nos candidatos antes de encher as vagas finais.
    const vaiEstourarArquivos =
      selecionados.size + restantes.length > maxArquivos;
    if (vaiEstourarArquivos && nomeSimboloAlvo && nomeSimboloAlvo.length >= 2) {
      const comSimboloNoTexto = [];
      const semSimboloNoTexto = [];
      for (const item of restantes) {
        if (item.prioIndice === 0) {
          comSimboloNoTexto.push(item);
          continue;
        }
        const lido = await obterOuLerArquivoProjeto(item.arqRel);
        const temSimbolo = Boolean(lido && String(lido.texto ?? "").includes(nomeSimboloAlvo));
        liberarLeituraSeNaoSelecionada(item.arqRel);
        if (temSimbolo) comSimboloNoTexto.push(item);
        else semSimboloNoTexto.push(item);
      }
      restantes.length = 0;
      restantes.push(...comSimboloNoTexto, ...semSimboloNoTexto);
    }

    const pkgsColetados = await coletarPackageJsonDoProjeto({
      rootReal,
      arquivoRel: lidoAlvo.arquivoRel,
      orcamentoBytes: Math.max(0, maxBytes - bytesAcumulados),
    });
    if (pkgsColetados.truncado) truncadoPorBytes = true;
    bytesAcumulados += pkgsColetados.bytes;
    pkgsProjeto = pkgsColetados.itens;
    pkgsContadosNaRetencao = pkgsProjeto;
    registrarPicoRetencao();

    for (const { arqRel } of restantes) {
      if (selecionados.size >= maxArquivos) {
        truncadoPorArquivos = true;
        break;
      }
      const lido = await obterOuLerArquivoProjeto(arqRel);
      if (!lido) continue;
      if (!tentarIncluirProjeto(lido)) {
        liberarLeituraSeNaoSelecionada(arqRel);
        break;
      }
      for (const spec of lido.specs ?? extrairSpecifiersDeCodigo(lido.texto)) {
        const pkg = nomePacoteDeSpecifier(spec);
        if (pkg) pacotesExternos.add(pkg);
      }
    }

    if (enumRes.truncadoPorArquivos) {
      truncadoPorArquivos = true;
    }

    descartarLeiturasNaoSelecionadas();

    // 7. node_modules: somente arquivos .d.ts (e package.json para resolução) dos pacotes efetivamente importados
    const arquivosTipos = new Map();
    let bytesTipos = 0;
    let truncadoPorTipos = false;
    const dirsBuscaNodeModules = unique([
      dirname(lidoAlvo.fileReal),
      configInfo.tsconfigDirRel ? join(rootReal, configInfo.tsconfigDirRel) : rootReal,
      rootReal,
    ]);

    for (const extra of configInfo.typesPacotes ?? []) pacotesExternos.add(extra);
    const filaPacotes = [...pacotesExternos];
    const pacotesVisitados = new Set();
    const refsTiposVistas = new Set();
    let recusadoNestaColeta = false;
    const enfileirarRefsDeItens = async (itens, pacoteDono, acumularRel) => {
      const pendentes = [...itens];
      while (pendentes.length > 0) {
        const item = pendentes.shift();
        if (!item?.texto || !item.ehDts) continue;
        if (refsTiposVistas.has(item.arquivoRel)) continue;
        refsTiposVistas.add(item.arquivoRel);
        for (const ref of extrairReferenciasTripleSlash(item.texto)) {
          if (ref.tipo === "types") {
            const extra = nomePacoteDeTypes(ref.spec);
            if (extra && !pacotesVisitados.has(extra)) filaPacotes.push(extra);
            continue;
          }
          if (bytesTipos >= maxTiposBytes) {
            truncadoPorTipos = true;
            continue;
          }
          const dir = dirRelativoDe(item.arquivoRel);
          const norm = normalizarCaminhoRelativo(dir ? dir + "/" + ref.spec : ref.spec);
          if (!norm || arquivosTipos.has(norm) || !ehArquivoDeclaracaoTipos(norm)) continue;
          const full = join(rootReal, ...norm.split("/"));
          let lidoRef = null;
          try {
            lidoRef = carimbarLeitura(
              await lerArquivoCodigoNaRaiz({
                rootReal,
                filePath: full,
                blockedIds,
                extensoesPermitidas: EXTENSOES_TIPOS_DTS,
              }),
            );
          } catch (error) {
            if (error?.blocked) recusadoNestaColeta = true;
          }
          if (!lidoRef) continue;
          if (bytesTipos + lidoRef.bytes > maxTiposBytes) {
            truncadoPorTipos = true;
            continue;
          }
          bytesTipos += lidoRef.bytes;
          const novo = {
            ...lidoRef,
            ehDts: true,
            ehPkgJson: false,
            pacote: pacoteDono ?? null,
          };
          arquivosTipos.set(norm, novo);
          if (novo.pacote) estadoSem.mapaPacotes.set(norm, novo.pacote);
          if (acumularRel && !acumularRel.includes(norm)) acumularRel.push(norm);
          pendentes.push(novo);
        }
      }
    };

    while (filaPacotes.length > 0) {
      const pkgName = filaPacotes.shift();
      if (!pkgName || pacotesVisitados.has(pkgName)) continue;
      pacotesVisitados.add(pkgName);
      recusadoNestaColeta = false;
      if (bytesTipos >= maxTiposBytes) {
        truncadoPorTipos = true;
        break;
      }
      // Se o pacote já foi carregado anteriormente, confere por tamanho/mtime se os .d.ts continuam iguais
      const cachePkg = estadoSem.cachePacotesNodeModules.get(pkgName);
      if (cachePkg) {
        let valido = true;
        const itensCache = [];
        let bytesCache = 0;
        for (const arqRel of cachePkg.arquivosRel) {
          const ant = estadoSem.arquivosNoWorker.get(arqRel);
          if (!ant) {
            valido = false;
            break;
          }
          const full = join(rootReal, ...arqRel.split("/"));
          // Metadados iguais não bastam: a permissão vigente pode ter bloqueado o arquivo.
          if (!(await verificarArquivoResultadoAtual(rootReal, arqRel))) {
            valido = false;
            break;
          }
          const info = await lstat(full, { bigint: true }).catch(() => null);
          if (
            !info ||
            !info.isFile() ||
            info.isSymbolicLink() ||
            Number(info.size) !== ant.tamanho ||
            String(info.mtimeNs) !== ant.mtimeNs ||
            String(info.ctimeNs) !== ant.ctimeNs
          ) {
            valido = false;
            break;
          }
          if (bytesTipos + bytesCache + ant.bytes > maxTiposBytes) {
            truncadoPorTipos = true;
            break;
          }
          bytesCache += ant.bytes;
          itensCache.push(ant);
        }
        if (valido) {
          bytesTipos += bytesCache;
          for (const itemTipo of itensCache) {
            arquivosTipos.set(itemTipo.arquivoRel, itemTipo);
          }
          if (cachePkg.truncado) truncadoPorTipos = true;
          await enfileirarRefsDeItens(itensCache, pkgName, cachePkg.arquivosRel);
          if (recusadoNestaColeta) estadoSem.cachePacotesNodeModules.delete(pkgName);
          continue;
        }
      }

      const candidatosDirs = [];
      for (const d of dirsBuscaNodeModules) {
        let cur = d;
        while (insideReleased(cur, rootReal)) {
          candidatosDirs.push(join(cur, "node_modules", ...pkgName.split("/")));
          const typesName = pkgName.startsWith("@")
            ? pkgName.slice(1).replace("/", "__")
            : pkgName;
          candidatosDirs.push(join(cur, "node_modules", "@types", typesName));
          if (camada.mesmoCaminho(cur, rootReal)) break;
          const pai = dirname(cur);
          if (camada.mesmoCaminho(pai, cur)) break;
          cur = pai;
        }
      }
      const arquivosRelDoPkg = [];
      let pkgTruncado = false;
      recusadoNestaColeta = false;
      for (const candPkgDir of unique(candidatosDirs)) {
        const { resultados, bytesUsados, truncado, recusado } =
          await coletarTiposDePacoteNodeModules({
            rootReal,
            pkgDir: candPkgDir,
            pkgName,
            blockedIds,
            orcamentoRestanteBytes: maxTiposBytes - bytesTipos,
          });
        if (recusado) recusadoNestaColeta = true;
        bytesTipos += bytesUsados;
        for (const itemTipo of resultados) {
          if (!arquivosTipos.has(itemTipo.arquivoRel)) {
            arquivosTipos.set(itemTipo.arquivoRel, itemTipo);
            estadoSem.mapaPacotes.set(itemTipo.arquivoRel, pkgName);
            arquivosRelDoPkg.push(itemTipo.arquivoRel);
          }
        }
        if (truncado) {
          truncadoPorTipos = true;
          pkgTruncado = true;
          break;
        }
      }
      await enfileirarRefsDeItens(
        arquivosRelDoPkg.map((rel) => arquivosTipos.get(rel)).filter(Boolean),
        pkgName,
        arquivosRelDoPkg,
      );
      if (recusadoNestaColeta || arquivosRelDoPkg.length === 0 || pkgTruncado) {
        estadoSem.cachePacotesNodeModules.delete(pkgName);
      } else {
        estadoSem.cachePacotesNodeModules.set(pkgName, {
          arquivosRel: arquivosRelDoPkg,
          truncado: false,
        });
      }
    }

    // 8. Calcula diff incremental (atualizados e removidos) contra o estado do Worker
    const todosDesejados = new Map();
    const arquivosAtivos = [];
    for (const [arqRel, item] of selecionados.entries()) {
      todosDesejados.set(arqRel, { ...item, ehDts: false, ehPkgJson: false, pacote: null });
      arquivosAtivos.push(arqRel);
    }
    for (const [arqRel, itemTipo] of arquivosTipos.entries()) {
      todosDesejados.set(arqRel, itemTipo);
      if (itemTipo.ehDts) {
        arquivosAtivos.push(arqRel);
      }
    }
    for (const itemPkg of pkgsProjeto) {
      if (!todosDesejados.has(itemPkg.arquivoRel)) {
        todosDesejados.set(itemPkg.arquivoRel, itemPkg);
      }
    }

    const atualizados = [];
    const removidos = [];
    const registrosPendentes = [];

    for (const arqAntigo of estadoSem.arquivosNoWorker.keys()) {
      if (!todosDesejados.has(arqAntigo)) {
        removidos.push(arqAntigo);
      }
    }

    for (const [arqRel, item] of todosDesejados.entries()) {
      const anterior = estadoSem.arquivosNoWorker.get(arqRel);
      if (
        !anterior ||
        anterior.tamanho !== item.tamanho ||
        anterior.mtimeNs !== item.mtimeNs ||
        anterior.ctimeNs !== item.ctimeNs ||
        anterior.hash !== item.hash
      ) {
        const registro = {
          arquivoRel: arqRel,
          tamanho: item.tamanho,
          mtimeNs: item.mtimeNs,
          ctimeNs: item.ctimeNs,
          hash: item.hash,
          bytes: item.bytes,
          texto: item.texto,
          specs: item.specs ?? null,
          versao: item.versao,
          ehDts: Boolean(item.ehDts),
          ehPkgJson: Boolean(item.ehPkgJson),
          pacote: item.pacote ?? null,
        };
        registrosPendentes.push(registro);
        atualizados.push({
          arquivo: arqRel,
          texto: item.texto,
          versao: item.versao,
        });
      }
    }

    const configMudou = estadoSem.configHash !== configInfo.configHash;
    const conteudoMudou = atualizados.length > 0 || removidos.length > 0 || configMudou;
    const geracaoConsulta = impressaoConteudoSincronizado(
      todosDesejados.values(),
      configInfo.configHash,
    );
    const pendente = {
      removidos,
      registros: registrosPendentes,
      configHash: configInfo.configHash,
      conteudoMudou,
      versaoTeto: contadorLeitura,
    };

    const avisos = [];
    if (truncadoPorArquivos) {
      avisos.push(
        "O projeto excedeu o limite de " +
          maxArquivos +
          " arquivos para análise semântica; foram priorizados o arquivo pedido, seus imports até " +
          maxNiveisImports +
          " níveis e os candidatos do símbolo.",
      );
    }
    if (truncadoPorBytes) {
      avisos.push(
        "O projeto excedeu o orçamento de bytes para análise semântica; foram priorizados o arquivo pedido e seus imports diretos.",
      );
    }
    if (truncadoPorTipos) {
      avisos.push(
        "Os arquivos .d.ts de node_modules excederam o orçamento de tipos; parte das declarações externas foi omitida.",
      );
    }
    if (configInfo.extendsForaDaRaiz) {
      avisos.push(
        "O tsconfig referencia um arquivo em extends fora da raiz do projeto, que foi ignorado por segurança.",
      );
    }

    const coberturaEscopo =
      truncadoPorArquivos ||
      truncadoPorBytes ||
      truncadoPorTipos ||
      configInfo.extendsForaDaRaiz
        ? "parcial"
        : "completa_no_escopo";

    const retencao = somarRetencaoAgente();
    if (typeof limit.codigoInspecionarRetencao === "function") {
      limit.codigoInspecionarRetencao({
        bytesRetidos: retencao.bytesRetidos,
        arquivosRetidos: retencao.arquivosRetidos,
        picoBytes: picoBytesRetidos,
      });
    }

    return {
      rootReal,
      chaveRaiz,
      chaveServico,
      estadoSem,
      lidoAlvo,
      configInfo,
      atualizados,
      removidos,
      arquivosAtivos,
      coberturaEscopo,
      avisos,
      pendente,
      geracaoConsulta,
    };
  }

  async function coletarPackageJsonDoProjeto({ rootReal, arquivoRel, orcamentoBytes }) {
    const dirs = [];
    let dir = dirRelativoDe(arquivoRel);
    while (true) {
      dirs.push(dir);
      if (!dir) break;
      const idx = dir.lastIndexOf("/");
      dir = idx === -1 ? "" : dir.slice(0, idx);
    }
    const itens = [];
    let bytes = 0;
    let truncado = false;
    const teto = Number.isFinite(Number(orcamentoBytes)) ? Math.max(0, Number(orcamentoBytes)) : 0;
    for (const candidato of dirs) {
      const rel = candidato ? candidato + "/package.json" : "package.json";
      // Guarda antes de lstat: caminho bloqueado não existe para esta consulta.
      if (!(await verificarArquivoResultadoAtual(rootReal, rel))) continue;
      const full = join(rootReal, ...rel.split("/"));
      const info = await lstat(full, { bigint: true }).catch(() => null);
      if (!info || !info.isFile() || info.isSymbolicLink()) continue;
      const tamanho = Number(info.size);
      if (!Number.isFinite(tamanho) || bytes + tamanho > teto) {
        truncado = true;
        break;
      }
      let lido = null;
      try {
        lido = carimbarLeitura(
          await lerArquivoCodigoNaRaiz({
            rootReal,
            filePath: full,
            extensoesPermitidas: EXTENSOES_CONFIG_JSON,
          }),
        );
      } catch (error) {
        if (error?.blocked) continue;
        continue;
      }
      if (!lido) continue;
      if (bytes + lido.bytes > teto) {
        truncado = true;
        break;
      }
      bytes += lido.bytes;
      itens.push({
        ...lido,
        ehDts: false,
        ehPkgJson: true,
        pacote: null,
        specs: null,
      });
    }
    return { itens, truncado, bytes };
  }

  function confirmarSincronizacaoSemantica(estado, pendente, geracaoConsulta) {
    if (!estado || !pendente || estadosSemantica.get(estado.chaveServico) !== estado) return;
    for (const registro of pendente.registros ?? []) {
      const atual = estado.arquivosNoWorker.get(registro.arquivoRel);
      const nova = Number(registro.versao);
      const antiga = atual ? Number(atual.versao) : NaN;
      if (atual && Number.isFinite(antiga) && Number.isFinite(nova) && nova < antiga) continue;
      estado.arquivosNoWorker.set(registro.arquivoRel, registro);
    }
    const versaoTeto = Number(pendente.versaoTeto) || 0;
    for (const arqRem of pendente.removidos ?? []) {
      const atual = estado.arquivosNoWorker.get(arqRem);
      if (atual && Number(atual.versao) > versaoTeto) continue;
      estado.arquivosNoWorker.delete(arqRem);
      estado.mapaPacotes.delete(arqRem);
    }
    estado.configHash = pendente.configHash;
    estado.geracao = geracaoConsulta;
    estado.jaSincronizado = true;
  }

  async function codigo_referencias(
    { raiz, arquivo, linha, coluna, modo, incluir_declaracao = true, cursor },
    { signal, restanteMs } = {},
  ) {
    if (!Number.isSafeInteger(linha) || linha < 1) {
      throw new ToolError("O parâmetro linha deve ser um inteiro maior ou igual a 1.");
    }
    if (!Number.isSafeInteger(coluna) || coluna < 1) {
      throw new ToolError("O parâmetro coluna deve ser um inteiro maior ou igual a 1.");
    }
    if (!CODIGO_MODOS_REFERENCIAS.includes(modo)) {
      throw new ToolError(
        "Modo inválido para codigo_referencias: use definicao, referencias ou implementacoes.",
      );
    }
    if (typeof incluir_declaracao !== "boolean") {
      throw new ToolError("O parâmetro incluir_declaracao deve ser booleano.");
    }
    if (restanteMs == null) {
      return comFilaSemantica(signal, (restante) =>
        codigo_referencias(
          { raiz, arquivo, linha, coluna, modo, incluir_declaracao, cursor },
          { signal, restanteMs: restante },
        ),
      );
    }
    consultasSemanticasEmCurso++;
    try {
    const { maxRssMiB, rootReal: raizInicial, chaveRss, rssDecisao } = await abrirConsultaRss(raiz);
    if (rssDecisao.estourado) {
      descartarServicosPorRssJaEstourado();
      return respostaParcialPorRss({
        ferramenta: "ref",
        raiz: raizInicial,
        rssMiB: rssDecisao.rss,
        maxRssMiB,
      });
    }
    const monitor = monitorDaConsulta(rssDecisao, maxRssMiB, chaveRss);
    const maxRssEnviado = maxRssMiB;
    observarSemantica({
      tipo: "consulta",
      recuperacao: rssDecisao.recuperacao,
      monitorAtivo: rssDecisao.monitorar === true,
      maxRssEnviado,
    });
    const maxTrecho = limit.codigoTrechoChars ?? LIMITS.codigoTrechoChars ?? 200;

    let rootReal;
    let chaveRaiz;
    let chaveServico;
    let estadoSem;
    let arquivosAtivos;
    let avisos;
    let hashConsulta;
    let cursorInfo = null;
    let geracaoConsulta = 1;
    let pendente = null;
    let cobertura = "completa_no_escopo";
    let resWorker;
    let chamouWorker = false;
    let erroRss = null;
    const lancarRss = (erro) => {
      erroRss = erro;
      throw erro;
    };
    const antesDoWorker = () => {
      const erro = monitor.consumir();
      if (erro) lancarRss(erro);
    };
    const regRss = { chave: chaveRss, recuperacao: rssDecisao.recuperacao };
    consultasRssAtivas.add(regRss);
    try {
      const prep = await prepararAmbienteSemantica(
        { raiz, arquivo, linha, coluna, paraReferencias: true },
        { signal, antesDoWorker },
      );
      await antesDoWorker();
      rootReal = prep.rootReal;
      chaveRaiz = prep.chaveRaiz;
      chaveServico = prep.chaveServico;
      estadoSem = prep.estadoSem;
      arquivosAtivos = prep.arquivosAtivos;
      avisos = prep.avisos;
      cobertura = prep.coberturaEscopo;
      geracaoConsulta = prep.geracaoConsulta;
      pendente = prep.pendente;
      const lidoAlvo = prep.lidoAlvo;

      hashConsulta = hashTexto(
        JSON.stringify([
          lidoAlvo.arquivoRel,
          linha,
          coluna,
          modo,
          incluir_declaracao,
        ]),
        16,
      );
      cursorInfo =
        cursor !== undefined
          ? decodificarCursorSemantica(cursor, {
              ferramenta: "ref",
              chaveRaiz,
              hashConsulta,
              ToolError,
            })
          : null;
      if (cursorInfo && cursorInfo.geracao !== geracaoConsulta) {
        throw new ToolError(
          "Os arquivos do projeto mudaram desde a página anterior; refaça a consulta de referências.",
        );
      }

      const simulateHang =
        typeof limit.codigoSimularTravamento === "function"
          ? Boolean(
              limit.codigoSimularTravamento({
                raiz: rootReal,
                arquivo: lidoAlvo.arquivoRel,
                texto: lidoAlvo.texto,
                ferramenta: "codigo_referencias",
                modo,
              }),
            )
          : limit.codigoSimularTravamento === true;

      if (typeof limit.codigoAguardarAntesDoEnvio === "function") {
        await limit.codigoAguardarAntesDoEnvio({
          ferramenta: "codigo_referencias",
          arquivo: lidoAlvo.arquivoRel,
          texto: lidoAlvo.texto,
        });
      }
      await antesDoWorker();
      chamouWorker = true;
      consultasInterativasAtivas++;
      resWorker = await chamarWorker(
        {
          acao: "semantica_referencias",
          chaveServico,
          caseSensitive: camada.nome !== "windows",
          configHash: prep.configInfo.configHash,
          tsconfigRel: prep.configInfo.tsconfigRel,
          tsconfigCadeia: prep.configInfo.cadeia,
          atualizados: prep.atualizados,
          removidos: prep.removidos,
          arquivosAtivos,
          arquivo: lidoAlvo.arquivoRel,
          linha,
          coluna,
          modo,
          incluir_declaracao,
          maxTrecho,
          maxRssMiB: maxRssEnviado,
          ...(limit.codigoIgnorarChecagemRssInterna === true ? { ignorarChecagemRss: true } : {}),
          ...(simulateHang ? { simulateHang: true } : {}),
        },
        {
          signal,
          rotulo: lidoAlvo.arquivoRel,
          timeoutMs: Math.min(prazoDaConsultaSemantica(simulateHang), restanteMs),
        },
      );
      await antesDoWorker();
      if (resWorker.descartadoPorRss) {
        marcarOuLimparRss(chaveRss, rssDecisao.recuperacao);
        lancarRss(
          new ToolError(mensagemTetoRss(resWorker.rssMiB ?? rssMiBAtual(), maxRssMiB)),
        );
      }
    } catch (erro) {
      if (!erroRss && ehErroDeRss(erro)) erroRss = erro;
      throw erro;
    } finally {
      const erroTardio = monitor.consumir();
      if (erroTardio && !erroRss) erroRss = erroTardio;
      consultasRssAtivas.delete(regRss);
      monitor.parar();
      if (chamouWorker) {
        consultasInterativasAtivas = Math.max(0, consultasInterativasAtivas - 1);
      }
      if (erroRss) await encerrarWorker();
    }
    if (erroRss) throw erroRss;
    confirmarSincronizacaoSemantica(estadoSem, pendente, geracaoConsulta);
    if (rssDecisao.recuperacao) {
      cobertura = "parcial";
      avisos.push(
        "Na consulta anterior o uso de memória RSS ultrapassou o limite e o serviço semântico foi encerrado; a cobertura desta consulta é parcial.",
      );
    }

    // Cada item devolvido passa de novo pelas regras atuais do dono antes de sair.
    const cachePermissao = new Map();
    const arquivoPermitido = (arqRel) => {
      let prom = cachePermissao.get(arqRel);
      if (!prom) {
        prom = verificarArquivoResultadoAtual(rootReal, arqRel);
        cachePermissao.set(arqRel, prom);
      }
      return prom;
    };

    const itensFiltrados = [];
    for (const br of resWorker.itens ?? []) {
      const orig = br.origem;
      let arquivoSaida = null;

      if (orig?.tipo === "lib") {
        arquivoSaida = "externo:typescript";
      } else if (orig?.tipo === "raiz" && typeof orig.arquivoRel === "string") {
        if (!(await arquivoPermitido(orig.arquivoRel))) continue;
        const pkg =
          estadoSem.mapaPacotes.get(orig.arquivoRel) ??
          extrairNomePacoteDeCaminhoNodeModules(orig.arquivoRel);
        if (pkg) {
          arquivoSaida = "externo:" + pkg;
        } else {
          arquivoSaida = orig.arquivoRel;
        }
      } else {
        continue;
      }

      itensFiltrados.push({
        arquivo: arquivoSaida,
        inicio: br.inicio,
        fim: br.fim,
        papel: br.papel,
        trecho: br.trecho,
      });
    }

    const maxPagina =
      limit.codigoSemanticaPagina ?? LIMITS.codigoSemanticaPagina ?? 200;
    const offsetInicial = cursorInfo ? cursorInfo.offset : 0;
    const inicioSlice = Math.min(offsetInicial, itensFiltrados.length);
    const candidatosPagina = itensFiltrados.slice(
      inicioSlice,
      inicioSlice + maxPagina,
    );
    const avisoFinal = avisos.length > 0 ? avisos.join(" ") : undefined;

    const corpo = fit(
      (count) => {
        const entregues = candidatosPagina.slice(0, count);
        const proximoOffset = inicioSlice + entregues.length;
        const haMais = proximoOffset < itensFiltrados.length;
        const proximoCursor =
          haMais && entregues.length > 0
            ? codificarCursorSemantica({
                ferramenta: "ref",
                chaveRaiz,
                hashConsulta,
                geracao: geracaoConsulta,
                offset: proximoOffset,
                ToolError,
              })
            : undefined;
        return {
          raiz: rootReal,
          motor: resWorker.motor ?? "typescript",
          versao_motor: resWorker.versao_motor ?? "6.0.3",
          cobertura,
          arquivos_carregados:
            resWorker.arquivos_carregados ?? arquivosAtivos.length,
          itens: entregues,
          ...(proximoCursor ? { proximo_cursor: proximoCursor } : {}),
          ...(avisoFinal ? { aviso: avisoFinal } : {}),
        };
      },
      candidatosPagina.length,
      candidatosPagina.length > 0 ? 1 : 0,
    );
    if (rssDecisao.recuperacao) limparPendenteRecuperacao(chaveRss);
    return corpo;
    } finally {
      consultasSemanticasEmCurso = Math.max(0, consultasSemanticasEmCurso - 1);
      armarIdleTimer();
    }
  }

  async function codigo_diagnosticos(
    { raiz, arquivo, nivel = "tipos", cursor },
    { signal, restanteMs } = {},
  ) {
    if (!CODIGO_NIVEIS_DIAGNOSTICOS.includes(nivel)) {
      throw new ToolError(
        "Nível inválido para codigo_diagnosticos: use sintaxe ou tipos.",
      );
    }
    if (restanteMs == null) {
      return comFilaSemantica(signal, (restante) =>
        codigo_diagnosticos({ raiz, arquivo, nivel, cursor }, { signal, restanteMs: restante }),
      );
    }
    consultasSemanticasEmCurso++;
    try {
    const { maxRssMiB, rootReal: raizInicial, chaveRss, rssDecisao } = await abrirConsultaRss(raiz);
    if (rssDecisao.estourado) {
      descartarServicosPorRssJaEstourado();
      return respostaParcialPorRss({
        ferramenta: "diag",
        raiz: raizInicial,
        arquivo,
        rssMiB: rssDecisao.rss,
        maxRssMiB,
      });
    }
    const monitor = monitorDaConsulta(rssDecisao, maxRssMiB, chaveRss);
    const maxRssEnviado = maxRssMiB;
    observarSemantica({
      tipo: "consulta",
      recuperacao: rssDecisao.recuperacao,
      monitorAtivo: rssDecisao.monitorar === true,
      maxRssEnviado,
    });
    const maxMensagem =
      limit.codigoDiagnosticoMensagemChars ??
      LIMITS.codigoDiagnosticoMensagemChars ??
      500;

    let rootReal;
    let chaveRaiz;
    let chaveServico;
    let estadoSem;
    let lidoAlvo;
    let configInfo;
    let arquivosAtivos;
    let avisos;
    let hashConsulta;
    let cursorInfo = null;
    let geracaoConsulta = 1;
    let pendente = null;
    let cobertura = "completa_no_escopo";
    let resWorker;
    let chamouWorker = false;
    let erroRss = null;
    const lancarRss = (erro) => {
      erroRss = erro;
      throw erro;
    };
    const antesDoWorker = () => {
      const erro = monitor.consumir();
      if (erro) lancarRss(erro);
    };
    const regRss = { chave: chaveRss, recuperacao: rssDecisao.recuperacao };
    consultasRssAtivas.add(regRss);
    try {
      const prep = await prepararAmbienteSemantica(
        { raiz, arquivo, paraReferencias: false },
        { signal, antesDoWorker },
      );
      await antesDoWorker();
      rootReal = prep.rootReal;
      chaveRaiz = prep.chaveRaiz;
      chaveServico = prep.chaveServico;
      estadoSem = prep.estadoSem;
      lidoAlvo = prep.lidoAlvo;
      configInfo = prep.configInfo;
      arquivosAtivos = prep.arquivosAtivos;
      avisos = prep.avisos;
      cobertura = prep.coberturaEscopo;
      geracaoConsulta = prep.geracaoConsulta;
      pendente = prep.pendente;

      hashConsulta = hashTexto(JSON.stringify([lidoAlvo.arquivoRel, nivel]), 16);
      cursorInfo =
        cursor !== undefined
          ? decodificarCursorSemantica(cursor, {
              ferramenta: "diag",
              chaveRaiz,
              hashConsulta,
              ToolError,
            })
          : null;
      if (cursorInfo && cursorInfo.geracao !== geracaoConsulta) {
        throw new ToolError(
          "Os arquivos do projeto mudaram desde a página anterior; refaça a consulta de diagnósticos.",
        );
      }

      const simulateHang =
        typeof limit.codigoSimularTravamento === "function"
          ? Boolean(
              limit.codigoSimularTravamento({
                raiz: rootReal,
                arquivo: lidoAlvo.arquivoRel,
                texto: lidoAlvo.texto,
                ferramenta: "codigo_diagnosticos",
                nivel,
              }),
            )
          : limit.codigoSimularTravamento === true;

      if (typeof limit.codigoAguardarAntesDoEnvio === "function") {
        await limit.codigoAguardarAntesDoEnvio({
          ferramenta: "codigo_diagnosticos",
          arquivo: lidoAlvo.arquivoRel,
          texto: lidoAlvo.texto,
        });
      }
      await antesDoWorker();
      chamouWorker = true;
      consultasInterativasAtivas++;
      resWorker = await chamarWorker(
        {
          acao: "semantica_diagnosticos",
          chaveServico,
          caseSensitive: camada.nome !== "windows",
          configHash: configInfo.configHash,
          tsconfigRel: configInfo.tsconfigRel,
          tsconfigCadeia: configInfo.cadeia,
          atualizados: prep.atualizados,
          removidos: prep.removidos,
          arquivosAtivos,
          arquivo: lidoAlvo.arquivoRel,
          nivel,
          maxMensagem,
          maxRssMiB: maxRssEnviado,
          ...(limit.codigoIgnorarChecagemRssInterna === true ? { ignorarChecagemRss: true } : {}),
          ...(simulateHang ? { simulateHang: true } : {}),
        },
        {
          signal,
          rotulo: lidoAlvo.arquivoRel,
          timeoutMs: Math.min(prazoDaConsultaSemantica(simulateHang), restanteMs),
        },
      );
      await antesDoWorker();
      if (resWorker.descartadoPorRss) {
        marcarOuLimparRss(chaveRss, rssDecisao.recuperacao);
        lancarRss(
          new ToolError(mensagemTetoRss(resWorker.rssMiB ?? rssMiBAtual(), maxRssMiB)),
        );
      }
    } catch (erro) {
      if (!erroRss && ehErroDeRss(erro)) erroRss = erro;
      throw erro;
    } finally {
      const erroTardio = monitor.consumir();
      if (erroTardio && !erroRss) erroRss = erroTardio;
      consultasRssAtivas.delete(regRss);
      monitor.parar();
      if (chamouWorker) {
        consultasInterativasAtivas = Math.max(0, consultasInterativasAtivas - 1);
      }
      if (erroRss) await encerrarWorker();
    }
    if (erroRss) throw erroRss;
    confirmarSincronizacaoSemantica(estadoSem, pendente, geracaoConsulta);
    if (rssDecisao.recuperacao) {
      cobertura = "parcial";
      avisos.push(
        "Na consulta anterior o uso de memória RSS ultrapassou o limite e o serviço semântico foi encerrado; a cobertura desta consulta é parcial.",
      );
    }

    // Revalida que o arquivo diagnosticado continua permitido pelas regras atuais do dono
    if (!(await verificarArquivoResultadoAtual(rootReal, lidoAlvo.arquivoRel))) {
      throw new ToolError(
        "O arquivo deixou de estar permitido pelas regras atuais deste computador: " +
          lidoAlvo.arquivoRel,
        { blocked: true },
      );
    }

    const opcoesRelevantes = {
      ...(resWorker.opcoes_relevantes ?? {}),
    };
    if (resWorker.apenasSintaxePorJs) {
      opcoesRelevantes.apenas_sintaxe = true;
      avisos.push(
        "Arquivo JavaScript sem checkJs habilitado: só há verificação de sintaxe.",
      );
    }

    const listaDiagnosticos = resWorker.diagnosticos ?? [];
    const maxPagina =
      limit.codigoSemanticaPagina ?? LIMITS.codigoSemanticaPagina ?? 200;
    const offsetInicial = cursorInfo ? cursorInfo.offset : 0;
    const inicioSlice = Math.min(offsetInicial, listaDiagnosticos.length);
    const candidatosPagina = listaDiagnosticos.slice(
      inicioSlice,
      inicioSlice + maxPagina,
    );
    const avisoFinal = avisos.length > 0 ? avisos.join(" ") : undefined;

    const montarDiagnostico = (opcoes) =>
      fit(
        (count) => {
          const entregues = candidatosPagina.slice(0, count);
          const proximoOffset = inicioSlice + entregues.length;
          const haMais = proximoOffset < listaDiagnosticos.length;
          const proximoCursor =
            haMais && entregues.length > 0
              ? codificarCursorSemantica({
                  ferramenta: "diag",
                  chaveRaiz,
                  hashConsulta,
                  geracao: geracaoConsulta,
                  offset: proximoOffset,
                  ToolError,
                })
              : undefined;
          return {
            raiz: rootReal,
            arquivo: lidoAlvo.arquivoRel,
            motor: resWorker.motor ?? "typescript",
            versao_motor: resWorker.versao_motor ?? "6.0.3",
            cobertura,
            configuracao: {
              tsconfig: configInfo.tsconfigRel,
              opcoes_relevantes: opcoes,
            },
            diagnosticos: entregues,
            ...(proximoCursor ? { proximo_cursor: proximoCursor } : {}),
            ...(avisoFinal ? { aviso: avisoFinal } : {}),
          };
        },
        candidatosPagina.length,
        candidatosPagina.length > 0 ? 1 : 0,
      );
    const corpo = encolherOpcoesAteCaber(opcoesRelevantes, montarDiagnostico);
    if (rssDecisao.recuperacao) limparPendenteRecuperacao(chaveRss);
    return corpo;
    } finally {
      consultasSemanticasEmCurso = Math.max(0, consultasSemanticasEmCurso - 1);
      armarIdleTimer();
    }
  }

  async function invalidarCodigo() {
    estadosSemantica.clear();
    if (worker) {
      chamarWorker({ acao: "semantica_limpar" }).catch(() => {});
    }
    const tarefas = [];
    for (const estado of estadosPorRaiz.values()) {
      estado.invalidado = true;
      estado.ultimaReconciliacaoMs = 0;
      estado.cancelarTarefaAtual = true;
      if (estado.tarefaAtual) tarefas.push(estado.tarefaAtual);
    }
    if (tarefas.length > 0) {
      await Promise.allSettled(tarefas);
    }
  }

  function closeCodigo() {
    fechado = true;
    recusarEsperaSemantica(erroConsultaEncerrada());
    const tarefas = [];
    for (const estado of estadosPorRaiz.values()) {
      estado.cancelarTarefaAtual = true;
      if (estado.tarefaAtual) tarefas.push(estado.tarefaAtual);
    }
    estadosPorRaiz.clear();
    estadosSemantica.clear();
    const term = encerrarWorker(
      new ToolError("O agente foi encerrado; a análise foi cancelada."),
    );
    return Promise.allSettled([term, ...tarefas]);
  }

  function coletarTarefasFundo() {
    const tarefas = [];
    for (const estado of estadosPorRaiz.values()) {
      estado.cancelarTarefaAtual = true;
      if (estado.tarefaAtual) tarefas.push(estado.tarefaAtual);
    }
    return tarefas;
  }

  async function drenarTrabalhoCodigo() {
    for (let i = 0; i < 8; i++) {
      const pendentes = [...preparacoesAtivas, ...coletarTarefasFundo()];
      if (pendentes.length === 0) return;
      await Promise.allSettled(pendentes);
    }
  }

  async function revogarCodigo() {
    revogado = true;
    fechado = true;
    recusarEsperaSemantica(erroConsultaEncerrada());
    await drenarTrabalhoCodigo();
    estadosPorRaiz.clear();
    estadosSemantica.clear();
    await encerrarWorker(new ToolError("O agente foi encerrado; a análise foi cancelada."));
    if (statePath) {
      await removerSemSeguir(join(statePath, "indices-codigo")).catch(() => {});
    }
  }

  function consultaDocumentacaoEncerrada() {
    if (revogado || fechado) {
      throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    }
  }

  function relNaRaiz(rootReal, abs) {
    if (typeof abs !== "string" || !abs || abs.startsWith("\0")) return null;
    let rel;
    try {
      rel = caminhoRelativoNaRaiz(rootReal, abs, camada);
    } catch {
      return null;
    }
    if (
      typeof rel !== "string" ||
      !rel ||
      rel === "." ||
      rel.startsWith("..") ||
      rel.startsWith("/") ||
      rel.startsWith("\\") ||
      rel.includes("\0") ||
      rel.split("/").includes("..")
    ) {
      return null;
    }
    return rel;
  }

  // Única leitura de conteúdo da ferramenta documentacao. O teste de segurança
  // mostra que, sem esta guarda, symlink para fora da raiz vaza o trecho.
  async function lerArquivoDocumentacao(filePath, rootReal, blockedIds, maxArquivo) {
    return lerArquivoCodigoNaRaiz({
      rootReal,
      filePath,
      blockedIds,
      extensoesPermitidas: EXTENSOES_DOCUMENTACAO,
      maxBytesOverride: maxArquivo,
    });
  }

  function codificarCursorDocumentacao({ chaveRaiz, hashConsulta, geracao, offset, maxCursor }) {
    const texto = Buffer.from(
      JSON.stringify({
        v: 4,
        f: "doc",
        r: chaveRaiz.slice(0, 12),
        q: hashConsulta.slice(0, 16),
        g: geracao,
        o: offset,
      }),
      "utf8",
    ).toString("base64url");
    if (texto.length > maxCursor) {
      throw new ToolError("O cursor da documentação excedeu 200 caracteres.");
    }
    return texto;
  }

  function decodificarCursorDocumentacao(cursorTexto, { chaveRaiz, hashConsulta, geracao, maxCursor }) {
    if (
      typeof cursorTexto !== "string" ||
      cursorTexto.length < 1 ||
      cursorTexto.length > maxCursor ||
      cursorTexto.includes("\0")
    ) {
      throw new ToolError("O cursor informado não corresponde a esta consulta.");
    }
    let obj;
    try {
      obj = JSON.parse(Buffer.from(cursorTexto, "base64url").toString("utf8"));
    } catch {
      throw new ToolError("O cursor informado não corresponde a esta consulta.");
    }
    if (
      !obj ||
      obj.v !== 4 ||
      obj.f !== "doc" ||
      obj.r !== chaveRaiz.slice(0, 12) ||
      obj.q !== hashConsulta.slice(0, 16) ||
      typeof obj.g !== "string" ||
      !/^[0-9a-f]{32}$/.test(obj.g) ||
      !Number.isSafeInteger(obj.o) ||
      obj.o < 1
    ) {
      throw new ToolError("O cursor informado não corresponde a esta consulta.");
    }
    if (obj.g !== geracao) {
      throw new ToolError(
        "Os arquivos do pacote mudaram desde a página anterior; refaça a consulta de documentação.",
      );
    }
    return { offset: obj.o };
  }

  async function documentacao(args, { signal } = {}) {
    if (args?.fonte === "context7") {
      throw new ToolError("fonte externa ainda não disponível");
    }
    consultaDocumentacaoEncerrada();
    if (signal?.aborted) throw new ToolError("O agente foi encerrado; a análise foi cancelada.");

    const { rootPath, rootReal, rootId } = await validarRaizParaBusca(args.raiz);
    consultaDocumentacaoEncerrada();
    const chaveRaiz = createHash("sha256").update(rootReal + "\0" + rootId).digest("hex");

    let dirInicioReal = rootReal;
    let ext = "";
    let consumidorRel = "";
    if (args.arquivo_consumidor !== undefined) {
      const usaHome = /^(?:~|%USERPROFILE%)(?:[\\/]|$)/i.test(args.arquivo_consumidor);
      const filePath = camada.expandirTil(args.arquivo_consumidor, usaHome ? home : rootPath);
      if (!insideReleased(filePath, rootPath) && !insideReleased(filePath, rootReal)) {
        throw new ToolError(
          "O arquivo está fora da raiz do projeto (" + rootReal + "): " + args.arquivo_consumidor,
          { blocked: true },
        );
      }
      await guardPath(filePath, { read: true });
      const real = await canonical(filePath);
      if (typeof real !== "string" || real.startsWith("\0") || !insideReleased(real, rootReal)) {
        throw new ToolError(
          "O arquivo está fora da raiz do projeto (" + rootReal + "): " + args.arquivo_consumidor,
          { blocked: true },
        );
      }
      const info = await stat(real);
      if (info.isDirectory()) {
        dirInicioReal = real;
        ext = "";
      } else {
        dirInicioReal = dirname(real);
        ext = extname(real).toLowerCase();
      }
      consumidorRel = relNaRaiz(rootReal, real) ?? "";
    }

    const maxArquivos = limit.documentacaoMaxArquivos ?? LIMITS.documentacaoMaxArquivos ?? 400;
    const maxBytes = limit.documentacaoMaxBytes ?? LIMITS.documentacaoMaxBytes ?? 8 * 1024 * 1024;
    const maxArquivo = limit.documentacaoArquivoBytes ?? LIMITS.documentacaoArquivoBytes ?? 1024 * 1024;
    const maxItens = limit.documentacaoMaxItens ?? LIMITS.documentacaoMaxItens ?? 500;
    const trechoChars = limit.documentacaoTrechoChars ?? LIMITS.documentacaoTrechoChars ?? 4_000;
    const pagina = limit.documentacaoPagina ?? LIMITS.documentacaoPagina ?? 5;
    const maxCursor = Math.min(
      limit.codigoCursorChars ?? LIMITS.codigoCursorChars ?? CURSOR_MAXIMO,
      CURSOR_MAXIMO,
    );
    const blockedIds = await ids(protectedPaths);
    const cache = new Map();
    const impressoes = [];
    const vistosImpressao = new Set();
    let arquivosLidos = 0;
    let bytesLidos = 0;
    let conteudoIlegivel = false;

    const cancelar = () => {
      consultaDocumentacaoEncerrada();
      if (signal?.aborted) throw new ToolError("O agente foi encerrado; a análise foi cancelada.");
    };

    async function diretorioLegivel(abs) {
      cancelar();
      let real;
      try {
        real = await canonical(abs);
      } catch {
        return null;
      }
      if (typeof real !== "string" || real.startsWith("\0")) return null;
      if (!insideReleased(real, rootReal) || camada.mesmoCaminho(real, rootReal)) return null;
      const rel = relNaRaiz(rootReal, real);
      if (!rel) return null;
      if (!(await verificarArquivoResultadoAtual(rootReal, rel))) return null;
      const info = await stat(real).catch(() => null);
      if (!info || !info.isDirectory()) return null;
      return real;
    }

    async function existeArquivo(abs) {
      cancelar();
      let real;
      try {
        real = await canonical(abs);
      } catch {
        return false;
      }
      if (typeof real !== "string" || real.startsWith("\0")) return false;
      if (!insideReleased(real, rootReal) || camada.mesmoCaminho(real, rootReal)) return false;
      const rel = relNaRaiz(rootReal, real);
      if (!rel) return false;
      if (!(await verificarArquivoResultadoAtual(rootReal, rel))) return false;
      const info = await stat(real).catch(() => null);
      return Boolean(info && info.isFile());
    }

    async function listar(abs) {
      const real = await diretorioLegivel(abs);
      if (!real) return null;
      cancelar();
      let handle;
      try {
        handle = await opendir(real);
      } catch {
        return null;
      }
      const entradas = [];
      let truncado = false;
      try {
        for await (const entrada of handle) {
          cancelar();
          if (entradas.length >= 2000) {
            truncado = true;
            break;
          }
          let tipo = "outro";
          if (entrada.isSymbolicLink()) tipo = "link";
          else if (entrada.isDirectory()) tipo = "pasta";
          else if (entrada.isFile()) tipo = "arquivo";
          entradas.push({ name: entrada.name, tipo });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (/encerrado|cancelad/i.test(msg)) throw error;
        truncado = true;
      } finally {
        await handle.close().catch(() => {});
      }
      entradas.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { entradas, truncado };
    }

    async function ler(abs) {
      cancelar();
      if (cache.has(abs)) return cache.get(abs);
      if (arquivosLidos >= maxArquivos || bytesLidos >= maxBytes) {
        throw new OrcamentoDocumentacao();
      }
      if (typeof limit.documentacaoAntesDeLer === "function") {
        await limit.documentacaoAntesDeLer({ raiz: rootReal, arquivo: abs });
      }
      cancelar();
      let lido;
      try {
        lido = await lerArquivoDocumentacao(abs, rootReal, blockedIds, maxArquivo);
      } catch (error) {
        if (error instanceof OrcamentoDocumentacao || error?.orcamento || error?.puladoTamanho) {
          throw new OrcamentoDocumentacao();
        }
        const msg = error instanceof Error ? error.message : "";
        if (/encerrado|cancelad/i.test(msg)) throw error instanceof ToolError ? error : new ToolError(msg);
        if (error?.blocked) return null;
        if (/binário|UTF-8|Extensão não suportada/i.test(msg)) conteudoIlegivel = true;
        return null;
      }
      if (!lido || !lido.arquivoRel || lido.arquivoRel.startsWith("..") || lido.arquivoRel.startsWith("/")) {
        return null;
      }
      arquivosLidos += 1;
      bytesLidos += Number(lido.bytes) || 0;
      const item = { texto: lido.texto, arquivoRel: lido.arquivoRel, bytes: lido.bytes };
      cache.set(abs, item);
      cache.set(lido.arquivoRel, item);
      if (!vistosImpressao.has(lido.arquivoRel)) {
        vistosImpressao.add(lido.arquivoRel);
        impressoes.push({
          path: lido.arquivoRel,
          size: lido.tamanho,
          mtimeNs: lido.mtimeNs,
          ctimeNs: lido.ctimeNs,
          hash: lido.hash,
        });
      }
      return item;
    }

    const resultado = await consultarDocumentacaoLocal(
      {
        pacote: args.pacote,
        topico: String(args.topico).trim(),
        versao: args.versao ?? null,
        dirInicioReal,
        ext,
      },
      {
        rootReal,
        topico: String(args.topico).trim().toLowerCase(),
        trechoChars,
        maxItens,
        ler,
        listar,
        diretorioLegivel,
        existeArquivo,
        cancelar,
        dentro: (p, dir) => insideReleased(p, dir),
        mesmo: (a, b) => camada.mesmoCaminho(a, b),
      },
    );

    const geracaoHash = createHash("sha256");
    for (const linha of impressoes
      .map((item) => [item.path, item.size, item.mtimeNs, item.ctimeNs, item.hash].join("\0"))
      .sort()) {
      geracaoHash.update(linha).update("\n");
    }
    const geracao = geracaoHash.digest("hex").slice(0, 32);
    const hashConsulta = createHash("sha256")
      .update(
        JSON.stringify([
          args.pacote,
          String(args.topico).trim(),
          args.versao ?? "",
          args.fonte ?? "local",
          consumidorRel,
        ]),
      )
      .digest("hex");

    let offset = 0;
    if (args.cursor !== undefined) {
      const paginaCursor = decodificarCursorDocumentacao(args.cursor, {
        chaveRaiz,
        hashConsulta,
        geracao,
        maxCursor,
      });
      if (paginaCursor.offset > resultado.itens.length) {
        throw new ToolError("O cursor informado não corresponde a esta consulta.");
      }
      offset = paginaCursor.offset;
    }

    let cobertura = resultado.cobertura;
    let motivo = resultado.motivo;
    if (conteudoIlegivel || bytesLidos > maxBytes) {
      cobertura = "parcial";
      if (resultado.itens.length > 0) {
        motivo = "A busca parou no orçamento; pode haver mais trechos.";
      } else if (resultado.encontrado) {
        motivo = "A busca parou no orçamento; a ausência do tópico não está confirmada.";
      } else {
        motivo = "A busca parou no orçamento antes de concluir; a ausência do pacote não está confirmada.";
      }
    }

    const todos = resultado.itens;
    const fatia = todos.slice(offset, offset + pagina);
    const montar = (n, maxTrecho) => {
      const entregues = fatia.slice(0, n).map((item) => ({
        ...item,
        trecho: cortarTrechoDocumentacao(item.trecho, maxTrecho),
      }));
      const proximo = offset + entregues.length;
      const corpo = {
        motor: "local",
        versao_motor: "1",
        fonte_consulta: "local",
        cobertura,
        pacote: resultado.pacote,
        versao_pedida: resultado.versao_pedida,
        versao_instalada: resultado.versao_instalada,
        correspondencia: resultado.correspondencia,
        geracao,
        itens: entregues,
      };
      if (resultado.versao_travada != null) corpo.versao_travada = resultado.versao_travada;
      if (resultado.divergencia_lock) corpo.divergencia_lock = true;
      if (motivo) corpo.motivo = motivo;
      if (proximo < todos.length) {
        corpo.proximo_cursor = codificarCursorDocumentacao({
          chaveRaiz,
          hashConsulta,
          geracao,
          offset: proximo,
          maxCursor,
        });
      }
      return corpo;
    };

    return fit(
      (count) => {
        const n = Math.max(0, Math.min(count, fatia.length));
        let maxTrecho = trechoChars;
        let corpo = montar(n, maxTrecho);
        if (n <= 1) {
          while (Buffer.byteLength(JSON.stringify(corpo), "utf8") > LIMITS.resultBytes && maxTrecho > 0) {
            maxTrecho = maxTrecho > 20 ? Math.floor(maxTrecho * 0.75) : maxTrecho - 1;
            corpo = montar(n, maxTrecho);
          }
        }
        return corpo;
      },
      fatia.length,
      fatia.length > 0 ? 1 : 0,
    );
  }

  return {
    codigo_simbolos,
    codigo_referencias,
    codigo_diagnosticos,
    documentacao,
    invalidarCodigo,
    closeCodigo,
    revogarCodigo,
  };
}

function cortarTrechoDocumentacao(texto, max) {
  const s = String(texto ?? "");
  if (s.length <= max) return s;
  let fim = max;
  const c = s.charCodeAt(fim - 1);
  if (c >= 0xd800 && c <= 0xdbff) fim -= 1;
  return s.slice(0, Math.max(0, fim));
}
