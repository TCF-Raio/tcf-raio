// Camada Darwin. As rotinas POSIX abaixo usam as mesmas primitivas de arquivo e shell no Linux.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync, readFileSync, realpath, realpathSync } from "node:fs";
import manifestoVidro from "../../../scripts/macos/vidro.json" with { type: "json" };
import { lstat, readFile, readlink, rm, stat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { posix as caminho } from "node:path";
import { promisify } from "node:util";
import { SEM_IDENTIDADE } from "./contrato.mjs";
import { abrirSemSeguirLink, rodaSozinho as rodaSozinhoPosix, SEM_CONGELAR } from "./linux.mjs";
import {
  copiarExtensaoParaPerfil, extensaoEmPerfisChrome, gravarConfiguracaoNaExtensao,
  gravarProgramaNaExtensao, renovarExtensaoNoPerfil,
} from "./perfil-navegador.mjs";

export { abrirSemSeguirLink, SEM_CONGELAR };
export { donoDoProcesso, ehDoUsuario, nomeDaCopia, padraoPermissoes, shell } from "./linux.mjs";
// fsync da pasta confirma o rename. O Node não expõe F_FULLFSYNC para exigir gravação no disco físico.
export { sincronizarPasta } from "./linux.mjs";
export { checkCommand } from "../command-guard.mjs";

const { dirname, isAbsolute, join, resolve } = caminho;
const realDoDisco = promisify(realpath.native);
export const nome = "mac";
export const suportado = true;
export const ferramentasLiberadas = true;
export const terminalDisponivel = true;
export const separador = "/";
export const programaGit = "git";
export const O_NAO_SEGUIR = constants.O_NOFOLLOW;
export const O_NAO_BLOQUEAR = constants.O_NONBLOCK;
export const BANDEIRAS_EXIGIDAS = Object.freeze(["O_NAO_SEGUIR", "O_NAO_BLOQUEAR"]);

export function descricao() {
  return { nome: "macOS", shell: "bash", separador };
}

export function caminhoAbsoluto(texto) {
  if (typeof texto !== "string" || !isAbsolute(texto) || texto.includes("\0")) throw Error("Caminho absoluto inválido.");
  return resolve(texto);
}

export function pastaPessoal(env = process.env) {
  return caminhoAbsoluto(env.HOME || homedir());
}
const suporte = home => join(home, "Library/Application Support/TCF Raio");
export const pastaEstado = env => join(suporte(pastaPessoal(env)), "estado");
export const pastaVidro = (env = process.env) => join(suporte(pastaPessoal(env)), "vidro");
export const pastaCapturas = (home = pastaPessoal()) => join(home, "Library/Caches/TCF Raio/capturas");
export const pastasDoPrograma = (home = pastaPessoal()) => [
  join(suporte(home), "programa"), join(home, "Applications/TCF Raio.app"), "/Applications/TCF Raio.app",
];
export const arquivosDeOrigem = programa => [join(programa, "origin")];
export { expandirTil } from "./linux.mjs";

// APFS pode ser sensível a caixa. Só as recusas juntam grafias equivalentes em HFS+/APFS.
const larga = texto => texto.toLowerCase().normalize("NFC");
const contem = (alvo, pasta) => alvo === pasta || alvo.startsWith(pasta === "/" ? "/" : pasta + "/");
const absolutoValido = texto => typeof texto === "string" && isAbsolute(texto) && !texto.includes("\0");
export function dentroDe(alvo, pasta) {
  return absolutoValido(alvo) && absolutoValido(pasta) && contem(larga(resolve(alvo)), larga(resolve(pasta)));
}
export function dentroDeLiberado(alvo, pasta) {
  // A liberação recebe caminhos canônicos. Rejeitar ".." aqui evita antecipá-lo a um link.
  return absolutoValido(alvo) && absolutoValido(pasta) && alvo === resolve(alvo) && pasta === resolve(pasta) && contem(alvo, pasta);
}
// codigo.mjs reconfere o alvo após open. Uma irmã de outra grafia nunca comprova que ele é o mesmo.
export const mesmoCaminho = (a, b) => absolutoValido(a) && absolutoValido(b) && a === b;

export function identidade(info) {
  const valido = n => typeof n === "bigint" || Number.isSafeInteger(n);
  if (!info || !valido(info.dev) || !valido(info.ino) || info.ino <= 0) return null;
  return info.dev + ":" + info.ino;
}
const ausente = erro => erro.code === "ENOENT" || erro.code === "ENOTDIR";

export async function identidadeDoCaminho(alvo, { seguir = true } = {}) {
  try {
    return identidade(await (seguir ? stat : lstat)(alvo, { bigint: true })) ?? SEM_IDENTIDADE;
  } catch (erro) {
    return ausente(erro) ? null : SEM_IDENTIDADE;
  }
}
export async function identidades(alvo) {
  const cadeia = [];
  for (let atual = resolve(alvo); ; atual = dirname(atual)) {
    try {
      const info = await stat(atual, { bigint: true });
      cadeia.push({ path: atual, id: identidade(info) ?? SEM_IDENTIDADE, info });
    } catch (erro) {
      if (!ausente(erro)) throw erro;
    }
    if (atual === "/") return cadeia;
  }
}

export const CICLO = "\0ciclo";
export const PROC_LINK = "\0dispositivo";
export const RECUSA_LINK_INTERNO = "Caminho recusado: o macOS resolve esse nome por descritor ou identidade interna, fora da árvore que o TCF Raio consegue conferir: ";
// fdesc e os três descritores padrão referem-se a arquivos já abertos. /.vol acessa inodes por ID.
const interno = alvo => /^\/(?:dev\/(?:fd|stdin|stdout|stderr)|\.vol)(?:\/|$)/.test(larga(alvo));

export async function canonico(alvo, { realpathNative = realDoDisco } = {}) {
  // Não usar resolve(alvo) aqui: em link/../x o pai é o do destino do link.
  const partes = (isAbsolute(alvo) ? alvo : process.cwd() + "/" + alvo).split("/").reverse();
  let atual = "/", saltos = 0;
  while (partes.length) {
    const parte = partes.pop();
    if (!parte || parte === ".") continue;
    if (parte === "..") {
      atual = dirname(atual);
      continue;
    }
    const proximo = join(atual, parte);
    if (interno(proximo)) return PROC_LINK;
    let destino;
    try {
      destino = await readlink(proximo);
    } catch (erro) {
      if (erro.code === "ELOOP") return CICLO;
      if (erro.code === "ENOENT") {
        atual = proximo;
        continue;
      }
      if (erro.code !== "EINVAL") throw erro;
      atual = await realpathNative(proximo);
      if (interno(atual)) return PROC_LINK;
      continue;
    }
    if (++saltos > 40) return CICLO;
    if (isAbsolute(destino)) atual = "/";
    partes.push(...destino.split("/").reverse());
  }
  return atual;
}

const pacoteOuScript = /\.(?:command|tool|app|scpt|scptd|applescript|workflow|terminal)$/;
const machO = new Set(["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca", "cafebabf", "bfbafeca"]);
// FAT, exFAT e NTFS não guardam permissões: o macOS mostra todo arquivo como 0755/0777 (como o
// Linux com vfat). Neles o bit x não diz nada e a decisão fica com o cabeçalho (#! ou Mach-O).
const semPermissoesReais = /^(?:msdos|exfat|ntfs|lifs)$/i;
let tabelaEmCache = null;
async function tipoDoVolume(alvo, { ler = lerTabelaMontagens } = {}) {
  try {
    if (!tabelaEmCache || Date.now() - tabelaEmCache.em > 5000) tabelaEmCache = { em: Date.now(), texto: await ler() };
    let melhor = null;
    for (const linha of tabelaEmCache.texto.split("\n")) {
      const campos = /^.+? on (\/.*) \(([^,() ]+)(?:, [^()]*)?\)$/.exec(linha);
      if (!campos) continue;
      const ponto = campos[1].replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
      if (dentroDe(alvo, ponto) && (!melhor || ponto.length > melhor.ponto.length)) melhor = { ponto, tipo: campos[2] };
    }
    return melhor?.tipo ?? null;
  } catch {
    tabelaEmCache = null;
    return null;
  }
}

export async function ehPrograma(alvo, info, { abrir = abrirSemSeguirLink, volume = tipoDoVolume } = {}) {
  // O Finder escolhe pelo nome até na criação, quando o chamador ainda fornece info=null.
  if (pacoteOuScript.test(larga(alvo))) return true;
  if (!info) {
    try { info = await lstat(alvo); } catch (erro) { return !ausente(erro); }
  }
  if (!info.isFile()) return false;
  // Sem tabela de montagens (falha ou prazo), vale o bit x: falha fechada.
  const bitVale = (info.mode & 0o111) !== 0 && !semPermissoesReais.test((await volume(alvo)) ?? "");
  if ((info.mode & 0o111) !== 0 && bitVale) return true;
  let arquivo;
  try {
    arquivo = await abrir(alvo);
    const aberto = await arquivo.stat();
    if (!aberto.isFile() || !identidade(info) || identidade(aberto) !== identidade(info) || ((aberto.mode & 0o111) && bitVale)) return true;
    const { bytesRead, buffer } = await arquivo.read(Buffer.alloc(4), 0, 4, 0);
    if (bytesRead < Math.min(4, aberto.size)) return true;
    return buffer.subarray(0, bytesRead).toString("latin1").startsWith("#!") ||
      machO.has(buffer.subarray(0, bytesRead).toString("hex"));
  } catch {
    return true;
  } finally {
    if (arquivo) await arquivo.close();
  }
}

const inicioPessoal = ["LaunchAgents", "LaunchDaemons", "StartupItems", "Scripts", "Services", "Workflows", "Application Scripts", "Preferences"];
export function rodaSozinho(alvo, home) {
  const real = larga(alvo), casa = larga(home);
  const sistema = real.replace(/^\/system\/volumes\/data(?=\/)/, "");
  // Inclui o nome escrito (mesmo se for link), o conteúdo dos pacotes e os plists da sessão.
  return rodaSozinhoPosix(real, casa) || pacoteOuScript.test(real) ||
    /\.(?:app|workflow|scptd)(?:\/|$)/.test(real) || inicioPessoal.some(pasta => dentroDe(real, join(casa, "Library", pasta))) ||
    dentroDe(sistema, "/Library/LaunchAgents") || dentroDe(sistema, "/Library/LaunchDaemons");
}

const nuvem = ["Library/CloudStorage", "Library/Mobile Documents"];
// Pastas que a busca recusa até como raiz (como /proc, /sys e /dev no Linux): dispositivos, a cópia
// firmlinked do volume de dados (/System/Volumes/Data repete /Users etc.), memória virtual e /.vol
// (acesso por número de inode). /Volumes fica de fora: um disco externo pedido pela pessoa é
// pesquisável, e o «Macintosh HD» que volta para / é um link, que a busca não segue.
export const pastasQueBuscaPula = Object.freeze(["/dev", "/System/Volumes", "/private/var/vm", "/.vol"]);
// Arquivos sob demanda (iCloud Drive, File Provider): a busca não desce sozinha, para não disparar
// downloads; começar dentro deles, a pedido, continua permitido (como o gvfs no Linux).
export function montagemDaSessao(alvo, home = pastaPessoal()) {
  return nuvem.some(pasta => dentroDe(alvo, join(home, pasta)));
}

function consultar(programa, argumentos, execFileImpl = execFile) {
  // Saída em inglês e sem variáveis que troquem o Xcode selecionado ou o fuso do ps.
  const opcoes = { shell: false, timeout: 2500, killSignal: "SIGKILL", maxBuffer: 2 ** 20, encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", TZ: "UTC0" } };
  return new Promise((ok, falhou) => execFileImpl(programa, argumentos, opcoes, (erro, saida, avisos) => {
    if (erro || avisos?.trim()) return falhou(Error("Consulta ao sistema indisponível."));
    ok(saida);
  }));
}

// lsof avisa no stderr (e sai com 1) quando não consegue examinar algum volume — snapshot do Time
// Machine, SMB, disco sem permissão —, mas a saída -F continua completa para as conexões TCP.
// Só para ele: stderr é ignorado e a saída 1 vale quando trouxe dados. Prazo estourado, sinal,
// outro código ou saída vazia continuam sendo falha; quem decide é o parser, que falha fechado.
function consultarLsof(argumentos, execFileImpl = execFile) {
  const opcoes = { shell: false, timeout: 2500, killSignal: "SIGKILL", maxBuffer: 2 ** 20, encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", TZ: "UTC0" } };
  return new Promise((ok, falhou) => execFileImpl("/usr/sbin/lsof", argumentos, opcoes, (erro, saida) => {
    const parcial = erro && erro.code === 1 && !erro.killed && !erro.signal && typeof saida === "string" && saida.length > 0;
    if (erro && !parcial) return falhou(Error("Consulta ao sistema indisponível."));
    ok(typeof saida === "string" ? saida : "");
  }));
}

export const lerTabelaMontagens = ({ execFileImpl } = {}) => consultar("/sbin/mount", [], execFileImpl);
const remota = /^(?:smbfs|smb3?|nfs4?|afpfs|webdav|cifs|ftpfs|ftp|macfuse|osxfuse|fusefs[^, ]*|fuse(?:\..+)?|sshfs|autofs|9p|afs|davfs|ncpfs|ceph|glusterfs|lustre|gpfs|beegfs)$/i;
export function montagensRemotas(tabela) {
  const pontos = new Set();
  for (const linha of tabela.split("\n")) {
    const campos = /^.+? on (\/.*) \(([^,() ]+)(?:, [^()]*)?\)$/.exec(linha);
    if (campos && remota.test(campos[2])) pontos.add(campos[1].replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8))));
  }
  return pontos;
}

