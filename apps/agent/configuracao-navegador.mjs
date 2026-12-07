import { randomBytes, randomUUID } from "node:crypto";

// Só o vigia do pedido da janela cria esta tarefa. A ferramenta navegador nunca recebe o nonce.
export function criarConcessaoConfiguracao({ bridge, gravar, origemTcf, agora = Date.now, esperasOcupado = 10, pausaOcupadoMs = 1500, esperar = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const taskId = randomUUID(), nonce = randomBytes(32).toString("base64url");
  let active = false, started = false, ended = false, limpar, ending;
  const encerrar = () => {
    ended = true;
    active = false;
    return ending ??= (async () => {
      try {
        if (started) await bridge.programa({ configuracao: { action: "end", taskId } });
      } catch {
        // A desconexão abaixo também revoga quando o daemon não confirmou o fim.
      } finally {
        try {
          // Expirar, fechar aba ou Parar na extensão pode ter encerrado a sessão do
          // motor. Sempre renova o thin após uma tarefa, inclusive quando end confirma.
          if (started) await bridge.close?.();
        } finally {
          const apagar = limpar;
          limpar = undefined;
          await apagar?.();
        }
      }
    })();
  };
  return {
    get taskId() { return active ? taskId : undefined; },
    async iniciar(sessao) {
      if (ended) throw Error("A configuração foi interrompida.");
      // Programa novo com daemon/extensão antiga mantém o consentimento manual.
      if (!bridge.programa || sessao?.viaArquivo !== true || sessao.configurationSiteGrantV1 !== true) return;
      const status = await bridge.programa();
      if (status?.configurationSiteGrantV1 !== true) return;
      const atual = status.sessoes?.find(s => s.id === sessao.id && s.browserId === sessao.browserId && s.viaArquivo === true);
      if (ended || status.conexoes !== 1 || !atual || status.publicKey !== sessao.publicKey)
        throw Error("A conexão mudou antes da configuração. Clique em Iniciar novamente.");
      const tarefa = { publicKey: sessao.publicKey, taskId, nonce, connectionId: sessao.id, browserId: sessao.browserId, tcfOrigin: origemTcf, expiresAt: agora() + 15 * 60_000 };
      limpar = await gravar(tarefa);
      if (ended) { ending = undefined; await encerrar(); throw Error("A configuração foi interrompida."); }
      started = true;
      try {
        const { publicKey: _publicKey, ...registro } = tarefa;
        // O daemon recusa o começo enquanto ainda responde a um pedido anterior (por exemplo, a lista
        // de abas da conexão, num navegador lento): espera um pouco e tenta de novo (VM, 05/12/2026).
        let resposta;
        for (let tentativa = 0; ; tentativa++) {
          try { resposta = await bridge.programa({ configuracao: { action: "begin", ...registro } }); break; }
          catch (erro) {
            if (!erro?.ocupado || tentativa >= esperasOcupado || ended) throw erro;
            await esperar(pausaOcupadoMs);
          }
        }
        // Um begin que terminou depois de Parar recebe outra revogação, nunca revive a tarefa.
        if (ended) ending = undefined;
        if (ended || resposta?.configuracao?.active !== true || resposta.configuracao.taskId !== taskId)
          throw Error("O navegador não confirmou a permissão temporária da configuração. Clique em Iniciar novamente.");
        // O daemon e a extensão já consumiram a prova bilateral. A tarefa fica só
        // em memória; o nonce não precisa sobreviver até o fim da configuração.
        const apagar = limpar;
        limpar = undefined;
        await apagar?.();
        if (ended) throw Error("A configuração foi interrompida.");
        active = true;
        return encerrar;
      } catch (erro) {
        await encerrar();
        throw erro;
      }
    },
    encerrar,
  };
}
