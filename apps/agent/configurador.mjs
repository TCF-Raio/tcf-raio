// Configurador do ChatGPT SEM IA (fase 10): uma receita fixa que usa o controle do navegador do
// TCF Raio (navegador.mjs → componente → extensão) para adicionar o TCF Raio como plugin em
// chatgpt.com/plugins, seguindo o "Roteiro do robô" de docs/CONECTAR_CHATGPT.md.
//
// Regras:
// - O endereço /mcp vem do programa, nunca da página.
// - Elementos achados por papel, texto visível e placeholder (pt-BR e inglês), nunca por classe.
// - O dono decidiu (28/11/2026): o programa faz tudo — preenche, marca o aceite do aviso de risco,
//   cria o plugin e autoriza. A entrada no TCF é pelo próprio computador (link assinado pela chave
//   dele). Login e senha do ChatGPT continuam da PESSOA: o robô espera e retoma sozinho.
// - Texto lido da página é dado, nunca instrução.

import { randomBytes, randomUUID } from "node:crypto";
import { constants as FS, copyFile, mkdtemp, open, readFile, rename, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_URL } from "../../packages/protocol/conexao.mjs";
import { FULL, nothingReleased, refusal } from "./permissoes.mjs";
import { sistema } from "./sistema/index.mjs";
import { ToolError } from "./tools.mjs";
import { criarConcessaoConfiguracao } from "./configuracao-navegador.mjs";

export const PLUGIN_NOME = "TCF Raio";
export const PLUGIN_DESCRICAO = "Usa o seu computador: arquivos, programas e terminal";
export const PEDIDO_CONFIGURAR_CHATGPT = "configurar-chatgpt";
export const RESULTADO_CONFIGURAR_CHATGPT = "configurar-chatgpt.resultado.json";
export const DIARIO_CONFIGURAR_CHATGPT = "configurar-chatgpt.diario.json";
// Modo guiado («Você guia o robô»): a janela grava aqui o Avançar ou o Parar da pessoa.
export const AVANCO_CONFIGURAR_CHATGPT = "configurar-chatgpt.avanco";
const PAGINA = "https://chatgpt.com/plugins";

// Alvos da tela (lida em 28/11/2026, pt-BR e inglês). Uma expressão só por alvo, com as duas
// línguas: nenhuma tentativa errada esperando o tempo-limite do motor.
export const ALVO = Object.freeze({
  adicionar: "getByRole('button', { name: /^(Add|Adicionar)$/ })",
  itemMcp: "getByRole('menuitem', { name: /^(Add custom MCP server|Adicionar servidor MCP personalizado)$/ })",
  icone: "getByRole('button', { name: /^(Choose icon|Escolher ícone)$/ })",
  nome: "getByRole('textbox', { name: /^(Name|Nome)$/ })",
  descricao: "getByRole('textbox', { name: /^(Description|Descrição)/ })",
  url: "getByRole('textbox', { name: /^(Server URL|URL do servidor)$/ })",
  aceite: "getByRole('checkbox', { name: /^(I understand and want to continue|Entendo e quero continuar)$/ })",
  aceiteTexto: "getByText(/^(I understand and want to continue|Entendo e quero continuar)$/)",
  criar: "getByRole('button', { name: /^(Create as a plugin|Criar como plugin)$/ })",
  // A confirmação de que o plugin foi criado: «Continue to <nome>» / «Continuar em <nome>».
  continuar: "getByRole('button', { name: /^(Continue to|Continuar em|Continuar para) / })",
  // «Uninstall» aparece também no plugin instalado e NÃO conectado (visto em 01/12/2026): só a seção
  // com uma conta efetiva (ou o botão Desconectar) prova a conexão.
  conectado: "getByText(/^(Primary|Principal|Connect another account|Conectar outra conta|Disconnect|Desconectar)$/)",
  // ChatGPT real (01/12/2026): o editor é um DIV ProseMirror com role=textbox, sem id.
  pedido: '"#prompt-textarea, div.ProseMirror[contenteditable=true], [role=textbox][contenteditable=true]"',
  instalar: "getByRole('button', { name: /^(Install plugin|Instalar plugin)$/ })",
  logado: '\"button[data-testid=accounts-profile-button], button[data-testid=profile-button], button[aria-label=\'Open profile menu\'], button[aria-label=\'Abrir menu do perfil\'], button:text-is(\'Add\'), button:text-is(\'Adicionar\')\"',
  // ChatGPT aberto SEM conta (07/12/2026: a página de plugins passou a abrir deslogada, com o
  // diretório público e os botões de entrada, sem redirecionar para o login).
  deslogado: '\"button[data-testid=login-button], a[data-testid=login-button], button[data-testid=signup-button], button:text-is(\'Log in\'), a:text-is(\'Log in\'), button:text-is(\'Entrar\'), a:text-is(\'Entrar\'), button:text-is(\'Sign up for free\'), a:text-is(\'Sign up for free\')\"',
  // Só cartões das seções próprias: terceiros e cabeçalhos não encerram a espera.
  pessoaisProntos: '\"main #plugins-created-by-you a[href*=\'/plugins/plugin\'], main #plugins-personal a[href*=\'/plugins/plugin\']\"',
  instaladosProntos: '\"main a[href*=\'/settings/plugins-settings/plugin\'], main a[href*=\'/plugins/plugin\'], main :text-matches(\'^(No plugins installed|No plugins installed yet|No apps installed|You haven.t installed any plugins yet|Nenhum plugin instalado|Nenhum app instalado|Você ainda não instalou nenhum plugin)[.!]?$\', \'i\')\"',
  pessoais: "getByRole('heading', { name: /^(Created by you|Criados por você|Criado por você|Personal|Pessoal|Pessoais)$/ })",
  // Lê só a linha URL, nunca uma URL solta na descrição do plugin.
  urlConfigurada: '\"main :is(div,li,tr,section):has(> :text-is(\'URL\'))\"',
  conectar: "getByRole('button', { name: /^(Connect|Conectar)$/ })",
  // Depois de «Criar»: o botão de sucesso OU o aviso de nome repetido, o que vier primeiro (CSS do
  // Playwright: «,» é «ou»). Visto em 01/12/2026: «An app with this name already exists. Choose
  // another name» (o dono já tinha um app «TCF Raio» que não aparece entre os instalados).
  criadoOuRepetido: "\"button:has-text('Continue to'), button:has-text('Continuar em'), button:has-text('Continuar para'), :text-matches('already exists|já existe', 'i')\"",
  nomeRepetido: "getByText(/(already exists|já existe)/i)",
  autorizar: "getByRole('button', { name: 'Autorizar', exact: true })",
});

export const ESTADOS = Object.freeze({
  ENTRAR: "entrar_no_chatgpt",
  PENDENTE: "pendente",
  JA_EXISTE: "ja_configurado",
  ACEITE: "aguardando_aceite",
  AUTORIZAR: "aguardando_autorizar",
  CONECTADO: "conectado",
  // Intermediário (a tela continua consultando): a extensão espera o Permitir da pessoa.
  PERMITIR: "aguardando_permitir",
  FALHOU: "falhou",
  // A pessoa clicou em Parar (ou o modo guiado esgotou o prazo).
  PARADO: "parado",
});

// Etapas que a pessoa vê no modo guiado (cada uma agrupa lotes técnicos da receita).
export const ETAPAS_GUIADAS = Object.freeze({
  abrir: Object.freeze({ titulo: "Abrir o ChatGPT", mensagem: "O robô abre o ChatGPT no navegador, confere se você está na sua conta e olha os plugins que você já tem." }),
  criar: Object.freeze({ titulo: "Criar o plugin TCF Raio", mensagem: "O robô preenche o formulário do ChatGPT com o nome, a logo e o endereço do TCF Raio e cria o plugin." }),
  conectar: Object.freeze({ titulo: "Conectar o plugin", mensagem: "O robô abre o plugin TCF Raio no ChatGPT e clica em Conectar. Abre a página de entrada do TCF Raio." }),
  autorizar: Object.freeze({ titulo: "Autorizar este computador", mensagem: "O robô entra no TCF Raio por este computador e clica em Autorizar. Depois disso, falta testar pelo ChatGPT." }),
});
const REABRIR_NAVEGADOR = "Feche as janelas do navegador do TCF Raio e clique em Tentar de novo para reabri-lo.";
export const MENSAGEM_VARIOS_NAVEGADORES = "Há mais de um navegador com a extensão TCF Raio aberto. Feche os outros e deixe só o navegador do TCF Raio.";

export const MENSAGEM_PARADO = "Você parou a configuração. Nada foi desfeito: clique em Iniciar novamente quando quiser.";

const aspas = (texto) => '"' + String(texto).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
const PASSO_A_PASSO = "Use o passo a passo em tcfraio.com.br/conectar.html.";

// O plugin na lista de INSTALADOS (/settings/plugins-settings), que mostra o nome (em /plugins só há
// ícones). Só linhas dentro de main, com o link do próprio plugin; o nome tem de ser o começo exato
// do link é o nome mais a descrição. Nunca o histórico de conversas.
const INSTALADOS = "https://chatgpt.com/settings/plugins-settings";
function linkDoPlugin(saida, nome) {
  const alvo = nome.toLowerCase();
  for (const linha of String(saida).split("\n")) {
    if (!/^\s*main\b/.test(linha) || /navigation|complementary|Chat history|Histórico/i.test(linha)) continue;
    const m = linha.match(/link "([^"]*)" \[url=\/(?:settings\/plugins-settings|plugins)\/(plugins?_[A-Za-z0-9_-]+)\]/);
    if (!m) continue;
    // O nome do link é "<nome> <descrição>": vale o nome exato, ou o nome seguido exatamente da
    // NOSSA descrição. "TCF Raio Linux …" não é o "TCF Raio".
    const rotulo = m[1].trim().toLowerCase();
    if (rotulo === alvo || rotulo === alvo + " " + PLUGIN_DESCRICAO.toLowerCase()) return "https://chatgpt.com/plugins/" + m[2];
  }
  return null;
}
const conferirInstalados = (nome) =>
  `goto ${INSTALADOS}\nget url\nwait ${ALVO.instaladosProntos} --timeout 45000\nfind ${aspas(nome)}`;


const PESSOAIS = "https://chatgpt.com/plugins?directoryTab=personal";
export const PEDIDO_TESTE = "Use o TCF Raio para listar a minha pasta pessoal";