export async function mesmoUsuarioDaConexao(socket, { uid = process.getuid(), execFileImpl } = {}) {
  const porta = n => Number.isInteger(n) && n > 0 && n <= 65535;
  if (socket?.remoteAddress !== "127.0.0.1" || socket.localAddress !== "127.0.0.1" ||
      !porta(socket.remotePort) || !porta(socket.localPort) || socket.remotePort === socket.localPort ||
      !Number.isSafeInteger(uid) || uid < 0) return false;
  const cliente = "127.0.0.1:" + socket.remotePort, servidor = "127.0.0.1:" + socket.localPort;
  try {
    // -i pode selecionar as duas direções. p/u sem f/n não prova a qual socket pertence o UID.
    const saida = await consultarLsof(["-w", "-nP", "-a", "-iTCP@" + cliente, "-sTCP:ESTABLISHED", "-Fpufn"], execFileImpl);
    const donos = [];
    let processo = false, dono = null, precisaNome = false, temPonta = false;
    for (const campo of saida.replace(/\n$/, "").split("\n")) {
      if (/^p[1-9]\d*$/.test(campo)) {
        if (precisaNome || (processo && !temPonta)) return false;
        processo = true;
        dono = null;
        temPonta = false;
      } else if (processo && dono === null && /^u\d+$/.test(campo)) {
        dono = Number(campo.slice(1));
      } else if (dono !== null && !precisaNome && /^f\d+$/.test(campo)) {
        precisaNome = true;
      } else if (precisaNome && campo.startsWith("n")) {
        const pontas = /^n([\d.]+):(\d+)->([\d.]+):(\d+)$/.exec(campo);
        if (!pontas || !isIPv4(pontas[1]) || !isIPv4(pontas[3]) || !porta(+pontas[2]) || !porta(+pontas[4])) return false;
        if (campo === "n" + cliente + "->" + servidor) donos.push(dono);
        precisaNome = false;
        temPonta = true;
      } else return false;
    }
    return temPonta && !precisaNome && donos.length === 1 && donos[0] === uid;
  } catch {
    return false;
  }
}

