// Desinstalar tira o computador da conta: `desktop.mjs --desvincular`, chamado só pelo
// desinstalador (linha de comando; nenhuma página nem servidor local chega aqui). Assina com a
// chave do vínculo e chama POST /pair/revoke. Não apaga nada do disco: quem apaga é o desinstalador.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { importJWK } from "jose";
import { revokeDevice } from "./pair.mjs";
import { ORIGENS_RENOMEADAS } from "../../packages/protocol/conexao.mjs";

/** Códigos de saída: 0 só quando o serviço confirmou. */
export const SAIDA_DESVINCULAR = Object.freeze({ REVOGADO: 0, ERRO: 1, SEM_VINCULO: 3, SEM_CONFIRMACAO: 4, RECUSADO: 5 });
const PAINEL = " Se ele ainda aparece no painel, use Revogar aparelho.";
export const LINHA_SEM_CONFIRMACAO = "Não foi possível tirar este computador da conta agora (sem resposta do serviço)." + PAINEL;
// Três tentativas: prazo de 4 s em cada uma e esperas de 1 s e 2 s entre elas (≤ 15 s no total).
const TENTATIVAS = 3;

function origemValida(valor) {
  const url = new URL(valor);
  if (url.protocol !== "https:" || url.origin !== valor || url.username || url.password) throw Error("endereço inválido");
  return ORIGENS_RENOMEADAS[url.origin] ?? url.origin;
}

export async function desvincular({
  statePath,
  fetch: fetchImpl = globalThis.fetch,
  pausa = (ms, signal) => sleep(ms, undefined, { signal }),
  prazoTentativaMs = 4000,
  esperasMs = [1000, 2000],
  prazoTotalMs = 15_000,
}) {
  const fim = (codigo, linha) => ({ codigo, linha });
  let vinculo;
  try {
    vinculo = JSON.parse(await readFile(join(statePath, "vinculo.json"), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fim(SAIDA_DESVINCULAR.SEM_VINCULO, "Este computador não estava vinculado a uma conta.");
    return fim(SAIDA_DESVINCULAR.ERRO, "Não consegui ler o vínculo deste computador." + PAINEL);
  }
  if (!vinculo?.origin || typeof vinculo.device !== "string" || !vinculo.privateKey)
    return fim(SAIDA_DESVINCULAR.SEM_VINCULO, "Este computador não estava vinculado a uma conta.");
  // Vínculo ainda à espera da confirmação: se o serviço recusar, ele não estava na conta.
  const pendente = Boolean(vinculo.verification);
  let origem, privateKey;
  try {
    origem = origemValida(vinculo.origin);
    privateKey = await importJWK(vinculo.privateKey, "EdDSA");
  } catch {
    return fim(SAIDA_DESVINCULAR.ERRO, "O vínculo deste computador está ilegível." + PAINEL);
  }
  const total = AbortSignal.timeout(prazoTotalMs);
  let motivo = "sem conexão com o serviço";
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa++) {
    if (tentativa > 0) {
      try {
        await pausa(esperasMs[Math.min(tentativa - 1, esperasMs.length - 1)], total);
      } catch {
        break;
      }
    }
    if (total.aborted) break;
    const signal = AbortSignal.any([total, AbortSignal.timeout(prazoTentativaMs)]);
    let r;
    try {
      r = await revokeDevice({ origin: origem, device: vinculo.device, privateKey, send: (request) => fetchImpl(request, { signal }) });
    } catch {
      motivo = "sem conexão com o serviço";
      continue;
    }
    if (r.revoked) return fim(SAIDA_DESVINCULAR.REVOGADO, "Este computador saiu da sua conta.");
    if (r.status === 401) {
      if (pendente) return fim(SAIDA_DESVINCULAR.SEM_VINCULO, "Este computador não estava vinculado a uma conta.");
      return fim(SAIDA_DESVINCULAR.RECUSADO, "O serviço recusou a saída deste computador (" + (r.code ?? "401") + ")." + PAINEL);
    }
    motivo = r.status === 429 ? "muitos pedidos seguidos" : r.status >= 500 ? "serviço indisponível: " + (r.code ?? r.status) : "resposta inesperada: " + r.status;
    // Só falta de rede, 429 e 5xx valem nova tentativa.
    if (r.status !== 429 && r.status < 500) break;
  }
  return fim(SAIDA_DESVINCULAR.SEM_CONFIRMACAO, "Não foi possível tirar este computador da conta agora (" + motivo + ")." + PAINEL);
}
