// Servidor estático mínimo só em 127.0.0.1 (substitui o python3 -m http.server, que fazia o macOS mostrar
// «Allow "Python" to find devices on local networks» por causa do getfqdn). Uso: node servidor.mjs <pasta> <porta>
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { join, normalize } from "node:path";
const [pasta, porta] = process.argv.slice(2);
createServer((req, res) => {
  const caminho = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
  const arquivo = join(pasta, caminho);
  if (!arquivo.startsWith(pasta + "/")) { res.statusCode = 403; return res.end(); }
  try {
    const s = statSync(arquivo);
    if (!s.isFile()) throw Error("não é arquivo");
    res.setHeader("content-length", String(s.size));
    console.log(new Date().toISOString(), req.method, req.url, 200);
    createReadStream(arquivo).pipe(res);
  } catch { console.log(new Date().toISOString(), req.method, req.url, 404); res.statusCode = 404; res.end(); }
}).listen(Number(porta), "127.0.0.1", () => console.log("servindo", pasta, "em 127.0.0.1:" + porta));
