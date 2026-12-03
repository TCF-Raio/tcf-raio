// Contexto de projeto e pontos de retomada. A raiz sobe só até onde a guarda deixa
// ler. As retomadas ficam na pasta de estado do aparelho (sha256 da raiz real e da
// tarefa) e saem na revogação; o histórico nunca recebe a nota.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, open, opendir, readFile, readdir, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LIMITS } from "../../packages/protocol/files.mjs";

const MARCADORES = Object.freeze([
  ".git",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "composer.json",
  "Gemfile",
  "AGENTS.md",
]);
const PULAR = new Set(["node_modules", ".git", "dist", "build", "target", ".venv", "vendor"]);
const INSTRUCOES = Object.freeze([
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
]);
const README_PREF = Object.freeze(["readme.md", "readme.markdown", "readme.rst", "readme.txt", "readme.adoc", "readme"]);
const DIAS_MS = LIMITS.retomadaDias * 24 * 60 * 60 * 1000;

const filas = new Map();
const revogados = new Set();

function comFila(statePath, fn) {
  const anterior = filas.get(statePath) ?? Promise.resolve();
  const atual = anterior.then(fn, fn);
  const marcador = atual.then(() => {}, () => {});
  filas.set(statePath, marcador);
  marcador.finally(() => {
    if (filas.get(statePath) === marcador) filas.delete(statePath);
  });
  return atual;
}

const idDa = (texto) => createHash("sha256").update(String(texto)).digest("hex");
const jsonBytes = (valor) => Buffer.byteLength(JSON.stringify(valor));

function cortarUtf8(buf, max) {
  let fim = Math.min(buf.length, max);
  while (fim > 0 && (buf[fim - 1] & 0xc0) === 0x80) fim--;
  if (fim > 0) {
    const lead = buf[fim - 1];
    const largura = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (lead >= 0x80 && fim - 1 + largura > Math.min(buf.length, max)) fim -= 1;
  }
  return buf.subarray(0, Math.max(0, fim));
}

function extensao(nome) {
  const i = nome.lastIndexOf(".");
  if (i <= 0) return "";
  return nome.slice(i).toLowerCase();
}

function nomeIgual(entradas, esperado) {
  const alvo = esperado.toLowerCase();
  return entradas.find((entrada) => entrada.name.toLowerCase() === alvo) ?? null;
}

function ehReadme(nome) {
  const n = nome.toLowerCase();
  return n === "readme" || n.startsWith("readme.");
}

function ordemReadme(nome) {
  const i = README_PREF.indexOf(nome.toLowerCase());
  return i < 0 ? README_PREF.length : i;
}

/** Só o host. `https://usuario:token@host/x.git` e `git@host:caminho` viram `host`. */
export function hostDoRemoto(url) {
  const texto = String(url ?? "").trim().split(/\s+/)[0] ?? "";
  if (!texto || /[\u0000-\u001f]/.test(texto)) return;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(texto)) {
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):([^/\s].*)$/.exec(texto);
    return scp && !scp[1].includes("@") ? scp[1] : undefined;
  }
  try {
    const endereco = new URL(texto);
    const host = endereco.hostname;
    if (!host || host.includes("@")) return;
    return host;
  } catch {
    return;
  }
}

function sugestaoDeTeste(marcadores) {
  const tem = (nome) => marcadores.some((item) => item.toLowerCase() === nome);
  if (tem("package.json")) return "npm test";
  if (tem("pyproject.toml")) return "pytest";
  if (tem("Cargo.toml")) return "cargo test";
  if (tem("go.mod")) return "go test ./...";
  return undefined;
}

function encaixar(valor) {
  const cabe = () => jsonBytes(valor) <= LIMITS.resultBytes;
  let voltas = 0;
  while (!cabe() && voltas++ < 80) {
    const textos = (valor.instrucoes ?? []).filter((item) => item.texto);
    if (textos.length) {
      const alvo = textos.reduce((a, b) => ([...a.texto].length >= [...b.texto].length ? a : b));
      const chars = [...alvo.texto];
      alvo.texto = chars.slice(0, Math.floor(chars.length * 0.7)).join("");
      alvo.ha_mais = true;
      continue;
    }
    const scripts = valor.comandos?.scripts ?? [];
    const longo = scripts.find((item) => item.comando);
    if (longo) {
      const chars = [...longo.comando];
      longo.comando = chars.slice(0, Math.floor(chars.length * 0.7)).join("");
      continue;
    }
    if (valor.git?.alterados?.length) {
      valor.git.alterados.pop();
      continue;
    }
    if (valor.comandos?.makefile?.length) {
      valor.comandos.makefile.pop();
      continue;
    }
    if (scripts.length) {
      scripts.pop();
      valor.comandos.scripts_omitidos = (valor.comandos.scripts_omitidos ?? 0) + 1;
      continue;
    }
    if (valor.instrucoes?.length) {
      valor.instrucoes.pop();
      continue;
    }
    break;
  }
  if (!cabe()) {
    // Último recurso: nenhum campo variável sobra, então a resposta sempre cabe.
    return { raiz: curto(valor.raiz, 4096), marcadores: (valor.marcadores ?? []).map((item) => curto(item, 300)), aviso: "O contexto do projeto não coube em 60 KiB; leia os arquivos de instrução e o package.json direto." };
  }
  return valor;
}

