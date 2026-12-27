// Conteúdo local exclusivo do cliente Windows. O encontro continua dependendo do clique no site.
export const ESTILO_ABA = `
html body button[data-loja-chrome]{display:block;max-width:100%;text-align:center;white-space:normal;padding:.7rem 1rem;margin:.6rem auto;font-weight:650;line-height:1.36}
html body button[data-loja-chrome]:not(:disabled):not([data-visitada]){color:#171400;background:#ffcf00;border:1px solid #ffd93e;box-shadow:0 4px 18px #ffbf002b}
html body button[data-loja-chrome]:focus-visible{outline:3px solid white;outline-offset:3px}
[data-espera-aba][hidden]{display:none!important}
[data-espera-aba] button.principal.grande{background:#ffcf00;color:#171400;min-height:50px;min-width:min(100%,300px);font-size:18px;font-weight:700;transition:none}
[data-espera-aba] button:focus-visible{outline:3px solid white;outline-offset:3px}
[data-espera-aba] small{display:block;margin-top:.8rem}
@media(max-height:540px){
 html.vidro:not(#_) .janela.sem-vinculo main:has([data-espera-aba]:not([hidden])){align-items:flex-start;padding:2.4rem .75rem .5rem}
 html.vidro:not(#_) .janela.sem-vinculo main:has([data-espera-aba]:not([hidden])) :is(h1,.selo,[data-dispositivo]){display:none}
 html.vidro:not(#_) .janela.sem-vinculo .chegada:has([data-espera-aba]:not([hidden])){padding:.6rem 1rem}
 html.vidro:not(#_) .janela.sem-vinculo .chegada:has([data-espera-aba]:not([hidden])) :is(h2,p){margin:.3rem auto .55rem}
}
html.aba-em-curso .janela,html.aba-em-curso :is(.previa-pe,.previa-controles,.previa-arrasto,.capsula){display:none!important}
#etapa-aba{position:fixed;inset:0;z-index:2147483646;overflow:auto;color:#f8f8fa;background:radial-gradient(ellipse at 0 0,#332913,transparent 46%),#111216;font:15px/1.45 Geist,"Segoe UI",sans-serif;border-top:3px solid #ffca13;box-sizing:border-box;-webkit-app-region:no-drag}
#etapa-aba[hidden],#etapa-aba [hidden]{display:none!important}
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
#etapa-aba.comparacao-local>div{max-width:540px;display:grid;grid-template-columns:1fr 1fr auto;gap:4px 10px;padding:6px 15px;align-items:center}
#etapa-aba.comparacao-local header{grid-column:3;grid-row:1;font-size:13px;gap:8px}
#etapa-aba.comparacao-local h1{grid-column:1;grid-row:1;font-size:15px;margin:0}
#etapa-aba.comparacao-local [data-marca]{grid-column:2;grid-row:1;font-size:25px;line-height:1.35}
#etapa-aba.comparacao-local [data-conferir]{grid-column:1/-1;margin:0;font-size:14px}
#etapa-aba.comparacao-local [role=timer],#etapa-aba.comparacao-local small{margin:0;font-size:13px}
#etapa-aba.comparacao-local button{font-size:13px;min-height:28px;margin:0;padding:3px 6px}
#etapa-aba.comparacao-local [data-erro]{grid-column:1/-1;margin:0}
#decisao-aba{position:fixed;inset:0;z-index:2147483646;overflow:auto;background:#151619;color:white;border-top:3px solid #ffca13;padding:8px 18px;font:14px/1.3 "Segoe UI",sans-serif;overflow-wrap:anywhere;-webkit-app-region:no-drag}
#decisao-aba p{margin:3px 0;font:inherit;color:inherit;max-width:none}
#decisao-aba [data-conta-conferencia]{color:#ffda63;font-size:16px}
#decisao-aba [data-permitir-vinculo], [data-oficial] button.principal, [data-teste-chrome].principal, button[data-acesso-continuar].principal:enabled{background:#ffcf00;color:#171400;min-height:44px;font-weight:700;transition:none}
[data-teste-chrome]{min-height:46px}
[data-url-loja]{overflow-wrap:anywhere}
[data-chave-chrome]:has(input:not(:checked)){outline:2px solid #ffcf00;outline-offset:-2px;border-radius:12px;padding-inline:12px}
[data-chave-chrome]:has(input:not(:checked)) strong{color:#ffcf00}
#decisao-aba button{min-height:42px;padding:5px 18px;margin:2px 6px 0 0;font-size:15px}
`;

