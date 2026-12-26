#!/usr/bin/env node
// Auxiliar nativo da extensão «TCF Raio Navegador» (Native Messaging do Chrome).
//
// O instalador registra este programa no navegador com o nome br.com.tcfraio.navegador e
// `allowed_origins` só com a extensão da loja: o Chrome garante que só ela o chama. Ele responde
// à consulta de porta ou de chave pública do componente local e
// sai. Com ela a extensão reconhece o programa certo na conexão 127.0.0.1 (que continua assinada
// pela chave privada) sem dispensar código nem clique no Windows. Nada de página, comando ou segredo passa
// por aqui; a chave privada nunca sai do processo.
//
// Protocolo: cada mensagem é um JSON UTF-8 precedido do tamanho em 4 bytes na ordem nativa.
// Pedido {"tipo":"chave","versao":1} → resposta {"versao":1,"publicKey":"<SPKI base64>"|null}.
// Pedido {"tipo":"localizar","versao":2} → somente a pista numérica local ou null.
// Qualquer outra coisa: sai sem responder (a extensão Windows recusa o vínculo).
import { createPrivateKey, createPublicKey } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir, endianness } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const NOME_DO_AUXILIAR = "br.com.tcfraio.navegador";
/** Só a extensão publicada na Chrome Web Store. O ID sem compactação fica de fora: a `key` dele é pública. */
export const ORIGENS_PERMITIDAS = ["chrome-extension://iioleahgjhiimbndaibfojkkbddpdloi/"];
const MAX_PEDIDO = 4096;
const MAX_IDENTIDADE = 16 * 1024;
const PRAZO_MS = 2000;

/** Onde o componente de navegador guarda a identidade; o mesmo lugar que o programa dá ao daemon. */
export function caminhoDaIdentidade(env = process.env, plataforma = process.platform, home = homedir()) {
  if (plataforma === "win32") {
    const base = env.LOCALAPPDATA;
    if (!base) return null;
    return win32.join(base, "TCF Raio", "estado", "navegador", "identity.json");
  }
  // Mac: a mesma pasta de estado da camada (sistema/macos.mjs). Sem HOME absoluto, nada é lido.
  if (plataforma === "darwin") {
    const pessoal = env.HOME || home;
    if (typeof pessoal !== "string" || !posix.isAbsolute(pessoal)) return null;
    return posix.join(pessoal, "Library", "Application Support", "TCF Raio", "estado", "navegador", "identity.json");
  }
  return posix.join(env.XDG_STATE_HOME || posix.join(home, ".local/state"), "tcf-cloud-desktop", "navegador", "identity.json");
}

/**
 * O texto de identity.json, só se for um arquivo comum de até 16 KiB: um link, uma FIFO (que
 * prenderia a leitura), uma pasta ou um arquivo grande nunca são lidos.
 */
