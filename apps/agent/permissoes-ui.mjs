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
import { lerChamadaConcluida, provaDestaTentativa } from "./prova-chatgpt.mjs";
import { GUIA_PERMITIR_WEBP } from "./guia-imagens.mjs";
import { PEDIDO_DECISAO_VINCULO, validPairingClaim } from "./pair.mjs";
import { sistema } from "./sistema/index.mjs";
import { medirJanela } from "./janela-tempos.mjs";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { CHATGPT_CONNECTORS_URL, MCP_URL, OPENAI_GUIDE_URL, SITE, extensionUrl } from "../../packages/protocol/conexao.mjs";
import {
  AVANCO_CONFIGURAR_CHATGPT,
  PEDIDO_CONECTAR_NAVEGADOR,
  PEDIDO_CONFIGURAR_CHATGPT,
  PEDIDO_VINCULAR,
  PEDIDO_LIGAR_COMPUTADOR,
  PRIMEIROS_PASSOS_FEITOS,
  RESULTADO_CONECTAR_NAVEGADOR,
  RESULTADO_CONFIGURAR_CHATGPT,
  gravarJsonAtomico,
  mensagemTesteReuso,
} from "./configurador.mjs";
import { PERMISSIONS_FILE, PermissionError, holdPageLock, readPermissions, savePermissions } from "./permissoes.mjs";

// Sem avisos por este prazo, confere operações e esperas do fluxo antes de fechar.
const IDLE_MS = 150_000;
const MAX_LIFETIME_MS = 30 * 60_000;
const OPERACAO_EM_CURSO = new Set(["em_andamento", "em_andamento_etapa", "aguardando_avanco", "aguardando_permitir", "entrar_no_chatgpt"]);
const ESPERA_CLIENTE = new Set(["pendente", "falhou", "parado", "aguardando_autorizar", "aguardando_aceite", "aguardando_teste", "sem_navegador"]);
const MAX_BODY = 64 * 1024;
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

/**
 * Starts the page and resolves `{ url, origin, close(), closed }`. `closed` settles when
 * the owner finishes, no flow remains after `idleMs`, the absolute lifetime ends
 * and no operation remains, or `signal` aborts.
 */
