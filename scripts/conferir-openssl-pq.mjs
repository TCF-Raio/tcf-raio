// Confere que o Node embutido no pacote negocia a troca de chaves híbrida pós-quântica
// (X25519MLKEM768, ML-KEM-768 do FIPS 203 junto com X25519) com o relay e o site.
// O OpenSSL 3.5 ou mais novo já oferece esse grupo por padrão (com queda automática para o
// X25519 clássico se o outro lado não aceitar); o 3.0 dos Node 20 e dos primeiros Node 22 não tem.
// Sem argumento: o Node que roda este script (o .deb embute este mesmo binário).
// Com argumento: o node.exe do ZIP do Windows, que não roda aqui; a versão é lida no binário.
import { readFileSync } from "node:fs";
import { createSecureContext } from "node:tls";
import { fileURLToPath } from "node:url";

export const MINIMO = [3, 5, 0];

export function versaoNoBinario(buffer) {
  const achadas = [...buffer.toString("latin1").matchAll(/OpenSSL (\d+)\.(\d+)\.(\d+)[ -]/g)].map((m) => m.slice(1, 4).map(Number));
  // Precisa haver uma versão só no binário; duas versões diferentes são ambíguas e recusadas.
  const unicas = [...new Set(achadas.map((v) => v.join(".")))];
  return unicas.length === 1 ? achadas[0] : null;
}

export function aceitaMlKem(versao) {
  if (!versao) return false;
  for (let i = 0; i < 3; i++) if (versao[i] !== MINIMO[i]) return versao[i] > MINIMO[i];
  return true;
}

export function grupoHibridoDisponivel(ecdhCurve = "X25519MLKEM768") {
  try {
    createSecureContext({ ecdhCurve });
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const alvo = process.argv[2];
  const versao = alvo ? versaoNoBinario(readFileSync(alvo)) : process.versions.openssl.split(".").map((n) => parseInt(n, 10));
  const ok = aceitaMlKem(versao) && (alvo ? true : grupoHibridoDisponivel());
  if (!ok) {
    process.stderr.write(
      "Runtime sem troca de chaves pós-quântica (X25519MLKEM768): OpenSSL " +
        (versao ? versao.join(".") : "não identificado") +
        " em " + (alvo ?? process.execPath) +
        ". Use um Node 22 com OpenSSL 3.5 ou mais novo (o 22.23.2 traz o 3.5.7).\n",
    );
    process.exit(1);
  }
  console.log("Troca de chaves pós-quântica disponível no runtime: OpenSSL " + versao.join(".") + " (X25519MLKEM768).");
}