export function mensagemTesteReuso(pedido = PEDIDO_TESTE, instrucao = "no ChatGPT, envie") {
  return "O plugin TCF Raio já está na sua conta do ChatGPT. Falta testar este computador: " + instrucao + " «" + pedido + "». Se o ChatGPT pedir «Reconnect», clique nele e em «Continue to TCF Raio». Aguarde a resposta ou escolha Fazer isso depois.";
}
// Scripts fixos: nenhum texto da página vira código ou comando.
async function revelarPessoais() {
  /* Personal fica no fim do diretório novo e pode surgir sob demanda. Rola até a última
     seção já montada e aguarda a própria seção por, no máximo, 25 s. Não lê cartões. */
  const limite = Date.now() + 25000;
  while (true) {
    const secoes = [...document.querySelectorAll('main #plugins-created-by-you, main #plugins-personal')];
    if (secoes.length) { secoes[0].scrollIntoView({ block: 'end' }); return; }
    const abas = [...document.querySelectorAll('main [role="tab"][aria-selected="true"]')];
    if (abas.some(e => /^(Personal|Pessoal|Pessoais)$/.test(e.textContent.trim()) && (e.offsetWidth || e.offsetHeight))) return;
    if (Date.now() >= limite) return;
    const categorias = [...document.querySelectorAll('main section')];
    const fim = categorias.at(-1) || document.querySelector('main');
    if (fim) fim.scrollIntoView({ block: 'end' });
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
function lerPessoais() {
  /* 01/12: plugins-created-by-you / Created by you. 06/12: plugins-personal / Personal.
     Nos dois formatos o link do cartão é vazio e o nome fica no irmão. */
  const link = 'a[href*="/plugins/plugin"]';
  const antigo = /^(Created by you|Criados por você|Criado por você)$/;
  const novo = /^(Personal|Pessoal|Pessoais)$/;
  const secoes = [...document.querySelectorAll('#plugins-created-by-you, #plugins-personal')];
  const cabecalhos = [...document.querySelectorAll('main h1, main h2, main h3, main h4, main h5, main h6, main [role="heading"]')]
    .filter(e => antigo.test(e.textContent.trim()) || novo.test(e.textContent.trim()));
  if (secoes.length > 1 || cabecalhos.length > 1) return JSON.stringify({ plugins: null });
  if (!cabecalhos.length) {
    /* Só o layout antigo tem prova medida de ausência: aba pessoal selecionada e visível,
       sem nenhuma seção própria. No diretório novo, ausência permanece ilegível. */
    const abas = [...document.querySelectorAll('main [role="tab"][aria-selected="true"]')];
    const aba = abas.length === 1 && novo.test(abas[0].textContent.trim()) && (abas[0].offsetWidth || abas[0].offsetHeight);
    return JSON.stringify({ plugins: aba && !secoes.length && !document.querySelector('#plugins-store-page-search') ? [] : null, semSecao: true });
  }
  const cabecalho = cabecalhos[0];
  let secao = cabecalho.parentElement;
  while (secao && !['SECTION', 'MAIN', 'BODY', 'HTML'].includes(secao.tagName) && secao.getAttribute('role') !== 'region') secao = secao.parentElement;
  if (!secao || secao.tagName !== 'SECTION' || secoes.length !== 1 || secoes[0] !== secao) return JSON.stringify({ plugins: null });
  const titulo = secao.getAttribute('id') === 'plugins-personal' ? novo : antigo;
  if (!titulo.test(cabecalho.textContent.trim())) return JSON.stringify({ plugins: null });
  /* Outro título/região dentro da seção impede delimitar a autoria. */
  const outros = [...secao.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], section, [role="region"]')].filter(e => e !== cabecalho);
  if (outros.length) return JSON.stringify({ plugins: null });
  const primeira = t => (t || '').split(String.fromCharCode(10)).map(l => l.trim()).find(Boolean) || '';
  /* Seção presente sem cartões nunca prova lista vazia, mesmo com texto de vazio. */
  if (!secao.querySelector(link)) return JSON.stringify({ plugins: null });
  return JSON.stringify({ plugins: [...secao.querySelectorAll(link)].map(a => ({
    nome: primeira(a.innerText || a.textContent) || primeira(a.parentElement && a.parentElement.innerText),
    href: a.getAttribute('href'),
  })) });
}
function dadosPessoais(saida, nome) {
  // eval imprime JSON.stringify do resultado: um retorno string vem escapado mais uma vez.
  for (const linha of String(saida).split("\n")) {
    try {
      let dado = JSON.parse(linha);
      if (typeof dado === "string") dado = JSON.parse(dado);
      if (!Array.isArray(dado?.plugins)) continue;
      const candidatos = [], ids = new Set(), exatos = new Set(), nomes = new Map();
      let completa = true;
      for (const p of dado.plugins) {
        let url;
        try { url = typeof p?.href === "string" ? new URL(p.href, PAGINA) : null; } catch {}
        if (!url || url.origin !== "https://chatgpt.com" || url.username || url.password || !/^\/plugins\/plugins?_[A-Za-z0-9_-]+$/.test(url.pathname)) {
          completa = false;
          continue;
        }
        const endereco = url.origin + url.pathname;
        ids.add(endereco); // Autoria é do ID, mesmo se o nome desse cartão estiver ilegível.
        if (typeof p.nome !== "string" || !p.nome.trim()) { completa = false; continue; }
        const rotulo = p.nome.trim().toLowerCase();
        const base = nome.replace(/ \d+$/, "").toLowerCase(), descricao = " " + PLUGIN_DESCRICAO.toLowerCase();
        const semDescricao = rotulo.endsWith(descricao) ? rotulo.slice(0, -descricao.length) : rotulo;
        // Família («TCF Raio», «TCF Raio 2»…): qualquer um com a URL MCP exata é reaproveitado.
        // Só o nome EXATO procurado, com outra URL, conta como homônimo (senão o sufixo nunca para).
        if (semDescricao === base || (semDescricao.startsWith(base + " ") && /^\d+$/.test(semDescricao.slice(base.length + 1)))) candidatos.push(endereco);
        if (semDescricao === nome.toLowerCase()) exatos.add(endereco);
        if (candidatos.includes(endereco)) nomes.set(endereco, p.nome.trim().slice(0, semDescricao.length));
      }
      return { candidatos, ids, exatos, nomes, legivel: completa, semSecao: dado.semSecao === true };
    } catch {}
  }
  return null; // Não ler nunca prova ausência/autoria alheia.
}

// Formato real do motor: * = atual desta sessão; (active) = ativa no navegador.
// O título é JSON e pode conter endereços falsos: só o campo depois dele é URL.
const ORIGENS_LOGIN = new Set(['https://auth.openai.com', 'https://auth0.openai.com',
  'https://accounts.google.com', 'https://login.microsoftonline.com', 'https://login.live.com', 'https://appleid.apple.com']);
function urlLida(saida) {
  return saida.match(/^✓ get url[^\n]*\n\s*(https:\/\/\S+)/m)?.[1];
}

function faltaProvaDeAbertura(erro) {
  return /Configuration opening proof missing/i.test(erro?.message ?? "");
}

function paginaDeLogin(endereco) {
  try {
    const url = new URL(endereco);
    return !url.username && !url.password && (ORIGENS_LOGIN.has(url.origin) ||
      url.origin === 'https://chatgpt.com' && /^\/auth(?:\/|$)/.test(url.pathname));
  } catch { return false; }
}
// Endereço atual de UMA aba na lista do motor, em qualquer site (no login ela passa por Google,
// Microsoft, Apple…). null: a aba não está mais na lista (a pessoa fechou).
function enderecoDaAba(saida, id) {
  for (const l of String(saida).split('\n')) {
    const m = l.match(/^\s*\*?\s*(\d+)(?: \[[^\]\n]+\])? "(?:[^"\\]|\\.)*" [—-] (https?:\/\/\S+?)(?: \((?:yours|active|yours, active)\))?\s*$/);
    if (m && m[1] === String(id)) return m[2];
  }
  return null;
}
// Página do ChatGPT fora do login: só ali o robô volta a olhar a página.
function noChatGPT(endereco) {
  try {
    const url = new URL(endereco);
    return url.origin === 'https://chatgpt.com' && !url.username && !url.password && !paginaDeLogin(endereco);
  } catch { return false; }
}
function abasDoFluxo(saida, origemTcf) {
  const origens = new Set(['https://chatgpt.com', ...ORIGENS_LOGIN]);
  if (origemTcf) { try { origens.add(new URL(origemTcf).origin); } catch {} }
  return String(saida).split('\n').flatMap(l => {
    const m = l.match(/^\s*(\*)?\s*(\d+)(?: \[[^\]\n]+\])? "(?:[^"\\]|\\.)*" [—-] (https:\/\/\S+?)(?: \((yours|active|yours, active)\))?\s*$/);
    if (!m) return [];
    try {
      const u = new URL(m[3]);
      if (!origens.has(u.origin) || u.username || u.password) return [];
    } catch { return []; }
    return [{ id: m[2], url: m[3], propria: m[4]?.includes('yours'), atual: Boolean(m[1]), ativa: m[4]?.includes('active') }];
  });
}

// Só a autorização do NOSSO site (origem do programa) que devolve ao ChatGPT (redirect exato).
// Outro site, outro destino ou endereço malformado: o robô não autoriza.
const REDIRECTS_CHATGPT = new Set(["https://chatgpt.com/connector_platform_oauth_redirect"]);
export function autorizacaoDoChatGPT(urlLogin, origemTcf) {
  let u, origem;
  try {
    u = new URL(urlLogin);
    origem = new URL(origemTcf).origin;
  } catch {
    return null;
  }
  if (u.origin !== origem || u.username || u.password) return null;
  let caminho;
  if (u.pathname === "/oauth/authorize") caminho = u.pathname + u.search;
  else if (u.pathname === "/entrar") caminho = u.searchParams.get("next") ?? "";
  else return null;
  if (!caminho.startsWith("/oauth/authorize?")) return null;
  let a;
  try {
    a = new URL(caminho, origem);
  } catch {
    return null;
  }
  if (a.origin !== origem || a.pathname !== "/oauth/authorize" || a.hash) return null;
  const q = a.searchParams;
  if (q.get("response_type") !== "code" || !/^[A-Za-z0-9_-]{1,128}$/.test(q.get("client_id") ?? "")) return null;
  if (!REDIRECTS_CHATGPT.has(q.get("redirect_uri") ?? "")) return null;
  return a.pathname + a.search;
}

/**
 * Adiciona o TCF Raio como plugin do ChatGPT e conecta, em poucos lotes de comandos (cada lote é
 * UMA chamada ao navegador; o motor espera os elementos, e compara listas após 1,5 s):
 *   1. abre /plugins numa aba do grupo TCF Raio e vê se está logado e se o plugin já existe;
 *   2. abre o formulário (Adicionar → servidor MCP personalizado), na frente da pessoa;
 *   3. envia o ícone (opcional: falhar aqui não para nada);
 *   4. preenche nome, descrição e o endereço do PROGRAMA, marca o aceite e cria (o dono decidiu
 *      que o programa faz tudo; o aceite é do aviso de risco do ChatGPT para servidores MCP);
 *   5. abre o plugin criado e clica em Conectar;
 *   6. entra no TCF pelo próprio computador (link assinado pela chave dele, `entrarPeloComputador`)
 *      e clica em Autorizar. Sem esse link, para e pede que a pessoa autorize.
 *
 * executar(comandos) → { saida, falhou? }. Devolve { estado, mensagem, passos }.
 *
 * Modo guiado: com `guia` (função assíncrona), antes de cada ETAPA VISÍVEL a receita chama
 * `await guia({ etapa, total, titulo, mensagem })` e só segue se não vier "parar" (nem erro).
 * Etapas: 1 Abrir o ChatGPT (abrir + instalados); 2 Criar o plugin (formulário + ícone + criar +
 * conferir; pulada se o plugin já existe); 3 Conectar o plugin (conectar + ler o login);
 * 4 Autorizar este computador. `total` é 4 até a receita saber que o plugin já existe; daí em
 * diante, 3. Sem `guia`, a receita roda tudo de uma vez, como sempre.
 */
