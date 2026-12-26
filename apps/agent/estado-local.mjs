import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { sistema } from "./sistema/index.mjs";

export async function gravarJsonAtomico(file, data, camada = sistema) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const out = await open(temp, "wx", 0o600);
    try {
      await out.writeFile(JSON.stringify(data));
      await out.sync();
    } finally {
      await out.close();
    }
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  await camada.sincronizarPasta(dirname(file));
}

export function extrairIdPedido(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.id === "string" && parsed.id.trim()) return parsed.id.trim();
  } catch {}
  return text.split(/\r?\n/, 1)[0]?.trim() || null;
}

// Pedido da janela («Vincular computador»): o agente abre o navegador na confirmação do vínculo.
export const PEDIDO_VINCULAR = "vincular-pela-janela";
export const PEDIDO_LIGAR_COMPUTADOR = "ligar-computador-pela-janela";
// Marca de que o dono já passou pelos «Primeiros passos» (a janela volta a abrir em Geral).
export const PRIMEIROS_PASSOS_FEITOS = "primeiros-passos-feitos";
