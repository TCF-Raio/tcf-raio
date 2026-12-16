import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Sem URLs, portas, SIDs, caminhos, mensagens de erro ou conteúdo das requisições.
export function medirJanela(statePath, env = process.env) {
  const enabled = env.TCF_MEDIR_JANELA === '1';
  const dados = {versao:1,marcos:{},provas:[]};
  let pending = Promise.resolve(), encerrado = false;
  const ms = value => Math.round(value * 1000) / 1000;
  const gravar = () => {
    const texto = JSON.stringify(dados) + '\n';
    pending = pending.then(async () => {
      const temp = join(statePath,'.janela-tempos-' + randomUUID() + '.tmp');
      try {
        await writeFile(temp,texto,{mode:0o600,flag:'wx'});
        await rename(temp,join(statePath,'janela-tempos.json'));
      } finally { await rm(temp,{force:true}).catch(()=>{}); }
    }).catch(()=>{}); // Instrumentação não interfere na prova ou na janela.
  };
  return {
    marco(nome) {
      if (!enabled || encerrado || Object.hasOwn(dados.marcos,nome)) return;
      if (!['servidorOuvindo','auxiliarPronto','navegadorLancado','primeiroHtml','primeiroEstado'].includes(nome)) return;
      dados.marcos[nome] = ms(performance.now()); gravar();
    },
    prova({inicioMs,duracaoMs,via,aprovada}) {
      if (!enabled || encerrado) return;
      dados.provas.push({inicioMs:ms(inicioMs),duracaoMs:ms(duracaoMs),via,aprovada:aprovada===true}); gravar();
    },
    close() { encerrado = true; return pending; },
  };
}
