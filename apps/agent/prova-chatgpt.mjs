// Prova local de uso: só horários, sem argumentos, resultados ou dados da conta.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gravarJsonAtomico } from "./configurador.mjs";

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
export function provaDestaTentativa(inicio, chamada) {
  return Number.isFinite(inicio) && inicio > 0 && chamada?.recebidaEm > inicio &&
    chamada.concluidaEm >= chamada.recebidaEm && chamada.concluidaEm <= Date.now();
}