export async function configurarChatGPT({ conexaoAnterior, garantirNavegador, consultarPrograma, iniciarConfiguracao, executar, mcpUrl, nome = PLUGIN_NOME, icone, entrarPeloComputador, origemTcf, aviso, diario, guia, seguir: podeSeguir = async () => true, frente, esperaLoginMs = 300_000, esperaPermitirMs = 120_000, pausaMs = 2000, pausa = ms => new Promise(ok => setTimeout(ok, ms)) }) {
  if (typeof mcpUrl !== "string" || !/^https:\/\/[^\s"']+\/mcp$/.test(mcpUrl))
    return { estado: ESTADOS.FALHOU, mensagem: "Endereço do TCF Raio inválido no programa.", passos: [] };
  if (typeof nome !== "string" || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(nome))
    return { estado: ESTADOS.FALHOU, mensagem: "Nome do plugin inválido no programa.", passos: [] };
  const passos = [];
  const sessaoPendente = Symbol("sessão pendente");
  const controleRecusado = Symbol("controle da aba recusado");
  const sitePendente = Symbol("permissão de site pendente");
  let mensagemSite, encerrarConfiguracao;
  let mensagemSessao, sessaoInicial, renovouConexao = false, renovouPorProva = false;
  const conferirSessao = async () => {
    if (!consultarPrograma) return; // Receita isolada; o programa sempre fornece a consulta.
    let status;
    try { status = await consultarPrograma(); } catch { status = null; }
    mensagemSessao = status?.conexoes > 1 ? MENSAGEM_VARIOS_NAVEGADORES : "A conexão com o navegador do TCF Raio foi interrompida. Clique em Iniciar novamente para reabrir e continuar.";
    let sessao = status?.sessoes?.length === 1 && status.sessoes[0].viaArquivo === true ? status.sessoes[0] : null;
    let viaManual = false;
    // O desvio manual só retoma a conexão que o programa conferiu depois de abrir.
    // Um resultado antigo não autoriza outro perfil nem uma reconexão posterior.
    const manual = status?.conexoesAtuais?.length === 1 ? status.conexoesAtuais[0] : null;
    if (!sessao && conexaoAnterior?.estado === ESTADOS.CONECTADO && status?.publicKey === conexaoAnterior.publicKey &&
        Number.isFinite(conexaoAnterior.aberturaEm) && manual?.inicio > conexaoAnterior.aberturaEm &&
        manual.inicio <= Date.now() && manual.id === conexaoAnterior.sessao?.id && manual.browserId === conexaoAnterior.sessao?.browserId &&
        status.aguardandoPermitir === false) { sessao = manual; viaManual = true; }
    // A permissão temporária para o robô mexer no ChatGPT só vale numa conexão comprovada pelo
    // arquivo. Um pareamento comum pode continuar vivo mesmo sem essa prova. Na entrada,
    // se o daemon oferece a concessão, tenta renovar antes de usar o consentimento manual.
    if (viaManual && !sessaoInicial && !renovouConexao && garantirNavegador &&
        status?.configurationSiteGrantV1 === true) throw sessaoPendente;
    if (status?.conexoes !== 1 || !sessao || !sessao.browserId || status.aguardandoPermitir === true ||
        (sessaoInicial && (sessao.id !== sessaoInicial.id || sessao.browserId !== sessaoInicial.browserId || status.publicKey !== sessaoInicial.publicKey))) throw sessaoPendente;
    sessaoInicial ??= { ...sessao, publicKey: status.publicKey };
  };
  const interrompido = Symbol("parado");
  const leituraPendente = Symbol("conferência ilegível");
  let mensagemLeitura, abaFluxo, abaAutorizacao, limiteProcura;
  // Um único saldo para todas as procuras, inclusive sufixos e conferência após Criar.
  let saldoProcura = 150_000;
  const abaPerdida = Symbol("aba do fluxo perdida");
  const prazoProcura = Symbol("prazo da procura esgotado");
  const conferirParada = async () => { if (!(await podeSeguir())) throw interrompido; };
  const rodarUmaVez = async (passo, comandos) => {
    await conferirParada();
    // Revalida imediatamente antes de cada lote, inclusive após esperas e retomadas de login.
    await conferirSessao();
    await conferirParada();
    // O ID vem da confirmação do tab new, nunca da aba atual/ativa.
    // A seleção e a ação viajam no MESMO lote, inclusive depois de um novo processo thin.
    const somenteAbas = comandos === "tab list" || /^tab show \d+$/.test(comandos);
    const leituraLogin = passo === "ler_login" || passo === "conferir_login";
    const primeiraAbertura = passo === "abrir" && !abaFluxo;
    if (primeiraAbertura) comandos = `tab new\n${comandos}`;
    if (!somenteAbas && !primeiraAbertura && !leituraLogin) {
      const id = ['esperar_autorizar', 'autorizar'].includes(passo) ? abaAutorizacao : abaFluxo;
      const lista = await rodarUmaVez("retomar_aba", "tab list");
      if (!id || !lista.ok || !abasDoFluxo(lista.saida, origemTcf).some(a => a.id === id)) throw abaPerdida;
      comandos = `tab select ${id}\n${comandos}`;
      await conferirSessao();
      await conferirParada();
    }
    await conferirParada();
    if (limiteProcura !== undefined) {
      const restante = limiteProcura - Date.now();
      if (restante <= 0 || [...comandos.matchAll(/^wait (\d+)$/gm)].some(m => Number(m[1]) >= restante)) throw prazoProcura;
      comandos = comandos.replace(/--timeout (\d+)/g, (_, ms) => `--timeout ${Math.min(Number(ms), restante)}`);
    }
    let r;
    const inicioLote = Date.now();
    try {
      r = await executar(comandos);
    } catch (erro) {
      r = { saida: String(erro?.message ?? erro), falhou: true };
    }
    const msLote = Date.now() - inicioLote;
    // Só o sinal da ponte e a marca ✗ do motor contam: o texto da página é dado.
    const ok = !r?.falhou && !/^\s*✗/m.test(String(r?.saida ?? ""));
    // Só uma falha do motor aciona a orientação. Nunca reenvia um lote que pode ter criado
    // o plugin ou clicado em Autorizar antes do redirect bloqueado.
    const site = !ok && String(r?.saida ?? "").match(/(?:^|\n)\s*(?:✗[^\n]*?)?SITE_PERMISSION_(PENDING|DENIED):[^\n]*?(https?:\/\/[^\s<>"']+)/);
    if (site) {
      let origem;
      try { origem = new URL(site[2].replace(/[.,;]+$/, "")).origin; } catch {}
      mensagemSite = site[1] === "DENIED"
        ? `Você não permitiu o site ${origem ?? "solicitado"}. Revise a decisão no ícone do TCF Raio e clique em Tentar de novo.`
        : `Aguardando você permitir o site ${origem ?? "solicitado"} no ícone do TCF Raio. Depois clique em Tentar de novo para conferir e continuar.`;
      await aviso?.({ estado: ESTADOS.PENDENTE, mensagem: mensagemSite });
      throw sitePendente;
    }
    if (primeiraAbertura) abaFluxo = String(r?.saida ?? "").match(/^✓ tab new — tab (\d+)(?!\d)/m)?.[1];
    passos.push({ nome: passo, ok });
    // Diário para o suporte (fica só neste computador): o que o motor respondeu em cada passo.
    // O link de entrada do computador (uso único, 2 min) nunca fica gravado.
    // Hora e duração de cada lote: sem elas o diário não mostra onde o tempo foi (VM, 05/12/2026).
    diario?.push({ passo, ok, em: new Date(inicioLote).toISOString(), ms: msLote, saida: String(r?.saida ?? "").replace(/token=[A-Za-z0-9._%-]+/g, "token=[oculto]").slice(0, 6000) });
    await conferirParada();
    const saida = String(r?.saida ?? "");
    if (!ok && /^(?:✗[^\n]*? [—-] )?(?:TCF Raio: origem n[ãa]o autoriz[áa]vel\.?|no internal CDP session\.?|The tab detached from the debugger before it was ready[^\n]*)\s*$/im.test(saida)) {
      // Um redirecionamento para login pode ter ocorrido entre a listagem e o comando.
      // Só consulta metadados e só na fase de abertura/espera. Nunca repete um lote de escrita.
      if (abaFluxo && comandos !== "tab list" && ["abrir", "mostrar_login", "esperar_login"].includes(passo)) {
        const lista = await rodarUmaVez("conferir_aba", "tab list");
        const endereco = lista.ok && enderecoDaAba(lista.saida, abaFluxo);
        if (paginaDeLogin(endereco)) return { ok, saida, login: endereco };
      }
      throw controleRecusado;
    }
    return { ok, saida };
  };
  const loginPendente = Symbol("login pendente");
  // O prazo pertence à tentativa inteira: voltar ao login/MFA não concede mais tempo.
  let limiteLogin;
  const esperarEntrada = async (enderecoLido) => {
    limiteLogin ??= Date.now() + esperaLoginMs;
    const mensagem = "Entre na sua conta do ChatGPT na janela que abriu. Depois disso, o robô continua sozinho.";
    const mensagemSemConta = "O ChatGPT abriu sem conta. Na janela do navegador, clique em «Log in» (Entrar) e entre na sua conta. Depois disso, o robô continua sozinho.";
    const abas = await rodarUmaVez("mostrar_login", "tab list");
    const inicio = abas.ok && abaFluxo ? enderecoDaAba(abas.saida, abaFluxo) : null;
    if (!inicio) throw abaPerdida;
    // Nas páginas de login (chatgpt.com/auth, OpenAI, Google, Microsoft, Apple) o motor não toca na
    // aba: «tab show» e «wait» ali davam «origem não autorizável» em sequência e, no login com
    // Google, viravam um pedido para a pessoa permitir google.com (teste real na VM, 05/12/2026).
    let viuLogin = paginaDeLogin(enderecoLido) || paginaDeLogin(inicio);
    if (noChatGPT(inicio)) {
      const mostrar = await rodarUmaVez("mostrar_login", `tab show ${abaFluxo}`);
      viuLogin ||= Boolean(mostrar.login);
    }
    try { await frente?.(); } catch {}
    await aviso?.(viuLogin ? { estado: ESTADOS.ENTRAR, mensagem } :
      { estado: "em_andamento_etapa", mensagem: "Aguardando o ChatGPT abrir a página de plugins." });
    // Uma página lenta pode redirecionar depois. Só a entrada identificada usa a espera de cinco minutos.
    const limitePagina = Math.min(limiteLogin, Date.now() + 20_000);
    const prazoAtual = () => viuLogin ? limiteLogin : limitePagina;
    while (Date.now() < prazoAtual()) {
      await conferirParada();
      await pausa(Math.max(1, Math.min(pausaMs, prazoAtual() - Date.now())));
      await conferirParada();
      const restante = prazoAtual() - Date.now();
      if (restante <= 0) break;
      // Só o endereço da aba (lista de abas, sem abrir a página) diz se a pessoa ainda está no login.
      const lista = await rodarUmaVez("esperar_login", "tab list");
      const agora = lista.ok ? enderecoDaAba(lista.saida, abaFluxo) : undefined;
      if (agora === null) throw abaPerdida;
      if (!viuLogin && paginaDeLogin(agora)) {
        viuLogin = true;
        await aviso?.({ estado: ESTADOS.ENTRAR, mensagem });
      }
      if (!noChatGPT(agora)) continue;
      const resta = prazoAtual() - Date.now();
      if (resta <= 0) break;
      const pronto = await rodarUmaVez("esperar_login", `wait ${ALVO.logado} --timeout ${Math.min(2000, resta)}`);
      if (pronto.login && !viuLogin) {
        viuLogin = true;
        await aviso?.({ estado: ESTADOS.ENTRAR, mensagem });
      }
      if (Date.now() < prazoAtual() && pronto.ok && pronto.saida.includes("✓ wait " + ALVO.logado)) {
        await aviso?.({ estado: "em_andamento_etapa", mensagem: "O ChatGPT está pronto. O robô está continuando." });
        return;
      }
      // Página do ChatGPT aberta sem conta: os botões de entrada são a prova positiva de que falta
      // o login (não é página lenta). Passa a valer o prazo de login e o aviso certo para a pessoa.
      const sobra = prazoAtual() - Date.now();
      if (!viuLogin && !pronto.ok && sobra > 0) {
        const fora = await rodarUmaVez("esperar_login", `wait ${ALVO.deslogado} --timeout ${Math.min(1000, sobra)}`);
        if (fora.ok && fora.saida.includes("✓ wait " + ALVO.deslogado)) {
          viuLogin = true;
          await aviso?.({ estado: ESTADOS.ENTRAR, mensagem: mensagemSemConta });
        }
      }
    }
    if (viuLogin) throw loginPendente;
    mensagemLeitura = "O ChatGPT não terminou de abrir a página de plugins. Clique em Tentar de novo.";
    throw leituraPendente;
  };
  const rodar = async (passo, comandos) => {
    let r = await rodarUmaVez(passo, comandos);
    // Uma sessão pode expirar no meio. Só o endereço lido pelo motor aciona a retomada.
    const url = urlLida(r.saida);
    if (!r.ok && passo !== "abrir" && paginaDeLogin(url)) {
      await esperarEntrada(url);
      r = await rodarUmaVez(passo, comandos);
    }
    return r;
  };
  const falha = (mensagem) => ({ estado: ESTADOS.FALHOU, mensagem, passos });
  // Modo guiado: pergunta à pessoa (pela janela) antes de cada etapa visível.
  let total = 4;
  const seguir = async (etapa, chave) => {
    if (typeof guia !== "function") return true;
    let resposta;
    try {
      resposta = await guia({ etapa, total, titulo: ETAPAS_GUIADAS[chave].titulo, mensagem: ETAPAS_GUIADAS[chave].mensagem });
    } catch {
      resposta = "parar";
    }
    return resposta !== "parar";
  };
  const parado = () => ({ estado: ESTADOS.PARADO, mensagem: MENSAGEM_PARADO, passos });

  try {
    await conferirParada();
    try { await conferirSessao(); }
    catch (erro) {
      if (erro !== sessaoPendente || !garantirNavegador || mensagemSessao === MENSAGEM_VARIOS_NAVEGADORES) throw erro;
      // Só na entrada: perder ou trocar a sessão no meio de um lote continua interrompendo.
      await conferirParada();
      renovouConexao = true;
      const conexao = await garantirNavegador();
      await conferirParada();
      if (conexao.estado !== ESTADOS.CONECTADO) return { ...conexao, abrirNavegador: [ESTADOS.FALHOU, SEM_NAVEGADOR].includes(conexao.estado), passos };
      conexaoAnterior = conexao;
      await conferirSessao();
    }
    if (!(await seguir(1, "abrir"))) return parado();
    let erroInicio;
    try { encerrarConfiguracao = await iniciarConfiguracao?.(sessaoInicial); }
    catch (erro) { erroInicio = erro; }
    // A abertura é consumida no pareamento. Se begin recusar o contexto dessa conexão,
    // só outra conexão comprovada pode retomar esta tentativa de configuração.
    // A renovação da ENTRADA (conexão antiga ou navegador fechado) não gasta esta: logo depois de
    // abrir o navegador a prova pode faltar no primeiro começo (VM, 07/12/2026: o primeiro uso após
    // atualizar parava no guia manual). Uma renovação com prova exigida por tentativa, e só uma.
    if (faltaProvaDeAbertura(erroInicio) && garantirNavegador && !renovouPorProva) {
      renovouPorProva = true;
      renovouConexao = true;
      await conferirParada();
      const anterior = sessaoInicial;
      const conexao = await garantirNavegador({ exigirProva: true });
      await conferirParada();
      if (conexao.estado !== ESTADOS.CONECTADO) return { ...conexao, abrirNavegador: [ESTADOS.FALHOU, SEM_NAVEGADOR].includes(conexao.estado), passos };
      conexaoAnterior = conexao;
      sessaoInicial = undefined;
      await conferirSessao();
      if (sessaoInicial?.viaArquivo !== true || sessaoInicial.configurationSiteGrantV1 !== true ||
          sessaoInicial.publicKey !== anterior?.publicKey || sessaoInicial.id === anterior?.id ||
          sessaoInicial.id !== conexao.sessao?.id || sessaoInicial.browserId !== conexao.sessao?.browserId)
        throw controleRecusado;
      erroInicio = undefined;
      try { encerrarConfiguracao = await iniciarConfiguracao?.(sessaoInicial); }
      catch (erro) { erroInicio = erro; }
      if (!erroInicio && !encerrarConfiguracao) throw controleRecusado;
    }
    if (faltaProvaDeAbertura(erroInicio)) throw controleRecusado;
    if (erroInicio) return { estado: ESTADOS.PENDENTE, mensagem: String(erroInicio?.message ?? erroInicio), passos };
    await conferirParada();

    // 1. Abrir e olhar (um lote). Na primeira vez a extensão pede o Permitir da PESSOA: a extensão
    // abre sozinha uma aba com o código; aqui o código vai para a tela de Configurações e a receita
    // ESPERA (sem novo clique em Configurar automaticamente).
    // 20 s: sem login, o ChatGPT só redireciona para a entrada DEPOIS de carregar, e esperar 45 s pelo
    // «Adicionar» ali era tempo perdido (teste real na VM). Página lenta também cai na espera abaixo,
    // que confere pela própria aba e segue assim que o ChatGPT aparece.
    const abrir = `goto ${PAGINA}\ntab list\nget url\nwait ${ALVO.adicionar} --timeout 20000`;
    let aberto = await rodar("abrir", abrir);
    // Na primeira navegação de um navegador recém-aberto a extensão troca a ligação com a aba e o
    // motor devolve «Tab attachment was replaced» sem ter aberto nada (VM, 07/12/2026: a instalação
    // do zero parava aqui com «Não consegui abrir o ChatGPT»). Passageiro: uma repetição, e só uma.
    if (!aberto.ok && !aberto.login && /Tab attachment was replaced/i.test(aberto.saida)) {
      await pausa(pausaMs);
      aberto = await rodar("abrir", abrir);
    }
    for (let esperou = 0; !aberto.ok && !aberto.login && /Click Allow|Permitir|Allow\b/i.test(aberto.saida) && esperou < esperaPermitirMs; esperou += pausaMs) {
      const codigo = aberto.saida.match(/\b(\d{3} \d{3})\b/)?.[1];
      await aviso?.({
        estado: ESTADOS.PERMITIR,
        mensagem:
          "No navegador abriu a aba «TCF Raio — Permitir»" + (codigo ? " com o código " + codigo : "") +
          ". Confira o código e clique em Permitir (é só uma vez). Depois o TCF Raio continua sozinho.",
      });
      await pausa(pausaMs);
      passos.pop();
      aberto = await rodar("abrir", abrir);
    }
    // Login/MFA pertence à pessoa. Consulta a mesma aba, sem navegar e apagar o formulário.
    const endereco = aberto.login ?? urlLida(aberto.saida) ?? enderecoDaAba(aberto.saida, abaFluxo);
    if (!aberto.ok && (paginaDeLogin(endereco) || noChatGPT(endereco))) {
      await esperarEntrada(endereco);
      // O login pode terminar na página inicial: volta ao endereço da etapa que estava rodando.
      aberto = await rodar("abrir", abrir);
    }
    if (!aberto.ok) return falha("Não consegui abrir o ChatGPT no navegador. Confira se a extensão TCF Raio está instalada e permitida.");
    if (!abaFluxo) throw abaPerdida;
    const aba = abaFluxo;
    const nomeBase = nome;
    let homonimo = false;
    const conferirUrl = async (plugin) => {
      const pagina = plugin.replace("/plugins/", "/settings/plugins-settings/");
      const r = await rodar("conferir_url", `goto ${pagina}\nget url\nwait ${ALVO.urlConfigurada} --timeout 45000\nget text ${ALVO.urlConfigurada}`);
      const endereco = r.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1];
      const linha = r.saida.split(/✓ get text[^\n]*\n/).at(1)?.split(/\n(?:Page:|✓|✗)/)[0].trim().split(/\s+/);
      if (!r.ok || endereco !== pagina || linha?.length !== 2 || linha[0] !== "URL") return null;
      try { if (!['https:', 'http:'].includes(new URL(linha[1]).protocol)) return null; } catch { return null; }
      return linha[1] === mcpUrl;
    };
    const procurar = async (alvo, passo = "instalados") => {
      let viuInstalado = false;
      limiteProcura = Date.now() + saldoProcura;
      try {
        for (let tentativa = 0; tentativa < 3; tentativa++) {
          const avaliarPessoais = `eval ${aspas(lerPessoais.toString().replace(/\s*\n\s*/g, " "))}`;
          const leituraPessoal = `get url\n${avaliarPessoais}`;
          const revelar = `eval ${aspas(revelarPessoais.toString().replace(/\s*\n\s*/g, " "))}`;
          const pessoal = await rodar("pessoais", `goto ${PESSOAIS}\n${revelar}\nget url\nwait ${ALVO.pessoaisProntos} --timeout 25000\n${avaliarPessoais}`);
          // O lançamento novo remove a consulta. Só os dois endereços conhecidos são aceitos.
          const ler = r => r.ok && [PESSOAIS, PAGINA].includes(urlLida(r.saida)) ? dadosPessoais(r.saida, alvo) : null;
          let proprios = ler(pessoal);
          // Após timeout, lê a mesma página. Só o leitor pode provar vazio no layout antigo.
          if (!proprios && !pessoal.ok) proprios = ler(await rodar("pessoais_sem_cartao", leituraPessoal));
          const mesmosIds = (a, b) => a.size === b.size && [...a].every(id => b.has(id));
          if (proprios) {
            // Sem navegar entre leituras: recarregar faria a lista voltar ao primeiro cartão.
            const segunda = ler(await rodar("pessoais_estaveis", `wait 1500\n${leituraPessoal}`));
            if (segunda) {
              segunda.estavel = mesmosIds(proprios.ids, segunda.ids);
              segunda.completa = proprios.legivel && segunda.legivel && segunda.estavel;
            }
            proprios = segunda;
          }
          let instalados = await rodar(passo, conferirInstalados(alvo));
          const leuLista = r => r.ok && r.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] === INSTALADOS;
          let leuInstalados = leuLista(instalados);
          if (leuInstalados) {
            const segunda = await rodar(passo, `wait 1500\nget url\nfind ${aspas(alvo)}`);
            const ids = r => new Set([...r.saida.matchAll(/^\s*main\b.*\[url=\/(?:settings\/plugins-settings|plugins)\/(plugins?_[A-Za-z0-9_-]+)\]/gm)].map(m => m[1]));
            leuInstalados = leuLista(segunda) && mesmosIds(ids(instalados), ids(segunda));
            instalados = segunda;
          }
          const instalado = leuInstalados ? linkDoPlugin(instalados.saida, alvo) : null;
          viuInstalado ||= Boolean(instalado);
          let ilegivel = !proprios?.completa || !leuInstalados;
          let outro = false;
          if (proprios?.estavel) {
            const candidatos = new Set(proprios.candidatos);
            if (instalado && proprios.ids.has(instalado)) candidatos.add(instalado);
            else if (instalado && proprios.semSecao) ilegivel = true;
            if (proprios.semSecao && new RegExp('link "' + nomeBase.replace(/[^A-Za-z0-9 ]/g, ".") + '( \\d+)?[ "]', "i").test(instalados.saida)) ilegivel = true;
            else if (instalado && proprios.completa) outro = true;
            for (const candidato of candidatos) {
              const igual = await conferirUrl(candidato);
              if (Date.now() >= limiteProcura) throw prazoProcura;
              if (igual === true) {
                // Reaproveitou «TCF Raio 2»? O diálogo e o pedido de teste citam esse nome, não o base.
                const real = proprios.nomes.get(candidato);
                if (real && /^[\p{L}\p{N} ]{1,60}$/u.test(real)) nome = real;
                return candidato;
              }
              if (igual === null) ilegivel = true;
              else if (proprios.exatos.has(candidato) || candidato === instalado) outro = true;
            }
          }
          if (Date.now() >= limiteProcura) throw prazoProcura;
          if (!ilegivel) { homonimo = outro; return null; }
        }
      } catch (erro) {
        if (erro !== prazoProcura) throw erro;
      } finally {
        saldoProcura = Math.max(0, limiteProcura - Date.now());
        limiteProcura = undefined;
      }
      mensagemLeitura = passo === "conferir" && viuInstalado
        ? "O plugin foi criado, mas não consegui conferir. Clique em Tentar de novo."
        : "Não consegui conferir a autoria e o endereço do plugin. Clique em Tentar de novo.";
      throw leituraPendente;
    };
    const nomeAlternativo = async (n) => {
      nome = nomeBase + " " + n;
      await aviso?.({ estado: "em_andamento_etapa", mensagem: "Já existe um plugin com esse nome, de outro autor ou endereço. Vou conferir o nome «" + nome + "»." });
    };
    let sufixo = 1;
    const procurarNomeDisponivel = async (encontrado) => {
      while (!encontrado && homonimo) {
        if (++sufixo > 4) {
          mensagemLeitura = "Os nomes disponíveis já estão em uso. Clique em Tentar de novo.";
          throw leituraPendente;
        }
        await nomeAlternativo(sufixo);
        encontrado = await procurar(nome); // Confere também o sufixo ANTES de abrir Criar.
      }
      return encontrado;
    };
    let plugin = await procurarNomeDisponivel(await procurar(nome));
    if (plugin) {
      total = 3;
      await aviso?.({ estado: "em_andamento_etapa", mensagem: "Encontrei «" + nome + "» com o mesmo endereço. Vou reaproveitar esse plugin." });
    }

    if (!plugin) {
      if (!(await seguir(2, "criar"))) return parado();
      // 2. Formulário na frente da pessoa (a aba do robô vem para a frente).
      // O ChatGPT é pesado: num computador lento a página de plugins leva mais de 20 s para mostrar o
      // «Add» (visto em 01/12/2026). A espera acaba assim que o botão aparece; se ainda assim falhar,
      // tenta uma segunda vez antes de desistir.
      const abrirFormulario = () =>
        rodar(
          "formulario",
          (aba ? `tab show ${aba}\n` : "") + `goto ${PAGINA}\nget url\nwait ${ALVO.adicionar} --timeout 45000\nclick ${ALVO.adicionar}\nclick ${ALVO.itemMcp}\nwait ${ALVO.nome} --timeout 20000`,
        );
      let form = await abrirFormulario();
      if (!form.ok) {
        passos.pop();
        form = await abrirFormulario();
      }
      if (!form.ok) return falha("Não achei o formulário de servidor MCP do ChatGPT. A tela pode ter mudado. " + PASSO_A_PASSO);
      // 3. Ícone: opcional.
      if (typeof icone === "string" && icone && !/["\n]/.test(icone)) await rodar("icone", `upload ${ALVO.icone} ${aspas(icone)}`);
      // O preenchimento pode demorar: Parar precisa ser conferido antes de despachar Criar.
      const preencherECriar = async () => {
        const preenchido = await rodar("preencher", `fill ${ALVO.nome} ${aspas(nome)}\nfill ${ALVO.descricao} ${aspas(PLUGIN_DESCRICAO)}\nfill ${ALVO.url} ${aspas(mcpUrl)}\nscroll ${ALVO.aceite}\nclick ${ALVO.aceiteTexto}\nscroll ${ALVO.criar}`);
        if (!preenchido.ok) return preenchido;
        await conferirParada();
        return rodar("criar", `click ${ALVO.criar}\nwait ${ALVO.criadoOuRepetido} --timeout 60000`);
      };
      let criado = await preencherECriar();
      // Antes de escolher um sufixo, procura de novo: o plugin pode ter acabado de aparecer.
      // A procura sai do formulário; se não achar URL igual, reabre e preenche com dados do programa.
      while (criado.ok) {
        const repetido = await rodar("nome_repetido", `wait ${ALVO.nomeRepetido} --timeout 1500`);
        passos.pop();
        // Só conta com a prova do motor (a linha «✓ wait getByText…» do próprio passo)
        if (!repetido.ok || !/✓ wait getByText/.test(repetido.saida)) break;
        plugin = await procurar(nome);
        if (plugin) break;
        if (!homonimo) {
          mensagemLeitura = "O ChatGPT informou que o nome já existe, mas não consegui comprovar qual plugin é. Clique em Tentar de novo.";
          throw leituraPendente;
        }
        // A nova procura só avança com conflito comprovado e verifica cada sufixo.
        plugin = await procurarNomeDisponivel(plugin);
        if (plugin) break;
        const reaberto = await abrirFormulario();
        if (!reaberto.ok) return falha("Não consegui reabrir o formulário. Clique em Tentar de novo.");
        criado = await preencherECriar();
      }
      // O ChatGPT leva uns 15–20 s para criar o plugin e só então mostra «Continuar em <nome>»
      // (medido em 29/11/2026): sair da página antes disso cancelava a criação.
      // Reconfere autoria nas seções próprias, instalados e URL pela mesma procura; vale
      // mesmo se a espera acima não viu a confirmação, porque o plugin pode ter sido criado.
      plugin ??= await procurar(nome, "conferir");
      if (!plugin) {
        const motivo = /discover OAuth|OAuth settings|configurações de OAuth/i.test(criado.saida)
          ? "O ChatGPT não conseguiu falar com o servidor do TCF Raio (OAuth). Confira a internet e tente de novo."
          : "Não consegui criar o plugin no ChatGPT. " + PASSO_A_PASSO;
        return falha(motivo);
      }
    }

    // 5. Conectar (o ChatGPT abre o login do TCF numa aba nova).
    // O ChatGPT leva ao login do NOSSO site (…/entrar?next=%2Foauth%2Fauthorize…, na mesma aba ou
    // numa nova): espera-se o endereço do site do programa, não um pedaço do caminho.
    if (!(await seguir(total - 1, "conectar"))) return parado();
    const esperaLogin = typeof origemTcf === "string" && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origemTcf) ? origemTcf + "/**" : "**/oauth/**";
    const pedirTeste = async (estado) => {
      // Preencher o editor não envia. Sem validação ao vivo do ?q=, não dependemos de ele
      // apenas preencher (e não enviar automaticamente) nas diferentes versões do ChatGPT.
      // O pedido cita o plugin EFETIVAMENTE usado («TCF Raio 2» quando foi esse): com dois plugins
      // parecidos na conta, «Use o TCF Raio…» poderia acionar o outro (auditoria de 01/12/2026).
      const pedidoTeste = PEDIDO_TESTE.replace(PLUGIN_NOME, nome);
      const teste = await rodar("abrir_teste", `goto https://chatgpt.com/\nwait ${ALVO.pedido} --timeout 45000\nfill ${ALVO.pedido} ${aspas(pedidoTeste)}\ntab list`);
      if (teste.ok) await rodar("mostrar_teste", `tab show ${abaFluxo}`);
      if (estado === ESTADOS.JA_EXISTE) return { estado, mensagem: mensagemTesteReuso(pedidoTeste,
        teste.ok ? "na conversa que abriu, aperte Enter para enviar" : "Não consegui preparar o pedido. Abra uma conversa no ChatGPT e envie:"), passos };
      return { estado, mensagem: "Conectado. Falta um teste. " + (teste.ok ? "Na conversa que abriu, aperte Enter para enviar: «" : "Não consegui preparar o pedido. Abra uma conversa no ChatGPT e envie: «") + pedidoTeste + "». Aguarde a resposta ou escolha Fazer isso depois." + (nome !== nomeBase ? " Usei «" + nome + "» porque o nome anterior estava em uso por outro autor ou endereço." : ""), passos };
    };
    // Uma instalação positiva vale; ausência de Conectar nunca vale como sucesso.
    const pagina = plugin.replace("/plugins/", "/settings/plugins-settings/");
    let conectar = await rodar("conectar", `goto ${pagina}\nget url\nwait ${ALVO.conectar} --timeout 15000`);
    if (!conectar.ok) {
      const positivo = await rodar("conexao_positiva", `get url\nwait ${ALVO.conectado} --timeout 1500`);
      const paginaConfirmada = positivo.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1];
      if (positivo.ok && paginaConfirmada === pagina && positivo.saida.includes("✓ wait " + ALVO.conectado)) return await pedirTeste(ESTADOS.JA_EXISTE);
      // Plugin pessoal ainda não instalado: a página pública oferece Instalar plugin.
      const instalar = await rodar("instalar", `goto ${plugin}\nget url\nwait ${ALVO.instalar} --timeout 1500`);
      if (!instalar.ok || !instalar.saida.includes("✓ wait " + ALVO.instalar))
        return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui confirmar a conexão do plugin. A página pode estar lenta ou ter mudado. Clique em Tentar de novo.", passos };
      conectar = await rodar("instalar", `click ${ALVO.instalar}\nwait ${ALVO.conectar} --timeout 15000`);
      if (!conectar.ok) return { estado: ESTADOS.PENDENTE, mensagem: "O plugin ainda não mostrou Conectar. Clique em Tentar de novo.", passos };
    }
    // ChatGPT real (01/12/2026): depois de «Connect» aparece o diálogo «Continue to <nome> ↗», e só
    // esse segundo clique abre a autorização do NOSSO site, numa aba nova.
    const listaAntes = await rodar("abas_antes", "tab list");
    if (!listaAntes.ok) return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui conferir as abas antes de conectar. Clique em Tentar de novo.", passos };
    const antes = new Set(abasDoFluxo(listaAntes.saida, origemTcf).map(a => a.id));
    const clicou = await rodar("conectar", `click ${ALVO.conectar}\nwait 1000`);
    if (clicou.ok) {
      const continuar = "getByRole('button', { name: /^(Continue to|Continuar em|Continuar para) " + nome.replace(/[^A-Za-z0-9 ]/g, ".") + "[^A-Za-z0-9]*$/ })";
      const dialogo = await rodar("continuar_conexao", `wait ${continuar} --timeout 8000`);
      if (dialogo.ok) {
        await conferirParada();
        const seguiu = await rodar("continuar_conexao", `click ${continuar}\nwait 1000`);
        if (!seguiu.ok) return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui continuar a conexão do plugin. Clique em Tentar de novo.", passos };
      }
    }
    // Só o campo URL (nunca o título) identifica a autorização, com origem e redirect exatos.
    const pedirAutorizar = { estado: ESTADOS.AUTORIZAR, mensagem: "Não consegui confirmar uma única aba de autorização do TCF Raio. Confira a página que abriu ou clique em Tentar de novo.", passos };
    let autorizacoes = [];
    conectar = clicou;
    for (let vez = 0; clicou.ok && vez < 10 && autorizacoes.length !== 1; vez++) {
      const abas = await rodar("aba_autorizacao", `wait 2500\ntab list`);
      conectar = { ok: clicou.ok, saida: abas.saida };
      // O «tab list» abrevia o endereço («…»): aqui só a ORIGEM do nosso site escolhe a candidata;
      // o pedido de autorização inteiro (origem + redirect exatos) é conferido logo abaixo, com «get url».
      autorizacoes = typeof origemTcf === "string" ? abasDoFluxo(abas.saida, origemTcf)
        // Nunca uma aba do TCF que a pessoa já tinha aberta: só a do robô ou uma nascida deste Connect.
        .filter(a => a.url.startsWith(origemTcf + "/") && (a.id === abaFluxo || !antes.has(a.id))) : [];
    }
    // O robô só entra e autoriza na PRÓPRIA aba (é onde o ChatGPT real abre a autorização). Se ela
    // nascer em outra aba, não há como provar que veio deste Connect: a pessoa conclui à mão.
    const abaLogin = autorizacoes.length === 1 && autorizacoes[0].id === abaFluxo ? autorizacoes[0].id : null;
    if (!abaLogin && autorizacoes.length) return pedirAutorizar;
    // O Conectar falhou e nenhuma página de login abriu: nada de dizer «Plugin criado». O caso real
    // é um plugin antigo com o mesmo nome, criado para outro endereço.
    if (!conectar.ok && !abaLogin)
      return falha(
        "O plugin «" + nome + "» já está na sua conta do ChatGPT, mas o ChatGPT não conseguiu abrir a conexão dele com este computador (pode ser um plugin antigo, de outro endereço). No ChatGPT, abra Plugins, remova esse plugin e clique em Tentar de novo. " + PASSO_A_PASSO,
      );
    if (!abaLogin || typeof entrarPeloComputador !== "function" || typeof origemTcf !== "string") return pedirAutorizar;
    const lida = await rodar("ler_login", `tab select ${abaLogin}\nget url`);
    const urlLogin = lida.ok ? lida.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] : null;
    const authorize = autorizacaoDoChatGPT(urlLogin, origemTcf);
    if (!authorize) return pedirAutorizar;
    abaAutorizacao = abaLogin;

    // 6. Entrar pelo computador e autorizar (o link é do programa, nunca da página).
    if (!(await seguir(total, "autorizar"))) return parado();
    let link;
    try {
      link = await entrarPeloComputador(authorize);
    } catch {
      link = null;
    }
    if (typeof link !== "string" || !/^https:\/\/[^\s"]+$/.test(link))
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Plugin criado! Na página do TCF Raio que abriu, entre na sua conta e clique em Autorizar.", passos };
    // A leitura do endereço foi feita antes (e, no modo guiado, a pessoa pode ter demorado a
    // avançar): a aba é conferida DE NOVO agora, e o link do computador só é entregue se ela ainda
    // está no nosso site, no mesmo pedido de autorização.
    const relida = await rodar("conferir_login", `tab select ${abaLogin}\nget url`);
    const urlAgora = relida.ok ? relida.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] : null;
    if (autorizacaoDoChatGPT(urlAgora, origemTcf) !== authorize)
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Plugin criado! Na página do TCF Raio que abriu, entre na sua conta e clique em Autorizar.", passos };
    const prontoParaAutorizar = await rodar(
      "esperar_autorizar",
      // O site só aceita o link do computador numa navegação que não venha de outro site nem de uma
      // extensão (Sec-Fetch-Site). A aba já está no NOSSO site (conferido acima pelo endereço lido do
      // motor): a própria página navega para o link, e a navegação sai como «same-origin».
      `tab show ${abaLogin}\neval ${aspas("() => { location.assign(" + JSON.stringify(link) + "); return 1; }")}\nwait ${ALVO.autorizar} --timeout 20000`,
    );
    if (!prontoParaAutorizar.ok)
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Plugin criado! Na página do TCF Raio que abriu, clique em Autorizar.", passos };
    // A espera pode durar segundos. Parar nesse intervalo precisa impedir o clique.
    await conferirParada();
    const autorizou = await rodar("autorizar", `click ${ALVO.autorizar}\nwait --url **chatgpt.com/** --timeout 20000`);
    if (!autorizou.ok)
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Plugin criado! Na página do TCF Raio que abriu, clique em Autorizar.", passos };
    // Teste real (01/12/2026): chegar a chatgpt.com/connector/oauth_callback NÃO é estar conectado.
    // Sair dessa página cedo aborta a troca do código e o plugin continua pedindo «Connect».
    // Primeiro espera, sem navegar, o ChatGPT sair do retorno; depois exige a marca positiva na página do plugin.
    const retorno = await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
    if (!retorno.ok) await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
    // Só se navega com o endereço LIDO e fora do retorno: sem leitura, ou ainda em
    // /connector/oauth_callback, a troca pode estar em curso (vale mesmo se a espera deu certo).
    const onde = (await rodar("retorno_chatgpt", "get url")).saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] ?? "";
    if (!onde || onde.includes("/connector/oauth_callback"))
      return { estado: ESTADOS.PENDENTE, mensagem: "O ChatGPT ainda está concluindo a conexão. Aguarde um instante e clique em Tentar de novo.", passos };
    let confirmada = false;
    for (let vez = 0; vez < 2 && !confirmada; vez++) {
      const positivo = await rodar("confirmar_conexao", `goto ${pagina}\nget url\nwait ${ALVO.conectado} --timeout 30000`);
      confirmada = positivo.ok && positivo.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] === pagina && positivo.saida.includes("✓ wait " + ALVO.conectado);
    }
    if (!confirmada)
      return { estado: ESTADOS.PENDENTE, mensagem: "Autorizei, mas o ChatGPT ainda não mostrou o plugin conectado. Clique em Tentar de novo.", passos };
    return await pedirTeste(ESTADOS.CONECTADO);
  } catch (erro) {
    if (erro === controleRecusado) return { estado: ESTADOS.PENDENTE, mensagem: "O ChatGPT abriu um conteúdo que o robô não pode controlar, e a configuração automática parou. Nada foi desfeito. Faça a ligação você mesmo em 5 passos com imagens: tcfraio.com.br/conectar.html", passos };
    if (erro === sitePendente) return { estado: ESTADOS.PENDENTE, mensagem: mensagemSite, passos };
    if (erro === abaPerdida) return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui localizar a aba da configuração. Clique em Tentar de novo para reabrir o ChatGPT.", passos };
    if (erro === leituraPendente) return { estado: ESTADOS.PENDENTE, mensagem: mensagemLeitura, passos };
    if (erro === sessaoPendente) return { estado: ESTADOS.PENDENTE, mensagem: mensagemSessao, passos };
    if (erro === interrompido) return parado();
    if (erro === loginPendente) return { estado: ESTADOS.PENDENTE, mensagem: "O tempo para entrar terminou. Entre no ChatGPT e clique em Tentar de novo.", passos };
    throw erro;
  } finally {
    await encerrarConfiguracao?.();
  }
}

// O ícone do ChatGPT (256×256, < 10 KB) vai no pacote, ao lado do programa. O navegador não lê a
// pasta do programa (regras de arquivo): vai uma cópia para a pasta temporária.
function iconePadrao() {
  const self = fileURLToPath(import.meta.url);
  return basename(self) === "desktop.mjs" ? join(dirname(self), "icone-chatgpt.png") : join(dirname(self), "../web/public/icone-chatgpt.png");
}
// Pasta temporária PRIVADA desta execução (mkdtemp, só do usuário) e cópia exclusiva: ninguém
// troca o arquivo que vai ser enviado ao ChatGPT nem o deixa pronto antes num nome previsível.
// Quem chama apaga a pasta no fim (`pasta`).
async function copiarIcone(origem) {
  if (typeof origem !== "string" || !origem) return {};
  let pasta;
  try {
    pasta = await mkdtemp(join(tmpdir(), "tcf-raio-icone-"));
    const arquivo = join(pasta, "icone-chatgpt.png");
    await copyFile(origem, arquivo, FS.COPYFILE_EXCL);
    return { arquivo, pasta };
  } catch {
    if (pasta) await rm(pasta, { recursive: true, force: true }).catch(() => {});
    return {};
  }
}

export async function gravarJsonAtomico(file, data, camada = sistema) {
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

function extrairIdPedido(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.id === "string" && parsed.id.trim()) return parsed.id.trim();
  } catch {}
  return text.split(/\r?\n/, 1)[0]?.trim() || null;
}

