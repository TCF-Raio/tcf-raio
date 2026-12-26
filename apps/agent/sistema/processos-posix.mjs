// Processos duráveis no POSIX. Linux continua no /proc (boot_id + starttime).
// macOS não tem esse /proc: a geração é kern.bootsessionuuid (fixa por boot; kern.boottime
// se desloca quando o relógio é ajustado e faria a identidade de um processo vivo deixar de
// bater, deixando a revogação sem achá-lo) e o início vem do ps.
// O lstart do ps tem resolução de 1 segundo. Um pid reaproveitado no mesmo
// segundo, depois de um ciclo completo de pids (o Darwin recicla ao chegar em
// 99999), não se distingue do processo anterior. Esse é o risco residual:
// não há garantia mais forte do que geração + pid + esse segundo.
import { execFile as execFileNode } from "node:child_process";
import { readFile as readFileNode, readdir as readdirNode } from "node:fs/promises";

const PIPE_BUF_LINUX = 4096;
const PIPE_BUF_MAC = 512;
const MKFIFO = "/usr/bin/mkfifo";
const BASH = "/bin/bash";
const SLEEP = "/bin/sleep";
const PS = "/bin/ps";
const SYSCTL = "/usr/sbin/sysctl";
// Prazo de cada ps/sysctl. No Node, timeout 0 desliga o limite — o valor fica curto e positivo.
const PRAZO_MS = 2000;
const SAIDA_MAX = 4 * 1024 * 1024;

const DIA_SEMANA = "Sun|Mon|Tue|Wed|Thu|Fri|Sat";
const MES = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
// ctime em C: dia do mês com espaço à esquerda (" 3") ou dois dígitos ("14").
// Estado do ps da Apple (adv_cmds/ps): primeira letra de " RUSITH?" (+ Z do zumbi); «?» e «H» são
// processos vivos cuja informação Mach falhou ou que estão parados há muito: não podem virar «sumido».
const ESTADO = "[IRSTUZH?][A-Za-z+<>?]*";
const LSTART = "(?:" + DIA_SEMANA + ") (?:" + MES + ") (?: [1-9]|[12]\\d|3[01]) " +
  "(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d \\d{4}";
const RE_PS = new RegExp("^\\s*(" + ESTADO + ")\\s+(" + LSTART + ")\\s*$");
const RE_BOOT = /^\s*([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})\s*$/;
// Uma linha de `ps -A -o pid=,pgid=,stat=,lstart=`: o grupo inteiro numa única fotografia.
const RE_MEMBRO = new RegExp("^\\s*(\\d+)\\s+(\\d+)\\s+(" + ESTADO + ")\\s+(" + LSTART + ")\\s*$");
const RE_VIVO = /^[IRSTUH?][A-Za-z+<>?]*$/;

function ambienteFixo() {
  return { ...process.env, LC_ALL: "C", TZ: "UTC" };
}

function executar(execFile, arquivo, args) {
  return new Promise((resolve, reject) => {
    let terminou = false;
    const concluir = (erro, stdout) => {
      if (terminou) return;
      terminou = true;
      if (erro) reject(erro);
      else resolve(typeof stdout === "string" ? stdout : Buffer.isBuffer(stdout) ? stdout.toString("utf8") : "");
    };
    try {
      execFile(arquivo, args, {
        timeout: PRAZO_MS,
        killSignal: "SIGKILL",
        maxBuffer: SAIDA_MAX,
        encoding: "utf8",
        env: ambienteFixo(),
      }, concluir);
    } catch (erro) {
      concluir(erro);
    }
  });
}

function normalizarBoottime(texto) {
  const match = RE_BOOT.exec(String(texto));
  if (!match) return null;
  const uuid = match[1].toUpperCase();
  return /^[0-]+$/.test(uuid) ? null : uuid;
}

// Uma linha de `ps -o stat=,lstart=`. Fora do formato, null (falha fechada).
function analisarLinhaPs(texto) {
  const linhas = String(texto).split("\n").map(linha => linha.replace(/\r$/, "")).filter(linha => linha.trim());
  if (linhas.length !== 1) return null;
  const match = RE_PS.exec(linhas[0]);
  if (!match) return null;
  return { stat: match[1], lstart: match[2] };
}

