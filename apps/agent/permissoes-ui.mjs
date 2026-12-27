import { GUIA_CHROME } from "./guia-chrome.mjs";
import { ESTILO_ABA, ROTEIRO_ABA } from "./etapa-aba.mjs";
import { vinculoNaAba } from "./vinculo-aba.mjs";
import { consultaDoPainel } from "./consulta-chatgpt.mjs";
// Página local de permissões do TCF Raio: um servidor só em 127.0.0.1, aberto pelo
// menu «TCF Raio — Configurações», que mostra e grava permissoes.json. Nada daqui vai
// para a internet nem passa pelo ChatGPT.
// - Só atende conexões do mesmo usuário do sistema (conferido no kernel), no endereço
//   local exato.
// - O link de entrada leva um código que vale uma única vez. Ele entrega à página um
//   segredo de sessão, que a página guarda só na aba e manda num cabeçalho próprio em
//   cada pedido. Não há cookie: nenhum outro serviço local ou site recebe o segredo, e
//   um pedido vindo de outra página não o tem.
// - Enquanto a página existe, uma marca na pasta interna faz o agente recusar o
//   navegador: o assistente nunca dirige o navegador onde o dono ajusta as permissões.
import { lerChamadaConcluida, estadoDaProva, novoTesteOficial, prepararTeste } from "./prova-chatgpt.mjs";
import { GUIA_ADICIONADA_WEBP, GUIA_ADICIONAR_WEBP, GUIA_ADICIONAR_WIN_WEBP, GUIA_LOJA_WEBP, GUIA_PERMITIR_WEBP } from "./guia-imagens.mjs";
import { PEDIDO_DECISAO_VINCULO, validPairingClaim } from "./pair.mjs";
import { sistema } from "./sistema/index.mjs";
import { VIDRO_CSS, VIDRO_JS, scriptDoVidro, mapaDaLente, mapaPng, ESTILO_MAPA_SVG } from "./previa-vidro.mjs";
import { medirJanela } from "./janela-tempos.mjs";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { SITE, extensionUrl } from "../../packages/protocol/conexao.mjs";
export const PLUGIN_OFICIAL = "https://chatgpt.com/plugins/plugin_asdk_app_6b16a9c5863c8191b183d14d44c2154a";
import {
  CANCELAR_CONECTAR_NAVEGADOR,
  PEDIDO_CONECTAR_NAVEGADOR,
  RESULTADO_TESTE_EXTENSAO, RESULTADO_CONECTAR_NAVEGADOR,
} from "./pedidos-locais.mjs";
import {
  PEDIDO_VINCULAR,
  PEDIDO_LIGAR_COMPUTADOR,
  PRIMEIROS_PASSOS_FEITOS,
  gravarJsonAtomico,
} from "./estado-local.mjs";
import { PERMISSIONS_FILE, PermissionError, holdPageLock, permissionsPageOpen, readPermissions, savePermissions } from "./permissoes.mjs";

// Sem avisos por este prazo, confere operações e esperas do fluxo antes de fechar.
const IDLE_MS = 150_000;
const MAX_LIFETIME_MS = 30 * 60_000;
import { OPERACAO_EM_CURSO, ESPERA_CLIENTE } from "./inatividade.mjs";
const MAX_BODY = 64 * 1024;
// Marca de que o dono respondeu, na chegada, o que o ChatGPT pode usar neste computador.
import { estadoDoVinculo, acessoDaInstalacao, ACESSO_ESCOLHIDO } from "./chegada.mjs";
export { ACESSO_ESCOLHIDO };
const SUGGESTED = ["Documentos", "Documents", "Downloads", "Área de Trabalho", "Desktop", "Imagens", "Pictures", "Projetos", "Projects", "Vídeos", "Videos", "Músicas", "Music"];
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
};

