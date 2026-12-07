// Ponto de entrada do pacote. O lançador garante instância única com flock e
// chama este arquivo com --ja-em-execucao quando já há um agente rodando.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VERSION, defaultStatePath, openWithXdg, runAgent } from "./agent.mjs";
import { defaultProgramPaths } from "./files.mjs";
import { servePermissions } from "./permissoes-ui.mjs";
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
if (sistema.suportado && sistema.nome === "windows" && argv[0] !== "--version") {
  try {
    await sistema.exigirTokenComum();
    const statePath = defaultStatePath();
    await mkdir(statePath, { recursive: true, mode: 0o700 });
    await sistema.protegerEstado(statePath);
  } catch (error) {
    console.error("TCF Raio: falha ao iniciar: " + error.message);
    await registrarFim("falha ao iniciar: " + error.message);
    process.exit(1);
  }
}
if (!sistema.suportado) {
  // Sistema sem camada (ou incompleta): o agente não inicia, nem a página de permissões.
  console.error("TCF Raio: " + (sistema.erro?.message ?? "sistema não suportado."));
  process.exit(1);
} else if (argv[0] === "--version") {
  console.log("TCF Raio Desktop " + VERSION);
} else if (argv[0] === "--permissoes") {
  // Página local de permissões: um processo à parte, que só lê e grava permissoes.json.
  // O agente em execução passa a seguir o que for salvo na ação seguinte.
  const controller = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(name, () => controller.abort());
  const statePath = defaultStatePath();
  try {
    await mkdir(statePath, { recursive: true, mode: 0o700 });
    const home = sistema.pastaPessoal();
    const page = await servePermissions({
      statePath,
      home,
      refused: [statePath, ...defaultProgramPaths(home)],
      signal: controller.signal,
    });
    // O endereço de entrada leva um código de uso único: só aparece aqui quando quem
    // chamou pediu para abrir à mão (--sem-navegador).
    if (argv.includes("--sem-navegador")) console.info("TCF Raio: abra este endereço para ver as permissões: " + page.url);
    else {
      // Janela de programa (modo aplicativo, sem abas nem barra de endereço); sem navegador
      // compatível, cai no navegador padrão.
      console.info("TCF Raio: Configurações abertas em janela própria.");
      if (typeof sistema.abrirJanela === "function") {
        // A janela anterior (a de «Vincular computador», por exemplo) sai da tela antes da nova.
        await sistema.fecharJanelaAnterior?.(statePath);
        const janela = sistema.abrirJanela(page.url);
        page.navegadorLancado();
        if (janela?.pid) await writeFile(join(statePath, janela.arquivo), String(janela.pid), { mode: 0o600 }).catch(() => {});
      } else { openWithXdg(page.url); page.navegadorLancado(); }
    }
    await page.closed;
    // A página acabou (o X dela, ou ficou parada): a janela não fica morta na tela.
    if (!argv.includes("--sem-navegador")) await sistema.fecharJanelaAnterior?.(statePath);
  } catch (error) {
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
    const reason = await runAgent({ argv, statePath, signal: controller.signal });
    console.info("TCF Raio: encerrado (" + reason + ").");
    await registrarFim("encerrado: " + reason);
  } catch (error) {
    console.error("TCF Raio: falha ao iniciar:", error?.message ?? error);
    await registrarFim("falha: " + (error?.message ?? error));
    process.exitCode = 1;
  } finally {
    if (owner) await rm(pidFile, { force: true }).catch(() => {});
  }
  process.exit();
}