// Só `{ "modo": "guiado" }` liga o modo guiado; qualquer outra coisa é o modo automático.
function modoDoPedido(raw) {
  try {
    return JSON.parse(String(raw ?? ""))?.modo === "guiado" ? "guiado" : "automatico";
  } catch {
    return "automatico";
  }
}

/**
 * Vigia o arquivo-pedido `<statePath>/configurar-chatgpt` e executa `configurarChatGPT`.
 * Um pedido por vez: um segundo pedido durante a execução recebe FALHOU ("já em andamento").
 * Pedido `{ id, modo: "guiado" }`: antes de cada etapa o vigia grava `aguardando_avanco` no
 * resultado e espera o arquivo `<statePath>/configurar-chatgpt.avanco` com `{ id, etapa }`
 * (Avançar) ou `{ id, parar: true }` (Parar). Sem resposta em `esperaAvancoMs`, ou com o vigia
 * fechado, a receita para.
 * Exceção única à regra 8 de docs/NAVEGADOR.md: o `before` da ponte confere só a permissão
 * do Navegador, sem recusar a página de configurações aberta.
 */
/**
 * Quando a receita termina, quem fica na frente? O navegador do TCF Raio quando a próxima ação
 * da pessoa é LÁ (entrar no ChatGPT); em todos os outros casos, a janela de Configurações.
 */
