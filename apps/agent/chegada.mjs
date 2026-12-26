import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { validPairingClaim } from "./pair.mjs";

export const ACESSO_ESCOLHIDO = "acesso-escolhido";

// Compatibilidade de atualização. O histórico dispensa só a apresentação inicial.
// Não concede permissões, não confirma o vínculo e nunca comprova o OAuth.
export async function acessoDaInstalacao({ statePath, file, primeirosPassos, ultimaChamadaConcluida }) {
  const existe = path => stat(path).then(() => true, () => false);
  return !primeirosPassos || Boolean(ultimaChamadaConcluida) ||
    await existe(join(statePath, ACESSO_ESCOLHIDO)) || await existe(file);
}

// Uma instância por janela. A identidade nunca é enviada à UI. Login no site
// não é vínculo. Um pedido pendente não libera a etapa de arquivos.
export function estadoDoVinculo() {
  let ultimoAparelho, geracaoVinculo;
  return vinculo => {
    const completo = Boolean(vinculo?.origin && vinculo.device && vinculo.privateKey);
    const aparelho = completo && !vinculo.verification ? JSON.stringify([vinculo.origin, vinculo.device]) : null;
    if (aparelho !== ultimoAparelho) {
      ultimoAparelho = aparelho;
      geracaoVinculo = aparelho ? randomUUID() : undefined;
    }
    const confirmando = completo && Boolean(vinculo.verification) && (vinculo.pairState === "confirming" || vinculo.pairMessage === "Confirmando o vínculo…");
    const pendente = completo && Boolean(vinculo.verification) && Number(vinculo.expires) > Date.now();
    return {
      ...(pendente && !confirmando && /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(vinculo.shortCode) ? { codigoVinculo: vinculo.shortCode } : {}),
      ...(pendente && !confirmando && validPairingClaim(vinculo.claim) ? { contaVinculo: { id: vinculo.claim.id, email: vinculo.claim.email, conferencia: vinculo.claim.conferencia } } : {}),
      ...((pendente || confirmando || vinculo?.pairState === "expired") && typeof vinculo.pairMessage === "string" ? { mensagemVinculo: vinculo.pairMessage.slice(0, 240) } : {}),
      ...(confirmando ? { confirmandoVinculo: true, mensagemVinculo: typeof vinculo.pairMessage === "string" ? vinculo.pairMessage.slice(0, 240) : "Confirmando o vínculo…" } : {}),
      renovarCodigo: completo && Boolean(vinculo.verification) && !confirmando && (!pendente || vinculo.pairState === "cancelled"),
      vinculado: completo && !vinculo.verification,
      geracaoVinculo,
      pendente,
    };
  };
}