function curto(texto, max) {
  const chars = [...String(texto ?? "")];
  return chars.length > max ? chars.slice(0, max).join("") + "…" : chars.join("");
}

async function removerSemSeguir(caminho) {
  const info = await lstat(caminho).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  if (!info) return;
  if (!info.isDirectory()) {
    await unlinkSeguro(caminho);
    return;
  }
  const dir = await opendir(caminho);
  try {
    for await (const entrada of dir) await removerSemSeguir(join(caminho, entrada.name));
  } finally {
    await dir.close().catch(() => {});
  }
  await rmdir(caminho).catch((error) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error;
  });
}

function unlinkSeguro(caminho) {
  return unlink(caminho).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function gravarJson(arquivo, dados, camada) {
  await mkdir(dirname(arquivo), { recursive: true, mode: 0o700 });
  await chmod(dirname(arquivo), 0o700).catch(() => {});
  await chmod(dirname(dirname(arquivo)), 0o700).catch(() => {});
  const temp = arquivo + "." + randomUUID() + ".tmp";
  const saida = await open(temp, "wx", 0o600);
  try {
    await saida.writeFile(JSON.stringify(dados));
    await saida.sync();
    await saida.chmod(0o600);
  } finally {
    await saida.close();
  }
  try {
    await rename(temp, arquivo);
  } finally {
    await rm(temp, { force: true });
  }
  await chmod(arquivo, 0o600).catch(() => {});
  await camada.sincronizarPasta(dirname(arquivo)).catch(() => {});
}

function pastaRetomadas(statePath) {
  return join(statePath, "retomadas");
}

function arquivoRetomada(statePath, raizReal, tarefa) {
  return join(pastaRetomadas(statePath), idDa(raizReal), idDa(tarefa) + ".json");
}

async function contarRetomadas(statePath) {
  const base = pastaRetomadas(statePath);
  if (await tipoDiretorio(base) !== "real") return 0;
  let total = 0;
  let dir;
  try {
    dir = await opendir(base);
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
  try {
    for await (const raiz of dir) {
      if (!raiz.isDirectory()) continue;
      const sub = await opendir(join(base, raiz.name)).catch(() => null);
      if (!sub) continue;
      try {
        for await (const arquivo of sub) if (arquivo.isFile() && arquivo.name.endsWith(".json")) total++;
      } finally {
        await sub.close().catch(() => {});
      }
    }
  } finally {
    await dir.close().catch(() => {});
  }
  return total;
}

async function tipoDiretorio(caminho) {
  const info = await lstat(caminho).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  if (!info) return "ausente";
  if (info.isSymbolicLink() || !info.isDirectory()) return "outro";
  return "real";
}

async function lerNota(arquivo) {
  let info;
  try {
    info = await lstat(arquivo);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  // Link não é nota: ler o alvo sairia da pasta de estado.
  if (!info.isFile()) throw new Error("retomada inválida");
  try {
    return JSON.parse(await readFile(arquivo, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function varrerRetomadas(statePath, agora = Date.now()) {
  if (!statePath) return Promise.resolve();
  return comFila(statePath, async () => {
    const base = pastaRetomadas(statePath);
    if (await tipoDiretorio(base) !== "real") return;
    const limite = agora - DIAS_MS;
    let dir;
    try {
      dir = await opendir(base);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    const pastas = [];
    try {
      for await (const entrada of dir) if (entrada.isDirectory()) pastas.push(entrada.name);
    } finally {
      await dir.close().catch(() => {});
    }
    for (const nome of pastas) {
      const pasta = join(base, nome);
      const sub = await opendir(pasta).catch(() => null);
      if (!sub) continue;
      const arquivos = [];
      try {
        for await (const entrada of sub) if (entrada.isFile() && entrada.name.endsWith(".json")) arquivos.push(entrada.name);
      } finally {
        await sub.close().catch(() => {});
      }
      for (const nomeArquivo of arquivos) {
        const arquivo = join(pasta, nomeArquivo);
        const info = await lstat(arquivo).catch(() => null);
        if (!info || !info.isFile()) continue;
        let quando = info.mtimeMs;
        try {
          const dados = JSON.parse(await readFile(arquivo, "utf8"));
          const lido = Date.parse(dados?.atualizado_em);
          if (Number.isFinite(lido)) quando = lido;
        } catch {}
        if (quando < limite) await unlinkSeguro(arquivo);
      }
      const resto = await readdir(pasta).catch(() => null);
      if (resto && resto.length === 0) await rmdir(pasta).catch(() => {});
    }
  });
}

export function revogarRetomadas(statePath) {
  if (!statePath) return Promise.resolve();
  revogados.add(statePath);
  return comFila(statePath, () => removerSemSeguir(pastaRetomadas(statePath)));
}

/**
 * @param {object} deps
 * @param {string} deps.home
 * @param {string} [deps.statePath]
 * @param {NodeJS.ProcessEnv} deps.env
 * @param {object} deps.camada
 * @param {(caminho: string, opcoes?: object) => Promise<void>} deps.guardPath
 * @param {() => Promise<object>} deps.permissions
 * @param {(entrada: string) => string} deps.at
 * @param {typeof import("./tools.mjs").ToolError} deps.ToolError
 * @param {(erro: unknown, caminho?: string) => string} deps.describeError
 * @param {object} deps.limit
 * @param {() => Promise<string[]>} deps.pastasProtegidas
 */
export function criarProjetos({
  home,
  statePath,
  env,
  camada,
  guardPath,
  permissions,
  at,
  ToolError,
  describeError,
  limit,
  pastasProtegidas = async () => [],
}) {
  const exigirEstado = () => {
    if (!statePath) throw new ToolError("A pasta de estado do aparelho não está disponível; a retomada não foi gravada.");
    if (revogados.has(statePath)) throw new ToolError("O aparelho foi revogado; a retomada não foi gravada.");
    return statePath;
  };

  async function raizReal(entrada) {
    const pedido = at(entrada);
    await guardPath(pedido, { read: true });
    const real = await camada.canonico(pedido);
    if (typeof real !== "string" || real.startsWith("\0")) throw new ToolError(camada.RECUSA_LINK_INTERNO + pedido, { blocked: true });
    let info;
    try {
      info = await stat(real);
    } catch (error) {
      throw new ToolError(describeError(error, pedido));
    }
    if (!info.isDirectory()) throw new ToolError("Não é uma pasta: " + pedido);
    return real;
  }

  async function marcadoresDe(dir) {
    let entradas;
    try {
      entradas = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      throw new ToolError(describeError(error, dir));
    }
    const achados = [];
    for (const esperado of MARCADORES) {
      const entrada = nomeIgual(entradas, esperado);
      if (entrada) achados.push(entrada.name);
    }
    for (const entrada of entradas)
      if (entrada.isFile() && entrada.name.toLowerCase().endsWith(".sln") && !achados.includes(entrada.name)) achados.push(entrada.name);
    return { entradas, marcadores: achados };
  }

  async function acharRaiz(pasta) {
    const inicio = await raizReal(pasta);
    const casa = await camada.canonico(home);
    // Dentro da pasta pessoal o teto é ela. Fora dela, sobe até a raiz do disco
    // ou até a guarda recusar o pai (pastas liberadas e pastas do TCF).
    const presoNaCasa = inicio === casa || camada.dentroDe(inicio, casa);
    let atual = inicio;
    while (true) {
      const { marcadores } = await marcadoresDe(atual);
      if (marcadores.length) return { raiz: atual, marcadores };
      if (presoNaCasa && atual === casa) break;
      const pai = dirname(atual);
      if (pai === atual) break;
      if (presoNaCasa && pai !== casa && !camada.dentroDe(pai, casa)) break;
      try {
        await guardPath(pai, { read: true });
      } catch (error) {
        if (error?.blocked) break;
        throw error;
      }
      atual = pai;
    }
    return { raiz: inicio, marcadores: [] };
  }

  async function lerTrecho(caminho, max) {
    try {
      await guardPath(caminho, { read: true });
    } catch (error) {
      if (error?.blocked) return null;
      throw error;
    }
    let info;
    try {
      info = await stat(caminho);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new ToolError(describeError(error, caminho));
    }
    if (!info.isFile()) return null;
    const querer = max + 1;
    const buf = Buffer.alloc(querer);
    const arquivo = await open(caminho, "r");
    try {
      const { bytesRead } = await arquivo.read(buf, 0, querer, 0);
      const lido = buf.subarray(0, bytesRead);
      if (lido.includes(0)) return null;
      const maior = info.size > max || bytesRead > max;
      const corte = maior ? cortarUtf8(lido, max) : lido;
      return { texto: corte.toString("utf8"), ha_mais: info.size > corte.length };
    } finally {
      await arquivo.close();
    }
  }

  async function instrucoesDe(raiz, entradas) {
    const candidatos = [];
    for (const nome of INSTRUCOES) {
      if (nome === "CONTRIBUTING.md") continue;
      const entrada = nomeIgual(entradas, nome);
      if (entrada?.isFile() || entrada?.isSymbolicLink()) candidatos.push(join(raiz, entrada.name));
    }
    const github = nomeIgual(entradas, ".github");
    if (github?.isDirectory()) {
      const dentro = await readdir(join(raiz, github.name), { withFileTypes: true }).catch(() => []);
      const copilot = nomeIgual(dentro, "copilot-instructions.md");
      if (copilot?.isFile() || copilot?.isSymbolicLink()) candidatos.push(join(raiz, github.name, copilot.name));
    }
    const contribuindo = nomeIgual(entradas, "CONTRIBUTING.md");
    if (contribuindo?.isFile() || contribuindo?.isSymbolicLink()) candidatos.push(join(raiz, contribuindo.name));
    const readmes = entradas
      .filter((entrada) => (entrada.isFile() || entrada.isSymbolicLink()) && ehReadme(entrada.name))
      .sort((a, b) => ordemReadme(a.name) - ordemReadme(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entrada of readmes) candidatos.push(join(raiz, entrada.name));

    const instrucoes = [];
    let restante = LIMITS.instrucaoTotalBytes;
    for (const caminho of candidatos) {
      if (instrucoes.length >= LIMITS.instrucaoArquivos || restante <= 0) break;
      const lido = await lerTrecho(caminho, Math.min(LIMITS.instrucaoBytes, restante));
      if (!lido) continue;
      restante -= Buffer.byteLength(lido.texto);
      instrucoes.push({ arquivo: caminho, texto: lido.texto, ha_mais: lido.ha_mais });
    }
    return instrucoes;
  }

  async function linguagensDe(raiz, signal) {
    const bloqueadas = await pastasProtegidas();
    const proibido = (caminho) => bloqueadas.some((dir) => camada.dentroDe(caminho, dir));
    const max = limit.linguagensItens ?? LIMITS.linguagensItens;
    const niveis = limit.linguagensNiveis ?? LIMITS.linguagensNiveis;
    const contagem = Object.create(null);
    const estado = { vistos: 0 };
    async function caminhar(dir, nivel) {
      if (estado.vistos >= max || signal?.aborted) return;
      let dh;
      try {
        dh = await opendir(dir);
      } catch {
        return;
      }
      try {
        for await (const entrada of dh) {
          if (estado.vistos >= max) break;
          if (signal?.aborted) throw new ToolError("Ação cancelada porque o tempo limite da ferramenta acabou antes de terminar; nada foi alterado: " + raiz);
          estado.vistos++;
          const caminho = join(dir, entrada.name);
          if (proibido(caminho) || entrada.isSymbolicLink()) continue;
          if (entrada.isDirectory()) {
            if (PULAR.has(entrada.name.toLowerCase())) continue;
            if (nivel < niveis) await caminhar(caminho, nivel + 1);
            continue;
          }
          if (!entrada.isFile()) continue;
          const ext = extensao(entrada.name);
          contagem[ext] = (contagem[ext] ?? 0) + 1;
        }
      } finally {
        await dh.close().catch(() => {});
      }
    }
    await caminhar(raiz, 1);
    const linguagens = {};
    for (const ext of Object.keys(contagem).sort()) linguagens[ext] = contagem[ext];
    return linguagens;
  }

  async function lerSeCouber(caminho, max) {
    try {
      await guardPath(caminho, { read: true });
    } catch (error) {
      if (error?.blocked) return null;
      throw error;
    }
    const info = await stat(caminho).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
    if (!info?.isFile() || info.size > max) return null;
    return (await readFile(caminho)).toString("utf8").replace(/^\uFEFF/, "");
  }

  async function comandosDe(raiz, marcadores) {
    const scripts = [];
    const pacote = nomeIgual(await readdir(raiz, { withFileTypes: true }).catch(() => []), "package.json");
    if (pacote) {
      const texto = await lerSeCouber(join(raiz, pacote.name), 1024 * 1024);
      if (texto) {
        try {
          const json = JSON.parse(texto);
          if (json?.scripts && typeof json.scripts === "object" && !Array.isArray(json.scripts)) {
            for (const [nome, comando] of Object.entries(json.scripts)) {
              if (scripts.length >= LIMITS.comandosMax) break;
              if (typeof comando !== "string") continue;
              const chars = [...comando];
              scripts.push({ nome: curto(nome, 200), comando: chars.length > 2000 ? chars.slice(0, 2000).join("") + "…" : comando });
            }
          }
        } catch {}
      }
    }
    const makefile = [];
    for (const nome of ["Makefile", "makefile", "GNUmakefile"]) {
      const texto = await lerSeCouber(join(raiz, nome), 256 * 1024);
      if (texto === null) continue;
      for (const linha of texto.split(/\r?\n/)) {
        if (makefile.length >= LIMITS.comandosMax) break;
        const alvo = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/.exec(linha);
        if (!alvo || makefile.includes(alvo[1])) continue;
        makefile.push(curto(alvo[1], 200));
      }
      break;
    }
    const teste = sugestaoDeTeste(marcadores);
    return { scripts, makefile, ...(teste ? { teste } : {}) };
  }

  async function rodarGit(args, cwd, prazo, signal) {
    // A chave Terminal pode ser desligada a qualquer momento: confere antes de cada processo.
    if (signal?.aborted) return { cancelado: true, code: null, stdout: "" };
    const agora = await permissions();
    if (!agora?.terminal || agora?.ilegivel) return { desligado: true, cancelado: true, code: null, stdout: "" };
    if (signal?.aborted) return { cancelado: true, code: null, stdout: "" };
    return rodarGitAgora(programaGit, args, cwd, prazo, signal);
  }

  // Caminho absoluto do git do sistema, resolvido a cada contexto_projeto (nunca nome solto).
  let programaGit = null;

  function rodarGitAgora(programa, args, cwd, prazo, signal) {
    return new Promise((resolve) => {
      const restante = prazo - Date.now();
      if (restante <= 0) return resolve({ tempo: true, code: null, stdout: "" });
      if (typeof programa !== "string" || !programa) return resolve({ naoEncontrado: true, code: null, stdout: "" });
      const ambiente = { ...env };
      for (const chave of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"])
        delete ambiente[chave];
      ambiente.GIT_OPTIONAL_LOCKS = "0";
      ambiente.GIT_PAGER = "cat";
      ambiente.PAGER = "cat";
      ambiente.GIT_TERMINAL_PROMPT = "0";
      // Só a configuração do repositório (lida e neutralizada abaixo); nada global ou do sistema.
      ambiente.GIT_CONFIG_NOSYSTEM = "1";
      ambiente.GIT_CONFIG_GLOBAL = devNull;
      delete ambiente.GIT_CONFIG_PARAMETERS;
      delete ambiente.GIT_CONFIG_COUNT;
      delete ambiente.GIT_EXTERNAL_DIFF;
      delete ambiente.GIT_SSH_COMMAND;
      let child;
      try {
        child = spawn(programa, args, {
          cwd,
          env: ambiente,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          detached: camada.nome !== "windows",
        });
      } catch (error) {
        return resolve({ naoEncontrado: error?.code === "ENOENT", code: null, stdout: "" });
      }
      const pedacos = [];
      let total = 0;
      let truncado = false;
      child.stdout?.on("data", (buf) => {
        if (total + buf.length > 64 * 1024) truncado = true;
        if (total >= 64 * 1024) return;
        const corte = buf.subarray(0, 64 * 1024 - total);
        pedacos.push(corte);
        total += corte.length;
      });
      child.stderr?.on("data", () => {});
      let acabou = false;
      let timer;
      let reserva;
      const terminar = (resultado) => {
        if (acabou) return;
        acabou = true;
        clearTimeout(timer);
        clearTimeout(reserva);
        signal?.removeEventListener("abort", aoAbortar);
        resolve(resultado);
      };
      const matar = () => {
        if (Number.isInteger(child.pid) && child.pid > 0 && typeof camada.encerrarArvore === "function")
          camada.encerrarArvore(child.pid).catch(() => {});
        child.kill("SIGKILL");
      };
      const aoAbortar = () => {
        matar();
        terminar({ cancelado: true, code: null, stdout: "" });
      };
      signal?.addEventListener("abort", aoAbortar, { once: true });
      if (signal?.aborted) aoAbortar();
      timer = setTimeout(() => {
        matar();
        terminar({ tempo: true, code: null, stdout: Buffer.concat(pedacos).toString("utf8"), truncado });
      }, restante);
      reserva = setTimeout(() => terminar({ tempo: true, code: null, stdout: Buffer.concat(pedacos).toString("utf8"), truncado }), restante + 1000);
      child.on("error", (error) => terminar({ naoEncontrado: error?.code === "ENOENT", code: null, stdout: "" }));
      // "close" só vem depois de a saída inteira ter sido lida ("exit" pode chegar antes).
      child.on("close", (code) => terminar({ code, stdout: Buffer.concat(pedacos).toString("utf8"), truncado }));
    });
  }

  async function consultarGit(raiz, signal) {
    const regras = await permissions();
    if (regras?.ilegivel) throw new ToolError("O arquivo de permissões deste computador está ilegível; por segurança o TCF Raio não faz nada até o titular salvar de novo.");
    if (!regras?.terminal) return { indisponivel: "terminal desligado" };
    programaGit = typeof camada.localizarGit === "function" ? await camada.localizarGit({ env, home }).catch(() => null) : null;
    if (!programaGit) return { indisponivel: "git não encontrado" };
    let ganchos;
    try {
      ganchos = await mkdirGanchos();
    } catch {
      return { indisponivel: "não foi possível ler o git" };
    }
    const prazo = Date.now() + LIMITS.gitSegundos * 1000;
    const base = [
      "-c", "core.hooksPath=" + ganchos,
      "-c", "core.fsmonitor=false",
      "-c", "alias.status=",
      "-c", "alias.log=",
      "-c", "alias.rev-parse=",
      "-c", "alias.remote=",
      "-c", "alias.config=",
      // git log nunca verifica assinatura (rodaria o programa de GPG/SSH do repositório).
      "-c", "log.showSignature=false",
      "-c", "gpg.program=",
      "-c", "gpg.openpgp.program=",
      "-c", "gpg.ssh.program=",
      "-c", "gpg.x509.program=",
      "--no-pager",
    ];
    try {
      const versao = await rodarGit([...base, "--version"], raiz, prazo, signal);
      if (versao.desligado) return { indisponivel: "terminal desligado" };
      if (versao.naoEncontrado) return { indisponivel: "git não encontrado" };
      if (versao.tempo || versao.cancelado) return { indisponivel: versao.cancelado ? "cancelado" : "tempo esgotado" };
      if (versao.code !== 0) return { indisponivel: "git não encontrado" };
      // Filtros (clean/smudge/process) do repositório rodariam programas no status: todos
      // os nomes configurados são anulados. Ler a configuração não executa nada.
      const filtros = await rodarGit([...base, "config", "--includes", "--name-only", "--get-regexp", "^filter\\."], raiz, prazo, signal);
      if (filtros.desligado) return { indisponivel: "terminal desligado" };
      // Falha fechada: sem a lista completa de filtros (erro, tempo, nome que não dá para
      // anular), o status não roda. Código 1 = nenhuma chave encontrada.
      const recusa = { indisponivel: "configuração do git incomum; não lida por segurança" };
      if (filtros.tempo || filtros.cancelado || filtros.truncado || (filtros.code !== 0 && filtros.code !== 1)) return recusa;
      const nomes = new Set();
      for (const chave of (filtros.code === 0 ? filtros.stdout : "").split(/\r?\n/)) {
        if (!chave.trim()) continue;
        const achado = /^filter\.(.+)\.[^.]+$/.exec(chave.trim());
        // Só ASCII visível: um nome com bytes fora de UTF-8 viraria outro texto ao decodificar
        // e a anulação não pegaria o filtro de verdade.
        if (!achado || !/^[\x20-\x7e]+$/.test(achado[1]) || achado[1].includes("=")) return recusa;
        nomes.add(achado[1]);
      }
      if (nomes.size > 200) return { indisponivel: "configuração do git incomum; não lida por segurança" };
      for (const nome of nomes)
        base.push("-c", "filter." + nome + ".clean=", "-c", "filter." + nome + ".smudge=", "-c", "filter." + nome + ".process=", "-c", "filter." + nome + ".required=false");
      const ramo = await rodarGit([...base, "rev-parse", "--abbrev-ref", "HEAD"], raiz, prazo, signal);
      const commit = await rodarGit([...base, "log", "--no-show-signature", "-1", "--format=%h%x1f%s%x1f%cs"], raiz, prazo, signal);
      const status = await rodarGit([...base, "--no-optional-locks", "status", "--porcelain", "--ignore-submodules=all", "--untracked-files=normal"], raiz, prazo, signal);
      const remoto = await rodarGit([...base, "remote", "get-url", "origin"], raiz, prazo, signal);
      if ([ramo, commit, status, remoto].some((item) => item.desligado)) return { indisponivel: "terminal desligado" };
      if (ramo.tempo || commit.tempo || status.tempo || ramo.cancelado) return { indisponivel: "tempo esgotado" };
      if (ramo.code !== 0) return { indisponivel: "não foi possível ler o git" };
      const partes = (commit.code === 0 ? commit.stdout.trim() : "").split("\x1f");
      const alterados = (status.code === 0 ? status.stdout : "").split(/\r?\n/).filter((linha) => linha.length > 0).slice(0, LIMITS.gitAlterados);
      const host = remoto.code === 0 ? hostDoRemoto(remoto.stdout) : undefined;
      return {
        ramo: ramo.stdout.trim(),
        ...(partes.length >= 3 && partes[0] ? { ultimo_commit: partes[0] + " " + partes[1] + " " + partes[2] } : {}),
        alterados,
        ...(host ? { remoto: host } : {}),
      };
    } finally {
      await rm(ganchos, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function contexto_projeto({ pasta }, { signal } = {}) {
    const { raiz, marcadores } = await acharRaiz(pasta);
    const { entradas } = await marcadoresDe(raiz);
    const instrucoes = await instrucoesDe(raiz, entradas);
    const linguagens = await linguagensDe(raiz, signal);
    const comandos = await comandosDe(raiz, marcadores);
    const temGit = marcadores.some((nome) => nome.toLowerCase() === ".git");
    let git;
    const regras = await permissions();
    if (!regras?.terminal) git = { indisponivel: "terminal desligado" };
    else if (temGit) git = await consultarGit(raiz, signal);
    return encaixar({
      raiz,
      marcadores,
      instrucoes,
      ...(git ? { git } : {}),
      linguagens,
      comandos,
    });
  }

  function tarefaDe(tarefa) {
    if (typeof tarefa !== "string" || [...tarefa].length < 1 || [...tarefa].length > LIMITS.retomadaTarefaChars || tarefa.includes("\0"))
      throw new ToolError("A tarefa precisa ter de 1 a " + LIMITS.retomadaTarefaChars + " caracteres.");
    return tarefa;
  }

  async function retomada_gravar({ raiz, tarefa, nota, revisao_esperada }) {
    const estado = exigirEstado();
    const real = await raizReal(raiz);
    const nome = tarefaDe(tarefa);
    if (typeof nota !== "string" || nota.includes("\0") || jsonBytes(nota) > LIMITS.retomadaNotaBytes)
      throw new ToolError("A nota passa de 16 KiB (contando os escapes do JSON).");
    return comFila(estado, async () => {
      if (revogados.has(estado)) throw new ToolError("O aparelho foi revogado; a retomada não foi gravada.");
      const regrasAgora = await permissions();
      if (regrasAgora?.ilegivel) throw new ToolError("O arquivo de permissões deste computador está ilegível; por segurança o TCF Raio não faz nada até o titular salvar de novo.");
      if (regrasAgora?.somenteLeitura) throw new ToolError("O titular deixou este computador em somente leitura; a retomada não foi alterada.", { blocked: true });
      const arquivo = arquivoRetomada(estado, real, nome);
      const baseNotas = pastaRetomadas(estado);
      if (await tipoDiretorio(baseNotas) === "outro" || await tipoDiretorio(dirname(arquivo)) === "outro")
        throw new ToolError("A pasta de retomadas deste aparelho está inválida.");
      const atual = await lerNota(arquivo).catch(() => {
        throw new ToolError("A retomada está ilegível; apague com retomada_apagar e grave de novo.");
      });
      const revisaoAtual = atual && Number.isInteger(atual.revisao) && atual.revisao >= 0 ? atual.revisao : 0;
      if (revisao_esperada !== undefined && revisao_esperada !== revisaoAtual)
        throw new ToolError("outra conversa gravou antes (revisão atual: " + revisaoAtual + ").");
      const existe = atual !== null;
      if (!existe && (await contarRetomadas(estado)) >= LIMITS.retomadasMax)
        throw new ToolError("Já existem " + LIMITS.retomadasMax + " retomadas neste aparelho. Apague retomadas antigas com retomada_apagar antes de gravar outra.");
      const gravado = {
        raiz: real,
        tarefa: nome,
        nota,
        revisao: revisaoAtual + 1,
        atualizado_em: new Date().toISOString(),
      };
      await gravarJson(arquivo, gravado, camada);
      return { raiz: real, tarefa: nome, revisao: gravado.revisao, atualizado_em: gravado.atualizado_em };
    });
  }

  async function retomada_ler({ raiz, tarefa }) {
    const estado = statePath;
    if (!estado) throw new ToolError("A pasta de estado do aparelho não está disponível.");
    const real = await raizReal(raiz);
    return comFila(estado, async () => {
      if (tarefa === undefined) {
        const pasta = join(pastaRetomadas(estado), idDa(real));
        const tipo = await tipoDiretorio(pasta);
        if (tipo === "outro") throw new ToolError("A pasta de retomadas deste aparelho está inválida.");
        let nomes = [];
        if (tipo === "real") {
          try {
            nomes = (await readdir(pasta)).filter((nome) => nome.endsWith(".json"));
          } catch (error) {
            if (error.code !== "ENOENT") throw new ToolError(describeError(error, pasta));
          }
        }
        const tarefas = [];
        for (const nome of nomes) {
          const dados = await lerNota(join(pasta, nome)).catch(() => null);
          if (!dados || typeof dados.tarefa !== "string") continue;
          tarefas.push({
            tarefa: dados.tarefa,
            revisao: dados.revisao,
            atualizado_em: dados.atualizado_em,
            tamanho: Buffer.byteLength(String(dados.nota ?? "")),
          });
        }
        tarefas.sort((a, b) => (a.atualizado_em < b.atualizado_em ? 1 : a.atualizado_em > b.atualizado_em ? -1 : a.tarefa < b.tarefa ? -1 : 1));
        let n = tarefas.length;
        while (n > 0 && jsonBytes({ raiz: real, tarefas: tarefas.slice(0, n) }) > LIMITS.resultBytes) n--;
        return { raiz: real, tarefas: tarefas.slice(0, n), ...(n < tarefas.length ? { omitidas: tarefas.length - n } : {}) };
      }
      const nome = tarefaDe(tarefa);
      const dados = await lerNota(arquivoRetomada(estado, real, nome)).catch(() => {
        throw new ToolError("A retomada está ilegível; apague com retomada_apagar e grave de novo.");
      });
      if (!dados) return { existe: false };
      if (jsonBytes(dados.nota ?? "") > LIMITS.retomadaNotaBytes)
        throw new ToolError("A retomada gravada passa do tamanho permitido; apague com retomada_apagar e grave de novo.");
      return {
        existe: true,
        raiz: dados.raiz ?? real,
        tarefa: dados.tarefa,
        nota: dados.nota ?? "",
        revisao: dados.revisao,
        atualizado_em: dados.atualizado_em,
      };
    });
  }

  async function retomada_apagar({ raiz, tarefa }) {
    const estado = exigirEstado();
    const real = await raizReal(raiz);
    const nome = tarefaDe(tarefa);
    return comFila(estado, async () => {
      if (revogados.has(estado)) throw new ToolError("O aparelho foi revogado; a retomada não foi gravada.");
      const regrasAgora = await permissions();
      if (regrasAgora?.ilegivel) throw new ToolError("O arquivo de permissões deste computador está ilegível; por segurança o TCF Raio não faz nada até o titular salvar de novo.");
      if (regrasAgora?.somenteLeitura) throw new ToolError("O titular deixou este computador em somente leitura; a retomada não foi alterada.", { blocked: true });
      const arquivo = arquivoRetomada(estado, real, nome);
      const info = await lstat(arquivo).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
      if (!info || info.isDirectory()) return { apagada: false, raiz: real, tarefa: nome };
      await unlinkSeguro(arquivo);
      const pasta = dirname(arquivo);
      const resto = await readdir(pasta).catch(() => null);
      if (resto && resto.length === 0) await rmdir(pasta).catch(() => {});
      return { apagada: true, raiz: real, tarefa: nome };
    });
  }

  return { contexto_projeto, retomada_gravar, retomada_ler, retomada_apagar };
}

function mkdirGanchos() {
  return mkdtemp(join(tmpdir(), "tcf-ganchos-"));
}