export const ROTEIRO_ABA = String.raw`
  // A espera usa um único botão persistente. Minimizar não consome nem rearma o convite.
  const esperaAba = document.createElement("div");
  esperaAba.hidden = true;
  esperaAba.dataset.esperaAba = "";
  const podeMinimizar = typeof window.tcfRaioJanela?.minimizar === "function";
  esperaAba.innerHTML = '<p>' +
    (podeMinimizar ? "Esta janela vai minimizar. " : "") + 'Na aba <strong>Instalar o TCF Raio</strong>, clique em <strong>Continuar neste navegador</strong>.</p>' +
    (podeMinimizar ? '<button type="button" class="principal grande">Vincular este computador</button>' :
      '<p>Use Alt + Tab para voltar ao navegador.</p>') +
    '<small>No Chrome, confira o pedido de acesso local de tcfraio.com.br.<br>Fechou a aba? Veja Outro jeito de ligar.</small>';
  $("[data-ligar-computador]").parentElement.before(esperaAba);
  // PROTEGIDO até este botão, inclusive. Só uma ação real na fase de espera inicia o avanço.
  esperaAba.querySelector("button")?.addEventListener("click", evento => {
    if (evento.isTrusted && !over && !esperaAba.hidden && ultimoEstado?.etapaAba?.fase === "espera")
      window.tcfRaioJanela.minimizar("instalacao");
  });
  function mostrarEspera(ativa) {
    if (esperaAba.hidden === !ativa) return;
    const codigo = $("[data-codigo-vinculo]");
    const reserva = $("[data-reserva-vinculo]");
    if (ativa) {
      reserva.open = false;
      reserva.querySelector("summary").after(codigo);
    } else reserva.before(codigo);
    esperaAba.hidden = !ativa;
  }

  // O relógio só apresenta o prazo do canal. Nunca renova nem procura o site.
  function criarEtapa() {
    const ponte = window.tcfRaioJanela;
    const tela = document.createElement("section");
    tela.id = "etapa-aba";
    tela.hidden = true;
    tela.setAttribute("aria-labelledby","titulo-aba");
    tela.innerHTML = '<div><header>⚡ TCF Raio<button type="button" aria-label="Fechar" data-sair>×</button></header>' +
      '<h1 id="titulo-aba" tabindex="-1" aria-live="polite"></h1>' +
      '<p data-instrucao>Na aba <b>Instalar o TCF Raio</b> clique em <strong>Continuar neste navegador</strong>.</p>' +
      '<strong data-marca></strong><p data-conferir>Se forem iguais, clique em <strong>A marca confere</strong> no site.</p>' +
      '<div role="timer"></div><p data-vencida>Reative aqui e tente de novo na aba de instalação.</p>' +
      '<button type="button" data-reativar>Reativar</button>' +
      '<small data-alternar>Use Alt + Tab para voltar à aba de instalação.</small>' +
      '<button type="button" data-revelar>Minimizar</button>' +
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
    function sair(decisao = false) {
      if (tela.hidden) return;
      clearInterval(timer);
      tela.hidden = true;
      const faseAnterior = fase;
      id = fase = null;
      item("[data-marca]").textContent = "";
      document.documentElement.classList.remove("aba-em-curso");
      if (!decisao && faseAnterior === "marca") ponte?.lateralVinculo?.(false);
    }
    function mostrar(nova, marca) {
      if (fase === nova) return;
      const anterior = fase;
      fase = nova;
      tela.classList.toggle("comparacao-local",fase === "marca");
      if (fase === "marca" || anterior === "marca") ponte?.lateralVinculo?.(fase === "marca");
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