// Estados de uma configuração em curso (os mesmos que a janela trata como «rodando»).
export const EM_CURSO_CONFIGURAR = new Set(["em_andamento", "em_andamento_etapa", "aguardando_avanco", "aguardando_permitir", "entrar_no_chatgpt"]);
export const MENSAGEM_REINICIOU = "A configuração foi interrompida porque o TCF Raio reiniciou. Clique em Iniciar novamente.";

export function quemFicaNaFrente(final) {
  return final?.estado === ESTADOS.ENTRAR ? "navegador" : "janela";
}

export function vigiarConfiguradorChatGPT({
  statePath,
  bridge,
  permissions = async () => FULL,
  mcpUrl = MCP_URL,
  entrarPeloComputador,
  origemTcf,
  nome,
  icone = iconePadrao(),
  // A tela de quem trabalha fica na frente: o navegador enquanto o robô configura, a janela do
  // TCF Raio quando ele termina (ou precisa da pessoa).
  antes = () => {},
  frente = () => {},
  depois = () => {},
  abrir = ({ publicKey, abertura } = {}) => camada.abrirNavegadorTcf?.({ extensao: extensaoPadrao(), pagina: PAGINA_INICIAL, publicKey, abertura }) ?? false,
  aoAbrir = () => {},
  esperaMs,
  // O automático consulta Parar entre lotes; o guiado também espera Avançar.
  esperaAvancoMs = 600_000,
  avancoPollMs = 500,
  intervalMs = 1000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  sistema: camada = sistema,
}) {
  const pedidoFile = join(statePath, PEDIDO_CONFIGURAR_CHATGPT);
  const resultadoFile = join(statePath, RESULTADO_CONFIGURAR_CHATGPT);
  const avancoFile = join(statePath, AVANCO_CONFIGURAR_CHATGPT);
  let taking = false;
  let running = false;
  let closed = false;
  let encerrarAtiva = async () => {};
  const pending = new Set();
  // Esperas do modo guiado em curso: o close() acorda todas (nenhuma promessa fica pendurada).
  const despertadores = new Set();
  const dormir = (ms) =>
    new Promise((pronto) => {
      const acordar = () => {
        clearTimeout(timer);
        despertadores.delete(acordar);
        pronto();
      };
      const timer = setTimeout(acordar, ms);
      despertadores.add(acordar);
    });

  // Lê (e consome) o arquivo de avanço. Devolve "avancar", "parar" ou null (nada que valha).
  async function lerAvanco(id, etapa) {
    let raw;
    try {
      raw = await readFile(avancoFile, "utf8");
    } catch {
      return null;
    }
    await unlink(avancoFile).catch(() => {});
    let dado;
    try {
      dado = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!dado || typeof dado !== "object" || dado.id !== id) return null;
    if (dado.parar === true) return "parar";
    return dado.etapa === etapa ? "avancar" : null;
  }
  async function esperarAvanco(id, etapa) {
    const limite = Date.now() + esperaAvancoMs;
    while (!closed && Date.now() < limite) {
      const resposta = await lerAvanco(id, etapa);
      if (resposta) return resposta;
      await dormir(Math.max(1, Math.min(avancoPollMs, limite - Date.now())));
    }
    return "parar";
  }

  const track = (promise) => {
    pending.add(promise);
    promise.finally(() => pending.delete(promise));
    return promise;
  };

  async function checkBrowserPermission() {
    const latest = await permissions();
    if (latest.ilegivel) throw new ToolError(nothingReleased(latest), { blocked: true });
    if (!latest.navegador) throw new ToolError(refusal.browser, { blocked: true });
  }

  async function check() {
    if (closed || taking) return null;
    taking = true;
    let id = null;
    let modo = "automatico";
    let inicio = Date.now();
    try {
      let raw;
      try {
        raw = await readFile(pedidoFile, "utf8");
      } catch (error) {
        if (error?.code !== "ENOENT") await unlink(pedidoFile).catch(() => {});
        return null;
      }
      await unlink(pedidoFile).catch(() => {});
      id = extrairIdPedido(raw);
      if (!id) return null;
      modo = modoDoPedido(raw);
      try { const dado = JSON.parse(raw); if (Number.isFinite(dado.inicio) && dado.inicio > 0 && dado.inicio <= inicio) inicio = dado.inicio; } catch {}
      if (running) {
        const ocupado = {
          id,
          estado: ESTADOS.FALHOU,
          mensagem: "Configuração já em andamento. Aguarde terminar.",
          data: new Date().toISOString(),
        };
        await track(gravarJsonAtomico(resultadoFile, ocupado, camada));
        return ocupado;
      }
      running = true;
    } finally {
      taking = false;
    }

    const work = (async () => {
      let vigiaParada;
      let vigiaAtiva = Promise.resolve();
      try {
        // Recibo antes de qualquer espera (permissões, daemon, abertura ou ícone).
        await gravarJsonAtomico(resultadoFile, { id, inicio, estado: "em_andamento", mensagem: "Preparando o robô…", data: new Date().toISOString() }, camada);
        const rules = await permissions();
        if (rules.ilegivel || !rules.navegador) {
          const recusado = {
            id,
            estado: ESTADOS.FALHOU,
            mensagem: "Ligue o Navegador nas permissões e tente de novo.",
            data: new Date().toISOString(),
          };
          await gravarJsonAtomico(resultadoFile, recusado, camada);
          return recusado;
        }
        try {
          await antes();
        } catch {}
        // Os dois modos publicam a etapa atual e as concluídas; só o guiado espera Avançar.
        const guiado = modo === "guiado";
        const feitas = [];
        let atual = null;
        const contexto = () => (atual ? { etapa: atual.etapa, total: atual.total, titulo: atual.titulo, feitas: [...feitas] } : { feitas: [...feitas] });
        const gravarAviso = (dados) => gravarJsonAtomico(resultadoFile, { id, inicio, ...dados, data: new Date().toISOString() }, camada).catch(() => {});
        const guia = async ({ etapa, total, titulo, mensagem }) => {
          // A etapa anterior terminou (a receita só pergunta de novo depois dela).
          if (atual) feitas.push({ titulo: atual.titulo, mensagem: atual.mensagem });
          atual = null;
          if (closed || parou) return "parar";
          if (guiado) {
            await gravarAviso({ estado: "aguardando_avanco", etapa, total, titulo, mensagem, feitas: [...feitas] });
            if ((await esperarAvanco(id, etapa)) !== "avancar" || closed) return "parar";
          }
          atual = { etapa, total, titulo, mensagem };
          await gravarAviso({ estado: "em_andamento_etapa", etapa, total, titulo, mensagem, feitas: [...feitas] });
          return "avancar";
        };
        // Um Avançar/Parar que sobrou de outra vez não vale para este pedido.
        // Um Parar deste pedido que chegou antes do primeiro lote continua valendo.
        let parou = (await lerAvanco(id, null)) === "parar";
        // Uma concessão por tentativa de começo: se o daemon pedir uma prova de abertura nova, a
        // receita renova a conexão e começa outra (a anterior já foi encerrada).
        const novaConcessao = () => criarConcessaoConfiguracao({ bridge, origemTcf,
          gravar: tarefa => camada.gravarConfiguracaoNavegador({ extensao: extensaoPadrao(), tarefa }),
        });
        let concessao = novaConcessao();
        encerrarAtiva = async (cancelar = false) => {
          await concessao.encerrar();
          // O daemon cancela a sessão do motor se havia lote em execução; a próxima
          // tentativa precisa de um novo cliente thin, não dessa sessão encerrada.
          if (cancelar) await bridge.close?.();
        };
        // Parar precisa revogar mesmo enquanto um lote espera a página; ler sem consumir
        // Avançar evita disputar o arquivo com o modo guiado.
        let conferindoParada = false;
        vigiaParada = setInterval(() => {
          if (conferindoParada) return;
          conferindoParada = true;
          // Guardada para o fim do pedido esperar a leitura em andamento: um tick atrasado
          // nunca encerra a ponte do pedido seguinte.
          vigiaAtiva = (async () => {
            try {
              const dado = JSON.parse(await readFile(avancoFile, "utf8").catch(() => "null"));
              if (closed || (dado?.id === id && dado.parar === true)) {
                parou = true;
                clearInterval(vigiaParada);
                await encerrarAtiva(true);
              }
            } catch {} finally { conferindoParada = false; }
          })();
        }, 100);
        vigiaParada.unref?.();
        const seguir = async () => {
          parou ||= closed || (await lerAvanco(id, null)) === "parar";
          if (parou) await encerrarAtiva(true);
          return !parou;
        };
        // O endereço vem do programa (o relay do vínculo), nunca da página.
        const diario = [], marcosNavegador = [];
        const marcar = etapa => marcosNavegador.push({ etapa, em: new Date().toISOString() });
        const copia = await copiarIcone(icone);
        let conexaoAnterior;
        try { conexaoAnterior = JSON.parse(await readFile(join(statePath, RESULTADO_CONECTAR_NAVEGADOR), "utf8")); } catch {}
        const resultado = await configurarChatGPT({
          conexaoAnterior,
          iniciarConfiguracao: async sessao => {
            if (concessao.iniciada) concessao = novaConcessao();
            concessao.iniciada = true;
            marcar("inicio_configuracao");
            try {
              const encerrar = await concessao.iniciar(sessao);
              marcar(encerrar ? "concessao_ativa" : "configuracao_manual");
              return encerrar;
            } catch (erro) {
              marcar(faltaProvaDeAbertura(erro) ? "faltou_prova" : "inicio_recusado");
              throw erro;
            }
          },
          garantirNavegador: (opcoes) => conectarNavegador({
            marcar, exigirProva: opcoes?.exigirProva,
            abrir: async (opcoes) => {
              await checkBrowserPermission();
              if (!(await seguir())) return false;
              const aberto = await abrir(opcoes);
              try { if (aberto) await aoAbrir(aberto); } catch {}
              return aberto;
            },
            consultarPrograma: async (opcoes) => {
              await checkBrowserPermission();
              if (!(await seguir())) return null;
              return bridge.programa ? bridge.programa(opcoes) : null;
            },
            executar: async (comandos, opcoes) => {
              if (!(await seguir())) throw new ToolError(MENSAGEM_PARADO);
              const r = await bridge.call(comandos, { ...opcoes, before: checkBrowserPermission });
              return { ...r, saida: r?.saida ?? r?.texto ?? "" };
            },
            aviso: gravarAviso,
            seguir, pausa: dormir,
            frente: pid => camada.trazerProcessoParaFrente?.(pid),
            faseNavegador: () => camada.lerFaseNavegador?.() ?? null,
            ...(esperaMs !== undefined ? { esperaMs } : {}),
          }),
          consultarPrograma: async () => bridge.programa ? bridge.programa() : null,
          diario,
          mcpUrl: typeof mcpUrl === "function" ? await mcpUrl() : mcpUrl,
          icone: copia.arquivo,
          entrarPeloComputador,
          origemTcf,
          aviso: (parcial) => gravarAviso({ ...parcial, ...contexto() }),
          guia, seguir, frente, pausa: dormir,
          ...(nome !== undefined ? { nome } : {}),
          executar: async (comandos) => {
            const r = await bridge.call(comandos, { before: checkBrowserPermission, ...(concessao.taskId ? { configuracao: concessao.taskId } : {}) });
            return { ...r, saida: r?.saida ?? r?.texto ?? "" };
          },
        }).finally(() => (copia.pasta ? rm(copia.pasta, { recursive: true, force: true }).catch(() => {}) : undefined));
        // A última etapa só conta como feita quando a receita terminou bem.
        if (atual && (resultado.estado === ESTADOS.CONECTADO || resultado.estado === ESTADOS.JA_EXISTE)) feitas.push({ titulo: atual.titulo, mensagem: atual.mensagem });
        const final = {
          id,
          inicio,
          estado: resultado.estado,
          mensagem: resultado.mensagem,
          passos: resultado.passos,
          marcosNavegador,
          ...(resultado.abrirNavegador === true ? { abrirNavegador: true } : {}),
          feitas: [...feitas],
          data: new Date().toISOString(),
        };
        await gravarJsonAtomico(resultadoFile, final, camada);
        // Texto de página é dado: o diário nunca vai para a tela, só para o arquivo local.
        await gravarJsonAtomico(join(statePath, DIARIO_CONFIGURAR_CHATGPT), { id, estado: final.estado, data: final.data, passos: diario }, camada).catch(() => {});
        try {
          await depois(final);
        } catch {}
        return final;
      } finally {
        clearInterval(vigiaParada);
        await vigiaAtiva.catch(() => {});
        try { await encerrarAtiva(); }
        finally { encerrarAtiva = async () => {}; running = false; }
      }
    })();
    return track(work);
  }

  // Um resultado «em andamento» deixado por um processo que morreu (atualização do programa,
  // reinício do computador) prendia a janela: o Parar ficava cinza e nada recomeçava (VM,
  // 05/12/2026). Este vigia acabou de nascer, então nada está rodando: o resultado vira «parado».
  track((async () => {
    let atual;
    try { atual = JSON.parse(await readFile(resultadoFile, "utf8")); } catch { return; }
    if (running || !atual || !EM_CURSO_CONFIGURAR.has(atual.estado)) return;
    await gravarJsonAtomico(resultadoFile, {
      ...(typeof atual.id === "string" ? { id: atual.id } : {}),
      estado: ESTADOS.PARADO,
      mensagem: MENSAGEM_REINICIOU,
      data: new Date().toISOString(),
    }, camada).catch(() => {});
  })());

  const timer =
    intervalMs > 0
      ? setIntervalImpl(() => {
          check().catch(() => {});
        }, intervalMs)
      : null;
  timer?.unref?.();

  async function close() {
    closed = true;
    await encerrarAtiva(true);
    if (timer !== null) clearIntervalImpl(timer);
    for (const acordar of [...despertadores]) acordar();
    await Promise.allSettled([...pending]);
  }

  return { check, close };
}