function defaultLogo() {
  const self = fileURLToPath(import.meta.url);
  return basename(self) === "desktop.mjs" ? join(dirname(self), "logo.png") : join(dirname(self), "../web/public/logo.png");
}
// A fonte do site (Geist) vai junto do programa; sem ela, a fonte do sistema.
// Instalado: ao lado do logo; no repositório: apps/web/public/fontes.
const fontFiles = (logo) => [join(dirname(logo), "geist-latin.woff2"), join(dirname(logo), "fontes", "geist-latin.woff2")];
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const FASES_NAVEGADOR = new Set(["baixando", "verificando", "extraindo", "pronto", "falhou"]);
// Só estes campos saem do arquivo do instalador. Ausência do arquivo não é falha: no Linux
// (e numa instalação antiga) a tela segue como hoje.
function lerEstadoNavegador(texto) {
  let dado;
  try {
    dado = JSON.parse(String(texto).replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!dado || typeof dado !== "object" || Array.isArray(dado) || !FASES_NAVEGADOR.has(dado.fase)) return null;
  const bytes = Number.isSafeInteger(dado.bytes) && dado.bytes >= 0 ? dado.bytes : 0;
  const total = Number.isSafeInteger(dado.total) && dado.total >= 0 ? dado.total : 0;
  return { fase: dado.fase, bytes, total };
}

/**
 * Whether the other end of a loopback connection belongs to this same system user.
 * Linux lists every TCP socket with the uid that owns it; anything that cannot be
 * confirmed counts as another user.
 */
export async function sameUser(socket, uid = process.getuid?.(), camada = sistema) {
  if (camada.mesmoUsuarioDaConexao) return camada.mesmoUsuarioDaConexao(socket, { uid });
  return false;
}

const marcaFalhaVidro = statePath => join(statePath, "vidro-falhou");

// Um segundo atalho durante a jornada traz a mesma página com seu pedido e sua sessão.
export async function trazerVidroAberto(statePath, camada, env = process.env) {
  if (camada.nome !== "windows" || env.TCF_RAIO_PREVIA_VIDRO === "1" || existsSync(marcaFalhaVidro(statePath)) || !camada.localizarElectron({ env })) return false;
  return await permissionsPageOpen(statePath) && await camada.trazerJanelaParaFrente(statePath, { vidro: true, env });
}

export async function abrirJanelaDeConfiguracoes(page, statePath, camada) {
  await camada.fecharJanelaAnterior?.(statePath);
  if (page.encerrando) return;
  const entrada = new URL(page.url);
  if (camada.nome === "windows") {
    entrada.pathname = "/abrir";
    const abertura = camada.abrirJanela(entrada.href, {
      electronPrevisto: page.electron, entradaReserva: page.entradaReserva, aoFecharVidro: page.close,
      registrarPid: pid => writeFileSync(join(statePath, "janela.pid"), String(pid), { mode: 0o600 }),
    });
    page.navegadorLancado?.();
    return abertura;
  }
  const janela = await camada.abrirJanela(entrada.href, page.electron ? {
    electronPrevisto: page.electron, entradaReserva: page.entradaReserva, aoFecharVidro: page.close,
  } : undefined);
  page.navegadorLancado?.();
  return janela;
}

/**
 * Starts the page and resolves `{ url, origin, close(), closed }`. `closed` settles when
 * the owner finishes, no flow remains after `idleMs`, the absolute lifetime ends
 * and no operation remains, or `signal` aborts.
 */
export async function servePermissions({
  statePath,
  versaoPrograma,
  home,
  refused = [statePath],
  idleMs = IDLE_MS,
  maxLifetimeMs = MAX_LIFETIME_MS,
  plataforma = process.platform,
  camada = sistema,
  env = process.env,
  logo = defaultLogo(),
  port = 0,
  signal,
  // Time for the agent to stop a browser action already running before the page exists.
  settleMs = 1500,
  // Tests replace the kernel check of who owns the connection.
  isSameUser = sameUser,
  confirmarArquivos,
  prazoAberturaMs = 6500,
  // O instalador grava navegador-estado.json ao lado do programa. Nos testes, o logo aponta para essa pasta.
  tentarNavegador,
  iniciarAgente,
}) {
  const tempos = medirJanela(statePath, env);
  const windows = plataforma === "win32";
  const previa = env.TCF_RAIO_PREVIA_VIDRO === "1";
  // Linux e Mac: a mesma janela de vidro do Windows (Electron), servida pela página de /entrar.
  const linux = plataforma === "linux";
  const mac = plataforma === "darwin";
  const usarComum = (windows || linux || mac) && (env.TCF_RAIO_SEM_VIDRO === "1" || existsSync(marcaFalhaVidro(statePath)));
  // A plataforma pedida e a camada injetada têm de ser do mesmo sistema (testes cruzam as duas); camada sem nome vale.
  const outra = (...nomes) => !nomes.includes(camada.nome);
  const camadaCerta = (windows && outra("linux", "mac")) || (linux && outra("windows", "mac")) || (mac && outra("windows", "linux"));
  const electron = camadaCerta && !usarComum ? camada.localizarElectron?.({ env }) : null;
  let vidro = (previa || Boolean(electron)) && !usarComum;
  const janelaDeVidro = windows || Boolean(electron);
  const script = vidro ? SCRIPT_COM_GANCHO : SCRIPT;
  const jsVidro = vidro && janelaDeVidro ? scriptDoVidro(true, previa) : VIDRO_JS;
  let scriptWindows = vidro && windows ? jsVidro + comGancho(SCRIPT_WINDOWS) : SCRIPT_WINDOWS;
  const estilo = vidro ? ESTILO_PAINEL_VIDRO : STYLE;
  let headersWindows = vidro && windows ? cspWindows(estilo, scriptWindows, true) : WINDOWS_HEADERS;

  async function painelVidroWindows(sessao) {
    // Somente um pedido já autorizado recebe a foto e o ícone da cápsula.
    const dadosPng = async caminho => {
      if (!caminho) return "";
      const bytes = await readFile(caminho).catch(() => null);
      return bytes ? "data:image/png;base64," + bytes.toString("base64") : "";
    };
    const [icone, fundo] = await Promise.all([dadosPng(logo), dadosPng(previa && env.TCF_RAIO_PREVIA_FUNDO)]);
    const imagens = '<template id="imagens-vidro" data-icone="' + icone + '" data-fundo="' + fundo + '"></template>';
    return "<style>" + estilo + "</style>" + imagens + painelComSessao(PAINEL, sessao);
  }
  // Aquece durante a aquisição da trava e o settle; nunca atrasa o lançamento do navegador.
  const auxiliar = plataforma === "win32" && isSameUser === sameUser && camada.criarProvaDeConexao
    ? camada.criarProvaDeConexao({env,onReady:() => tempos.marco("auxiliarPronto"),onProof:p => tempos.prova(p)}) : null;
  const provarConexao = auxiliar ? socket => auxiliar.mesmoUsuarioDaConexao(socket) : async socket => {
    const inicioMs = performance.now();
    let aprovada = false;
    try { aprovada = (await isSameUser(socket, undefined, camada)) === true; } catch {}
    tempos.prova({inicioMs,duracaoMs:performance.now()-inicioMs,via:"avulsa",aprovada});
    return aprovada;
  };
  const aba = windows && vinculoNaAba(async () => JSON.parse(await readFile(join(statePath,"vinculo.json"),"utf8")), provarConexao);
  const file = join(statePath, PERMISSIONS_FILE);
  const programaDir = dirname(logo);
  // Quem fechou o PowerShell no meio do download deixa a fase parada em «baixando» para sempre: sem
  // gravação nova no prazo, a fase vale como «falhou» e a janela oferece Tentar de novo. O download
  // grava a cada 200 ms; conferir o hash e extrair 200 MB não gravam nada e podem levar minutos.
  const PRAZO_FASE_MS = { baixando: 120_000, verificando: 900_000, extraindo: 900_000 };
  async function estadoDoNavegador() {
    const arquivo = join(programaDir, "navegador-estado.json");
    let raw, mtime;
    try {
      raw = await readFile(arquivo, "utf8");
      mtime = (await stat(arquivo)).mtimeMs;
    } catch (error) {
      return error?.code === "ENOENT" ? null : { fase: "falhou", bytes: 0, total: 0 };
    }
    const estado = lerEstadoNavegador(raw) ?? { fase: "falhou", bytes: 0, total: 0 };
    const prazo = PRAZO_FASE_MS[estado.fase];
    return prazo && Date.now() - mtime > prazo ? { fase: "falhou", bytes: 0, total: 0 } : estado;
  }
  const pedirDeNovo = tentarNavegador ?? ((dir) => (typeof sistema.tentarBaixarNavegador === "function" ? sistema.tentarBaixarNavegador({ programa: dir }) === true : false));
  // Só a janela do programa instalado (pasta de estado real) religa o agente; outra pasta (testes, provas) nunca dispara o lançador da máquina.
  const estadoReal = (() => { try { return resolve(statePath) === resolve(camada.pastaEstado(env)); } catch { return false; } })();
  const relancarAgente = iniciarAgente ?? (() => (estadoReal && typeof camada?.iniciarAgente === "function" ? camada.iniciarAgente({ programa: programaDir, env }) === true : false));
  let entry = randomBytes(24).toString("hex");
  let session = randomBytes(24).toString("hex");
  let retomadaDaAbertura = null;
  const confere = (valor, esperado) => esperado && /^[a-f0-9]{48}$/.test(valor) && same(valor, esperado);
  function novaEntrada() {
    entry = randomBytes(24).toString("hex");
    touch();
    return (plataforma === "win32" ? "/abrir?t=" : "/entrar?t=") + entry;
  }
  function consumirEntrada() {
    entry = null;
    retomadaDaAbertura = null;
    session = randomBytes(24).toString("hex");
    entered = true;
    saiu = false;
    touch();
  }
  let lock;
  try { lock = await holdPageLock(statePath); }
  catch (error) { auxiliar?.close(); await auxiliar?.closed; await tempos.close(); throw error; }
  let closing = false;
  // Another page that took over the mark means this one is over.
  const renew = () => { if (!closing) return lock.beat().then((mine) => mine || close(), () => {}); };
  const beat = setInterval(renew, 30_000);
  beat.unref();
  let origin = "",
    idle,
    absolute,
    finish,
    entered = false;
  const closed = new Promise((done) => (finish = done));

  // Identifica a versão do arquivo de permissões: a tela percebe quando ele muda por fora dela.
  // A marca identifica a versão exata do arquivo (inclusive um resumo do conteúdo): uma
  // escrita que não muda os horários também muda a marca, e a tela percebe.
  const mark = async () => (await readPermissions(file)).marca;
  async function view() {
    // O que vale, o que está gravado e a marca saem da MESMA leitura, feita do mesmo jeito
    // que o agente lê (arquivo ilegível, ou qualquer coisa que não seja um arquivo comum no
    // lugar dele, não libera nada; o formulário mostra o padrão só como ponto de partida).
    const { salvo, emVigor, ilegivel, marca } = await readPermissions(file);
    const sugestoes = (await Promise.all(SUGGESTED.map(async name => {
      const path = join(home, name);
      return await stat(path).then((info) => info.isDirectory(), () => false) ? { nome: name, caminho: path } : null;
    }))).filter(Boolean);
    // With an unreadable file the agent releases nothing: the summary says so, and the
    // form shows the default only as a starting point to save again.
    return { salvo, emVigor: { ...emVigor, pastas: emVigor.pastas && [...emVigor.pastas] }, ilegivel, sugestoes, pastaPessoal: home, marca };
  }

  // Em que ponto da chegada o dono está: sem vínculo, vinculado, e se já passou pelos primeiros
  // passos. Só sim/não saem daqui: a chave do vínculo nunca vai para a tela.
  const verificarConexao = consultaDoPainel(statePath);
  // A página recebe apenas uma marca aleatória desta janela, sem identificador de conta ou chave.
  const lerVinculo = estadoDoVinculo();

  let tentativaAutomatica;
  async function situacao(comAba = false) {
    let vinculo = null;
    try {
      vinculo = JSON.parse(await readFile(join(statePath, "vinculo.json"), "utf8"));
    } catch (erro) {
      // Um arquivo temporariamente ocupado não representa desvinculação.
      if (["EBUSY","EAGAIN","EMFILE","ENFILE","EPERM","EACCES"].includes(erro.code)) throw erro;
    }
    const identidade = lerVinculo(vinculo);
    const CACHE_PID_MS = 10_000;
    const cachePid = (situacao._agentePid ??= new Map());
    let agente = false;
    let pid = null;
    try {
      const lido = Number((await readFile(join(statePath, "agente.pid"), "utf8")).trim());
      if (Number.isSafeInteger(lido) && lido > 1) {
        pid = lido;
        process.kill(pid, 0);
        agente = true;
      }
    } catch (error) {
      // Sem permissão para sinalizar: o processo existe.
      agente = error?.code === "EPERM";
    }
    if (!agente && pid !== null) cachePid.delete(pid);
    if (agente && pid !== null) {
      const agora = Date.now();
      const entrada = cachePid.get(pid);
      if (entrada && agora >= entrada.em && agora - entrada.em < CACHE_PID_MS) {
        agente = entrada.agente;
      } else {
        const consultar = typeof camada !== "undefined" ? camada?.linhaDeComandoDoPid : undefined;
        if (typeof consultar === "function") {
          let args = [];
          try {
            args = await consultar(pid);
          } catch {
            args = [];
          }
          const limpos = Array.isArray(args) ? args.filter((a) => typeof a === "string" && a.length > 0) : [];
          if (limpos.length === 1 && / /.test(limpos[0])) {
            // macOS: o ps dá a linha inteira num item só (com espaços em «Application Support»).
            // Não dá para dividir em argumentos sem inventar limites: procura o node seguido do
            // desktop.mjs e recusa as aberturas que não são o agente.
            const linha = limpos[0];
            agente = /(?:^|\/)node(?:js)? .*\/desktop\.mjs(?: |$)/.test(linha) &&
              !/ --(?:permissoes|desvincular|version)(?: |$)/.test(linha);
          } else if (limpos.length > 0) {
            agente = /(?:^|[\\/])node(?:js)?(?:\.exe)?$/i.test(limpos[0]) &&
              limpos.slice(1).some((a) => /(?:^|[\\/])desktop\.mjs$/i.test(a)) &&
              !limpos.includes("--permissoes") &&
              !limpos.includes("--desvincular") &&
              !limpos.includes("--version");
          }
        }
        if (cachePid.size > 64) cachePid.clear();
        cachePid.set(pid, { agente, em: Date.now() });
      }
    }
    const ultimaChamadaConcluida = await lerChamadaConcluida(statePath);
    const primeirosPassos = !(await stat(join(statePath, PRIMEIROS_PASSOS_FEITOS)).then(() => true, () => false));
    return {
      ...identidade,
      ...(windows && comAba && { ligarNaAba:true, etapaAba:aba.estado(agente && identidade.codigoVinculo ? vinculo : null) }),
      agente,
      ultimaChamadaConcluida,
      primeirosPassos,
      acessoEscolhido: await acessoDaInstalacao({ statePath, file, primeirosPassos, ultimaChamadaConcluida }),
      ...await progressoInicial(),
    };
  }
  async function resultadoDoPedido(arquivo, id) {
    if (id) {
      try {
        const result = JSON.parse(await readFile(join(statePath, arquivo), "utf8"));
        if (result && result.id === id && typeof result.estado === "string") {
          const resposta = { estado: result.estado, mensagem: String(result.mensagem ?? "") };
          // Conectar o navegador: só marcas fixas e o código de 6 números chegam à tela.
          if (typeof result.codigo === "string" && /^\d{3} \d{3}$/.test(result.codigo)) resposta.codigo = result.codigo;
          if (result.acao === "reabrir_loja") resposta.acao = result.acao;
          if (["instalar", "pausada", "localizar"].includes(result.fase)) resposta.fase = result.fase;
          if (result.atualizarExtensao === true) resposta.atualizarExtensao = true;
          if (result.modo === "loja") resposta.modo = "loja";
          return resposta;
        }
      } catch {}
    }
    return { estado: "em_andamento" };
  }

  async function progressoInicial() {
    const ler = async arquivo => {
      try { return JSON.parse(await readFile(join(statePath, arquivo), "utf8")); }
      catch { return null; }
    };
    const navegador = await ler(RESULTADO_CONECTAR_NAVEGADOR);
    return navegador?.atualizarExtensao === true ? { progressoInicial: { atualizarExtensao: true } } : {};
  }

  const send = (res, status, type, body, extra = {}) =>
    res.writeHead(status, { ...HEADERS, "Content-Type": type, ...extra }).end(body);
  const json = (res, status, value) => send(res, status, "application/json; charset=utf-8", JSON.stringify(value));

  const saida = "Feche esta janela e abra o TCF Raio pelo " + (plataforma === "win32" ? "atalho da área de trabalho." : "menu de aplicativos.");
  function telaDaJanela(res, html, headers, status = 200) {
    return send(res, status, "text/html; charset=utf-8", html.replaceAll("<!--saida-->", saida), { ...headers, "Referrer-Policy": "same-origin" });
  }

  const checked = new WeakMap();
  const checking = new WeakMap();
  let confirmandoTeste = null, falhasDeConfirmacao = 0;
  let tentativaManual = null, testeAte = 0, autorizacaoAte = 0;
  const prazoOficial = 10 * 60_000;
  function encerrarTeste(id) {
    if (tentativaManual === id) {
      tentativaManual = null;
      testeAte = 0;
    }
  }
  let aberturaOficial = false, ultimaAbertura = -Infinity;
  // A leitura pode terminar fora de ordem. Só as escritas disputam a fila
  // desta janela, e uma falha não envenena a preparação seguinte.
  let gravacaoManual = Promise.resolve();
  function gravarTesteAtual(id, tarefa) {
    const escrita = gravacaoManual.then(() => tentativaManual === id && prepararTeste(statePath, id, tarefa));
    gravacaoManual = escrita.catch(() => {});
    return escrita;
  }
  let ultimoTesteChrome = null;
  const resultadoNavegador = id => resultadoDoPedido(id === ultimoTesteChrome ? RESULTADO_TESTE_EXTENSAO : RESULTADO_CONECTAR_NAVEGADOR, id);
  let navegadorSolicitado = null, vinculoSolicitado = false, ultimaPartidaAgente = 0, atividade = 0, operacoes = 0, saiu = false;
  // Cada carregamento da tela tem um identificador; depois de «saindo», pedidos atrasados daquela
  // tela não renovam mais a trava (um recarregamento tem identificador novo e renova normalmente).
  // Cada janela da tela (id guardado na própria aba) e cada carregamento dela (geração que sobe a
  // cada recarga): pedidos e avisos de uma geração anterior nunca mexem na atual.
  const janelas = new Map();
  const instancia = (req) => {
    const m = /^([a-f0-9]{32}):([0-9]{1,9})$/.exec(String(req.headers["x-tcf-instancia"] ?? ""));
    return m ? { janela: m[1], geracao: Number(m[2]) } : null;
  };
  const superada = (id) => {
    const atual = id && janelas.get(id.janela);
    return atual && (id.geracao < atual.geracao || (id.geracao === atual.geracao && !atual.ativa));
  };
  const algumaAtiva = () => {
    const agora = Date.now();
    for (const j of janelas.values()) if (j.ativa && agora - j.visto < 10_000) return true;
    return false;
  };
  const adiarTeto = () => { if (!closing) absolute = setTimeout(() => verificarInatividade(true).catch(adiarTeto), 250); };
  async function verificarInatividade(teto = false) {
    const vez = atividade;
    const pedidoNavegador = navegadorSolicitado;
    const estado = await situacao();
    let navegadorId = navegadorSolicitado;
    if (!navegadorId) {
      // Uma reabertura também pode estar acompanhando uma operação iniciada antes.
      for (const arquivo of [PEDIDO_CONECTAR_NAVEGADOR, RESULTADO_CONECTAR_NAVEGADOR]) {
        try { navegadorId = JSON.parse(await readFile(join(statePath, arquivo), "utf8"))?.id; } catch {}
        if (typeof navegadorId === "string" && ID_PEDIDO.test(navegadorId)) break;
        navegadorId = null;
      }
    }
    const navegador = navegadorId ? await resultadoNavegador(navegadorId) : null;
    const instalacao = await estadoDoNavegador();
    if (closing || (!teto && vez !== atividade)) return;
    // Sondagens não renovam o teto, mas uma operação criada durante estas leituras
    // exige outra fotografia: o resultado antigo não descreve o pedido novo.
    if (teto && pedidoNavegador !== navegadorSolicitado) return adiarTeto();
    // Timers de uma janela em segundo plano podem ser suspensos pelo sistema.
    // Operações preservam a trava; esperas pelo cliente preservam a tela até ele sair.
    // O teto não se renova; depois dele, operações adiam a saída até terminarem.
    // Uma aba suspensa não envia sondagens. A espera humana é limitada e cessa ao sair.
    const agora = performance.now();
    if (tentativaManual && agora >= testeAte) encerrarTeste(tentativaManual);
    if (entered && !saiu && (aberturaOficial || tentativaManual || agora < autorizacaoAte))
      return teto ? adiarTeto() : touch();
    if (operacoes || OPERACAO_EM_CURSO.has(navegador?.estado) ||
        ["baixando", "verificando", "extraindo"].includes(instalacao?.fase)) return teto ? adiarTeto() : touch();
    // Primeiros passos por terminar e a tela ainda viva: a janela não some no meio do caminho
    // (a pessoa ficava com o site mandando olhar uma janela que tinha fechado). Confere de novo em 1 min.
    // Computador fora da conta (inclusive depois de uma recusa, como «limite de computadores»): a janela à vista é o
    // único lugar que diz o que fazer. O teto a fechava aos 30 min e o site ficava em «Confirme no computador» sem
    // janela nenhuma (VM Ubuntu, 16/12/2026).
    if (teto && entered && !saiu && (!estado.vinculado || estado.primeirosPassos) &&
        [...janelas.values()].some(j => j.ativa && Date.now() - j.visto < 180_000)) {
      if (!closing) absolute = setTimeout(() => verificarInatividade(true).catch(adiarTeto), 60_000);
      return;
    }
    if (teto) return close();
    if (entered && !saiu && (ESPERA_CLIENTE.has(navegador?.estado) || instalacao?.fase === "falhou" ||
        (estado.primeirosPassos && navegador?.estado === "conectado") ||
        (vinculoSolicitado && !estado.vinculado) || estado.pendente || estado.confirmandoVinculo || estado.renovarCodigo)) return touch();
    close();
  }
  const touch = () => {
    if (closing) return;
    atividade++;
    clearTimeout(idle);
    idle = setTimeout(verificarInatividade, idleMs);
    renew();
  };
  const leiturasReservadas = new Map();
  const server = createServer(async (req, res) => {
    let operacao = false, leitura = null, reservada = false;
    const liberarOperacao = () => {
      if (operacao) { operacao = false; operacoes--; }
    };
    const reservarLeitura = () => {
      if (reservada) return;
      reservada = true;
      leiturasReservadas.set(leitura, (leiturasReservadas.get(leitura) ?? 0) + 1);
    };
    const aoDesconectar = () => {
      if (!res.writableEnded) reservarLeitura();
      liberarOperacao();
    };
    try {
      if (closing || req.socket.destroyed) return res.destroy();
      if (req.headers.host !== new URL(origin).host) return send(res, 403, "text/plain", "Pedido recusado.");
      const url = new URL(req.url, origin);
      // Documento público completo: o navegador pode pintar o título e a marca
      // mesmo enquanto a prova de outra conexão ainda está pendente.
      if (req.method === "HEAD" && url.pathname === "/abrir") {
        // Só esta sondagem pública admite a origem opaca. O resumo permite à página
        // distinguir este servidor de outro que passou a escutar na mesma porta.
        const publica = plataforma === "win32" && req.headers.origin === "null" && entry;
        return send(res, 204, "text/plain", "", publica ? {
          "Access-Control-Allow-Origin": "null", "Access-Control-Expose-Headers": "ETag", Vary: "Origin",
          ETag: '"' + createHash("sha256").update(entry).digest("hex") + '"',
        } : {});
      }
      if (plataforma === "win32" && req.method === "GET" && url.pathname === "/abrir") {
        return telaDaJanela(res, ABERTURA_WINDOWS + "<script>" + scriptWindows + "</script></html>", headersWindows);
      }
      if (req.method === "POST" && url.pathname === "/api/entrada" && req.headers.origin === origin &&
          (confere(req.headers["x-tcf-entrada"], entry) || confere(req.headers["x-tcf-retomada"], retomadaDaAbertura))) {
        touch();
        operacao = true;
        operacoes++;
        res.once("close", liberarOperacao);
      }
      // Só o "sim" fica guardado na conexão: uma prova que falhou (sistema lento, por exemplo)
      // é refeita no próximo pedido, e recarregar a página resolve.
      if (!checked.get(req.socket)) {
        // Pedidos HTTP simultâneos no MESMO socket esperam a mesma prova. Nenhuma
        // porta/endereço serve de chave e um resultado negativo não fica guardado.
        let prova = checking.get(req.socket);
        if (!prova) {
          prova = Promise.resolve().then(() => provarConexao(req.socket)).catch(() => false).finally(() => checking.delete(req.socket));
          checking.set(req.socket, prova);
        }
        if ((await prova) === true && !closing && !req.socket.destroyed) checked.set(req.socket, true);
      }
      if (closing || req.socket.destroyed) return res.destroy();
      if (!checked.get(req.socket))
        return telaDaJanela(res, REFUSED, { "Content-Security-Policy": "default-src 'none'; style-src " + ESTILO_RECUPERACAO + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }, 403);
      if (req.method === "HEAD" && url.pathname === "/pronto") return send(res, 204, "text/plain", "");
      if (req.method === "POST" && url.pathname === "/api/entrada") {
        const chave = req.headers["x-tcf-retomada"];
        if (plataforma !== "win32" || req.headers.origin !== origin || typeof chave !== "string" || !/^[a-f0-9]{48}$/.test(chave))
          return json(res, 403, {});
        if (confere(req.headers["x-tcf-entrada"], entry)) {
          consumirEntrada();
          retomadaDaAbertura = chave;
        } else if (!confere(chave, retomadaDaAbertura)) return json(res, 409, {});
        // Só a mesma aba pode repetir a entrega se a primeira resposta se perdeu.
        res.once("finish", () => tempos.marco("primeiroHtml"));
        const fragmento = vidro ? await painelVidroWindows(session) : painelComSessao(FRAGMENTO_WINDOWS, session);
        return send(res, 200, "text/html; charset=utf-8", fragmento);
      }
      if (vidro && req.method === "GET") {
        if (url.pathname === "/previa/vidro.css") return send(res, 200, "text/css; charset=utf-8", VIDRO_CSS);
        if (url.pathname === "/previa/vidro.js") return send(res, 200, "text/javascript; charset=utf-8", jsVidro);
        if (url.pathname === "/permissoes.css") return send(res, 200, "text/css; charset=utf-8", CSS_ABERTURA + "\n" + BASE_PREVIA);
        if (url.pathname === "/permissoes.js") return send(res, 200, "text/javascript; charset=utf-8", script);
        if (url.pathname === "/previa/lente.png" || url.pathname === "/previa/lente.svg") {
          const svg = url.pathname.endsWith(".svg");
          const mapa = svg ? mapaDaLente(url.searchParams) : mapaPng(url.searchParams);
          if (!mapa) return send(res, 404, "text/plain; charset=utf-8", "");
          return send(res, 200, svg ? "image/svg+xml" : "image/png", mapa, {
            "Cache-Control": "private, max-age=86400",
            ...(svg ? { "Content-Security-Policy": "default-src 'none'; style-src " + hashCsp(ESTILO_MAPA_SVG) } : {}),
          });
        }
      }
      const asset = req.method === "GET" && ASSETS[url.pathname];
      if (asset) return send(res, 200, asset.type, asset.body);
      if (req.method === "GET" && url.pathname === "/logo.png") {
        const image = await readFile(logo).catch(() => null);
        return image ? send(res, 200, "image/png", image) : send(res, 404, "text/plain; charset=utf-8", "");
      }
      if (req.method === "GET" && url.pathname === "/geist.woff2") {
        let font = null;
        for (const file of fontFiles(logo)) if (!font) font = await readFile(file).catch(() => null);
        return font ? send(res, 200, "font/woff2", font, { "Cache-Control": "max-age=86400" }) : send(res, 404, "text/plain; charset=utf-8", "");
      }
      // A página em si não tem segredo. O código de entrada vale uma vez e só ele faz a
      // página sair com o segredo da sessão; aberta de outro jeito, ela não consegue nada.
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/entrar")) {
        if (url.pathname !== "/entrar" || !confere(url.searchParams.get("t"), entry))
          return telaDaJanela(res, RECUPERAR, RECUPERAR_HEADERS);
        consumirEntrada();
        res.once("finish", () => tempos.marco("primeiroHtml"));
        if (windows) {
          const painel = vidro ? await painelVidroWindows(session) : painelComSessao(FRAGMENTO_WINDOWS, session);
          const html = ABERTURA_WINDOWS + painel.replace("</html>", () => "<script>" + scriptWindows + "</script></html>");
          return telaDaJanela(res, html, headersWindows);
        }
        return telaDaJanela(res, (vidro ? ABERTURA_VIDRO : ABERTURA_EXTERNA) + painelComSessao(mac ? PAINEL_MAC : PAINEL, session), HEADERS);
      }
      if (req.method === "POST" && url.pathname === "/api/retomar") {
        if (req.headers.origin !== origin || !confere(req.headers["x-tcf-sessao"], session)) return json(res, 403, {});
        return json(res, 200, { entrada: novaEntrada() });
      }
      // Tudo o que lê ou grava permissões exige o segredo da sessão no cabeçalho próprio.
      if (!same(String(req.headers["x-tcf-sessao"] ?? ""), session)) return json(res, 403, { erro: saida });
      const renovar = () => {
        const id = instancia(req);
        if (id) {
          if (superada(id)) return;
          if (janelas.size > 100) janelas.clear();
          janelas.set(id.janela, { geracao: id.geracao, ativa: true, visto: Date.now() });
        }
        saiu = false;
        touch();
      };
      if (req.method === "GET") {
        if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
        if (previa && vidro && url.pathname === "/previa/fundo.png") {
          const foto = env.TCF_RAIO_PREVIA_FUNDO && await readFile(env.TCF_RAIO_PREVIA_FUNDO).catch(() => null);
          return foto ? send(res, 200, "image/png", foto) : json(res, 404, { erro: "Não encontrado." });
        }
        if (vidro && url.pathname === "/previa/computador") {
          const estado = await situacao();
          return json(res, 200, { nome: hostname().slice(0, 80), sistema: { linux: "Linux", win32: "Windows", darwin: "macOS" }[plataforma],
            vinculado: estado.vinculado === true, agente: estado.agente === true, painel: SITE + "/painel" });
        }
        if (!["/api/permissoes", "/api/estado", "/api/vivo", "/api/navegador", "/api/conectar-navegador"].includes(url.pathname))
          return json(res, 404, { erro: "Não encontrado." });
        renovar();
        // Uma leitura da abertura pode continuar no kernel após o prazo do cliente.
        // A reserva impede retries sobrepostos, inclusive se o transporte ignorou o abort.
        if (leiturasReservadas.has(url.pathname)) return json(res, 503, { erro: "Leitura em andamento. Tente de novo." });
        leitura = url.pathname;
        if (req.headers["x-tcf-abertura"] === "1") reservarLeitura();
        res.once("close", aoDesconectar);
      }
      if (!superada(instancia(req)) && (req.method === "GET" || (req.method === "POST" && req.headers.origin === origin))) {
        operacao = true;
        operacoes++;
      }
      // Only a request that is valid as a whole keeps the page open.
      if (req.method === "GET") {
        if (url.pathname === "/api/vivo") {
          // Só a própria tela mantém a tela aberta.
          return json(res, 200, { ok: true, ...((await verificarConexao.invalidada()) && { limparConsulta: true }), marca: req.headers["x-tcf-abertura"] === "1" ? undefined : await mark() });
        }
        if (url.pathname === "/api/estado") {
          let estado = await situacao(true);
          // Só a UI local autenticada prepara a escuta, uma vez por convite.
          // Voltar, falhar ou expirar nunca dispara uma nova tentativa silenciosa.
          if (windows && estado.agente && estado.codigoVinculo && !estado.contaVinculo &&
              !estado.etapaAba && tentativaAutomatica !== estado.codigoVinculo) {
            tentativaAutomatica = estado.codigoVinculo;
            if (await aba.abrir()) estado = await situacao(true);
          }
          estado.computador = hostname().slice(0, 80);
          res.once("finish", () => tempos.marco("primeiroEstado"));
          return json(res, 200, estado);
        }
        if (url.pathname === "/api/navegador") {
          return json(res, 200, (await estadoDoNavegador()) ?? { fase: null });
        }
        if (url.pathname === "/api/conectar-navegador") {
          return json(res, 200, await resultadoNavegador(url.searchParams.get("id") ?? ""));
        }
        return json(res, 200, await view());
      }
      if (req.method !== "POST" || req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
      if (!["/api/verificar-conexao", "/api/teste-manual", "/api/fechar", "/api/saindo", "/api/permissoes", "/api/plugin-oficial", "/api/copiar-oficial", "/api/conectar-navegador", "/api/conectar-navegador/cancelar", "/api/vincular", "/api/vinculo/ligar", "/api/vinculo/aba", "/api/vinculo/voltar", "/api/vinculo/renovar", "/api/vinculo/decidir", "/api/primeiros-passos", "/api/acesso-escolhido", "/api/navegador/tentar"].includes(url.pathname))
        return json(res, 404, { erro: "Não encontrado." });
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return json(res, 413, { erro: "Pedido grande demais." });
        chunks.push(chunk);
      }
      if (url.pathname === "/api/navegador/tentar") {
        // O corpo não escolhe o arquivo: o script é o da pasta do programa, e só quando a fase é falhou.
        const estado = await estadoDoNavegador();
        if (estado?.fase !== "falhou") return json(res, 409, { erro: "O navegador não está para baixar de novo." });
        const ok = pedirDeNovo(programaDir) === true;
        renovar();
        if (!ok) return json(res, 500, { erro: "Não deu para baixar o navegador" });
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/plugin-oficial" || url.pathname === "/api/copiar-oficial") {
        if (url.search || Buffer.concat(chunks).toString("utf8") !== "{}")
          return json(res, 400, { erro: "Pedido inválido." });
        if (url.pathname === "/api/copiar-oficial") {
          const estado = await situacao();
          if (!estado.vinculado || !estado.acessoEscolhido || closing || superada(instancia(req)))
            return json(res, 409, { erro: "Confira o vínculo e o acesso aos arquivos." });
          autorizacaoAte = performance.now() + prazoOficial;
          renovar();
          return json(res, 200, { ok: true });
        }
        // A tela nunca fornece a URL. A trava cobre também duas abas e recargas.
        if (aberturaOficial || performance.now() - ultimaAbertura < 8000)
          return json(res, 409, { erro: "Confira o navegador ou copie o link." });
        if (superada(instancia(req))) return json(res, 409, { erro: "Janela encerrada." });
        renovar();
        aberturaOficial = true;
        try {
          const estado = await situacao();
          if (!estado.vinculado || !estado.acessoEscolhido || closing || superada(instancia(req)))
            return json(res, 409, { erro: "Confira o vínculo e escolha o acesso aos arquivos." });
          let timer;
          try {
            const abriu = await Promise.race([
              camada.abrirEndereco(PLUGIN_OFICIAL, { confirmarPartida: true }),
              new Promise(resolve => { timer = setTimeout(() => resolve(null), prazoAberturaMs); }),
            ]);
            if (abriu === null) {
              ultimaAbertura = performance.now();
              return json(res, 504, { erro: "A abertura demorou. Confira se a aba apareceu antes de tentar novamente." });
            }
            if (abriu === false) return json(res, 503, { erro: "O sistema não iniciou a abertura do link." });
          } finally { clearTimeout(timer); }
          ultimaAbertura = performance.now();
          autorizacaoAte = ultimaAbertura + prazoOficial;
          return json(res, 200, { solicitado: true });
        } catch {
          return json(res, 503, { erro: "Não foi possível abrir o navegador. Copie o link." });
        } finally {
          aberturaOficial = false;
        }
      }
      if (url.pathname === "/api/verificar-conexao") {
        if (url.search || Buffer.concat(chunks).toString("utf8") !== "{}")
          return json(res, 400, { erro: "Pedido inválido." });
        const janela = instancia(req);
        const ativa = tentativaManual ? null : await verificarConexao(() => tentativaManual || closing || res.destroyed || signal?.aborted || superada(janela));
        return json(res, 200, { ativa });
      }
      if (url.pathname === "/api/teste-manual") {
        const entrada = lerJson(Buffer.concat(chunks));
        const invalida = () => closing || res.destroyed || signal?.aborted || superada(instancia(req));
        if (invalida()) return json(res, 409, { erro: "Janela encerrada." });
        if (url.search || !objetoSimples(entrada) || !["iniciar", "conferir", "sair"].includes(entrada.acao) ||
            Object.keys(entrada).length !== (entrada.acao === "iniciar" ? 1 : 2))
          return json(res, 400, { erro: "Pedido inválido." });
        if (entrada.acao === "iniciar") {
          renovar();
          const estado = await situacao();
          if (!estado.vinculado || !estado.acessoEscolhido)
            return json(res, 409, { erro: "Confira o vínculo e o acesso aos arquivos." });
          const id = randomUUID();
          if (invalida()) return json(res, 409, { erro: "Janela encerrada." });
          tentativaManual = id;
          falhasDeConfirmacao = 0;
          testeAte = performance.now() + prazoOficial;
          autorizacaoAte = 0;
          let pronto = false;
          try {
            const teste = novoTesteOficial((await view()).emVigor.pastas, home);
            if (!teste) return json(res, 409, { erro: "Nenhuma pasta disponível. Confira o acesso na aba Arquivos antes de testar." });
            if (invalida() || !await gravarTesteAtual(id, teste.tarefa) || tentativaManual !== id || invalida())
              return json(res, 409, { erro: "Confira o vínculo e tente novamente." });
            pronto = true;
            return json(res, 200, { id, pedido: teste.pedido });
          } finally {
            if (!pronto) encerrarTeste(id);
          }
        }
        if (!tentativaManual || entrada?.id !== tentativaManual) return json(res, 409, { erro: "Teste encerrado." });
        renovar();
        if (entrada.acao === "sair") {
          encerrarTeste(entrada.id);
          return json(res, 200, { ok: true });
        }
        if (performance.now() >= testeAte) {
          encerrarTeste(entrada.id);
          return json(res, 409, { erro: "Teste expirado." });
        }
        const id = entrada.id;
        const cancelada = () => invalida() || tentativaManual !== id || performance.now() >= testeAte;
        const prova = await estadoDaProva(statePath, id);
        const encerrar = dados => {
          encerrarTeste(id);
          return json(res, 200, { id, ok: false, ...dados });
        };
        if (cancelada() || prova.encerrada) {
          if (prova.encerrada) encerrarTeste(id);
          return json(res, 409, { erro: "Confira o computador e prepare um novo teste." });
        }
        if (prova.temporaria) return json(res, 200, { id, ok: false, temporaria: true });
        if (prova.incompativel || prova.formato) return encerrar(prova);
        if (!prova.origem) return json(res, 200, { id, ok: false });
        if (confirmandoTeste === id) return json(res, 200, { id, ok: false, autorizacao: null });
        confirmandoTeste = id;
        try {
          const ativa = await (confirmarArquivos ?? verificarConexao)(cancelada, prova.origem);
          if (cancelada()) return json(res, 409, { erro: "Teste encerrado." });
          if (ativa === false) return encerrar({ autorizacao: false });
          if (ativa === "recusada") return encerrar({ recusada: true });
          if (ativa === "incompativel") return encerrar({ incompativel: true });
          const final = await estadoDaProva(statePath, id);
          if (cancelada() || (!final.temporaria && final.origem !== prova.origem)) {
            encerrarTeste(id);
            return json(res, 409, { erro: "Teste encerrado ou vínculo alterado." });
          }
          if (!final.temporaria && ativa === true) return json(res, 200, { id, ok: true });
          if (++falhasDeConfirmacao >= 4) return encerrar({ semResposta: true });
          return json(res, 200, { id, ok: false, autorizacao: null, ...(final.temporaria ? { temporaria: true } : {}) });
        } finally {
          if (confirmandoTeste === id) confirmandoTeste = null;
        }
      }
      if (url.pathname === "/api/fechar") {
        json(res, 200, { ok: true });
        return close();
      }
      if (url.pathname === "/api/saindo") {
        // A janela foi fechada pelo X do sistema (ou recarregada): em vez de prender o
        // navegador por todo o tempo de inatividade, confere em 1,5 s. Recarregar volta a
        // tocar o temporizador antes disso; trabalho em andamento continua segurando a trava.
        json(res, 200, { ok: true });
        // Uma entrada emitida ou consumida por outra sessão já assumiu a janela.
        if (entry || !confere(req.headers["x-tcf-sessao"], session)) return;
        const id = instancia(req);
        if (id) {
          const atual = janelas.get(id.janela);
          // Aviso atrasado de um carregamento anterior desta janela: ignorado.
          if (atual && id.geracao < atual.geracao) return;
          if (janelas.size > 100) janelas.clear();
          janelas.set(id.janela, { geracao: id.geracao, ativa: false, visto: Date.now() });
        }
        // Outra janela ainda aberta (vista há menos de 10 s): o prazo normal continua valendo.
        if (algumaAtiva()) return;
        saiu = true;
        encerrarTeste(tentativaManual);
        autorizacaoAte = 0;
        clearTimeout(idle);
        idle = setTimeout(verificarInatividade, 1500);
        return;
      }
      if (url.pathname === "/api/conectar-navegador/cancelar") {
        // Desistir da espera (a instalação pela loja pode levar minutos): só `{ id }` do pedido em curso.
        const dado = lerJson(Buffer.concat(chunks));
        if (!objetoSimples(dado) || Object.keys(dado).length !== 1 || typeof dado.id !== "string" || !ID_PEDIDO.test(dado.id)) return json(res, 400, { erro: "Dados inválidos." });
        await gravarJsonAtomico(join(statePath, CANCELAR_CONECTAR_NAVEGADOR), { id: dado.id });
        renovar();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/conectar-navegador") {
        const modo = modoNavegador(Buffer.concat(chunks), windows);
        if (modo === false) return json(res, 400, { erro: "Dados inválidos." });
        const estado = await situacao();
        if (!estado.vinculado) return json(res, 409, { erro: "Vincule o computador primeiro." });
        if (modo === "teste" && (!estado.acessoEscolhido || !estado.agente))
          return json(res, 409, { erro: "Abra o TCF Raio e conclua a escolha de acesso." });
        const id = randomUUID();
        await gravarJsonAtomico(join(statePath, PEDIDO_CONECTAR_NAVEGADOR), {
          id, ...(modo ? { modo } : {}), data: new Date().toISOString(),
        });
        if (modo === "teste") ultimoTesteChrome = id;
        navegadorSolicitado = id;
        renovar();
        return json(res, 200, { id });
      }
      if (url.pathname === "/api/vinculo/decidir") {
        let input, vinculo;
        try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        if (!input || !["allow", "cancel"].includes(input.action)) return json(res, 400, { erro: "Dados inválidos." });
        try { vinculo = JSON.parse(await readFile(join(statePath, "vinculo.json"), "utf8")); } catch {}
        if (!vinculo?.verification || vinculo.pairState === "confirming" || !(Number(vinculo.expires) > Date.now()) || !validPairingClaim(vinculo.claim) || input.claim !== vinculo.claim.id)
          return json(res, 409, { erro: "Este pedido mudou. Confira a conta novamente." });
        await gravarJsonAtomico(join(statePath, PEDIDO_DECISAO_VINCULO), { device: vinculo.device, claim: input.claim, action: input.action });
        renovar();
        return json(res, 200, { ok: true });
      }
      if (windows && url.pathname === "/api/vinculo/voltar") {
        let id;
        try { id = JSON.parse(Buffer.concat(chunks).toString("utf8")).id; } catch {}
        const estado = await situacao(true);
        if (!id || id !== estado.etapaAba?.id) return json(res,409,{erro:"A tentativa mudou."});
        aba.parar();
        return json(res,200,{ ok:true });
      }
      if (windows && url.pathname === "/api/vinculo/aba") {
        const estado = await situacao(true);
        if (estado.agente && estado.codigoVinculo && !estado.contaVinculo && !estado.confirmandoVinculo) {
          if (estado.etapaAba && estado.etapaAba.fase !== "expirada")
            return json(res,200,{ etapaAba:estado.etapaAba });
          if (await aba.abrir()) {
            const fresco = await situacao(true);
            if (fresco.etapaAba && fresco.codigoVinculo === estado.codigoVinculo)
              return json(res,200,{ etapaAba:fresco.etapaAba });
            aba.parar();
          }
        }
        return json(res, 409, { erro: "Não foi possível preparar a aba. Tente novamente ou use Outro jeito de ligar." });
      }
      if (url.pathname === "/api/vincular" || url.pathname === "/api/vinculo/ligar" ||
          (windows && url.pathname === "/api/vinculo/renovar")) {
        if (windows) aba.parar();
        // O agente (que espera o vínculo) é quem abre o navegador: o endereço nunca vem da tela.
        const pedido = join(statePath, url.pathname === "/api/vincular" ? PEDIDO_VINCULAR : url.pathname === "/api/vinculo/renovar" ? "renovar-para-aba" : PEDIDO_LIGAR_COMPUTADOR);
        // O agente que espera o vínculo consome o pedido em ~1 s. Um pedido anterior ainda no disco depois de 5 s
        // quer dizer que ninguém atende: o PID gravado é de outro processo (o Windows reutiliza números).
        const orfao = await stat(pedido).then((info) => Date.now() - info.mtimeMs > 5000, () => false);
        await writeFile(pedido, "", { mode: 0o600 });
        vinculoSolicitado = true;
        renovar();
        const estado = await situacao();
        if (orfao && !estado.vinculado) estado.agente = false;
        let iniciando = false;
        if (!estado.agente) {
          const agora = Date.now();
          if (ultimaPartidaAgente && agora - ultimaPartidaAgente < 10_000) {
            iniciando = true;
          } else {
            let ok = false;
            try { ok = (await relancarAgente()) !== false; } catch {}
            if (ok) {
              ultimaPartidaAgente = agora;
              iniciando = true;
            }
          }
        }
        return json(res, 200, iniciando ? { ...estado, iniciando: true } : estado);
      }
      if (url.pathname === "/api/acesso-escolhido") {
        await writeFile(join(statePath, ACESSO_ESCOLHIDO), new Date().toISOString() + "\n", { mode: 0o600 });
        renovar();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/primeiros-passos") {
        autorizacaoAte = 0;
        await writeFile(join(statePath, PRIMEIROS_PASSOS_FEITOS), new Date().toISOString() + "\n", { mode: 0o600 });
        renovar();
        return json(res, 200, { ok: true });
      }
      if (url.pathname !== "/api/permissoes") return json(res, 404, { erro: "Não encontrado." });
      let input;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return json(res, 400, { erro: "Dados inválidos." });
      }
      let saved;
      try {
        saved = await savePermissions(file, input, { home, refused });
      } catch (error) {
        if (error instanceof PermissionError) return json(res, 400, { erro: error.message });
        throw error;
      }
      renovar();
      const after = await view();
      // O que ficou no disco não é o que esta tela gravou: algo mudou por fora no meio.
      if (after.ilegivel || JSON.stringify(after.salvo) !== JSON.stringify(saved)) after.fora = true;
      return json(res, 200, after);
    } catch {
      if (!res.headersSent) json(res, 500, { erro: "Falha ao atender. Tente de novo." });
      else if (!res.writableEnded) res.end();
    } finally {
      if (leitura) res.off?.("close", aoDesconectar);
      if (reservada) {
        const restantes = leiturasReservadas.get(leitura) - 1;
        if (restantes) leiturasReservadas.set(leitura, restantes);
        else leiturasReservadas.delete(leitura);
      }
      liberarOperacao();
    }
  });
  if (plataforma === "win32") {
    // O aviso de presença vem a cada 20 s. O padrão de 5 s descartava o socket
    // comprovado antes dele e cobrava outro PowerShell. A prova continua por socket.
    server.keepAliveTimeout = 60_000;
  }
  function close() {
    if (closing) return;
    closing = true;
    if (windows) aba.parar();
    clearTimeout(idle);
    clearTimeout(absolute);
    clearInterval(beat);
    signal?.removeEventListener("abort", close);
    auxiliar?.close();
    server.close(async () => {
      await auxiliar?.closed;
      await tempos.close();
      await lock.release();
      finish();
    });
    server.closeAllConnections?.();
  }
  try {
    await new Promise((done, fail) => {
      server.once("error", fail);
      server.listen(port, "127.0.0.1", done);
    });
  } catch (error) {
    clearInterval(beat);
    auxiliar?.close();
    await auxiliar?.closed;
    await tempos.close();
    await lock.release();
    throw error;
  }
  tempos.marco("servidorOuvindo");
  origin = "http://127.0.0.1:" + server.address().port;
  if (settleMs > 0) await sleep(settleMs);
  idle = setTimeout(verificarInatividade, idleMs);
  absolute = setTimeout(() => verificarInatividade(true).catch(adiarTeto), Math.min(maxLifetimeMs, MAX_LIFETIME_MS));
  signal?.addEventListener("abort", close, { once: true });
  // A stop asked while the page was still starting.
  if (signal?.aborted) close();
  // O Electron pode cair depois do POST de entrada. Revoga a sessão e a retomada
  // antes de entregar ao Edge outra entrada, com o documento e a CSP da janela comum.
  function entradaReserva() {
    if (closing) return null;
    // O instalador remove a marca só depois de substituir o programa.
    try { writeFileSync(marcaFalhaVidro(statePath), "", { flag: "wx", mode: 0o600 }); }
    catch (erro) { if (erro.code !== "EEXIST") console.warn("TCF Raio: falha ao registrar a reserva do vidro:", erro.code); }
    vidro = false;
    scriptWindows = SCRIPT_WINDOWS;
    headersWindows = WINDOWS_HEADERS;
    session = randomBytes(24).toString("hex");
    retomadaDaAbertura = null;
    return origin + novaEntrada();
  }
  return { url: origin + "/entrar?t=" + entry, origin, close, closed, electron, entradaReserva, get encerrando() { return closing; }, navegadorLancado:() => tempos.marco("navegadorLancado") };
}