export function criarProcessosLinux({ readFile = readFileNode, readdir = readdirNode } = {}) {
  let boot;
  async function geracao() {
    boot ??= Promise.resolve()
      .then(() => readFile("/proc/sys/kernel/random/boot_id", "utf8"))
      .then(value => String(value).trim());
    return boot;
  }
  async function identidade(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      const prefixo = await geracao();
      const text = await readFile("/proc/" + pid + "/stat", "utf8");
      const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z" || fields[0] === "X") return null;
      return prefixo + ":" + fields[19];
    } catch {
      return null;
    }
  }
  async function membrosDoGrupo(pgid) {
    const found = [];
    for (const name of await readdir("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const text = await readFile("/proc/" + name + "/stat", "utf8");
        const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
        if (Number(fields[2]) !== pgid || fields[0] === "Z" || fields[0] === "X") continue;
        const id = await identidade(Number(name));
        if (id) found.push({ pid: Number(name), identidade: id });
      } catch {}
    }
    return found;
  }
  return {
    identidade, membrosDoGrupo, geracao,
    PIPE_BUF: PIPE_BUF_LINUX, mkfifo: MKFIFO, bash: BASH, sleep: SLEEP,
  };
}

export function criarProcessosMac({ execFile = execFileNode } = {}) {
  let geracaoCache = null;
  let geracaoPendencia = null;
  function geracao() {
    if (geracaoCache) return Promise.resolve(geracaoCache);
    if (!geracaoPendencia) {
      geracaoPendencia = (async () => {
        try {
          const texto = await executar(execFile, SYSCTL, ["-n", "kern.bootsessionuuid"]);
          const valor = normalizarBoottime(texto);
          if (valor) geracaoCache = valor;
          return valor;
        } catch {
          return null;
        } finally {
          geracaoPendencia = null;
        }
      })();
    }
    return geracaoPendencia;
  }
  // identidade = geração + ":" + pid + ":" + lstart (o texto exato do ps, em C/UTC).
  // Zumbi, processo ausente, prazo estourado ou linha fora do formato → null.
  async function identidade(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    const prefixo = await geracao();
    if (typeof prefixo !== "string" || !prefixo) return null;
    let texto;
    try {
      texto = await executar(execFile, PS, ["-o", "stat=,lstart=", "-p", String(pid)]);
    } catch {
      return null;
    }
    const analise = analisarLinhaPs(texto);
    if (!analise || analise.stat[0] === "Z") return null;
    return prefixo + ":" + pid + ":" + analise.lstart;
  }
  // Uma consulta só, já com o início de cada processo: com muitos membros, um ps por membro
  // atrasaria o próprio encerramento (o sinal espera a varredura).
  async function membrosDoGrupo(pgid) {
    if (!Number.isInteger(pgid) || pgid <= 0) return [];
    const prefixo = await geracao();
    if (typeof prefixo !== "string" || !prefixo) return [];
    let texto;
    try {
      texto = await executar(execFile, PS, ["-A", "-o", "pid=,pgid=,stat=,lstart="]);
    } catch {
      return [];
    }
    const found = [];
    for (const bruta of String(texto).split("\n")) {
      const match = RE_MEMBRO.exec(bruta.replace(/\r$/, ""));
      if (!match) continue;
      const pid = Number(match[1]);
      const grupo = Number(match[2]);
      if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(grupo) || grupo !== pgid) continue;
      // Zumbi ou estado desconhecido não entra.
      if (!RE_VIVO.test(match[3])) continue;
      found.push({ pid, identidade: prefixo + ":" + pid + ":" + match[4] });
    }
    return found;
  }
  return {
    identidade, membrosDoGrupo, geracao,
    PIPE_BUF: PIPE_BUF_MAC, mkfifo: MKFIFO, bash: BASH, sleep: SLEEP,
  };
}

export const processosLinux = criarProcessosLinux();
export const processosMac = criarProcessosMac();

export function processosDoSistema(plataforma = process.platform) {
  if (plataforma === "linux") return processosLinux;
  if (plataforma === "darwin") return processosMac;
  return null;
}

// Objeto que o coordenador deve passar a createProcesses. Windows nunca recebe
// um, mesmo que a camada de teste tenha copiado o objeto do Linux por espalhamento.
export function processosDaCamada(camada) {
  if (camada?.nome === "windows") return null;
  const proprio = camada?.processos;
  if (proprio && typeof proprio.identidade === "function" && typeof proprio.membrosDoGrupo === "function"
      && typeof proprio.geracao === "function" && Number.isInteger(proprio.PIPE_BUF)
      && proprio.PIPE_BUF >= PIPE_BUF_MAC)
    return proprio;
  if (camada?.nome === "linux") return processosLinux;
  if (camada?.nome === "mac") return processosMac;
  return null;
}
