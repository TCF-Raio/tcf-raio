// Compare o conteúdo extraído, sem depender das datas e dos metadados do arquivo tar.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const referencias = {
  "arm64": {
    "completo": "26ef2e3c34ef93a178cf94d7a5c55147f37cc25e6760eeeecaed8be653765756",
    "navegador/": "4b04e8abdc5a58fe88feafccb8b5d0077d74ec76f248ca97b068aef8296a807d",
    "navegador-extensao/": "6ea482607deba662832547c86ca4bd832368d3cac66d2442796bcc25757407e4",
    "outros": "4af914bdedf13d9069b06afa44104af04dbf0daeaa413cc4858828a772217510"
  },
  "x64": {
    "completo": "951772e27043fc53e1ab8b7004a7248dab4666f7972566e062675b0aa2efecf4",
    "navegador/": "4b04e8abdc5a58fe88feafccb8b5d0077d74ec76f248ca97b068aef8296a807d",
    "navegador-extensao/": "6ea482607deba662832547c86ca4bd832368d3cac66d2442796bcc25757407e4",
    "outros": "ea4113242fbd5a1ac746886117a2d6b3e3ab76498443bacdb0315f389059901b"
  }
};
const [arch, dir] = process.argv.slice(2);
assert.ok(["arm64", "x64"].includes(arch));
const manifest = readFileSync(join(dir, `MANIFESTO-TCF-Raio-0.4.30-darwin-${arch}-experimental.txt`), "utf8");
const lines = manifest.match(/.+\n/g) ?? [];
const digest = (txt) => createHash("sha256").update(txt).digest("hex");
for (const group of ["navegador/", "navegador-extensao/", "outros"]) {
  const sub = lines.filter((row) => group === "outros"
    ? !row.includes("navegador/") && !row.includes("navegador-extensao/")
    : row.includes(group));
  console.log(group, sub.length, digest(sub.join("")) === referencias[arch][group] ? "igual" : "diferente");
}
assert.equal(lines.length, 167);
assert.equal(digest(manifest), referencias[arch].completo);
console.log("Conteúdo 0.4.30 conferido", arch, lines.length);
