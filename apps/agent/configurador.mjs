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
import { readFileSync } from "node:fs";
import { constants as FS, copyFile, mkdtemp, open, readFile, rename, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_URL, extensionUrl } from "../../packages/protocol/conexao.mjs";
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
const ROTULOS_ACAO = "(Connect|Conectar|Install plugin|Instalar plugin)";
const ROTULO_ACEITE = "/^(I understand and want to continue|Entendo e quero continuar)$/";
// No nosso site: marca quando a PESSOA envia um formulário (qualquer página, p.ex. /entrar) ou clica num botão da página de
// autorização, para o robô ceder a vez. Só eventos confiáveis (isTrusted) contam. A marca fica também no sessionStorage da aba,
// presa a esta execução: sobrevive à troca de documento (/entrar → /oauth/authorize) e não vale para outra rodada (revisão Sol).
// As respostas são montadas em pedaços para o eco do comando nunca conter o texto procurado.
export const vigiarAutorizar = (origem, corrida = "") => "() => { if (location.origin !== " + JSON.stringify(origem) + ") return 'tcf-' + 'fora'; const K = '__tcfVigia', R = " + JSON.stringify(corrida) + "; window.__tcfCorrida = R; let h = false; try { const v = JSON.parse(sessionStorage.getItem(K) || 'null'); if (v && v.r === R) h = v.h === true; else sessionStorage.setItem(K, JSON.stringify({ r: R, h: false })); } catch (e) {} if (!window.__tcfVigia) { window.__tcfVigia = 1; const m = e => { if (!e.isTrusted) return; const r = window.__tcfCorrida; window.__tcfHumano = r; try { sessionStorage.setItem(K, JSON.stringify({ r: r, h: true })); } catch (x) {} }; document.addEventListener('submit', m, true); document.addEventListener('click', e => { if (location.pathname === '/oauth/authorize' && e.target && e.target.closest && e.target.closest('button,[role=button],input[type=submit],a')) m(e); }, true); } return 'tcf-' + (h || window.__tcfHumano === R ? 'cedeu' : 'vigiando'); }";
// Marca o aceite pela página quando o «check» do motor falha: só clica se há UMA caixa com o rótulo exato e ela está desmarcada.
// No ChatGPT real (VM, 13/12) a caixa é <button role=checkbox aria-labelledby=…> dentro de um <label> que junta título e
// descrição, com um <input type=checkbox aria-hidden=true> ao lado: o nome vem de aria-labelledby antes do <label>.
export const MARCAR_ACEITE = "() => { const re = " + ROTULO_ACEITE + "; const txt = n => ((n && n.textContent) || '').trim(); const nome = el => (el.getAttribute('aria-label') || '').trim() || (el.getAttribute('aria-labelledby') || '').split(' ').map(i => txt(document.getElementById(i))).join(' ').trim() || txt(el.labels && el.labels[0]) || txt(el.closest('label')) || txt(el); const c = [...document.querySelectorAll('[role=checkbox],input[type=checkbox]')].filter(el => el.getAttribute('aria-hidden') !== 'true' && re.test(nome(el))); if (c.length !== 1) return 'candidatos:' + c.length; const el = c[0]; if (el.checked === true || el.getAttribute('aria-checked') === 'true') return 'marcada'; el.click(); return 'clicou'; }";
const ROTULOS_CONTA = "(Primary|Principal|Connect another account|Conectar outra conta|Disconnect|Desconectar)";
const contaVisivel = new RegExp("^" + ROTULOS_CONTA + "$");
export const ALVO = Object.freeze({
  adicionar: "getByRole('button', { name: /^(Add|Adicionar)$/ })",
  itemMcp: "getByRole('menuitem', { name: /^(Add custom MCP server|Adicionar servidor MCP personalizado)$/ })",
  icone: "getByRole('button', { name: /^(Choose icon|Escolher ícone)$/ })",
  iconeCampo: "getByRole('dialog').locator('input[type=file]')",
  campoFormulario: "getByRole('dialog').getByRole('textbox', { name: /^(Name|Nome|Server URL|URL do servidor)$/ }).first()",
  nome: "getByRole('textbox', { name: /^(Name|Nome)$/ })",
  descricao: "getByRole('textbox', { name: /^(Description|Descrição)/ })",
  url: "getByRole('textbox', { name: /^(Server URL|URL do servidor)$/ })",
  aceite: `getByRole('checkbox', { name: ${ROTULO_ACEITE} })`,
  aceiteMarcado: marcado => `getByRole('checkbox', { name: ${ROTULO_ACEITE}, checked: ${marcado} })`,
  aceiteTexto: `getByText(${ROTULO_ACEITE})`,
  criar: "getByRole('button', { name: /^(Create as a plugin|Criar como plugin)$/ })",
  // A confirmação de que o plugin foi criado: «Continue to <nome>» / «Continuar em <nome>».
  continuar: "getByRole('button', { name: /^(Continue to|Continuar em|Continuar para) / })",
  // «Uninstall» aparece também no plugin instalado e NÃO conectado (visto em 01/12/2026): só a seção
  // com uma conta efetiva (ou o botão Desconectar) prova a conexão.
  conectado: `getByText(/^${ROTULOS_CONTA}$/)`,
  contaVisivel: `":is(main,[role=dialog]) :visible:text-matches('^${ROTULOS_CONTA}$')"`,
  // ChatGPT real (01/12/2026): o editor é um DIV ProseMirror com role=textbox, sem id.
  editor: '"#prompt-textarea, div.ProseMirror[contenteditable=true], [role=textbox][contenteditable=true]"',
  // O fill resolve o alvo de novo. Mantém a exigência de vazio também nessa resolução.
  pedido: "locator('body:not(:has([data-message-author-role])) :is(#prompt-textarea[contenteditable=true], div.ProseMirror[contenteditable=true], [role=textbox][contenteditable=true], textarea#prompt-textarea:placeholder-shown):not(:has(img,video,audio,[contenteditable=false]))').filter({ hasText: /^$/ })",
  novaConversa: `":is(a[href='/'],button):not([download]):is(:not([target]),[target=_self]):visible:is([data-testid=create-new-chat-button], [aria-label='New chat' i], [aria-label='Nova conversa' i], :text-matches('^(New chat|Nova conversa|Novo chat)$', 'i'))"`,
  linkDetalhe: pagina => `"main a:is([href='${new URL(pagina).pathname}'], [href='${pagina}']):not([download]):is(:not([target]),[target=_self]):visible"`,
  instalar: "getByRole('button', { name: /^(Install plugin|Instalar plugin)$/ })",
  maisAcoesEditor: "getByRole('button', { name: /^(Mais ações|More actions)$/i })",
  excluirPlugin: "getByRole('menuitem', { name: /^(Excluir plugin|Delete plugin)$/i })",
  // VM, 13/12: confirmar_exclusao registra o clique neste seletor. O diário não mostra o rótulo que casou.
  confirmarExclusao: "getByRole('dialog').getByRole('button', { name: /^(Excluir|Excluir plugin|Delete|Delete plugin|Confirmar|Confirm)$/i })",
  linkInstaladoPorId: id => `"main a[href*='${id}']"`,
  logado: '\"button[data-testid=accounts-profile-button], button[data-testid=profile-button], button[aria-label=\'Open profile menu\'], button[aria-label=\'Abrir menu do perfil\'], button:text-is(\'Add\'), button:text-is(\'Adicionar\')\"',
  // ChatGPT aberto SEM conta (07/12/2026: a página de plugins passou a abrir deslogada, com o
  // diretório público e os botões de entrada, sem redirecionar para o login).
  deslogado: '\"button[data-testid=login-button], a[data-testid=login-button], button[data-testid=signup-button], button:text-is(\'Log in\'), a:text-is(\'Log in\'), button:text-is(\'Entrar\'), a:text-is(\'Entrar\'), button:text-is(\'Sign up for free\'), a:text-is(\'Sign up for free\'), input[autocomplete=one-time-code], iframe[src*=\'challenges.cloudflare.com/\'], iframe[src*=\'/recaptcha/\'], iframe[src*=\'hcaptcha.com/\']\"',
  // Só cartões das seções próprias: terceiros e cabeçalhos não encerram a espera.
  pessoaisProntos: '\"main #plugins-created-by-you a[href*=\'/plugins/plugin\'], main #plugins-personal a[href*=\'/plugins/plugin\']\"',
  instaladosProntos: '\"main a[href*=\'/settings/plugins-settings/plugin\'], main a[href*=\'/plugins/plugin\'], main :text-matches(\'^(No plugins installed|No plugins installed yet|No apps installed|You haven.t installed any plugins yet|Nenhum plugin instalado|Nenhum app instalado|Você ainda não instalou nenhum plugin)[.!]?$\', \'i\')\"',
  pessoais: "getByRole('heading', { name: /^(Created by you|Criados por você|Criado por você|Personal|Pessoal|Pessoais)$/ })",
  // Lê só a linha URL, nunca uma URL solta na descrição do plugin.
  urlConfigurada: '\"main :is(div,li,tr,section):has(> :text-is(\'URL\'))\"',
  conectar: "getByRole('button', { name: /^(Connect|Conectar)$/ })",
  estadoConexao: `":is(main,[role=dialog]) :is(button,[role=button]):visible:is(:text-matches('^${ROTULOS_ACAO}$'), :has(:text-matches('^${ROTULOS_ACAO}$'))), :is(main,[role=dialog]) :visible:text-matches('^${ROTULOS_CONTA}$') >> nth=0"`,
  // ChatGPT real (prova em VM, 11/12/2026): não há botão «Desconectar» solto. Em «Contas conectadas» cada conta tem
  // o botão «…» («Ações para <conta> Primary») que abre o menu Renomear conta / Reconectar / Desconectar, sem
  // diálogo de confirmação depois. Com mais de uma conta o seletor casa com vários e o robô cai no caminho manual.
  acoesConta: "getByRole('button', { name: /^(Ações para|Actions for) / })",
  desconectar: "getByRole('menuitem', { name: /^(Disconnect|Desconectar)$/ })",
  confirmarDesconexao: "getByRole('dialog').getByRole('button', { name: /^(Disconnect|Desconectar)$/ })",
  // Depois de «Criar»: o botão de sucesso OU o aviso de nome repetido, o que vier primeiro (CSS do
  // Playwright: «,» é «ou»). Visto em 01/12/2026: «An app with this name already exists. Choose
  // another name» (o dono já tinha um app «TCF Raio» que não aparece entre os instalados).
  criadoOuRepetido: "\"button:has-text('Continue to'), button:has-text('Continuar em'), button:has-text('Continuar para'), :text-matches('already exists|já existe', 'i')\"",
  nomeRepetido: "getByText(/(already exists|já existe)/i)",
  autorizar: "getByRole('button', { name: 'Autorizar', exact: true })",
  trocarConta: "getByRole('button', { name: 'Trocar de conta', exact: true })",
});

// Instalar o plugin pessoal sozinho (antes de conferir o endereço): só com as duas listas lidas por inteiro, nada de TCF Raio
// instalado e um único candidato pessoal — senão um homônimo seria instalado antes de se saber o endereço (revisão Astra/Grok).
// A conferência da linha URL espera SEMPRE os 45 s da 0.4.19; só depois disso, sem a linha, o robô olha a página pública do
// plugin, e é o botão «Instalar plugin» nela que prova que ele não está instalado (troca de desenho depois de 4 rodadas de
// revisão sobre ler IDs da lista de instalados — Astra E5c/E5d).
// `idNosInstalados`: o ID do candidato aparece EM QUALQUER LUGAR do texto da lista de instalados (busca simples, vale com
// «TCF Raio 2» ou com ?tab=…): então está instalado e o robô nem visita a página pública — sem gastar o tempo da busca
// (revisão Astra E5e).
export function podeInstalarSozinho({ leuInstalados, completa, instalado, candidatos, idNosInstalados = false }) {
  return leuInstalados === true && completa === true && !instalado && candidatos === 1 && idNosInstalados !== true;
}

export const ESTADOS = Object.freeze({
  ENTRAR: "entrar_no_chatgpt",
  PENDENTE: "pendente",
  JA_EXISTE: "ja_configurado",
  ESCOLHER_CONEXAO: "escolher_conexao",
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
  abrir: Object.freeze({ titulo: "Abrir o ChatGPT", mensagem: "Abrindo uma aba do ChatGPT para configurar o TCF Raio. Aguarde." }),
  criar: Object.freeze({ titulo: "Criar o plugin TCF Raio", mensagem: "Abrindo o formulário do ChatGPT." }),
  conectar: Object.freeze({ titulo: "Conectar o plugin", mensagem: "Conferindo a instalação e a conexão do plugin." }),
  autorizar: Object.freeze({ titulo: "Autorizar este computador", mensagem: "Entrando no TCF Raio por este computador para autorizar a conexão." }),
});
const REABRIR_NAVEGADOR = "Feche as janelas do navegador do TCF Raio e clique em Tentar de novo para reabri-lo.";
export const MENSAGEM_VARIOS_NAVEGADORES = "Deixe aberto só o navegador escolhido para o TCF Raio e tente de novo.";

export const MENSAGEM_PARADO = "Você parou o robô. Clique em Continuar para retomar.";

const avisoCodigo = codigo => codigo
  ? "Compare " + codigo + " com o código da extensão. Se forem iguais, clique em Permitir. Se forem diferentes, cancele."
  : "Aguarde o código aparecer no navegador e nesta janela.";

// Lista fechada: nenhum argumento nem texto recebido da ponte entra no diário.
const tipoDeComando = linha => linha.match(/^(?:tab (?:new|list|show|select|close)|get (?:url|value|text|count)|goto|wait|fill|click|check|upload|scroll|eval|find)\b/)?.[0] ?? "outro";
const aspas = (texto) => '"' + String(texto).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
const PASSO_A_PASSO = "Abra Fazer manualmente para continuar.";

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
// Só a leitura: a navegação até INSTALADOS vem de `lerNavegando`.
const leituraInstalados = (nome) =>
  `get url\nwait ${ALVO.instaladosProntos} --timeout 45000\nfind ${aspas(nome)}`;


const PESSOAIS = "https://chatgpt.com/plugins?directoryTab=personal";
export const PEDIDO_TESTE = "Use o TCF Raio para listar a minha pasta pessoal";

export function mensagemTesteReuso(pedido = PEDIDO_TESTE, instrucao = "no ChatGPT, envie") {
  return "O plugin TCF Raio já estava conectado no seu ChatGPT. Se, ao usar, o ChatGPT mostrar «Reconectar» (ou «Reconnect»), clique nele e depois em «Continuar»/«Continue to TCF Raio». Para testar: " + instrucao + " «" + pedido + "».";
}
// Scripts fixos: nenhum texto da página vira código ou comando.
// Executada no editor pelo motor imediatamente antes do fill, inclusive no caminho com goto.
function conferirEditorVazio(editor) {
  if (location.href !== "https://chatgpt.com/" || (editor.value ?? editor.textContent) !== "" ||
      editor.querySelector("img,video,audio,[contenteditable=false]") ||
      document.querySelector("[data-message-author-role]")) throw new Error("editor ocupado");
}

