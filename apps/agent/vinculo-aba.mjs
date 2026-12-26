import { createServer } from "node:http";
import { createHash, createHmac } from "node:crypto";
import { SITE } from "../../packages/protocol/conexao.mjs";

// Janela curta aberta pelo usuário. Não publica o bilhete, o código ou a chave do agente.
export function vinculoNaAba(ler, mesmoUsuario) {
  let atual, marca;
  function parar() {
    marca = undefined;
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
    if (atual) return false;
    marca = undefined;
    const a = atual = {};
    try {
      const v = await ler();
      if (a !== atual) return false;
      if (!valida(v)) { atual = undefined; return false; }
      a.ate = performance.now() + 90000;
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
        if (a.ocupada || a !== atual) return fim(409);
        a.ocupada = true;
        try {
          if (!await mesmoUsuario(req.socket)) return fim(403);
          const fresco = await ler();
          if (a !== atual || req.socket.destroyed || performance.now() >= a.ate || !valida(fresco) ||
              fresco.verification !== v.verification || fresco.device !== v.device) return fim(409);
          const chave = createHash("sha256").update(new URL(v.verification).searchParams.get("ticket")).digest();
          const prova = createHmac("sha256",chave).update("tcf-aba-v1:"+desafio).digest("base64url");
          const numero = String(createHash("sha256").update(prova).digest().readUInt32BE(0) % 1000000).padStart(6,"0");
          a.usada = true;
          res.writeHead(200,{"Cache-Control":"no-store","Content-Type":"application/json","Connection":"close"});
          res.end(JSON.stringify({device:v.device,prova}),()=>{ if (a === atual) { parar(); marca = { texto: numero.slice(0,3)+" "+numero.slice(3), codigo: v.shortCode, ate: a.ate }; } });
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
      a.timer = setTimeout(parar,Math.min(90000, v.expires-Date.now()));
      return true;
    } catch { if (a === atual) parar(); return false; }
  }
  return { abrir, parar, ativa:()=>Boolean(atual?.timer),
    marca: codigo => marca?.codigo === codigo && performance.now() < marca?.ate ? marca?.texto : null };

}