// Pedido local do navegador opcional.
const ID_PEDIDO = /^[A-Za-z0-9-]{1,64}$/;
const lerJson = (corpo) => {
  try {
    return JSON.parse(corpo.toString("utf8"));
  } catch {
    return undefined;
  }
};
const objetoSimples = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function modoNavegador(corpo, windows) {
  if (!corpo.toString("utf8").trim()) return null;
  const dado = lerJson(corpo);
  if (!objetoSimples(dado)) return false;
  const chaves = Object.keys(dado);
  if (!chaves.length) return null;
  if (windows && chaves.length === 1 && dado.modo === "teste") return "teste";
  return chaves.length === 1 && dado.modo === "loja" ? "loja" : false;
}

const CABECALHO = `<!doctype html><html lang="pt-BR" translate="no"><meta charset="utf-8"><title>TCF Raio</title><meta name="google" content="notranslate"><meta name="viewport" content="width=device-width,initial-scale=1">`;
const CSS_ABERTURA = `html{background:#171717;color-scheme:dark}
[data-abertura],[data-falha-abertura]{position:fixed;inset:0;display:grid;align-content:center;justify-items:center;text-align:center;padding:1.2rem;background:#171717;color:#ececec;font:600 1.15rem/1.5 system-ui,sans-serif}
[data-abertura] p,[data-falha-abertura] p{margin:.5em 0}
[data-abertura] small{font-size:.9rem;color:#b4b4b4;animation:demora-abertura 0s 8s backwards}
[data-abertura] .inicial{animation:inicio-abertura 0s 8s forwards}
[data-abertura] .demorado{animation:demora-abertura 0s 90s backwards}
@keyframes inicio-abertura{to{display:none;visibility:hidden}}
@keyframes demora-abertura{from{visibility:hidden}to{visibility:visible}}
[data-abertura][hidden],[data-falha-abertura][hidden],.janela[hidden]{display:none}
body:has([data-falha-abertura]:not([hidden])) [data-abertura]{display:none}`;
const MARCA_ABERTURA = `<div data-abertura role="status"><svg width="52" height="52" viewBox="0 0 24 24" fill="#ffcb05" aria-hidden="true"><path d="M13 2.8L5 13.5h6l-1 7.7 8-10.7h-6z"/></svg><p class="inicial">Abrindo o TCF Raio…</p><small>Ainda abrindo… pode levar um pouco neste computador.</small><div class="demorado"><p>O TCF Raio está terminando de se preparar.</p><p data-saida><!--saida--></p></div></div>
<div data-falha-abertura hidden role="alert"><p>Não deu para abrir o TCF Raio.</p><p><!--saida--></p></div>
<noscript><div data-falha-abertura><p>Ative o JavaScript para abrir as Configurações.</p><p><!--saida--></p></div></noscript>`;
const ABERTURA_WINDOWS = CABECALHO + '<link rel="icon" href="/logo.png">' + "<style>" + CSS_ABERTURA + "</style>" + MARCA_ABERTURA;
const ABERTURA_EXTERNA = CABECALHO + '<link rel="icon" href="/logo.png"><link rel="stylesheet" href="/permissoes.css"><script src="/permissoes.js" defer></script>' + MARCA_ABERTURA;
const ABERTURA_VIDRO = ABERTURA_EXTERNA.replace('<script src="/permissoes.js"', '<link rel="stylesheet" href="/previa/vidro.css"><script src="/previa/vidro.js" defer></script><script src="/permissoes.js"');
const painelComSessao = (html, session) => html.replace("<!--sessao-->", '<meta name="tcf-sessao" content="' + session + '">');
const CARTAO_OFICIAL = `<div data-oficial>
        <p class="passo-num" data-oficial-etapa>3 de 3 · Conectar e testar</p>
        <p><strong data-oficial-computador></strong> · Arquivos sem extensão</p>
        <div data-oficial-guia>
          <p data-oficial-instrucao>Abra a ficha do raio amarelo e escolha <strong>Conectar</strong>.</p>
          <div class="passos-barra"><button type="button" class="principal" data-oficial-abrir>Abrir TCF Raio no ChatGPT</button>
            <button type="button" data-oficial-copiar>Copiar link</button></div>
          <button type="button" class="link" data-oficial-voltar>Já vim pelo plugin</button>
          <p data-oficial-aviso role="status" hidden></p>
          <details data-oficial-ajuda><summary>Não abriu ou já aparece conectado?</summary>
            <p>Se abriu em outra conta ou perfil, pare. Cole o link no perfil correto e confira o espaço do ChatGPT. Se já estiver conectado, verifique a autorização abaixo.</p>
            <code data-oficial-url>${PLUGIN_OFICIAL}</code>
            <p>Conta recriada e sem autorização? Reconecte o plugin oficial. Se necessário, desconecte só sua conexão individual e clique em Conectar. Preserve o plugin personalizado e o espaço de trabalho. Em caso de dúvida, pare.</p>
            <p>O plugin pode buscar e ler arquivos e, se você permitir, criar, editar e mover arquivos nas pastas liberadas. Ele não controla o navegador nem o terminal.</p>
          </details>
          <button type="button" data-oficial-verificar>Verificar autorização de arquivos</button>
          <p class="nota" data-oficial-consulta role="status" hidden></p>
          <button type="button" data-oficial-testar>Preparar teste de leitura</button>
        </div>
        <div data-oficial-pedido hidden>Confira o perfil, o raio amarelo e este computador. Use Testar no chat e envie o pedido uma vez.<p data-oficial-texto></p><button type="button" class="principal" data-oficial-copiar-teste>Copiar pedido</button></div>
        <button type="button" data-oficial-cancelar hidden>Cancelar teste</button>
        <button type="button" class="principal" data-oficial-concluir hidden>Concluir</button>
        <p class="nota" role="status" data-oficial-resultado>Conexão ainda não confirmada.</p>
      </div>`;