// ---------------------------------------------------------------------------------------------
// «Primeiros passos»: conectar o navegador. A janela do TCF Raio pede (arquivo-pedido), o agente
// abre o navegador do TCF Raio na página do Permitir da extensão e confere, pela ponte, até a
// extensão responder. Só então a janela libera «Continuar para o ChatGPT».
export const PEDIDO_CONECTAR_NAVEGADOR = "conectar-navegador";
export const RESULTADO_CONECTAR_NAVEGADOR = "conectar-navegador.resultado.json";
// O ID vem da chave pública gravada no manifest da extensão (o componente só aceita este).
export const EXTENSAO_ID = "nicccmpangfcagmlkehhekcbiekppejg";
// O navegador do TCF Raio abre no ChatGPT (é lá que a pessoa entra na conta dela). A aba do
// Permitir quem abre é a própria extensão: aberta por fora, o Chromium bloqueia a página dela.
export const PAGINA_INICIAL = "https://chatgpt.com/";
export const SEM_NAVEGADOR = "sem_navegador";
// Pedido da janela («Vincular computador»): o agente abre o navegador na confirmação do vínculo.
export const PEDIDO_VINCULAR = "vincular-pela-janela";
export const PEDIDO_LIGAR_COMPUTADOR = "ligar-computador-pela-janela";
// Marca de que o dono já passou pelos «Primeiros passos» (a janela volta a abrir em Geral).
export const PRIMEIROS_PASSOS_FEITOS = "primeiros-passos-feitos";

