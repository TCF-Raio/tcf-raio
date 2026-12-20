// Prova local de concorrência. Nenhum caminho pessoal ou conteúdo aparece no log.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { strict as assert } from "node:assert";

const [mode, file, pid] = process.argv.slice(2);
const home = process.env.HOME;
const support = join(home, "Library/Application Support");
if (!home || (!process.env.GITHUB_ACTIONS && process.env.TCF_FIXTURE !== home)) process.exit(2);
const software = join(support, "TCF Raio");
const profiles = ["vidro/perfil", "janela-perfil", "chromium-perfil"];
const inside = (name, root) => name === root || name.startsWith(root + "/");
const keyFor = (name) => createHash("sha256").update(name).digest("hex");
function group(name) {
  if (inside(name, "estado")) return "estado";
  for (const profile of profiles) if (inside(name, profile)) return profile;
  if (/^\.instalacao\.[^/]+/.test(name)) return "diário";
  return "programa";
}
function label(name) {
  const type = group(name);
  if (type !== "programa" && type !== "diário") return type + "/<item>";
  if (name === ".") return "pasta do programa";
  const parts = name.split("/");
  const fixed = /^(?:programa|node|navegador|navegador-extensao|node_modules|vidro|electron|Electron\.app|Contents|MacOS|Resources|Info\.plist|app|novo|anterior|destino|recuperar\.sh|instalacao\.lock|agente\.plist|nativo\.json|desktop\.mjs|codigo-worker\.mjs|navegador-nativo\.mjs|tcf-raio-agent|atalho|serviço|manifesto-[0-6]|troca\.\d+)$/;
  return parts.slice(0, 5).map((p) => fixed.test(p) ? p : p.startsWith(".instalacao.") ? ".instalacao.*" : "<item>").join("/");
}
function snapshot() {
  const data = {};
  function visit(path, rel) {
    const scope = group(rel);
    const live = scope === "estado" || profiles.includes(scope);
    let info;
    try { info = lstatSync(path, { bigint: true }); } catch (error) {
      if (error.code === "ENOENT" && live) return;
      throw error;
    }
    const meta = [info.dev,info.ino,info.mode,info.uid,info.gid,info.size,info.mtimeNs,info.ctimeNs].join("-");
    let hash = "";
    if (!live) {
      if (info.isFile()) hash = keyFor(readFileSync(path));
      if (info.isSymbolicLink()) hash = keyFor(readlinkSync(path));
    }
    data[keyFor(rel)] = { group: scope, name: label(rel), meta, hash };
    if (info.isDirectory()) {
      let names;
      try { names = readdirSync(path); } catch (err) {
        if (live && err.code === "ENOENT") return;
        throw err;
      }
      for (const name of names.sort()) visit(join(path, name), rel === "." ? name : rel + "/" + name);
    }
  }
  visit(software, ".");
  const extra = [[join(home, "Applications/TCF Raio.app"), "atalho"],
    [join(home, "Library/LaunchAgents/br.com.tcfraio.agente.plist"), "serviço"]];
  for (const [idx, browser] of ["Google/Chrome","Google/Chrome Beta","Google/Chrome Dev",
      "Google/Chrome Canary","Chromium","Microsoft Edge","BraveSoftware/Brave-Browser"].entries()) {
    extra.push([join(support, browser, "NativeMessagingHosts/br.com.tcfraio.navegador.json"), "manifesto-" + idx]);
  }
  for (const [path, alias] of extra) if (existsSync(path)) visit(path, alias);
  assert.ok(Object.values(data).some((x) => x.group === "diário"));
  return data;
}
function compare(a, b, phase) {
  let different = 0;
  const counts = new Map();
  for (const key of new Set([...Object.keys(a),...Object.keys(b)])) {
    const left = a[key], right = b[key];
    if (left?.meta === right?.meta && left?.hash === right?.hash) continue;
    const { group: type, name } = left ?? right;
    const reason = !left ? "criado" : !right ? "removido" : left.hash !== right.hash ? "conteúdo" : "metadados";
    const id = [type, name, reason].join(" | ");
    counts.set(id, (counts.get(id) ?? 0) + 1);
    // São as únicas subárvores voláteis. O runtime em vidro/electron continua coberto.
    if (type !== "estado" && type !== "vidro/perfil") different++;
  }
  for (const [id, count] of counts) console.log(phase, id, count);
  return different;
}
function childBusy() {
  return execFileSync("/bin/ps", ["-axo", "ppid=,state="], {encoding:"utf8"}).trim().split("\n")
    .some((s) => { const [p, state] = s.trim().split(/\s+/); return p === pid && !state.startsWith("Z"); });
}
async function main() {
  if (mode === "antes") {
    let last, stable = 0;
    for (let i = 0; i < 30; i++) {
      const prev = last;
      const busy = childBusy();
      if (busy) { console.log("Preparo em curso no primeiro instalador"); stable = 0; last = undefined; await wait(250); continue; }
      last = snapshot();
      stable = prev && compare(prev, last, "ANTES") === 0 ? stable + 1 : 0;
      if (stable === 2 && !childBusy()) {
        console.log("Três inventários estáveis, sem subprocesso ativo do primeiro instalador");
        writeFileSync(file, JSON.stringify(last), {flag:"wx",mode:0o600});
        return;
      }
      await wait(500);
    }
    throw Error("instável");
  }
  assert.equal(mode, "depois");
  const before = JSON.parse(readFileSync(file,"utf8"));
  const changed = compare(before, snapshot(), "DURANTE");
  console.log("Arquivos e diretórios do programa, diário e integração com diferença:", changed);
  assert.equal(changed, 0);
}
main().catch((error) => {
  console.error("Falha na conferência da instalação", mode, error.code || "inventário incompleto");
  process.exitCode = 1;
});