const PAGE = `<!--sessao-->
<span data-anuncio-abertura role="status"></span>
<div class="janela" hidden inert role="dialog" aria-label="Configurações do TCF Raio">
<nav aria-label="Seções">
  <div class="topo"><span class="marca"><img src="/logo.png" alt="" width="22" height="22">TCF Raio</span></div>
  <button type="button" data-aba="primeiros"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2.8L5 13.5h6l-1 7.700 8-10.700h-6z"/></svg><span>Primeiros passos</span></button>
  <button type="button" data-aba="geral"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/></svg><span>Geral</span></button>
  <button type="button" data-aba="conectar"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12.5a7.5 7.5 0 0 1-11.1 6.6L4 20l1-4.4A7.5 7.5 0 1 1 20 12.5z"/><path d="M9 11h6M9 14h4"/></svg><span>Conectar ao ChatGPT</span></button>
  <button type="button" data-aba="arquivos"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg><span>Arquivos</span></button>
  <button type="button" data-aba="terminal"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/></svg><span>Terminal</span></button>
  <button type="button" data-aba="navegador"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.5 3.9 5.5 3.9 9s-1.3 6.500-3.9 9c-2.6-2.500-3.9-5.500-3.9-9S9.400 5.500 12 3z"/></svg><span>Navegador</span></button>
  <button type="button" class="fechar" data-fechar><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg><span>Fechar</span></button>
</nav>
<main>
  <form data-form novalidate inert>
    <section data-painel="vincular" hidden>
      <h1>Bem-vindo ao TCF Raio</h1>
      <div class="chegada">
        <p class="selo">1 de 3 · Computador não vinculado</p>
        <h2 data-vinculo-titulo>Vincule este computador</h2>
        <p data-dispositivo></p>
        <p><button type="button" class="principal grande" data-ligar-computador>Ligar este computador</button></p>
        <div data-conta-vinculo hidden>
          <p data-conta-pergunta></p>
          <p><strong data-conta-conferencia></strong></p>
          <p><strong>Só permita se esta conta é sua.</strong></p>
          <p><button type="button" class="principal grande" data-permitir-vinculo>Permitir</button> <button type="button" data-cancelar-vinculo>Cancelar</button></p>
        </div>
        <p class="nota" data-codigo-vinculo hidden>Se o site pedir um código, é este: <strong data-codigo-valor></strong> <button type="button" class="link" data-copiar-vinculo>Copiar</button></p>
        <details class="reserva-vinculo" data-reserva-vinculo>
          <summary>Outro jeito de ligar</summary>
          <p><button type="button" class="link" data-vincular>Abrir no navegador</button></p>
        </details>
        <p class="nota" data-vincular-status role="status" hidden></p>
        <p class="nota" data-dica-vinculo>O link já leva o código. Entre no site com o <strong>mesmo e-mail</strong> da sua conta.</p>
      </div>
    </section>

    <section data-painel="primeiros" hidden>
      <h1>Primeiros passos</h1>
      <div class="acesso" data-acesso hidden>
        <p class="passo-num">2 de 3 · Acesso aos arquivos</p>
        <h2>O que o ChatGPT pode usar neste computador?</h2>
        <p class="subtitulo">Você decide agora e muda quando quiser, em <strong>Arquivos</strong>, no menu ao lado.</p>
        @MAC_ACESSO@
        <div class="acesso-ops" role="radiogroup" aria-label="O que o ChatGPT pode usar">
          <button type="button" class="acesso-op" role="radio" data-acesso-op="pastas" aria-checked="true"><span class="acesso-selo">Recomendado</span><strong>Só as pastas que eu marcar</strong><small>Ele vê e mexe só nelas. O resto do computador fica fora.</small></button>
          <button type="button" class="acesso-op" role="radio" data-acesso-op="tudo" aria-checked="false"><strong>O computador inteiro</strong><small>Tudo o que o seu usuário alcança. Para programar e automatizar.</small></button>
        </div>
        <div class="acesso-pastas" data-acesso-pastas>
          <p class="rotulo">Clique nas pastas que ele pode usar</p>
          <div class="acesso-chips"><span class="acesso-lista" data-acesso-chips></span><button type="button" class="acesso-outra" data-acesso-outra>+ Outra pasta…</button></div>
          <div class="nova" data-acesso-nova-caixa hidden><label for="acesso-nova">Outra pasta</label><div><input id="acesso-nova" data-acesso-nova autocomplete="off" spellcheck="false" placeholder="@PASTA_EXEMPLO@"><button type="button" data-acesso-adicionar>Adicionar</button></div></div>
          <p class="acesso-dica">Com pastas marcadas, o ChatGPT não roda comandos no terminal.</p>
        </div>
        <p class="erro" data-acesso-erro role="alert" hidden></p>
        <div class="passos-barra acesso-barra"><span class="acesso-dica" data-acesso-conta></span><button type="button" class="principal" data-acesso-continuar disabled>Continuar</button></div>
      </div>
      <div data-destino-oficial>${CARTAO_OFICIAL}</div>
      <p class="pular"><button type="button" class="link" data-pp-pular>Fazer isso depois</button></p>
    </section>

    <section data-painel="geral" hidden>
      <h1>Geral</h1>
      <p class="aviso" data-ilegivel hidden>O arquivo de permissões estava ilegível, então o TCF Raio ficou parado por segurança. Clique em <strong>Restaurar</strong>, ou mude qualquer opção, para ele voltar a funcionar.</p>
      <div class="linha fixa"><span><strong>Conectar ao ChatGPT</strong><small>O passo a passo para ligar o TCF Raio na sua conta do ChatGPT. Leva uns 2 minutos.</small></span><button type="button" data-ir="conectar">Ver o passo a passo</button></div>
      <div class="linha fixa"><span><strong>O que o TCF Raio pode fazer aqui</strong><small>Você decide. Cada mudança vale na hora e fica guardada só neste computador. Com o terminal ligado, o ChatGPT alcança tudo o que o seu usuário alcança, inclusive estas configurações. Com ele desligado, só o que você liberou aqui, desde que nada tenha ficado instalado ou rodando em segundo plano de quando ele estava ligado (veja Terminal). O ChatGPT fica sabendo quais pastas você liberou.</small></span></div>
      <p class="aviso" data-mudou-fora hidden>As configurações foram mudadas fora desta janela (por exemplo, por um comando rodado no terminal). Confira abaixo o que vale agora.</p>
      <div class="linha fixa coluna"><span><strong>Valendo agora</strong></span><ul data-resumo></ul></div>
      <div class="linha fixa"><span><strong>Voltar ao padrão</strong><small>Computador inteiro, podendo alterar, com terminal e navegador.</small></span><button type="button" data-padrao>Restaurar</button></div>
      <div class="linha fixa"><span><strong>Cortar o acesso por completo</strong><small>Revogue este computador no painel do TCF. As pastas internas do próprio TCF Raio (a chave deste computador e o programa) nunca são liberadas.</small></span></div>
    </section>

    <section data-painel="conectar" hidden>
      <h1>Conectar ao ChatGPT</h1>

      <div data-destino-oficial></div>
    </section>

    <section data-painel="arquivos" hidden>
      <h1>Arquivos</h1>
      @MAC_ARQUIVOS@
      <div class="linha"><label for="arquivos-escolha"><strong>Onde ele pode mexer</strong><small>No computador inteiro ou só nas pastas que você escolher.</small></label>
        <select id="arquivos-escolha" name="arquivos"><option value="tudo">O computador inteiro</option><option value="pastas">Só as pastas que eu escolher</option></select></div>
      <div class="pastas" data-pastas hidden>
        <p class="rotulo">Pastas liberadas</p>
        <ul data-lista></ul>
        <div data-sugestoes></div>
        <div class="nova"><label for="nova">Outra pasta</label><div><input id="nova" data-nova autocomplete="off" spellcheck="false" placeholder="@PASTA_EXEMPLO@"><button type="button" data-adicionar>Adicionar</button></div></div>
        <p class="nota" data-nota-pastas hidden>Adicione a primeira pasta. Até lá continua valendo o computador inteiro.</p>
        <p class="rotulo" data-nota-ultima hidden>Para tirar a última pasta, escolha «O computador inteiro» acima.</p>
      </div>
      <label class="linha"><span><strong>Somente leitura</strong><small>Ele vê e lê, mas não cria, não altera e não move nada pelas ferramentas de arquivo.</small></span><input type="checkbox" role="switch" name="somenteLeitura"></label>
      <div class="linha fixa"><details>
        <summary>O que gravar permite (detalhes)</summary>
        <small>Gravar numa pasta permite deixar arquivos que outros programas usam depois. Com o terminal desligado, o TCF Raio também não grava nos lugares que o computador ou um programa costumam rodar sozinhos: pastas ocultas (como .config, .vscode e .github), arquivos ocultos da pasta pessoal, arquivos de início do terminal (como .bashrc e .profile) em qualquer pasta, a pasta .git dos repositórios e arquivos marcados como executáveis. Por isso ele também não edita, com o terminal desligado, coisas como .github/workflows ou scripts executáveis de um projeto. Essa lista não cobre tudo: outros arquivos de um projeto (como package.json) podem rodar quando você usar o projeto. Para nada ser gravado, use Somente leitura.</small>
      </details></div>
    </section>

    <section data-painel="terminal" hidden>
      <h1>Terminal</h1>
      @MAC_TERMINAL@
      <label class="linha"><span><strong>Rodar comandos no terminal</strong><small>Serve para instalar programas, rodar scripts e automatizar tarefas.</small></span><input type="checkbox" role="switch" name="terminal"></label>
      <p class="nota" data-nota-terminal hidden>O terminal fica desligado enquanto os arquivos estiverem limitados (só algumas pastas ou somente leitura), porque um comando de terminal alcança o computador inteiro.</p>
      <div class="linha fixa"><span><strong>Com o terminal ligado</strong><small>As outras opções valem contra acidente, não como isolamento: um comando pode mudar qualquer arquivo seu, inclusive estas configurações e o próprio TCF Raio. O que o ChatGPT deixar instalado ou rodando em segundo plano com o terminal ligado (programas abertos, tarefas agendadas, serviços, início automático) pode continuar valendo depois de desligar o terminal, reiniciar ou revogar. Se o terminal já esteve ligado e você precisa de garantia, revise o computador ou reinstale o sistema.</small></span></div>
    </section>

    <section data-painel="navegador" hidden>
      <h1>Navegador</h1>
      <p class="nota" data-atualizar-extensao hidden>Atualize a extensão para 2.3.0 ou superior para escolher Todos os sites. Confirme essa escolha na própria extensão.</p>
      @MAC_NAVEGADOR@
      <details data-opcional><summary>Navegador e extensão (opcionais)</summary>
        <p>Para outras integrações, escolha um navegador. O plugin de arquivos funciona sem extensão.</p>
        <details data-ajuda-loja><summary>Ajuda</summary>
        <div class="guia" data-guia-filme data-cena="0" data-so="@SO@">
          <div class="guia-foto" aria-hidden="true"><img loading="lazy" class="gf-loja" src="/guia-loja.webp" alt="" width="590" height="200"><img loading="lazy" class="gf-adicionar" src="/guia-adicionar@SO_FOTO@.webp" alt="" width="590" height="200"><img loading="lazy" class="gf-adicionada" src="/guia-adicionada.webp" alt="" width="590" height="200"><img loading="lazy" class="gf-permitir" src="/guia-permitir.webp" alt="" width="322" height="448"><span class="guia-anel"></span><span class="guia-mao"></span></div>
          <div class="guia-lado">
            <ol class="guia-falas">
              <li><strong>Clique em Conectar meu Chrome.</strong></li>
              <li><strong>Na loja, confira o nome «TCF Raio Navegador» e clique em Usar no Chrome.</strong></li>
              <li><strong>Prévia da confirmação do Chrome.</strong> Leia as permissões. Para instalar, clique em Adicionar extensão.</li>
              <li><strong>Quando o Chrome mostrar que adicionou a extensão, volte ao TCF Raio.</strong> Deixe o Chrome aberto.</li>
              <li><strong>Compare o código da extensão com o desta janela.</strong> Se os códigos forem iguais, clique em «Sim, é o meu computador» na extensão. O código da foto é um exemplo.</li>
              <li><strong>Procure o ícone do raio no menu Extensões do Chrome.</strong></li>
              <li><strong>Volte ao TCF Raio para conferir a extensão.</strong></li>
            </ol>
            <div class="guia-controles"><button type="button" class="guia-seta" data-guia-ant aria-label="Passo anterior">&#8249;</button><span class="guia-pontos" data-guia-pontos aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><button type="button" class="guia-seta" data-guia-prox aria-label="Próximo passo">&#8250;</button></div>
          </div>
        </div>
        </details>
        <p class="nota" data-pp-status role="status" hidden></p>
        <div class="passos-barra"><button type="button" data-pp-abrir>Conectar meu Chrome</button><button type="button" data-pp-cancelar hidden>Cancelar</button><button type="button" data-pp-tentar hidden>Baixar de novo o navegador do TCF Raio</button></div>
        <p class="guia-outro"><button type="button" class="link" data-pp-proprio>Prefiro um navegador separado do meu</button>@MAC_CHROMIUM@</p>
      </details>
      <label class="linha"><span><strong>Usar o Chrome pela extensão TCF Raio</strong><small>Abre e usa abas do grupo «TCF Raio», clica e digita. Você vê o cursor do TCF e pode parar no botão da extensão.</small></span><input type="checkbox" role="switch" name="navegador"></label>
      <p class="nota" data-nota-navegador hidden>Com o navegador ligado, um arquivo que um site mandar baixar é salvo pelo próprio Chrome na pasta de downloads dele, fora das regras de arquivos. Se não quiser isso, desligue o navegador.</p>
      <div class="linha fixa"><span><strong>Extensão TCF Raio Navegador</strong><small>Encontre o raio no menu Extensões. Fixar o ícone na barra é opcional.</small></span><a class="botao" href="@EXTENSION_URL@" target="_blank" rel="noopener noreferrer">Instalar a extensão</a></div>
      <div class="linha fixa"><span><strong>Enquanto esta janela estiver aberta</strong><small>O navegador fica parado. Clique em Fechar, no menu, quando terminar.</small></span></div>
    </section>
  </form>
  <p class="erro" data-erro role="alert" hidden></p>
  <p class="ok" data-ok role="status" hidden></p>
</main>
</div>
</html>
`;

// Aparência de janela de configurações: seções na lateral, um painel por vez, uma linha
// por opção com o nome e a explicação de um lado e o controle do outro. Claro e escuro.
const STYLE_BASE = `@font-face{font-family:"Geist";src:url(/geist.woff2) format("woff2");font-weight:400 700;font-style:normal;font-display:swap}
/* Mesmo tema do site (DESIGN.md e apps/web/public/site.css): grafite, amarelo, linha do raio. */
:root{--sans:"Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font:15px/1.55 var(--sans);--fundo:#171717;--janela:#212121;--lateral:#1b1b1b;--texto:#ececec;--muted:#b4b4b4;--linha:rgba(255,255,255,.09);--realce:#303030;--campo:rgba(255,255,255,.16);--ligado:#ffcb05;--sobre-ligado:#141414;--desligado:#4a4a4a;--link:#ffd84d;--amarelo:#ffcb05;--vermelho:#c8102e;color-scheme:dark;color:var(--texto);background:var(--fundo)}
::placeholder{color:var(--muted);opacity:1}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.2rem}
[data-anuncio-abertura]{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.janela{position:relative;border:1px solid var(--linha);display:grid;grid-template-columns:14.5rem 1fr;width:min(860px,100%);height:min(600px,calc(100vh - 2.4rem));background:var(--janela);border-radius:1rem;box-shadow:0 18px 60px rgba(0,0,0,.35);overflow:hidden}
/* A linha do raio: amarelo para vermelho, fina, no alto da janela. */
.janela::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,#ffcb05,#f59b00 45%,#e0451f 75%,#c8102e);z-index:2}
main a{color:var(--link)}
a.botao{flex:none;display:inline-block;color:var(--texto);text-decoration:none;border:1px solid var(--campo);border-radius:1.2rem;padding:.4rem .95rem;font-size:.93rem;white-space:nowrap}
a.botao:hover{background:var(--realce)}
button.principal{background:var(--ligado);border-color:var(--ligado);color:var(--sobre-ligado);font-weight:600}
button.principal:hover{background:var(--ligado);filter:brightness(1.15)}
button.link{border:0;border-radius:0;padding:0;background:none;color:var(--link);text-decoration:underline;font:inherit;cursor:pointer}
[data-oficial-url]{display:block;overflow-wrap:anywhere;font-size:.8rem;margin:.6rem 0;color:var(--muted);user-select:all}
[data-oficial-pedido]{overflow-wrap:anywhere;user-select:text}
[data-opcional]{margin-top:1rem}
[data-painel="primeiros"].escolhendo-acesso>:not(h1):not([data-acesso]){display:none}
.acesso{padding:.9rem 0 .2rem}.acesso h2{font-size:1.2rem;font-weight:600;margin:.25rem 0 .6rem}
.acesso-ops{display:grid;grid-template-columns:1fr 1fr;gap:.8rem;margin:.9rem 0 .2rem}
.acesso-op{position:relative;display:flex;flex-direction:column;gap:.25rem;text-align:left;border-radius:.9rem;padding:.9rem 1rem .95rem 2.6rem;white-space:normal}
.acesso-op::before{content:"";position:absolute;left:.95rem;top:1.05rem;width:1rem;height:1rem;border-radius:50%;border:2px solid var(--campo);box-sizing:border-box}
.acesso-op[aria-checked=true]{border-color:var(--ligado);background:rgba(255,203,5,.05);box-shadow:0 0 0 3px rgba(255,203,5,.16)}
.acesso-op[aria-checked=true]::before{border-color:var(--ligado);background:radial-gradient(var(--ligado) 42%,transparent 48%)}
.acesso-op strong{font-weight:600;font-size:1.02rem}.acesso-op small{color:var(--muted);font-size:.88rem;line-height:1.4}
.acesso-selo{position:absolute;top:-.6rem;right:.8rem;padding:.05rem .6rem;border-radius:1rem;font-size:.72rem;font-weight:700;color:var(--sobre-ligado);background:var(--ligado)}
.acesso-pastas{padding:.6rem 0 0}.acesso-pastas .rotulo{margin:.5rem 0 .5rem}
.acesso-chips{display:flex;flex-wrap:wrap;gap:.45rem;margin-bottom:.8rem}
.acesso-chips button{padding:.32rem .85rem;font-size:.92rem}
.acesso-chips button[aria-pressed=true]{background:var(--ligado);border-color:var(--ligado);color:var(--sobre-ligado);font-weight:600}
.acesso-chips button[aria-pressed=true]::before{content:"\\2713\\00a0"}
.acesso-lista{display:contents}.acesso-chips .acesso-outra{border-style:dashed;color:var(--muted)}
.acesso-barra{justify-content:space-between;align-items:center}.acesso-dica{margin:.2rem 0 0;font-size:.88rem;color:var(--muted)}
@media(max-width:640px){.acesso-ops{grid-template-columns:1fr}}
.trilha{display:flex;gap:.35rem;list-style:none;padding:0;margin:1rem 0 .3rem}
.trilha li{flex:1;height:4px;border-radius:2px;background:var(--linha)}
.trilha li.feita{background:var(--amarelo)}
.trilha li.atual{background:linear-gradient(90deg,var(--amarelo),var(--vermelho))}
.passo{padding:.6rem 0 .2rem;min-height:13rem}
.passo-num{margin:0;font-size:.75rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.passo h2{font-size:1.05rem;font-weight:600;margin:.25rem 0 .5rem}
.passo p{margin:.55rem 0;max-width:62ch}
.copia{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.9rem 0}
.copia code{flex:1;min-width:14rem;font:600 .84rem/1.45 ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere;background:#0f0f0f;border:1px solid var(--linha);border-radius:.6rem;padding:.55rem .7rem}
.ok-fixo{background:var(--realce);border-left:3px solid var(--amarelo);border-radius:.5rem;padding:.6rem .8rem;font-size:.9rem}
.sem-vinculo nav button[data-aba]{display:none}
.reserva-vinculo{font-size:.85rem;color:var(--muted)}
.reserva-vinculo summary,.linha details summary{cursor:pointer}
.pular{margin:.9rem 0 0;font-size:.88rem}
.voltar{margin:0 0 .5rem;font-size:.88rem}
[data-pp-trilha] li.feita{cursor:pointer}
.chegada{padding:1.2rem 0}.chegada h2{font-size:1.25rem;font-weight:600;margin:.7rem 0 .5rem}.chegada p{max-width:58ch}
.selo{display:inline-block;margin:0;padding:.2rem .7rem;border-radius:1rem;font-size:.78rem;font-weight:600;letter-spacing:.03em;color:var(--sobre-ligado);background:var(--ligado)}
button.grande{font-size:1.05rem;padding:.65rem 1.5rem}
button:disabled{opacity:.45;cursor:not-allowed}
.guia[hidden]{display:none}
.guia{margin:.4rem 0 .3rem}
.guia-foto{position:relative;width:590px;max-width:100%;height:200px;overflow:hidden;border:1px solid var(--campo);border-radius:.7rem;background:#fff}
.guia-foto:not([data-pronta]){background:#0d0d0f}
.guia-foto:not([data-pronta]) .guia-anel,.guia-foto:not([data-pronta]) .guia-mao{display:none}
.guia-foto:not([data-pronta])::after{content:"Carregando a imagem…";position:absolute;inset:0;display:grid;place-items:center;color:var(--muted);font-size:.9rem}
.guia-foto img{position:absolute;left:0;top:0;display:block;width:590px;height:200px;opacity:0;transition:opacity .45s,transform .7s cubic-bezier(.22,1,.36,1)}
.guia-foto img.gf-loja{transform-origin:100% 38%}
.guia-foto img.gf-permitir{left:134px;width:322px;height:448px}
.guia[data-cena="4"] .guia-foto,.guia[data-cena="5"] .guia-foto,.guia[data-cena="6"] .guia-foto{background:#0d0d0f}
.guia[data-cena="0"] .gf-loja,.guia[data-cena="1"] .gf-loja,.guia[data-cena="2"] .gf-adicionar,.guia[data-cena="3"] .gf-adicionada,.guia[data-cena="4"] .gf-permitir,.guia[data-cena="5"] .gf-permitir,.guia[data-cena="6"] .gf-permitir{opacity:1}
.guia[data-cena="1"] .gf-loja{transform:scale(1.9)}
.guia[data-cena="4"] .gf-permitir{transform:translateY(-40px)}
.guia[data-cena="5"] .gf-permitir,.guia[data-cena="6"] .gf-permitir{transform:translateY(-248px)}
.guia-anel{position:absolute;left:148px;width:294px;height:52px;top:0;border:3px solid var(--ligado);border-radius:.6rem;box-shadow:0 0 0 4px rgba(255,204,0,.25);opacity:0;transition:opacity .4s,top .7s cubic-bezier(.22,1,.36,1),left .7s cubic-bezier(.22,1,.36,1),width .7s,height .7s;animation:guia-pulso 1.6s infinite}
.guia-mao{position:absolute;left:62%;top:120%;width:0;height:0;border-left:.75rem solid #111;border-top:.45rem solid transparent;border-bottom:.45rem solid transparent;transform:rotate(-135deg);filter:drop-shadow(0 0 2px #fff);opacity:0;transition:opacity .4s,top .9s cubic-bezier(.22,1,.36,1)}
.guia[data-cena="1"] .guia-anel{opacity:1;left:376px;top:52px;width:160px;height:48px}
.guia[data-cena="2"] .guia-anel{opacity:1;left:320px;top:147px;width:151px;height:44px}
.guia[data-so="win"][data-cena="2"] .guia-anel{left:262px;top:143px;width:133px;height:44px}
.guia[data-cena="3"] .guia-anel{opacity:1;left:228px;top:26px;width:244px;height:94px}
.guia[data-cena="4"] .guia-anel{opacity:1;left:146px;width:297px;top:54px;height:90px}
.guia[data-cena="5"] .guia-anel{opacity:1;left:146px;width:297px;top:143px;height:46px}
.guia[data-cena="5"] .guia-mao{opacity:1;top:176px}
.guia-lado{display:flex;gap:.8rem;align-items:flex-start;justify-content:space-between;margin-top:.55rem}
.guia-falas{list-style:none;margin:0;padding:0;flex:1;min-width:0;min-height:3.1rem}
.guia-falas li{display:none;line-height:1.45;font-size:.92rem;padding-left:2.2rem;position:relative}
.guia-falas li::before{content:"1";position:absolute;left:0;top:0;display:grid;place-items:center;width:1.7rem;height:1.7rem;border-radius:50%;background:var(--ligado);color:var(--sobre-ligado);font-weight:700;font-size:.9rem}
.guia-falas li:nth-child(2)::before{content:"2"}.guia-falas li:nth-child(3)::before{content:"3"}.guia-falas li:nth-child(4)::before{content:"4"}.guia-falas li:nth-child(5)::before{content:"5"}.guia-falas li:nth-child(6)::before{content:"6"}.guia-falas li:nth-child(7)::before{content:"7"}
.guia-falas li strong{display:block;margin-bottom:.1rem}
.guia[data-cena="0"] .guia-falas li:nth-child(1),.guia[data-cena="1"] .guia-falas li:nth-child(2),.guia[data-cena="2"] .guia-falas li:nth-child(3),.guia[data-cena="3"] .guia-falas li:nth-child(4),.guia[data-cena="4"] .guia-falas li:nth-child(5),.guia[data-cena="5"] .guia-falas li:nth-child(6),.guia[data-cena="6"] .guia-falas li:nth-child(7){display:block;animation:guia-entra .45s both}
.guia-outro{margin:.35rem 0 0;font-size:.82rem;color:var(--muted)}
.guia-outro .link:disabled{opacity:.5;cursor:default}
.manual-passos{margin:.7rem 0 .2rem;padding-left:1.3rem;max-width:64ch}
.manual-passos li{margin:0 0 .75rem;padding-left:.2rem}
.manual-passos li::marker{color:var(--amarelo);font-weight:700}
.manual-passos a.botao{display:table;margin:.45rem 0 0}
.manual-passos .copia{margin:.5rem 0}
.manual-passos small{display:block;margin-top:.3rem;color:var(--muted);font-size:.84rem}
.guia-controles{flex:none;display:flex;align-items:center;gap:.5rem}
.guia-seta{width:2.1rem;height:2.1rem;padding:0;border-radius:50%;font-size:1.3rem;line-height:1}
.guia-pontos{display:flex;gap:.35rem}
.guia-pontos i{width:.5rem;height:.5rem;border-radius:50%;background:var(--desligado);transition:background .3s,width .3s}
.guia-pontos i.atual{width:1.3rem;border-radius:.3rem;background:var(--ligado)}
@keyframes guia-pulso{0%,100%{box-shadow:0 0 0 4px rgba(255,204,0,.25)}50%{box-shadow:0 0 0 9px rgba(255,204,0,0)}}
@keyframes guia-entra{from{opacity:0;transform:translateY(.4rem)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.guia-foto img,.guia-anel,.guia-mao{transition:none}.guia-anel,.guia-falas li{animation:none}}
/* A etapa atual em destaque e as concluídas com ✓. */
.subtitulo{margin:-.3rem 0 .7rem;color:var(--muted)}
.guia-etapa{border:1px solid var(--campo);border-left:3px solid var(--amarelo);border-radius:.7rem;background:var(--realce);padding:.6rem .85rem;margin:.6rem 0}
.passo .guia-etapa p{margin:.15rem 0}
.guia-num{font-weight:600}
.guia-msg{color:var(--muted);font-size:.92rem}
.guia-msg:empty{display:none}
.guia-feitas{list-style:none;margin:.6rem 0;padding:0}
.guia-feitas li{display:flex;gap:.55rem;align-items:flex-start;padding:.3rem 0;border-bottom:1px solid var(--linha);font-size:.9rem}
.guia-feitas li:last-child{border-bottom:0}
.guia-feitas .guia-ok{flex:none;color:var(--sobre-ligado);background:var(--ligado);border-radius:50%;width:1.2rem;height:1.2rem;display:grid;place-items:center;font-size:.75rem;font-weight:700}
.guia-feitas span{display:flex;flex-direction:column;min-width:0}.guia-feitas small{color:var(--muted)}
.guia-ajuda{margin:.7rem 0 0;padding-left:1.1rem;color:var(--muted);font-size:.8rem;line-height:1.45}
.guia-conta{color:var(--muted);font-size:.8rem}
.passos-barra[hidden]{display:none}
.passos-barra{display:flex;justify-content:flex-end;gap:.6rem;border-top:1px solid var(--linha);padding-top:.9rem;margin-top:.4rem}
nav{background:var(--lateral);padding:.7rem .55rem;display:flex;flex-direction:column;gap:.1rem;overflow:auto}
.topo{display:flex;align-items:center;padding:.3rem .55rem .9rem}
.marca{display:flex;align-items:center;gap:.4rem;font-size:.82rem;font-weight:600;color:var(--muted);padding-right:.4rem}.marca img{border-radius:.3rem}
button{font:inherit;color:var(--texto);background:transparent;border:1px solid var(--campo);border-radius:1.2rem;padding:.4rem .95rem;cursor:pointer}
button:hover{background:var(--realce)}
nav button{display:flex;align-items:center;gap:.6rem;width:100%;border:0;border-radius:.6rem;padding:.5rem .65rem;text-align:left;white-space:nowrap}
nav button svg{flex:none}
nav button[aria-current=page]{background:var(--realce);font-weight:500}
nav .fechar{margin-top:auto;color:var(--muted)}
main{padding:.4rem 1.5rem 1.5rem;overflow:auto;min-width:0}
h1{font-size:1.2rem;font-weight:600;margin:0;padding:1rem 0 .85rem;border-bottom:1px solid var(--linha)}
.linha{display:flex;align-items:center;justify-content:space-between;gap:1.5rem;padding:.85rem 0;border-bottom:1px solid var(--linha);cursor:pointer}
.linha.fixa{cursor:default}.linha.coluna{flex-direction:column;align-items:stretch;gap:.3rem}
.linha>span,.linha>label{display:flex;flex-direction:column;min-width:0}.linha>label{cursor:pointer}
.linha strong{font-weight:400}.linha small{color:var(--muted);font-size:.86rem;line-height:1.4}
.linha ul{margin:0;padding-left:1.1rem;color:var(--muted);font-size:.9rem}.linha li{margin:.15rem 0;overflow-wrap:anywhere}
input[role=switch]{appearance:none;-webkit-appearance:none;flex:none;width:2.6rem;height:1.5rem;border-radius:1rem;background:var(--desligado);position:relative;cursor:pointer;margin:0;transition:background .15s}
input[role=switch]::after{content:"";position:absolute;top:.15rem;left:.15rem;width:1.2rem;height:1.2rem;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .15s}
input[role=switch]:checked{background:var(--ligado)}input[role=switch]:checked::after{transform:translateX(1.1rem);background:var(--sobre-ligado)}
input[role=switch]:disabled{opacity:.45;cursor:not-allowed}
select,.nova input{font:inherit;font-size:.93rem;color:var(--texto);background:var(--janela);border:1px solid var(--campo);border-radius:.6rem;padding:.42rem .65rem}
select{flex:none;max-width:55%}
.pastas{padding:.8rem 0 .9rem;border-bottom:1px solid var(--linha)}
.rotulo{margin:0 0 .3rem;font-size:.86rem;color:var(--muted)}
.pastas ul{list-style:none;margin:0 0 .7rem;padding:0;border:1px solid var(--linha);border-radius:.7rem}
.pastas li{display:flex;align-items:center;gap:.6rem;padding:.45rem .7rem;border-bottom:1px solid var(--linha);font:.85rem ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.pastas li:last-child{border-bottom:0}.pastas li span{flex:1;min-width:0}
.pastas li button{padding:.1rem .6rem;font-size:.8rem}
.pastas li.vazio{color:var(--muted);font:inherit;font-size:.9rem;font-style:italic}
.pastas ul:has(.vazio){border-style:dashed;border-color:var(--campo)}
.linha>button{flex:none;white-space:nowrap}
.pastas [data-sugestoes]{display:flex;flex-wrap:wrap;gap:.4rem;margin-bottom:.7rem}
.pastas [data-sugestoes] button{padding:.25rem .75rem;font-size:.86rem}
.nova label{display:block;font-size:.86rem;color:var(--muted);margin-bottom:.25rem}.nova div{display:flex;gap:.5rem}.nova input{flex:1;min-width:0}
.nota,.aviso,.erro,.ok,.aceite{border-radius:.7rem;padding:.55rem .8rem;font-size:.88rem;margin:.8rem 0 0}
.nota,.aviso{background:#332b10;border:1px solid #6b5a1d;color:#f3e2a6}
.aceite{background:#332b10;border:2px solid var(--amarelo);color:#fff3ad;font-weight:500}
.erro{background:#3a1d1d;border:1px solid #7a3434;color:#ffb4ab}
.ok{color:var(--muted);padding:.2rem 0;margin:.6rem 0 0}
.ok-conectado{border-radius:.7rem;padding:.55rem .8rem;font-size:.88rem;margin:.8rem 0 0;background:#13291d;border:1px solid #2f6b47;color:#5fd08f}
:focus-visible{outline:2px solid var(--amarelo);outline-offset:2px}
@media(max-width:640px){body{padding:0;place-items:stretch;background:var(--janela)}.janela{grid-template-columns:1fr;grid-template-rows:auto 1fr;height:100vh;border-radius:0;box-shadow:none}
nav{flex-direction:row;flex-wrap:wrap;align-items:center;gap:.25rem;padding:.5rem .6rem;border-bottom:1px solid var(--linha)}.topo{width:100%;padding:0 0 .3rem}
nav button{width:auto;padding:.4rem .7rem}nav button svg{display:none}nav .fechar svg{display:block}
main{padding:0 1rem 1.5rem}.linha{gap:1rem}.linha.fixa:has(>button,>a.botao){flex-direction:column;align-items:flex-start}select{max-width:100%}.linha:has(select){flex-direction:column;align-items:stretch}.nova div{flex-direction:column}}
@media (max-width: 520px){body.robo-ativo .janela{grid-template-rows:1fr}
body.robo-ativo nav{display:none}
main{padding:.25rem .75rem .9rem}
h1{font-size:1.05rem;padding:.55rem 0 .45rem}
.trilha{margin:.55rem 0 .2rem}
.passo{padding:.35rem 0 .15rem;min-height:0}
.passo h2{font-size:.98rem;margin:.2rem 0 .35rem}
.passo p,.subtitulo{margin:.3rem 0}
.voltar{margin:0 0 .25rem}
.guia-foto{height:110px}
.guia-foto img{width:100%;height:auto}
.guia-foto img.gf-permitir{left:0;width:100%;height:auto}
.guia-lado{flex-direction:column;gap:.4rem;margin-top:.35rem}
.guia-etapa{margin:.4rem 0;padding:.45rem .65rem;gap:.5rem}
.guia-feitas{margin:.35rem 0;font-size:.84rem}
.nota,.aviso,.erro,.ok,.aceite,.ok-conectado{margin:.45rem 0 0;padding:.45rem .65rem;font-size:.84rem}
.passos-barra{flex-wrap:wrap;justify-content:flex-start;gap:.45rem;padding-top:.55rem;margin-top:.35rem}
.passos-barra button{white-space:normal}
.copia code{min-width:0}}
`;
const STYLE = STYLE_BASE + `/* ---------- Vidro escuro (0.4.22): a mesma linha do instalador. Uma luz só, vinda de cima; o vidro
   desfoca o brilho âmbar e a marca-d'água que ficam atrás dele. Sem imagem nem script a mais. ---------- */
@media(min-width:641px){
:root{--fundo:#07080b;--janela:#0b0c10;--lateral:transparent;--linha:rgba(255,255,255,.075);--realce:rgba(255,255,255,.07);--campo:rgba(255,255,255,.14);--muted:#a3a7b0;--vidro:linear-gradient(180deg,rgba(255,255,255,.085),rgba(255,255,255,.028));--aro:inset 0 1px 0 rgba(255,255,255,.16),inset 0 -1px 0 rgba(0,0,0,.35)}
html{background:#07080b}
body{padding:0;place-items:stretch;background:#07080b}
.janela{width:100%;height:100vh;border:0;border-radius:0;box-shadow:none;grid-template-columns:13.5rem 1fr;isolation:isolate;
  background:radial-gradient(60rem 30rem at 82% -12%,rgba(255,203,5,.13),transparent 60%),radial-gradient(34rem 26rem at -6% 108%,rgba(200,16,46,.10),transparent 62%),linear-gradient(180deg,#0e1015,#07080b 70%)}
.janela::before{height:2px;opacity:.9}
/* A marca-d'água do raio, como no instalador. */
.janela::after{content:"";position:absolute;right:-3rem;bottom:-5rem;width:25rem;height:35.4rem;z-index:-1;pointer-events:none;
  clip-path:polygon(61.5% 0,0 58.2%,46.2% 58.2%,38.5% 100%,100% 41.8%,53.8% 41.8%);background:linear-gradient(200deg,rgba(255,203,5,.11),rgba(255,203,5,.025) 70%)}
nav{background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,.012));border-right:1px solid var(--linha);box-shadow:inset -1px 0 0 rgba(0,0,0,.4);padding:1.1rem .7rem;gap:.2rem;backdrop-filter:blur(22px) saturate(150%)}
.topo{padding:.2rem .5rem 1.3rem}
.marca{font-size:.98rem;color:var(--texto);gap:.6rem;letter-spacing:.01em}.marca img{width:28px;height:28px;border-radius:.45rem;box-shadow:0 4px 14px rgba(255,203,5,.28)}
nav button{border-radius:.8rem;padding:.6rem .75rem;color:var(--muted);transition:background .16s,color .16s}
nav button:hover{background:rgba(255,255,255,.055);color:var(--texto)}
nav button[aria-current=page]{background:var(--vidro);color:#fff;box-shadow:var(--aro),0 8px 22px rgba(0,0,0,.35)}
nav button[aria-current=page] svg{color:var(--amarelo)}
/* Um X só: o da moldura da janela. O botão continua na página para o programa, fora da vista. */
nav .fechar{display:none}
main{padding:1.1rem 2.4rem 2rem}
h1{font-size:1.75rem;font-weight:700;letter-spacing:-.015em;padding:1.1rem 0 1.1rem;border-bottom:0}
h1:focus,h1:focus-visible{outline:0}
.chegada h2{font-size:1.02rem;font-weight:400;color:var(--muted);margin:.9rem 0 1.5rem;max-width:34ch;line-height:1.5}
.selo{display:inline-flex;align-items:center;gap:.5rem;padding:.3rem .8rem .3rem .65rem;font-size:.76rem;letter-spacing:.04em;color:#ffe9a3;background:rgba(255,203,5,.09);box-shadow:inset 0 0 0 1px rgba(255,203,5,.28)}
.selo::before{content:"";width:.45rem;height:.45rem;border-radius:50%;background:var(--amarelo);box-shadow:0 0 10px var(--amarelo)}
/* Botões: ficha de vidro; o principal é âmbar maciço com luz por cima e sombra de contato. */
button{background:var(--vidro);border:0;box-shadow:var(--aro),0 0 0 1px rgba(255,255,255,.06),0 6px 18px rgba(0,0,0,.32);transition:transform .12s,filter .16s,box-shadow .16s}
button:hover{background:var(--vidro);filter:brightness(1.25)}
button:active{transform:translateY(1px)}
nav button,button.link,.acesso-op,input[role=switch]{box-shadow:none}
nav button{background:transparent}nav button:active,button.link:active{transform:none}
button.link{background:none;filter:none}
button.principal,.acesso-chips button[aria-pressed=true]{background:linear-gradient(180deg,#ffe066,#ffcb05 46%,#f2b400);color:#151208;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.65),inset 0 -2px 0 rgba(140,92,0,.45),0 0 0 1px rgba(255,203,5,.5),0 10px 30px rgba(255,190,0,.26),0 2px 6px rgba(0,0,0,.5)}
button.principal:hover{background:linear-gradient(180deg,#ffe066,#ffcb05 46%,#f2b400);filter:brightness(1.07);box-shadow:inset 0 1px 0 rgba(255,255,255,.7),inset 0 -2px 0 rgba(140,92,0,.45),0 0 0 1px rgba(255,203,5,.6),0 14px 38px rgba(255,190,0,.36),0 2px 6px rgba(0,0,0,.5)}
button.principal.grande{padding:.85rem 1.9rem;font-size:1.06rem;border-radius:999px}
/* Cartões de aviso: vidro neutro, sem a caixa marrom. */
.nota,.aviso,.ok-fixo{background:var(--vidro);border:0;color:#d9dce3;border-radius:.95rem;padding:.75rem 1rem;box-shadow:var(--aro),0 0 0 1px rgba(255,255,255,.06),0 10px 26px rgba(0,0,0,.3);backdrop-filter:blur(18px) saturate(150%)}
.chegada .nota{max-width:31rem;margin-top:1rem}
[data-codigo-vinculo] strong{font:600 1.05rem/1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.12em;color:var(--amarelo);margin:0 .5rem 0 .3rem}
.reserva-vinculo{margin-top:.8rem;color:var(--muted);font-size:.86rem}
.acesso-op{background:var(--vidro);box-shadow:var(--aro),0 0 0 1px rgba(255,255,255,.06)}
.acesso-op[aria-checked=true]{background:linear-gradient(180deg,rgba(255,203,5,.13),rgba(255,203,5,.04));box-shadow:var(--aro),0 0 0 1px rgba(255,203,5,.55),0 0 26px rgba(255,203,5,.14)}
.copia code,select,.nova input{background:rgba(0,0,0,.35);box-shadow:inset 0 1px 2px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.07);border:0}
.pastas ul{background:rgba(255,255,255,.03)}
input[role=switch]{box-shadow:inset 0 1px 3px rgba(0,0,0,.55)}
input[role=switch]:checked{box-shadow:inset 0 1px 0 rgba(255,255,255,.5),0 0 16px rgba(255,203,5,.3)}
}
@media(prefers-reduced-motion:reduce){button,nav button{transition:none}}
`;

