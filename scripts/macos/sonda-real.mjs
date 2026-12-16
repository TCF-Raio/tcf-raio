// Sonda de Mac REAL (runner do GitHub ou Mac de teste): chama a camada do macOS com os utilitários verdadeiros
// (ps, lsof, sysctl, mount, ioreg) e diz o que cada um respondeu. É a prova que a simulação no Linux não dá.
// Uso: node scripts/macos/sonda-real.mjs   → imprime um JSON e sai com 1 se alguma prova obrigatória falhar.
// Não lê nem grava nada do usuário; só abre uma conexão TCP local consigo mesma e um processo «sleep».
import { spawn } from "node:child_process";
import { createServer, connect } from "node:net";
import { once } from "node:events";
import * as mac from "../../apps/agent/sistema/macos.mjs";
import { processosMac } from "../../apps/agent/sistema/processos-posix.mjs";

if (process.platform !== "darwin") { console.error("A sonda só roda no macOS."); process.exit(2); }

const visto = {}, falhas = [];
async function prova(nome, fn, aceita) {
  try {
    const valor = await fn();
    visto[nome] = valor;
    if (!aceita(valor)) falhas.push(nome);
  } catch (erro) {
    visto[nome] = "erro: " + (erro?.message ?? erro);
    falhas.push(nome);
  }
}

// Processos duráveis: geração do boot, identidade de um processo vivo e membros do grupo.
await prova("geracao", () => processosMac.geracao(), v => typeof v === "string" && /^[0-9A-F-]{36}$/.test(v));
await prova("identidade do próprio processo", () => processosMac.identidade(process.pid), v => typeof v === "string" && v.includes(":" + process.pid + ":"));
await prova("identidade estável em duas leituras", async () => (await processosMac.identidade(process.pid)) === (await processosMac.identidade(process.pid)), v => v === true);
const filho = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
await new Promise(ok => setTimeout(ok, 300));
await prova("identidade do filho", () => processosMac.identidade(filho.pid), v => typeof v === "string");
await prova("membros do grupo do filho", () => processosMac.membrosDoGrupo(filho.pid), v => Array.isArray(v) && v.some(m => (m?.pid ?? m) === filho.pid));
try { process.kill(-filho.pid, "SIGKILL"); } catch {}
await new Promise(ok => setTimeout(ok, 500));
await prova("identidade depois de morto", () => processosMac.identidade(filho.pid), v => v === null);
await prova("pid inexistente", () => processosMac.identidade(999999), v => v === null);

// Prova de mesmo usuário numa conexão local de verdade (lsof).
const servidor = createServer();
servidor.listen(0, "127.0.0.1");
await once(servidor, "listening");
const chegada = once(servidor, "connection");
const cliente = connect(servidor.address().port, "127.0.0.1");
const [socket] = await chegada;
await prova("mesmoUsuarioDaConexao (própria conexão)", () => mac.mesmoUsuarioDaConexao(socket), v => v === true);
await prova("mesmoUsuarioDaConexao (uid de outro)", () => mac.mesmoUsuarioDaConexao(socket, { uid: process.getuid() + 1 }), v => v === false);
cliente.destroy(); socket.destroy(); servidor.close();

// Máquina, sessão, montagens e linha de comando.
await prova("marcaMaquina", () => mac.marcaMaquina(), v => typeof v === "string" && v.length >= 16);
await prova("sessaoLogin", () => mac.sessaoLogin(), v => typeof v === "string" && v.endsWith("/" + process.getuid()));
await prova("tabela de montagens", async () => { const t = await mac.lerTabelaMontagens(); return { linhas: String(t).split("\n").length, remotas: [...mac.montagensRemotas(t)] }; }, v => v.linhas >= 1 && Array.isArray(v.remotas));
await prova("linhaDeComandoDoPid", () => mac.linhaDeComandoDoPid(process.pid), v => Array.isArray(v) && v.length >= 1 && v.join(" ").includes("sonda-real.mjs"));
await prova("canonico de /tmp", () => mac.canonico("/tmp"), v => JSON.stringify(v).includes("/private/tmp"));
await prova("pastaPessoal", () => mac.pastaPessoal(), v => typeof v === "string" && v.startsWith("/"));

console.log(JSON.stringify({ sistema: process.platform, arquitetura: process.arch, node: process.version, falhas, visto }, null, 1));
process.exit(falhas.length ? 1 : 0);