export function lerIdentidade(arquivo) {
  const antes = lstatSync(arquivo);
  if (!antes.isFile() || antes.size > MAX_IDENTIDADE) throw Error("identidade fora do formato");
  // Sem seguir link e sem esperar: um arquivo trocado depois do lstat não desvia nem prende.
  const fd = openSync(arquivo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_IDENTIDADE || info.ino !== antes.ino || info.dev !== antes.dev) throw Error("identidade trocada");
    const dados = Buffer.alloc(MAX_IDENTIDADE + 1);
    let total = 0, lido;
    while (total < dados.length && (lido = readSync(fd, dados, total, dados.length - total, null)) > 0) total += lido;
    if (total > MAX_IDENTIDADE) throw Error("identidade grande demais");
    return dados.subarray(0, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** A chave pública (SPKI, base64) derivada da privada do arquivo, ou null. Nunca devolve nem registra a privada. */
export function chavePublica(arquivo, ler = lerIdentidade) {
  try {
    const identidade = JSON.parse(ler(arquivo, "utf8"));
    if (typeof identidade?.privateKey !== "string" || typeof identidade?.publicKey !== "string") return null;
    const derivada = createPublicKey(createPrivateKey(identidade.privateKey)).export({ type: "spki", format: "der" }).toString("base64");
    // Arquivo incoerente (pública que não é a da privada): não afirma nada.
    return derivada === identidade.publicKey ? derivada : null;
  } catch {
    return null;
  }
}

export function moldura(objeto, ordem = endianness()) {
  const corpo = Buffer.from(JSON.stringify(objeto), "utf8");
  const tamanho = Buffer.alloc(4);
  if (ordem === "LE") tamanho.writeUInt32LE(corpo.length);
  else tamanho.writeUInt32BE(corpo.length);
  return Buffer.concat([tamanho, corpo]);
}

/** Lê um pedido completo do início de `dados`: o objeto, `null` se ainda falta, ou `false` se é inválido. */
export function lerPedido(dados, ordem = endianness()) {
  if (dados.length < 4) return null;
  const tamanho = ordem === "LE" ? dados.readUInt32LE(0) : dados.readUInt32BE(0);
  if (tamanho === 0 || tamanho > MAX_PEDIDO) return false;
  if (dados.length < 4 + tamanho) return null;
  try {
    const pedido = JSON.parse(dados.subarray(4, 4 + tamanho).toString("utf8"));
    return pedido && typeof pedido === "object" && !Array.isArray(pedido) ? pedido : false;
  } catch {
    return false;
  }
}

/** A resposta para um pedido, ou null quando não é para responder. */
export function responder(pedido, origem, arquivo, ler) {
  if (!ORIGENS_PERMITIDAS.includes(origem)) return null;
  if (pedido?.tipo === "localizar" && pedido.versao === 2) {
    let porta = null;
    try {
      if (arquivo && process.platform === "win32") {
        const valor = JSON.parse(lerIdentidade(win32.join(win32.dirname(arquivo), "daemon.json"))).port;
        if (Number.isInteger(valor) && valor >= 19710 && valor <= 19721) porta = valor;
      }
    } catch { /* sem pista, a extensão faz busca limitada */ }
    return { versao: 2, porta };
  }
  if (pedido?.tipo !== "chave" || pedido?.versao !== 1) return null;
  return { versao: 1, publicKey: arquivo ? chavePublica(arquivo, ler) : null };
}

export function executar({ entrada = process.stdin, saida = process.stdout, argv = process.argv, env = process.env, sair = (c) => process.exit(c) } = {}) {
  // O Chrome passa a origem de quem chamou como primeiro argumento (no Windows vem também o
  // identificador da janela, depois dela).
  const origem = argv.slice(2).find((a) => a.startsWith("chrome-extension://")) ?? "";
  let dados = Buffer.alloc(0);
  let feito = false;
  const fim = (codigo) => {
    if (feito) return;
    feito = true;
    clearTimeout(prazo);
    sair(codigo);
  };
  const prazo = setTimeout(() => fim(1), PRAZO_MS);
  entrada.on("data", (pedaco) => {
    if (feito) return;
    dados = Buffer.concat([dados, pedaco]);
    if (dados.length > MAX_PEDIDO + 4) return fim(1);
    const pedido = lerPedido(dados);
    if (pedido === null) return;
    const resposta = pedido === false ? null : responder(pedido, origem, caminhoDaIdentidade(env));
    if (!resposta) return fim(1);
    saida.write(moldura(resposta), () => fim(0));
  });
  entrada.on("end", () => fim(1));
  entrada.on("error", () => fim(1));
}

// Executado pelo invólucro (não importado pelos testes)? Compara os caminhos reais: o Node abre o
// módulo pelo caminho real, e um link na pasta (/home → /var/home), «%» ou «#» no caminho não
// podem deixar o auxiliar mudo.
function principal(arquivo = process.argv[1]) {
  if (!arquivo) return false;
  try {
    return realpathSync(arquivo) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (principal()) executar();
