import { randomBytes } from "node:crypto";
import { sistema } from "./sistema/index.mjs";
import { extensionUrl } from "../../packages/protocol/conexao.mjs";
import { conferenciaNavegador, conferirPrimeiroVinculo } from "./conferencia-navegador.mjs";
export const ESTADOS = Object.freeze({
  PENDENTE: "pendente",
  CONECTADO: "conectado",
  // Intermediário (a tela continua consultando): a extensão espera o Permitir da pessoa.
  PERMITIR: "aguardando_permitir",
  FALHOU: "falhou",
  // A pessoa clicou em Parar (ou o modo guiado esgotou o prazo).
  PARADO: "parado",
});

const REABRIR_NAVEGADOR = "Feche as janelas do navegador do TCF Raio e clique em Tentar de novo para reabri-lo.";
export const MENSAGEM_VARIOS_NAVEGADORES = "Deixe aberto só o navegador escolhido para o TCF Raio e tente de novo.";

export const MENSAGEM_PARADO = "Conexão do navegador interrompida. Você pode tentar novamente em Navegador.";

const avisoCodigo = codigo => codigo
  ? "Compare " + codigo + " com o código da extensão. Se forem iguais, clique em «Sim, é o meu computador». Se forem diferentes, cancele."
  : "Aguarde o código aparecer no navegador e nesta janela.";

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
// A presença em disco é só uma pista para a mensagem, nunca prova da sessão.
function detectorDaLoja(camada) {
  return () => {
    const id = new URL(extensionUrl()).pathname.match(/\/([a-p]{32})(?:\/|$)/)?.[1];
    return id ? camada.extensaoChromeInstalada?.({ id }) : null;
  };
}

/**
 * Como o robô do passo 2 garante o navegador, conforme a conexão do passo 1. Só um resultado
 * CONECTADO pela loja conta (tentativa que falhou não prende o robô nesse modo): ele não abre o
 * navegador do TCF Raio, espera pouco pela extensão e nunca reabre a loja sozinho.
 */
export function opcoesDoModoNoRobo(conexaoAnterior) {
  return conexaoAnterior?.estado === ESTADOS.CONECTADO && conexaoAnterior.modo === MODO_LOJA
    ? { modo: MODO_LOJA, lojaMs: 20_000, retomarLoja: true } : {};
}

export const MENSAGEM_PAUSA = "Seu navegador está pausado. Clique no raio do TCF e depois em Retomar.";
const pausaDoMotor = texto => /^(?:✗\s*)?(?:The user paused TCF Raio\b|paused\b|Retomar\b)/i.test(String(texto ?? "").trim());
const emPausa = status => status?.pausada === true || status?.conexoesAtuais?.[0]?.pausada === true || status?.sessoes?.[0]?.pausada === true;
function versaoDoNavegador(status) {
  const v = status?.versaoExtensao ?? status?.conexoesAtuais?.[0]?.versaoExtensao ?? status?.sessoes?.[0]?.versaoExtensao;
  return typeof v === "string" && /^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(v) ? v : null;
}

