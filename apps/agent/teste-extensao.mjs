import { avisoCodigo, emPausa, ESTADOS, MENSAGEM_VARIOS_NAVEGADORES } from "./conectar-navegador.mjs";

const falha = mensagem => ({ estado: ESTADOS.FALHOU, mensagem });
const inconclusivo = () => falha("Teste não confirmado. Confira a extensão no Chrome e teste novamente.");

function sessao(p) {
  const atual = p?.conexoesAtuais?.[0];
  if (p?.conexoes !== 1 || p.conexoesAtuais?.length !== 1 || emPausa(p) ||
      !Array.isArray(p.sessoes) || p.sessoes.some(s => s.viaArquivo) ||
      typeof p.publicKey !== "string" || !p.publicKey || typeof p.aguardandoPermitir !== "boolean" ||
      typeof atual?.id !== "string" || !atual.id || typeof atual.browserId !== "string" || !atual.browserId ||
      !Number.isFinite(atual.inicio) || atual.inicio <= 0 || atual.inicio > Date.now()) return null;
  return atual;
}

// Um pedido local explícito. Não consultar perfis, abrir loja ou reaproveitar recibos do robô.
export async function testarExtensao({ bridge, permissions, seguir }) {
  const conferir = async () => {
    const regras = await permissions();
    if (regras.ilegivel || !regras.navegador || !(await seguir())) throw Error();
  };
  try {
    await conferir();
    const antes = await bridge.programa({ timeoutMs: 8000 });
    if (antes?.conexoes === 0) return falha("Sem conexão. Deixe o Chrome aberto e abra o raio. Se aparecer Localizar meu programa, clique ali. Se a versão 2.2.9 não conectar, use o navegador separado do TCF Raio.");
    if (antes?.conexoes > 1) return falha(MENSAGEM_VARIOS_NAVEGADORES);
    if (emPausa(antes)) return falha("A extensão está pausada. Retome no Chrome se quiser testar.");
    const a = sessao(antes);
    if (!a) return inconclusivo();
    await conferir();
    const r = await bridge.call("tab list", { timeoutMs: 15000, before: conferir });
    await conferir();
    const depois = await bridge.programa({ timeoutMs: 8000 });
    await conferir();
    const b = sessao(depois);
    if (!b || antes.publicKey !== depois.publicKey || a.id !== b.id || a.browserId !== b.browserId ||
        a.inicio !== b.inicio) return inconclusivo();
    if (depois.aguardandoPermitir) {
      const codigo = r.falhou && r.rodou === false && /Click Allow|Permitir|Allow\b/i.test(r.texto)
        ? r.texto.match(/\b(\d{3} \d{3})\b/)?.[1] : undefined;
      return { estado: ESTADOS.PENDENTE, mensagem: avisoCodigo(codigo) + " Depois, teste novamente." };
    }
    if (antes.aguardandoPermitir || r.rodou !== true || r.falhou !== false || r.aberto ||
        !r.texto?.trim() || /^\s*✗/m.test(r.texto)) return inconclusivo();
    const versao = b.versaoExtensao ?? depois.versaoExtensao;
    if (/^(?:[01]\.|2\.[012]\.)/.test(versao || "")) {
      return { estado: ESTADOS.CONECTADO, atualizarExtensao:true, mensagem: "A extensão respondeu ao teste local. Sua versão é anterior à 2.3.0. Para confirmar o vínculo antes do primeiro comando, atualize a extensão ou use o navegador separado do TCF Raio." };
    }
    return { estado: ESTADOS.CONECTADO, mensagem: "A extensão respondeu ao teste local. Isso não identifica o perfil nem autoriza o ChatGPT." };
  } catch {
    return await seguir() ? inconclusivo() : { estado: ESTADOS.PARADO };
  }
}
