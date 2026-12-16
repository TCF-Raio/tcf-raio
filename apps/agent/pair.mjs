import { randomUUID } from "node:crypto";
import { exportJWK, SignJWT } from "jose";

export async function requestPairing({
  origin,
  keys,
  label,
  hardwareHash,
  sistema,
  send = fetch,
}) {
  const publicJwk = await exportJWK(keys.publicKey);
  const device = randomUUID();
  const endpoint = origin + "/pair/start";
  const proof = await new SignJWT({ label, hardwareHash, ...(sistema ? { sistema } : {}) })
    .setProtectedHeader({ alg: "EdDSA", jwk: publicJwk })
    .setAudience(endpoint)
    .setIssuedAt()
    .setExpirationTime("2m")
    .setJti(device)
    .sign(keys.privateKey);
  const response = await send(
    new Request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/jwt" },
      body: proof,
    }),
  );
  if (response.status !== 201)
    throw Error("Pareamento recusado (" + response.status + ")");
  const pair = await response.json();
  const uri = new URL(pair.verification_uri);
  if (
    (pair.short_code !== undefined && !/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(pair.short_code)) ||
    pair.device !== device ||
    uri.origin !== origin ||
    uri.protocol !== new URL(origin).protocol ||
    uri.username ||
    uri.password ||
    uri.pathname !== "/pair" ||
    uri.hash ||
    !uri.searchParams.get("ticket")
  )
    throw Error("Resposta de pareamento inválida");
  return pair;
}

/**
 * Link that opens the panel of the paired account in the browser: a 2-minute,
 * single-use (jti) EdDSA token signed with the device key, for GET /login/device.
 */
export async function deviceLoginUrl({ origin, device, privateKey, next = "/painel" }) {
  const audience = origin + "/login/device";
  const iat = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ next })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(device)
    .setAudience(audience)
    .setIssuedAt(iat)
    .setExpirationTime(iat + 120)
    .setJti(randomUUID())
    .sign(privateKey);
  const url = new URL(audience);
  url.searchParams.set("token", token);
  // The site reads the return path from the query (validated there); the claim mirrors it.
  url.searchParams.set("next", next);
  return url.href;
}

/**
 * Tira este computador da conta (POST /pair/revoke): prova EdDSA de 2 minutos e de uso único
 * (jti novo a cada chamada), assinada com a chave do vínculo. Devolve o status HTTP, se o serviço
 * confirmou ({"revoked":true}) e o código de erro dele.
 */
export async function revokeDevice({ origin, device, privateKey, send = fetch }) {
  const endpoint = origin + "/pair/revoke";
  const iat = Math.floor(Date.now() / 1000);
  const proof = await new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(device)
    .setAudience(endpoint)
    .setIssuedAt(iat)
    .setExpirationTime(iat + 120)
    .setJti(randomUUID())
    .sign(privateKey);
  const response = await send(
    new Request(endpoint, { method: "POST", headers: { "Content-Type": "application/jwt" }, body: proof }),
  );
  let result = null;
  try {
    result = await response.json();
  } catch {}
  return {
    status: response.status,
    revoked: response.status === 200 && result?.revoked === true,
    code: typeof result?.error === "string" ? result.error.slice(0, 60) : undefined,
  };
}

export async function getPairedDevice({ origin, keys, device, send = fetch }) {
  const endpoint = origin + "/pair/status";
  const proof = await new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(device)
    .setAudience(endpoint)
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(keys.privateKey);
  const response = await send(
    new Request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/jwt" },
      body: proof,
    }),
  );
  if (!response.ok) {
    let code;
    try {
      code = (await response.json())?.error;
    } catch {}
    // 404 not_paired: pending confirmation, or a binding revoked while offline.
    throw Object.assign(Error("Vínculo indisponível (" + response.status + ")"), {
      status: response.status,
      code,
    });
  }
  return response.json();
}

export const PEDIDO_DECISAO_VINCULO = "decisao-vinculo.json";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validPairingClaim = (claim) => Boolean(claim && UUID.test(claim.id) &&
  typeof claim.conferencia === "string" && /^\d{4}$/.test(claim.conferencia) && claim.conferencia.length === 4 &&
  typeof claim.email === "string" && claim.email.length <= 258 && /^[^@\s]\*\*\*@[^@\s]+\.[^@\s]+$/u.test(claim.email));

async function pendingRequest({ origin, keys, device, send = fetch }, path, fields = {}) {
  const endpoint = origin + path;
  const proof = await new SignJWT({ request: device, ...fields })
    .setProtectedHeader({ alg: "EdDSA" }).setIssuer(device).setAudience(endpoint)
    .setIssuedAt().setExpirationTime("1m").setJti(randomUUID()).sign(keys.privateKey);
  const response = await send(new Request(endpoint, {
    method: "POST", headers: { "Content-Type": "application/jwt" }, body: proof,
  }));
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error("Não foi possível confirmar o vínculo."), { status: response.status, code: result?.error });
  return result;
}

export async function getPairingClaim(options) {
  const result = await pendingRequest(options, "/pair/pending");
  if (result?.pending !== true || (result.claim !== undefined && !validPairingClaim(result.claim)))
    throw Error("Resposta de pareamento inválida");
  // Só os campos necessários chegam à janela, mesmo se o serviço adicionar campos.
  return { pending: true, ...(result.claim ? { claim: { id: result.claim.id, email: result.claim.email, conferencia: result.claim.conferencia } } : {}) };
}

export async function decidePairingClaim({ claim, action, ...options }) {
  if (!UUID.test(claim) || !["allow", "cancel"].includes(action)) throw Error("Decisão de vínculo inválida");
  return pendingRequest(options, "/pair/decision", { claim, action });
}