const SCRIPT = `(async () => {
  // Declarada no topo: o progresso do navegador e o vínculo consultam esta marca assim que a tela
  // carrega, antes de o resto do script rodar (visto na prova em Chromium real de 01/12/2026).
  let over = false;
  const $ = (selector) => document.querySelector(selector);
  // O segredo da sessão chega uma vez, na página aberta pelo menu; fica só nesta aba
  // (para um recarregamento) e sai do endereço.
  const codigoEntrada = new URLSearchParams(location.search).get("t") || "";
  // O prazo pertence à tentativa, inclusive à leitura do corpo. Uma resposta
  // atrasada nunca chega ao formulário, mesmo se o transporte ignorar o abort.
  async function comPrazo(ler, ms) {
    const controle = new AbortController();
    let timer;
    try {
      const fim = new Promise((_, falha) => {
        timer = setTimeout(() => { controle.abort(); falha(Error("Leitura pendente")); }, ms);
      });
      return await Promise.race([ler(controle.signal), fim]);
    } finally { clearTimeout(timer); }
  }
  async function repetirLeitura(ler) {
    let prazo = 12000, pausa = 500;
    while (!over) {
      try { return await comPrazo(ler, prazo); }
      catch (erro) {
        if (erro.entradaVencida) throw erro;
        await new Promise(resolve => setTimeout(resolve, pausa));
        prazo = Math.min(240000, prazo * 2);
        pausa = Math.min(5000, pausa * 2);
      }
    }
    throw Error("A janela está saindo.");
  }
  if (location.pathname === "/abrir") {
    const chaveAbertura = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join("");
    try {
      const painel = await repetirLeitura(async signal => {
        const r = await fetch("/api/entrada", { method: "POST", headers: { "X-TCF-Entrada": codigoEntrada, "X-TCF-Retomada": chaveAbertura }, signal });
        if (!r.ok) throw Object.assign(Error("Entrada indisponível"), { entradaVencida: r.status === 409 });
        return r.text();
      });
      // Fragmento estático da própria aplicação, entregue só após a prova.
      document.body.insertAdjacentHTML("beforeend", painel);
    } catch { /* Entrada vencida: mostra a orientação desta janela. */ }
  }
  const given = document.querySelector('meta[name="tcf-sessao"]');
  const secret = given?.content;
  if (!secret) {
    $("[data-abertura]").hidden = true;
    $("[data-falha-abertura]").hidden = false;
    return;
  }
  try { sessionStorage.setItem("tcf-sessao", secret); } catch {}
  given.remove();
  // Identifica esta janela e este carregamento dela (antes de qualquer consulta): depois de
  // «saindo», o servidor ignora o que chegar atrasado deste carregamento ou de um anterior.
  let janelaId = "", geracao = 0;
  try { janelaId = sessionStorage.getItem("tcf-janela") || ""; geracao = Number(sessionStorage.getItem("tcf-geracao")) || 0; } catch {}
  if (!/^[a-f0-9]{32}$/.test(janelaId)) janelaId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  geracao = (geracao % 999999999) + 1;
  try { sessionStorage.setItem("tcf-janela", janelaId); sessionStorage.setItem("tcf-geracao", String(geracao)); } catch {}
  const instancia = janelaId + ":" + geracao;
  // A seção pedida no endereço (ex.: #conectar), lida antes de o endereço ser limpo.
  const fragmento = location.hash.slice(1);
  if (location.pathname !== "/" || location.search || location.hash) history.replaceState(null, "", "/");
  const form = $("[data-form]");
  const boxes = { leitura: form.elements.somenteLeitura, terminal: form.elements.terminal, navegador: form.elements.navegador };
  const select = form.elements.arquivos;
  const list = $("[data-lista]"), suggestions = $("[data-sugestoes]"), input = $("[data-nova]");
  const error = $("[data-erro]"), ok = $("[data-ok]");
  // O que a tela mostra:
  // - folders: a lista de pastas em edição;
  // - sentFiles: a escolha de arquivos do último pedido enviado (ou do que estava gravado
  //   ao abrir). É ela que continua valendo enquanto o dono escolheu «só as pastas» e ainda
  //   não pôs a primeira pasta (choosing). A lista só fica vazia nesse momento: a última
  //   pasta não tem «Tirar».
  // - locked: nada é gravado (antes de carregar o que está valendo, durante o X, e depois
  //   de a tela expirar).
  let folders = [], wantsTerminal = true, timer;
  let sentFiles = { arquivos: "tudo", pastas: [] };
  let locked = true;

  // Seções na lateral: um painel por vez.
  const tabs = [...document.querySelectorAll("[data-aba]")];
  function show(name) {
    if (name === "conectar" && acessoAberto && !acessoFeito) name = "primeiros";
    atualizarTesteExistente(true);
    if (name === "primeiros" || name === "conectar") {
      const destino = $('[data-painel="' + name + '"] [data-destino-oficial]');
      if (destino && !destino.contains(cartoes[0])) destino.append(cartoes[0]);
    }
    for (const tab of tabs) tab.dataset.aba === name ? tab.setAttribute("aria-current", "page") : tab.removeAttribute("aria-current");
    for (const panel of document.querySelectorAll("[data-painel]")) panel.hidden = panel.dataset.painel !== name;
    say(null);
  }
  for (const tab of tabs) tab.addEventListener("click", () => show(tab.dataset.aba));
  // Botões que levam a outra seção (ex.: «Ver o passo a passo»).
  for (const go of document.querySelectorAll("[data-ir]")) go.addEventListener("click", () => show(go.dataset.ir));
  const wanted = tabs.find((tab) => tab.dataset.aba === fragmento)?.dataset.aba;


  // Chegada: sem vínculo a janela mostra só «Vincular computador»; vinculado e ainda sem os
  // primeiros passos, abre neles. O navegador do vínculo é aberto pelo agente, nunca pela tela.
  const janela = $(".janela");
  const chegada = [];
  let etapaAba, versaoAba = 0;
  /* VINCULO_WINDOWS */
  let situacaoPronta = false;
  function mostrarQuandoPronta() {
    if (!janela.hidden || !situacaoPronta || locked || over) return;
    $("[data-falha-abertura]").hidden = true;
    $("[data-abertura]").hidden = true;
    janela.hidden = false;
    janela.inert = false;
    document.title = "TCF Raio";
    const titulo = $("[data-painel]:not([hidden]) h1");
    titulo.tabIndex = -1;
    titulo.focus();
    $("[data-anuncio-abertura]").textContent = "Configurações abertas.";
  }
  let semVinculo = false, estadoTimer = null, contaVinculo = null, codigoAnterior = null;
  // Um clique («Ligar», «Outro jeito de ligar») mostra um aviso: a conferência de 1,5 s não o apaga antes de a pessoa ler.
  let avisoAte = 0, avisoSome = false;
  let iniciandoAte = 0, iniciarTimer = null, iniciandoCodigo = null, iniciandoMsg = null, ultimoEstado = null;
  function pararInicio() {
    iniciandoAte = 0;
    iniciandoCodigo = null;
    iniciandoMsg = null;
    if (iniciarTimer) { clearTimeout(iniciarTimer); iniciarTimer = null; }
  }
  function atualizarAvisoInicio(estado, codigoMudou) {
    if (!iniciandoAte) return false;
    const codigoNovo = Boolean(estado.codigoVinculo) && (estado.codigoVinculo !== iniciandoCodigo || codigoMudou);
    const abriuNavegador = estado.agente && Boolean(estado.mensagemVinculo) && estado.mensagemVinculo !== iniciandoMsg;
    if (estado.vinculado || estado.confirmandoVinculo || estado.contaVinculo || codigoNovo || abriuNavegador) {
      pararInicio();
      avisoAte = 0;
      $("[data-ligar-computador]").disabled = false;
      $("[data-vincular]").disabled = false;
      return false;
    }
    if (Date.now() < iniciandoAte) {
      $("[data-vincular-status]").textContent = "Iniciando o TCF Raio… o código novo aparece em instantes.";
      $("[data-vincular-status]").hidden = false;
      return true;
    }
    return false;
  }
  function restaurarDecisao() {
    const painel = $("#decisao-aba");
    if (!painel) return;
    ligar.parentElement.after($("[data-conta-vinculo]"));
    $("[data-dica-vinculo]").before(vincularStatus);
    painel.remove();
    document.documentElement.classList.remove("aba-em-curso");
    window.tcfRaioJanela?.lateralVinculo?.(false);
  }
  let consultandoEstado = false, decisaoLocal = null;
  async function olharEstado(primeira) {
    if (consultandoEstado || over) return;
    consultandoEstado = true;
    const versao = versaoAba;
    const estado = await call("/api/estado").catch(() => null);
    consultandoEstado = false;
    if (over || versao !== versaoAba) return;
    if (typeof estado?.vinculado !== "boolean") {
      // A primeira leitura falhou (o programa ainda subindo): tenta de novo, sem liberar a tela errada.
      if (primeira) setTimeout(() => { if (!over) olharEstado(true); }, 5000);
      return;
    }
    const anterior = ultimoEstado?.contaVinculo?.id;
    const trocou = estado.vinculado && ultimoEstado?.vinculado && ultimoEstado.geracaoVinculo !== estado.geracaoVinculo;
    if (trocou) {
      if (ppModo === "teste") { if (ppConectando) ppCancelar.click(); ppStatus.hidden = true; }
      manualSair();
      resultadoOficial("O vínculo mudou. Confira a conta e faça um novo teste.");
      liberarAbertura = 0;
      proximaAcao("abrir");
    }

    const mudou = trocou || ultimoEstado?.vinculado !== estado.vinculado || ultimoEstado?.agente !== estado.agente;
    ultimoEstado = estado;
    atualizarTesteExistente(mudou);
    // Só na chegada (primeira leitura da janela, ou logo depois de vincular nela): sem interromper a escolha de acesso.
    if (primeira || semVinculo) acessoOlhar(estado);
    const codigoMudou = codigoAnterior !== estado.codigoVinculo;
    codigoAnterior = estado.codigoVinculo;
    const pronta = estado.ligarNaAba && estado.etapaAba?.fase === "espera" &&
      !estado.contaVinculo && !estado.confirmandoVinculo && !estado.vinculado;
    const esconder = Boolean(pronta || estado.contaVinculo || (estado.confirmandoVinculo && estado.agente));
    if (ligar.hidden !== esconder) ligar.hidden = esconder;
    $("[data-reserva-vinculo]").hidden = Boolean(estado.confirmandoVinculo || estado.contaVinculo);
    const dispositivo = $("[data-dispositivo]");
    if (dispositivo.textContent !== (estado.computador || "")) dispositivo.textContent = estado.computador || "";
    const tituloVinculo = $("[data-vinculo-titulo]");
    const tituloAtual = pronta ? "Pronto para vincular" : estado.contaVinculo ? "Confira a conta e os quatro dígitos" : estado.confirmandoVinculo ? "Confirmando o vínculo" : "Vincule este computador";
    if (tituloVinculo.textContent !== tituloAtual) tituloVinculo.textContent = tituloAtual;
    $("[data-dica-vinculo]").hidden = Boolean(pronta || estado.contaVinculo || estado.confirmandoVinculo || estado.mensagemVinculo || estado.renovarCodigo);
    const acao = estado.confirmandoVinculo ? "Continuar" : estado.renovarCodigo ? "Gerar novo código" :
      estado.ligarNaAba && estado.codigoVinculo && !estado.etapaAba ? "Reativar" : "Ligar este computador";
    if (!esconder && ligar.textContent !== acao) ligar.textContent = acao;
    $("[data-codigo-vinculo]").hidden = !estado.codigoVinculo || Boolean(estado.contaVinculo);
    $("[data-codigo-valor]").textContent = estado.codigoVinculo || "";
    contaVinculo = typeof estado.contaVinculo?.conferencia === "string" && /^[0-9]{4}$/.test(estado.contaVinculo.conferencia) && estado.contaVinculo.conferencia.length === 4 ? estado.contaVinculo : null;
    $("[data-conta-vinculo]").hidden = !contaVinculo;
    const perguntaConta = contaVinculo ? "Permitir que a conta " + contaVinculo.email + " use este computador pelo ChatGPT?" : "";
    const codigoConta = !contaVinculo ? "" : estado.ligarNaAba
      ? "O site também mostra " + contaVinculo.conferencia + "? Se for diferente, cancele."
      : "Número de conferência " + contaVinculo.conferencia + ". É o mesmo que aparece na página do TCF Raio no navegador?";
    if ($("[data-conta-pergunta]").textContent !== perguntaConta) $("[data-conta-pergunta]").textContent = perguntaConta;
    if ($("[data-conta-conferencia]").textContent !== codigoConta) $("[data-conta-conferencia]").textContent = codigoConta;
    if (!atualizarAvisoInicio(estado, codigoMudou)) {
      // O que o agente vivo diz («Abrimos o site… clique em Sim, ligar este computador») vale na hora: o aviso
      // do clique não o segura por 8 s (regressão da 0.4.18 pega pelo pair-handoff.test).
      if (estado.mensagemVinculo && estado.agente !== false) {
        $("[data-vincular-status]").textContent = estado.mensagemVinculo;
        $("[data-vincular-status]").hidden = false;
      } else if (Date.now() <= avisoAte && !estado.contaVinculo && !estado.confirmandoVinculo && !estado.vinculado) {
        if (estado.codigoVinculo && codigoMudou) avisoSome = true;
      } else if (estado.confirmandoVinculo && !estado.agente) {
        $("[data-vincular-status]").textContent = "O TCF Raio parou antes de terminar a confirmação. Clique em Continuar.";
        $("[data-vincular-status]").hidden = false;
      } else if (estado.renovarCodigo && !estado.agente) {
        $("[data-vincular-status]").textContent = "O TCF Raio está parado. Clique em Gerar novo código para iniciá-lo e gerar um código novo.";
        $("[data-vincular-status]").hidden = false;
      } else if (estado.mensagemVinculo) {
        $("[data-vincular-status]").textContent = estado.mensagemVinculo;
        $("[data-vincular-status]").hidden = false;
      } else if (estado.renovarCodigo) {
        $("[data-vincular-status]").textContent = "Este código não vale mais. Clique em Gerar novo código.";
        $("[data-vincular-status]").hidden = false;
      } else if (estado.contaVinculo || (estado.codigoVinculo && (codigoMudou || avisoSome) && Date.now() > avisoAte)) {
        $("[data-vincular-status]").hidden = true; avisoSome = false;
      } else if (estado.codigoVinculo && codigoMudou) avisoSome = true;
    }
    if (estado.ligarNaAba) {
      if (!$("[data-aviso-perfil]")) {
        $("[data-dica-vinculo]").textContent = "Continue na aba onde baixou o TCF Raio. Fechou a aba? Use Outro jeito de ligar.";
        $("[data-vincular]").textContent = "Abrir no navegador padrão";
        const avisoPerfil = document.createElement("p");
        avisoPerfil.dataset.avisoPerfil = "";
        avisoPerfil.textContent = "O navegador padrão pode abrir outra conta ou perfil. Confira seu e-mail antes de continuar.";
        $("[data-vincular]").parentElement.before(avisoPerfil);
      }
      mostrarEspera(Boolean(pronta));
      if (estado.etapaAba && !pronta && !etapaAba) etapaAba = criarEtapa();
      if (contaVinculo) {
        etapaAba?.sair(true);
      }
      else etapaAba?.atualizar(pronta ? null : estado.etapaAba);
      if (window.tcfRaioJanela?.lateralVinculo && Boolean(contaVinculo) !== Boolean($("#decisao-aba"))) {
        if (contaVinculo) {
          const painel = document.createElement("section");
          painel.id = "decisao-aba";
          painel.setAttribute("aria-label","Confirme no computador");
          document.body.append(painel);
          painel.append($("[data-conta-vinculo]"),vincularStatus);
          document.documentElement.classList.add("aba-em-curso");
          window.tcfRaioJanela.lateralVinculo("decisao");
        } else restaurarDecisao();
      }
    }
    if (anterior !== contaVinculo?.id || (decisaoLocal && estado.mensagemVinculo !== decisaoLocal.mensagem)) {
      decisaoLocal = null;
      for (const seletor of ["[data-permitir-vinculo]", "[data-cancelar-vinculo]"]) $(seletor).disabled = false;
      if (!estado.mensagemVinculo) $("[data-vincular-status]").hidden = true;
    }
    if (!estado.vinculado) {
      if (!semVinculo && !primeira) {
        if (ppConectando) {
          ppCancelar.click();
          geracaoNavegador++;
          ppConectando = false;
          ppPedido = null;
          ppCancelar.hidden = true;
          ppStatus.hidden = true;
          filme.hidden = true;
        }
        manualSair();
        resultadoOficial("Conexão ainda não confirmada.");
        acessoFeito = false;
      }
      if (!semVinculo) { semVinculo = true; janela.classList.add("sem-vinculo"); show("vincular"); estadoTimer = setInterval(() => { if (!janela.hidden) olharEstado(); }, 1500); chegada.push(estadoTimer); }
    } else {
      const restaurar = primeira || semVinculo;
      if (semVinculo) { semVinculo = false; clearInterval(estadoTimer); janela.classList.remove("sem-vinculo"); show(estado.primeirosPassos ? "primeiros" : "geral"); }
      else if (primeira) show(wanted || (estado.primeirosPassos ? "primeiros" : "geral"));
      if (restaurar && estado.progressoInicial?.atualizarExtensao) $("[data-atualizar-extensao]").hidden = false;
    }
    if (contaVinculo && anterior !== contaVinculo.id) {
      show("vincular");
      if ($("#decisao-aba")) {
        const pergunta = $("[data-conta-pergunta]");
        pergunta.tabIndex = -1;
        pergunta.focus({preventScroll:true});
      } else {
      $("[data-conta-vinculo]").scrollIntoView?.({ block: "center" });
      $("[data-vinculo-titulo]").tabIndex = -1;
      $("[data-vinculo-titulo]").focus?.({ preventScroll: true });
      }
    }
    if (primeira) {
      situacaoPronta = true;
      mostrarQuandoPronta();
    }
  }
  olharEstado(true);
  const vincular = $("[data-vincular]"), vincularStatus = $("[data-vincular-status]");
  const ligar = $("[data-ligar-computador]");
  function tratarRespostaVinculo(estado, botao, mensagemAgenteVivo) {
    pararInicio();
    if (estado.iniciando) {
      iniciandoAte = Date.now() + 20_000;
      avisoAte = iniciandoAte;
      iniciandoCodigo = codigoAnterior;
      iniciandoMsg = ultimoEstado?.mensagemVinculo ?? null;
      vincularStatus.textContent = "Iniciando o TCF Raio… o código novo aparece em instantes.";
      vincularStatus.hidden = false;
      iniciarTimer = setTimeout(async () => {
        if (!iniciandoAte) return;
        iniciandoAte = 0;
        iniciarTimer = null;
        const atual = await call("/api/estado").catch(() => ultimoEstado);
        if (!atual?.agente) {
          vincularStatus.textContent = "Não foi possível iniciar o TCF Raio. Clique de novo; se continuar, abra «TCF Raio» pelo menu do computador.";
          vincularStatus.hidden = false;
          avisoAte = Date.now() + 20_000;
        }
        ligar.disabled = false;
        vincular.disabled = false;
      }, 20_000);
      chegada.push(iniciarTimer);
      return;
    }
    if (estado.agente) {
      vincularStatus.textContent = mensagemAgenteVivo;
      vincularStatus.hidden = false;
      avisoAte = Date.now() + 8000;
      chegada.push(setTimeout(() => { ligar.disabled = false; vincular.disabled = false; }, 8000));
      return;
    }
    vincularStatus.textContent = "Não foi possível iniciar o TCF Raio. Clique de novo; se continuar, abra «TCF Raio» pelo menu do computador.";
    vincularStatus.hidden = false;
    avisoAte = Date.now() + 8000;
    chegada.push(setTimeout(() => { ligar.disabled = false; vincular.disabled = false; }, 2000));
  }
  ligar.addEventListener("click", async () => {
    if (over || ligar.disabled) return;
    ligar.disabled = true;
    try {
      if (ultimoEstado?.ligarNaAba && !ultimoEstado.confirmandoVinculo) {
        if (!ultimoEstado.codigoVinculo || !ultimoEstado.agente || ultimoEstado.renovarCodigo) {
          const renovado = await call("/api/vinculo/renovar", {});
          tratarRespostaVinculo(renovado, ligar, "Aguarde o código e volte à aba de instalação.");
          return;
        }
        if (ultimoEstado.etapaAba?.fase === "espera") {
          ligar.disabled = false;
          return;
        }
        versaoAba++;
        const codigo = ultimoEstado.codigoVinculo;
        try {
          const resposta = await call("/api/vinculo/aba", {});
          if (over || ultimoEstado.codigoVinculo !== codigo || ultimoEstado.contaVinculo) return;
          pararInicio();
          avisoAte = 0;
          if (resposta.etapaAba.fase === "espera") {
            ultimoEstado.etapaAba = resposta.etapaAba;
            ligar.hidden = true;
            $("[data-dica-vinculo]").hidden = true;
            $("[data-vinculo-titulo]").textContent = "Pronto para vincular";
            mostrarEspera(true);
            etapaAba?.sair();
            window.tcfRaioJanela?.minimizar?.();
          } else {
            if (!etapaAba) etapaAba = criarEtapa();
            etapaAba.atualizar(resposta.etapaAba,true);
          }
        } catch (erro) {
          if (etapaAba?.visivel()) etapaAba.erro(erro.message);
          else throw erro;
        } finally { versaoAba++; ligar.disabled = false; }
        return;
      }
      const estado = await call("/api/vinculo/ligar", {});
      tratarRespostaVinculo(estado, ligar, "Abrindo o site no seu navegador…");
    } catch (failure) {
      vincularStatus.textContent = failure.message;
      vincularStatus.hidden = false;
      avisoAte = Date.now() + 8000;
      chegada.push(setTimeout(() => { ligar.disabled = false; }, 8000));
    }
  });
  const copiarVinculo = $("[data-copiar-vinculo]");
  // O código e os endereços usam o mesmo atalho quando a área de transferência falha.
  function copiarEndereco(copy, address, rotulo, aoCopiar, aoSelecionar) {
    copy.addEventListener("click", async () => {
      aoCopiar?.();
      let done = false;
      try { await navigator.clipboard.writeText(address.textContent); done = true; }
      catch {
        // Revelar o texto antes de selecionar o endereço para cópia manual.
        aoSelecionar?.();
        const range = document.createRange();
        range.selectNodeContents(address);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      copy.textContent = done ? "Copiado!" : ((/Mac/.test(navigator.platform || "")) ? "Selecionado: aperte ⌘C" : "Selecionado: aperte Ctrl+C");
      setTimeout(() => (copy.textContent = rotulo), 2500);
    });
  }
  copiarEndereco(copiarVinculo, $("[data-codigo-valor]"), "Copiar");
  vincular.addEventListener("click", async () => {
    if (over || vincular.disabled) return;
    vincular.disabled = true;
    try {
      const estado = await call(ultimoEstado?.ligarNaAba ? "/api/vinculo/ligar" : "/api/vincular", {});
      tratarRespostaVinculo(estado, vincular, "Abrindo o navegador… Entre com o seu e-mail lá e depois volte: esta janela continua sozinha.");
    } catch (failure) {
      vincularStatus.textContent = failure.message;
      vincularStatus.hidden = false;
      avisoAte = Date.now() + 8000;
      chegada.push(setTimeout(() => { vincular.disabled = false; }, 8000));
    }
  });

  for (const [seletor, action] of [["[data-permitir-vinculo]", "allow"], ["[data-cancelar-vinculo]", "cancel"]]) {
    $(seletor).addEventListener("click", async () => {
      if (over || !contaVinculo || decisaoLocal) return;
      const claim = contaVinculo.id;
      const buttons = [$("[data-permitir-vinculo]"), $("[data-cancelar-vinculo]")];
      const envio = decisaoLocal = { mensagem: ultimoEstado.mensagemVinculo };
      buttons.forEach(b => b.disabled = true);
      try {
        await call("/api/vinculo/decidir", { claim, action });
        if (envio !== decisaoLocal) return;
        chegada.push(setTimeout(() => {
          if (envio !== decisaoLocal) return;
          decisaoLocal = null;
          buttons.forEach(b => b.disabled = false);
          vincularStatus.textContent = "Sem resposta. Confira o pedido e tente novamente.";
        }, 15000));
        vincularStatus.textContent = action === "allow" ? "Confirmando no computador…" : "Cancelando…";
      } catch (failure) {
        if (envio !== decisaoLocal) return;
        decisaoLocal = null;
        buttons.forEach(b => b.disabled = false);
        vincularStatus.textContent = failure.message;
      }
      vincularStatus.hidden = false;
    });
  }

  // Antes dos primeiros passos, quem está chegando responde o que o ChatGPT pode usar aqui.
  // É a mesma gravação da seção Arquivos: a pergunta só a traz para a frente.
  const acessoPainel = $('[data-painel="primeiros"]'), acessoCaixa = $("[data-acesso]"), acessoChips = $("[data-acesso-chips]");
  const acessoOps = [...document.querySelectorAll("[data-acesso-op]")], acessoContinuar = $("[data-acesso-continuar]");
  const acessoErro = $("[data-acesso-erro]"), acessoConta = $("[data-acesso-conta]"), acessoNova = $("[data-acesso-nova]");
  const acessoOutra = $("[data-acesso-outra]"), acessoNovaCaixa = $("[data-acesso-nova-caixa]");
  let acessoModo = "pastas", acessoPastas = [], acessoAberto = false, acessoFeito = false, acessoGravando = false;
  function acessoDesenhar() {
    for (const op of acessoOps) op.setAttribute("aria-checked", String(op.dataset.acessoOp === acessoModo));
    $("[data-acesso-pastas]").hidden = acessoModo !== "pastas";
    for (const chip of acessoChips.children) chip.setAttribute("aria-pressed", String(acessoPastas.includes(chip.dataset.caminho)));
    const n = acessoPastas.length;
    acessoConta.textContent = acessoModo === "tudo" ? "O computador inteiro" : n === 0 ? "Marque pelo menos uma pasta" : n === 1 ? "1 pasta liberada" : n + " pastas liberadas";
    acessoContinuar.disabled = acessoGravando || (acessoModo === "pastas" && n === 0);
  }
  function acessoChip(nome, caminho) {
    const chip = document.createElement("button");
    chip.type = "button"; chip.textContent = nome; chip.dataset.caminho = caminho; chip.title = caminho;
    chip.addEventListener("click", () => {
      acessoPastas = acessoPastas.includes(caminho) ? acessoPastas.filter((outra) => outra !== caminho) : [...acessoPastas, caminho];
      acessoErro.hidden = true; acessoDesenhar();
    });
    acessoChips.append(chip);
  }
  async function acessoAbrir() {
    acessoAberto = true;
    // Primeira escolha no Windows. A permissão do navegador é independente das pastas.
    if (typeof atualizarChrome === "function" && ["ausente","sem-prova"].includes(known)) boxes.navegador.checked = false;
    acessoPainel.classList.add("escolhendo-acesso"); acessoCaixa.hidden = false;
    const vista = await call("/api/permissoes").catch(() => null);
    acessoChips.replaceChildren();
    for (const item of vista?.sugestoes ?? []) acessoChip(item.nome, item.caminho);
    acessoDesenhar();
  }
  function acessoFechar() {
    acessoFeito = true;
    atualizarTesteExistente();
    acessoPainel.classList.remove("escolhendo-acesso"); acessoCaixa.hidden = true;
    if (typeof atualizarChrome === "function") cartoes[0].querySelector("button.principal")?.scrollIntoView({block:"center"});
  }
  function acessoOlhar(estado) {
    if (over || acessoFeito || acessoAberto) return;
    if (estado.vinculado && estado.primeirosPassos && estado.acessoEscolhido === false) acessoAbrir();
  }
  for (const op of acessoOps) op.addEventListener("click", () => { acessoModo = op.dataset.acessoOp; acessoErro.hidden = true; acessoDesenhar(); });
  function acessoAdicionar() {
    const texto = acessoNova.value.trim();
    if (!texto) return;
    if (![...acessoChips.children].some((chip) => chip.dataset.caminho === texto)) acessoChip(texto, texto);
    if (!acessoPastas.includes(texto)) acessoPastas = [...acessoPastas, texto];
    acessoNova.value = ""; acessoErro.hidden = true; acessoDesenhar();
    acessoOutraFechar();
  }
  // «+ Outra pasta…» abre o campo só quando a pessoa quer (menos coisa na tela de chegada).
  function acessoOutraFechar() { acessoNovaCaixa.hidden = true; acessoOutra.hidden = false; }
  acessoOutra.addEventListener("click", () => { acessoOutra.hidden = true; acessoNovaCaixa.hidden = false; acessoNova.focus(); });
  $("[data-acesso-adicionar]").addEventListener("click", acessoAdicionar);
  acessoNova.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); acessoAdicionar(); }
    else if (event.key === "Escape" && !acessoNova.value.trim()) { event.preventDefault(); acessoOutraFechar(); acessoOutra.focus(); }
  });
  acessoContinuar.addEventListener("click", async () => {
    if (locked || acessoGravando) return;
    acessoGravando = true; acessoErro.hidden = true; acessoDesenhar();
    // Enquanto o «Continuar» grava, nenhum controle da janela muda (nem na tela): o que vai é o que
    // estava marcado no clique (auditoria final, Astra).
    form.inert = true;
    try {
      // A pergunta escolhe só o alcance (pastas ou o computador inteiro). As outras opções ficam
      // como estão na tela (a pessoa pode ter ligado «Somente leitura» em Arquivos com a pergunta
      // aberta). A gravação entra na MESMA fila das outras mudanças e, enquanto ela anda, nenhuma
      // outra mudança da janela grava (uma gravação atrasada da aba Arquivos levaria o alcance antigo).
      const minha = queue.then(() => call("/api/permissoes", { arquivos: acessoModo, pastas: acessoModo === "pastas" ? [...acessoPastas] : [], somenteLeitura: boxes.leitura.checked, terminal: wantsTerminal, navegador: boxes.navegador.checked }));
      queue = minha.catch(() => {});
      const vista = await minha;
      known = vista.marca; draw(vista);
      // O que ficou no disco não é o que a pergunta gravou (mudou fora desta janela no meio): a
      // pergunta continua aberta, e a tela mostra o que vale agora.
      if (vista.fora) {
        $("[data-mudou-fora]").hidden = false;
        acessoErro.textContent = "As configurações mudaram fora desta janela. Confira e clique em Continuar de novo.";
        acessoErro.hidden = false;
        return;
      }
      await call("/api/acesso-escolhido", {});
      acessoFechar();
    } catch (failure) {
      acessoErro.textContent = failure.status === 400 ? failure.message : "Não deu para gravar agora. Tente de novo.";
      acessoErro.hidden = false;
    } finally { acessoGravando = false; if (!locked) form.inert = false; acessoDesenhar(); }
  });

  // O navegador é opcional e não inicia nem conclui a conexão do plugin.
  // Pede ao agente (arquivo-pedido) e consulta o resultado a cada 1 s até o prazo.
  async function pedir(caminho, { parcial, fim, prazoMs, corpo = {}, aoPedir, invalido }) {
    let id;
    try { ({ id } = await call(caminho, corpo)); aoPedir?.(id); }
    catch (failure) { return fim({ estado: "falhou", mensagem: failure.message || "Não foi possível pedir ao TCF Raio." }); }
    const limite = Date.now() + prazoMs;
    let consultando = false;
    const timer = setInterval(async () => {
      if (over || invalido?.()) return clearInterval(timer);
      if (consultando) return;
      if (Date.now() >= limite) { clearInterval(timer); return fim({ estado: "falhou", mensagem: "O TCF Raio não respondeu a tempo. Confira se ele está aberto e tente de novo." }); }
      consultando = true;
      const res = await call(caminho + "?id=" + encodeURIComponent(id)).catch(() => null);
      consultando = false;
      if (over || invalido?.()) return clearInterval(timer);
      // «fase» é o aviso de que a loja abriu e o programa espera a instalação da extensão.
      if (res && res.estado === "em_andamento" && res.fase) return parcial(res);
      if (!res || res.estado === "em_andamento") return;
      if (res.estado === "aguardando_permitir") return parcial(res);
      clearInterval(timer);
      fim(res);
    }, 1000);
    chegada.push(timer);
  }
  const nota = (alvo, estado, mensagem) => {
    alvo.className = estado === "conectado" ? "ok-conectado" : estado === "falhou" || estado === "sem_navegador" ? "erro" : estado === "em_andamento" ? "nota" : "aceite";
    // Recibo gravado por uma versão anterior ainda cita o botão antigo.
    mensagem = String(mensagem || "").replace(/Iniciar novamente/g, "Continuar").replace(/^Você parou a configuração\\. /, "Parado. ");
    alvo.textContent = mensagem;
    alvo.hidden = !mensagem;
  };
  const ppAbrir = $("[data-pp-abrir]"), ppStatus = $("[data-pp-status]");
  // Dois caminhos: «loja» (o Chrome da pessoa com a extensão da Chrome Web Store, o principal) e
  // «proprio» (o navegador separado do TCF Raio, a reserva). O último escolhido vale para reconectar.
  const ppProprio = $("[data-pp-proprio]"), ppCancelar = $("[data-pp-cancelar]");
  let ppModo = "loja", ppPedido = null;
  // As setas mostram instruções da fase atual. O agente confirma a conexão.
  const filme = $("[data-guia-filme]"), filmePontos = [...document.querySelectorAll("[data-guia-pontos] i")];
  // As fotos chegam por conexões novas e podem demorar alguns segundos: até lá, um aviso no lugar da caixa branca só com o
  // anel (VM, 13/12: ~7 s de caixa vazia na primeira abertura depois de instalar).
  try {
    const fotoCaixa = filme.querySelector(".guia-foto"), fotos = [...fotoCaixa.querySelectorAll("img")];
    // «complete» também vale para a foto que falhou: uma imagem com erro não prende o aviso para sempre (revisão Sol).
    const fotosProntas = () => { if (fotos.every((i) => i.complete)) fotoCaixa.dataset.pronta = "1"; };
    fotos.forEach((i) => { i.addEventListener("load", fotosProntas); i.addEventListener("error", fotosProntas); });
    fotosProntas();
  } catch {}
  let filmeFaixa = [0, 0];
  const filmeIr = (n) => {
    const cena = Math.max(filmeFaixa[0], Math.min(n, filmeFaixa[1]));
    filme.dataset.cena = String(cena);
    filmePontos.forEach((p, i) => p.classList.toggle("atual", i === cena));
    $("[data-guia-ant]").disabled = cena === filmeFaixa[0];
    $("[data-guia-prox]").disabled = cena === filmeFaixa[1];
  };
  const filmeFase = (inicio, fim = inicio) => {
    if (filmeFaixa[0] === inicio && filmeFaixa[1] === fim) return;
    filmeFaixa = [inicio, fim]; filmeIr(inicio);
  };
  $("[data-guia-ant]").addEventListener("click", () => filmeIr(Number(filme.dataset.cena) - 1));
  $("[data-guia-prox]").addEventListener("click", () => filmeIr(Number(filme.dataset.cena) + 1));
  filmeIr(0);
  const filmeSegue = (res) => {
    if (res.estado === "conectado") filmeFase(6);
    else if (res.codigo) filmeFase(4, 5);
    else if (res.fase === "instalar") filmeFase(1, 3);
    filme.hidden = !(res.estado === "conectado" || res.codigo || res.fase === "instalar");
  };
  // O instalador grava navegador-estado.json. Sem o arquivo, o botão fica como hoje.
  // A tela já consulta de tempos em tempos: quando a fase vira pronto, o botão liga sozinho.
  const ppTentar = $("[data-pp-tentar]");
  let ppConectando = false, ppNav = null;
  const ppTextoNavegador = (info) => {
    if (!info || !info.fase || info.fase === "pronto") return "";
    if (info.fase === "falhou") return "Não deu para baixar o navegador";
    if (info.fase === "baixando") {
      if (info.total > 0) return "Baixando o navegador do TCF Raio… " + Math.min(100, Math.floor((info.bytes * 100) / info.total)) + "%";
      return "Baixando o navegador do TCF Raio…";
    }
    if (info.fase === "verificando") return "Conferindo o navegador do TCF Raio…";
    return "Preparando o navegador do TCF Raio…";
  };
  function ppAplicarNavegador(info) {
    ppNav = info;
    const livre = !info || !info.fase || info.fase === "pronto";
    // O download do navegador do TCF Raio só trava (e só aparece para) o caminho de reserva.
    if (!ppConectando) ppProprio.disabled = !livre;
    ppProprio.title = livre ? "" : ppTextoNavegador(info);
    // Download falhou: o botão de baixar de novo aparece nos dois caminhos (sem ele a reserva ficava sem saída).
    ppTentar.hidden = !(info && info.fase === "falhou");
    if (!ppTentar.hidden) ppTentar.disabled = ppConectando;
    if (ppModo !== "proprio") return;
    if (ppConectando) return;
    if (livre) {
      if (ppStatus.dataset.navegador) { ppStatus.hidden = true; ppStatus.textContent = ""; ppStatus.dataset.navegador = ""; }
      return;
    }
    const texto = ppTextoNavegador(info);
    nota(ppStatus, info.fase === "falhou" ? "falhou" : "em_andamento", texto);
    ppStatus.dataset.navegador = info.fase;
  }
  let consultandoDownload = false;
  async function ppOlharNavegador() {
    if (over || !ultimoEstado?.vinculado || consultandoDownload) return;
    consultandoDownload = true;
    const info = await call("/api/navegador").catch(() => null);
    consultandoDownload = false;
    if (over || !info) return;
    ppAplicarNavegador(info);
  }
  chegada.push(setInterval(ppOlharNavegador, 1000));
  ppTentar.addEventListener("click", async () => {
    if (over || ppTentar.disabled || ppTentar.hidden) return;
    ppTentar.disabled = true;
    try { await call("/api/navegador/tentar", {}); }
    catch (failure) { nota(ppStatus, "falhou", failure.message || "Não deu para baixar o navegador"); }
  });
  let organizarTeste, geracaoNavegador = 0;
  const ppConectar = (modo) => {
    if (over || ppConectando || locked || !ultimoEstado?.vinculado) return;
    const geracao = ++geracaoNavegador;
    const teste = modo === "teste";
    const vinculoDoTeste = ultimoEstado.geracaoVinculo;
    organizarTeste?.(teste);
    ppModo = modo;
    ppConectando = true;
    atualizarTesteExistente();
    ppAbrir.disabled = true; ppProprio.disabled = true;
    ppProprio.parentElement.hidden = false;
    ppPedido = null; ppCancelar.hidden = false; ppCancelar.disabled = false;
    ppStatus.dataset.navegador = "";
    const loja = modo === "loja";
    nota(ppStatus, "em_andamento", teste ? "Testando a extensão…" : loja ? "Procurando a extensão TCF Raio no seu Chrome…" : "Abrindo o navegador do TCF Raio…");
    // Reserva: a foto só volta na hora do código. Loja: o filme segue visível, nas cenas da instalação.
    $("[data-ajuda-loja]").open = false;
    filme.hidden = true; filmeFase(0);
    ppAbrir.textContent = "Conectar meu Chrome";
    pedir("/api/conectar-navegador", {
      corpo: loja || teste ? { modo } : {},
      invalido: () => geracao !== geracaoNavegador,
      aoPedir: (id) => {
        if (geracao !== geracaoNavegador) {
          call("/api/conectar-navegador/cancelar", { id }).catch(() => {});
          return;
        }
        ppPedido = id;
        if (ppCancelar.disabled) {
          ppCancelar.disabled = false;
          ppCancelar.click();
        }
      },
      // Loja: a pessoa ainda vai instalar a extensão (o programa espera até 10 minutos por ela).
      prazoMs: teste ? 60000 : loja ? 900000 : 240000,
      parcial: (res) => {
        if (!teste) filmeSegue(res);
        if (res.fase === "instalar" || res.codigo) {
          const indice = res.codigo ? 5 : 2;
          filme.querySelector(".guia-falas li:nth-child(" + indice + ") strong").textContent = res.mensagem;
          nota(ppStatus, res.estado, res.mensagem || "");
        } else nota(ppStatus, res.estado, res.mensagem || "");
      },
      fim: (res) => {
        if (over || !ppConectando || geracao !== geracaoNavegador) return;
        if (teste && (ppCancelar.disabled || vinculoDoTeste !== ultimoEstado?.geracaoVinculo || !boxes.navegador.checked))
          res = { estado: "parado", mensagem: "Teste interrompido. Confira o vínculo e a permissão antes de testar novamente." };
        if (res.estado === "conectado" && ppCancelar.disabled)
          res = { estado: "falhou", mensagem: "Conexão não confirmada. Tente novamente." };
        ppConectando = false; ppPedido = null; ppCancelar.hidden = true;
        nota(ppStatus, res.estado, res.mensagem || "");
        if (!teste) {
          filmeSegue(res);
          $("[data-atualizar-extensao]").hidden = !res.atualizarExtensao;
        } else if (!ppStatus.closest("[hidden]")) ppStatus.scrollIntoView({block:"nearest"});
        if (res.estado !== "conectado") { ppAbrir.disabled = false; ppAbrir.textContent = res.acao === "reabrir_loja" ? "Abrir a loja novamente" : "Conectar meu Chrome"; ppAplicarNavegador(ppNav); }
        atualizarTesteExistente();
      },
    });
  };
  ppAbrir.addEventListener("click", () => { if (!ppAbrir.disabled) ppConectar("loja"); });
  ppProprio.addEventListener("click", () => { if (!ppProprio.disabled) ppConectar("proprio"); });
  // Cancelar: o programa para a espera na consulta seguinte e devolve os botões.
  ppCancelar.addEventListener("click", () => {
    if (over || !ppConectando || ppCancelar.disabled) return;
    if (!ppPedido) { ppCancelar.disabled = true; return; }
    const cancelado = ppPedido;
    ppCancelar.disabled = true;
    call("/api/conectar-navegador/cancelar", { id: cancelado }).catch(() => { if (ppPedido === cancelado) ppCancelar.disabled = false; });
  });
  const cartoes = [...document.querySelectorAll("[data-oficial]")];
  let manualAtiva = null, abrindo = false, liberarAbertura = 0;
  const emTodos = (alvo, alterar) => {
    for (const cartao of cartoes) alterar(cartao.querySelector("[data-oficial-" + alvo + "]"));
  };
  function aviso(texto) {
    emTodos("aviso", el => { el.hidden = !texto; el.textContent = texto; });
  }
  function proximaAcao(nome) {
    if (nome === "abrir" && typeof podeMinimizar !== "undefined" && podeMinimizar && ultimoEstado?.primeirosPassos) nome = "voltar";
    const instrucao = {
      voltar: "Vamos minimizar. Na aba de autorização já aberta, confira a conta, atualize a lista, escolha este computador e autorize. Se fechou a aba, copie o link para o mesmo perfil.",
      abrir: "Abra a ficha do raio amarelo e escolha Conectar.",
      verificar: "Após autorizar este computador no perfil certo, volte aqui para verificar.",
      testar: "Confirme a ficha do raio amarelo, o perfil e o espaço do ChatGPT antes de testar.",
      copiar: "Cole o link no perfil do ChatGPT que você quer usar."
    };
    emTodos("instrucao", el => { el.textContent = instrucao[nome]; });
    for (const acao of ["voltar", "abrir", "verificar", "testar", "copiar"])
      emTodos(acao, el => el.classList.toggle("principal", nome === acao));
    if (typeof atualizarChrome === "function" && ultimoEstado?.vinculado && !manualAtiva)
      cartoes[0].querySelector("[data-oficial-" + nome + "]")?.scrollIntoView({block:"nearest"});
  }
  async function abrirOficial() {
    if (locked || over || abrindo || Date.now() < liberarAbertura) return;
    descartarConsulta();
    const vez = vezConsulta;
    const superada = () => over || vez !== vezConsulta || manualAtiva || !ultimoEstado?.vinculado;
    aviso("");
    if (!manualAtiva) resultadoOficial("Conexão ainda não confirmada.");
    abrindo = true;
    atualizarTesteExistente();
    try {
      await call("/api/plugin-oficial", {});
      if (superada()) return;
      proximaAcao("verificar");
      aviso("Confira o navegador padrão. Se a ficha não aparecer, copie o link.");
      liberarAbertura = Date.now() + 8000;
      chegada.push(setTimeout(() => atualizarTesteExistente(), 8050));
    } catch (erro) {
      if (superada()) return;
      proximaAcao("copiar");
      aviso((erro.message || "A ficha não abriu.") + " Copie o link para o perfil correto.");
    } finally {
      abrindo = false;
      atualizarTesteExistente();
    }
  }
  function resultadoOficial(texto, ok = false) {
    emTodos("etapa", el => { el.textContent = ok ? "3 de 3 · Leitura confirmada" : manualAtiva ? "3 de 3 · Teste em andamento" : "3 de 3 · Conectar e testar"; });
    emTodos("guia", el => { el.hidden = ok || Boolean(manualAtiva); });
    emTodos("concluir", el => { el.hidden = !ok; });
    $("[data-pp-pular]").hidden = ok;
    emTodos("resultado", el => nota(el, ok ? "conectado" : "em_andamento", texto));
  }
  function manualSair() {
    const atual = manualAtiva;
    manualAtiva = null;
    if (!atual) return;
    clearTimeout(atual.timer);
    resultadoOficial("Conexão ainda não confirmada.");
    if (atual.id) call("/api/teste-manual", { acao: "sair", id: atual.id }).catch(() => {});
    emTodos("pedido", el => { el.hidden = true; });
    atualizarTesteExistente();
  }
  async function testarOficial() {
    if (over || locked || manualAtiva || !ultimoEstado?.vinculado) return;
    descartarConsulta();
    aviso("");
    const atual = { inicio: Date.now(), sondagens: 0, confirmacoes: 0 };
    manualAtiva = atual;
    atualizarTesteExistente();
    resultadoOficial("Preparando o teste…");
    try {
      const teste = await call("/api/teste-manual", { acao: "iniciar" });
      if (manualAtiva !== atual || over) {
        call("/api/teste-manual", { acao: "sair", id: teste.id }).catch(() => {});
        return;
      }
      atual.id = teste.id;
      emTodos("texto", el => { el.textContent = teste.pedido; });
      emTodos("pedido", el => { el.hidden = false; });
      resultadoOficial("Aguardando a busca do plugin oficial neste computador por até 10 minutos.");
      async function conferir() {
        if (manualAtiva !== atual || over) return;
        const venceu = () => Date.now() < atual.inicio || Date.now() - atual.inicio >= 600000;
        const parar = texto => {
          manualSair();
          proximaAcao("verificar");
          resultadoOficial(texto);
        };
        const fim = "Sem confirmação. Confira o perfil e o computador e prepare outro teste.";
        if (venceu()) return parar(fim);
        let resposta, encerrada = false;
        try { resposta = await call("/api/teste-manual", { acao: "conferir", id: atual.id }); }
        catch (erro) { encerrada = [400, 401, 403, 404, 409, 410].includes(erro?.status); }
        if (manualAtiva !== atual || over) return;
        if (encerrada || venceu()) return parar(fim);
        const mesma = resposta?.id === atual.id;
        if (mesma && resposta.incompativel)
          return parar("Busca recebida sem identificação da conexão. Feche e reabra o TCF Raio. Aguarde alguns minutos e prepare outro teste na ficha oficial.");
        if (mesma && resposta.formato)
          return parar("O nome foi alterado na busca. Prepare outro teste e envie o pedido copiado, sem acrescentar espaços ou extensão.");
        if (mesma && resposta.semResposta)
          return parar("Não conseguimos confirmar. Confira a internet e verifique a autorização antes de testar novamente.");
        if (mesma && resposta.recusada)
          return parar("Não foi possível confirmar este computador. Confira o vínculo no painel antes de testar novamente.");
        if (mesma && resposta.autorizacao === false)
          return parar("A conexão usada na busca não está ativa. Confira a conta e reconecte apenas o TCF Raio oficial.");
        // Uma vez identificado o recibo, nunca voltar à fase de espera nesta tentativa.
        if (!mesma && resposta) return parar(fim);
        const confirmando = atual.confirmacoes > 0 || resposta?.autorizacao === null;
        if (!resposta || resposta.temporaria || resposta.autorizacao === null) {
          const falhas = confirmando ? atual.confirmacoes++ : atual.sondagens++;
          const espera = [2500, 5000, 10000][falhas];
          if (!espera) return parar("Não conseguimos confirmar. Confira a conexão e prepare outro teste.");
          resultadoOficial(confirmando
            ? "Falha temporária. Vamos conferir de novo em alguns segundos. Não reenvie o pedido."
            : "Falha temporária. Vamos conferir novamente em alguns segundos.");
          atual.timer = setTimeout(conferir, Math.min(espera, 600000 - (Date.now() - atual.inicio)));
          return;
        }
        if (mesma && resposta.ok === true) {
          manualSair();
          resultadoOficial("Teste concluído. Este computador executou a busca pela conexão de arquivos.", true);
          call("/api/primeiros-passos", {}).catch(() => {});
          return;
        }
        if (confirmando || resposta.ok !== false) return parar(fim);
        atual.sondagens = 0;
        resultadoOficial(Date.now() - atual.inicio < 30000
          ? "Aguardando a busca do plugin oficial neste computador."
          : "Já enviou? Confira o perfil e o computador. Se o nome mudou, cancele e prepare outro teste.");
        atual.timer = setTimeout(conferir, 2500);
      }
      atual.timer = setTimeout(conferir, 2500);
    } catch (erro) {
      if (manualAtiva !== atual) return;
      manualSair();
      resultadoOficial(erro?.status === 409 ? erro.message : "Não foi possível preparar o teste. Confira o vínculo e tente novamente.");
    }
  }
  for (const cartao of cartoes) {
    const campo = nome => cartao.querySelector("[data-oficial-" + nome + "]");
    campo("concluir").addEventListener("click", () => {
      if (!campo("concluir").hidden && !over && !locked) $("[data-fechar]").click();
    });
    campo("voltar").addEventListener("click", () => {
      descartarConsulta();
      aviso("");
      proximaAcao("verificar");
      if (typeof podeMinimizar !== "undefined" && podeMinimizar && !locked && !over) window.tcfRaioJanela.minimizar();
      campo("instrucao").textContent = "Volte à aba de autorização já aberta e atualize a lista. Escolha este computador e volte aqui para verificar.";
    });
    campo("verificar").addEventListener("click", verificarAutorizacao);
    campo("cancelar").addEventListener("click", manualSair);
    campo("abrir").addEventListener("click", abrirOficial);
    campo("testar").addEventListener("click", testarOficial);
    copiarEndereco(campo("copiar"), campo("url"), "Copiar link", () => {
      descartarConsulta();
      aviso("");
      campo("ajuda").open = false;
      call("/api/copiar-oficial", {}).catch(() => {});
      proximaAcao("verificar");
    }, () => { campo("ajuda").open = true; });
    copiarEndereco(campo("copiar-teste"), campo("texto"), "Copiar pedido");
  }
  $("[data-pp-pular]").addEventListener("click", () => {
    manualSair();
    call("/api/primeiros-passos", {}).catch(() => {});
    show("geral");
  });

  let verificando = false, vezConsulta = 0;
  function mostrarConsulta(texto) {
    emTodos("consulta", el => { el.hidden = !texto; el.textContent = texto; });
  }
  function descartarConsulta() {
    vezConsulta++;
    mostrarConsulta("");
  }
  async function verificarAutorizacao() {
    if (over || locked || verificando || manualAtiva || !ultimoEstado?.vinculado || document.hidden) return;
    aviso("");
    const vez = ++vezConsulta;
    verificando = true;
    atualizarTesteExistente();
    mostrarConsulta("Verificando neste computador…");
    const inicio = Date.now();
    let ativa;
    try { ({ ativa } = await call("/api/verificar-conexao", {})); } catch {}
    verificando = false;
    atualizarTesteExistente();
    if (vez !== vezConsulta || over || !ultimoEstado?.vinculado || document.hidden) return;
    if (Date.now() < inicio || Date.now() - inicio >= 9000) ativa = null;
    setTimeout(() => { if (vez === vezConsulta) descartarConsulta(); }, 30000);
    proximaAcao(ativa === true ? "testar" : ativa === false ? "abrir" : "verificar");
    mostrarConsulta(ativa === true
      ? "Há uma autorização de arquivos para este computador. Use o teste para confirmar a leitura."
      : ativa === false ? "Nenhuma autorização de arquivos ativa aqui. Se já aparece conectado, veja a ajuda acima."
      : "Não foi possível verificar agora. Confira a internet e o programa. Não desconecte nada por este aviso.");
  }
  function atualizarTesteExistente(limpar = false) {
    const computador = ultimoEstado?.computador || "Este computador";
    emTodos("computador", el => { if (el.textContent !== computador) el.textContent = computador; });
    if (limpar || !ultimoEstado?.vinculado) {
      descartarConsulta();
      aviso("");
      proximaAcao("abrir");
    }
    emTodos("verificar", el => { el.disabled = verificando || Boolean(manualAtiva) || locked || over || !ultimoEstado?.vinculado; });
    const bloqueado = locked || over || !ultimoEstado?.vinculado || !(acessoFeito || ultimoEstado.acessoEscolhido);
    ppAbrir.disabled = bloqueado || ppConectando;
    ppProprio.disabled = ppAbrir.disabled || Boolean(ppNav?.fase && ppNav.fase !== "pronto");
    if (typeof atualizarChrome === "function") atualizarChrome(bloqueado);
    if (!ppTentar.hidden) ppTentar.disabled = ppConectando;
    emTodos("cancelar", el => { el.hidden = !manualAtiva; });
    emTodos("abrir", el => { el.disabled = bloqueado || abrindo || Date.now() < liberarAbertura; });
    emTodos("testar", el => { el.disabled = bloqueado || Boolean(manualAtiva); });
  }

  /* GUIA_WINDOWS */
  const choosing = () => select.value === "pastas" && !folders.length;
  const filesNow = () => (choosing() ? sentFiles : { arquivos: select.value, pastas: select.value === "pastas" ? [...folders] : [] });
  function say(target, text) {
    clearTimeout(timer);
    error.hidden = ok.hidden = true;
    if (!text) return;
    target.textContent = text;
    target.hidden = false;
    if (target === ok) timer = setTimeout(() => (ok.hidden = true), 2500);
  }
  function drawFolders() {
    list.replaceChildren();
    if (!folders.length) { const empty = document.createElement("li"); empty.className = "vazio"; empty.textContent = "Nenhuma pasta escolhida ainda."; list.append(empty); }
    for (const folder of folders) {
      const item = document.createElement("li"), name = document.createElement("span"), remove = document.createElement("button");
      name.textContent = folder; remove.type = "button"; remove.textContent = "Tirar";
      // A última pasta não sai daqui: uma lista vazia não é uma escolha que possa valer.
      remove.disabled = folders.length === 1;
      remove.addEventListener("click", () => {
        if (locked || folders.length <= 1) return;
        folders = folders.filter((other) => other !== folder);
        drawFolders();
        apply();
      });
      item.append(name, remove); list.append(item);
    }
    $("[data-nota-ultima]").hidden = !(select.value === "pastas" && folders.length === 1);
  }
  function add(folder) {
    const text = folder.trim();
    if (!text || locked) return;
    if (!folders.includes(text)) folders.push(text);
    drawFolders();
    apply();
  }
  // Mostra as chaves conforme a escolha de arquivos que vale (ou vai valer com este pedido):
  // o terminal só fica ligado com o computador inteiro liberado e podendo alterar.
  function sync() {
    const limited = filesNow().arquivos === "pastas" || boxes.leitura.checked;
    $("[data-pastas]").hidden = select.value !== "pastas";
    $("[data-nota-pastas]").hidden = !choosing();
    $("[data-nota-ultima]").hidden = !(select.value === "pastas" && folders.length === 1);
    boxes.terminal.disabled = limited;
    boxes.terminal.checked = !limited && wantsTerminal;
    $("[data-nota-terminal]").hidden = !limited;
    $("[data-nota-navegador]").hidden = !(limited && boxes.navegador.checked);
  }
  function drawSummary(rules) {
    const lines = rules.semProva ? ["Nada liberado: este computador ainda não está vinculado ao TCF Raio (ou a pasta interna não confere)."] : rules.ilegivel ? ["Nada liberado: o arquivo de permissões está ilegível."] : [
      rules.pastas ? "Arquivos: só em " + rules.pastas.join(", ") : "Arquivos: o computador inteiro",
      rules.somenteLeitura ? "Somente leitura: o TCF Raio não altera arquivos" + (rules.navegador ? " (um download que um site mandar ainda é salvo pelo Chrome)" : "") : "Pode criar, alterar e mover arquivos",
      rules.pastas && rules.navegador && !rules.somenteLeitura ? "Um download que um site mandar é salvo pelo Chrome na pasta de downloads dele, fora das pastas liberadas" : null,
      rules.terminal ? "Terminal: ligado" : "Terminal: desligado",
      rules.navegador ? "Navegador: ligado" : "Navegador: desligado",
    ];
    $("[data-resumo]").replaceChildren(...lines.filter(Boolean).map((text) => { const item = document.createElement("li"); item.textContent = text; return item; }));
  }
  // Põe na tela o que está gravado. keepFiles: o dono está no meio da primeira escolha de
  // pastas; essa escolha em andamento fica, e só as outras chaves e o resumo são trocados.
  function draw(view, keepFiles = false) {
    if (!keepFiles) {
      select.value = view.salvo.arquivos;
      folders = [...view.salvo.pastas];
      sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
    }
    boxes.leitura.checked = view.salvo.somenteLeitura;
    wantsTerminal = view.salvo.terminal;
    boxes.navegador.checked = typeof atualizarChrome === "function" && acessoAberto && !acessoFeito &&
      ["ausente","sem-prova"].includes(view.marca) ? false : view.salvo.navegador;
    if (typeof atualizarChrome === "function") atualizarTesteExistente();
    $("[data-ilegivel]").hidden = !view.ilegivel;
    suggestions.replaceChildren(...view.sugestoes.map((item) => {
      const button = document.createElement("button");
      button.type = "button"; button.textContent = "+ " + item.nome;
      button.addEventListener("click", () => add(item.caminho));
      return button;
    }));
    drawFolders(); sync(); drawSummary(view.emVigor);
  }
  // Fechar pelo X da janela do sistema também solta o navegador logo (o servidor confere em 1,5 s).
  addEventListener("pagehide", () => {
    descartarConsulta();
    fetch("/api/saindo", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia }, body: "{}" }).catch(() => {});
  });
  async function call(path, body) {
    async function ler(signal) {
      const response = await fetch(path, body === undefined ? { signal, headers: {
        "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia, ...(janela.hidden && { "X-TCF-Abertura": "1" }),
      } } : {
        signal, method: "POST",
        headers: { "Content-Type": "application/json", "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw Object.assign(Error(data.erro || "Não deu certo. Tente de novo."), { status: response.status });
      return data;
    }
    if (path.startsWith("/api/vincul") || (path === "/api/estado" && !janela.hidden)) return comPrazo(ler, 8000);
    if (path === "/api/verificar-conexao" || path === "/api/plugin-oficial") return comPrazo(ler, 9000);
    if (path === "/api/teste-manual" || path === "/api/vivo" || (!janela.hidden && (path.startsWith("/api/conectar-navegador?id=")))) return comPrazo(ler, 12000);
    return janela.hidden && body === undefined ? repetirLeitura(ler) : ler();
  }
  // Cada mudança é gravada na hora, uma de cada vez, e leva sempre o que os controles
  // mostram naquele instante. Só a resposta da ÚLTIMA mudança redesenha a tela: a resposta
  // (ou o erro) de uma mudança antiga nunca desfaz o que o dono mexeu depois.
  let queue = Promise.resolve(), latest = 0, failed = false, saving = 0, known = null;
  function save(body) {
    // Com a pergunta da chegada aberta (e enquanto o «Continuar» dela anda), as abas não gravam: o que
    // a pessoa mexer em «Somente leitura», Terminal e Navegador vai junto com o «Continuar», que escolhe
    // o alcance. Gravar antes criava o arquivo de permissões com o padrão («O computador inteiro») e,
    // ao reabrir a janela, a pergunta não voltava mais (auditoria final, Astra e Gemini).
    if (acessoAberto && !acessoFeito) {
      say(ok, "Vale quando você clicar em «Continuar» na pergunta de Primeiros passos.");
      return queue;
    }
    const mine = ++latest;
    saving++;
    if (typeof atualizarChrome === "function") atualizarTesteExistente();
    // A escolha de arquivos deste pedido passa a ser a que vale para os pedidos seguintes.
    sentFiles = { arquivos: body.arquivos, pastas: [...body.pastas] };
    queue = queue.then(async () => {
      try {
        const view = await call("/api/permissoes", body);
        failed = false;
        known = view.marca;
        // Algo mudou por fora no meio desta gravação: o aviso aparece e fica até a janela
        // fechar. Só a resposta da última mudança redesenha a tela.
        if (view.fora) {
          $("[data-mudou-fora]").hidden = false;
          if (mine === latest) { draw(view); say(ok, ""); }
          return;
        }
        if (mine === latest) { draw(view, choosing()); say(ok, "Salvo. Já está valendo."); }
      } catch (failure) {
        // 400: a gravação foi recusada e nada mudou no arquivo. Outra falha (do servidor ou da
        // conexão): a mudança pode ter sido gravada ou não.
        const refused = failure.status === 400;
        failed = refused ? true : "incerto";
        // Uma falha incerta superada por outra mudança: a versão conhecida pode ter mudado
        // por esta própria gravação; a próxima resposta traz a marca certa.
        if (mine !== latest) { if (!refused) known = null; return; }
        const message = refused ? failure.message : "Não deu para confirmar se a última mudança foi gravada. A tela mostra o que vale agora.";
        const view = await call("/api/permissoes").catch(() => null);
        // Outra mudança pode ter sido feita enquanto a tela buscava o que está valendo.
        if (mine !== latest) return;
        if (view) {
          // O que não foi gravado sai da tela; a primeira escolha de pastas em andamento fica.
          // Uma gravação recusada não muda o arquivo: se a marca mudou, foi por fora.
          const keep = choosing();
          if (refused && known !== null && view.marca !== known) $("[data-mudou-fora]").hidden = false;
          sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
          known = view.marca;
          draw(view, keep);
        } else failed = "desconhecido";
        say(error, message);
      } finally {
        saving--;
        if (typeof atualizarChrome === "function") atualizarTesteExistente();
      }
    });
    return queue;
  }
  function apply() {
    if (locked) return;
    sync();
    save({ ...filesNow(), somenteLeitura: boxes.leitura.checked, terminal: wantsTerminal, navegador: boxes.navegador.checked });
  }
  // A tela deixou de valer (ficou parada demais, ou outra foi aberta): nada mais é gravado por ela.
  function expire(text) {
    if (over) return;
    manualSair();
    etapaAba?.sair();
    restaurarDecisao();
    over = true;
    locked = true;
    clearInterval(alive);
    for (const timer of chegada) { clearInterval(timer); clearTimeout(timer); }
    try { sessionStorage.removeItem("tcf-sessao"); } catch {}
    $("main").replaceChildren(Object.assign(document.createElement("p"), { className: "aviso", textContent: text }));
    for (const tab of tabs) tab.disabled = true;
  }

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("change", (event) => {
    // O campo «Outra pasta» da pergunta de chegada também está neste formulário: digitar nele e
    // sair do campo NÃO grava a aba Arquivos (gravava o padrão, «O computador inteiro», e a
    // pergunta não voltava). Quem grava a escolha da chegada é só o «Continuar».
    if (event.target === input || event.target === acessoNova || locked || acessoGravando) return;
    if (event.target === boxes.terminal) wantsTerminal = boxes.terminal.checked;
    // Escolher «só as pastas» sem nenhuma pasta ainda não muda nada do que vale: só abre a lista.
    if (event.target === select && choosing()) { drawFolders(); sync(); return say(null); }
    if (event.target === select) drawFolders();
    apply();
  });
  $("[data-adicionar]").addEventListener("click", () => { add(input.value); input.value = ""; input.focus(); });
  input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); add(input.value); input.value = ""; } });
  // Restaurar desfaz também uma escolha de pastas em andamento.
  $("[data-padrao]").addEventListener("click", () => {
    if (locked) return;
    select.value = "tudo";
    folders = [];
    drawFolders();
    save({ arquivos: "tudo", pastas: [], somenteLeitura: false, terminal: true, navegador: true });
  });
  // O X trava os controles, espera a última mudança ser gravada e só encerra se ela foi
  // gravada mesmo. Se não foi, a tela continua aberta e diz isso.
  $("[data-fechar]").addEventListener("click", async () => {
    if (locked) return;
    manualSair();
    locked = true;
    form.inert = true;
    await queue;
    const reopen = (text) => { locked = false; form.inert = false; say(error, text); };
    // A tela não conseguiu conferir o que vale depois de uma recusa: confere agora antes de fechar.
    if (failed === "desconhecido") {
      const view = await call("/api/permissoes").catch(() => null);
      if (!view) return reopen("A tela não conseguiu conferir se a última mudança foi gravada nem o que vale agora. " + $("[data-saida]").textContent);
      known = view.marca;
      sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
      draw(view);
      failed = "incerto";
    }
    // Uma recusa (ou uma falha) que o dono ainda não viu: o X avisa uma vez (a tela já
    // mostra o que vale); clicando de novo, fecha.
    if (failed) {
      const text = failed === true
        ? "A última mudança não foi gravada: a tela voltou a mostrar o que vale. Confira as opções e, se estiver tudo certo, clique em Fechar de novo."
        : "Não deu para confirmar se a última mudança foi gravada: a tela mostra o que vale agora. Confira as opções e, se estiver tudo certo, clique em Fechar de novo.";
      failed = false;
      return reopen(text);
    }
    // Última conferência: algo mudou por fora depois da última gravação desta tela?
    const now = await call("/api/vivo").catch(() => null);
    if (!now) return reopen("Não deu para conferir o que vale agora. Tente de novo.");
    if (now.marca !== known) {
      const view = await call("/api/permissoes").catch(() => null);
      if (!view) return reopen("As configurações mudaram fora desta janela e a tela não conseguiu ler o que vale. " + $("[data-saida]").textContent);
      known = view.marca;
      sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
      draw(view);
      $("[data-mudou-fora]").hidden = false;
      return reopen("As configurações acabaram de mudar fora desta janela. Confira abaixo o que vale agora e, se estiver tudo certo, clique em Fechar de novo.");
    }
    if (choosing()) return reopen("Você escolheu «Só as pastas que eu escolher» e não adicionou nenhuma pasta, então continua valendo o computador inteiro. Adicione uma pasta ou volte para «O computador inteiro» antes de fechar.");
    if (input.value.trim()) return reopen("Há uma pasta digitada que ainda não foi adicionada. Clique em Adicionar (ou apague o campo) antes de fechar.");
    try { await call("/api/fechar", {}); }
    catch { return reopen("Não deu para fechar agora. Tente de novo."); }
    expire("Pronto. Pode fechar esta aba.");
  });
  // Os controles só são liberados depois de a tela carregar o que está valendo: uma
  // mudança feita antes disso gravaria os valores vazios do formulário por cima.
  async function carregarPermissoes() {
    const view = await call("/api/permissoes");
    if (over) return;
    known = view.marca;
    draw(view);
    locked = false;
    atualizarTesteExistente();
    form.inert = false;
    mostrarQuandoPronta();
  }
  function iniciarPermissoes() {
    carregarPermissoes().catch(() => { if (!over) setTimeout(iniciarPermissoes, 5000); });
  }
  iniciarPermissoes();
  // Mudança feita fora desta janela (um comando no terminal, outro programa): a tela busca o
  // que vale de novo e avisa. Não mexe enquanto uma gravação desta tela está em andamento.
  async function checkOutside(marca) {
    if (locked || saving || known === null || marca === known) return;
    const view = await call("/api/permissoes").catch(() => null);
    if (!view || saving) return;
    known = view.marca;
    sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
    draw(view);
    say(ok, "");
    $("[data-mudou-fora]").hidden = false;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) descartarConsulta();
    else if (situacaoPronta && !janela.hidden) olharEstado();
    if (!janela.hidden && document.visibilityState === "visible") call("/api/vivo").then((answer) => checkOutside(answer.marca), () => {});
  });
  // A janela pode permanecer aberta após revogação ou durante outro pedido.
  // Verifica mesmo em segundo plano e sem depender dos avisos do Chrome.
  chegada.push(setInterval(() => {
    if (situacaoPronta && !semVinculo && !janela.hidden) olharEstado();
  }, 2500));
  // Diz que a tela continua aberta. Sem isso por um tempo, ela é encerrada e o navegador
  // volta a funcionar. Duas falhas seguidas do aviso: a tela expirou (ou outra foi aberta).
  let misses = 0;
  const alive = setInterval(() => {
    const consultaAnterior = vezConsulta;
    call("/api/vivo").then((answer) => {
      if (answer.limparConsulta && consultaAnterior === vezConsulta) descartarConsulta();
      misses = 0;
      if (answer.marca !== undefined) checkOutside(answer.marca);
    }, () => {
      if (!janela.hidden && ++misses >= 2) expire($("[data-saida]").textContent);
    });
  }, 20000);
})();
`;

