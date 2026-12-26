// Ponto de entrada do pacote. O lançador garante instância única com flock e
// chama este arquivo com --ja-em-execucao quando já há um agente rodando.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VERSION, defaultStatePath, openWithXdg, removeOwnPidFile, runAgent } from "./agent.mjs";
import { desvincular, LINHA_SEM_CONFIRMACAO, SAIDA_DESVINCULAR } from "./desvincular.mjs";
import { defaultProgramPaths } from "./files.mjs";
import { abrirJanelaDeConfiguracoes, servePermissions, trazerVidroAberto } from "./permissoes-ui.mjs";
import { sistema } from "./sistema/index.mjs";

const argv = process.argv.slice(2);
// O programa roda sem console (wscript no Windows): o motivo de ter parado ou de não ter iniciado
// fica numa linha em «agente-fim.txt» da pasta de estado, para o suporte. Só a mensagem, sem dados.
async function registrarFim(texto) {
  try {
    const pasta = defaultStatePath();
    await mkdir(pasta, { recursive: true, mode: 0o700 });
    await writeFile(join(pasta, "agente-fim.txt"), new Date().toISOString() + " " + (argv[0] ?? "") + " " + String(texto).replace(/\s+/g, " ").slice(0, 300) + "\n", { mode: 0o600 });
  } catch {}
}
let prazoPartida;
if (sistema.suportado && sistema.nome === "windows" && argv[0] !== "--version") {
  try {
    prazoPartida = sistema.prazoVerificacoesPartida();
    await sistema.exigirTokenComum({ prazoPartida });
    const statePath = defaultStatePath();
    await mkdir(statePath, { recursive: true, mode: 0o700 });
    await sistema.protegerEstado(statePath, { prazoPartida });
  } catch (error) {
    console.error("TCF Raio: falha ao iniciar: " + error.message);
    await registrarFim("falha ao iniciar: " + error.message);
    await sistema.avisarPartidaOcupada(error, argv);
    process.exit(1);
  }
}
if (!sistema.suportado) {
  // Sistema sem camada (ou incompleta): o agente não inicia, nem a página de permissões.
  console.error("TCF Raio: " + (sistema.erro?.message ?? "sistema não suportado."));
  process.exit(1);
} else if (argv[0] === "--version") {
  console.log("TCF Raio Desktop " + VERSION);
} else if (argv[0] === "--desvincular") {
  // Só o desinstalador, pela linha de comando: tira este computador da conta, diz o resultado
  // numa linha e sai (0 só quando o serviço confirmou). Não apaga nada do disco.
  setTimeout(() => {
    console.log(LINHA_SEM_CONFIRMACAO);
    process.exit(SAIDA_DESVINCULAR.SEM_CONFIRMACAO);
  }, 25_000).unref();
  const r = await desvincular({ statePath: defaultStatePath() });
  console.log(r.linha);
  process.exit(r.codigo);
} else if (argv[0] === "--permissoes") {
  // Página local de permissões: um processo à parte, que só lê e grava permissoes.json.
  // O agente em execução passa a seguir o que for salvo na ação seguinte.
  const controller = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(name, () => controller.abort());
  const statePath = defaultStatePath();
  let page;
  try {
    await mkdir(statePath, { recursive: true, mode: 0o700 });
    if (!argv.includes("--sem-navegador") && await trazerVidroAberto(statePath, sistema)) {
      // O ajudante que restaura a janela (minimizada) e a traz para a frente é filho deste processo: sair na
      // hora o matava antes de agir e o atalho «não fazia nada» (prova na VM, 15/12/2026). Espera ele terminar.
      // No Linux o sinal já foi entregue à janela (SIGUSR2): nada a esperar.
      if (sistema.nome === "windows") await new Promise((r) => setTimeout(r, 6000));
      process.exit(0);
    }
    const home = sistema.pastaPessoal();
    page = await servePermissions({
      versaoPrograma: VERSION,
      statePath,
      home,
      refused: [statePath, ...defaultProgramPaths(home)],
      signal: controller.signal,
    });
    // O endereço de entrada leva um código de uso único: só aparece aqui quando quem
    // chamou pediu para abrir à mão (--sem-navegador).
    let janela;
    if (argv.includes("--sem-navegador")) console.info("TCF Raio: abra este endereço para ver as permissões: " + page.url);
    else {
      // Janela de programa (modo aplicativo, sem abas nem barra de endereço); sem navegador
      // compatível, cai no navegador padrão.
      console.info("TCF Raio: Configurações abertas em janela própria.");
      if (typeof sistema.abrirJanela === "function") {
        janela = await abrirJanelaDeConfiguracoes(page, statePath, sistema);
        if (sistema.nome !== "windows" && janela?.pid) await writeFile(join(statePath, janela.arquivo), String(janela.pid), { mode: 0o600 }).catch(() => {});
      } else { openWithXdg(page.url); page.navegadorLancado(); }
    }
    await page.closed;
    // A página acabou (o X dela, ou ficou parada): a janela não fica morta na tela.
    // O vidro observa o PID deste servidor e fecha normalmente quando ele sai.
    if (janela?.pid && !janela.vidro)
      await sistema.fecharJanelaAnterior?.(statePath, { pidEsperado: janela.pid });
  } catch (error) {
    if (page) { page.close(); await page.closed; }
    console.error("TCF Raio: falha ao abrir as permissões:", error?.message ?? error);
    process.exitCode = 1;
  }
  process.exit();
} else {
  const controller = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"])
    process.on(name, () => controller.abort());
  const statePath = defaultStatePath();
  const pidFile = join(statePath, "agente.pid");
  const owner = !argv.includes("--ja-em-execucao");
  try {
    if (owner) {
      await mkdir(statePath, { recursive: true, mode: 0o700 });
      await writeFile(pidFile, String(process.pid), { mode: 0o600 });
    }
    const reason = await runAgent({ argv, statePath, prazoPartida, signal: controller.signal });
    console.info("TCF Raio: encerrado (" + reason + ").");
    await registrarFim("encerrado: " + reason);
  } catch (error) {
    console.error("TCF Raio: falha ao iniciar:", error?.message ?? error);
    await registrarFim("falha: " + (error?.message ?? error));
    if (sistema.nome === "windows") await sistema.avisarPartidaOcupada(error, argv);
    process.exitCode = 1;
  } finally {
    if (owner) await removeOwnPidFile(pidFile);
  }
  process.exit();
}
