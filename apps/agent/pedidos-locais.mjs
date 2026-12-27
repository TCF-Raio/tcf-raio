// Pedidos de vínculo e conexão opcional do navegador, independentes da ficha de arquivos.
import { gravarJsonAtomico, extrairIdPedido } from "./estado-local.mjs";
export * from "./estado-local.mjs";
import { readFile, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extensionUrl } from "../../packages/protocol/conexao.mjs";
import { FULL, nothingReleased, refusal } from "./permissoes.mjs";
import { sistema } from "./sistema/index.mjs";
import { ToolError } from "./tools.mjs";
import { detectorDaLoja, ESTADOS, MODO_LOJA, CANCELAR_CONECTAR_NAVEGADOR, conectarNavegador } from "./conectar-navegador.mjs";
import { testarExtensao } from "./teste-extensao.mjs";
export const RESULTADO_TESTE_EXTENSAO = "teste-extensao.resultado.json";
export { CANCELAR_CONECTAR_NAVEGADOR };

export const PEDIDO_CONECTAR_NAVEGADOR = "conectar-navegador";
export const RESULTADO_CONECTAR_NAVEGADOR = "conectar-navegador.resultado.json";
// O ID vem da chave pública gravada no manifest da extensão (o componente só aceita este).
export const EXTENSAO_ID = "nicccmpangfcagmlkehhekcbiekppejg";
// O navegador do TCF Raio abre no ChatGPT (é lá que a pessoa entra na conta dela). A aba do
// Permitir quem abre é a própria extensão: aberta por fora, o Chromium bloqueia a página dela.
export const PAGINA_INICIAL = "https://chatgpt.com/";
export function extensaoPadrao() {
  const self = fileURLToPath(import.meta.url);
  return basename(self) === "desktop.mjs" ? join(dirname(self), "navegador-extensao") : join(dirname(self), "../../dist/navegador/extensao");
}

/** Vigia `<statePath>/conectar-navegador` (um pedido por vez). */
export function vigiarConectarNavegador({
  statePath,
  pedidoAtual = async () => true,
  bridge,
  permissions = async () => FULL,
  abrir = (opcoes = {}) => camada.abrirNavegadorTcf?.({ extensao: extensaoPadrao(), pagina: PAGINA_INICIAL, ...opcoes }) ?? false,
  aoAbrir = () => {},
  depois = () => {},
  esperaMs,
  pausaMs,
  intervalMs = 1000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  sistema: camada = sistema,
  // Modo loja: a página da extensão abre no Chrome da pessoa (endereço fixo do programa, nunca da tela).
  abrirLoja = () => camada.nome === "mac" || camada.nome === "windows" && typeof camada.abrirNoChrome === "function" ? camada.abrirNoChrome(extensionUrl(), { exigirChrome: true })
    : (camada.abrirNoChrome ?? camada.abrirEndereco)(extensionUrl()),
  extensaoInstalada = detectorDaLoja(camada),
  lojaMs,
  lojaAntesMs,
}) {
  const pedidoFile = join(statePath, PEDIDO_CONECTAR_NAVEGADOR);
  const resultadoFile = join(statePath, RESULTADO_CONECTAR_NAVEGADOR);
  let taking = false,
    running = false,
    closed = false;
  const pending = new Set();
  const gravar = (modo, dados) => gravarJsonAtomico(modo === "teste" ? join(statePath, RESULTADO_TESTE_EXTENSAO) : resultadoFile, { ...dados, data: new Date().toISOString() }, camada);
  const cancelarFile = join(statePath, CANCELAR_CONECTAR_NAVEGADOR);
  // A janela pede para desistir DESTE pedido (mesmo id): a espera para na consulta seguinte.
  const cancelado = async (id) => {
    try { return JSON.parse(await readFile(cancelarFile, "utf8"))?.id === id; } catch { return false; }
  };

  async function check() {
    if (closed || taking) return null;
    taking = true;
    let id = null, modo, raw;
    try {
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
      try {
        const valor = JSON.parse(raw)?.modo;
        if (valor === "teste" && camada.nome !== "windows") return null;
        if (valor === MODO_LOJA || valor === "teste") modo = valor;
      } catch {}
      if (running) {
        // Outro pedido no meio da espera (outra janela): responde a ele, sem deixá-lo no vazio.
        const ocupado = { id, estado: ESTADOS.FALHOU, mensagem: "O TCF Raio já está conectando o navegador. Aguarde terminar e tente de novo." };
        await gravar(modo, ocupado);
        return ocupado;
      }
      running = true;
      // Não apague um Parar que chegou antes do primeiro ciclo. cancelado compara o id.
    } finally {
      taking = false;
    }
    const work = (async () => {
      try {
        const seguir = async () => !closed && !(await cancelado(id)) && await pedidoAtual(raw);
        const rules = await permissions();
        let final;
        if (!(await seguir())) final = { estado: ESTADOS.PARADO };
        else if (rules.ilegivel || !rules.navegador) final = { estado: ESTADOS.FALHOU, mensagem: rules.ilegivel ? "Não consegui ler as permissões deste computador." : "Abra Navegador nas configurações do TCF e confira a permissão." };
        else if (modo === "teste") final = await testarExtensao({ bridge, permissions, seguir });
        else
          final = await conectarNavegador({
            plataforma: camada.nome,
            conexaoAnterior: await readFile(resultadoFile, "utf8").then(JSON.parse).catch(() => null),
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
              if (!(await seguir())) return false;
              const aberto = await abrir(opcoes);
              try {
                if (aberto) await aoAbrir(aberto);
              } catch {}
              return aberto;
            },
            frente: async (pid) => { if (await seguir()) camada.trazerProcessoParaFrente?.(pid); },
            faseNavegador: () => {
              try {
                return camada.lerFaseNavegador?.() ?? null;
              } catch {
                return null;
              }
            },
            aviso: (parcial) => gravar(modo, { id, ...parcial }).catch(() => {}),
            agora: () => (closed ? Infinity : Date.now()),
            seguir,
            ...(modo ? { modo, abrirLoja: async () => (await seguir() ? abrirLoja() : undefined), extensaoInstalada } : {}),
            ...(lojaMs !== undefined ? { lojaMs } : {}),
            ...(lojaAntesMs !== undefined ? { lojaAntesMs } : {}),
            ...(esperaMs !== undefined ? { esperaMs } : {}),
            ...(pausaMs !== undefined ? { pausaMs } : {}),
          });
        if (final?.estado === ESTADOS.PARADO) final = { ...final, mensagem: "Conexão cancelada. Para recomeçar, escolha o navegador nesta janela." };
        const resultado = { id, ...final };
        await gravar(modo, resultado);
        try {
          if (modo !== "teste" && await pedidoAtual(raw)) await depois(resultado);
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
