import { desafioUnico, desafios } from "../../packages/protocol/desafio.mjs";
import { sistema } from "./sistema/index.mjs";
import { createHash, randomUUID } from "node:crypto";
// Prova local de uso: só horários, sem argumentos, resultados ou dados da conta.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gravarJsonAtomico } from "./estado-local.mjs";

const ARQUIVO = "chatgpt-ultima-chamada.json";
const filas = new Map();
export async function lerChamadaConcluida(statePath) {
  try {
    const dado = JSON.parse(await readFile(join(statePath, ARQUIVO), "utf8"));
    if (Number.isFinite(dado.recebidaEm) && dado.recebidaEm > 0 && Number.isFinite(dado.concluidaEm) &&
        dado.concluidaEm >= dado.recebidaEm && dado.concluidaEm <= Date.now())
      return { recebidaEm: dado.recebidaEm, concluidaEm: dado.concluidaEm };
  } catch {}
  return null;
}
export function registrarChamadaConcluida(statePath, recebidaEm) {
  const concluidaEm = Date.now();
  // Uma chamada antiga que termina atrasada não apaga a prova de uma chamada mais nova.
  const escrita = (filas.get(statePath) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const anterior = await lerChamadaConcluida(statePath);
    if (!anterior || recebidaEm >= anterior.recebidaEm)
      await gravarJsonAtomico(join(statePath, ARQUIVO), { recebidaEm, concluidaEm });
  });
  filas.set(statePath, escrita);
  return escrita.finally(() => { if (filas.get(statePath) === escrita) filas.delete(statePath); });
}
export function usoPosterior(inicio, chamada) {
  return Number.isFinite(inicio) && inicio > 0 && chamada?.recebidaEm > inicio &&
    chamada.concluidaEm >= chamada.recebidaEm && chamada.concluidaEm <= Date.now();
}

// O MCP transporta a tarefa, mas não a identidade da conversa. A tarefa é
// pública, aleatória e sem nota. Não é credencial e não libera permissões.
const ATIVA = "chatgpt-teste.json", RECIBO = "chatgpt-teste-recibo.json";
const validade = 10 * 60_000;
const hash = valor => createHash("sha256").update(valor).digest("hex");
const ler = (pasta, nome) => readFile(join(pasta, nome), "utf8").then(JSON.parse).catch(falhaDeLeitura);
const temporaria = erro => ["EBUSY", "EAGAIN", "EMFILE", "ENFILE", "EPERM", "EACCES"].includes(erro?.code);
function falhaDeLeitura(erro) {
  if (temporaria(erro)) throw erro;
  return null;
}
async function aparelho(pasta) {
  const vinculo = await readFile(join(pasta, "vinculo.json")).catch(falhaDeLeitura);
  return vinculo && hash(pasta + ":" + hash(vinculo));
}

export function novoTeste(nome = "TCF Raio", restrito = false, home = sistema.pastaPessoal()) {
  const tarefa = "tcf-teste-" + randomUUID();
  // Só nomes públicos diretamente sob a pasta pessoal. expandirTil resolve
  // a raiz no agente e a guarda de leitura continua obrigatória.
  const padrao = ["Videos", "Documents", "Downloads", "Pictures", "Music", "Desktop"];
  const pasta = Array.isArray(restrito) && restrito.length === 1 &&
    padrao.find(nome => join(home, nome) === restrito[0]);
  const raiz = pasta ? "~/" + pasta : restrito ? "uma pasta já permitida (pergunte qual antes de chamar)" : "a pasta pessoal (.)";
  const pedido = "Use o " + nome + " para chamar somente retomada_ler com raiz " + raiz +
    " e tarefa " + tarefa + ". Informe apenas se retornou existe=false. Não crie nada.";
  return { tarefa, pedido };
}

// Esta busca não cria arquivos e não publica caminhos personalizados no pedido.
export function novoTesteOficial(pastas, home = sistema.pastaPessoal(), camada = sistema) {
  if (pastas !== null && !pastas?.length) return null;
  const tarefa = "tcf-oficial-" + randomUUID();
  const padrao = ["Videos", "Documents", "Downloads", "Pictures", "Music", "Desktop"];
  const pasta = padrao.find(nome => pastas?.some(dir =>
    camada.mesmoCaminho(dir, camada.expandirTil("~/" + nome, home))));
  const raiz = pasta ? "~/" + pasta : pastas?.length
    ? "uma pasta permitida (pergunte o caminho antes de buscar)"
    : "a pasta pessoal (.)";
  const pedido = "Use somente o TCF Raio oficial com o raio amarelo. Faça uma única busca por nome " +
    "(find_files_by_name) em " + raiz + " pelo texto exato " + tarefa +
    ". Não abra nem altere arquivos. Informe apenas se a busca foi executada.";
  return { tarefa, pedido };
}

export async function prepararTeste(pasta, id, tarefa) {
  const local = await aparelho(pasta);
  if (!local) return false;
  await gravarJsonAtomico(join(pasta, ATIVA), { id, local, alvo: hash(tarefa), pronto: Date.now() });
  return true;
}

async function vigente(pasta, id) {
  const teste = await ler(pasta, ATIVA);
  if (!teste?.local || !id || teste.id !== id || !(teste.pronto <= Date.now() && Date.now() - teste.pronto < validade)) return null;
  return teste.local === await aparelho(pasta) ? teste : null;
}

// Um único agente liquida os recibos. Serializar também conclusões concorrentes.
const liquidando = new Map();
export async function registrarTeste(pasta, tarefa, inicio, origemOAuth) {
  // Uma busca de versão antiga encerra a espera sem virar prova.
  if (typeof origemOAuth !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(origemOAuth)) origemOAuth = null;
  const escrita = (liquidando.get(pasta) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const ativa = await ler(pasta, ATIVA);
    if (!ativa || !(inicio > ativa.pronto)) return;
    const unico = desafioUnico(tarefa);
    if (!unico && !desafios(tarefa).some(item => hash(item) === ativa.alvo)) return;
    if (unico && hash(unico) !== ativa.alvo) return;
    const teste = await vigente(pasta, ativa.id);
    if (!teste || teste.alvo !== ativa.alvo || (await ler(pasta, RECIBO))?.alvo === teste.alvo) return;
    await gravarJsonAtomico(join(pasta, RECIBO), { ...teste, ...(unico ? { origemOAuth } : { formato: true, origemOAuth: null }), recebidaEm: inicio, concluidaEm: Date.now() });
  });
  liquidando.set(pasta, escrita);
  try { await escrita; } finally { if (liquidando.get(pasta) === escrita) liquidando.delete(pasta); }
}

export async function provaDestaTentativa(pasta, id) {
  return Boolean((await estadoDaProva(pasta, id)).origem);
}

export async function estadoDaProva(pasta, id) {
  try { return await conferirRecibo(pasta, id); }
  catch (erro) {
    if (temporaria(erro)) return { temporaria: true };
    throw erro;
  }
}

async function conferirRecibo(pasta, id) {
  const teste = await vigente(pasta, id);
  if (!teste) return { encerrada: true };
  const recibo = await ler(pasta, RECIBO);
  if (recibo?.id !== id || recibo.local !== teste.local || recibo.alvo !== teste.alvo ||
      recibo.pronto !== teste.pronto || !usoPosterior(teste.pronto, recibo)) return {};
  if (recibo.formato === true) return { formato: true };
  return typeof recibo.origemOAuth === "string" && /^[A-Za-z0-9_-]{43}$/.test(recibo.origemOAuth)
    ? { origem: recibo.origemOAuth } : { incompativel: true };
}