// No Windows a pergunta «Adicionar extensão?» do Chrome tem os botões na ordem inversa: a foto e o destaque do guia seguem o sistema.
const NO_WINDOWS = (() => { try { return sistema.nome === "win32" || sistema.nome === "windows"; } catch { return false; } })();
const LINKS = { "@EXTENSION_URL@": extensionUrl(), "@SITE@": SITE, "@SO@": NO_WINDOWS ? "win" : "outro", "@SO_FOTO@": NO_WINDOWS ? "-win" : "", "@PASTA_EXEMPLO@": NO_WINDOWS ? "ex.: C:\\Trabalho" : "ex.: ~/Trabalho ou /mnt/dados" };
const hashCsp = texto => "'sha256-" + createHash("sha256").update(texto).digest("base64") + "'";
const CSS_RECUPERACAO = `
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.2rem;background:#171717;color:#ececec;font:15px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color-scheme:dark}
main{position:relative;max-width:34rem;background:#212121;border:1px solid rgba(255,255,255,.09);border-radius:1rem;padding:1.6rem 1.5rem;overflow:hidden}
main::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,#ffcb05,#f59b00 45%,#e0451f 75%,#c8102e)}
h1{font-size:1.2rem;margin:0 0 .6rem}p{margin:.5rem 0;color:#b4b4b4}strong{color:#ececec}
`;
const ESTILO_RECUPERACAO = hashCsp(CSS_RECUPERACAO);
const REFUSED = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TCF Raio</title><style>${CSS_RECUPERACAO}</style><main><h1>Não deu para abrir as Configurações</h1><p>O TCF Raio não conseguiu confirmar que este pedido veio do seu usuário deste computador.</p><p><!--saida--></p></main></html>`;

const RECUPERAR = REFUSED.slice(0, REFUSED.indexOf("<main>")) + `<main><h1>Configurações do TCF Raio</h1>
<p><!--saida--></p></main><script src="/retomar.js"></script></html>`;
const RECUPERAR_HEADERS = { "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src " + ESTILO_RECUPERACAO + "; form-action 'none'; frame-ancestors 'none'; base-uri 'none'" };
const RETOMAR = `(async () => {
  const sessao = sessionStorage.getItem("tcf-sessao");
  if (!sessao) return;
  const resposta = await fetch("/api/retomar", { method: "POST", headers: { "X-TCF-Sessao": sessao } });
  if (resposta.ok) location.replace((await resposta.json()).entrada);
})().catch(() => {});`;

// Os dois tipos de janela usam a plataforma de servePermissions, inclusive em testes.
const dicasMac = {
  "@MAC_ACESSO@": '<p class="acesso-dica">O Mac também pode pedir acesso a uma pasta em nome de «node». Confira a pasta antes de permitir.</p>',
  "@MAC_CHROMIUM@": ' (requer Chromium)',
  "@MAC_ARQUIVOS@": '<p class="nota">Se o Mac bloquear uma pasta, confira Ajustes do Sistema → Privacidade e Segurança → Arquivos e Pastas. Se aparecer «node», confirme que o pedido partiu do TCF Raio. Libere só a pasta necessária e repita a ação.</p>',
  "@MAC_TERMINAL@": '<p class="nota">Para controlar um app como o WhatsApp Desktop, o Mac pode pedir Acessibilidade ou Automação em Ajustes do Sistema → Privacidade e Segurança. Autorize apenas o aplicativo identificado no pedido, se quiser esse controle. A extensão do Chrome atende ao WhatsApp Web.</p>',
  "@MAC_NAVEGADOR@": '<p class="nota">O Safari pode abrir o ChatGPT, mas não usa esta extensão. Para controlar páginas, mantenha o Chrome aberto com a extensão ligada. Ao terminar a configuração, feche esta janela para liberar o navegador.</p>',
};
const montarPainel = dicas => PAGE.replace(/@[A-Z_]+@/g, mark => mark.startsWith("@MAC_") ? dicas[mark] ?? "" : LINKS[mark] ?? mark);
const PAINEL = montarPainel({});
const PAINEL_MAC = montarPainel(dicasMac);

// Cada socket no Windows exige a sua própria prova de usuário. Entregar o CSS e o JS
// estáticos com o HTML evita uma primeira tela parcial se uma dessas provas atrasar.
// Durante a abertura a marca cobre também os controles que o vidro acaba de montar.
const BASE_PREVIA = STYLE_BASE + "[data-abertura]:not([hidden]){z-index:2147483647}";
const ESTILO_PAINEL_VIDRO = BASE_PREVIA + "\n" + VIDRO_CSS + ESTILO_ABA;
// Os dois módulos locais participam do hash CSP apenas na janela Windows.
const SCRIPT_WINDOWS = SCRIPT
  .replace("/* VINCULO_WINDOWS */", () => ROTEIRO_ABA)
  .replace("/* GUIA_WINDOWS */", () => GUIA_CHROME);
// Disparo síncrono nos dois fluxos, depois da inserção e antes de remover o meta e enumerar as abas.
const comGancho = script => script
    .replace("  const filmeSegue = (res) => {", '$&\n    document.dispatchEvent(new CustomEvent("tcf-recibo-navegador", { detail: res }));')
    .replace("  given.remove();", '  document.dispatchEvent(new Event("tcf-painel-inserido"));\n  given.remove();');

const SCRIPT_COM_GANCHO = comGancho(SCRIPT);
function cspWindows(estilo, script, vidro) {
  let csp = HEADERS["Content-Security-Policy"]
    .replace("style-src 'self'", "style-src " + hashCsp(CSS_ABERTURA) + " " + hashCsp(estilo))
    .replace("script-src 'self'", "script-src " + hashCsp(script));
  if (vidro) csp = csp.replace("style-src ", "style-src " + hashCsp(ESTILO_MAPA_SVG) + " ").replace("img-src 'self'", "img-src 'self' data:");
  return { "Content-Security-Policy": csp };
}
const WINDOWS_HEADERS = cspWindows(STYLE + ESTILO_ABA, SCRIPT_WINDOWS, false);
const FRAGMENTO_WINDOWS = "<style>" + STYLE + ESTILO_ABA + "</style>" + PAINEL;

const ASSETS = {
  "/retomar.js": { type: "text/javascript; charset=utf-8", body: RETOMAR },
  "/permissoes.css": { type: "text/css; charset=utf-8", body: CSS_ABERTURA + "\n" + STYLE },
  "/permissoes.js": { type: "text/javascript; charset=utf-8", body: SCRIPT },
  "/guia-permitir.webp": { type: "image/webp", body: GUIA_PERMITIR_WEBP },
  "/guia-loja.webp": { type: "image/webp", body: GUIA_LOJA_WEBP },
  "/guia-adicionar.webp": { type: "image/webp", body: GUIA_ADICIONAR_WEBP },
  "/guia-adicionar-win.webp": { type: "image/webp", body: GUIA_ADICIONAR_WIN_WEBP },
  "/guia-adicionada.webp": { type: "image/webp", body: GUIA_ADICIONADA_WEBP },
};