export function extensaoPadrao() {
  const self = fileURLToPath(import.meta.url);
  return basename(self) === "desktop.mjs" ? join(dirname(self), "navegador-extensao") : join(dirname(self), "../../dist/navegador/extensao");
}

/**
 * Confere se a extensão responde; se não, abre o navegador do TCF Raio e espera o Permitir.
 * `executar(comandos)` → { ok, saida }; `abrir()` → true se o navegador foi aberto.
 */
export async function conectarNavegador({
  executar,
  consultarPrograma,
  // 60 s: na VM (2 núcleos) o navegador reabrindo as abas do ChatGPT levou 48 s até a extensão se
  // ligar ao programa; com 30 s o robô desistia da ligação automática (05/12/2026).
  automaticoMs = 60_000,
  exigirProva = false,
  marcar,
  abrir,
  aviso,
  seguir = async () => true,
  // null: não há arquivo de estado (Linux, ou o Windows antes desta instalação) — segue como hoje.
  faseNavegador = () => null,
  // Traz o navegador para a frente de novo quando o código do Permitir aparece (a janela do
  // Permitir nasce depois do navegador e, sem isso, fica atrás das outras: visto em Windows real).
  frente,
  esperaMs = 180_000,
  pausaMs = 2000,
  // Cada consulta à ponte tem o seu teto: uma ponte lenta não estica o prazo total.
  consultaMs = 20_000,
  // Tempo para o navegador abrir e a extensão conectar antes da primeira consulta: uma consulta
  // feita com o navegador ainda abrindo fica presa até o teto (visto em Windows real).
  primeiraPausaMs = 6000,
  pausa = (ms) => new Promise((done) => setTimeout(done, ms)),
  agora = Date.now,
}) {
  const limite = agora() + esperaMs;
  const parado = { estado: ESTADOS.PARADO, mensagem: MENSAGEM_PARADO };
  if (!(await seguir())) return parado;
  const olhar = async () => {
    try {
      const r = await executar("tab list", { timeoutMs: Math.max(1000, Math.min(consultaMs, limite - agora())) });
      // Só o sinal da ponte e a marca ✗ do motor contam: o texto da página é dado.
      const saida = String(r?.saida ?? "");
      return { ok: !r?.falhou && !/^\s*✗/m.test(saida), saida };
    } catch (error) {
      return { ok: false, saida: String(error?.message ?? error) };
    }
  };
  const pronto = { estado: ESTADOS.CONECTADO, mensagem: "Navegador conectado ao TCF Raio" };
  await aviso?.({ estado: "em_andamento", mensagem: "Abrindo o navegador do TCF Raio…" });
  let inicial;
  const consultar = async (opcoes = {}) => {
    if (!consultarPrograma || agora() >= limite) return null;
    const timeoutMs = Math.max(1, Math.min(consultaMs, limite - agora()));
    let timer;
    try {
      return await Promise.race([
        consultarPrograma({ ...opcoes, timeoutMs }),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
      ]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  };
  const varios = { estado: ESTADOS.PENDENTE, mensagem: MENSAGEM_VARIOS_NAVEGADORES };
  inicial = await consultar();
  if (inicial?.conexoes > 1) return varios;
  const publicKey = typeof inicial?.publicKey === "string" ? inicial.publicKey : undefined;
  if (exigirProva && !publicKey) return { estado: ESTADOS.PENDENTE, mensagem: "O navegador não confirmou a conexão. " + REABRIR_NAVEGADOR };
  const anteriores = new Set(Array.isArray(inicial?.sessoes) ? inicial.sessoes.map(s => s.id) : []);
  const provaAbertura = publicKey ? randomBytes(32).toString("base64url") : undefined;
  if (provaAbertura) {
    marcar?.("registro_solicitado");
    await consultar({ abertura: provaAbertura });
  }
  if (!(await seguir())) return parado;
  const abertura = agora();
  let abriu = false;
  let aberto;
  try {
    aberto = await abrir({ publicKey, abertura: provaAbertura });
    abriu = Boolean(aberto);
    marcar?.("abertura_retornou");
  } catch {
    return { estado: ESTADOS.FALHOU, mensagem: "Não deu para preparar o navegador do TCF Raio. Feche o navegador e tente de novo." };
  }
  if (!(await seguir())) return parado;
  let codigoNaFrente;
  if (!abriu) {
    let fase = null;
    try {
      fase = faseNavegador?.() ?? null;
    } catch {
      fase = null;
    }
    if (fase && fase !== "pronto") {
      return {
        estado: SEM_NAVEGADOR,
        mensagem: fase === "falhou" ? "O navegador do TCF Raio não abriu: o download falhou. Tente baixar de novo pela janela do programa." : "O navegador do TCF Raio não abriu: ainda está baixando. Aguarde o download e tente de novo.",
      };
    }
    return {
      estado: SEM_NAVEGADOR,
      mensagem: "O navegador do TCF Raio não abriu: faltam arquivos do navegador ou da extensão. Instale novamente o TCF Raio e tente de novo.",
    };
  }
  if ((await consultar())?.conexoes > 1) return varios;
  if (publicKey) {
    marcar?.("renovacao_solicitada");
    await consultar({ renovarAntesDe: abertura });
  }
  await pausa(Math.max(0, Math.min(primeiraPausaMs, limite - agora())));
  const limiteAutomatico = exigirProva ? limite : Math.min(limite, abertura + automaticoMs);
  while (publicKey && consultarPrograma && agora() < limiteAutomatico) {
    if (!(await seguir())) return parado;
    const prova = await consultar();
    if (!(await seguir())) return parado;
    if (prova?.conexoes > 1) return varios;
    // A lista de abas pode vir de outro Chrome. Só esta sessão nova, aprovada pelo
    // arquivo e ainda viva no daemon da mesma chave, confirma a abertura automática.
    if (agora() < limiteAutomatico && prova?.conexoes === 1 && prova.publicKey === publicKey && !prova.aguardandoPermitir && Array.isArray(prova.sessoes)) {
      const sessao = prova.sessoes.find(s =>
        s?.viaArquivo === true && typeof s.browserId === "string" && typeof s.id === "string" && !anteriores.has(s.id) &&
        Number.isFinite(s.inicio) && s.inicio > abertura && s.inicio <= agora());
      if (sessao) {
        marcar?.("prova_observada");
        return { ...pronto, sessao, publicKey, aberturaEm: abertura };
      }
    }
    await pausa(Math.max(0, Math.min(pausaMs, limiteAutomatico - agora())));
  }
  if (exigirProva) return { estado: ESTADOS.PENDENTE, mensagem: "O navegador não confirmou a nova conexão. " + REABRIR_NAVEGADOR };
  await aviso?.({ estado: ESTADOS.PERMITIR, mensagem: "Confira o código no navegador do TCF Raio e clique em Permitir." });
  while (agora() < limite) {
    if (!(await seguir())) return parado;
    const antes = await consultar();
    if (!(await seguir())) return parado;
    if (antes?.conexoes > 1) return varios;
    // A ligação automática pode chegar depois do prazo dela (navegador lento para abrir): a mesma
    // prova da abertura continua valendo aqui, com as mesmas condições do laço automático.
    const atrasada = publicKey && antes?.conexoes === 1 && antes.publicKey === publicKey && !antes.aguardandoPermitir && Array.isArray(antes.sessoes)
      ? antes.sessoes.find(s => s?.viaArquivo === true && typeof s.browserId === "string" && typeof s.id === "string" && !anteriores.has(s.id) &&
          Number.isFinite(s.inicio) && s.inicio > abertura && s.inicio <= agora())
      : undefined;
    if (atrasada) {
      marcar?.("prova_observada");
      return { ...pronto, sessao: atrasada, publicKey, aberturaEm: abertura };
    }
    const r = antes?.conexoes === 1 ? await olhar() : { ok: false, saida: "" };
    // No caminho manual, a resposta confirma a conexão, sem afirmar prova da abertura.
    // Um Chrome pessoal pode responder enquanto o próprio ainda pede Permitir.
    // A pendência vem do daemon; nomes de abas nunca decidem essa autorização.
    const atual = await consultar();
    if (atual?.conexoes > 1) return varios;
    const unica = atual?.conexoesAtuais?.length === 1 ? atual.conexoesAtuais[0] : null;
    const semPendencia = atual?.conexoes === 1 && atual.publicKey === publicKey && atual.aguardandoPermitir === false &&
      unica && unica.id === antes?.conexoesAtuais?.[0]?.id && typeof unica.browserId === "string" &&
      Number.isFinite(unica.inicio) && unica.inicio > abertura && unica.inicio <= agora();
    if (r.ok && semPendencia && codigoNaFrente) return { ...pronto, sessao: unica, publicKey, aberturaEm: abertura };
    // No caminho manual, uma extensão já pareada responde sem mostrar novo código.
    if (r.ok && semPendencia) return { ...pronto, sessao: unica, publicKey, aberturaEm: abertura, mensagem: "Navegador conectado ao TCF Raio (pareamento anterior)." };
    const codigo = !r.ok && /Click Allow|Permitir|Allow\b/i.test(r.saida) ? r.saida.match(/\b(\d{3} \d{3})\b/)?.[1] : undefined;
    if (codigo && codigo !== codigoNaFrente) {
      codigoNaFrente = codigo;
      try {
        if (Number.isSafeInteger(aberto?.pid)) frente?.(aberto.pid);
      } catch {}
    }
    await aviso?.({
      estado: ESTADOS.PERMITIR,
      mensagem: codigo
        ? "Código " + codigo + ": confira se é o mesmo na janela do navegador do TCF Raio e clique em Permitir."
        : "O navegador do TCF Raio está abrindo. Quando aparecer o código, clique em Permitir.",
      ...(codigo ? { codigo } : {}),
    });
    await pausa(Math.max(0, Math.min(pausaMs, limite - agora())));
  }
  return { estado: ESTADOS.FALHOU, mensagem: "O navegador não confirmou a conexão a tempo. Clique em Permitir na janela do navegador e tente de novo." };
}

/** Vigia `<statePath>/conectar-navegador` (um pedido por vez), como o vigia do configurador. */
export function vigiarConectarNavegador({
  statePath,
  bridge,
  permissions = async () => FULL,
  abrir = ({ publicKey, abertura } = {}) => camada.abrirNavegadorTcf?.({ extensao: extensaoPadrao(), pagina: PAGINA_INICIAL, publicKey, abertura }) ?? false,
  aoAbrir = () => {},
  depois = () => {},
  esperaMs,
  pausaMs,
  intervalMs = 1000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  sistema: camada = sistema,
}) {
  const pedidoFile = join(statePath, PEDIDO_CONECTAR_NAVEGADOR);
  const resultadoFile = join(statePath, RESULTADO_CONECTAR_NAVEGADOR);
  let taking = false,
    running = false,
    closed = false;
  const pending = new Set();
  const gravar = (dados) => gravarJsonAtomico(resultadoFile, { ...dados, data: new Date().toISOString() }, camada);

  async function check() {
    if (closed || taking) return null;
    taking = true;
    let id = null;
    try {
      let raw;
      try {
        raw = await readFile(pedidoFile, "utf8");
      } catch (error) {
        if (error?.code !== "ENOENT") await unlink(pedidoFile).catch(() => {});
        return null;
      }
      await unlink(pedidoFile).catch(() => {});
      // Encerrado enquanto lia o pedido: nada começa depois do close().
      if (closed) return null;
      id = extrairIdPedido(raw);
      if (!id) return null;
      if (running) {
        // Outro pedido no meio da espera (outra janela): responde a ele, sem deixá-lo no vazio.
        const ocupado = { id, estado: ESTADOS.FALHOU, mensagem: "O TCF Raio já está conectando o navegador. Aguarde terminar e tente de novo." };
        await gravar(ocupado);
        return ocupado;
      }
      running = true;
    } finally {
      taking = false;
    }
    const work = (async () => {
      try {
        const rules = await permissions();
        let final;
        if (rules.ilegivel || !rules.navegador) final = { estado: ESTADOS.FALHOU, mensagem: "Ligue o Navegador nas permissões e tente de novo." };
        else
          final = await conectarNavegador({
            executar: async (comandos, { timeoutMs } = {}) => {
              if (closed) throw new ToolError("O TCF Raio está encerrando.");
              const r = await bridge.call(comandos, {
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                before: async () => {
                  const latest = await permissions();
                  if (latest.ilegivel) throw new ToolError(nothingReleased(latest), { blocked: true });
                  if (!latest.navegador) throw new ToolError(refusal.browser, { blocked: true });
                },
              });
              return { ...r, saida: r?.saida ?? r?.texto ?? "" };
            },
            consultarPrograma: bridge.programa ? async (opcoes) => {
              if (closed) throw new ToolError("O TCF Raio está encerrando.");
              const latest = await permissions();
              if (latest.ilegivel || !latest.navegador) throw new ToolError(refusal.browser, { blocked: true });
              return bridge.programa(opcoes);
            } : undefined,
            abrir: async (opcoes) => {
              if (closed) return false;
              const aberto = await abrir(opcoes);
              try {
                if (aberto) await aoAbrir(aberto);
              } catch {}
              return aberto;
            },
            frente: (pid) => camada.trazerProcessoParaFrente?.(pid),
            faseNavegador: () => {
              try {
                return camada.lerFaseNavegador?.() ?? null;
              } catch {
                return null;
              }
            },
            aviso: (parcial) => gravar({ id, ...parcial }).catch(() => {}),
            agora: () => (closed ? Infinity : Date.now()),
            ...(esperaMs !== undefined ? { esperaMs } : {}),
            ...(pausaMs !== undefined ? { pausaMs } : {}),
          });
        const resultado = { id, ...final };
        await gravar(resultado);
        try {
          await depois(resultado);
        } catch {}
        return resultado;
      } finally {
        running = false;
      }
    })();
    pending.add(work);
    work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  }

  const timer = intervalMs > 0 ? setIntervalImpl(() => check().catch(() => {}), intervalMs) : null;
  timer?.unref?.();
  async function close() {
    closed = true;
    if (timer !== null) clearIntervalImpl(timer);
    await Promise.allSettled([...pending]);
  }
  return { check, close };
}
