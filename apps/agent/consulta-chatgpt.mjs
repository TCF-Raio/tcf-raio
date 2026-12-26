import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { gravarJsonAtomico } from "./estado-local.mjs";

// Mesmo transporte local do guia, com arquivos independentes e sem ler a chave.
// O agente anterior respondia sobre qualquer autorização. Não misturar os recibos.
const PEDIDO = "consultar-arquivos-chatgpt";
const RESPOSTA = PEDIDO + ".resultado.json";
const PRAZO = 8000;

async function geracao(pasta) {
  const marca = async nome => {
    const s = await lstat(join(pasta, nome), { bigint: true });
    if (!s.isFile()) throw Error();
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join("-");
  };
  const pid = Number(await readFile(join(pasta, "agente.pid"), "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 1) throw Error();
  process.kill(pid, 0);
  return [pid, await marca("agente.pid"), await marca("vinculo.json")].join(":");
}

const vigente = inicio => Date.now() >= inicio && Date.now() - inicio < PRAZO;
const ler = arquivo => readFile(arquivo, "utf8").then(JSON.parse).catch(() => null);

// Uma única espera por janela. O polling local nunca repete a chamada ao serviço.
export function consultaDoPainel(pasta) {
  let ocupada = false, aguardandoProva = false, ultima;
  const verificar = async (cancelada, origemOAuth) => {
    // Um único par de arquivos IPC. Só uma confirmação pode esperar atrás
    // da pré-consulta. Consultas comuns nunca furam a fila.
    if (aguardandoProva) return null;
    if (ocupada) {
      if (!origemOAuth) return null;
      aguardandoProva = true;
      const ate = performance.now() + 2000;
      try {
        while (ocupada && !cancelada() && performance.now() < ate) await esperar(40);
        if (ocupada || cancelada()) return null;
      } finally { aguardandoProva = false; }
    }
    ocupada = true;
    ultima = null;
    const inicio = Date.now(), id = randomUUID();
    try {
      const alvo = await geracao(pasta);
      if (cancelada()) return null;
      await gravarJsonAtomico(join(pasta, PEDIDO), { id, inicio, alvo, origemOAuth });
      while (!cancelada() && vigente(inicio)) {
        await esperar(120);
        if (await geracao(pasta) !== alvo) return null;
        const r = await ler(join(pasta, RESPOSTA));
        if (r?.id !== id) continue;
        if (r.alvo !== alvo || await geracao(pasta) !== alvo) return null;
        if (origemOAuth && r.origemOAuth === undefined) return "incompativel";
        if (r.origemOAuth !== origemOAuth) return null;
        if (origemOAuth && ["incompativel", "recusada"].includes(r.ativa)) return r.ativa;
        if (typeof r.ativa !== "boolean") return null;
        if (cancelada() || !vigente(inicio)) return null;
        ultima = { alvo, inicio };
        return r.ativa;
      }
    } catch { /* Sem agente, vínculo ou leitura confiável. */ }
    finally { ocupada = false; }
    return null;
  };
  verificar.invalidada = async () => {
    const u = ultima;
    if (!u) return false;
    return Date.now() - u.inicio > 30000 || await geracao(pasta).catch(() => null) !== u.alvo;
  };
  return verificar;
}

// Uma instância por vínculo. A geração inicial nunca acompanha troca de aparelho.
export async function consultasDoAgente(pasta, sessao, consultar) {
  const original = await geracao(pasta).catch(() => null);
  const pedido = join(pasta, PEDIDO), tomado = pedido + ".lendo";
  let emCurso = false, encerrado = false;
  async function verificar() {
    if (encerrado || emCurso || !original) return;
    emCurso = true;
    try {
      await rename(pedido, tomado);
      const p = await ler(tomado);
      await rm(tomado, { force: true });
      if (!p || typeof p.id !== "string" || !/^[a-f0-9-]{36}$/.test(p.id) || !Number.isSafeInteger(p.inicio)) return;
      const atual = sessao();
      const valida = async () => p.alvo === original && original.startsWith(process.pid + ":") &&
        await geracao(pasta) === original && atual && sessao() === atual && !encerrado && vigente(p.inicio);
      let ativa = null;
      if ((p.origemOAuth === undefined || (typeof p.origemOAuth === "string" && /^[A-Za-z0-9_-]{43}$/.test(p.origemOAuth))) && await valida()) {
        const valor = await consultar(p.origemOAuth).catch(() => null);
        if ((typeof valor === "boolean" || (p.origemOAuth && ["incompativel", "recusada"].includes(valor))) && await valida()) ativa = valor;
      }
      if (!encerrado) await gravarJsonAtomico(join(pasta, RESPOSTA), { id: p.id, alvo: original, origemOAuth: p.origemOAuth, ativa });
    } catch { /* Ausência de pedido ou falha de leitura. Nunca repetir a consulta. */ }
    finally { emCurso = false; }
  }
  return { verificar, fechar() { encerrado = true; } };
}