function botaoOcupado(el) {
  return el.matches(':disabled,[aria-disabled=true],[aria-busy=true]') ||
    !!el.querySelector('[role=progressbar],[aria-busy=true]') ||
    el.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity);
}
async function revelarPessoais() {
  /* Personal fica no fim do diretório novo e pode surgir sob demanda. Rola até a última
     seção já montada e aguarda a própria seção por, no máximo, 4 s. Não lê cartões. */
  const limite = Date.now() + 4000;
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
    if (secoes.length) return JSON.stringify({ plugins: null });
    const busca = document.querySelector('#plugins-store-page-search');
    if (busca) {
      const rotulo = e => (e.getAttribute('aria-label') || e.textContent).trim();
      const visivel = e => e.checkVisibility ? e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : Boolean(e.offsetWidth || e.offsetHeight);
      const botoes = [...document.querySelectorAll('button, [role="button"]')];
      const adicionar = botoes.some(e => /^(Add|Adicionar)$/.test(rotulo(e)) && visivel(e));
      const abas = [...document.querySelectorAll('[role="tab"], [role="tablist"] button, [role="tablist"] a, nav button, nav a, main a, main button, main [role="button"]')];
      if (document.readyState !== 'loading' && adicionar &&
          !abas.some(e => novo.test(rotulo(e)) || novo.test(e.textContent.trim())))
        return JSON.stringify({ plugins: [], semSecao: true, diretorioVazio: true });
      return JSON.stringify({ plugins: null, semSecao: true });
    }
    const abas = [...document.querySelectorAll('main [role="tab"][aria-selected="true"]')];
    const aba = abas.length === 1 && novo.test(abas[0].textContent.trim()) && (abas[0].offsetWidth || abas[0].offsetHeight);
    return JSON.stringify({ plugins: aba ? [] : null, semSecao: true });
  }
  const cabecalho = cabecalhos[0];
  let secao = cabecalho.parentElement;
  while (secao && !['SECTION', 'MAIN', 'BODY', 'HTML'].includes(secao.tagName) && secao.getAttribute('role') !== 'region') secao = secao.parentElement;
  if (!secao || secao.tagName !== 'SECTION' || secoes.length !== 1 || secoes[0] !== secao) return JSON.stringify({ plugins: null });
  const titulo = secao.getAttribute('id') === 'plugins-personal' ? novo : antigo;
  if (!titulo.test(cabecalho.textContent.trim())) return JSON.stringify({ plugins: null });
  /* A rolagem revela cartões montados sob demanda, inclusive quando o primeiro já chegou. */
  secao.scrollIntoView?.({ block: 'end' });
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
function dadosPessoais(saida, nome, redirecionada = false) {
  // eval imprime JSON.stringify do resultado: um retorno string vem escapado mais uma vez.
  for (const linha of String(saida).split("\n")) {
    try {
      let dado = JSON.parse(linha);
      if (typeof dado === "string") dado = JSON.parse(dado);
      if (!Array.isArray(dado?.plugins)) continue;
      if (dado.plugins.length === 0 && redirecionada !== (dado.diretorioVazio === true)) continue;
      const candidatos = [], ids = new Set(), exatos = new Set(), nomes = new Map();
      const rotulosPorId = new Map();
      let completa = true;
      // O mesmo cartão pode trazer dois links para o mesmo ID (o do ícone vem sem texto): só é
      // ilegível o ID que não teve o nome lido em NENHUM dos links (conta do dono, 07/12/2026).
      const semNome = new Set(), comNome = new Set();
      for (const p of dado.plugins) {
        let url;
        try { url = typeof p?.href === "string" ? new URL(p.href, PAGINA) : null; } catch {}
        if (!url || url.origin !== "https://chatgpt.com" || url.username || url.password || !/^\/plugins\/plugins?_[A-Za-z0-9_-]+$/.test(url.pathname)) {
          completa = false;
          continue;
        }
        const endereco = url.origin + url.pathname;
        ids.add(endereco); // Autoria é do ID, mesmo se o nome desse cartão estiver ilegível.
        if (typeof p.nome !== "string" || !p.nome.trim()) { semNome.add(endereco); continue; }
        comNome.add(endereco);
        const rotulo = p.nome.trim().toLowerCase();
        const base = nome.replace(/ \d+$/, "").toLowerCase(), descricao = " " + PLUGIN_DESCRICAO.toLowerCase();
        const semDescricao = rotulo.endsWith(descricao) ? rotulo.slice(0, -descricao.length) : rotulo;
        const real = p.nome.trim();
        rotulosPorId.set(endereco, rotulosPorId.has(endereco) && rotulosPorId.get(endereco) !== real ? null : real);
        // Família («TCF Raio», «TCF Raio 2»…): qualquer um com a URL MCP exata é reaproveitado.
        // Só o nome EXATO procurado, com outra URL, conta como homônimo (senão o sufixo nunca para).
        if (semDescricao === base || (semDescricao.startsWith(base + " ") && /^\d+$/.test(semDescricao.slice(base.length + 1)))) candidatos.push(endereco);
        if (semDescricao === nome.toLowerCase()) exatos.add(endereco);
        if (candidatos.includes(endereco)) nomes.set(endereco, p.nome.trim().slice(0, semDescricao.length));
      }
      if ([...semNome].some(endereco => !comNome.has(endereco))) completa = false;
      return { candidatos, ids, exatos, nomes, rotulosPorId, legivel: completa, semSecao: dado.semSecao === true };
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

// O `goto` de `url` (e só ele) falhou porque o «commit» não chegou no prazo do motor, porque um
// «commit» atrasado de outra navigação chegou antes, ou porque o passo foi abandonado no tempo-limite.
// Nada disso cancela a navegação no navegador. Qualquer outro erro (pedido de site, aba solta, página
// de erro, ERR_ABORTED…) segue o caminho antigo.
function navegacaoAtrasada(saida, url) {
  const u = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*✗ step \\d+: goto ${u} [—-] (?:(?:page\\.goto: )?Timeout \\d+ms exceeded|Navigation to "${u}" is interrupted by another navigation to "[^"\\n]*"|Timed out after [\\d.]+ s; the step was abandoned)`, "m").test(String(saida ?? ""));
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
// A aba aberta pelo robô («tab new») que ainda não navegou: «* 77 "about:blank" — about:blank (yours)».
// O título é o que o Chrome reporta (a extensão manda `tab.title ?? ""`): logo depois de criada a aba pode vir sem ele.
// Valem o ID (da confirmação do «tab new»), o endereço exato about:blank e a marca «yours».
function abaPropriaEmBranco(saida, id) {
  if (!/^\d+$/.test(String(id))) return false;
  return new RegExp("^\\s*\\*?\\s*" + id + '(?: \\[[^\\]\\n]+\\])? "(?:[^"\\\\\\n]|\\\\.)*" [—-] about:blank \\((?:yours|yours, active)\\)\\s*$', "m").test(String(saida));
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
 *      Se a autorização abrir fora da aba do robô (o normal desde 12/12/2026: aba nova, que a extensão 2.2.9 nem lista),
 *      a pessoa autoriza lá e a receita vigia o site (`conexaoDoComputador`) por até `esperaAutorizarMs`; quando a
 *      conexão liga, confere na página do plugin e segue para o teste no chat.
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
export async function configurarChatGPT(opcoes, tentativa) {
  const resultado = await executarConfiguracao(opcoes, tentativa);
  return { motivo: resultado.estado, acao: acaoDoResultado(resultado.estado), ...resultado };
}

async function executarConfiguracao({ abrirNosPessoais = false, conexaoAnterior, garantirNavegador, consultarPrograma, iniciarConfiguracao, executar, executarComConferencia, paradaNoDespacho, mcpUrl, nome = PLUGIN_NOME, icone, entrarPeloComputador, conexaoDoComputador, substituirConexao = false, manterConexao = false, origemTcf, aviso, registrar, diario, guia, seguir: podeSeguir = async () => true, frente, aoMostrarAba, esperaLoginMs = 600_000, esperaPermitirMs = 120_000, esperaSiteMs = 180_000, sondaSiteMs = 15_000, esperaAberturaMs = 150_000, esperaPaginaMs = 60_000, pausaAberturaMs = 5000, esperaNavegacaoMs = 30_000, esperaAutorizarMs = 300_000, pausaMs = 2000, pausa = ms => new Promise(ok => setTimeout(ok, ms)) }, { alvoDoPedido = {}, primeiraTentativa } = {}) {
  const repetindo = Boolean(primeiraTentativa);
  if (typeof mcpUrl !== "string" || !/^https:\/\/[^\s"']+\/mcp$/.test(mcpUrl))
    return { estado: ESTADOS.FALHOU, mensagem: "O endereço do TCF Raio no programa é inválido.", passos: [] };
  if (typeof nome !== "string" || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(nome))
    return { estado: ESTADOS.FALHOU, mensagem: "O nome do plugin no programa é inválido.", passos: [] };
  const andamento = mensagem => aviso?.({ estado: "em_andamento_etapa", mensagem });
  const passos = [];
  const sessaoPendente = Symbol("sessão pendente");
  const controleRecusado = Symbol("controle da aba recusado");
  const sitePendente = Symbol("permissão de site pendente");
  const permissaoPendente = "A permissão ainda está pendente. Confira a aba do TCF Raio e clique em Tentar de novo.";
  const permissaoRecusada = origem => `O acesso a «${origem ? new URL(origem).host : "site solicitado"}» foi recusado. Se quiser mudar, abra a extensão e depois clique em Tentar de novo.`;
  let motivoSite, mensagemSite, encerrarConfiguracao;
  let variosNavegadores, mensagemSessao, sessaoInicial, renovouConexao = false, renovouPorProva = false;
  const conferirSessao = async () => {
    if (!consultarPrograma) return; // Receita isolada; o programa sempre fornece a consulta.
    let status;
    try { status = await consultarPrograma(); } catch { status = null; }
    const pelaLoja = conexaoAnterior?.estado === ESTADOS.CONECTADO && conexaoAnterior.modo === MODO_LOJA;
    variosNavegadores = status?.conexoes > 1;
    mensagemSessao = variosNavegadores ? (pelaLoja ? MENSAGEM_VARIOS_LOJA : MENSAGEM_VARIOS_NAVEGADORES)
      : pelaLoja ? "Deixe aberto o Chrome com a extensão e clique em Continuar."
      : "Clique em Continuar para reabrir o navegador do TCF Raio.";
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
    // No Chrome da pessoa (modo loja) não existe prova por arquivo: renovar só derrubaria a
    // conexão boa e esperaria à toa. Lá vale a permissão por site, dada pela pessoa.
    if (viaManual && !pelaLoja && !sessaoInicial && !renovouConexao && garantirNavegador &&
        status?.configurationSiteGrantV1 === true) throw sessaoPendente;
    if (status?.conexoes !== 1 || !sessao || !sessao.browserId || status.aguardandoPermitir === true ||
        (sessaoInicial && (sessao.id !== sessaoInicial.id || sessao.browserId !== sessaoInicial.browserId || status.publicKey !== sessaoInicial.publicKey))) throw sessaoPendente;
    sessaoInicial ??= { ...sessao, publicKey: status.publicKey };
  };
  const interrompido = Symbol("parado");
  const leituraTransitoria = Symbol("leitura transitória");
  const leituraPendente = Symbol("conferência ilegível");
  let mensagemLeitura, abaFluxo, abaAutorizacao, limiteProcura, abaMostrada = false, avisouAba = false;
  // Depois de um despacho de conexão ou de ceder à pessoa, só uma prova atual permite outro pedido.
  let exigeProvaParaRepetir = false, conferirProva;
  const aoPedirPermissao = () => { exigeProvaParaRepetir = true; };
  const retornoRecusado = Symbol("retorno OAuth recusado após falha em Autorizar");
  let esperaRetornoAposFalha = false;
  const noTcf = a => origemTcf && (a.url === origemTcf || a.url.startsWith(origemTcf + "/"));
  let abasTcfAnteriores = new Set();
  // Usa a mesma sessão e o ID confirmado pelo tab new, inclusive se o fluxo precisou de reabrir_aba.
  const temOutraAutorizacao = saida => abasDoFluxo(saida, origemTcf)
    .some(a => a.id !== abaFluxo && noTcf(a) && !abasTcfAnteriores.has(a.id));
  // Inclui as consultas diretas de permissão/repetição. A prova final de uma nova
  // tentativa tem seus próprios lotes e termina antes de iniciar o relógio da abertura.
  const despacharLote = async (passo, comandos, { revalidar = false, motivoRepeticao } = {}) => {
    let em = Date.now(), inicioMs = revalidar ? undefined : Math.round(performance.now());
    let resposta, fim, ok = false;
    try {
      resposta = revalidar ? await executarAbertura(comandos, async () => {
        await validarRepeticao();
        em = Date.now();
        inicioMs = Math.round(performance.now());
      }) : await executar(comandos);
      // Só o sinal da ponte e a marca ✗ do motor contam.
      ok = Boolean(resposta) && !resposta.falhou && !/^\s*✗/m.test(String(resposta.saida ?? ""));
    } finally {
      fim = Date.now();
      // Uma validação recusada antes do despacho não é um lote executado.
      if (inicioMs !== undefined && diario) {
        const fimMs = Math.round(performance.now());
        const tipos = comandos.split("\n").map(tipoDeComando);
        const indice = !ok && Number(/^✗ step (\d+): /m.exec(resposta?.saida ?? "")?.[1]);
        diario.push({ passo, ok, em: new Date(em).toISOString(), inicioMs, fimMs, ms: fimMs - inicioMs,
          comandos: tipos, ...(indice > 0 && indice <= tipos.length && { falhaNoComando: indice }),
          ...(motivoRepeticao && { motivoRepeticao }) });
      }
    }
    return { ...resposta, fimLote: fim, ok };
  };
  const conferirAba = async () => {
    if (!abaFluxo) return false;
    try {
      await conferirSessao();
      const lista = await despacharLote("conferir_aba_repeticao", "tab list");
      if (lista?.falhou || /^\s*✗/m.test(lista?.saida ?? "")) return false;
      const endereco = enderecoDaAba(lista?.saida, abaFluxo);
      if (temOutraAutorizacao(lista.saida)) return false;
      if (conferirProva) return await conferirProva(endereco);
      return !exigeProvaParaRepetir && (abaPropriaEmBranco(lista?.saida, abaFluxo) || Boolean(endereco && !paginaDeLogin(endereco)));
    } catch { return false; }
  };
  const avaliarRepeticao = async (resultado, prova) => {
    if (!repetindo) {
      alvoDoPedido.conferirAba = conferirAba;
      alvoDoPedido.motivoRepeticao = resultado.motivo ?? (resultado.estado === ESTADOS.AUTORIZAR
        ? "prazo_autorizacao" : "leitura_inconclusiva_" + (passos.at(-1)?.nome ?? "inicial"));
    }
    conferirProva = prova; // A mesma leitura será refeita depois da pausa, antes da segunda execução.
    const repetivel = prova ? await conferirAba() : !exigeProvaParaRepetir;
    if (prova && !await podeSeguir()) return parado();
    return { ...resultado, repetivel };
  };
  const pendenciaTransitoria = (mensagem, prova) => avaliarRepeticao({ estado: ESTADOS.PENDENTE, mensagem, passos }, prova);
  const abasAbertas = new Set();
  const registrarAbasProprias = (saida) => {
    for (const m of String(saida ?? "").matchAll(/^✓ tab new — tab (\d+)(?!\d)/gm)) abasAbertas.add(m[1]);
    // Só o que o robô criou com «tab new». A marca «(yours)» também cobre aba que a PESSOA abriu a partir da aba
    // do robô (o componente a atribui à sessão): essa nunca é fechada por nós (revisão do Astra, 10/12/2026).
  };
  const fecharAbasExtras = async (manterId, listaSaida) => {
    registrarAbasProprias(listaSaida);
    const paraFechar = [...abasAbertas].filter((id) => id && id !== manterId);
    if (!paraFechar.length) return;
    try { await despacharLote("fechar_abas", paraFechar.map((id) => `tab close ${id}`).join("\n")); } catch {}
  };
  // A procura inicial e os sufixos compartilham o mesmo saldo.
  // 240 s (era 150 s): na VM (08–09/12/2026) cada navegação do ChatGPT levou ~20 s, às vezes 50 s,
  // e a procura faz três (pessoais, instalados, URL do plugin); sobre elas, `lerNavegando` pode
  // esperar a navegação atrasada. Continua um teto só, que as procuras gastam e nunca renovam.
  let saldoProcura = 240_000;
  // A conferência DEPOIS de criar tem saldo próprio (VM, 13/12/2026, 0420l: a procura inicial numa conta sem plugin gastou
  // quase os 240 s, e a conferência parou em «criado, mas não consegui conferir» com o plugin pronto e a URL já lida).
  // Também é um teto só, gasto e nunca renovado; a criação acontece no máximo uma vez por rodada.
  let saldoConferir = 240_000, conferindoAposCriar = false;
  const abaPerdida = Symbol("aba do fluxo perdida");
  const prazoProcura = Symbol("prazo da procura esgotado");
  // Endereços dos `goto` do robô cujo «commit» o motor ainda não confirmou (o `goto` falhou). O motor
  // recebe os «commits» na ordem: quando o de um `goto` chega, os das navegações anteriores já
  // chegaram (ou elas foram canceladas por ele), e a lista esvazia. Usada por `lerNavegando`.
  const navegacoesEmAberto = new Set();
  const conferirParada = async () => { if (!(await podeSeguir())) throw interrompido; };
  let paginaRestaurada, refezConexao = false;
  let pedidosPermissaoTcf = 0;
  const esperarPermissao = async (aba, origem, { tcf = false, viuOrigem = false } = {}) => {
    if (tcf) pedidosPermissaoTcf++;
    aoPedirPermissao();
    try { await frente?.(); } catch {}
    await aviso?.({ estado: ESTADOS.PERMITIR, motivo: "permissao_site", mensagem: `No navegador, confira o site «${new URL(origem).host}». Escolha se quer permitir o acesso. Depois o robô continua.` });
    const limite = Date.now() + esperaSiteMs;
    const naLista = new RegExp("^\\s*\\*?\\s*" + aba + "(?: \\[[^\\]\\n]+\\])? \"", "m");
    let sondou = Date.now();
    let lerAgora = tcf && !viuOrigem; // O próprio clique informou PENDING antes da primeira listagem.
    while (Date.now() < limite) {
      await conferirParada();
      if (!lerAgora) await pausa(Math.max(1, Math.min(pausaMs, limite - Date.now())));
      lerAgora = false;
      await conferirParada();
      let lista;
      try { lista = await despacharLote("esperar_permissao", "tab list"); } catch { break; }
      const texto = String(lista?.saida ?? "");
      // A aba sumiu (a pessoa fechou): não há o que esperar.
      if (!lista?.falhou && !naLista.test(texto)) break;
      const endereco = enderecoDaAba(texto, aba);
      if (tcf && !lista?.falhou && endereco === origem) viuOrigem = true;
      let liberado = false;
      let pagina = endereco;
      // Com o pedido pendente, e enquanto a extensão restaura a página depois do «Sempre
      // permitir», a aba aparece SÓ pela origem («https://chatgpt.com», sem caminho nem título).
      // Endereço de página de verdade sempre tem caminho: só ele mostra a página liberada e
      // restaurada (VM, 08/12/2026: a origem sozinha fazia o robô repetir a abertura a cada ~4 s
      // e anexar no meio da decisão da pessoa).
      try { liberado = Boolean(endereco) && endereco !== origem && new URL(endereco).origin === origem; } catch {}
      // Extensão 2.2.5 (loja), ou 2.2.7 sem a baixa tardia: se a restauração passou de 10 s, o
      // pedido fica gravado e a aba segue só pela origem até um comando tocá-la. A cada
      // `sondaSiteMs`, uma leitura sem navegar deixa a extensão conferir a aba e dar baixa no
      // pedido já atendido; com o pedido ainda pendente, a leitura só é recusada.
      if (!liberado && endereco === origem && Date.now() - sondou >= sondaSiteMs) {
        sondou = Date.now();
        let leitura;
        await conferirSessao();
        await conferirParada();
        try { leitura = await despacharLote("sondar_permissao", `tab select ${aba}\nget url`); } catch {}
        if (/^\s*✗[^\n]*SITE_PERMISSION_DENIED:/m.test(String(leitura?.saida ?? ""))) {
          motivoSite = "site_recusado";
          mensagemSite = permissaoRecusada(origem);
          throw sitePendente;
        }
        if (tcf && refezConexao && pedidosPermissaoTcf > 1 && /^\s*✗[^\n]*SITE_PERMISSION_PENDING:/m.test(String(leitura?.saida ?? ""))) throw sitePendente;
        const lida = !leitura?.falhou && urlLida(String(leitura?.saida ?? ""));
        try { liberado = !leitura?.falhou && Boolean(lida) && (!tcf || lida !== origem) && new URL(lida).origin === origem; } catch {}
        pagina = lida;
      }
      // A extensão da loja pode restaurar a página anterior do ChatGPT e perder o pedido OAuth.
      if (liberado || (tcf && viuOrigem && !lista?.falhou && noChatGPT(pagina) && new URL(pagina).pathname !== "/")) return pagina;
    }
    return null;
  };
  const executarAbertura = executarComConferencia ?? (async (comandos, conferir) => {
    await conferir();
    return executar(comandos);
  });
  const repeticaoRecusada = Symbol("prova da nova tentativa perdida");
  let registrouRepeticao = false;
  const validarRepeticao = async () => {
    await conferirParada();
    const presente = await alvoDoPedido.conferirAba();
    if (paradaNoDespacho?.()) throw interrompido;
    if (!presente) throw repeticaoRecusada;
    if (!registrouRepeticao) {
      diario?.push({ passo: "nova_tentativa_automatica", em: new Date().toISOString(),
        estado: primeiraTentativa.estado, motivoRepeticao: alvoDoPedido.motivoRepeticao });
      registrouRepeticao = true;
    }
  };
  const rodarUmaVez = async (passo, comandos, { conferirParadaNoFim = true, motivoRepeticao } = {}) => {
    await conferirParada();
    // Revalida imediatamente antes de cada lote, inclusive após esperas e retomadas de login.
    await conferirSessao();
    await conferirParada();
    // O ID vem da confirmação do tab new, nunca da aba atual/ativa.
    // A seleção e a ação viajam no MESMO lote, inclusive depois de um novo processo thin.
    // «wait <ms>» é só uma pausa do motor (não toca na página): a sondagem «wait 2500\ntab list» dispensa a retomada da aba
    // (um lote a menos por volta; quem sonda confere a própria aba na lista que recebe).
    const somenteAbas = comandos === "tab list" || /^tab show \d+$/.test(comandos) || /^wait \d+\ntab list$/.test(comandos);
    const leituraLogin = passo === "ler_login" || passo === "conferir_login";
    // «criar_aba» (rodada 0420f): o «tab new» sozinho, para mostrar a aba antes da carga do ChatGPT. Sem ele (falhou),
    // a primeira abertura cria a aba no mesmo lote do goto, como antes.
    const primeiraAbertura = (passo === "abrir" || passo === "criar_aba") && !abaFluxo;
    if (primeiraAbertura && passo === "abrir") comandos = `tab new\n${comandos}`;
    if (!somenteAbas && !primeiraAbertura && !leituraLogin) {
      const id = ['esperar_autorizar', 'autorizar'].includes(passo) ? abaAutorizacao : abaFluxo;
      const lista = await rodarUmaVez("retomar_aba", "tab list");
      // A aba do robô pode continuar em about:blank quando a 1ª navegação nem chegou a acontecer
      // («Tab attachment was replaced», «attach in time»…; VM, 08/12/2026, extensão 2.2.5 da loja:
      // a repetição parava aqui com «Não consegui localizar a aba»). Ela continua sendo a NOSSA
      // aba (a do «tab new» desta rodada), e só a abertura pode usá-la: navega para os Plugins e lê.
      const vazia = passo === "abrir" && id === abaFluxo && abaPropriaEmBranco(lista.saida, id);
      if (!id || !lista.ok || !(vazia || abasDoFluxo(lista.saida, origemTcf).some(a => a.id === id))) throw abaPerdida;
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
    try {
      r = await despacharLote(passo, comandos, { revalidar: repetindo && primeiraAbertura, motivoRepeticao });
    } catch (erro) {
      if (erro === repeticaoRecusada || erro === interrompido) throw erro;
      r = { saida: String(erro?.message ?? erro), falhou: true, ok: false, fimLote: Date.now() };
    }
    const { ok, fimLote } = r;
    const destino = comandos.match(/^goto (\S+)$/m)?.[1];
    if (destino) {
      if (/^\s*✓ goto /m.test(String(r?.saida ?? ""))) navegacoesEmAberto.clear();
      else navegacoesEmAberto.add(destino);
    }
    // Só uma falha do motor aciona a orientação. Nunca reenvia um lote que pode ter criado
    // o plugin ou clicado em Autorizar antes do redirect bloqueado.
    const site = !ok && String(r?.saida ?? "").match(/(?:^|\n)\s*(?:✗[^\n]*?)?SITE_PERMISSION_(PENDING|DENIED):[^\n]*?(https?:\/\/[^\s<>"']+)/);
    if (site) {
      let origem;
      try { origem = new URL(site[2].replace(/[.,;]+$/, "")).origin; } catch {}
      motivoSite = site[1] === "DENIED" ? "site_recusado" : "site_pendente";
      mensagemSite = site[1] === "DENIED" ? permissaoRecusada(origem) : permissaoPendente;
      // Permissão da extensão pertence à pessoa. Uma permissão concedida permite
      // observar a página restaurada, sem reenviar uma ação anterior.
      const marcado = /(?:^|\n)\s*✗[^\n]*SITE_PERMISSION_PENDING:/.test(String(r?.saida ?? ""));
      const aba = abaFluxo ?? String(r?.saida ?? "").match(/^✓ tab new — tab (\d+)(?!\d)/m)?.[1];
      if (site[1] === "PENDING" && passo === "abrir" && marcado && origem === "https://chatgpt.com" && aba) {
        if (primeiraAbertura) abaFluxo = aba;
        const pagina = await esperarPermissao(aba, origem);
        if (pagina) return { ok: false, saida: String(r?.saida ?? ""), sitePermitido: true, pagina };
      }
      if (site[1] === "PENDING" && marcado && origem === origemTcf && abaFluxo &&
          ["conectar", "instalar", "continuar_conexao", "ler_login", "conferir_login", "esperar_autorizar", "autorizar"].includes(passo)) {
        const iniciando = ["conectar", "instalar", "continuar_conexao"].includes(passo);
        if (iniciando && refezConexao && pedidosPermissaoTcf > 0) throw sitePendente;
        const pagina = await esperarPermissao(abaFluxo, origem, { tcf: true });
        if (pagina) {
          if (iniciando && noChatGPT(pagina)) paginaRestaurada = pagina;
          if (["ler_login", "conferir_login"].includes(passo)) {
            // tab list abrevia URLs. Somente get url entrega o pedido OAuth completo.
            await conferirSessao();
            await conferirParada();
            const lida = await despacharLote("ler_apos_permissao", comandos.startsWith(`tab select ${abaFluxo}\nget url`) ? comandos : `tab select ${abaFluxo}\nget url`);
            return { ok: !lida?.falhou && !/^\s*✗/m.test(lida?.saida ?? ""), saida: String(lida?.saida ?? "") };
          }
          if (passo === "esperar_autorizar") {
            // Se o link assinado já foi aberto, retoma apenas a espera pelo botão.
            if (/^✓ eval /m.test(String(r?.saida ?? "")))
              return rodarUmaVez("esperar_botao_autorizar", `wait ${ALVO.autorizar} --timeout 25000`);
            return { ok: false, saida: String(r?.saida ?? "") };
          }
          // Prossegue para a observação do efeito. Nunca repete o clique.
          return { ok: true, saida: String(r?.saida ?? ""), sitePermitido: true };
        }
      }
      throw sitePendente;
    }
    if (primeiraAbertura) abaFluxo = String(r?.saida ?? "").match(/^✓ tab new — tab (\d+)(?!\d)/m)?.[1];
    if (ok && abaFluxo && new RegExp("^tab show " + abaFluxo + "$", "m").test(comandos)) {
      abaMostrada = true;
      // Uma vez por rodada, após mostrar a aba do robô, arruma somente o painel do TCF.
      if (!avisouAba) {
        avisouAba = true;
        try { await aoMostrarAba?.(); } catch {}
      }
    }
    registrarAbasProprias(r?.saida);
    passos.push({ nome: passo, ok });
    if (conferirParadaNoFim) await conferirParada();
    const saida = String(r?.saida ?? "");
    const origemRecusada = !ok && /^(?:✗[^\n]*? [—-] )?TCF Raio: origem n[ãa]o autoriz[áa]vel\.?\s*$/im.test(saida);
    if (origemRecusada || (!ok && /^(?:✗[^\n]*? [—-] )?(?:no internal CDP session\.?|The tab detached from the debugger before it was ready[^\n]*)\s*$/im.test(saida))) {
      // Um redirecionamento para login pode ter ocorrido entre a listagem e o comando.
      // Só consulta metadados e só na fase de abertura/espera. Nunca repete um lote de escrita.
      if (abaFluxo && comandos !== "tab list" && ["abrir", "mostrar_login", "esperar_login"].includes(passo)) {
        const lista = await rodarUmaVez("conferir_aba", "tab list");
        const endereco = lista.ok && enderecoDaAba(lista.saida, abaFluxo);
        if (paginaDeLogin(endereco)) return { ok, saida, login: endereco };
      }
      if (esperaRetornoAposFalha && passo === "retorno_chatgpt" && origemRecusada)
        throw retornoRecusado;
      throw controleRecusado;
    }
    return { ok, saida, fimLote, aberto: r.aberto === true };
  };
  const loginPendente = Symbol("login pendente");
  // O prazo pertence à tentativa inteira: voltar ao login/MFA não concede mais tempo.
  let limiteLogin;
  const esperarEntrada = async (enderecoLido) => {
    limiteLogin ??= Date.now() + esperaLoginMs;
    const abas = await rodarUmaVez("mostrar_login", "tab list");
    const inicio = abas.ok && abaFluxo ? enderecoDaAba(abas.saida, abaFluxo) : null;
    if (!inicio) throw abaPerdida;
    // Nas páginas de login (chatgpt.com/auth, OpenAI, Google, Microsoft, Apple) o motor não toca na
    // aba: «tab show» e «wait» ali davam «origem não autorizável» em sequência e, no login com
    // Google, viravam um pedido para a pessoa permitir google.com (teste real na VM, 05/12/2026).
    let viuLogin = false;
    const avisarLogin = async () => {
      if (viuLogin) return;
      viuLogin = true;
      exigeProvaParaRepetir = true;
      await aviso?.({ estado: ESTADOS.ENTRAR, mensagem: "Entre na sua conta do ChatGPT na aba aberta. Se pedir um código, conclua a entrada lá. O robô continua sozinho." });
      // Traz o Chrome com a aba do ChatGPT para a frente depois do aviso (sem cobrir com a janela).
      try { await frente?.(); } catch {}
    };
    if (paginaDeLogin(enderecoLido) || paginaDeLogin(inicio)) await avisarLogin();
    if (!viuLogin && noChatGPT(inicio)) {
      const mostrar = await rodarUmaVez("mostrar_login", `tab show ${abaFluxo}`);
      if (mostrar.login) await avisarLogin();
    }
    if (!viuLogin)
      await aviso?.({ estado: "em_andamento_etapa", mensagem: "Aguardando a página de plugins abrir." });
    // Uma página lenta pode redirecionar depois. Só a entrada identificada usa o prazo de login.
    const limitePagina = Math.min(limiteLogin, Date.now() + 20_000);
    const prazoAtual = () => viuLogin ? limiteLogin : limitePagina;
    for (let primeira = true; Date.now() < prazoAtual(); primeira = false) {
      if (!primeira) {
        await conferirParada();
        await pausa(Math.max(1, Math.min(pausaMs, prazoAtual() - Date.now())));
      }
      await conferirParada();
      const restante = prazoAtual() - Date.now();
      if (restante <= 0) break;
      // Só o endereço da aba (lista de abas, sem abrir a página) diz se a pessoa ainda está no login.
      const lista = await rodarUmaVez("esperar_login", "tab list");
      const agora = lista.ok ? enderecoDaAba(lista.saida, abaFluxo) : undefined;
      if (agora === null) throw abaPerdida;
      if (paginaDeLogin(agora)) await avisarLogin();
      if (!noChatGPT(agora)) continue;
      // O botão Entrar pode aparecer no diretório público, sem redirecionar para /auth.
      const sobra = prazoAtual() - Date.now();
      if (!viuLogin && sobra > 0) {
        const fora = await rodarUmaVez("esperar_login", `wait ${ALVO.deslogado} --timeout ${Math.min(1000, sobra)}`);
        if (fora.login || (fora.ok && fora.saida.includes("✓ wait " + ALVO.deslogado))) await avisarLogin();
        if (fora.login) continue;
      }
      const resta = prazoAtual() - Date.now();
      if (resta <= 0) break;
      const pronto = await rodarUmaVez("esperar_login", `wait ${ALVO.logado} --timeout ${Math.min(2000, resta)}`);
      if (pronto.login) await avisarLogin();
      if (Date.now() < prazoAtual() && pronto.ok && pronto.saida.includes("✓ wait " + ALVO.logado)) {
        await aviso?.({ estado: "em_andamento_etapa", mensagem: "Conta aberta. Agora vou conferir seus plugins." });
        return;
      }
    }
    if (viuLogin) throw loginPendente;
    mensagemLeitura = "A página de plugins não terminou de abrir. Clique em Tentar de novo.";
    throw leituraTransitoria;
  };
  const executarLote = async (passo, comandos, exigeCommit) => {
    const r = await rodarUmaVez(passo, comandos);
    const navegacao = /^goto (\S+)\n/m.exec(comandos);
    if (r.ok || !navegacao || exigeCommit || passo === "abrir" || !navegacaoAtrasada(r.saida, navegacao[1])) return r;
    // O motor interrompe o lote no goto. Só o sufixo ainda não executado pode ser retomado.
    const sufixo = comandos.slice(navegacao.index + navegacao[0].length);
    return rodarUmaVez(passo, `wait --url ${navegacao[1]} --timeout ${esperaPaginaMs}\n${sufixo}`, { motivoRepeticao: "goto_sem_commit" });
  };
  const rodar = async (passo, comandos, exigeCommit = false) => {
    let r = await executarLote(passo, comandos, exigeCommit);
    // Uma sessão pode expirar no meio. Só o endereço lido pelo motor aciona a retomada.
    const url = urlLida(r.saida);
    if (!r.ok && passo !== "abrir" && paginaDeLogin(url)) {
      await esperarEntrada(url);
      r = await executarLote(passo, comandos, exigeCommit);
    }
    return r;
  };
  // Leituras que navegam (só as das procuras: navegam para uma página fixa ou para a do plugin achado
  // e depois só leem; nenhum clique, nenhuma escrita). O motor dá 30 s para o «commit» de cada `goto`.
  // Na VM (08–09/12/2026, extensões 2.2.7 e 2.2.8) cada navegação do ChatGPT levou ~20 s (mediana),
  // às vezes 50 s, até o «commit» chegar: o lote falhava com «Timeout 30000ms exceeded», e o `goto`
  // seguinte caía em «interrupted by another navigation» quando o «commit» atrasado chegava, e assim
  // até o saldo da procura acabar. A navegação que estourou o prazo continua no navegador: se o
  // `goto` DESTE lote estourou ou foi interrompido, o robô espera, na mesma aba e sem navegar de novo,
  // o endereço dela chegar e faz a mesma leitura.
  // O padrão do endereço é ancorado (glob com «*» final: sem «/» depois), e cada leitura ainda confere
  // o endereço exato com «get url». A espera e a leitura vão em lotes separados: cada lote tem um
  // tempo-limite só, e o saldo da procura corta cada um pelo que resta (dois no mesmo lote podiam,
  // juntos, passar do saldo).
  // O endereço que chega tem de ser o DESTA navegação, nunca o de uma página velha (auditoria final,
  // Astra: a leitura podia misturar dois documentos): sem espera se outra navegação do robô para o
  // mesmo endereço ainda está sem «commit»; e o endereço é lido antes de esperar — se a aba já estava
  // nele, não serve de prova. Assim o primeiro endereço que casa depois é o «commit» desta navegação,
  // a mais nova do robô; as anteriores já chegaram ou foram canceladas. Senão, o caminho antigo.
  const lerNavegando = async (passo, url, leitura, podeRetomar = true) => {
    const mesmoEnderecoEmAberto = navegacoesEmAberto.has(url);
    const r = await rodar(passo, `goto ${url}\n${leitura}`, true);
    if (r.ok || !navegacaoAtrasada(r.saida, url)) return r;
    // Após Criar, trocar de página enquanto este goto ainda carrega pode interromper o próximo.
    // A espera termina no primeiro commit e só dispõe do saldo atual da conferência.
    const aguardarNoSaldo = conferindoAposCriar && limiteProcura !== undefined;
    if (mesmoEnderecoEmAberto && !aguardarNoSaldo) return r;
    const concorrente = r.saida.match(/^✗ step \d+: goto [^\n]+ is interrupted by another navigation to "([^"\n]+)"/m)?.[1];
    const retomar = aguardarNoSaldo && podeRetomar && concorrente !== url && [PAGINA, PESSOAIS, INSTALADOS].includes(concorrente);
    const saldo = aguardarNoSaldo ? limiteProcura - Date.now() : esperaNavegacaoMs;
    let antes;
    for (let gasto = 0; gasto < saldo && esperaNavegacaoMs > 0; gasto += esperaNavegacaoMs) {
      const espera = Math.min(esperaNavegacaoMs, saldo - gasto);
      const chegou = await rodarUmaVez(passo, `get url\nwait --url ${url}* --timeout ${espera}`, { motivoRepeticao: "goto_sem_commit" });
      if (gasto === 0) antes = urlLida(chegou.saida);
      if (chegou.ok) {
        const jaEstavaNoDestino = antes?.startsWith(url) && !antes.slice(url.length).includes("/");
        if (mesmoEnderecoEmAberto || jaEstavaNoDestino || (aguardarNoSaldo && !antes)) break;
        navegacoesEmAberto.clear();
        return rodar(passo, leitura);
      }
      if (!aguardarNoSaldo || !/^\s*✗[^\n]*wait --url[^\n]*(?:Timed out|Timeout)/im.test(chegou.saida)) break;
      if (retomar) {
        // O outro endereço pode ter vencido e cancelado o solicitado. Só retoma o goto de
        // leitura depois de observar esse destino exato na aba, uma única vez.
        const atual = await rodarUmaVez(passo, "get url");
        if (atual.ok && urlLida(atual.saida) === concorrente) {
          navegacoesEmAberto.clear();
          return lerNavegando(passo, url, leitura, false);
        }
      }
    }
    if (aguardarNoSaldo) {
      mensagemLeitura = "A página do plugin criado não terminou de abrir. Clique em Tentar de novo.";
      throw leituraTransitoria;
    }
    return r;
  };
  const falha = (mensagem, acao = "tentar") => ({ estado: ESTADOS.FALHOU, acao, mensagem, passos });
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
      if (repetindo || erro !== sessaoPendente || !garantirNavegador || variosNavegadores) throw erro;
      // Só na entrada: perder ou trocar a sessão no meio de um lote continua interrompendo.
      await conferirParada();
      renovouConexao = true;
      await andamento("Restabelecendo a ligação com o navegador.");
      const conexao = await garantirNavegador(undefined, aoPedirPermissao);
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
    if (faltaProvaDeAbertura(erroInicio) && !repetindo && garantirNavegador && !renovouPorProva) {
      renovouPorProva = true;
      renovouConexao = true;
      await conferirParada();
      const anterior = sessaoInicial;
      await andamento("Restabelecendo a ligação com o navegador.");
      const conexao = await garantirNavegador({ exigirProva: true }, aoPedirPermissao);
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
    if (erroInicio) return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui iniciar o controle do navegador. Tente de novo.", passos };
    await conferirParada();

    // 1. Abrir e olhar (um lote). Na primeira vez a extensão pede o Permitir da PESSOA: a extensão
    // abre sozinha uma aba com o código; aqui o código vai para a tela de Configurações e a receita
    // ESPERA (sem novo clique em Configurar automaticamente).
    // Se «Adicionar» não aparecer logo, a espera abaixo acompanha tanto o login quanto uma página lenta.
    // 20 s, como na 0.4.14 testada na VM: lá o «Adicionar» levou ~20 s na primeira carga; com 2 s a
    // espera falhava sempre, o robô ia para a espera do login e navegava DE NOVO para os Plugins.
    const destinoInicial = abrirNosPessoais ? PESSOAIS : PAGINA;
    const abrir = async (timeout = 20000) => {
      const r = await rodar("abrir", `goto ${destinoInicial}\ntab list\nget url\nwait ${ALVO.adicionar} --timeout ${timeout}`);
      return !r.ok && navegacaoAtrasada(r.saida, destinoInicial) ? esperarPagina() : r;
    };
    // Depois do «Sempre permitir» a extensão já restaurou a aba nos Plugins. Navegar de novo
    // recomeçaria a carga pesada do ChatGPT justo quando a anexação e a preparação da página pelo
    // motor dependem dela (VM, 08/12/2026): só lê a página que já está lá.
    const abrirAqui = () => rodar("abrir", `tab list\nget url\nwait ${ALVO.adicionar} --timeout 20000`);
    // Só o timeout do goto desta abertura. A navegação continua no Chrome: observar a aba
    // preserva a carga e também permite reconhecer login sem tocar no formulário da pessoa.
    const esperarPagina = async () => {
      const limite = Date.now() + esperaPaginaMs;
      if (!abaFluxo) throw abaPerdida;
      while (Date.now() < limite) {
        const lista = await rodarUmaVez("esperar_abertura", "tab list");
        const endereco = lista.ok && enderecoDaAba(lista.saida, abaFluxo);
        if (lista.ok && endereco === null && !abaPropriaEmBranco(lista.saida, abaFluxo)) throw abaPerdida;
        if (paginaDeLogin(endereco)) return { ok: false, saida: lista.saida, login: endereco };
        if (endereco === destinoInicial || endereco === PAGINA) return abrirAqui();
        await conferirParada();
        await pausa(Math.max(1, Math.min(pausaMs, limite - Date.now())));
        await conferirParada();
      }
      mensagemLeitura = "A página de plugins não terminou de abrir. Clique em Tentar de novo.";
      throw leituraTransitoria;
    };
    await aviso?.({ estado: "em_andamento_etapa", mensagem: "Abrindo uma aba do ChatGPT para configurar o TCF Raio. Aguarde." });
    // Rodada 0420f (img1 da jornada de 12/12): a aba do robô vem para a frente, e o painel do TCF encolhe (`aoMostrarAba`),
    // ANTES da carga do ChatGPT — na VM foram ~25 s com o painel grande por cima e o Chrome mostrando outra aba. O «tab new»
    // da extensão abre a aba em segundo plano; o ID continua vindo da confirmação dele, e a abertura retoma essa aba em
    // branco pelo ID (como já fazia nas repetições). Se este «tab new» falhar, a abertura cria a aba como antes.
    if (!abaFluxo && (await rodarUmaVez("criar_aba", "tab new")).ok && abaFluxo) await rodarUmaVez("mostrar_aba", "tab show " + abaFluxo);
    let ultima = abrir;
    let aberto = await abrir();
    // Na primeira navegação de um navegador recém-aberto a extensão troca a ligação com a aba e o
    // motor devolve «Tab attachment was replaced» sem ter aberto nada (VM, 07/12/2026: a instalação
    // do zero parava aqui com «Não consegui abrir o ChatGPT»). Passageiro: uma repetição, e só uma.
    // O mesmo vale para «The tab closed or was released» logo depois de a pessoa permitir o site no
    // Chrome dela (extensão da loja, tcf-linux, 07/12/2026: a 1ª tentativa parava aqui e a 2ª seguia).
    // Também a primeira anexação logo depois do «Sempre permitir», com a página ainda montando
    // («árvore local», VM 08/12/2026) ou o navegador sem responder a tempo. A abertura só navega e lê.
    // Na VM (08/12/2026, extensão 2.2.7.20391) a página recém-restaurada levou mais que os prazos do
    // motor para anexar (30 s, «attach in time») e para ficar pronta (15 s, «didn't become ready in
    // time») — e as rodadas seguintes passaram de primeira. Por isso até 3 repetições, com pausa,
    // dentro de `esperaAberturaMs`.
    // Um laço só para os dois casos (re-auditoria da 0.4.15, Gemini): uma repetição por erro passageiro
    // pode ser justamente a que encontra o pedido de site e espera o «Permitir»; daí a abertura
    // seguinte é a do site permitido, não uma falha. A pessoa acabou de permitir o chatgpt.com: a
    // abertura se repete na mesma aba (no máximo duas vezes). Passageiros: no máximo 3, com pausa,
    // dentro de `esperaAberturaMs`. Todas só navegam para a página fixa dos Plugins ou leem.
    const passageira = /Tab attachment was replaced|The tab closed or was released|TCF Raio não conseguiu conferir a árvore local da sessão|didn't answer attach in time|didn't become ready in time/i;
    const limiteAbertura = Date.now() + esperaAberturaMs;
    for (let permitidas = 0, passageiras = 0; !aberto.ok && !aberto.login;) {
      if (aberto.sitePermitido && permitidas < 2) {
        permitidas++;
        ultima = [PAGINA, destinoInicial].includes(aberto.pagina) ? abrirAqui : abrir;
        aberto = await ultima();
      } else if (!aberto.sitePermitido && passageira.test(aberto.saida) && passageiras < 3 && Date.now() < limiteAbertura) {
        passageiras++;
        await pausa(pausaAberturaMs);
        aberto = await ultima();
      } else break;
    }
    // Só o pedido de pareamento (código). O pedido de SITE também diz «permitir» e tem a espera própria.
    for (let esperou = 0; !aberto.ok && !aberto.login && /Click Allow|Permitir|Allow\b/i.test(aberto.saida) && !/SITE_PERMISSION_/.test(aberto.saida) && esperou < esperaPermitirMs; esperou += pausaMs) {
      aoPedirPermissao();
      const codigo = aberto.saida.match(/\b(\d{3} \d{3})\b/)?.[1];
      await aviso?.({
        estado: ESTADOS.PERMITIR,
        motivo: "pareamento", mensagem: avisoCodigo(codigo),
      });
      await pausa(pausaMs);
      passos.pop();
      aberto = await abrir();
    }
    // Login/MFA pertence à pessoa. Consulta a mesma aba, sem navegar e apagar o formulário.
    const endereco = aberto.login ?? urlLida(aberto.saida) ?? enderecoDaAba(aberto.saida, abaFluxo);
    if (!aberto.ok && (paginaDeLogin(endereco) || noChatGPT(endereco))) {
      await esperarEntrada(endereco);
      // Com a sessão confirmada, dá tempo para a página de plugins carregar.
      aberto = await abrir(20000);
    }
    if (!aberto.ok) return falha(/(?:no (?:browser )?extension connected|extension (?:is )?not connected|extensão.*(?:não conectada|desconectada))/i.test(aberto.saida)
      ? "Confira se a extensão está instalada e ligada neste perfil."
      : "Não consegui abrir a aba da configuração. Clique em Tentar de novo.");
    if (!abaFluxo) throw abaPerdida;
    if (!abaMostrada) await rodarUmaVez("mostrar_aba", "tab show " + abaFluxo);
    const aba = abaFluxo;
    registrar?.("Página de plugins aberta", "ChatGPT");
    const nomeBase = nome;
    if (repetindo && alvoDoPedido.nome) nome = alvoDoPedido.nome;
    let homonimo = false;
    const removidos = new Set();
    const conhecidosAntesDeCriar = new Set();
    const pendenciaExcluir = () => {
      mensagemLeitura = removidos.size
        ? "O pedido de exclusão foi enviado. Clique em Tentar de novo para conferir a lista."
        : "Abra Plugins e confira qual é «" + nomeBase + "» antes de excluir pelo menu Editar.";
      throw leituraPendente;
    };
    const paginaExata = (r, url) => {
      const leituras = [...r.saida.matchAll(/^✓ get url[^\n]*\n\s*(\S+)/gm)];
      return r.ok && leituras.length === 2 && leituras.every(m => m[1] === url);
    };
    // Uma leitura incompleta ou em outra página é inconclusiva. Zero precisa vir do motor.
    const contarControles = async (passo, pagina, alvos) => {
      const r = await rodarUmaVez(passo, ["get url", ...alvos.map(a => "get count " + a), "get url"].join("\n"));
      if (!paginaExata(r, pagina)) return null;
      const linhas = r.saida.split("\n");
      const contagens = new Map();
      for (const alvo of alvos) {
        const i = linhas.indexOf("✓ get count " + alvo);
        if (i < 0 || !/^\d+$/.test(linhas[i + 1])) return null;
        contagens.set(alvo, Number(linhas[i + 1]));
      }
      return contagens;
    };
    // Sem curinga o motor usa includes(). O glob é ancorado e * não atravessa barras:
    // entre "https:" e "//" de uma URL HTTPS serializada ele só pode casar com o vazio.
    const esperarRota = (url, ms) => `wait --url ${url.replace("://", ":*//")} --timeout ${ms}`;
    // Um seletor já presente na origem não prova a montagem da nova tela.
    // Com um link único, prende o clique à origem e só libera o sufixo após a rota exata.
    const transicaoSpa = async (passo, origem, destino, controle, seletorDestino) => {
      if (navegacoesEmAberto.has(destino)) return null;
      const n = await contarControles(passo, origem, [controle, seletorDestino]);
      if (n?.get(controle) !== 1 || n.get(seletorDestino) !== 0) return null;
      return `${esperarRota(origem, 100)}\nclick ${controle}\n${esperarRota(destino, esperaPaginaMs)}\n`;
    };
    const conferirMenu = async (passo, pagina, alvo, proximo) => {
      const n = await contarControles(passo, pagina, [alvo, proximo]);
      if (!n || n.get(alvo) > 1) return null;
      if (n.get(proximo) === 1) return true;
      if (n.get(proximo) === 0 && n.get(alvo) === 1) return { repetirEm: pagina };
      return null;
    };
    const falhaDoPasso = r => r.saida.match(/^✗ step \d+: (.+)$/m)?.[1];
    // Um controle ocioso pode continuar na tela depois do despacho. Para ações com
    // efeito colateral, só o erro do próprio comando observado na A2 permite repetir.
    const clicarConferindo = async (passo, alvo, { inicial, prefixo = "", sufixo = "",
      repeticao = "timeout", comando = "click", conferir, valido = r => r.ok }) => {
      const acao = comando + " " + alvo;
      const clicar = (antes, motivoRepeticao) => rodarUmaVez(passo, antes + acao + sufixo, { motivoRepeticao });
      let r = inicial ?? await clicar(prefixo);
      for (let tentativa = 1; ; tentativa++) {
        if (valido(r)) return r;
        if (r.ok) return { ...r, ok: false }; // Lote sem a prova obrigatória, p.ex. editor errado.
        const timeoutDoAlvo = falhaDoPasso(r) === acao + " — Timeout 5000ms exceeded.";
        const podeRepetir = repeticao === "ocioso" || (repeticao === "timeout" && timeoutDoAlvo);
        const inicioConferencia = Date.now();
        let efeito = await conferir(r, tentativa);
        if (repeticao === "timeout" && efeito !== true && efeito?.ok !== false && (!timeoutDoAlvo || !efeito?.repetirEm)) {
          await conferirParada();
          const espera = Math.min(timeoutDoAlvo ? 1500 : 12_000, esperaAutorizarMs);
          const restante = inicioConferencia + espera - Date.now();
          if (restante > 0) await pausa(restante);
          efeito = await conferir(r, tentativa);
        }
        if (efeito?.ok === false) return efeito;
        if (efeito === true) return { ...r, ok: true };
        if (!podeRepetir || !efeito?.repetirEm || tentativa === 2) return r;
        let guarda = `wait --url ${efeito.repetirEm} --timeout 100\n`;
        if (efeito.guarda) guarda += efeito.guarda + "\n";
        r = await clicar(guarda, timeoutDoAlvo ? "timeout_do_controle" : "controle_ocioso_reconfirmado");
      }
    };
    const conferirInstalar = async (plugin) => {
      const r = await lerNavegando("instalar", plugin, `get url\nwait ${ALVO.instalar} --timeout 25000\nget url`);
      return paginaExata(r, plugin) && r.saida.includes("✓ wait " + ALVO.instalar);
    };
    const conferirUrl = async (plugin, instalarSeAusente = false, passo = "conferir_url", linkInstalado = false) => {
      await andamento("Conferindo o endereço do plugin encontrado.");
      const pagina = plugin.replace("/plugins/", "/settings/plugins-settings/");
      // O endereço é lido antes E depois do texto, e os dois têm de ser a página do plugin: uma
      // navegação no meio (a espera pode durar 45 s) não faz a URL de outro plugin valer por este
      // (auditoria final, Astra). O motor só lê um documento novo depois de saber o endereço dele.
      const leitura = `get url\nwait ${ALVO.urlConfigurada} --timeout 45000\nget text ${ALVO.urlConfigurada}\nget url`;
      const spa = linkInstalado && await transicaoSpa("link_detalhe", INSTALADOS, pagina, ALVO.linkDetalhe(pagina), ALVO.urlConfigurada);
      let r = spa ? await rodarUmaVez(passo, spa + leitura) : await lerNavegando(passo, pagina, leitura);
      // O atalho pela SPA pode falhar com o link visível (um overlay cobre o clique, por exemplo). Sem a
      // prova de chegada ao detalhe exato, cai para a navegação normal em vez de repetir o atalho
      // (revisão do Sol, 14/12: seis tentativas pela SPA, nenhum goto, reuso interrompido).
      let pelaSpa = Boolean(spa);
      if (pelaSpa && !paginaExata(r, pagina)) { r = await lerNavegando(passo, pagina, leitura); pelaSpa = false; }
      // A ponte entregou a leitura antes de consultar Parar. Essa consulta pode terminar depois
      // do prazo. Só preserva o lote recebido a tempo e delimitado pelo detalhe exato do candidato.
      if (conferindoAposCriar && Date.now() >= limiteProcura &&
          !(r.fimLote < limiteProcura && paginaExata(r, pagina))) throw prazoProcura;
      const enderecos = [...r.saida.matchAll(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/g)].map((m) => m[1]);
      const linha = r.saida.split(/✓ get text[^\n]*\n/).at(1)?.split(/\n(?:Page:|✓|✗)/)[0].trim().split(/\s+/);
      const noDetalhe = pelaSpa ? paginaExata(r, pagina) : r.ok && enderecos.length && enderecos.every(e => e === pagina);
      if (noDetalhe && linha?.length === 2 && linha[0] === "URL") {
        try {
          if (["https:", "http:"].includes(new URL(linha[1]).protocol)) return linha[1] === mcpUrl;
        } catch {}
      }
      if (conferindoAposCriar && Date.now() >= limiteProcura) throw prazoProcura;
      // O detalhe de um plugin não instalado pode já ter redirecionado à página pública
      // do próprio ID. Só o botão nessa página, entre duas leituras exatas, prova a situação.
      if (!instalarSeAusente || !enderecos.length || enderecos.some(e => e !== pagina && e !== plugin)) return null;
      const salvoLimite = limiteProcura;
      limiteProcura = undefined;
      const inicioInstalar = Date.now();
      try { return await conferirInstalar(plugin) ? "a_instalar" : null; }
      finally { if (typeof salvoLimite === "number") limiteProcura = salvoLimite + (Date.now() - inicioInstalar); }
    };
    const mesmosIds = (a, b) => a.size === b.size && [...a].every(id => b.has(id));
    // O programa abre o diretório pessoal desde o primeiro goto. Só consome uma vez a
    // navegação comprovada pelo motor. Um login ou redirect sem prova usa a busca normal.
    let pessoaisDaAbertura = abrirNosPessoais && (urlLida(aberto.saida) === PESSOAIS ||
      aberto.saida.split("\n").some(l => l === "✓ goto " + PESSOAIS || l.startsWith("✓ goto " + PESSOAIS + " — ")));
    const listaPessoal = async (alvo, aposExclusao = false) => {
      const avaliarPessoais = `eval ${aspas(lerPessoais.toString().replace(/\s*\n\s*/g, " "))}`;
      const leituraPessoal = `get url\n${avaliarPessoais}\nget url`;
      const usarAbertura = pessoaisDaAbertura;
      pessoaisDaAbertura = false;
      const pessoal = usarAbertura ? await rodar("pessoais", leituraPessoal) : await lerNavegando("pessoais", PESSOAIS, leituraPessoal);
      const navegou = usarAbertura || pessoal.saida.split("\n").some(l => l === "✓ goto " + PESSOAIS || l.startsWith("✓ goto " + PESSOAIS + " — ")) ||
        paginaExata(pessoal, PESSOAIS);
      let redirecionada = false;
      const ler = r => {
        const url = urlLida(r.saida);
        if (url === PAGINA && navegou) redirecionada = true;
        if (redirecionada || aposExclusao) {
          if (!paginaExata(r, redirecionada ? PAGINA : PESSOAIS)) return null;
        }
        if (!r.ok || (url !== PESSOAIS && !(url === PAGINA && navegou))) return null;
        return dadosPessoais(r.saida, alvo, redirecionada);
      };
      let proprios = ler(pessoal);
      if (!proprios && !pessoal.ok && navegou)
        proprios = ler(await rodar("pessoais_sem_cartao", leituraPessoal));
      let paginaPessoal = pessoal;
      if (!proprios && !redirecionada && pessoal.ok && urlLida(pessoal.saida) === PESSOAIS) {
        // A página nova já tem busca e Adicionar, mas ainda conserva a query pessoal.
        // Aguarda o redirect na mesma aba. A ausência só vale depois de duas leituras canônicas.
        const vazioNoDiretorio = dadosPessoais(pessoal.saida, alvo, true)?.semSecao && paginaExata(pessoal, PESSOAIS);
        paginaPessoal = await rodar("pessoais_redirecionamento", vazioNoDiretorio
          ? `wait --url ${PAGINA} --timeout ${esperaPaginaMs}\n${leituraPessoal}`
          : `wait 1500\n${leituraPessoal}`);
        proprios = ler(paginaPessoal);
      }
      // No layout antigo a aba selecionada pode aparecer antes dos cartões.
      if (!redirecionada && !aposExclusao && (!proprios || proprios.semSecao) && paginaExata(paginaPessoal, PESSOAIS)) {
        const revelar = `eval ${aspas(revelarPessoais.toString().replace(/\s*\n\s*/g, " "))}`;
        const cartoes = await rodar("pessoais_cartoes", `${revelar}\nwait ${ALVO.pessoaisProntos} --timeout 4000\n${leituraPessoal}`);
        proprios = ler(cartoes.ok ? cartoes : await rodar("pessoais_sem_cartao", leituraPessoal));
      }
      if (!proprios) return { lista: null, redirecionada };
      // Sem navegar entre leituras: recarregar faria a lista voltar ao primeiro cartão.
      const primeiraRedirecionada = redirecionada;
      const segunda = ler(await rodar("pessoais_estaveis", `wait 1500\n${leituraPessoal}`));
      if (!segunda || (primeiraRedirecionada !== redirecionada &&
          !(proprios.ids.size && paginaExata(pessoal, PESSOAIS) && proprios.legivel && segunda.legivel && mesmosIds(proprios.ids, segunda.ids)))) return { lista: null, redirecionada };
      segunda.estavel = mesmosIds(proprios.ids, segunda.ids);
      segunda.completa = proprios.legivel && segunda.legivel && segunda.estavel;
      segunda.exatosEstaveis = new Set([...segunda.exatos].filter(id =>
        proprios.rotulosPorId.get(id) === alvo && segunda.rotulosPorId.get(id) === alvo));
      return { lista: segunda, redirecionada };
    };
    const excluirAntigo = async plugin => {
      if (repetindo || removidos.size >= 2 || removidos.has(plugin)) pendenciaExcluir();
      const editor = plugin + "/edit";
      const id = plugin.split("/").pop();
      try {
        // O find por nome pode omitir um link renomeado. Confere o ID em todos os links da lista pronta.
        const contagem = await lerNavegando("id_instalado", INSTALADOS,
          `get url\nwait ${ALVO.instaladosProntos} --timeout 45000\nget count ${ALVO.linkInstaladoPorId(id)}\nget url`);
        if (!paginaExata(contagem, INSTALADOS) || !/^✓ get count[^\n]*\n0$/m.test(contagem.saida)) pendenciaExcluir();
        const abriu = await lerNavegando("editor_plugin", editor, `get url\nwait ${ALVO.maisAcoesEditor} --timeout 15000\nget url`);
        if (!paginaExata(abriu, editor) || !abriu.saida.includes("✓ wait " + ALVO.maisAcoesEditor)) pendenciaExcluir();

        const prefixo = `wait --url ${editor} --timeout 100\n`;
        for (const [passo, alvo, proximo] of [
          ["menu_editor", ALVO.maisAcoesEditor, ALVO.excluirPlugin],
          ["excluir_plugin", ALVO.excluirPlugin, ALVO.confirmarExclusao],
        ]) {
          const r = await clicarConferindo(passo, alvo, { prefixo,
            sufixo: `\nget url\nwait ${proximo} --timeout 10000\nget url`,
            repeticao: alvo === ALVO.maisAcoesEditor ? "ocioso" : "nunca",
            valido: r => paginaExata(r, editor) && r.saida.includes("✓ click " + alvo) && r.saida.includes("✓ wait " + proximo),
            conferir: () => conferirMenu("conferir_" + passo, editor, alvo, proximo),
          });
          if (!r.ok) pendenciaExcluir();
        }
        // Envio único. Sem o recibo do clique, nenhuma leitura da lista prova a exclusão (ela pode estar carregando, vazia
        // ou parcial): para aqui, como antes, e o «Tentar de novo» relê tudo do começo (3ª revisão Sol, 13/12).
        await andamento(`Vou remover o plugin pessoal «${nomeBase}» identificado como antigo e sem instalação.`);
        const confirmou = await rodarUmaVez("confirmar_exclusao", prefixo + `click ${ALVO.confirmarExclusao}`);
        if (!(confirmou.ok && confirmou.saida.includes("✓ click " + ALVO.confirmarExclusao))) pendenciaExcluir();
        removidos.add(plugin);
        await andamento("Conferindo se o plugin antigo saiu da lista.");
        const atuais = await listaPessoal(nomeBase, true);
        if (!atuais.lista?.completa || atuais.lista.ids.has(plugin)) pendenciaExcluir();
        registrar?.("Plugin antigo removido", nomeBase);
        return atuais;
      } catch (erro) {
        if (erro === interrompido) throw erro;
        pendenciaExcluir();
      }
    };
    const buscar = async (alvo, passo, primeiraLeitura, criacaoConfirmada) => {
      await andamento(passo === "conferir" ? "O pedido de criação foi enviado. Estou procurando o novo plugin no ChatGPT." : "Procurando o TCF Raio nos seus plugins.");
      let leuInstaladosEstaveis = false, viuInstalado = false, viuExatoAusente = false;
      const aposCriar = passo === "conferir";
      conferindoAposCriar = aposCriar;
      limiteProcura = Date.now() + (aposCriar ? saldoConferir : saldoProcura);
      try {
        // Mantém as três leituras originais. Só a propagação após Criar confirmado
        // pode ganhar outra leitura por vez, sem recompor o saldo de 240 segundos.
        const atePropagar = Date.now() + 60_000;
        const intervalos = [1500, 1500, 3000, 6000, 12_000, 12_000, 12_000, 12_000];
        let maxLeituras = 3;
        for (let tentativa = 0; tentativa < maxLeituras; tentativa++) {
          const inicioRodada = Date.now();
          const { lista: proprios, redirecionada } = primeiraLeitura ?? await listaPessoal(alvo);
          primeiraLeitura = null;
          // Mesmo sem autoria comprovada, uma lista vazia na repetição não desfaz esta leitura.
          if (proprios?.candidatos.length) alvoDoPedido.nome ??= alvo;
          if (passo !== "conferir" && proprios) {
            for (const id of proprios.ids) conhecidosAntesDeCriar.add(id);
          }
          let instalados = await lerNavegando(passo, INSTALADOS, leituraInstalados(alvo));
          const leuLista = r => r.ok && urlLida(r.saida) === INSTALADOS;
          // Na conta sem seção, uma resposta interrompida depois de "find" não comprova ausência.
          const consulta = aspas(alvo);
          const semCorrespondencia = r => r.saida.split("\n").some((linha, i, linhas) =>
            linha === "✓ find " + consulta && linhas[i + 1] === "No matches for " + consulta);
          let ausenciaConfirmada = true, apareceuNosInstalados = false;
          let leuInstalados = leuLista(instalados);
          if (leuInstalados) {
            const segunda = await rodar(passo, `wait 1500\nget url\nfind ${aspas(alvo)}`);
            const ids = r => new Set([...r.saida.matchAll(/^\s*main\b.*\[url=\/(?:settings\/plugins-settings|plugins)\/(plugins?_[A-Za-z0-9_-]+)\]/gm)].map(m => m[1]));
            apareceuNosInstalados = leuLista(segunda) && semCorrespondencia(instalados) && Boolean(linkDoPlugin(segunda.saida, alvo));
            leuInstalados = leuLista(segunda) && mesmosIds(ids(instalados), ids(segunda));
            if (redirecionada && proprios?.semSecao)
              ausenciaConfirmada = semCorrespondencia(instalados) && semCorrespondencia(segunda);
            instalados = segunda;
          }
          const instalado = leuInstalados ? linkDoPlugin(instalados.saida, alvo) : null;

          leuInstaladosEstaveis ||= leuInstalados && (ausenciaConfirmada || Boolean(instalado));
          viuInstalado ||= Boolean(instalado);
          if (instalado) alvoDoPedido.nome ??= alvo;
          let ilegivel = !proprios?.completa || !leuInstalados || !ausenciaConfirmada;
          let outro = false, antigo;
          if (proprios?.estavel) {
            const candidatos = new Set(proprios.candidatos);
            if (instalado && proprios.ids.has(instalado)) candidatos.add(instalado);
            else if (instalado && proprios.semSecao) ilegivel = true;
            if (proprios.semSecao && new RegExp('link "' + nomeBase.replace(/[^A-Za-z0-9 ]/g, ".") + '( \\d+)?[ "]', "i").test(instalados.saida)) ilegivel = true;
            else if (instalado && proprios.completa) outro = true;
            // Instalar sozinho só quando NADA de TCF Raio está instalado e há UM só candidato pessoal: com homônimos o
            // robô não instala um plugin antes de saber o endereço dele, e todo plugin que pode estar instalado mantém a
            // espera de 45 s da linha URL (revisão Astra/Grok da E5).
            // E só com as duas listas lidas por inteiro: leitura falha dos instalados ou cartão pessoal sem nome = não
            // instala (revisão Astra).
            for (const candidato of candidatos) {
              if (repetindo && alvoDoPedido.plugin && candidato !== alvoDoPedido.plugin) continue;
              const idCandidato = String(candidato).split("/").pop();
              const idNosInstalados = instalados.saida.includes(idCandidato);
              const instalarSeAusente = podeInstalarSozinho({ leuInstalados, completa: proprios.completa, instalado, candidatos: candidatos.size,
                idNosInstalados });
              const nomeExato = proprios.exatosEstaveis.has(candidato);
              const pessoalExato = passo !== "conferir" && alvo === nomeBase && nomeExato && !instalado && !idNosInstalados;
              const antigoPossivel = pessoalExato && proprios.completa && leuInstalados;
              // Ordem de excluir só com a ausência comprovada por leitura estável dos instalados (jornada 0420t A3).
              viuExatoAusente ||= pessoalExato && leuInstalados && ausenciaConfirmada;
              const igual = await conferirUrl(candidato, instalarSeAusente || antigoPossivel, "conferir_url", leuInstalados && idNosInstalados);
              if (!(aposCriar && igual === true) && Date.now() >= limiteProcura) throw prazoProcura;
              if (igual === "a_instalar") {
                if (antigoPossivel) {
                  antigo ??= candidato;
                  continue;
                }
                if (passo === "conferir" && criacaoConfirmada && nomeExato && !conhecidosAntesDeCriar.has(candidato))
                  return { url: candidato, aInstalar: true };
                if (passo !== "conferir" && alvo === nomeBase && proprios.exatos.has(candidato)) pendenciaExcluir();
                const real = proprios.nomes.get(candidato) || nome;
                mensagemLeitura = passo === "conferir"
                  ? "Ainda não confirmei a criação. Clique em Tentar de novo."
                  : "Abra Plugins → «" + real + "» → Instalar plugin. Autorize no TCF e volte para Tentar de novo.";
                throw passo === "conferir" ? leituraTransitoria : leituraPendente;
              }
              if (igual === null && antigoPossivel) pendenciaExcluir();
              if (igual === true) {
                // Reaproveitou «TCF Raio 2»? O diálogo e o pedido de teste citam esse nome, não o base.
                const real = proprios.nomes.get(candidato);
                if (real && /^[\p{L}\p{N} ]{1,60}$/u.test(real)) nome = real;
                return { url: candidato, aInstalar: false };
              }
              if (igual === null) ilegivel = true;
              else if (proprios.exatos.has(candidato) || candidato === instalado) outro = true;
            }
          }
          if (Date.now() >= limiteProcura) throw prazoProcura;
          if (antigo) {
            if (ilegivel || outro) pendenciaExcluir();
            return { antigo };
          }
          // Continuar pode preceder as duas listas ou a atualização de uma delas.
          // Um nome só nos instalados ou um ID surgido entre leituras permite
          // reler, nunca selecionar. A autoria e a URL são conferidas do início.
          const semCandidato = proprios?.completa && !proprios.candidatos.length;
          const faltaAutoria = semCandidato && instalado && !proprios.ids.has(instalado);
          const surgiuNaLeitura = (semCandidato && apareceuNosInstalados) ||
            (proprios?.legivel && !proprios.estavel && proprios.exatos.size === 1 && leuInstalados);
          if (aposCriar && criacaoConfirmada && (faltaAutoria || surgiuNaLeitura ||
              (semCandidato && !ilegivel && !outro && !instalado))) {
            // Se a rodada atravessou o minuto, ainda cabe uma última leitura.
            // Reserve os 1,5 s de estabilidade de cada lista antes de aguardar.
            const esperaListas = 3000;
            const intervalo = tentativa < 2 ? intervalos[tentativa] :
              Math.min(intervalos[tentativa] ?? 0, Math.max(0, atePropagar - Date.now()));
            if (tentativa < intervalos.length && (tentativa < 2 || inicioRodada < atePropagar) &&
                limiteProcura - Date.now() > intervalo + esperaListas) {
              await andamento("O plugin ainda não apareceu na lista pessoal. Vou conferir de novo.");
              await conferirParada();
              let falta = intervalo;
              for (; falta > 0; falta -= 1500) {
                if (limiteProcura - Date.now() <= falta + esperaListas) break;
                await pausa(Math.min(1500, falta));
                await conferirParada();
              }
              if (falta <= 0 && limiteProcura - Date.now() > esperaListas) {
                maxLeituras = Math.max(maxLeituras, tentativa + 2);
                continue;
              }
            }
            mensagemLeitura = "O plugin ainda não apareceu na lista pessoal. Aguarde e clique em Tentar de novo.";
            throw leituraPendente;
          }
          if (aposCriar && criacaoConfirmada && outro && !ilegivel) {
            mensagemLeitura = "Encontrei outro plugin com esse nome. Confira o endereço e clique em Tentar de novo.";
            throw leituraPendente;
          }
          if (!ilegivel) { homonimo = outro; return null; }
          if (redirecionada) break;
        }
      } catch (erro) {
        if (erro !== prazoProcura) throw erro;
      } finally {
        const resto = Math.max(0, limiteProcura - Date.now());
        conferindoAposCriar = false;
        if (aposCriar) saldoConferir = resto; else saldoProcura = resto;
        limiteProcura = undefined;
      }
      if (viuExatoAusente && !viuInstalado) pendenciaExcluir();
      if (!leuInstaladosEstaveis) mensagemLeitura = "A página de plugins não terminou de abrir. Clique em Tentar de novo.";
      else mensagemLeitura = passo === "conferir" && viuInstalado
        ? "Ainda não confirmei a criação. Clique em Tentar de novo."
        : "Ainda não confirmei o autor e o endereço. Clique em Tentar de novo.";
      throw leituraTransitoria;
    };
    const procurar = async (alvo, passo = "instalados", criacaoConfirmada = false) => {
      let primeiraLeitura;
      while (true) {
        const achado = await buscar(alvo, passo, primeiraLeitura, criacaoConfirmada);
        if (!achado?.antigo) return achado;
        primeiraLeitura = await excluirAntigo(achado.antigo);
      }
    };
    const nomeAlternativo = async (n) => {
      nome = nomeBase + " " + n;
      await aviso?.({ estado: "em_andamento_etapa", mensagem: "O nome já está em uso. Vou verificar «" + nome + "»." });
    };
    let sufixo = 1;
    const procurarNomeDisponivel = async (encontrado) => {
      while (!encontrado && homonimo) {
        if (removidos.size) pendenciaExcluir();
        if (++sufixo > 4) {
          mensagemLeitura = "Os nomes tentados estão em uso. Confira seus plugins antes de tentar de novo.";
          throw leituraPendente;
        }
        await nomeAlternativo(sufixo);
        encontrado = await procurar(nome); // Confere também o sufixo ANTES de abrir Criar.
      }
      return encontrado;
    };
    let plugin = await procurar(nome);
    if (repetindo && !plugin && (alvoDoPedido.nome || homonimo))
      return { estado: ESTADOS.PENDENTE, mensagem: `Não reencontrei «${nome}» com o endereço esperado. Confira seus plugins.`, passos };
    plugin = await procurarNomeDisponivel(plugin);
    if (plugin) {
      registrar?.("Plugin encontrado", nome);
      total = 3;
      await aviso?.({ estado: "em_andamento_etapa", mensagem: plugin.aInstalar
        ? "Encontrei «" + nome + "» nos seus plugins. Vou conferir a instalação."
        : "Encontrei «" + nome + "» com o endereço do TCF Raio. Vou usar esse plugin." });
    }

    let recriou = false;
    if (!plugin) {
      if (!(await seguir(2, "criar"))) return parado();
      // 2. Formulário na frente da pessoa (a aba do robô vem para a frente).
      const abrirFormulario = async () => {
        await andamento("Abrindo o formulário do ChatGPT.");
        const abrirMenu = (aba ? `tab show ${aba}\n` : "") +
          `goto ${PAGINA}\nget url\nwait ${ALVO.adicionar} --timeout 45000\nclick ${ALVO.adicionar}\n`;
        const item = `click ${ALVO.itemMcp}\nwait ${ALVO.nome} --timeout 20000`;
        // No caminho normal os dois cliques continuam no mesmo lote.
        let form = await executarLote("formulario", abrirMenu + item);
        if (!form.ok && paginaDeLogin(urlLida(form.saida))) {
          await esperarEntrada(urlLida(form.saida));
          form = await executarLote("formulario", abrirMenu + item);
        }
        if (form.ok) return true;
        let formularioVisivel = false, itemAusente = false;
        const conferir = async alvo => {
          const visivel = await rodarUmaVez("conferir_formulario", `wait ${ALVO.campoFormulario} --timeout 4000\nget url`);
          if (visivel.ok && urlLida(visivel.saida) === PAGINA && visivel.saida.includes("✓ wait " + ALVO.campoFormulario)) {
            formularioVisivel = true;
            return true;
          }
          const n = await contarControles("conferir_formulario", PAGINA, [ALVO.campoFormulario, ALVO.itemMcp, ALVO.adicionar]);
          if (!n) return null;
          if (n.get(ALVO.campoFormulario) === 1) { formularioVisivel = true; return true; }
          if (n.get(ALVO.campoFormulario) !== 0) return null;
          if (alvo === ALVO.itemMcp) {
            itemAusente = n.get(alvo) === 0;
            return n.get(alvo) === 1 ? { repetirEm: PAGINA } : null;
          }
          if (n.get(ALVO.itemMcp) === 1) return true;
          return n.get(ALVO.itemMcp) === 0 && n.get(alvo) === 1 ? { repetirEm: PAGINA } : null;
        };
        const chegouAoItem = form.saida.includes("✓ click " + ALVO.adicionar) ||
          form.saida.includes(": click " + ALVO.itemMcp);
        let resultadoItem = form;
        if (!chegouAoItem) {
          const menu = await clicarConferindo("formulario", ALVO.adicionar, { inicial: form, repeticao: "ocioso",
            conferir: () => conferir(ALVO.adicionar) });
          if (formularioVisivel) return true;
          if (!menu.ok) resultadoItem = null;
          else if (form.saida.split("\n").some(l => l.startsWith("✗") &&
              (l.includes(": click " + ALVO.adicionar) || l.includes(": wait " + ALVO.adicionar) || l.includes(": goto ")))) {
            // O motor parou antes do item. Este é seu primeiro despacho.
            resultadoItem = await rodarUmaVez("formulario", item);
          }
          // Sem recibo o item pode ter sido despachado no lote original: resta no máximo uma vez.
        }
        if (resultadoItem) {
          const abriu = await clicarConferindo("formulario", ALVO.itemMcp, { inicial: resultadoItem, repeticao: "ocioso",
            sufixo: `\nwait ${ALVO.nome} --timeout 20000`, conferir: () => conferir(ALVO.itemMcp) });
          if (abriu.ok) return true;
          if (itemAusente) return false;
        }
        mensagemLeitura = "O formulário não abriu. Clique em Tentar de novo.";
        throw leituraTransitoria;
      };
      if (!(await abrirFormulario())) return falha("O formulário não abriu. " + PASSO_A_PASSO, "manual");
      // 3. Ícone: opcional.
      if (typeof icone === "string" && icone && !/["\n]/.test(icone)) {
        // Pela extensão no Chrome da pessoa o botão não abre o seletor de arquivo para o robô
        // (notebook do dono, 07/12/2026: plugin criado sem logo): cai no campo de arquivo do diálogo.
        // Só pelo campo de arquivo do diálogo. Clicar em «Escolher ícone» abre o seletor NATIVO do sistema quando o motor não
        // o intercepta a tempo (VM, 13/12/2026: o «Open» do Windows ficou aberto e travou o Chrome inteiro; o resto da rodada
        // falhou e «Tentar de novo» não resolvia). O ícone é opcional: se o campo não aceitar, o plugin sai sem logo.
        await rodar("icone", `upload ${ALVO.iconeCampo} ${aspas(icone)}`);
      }
      const recuperarAceite = async (recibo, guardaAceite, confirmar) => {
        // Só este recibo completo do lote de cinco passos exclui um despacho de Criar.
        const linhas = recibo.saida.trim().split("\n");
        if (recibo.aberto || linhas.length !== 3 || linhas[0] !== "✓ tab select " + aba ||
            !linhas[1].startsWith("✗ step 2: " + guardaAceite + " — ") ||
            linhas[2] !== "Steps 3–5 not run") throw leituraPendente;
        const dialogo = "getByRole('dialog')";
        const noDialogo = alvo => dialogo + "." + alvo;
        const caixa = noDialogo(ALVO.aceite);
        const marcado = noDialogo(ALVO.aceiteMarcado(true)), desmarcado = noDialogo(ALVO.aceiteMarcado(false));
        const guardaPagina = esperarRota(PAGINA, 100);
        await rodarUmaVez("esperar_aceite", `${guardaPagina}\nwait ${marcado} --timeout 4000`,
          { motivoRepeticao: "guarda_aceite_antes_do_clique" });
        const alvos = [dialogo, caixa, marcado, desmarcado];
        const caixas = await contarControles("conferir_aceite", PAGINA, alvos);
        if (caixas?.get(dialogo) !== 1 || caixas.get(caixa) !== 1) throw leituraPendente;
        // Os valores não saem da página. Revalida-os no despacho de check e de Criar.
        const campos = [[ALVO.nome, nome], [ALVO.descricao, PLUGIN_DESCRICAO], [ALVO.url, mcpUrl]];
        const guardas = [guardaPagina, ...campos.map(([alvo, valor]) => {
          const script = `el => { if (location.href !== ${JSON.stringify(PAGINA)} || el.value !== ${JSON.stringify(valor)}) throw new Error('formulario alterado'); }`;
          return `eval ${aspas(script)} ${noDialogo(alvo)}`;
        })].join("\n");
        if (caixas.get(desmarcado) === 1 && caixas.get(marcado) === 0) {
          // check é idempotente. Mesmo sem recibo, a decisão vem da guarda de estado abaixo.
          await rodarUmaVez("recuperar_aceite", `${guardas}\nwait ${desmarcado} --timeout 100\ncheck ${caixa}`);
        } else if (caixas.get(marcado) !== 1 || caixas.get(desmarcado) !== 0) throw leituraPendente;
        const criar = noDialogo(ALVO.criar);
        // eval exige alvo único, inclusive se surgir uma segunda caixa de estado diferente.
        const guardaUnica = `eval ${aspas("el => { if (!el.isConnected) throw new Error('caixa removida'); }")} ${caixa}`;
        const envio = await rodarUmaVez("criar", `${guardas}\n${guardaUnica}\nwait ${marcado} --timeout 1500\nclick ${criar}\n${confirmar}`,
          { motivoRepeticao: "aceite_revalidado" });
        const falhouAntes = falhaDoPasso(envio);
        if (falhouAntes?.startsWith("eval ") || falhouAntes?.startsWith(guardaPagina + " — ") ||
            falhouAntes?.startsWith("wait " + marcado + " ")) throw leituraPendente;
        return envio;
      };
      // O preenchimento pode demorar: Parar precisa ser conferido antes de despachar Criar.
      const preencherECriar = async (pendenciaDoAceite) => {
        await andamento("Preenchendo nome e endereço e marcando o aviso do ChatGPT.");
        const campos = `fill ${ALVO.nome} ${aspas(nome)}\nfill ${ALVO.descricao} ${aspas(PLUGIN_DESCRICAO)}\nfill ${ALVO.url} ${aspas(mcpUrl)}\nscroll ${ALVO.aceite}\n`;
        const marcado = ALVO.aceiteMarcado(true), desmarcado = ALVO.aceiteMarcado(false);
        // «check» nunca desmarca: com a caixa comprovadamente desmarcada, repete uma vez seja qual for o erro do motor
        // (VM, 13/12: «didn't check it» e «Tab attachment was replaced» paravam a rodada antes do «Permitir»).
        let camposConferidos = false;
        let aceite = await clicarConferindo("preencher", ALVO.aceite, {
          comando: "check", prefixo: campos, sufixo: `\nscroll ${ALVO.criar}`, repeticao: "ocioso",
          conferir: async r => {
            camposConferidos = false; // Vale só a conferência mais recente.
            // Sem recibo do scroll que segue os três fills, confira os valores no próprio formulário.
            if (!r.saida.split("\n").includes("✓ scroll " + ALVO.aceite)) {
              const valores = await rodarUmaVez("conferir_campos",
                `get url\nget value ${ALVO.nome}\nget value ${ALVO.descricao}\nget value ${ALVO.url}\nget url`);
              if (!paginaExata(valores, PAGINA) || !valores.saida.includes(
                `✓ get value ${ALVO.nome}\n${nome}\n✓ get value ${ALVO.descricao}\n${PLUGIN_DESCRICAO}\n✓ get value ${ALVO.url}\n${mcpUrl}\n`)) return null;
            }
            camposConferidos = true;
            const n = await contarControles("conferir_aceite", PAGINA, [marcado, desmarcado]);
            if (n?.get(marcado) === 1 && n.get(desmarcado) === 0) return true;
            if (n?.get(marcado) === 0 && n.get(desmarcado) === 1)
              return { repetirEm: PAGINA, guarda: `wait ${desmarcado} --timeout 100` };
            return null;
          },
        });
        if (!aceite.ok && camposConferidos) {
          // Último recurso: marca pela própria página. O script confere o estado e só clica se a ÚNICA caixa do aceite
          // está desmarcada (nunca desmarca); o resultado vale só pela contagem feita depois.
          await conferirParada();
          const antes = await contarControles("conferir_aceite", PAGINA, [marcado, desmarcado]);
          if (antes?.get(marcado) === 0 && antes.get(desmarcado) === 1) {
            await rodarUmaVez("aceite_pagina", `wait --url ${PAGINA} --timeout 100\nwait ${desmarcado} --timeout 100\neval ${aspas(MARCAR_ACEITE)}\nscroll ${ALVO.criar}`);
            const depois = await contarControles("conferir_aceite", PAGINA, [marcado, desmarcado]);
            if (depois?.get(marcado) === 1 && depois.get(desmarcado) === 0) aceite = { ...aceite, ok: true };
          }
        }
        if (!aceite.ok) {
          mensagemLeitura = "Não confirmei os campos e a caixa de aceite. Clique em Tentar de novo.";
          throw pendenciaDoAceite;
        }
        await conferirParada();
        const confirmar = `wait ${ALVO.criadoOuRepetido} --timeout 60000\nget count ${ALVO.continuar}`;
        const guardaAceite = `wait ${marcado} --timeout 1500`;
        await andamento("Aguardando o ChatGPT confirmar a criação.");
        let envio = await rodarUmaVez("criar", `${guardaAceite}\nclick ${ALVO.criar}\n${confirmar}`);
        if (!envio.ok && falhaDoPasso(envio)?.startsWith(guardaAceite + " — ")) {
          mensagemLeitura = "O aceite ficou sem confirmação. Confira o formulário.";
          envio = await recuperarAceite(envio, guardaAceite, confirmar);
        }
        alvoDoPedido.nome = nome; // O clique pode ter efeito mesmo se a extensão perder o recibo.
        if (envio.ok || envio.saida.includes("✓ click " + ALVO.criar)) return envio;
        // O lote parou no clique: retoma só a leitura do resultado, antes de sair do formulário.
        const prova = await rodarUmaVez("conferir_criacao", `get url\n${confirmar}\nget url`);
        return paginaExata(prova, PAGINA) && prova.saida.includes("✓ wait " + ALVO.criadoOuRepetido)
          && /^✓ get count[^\n]*\n1$/m.test(prova.saida) ? prova : envio;
      };
      let criado = await preencherECriar(leituraTransitoria);
      // Antes de escolher um sufixo, procura de novo: o plugin pode ter acabado de aparecer.
      // A procura sai do formulário; se não achar URL igual, reabre e preenche com dados do programa.
      let criacaoConfirmada = false;
      while (criado.ok) {
        const repetido = await rodar("nome_repetido", `wait ${ALVO.nomeRepetido} --timeout 1500`);
        passos.pop();
        // Só conta com a prova do motor (a linha «✓ wait getByText…» do próprio passo)
        if (!repetido.ok || !/✓ wait getByText/.test(repetido.saida)) {
          criacaoConfirmada = /^✓ get count[^\n]*\n1$/m.test(criado.saida);
          break;
        }
        const removidosAntes = removidos.size;
        plugin = await procurar(nome);
        if (plugin) break;
        if (!homonimo && removidosAntes === removidos.size) {
          mensagemLeitura = "O ChatGPT informou que esse nome existe. Confira qual plugin já usa esse nome.";
          throw leituraPendente;
        }
        // A nova procura só avança com conflito comprovado e verifica cada sufixo.
        plugin = await procurarNomeDisponivel(plugin);
        if (plugin) break;
        if (!(await abrirFormulario())) return falha("Não consegui reabrir o formulário. Clique em Tentar de novo.");
        criado = await preencherECriar(leituraPendente); // Já houve um despacho de Criar neste pedido.
      }
      // O ChatGPT leva uns 15–20 s para criar o plugin e só então mostra «Continuar em <nome>»
      // (medido em 29/11/2026): sair da página antes disso cancelava a criação.
      // Reconfere autoria nas seções próprias, instalados e URL pela mesma procura; vale
      // mesmo se a espera acima não viu a confirmação, porque o plugin pode ter sido criado.
      if (!plugin) {
        plugin = await procurar(nome, "conferir", criacaoConfirmada);
        recriou = removidos.size > 0 && criacaoConfirmada && !!plugin && !conhecidosAntesDeCriar.has(plugin.url);
      }
      if (!plugin) {
        if (/discover OAuth|OAuth settings|configurações de OAuth/i.test(criado.saida))
          return falha("O ChatGPT não conseguiu falar com o TCF Raio. Confira a internet.");
        if (!criado.ok) return pendenciaTransitoria("Ainda não encontrei o plugin. Clique em Tentar de novo para conferir.");
        return falha("A criação não foi confirmada. " + PASSO_A_PASSO, "manual");
      }
      registrar?.(criacaoConfirmada && !conhecidosAntesDeCriar.has(plugin.url) ? "Plugin criado" : "Plugin encontrado", nome);
    }

    let aInstalar = plugin.aInstalar;
    plugin = plugin.url;
    alvoDoPedido.plugin = plugin;
    alvoDoPedido.nome = nome;
    // 5. Conectar (o ChatGPT abre o login do TCF numa aba nova).
    // O ChatGPT leva ao login do NOSSO site (…/entrar?next=%2Foauth%2Fauthorize…, na mesma aba ou
    // numa nova): espera-se o endereço do site do programa, não um pedaço do caminho.
    if (!(await seguir(total - 1, "conectar"))) return parado();
    const pedirTeste = async (estado, desteComputador = false) => {
      // Preencher o editor não envia. Sem validação ao vivo do ?q=, não dependemos de ele
      // apenas preencher (e não enviar automaticamente) nas diferentes versões do ChatGPT.
      // O pedido cita o plugin EFETIVAMENTE usado («TCF Raio 2» quando foi esse): com dois plugins
      // parecidos na conta, «Use o TCF Raio…» poderia acionar o outro (auditoria de 01/12/2026).
      const pedidoTeste = PEDIDO_TESTE.replace(PLUGIN_NOME, nome);
      await andamento("Preparando uma conversa para testar o TCF Raio.");
      const home = PAGINA_INICIAL;
      const spa = await transicaoSpa("link_nova_conversa", pagina, home, ALVO.novaConversa, ALVO.editor);
      const guarda = aspas(conferirEditorVazio.toString().replace(/\s*\n\s*/g, " "));
      const preparar = `get url\nwait ${ALVO.editor} --timeout 45000\neval ${guarda} ${ALVO.editor}\nfill ${ALVO.pedido} ${aspas(pedidoTeste)}\nget url\ntab list`;
      const teste = await executarLote("abrir_teste", (spa ?? `${esperarRota(pagina, 100)}\ngoto ${home}\n${esperarRota(home, esperaPaginaMs)}\n`) + preparar);
      const preparado = paginaExata(teste, home) && /^✓ fill /m.test(teste.saida);
      // A aba do fluxo fica sempre (pode estar com o pedido de teste já escrito, mesmo se a conferência final falhou).
      await fecharAbasExtras(abaFluxo ?? null, teste.saida);
      if (preparado) await rodar("mostrar_teste", `tab show ${abaFluxo}`);
      await conferirParada();
      const remocao = recriou ? " Removi o plugin «" + nomeBase + "» antigo, que não estava instalado, e criei um novo para este computador." : "";
      const instrucao = preparado ? "Na nova conversa, confira a mensagem e clique em Enviar." : "Abra uma nova conversa e copie o pedido abaixo.";
      if (estado === ESTADOS.JA_EXISTE) {
        // A janela 0.4.20 reconhece o reuso pelo prefixo literal, mesmo quando o nome tem sufixo.
        const pluginReusado = nome === PLUGIN_NOME ? "O plugin TCF Raio" : `O plugin TCF Raio já está no seu ChatGPT. «${nome}»`;
        const situacao = desteComputador ? `${pluginReusado} já está conectado a este computador. Falta testar.` : `${pluginReusado} já estava conectado no seu ChatGPT.`;
        return { estado, motivo: desteComputador ? "reuso_deste_computador" : "reuso", acao: "testar",
          mensagem: `${situacao} ${instrucao} «${pedidoTeste}». Se aparecer Reconectar, clique nele e depois em Continuar em ${nome}.` + remocao, passos };
      }
      return { estado, motivo: "nova_conexao", acao: "testar", mensagem: `Conectado. Falta um teste. ${instrucao} «${pedidoTeste}».` + (nome !== nomeBase ? ` Usei «${nome}» porque o nome anterior estava em uso.` : "") + remocao, passos };
    };
    // Uma instalação positiva vale; ausência de Conectar nunca vale como sucesso.
    const pagina = plugin.replace("/plugins/", "/settings/plugins-settings/");
    await andamento(`Conferindo se «${nome}» já está instalado e conectado.`);
    const atual = await rodar("conferir_pagina_conexao", "get url");
    const navegar = atual.ok && urlLida(atual.saida) === pagina ? "" : `goto ${pagina}\n`;
    // A conferência de autoria acabou neste detalhe. Reusa-o se a URL ainda for exata.
    const observarConexao = async (passo, prefixo, timeout = 25000) => {
      const r = await rodar(passo, `${prefixo}get url\nwait ${ALVO.estadoConexao} --timeout ${timeout}\nget text ${ALVO.estadoConexao}\nget url`);
      const rotulo = r.saida.match(/^✓ get text[^\n]*\n([^\n]+)/m)?.[1]?.trim();
      if (paginaExata(r, pagina)) {
        if (/^(Connect|Conectar)$/.test(rotulo)) return "conectar";
        if (contaVisivel.test(rotulo)) return "conectado";
      }
      if ((paginaExata(r, plugin) || paginaExata(r, pagina)) && /^(Install plugin|Instalar plugin)$/.test(rotulo)) return "instalar";
      return null;
    };
    const pendenciaConexao = prova => pendenciaTransitoria(`O ChatGPT ainda não mostrou a situação de «${nome}». Tente de novo.`, prova);
    const situacao = aInstalar ? "instalar" : await observarConexao("conectar", navegar);
    if (!situacao) return pendenciaConexao();
    aInstalar = situacao === "instalar";
    if (situacao === "conectado") {
      registrar?.("Conexão anterior encontrada", nome);
      let conexao = null;
      try { conexao = await conexaoDoComputador?.(); } catch {}
      await conferirParada();
      if (conexao === true) return await pedirTeste(ESTADOS.JA_EXISTE, true);
      // Só desconecta com um «não» confirmado pelo site AGORA: se o site voltou à versão anterior (404) ou
      // não respondeu entre a pergunta e o clique em «Usar este computador», nada é desfeito.
      if (repetindo || substituirConexao !== true || conexao !== false) {
        // «Manter a conexão antiga»: segue para o teste como a 0.4.19 (com o aviso de Reconectar), sem perguntar de novo.
        if (conexao === false && manterConexao !== true) return { estado: ESTADOS.ESCOLHER_CONEXAO, mensagem: "A conexão atual não chega a este computador. Escolha Usar este computador para substituí-la ou Manter a conexão antiga.", passos };
        return await pedirTeste(ESTADOS.JA_EXISTE);
      }
      const manual = { estado: ESTADOS.PENDENTE, mensagem: `Para trocar, abra Configurações → Plugins → ${nome} → Contas conectadas → ⋯ → Desconectar. Depois escolha Conectar e Continuar em ${nome}.`, passos };
      try {
        await conferirParada();
        await andamento("Desligando a conexão anterior para ligar este computador.");
        const menu = await clicarConferindo("abrir_acoes_conta", ALVO.acoesConta, {
          repeticao: "ocioso",
          sufixo: `\nwait ${ALVO.desconectar} --timeout 5000`,
          conferir: () => conferirMenu("conferir_acoes_conta", pagina, ALVO.acoesConta, ALVO.desconectar) });
        if (!menu.ok) return manual;
        const desconexao = await rodarUmaVez("desconectar", `click ${ALVO.desconectar}`);
        const esperarDialogo = `wait ${ALVO.confirmarDesconexao} --timeout 1500`;
        const dialogo = await rodarUmaVez("dialogo_desconexao",
          desconexao.ok ? esperarDialogo : `get url\n${esperarDialogo}\nget url`);
        let envio = desconexao;
        if (dialogo.ok && dialogo.saida.includes("✓ wait " + ALVO.confirmarDesconexao) &&
            (desconexao.ok || paginaExata(dialogo, pagina))) {
          const guarda = desconexao.ok ? "" : `wait --url ${pagina} --timeout 100\n`;
          envio = await rodarUmaVez("confirmar_desconexao", guarda + `click ${ALVO.confirmarDesconexao}`);
        }
        const nova = await observarConexao("esperar_conectar", `goto ${pagina}\n`);
        if (nova !== "instalar" && nova !== "conectar") return envio.ok ? pendenciaConexao() : manual;
        aInstalar = nova === "instalar";
      } catch (erro) {
        if (erro === interrompido) throw erro;
        return manual;
      }
    }
    if (aInstalar) {
      if (!(await conferirInstalar(plugin)))
        return pendenciaTransitoria("A página mudou antes da instalação. Tente de novo.");
      await andamento(`Instalando «${nome}» no ChatGPT.`);
    } else await andamento(`Pedindo ao ChatGPT para conectar «${nome}».`);
    // «Instalar plugin» pode abrir a autorização diretamente (VM, 12/12/2026).
    // «Continue to» é opcional; ambos os botões seguem a mesma conferência de origem e redirect.
    const listaAntes = await rodar("abas_antes", "tab list");
    if (!listaAntes.ok) return pendenciaTransitoria("Não consegui identificar a aba certa. Tente de novo.");
    const abasAntes = abasDoFluxo(listaAntes.saida, origemTcf);
    const antes = new Set(abasAntes.map(a => a.id));
    abasTcfAnteriores = new Set(abasAntes.filter(noTcf).map(a => a.id));
    // Rodada 0420f: o site diz se o ChatGPT tem conexão válida com ESTE computador. Guarda o que ele dizia ANTES do clique:
    // um «sim» que já valia antes (outra conta do ChatGPT ligada a este computador, ou uma conexão desligada no ChatGPT sem
    // ser revogada) não prova que ESTA autorização terminou — a prova é sempre a página do plugin.
    const vigiar = typeof conexaoDoComputador === "function";
    const consultarSite = async () => {
      let resposta = null;
      try { resposta = await conexaoDoComputador(); } catch {}
      await conferirParada();
      return resposta === true || resposta === false ? resposta : null;
    };
    const siteAntes = vigiar ? await consultarSite() : null;
    await conferirParada();
    const continuar = "getByRole('button', { name: /^(Continue to|Continuar em|Continuar para) " + nome.replace(/[^A-Za-z0-9 ]/g, ".") + "[^A-Za-z0-9]*$/ })";
    let oauthPodeEstarEmCurso = false, saiuDoDetalhe = false;
    const dialogoAindaVisivel = async endereco => {
      if (oauthPodeEstarEmCurso || saiuDoDetalhe || (endereco !== pagina && endereco !== plugin)) return false;
      const espera = `wait ${continuar} --timeout 1000`;
      // A autorização pode abrir enquanto o motor espera o botão. A lista no fim
      // do mesmo lote precisa confirmar a aba original e a ausência de outra autorização.
      const r = await rodarUmaVez("continuar_parado", `get url\n${espera}\nget url\ntab list`, { conferirParadaNoFim: false });
      return paginaExata(r, endereco) && r.saida.split("\n").includes("✓ " + espera) &&
        enderecoDaAba(r.saida, abaFluxo) === endereco && !temOutraAutorizacao(r.saida);
    };
    const cliqueDeConexao = (passo, alvo, aposPermitir = false) => clicarConferindo(passo, alvo, {
      sufixo: "\nwait 1000", conferir: async (clique, tentativa) => {
        const abas = await rodarUmaVez("conferir_clique_conexao", "tab list");
        if (!abas.ok) return null;
        const lista = abasDoFluxo(abas.saida, origemTcf);
        if (lista.some(a => a.id !== abaFluxo && !antes.has(a.id) && noTcf(a))) {
          oauthPodeEstarEmCurso = true;
          return true;
        }
        if (lista.some(a => a.id === abaFluxo && noTcf(a))) return true;
        const detalhe = lista.find(a => a.id === abaFluxo)?.url;
        if (noChatGPT(detalhe) && new URL(detalhe).pathname === "/connector/oauth_callback") return true;
        if (detalhe !== pagina && detalhe !== plugin) return null;
        const alvos = [...new Set([alvo, continuar, ALVO.contaVisivel])];
        const n = await contarControles("conferir_clique_conexao", detalhe, alvos);
        if (!n) return null;
        if (n.get(ALVO.contaVisivel) > 0 || (alvo !== continuar && n.get(continuar) === 1)) return true;
        if (n.get(alvo) !== 1) return null;
        const ocupado = botaoOcupado.toString().replace(/\s*\n\s*/g, " ");
        const r = await rodarUmaVez("conferir_clique_conexao", `get url\neval ${aspas(ocupado)} ${alvo}\nget url`);
        if (!paginaExata(r, detalhe)) return null;
        const valor = r.saida.match(/^✓ eval[^\n]*\n(true|false)$/m)?.[1];
        if (valor === "true") {
          // Só a recusa explícita do primeiro despacho, no detalhe restaurado e sem sinal de OAuth.
          if (aposPermitir && tentativa === 1 && detalhe === pagina && n.get(continuar) === 0 &&
              falhaDoPasso(clique) === `click ${alvo} — ${alvo} is disabled`) return { ...clique, desabilitado: true };
          return true;
        }
        if (valor !== "false") return null;
        // O motor aceita URL por substring no wait. Revalida URL exata e botão no lote do reenvio.
        const guarda = `el => { if (location.href !== ${JSON.stringify(detalhe)} || (${ocupado})(el)) throw new Error('O botão ou a página mudou'); }`;
        return { repetirEm: detalhe, guarda: `eval ${aspas(guarda)} ${alvo}` };
      },
    });
    let recomecouEmAbaNova = false;
    const conectarEmAbaNova = async () => {
      await aviso?.({ estado: "em_andamento_etapa", mensagem: "A conexão parou nesta aba. Vou retomá-la em uma nova aba do ChatGPT." });
      const anterior = abaFluxo;
      const nova = await rodarUmaVez("reabrir_aba", "tab new");
      const id = nova.ok && nova.saida.match(/^✓ tab new — tab (\d+)$/m)?.[1];
      if (!id || id === abaFluxo || antes.has(id)) throw abaPerdida;
      abaFluxo = id;
      recomecouEmAbaNova = true;
      await rodarUmaVez("mostrar_aba", `tab show ${id}`);
      // O ID já veio da conferência de autoria. Reabre esse detalhe e exige o mesmo MCP.
      const mesmoMcp = await conferirUrl(plugin, false, "abrir");
      if (mesmoMcp !== true) return { ok: false, mcpDiferente: mesmoMcp === false };
      if (await observarConexao("conferir_pagina_conexao", "") !== "conectar") return { ok: false };
      // A leitura do MCP pode levar 45 s. A autorização original pode ter chegado nesse intervalo.
      const abas = await rodarUmaVez("abas_antes", "tab list");
      if (!abas.ok) return { ok: false };
      const lista = abasDoFluxo(abas.saida, origemTcf);
      const antiga = lista.find(a => a.id === anterior);
      if (!antiga || !lista.some(a => a.id === id && a.url === pagina)) throw abaPerdida;
      if (antiga.url !== pagina || lista.some(a => a.id !== id && !antes.has(a.id) && noTcf(a))) {
        abaFluxo = anterior;
        return { observar: true };
      }
      return cliqueDeConexao("conectar", ALVO.conectar, true);
    };
    exigeProvaParaRepetir = true;
    const clicou = await cliqueDeConexao(aInstalar ? "instalar" : "conectar", aInstalar ? ALVO.instalar : ALVO.conectar);
    if (!clicou.ok) return await pendenciaConexao(dialogoAindaVisivel);
    await andamento("Aguardando o ChatGPT abrir a autorização do TCF Raio.");
    let continuouEm = null;
    const procurarContinuar = async (timeout) => {
      const dialogo = await rodar("continuar_conexao", `wait ${continuar} --timeout ${timeout}`);
      if (!dialogo.ok || dialogo.sitePermitido) return true;
      await conferirParada();
      const clique = await cliqueDeConexao("continuar_conexao", continuar);
      if (clique.ok) continuouEm = Date.now();
      return clique.ok;
    };
    const naoContinuou = () => pendenciaTransitoria("O ChatGPT não confirmou a continuação. Clique em Tentar de novo.", dialogoAindaVisivel);
    if (!clicou.sitePermitido && !(await procurarContinuar(3000))) return await naoContinuou();
    // Só o campo URL (nunca o título) identifica a autorização, com origem e redirect exatos.
    const pedirAutorizar = { estado: ESTADOS.AUTORIZAR, mensagem: "Não identifiquei uma única autorização. Confira a aba do TCF antes de continuar.", passos };
    const autorizarAMao = (esgotou = false) => ({ estado: ESTADOS.AUTORIZAR, repetivel: false, passos, mensagem: esgotou
      ? "A autorização não chegou a tempo. Clique em Tentar de novo para conferir."
      : "Confira o computador, clique em Autorizar e volte para Tentar de novo." });
    // A marca positiva na página do plugin (a mesma prova de depois do Autorizar do robô).
    const confirmarNoPlugin = async (vezes, timeout) => {
      await andamento(`Conferindo se «${nome}» aparece conectado no ChatGPT.`);
      for (let vez = 0; vez < vezes; vez++) {
        const positivo = await rodar("confirmar_conexao", `goto ${pagina}\nget url\nwait ${ALVO.conectado} --timeout ${timeout}`);
        if (positivo.ok && positivo.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] === pagina && positivo.saida.includes("✓ wait " + ALVO.conectado)) return true;
      }
      return false;
    };
    const concluir = async (estado = ESTADOS.CONECTADO, desteComputador = false) => {
      if (aInstalar && await conferirUrl(plugin) === false)
        return falha(`O endereço de «${nome}» é diferente do esperado. Confira-o nas configurações do plugin.`);
      if (aInstalar) registrar?.("Plugin instalado", nome);
      registrar?.("Conexão confirmada no ChatGPT", nome);
      return await pedirTeste(estado, desteComputador);
    };
    const noRetorno = (endereco) => typeof endereco === "string" && (endereco.includes("/connector/oauth_callback") || endereco.includes("/connector_platform_oauth_redirect"));
    // Uma sondagem só, do clique em diante («wait 2500» do motor + «tab list», sem tocar em página): o que aparecer primeiro.
    // - A autorização na PRÓPRIA aba, e só ela → o robô entra pelo computador e autoriza (caminho de sempre, abaixo).
    // - Nada na aba do robô em poucos segundos (o normal desde 12/12/2026: o ChatGPT abre a autorização numa aba NOVA, que a
    //   extensão 2.2.9 nem lista), ou a autorização só em outra aba → vigia: a pessoa autoriza lá e o robô consulta o site
    //   (`conexaoDoComputador`, ≤ 1 consulta a cada 2 voltas ≈ 5–6 s; o site aceita 20/min) até ~5 min, respeitando Parar.
    //   O robô continua sem tocar em aba que não é dele.
    let abaLogin = null, vigia = false, ciclos = 0, ciclosVigia = 0, limiteVigia = 0, site = siteAntes, viuNao = siteAntes === false;
    let loginNaAba = false;
    const maxCiclosVigia = Math.max(2, Math.ceil(esperaAutorizarMs / 2500));
    while (!abaLogin) {
      const abas = await rodar("aba_autorizacao", "wait 2500\ntab list");
      ciclos++;
      if (!abas.ok) {
        // Sem a pausa do motor: a volta não pode acelerar as consultas ao site.
        await conferirParada();
        await pausa(pausaMs);
        await conferirParada();
      }
      let lista = abas.ok ? abasDoFluxo(abas.saida, origemTcf) : [];
      let propria = abas.ok ? lista.find(a => a.id === abaFluxo)?.url ?? null : undefined;
      // A aba do robô fechou ou saiu do ChatGPT, dos logins e do nosso site: a mesma regra da retomada antes de cada lote.
      if (propria === null) throw abaPerdida;
      if (propria) loginNaAba = paginaDeLogin(propria);
      // O «tab list» abrevia o endereço («…»): aqui só a ORIGEM do nosso site escolhe a candidata;
      // o pedido de autorização inteiro (origem + redirect exatos) é conferido logo abaixo, com «get url».
      if (propria && propria === origemTcf) {
        motivoSite = "site_pendente";
        mensagemSite = permissaoPendente;
        propria = await esperarPermissao(abaFluxo, origemTcf, { tcf: true, viuOrigem: true });
        if (!propria) throw sitePendente;
        if (noChatGPT(propria)) {
          if (refezConexao) throw sitePendente;
          paginaRestaurada = propria;
        }
        // Reconfere as outras candidatas após a decisão, inclusive se tab list ainda abrevia a nossa.
        const atuais = await rodar("aba_autorizacao", "tab list");
        if (!atuais.ok) return pedirAutorizar;
        const candidatas = abasDoFluxo(atuais.saida, origemTcf);
        const nossa = candidatas.find(a => a.id === abaFluxo);
        if (!nossa) throw abaPerdida;
        if (nossa.url === origemTcf) nossa.url = propria;
        lista = candidatas;
        propria = nossa.url;
      }
      const autorizacoes = typeof origemTcf === "string" ? lista
        // Nunca uma aba do TCF que a pessoa já tinha aberta: só a do robô ou uma nascida deste Connect.
        .filter(a => a.url.startsWith(origemTcf + "/") && (a.id === abaFluxo || !antes.has(a.id))) : [];
      // O robô só entra e autoriza na PRÓPRIA aba, e só se ela for a única candidata.
      oauthPodeEstarEmCurso ||= lista.some(a => a.id !== abaFluxo && !antes.has(a.id) && noTcf(a));
      if (autorizacoes.length === 1 && autorizacoes[0].id === abaFluxo) { abaLogin = abaFluxo; break; }
      const soEmOutra = autorizacoes.length > 0 && !autorizacoes.some(a => a.id === abaFluxo);
      if (continuouEm !== null && propria && propria !== pagina) saiuDoDetalhe = true;
      const refazer = origemTcf && !refezConexao && !oauthPodeEstarEmCurso && propria === pagina &&
        (paginaRestaurada === pagina || (!saiuDoDetalhe && continuouEm !== null && Date.now() - continuouEm >= 25_000));
      // Poucos segundos sem nada na aba do robô (dez voltas depois do «Continuar», que abria a autorização nela).
      const horaDeVigiar = soEmOutra || ciclos >= (continuouEm !== null ? 10 : 2);
      if (vigiar && !vigia && horaDeVigiar) {
        vigia = true;
        limiteVigia = Date.now() + esperaAutorizarMs;
        await aviso?.({ estado: ESTADOS.PERMITIR, motivo: "autorizar_no_tcf", mensagem: "Na página do TCF Raio, confira o computador e clique em Autorizar se estiver correto. Vou aguardar aqui." });
        // O Chrome fica na frente (com o painel compacto) enquanto a vez é da pessoa, como no login.
        try { await frente?.(); } catch {}
      }
      if (vigia || refazer) {
        if (vigia) ciclosVigia++;
        const vezDeConsultar = !vigia || ciclosVigia % 2 === 1;
        if (vigiar && vezDeConsultar) {
          site = await consultarSite();
          if (site === false) viuNao = true;
        }
        // Retorno do ChatGPT na aba do robô: sair dele cedo aborta a troca do código. Espera a próxima volta.
        // Só com a aba do robô LIDA nesta volta e fora do retorno (uma sondagem que falhou não prova onde a aba está).
        if (typeof propria === "string" && !noRetorno(propria)) {
          if (site === true && viuNao) {
            // O site passou de «não» para «sim» depois do clique: a autorização terminou. Confere na página do plugin.
            // A aba pode ter entrado no retorno do ChatGPT depois da listagem: lê o endereço AGORA e, no retorno, espera a próxima volta.
            const agora = urlLida((await rodar("retorno_chatgpt", "get url")).saida);
            if (agora && !noRetorno(agora)) {
              if (await confirmarNoPlugin(2, 30000)) return await concluir();
              return pendenciaTransitoria(`O TCF recebeu a autorização. Falta o ChatGPT mostrar «${nome}» conectado.`);
            }
          }
          // «Sim» que já valia antes do clique, ou site sem resposta: a marca do plugin só diz que o ChatGPT ligou a ALGUM
          // computador (a pessoa pode ter escolhido outro na aba dela). Sem a passagem de «não» para «sim» deste computador,
          // o robô não declara conectado: o prazo esgota e o «Tentar de novo» confere pelo caminho de sempre (revisão Astra).
        }
        if (refazer && vezDeConsultar && !(site === true && viuNao)) {
          if (!vigia) await andamento("Conferindo onde a conexão parou.");
          const visivel = await observarConexao("conferir_antes_de_refazer", "", 1000);
          // «Primary» só diz que o ChatGPT ligou a ALGUM computador: não refaz nem declara nada; a vigia espera o
          // «não»→«sim» deste computador (revisão Sol, 13/12).
          // Nem o «sim» do site basta aqui: ele pode ser de antes do clique (outra conta do ChatGPT já ligada a este computador).
          if (visivel === "conectado") {
            oauthPodeEstarEmCurso = true;
            continue;
          }
          // O diálogo pode encobrir Conectar. Nesse caso releia a URL: a lista pode estar atrasada.
          let noDetalhe = visivel === "conectar";
          if (!noDetalhe) {
            const atual = await rodar("conferir_pagina_conexao", "get url");
            noDetalhe = atual.ok && urlLida(atual.saida) === pagina;
          }
          // Sem o retorno do «Permitir», só refaz com prova de que nada abriu: o diálogo «Continuar em…» segue na tela
          // (VM, 13/12). A extensão pode não listar a aba nova da autorização; com ela aberta, o diálogo já fechou.
          if (noDetalhe && paginaRestaurada !== pagina) {
            const parado = await rodar("continuar_parado", `wait ${continuar} --timeout 1000`);
            if (!parado.ok) { oauthPodeEstarEmCurso = true; continue; }
          }
          if (noDetalhe) {
            refezConexao = true;
            const estado = await observarConexao("recarregar_conexao", `goto ${pagina}\n`);
            if (estado === "conectado") { oauthPodeEstarEmCurso = true; continue; }
            if (estado !== "conectar") return await pendenciaConexao(dialogoAindaVisivel);
            let novo = await cliqueDeConexao("conectar", ALVO.conectar, paginaRestaurada === pagina);
            if (novo.desabilitado) novo = await conectarEmAbaNova();
            if (novo.observar) continue;
            if (novo.mcpDiferente) return { estado: ESTADOS.PENDENTE, mensagem: `O endereço de «${nome}» é diferente do esperado. Confira-o nas configurações do plugin.`, passos };
            if (!novo.ok) return await naoContinuou();
            ciclos = 0;
            continuouEm = null;
            if (!novo.sitePermitido && !(await procurarContinuar(3000))) return await naoContinuou();
            continue;
          }
        }
        if (vigia && (Date.now() >= limiteVigia || ciclosVigia >= maxCiclosVigia)) {
          if (loginNaAba) throw loginPendente;
          // A extensão pode omitir a aba de autorização. Só o diálogo ainda visível no detalhe
          // confirmado, sem sinal anterior de OAuth, permite recomeçar o pedido.
          if (propria === pagina && !oauthPodeEstarEmCurso && !saiuDoDetalhe) {
            return await avaliarRepeticao(autorizarAMao(true), dialogoAindaVisivel);
          }
          return autorizarAMao(true);
        }
      }
      if (!vigiar && horaDeVigiar) return autorizacoes.length > 1 ? pedirAutorizar : autorizarAMao();
      if (continuouEm === null && ciclos <= 10 && noChatGPT(propria) && !(await procurarContinuar(1000))) return await naoContinuou();
    }
    if (typeof entrarPeloComputador !== "function") return pedirAutorizar;
    // No mesmo lote da leitura, a página do nosso site passa a marcar o clique da pessoa (ver vigiarAutorizar).
    const corridaVigia = Date.now().toString(36) + Math.random().toString(36).slice(2);
    const evalVigia = `\neval ${aspas(vigiarAutorizar(origemTcf, corridaVigia))}`;
    const lida = await rodar("ler_login", `tab select ${abaLogin}\nget url${evalVigia}`);
    const urlLogin = lida.ok ? lida.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] : null;
    const authorize = autorizacaoDoChatGPT(urlLogin, origemTcf);
    // A pessoa clicou em «Autorizar» antes do robô (dono na VM, 13/12, duas vezes: antes da leitura e entre a leitura e o
    // link do computador). O robô cede a vez: não navega nem clica; espera a volta ao ChatGPT sem sair cedo do retorno e só
    // conclui com a passagem de «não» para «sim» DESTE computador mais a marca positiva na página do plugin.
    const pessoaAutorizou = async (urlConhecida) => {
      if (!viuNao) return pedirAutorizar;
      await andamento("Aguardando o ChatGPT receber a autorização.");
      let onde = urlConhecida;
      if (!onde || !noChatGPT(onde)) {
        // Ainda no nosso site: a volta ao ChatGPT está a caminho (navegar agora cortaria a entrega do código).
        await rodar("retorno_chatgpt", "wait --url **chatgpt.com/** --timeout 20000");
        const chegou = await rodar("retorno_chatgpt", "get url");
        onde = chegou.ok && urlLida(chegou.saida);
      }
      if (onde && noRetorno(onde)) {
        const retorno = await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
        if (!retorno.ok) await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
        const posicao = await rodar("retorno_chatgpt", "get url");
        onde = posicao.ok && urlLida(posicao.saida);
      }
      let ganhou = false;
      for (let vez = 0; vez < 3 && !ganhou; vez++) {
        if (vez) await pausa(pausaMs);
        ganhou = await consultarSite() === true;
      }
      if (onde && noChatGPT(onde) && !noRetorno(onde) && ganhou) {
        if (await confirmarNoPlugin(2, 30000)) return await concluir();
        return pendenciaTransitoria(`O TCF recebeu a autorização. Falta o ChatGPT mostrar «${nome}» conectado.`);
      }
      return pendenciaTransitoria("O ChatGPT ainda está concluindo. Aguarde e clique em Tentar de novo.");
    };
    if (!authorize) return urlLogin && noChatGPT(urlLogin) ? await pessoaAutorizou(urlLogin) : pedirAutorizar;
    // Daqui até o robô navegar passam vários segundos (link do computador + releitura): o clique da pessoa fica marcado na página.
    // Só o RETORNO do último eval do lote vale (a linha seguinte ao recibo): o endereço lido pode conter qualquer texto.
    const cedeu = (r) => {
      const linhas = String(r?.saida ?? "").split("\n");
      const recibo = linhas.findLastIndex(l => l.startsWith("✓ eval "));
      return recibo >= 0 && /^"?tcf-cedeu"?$/.test((linhas[recibo + 1] ?? "").trim());
    };
    if (cedeu(lida)) return await pessoaAutorizou(null);
    abaAutorizacao = abaLogin;

    // 6. Entrar pelo computador e autorizar (o link é do programa, nunca da página).
    registrar?.("Página de autorização aberta", "TCF Raio");
    if (!(await seguir(total, "autorizar"))) return parado();
    await andamento("Entrando no TCF Raio por este computador para autorizar a conexão.");
    let link;
    try {
      link = await entrarPeloComputador(authorize);
    } catch {
      link = null;
    }
    if (typeof link !== "string" || !/^https:\/\/[^\s"]+$/.test(link))
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Não confirmei a entrada deste computador. Tente de novo.", passos };
    // A leitura do endereço foi feita antes (e, no modo guiado, a pessoa pode ter demorado a
    // avançar): a aba é conferida DE NOVO agora, e o link do computador só é entregue se ela ainda
    // está no nosso site, no mesmo pedido de autorização.
    // A releitura reinstala o vigia (documento novo depois do login da pessoa, ou retomada sem o primeiro eval).
    const relida = await rodar("conferir_login", `tab select ${abaLogin}\nget url${evalVigia}`);
    if (cedeu(relida)) return await pessoaAutorizou(null);
    const urlAgora = relida.ok ? relida.saida.match(/✓ get url[^\n]*\n\s*(https:\/\/\S+)/)?.[1] : null;
    if (autorizacaoDoChatGPT(urlAgora, origemTcf) !== authorize) {
      if (urlAgora && noChatGPT(urlAgora)) return await pessoaAutorizou(urlAgora);
      return { estado: ESTADOS.AUTORIZAR, mensagem: "Não confirmei a entrada deste computador. Tente de novo.", passos };
    }
    const prontoParaAutorizar = await rodar(
      "esperar_autorizar",
      // O site só aceita o link do computador numa navegação que não venha de outro site nem de uma
      // extensão (Sec-Fetch-Site). A aba já está no NOSSO site (conferido acima pelo endereço lido do
      // motor): a própria página navega para o link, e a navegação sai como «same-origin».
      `tab show ${abaLogin}\neval ${aspas("() => { let h = window.__tcfHumano === " + JSON.stringify(corridaVigia) + "; try { const v = JSON.parse(sessionStorage.getItem('__tcfVigia') || 'null'); if (v && v.r === " + JSON.stringify(corridaVigia) + " && v.h === true) h = true; } catch (e) {} if (h || location.href !== " + JSON.stringify(urlAgora) + ") return 'tcf-' + 'cedeu'; location.assign(" + JSON.stringify(link) + "); return 1; }")}\nwait ${ALVO.autorizar} --timeout 20000`,
    );
    // A pessoa clicou antes (ou a página já saiu do pedido): o robô não navegou; segue pela volta ao ChatGPT.
    if (cedeu(prontoParaAutorizar)) return await pessoaAutorizou(null);
    if (!prontoParaAutorizar.ok) {
      // O clique da pessoa na página antiga pode vencer a navegação do robô (VM, 13/12, E2): a aba já voltou ao ChatGPT e o
      // botão «Autorizar» nunca aparece. Mesmo caminho de quando o robô cede; nada de mensagem de falha com o plugin conectado.
      const aposEspera = await rodar("retorno_chatgpt", "get url");
      const ondeFicou = aposEspera.ok && urlLida(aposEspera.saida);
      if (ondeFicou && noChatGPT(ondeFicou)) return await pessoaAutorizou(ondeFicou);
      // Navegador logado no site em OUTRA conta: o site pergunta antes de trocar, e essa escolha é
      // da pessoa (o robô não clica). Sem este aviso ela procurava um «Autorizar» que não existe
      // (notebook do dono, 07/12/2026).
      const troca = await rodar("trocar_conta", `wait ${ALVO.trocarConta} --timeout 1500`);
      return {
        estado: ESTADOS.AUTORIZAR,
        mensagem: troca.ok && troca.saida.includes("✓ wait " + ALVO.trocarConta)
          ? "Há outra conta aberta no TCF. Se quiser usar a conta deste computador, clique em Trocar de conta e depois em Autorizar."
          : "A página de autorização ainda não apareceu. Tente de novo.",
        passos,
      };
    }
    // A espera pode durar segundos. Parar nesse intervalo precisa impedir o clique.
    await conferirParada();
    await andamento("Aguardando o ChatGPT concluir a autorização.");
    const autorizou = await rodarUmaVez("autorizar", `click ${ALVO.autorizar}\nwait --url **chatgpt.com/** --timeout 20000`);
    const erroAutorizar = autorizou.saida.match(/^✗[^\n]*/m)?.[0] ?? autorizou.saida.split("\n")[0];
    if (!autorizou.ok && !/timeout|timed out|Input\.dispatchMouseEvent/i.test(erroAutorizar) && !passageira.test(erroAutorizar)
        && !erroAutorizar.includes(": click " + ALVO.autorizar))
      return { estado: ESTADOS.PENDENTE, mensagem: "Ainda não confirmei a autorização. Clique em Tentar de novo para conferir.", passos };
    // Teste real (01/12/2026): chegar a chatgpt.com/connector/oauth_callback NÃO é estar conectado.
    // Sair dessa página cedo aborta a troca do código e o plugin continua pedindo «Connect».
    // Primeiro espera, sem navegar, o ChatGPT sair do retorno; depois exige a marca positiva na página do plugin.
    esperaRetornoAposFalha = !autorizou.ok && erroAutorizar.includes(": click " + ALVO.autorizar);
    const retorno = await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
    if (!retorno.ok) await rodar("retorno_chatgpt", `wait ${ALVO.conectado} --timeout 30000`);
    esperaRetornoAposFalha = false;
    // Um callback visível pode estar trocando o código. Após um clique de resultado
    // incerto, só sai dele se este computador ganhou uma conexão que antes não existia.
    const posicao = await rodar("retorno_chatgpt", "get url");
    const onde = posicao.ok && urlLida(posicao.saida);
    if (!onde || (noRetorno(onde) && (autorizou.ok || siteAntes !== false || await consultarSite() !== true)))
      return pendenciaTransitoria("O ChatGPT ainda está concluindo. Aguarde e clique em Tentar de novo.");
    if (!(await confirmarNoPlugin(2, 30000)))
      return pendenciaTransitoria("O ChatGPT ainda não mostrou o plugin conectado. Clique em Tentar de novo.");
    if (recomecouEmAbaNova && !(viuNao && await consultarSite() === true))
      return { estado: ESTADOS.PENDENTE, mensagem: "O ChatGPT mostra a conexão. Ainda falta confirmar este computador.", passos };
    return await concluir();
  } catch (erro) {
    if (erro === repeticaoRecusada) return { ...primeiraTentativa, repetivel: false, passos };
    if (erro === controleRecusado || erro === retornoRecusado) {
      const resultado = { estado: ESTADOS.PENDENTE, repetivel: false, motivo: "controle_recusado", acao: "manual", mensagem: "O robô parou nesta página. Abra Fazer manualmente para continuar.", passos };
      if (erro !== retornoRecusado) return resultado;
      // g1: o despacho de Autorizar falhou e o ChatGPT recusou o controle no retorno.
      // A última lista do diário ainda estava no TCF. Só a URL atual da aba do robô vale.
      return await avaliarRepeticao(resultado, endereco => {
        if (!noChatGPT(endereco)) return false;
        const url = new URL(endereco);
        return REDIRECTS_CHATGPT.has(url.origin + url.pathname);
      });
    }
    if (erro === sitePendente) return { estado: ESTADOS.PENDENTE, motivo: motivoSite, acao: "tentar", mensagem: mensagemSite, passos };
    if (erro === abaPerdida) return { estado: ESTADOS.PENDENTE, motivo: "aba_perdida", mensagem: "Não consegui abrir a aba da configuração. Clique em Tentar de novo.", passos };
    if (erro === leituraTransitoria) return pendenciaTransitoria(mensagemLeitura);
    if (erro === leituraPendente) return { repetivel: false, estado: ESTADOS.PENDENTE, mensagem: mensagemLeitura, passos };
    if (erro === sessaoPendente) return { estado: ESTADOS.PENDENTE, motivo: variosNavegadores ? "varios_navegadores" : "sessao_perdida", acao: variosNavegadores ? "tentar" : "continuar", mensagem: mensagemSessao, passos };
    if (erro === interrompido) return parado();
    if (erro === loginPendente) return { estado: ESTADOS.PENDENTE, motivo: "prazo_login", mensagem: "Entre no ChatGPT e depois clique em Tentar de novo nesta janela.", passos };
    throw erro;
  } finally {
    await encerrarConfiguracao?.();
  }
}

// Um único pedido mantém a janela e o diário enquanto cada execução obtém a própria
// concessão e a própria aba. Só o alvo é lembrado; as provas de conexão são lidas de novo.
export async function configurarPedidoChatGPT({ modo = "automatico", maxRepeticoesAutomaticas = 1, prepararRepeticao, ...opcoes }) {
  const alvoDoPedido = {};
  const primeira = await configurarChatGPT(opcoes, { alvoDoPedido });
  if (modo !== "automatico" || !(maxRepeticoesAutomaticas >= 1) || primeira.repetivel !== true) return primeira;

  const parado = () => ({ estado: ESTADOS.PARADO, mensagem: MENSAGEM_PARADO, passos: primeira.passos });
  if (opcoes.seguir && !await opcoes.seguir()) return parado();
  await opcoes.aviso?.({ estado: "em_andamento", mensagem: "Vou conferir se posso retomar a configuração." });
  // A janela consulta o resultado a cada segundo. Deixa o aviso visível e o Parar disponível.
  const pausa = opcoes.pausa ?? (ms => new Promise(ok => setTimeout(ok, ms)));
  await pausa(2000);
  if (opcoes.seguir && !await opcoes.seguir()) return parado();
  const abaPresente = await alvoDoPedido.conferirAba();
  if (opcoes.seguir && !await opcoes.seguir()) return parado();
  if (!abaPresente) return { ...primeira, repetivel: false };
  await prepararRepeticao?.();
  await opcoes.aviso?.({ estado: "em_andamento", mensagem: "Retomando a configuração." });
  const segunda = await configurarChatGPT(opcoes, { alvoDoPedido, primeiraTentativa: primeira });
  return { ...segunda, passos: [...primeira.passos, ...segunda.passos] };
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
export const MENSAGEM_REINICIOU = "O TCF Raio reiniciou. Clique em Continuar para conferir onde parou.";

function acaoDoResultado(estado) {
  if (estado === ESTADOS.PARADO) return "continuar";
  if (estado === ESTADOS.ESCOLHER_CONEXAO) return "escolher";
  if ([ESTADOS.CONECTADO, ESTADOS.JA_EXISTE].includes(estado)) return "testar";
  return "tentar";
}

export function quemFicaNaFrente(final) {
  return final?.estado === ESTADOS.ENTRAR ? "navegador" : "janela";
}

export function vigiarConfiguradorChatGPT({
  statePath,
  versaoPrograma,
  bridge,
  permissions = async () => FULL,
  mcpUrl = MCP_URL,
  entrarPeloComputador,
  conexaoDoComputador,
  origemTcf,
  nome,
  icone = iconePadrao(),
  // A tela de quem trabalha fica na frente: o navegador enquanto o robô configura, a janela do
  // TCF Raio quando ele termina (ou precisa da pessoa).
  antes = () => {},
  frente = () => {},
  aoPedirLogin = () => {},
  depois = () => {},
  abrir = ({ publicKey, abertura } = {}) => camada.abrirNavegadorTcf?.({ extensao: extensaoPadrao(), pagina: PAGINA_INICIAL, publicKey, abertura }) ?? false,
  aoAbrir = () => {},
  aoMostrarAba = () => {},
  esperaMs,
  // O automático consulta Parar entre lotes; o guiado também espera Avançar.
  maxRepeticoesAutomaticas,
  esperaAvancoMs = 600_000,
  avancoPollMs = 500,
  intervalMs = 1000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  sistema: camada = sistema,
  // A ponte é só do robô (files.mjs): termina junto com cada pedido, para nenhuma sessão dele ficar
  // aberta no componente (um arrasto de aba para o grupo iria para ela, não para o ChatGPT).
  fecharPonteNoFim = false,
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
    return closed ? "parar" : "prazo";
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
    let substituirConexao = false, manterConexao = false;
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
      try { substituirConexao = JSON.parse(raw)?.substituirConexao === true; } catch {}
      try { manterConexao = JSON.parse(raw)?.manterConexao === true; } catch {}
      try { const dado = JSON.parse(raw); if (Number.isFinite(dado.inicio) && dado.inicio > 0 && dado.inicio <= inicio) inicio = dado.inicio; } catch {}
      if (running) {
        const ocupado = {
          id, inicio, versao: versaoPrograma,
          estado: ESTADOS.FALHOU,
          motivo: "ocupado", acao: "continuar", mensagem: "A configuração já está em andamento. Aguarde.",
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
      let antesChamado = false;
      let depoisChamado = false;
      try {
        // Recibo antes de qualquer espera (permissões, daemon, abertura ou ícone).
        await gravarJsonAtomico(resultadoFile, { id, inicio, versao: versaoPrograma, estado: "em_andamento", mensagem: "Conferindo a extensão neste navegador.", data: new Date().toISOString() }, camada);
        const rules = await permissions();
        if (rules.ilegivel || !rules.navegador) {
          const recusado = {
            id, inicio, versao: versaoPrograma,
            estado: ESTADOS.FALHOU,
            motivo: "permissao_local", acao: "tentar", mensagem: rules.ilegivel ? "Não consegui ler as permissões deste computador." : "Abra Navegador nas configurações do TCF e confira a permissão.",
            data: new Date().toISOString(),
          };
          await gravarJsonAtomico(resultadoFile, recusado, camada);
          return recusado;
        }
        try {
          antesChamado = true;
          await antes();
        } catch {}
        // Os dois modos publicam a etapa atual e as concluídas; só o guiado espera Avançar.
        const guiado = modo === "guiado";
        const feitas = [];
        let atual = null, prazoGuiado = false;
        const contexto = () => (atual ? { etapa: atual.etapa, total: atual.total, titulo: atual.titulo, feitas: [...feitas] } : { feitas: [...feitas] });
        const gravarAviso = (dados) => gravarJsonAtomico(resultadoFile, { id, inicio, versao: versaoPrograma, ...dados, data: new Date().toISOString() }, camada).catch(() => false);
        const guia = async ({ etapa, total, titulo, mensagem }) => {
          atual = null;
          if (closed || parou) return "parar";
          if (guiado) {
            await gravarAviso({ estado: "aguardando_avanco", etapa, total, titulo, mensagem, feitas: [...feitas] });
            const resposta = await esperarAvanco(id, etapa);
            prazoGuiado = resposta === "prazo";
            if (resposta !== "avancar" || closed) return "parar";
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
          if (closed || (!parou && (await lerAvanco(id, null)) === "parar")) parou = true;
          if (parou) await encerrarAtiva(true);
          return !parou;
        };
        // O endereço vem do programa (o relay do vínculo), nunca da página.
        const diario = [], marcosNavegador = [];
        const marcar = etapa => marcosNavegador.push({ etapa, em: new Date().toISOString() });
        const copia = await copiarIcone(icone);
        let conexaoAnterior;
        try { conexaoAnterior = JSON.parse(await readFile(join(statePath, RESULTADO_CONECTAR_NAVEGADOR), "utf8")); } catch {}
        // Síncrona para conferir o arquivo depois das esperas da ponte e imediatamente antes do envio.
        const paradaNoDespacho = () => {
          if (closed || parou) return true;
          try {
            const dado = JSON.parse(readFileSync(avancoFile, "utf8"));
            return dado?.id === id && dado.parar === true;
          } catch (erro) { return erro.code !== "ENOENT"; }
        };
        const antesDeEnviar = () => {
          if (paradaNoDespacho()) {
            parou = true;
            throw new ToolError(MENSAGEM_PARADO);
          }
        };
        const executarNaPonte = async (comandos, conferir) => {
          const before = conferir ? async () => {
            await checkBrowserPermission();
            await conferir();
          } : checkBrowserPermission;
          const r = await bridge.call(comandos, { before, antesDeEnviar, ...(concessao.taskId ? { configuracao: concessao.taskId } : {}) });
          return { ...r, saida: r?.saida ?? r?.texto ?? "" };
        };
        const resultado = await configurarPedidoChatGPT({
          modo, maxRepeticoesAutomaticas,
          prepararRepeticao: async () => {
            atual = null;
            // No modo loja não há concessão temporária para encerrar o cliente do motor.
            // A ponte exclusiva do robô também recomeça, como no botão da janela.
            if (fecharPonteNoFim) await bridge.close?.();
          },
          abrirNosPessoais: true,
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
          garantirNavegador: (opcoes, aoPedirPermissao) => conectarNavegador({
            marcar, exigirProva: opcoes?.exigirProva,
            // A pessoa conectou pelo Chrome dela (extensão da loja): o robô não abre outro navegador.
            // Se a extensão sumiu, ele não reabre a loja sozinho: a pessoa volta ao passo 1.
            ...opcoesDoModoNoRobo(conexaoAnterior),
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
            aviso: dados => {
              if (dados.estado === ESTADOS.PERMITIR) aoPedirPermissao();
              return gravarAviso({ ...dados, ...contexto() });
            },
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
          conexaoDoComputador,
          substituirConexao,
          manterConexao,
          origemTcf,
          aviso: async (parcial) => {
            const gravado = await gravarAviso({ ...parcial, ...contexto() });
            if (gravado !== false && parcial.estado === ESTADOS.ENTRAR) {
              try { await aoPedirLogin(); } catch {}
            }
          },
          registrar: (titulo, mensagem) => {
            feitas.push({ titulo, mensagem });
            if (feitas.length > 9) feitas.shift();
          },
          guia, seguir, frente, aoMostrarAba, pausa: dormir,
          ...(nome !== undefined ? { nome } : {}),
          executar: executarNaPonte,
          executarComConferencia: executarNaPonte,
          paradaNoDespacho,
        }).finally(() => (copia.pasta ? rm(copia.pasta, { recursive: true, force: true }).catch(() => {}) : undefined));
        const final = {
          id, versao: versaoPrograma,
          inicio,
          estado: resultado.estado,
          motivo: prazoGuiado ? "prazo_guiado" : resultado.motivo ?? resultado.estado,
          acao: resultado.acao ?? acaoDoResultado(resultado.estado),
          mensagem: prazoGuiado ? "O tempo de espera terminou. Clique em Continuar." : resultado.mensagem,
          passos: resultado.passos,
          marcosNavegador,
          ...(resultado.abrirNavegador === true ? { abrirNavegador: true } : {}),
          feitas: [...feitas],
          data: new Date().toISOString(),
        };
        await gravarJsonAtomico(resultadoFile, final, camada);
        // O diário local guarda os tempos e os tipos dos comandos da receita.
        await gravarJsonAtomico(join(statePath, DIARIO_CONFIGURAR_CHATGPT), { id, estado: final.estado, data: final.data, passos: diario }, camada).catch(() => {});
        try {
          depoisChamado = true;
          await depois(final);
        } catch {}
        return final;
      } finally {
        clearInterval(vigiaParada);
        await vigiaAtiva.catch(() => {});
        if (antesChamado && !depoisChamado) {
          try { await depois({ estado: ESTADOS.FALHOU }); } catch {}
        }
        try { await encerrarAtiva(); }
        finally {
          encerrarAtiva = async () => {};
          if (fecharPonteNoFim) await bridge.close?.().catch(() => {});
          running = false;
        }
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
      inicio: atual.inicio, versao: atual.versao,
      estado: ESTADOS.PARADO,
      motivo: "reinicio", acao: "continuar", mensagem: MENSAGEM_REINICIOU,
      data: atual.data,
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
// extensão responder. Só então a janela libera «Continuar».
export const PEDIDO_CONECTAR_NAVEGADOR = "conectar-navegador";
export const RESULTADO_CONECTAR_NAVEGADOR = "conectar-navegador.resultado.json";
// O ID vem da chave pública gravada no manifest da extensão (o componente só aceita este).
export const EXTENSAO_ID = "nicccmpangfcagmlkehhekcbiekppejg";
// O navegador do TCF Raio abre no ChatGPT (é lá que a pessoa entra na conta dela). A aba do
// Permitir quem abre é a própria extensão: aberta por fora, o Chromium bloqueia a página dela.
export const PAGINA_INICIAL = "https://chatgpt.com/";
export const SEM_NAVEGADOR = "sem_navegador";
// «loja»: a pessoa escolheu usar o PRÓPRIO Chrome com a extensão da Chrome Web Store. O programa não
// abre o navegador do TCF Raio: abre a página da extensão, espera ela se ligar e segue pelo código de
// Permitir, que é a autorização da pessoa.
export const MODO_LOJA = "loja";
// Linux e Mac não trazem navegador próprio no pacote: o do TCF Raio só abre com um Chromium do
// sistema, e sem ele vale a extensão da loja já ligada no Chrome da pessoa (com o Permitir dela).
// No Windows o navegador vem com o programa, e a falta dele é defeito de instalação.
export const semNavegadorProprio = (plataforma) => plataforma === "linux" || plataforma === "mac";
export const MENSAGEM_VARIOS_LOJA = MENSAGEM_VARIOS_NAVEGADORES;
export const MENSAGEM_INSTALAR_EXTENSAO = "Na loja, confira o nome «TCF Raio Navegador» e clique em Usar no Chrome.";
export const MENSAGEM_INSTALAR_SEM_CHROME = "Procure «TCF Raio Navegador» na loja do navegador padrão. Se preferir o navegador separado do TCF Raio, clique em Cancelar.";
// Linux sem o Google Chrome: a loja abre no navegador padrão (quase sempre o Firefox, que não instala
// extensão do Chrome). A mensagem diz o que instalar, em vez de mandar procurar numa loja que não serve.
export const MENSAGEM_INSTALAR_SEM_CHROME_LINUX = "Não encontrei o Google Chrome neste computador. Instale o Google Chrome (google.com/chrome), abra-o uma vez e clique de novo. Se o seu navegador for Chromium, Brave ou Edge, instale nele a extensão «TCF Raio Navegador».";
export const MENSAGEM_PROPRIO_ABERTO = "O navegador do TCF Raio está aberto. Feche esse navegador e clique de novo para usar o seu Chrome.";
// Pedido da janela para desistir da espera (a instalação pela loja pode levar minutos).
export const CANCELAR_CONECTAR_NAVEGADOR = "conectar-navegador.cancelar";
export const MENSAGEM_SEM_EXTENSAO = "Não encontrei a extensão TCF Raio no seu Chrome. Instale a extensão, deixe o Chrome aberto e clique de novo.";
// Pedido da janela («Vincular computador»): o agente abre o navegador na confirmação do vínculo.
export const PEDIDO_VINCULAR = "vincular-pela-janela";
export const PEDIDO_LIGAR_COMPUTADOR = "ligar-computador-pela-janela";
// Marca de que o dono já passou pelos «Primeiros passos» (a janela volta a abrir em Geral).
export const PRIMEIROS_PASSOS_FEITOS = "primeiros-passos-feitos";

/**
 * Como o robô do passo 2 garante o navegador, conforme a conexão do passo 1. Só um resultado
 * CONECTADO pela loja conta (tentativa que falhou não prende o robô nesse modo): ele não abre o
 * navegador do TCF Raio, espera pouco pela extensão e nunca reabre a loja sozinho.
 */
export function opcoesDoModoNoRobo(conexaoAnterior) {
  return conexaoAnterior?.estado === ESTADOS.CONECTADO && conexaoAnterior.modo === MODO_LOJA
    ? { modo: MODO_LOJA, lojaMs: 20_000, lojaAntesMs: Infinity } : {};
}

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
  plataforma = sistema.nome,
  // "loja": usa a extensão da Chrome Web Store no Chrome da pessoa (ver MODO_LOJA).
  modo,
  // Abre a página da extensão na loja, no Chrome da pessoa. Só é chamada no modo loja.
  abrirLoja,
  // Verifica no disco se a extensão da loja está no Chrome da pessoa (false abre a loja na hora).
  extensaoInstalada,
  // Prazo para a extensão instalada pela loja se conectar.
  lojaMs = 600_000,
  // Uma extensão já instalada se liga ao componente em instantes, mas com o componente recém-iniciado
  // pode levar mais (tcf-linux, 08/12/2026: passou de 3 s e a loja abriu à toa). Só depois disso a loja abre.
  // 15 s: a extensão já instalada leva ~7 s para se ligar (notebook do dono); com 8 s a loja abria à toa.
  lojaAntesMs = 15000,
}) {
  const pelaLoja = modo === MODO_LOJA;
  let limite = agora() + (pelaLoja && !exigirProva ? lojaMs : esperaMs);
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
  const pronto = { estado: ESTADOS.CONECTADO, mensagem: pelaLoja ? "Chrome conectado. A configuração do ChatGPT vai começar." : "Navegador conectado ao TCF Raio.", ...(pelaLoja ? { modo: MODO_LOJA } : {}) };
  await aviso?.({ estado: "em_andamento", mensagem: pelaLoja ? "Procurando a extensão TCF Raio no seu Chrome…" : "Abrindo o navegador do TCF Raio…" });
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
  const varios = { estado: ESTADOS.PENDENTE, mensagem: pelaLoja ? MENSAGEM_VARIOS_LOJA : MENSAGEM_VARIOS_NAVEGADORES };
  inicial = await consultar();
  if (inicial?.conexoes > 1) return varios;
  let publicKey = typeof inicial?.publicKey === "string" ? inicial.publicKey : undefined;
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
  let manual = false;
  let aberto;
  try {
    // No modo loja o navegador do TCF Raio nunca é aberto: dois navegadores com a extensão se
    // atrapalham, e a pessoa escolheu o dela.
    aberto = pelaLoja ? false : await abrir({ publicKey, abertura: provaAbertura });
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
    if (!pelaLoja && fase && fase !== "pronto") {
      return {
        estado: SEM_NAVEGADOR,
        mensagem: fase === "falhou" ? "O navegador do TCF Raio não abriu: o download falhou. Tente baixar de novo pela janela do programa." : "O navegador do TCF Raio não abriu: ainda está baixando. Aguarde o download e tente de novo.",
      };
    }
    // Sem navegador próprio (no Linux ele depende de um Chromium do sistema), mas com UMA extensão
    // já ligada ao programa — o Chrome da pessoa com a extensão da loja: segue pelo código de
    // Permitir, que é a autorização da pessoa (notebook do dono, 07/12/2026: só Google Chrome).
    // Sem o modo loja isso só vale no Linux: no Windows o navegador próprio vem com o programa e a
    // falta dele é defeito de instalação, que não pode ser disfarçado por outra extensão respondendo.
    // No modo loja (escolha explícita da pessoa na tela) vale nos dois sistemas.
    // A primeira consulta pode ter acabado de subir o componente: a extensão do Chrome da pessoa
    // leva um ou dois segundos para se ligar a ele (tcf-linux, 07/12/2026: o 1º clique dizia que
    // não havia navegador e o 2º conectava).
    let ligada = await consultar();
    if (pelaLoja && !exigirProva) {
      // Sem a extensão no Chrome da pessoa, abre a loja na hora; instalada (ou na dúvida), espera até lojaAntesMs.
      let antesLojaMs = lojaAntesMs;
      if (!(ligada?.conexoes >= 1) && Number.isFinite(lojaAntesMs) && typeof extensaoInstalada === "function") {
        let instalada = null;
        try { instalada = await extensaoInstalada(); } catch { instalada = null; }
        if (instalada === false) antesLojaMs = 0;
      }
      // Extensão já instalada: liga-se sozinha em instantes. Sem ela, a página da loja abre no
      // Chrome da pessoa e o programa espera a instalação (a extensão nova se liga sozinha).
      let abriuLoja = false;
      for (let espera = 0; !(ligada?.conexoes >= 1) && agora() < limite; espera += 1000) {
        if (!(await seguir())) return parado;
        if (!abriuLoja && espera >= antesLojaMs) {
          abriuLoja = true;
          let destino;
          try { destino = await abrirLoja(); } catch { destino = false; }
          if (destino === false) return { estado: ESTADOS.FALHOU, modo: MODO_LOJA, motivo: "loja_indisponivel", acao: "reabrir_loja", mensagem: "A loja não abriu. Clique em Abrir a loja novamente." };
          if (plataforma === "mac" && destino?.chrome === false) {
            return { estado: SEM_NAVEGADOR, modo: MODO_LOJA, motivo: "chrome_ausente", acao: "manual",
              mensagem: "Não encontrei o Google Chrome. Para usar o Safari, clique em Configurar sem Chrome nesta janela. Para usar a extensão, instale e abra o Chrome e tente de novo." };
          }
          const foiChrome = destino?.chrome !== false;
          if (!foiChrome) pronto.mensagem = "Navegador conectado. A configuração do ChatGPT vai começar.";
          await aviso?.({ estado: "em_andamento", fase: "instalar", mensagem: foiChrome ? MENSAGEM_INSTALAR_EXTENSAO : plataforma === "linux" ? MENSAGEM_INSTALAR_SEM_CHROME_LINUX : MENSAGEM_INSTALAR_SEM_CHROME });
        }
        await pausa(1000);
        ligada = await consultar();
      }
      if (ligada?.conexoes > 1) return varios;
      if (ligada?.conexoes !== 1) return { estado: SEM_NAVEGADOR, modo: MODO_LOJA, ...(abriuLoja ? { acao: "reabrir_loja" } : {}), mensagem: MENSAGEM_SEM_EXTENSAO };
      // A única extensão ligada é a do navegador do TCF Raio (prova por arquivo): não é o Chrome da
      // pessoa. Dizer «conectado pela loja» aqui deixaria o robô sem saber reabrir esse navegador.
      if (Array.isArray(ligada.sessoes) && ligada.sessoes.some(s => s?.viaArquivo === true)) return { estado: ESTADOS.PENDENTE, mensagem: MENSAGEM_PROPRIO_ABERTO };
      // O componente pode ter subido depois da primeira consulta: a chave dele vem agora.
      if (!publicKey && typeof ligada.publicKey === "string") publicKey = ligada.publicKey;
      // O prazo do Permitir começa quando a extensão aparece, não quando a loja abriu.
      limite = agora() + esperaMs;
    } else for (let espera = 0; semNavegadorProprio(plataforma) && !exigirProva && !(ligada?.conexoes >= 1) && espera < 8000 && agora() < limite; espera += 1000) {
      if (!(await seguir())) return parado;
      await pausa(1000);
      ligada = await consultar();
    }
    if (ligada?.conexoes > 1) return varios;
    if ((semNavegadorProprio(plataforma) || pelaLoja) && ligada?.conexoes === 1 && !exigirProva) manual = true;
    else return {
      estado: SEM_NAVEGADOR,
      ...(pelaLoja ? { modo: MODO_LOJA } : {}),
      mensagem: pelaLoja
        // Só o navegador do TCF Raio dá a prova de abertura; no Chrome da pessoa vale o Permitir dela.
        ? "Confira se a extensão está instalada e ligada neste perfil do Chrome."
        : semNavegadorProprio(plataforma)
        ? "O navegador do TCF Raio não abriu: não achei o Chromium neste computador. Instale o Chromium, ou instale a extensão «TCF Raio Navegador» no seu Chrome (seção Navegador, botão Instalar a extensão), deixe o Chrome aberto e clique de novo."
        : "O navegador do TCF Raio não abriu: faltam arquivos do navegador ou da extensão. Instale novamente o TCF Raio e tente de novo.",
    };
  }
  if ((await consultar())?.conexoes > 1) return varios;
  // Renovar só serve para a conexão do navegador do TCF Raio refazer a prova da abertura. No caminho
  // manual (extensão da loja no Chrome da pessoa) não há prova: a renovação só derrubava a conexão,
  // e numa conexão esperando o Permitir trocava o código que a extensão já mostrava na aba dela
  // (VM, 08/12/2026: 538 888 na aba, outro código depois, e o programa só mostrava o segundo).
  if (publicKey && !manual) {
    marcar?.("renovacao_solicitada");
    await consultar({ renovarAntesDe: abertura });
  }
  await pausa(Math.max(0, Math.min(primeiraPausaMs, limite - agora())));
  const limiteAutomatico = manual ? 0 : exigirProva ? limite : Math.min(limite, abertura + automaticoMs);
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
  // O aviso de Permitir só sai quando o daemon diz que espera o clique ou quando há código: a
  // extensão com o auxiliar nativo se liga sem clique, e o aviso não pode piscar à toa.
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
    if (!(await seguir())) return parado;
    if (atual?.conexoes > 1) return varios;
    const unica = atual?.conexoesAtuais?.length === 1 ? atual.conexoesAtuais[0] : null;
    const semPendencia = atual?.conexoes === 1 && atual.publicKey === publicKey && atual.aguardandoPermitir === false &&
      unica && unica.id === antes?.conexoesAtuais?.[0]?.id && typeof unica.browserId === "string" &&
      Number.isFinite(unica.inicio) && (manual || unica.inicio > abertura) && unica.inicio <= agora();
    // No caminho manual a conexão conferida aqui (mesmo id e navegador) pode ter nascido antes do
    // clique: o instante gravado fica antes dela, para o robô retomar ESTA conexão e nenhuma outra.
    const aberturaEm = manual ? Math.min(abertura, unica?.inicio - 1) : abertura;
    if (r.ok && semPendencia) return { ...pronto, sessao: unica, publicKey, aberturaEm };
    const codigo = !r.ok && /Click Allow|Permitir|Allow\b/i.test(r.saida) ? r.saida.match(/\b(\d{3} \d{3})\b/)?.[1] : undefined;
    if (codigo && codigo !== codigoNaFrente) {
      codigoNaFrente = codigo;
      try {
        if (Number.isSafeInteger(aberto?.pid)) frente?.(aberto.pid);
      } catch {}
    }
    if (codigo || antes?.aguardandoPermitir === true || atual?.aguardandoPermitir === true) await aviso?.({
      estado: ESTADOS.PERMITIR,
      motivo: "pareamento", mensagem: avisoCodigo(codigo),
      ...(codigo ? { codigo } : {}),
    });
    await pausa(Math.max(0, Math.min(pausaMs, limite - agora())));
  }
  return { estado: ESTADOS.FALHOU, ...(pelaLoja ? { modo: MODO_LOJA } : {}), mensagem: "O navegador não confirmou a conexão a tempo. Confira se o código ainda está visível e tente de novo." };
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
  // Modo loja: a página da extensão abre no Chrome da pessoa (endereço fixo do programa, nunca da tela).
  abrirLoja = () => camada.nome === "mac" ? camada.abrirNoChrome(extensionUrl(), { exigirChrome: true })
    : (camada.abrirNoChrome ?? camada.abrirEndereco)(extensionUrl()),
  // O id sai do endereço da loja que o programa abre; a camada do sistema não conhece o endereço.
  extensaoInstalada = () => camada.extensaoChromeInstalada?.({ id: (() => { try { return new URL(extensionUrl()).pathname.match(/\/([a-p]{32})(?:\/|$)/)?.[1] ?? null; } catch { return null; } })() }),
  lojaMs,
  lojaAntesMs,
}) {
  const pedidoFile = join(statePath, PEDIDO_CONECTAR_NAVEGADOR);
  const resultadoFile = join(statePath, RESULTADO_CONECTAR_NAVEGADOR);
  let taking = false,
    running = false,
    closed = false;
  const pending = new Set();
  const gravar = (dados) => gravarJsonAtomico(resultadoFile, { ...dados, data: new Date().toISOString() }, camada);
  const cancelarFile = join(statePath, CANCELAR_CONECTAR_NAVEGADOR);
  // A janela pede para desistir DESTE pedido (mesmo id): a espera para na consulta seguinte.
  const cancelado = async (id) => {
    try { return JSON.parse(await readFile(cancelarFile, "utf8"))?.id === id; } catch { return false; }
  };

  async function check() {
    if (closed || taking) return null;
    taking = true;
    let id = null, modo;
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
      // Só o valor conhecido passa; qualquer outra coisa é o caminho de sempre.
      try { if (JSON.parse(raw)?.modo === MODO_LOJA) modo = MODO_LOJA; } catch {}
      if (running) {
        // Outro pedido no meio da espera (outra janela): responde a ele, sem deixá-lo no vazio.
        const ocupado = { id, estado: ESTADOS.FALHOU, mensagem: "O TCF Raio já está conectando o navegador. Aguarde terminar e tente de novo." };
        await gravar(ocupado);
        return ocupado;
      }
      running = true;
      // Um cancelamento antigo (de outro pedido) não vale para este.
      await rm(cancelarFile, { force: true }).catch(() => {});
    } finally {
      taking = false;
    }
    const work = (async () => {
      try {
        const rules = await permissions();
        let final;
        if (rules.ilegivel || !rules.navegador) final = { estado: ESTADOS.FALHOU, mensagem: rules.ilegivel ? "Não consegui ler as permissões deste computador." : "Abra Navegador nas configurações do TCF e confira a permissão." };
        else
          final = await conectarNavegador({
            plataforma: camada.nome,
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
            seguir: async () => !closed && !(await cancelado(id)),
            ...(modo ? { modo, abrirLoja: async () => (closed ? undefined : abrirLoja()), extensaoInstalada } : {}),
            ...(lojaMs !== undefined ? { lojaMs } : {}),
            ...(lojaAntesMs !== undefined ? { lojaAntesMs } : {}),
            ...(esperaMs !== undefined ? { esperaMs } : {}),
            ...(pausaMs !== undefined ? { pausaMs } : {}),
          });
        if (final?.estado === ESTADOS.PARADO) final = { ...final, mensagem: "Conexão cancelada. Para recomeçar, escolha o navegador nesta janela." };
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
