// Leia a constante sem iniciar o agente nem carregar as dependências do desktop.
import { readFileSync } from "node:fs";
const fonte = readFileSync(new URL("../apps/agent/agent.mjs", import.meta.url), "utf8");
const declaracoes = [...fonte.matchAll(/^export const VERSION = "(\d+\.\d+\.\d+)";$/gm)];
if (declaracoes.length !== 1) throw new Error("Versão do agente ausente ou ambígua");
console.log(declaracoes[0][1]);