export async function conectarNavegador({
  executar,
  consultarPrograma,
  // 60 s: na VM (2 núcleos) o navegador reabrindo as abas do ChatGPT levou 48 s até a extensão se
  // ligar ao programa; com 30 s a ligação automática expirava (05/12/2026).
  automaticoMs = 60_000,
  exigirProva = false,
  conexaoAnterior,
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
  // A primeira sonda só lê o estado local. A leitura de abas aguarda a prova
  // da extensão. No modo loja a conexão já apareceu, sem pausa fixa adicional.
  primeiraPausaMs = 250,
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
  retomarLoja = false,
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
      return { ok: Boolean(saida.trim()) && r.ok !== false && !r.falhou && !/^\s*✗/m.test(saida), saida };
    } catch (error) {
      return { ok: false, saida: String(error?.message ?? error) };
    }
  };
  const pronto = { estado: ESTADOS.CONECTADO, mensagem: pelaLoja ? "Chrome conectado. A conexão do plugin é separada." : "Navegador conectado ao TCF Raio.", ...(pelaLoja ? { modo: MODO_LOJA } : {}) };
  await aviso?.({ estado: "em_andamento", mensagem: pelaLoja ? "Procurando a extensão TCF Raio no seu Chrome…" : "Abrindo o navegador do TCF Raio…" });
  let inicial;
  const consultar = async (opcoes = {}, prazo = limite) => {
    if (!consultarPrograma || agora() >= prazo) return null;
    const timeoutMs = Math.max(1, Math.min(consultaMs, prazo - agora()));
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
  let pausado = false;
  const esperar = async () => {
    if (!pausado) await aviso?.({ estado: "em_andamento", fase: "pausada", mensagem: MENSAGEM_PAUSA });
    pausado = true;
    await pausa(Math.max(1, Math.min(pausaMs, limite - agora())));
  };
  const pendente = { estado: ESTADOS.PENDENTE, mensagem: MENSAGEM_PAUSA };
  const conectado = (status, sessao, aberturaEm) => {
    const versaoExtensao = versaoDoNavegador(status);
    const [maior, menor] = versaoExtensao?.split(".").map(Number) ?? [];
    const antiga = maior < 2 || maior === 2 && menor < 3;
    return { ...pronto, sessao, publicKey, aberturaEm, ...(versaoExtensao && { versaoExtensao }),
      ...(antiga && { atualizarExtensao: true, mensagem: pronto.mensagem + " Atualize a extensão para 2.3.0 ou superior para escolher Todos os sites." }) };
  };
  inicial = await consultar();
  const aoPausar = emPausa(inicial) && inicial?.sessoes?.length === 1 ? inicial.sessoes[0] : null;
  while (emPausa(inicial) && inicial.conexoes <= 1) {
    if (!await seguir()) return parado;
    await esperar();
    if (agora() >= limite) return pendente;
    inicial = await consultar();
  }
  pausado = false;
  if (inicial?.conexoes > 1) return varios;
  let publicKey = typeof inicial?.publicKey === "string" ? inicial.publicKey : undefined;
  if (exigirProva && !publicKey) return { estado: ESTADOS.PENDENTE, mensagem: "O navegador não confirmou a conexão. " + REABRIR_NAVEGADOR };
  // Na retomada, só dispensar uma nova abertura se o recibo do programa,
  // a sessão pausada e as duas consultas atuais apontam à mesma prova viva.
  if (aoPausar?.viaArquivo && !pelaLoja && !exigirProva && publicKey &&
      conexaoAnterior?.estado === ESTADOS.CONECTADO && conexaoAnterior.publicKey === publicKey &&
      conexaoAnterior.sessao?.viaArquivo && conexaoAnterior.sessao.id === aoPausar.id &&
      conexaoAnterior.sessao.browserId === aoPausar.browserId && aoPausar.inicio > conexaoAnterior.aberturaEm) {
    const mesma = st => st?.publicKey === publicKey && st.conexoes === 1 && !emPausa(st) &&
      st.aguardandoPermitir === false && st.sessoes?.length === 1 && st.sessoes[0].viaArquivo &&
      st.sessoes[0].id === aoPausar.id && st.sessoes[0].browserId === aoPausar.browserId &&
      st.sessoes[0].inicio === aoPausar.inicio;
    if (mesma(inicial) && await seguir() && (await olhar()).ok) {
      const atual = await consultar();
      if (!await seguir()) return parado;
      if (mesma(atual)) return conectado(atual, atual.sessoes[0], conexaoAnterior.aberturaEm);
    }
    return { estado: ESTADOS.PENDENTE, mensagem: "Não consegui confirmar a mesma conexão. Clique em Continuar." };
  }
  const anteriores = new Set(Array.isArray(inicial?.sessoes) ? inicial.sessoes.map(s => s.id) : []);
  const provaAbertura = publicKey && !pelaLoja ? randomBytes(32).toString("base64url") : undefined;
  if (provaAbertura) {
    marcar?.("registro_solicitado");
    await consultar({ abertura: provaAbertura });
  }
  if (!(await seguir())) return parado;
  const abertura = agora();
  let abriu = false;
  let manual = false;
  let aberto;
  const controller = new AbortController();
  let conferindo = false;
  const vigia = setInterval(async () => {
    if (conferindo) return;
    conferindo = true;
    try { if (!(await seguir())) controller.abort(); } catch { controller.abort(); }
    finally { conferindo = false; }
  }, 100);
  try {
    aberto = pelaLoja ? false : await abrir({ publicKey, abertura: provaAbertura, acaoUsuario: true, aviso, seguir, signal: controller.signal,
      // O daemon conserva a prova por 5 min. O Linux chama após obter o Chromium,
      // antes do spawn, para um download de até 15 min não gastar essa validade.
      antesDeAbrir: async () => {
        if (!(await seguir())) return false;
        if (provaAbertura) {
          const atual = await consultar({ abertura: provaAbertura }, agora() + consultaMs);
          if (!atual || atual.publicKey !== publicKey || atual.conexoes > 1) return false;
        }
        return seguir();
      },
    });
    abriu = Boolean(aberto);
    marcar?.("abertura_retornou");
  } catch {
    if (controller.signal.aborted || !(await seguir())) return parado;
    return { estado: ESTADOS.FALHOU, mensagem: "Não deu para preparar o navegador do TCF Raio. Feche o navegador e tente de novo." };
  } finally { clearInterval(vigia); }
  // Download e preparação podem levar minutos; o prazo de parear só começa agora.
  if (!pelaLoja) limite = agora() + esperaMs;
  if (!(await seguir())) return parado;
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
      const windows = plataforma === "windows" || plataforma === "win32";
      const detectar = async () => {
        try {
          const valor = await extensaoInstalada?.();
          return typeof valor === "boolean" ? valor : null;
        } catch { return null; }
      };
      const retomando = retomarLoja || lojaAntesMs === Infinity; // Compatibilidade com o chamador 2B.
      let instalada = !(ligada?.conexoes >= 1) && (windows || !retomando) ? await detectar() : null;
      const antesLojaMs = instalada === false && Number.isFinite(lojaAntesMs) ? 0 : lojaAntesMs;
      const orientar = () => {
        if (retomando) {
          if (instalada === true) return { motivo: "comunicacao_local", mensagem: "Abra o Chrome. No raio, se aparecer Localizar meu programa, clique ali." };
          if (instalada === false) return { motivo: "extensao_ausente", mensagem: "Não encontrei a extensão. Confira o Chrome no passo 1." };
          return { motivo: "deteccao_inconclusiva", mensagem: "Não pude verificar a extensão. Reconecte o Chrome no passo 1." };
        }
        return instalada === true
          ? { motivo: "comunicacao_local", mensagem: "Abra o raio do TCF no Chrome. Se aparecer Localizar meu programa, clique ali e revise a permissão local. Confira os seis dígitos no primeiro vínculo." }
          : { motivo: "deteccao_inconclusiva", mensagem: "Não consegui verificar a extensão neste perfil. Confira se o TCF Raio Navegador está ativo no Chrome. Abra o raio. Se aparecer Localizar meu programa, clique ali." };
      };
      let ultimoAviso;
      let abriuLoja = false;
      for (let espera = 0; !(ligada?.conexoes >= 1) && agora() < limite; espera += 1000) {
        if (!(await seguir())) return parado;
        if (windows && espera > 0 && espera % 3000 === 0 && instalada !== true) instalada = await detectar();
        if (windows && (retomando || instalada !== false)) {
          const avisoLocal = orientar();
          if (ultimoAviso !== avisoLocal.motivo) {
            ultimoAviso = avisoLocal.motivo;
            await aviso?.({ estado: "em_andamento", fase: "localizar", ...avisoLocal });
          }
        } else if (!retomando && !abriuLoja && espera >= antesLojaMs) {
          abriuLoja = true;
          let destino;
          try { destino = await abrirLoja(); } catch { destino = false; }
          if (destino === false) return { estado: ESTADOS.FALHOU, modo: MODO_LOJA, motivo: "loja_indisponivel", acao: "reabrir_loja", mensagem: "A loja não abriu. Clique em Abrir a loja novamente." };
          if (windows && destino?.chrome === false) {
            return {estado: SEM_NAVEGADOR, modo: MODO_LOJA, motivo: "chrome_ausente", acao: "manual",
              mensagem: "Não consegui abrir o Chrome. Na aba de vínculo, clique em Instalar extensão neste Chrome ou copie o link da loja."};
          }
          if (plataforma === "mac" && destino?.chrome === false) {
            return { estado: SEM_NAVEGADOR, modo: MODO_LOJA, motivo: "chrome_ausente", acao: "manual",
              mensagem: "Não encontrei o Google Chrome. Para usar o Safari, clique em Configurar sem Chrome nesta janela. Para usar a extensão, instale e abra o Chrome e tente de novo." };
          }
          const foiChrome = destino?.chrome !== false;
          if (!foiChrome) pronto.mensagem = "Navegador conectado. A conexão do plugin é separada.";
          await aviso?.({ estado: "em_andamento", fase: "instalar", mensagem: foiChrome ? MENSAGEM_INSTALAR_EXTENSAO : plataforma === "linux" ? MENSAGEM_INSTALAR_SEM_CHROME_LINUX : MENSAGEM_INSTALAR_SEM_CHROME });
        }
        await pausa(1000);
        ligada = await consultar();
      }
      if (ligada?.conexoes > 1) return varios;
      if (windows && ligada?.conexoes !== 1) {
        if (instalada !== true) instalada = await detectar();
        if (retomando) return { estado: ESTADOS.PENDENTE, modo: MODO_LOJA, abrirNavegador: true, ...orientar() };
        if (instalada !== false) return { estado: ESTADOS.PENDENTE, modo: MODO_LOJA, ...orientar() };
        return { estado: SEM_NAVEGADOR, modo: MODO_LOJA, motivo: "extensao_ausente", acao: "reabrir_loja", mensagem: MENSAGEM_SEM_EXTENSAO };
      }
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
  const fimAbertura = agora();
  if (!manual) await pausa(Math.max(0, Math.min(primeiraPausaMs, limite - agora())));
  const confirmarProva = async sessao => {
    const leitura = await olhar();
    if (!leitura.ok && pausaDoMotor(leitura.saida)) { await esperar(); return null; }
    if (!await seguir()) return parado;
    const atual = await consultar();
    if (atual?.conexoes > 1) return varios;
    if (emPausa(atual)) { await esperar(); return null; }
    if (!await seguir()) return parado;
    pausado = false;
    if (!leitura.ok || atual?.conexoes !== 1 || atual.publicKey !== publicKey || atual.aguardandoPermitir ||
        !atual.sessoes?.some(s => s.id === sessao.id && s.browserId === sessao.browserId && s.viaArquivo === true && s.inicio === sessao.inicio)) return null;
    marcar?.("prova_observada");
    return conectado(atual, sessao, abertura);
  };
  const mostrarConferencia = conferenciaNavegador({ aviso, avisoCodigo, frente, aberto, estado: ESTADOS.PERMITIR });
  const limiteAutomatico = manual ? 0 : exigirProva ? limite : Math.min(limite, fimAbertura + automaticoMs);
  while (publicKey && consultarPrograma && agora() < limiteAutomatico) {
    if (!(await seguir())) return parado;
    const prova = await consultar();
    if (!(await seguir())) return parado;
    if (prova?.conexoes > 1) return varios;
    if (emPausa(prova)) { await esperar(); continue; }
    if (plataforma === "windows" && !await conferirPrimeiroVinculo({
      prova, publicKey, abertura, agora, anteriores, olhar, consultar, seguir, emPausa, mostrarConferencia,
    })) return parado;
    // A lista de abas pode vir de outro Chrome. Só esta sessão nova, aprovada pelo
    // arquivo e ainda viva no daemon da mesma chave, confirma a abertura automática.
    if (agora() < limiteAutomatico && prova?.conexoes === 1 && prova.publicKey === publicKey && !prova.aguardandoPermitir && Array.isArray(prova.sessoes)) {
      const sessao = prova.sessoes.find(s =>
        s?.viaArquivo === true && typeof s.browserId === "string" && typeof s.id === "string" && !anteriores.has(s.id) &&
        Number.isFinite(s.inicio) && s.inicio > abertura && s.inicio <= agora());
      if (sessao) {
        const final = await confirmarProva(sessao);
        if (final) return final;
        if (pausado) continue;
      }
    }
    await pausa(Math.max(0, Math.min(pausaMs, limiteAutomatico - agora())));
  }
  if (pausado && exigirProva) return pendente;
  if (exigirProva) return { estado: ESTADOS.PENDENTE, mensagem: "O navegador não confirmou a nova conexão. " + REABRIR_NAVEGADOR };
  // O aviso de Permitir só sai quando o daemon diz que espera o clique ou quando há código: a
  // extensão com o auxiliar nativo se liga sem clique, e o aviso não pode piscar à toa.
  while (agora() < limite) {
    if (!(await seguir())) return parado;
    const antes = await consultar();
    if (!(await seguir())) return parado;
    if (antes?.conexoes > 1) return varios;
    if (emPausa(antes)) { await esperar(); continue; }
    // A ligação automática pode chegar depois do prazo dela (navegador lento para abrir): a mesma
    // prova da abertura continua valendo aqui, com as mesmas condições do laço automático.
    const atrasada = publicKey && antes?.conexoes === 1 && antes.publicKey === publicKey && !antes.aguardandoPermitir && Array.isArray(antes.sessoes)
      ? antes.sessoes.find(s => s?.viaArquivo === true && typeof s.browserId === "string" && typeof s.id === "string" && !anteriores.has(s.id) &&
          Number.isFinite(s.inicio) && s.inicio > abertura && s.inicio <= agora())
      : undefined;
    if (atrasada) {
      const final = await confirmarProva(atrasada);
      if (final) return final;
      if (!pausado) await pausa(pausaMs);
      continue;
    }
    const r = antes?.conexoes === 1 ? await olhar() : { ok: false, saida: "" };
    // No caminho manual, a resposta confirma a conexão, sem afirmar prova da abertura.
    // Um Chrome pessoal pode responder enquanto o próprio ainda pede Permitir.
    // A pendência vem do daemon; nomes de abas nunca decidem essa autorização.
    const atual = await consultar();
    if (!(await seguir())) return parado;
    if (atual?.conexoes > 1) return varios;
    const unica = atual?.conexoesAtuais?.length === 1 ? atual.conexoesAtuais[0] : null;
    const anterior = antes?.conexoesAtuais?.length === 1 ? antes.conexoesAtuais[0] : null;
    const semPendencia = atual?.conexoes === 1 && antes?.publicKey === publicKey &&
      atual.publicKey === publicKey && atual.aguardandoPermitir === false &&
      unica && typeof unica.id === "string" && unica.id === anterior?.id &&
      typeof unica.browserId === "string" && unica.browserId === anterior.browserId &&
      Number.isFinite(unica.inicio) && (manual || unica.inicio > abertura) && unica.inicio <= agora();
    // No caminho manual a conexão conferida aqui (mesmo id e navegador) pode ter nascido antes do
    // clique: o instante gravado fica antes dela, para o robô retomar ESTA conexão e nenhuma outra.
    const aberturaEm = manual ? Math.min(abertura, unica?.inicio - 1) : abertura;
    if (emPausa(atual) || !r.ok && pausaDoMotor(r.saida)) { await esperar(); continue; }
    pausado = false;
    if (r.ok && semPendencia) return conectado(atual, unica, aberturaEm);
    await mostrarConferencia(r, antes?.aguardandoPermitir === true || atual?.aguardandoPermitir === true);
    await pausa(Math.max(0, Math.min(pausaMs, limite - agora())));
  }
  if (pausado) return pendente;
  return { estado: ESTADOS.FALHOU, ...(pelaLoja ? { modo: MODO_LOJA } : {}), mensagem: "O navegador não confirmou a conexão a tempo. Confira se o código ainda está visível e tente de novo." };
}

export { avisoCodigo, detectorDaLoja, emPausa, pausaDoMotor, versaoDoNavegador, REABRIR_NAVEGADOR };
