// Escolhe a camada do sistema operacional pelo process.platform (ou pelo parâmetro, nos
// testes). Sistema desconhecido: o agente NÃO inicia. Nada aqui cai para o Linux por omissão.
// O Mac (darwin) tem camada própria (macos.mjs), conferida pelo mesmo contrato.
import * as linux from "./linux.mjs";
import * as windows from "./windows.mjs";
import * as macos from "./macos.mjs";
import { SistemaNaoSuportado, conferirContrato } from "./contrato.mjs";

export { SistemaNaoSuportado, conferirContrato };

const CAMADAS = { linux, win32: windows, darwin: macos };

/** A camada conferida do sistema `plataforma`; lança SistemaNaoSuportado se não houver. */
export function escolherSistema(plataforma = process.platform) {
  if (!Object.hasOwn(CAMADAS, plataforma))
    throw new SistemaNaoSuportado(
      "O TCF Raio ainda não funciona neste sistema (" + String(plataforma) + "). Há versões para Linux, Windows e Mac.",
    );
  if (plataforma === "win32" && process.platform === "win32") windows.ativarExperimento();
  return conferirContrato(CAMADAS[plataforma]);
}

/**
 * Uma camada que recusa tudo, para um sistema sem suporte: qualquer uso lança o mesmo erro
 * (nada é permitido por engano). `suportado` é false, e quem inicia o agente confere isso.
 */
function naoSuportado(erro) {
  return new Proxy(
    { suportado: false, erro },
    {
      get(alvo, nome) {
        if (nome in alvo || typeof nome === "symbol" || nome === "then") return alvo[nome];
        throw erro;
      },
    },
  );
}

/** A camada deste computador. */
export const sistema = (() => {
  try {
    return escolherSistema(process.platform);
  } catch (erro) {
    return naoSuportado(erro);
  }
})();

/** Para na partida quando o sistema não tem camada: o agente não inicia. */
export function exigirSistema(camada = sistema) {
  if (camada?.suportado !== true) throw camada?.erro ?? new SistemaNaoSuportado("Sistema não suportado.");
  return camada;
}
