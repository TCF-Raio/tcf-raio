import { createServer } from "node:http";
import { createHash, createHmac } from "node:crypto";
import { SITE } from "../../packages/protocol/conexao.mjs";

// Escuta limitada ao convite. Só uma prova local inicia a comparação. Não publica o bilhete, o código ou a chave do agente.
export function vinculoNaAba(ler, mesmoUsuario) {
  let atual, expirada, sequencia = 0;
  const restante = a => Math.max(0,Math.min(a.ate - performance.now(), a.fim - Date.now()));
  function vencer(a) {
    if (a !== atual) return;
    parar();
    expirada = a.convite;
  }
  function conferirPrazo() {
    if (atual?.convite && !restante(atual)) vencer(atual);
  }
  function estado(v) {
    conferirPrazo();
    const convite = atual?.convite ?? expirada;
    if (!convite) return null;
    if (!valida(v) || v.verification !== convite.verification ||
        v.shortCode !== convite.shortCode || v.device !== convite.device) {
      parar();
      return null;
    }
    if (!atual) return { id:convite.id, fase:"expirada", restante:0 };
    if (!atual.timer) return null;
    return { id:convite.id, fase:atual.marca ? "marca" : "espera", marca:atual.marca, restante:Math.ceil(restante(atual)) };
  }
  function parar() {
    expirada = undefined;
    const antiga = atual;
    atual = undefined;
    if (!antiga) return;
    clearTimeout(antiga.timer);
    antiga.server?.close();
    antiga.server?.closeAllConnections();
  }
  const valida = v => v?.origin === SITE && v.expires > Date.now() && !v.claim && !v.pairState &&
    v.shortCode && typeof v.device === "string" && /^https:\/\/tcfraio\.com\.br\/pair\?ticket=[\w-]{43}$/.test(v.verification);
  async function abrir() {
    conferirPrazo();
    if (atual) return false;
    const a = atual = {};
    try {
      const v = await ler();
      if (a !== atual) return false;
      if (!valida(v)) { atual = undefined; return false; }
      a.convite = { id:++sequencia, verification:v.verification, device:v.device, shortCode:v.shortCode };
      const prazo = v.expires - Date.now();
      a.ate = performance.now() + prazo;
      a.fim = Date.now() + prazo;
      const server = a.server = createServer({maxHeaderSize:4096,requestTimeout:4000}, async (req,res) => {
        const fim = status => { res.writeHead(status,{"Cache-Control":"no-store","Connection":"close"});res.end(); };
        if (req.url !== "/ligar" || req.headers.host !== "127.0.0.1:41377" ||
            req.socket.remoteAddress !== "127.0.0.1" || req.headers.origin !== SITE ||
            req.headers.cookie || req.headers.authorization) return fim(403);
        res.setHeader("Access-Control-Allow-Origin",SITE);
        if (req.method === "OPTIONS") {
          res.setHeader("Access-Control-Allow-Methods","POST");
          res.setHeader("Access-Control-Allow-Headers","X-TCF-Aba");
          return fim(204);
        }
        const desafio = req.headers["x-tcf-aba"];
        if (req.method !== "POST" || !/^\d{13}\.[\w-]{43}\.[\w-]{43}$/.test(desafio) ||
            req.headers["transfer-encoding"] || Number(req.headers["content-length"] || 0) !== 0) return fim(403);
        if (a.ocupada || a !== atual || !restante(a)) return fim(409);
        a.ocupada = true;
        try {
          if (!await mesmoUsuario(req.socket)) return fim(403);
          const fresco = await ler();
          if (a !== atual || req.socket.destroyed || !restante(a) || !valida(fresco) ||
              fresco.shortCode !== v.shortCode || fresco.verification !== v.verification || fresco.device !== v.device) return fim(409);
          const chave = createHash("sha256").update(new URL(v.verification).searchParams.get("ticket")).digest();
          const prova = createHmac("sha256",chave).update("tcf-aba-v1:"+desafio).digest("base64url");
          const numero = String(createHash("sha256").update(prova).digest().readUInt32BE(0) % 1000000).padStart(6,"0");
          // A comparação não prolonga nem o convite nem o desafio do servidor.
          const janela = Math.min(90000, restante(a), Number(desafio.split(".")[0]) - Date.now());
          if (janela <= 0) return fim(409);
          a.ate = performance.now() + janela;
          a.fim = Date.now() + janela;
          clearTimeout(a.timer);
          a.timer = setTimeout(()=>vencer(a),janela);
          a.usada = true;
          res.setHeader("Access-Control-Expose-Headers","X-TCF-Restante");
          res.setHeader("X-TCF-Restante", String(Math.floor(restante(a))));
          res.writeHead(200,{"Cache-Control":"no-store","Content-Type":"application/json","Connection":"close"});
          res.end(JSON.stringify({device:v.device,prova}),()=>{
            if (a !== atual) return;
            a.marca = numero.slice(0,3)+" "+numero.slice(3);
            server.close();
            server.closeAllConnections();
            a.server = null;
          });
        } catch { fim(503); }
        finally { if (!a.usada) a.ocupada = false; }
      });
      server.on("error",()=>{ if (a === atual) parar(); });
      server.maxConnections = 8;
      await new Promise((ok,erro)=>{
        server.once("error",erro);
        server.listen(41377,"127.0.0.1",ok);
      });
      if (a !== atual) return false;
      if (!restante(a)) { vencer(a); return false; }
      expirada = undefined;
      a.timer = setTimeout(()=>vencer(a),restante(a));
      return true;
    } catch { if (a === atual) parar(); return false; }
  }
  return { abrir, parar, estado,
    ativa:()=>{ conferirPrazo(); return Boolean(atual?.timer && !atual.marca); },
    marca:codigo=>{ conferirPrazo(); return atual?.convite?.shortCode === codigo ? atual?.marca ?? null : null; },
  };
}