export async function servePermissions({
  statePath,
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
  // O instalador grava navegador-estado.json ao lado do programa. Nos testes, o logo aponta para essa pasta.
  tentarNavegador,
}) {
  const tempos = medirJanela(statePath, env);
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
  const entry = randomBytes(24).toString("hex"),
    session = randomBytes(24).toString("hex");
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
  async function situacao() {
    let vinculo = null;
    try {
      vinculo = JSON.parse(await readFile(join(statePath, "vinculo.json"), "utf8"));
    } catch {}
    const completo = Boolean(vinculo?.origin && vinculo.device && vinculo.privateKey);
    let agente = false;
    try {
      const pid = Number((await readFile(join(statePath, "agente.pid"), "utf8")).trim());
      if (Number.isSafeInteger(pid) && pid > 1) {
        process.kill(pid, 0);
        agente = true;
      }
    } catch (error) {
      // Sem permissão para sinalizar: o processo existe.
      agente = error?.code === "EPERM";
    }
    const confirmando = completo && Boolean(vinculo.verification) && (vinculo.pairState === "confirming" || vinculo.pairMessage === "Confirmando o vínculo…");
    const pendente = completo && Boolean(vinculo.verification) && Number(vinculo.expires) > Date.now();
    return {
      ...(pendente && !confirmando && /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(vinculo.shortCode) ? { codigoVinculo: vinculo.shortCode } : {}),
      ...(pendente && !confirmando && validPairingClaim(vinculo.claim) ? { contaVinculo: { id: vinculo.claim.id, email: vinculo.claim.email, conferencia: vinculo.claim.conferencia } } : {}),
      ...((pendente || confirmando || vinculo?.pairState === "expired") && typeof vinculo.pairMessage === "string" ? { mensagemVinculo: vinculo.pairMessage.slice(0, 240) } : {}),
      ...(confirmando ? { confirmandoVinculo: true, mensagemVinculo: typeof vinculo.pairMessage === "string" ? vinculo.pairMessage.slice(0, 240) : "Confirmando o vínculo…" } : {}),
      renovarCodigo: completo && Boolean(vinculo.verification) && !confirmando && (!pendente || vinculo.pairState === "cancelled"),
      vinculado: completo && !vinculo.verification,
      pendente: completo && Boolean(vinculo.verification) && Number(vinculo.expires) > Date.now(),
      agente,
      ultimaChamadaConcluida: await lerChamadaConcluida(statePath),
      primeirosPassos: !(await stat(join(statePath, PRIMEIROS_PASSOS_FEITOS)).then(() => true, () => false)),
      ...await progressoInicial(),
    };
  }
  // Resultado de um pedido feito por arquivo ao agente (o configurador e o conectar navegador).
  // `guiado`: também a etapa, o total, o título e as etapas feitas do modo guiado — só esses
  // campos, com o tipo conferido e o texto cortado. Nada mais sai do arquivo para a tela.
  async function resultadoDoPedido(arquivo, id, guiado = false) {
    if (id) {
      try {
        const result = JSON.parse(await readFile(join(statePath, arquivo), "utf8"));
        if (result && result.id === id && typeof result.estado === "string") {
          const resposta = { estado: result.estado, mensagem: String(result.mensagem ?? "") };
          if (guiado) {
            Object.assign(resposta, camposDoGuia(result));
            if (result.abrirNavegador === true) resposta.abrirNavegador = true;
            if (["conectado", "ja_configurado"].includes(result.estado)) {
              // Plugin reaproveitado: não sabemos se a autorização ainda vale nem a que computador
              // está ligado, e uma chamada vinda de outra conversa também chegaria aqui. Nesse ramo o
              // «Pronto» nunca é automático: a pessoa confirma que testou (auditoria de 01/12/2026).
              const reuso = result.estado === "ja_configurado";
              const provado = !reuso && provaDestaTentativa(result.inicio, await lerChamadaConcluida(statePath));
              resposta.estado = provado ? "funcionando" : "aguardando_teste";
              if (reuso) resposta.confirmar = true;
              if (reuso) resposta.mensagem = String(result.mensagem ?? "").startsWith("O plugin TCF Raio já está na sua conta do ChatGPT.")
                ? String(result.mensagem) : mensagemTesteReuso();
              else resposta.mensagem = provado ? "Pronto, está funcionando" : String(result.mensagem ?? "").startsWith("Conectado. Falta um teste.") ? String(result.mensagem) : "Conectado. Falta um teste. No ChatGPT, envie: «Use o TCF Raio para listar a minha pasta pessoal». Aguarde a resposta ou escolha Fazer isso depois.";
            }
          }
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
    const [navegador, pedido, resultado] = await Promise.all([
      ler(RESULTADO_CONECTAR_NAVEGADOR), ler(PEDIDO_CONFIGURAR_CHATGPT), ler(RESULTADO_CONFIGURAR_CHATGPT),
    ]);
    const id = pedido?.id ?? resultado?.id;
    const configuracao = typeof id === "string" && ID_PEDIDO.test(id)
      ? { id, ...await resultadoDoPedido(RESULTADO_CONFIGURAR_CHATGPT, id, true) } : null;
    if (navegador?.estado !== "conectado" && !configuracao) return {};
    // Histórico restaura a posição, mas não prova uma conexão viva após fechar/atualizar.
    return { progressoInicial: { navegadorConectado: false, navegadorPreparado: navegador?.estado === "conectado", ...(configuracao ? { configuracao } : {}) } };
  }

  const send = (res, status, type, body, extra = {}) =>
    res.writeHead(status, { ...HEADERS, "Content-Type": type, ...extra }).end(body);
  const json = (res, status, value) => send(res, status, "application/json; charset=utf-8", JSON.stringify(value));

  const checked = new WeakMap();
  const checking = new WeakMap();
  let configuracaoSolicitada = null, navegadorSolicitado = null, vinculoSolicitado = false, atividade = 0, operacoes = 0, saiu = false;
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
    const pedidoConfig = configuracaoSolicitada, pedidoNavegador = navegadorSolicitado;
    const estado = await situacao();
    const progresso = estado.progressoInicial;
    let navegadorId = navegadorSolicitado;
    if (!navegadorId) {
      // Uma reabertura também pode estar acompanhando uma operação iniciada antes.
      for (const arquivo of [PEDIDO_CONECTAR_NAVEGADOR, RESULTADO_CONECTAR_NAVEGADOR]) {
        try { navegadorId = JSON.parse(await readFile(join(statePath, arquivo), "utf8"))?.id; } catch {}
        if (typeof navegadorId === "string" && ID_PEDIDO.test(navegadorId)) break;
        navegadorId = null;
      }
    }
    const navegador = navegadorId ? await resultadoDoPedido(RESULTADO_CONECTAR_NAVEGADOR, navegadorId) : null;
    const instalacao = await estadoDoNavegador();
    if (closing || (!teto && vez !== atividade)) return;
    // Sondagens não renovam o teto, mas uma operação criada durante estas leituras
    // exige outra fotografia: o resultado antigo não descreve o pedido novo.
    if (teto && (pedidoConfig !== configuracaoSolicitada || pedidoNavegador !== navegadorSolicitado)) return adiarTeto();
    const config = progresso?.configuracao;
    const aguardando = configuracaoSolicitada && config?.id !== configuracaoSolicitada;
    // Timers de uma janela em segundo plano podem ser suspensos pelo sistema.
    // Operações preservam a trava; esperas pelo cliente preservam a tela até ele sair.
    // O teto não se renova; depois dele, operações adiam a saída até terminarem.
    if (operacoes || aguardando || [config, navegador].some(p => OPERACAO_EM_CURSO.has(p?.estado)) ||
        ["baixando", "verificando", "extraindo"].includes(instalacao?.fase)) return teto ? adiarTeto() : touch();
    if (teto) return close();
    if (entered && !saiu && ([config, navegador].some(p => ESPERA_CLIENTE.has(p?.estado)) || instalacao?.fase === "falhou" ||
        (estado.primeirosPassos && (config?.estado === "funcionando" || navegador?.estado === "conectado")) ||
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
  const server = createServer(async (req, res) => {
    let operacao = false;
    try {
      // Só o mesmo usuário do sistema, e só pelo endereço local exato: um site que aponte
      // um nome próprio para 127.0.0.1 é recusado.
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
      if (!checked.get(req.socket) || req.headers.host !== new URL(origin).host)
        return send(res, 403, "text/html; charset=utf-8", REFUSED, { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
      const url = new URL(req.url, origin);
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
        const fresh = url.pathname === "/entrar" && !entered && same(url.searchParams.get("t") ?? "", entry);
        if (fresh) {
          entered = true;
          saiu = false;
          touch();
        }
        res.once("finish", () => tempos.marco("primeiroHtml"));
        return send(res, 200, "text/html; charset=utf-8", PAGE_FILLED.replace("<!--sessao-->", fresh ? '<meta name="tcf-sessao" content="' + session + '">' : ""));
      }
      // Tudo o que lê ou grava permissões exige o segredo da sessão no cabeçalho próprio.
      if (!same(String(req.headers["x-tcf-sessao"] ?? ""), session)) return json(res, 403, { erro: "Abra as configurações pelo menu «TCF Raio — Configurações»." });
      if (!superada(instancia(req)) && ((req.method === "GET" && (req.headers.origin === undefined || req.headers.origin === origin)) ||
          (req.method === "POST" && req.headers.origin === origin))) {
        operacao = true;
        operacoes++;
      }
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
      // Only a request that is valid as a whole keeps the page open.
      if (req.method === "GET") {
        if (url.pathname === "/api/vivo") {
          // Só a própria tela mantém a tela aberta.
          if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
          renovar();
          return json(res, 200, { ok: true, marca: await mark() });
        }
        if (url.pathname === "/api/estado") {
          if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
          renovar();
          const estado = await situacao();
          res.once("finish", () => tempos.marco("primeiroEstado"));
          return json(res, 200, estado);
        }
        if (url.pathname === "/api/navegador") {
          if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
          renovar();
          return json(res, 200, (await estadoDoNavegador()) ?? { fase: null });
        }
        if (url.pathname === "/api/configurar-chatgpt" || url.pathname === "/api/conectar-navegador") {
          if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
          renovar();
          const configurar = url.pathname === "/api/configurar-chatgpt";
          const arquivo = configurar ? RESULTADO_CONFIGURAR_CHATGPT : RESULTADO_CONECTAR_NAVEGADOR;
          return json(res, 200, await resultadoDoPedido(arquivo, url.searchParams.get("id") ?? "", configurar));
        }
        if (url.pathname !== "/api/permissoes") return json(res, 404, { erro: "Não encontrado." });
        if (req.headers.origin !== undefined && req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
        renovar();
        return json(res, 200, await view());
      }
      if (req.method !== "POST" || req.headers.origin !== origin) return json(res, 403, { erro: "Pedido recusado." });
      if (!["/api/fechar", "/api/saindo", "/api/permissoes", "/api/configurar-chatgpt", "/api/configurar-chatgpt/avancar", "/api/conectar-navegador", "/api/vincular", "/api/vinculo/ligar", "/api/vinculo/decidir", "/api/primeiros-passos", "/api/navegador/tentar"].includes(url.pathname))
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
      if (url.pathname === "/api/fechar") {
        json(res, 200, { ok: true });
        return close();
      }
      if (url.pathname === "/api/saindo") {
        // A janela foi fechada pelo X do sistema (ou recarregada): em vez de prender o
        // navegador por todo o tempo de inatividade, confere em 1,5 s. Recarregar volta a
        // tocar o temporizador antes disso; trabalho em andamento continua segurando a trava.
        json(res, 200, { ok: true });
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
        clearTimeout(idle);
        idle = setTimeout(verificarInatividade, 1500);
        return;
      }
      if (url.pathname === "/api/configurar-chatgpt/avancar") {
        // Avançar ou Parar do modo guiado: só `{ id, etapa }` ou `{ id, parar: true }`.
        const avanco = lerAvanco(Buffer.concat(chunks));
        if (!avanco) return json(res, 400, { erro: "Dados inválidos." });
        await gravarJsonAtomico(join(statePath, AVANCO_CONFIGURAR_CHATGPT), avanco);
        renovar();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/configurar-chatgpt" || url.pathname === "/api/conectar-navegador") {
        const configurar = url.pathname === "/api/configurar-chatgpt";
        // Corpo opcional do configurador: vazio, {} ou { "modo": "guiado" }. Nada mais.
        const modo = configurar ? lerModo(Buffer.concat(chunks)) : null;
        if (modo === false) return json(res, 400, { erro: "Dados inválidos." });
        const id = randomUUID();
        const arquivo = configurar ? PEDIDO_CONFIGURAR_CHATGPT : PEDIDO_CONECTAR_NAVEGADOR;
        // Um novo pedido explícito volta a deixar o assistente pendente.
        if (configurar) await rm(join(statePath, PRIMEIROS_PASSOS_FEITOS), { force: true });
        await gravarJsonAtomico(join(statePath, arquivo), { id, ...(configurar ? { inicio: Date.now() } : {}), ...(modo ? { modo } : {}), data: new Date().toISOString() });
        if (configurar) configuracaoSolicitada = id;
        else navegadorSolicitado = id;
        renovar();
        return json(res, 200, { id });
      }
      if (url.pathname === "/api/vinculo/decidir") {
        let input, vinculo;
        try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        if (!input || !["allow", "cancel"].includes(input.action)) return json(res, 400, { erro: "Dados inválidos." });
        try { vinculo = JSON.parse(await readFile(join(statePath, "vinculo.json"), "utf8")); } catch {}
        if (!vinculo?.verification || !(Number(vinculo.expires) > Date.now()) || !validPairingClaim(vinculo.claim) || input.claim !== vinculo.claim.id)
          return json(res, 409, { erro: "Este pedido mudou. Confira a conta novamente." });
        await gravarJsonAtomico(join(statePath, PEDIDO_DECISAO_VINCULO), { device: vinculo.device, claim: input.claim, action: input.action });
        renovar();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/vincular" || url.pathname === "/api/vinculo/ligar") {
        // O agente (que espera o vínculo) é quem abre o navegador: o endereço nunca vem da tela.
        await writeFile(join(statePath, url.pathname === "/api/vinculo/ligar" ? PEDIDO_LIGAR_COMPUTADOR : PEDIDO_VINCULAR), "", { mode: 0o600 });
        vinculoSolicitado = true;
        renovar();
        return json(res, 200, await situacao());
      }
      if (url.pathname === "/api/primeiros-passos") {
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
      else res.end();
    } finally {
      if (operacao) operacoes--;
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
  if (settleMs > 0) await sleep(settleMs);
  origin = "http://127.0.0.1:" + server.address().port;
  idle = setTimeout(verificarInatividade, idleMs);
  absolute = setTimeout(() => verificarInatividade(true).catch(adiarTeto), Math.min(maxLifetimeMs, MAX_LIFETIME_MS));
  signal?.addEventListener("abort", close, { once: true });
  // A stop asked while the page was still starting.
  if (signal?.aborted) close();
  return { url: origin + "/entrar?t=" + entry, origin, close, closed, navegadorLancado:() => tempos.marco("navegadorLancado") };
}

// Modo guiado do configurador: o que a tela pode mandar e o que ela pode ler.
const ID_PEDIDO = /^[A-Za-z0-9-]{1,64}$/;
const lerJson = (corpo) => {
  try {
    return JSON.parse(corpo.toString("utf8"));
  } catch {
    return undefined;
  }
};
const objetoSimples = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** Corpo do POST /api/configurar-chatgpt: null (automático), "guiado", ou false (inválido). */
export function lerModo(corpo) {
  if (!corpo.length || !corpo.toString("utf8").trim()) return null;
  const dado = lerJson(corpo);
  if (!objetoSimples(dado)) return false;
  const chaves = Object.keys(dado);
  if (!chaves.length) return null;
  return chaves.length === 1 && dado.modo === "guiado" ? "guiado" : false;
}
/** Corpo do POST /api/configurar-chatgpt/avancar: { id, etapa } ou { id, parar: true }; senão null. */
export function lerAvanco(corpo) {
  const dado = lerJson(corpo);
  if (!objetoSimples(dado) || typeof dado.id !== "string" || !ID_PEDIDO.test(dado.id)) return null;
  const chaves = Object.keys(dado).sort().join(",");
  if (chaves === "id,parar" && dado.parar === true) return { id: dado.id, parar: true };
  if (chaves === "etapa,id" && Number.isInteger(dado.etapa) && dado.etapa >= 1 && dado.etapa <= 9) return { id: dado.id, etapa: dado.etapa };
  return null;
}
const corte = (texto) => texto.slice(0, 300);
const etapaValida = (n) => Number.isInteger(n) && n >= 1 && n <= 9;
function camposDoGuia(result) {
  const campos = {};
  if (etapaValida(result.etapa)) campos.etapa = result.etapa;
  if (etapaValida(result.total)) campos.total = result.total;
  if (typeof result.titulo === "string") campos.titulo = corte(result.titulo);
  if (Array.isArray(result.feitas))
    campos.feitas = result.feitas
      .filter((item) => objetoSimples(item) && typeof item.titulo === "string" && typeof item.mensagem === "string")
      .slice(0, 9)
      .map((item) => ({ titulo: corte(item.titulo), mensagem: corte(item.mensagem) }));
  return campos;
}

const PAGE = `<!doctype html><html lang="pt-BR" translate="no"><meta charset="utf-8"><meta name="google" content="notranslate"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Configurações · TCF Raio</title><link rel="icon" href="/logo.png"><!--sessao--><link rel="stylesheet" href="/permissoes.css"><script src="/permissoes.js" defer></script>
<div class="janela" role="dialog" aria-label="Configurações do TCF Raio">
<nav aria-label="Seções">
  <div class="topo"><button type="button" class="fechar" data-fechar aria-label="Fechar"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button><span class="marca"><img src="/logo.png" alt="" width="22" height="22">TCF Raio</span></div>
  <button type="button" data-aba="primeiros"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2.8L5 13.5h6l-1 7.700 8-10.700h-6z"/></svg><span>Primeiros passos</span></button>
  <button type="button" data-aba="geral" aria-current="page"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/></svg><span>Geral</span></button>
  <button type="button" data-aba="conectar"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12.5a7.5 7.5 0 0 1-11.1 6.6L4 20l1-4.4A7.5 7.5 0 1 1 20 12.5z"/><path d="M9 11h6M9 14h4"/></svg><span>Conectar ao ChatGPT</span></button>
  <button type="button" data-aba="arquivos"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg><span>Arquivos</span></button>
  <button type="button" data-aba="terminal"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/></svg><span>Terminal</span></button>
  <button type="button" data-aba="navegador"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.5 3.9 5.5 3.9 9s-1.3 6.500-3.9 9c-2.6-2.500-3.9-5.500-3.9-9S9.400 5.500 12 3z"/></svg><span>Navegador</span></button>
</nav>
<main>
  <p class="aviso" data-fora hidden>Para ver e mudar as configurações, abra <strong>TCF Raio — Configurações</strong> pelo menu de aplicativos deste computador.</p>
  <form data-form novalidate inert>
    <section data-painel="vincular" hidden>
      <h1>Bem-vindo ao TCF Raio</h1>
      <div class="chegada">
        <p class="selo">Computador não vinculado</p>
        <h2>Falta só ligar este computador à sua conta</h2>
        <p><button type="button" class="principal grande" data-ligar-computador>Ligar este computador</button></p>
        <div data-conta-vinculo hidden>
          <p data-conta-pergunta></p>
          <p><strong data-conta-conferencia></strong></p>
          <p><strong>Só permita se esta conta é sua.</strong></p>
          <p><button type="button" class="principal grande" data-permitir-vinculo>Permitir</button> <button type="button" data-cancelar-vinculo>Cancelar</button></p>
        </div>
        <p class="reserva-vinculo" data-codigo-vinculo hidden>Se preferir, digite o código <strong data-codigo-valor></strong> na página Meus computadores. <button type="button" class="link" data-copiar-vinculo>Copiar</button></p>
        <p class="reserva-vinculo"><button type="button" class="link" data-vincular>Outro jeito de ligar</button></p>
        <p class="nota" data-vincular-status role="status" hidden></p>
        <p class="nota">Já pagou pelo link de promoção? Entre com o <strong>mesmo e-mail</strong> que você usou na compra.</p>
      </div>
    </section>

    <section data-painel="primeiros" hidden>
      <h1>Primeiros passos</h1>
      <ol class="trilha" data-pp-trilha aria-hidden="true"><li></li><li></li><li></li></ol>
      <div class="passo" data-pp>
        <p class="passo-num">Passo 1 de 3</p>
        <h2>Conectar o navegador</h2>
        <div class="guia" data-guia-filme data-cena="0" hidden>
          <div class="guia-foto" aria-hidden="true"><img src="/guia-permitir.webp" alt="" width="322" height="490"><span class="guia-anel"></span><span class="guia-mao"></span></div>
          <div class="guia-lado">
            <ol class="guia-falas">
              <li><strong>Clique em «Abrir o navegador do TCF Raio».</strong> O botão fica aqui embaixo. Na primeira vez ele pode levar até um minuto para aparecer.</li>
              <li><strong>Uma janela do TCF Raio abre na frente.</strong> Ela é igual à da foto e mostra um código de 6 números.</li>
              <li><strong>Confira o código.</strong> O de lá tem de ser igual ao que aparecer aqui, na faixa amarela. (O seu código será outro, não o da foto.)</li>
              <li><strong>É igual? Clique em «Permitir».</strong> É só uma vez neste navegador.</li>
              <li><strong>Volte para esta janela.</strong> Clique em «Continuar para o ChatGPT».</li>
            </ol>
            <div class="guia-controles"><button type="button" class="guia-seta" data-guia-ant aria-label="Passo anterior">&#8249;</button><span class="guia-pontos" data-guia-pontos aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><button type="button" class="guia-seta" data-guia-prox aria-label="Próximo passo">&#8250;</button></div>
          </div>
        </div>
        <p class="nota" data-pp-status role="status" hidden></p>
        <div class="passos-barra"><button type="button" class="principal" data-pp-abrir>Abrir o navegador do TCF Raio</button><button type="button" data-pp-tentar hidden>Tentar de novo</button><button type="button" class="principal" data-pp-continuar disabled hidden>Continuar para o ChatGPT</button></div>
      </div>
      <div class="passo" data-pp hidden>
        <p class="passo-num">Passo 2 de 3</p>
        <h2>Agora vamos configurar seu ChatGPT</h2>
        <p class="subtitulo">Um clique. O robô faz as etapas sozinho.</p>
        <div class="guia-etapa" data-guia-etapa hidden>
          <p class="guia-num" data-guia-num></p>
          <p class="guia-msg" data-guia-msg></p>
        </div>
        <p class="nota" data-pp-chatgpt-status role="status" hidden></p>
        <ul class="guia-feitas" data-guia-feitas aria-label="Etapas feitas"></ul>
        <div class="passos-barra"><button type="button" data-guia-parar disabled>Parar</button><button type="button" class="principal" data-pp-chatgpt hidden>Iniciar novamente</button><button type="button" data-guia-abrir-navegador hidden>Abrir o navegador do TCF Raio</button></div>
        <ul class="guia-ajuda"><li>O robô segue sozinho de uma etapa para a outra.</li><li>Cada ação aparece aqui embaixo.</li><li>Parar: volta ao início; depois é só Iniciar novamente.</li></ul>
        <p class="guia-conta">Se o ChatGPT pedir, entre na sua conta lá: o login e a senha são seus.</p>
      </div>
      <div class="passo" data-pp hidden>
        <p class="passo-num">Passo 3 de 3</p>
        <h2 data-pp-prova-titulo>Conectado. Falta um teste</h2>
        <p data-pp-prova-mensagem>Na conversa que abriu no ChatGPT, aperte Enter para enviar: <em>“Use o TCF Raio para listar a minha pasta pessoal”</em>.</p>
        <p class="ok-fixo">Você muda o que o TCF Raio pode fazer neste computador nas seções ao lado, quando quiser.</p>
        <div class="passos-barra"><button type="button" class="principal" data-pp-concluir hidden>Concluir</button></div>
      </div>
      <p class="pular"><button type="button" class="link" data-pp-pular>Fazer isso depois</button></p>
    </section>

    <section data-painel="geral">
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
      <div class="linha fixa"><span><strong>Configurar automaticamente</strong><small>O TCF Raio abre o ChatGPT numa aba do grupo TCF Raio, cria o plugin com a nossa logo e conecta à sua conta, sozinho. Você só precisa estar logado no ChatGPT. Precisa da extensão TCF Raio no navegador e do Navegador ligado nas permissões.</small></span><button type="button" class="principal" data-configurar-chatgpt>Configurar automaticamente</button></div>
      <p class="nota" data-configurar-status role="status" hidden><span data-configurar-texto></span> <a data-configurar-ajuda href="@SITE@/conectar.html" target="_blank" rel="noopener noreferrer" hidden>Ver o passo a passo</a></p>
      <ol class="trilha" aria-hidden="true"><li></li><li></li><li></li><li></li><li></li></ol>
      <div class="passo" data-passo>
        <p class="passo-num">Passo 1 de 5</p>
        <h2>Antes de começar</h2>
        <p>O TCF Raio já está instalado neste computador. Agora abra a sua conta do <strong>ChatGPT</strong> no navegador.</p>
        <p class="nota">Funciona no ChatGPT grátis e no pago. Dúvidas sobre plugins no ChatGPT: veja o <a href="@OPENAI_GUIDE_URL@" target="_blank" rel="noopener noreferrer">guia oficial da OpenAI</a>.</p>
      </div>
      <div class="passo" data-passo hidden>
        <p class="passo-num">Passo 2 de 5</p>
        <h2>Abra a página de Plugins</h2>
        <p>No ChatGPT, abra <strong>Plugins</strong>. Clique em <strong>Adicionar</strong> e escolha <strong>Adicionar servidor MCP personalizado</strong>.</p>
        <p><a class="botao" href="@CHATGPT_CONNECTORS_URL@" target="_blank" rel="noopener noreferrer">Abrir os Plugins do ChatGPT</a></p>
      </div>
      <div class="passo" data-passo hidden>
        <p class="passo-num">Passo 3 de 5</p>
        <h2>Preencha os dados do TCF Raio</h2>
        <p>Nome: <strong>TCF Raio</strong>. Em <strong>URL do servidor</strong>, cole o endereço abaixo. Autenticação: deixe <strong>OAuth</strong>. Marque <strong>Entendo e quero continuar</strong> e clique em <strong>Criar como plugin</strong>.</p>
        <div class="copia"><code data-mcp-url>@MCP_URL@</code><button type="button" data-copiar>Copiar endereço</button></div>
        <p class="nota">Apareceu «Já existe um aplicativo com esse nome»? Troque o nome para <strong>TCF Raio 2</strong> e crie de novo. O ícone é opcional: <a href="@SITE@/icone-chatgpt.png" target="_blank" rel="noopener noreferrer">baixar o ícone do TCF Raio</a>.</p>
      </div>
      <div class="passo" data-passo hidden>
        <p class="passo-num">Passo 4 de 5</p>
        <h2>Autorize este computador</h2>
        <p>Clique em <strong>Continuar em TCF Raio</strong>. Na tela do TCF, escolha este computador e clique em <strong>Autorizar</strong>. Você corta esse acesso quando quiser, no painel do TCF.</p>
      </div>
      <div class="passo" data-passo hidden>
        <p class="passo-num">Passo 5 de 5</p>
        <h2>Faça o primeiro pedido</h2>
        <p>Abra uma conversa no ChatGPT e peça: <em>“Use o TCF Raio para listar a minha pasta pessoal”</em>.</p>
        <p class="ok-fixo">Agora teste: no ChatGPT, peça “Use o TCF Raio para listar a minha pasta pessoal”. Quando a resposta chegar, está funcionando.</p>
      </div>
      <div class="passos-barra"><button type="button" data-voltar hidden>Voltar</button><button type="button" class="principal" data-avancar>Avançar</button></div>
    </section>

    <section data-painel="arquivos" hidden>
      <h1>Arquivos</h1>
      <div class="linha"><label for="arquivos-escolha"><strong>Onde ele pode mexer</strong><small>No computador inteiro (o padrão) ou só nas pastas que você escolher.</small></label>
        <select id="arquivos-escolha" name="arquivos"><option value="tudo">O computador inteiro</option><option value="pastas">Só as pastas que eu escolher</option></select></div>
      <div class="pastas" data-pastas hidden>
        <p class="rotulo">Pastas liberadas</p>
        <ul data-lista></ul>
        <div data-sugestoes></div>
        <div class="nova"><label for="nova">Outra pasta</label><div><input id="nova" data-nova autocomplete="off" spellcheck="false" placeholder="ex.: ~/Trabalho ou /mnt/dados"><button type="button" data-adicionar>Adicionar</button></div></div>
        <p class="nota" data-nota-pastas hidden>Adicione a primeira pasta. Até lá continua valendo o computador inteiro.</p>
        <p class="rotulo" data-nota-ultima hidden>Para tirar a última pasta, escolha «O computador inteiro» acima.</p>
      </div>
      <label class="linha"><span><strong>Somente leitura</strong><small>Ele vê e lê, mas não cria, não altera e não move nada pelas ferramentas de arquivo.</small></span><input type="checkbox" role="switch" name="somenteLeitura"></label>
      <div class="linha fixa"><span><strong>O que gravar permite</strong><small>Gravar numa pasta permite deixar arquivos que outros programas usam depois. Com o terminal desligado, o TCF Raio também não grava nos lugares que o computador ou um programa costumam rodar sozinhos: pastas ocultas (como .config, .vscode e .github), arquivos ocultos da pasta pessoal, arquivos de início do terminal (como .bashrc e .profile) em qualquer pasta, a pasta .git dos repositórios e arquivos marcados como executáveis. Por isso ele também não edita, com o terminal desligado, coisas como .github/workflows ou scripts executáveis de um projeto. Essa lista não cobre tudo: outros arquivos de um projeto (como package.json) podem rodar quando você usar o projeto. Para nada ser gravado, use Somente leitura.</small></span></div>
    </section>

    <section data-painel="terminal" hidden>
      <h1>Terminal</h1>
      <label class="linha"><span><strong>Rodar comandos no terminal</strong><small>Serve para instalar programas, rodar scripts e automatizar tarefas.</small></span><input type="checkbox" role="switch" name="terminal"></label>
      <p class="nota" data-nota-terminal hidden>O terminal fica desligado enquanto os arquivos estiverem limitados (só algumas pastas ou somente leitura), porque um comando de terminal alcança o computador inteiro.</p>
      <div class="linha fixa"><span><strong>Com o terminal ligado</strong><small>As outras opções valem contra acidente, não como isolamento: um comando pode mudar qualquer arquivo seu, inclusive estas configurações e o próprio TCF Raio. O que o ChatGPT deixar instalado ou rodando em segundo plano com o terminal ligado (programas abertos, tarefas agendadas, serviços, início automático) pode continuar valendo depois de desligar o terminal, reiniciar ou revogar. Se o terminal já esteve ligado e você precisa de garantia, revise o computador ou reinstale o sistema.</small></span></div>
    </section>

    <section data-painel="navegador" hidden>
      <h1>Navegador</h1>
      <label class="linha"><span><strong>Usar o Chrome pela extensão TCF Raio</strong><small>Abre e usa abas do grupo «TCF Raio», clica e digita. Você vê o cursor do TCF e pode parar no botão da extensão.</small></span><input type="checkbox" role="switch" name="navegador"></label>
      <p class="nota" data-nota-navegador hidden>Com o navegador ligado, um arquivo que um site mandar baixar é salvo pelo próprio Chrome na pasta de downloads dele, fora das regras de arquivos. Se não quiser isso, desligue o navegador.</p>
      <div class="linha fixa"><span><strong>Extensão TCF Raio Navegador</strong><small>Instale no Chrome, no Edge ou no Brave e fixe o ícone na barra. Na primeira vez, confira o código e clique em Permitir.</small></span><a class="botao" href="@EXTENSION_URL@" target="_blank" rel="noopener noreferrer">Instalar a extensão</a></div>
      <div class="linha fixa"><span><strong>Enquanto esta janela estiver aberta</strong><small>O navegador fica parado. Feche pelo X desta tela quando terminar.</small></span></div>
    </section>
  </form>
  <p class="erro" data-erro role="alert" hidden></p>
  <p class="ok" data-ok role="status" hidden></p>
  <noscript><p class="aviso">Esta tela precisa do JavaScript do navegador ligado.</p></noscript>
</main>
</div>
</html>
`;

// Aparência de janela de configurações: seções na lateral, um painel por vez, uma linha
// por opção com o nome e a explicação de um lado e o controle do outro. Claro e escuro.
const STYLE = `@font-face{font-family:"Geist";src:url(/geist.woff2) format("woff2");font-weight:400 700;font-style:normal;font-display:swap}
/* Mesmo tema do site (DESIGN.md e apps/web/public/site.css): grafite, amarelo, linha do raio. */
:root{--sans:"Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font:15px/1.55 var(--sans);--fundo:#171717;--janela:#212121;--lateral:#1b1b1b;--texto:#ececec;--muted:#b4b4b4;--linha:rgba(255,255,255,.09);--realce:#303030;--campo:rgba(255,255,255,.16);--ligado:#ffcb05;--sobre-ligado:#141414;--desligado:#4a4a4a;--link:#ffd84d;--amarelo:#ffcb05;--vermelho:#c8102e;color-scheme:dark;color:var(--texto);background:var(--fundo)}
::placeholder{color:var(--muted);opacity:1}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.2rem}
.janela{position:relative;border:1px solid var(--linha);display:grid;grid-template-columns:14.5rem 1fr;width:min(860px,100%);height:min(600px,calc(100vh - 2.4rem));background:var(--janela);border-radius:1rem;box-shadow:0 18px 60px rgba(0,0,0,.35);overflow:hidden}
/* A linha do raio: amarelo para vermelho, fina, no alto da janela. */
.janela::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,#ffcb05,#f59b00 45%,#e0451f 75%,#c8102e);z-index:2}
main a{color:var(--link)}
a.botao{flex:none;display:inline-block;color:var(--texto);text-decoration:none;border:1px solid var(--campo);border-radius:1.2rem;padding:.4rem .95rem;font-size:.93rem;white-space:nowrap}
a.botao:hover{background:var(--realce)}
button.principal{background:var(--ligado);border-color:var(--ligado);color:var(--sobre-ligado);font-weight:600}
button.principal:hover{background:var(--ligado);filter:brightness(1.15)}
button.link{border:0;border-radius:0;padding:0;background:none;color:var(--link);text-decoration:underline;font:inherit;cursor:pointer}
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
.pular{margin:.9rem 0 0;font-size:.88rem}
.chegada{padding:1.2rem 0}.chegada h2{font-size:1.25rem;font-weight:600;margin:.7rem 0 .5rem}.chegada p{max-width:58ch}
.selo{display:inline-block;margin:0;padding:.2rem .7rem;border-radius:1rem;font-size:.78rem;font-weight:600;letter-spacing:.03em;color:var(--sobre-ligado);background:var(--ligado)}
button.grande{font-size:1.05rem;padding:.65rem 1.5rem}
button:disabled{opacity:.45;cursor:not-allowed}
.guia[hidden]{display:none}
.guia{display:flex;gap:1.1rem;align-items:stretch;margin:.7rem 0 .9rem}
.guia-foto{position:relative;flex:none;width:322px;height:236px;overflow:hidden;border:1px solid var(--campo);border-radius:.7rem;background:#fff}
.guia-foto img{display:block;width:322px;height:490px;transition:transform .7s cubic-bezier(.22,1,.36,1)}
.guia-anel{position:absolute;left:14px;width:294px;height:52px;top:0;border:3px solid var(--ligado);border-radius:.6rem;box-shadow:0 0 0 4px rgba(255,204,0,.25);opacity:0;transition:opacity .4s,top .7s cubic-bezier(.22,1,.36,1);animation:guia-pulso 1.6s infinite}
.guia-mao{position:absolute;left:62%;top:120%;width:0;height:0;border-left:.75rem solid #111;border-top:.45rem solid transparent;border-bottom:.45rem solid transparent;transform:rotate(-135deg);filter:drop-shadow(0 0 2px #fff);opacity:0;transition:opacity .4s,top .9s cubic-bezier(.22,1,.36,1)}
.guia[data-cena="1"] .guia-foto img,.guia[data-cena="2"] .guia-foto img{transform:translateY(-128px)}
.guia[data-cena="3"] .guia-foto img,.guia[data-cena="4"] .guia-foto img{transform:translateY(-254px)}
.guia[data-cena="2"] .guia-anel{opacity:1;top:95px}
.guia[data-cena="3"] .guia-anel{opacity:1;top:119px;height:44px}
.guia[data-cena="3"] .guia-mao{opacity:1;top:152px}
.guia-lado{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:space-between}
.guia-falas{list-style:none;margin:0;padding:0}
.guia-falas li{display:none;line-height:1.5}
.guia-falas li::before{content:"1";display:grid;place-items:center;width:1.7rem;height:1.7rem;margin-bottom:.45rem;border-radius:50%;background:var(--ligado);color:var(--sobre-ligado);font-weight:700;font-size:.9rem}
.guia-falas li:nth-child(2)::before{content:"2"}.guia-falas li:nth-child(3)::before{content:"3"}.guia-falas li:nth-child(4)::before{content:"4"}.guia-falas li:nth-child(5)::before{content:"5"}
.guia-falas li strong{display:block;margin-bottom:.2rem}
.guia[data-cena="0"] .guia-falas li:nth-child(1),.guia[data-cena="1"] .guia-falas li:nth-child(2),.guia[data-cena="2"] .guia-falas li:nth-child(3),.guia[data-cena="3"] .guia-falas li:nth-child(4),.guia[data-cena="4"] .guia-falas li:nth-child(5){display:block;animation:guia-entra .45s both}
.guia-controles{display:flex;align-items:center;gap:.6rem;margin-top:.6rem}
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
.guia-feitas{list-style:none;margin:.6rem 0;padding:0}
.guia-feitas li{display:flex;gap:.55rem;align-items:flex-start;padding:.3rem 0;border-bottom:1px solid var(--linha);font-size:.9rem}
.guia-feitas li:last-child{border-bottom:0}
.guia-feitas .guia-ok{flex:none;color:var(--sobre-ligado);background:var(--ligado);border-radius:50%;width:1.2rem;height:1.2rem;display:grid;place-items:center;font-size:.75rem;font-weight:700}
.guia-feitas span{display:flex;flex-direction:column;min-width:0}.guia-feitas small{color:var(--muted)}
.guia-ajuda{margin:.7rem 0 0;padding-left:1.1rem;color:var(--muted);font-size:.8rem;line-height:1.45}
.guia-conta{color:var(--muted);font-size:.8rem}
.passos-barra{display:flex;justify-content:flex-end;gap:.6rem;border-top:1px solid var(--linha);padding-top:.9rem;margin-top:.4rem}
nav{background:var(--lateral);padding:.7rem .55rem;display:flex;flex-direction:column;gap:.1rem;overflow:auto}
.topo{display:flex;align-items:center;justify-content:space-between;padding:.1rem .1rem .9rem}
.marca{display:flex;align-items:center;gap:.4rem;font-size:.82rem;font-weight:600;color:var(--muted);padding-right:.4rem}.marca img{border-radius:.3rem}
button{font:inherit;color:var(--texto);background:transparent;border:1px solid var(--campo);border-radius:1.2rem;padding:.4rem .95rem;cursor:pointer}
button:hover{background:var(--realce)}
nav button{display:flex;align-items:center;gap:.6rem;width:100%;border:0;border-radius:.6rem;padding:.5rem .65rem;text-align:left;white-space:nowrap}
nav button svg{flex:none}
nav button[aria-current=page]{background:var(--realce);font-weight:500}
nav .fechar{width:2.1rem;height:2.1rem;padding:0;justify-content:center;border-radius:.6rem}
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
`;

const SCRIPT = `(() => {
  // Declarada no topo: o progresso do navegador e o vínculo consultam esta marca assim que a tela
  // carrega, antes de o resto do script rodar (visto na prova em Chromium real de 01/12/2026).
  let over = false;
  const $ = (selector) => document.querySelector(selector);
  // O segredo da sessão chega uma vez, na página aberta pelo menu; fica só nesta aba
  // (para um recarregamento) e sai do endereço.
  let secret = "";
  try { secret = sessionStorage.getItem("tcf-sessao") || ""; } catch {}
  const given = document.querySelector('meta[name="tcf-sessao"]');
  if (given) {
    secret = given.content;
    try { sessionStorage.setItem("tcf-sessao", secret); } catch {}
    given.remove();
  }
  // Identifica esta janela e este carregamento dela (antes de qualquer consulta): depois de
  // «saindo», o servidor ignora o que chegar atrasado deste carregamento ou de um anterior.
  let janelaId = "", geracao = 0;
  try { janelaId = sessionStorage.getItem("tcf-janela") || ""; geracao = Number(sessionStorage.getItem("tcf-geracao")) || 0; } catch {}
  if (!/^[a-f0-9]{32}$/.test(janelaId)) janelaId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  geracao = (geracao % 999999999) + 1;
  try { sessionStorage.setItem("tcf-janela", janelaId); sessionStorage.setItem("tcf-geracao", String(geracao)); } catch {}
  const instancia = janelaId + ":" + geracao;
  // A seção pedida no endereço (ex.: #conectar), lida antes de o endereço ser limpo.
  const wanted = location.hash.slice(1);
  if (location.pathname !== "/" || location.search || location.hash) history.replaceState(null, "", "/");
  const form = $("[data-form]");
  if (!secret) {
    $("[data-fora]").hidden = false;
    form.hidden = true;
    return;
  }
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
    for (const tab of tabs) tab.dataset.aba === name ? tab.setAttribute("aria-current", "page") : tab.removeAttribute("aria-current");
    for (const panel of document.querySelectorAll("[data-painel]")) panel.hidden = panel.dataset.painel !== name;
    say(null);
  }
  for (const tab of tabs) tab.addEventListener("click", () => show(tab.dataset.aba));
  // Botões que levam a outra seção (ex.: «Ver o passo a passo»).
  for (const go of document.querySelectorAll("[data-ir]")) go.addEventListener("click", () => show(go.dataset.ir));
  if (tabs.some((tab) => tab.dataset.aba === wanted)) show(wanted);

  // Passo a passo de conexão ao ChatGPT: um passo por vez.
  const steps = [...document.querySelectorAll("[data-passo]")];
  const marks = [...document.querySelectorAll(".trilha li")];
  const back = $("[data-voltar]"), next = $("[data-avancar]");
  let step = 0;
  function showStep(index) {
    step = Math.max(0, Math.min(steps.length - 1, index));
    steps.forEach((item, n) => (item.hidden = n !== step));
    marks.forEach((mark, n) => { mark.classList.toggle("feita", n < step); mark.classList.toggle("atual", n === step); });
    back.hidden = step === 0;
    next.textContent = step === steps.length - 1 ? "Concluir" : "Avançar";
  }
  back.addEventListener("click", () => showStep(step - 1));
  next.addEventListener("click", () => (step === steps.length - 1 ? show("geral") : showStep(step + 1)));
  showStep(0);
  const copy = $("[data-copiar]"), address = $("[data-mcp-url]");
  copy.addEventListener("click", async () => {
    let done = false;
    try { await navigator.clipboard.writeText(address.textContent.trim()); done = true; }
    catch {
      // Sem acesso à área de transferência: deixa o endereço selecionado para copiar à mão.
      const range = document.createRange();
      range.selectNodeContents(address);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    copy.textContent = done ? "Copiado!" : "Selecionado: aperte Ctrl+C";
    setTimeout(() => (copy.textContent = "Copiar endereço"), 2500);
  });

  // Chegada: sem vínculo a janela mostra só «Vincular computador»; vinculado e ainda sem os
  // primeiros passos, abre neles. O navegador do vínculo é aberto pelo agente, nunca pela tela.
  const janela = $(".janela");
  const chegada = [];
  let semVinculo = false, estadoFalhas = 0, estadoTimer = null, contaVinculo = null, codigoAnterior = null;
  async function olharEstado(primeira) {
    const estado = await call("/api/estado").catch(() => null);
    if (!estado) {
      // A janela nova (aberta pelo agente ao vincular) encerra esta: ela se fecha.
      if (semVinculo && ++estadoFalhas >= 3) { clearInterval(estadoTimer); try { window.close(); } catch {} expire("Continue na outra janela do TCF Raio. Pode fechar esta."); }
      // A primeira leitura falhou (o programa ainda subindo): tenta de novo, sem liberar a tela errada.
      else if (!semVinculo && primeira && ++estadoFalhas <= 10) chegada.push(setTimeout(() => { if (!over) olharEstado(true); }, 1000));
      return;
    }
    estadoFalhas = 0;
    const codigoMudou = codigoAnterior !== estado.codigoVinculo;
    codigoAnterior = estado.codigoVinculo;
    $("[data-ligar-computador]").hidden = Boolean(estado.contaVinculo || estado.confirmandoVinculo);
    $("[data-vincular]").hidden = Boolean(estado.confirmandoVinculo);
    $("[data-ligar-computador]").textContent = estado.renovarCodigo ? "Gerar novo código" : "Ligar este computador";
    $("[data-codigo-vinculo]").hidden = !estado.codigoVinculo || Boolean(estado.contaVinculo);
    $("[data-codigo-valor]").textContent = estado.codigoVinculo || "";
    contaVinculo = typeof estado.contaVinculo?.conferencia === "string" && /^[0-9]{4}$/.test(estado.contaVinculo.conferencia) && estado.contaVinculo.conferencia.length === 4 ? estado.contaVinculo : null;
    $("[data-conta-vinculo]").hidden = !contaVinculo;
    $("[data-conta-pergunta]").textContent = contaVinculo ? "Permitir que a conta " + contaVinculo.email + " use este computador pelo ChatGPT?" : "";
    $("[data-conta-conferencia]").textContent = contaVinculo ? "Número de conferência: " + contaVinculo.conferencia + " — é o mesmo que apareceu no site?" : "";
    if (estado.mensagemVinculo) {
      $("[data-vincular-status]").textContent = estado.mensagemVinculo;
      $("[data-vincular-status]").hidden = false;
    } else if (estado.renovarCodigo) {
      $("[data-vincular-status]").textContent = "Este código não vale mais. Clique em Gerar novo código.";
      $("[data-vincular-status]").hidden = false;
    } else if (estado.contaVinculo || (estado.codigoVinculo && codigoMudou)) {
      $("[data-vincular-status]").hidden = true;
    }
    if (!estado.vinculado) {
      if (!semVinculo) { semVinculo = true; janela.classList.add("sem-vinculo"); show("vincular"); estadoTimer = setInterval(olharEstado, 1500); chegada.push(estadoTimer); }
      return;
    }
    const restaurar = primeira || semVinculo;
    if (semVinculo) { semVinculo = false; clearInterval(estadoTimer); janela.classList.remove("sem-vinculo"); show(estado.primeirosPassos ? "primeiros" : "geral"); }
    else if (primeira && estado.primeirosPassos && !wanted) show("primeiros");
    if (restaurar && estado.primeirosPassos && !$('[data-painel="primeiros"]').hidden && estado.progressoInicial) await ppRestaurar(estado.progressoInicial);
  }
  olharEstado(true);
  const vincular = $("[data-vincular]"), vincularStatus = $("[data-vincular-status]");
  const ligar = $("[data-ligar-computador]");
  ligar.addEventListener("click", async () => {
    if (over) return;
    ligar.disabled = true;
    try {
      const estado = await call("/api/vinculo/ligar", {});
      vincularStatus.textContent = estado.agente ? "Abrindo o site no seu navegador…" : "O TCF Raio não está rodando. Abra «TCF Raio» pelo menu do computador e tente de novo.";
    } catch (failure) { vincularStatus.textContent = failure.message; }
    vincularStatus.hidden = false;
    ligar.disabled = false;
  });
  const copiarVinculo = $("[data-copiar-vinculo]");
  copiarVinculo.addEventListener("click", async () => {
    const valor = $("[data-codigo-valor]");
    try {
      await navigator.clipboard.writeText(valor.textContent);
      copiarVinculo.textContent = "Copiado!";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(valor);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copiarVinculo.textContent = "Selecionado: aperte Ctrl+C";
    }
    setTimeout(() => (copiarVinculo.textContent = "Copiar"), 2500);
  });
  vincular.addEventListener("click", async () => {
    if (over) return;
    let texto;
    try {
      const estado = await call("/api/vincular", {});
      texto = estado.agente ? "Abrindo o navegador… Entre com o seu e-mail lá e depois volte: esta janela continua sozinha." : "O TCF Raio não está rodando. Abra «TCF Raio» pelo menu do computador e clique aqui de novo.";
    } catch (failure) { texto = failure.message; }
    vincularStatus.textContent = texto;
    vincularStatus.hidden = false;
  });

  for (const [seletor, action] of [["[data-permitir-vinculo]", "allow"], ["[data-cancelar-vinculo]", "cancel"]]) {
    $(seletor).addEventListener("click", async () => {
      if (over || !contaVinculo) return;
      const claim = contaVinculo.id;
      const buttons = [$("[data-permitir-vinculo]"), $("[data-cancelar-vinculo]")];
      buttons.forEach(b => b.disabled = true);
      try {
        await call("/api/vinculo/decidir", { claim, action });
        vincularStatus.textContent = action === "allow" ? "Confirmando no computador…" : "Cancelando…";
      } catch (failure) { vincularStatus.textContent = failure.message; }
      vincularStatus.hidden = false;
      buttons.forEach(b => b.disabled = false);
    });
  }

  // Primeiros passos: conectar o navegador (o agente abre e confere) e só então o ChatGPT.
  const ppPassos = [...document.querySelectorAll("[data-pp]")], ppMarcas = [...document.querySelectorAll("[data-pp-trilha] li")];
  function ppMostrar(indice) {
    ppPassos.forEach((item, n) => (item.hidden = n !== indice));
    ppMarcas.forEach((marca, n) => { marca.classList.toggle("feita", n < indice); marca.classList.toggle("atual", n === indice); });
  }
  ppMostrar(0);
  // Pede ao agente (arquivo-pedido) e consulta o resultado a cada 1 s até o prazo.
  async function pedir(caminho, { parcial, fim, prazoMs }) {
    let id;
    try { ({ id } = await call(caminho, {})); }
    catch (failure) { return fim({ estado: "falhou", mensagem: failure.message || "Não foi possível pedir ao TCF Raio." }); }
    const limite = Date.now() + prazoMs;
    const timer = setInterval(async () => {
      if (over) return clearInterval(timer);
      if (Date.now() >= limite) { clearInterval(timer); return fim({ estado: "falhou", mensagem: "O TCF Raio não respondeu a tempo. Confira se ele está aberto e tente de novo." }); }
      const res = await call(caminho + "?id=" + encodeURIComponent(id)).catch(() => null);
      if (!res || res.estado === "em_andamento") return;
      if (res.estado === "aguardando_permitir") return parcial(res);
      clearInterval(timer);
      fim(res);
    }, 1000);
    chegada.push(timer);
  }
  const nota = (alvo, estado, mensagem) => {
    alvo.className = estado === "conectado" || estado === "ja_configurado" ? "ok-conectado" : estado === "falhou" || estado === "sem_navegador" ? "erro" : estado === "em_andamento" ? "nota" : "aceite";
    alvo.textContent = mensagem;
    alvo.hidden = !mensagem;
  };
  const ppAbrir = $("[data-pp-abrir]"), ppContinuar = $("[data-pp-continuar]"), ppStatus = $("[data-pp-status]");
  // Passo a passo com foto real: passa sozinho, e as setas deixam ir e voltar. Quando o código
  // aparece ou a conexão fecha, ele pula para a cena certa e para de passar sozinho.
  const filme = $("[data-guia-filme]"), filmePontos = [...document.querySelectorAll("[data-guia-pontos] i")];
  let filmeRelogio = null;
  const filmeIr = (n) => {
    const cena = (n + filmePontos.length) % filmePontos.length;
    filme.dataset.cena = String(cena);
    filmePontos.forEach((p, i) => p.classList.toggle("atual", i === cena));
  };
  const filmeParar = () => { if (filmeRelogio) clearInterval(filmeRelogio); filmeRelogio = null; };
  const filmeTocar = () => { filmeParar(); if (filme.hidden) return; filmeRelogio = setInterval(() => filmeIr(Number(filme.dataset.cena) + 1), 5000); };
  $("[data-guia-ant]").addEventListener("click", () => { filmeIr(Number(filme.dataset.cena) - 1); filmeTocar(); });
  $("[data-guia-prox]").addEventListener("click", () => { filmeIr(Number(filme.dataset.cena) + 1); filmeTocar(); });
  filme.addEventListener("mouseenter", filmeParar);
  filme.addEventListener("mouseleave", () => { if (!ppAbrir.disabled && ppContinuar.hidden) filmeTocar(); });
  filmeIr(0); filmeTocar();
  const filmeSegue = (res) => {
    if (res.estado === "aguardando_permitir") filme.hidden = false;
    else if (res.estado === "em_andamento") filme.hidden = true;
    if (res.estado === "conectado") { filmeParar(); filmeIr(4); }
    else if (res.codigo) { filmeParar(); filmeIr(2); }
    else if (res.estado === "em_andamento" || res.estado === "aguardando_permitir") { filmeParar(); filmeIr(1); }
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
    if (!ppConectando) ppAbrir.disabled = !livre;
    ppTentar.hidden = !(info && info.fase === "falhou");
    if (!ppTentar.hidden) ppTentar.disabled = false;
    if (ppConectando) return;
    if (livre) {
      if (ppStatus.dataset.navegador) { ppStatus.hidden = true; ppStatus.textContent = ""; ppStatus.dataset.navegador = ""; ppAbrir.title = ""; }
      return;
    }
    const texto = ppTextoNavegador(info);
    nota(ppStatus, info.fase === "falhou" ? "falhou" : "em_andamento", texto);
    ppStatus.dataset.navegador = info.fase;
    ppAbrir.title = texto;
  }
  async function ppOlharNavegador() {
    if (over) return;
    const info = await call("/api/navegador").catch(() => null);
    if (over || !info) return;
    ppAplicarNavegador(info);
  }
  chegada.push(setInterval(ppOlharNavegador, 1000));
  ppOlharNavegador();
  ppTentar.addEventListener("click", async () => {
    if (over || ppTentar.disabled || ppTentar.hidden) return;
    ppTentar.disabled = true;
    try { await call("/api/navegador/tentar", {}); }
    catch (failure) { nota(ppStatus, "falhou", failure.message || "Não deu para baixar o navegador"); }
  });
  ppAbrir.addEventListener("click", () => {
    if (over || ppAbrir.disabled) return;
    ppConectando = true;
    ppAbrir.disabled = true;
    ppStatus.dataset.navegador = "";
    nota(ppStatus, "em_andamento", "Abrindo o navegador do TCF Raio…");
    filme.hidden = true;
    filmeParar(); filmeIr(1);
    pedir("/api/conectar-navegador", {
      prazoMs: 240000,
      parcial: (res) => { nota(ppStatus, res.estado, res.mensagem || ""); filmeSegue(res); },
      fim: (res) => {
        ppConectando = false;
        nota(ppStatus, res.estado, res.mensagem || "");
        filmeSegue(res);
        if (res.estado === "conectado") { ppAbrir.disabled = true; ppAbrir.classList.remove("principal"); ppContinuar.hidden = false; ppContinuar.disabled = false; ppContinuar.focus(); }
        else { filmeTocar(); ppAplicarNavegador(ppNav); }
      },
    });
  });
  // Passo 2: o pedido automático publica cada etapa e aceita Parar entre os lotes.
  // Parar permite retomar depois com «Iniciar novamente».
  const ppChatgpt = $("[data-pp-chatgpt]"), ppChatgptStatus = $("[data-pp-chatgpt-status]");
  const guiaParar = $("[data-guia-parar]"), guiaAbrirNavegador = $("[data-guia-abrir-navegador]");
  const guiaCaixa = $("[data-guia-etapa]"), guiaNum = $("[data-guia-num]"), guiaMsg = $("[data-guia-msg]"), guiaLista = $("[data-guia-feitas]");
  // guiaVez: cada início ganha um número; respostas de um início antigo são ignoradas.
  let guiaId = null, guiaTimer = null, guiaEtapa = 0, guiaEnviada = 0, guiaParando = false, guiaVez = 0, guiaConsultando = false;
  // Para saber se o agente está respondendo: o último estado visto e desde quando.
  let guiaVisto = false, guiaDesde = 0, guiaUltimo = "", guiaUltimaEtapa = 0;
  function guiaBotoes(avancar, parar, reiniciar) {
    guiaParar.hidden = reiniciar;
    guiaParar.disabled = !parar;
    ppChatgpt.hidden = !reiniciar;
  }
  function guiaMostrarEtapa(res) {
    if (!res || !res.etapa || !res.total || !res.titulo) { guiaCaixa.hidden = true; return; }
    guiaNum.textContent = "Etapa " + res.etapa + " de " + res.total + " — " + res.titulo;
    guiaMsg.textContent = res.mensagem || "";
    guiaCaixa.hidden = false;
  }
  function guiaMostrarFeitas(feitas) {
    if (!Array.isArray(feitas)) return;
    guiaLista.replaceChildren(...feitas.map((feita) => {
      const item = document.createElement("li"), marca = document.createElement("b"), texto = document.createElement("span");
      const titulo = document.createElement("strong"), mensagem = document.createElement("small");
      marca.className = "guia-ok"; marca.textContent = "✓"; marca.setAttribute("aria-hidden", "true");
      titulo.textContent = feita.titulo; mensagem.textContent = feita.mensagem;
      texto.append(titulo, mensagem); item.append(marca, texto);
      return item;
    }));
  }
  const guiaParou = () => { clearInterval(guiaTimer); guiaTimer = null; guiaId = null; };
  async function guiaConsultar(vez) {
    if (over) return guiaParou();
    if (guiaConsultando || vez !== guiaVez || !guiaId) return;
    guiaConsultando = true;
    let res;
    try { res = await call("/api/configurar-chatgpt?id=" + encodeURIComponent(guiaId)).catch(() => null); }
    finally { guiaConsultando = false; }
    if (over || vez !== guiaVez || !guiaId) return;
    const agora = Date.now();
    if (!res || (res.estado === "em_andamento" && !res.mensagem)) {
      // Sem recibo do agente. Mantém o pedido em observação: ele ainda pode responder.
      if (!guiaVisto && agora - guiaDesde > 60000) { nota(ppChatgptStatus, "falhou", "O TCF Raio ainda não respondeu ao pedido. Você pode aguardar ou clicar em Iniciar novamente."); guiaBotoes(false, false, true); }
      return;
    }
    guiaVisto = true;
    if (res.estado !== guiaUltimo || res.etapa !== guiaUltimaEtapa) { guiaUltimo = res.estado; guiaUltimaEtapa = res.etapa; guiaDesde = agora; }
    else if (res.estado !== "aguardando_teste" && agora - guiaDesde > 720000) { guiaParou(); nota(ppChatgptStatus, "falhou", "O TCF Raio parou de responder. Clique em Iniciar novamente."); guiaBotoes(false, false, true); return; }
    guiaMostrarFeitas(res.feitas);
    if (res.estado === "em_andamento") {
      guiaMostrarEtapa(res);
      if (!guiaParando) nota(ppChatgptStatus, "em_andamento", res.mensagem);
      guiaBotoes(false, !guiaParando, false);
      return;
    }
    if (res.estado === "aguardando_avanco") {
      guiaEtapa = res.etapa || 0;
      guiaMostrarEtapa(res);
      if (guiaParando) return;
      nota(ppChatgptStatus, "em_andamento", "");
      guiaBotoes(guiaEnviada !== guiaEtapa, true, false);
      return;
    }
    if (res.estado === "em_andamento_etapa") {
      guiaMostrarEtapa(res);
      if (!guiaParando) nota(ppChatgptStatus, "em_andamento", "O robô está fazendo: " + (res.titulo || "a etapa") + "…");
      guiaBotoes(false, !guiaParando, false);
      return;
    }
    // A extensão espera o Permitir: a receita continua sozinha depois dele.
    if (res.estado === "aguardando_permitir" || res.estado === "entrar_no_chatgpt") {
      guiaMostrarEtapa(res);
      nota(ppChatgptStatus, res.estado, res.mensagem || "");
      guiaBotoes(false, !guiaParando, false);
      return;
    }
    if (res.estado === "aguardando_teste" || res.estado === "funcionando") {
      ppMostrar(2);
      $("[data-pp-prova-titulo]").textContent = res.estado === "funcionando" ? "Pronto, está funcionando" : res.confirmar ? "Falta testar este computador" : "Conectado. Falta um teste";
      $("[data-pp-prova-mensagem]").textContent = res.mensagem;
      $("[data-pp-concluir]").hidden = res.estado !== "funcionando" && !res.confirmar;
      $("[data-pp-concluir]").textContent = res.estado !== "funcionando" && res.confirmar ? "Já testei e funcionou" : "Concluir";
      if (res.estado === "funcionando") guiaParou();
      return;
    }
    guiaParou();
    guiaAbrirNavegador.hidden = res.abrirNavegador !== true;
    ppChatgpt.textContent = res.estado === "pendente" ? "Tentar de novo" : "Iniciar novamente";
    if (res.estado === "parado") { guiaCaixa.hidden = true; guiaLista.replaceChildren(); }
    nota(ppChatgptStatus, res.estado === "parado" ? "aguardando_aceite" : res.estado, res.mensagem || "");
    guiaBotoes(false, false, true);
  }
  async function guiaIniciar() {
    if (over) return;
    guiaParou();
    const vez = ++guiaVez;
    guiaEtapa = guiaEnviada = 0; guiaParando = false; guiaVisto = false; guiaUltimo = ""; guiaUltimaEtapa = 0;
    guiaCaixa.hidden = true; guiaLista.replaceChildren();
    guiaAbrirNavegador.hidden = true;
    guiaBotoes(false, false, false);
    nota(ppChatgptStatus, "em_andamento", "Preparando o robô…");
    let id;
    try { ({ id } = await call("/api/configurar-chatgpt", {})); }
    catch (failure) {
      if (vez !== guiaVez) return;
      nota(ppChatgptStatus, "falhou", failure.message || "Não foi possível pedir ao TCF Raio.");
      return guiaBotoes(false, false, true);
    }
    if (over || vez !== guiaVez) return;
    guiaId = id; guiaDesde = Date.now();
    guiaBotoes(false, true, false);
    guiaTimer = setInterval(() => guiaConsultar(vez), 1000);
    chegada.push(guiaTimer);
  }
  async function guiaMandar(corpo) {
    try { await call("/api/configurar-chatgpt/avancar", corpo); return true; }
    catch (failure) { nota(ppChatgptStatus, "falhou", failure.message || "Não deu para falar com o TCF Raio. Tente de novo."); return false; }
  }
  guiaParar.addEventListener("click", async () => {
    if (over || guiaParar.disabled || !guiaId) return;
    guiaBotoes(false, false, false);
    guiaParando = true;
    nota(ppChatgptStatus, "em_andamento", "Parando… o robô termina o que está fazendo e para.");
    if (!(await guiaMandar({ id: guiaId, parar: true }))) { guiaParando = false; guiaBotoes(guiaEnviada !== guiaEtapa && guiaEtapa > 0, true, false); }
  });
  ppContinuar.addEventListener("click", () => { if (over || ppContinuar.disabled) return; ppMostrar(1); guiaIniciar(); });
  ppChatgpt.addEventListener("click", () => { if (!over) guiaIniciar(); });
  guiaAbrirNavegador.addEventListener("click", () => {
    if (over || guiaId) return;
    ppMostrar(0);
    ppAbrir.disabled = false;
    ppAbrir.click();
  });
  const ppFim = () => {
    // Saiu no meio do modo guiado: o robô para (nada fica esperando um Avançar).
    if (guiaId) call("/api/configurar-chatgpt/avancar", { id: guiaId, parar: true }).catch(() => {});
    guiaVez++; guiaParou();
    ppRestaurado = true;
    call("/api/primeiros-passos", {}).catch(() => {}); ppMostrar(0); show("geral");
  };
  $("[data-pp-concluir]").addEventListener("click", ppFim);
  $("[data-pp-pular]").addEventListener("click", ppFim);

  let ppRestaurado = false;
  async function ppRestaurar(progresso) {
    if (over || ppRestaurado || guiaId) return;
    ppRestaurado = true;
    if (!progresso.navegadorPreparado && !progresso.navegadorConectado && !progresso.configuracao) return;
    ppMostrar(progresso.configuracao ? 1 : 0);
    filmeParar();
    ppAbrir.disabled = false; ppAbrir.classList.remove("principal");
    ppContinuar.hidden = false; ppContinuar.disabled = false;
    if (progresso.configuracao) {
      guiaId = progresso.configuracao.id;
      const vez = ++guiaVez;
      guiaDesde = Date.now();
      guiaTimer = setInterval(() => guiaConsultar(vez), 1000);
      chegada.push(guiaTimer);
      await guiaConsultar(vez);
    }
  }

  // As duas entradas usam o mesmo progresso, Parar e prova de uso.
  $("[data-configurar-chatgpt]").addEventListener("click", () => {
    // «Conectado. Falta um teste» não é robô rodando: a pessoa pode pedir para configurar de novo
    // (visto no teste real: o clique era ignorado e não havia outra saída).
    if (locked || (guiaId && guiaUltimo !== "aguardando_teste")) return;
    show("primeiros"); ppMostrar(1); guiaIniciar();
  });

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
    boxes.navegador.checked = view.salvo.navegador;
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
    fetch("/api/saindo", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia }, body: "{}" }).catch(() => {});
  });
  async function call(path, body) {
    const response = await fetch(path, body === undefined ? { headers: { "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia } } : {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TCF-Sessao": secret, "X-TCF-Instancia": instancia },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(data.erro || "Não deu certo. Tente de novo."), { status: response.status });
    return data;
  }
  // Cada mudança é gravada na hora, uma de cada vez, e leva sempre o que os controles
  // mostram naquele instante. Só a resposta da ÚLTIMA mudança redesenha a tela: a resposta
  // (ou o erro) de uma mudança antiga nunca desfaz o que o dono mexeu depois.
  let queue = Promise.resolve(), latest = 0, failed = false, saving = 0, known = null;
  function save(body) {
    const mine = ++latest;
    saving++;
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
    if (event.target === input || locked) return;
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
    locked = true;
    form.inert = true;
    await queue;
    const reopen = (text) => { locked = false; form.inert = false; say(error, text); };
    // A tela não conseguiu conferir o que vale depois de uma recusa: confere agora antes de fechar.
    if (failed === "desconhecido") {
      const view = await call("/api/permissoes").catch(() => null);
      if (!view) return reopen("A tela não conseguiu conferir se a última mudança foi gravada nem o que vale agora. Feche esta janela e abra de novo pelo menu antes de confiar no que aparece aqui.");
      known = view.marca;
      sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
      draw(view);
      failed = "incerto";
    }
    // Uma recusa (ou uma falha) que o dono ainda não viu: o X avisa uma vez (a tela já
    // mostra o que vale); clicando de novo, fecha.
    if (failed) {
      const text = failed === true
        ? "A última mudança não foi gravada: a tela voltou a mostrar o que vale. Confira as opções e, se estiver tudo certo, clique no X de novo para fechar."
        : "Não deu para confirmar se a última mudança foi gravada: a tela mostra o que vale agora. Confira as opções e, se estiver tudo certo, clique no X de novo para fechar.";
      failed = false;
      return reopen(text);
    }
    // Última conferência: algo mudou por fora depois da última gravação desta tela?
    const now = await call("/api/vivo").catch(() => null);
    if (!now) return reopen("Não deu para conferir o que vale agora. Tente de novo.");
    if (now.marca !== known) {
      const view = await call("/api/permissoes").catch(() => null);
      if (!view) return reopen("As configurações mudaram fora desta janela e a tela não conseguiu ler o que vale. Feche esta janela e abra de novo pelo menu.");
      known = view.marca;
      sentFiles = { arquivos: view.salvo.arquivos, pastas: [...view.salvo.pastas] };
      draw(view);
      $("[data-mudou-fora]").hidden = false;
      return reopen("As configurações acabaram de mudar fora desta janela. Confira abaixo o que vale agora e, se estiver tudo certo, clique no X de novo para fechar.");
    }
    if (choosing()) return reopen("Você escolheu «Só as pastas que eu escolher» e não adicionou nenhuma pasta, então continua valendo o computador inteiro. Adicione uma pasta ou volte para «O computador inteiro» antes de fechar.");
    if (input.value.trim()) return reopen("Há uma pasta digitada que ainda não foi adicionada. Clique em Adicionar (ou apague o campo) antes de fechar.");
    try { await call("/api/fechar", {}); }
    catch { return reopen("Não deu para fechar agora. Tente de novo."); }
    expire("Pronto. Pode fechar esta aba.");
  });
  // Os controles só são liberados depois de a tela carregar o que está valendo: uma
  // mudança feita antes disso gravaria os valores vazios do formulário por cima.
  call("/api/permissoes").then((view) => { known = view.marca; draw(view); locked = false; form.inert = false; }, (failure) => say(error, failure.message));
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
    if (document.visibilityState === "visible") call("/api/vivo").then((answer) => checkOutside(answer.marca), () => {});
  });
  // Diz que a tela continua aberta. Sem isso por um tempo, ela é encerrada e o navegador
  // volta a funcionar. Duas falhas seguidas do aviso: a tela expirou (ou outra foi aberta).
  let misses = 0;
  const alive = setInterval(() => call("/api/vivo").then((answer) => { misses = 0; checkOutside(answer.marca); }, () => {
    if (++misses >= 2) expire("Esta tela expirou. Para mudar as configurações, abra TCF Raio — Configurações de novo pelo menu do computador.");
  }), 20000);
})();
`;

const LINKS = { "@MCP_URL@": MCP_URL, "@OPENAI_GUIDE_URL@": OPENAI_GUIDE_URL, "@CHATGPT_CONNECTORS_URL@": CHATGPT_CONNECTORS_URL, "@EXTENSION_URL@": extensionUrl(), "@SITE@": SITE };
const REFUSED = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Configurações · TCF Raio</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.2rem;background:#171717;color:#ececec;font:15px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color-scheme:dark}
main{position:relative;max-width:34rem;background:#212121;border:1px solid rgba(255,255,255,.09);border-radius:1rem;padding:1.6rem 1.5rem;overflow:hidden}
main::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,#ffcb05,#f59b00 45%,#e0451f 75%,#c8102e)}
h1{font-size:1.2rem;margin:0 0 .6rem}p{margin:.5rem 0;color:#b4b4b4}strong{color:#ececec}
</style><main><h1>Não deu para abrir as Configurações</h1><p>O TCF Raio não conseguiu confirmar que este pedido veio do seu usuário deste computador.</p><p><strong>Recarregue a página (F5).</strong> Se continuar, abra pelo menu Iniciar: <strong>«TCF Raio — Configurações»</strong>.</p></main></html>`;

const PAGE_FILLED = PAGE.replace(/@[A-Z_]+@/g, (mark) => LINKS[mark] ?? mark);

const ASSETS = {
  "/permissoes.css": { type: "text/css; charset=utf-8", body: STYLE },
  "/permissoes.js": { type: "text/javascript; charset=utf-8", body: SCRIPT },
  "/guia-permitir.webp": { type: "image/webp", body: GUIA_PERMITIR_WEBP },
};