const pidValido = pid => Number.isSafeInteger(pid) && pid >= 1 && pid <= 0x7fffffff;
export async function encerrarArvore(pid, { matar = process.kill } = {}) {
  if (!pidValido(pid) || pid === 1) return false;
  try { matar(-pid, "SIGKILL"); return true; } catch { return false; }
}

async function geracao({ execFileImpl } = {}) {
  // kern.bootsessionuuid é fixo por boot (kern.boottime muda quando o relógio é ajustado).
  const saida = await consultar("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], execFileImpl);
  const boot = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.exec(saida.trim());
  if (!boot || /^[0-]+$/.test(boot[0])) throw Error("Geração do sistema indisponível.");
  return boot[0].toUpperCase();
}
export async function sessaoLogin(env = process.env, { execFileImpl, uid = process.getuid() } = {}) {
  return (await geracao({ execFileImpl })) + "/" + uid;
}
export async function marcaMaquina({ execFileImpl } = {}) {
  try {
    const saida = await consultar("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], execFileImpl);
    const campos = saida.split("\n").filter(linha => linha.includes('"IOPlatformUUID"'));
    const uuid = campos.length === 1 && /"IOPlatformUUID"\s*=\s*"([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})"\s*$/i.exec(campos[0])?.[1];
    if (uuid && !/^0{8}(?:-0{4}){3}-0{12}$/.test(uuid))
      return createHash("sha256").update("tcf-cloud-macos-v1\0" + uuid).digest("base64url");
  } catch {}
  throw Error("Identificador de instalação indisponível.");
}

export async function linhaDeComandoDoPid(pid, { execFileImpl } = {}) {
  if (!pidValido(pid)) return [];
  try {
    // ps achata os argumentos. Uma quebra interna torna a saída ambígua.
    const linha = (await consultar("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], execFileImpl)).replace(/\n$/, "");
    return linha && !/[\r\n\0]/.test(linha) ? [linha] : [];
  } catch { return []; }
}

// Processos duráveis: uma única implementação (a mesma que o executor filho resolve
// sozinho por processosDoSistema()), para a identidade gravada por um bater com a do outro.
export { processosMac as processos } from "./processos-posix.mjs";

// O git de /usr/bin pode abrir o instalador. Até um alias do atalho deve virar um git real do SDK.
export async function localizarGit({ env = process.env, home = pastaPessoal(env), stat: lerStat = stat,
  realpath: resolver = realDoDisco, execFileImpl } = {}) {
  const atalho = "/usr/bin/git";
  const casa = await resolver(home).catch(() => null);
  if (!casa) return null;
  let idAtalho;
  try {
    idAtalho = identidade(await lerStat(atalho, { bigint: true }));
    if (!idAtalho) return null;
  } catch (erro) {
    if (!ausente(erro)) return null;
  }
  const seguro = info => Number(info.uid) === 0 && (Number(info.mode) & 0o022) === 0;
  async function conferir(candidato) {
    const real = await resolver(candidato);
    if (!absolutoValido(real) || dentroDe(real, casa) || dentroDe(real, home)) return null;
    const info = await lerStat(real, { bigint: true });
    if (larga(real) === atalho || (idAtalho && identidade(info) === idAtalho)) return atalho;
    if (!identidade(info)) return null;
    if (!info.isFile() || !seguro(info) || (Number(info.mode) & 0o111) === 0) return null;
    // Um ancestral substituível também permitiria trocar o executável depois da conferência.
    for (let pasta = dirname(real); ; pasta = dirname(pasta)) {
      const dir = await lerStat(pasta);
      if (!dir.isDirectory() || !seguro(dir)) return null;
      if (pasta === "/") return real;
    }
  }
  for (const pasta of String(env.PATH ?? "").split(":").filter(absolutoValido)) {
    const real = await conferir(join(pasta, "git")).catch(() => null);
    if (!real) continue;
    if (real !== atalho) return real;
    const clt = await conferir("/Library/Developer/CommandLineTools/usr/bin/git").catch(() => null);
    if (clt && clt !== atalho) return clt;
    try {
      const selecionado = (await consultar("/usr/bin/xcode-select", ["-p"], execFileImpl)).trim();
      if (!absolutoValido(selecionado) || /[\r\n]/.test(selecionado)) continue;
      const git = await conferir(join(selecionado, "usr/bin/git"));
      if (git && git !== atalho) return git;
    } catch {}
  }
  return null;
}

const APLICATIVOS = Object.freeze(["Chromium", "Google Chrome", "Microsoft Edge", "Brave Browser"]);
function binarios(aplicativos, env) {
  const pastas = ["/Applications", join(pastaPessoal(env), "Applications")];
  return aplicativos.flatMap(app => pastas.map(dir => join(dir, app + ".app/Contents/MacOS", app)));
}
const solto = Object.freeze({ detached: true, stdio: "ignore", shell: false });
function abrirUrl(url, argumentos, spawnImpl) {
  const filho = spawnImpl("/usr/bin/open", [...argumentos, url.href], solto);
  filho.on("error", () => {});
  filho.unref();
  return filho;
}

export function abrirEndereco(url, { confirmarPartida = false, spawnImpl = spawn } = {}) {
  const endereco = new URL(url);
  if (!["http:", "https:"].includes(endereco.protocol)) throw Error("Só endereços HTTP e HTTPS são abertos.");
  const child = abrirUrl(endereco, [], spawnImpl);
  // A partida do processo não comprova que o navegador carregou a página.
  if (confirmarPartida) return new Promise(resolve => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
}
export function abrirNoChrome(url, { spawnImpl = spawn, existe = existsSync, env = process.env, exigirChrome = false } = {}) {
  const endereco = new URL(url);
  if (endereco.protocol !== "https:") throw Error("Só endereços HTTPS são abertos no Chrome.");
  const chrome = binarios(["Google Chrome"], env).some(existe);
  // O vínculo da conta funciona no navegador padrão. A loja da extensão não
  // funciona no Safari, então só a loja exige uma abertura confirmada do Chrome.
  if (exigirChrome) {
    if (!chrome) return { chrome: false };
    const loja = abrirUrl(endereco, ["-a", "Google Chrome"], spawnImpl);
    return new Promise(resolve => {
      const prazo = setTimeout(() => resolve(false), 10_000);
      const terminar = ok => { clearTimeout(prazo); resolve(ok ? { chrome: true } : false); };
      loja.once("error", () => terminar(false));
      loja.once("exit", codigo => terminar(codigo === 0));
    });
  }
  const filho = abrirUrl(endereco, chrome ? ["-a", "Google Chrome"] : [], spawnImpl);
  if (chrome) filho.once("exit", codigo => { if (codigo !== 0) abrirUrl(endereco, [], spawnImpl); });
  return { chrome };
}
export function extensaoChromeInstalada({ env = process.env, home = pastaPessoal(env), id, lstat: lstatImpl, readdir: readdirImpl } = {}) {
  if (!absolutoValido(home)) return Promise.resolve(null);
  // O auxiliar também confere os ancestrais: Library e Application Support não podem ser links.
  return extensaoEmPerfisChrome({ base: home, subpastas: ["Library", "Application Support", "Google", "Chrome"],
    id, pathImpl: caminho, lstatImpl, readdirImpl });
}

const arquivoPid = "janela.pid";
const perfilJanela = env => join(suporte(pastaPessoal(env)), "janela-perfil");
function argumentosJanela(url, env) {
  return ["--app=" + url, "--window-size=900,660", "--user-data-dir=" + perfilJanela(env), "--no-first-run",
    "--no-default-browser-check", "--disable-features=Translate"];
}
function enderecoLocal(texto) {
  const url = new URL(texto);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password)
    throw Error("A janela de configurações exige HTTP em 127.0.0.1.");
  return url;
}

const executavelVidro = env => join(pastaVidro(env), "electron/Electron.app/Contents/MacOS/Electron");

/** Só aceita o runtime oficial no lugar previsto, com o selo exato da arquitetura do processo. */
export function localizarElectron({ env = process.env, ler = readFileSync, lstatImpl = lstatSync,
  realpathImpl = realpathSync, arquitetura = process.arch } = {}) {
  // Sem HOME no ambiente recebido não se adivinha a pasta pessoal (teste com env {} não enxerga o runtime da máquina).
  if (env.TCF_RAIO_SEM_VIDRO === "1" || !env.HOME) return null;
  try {
    if (!["x64", "arm64"].includes(arquitetura)) return null;
    const pasta = pastaVidro(env), arquivo = executavelVidro(env), selo = join(pasta, "electron/tcf-runtime.txt");
    const info = lstatImpl(arquivo), marca = lstatImpl(selo);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o111) === 0 || (info.mode & 0o022) !== 0) return null;
    if (!marca.isFile() || marca.isSymbolicLink()) return null;
    // No macOS /var aponta para /private/var, e HOME também pode passar por links. A base é a
    // pasta vidro canônica: aceitamos esses ancestrais, mas nenhum redirecionamento dentro dela.
    const base = realpathImpl(pasta);
    if (realpathImpl(arquivo) !== join(base, "electron/Electron.app/Contents/MacOS/Electron") ||
        realpathImpl(selo) !== join(base, "electron/tcf-runtime.txt")) return null;
    if (ler(selo, "utf8") !== `${manifestoVidro.versao} ${manifestoVidro[arquitetura].sha256}`) return null;
    return arquivo;
  } catch { return null; }
}

/** A mesma janela de vidro do Linux; qualquer falha entrega uma entrada nova à janela comum. */
export function abrirJanela(url, opcoes = {}) {
  const { spawnImpl = spawn, env = process.env, localizar = localizarElectron } = opcoes;
  enderecoLocal(url);
  const electron = opcoes.electronPrevisto && env.TCF_RAIO_SEM_VIDRO !== "1" && localizar({ env });
  if (!electron) {
    const comum = opcoes.electronPrevisto ? opcoes.entradaReserva?.() : url;
    return comum ? abrirJanelaComum(comum, opcoes) : undefined;
  }
  return abrirJanelaVidro(url, electron, { ...opcoes, spawnImpl, env });
}

function abrirJanelaVidro(url, electron, opcoes) {
  const { spawnImpl, env, registrarPid, entradaReserva, aoFecharVidro, programa = dirname(process.execPath) } = opcoes;
  const args = ["--user-data-dir=" + join(pastaVidro(env), "perfil"), join(programa, "janela-vidro/painel.cjs"), url];
  const abrirReserva = () => {
    const reserva = entradaReserva ? entradaReserva() : url;
    return reserva ? abrirJanelaComum(reserva, opcoes) : undefined;
  };
  let filho;
  try {
    filho = spawnImpl(electron, args, { stdio: "ignore", detached: true,
      env: { ...env, TCF_JANELA_VIDRO_ICONE: join(programa, "logo.png"),
        TCF_JANELA_VIDRO_PAGINA_PID: String(process.pid), TCF_JANELA_VIDRO_GERENCIADA: "1" } });
  } catch { return abrirReserva(); }
  const registro = { pid: filho.pid, arquivo: arquivoPid, vidro: true };
  function terminou(codigo, sinal) {
    if (!registro.vidro) return; // error pode ser seguido de exit.
    registro.vidro = false;
    registro.pid = undefined;
    if (codigo === 0 && !sinal) return aoFecharVidro?.();
    try { registro.pid = abrirReserva()?.pid; }
    catch { aoFecharVidro?.(); }
  }
  filho.once("error", terminou);
  filho.once("exit", terminou);
  filho.unref();
  if (filho.pid) {
    try { registrarPid?.(filho.pid); }
    catch (erro) { registro.vidro = false; filho.kill(); throw erro; }
  }
  return registro;
}

function abrirJanelaComum(url, { spawnImpl = spawn, env = process.env, existe = existsSync, registrarPid } = {}) {
  const endereco = enderecoLocal(url);
  const programa = binarios(APLICATIVOS, env).find(existe);
  if (!programa) return abrirEndereco(endereco, { spawnImpl });
  const filho = spawnImpl(programa, argumentosJanela(endereco.href, env), solto);
  filho.on("error", () => abrirEndereco(endereco, { spawnImpl }));
  filho.unref();
  if (filho.pid) { try { registrarPid?.(filho.pid); } catch {} }
  return pidValido(filho.pid) ? { pid: filho.pid, arquivo: arquivoPid } : undefined;
}

export async function fecharJanelaAnterior(estado, { pidEsperado, ler = readFile, apagar = rm, linha = linhaDeComandoDoPid,
  matar = process.kill, env = process.env, programa: pastaPrograma = dirname(process.execPath),
  esperaMs = 5000, pausa = ms => new Promise(ok => setTimeout(ok, ms)) } = {}) {
  const registro = join(estado, arquivoPid);
  const lerPid = async () => {
    const texto = String(await ler(registro, "utf8")).trim();
    return /^[1-9]\d*$/.test(texto) ? Number(texto) : null;
  };
  const programas = binarios(APLICATIVOS, env);
  async function nossaJanela(pid) {
    const linhas = await linha(pid);
    if (linhas.length !== 1) return false;
    const comando = linhas[0];
    // ps achata os argumentos com espaços. Reconstruímos a linha inteira, como na janela comum,
    // para não confundir o nosso perfil com outro chamado, por exemplo, «perfil cópia».
    const inicioVidro = executavelVidro(env) + " --user-data-dir=" + join(pastaVidro(env), "perfil") +
      " " + join(pastaPrograma, "janela-vidro/painel.cjs") + " ";
    if (comando.startsWith(inicioVidro)) return comando === inicioVidro + enderecoLocal(comando.slice(inicioVidro.length)).href;
    const programa = programas.find(p => comando.startsWith(p + " --app="));
    if (!programa) return false;
    const url = comando.slice(programa.length + " --app=".length).split(" ", 1)[0];
    // Com espaços em Application Support, dividir o ps em argv inventaria limites.
    // Conferimos o comando emitido inteiro, inclusive o perfil absoluto com fim delimitado.
    return comando === [programa, ...argumentosJanela(enderecoLocal(url).href, env)].join(" ");
  }
  try {
    const pid = await lerPid();
    if (!pidValido(pid) || pid === 1 || pid === process.pid || (pidEsperado !== undefined && pid !== pidEsperado) || !(await nossaJanela(pid))) return false;
    await matar(pid, "SIGTERM");
    for (let passou = 0; passou < esperaMs && await nossaJanela(pid); passou += 250) await pausa(250);
    // O ps fornece texto, não um identificador de processo sinalizável. Sem prova atômica
    // contra reciclagem de PID, uma janela resistente ao TERM fica para o titular fechar.
    if (await nossaJanela(pid)) return false;
    if (pidEsperado === undefined && await lerPid() === pid) await apagar(registro, { force: true });
    return true;
  } catch { return false; }
}

/**
 * Traz para a frente a janela de vidro que já está aberta, sem fechar e reabrir (como o Windows e o Linux). A janela
 * sabe vir para a frente sozinha: recebe SIGUSR2 (janela-vidro/painel.cjs). Só a janela desta instalação, conferida
 * pela linha de comando inteira (runtime, perfil, painel.cjs e endereço local). false: não há janela nossa, ou é a
 * janela comum (um navegador não tem como ser puxado de fora sem Acessibilidade) — aí quem chama abre outra.
 */
export async function trazerJanelaParaFrente(estado, { vidro, ler = readFile, linha = linhaDeComandoDoPid, matar = process.kill,
  env = process.env, programa: pastaPrograma = dirname(process.execPath) } = {}) {
  if (vidro === false) return false;
  try {
    const texto = String(await ler(join(estado, arquivoPid), "utf8")).trim();
    if (!/^[1-9]\d*$/.test(texto)) return false;
    const pid = Number(texto);
    if (!pidValido(pid) || pid === 1 || pid === process.pid) return false;
    const linhas = await linha(pid);
    if (linhas.length !== 1) return false;
    const comando = linhas[0];
    const inicio = executavelVidro(env) + " --user-data-dir=" + join(pastaVidro(env), "perfil") +
      " " + join(pastaPrograma, "janela-vidro/painel.cjs") + " ";
    if (!comando.startsWith(inicio) || comando !== inicio + enderecoLocal(comando.slice(inicio.length)).href) return false;
    await matar(pid, "SIGUSR2");
    return true;
  } catch { return false; }
}

const perfilChromium = env => join(suporte(pastaPessoal(env)), "chromium-perfil");
export function abrirNavegadorTcf({ extensao, pagina, publicKey, abertura, gravarPrograma = gravarProgramaNaExtensao,
  copiar = copiarExtensaoParaPerfil, renovar = renovarExtensaoNoPerfil, env = process.env, existe = existsSync, spawnImpl = spawn } = {}) {
  if (pagina !== "https://chatgpt.com/") throw Error("Página inválida para o navegador do TCF Raio.");
  // Só o Chromium admite carregar a extensão desempacotada no perfil exclusivo do TCF.
  const programa = binarios(["Chromium"], env).find(existe);
  if (!programa || !absolutoValido(extensao) || !existe(join(extensao, "manifest.json"))) return false;
  const perfil = perfilChromium(env);
  if (publicKey !== undefined) extensao = copiar({ extensao, perfil });
  renovar({ extensao, perfil });
  if (publicKey !== undefined) gravarPrograma({ extensao, publicKey, abertura });
  let filho;
  try {
    filho = spawnImpl(programa, ["--user-data-dir=" + perfil, "--load-extension=" + extensao,
      "--no-first-run", "--no-default-browser-check", ...SEM_CONGELAR, pagina], solto);
  } catch { return false; }
  return new Promise(ok => {
    filho.once("error", () => ok(false));
    filho.once("spawn", () => {
      filho.unref();
      ok(pidValido(filho.pid));
    });
  });
}
export function gravarConfiguracaoNavegador({ tarefa, env = process.env, gravar = gravarConfiguracaoNaExtensao }) {
  return gravar({ ...tarefa, extensao: join(perfilChromium(env), "tcf-extensao") });
}

export function iniciarAgente({ env = process.env, programa = pastasDoPrograma(pastaPessoal(env))[0],
  spawnImpl = spawn, lstatSyncImpl = lstatSync } = {}) {
  if (!absolutoValido(programa)) return false;
  const lancador = join(programa, "tcf-raio-agent");
  try {
    const info = lstatSyncImpl(lancador);
    if (info.isSymbolicLink() || !info.isFile() || !(info.mode & 0o111)) return false;
    const filho = spawnImpl(lancador, [], { ...solto, env });
    filho.on("error", () => {});
    filho.unref();
    return pidValido(filho.pid);
  } catch { return false; }
}
