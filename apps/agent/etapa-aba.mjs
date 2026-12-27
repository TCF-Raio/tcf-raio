// Conteúdo local exclusivo do cliente Windows. O encontro continua dependendo do clique no site.
export const ESTILO_ABA = `
html.aba-em-curso .janela,html.aba-em-curso :is(.previa-pe,.previa-controles,.previa-arrasto,.capsula){display:none!important}
#etapa-aba{position:fixed;inset:0;z-index:2147483646;overflow:auto;color:#f8f8fa;background:radial-gradient(ellipse at 0 0,#332913,transparent 46%),#111216;font:15px/1.45 Geist,"Segoe UI",sans-serif;border-top:3px solid #ffca13;box-sizing:border-box;-webkit-app-region:no-drag}
#etapa-aba [hidden]{display:none!important}
#etapa-aba>div{box-sizing:border-box;max-width:440px;margin:auto;padding:14px clamp(12px,5vw,26px) 18px;overflow-wrap:anywhere}
#etapa-aba header{display:flex;align-items:center;justify-content:space-between;color:#ffd34b;font-weight:700;-webkit-app-region:drag}
#etapa-aba button{font:inherit;color:inherit;background:#26272d;border:1px solid #4a4b54;border-radius:10px;cursor:pointer;min-height:36px;padding:6px 10px;width:100%;margin-top:9px;-webkit-app-region:no-drag}
#etapa-aba header button{width:36px;margin:0;color:white;font-size:18px;padding:0}
#etapa-aba button:hover{border-color:#ffd34b}
#etapa-aba button:focus-visible{outline:2px solid #ffd34b;outline-offset:2px}
#etapa-aba h1{font-size:clamp(20px,8vw,26px);line-height:1.14;letter-spacing:-.035em;margin:16px 0 12px;color:white}
#etapa-aba p{font:inherit;color:#dddfe6;margin:9px 0}
#etapa-aba strong{color:#ffda63}
#etapa-aba [data-marca]{font:700 clamp(30px,13vw,46px)/1.4 monospace;display:block;text-align:center;background:#282316;border-radius:12px;color:#ffda63}
#etapa-aba [role=timer]{font-variant-numeric:tabular-nums;font-weight:650;margin:14px 0 4px;color:#ffda63}
#etapa-aba [data-reativar]{background:#ffcb13;color:#181500;font-weight:700}
#etapa-aba small{display:block;color:#bec2cc;margin-top:12px;font-size:13px}
@media(max-height:380px){#etapa-aba h1{margin:6px 0}#etapa-aba>div{padding:6px 12px}}
`;

export const ROTEIRO_ABA = String.raw`
  // O relógio só apresenta o prazo do canal. Nunca renova nem procura o site.
  function criarEtapa() {
    const ponte = window.tcfRaioJanela;
    const tela = document.createElement("section");
    tela.id = "etapa-aba";
    tela.hidden = true;
    tela.setAttribute("aria-labelledby","titulo-aba");
    tela.innerHTML = '<div><header>⚡ TCF Raio<button type="button" aria-label="Fechar" data-sair>×</button></header>' +
      '<h1 id="titulo-aba" tabindex="-1" aria-live="polite"></h1>' +
      '<p data-instrucao>Na aba <b>Instalar o TCF Raio</b> clique em <strong>Ligar nesta aba</strong> e depois em <strong>Encontrar neste computador</strong>.</p>' +
      '<strong data-marca></strong><p data-conferir>Se a marca for igual à do site, clique lá em <strong>Sim, ligar este computador</strong>. Se for diferente, pare.</p>' +
      '<div role="timer"></div><p data-vencida>Reative aqui e tente de novo na aba de instalação.</p>' +
      '<button type="button" data-reativar>Reativar</button>' +
      '<small data-alternar>Use Alt + Tab para voltar à aba de instalação.</small>' +
      '<button type="button" data-revelar>Minimizar e ver a aba</button>' +
      '<button type="button" data-voltar>Voltar e usar código</button><p data-erro role="alert"></p></div>';
    document.body.appendChild(tela);
    const item = s => tela.querySelector(s);
    const voltar = item("[data-voltar]"), reativar = item("[data-reativar]");
    const minimizar = item("[data-revelar]");
    minimizar.hidden = typeof ponte?.minimizar !== "function";
    item("[data-alternar]").hidden = !minimizar.hidden;
    minimizar.onclick = () => ponte.minimizar();
    item("[data-sair]").onclick = () => $("[data-fechar]").click();
    let fim, limite, timer, id, fase;
    function sair() {
      if (tela.hidden) return;
      clearInterval(timer);
      tela.hidden = true;
      id = fase = null;
      item("[data-marca]").textContent = "";
      document.documentElement.classList.remove("aba-em-curso");
      ponte?.lateralVinculo?.(false);
    }
    function mostrar(nova, marca) {
      if (fase === nova) return;
      fase = nova;
      const vencida = fase === "expirada", conferir = fase === "marca";
      item("[data-instrucao]").hidden = vencida || conferir;
      item("[data-marca]").hidden = item("[data-conferir]").hidden = !conferir;
      item("[data-marca]").textContent = conferir ? marca : "";
      item("[data-vencida]").hidden = reativar.hidden = !vencida;
      item("[role=timer]").hidden = vencida;
      item("#titulo-aba").textContent = vencida ? "Tempo esgotado" : conferir ? "Compare a marca" : "Continue no navegador";
      tela.scrollTop = 0;
    }
    function contar() {
      const segundos = Math.ceil(Math.min(fim-performance.now(),limite-Date.now())/1000);
      if (segundos <= 0) { mostrar("expirada"); clearInterval(timer); return; }
      item("[role=timer]").textContent = "Restam " + segundos + " s";
    }
    function atualizar(dados, inicio) {
      if (!dados) return sair();
      const novo = dados.id !== id;
      if (novo) {
        clearInterval(timer);
        id = dados.id;
        fase = null;
        item("[data-erro]").textContent = "";
        fim = performance.now()+dados.restante;
        limite = Date.now()+dados.restante;
        timer = setInterval(contar,250);
      }
      fim = Math.min(fim,performance.now()+dados.restante);
      limite = Math.min(limite,Date.now()+dados.restante);
      if (fase !== "expirada") mostrar(dados.fase,dados.marca);
      contar();
      if (!tela.hidden) return;
      tela.hidden = false;
      document.documentElement.classList.add("aba-em-curso");
      ponte?.lateralVinculo?.(true);
      if (inicio && document.hasFocus()) item("#titulo-aba").focus({preventScroll:true});
    }
    const erro = texto => { item("[data-erro]").textContent = texto; };
    reativar.onclick = () => { if (!ligar.disabled) ligar.click(); };
    voltar.onclick = async () => {
      if (voltar.disabled || over || ligar.disabled) return;
      voltar.disabled = true;
      reativar.disabled = true;
      versaoAba++;
      try {
        await call("/api/vinculo/voltar",{id});
        sair();
        avisoAte = 0;
        vincularStatus.hidden = true;
        olharEstado();
      } catch { erro("Confira o programa e tente voltar novamente."); }
      finally { voltar.disabled = reativar.disabled = false; }
    };
    return { atualizar, sair, erro, visivel:()=>!tela.hidden };
  }
`;
