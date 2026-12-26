// Tema do painel de vidro. No Windows, o runtime local seleciona o tema automaticamente.
// TCF_RAIO_PREVIA_VIDRO=1 também habilita os controles de demonstração.
//
// Como o vidro funciona aqui:
//  - O que está atrás da janela entra na página como uma FOTO da tela (tirada pelo lançador antes de abrir
//    e servida em /previa/fundo.png), pintada num <canvas> fixo e recortada pela posição real da janela.
//    Com esses pixels dentro da página, o vidro pode desfocar e REFRATAR o fundo de verdade.
//  - Cada peça de vidro usa backdrop-filter com um filtro SVG de deslocamento (feDisplacementMap): o mapa
//    (/previa/lente.svg) empurra a imagem para dentro nas bordas e quase nada no centro, como uma lente
//    grossa. O script cria um filtro por tamanho de peça e entrega em --lente.
//  - Peças que contêm outras peças (painéis, pastilhas, cartões) pintam o vidro numa camada irmã ou num
//    ::before, nunca no próprio elemento: um elemento com backdrop-filter vira «raiz de fundo» e os filhos
//    deixariam de enxergar a foto.
//  - No WINDOWS o fundo é AO VIVO: a janela (apps/agent/janela-vidro) fica fora da captura de tela
//    (setContentProtection → WDA_EXCLUDEFROMCAPTURE) e a página recebe o vídeo do monitor em que está; cada
//    quadro vira o fundo, sem piscada. Enquanto a captura não foi conferida (ou se falhar: Windows antigo,
//    quadro preto, a janela aparecendo nela mesma), o painel usa o desenho escuro (html.sem-vivo).
//    A janela do Windows NÃO é transparente (janela transparente não saiu da captura no ensaio): a página
//    pinta a janela inteira com o que está atrás (.vidro-atras) e o vidro por cima.
//  - No MAC a janela é transparente e o próprio sistema desenha o vidro (vibrancy), ao vivo,
//    sem captura. A ponte avisa com transparenteNativo: a página marca html.fundo-nativo, não
//    pede foto nem vídeo, e no trabalho e na cápsula abre o fundo. Parado, o painel segue escuro.
//  - Desenho por evento: nada é redesenhado se nada mudou (posição, tamanho, rolagem, DOM, quadro novo).
// Dois fundos para o mesmo vidro: desenho escuro no painel e tela no vidro do navegador (entra
// sozinho com body.robo-ativo, e o botão da prévia força um ou outro com html.liquido / html.solido).
// Material dos botões: o do site (home.css, «o líquido dentro da cúpula de vidro»; admin.css, «vidro
// líquido grosso»).

// O estado «vidro do navegador».
const TRANSPARENTE = "html.vidro:is(.liquido,:has(body.robo-ativo)):not(.solido,.sem-vivo)";
// As peças do painel usam sempre o mesmo material. A cápsula conserva os seus estados.
const L = `:is(html.vidro:not(.capsula-ligada),${TRANSPARENTE})`;
// O estado opaco (preto): parado, forçado pela prévia, ou fundo ao vivo ainda não conferido / indisponível.
const O = "html.vidro:is(:not(.liquido,:has(body.robo-ativo)),.solido,.sem-vivo)";
// Botões de vidro (todos menos os que são só texto ou têm desenho próprio).
const B = ":is(main button:not(.link,.acesso-op),a.botao,.previa-controles button)";

// O mapa de refração de uma peça de l × a px com faixa de borda de e px: vermelho desloca em x, verde em y,
// 128 = parado. Nas bordas o valor empurra a amostra para dentro da peça, caindo a zero até o fim da faixa.
export const ESTILO_MAPA_SVG = ".y{mix-blend-mode:screen}";
export function mapaDaLente(params) {
  return svgDaLente(params, ESTILO_MAPA_SVG);
}
function svgDaLente(params, estilo) {
  const n = (nome, min, max) => { const v = Number(params.get(nome)); return Number.isInteger(v) && v >= min && v <= max ? v : null; };
  const l = n("l", 8, 4000), a = n("a", 8, 4000), e = n("e", 2, 120);
  if (l === null || a === null || e === null) return null;
  const paradas = (tamanho, canal) => {
    const faixa = Math.min(e, tamanho / 2), cor = (v) => (canal === "x" ? "rgb(" + v + ",0,0)" : "rgb(0," + v + ",0)");
    const pontos = [0, 0.18, 0.4, 0.68, 1].map((t) => [t * faixa, Math.round(127 * (1 - t) ** 2.2)]);
    return [...pontos.map(([d, v]) => [d / tamanho, 128 + v]), ...pontos.reverse().map(([d, v]) => [1 - d / tamanho, 128 - v])]
      .map(([em, v]) => '<stop offset="' + em.toFixed(5) + '" stop-color="' + cor(v) + '"/>').join("");
  };
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + l + '" height="' + a + '" viewBox="0 0 ' + l + " " + a + '"><style>' + estilo + '</style><defs>' +
    '<linearGradient id="x" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="' + l + '" y2="0">' + paradas(l, "x") + "</linearGradient>" +
    '<linearGradient id="y" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="' + a + '">' + paradas(a, "y") + "</linearGradient></defs>" +
    '<rect width="' + l + '" height="' + a + '" fill="url(#x)"/><rect width="' + l + '" height="' + a + '" fill="url(#y)" class="y"/></svg>';
}

// ---- Lente «liquid glass» (a mesma receita do site do BT Agro, utilitarios/lenteVidro.ts) ----
// Mapa de deslocamento em PNG para uma peça de l × a px com canto de raio r: vermelho comanda o eixo X e
// azul o eixo Y; 128 não desloca. Numa faixa de f px junto à borda o vetor aponta para DENTRO da peça,
// então a beirada mostra comprimida a imagem que está mais para dentro — é o que dá o ar de vidro grosso.
import { deflateSync, crc32 } from "node:zlib";
// O servidor e o canvas do Windows preenchem os mesmos pixels. O PNG reserva um byte por linha para o filtro.
function pintarMapa(bruto, l, a, r, f, linha, inicio) {
  for (let y = 0; y < a; y++) {
    for (let x = 0; x < l; x++) {
      const px = x + 0.5, py = y + 0.5;
      // Vetor do «esqueleto» da peça (o retângulo recuado de r) até o ponto.
      const vx = px - Math.min(Math.max(px, r), l - r), vy = py - Math.min(Math.max(py, r), a - r);
      const dist = Math.hypot(vx, vy);
      // Distância até a borda: nos cantos, pelo arco; nas retas, pelo lado mais próximo.
      const ateBorda = dist > 0 ? r - dist : Math.min(px, py, l - px, a - py);
      let dx = 0, dy = 0;
      if (ateBorda >= 0 && ateBorda < f) {
        const t = 1 - ateBorda / f;
        const forca = t * t * (3 - 2 * t);
        if (dist > 0) { dx = (-vx / dist) * forca; dy = (-vy / dist) * forca; }
        else {
          const m = Math.min(px, py, l - px, a - py);
          if (m === px) dx = forca; else if (m === l - px) dx = -forca; else if (m === py) dy = forca; else dy = -forca;
        }
      }
      const i = y * linha + inicio + x * 4;
      bruto[i] = Math.round(128 + dx * 127); bruto[i + 1] = 128; bruto[i + 2] = Math.round(128 + dy * 127); bruto[i + 3] = 255;
    }
  }
}

export function mapaPng(params) {
  const n = (nome, min, max) => { const v = Number(params.get(nome)); return Number.isInteger(v) && v >= min && v <= max ? v : null; };
  const l = n("l", 8, 1600), a = n("a", 8, 1600), f = n("f", 2, 80);
  let r = n("r", 0, 800);
  if (l === null || a === null || f === null || r === null) return null;
  r = Math.min(r, l / 2, a / 2);
  const linha = l * 4 + 1, bruto = Buffer.alloc(linha * a);
  pintarMapa(bruto, l, a, r, f, linha, 1);
  const bloco = (tipo, dados) => {
    const corpo = Buffer.concat([Buffer.from(tipo, "latin1"), dados]), fim = Buffer.alloc(4), tam = Buffer.alloc(4);
    tam.writeUInt32BE(dados.length); fim.writeUInt32BE(crc32(corpo) >>> 0);
    return Buffer.concat([tam, corpo, fim]);
  };
  const cabeca = Buffer.alloc(13);
  cabeca.writeUInt32BE(l, 0); cabeca.writeUInt32BE(a, 4); cabeca[8] = 8; cabeca[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), bloco("IHDR", cabeca), bloco("IDAT", deflateSync(bruto)), bloco("IEND", Buffer.alloc(0))]);
}

export const VIDRO_CSS = `html.vidro h1:focus,html.vidro h1:focus-visible{outline:0}
/* ---------- Fichas. Uma única luz, vinda de cima: aro claro em cima, sombra de contato embaixo. ---------- */
html.vidro{color-scheme:dark;--texto:#fbfaf7;--muted:#ebe9e3;--linha:rgb(255 255 255/.16);--campo:rgb(255 255 255/.3);--realce:rgb(255 255 255/.12);--link:#ffe07a;
  --letra:0 1px 3px rgb(0 0 0/.6),0 0 2px rgb(0 0 0/.62);
  --v-brilho:linear-gradient(150deg,rgb(255 255 255/.14) 0%,transparent 36%,transparent 74%,rgb(255 226 170/.07) 100%);
  /* Aro de uma peça de vidro: fio especular em cima, filete claro em volta, fio de luz voltando embaixo. */
  --aro:inset 0 1.5px 1px rgb(255 255 255/.78),inset 0 0 0 1px rgb(255 255 255/.26),inset 0 -1.5px 1px rgb(255 255 255/.32),inset 0 -10px 14px -10px rgb(255 255 255/.16);
  --aro-fino:inset 0 1px 0 rgb(255 255 255/.6),inset 0 0 0 1px rgb(255 255 255/.2),inset 0 -1px 0 rgb(255 255 255/.24);
  --chao:0 1px 2px rgb(0 0 0/.5),0 10px 18px -10px rgb(0 0 0/.55);
  --poco-face:rgb(0 0 0/.24);
  --poco:inset 0 1px 3px rgb(0 0 0/.6),inset 0 0 0 1px rgb(0 0 0/.22),0 1px 0 rgb(255 255 255/.22);
  --ambar:255 176 0;
  --miolo:radial-gradient(90% 120% at 50% 118%,#ff8a00,transparent 62%),linear-gradient(#fff08a,#ffcb05 38%,#ffb800 68%,#ed9000);
  --cupula:radial-gradient(ellipse 6% 14% at 89% 76%,rgb(255 255 255/.6),transparent),radial-gradient(ellipse 45% 17% at 33% 10%,rgb(255 255 255/.7),transparent),linear-gradient(180deg,rgb(255 255 255/.22),transparent 32% 68%,rgb(255 255 255/.16));
  --v-saida:cubic-bezier(.16,1,.3,1);--v-toque:150ms;
  /* Quanto cada camada fecha: muda entre o vidro do painel e o vidro do navegador. */
  --lam-desfoque:5px;--lam-tinta:linear-gradient(180deg,rgb(40 42 54/.3),rgb(12 13 18/.4));
  --pec-filtro-claro:1.22;
  scrollbar-color:rgb(255 255 255/.4) transparent}
html.vidro ::selection{background:rgb(255 203 5/.4);color:#fff}

/* Janela sem moldura (Electron): arrasta-se pela lateral e pelo título; botões e campos não arrastam. */
html.previa-sem-moldura :is(body,nav,h1){-webkit-app-region:drag}
html.previa-sem-moldura :is(.janela,nav button,button,a,input,select,summary){-webkit-app-region:no-drag}
html.previa-sem-moldura :is(nav,h1){-webkit-user-select:none;user-select:none}

/* ---------- As camadas ---------- */
html.vidro,html.vidro body{background:transparent}
html.vidro body{display:block;padding:0;min-height:100vh}
.vidro-filtros{position:absolute;width:0;height:0;overflow:hidden}
/* 0: a foto do que está atrás da janela, no lugar certo. Fora do contorno arredondado, transparência de verdade. */
.vidro-fundo{position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:0;border-radius:24px}
html.vidro .janela{z-index:1;width:100%;height:100vh;border:0;border-radius:24px;gap:8px;padding:10px 8px 8px;background:none;box-shadow:none;color:var(--texto);text-shadow:var(--letra)}
html.vidro .janela::before{left:22px;right:22px;top:6px;height:2px;border-radius:2px;z-index:3}
/* 1: a lâmina — a peça inteira de vidro grosso. A borda refrata forte; o miolo quase não mexe. */
.vidro-lamina{position:absolute;inset:0;z-index:0;border-radius:inherit;pointer-events:none;background:var(--v-brilho),var(--lam-tinta);-webkit-backdrop-filter:var(--lente,) blur(var(--lam-desfoque)) saturate(1.5);backdrop-filter:var(--lente,) blur(var(--lam-desfoque)) saturate(1.5);
  box-shadow:inset 0 0 0 1px rgb(255 255 255/.34),inset 0 0 0 7px rgb(255 255 255/.07),inset 0 0 0 8px rgb(255 255 255/.16),inset 0 3px 2px rgb(255 255 255/.5),inset 0 18px 22px -14px rgb(255 255 255/.26),inset 0 -3px 2px rgb(255 255 255/.22),inset 0 -20px 24px -14px rgb(0 0 0/.34)}
/* O reflexo que acompanha o contorno: forte no canto de cima, de volta no canto de baixo. */
.vidro-lamina::after{content:"";position:absolute;inset:0;padding:2px;border-radius:inherit;background:linear-gradient(140deg,rgb(255 255 255/.98),rgb(255 255 255/.24) 26%,rgb(255 255 255/.08) 60%,rgb(255 255 255/.7));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}
/* 2: as placas da lateral e do conteúdo — vidro mais fosco, onde o texto corrido mora. */
.vidro-placa{position:absolute;inset:0;z-index:0;border-radius:18px;pointer-events:none;grid-row:1;background:var(--v-brilho),linear-gradient(180deg,rgb(255 255 255/.11),rgb(255 255 255/.02) 40%),rgb(84 90 106/.26);-webkit-backdrop-filter:var(--lente,) blur(24px) saturate(1.7) brightness(.5);backdrop-filter:var(--lente,) blur(24px) saturate(1.7) brightness(.5);box-shadow:var(--aro),inset 0 -30px 40px -32px rgb(255 214 150/.3),var(--chao)}
.vidro-placa.da-lateral{grid-column:1}.vidro-placa.do-conteudo{grid-column:2}
html.vidro :is(nav,main){position:relative;z-index:1;background:none;box-shadow:none;border-radius:18px}
html.vidro nav{padding:.75rem .55rem 5.6rem;gap:.15rem}
html.vidro main{padding:.4rem 1.6rem 1.5rem;scrollbar-width:thin}

/* ---------- Botões: o do site. Cúpula de vidro (::after) sobre o corpo; no primário, o líquido âmbar (::before)
   dentro da cúpula. A peça refrata o que está embaixo dela. ---------- */
html.vidro ${B}{position:relative;isolation:isolate;border:1px solid transparent;border-radius:999px;color:var(--texto);background:linear-gradient(180deg,rgb(255 255 255/.16),rgb(255 255 255/.03) 46%,rgb(255 255 255/.09));-webkit-backdrop-filter:var(--lente,) blur(3px) saturate(1.5) brightness(var(--pec-filtro-claro));backdrop-filter:var(--lente,) blur(3px) saturate(1.5) brightness(var(--pec-filtro-claro));box-shadow:0 2px 3px rgb(0 0 0/.5),0 12px 16px -12px rgb(0 0 0/.6);transition:transform var(--v-toque) var(--v-saida),filter var(--v-toque)}
html.vidro ${B}::after{content:"";position:absolute;inset:-1px;z-index:-1;border-radius:inherit;pointer-events:none;background:var(--cupula);box-shadow:inset 0 2px 1px rgb(255 255 255/.86),inset 0 0 0 1px rgb(255 255 255/.4),inset 0 -2px 1px rgb(255 255 255/.46),inset 0 -7px 9px -5px rgb(255 255 255/.3);transition:box-shadow var(--v-toque),opacity var(--v-toque)}
html.vidro ${B}:hover{background:linear-gradient(180deg,rgb(255 255 255/.24),rgb(255 255 255/.07) 46%,rgb(255 255 255/.14));filter:brightness(1.08)}
/* Apertado: afunda de verdade — desce, encolhe um fio, a luz de cima vira sombra. */
html.vidro ${B}:active{transform:translateY(1px) scale(.985);filter:none;box-shadow:0 1px 1px rgb(0 0 0/.5)}
html.vidro ${B}:active::after{box-shadow:inset 0 3px 5px rgb(0 0 0/.5),inset 0 0 0 1px rgb(255 255 255/.26),inset 0 -2px 1px rgb(255 255 255/.5)}
html.vidro ${B}:disabled{box-shadow:none;filter:saturate(.5)}
html.vidro ${B}:disabled::after{opacity:.55}
html.vidro main button:disabled:active{transform:none}
html.vidro :is(button,a.botao,input,select,summary):focus-visible{outline:2px solid var(--amarelo);outline-offset:3px}
/* Primário: a cápsula âmbar do TCF. O líquido fica recuado dentro da cúpula e derrama a cor no chão. */
html.vidro main button.principal{color:#1a1200;font-weight:650;text-shadow:0 1px 0 rgb(255 255 255/.5);background:transparent;box-shadow:0 2px 3px rgb(0 0 0/.6),0 16px 20px -13px rgb(var(--ambar)/.75)}
html.vidro main button.principal::before{content:"";position:absolute;inset:3px;z-index:-2;border-radius:inherit;pointer-events:none;background:var(--miolo);opacity:.94;box-shadow:inset 0 1px 1px rgb(255 255 255/.8),0 0 9px 3px rgb(var(--ambar)/.5)}
html.vidro main button.principal::after{box-shadow:inset 0 2px 1px rgb(255 255 255/.88),inset 0 0 0 1px rgb(255 255 255/.41),inset 0 -2px 1px rgb(255 255 255/.5),inset 0 -7px 9px -5px rgb(var(--ambar)/.8)}
html.vidro main button.principal:hover{background:transparent;filter:brightness(1.07)}
html.vidro main button.principal:active{box-shadow:0 1px 1px rgb(0 0 0/.6),0 6px 10px -8px rgb(var(--ambar)/.7)}
html.vidro main button.principal:active::before{box-shadow:inset 0 3px 5px rgb(150 70 0/.7),0 0 6px 2px rgb(var(--ambar)/.4)}
html.vidro main button.principal:disabled{box-shadow:0 2px 3px rgb(0 0 0/.4)}
html.vidro main button.principal:disabled::before{box-shadow:inset 0 1px 1px rgb(255 255 255/.8)}
html.vidro button.grande{padding:.75rem 1.7rem}
html.vidro button.grande::before{inset:4px}
/* As pastas marcadas do primeiro passo usam a face âmbar direta (o ::before delas é o ✓). */
html.vidro main .acesso-chips button[aria-pressed=true]{color:#1a1200;font-weight:650;text-shadow:0 1px 0 rgb(255 255 255/.5);background:var(--miolo)}
html.vidro main .acesso-chips .acesso-outra{color:var(--muted)}
html.vidro main .pc-acoes .perigo{color:#ffd9d4}
html.vidro main .pc-acoes .perigo::after{box-shadow:inset 0 2px 1px rgb(255 255 255/.8),inset 0 0 0 1px rgb(255 150 140/.6),inset 0 -2px 1px rgb(255 255 255/.4),inset 0 -7px 9px -5px rgb(226 52 60/.75)}
html.vidro button.link{color:var(--link);text-shadow:var(--letra)}

/* ---------- Lateral ---------- */
html.vidro .marca{font-size:.86rem;font-weight:650;color:var(--texto);letter-spacing:.01em}
html.vidro .marca img{box-shadow:0 1px 2px rgb(0 0 0/.6)}
html.vidro nav button{position:relative;isolation:isolate;border-radius:12px;padding:.52rem .7rem;color:var(--muted);font-weight:500;transition:background var(--v-toque),color var(--v-toque),transform var(--v-toque) var(--v-saida)}
html.vidro nav button:hover{background:rgb(255 255 255/.1);color:var(--texto)}
html.vidro nav button:active{transform:translateY(1px) scale(.99);background:rgb(0 0 0/.2);box-shadow:inset 0 2px 4px rgb(0 0 0/.5)}
/* O item ativo é uma tecla de vidro: refrata o que está embaixo e tem a mesma cúpula dos botões. */
html.vidro nav button[aria-current=page] svg{color:var(--amarelo);filter:drop-shadow(0 1px 1px rgb(0 0 0/.6))}
html.vidro [data-aba="computadores"]{display:flex}
html.vidro .sem-vinculo [data-aba="computadores"]{display:none}
/* Minimizar e fechar: um de cada, no canto de cima (o «Fechar» do menu sai de cena e empresta o fluxo). */
html.vidro nav .fechar{display:none}
.previa-controles{position:fixed;z-index:5;top:19px;right:19px;display:flex;gap:.45rem}
html.vidro .previa-controles button{display:grid;place-items:center;width:1.9rem;height:1.9rem;padding:0;border-radius:50%;color:#fff}
html.vidro .previa-controles .previa-fechar:hover{background:linear-gradient(180deg,rgb(255 150 140/.6),rgb(226 52 60/.55))}
html.vidro h1{padding-right:4.8rem}
/* Os dois botões temporários da prévia, no pé da lateral: alternar o vidro e refazer a foto do fundo. */
html.vidro .previa-pe{position:fixed;z-index:5;left:calc(8px + .55rem);bottom:calc(8px + .7rem);width:calc(14.5rem - 1.1rem);display:grid;gap:.35rem}
html.vidro .previa-pe button{display:flex;align-items:center;gap:.45rem;width:100%;padding:.4rem .7rem;font-size:.8rem;line-height:1.5;white-space:nowrap;color:var(--texto);border:0;border-radius:12px;background:var(--poco-face);box-shadow:var(--poco);text-shadow:var(--letra);-webkit-backdrop-filter:blur(8px) brightness(.8);backdrop-filter:blur(8px) brightness(.8);transition:background var(--v-toque),transform var(--v-toque) var(--v-saida)}
html.vidro .previa-pe button:hover{background:rgb(0 0 0/.36)}
html.vidro .previa-pe button:active{transform:translateY(1px)}
html.vidro .previa-pe svg{flex:none}

/* ---------- Conteúdo ---------- */
html.vidro h1{font-size:1.4rem;font-weight:650;letter-spacing:-.02em;padding-top:.85rem;padding-bottom:.75rem}
html.vidro .trilha{margin:.75rem 0 .2rem}
html.vidro .pular{margin-top:.5rem}
html.vidro .linha strong{font-weight:600}
html.vidro :is(.linha small,.subtitulo,.passo-num,.rotulo,.acesso-dica,.guia-msg,.guia-outro,.reserva-vinculo){color:var(--muted)}
html.vidro .passo h2,html.vidro .acesso h2,html.vidro .chegada h2{font-weight:650}

/* Chaves: canaleta escavada no vidro, botão convexo; ligada, a canaleta enche de âmbar. */
html.vidro input[role=switch]{width:2.9rem;height:1.65rem;border-radius:999px;background:var(--poco-face);box-shadow:var(--poco);transition:background .2s,box-shadow .2s}
html.vidro input[role=switch]::after{top:.2rem;left:.2rem;width:1.25rem;height:1.25rem;background:radial-gradient(90% 90% at 50% 12%,#fff,#e9e6df 55%,#b9b6ae);box-shadow:inset 0 1px 0 #fff,inset 0 -1px 1px rgb(0 0 0/.22),0 1px 1px rgb(0 0 0/.6),0 3px 5px -1px rgb(0 0 0/.45);transition:transform .28s var(--v-saida),width var(--v-toque)}
html.vidro input[role=switch]:checked{background:linear-gradient(180deg,#f09b00,#ffc60a 60%,#ffe05a);box-shadow:inset 0 1px 3px rgb(130 60 0/.7),inset 0 0 0 1px rgb(255 240 170/.4),0 1px 0 rgb(255 255 255/.25),0 6px 10px -6px rgb(var(--ambar)/.7)}
html.vidro input[role=switch]:checked::after{transform:translateX(1.25rem)}
html.vidro input[role=switch]:active::after{width:1.45rem}
html.vidro input[role=switch]:checked:active::after{transform:translateX(1.05rem)}

/* Campos: poços de vidro. */
html.vidro :is(select,.nova input){color:var(--texto);background:var(--poco-face);border-color:transparent;border-radius:.8rem;box-shadow:var(--poco);-webkit-backdrop-filter:var(--lente,) blur(6px) brightness(.85);backdrop-filter:var(--lente,) blur(6px) brightness(.85);transition:box-shadow var(--v-toque)}
html.vidro :is(select,.nova input):hover{box-shadow:var(--poco),inset 0 0 0 1px rgb(255 255 255/.22)}
html.vidro ::placeholder{color:rgb(255 255 255/.62)}
html.vidro select option{background:#1b1c22;color:#f5f4f1}
html.vidro .copia code{background:var(--poco-face);border-color:transparent;border-radius:.8rem;box-shadow:var(--poco)}

/* Cartões: vidro mais claro que a placa. Os que guardam botões pintam o vidro no ::before. */
html.vidro :is(.robo-trabalhando,.acesso-op,.pastas ul,.guia-etapa){border-color:transparent;background:linear-gradient(180deg,rgb(255 255 255/.13),rgb(255 255 255/.03) 46%,rgb(255 255 255/.07));-webkit-backdrop-filter:var(--lente,) blur(4px) saturate(1.4) brightness(var(--pec-filtro-claro));backdrop-filter:var(--lente,) blur(4px) saturate(1.4) brightness(var(--pec-filtro-claro));box-shadow:var(--aro-fino),var(--chao)}
html.vidro .guia-etapa{border:0;background:linear-gradient(180deg,rgb(255 214 90/.2),rgb(255 170 30/.06));box-shadow:inset 0 1px 0 rgb(255 236 170/.7),inset 0 0 0 1px rgb(255 203 5/.42),inset 0 -8px 12px -8px rgb(var(--ambar)/.4),var(--chao)}
html.vidro .acesso-op{border:1px solid transparent;color:var(--texto);transition:transform var(--v-toque) var(--v-saida),box-shadow var(--v-toque)}
html.vidro .acesso-op small{color:var(--muted)}
html.vidro .acesso-op:hover{background:linear-gradient(180deg,rgb(255 255 255/.2),rgb(255 255 255/.06) 46%,rgb(255 255 255/.11))}
html.vidro .acesso-op:active{transform:translateY(1px) scale(.995)}
html.vidro .acesso-op::before{border:0;background:var(--poco-face);box-shadow:var(--poco)}
html.vidro .acesso-op[aria-checked=true]{background:linear-gradient(180deg,rgb(255 214 90/.24),rgb(255 170 30/.08));box-shadow:inset 0 1.5px 1px rgb(255 240 190/.8),inset 0 0 0 1.5px rgb(255 203 5/.7),inset 0 -10px 14px -10px rgb(var(--ambar)/.5),var(--chao)}
html.vidro .acesso-op[aria-checked=true]::before{background:radial-gradient(#1a1200 0 30%,transparent 34%),var(--miolo);box-shadow:inset 0 1px 0 rgb(255 255 255/.85),0 1px 1px rgb(0 0 0/.6)}
html.vidro :is(.selo,.acesso-selo,.guia-feitas .guia-ok,.guia-pontos i.atual),html.vidro .guia-falas li::before{background:var(--miolo);box-shadow:inset 0 1px 0 rgb(255 255 255/.85),inset 0 -1px 1px rgb(176 84 0/.5),0 1px 1px rgb(0 0 0/.6);color:#1a1200;text-shadow:none}
html.vidro .guia-pontos i{background:rgb(0 0 0/.3);box-shadow:inset 0 1px 1px rgb(0 0 0/.6),0 1px 0 rgb(255 255 255/.2)}
html.vidro .guia-foto{border-color:transparent;border-radius:14px;box-shadow:0 0 0 1px rgb(255 255 255/.3),0 1px 2px rgb(0 0 0/.5),0 14px 26px -14px rgb(0 0 0/.7)}
/* Barra de progresso: canaleta escavada, com bastões âmbar polidos dentro. */
html.vidro .trilha li{height:6px;border-radius:99px;background:rgb(0 0 0/.3);box-shadow:inset 0 1px 2px rgb(0 0 0/.65),0 1px 0 rgb(255 255 255/.2)}
html.vidro .trilha li.feita{background:linear-gradient(180deg,#fff0a0,#ffcb05 45%,#f0a000);box-shadow:inset 0 1px 0 rgb(255 255 255/.75),0 1px 1px rgb(0 0 0/.5),0 4px 6px -3px rgb(var(--ambar)/.7)}
html.vidro .trilha li.atual{background:linear-gradient(180deg,rgb(255 255 255/.5),rgb(255 255 255/0) 50%),linear-gradient(90deg,#ffcb05,#c8102e);box-shadow:inset 0 1px 0 rgb(255 255 255/.55),0 1px 1px rgb(0 0 0/.5)}
html.vidro :is(.passos-barra,h1,.linha,.pastas,.guia-feitas li,.pcs-rodape){border-color:var(--linha)}

/* Avisos: vidro colorido (âmbar, vermelho, verde). */
html.vidro :is(.nota,.aviso,.aceite,.ok-fixo,.erro,.ok-conectado){border:0;border-radius:.8rem;-webkit-backdrop-filter:var(--lente,) blur(6px) saturate(1.4);backdrop-filter:var(--lente,) blur(6px) saturate(1.4)}
html.vidro :is(.nota,.aviso,.aceite,.ok-fixo){color:#fff3c4;background:linear-gradient(180deg,rgb(255 214 90/.22),rgb(255 170 30/.08));box-shadow:inset 0 1px 0 rgb(255 236 170/.7),inset 0 0 0 1px rgb(255 203 5/.4),inset 0 -8px 12px -8px rgb(var(--ambar)/.35),var(--chao)}
html.vidro .aceite{box-shadow:inset 0 1px 0 rgb(255 236 170/.8),inset 0 0 0 2px rgb(255 203 5/.8),var(--chao)}
html.vidro .erro{color:#ffe0dc;background:linear-gradient(180deg,rgb(255 120 110/.26),rgb(226 52 60/.1));box-shadow:inset 0 1px 0 rgb(255 190 180/.7),inset 0 0 0 1px rgb(255 120 110/.5),inset 0 -8px 12px -8px rgb(226 52 60/.45),var(--chao)}
html.vidro .ok-conectado{color:#c9f7dc;background:linear-gradient(180deg,rgb(95 208 143/.24),rgb(95 208 143/.08));box-shadow:inset 0 1px 0 rgb(170 240 200/.7),inset 0 0 0 1px rgb(95 208 143/.5),inset 0 -8px 12px -8px rgb(40 160 100/.45),var(--chao)}
html.vidro .ok{color:var(--muted)}

/* ---------- Meus computadores ---------- */
.pcs-intro{margin:.9rem 0 .2rem;color:var(--muted);font-size:.92rem}
.pcs{list-style:none;margin:.9rem 0 0;padding:0;display:grid;gap:.7rem}
.pc{position:relative;isolation:isolate;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:.2rem .95rem;align-items:center;padding:.85rem 1rem;border-radius:1rem}
.pc::before{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;background:linear-gradient(180deg,rgb(255 255 255/.13),rgb(255 255 255/.03) 46%,rgb(255 255 255/.07));-webkit-backdrop-filter:var(--lente,) blur(4px) saturate(1.4) brightness(var(--pec-filtro-claro));backdrop-filter:var(--lente,) blur(4px) saturate(1.4) brightness(var(--pec-filtro-claro));box-shadow:var(--aro-fino),var(--chao)}
.pc.este::before{background:linear-gradient(180deg,rgb(255 214 90/.2),rgb(255 170 30/.05));box-shadow:inset 0 1px 0 rgb(255 236 170/.75),inset 0 0 0 1px rgb(255 203 5/.4),inset 0 -10px 14px -10px rgb(var(--ambar)/.4),var(--chao)}
.pc-desenho{grid-row:span 2;display:grid;place-items:center;width:2.9rem;height:2.9rem;border-radius:.85rem;color:var(--muted);background:var(--poco-face);box-shadow:var(--poco)}
.pc-desenho .pc-raio{fill:rgb(255 255 255/.45);stroke:none}
.pc.ligado .pc-desenho{color:var(--texto)}
.pc.ligado .pc-desenho .pc-raio{fill:var(--amarelo)}
.pc-nome{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem;min-width:0;font-weight:650;font-size:1.02rem;letter-spacing:-.01em}
.pc-nome>span:first-child{overflow-wrap:anywhere}
.pc-selo{flex:none;padding:.05rem .55rem;border-radius:999px;font-size:.7rem;font-weight:650;letter-spacing:.02em;white-space:nowrap;color:#1a1200;text-shadow:none;background:var(--miolo);box-shadow:inset 0 1px 0 rgb(255 255 255/.85),0 1px 1px rgb(0 0 0/.5)}
.pc-selo.exemplo{color:var(--texto);text-shadow:var(--letra);background:none;box-shadow:none;border:1px dashed rgb(255 255 255/.6);text-transform:lowercase}
.pc-meta{grid-column:2;display:flex;flex-wrap:wrap;align-items:center;gap:.3rem .6rem;color:var(--muted);font-size:.86rem}
.pc-estado{display:inline-flex;align-items:center;gap:.4rem}
.pc-estado::before{content:"";width:.5rem;height:.5rem;border-radius:50%;background:#a0a0a6;box-shadow:inset 0 1px 0 rgb(255 255 255/.4),0 1px 1px rgb(0 0 0/.5)}
.pc.ligado .pc-estado{color:#c9f7dc}
.pc.ligado .pc-estado::before{background:#5fd08f;box-shadow:inset 0 1px 0 rgb(255 255 255/.6),0 0 0 3px rgb(95 208 143/.24),0 1px 1px rgb(0 0 0/.5)}
.pc-meta i{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.7}
.pc-acoes{grid-column:3;grid-row:1/span 2;display:flex;gap:.5rem;align-items:center}
.pc-acoes :is(a.botao,button){padding:.34rem .85rem;font-size:.86rem}
.pcs-rodape{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin:1.1rem 0 0;padding-top:.9rem;border-top:1px solid var(--linha);color:var(--muted);font-size:.88rem}
.pcs-previa{margin:.8rem 0 0;color:var(--muted);font-size:.8rem}
.pcs-previa[data-chamou]{color:#fff3c4}

/* ---------- Vidro do navegador («líquido») ----------
   As placas saem: fica a lâmina, quase só lente, e o que está atrás aparece — nítido no miolo, dobrado nas
   bordas grossas. Cada bloco de texto ganha a própria pastilha de vidro fosco (translúcida, não preta): ela
   desfoca e escurece só o bastante para a letra não brigar com o que passa atrás. */
${L}{--lam-desfoque:.6px;--lam-tinta:linear-gradient(180deg,rgb(255 255 255/.1),rgb(255 255 255/0) 9%,rgb(255 255 255/0) 88%,rgb(0 0 0/.14));--pec-filtro-claro:1.3}
${L} .vidro-lamina{-webkit-backdrop-filter:var(--lente,) blur(var(--lam-desfoque)) saturate(1.3);backdrop-filter:var(--lente,) blur(var(--lam-desfoque)) saturate(1.3);box-shadow:inset 0 0 0 1px rgb(255 255 255/.4),inset 0 0 0 3px rgb(0 0 0/.16),inset 0 0 0 9px rgb(255 255 255/.09),inset 0 0 0 10px rgb(255 255 255/.24),inset 0 4px 3px rgb(255 255 255/.62),inset 0 22px 26px -16px rgb(255 255 255/.34),inset 0 -4px 3px rgb(255 255 255/.3),inset 0 -24px 28px -16px rgb(0 0 0/.36)}
/* Com o fundo ao vivo, o que está atrás da lâmina é uma tela da própria página que muda a cada quadro: a lâmina
   deixa de refazer o desfoque (0,6 px) e a saturação da janela inteira a cada quadro — custava mais que todo o resto. */
${TRANSPARENTE}.vivo-ok .vidro-lamina{-webkit-backdrop-filter:none;backdrop-filter:none}
${L} .vidro-placa{display:none}
${L} nav{gap:.3rem}
${L} main{padding:.4rem 1rem .9rem .6rem}
/* A pastilha: o vidro fica num ::before para os botões de dentro continuarem enxergando o fundo. */
${L} :is([data-painel]>:not(.pcs,.nota,.aviso,.aceite),.pc,.topo,nav button,main>.ok){position:relative;isolation:isolate}
${L} :is([data-painel]>:not(.pcs,.nota,.aviso,.aceite),.pc,.topo,nav button,main>.ok)::before{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:rgb(17 22 26/.38);-webkit-backdrop-filter:blur(14px) saturate(1.12);backdrop-filter:blur(14px) saturate(1.12);box-shadow:inset 0 1px 0 rgb(255 255 255/.28),0 4px 12px -7px rgb(0 0 0/.22)}
${L} [data-painel]>*{margin-top:.5rem;margin-bottom:0;padding:.7rem 1rem;border:0;border-radius:16px}
${L} [data-painel]>h1{display:table;margin-top:.5rem;padding:.3rem 1.05rem;border-radius:999px;font-size:1.15rem}
${L} [data-painel]>.trilha{padding:.45rem .65rem;border-radius:999px}
${L} [data-painel]:not(.escolhendo-acesso)>:is(.pular,.pcs-intro,.pcs-previa):not([hidden]){display:table;padding:.25rem .9rem;border-radius:999px}
${L} [data-painel]>.pcs{padding:0}
${L} [data-painel]>.passo{min-height:0;padding:.7rem 1.1rem .8rem}
${L} .passo :is(p,.robo-trabalhando,.guia-etapa){margin-top:.4rem;margin-bottom:.4rem}
${L} .passo .voltar{margin:0 0 .3rem}
${L} .passo .subtitulo{margin:.1rem 0 .5rem}
${L} .guia-feitas{margin:.4rem 0}
${L} .topo{align-self:flex-start;margin:0 0 .35rem;padding:.4rem .85rem;border-radius:999px}
${L} nav button{color:var(--texto)}
${L} nav button:hover{background:none;filter:brightness(1.15)}
${L} .pc.este::before{background:linear-gradient(180deg,rgb(255 214 90/.24),rgb(255 170 30/.06)),rgb(30 24 10/.3);box-shadow:inset 0 1.5px 1px rgb(255 240 190/.8),inset 0 0 0 1px rgb(255 203 5/.5),inset 0 -10px 14px -10px rgb(var(--ambar)/.45),var(--chao)}
/* Peças soltas sobre o vidro aberto (controles da janela, botões da prévia, avisos): fecham um pouco por conta própria. */
${L} :is(.previa-controles button,.previa-pe button){-webkit-backdrop-filter:var(--lente,) blur(12px) saturate(1.6) brightness(.45);backdrop-filter:var(--lente,) blur(12px) saturate(1.6) brightness(.45);background:linear-gradient(180deg,rgb(255 255 255/.16),rgb(255 255 255/.03) 46%,rgb(255 255 255/.09)),rgb(120 126 142/.22)}
${L} .previa-pe button{box-shadow:var(--aro-fino),var(--chao)}
${L} :is([data-painel],main)>:is(.nota,.aviso,.aceite,.erro,.ok-conectado){-webkit-backdrop-filter:var(--lente,) blur(16px) saturate(1.6) brightness(.45);backdrop-filter:var(--lente,) blur(16px) saturate(1.6) brightness(.45)}
${L} main>.ok:not([hidden]){display:table;padding:.25rem .9rem;border-radius:999px;color:var(--texto)}

@media(max-width:640px){
  .vidro-placa.da-lateral{grid-column:1;grid-row:1}.vidro-placa.do-conteudo{grid-column:1;grid-row:2}
  html.vidro .janela{height:100vh;padding:8px;gap:8px}
  html.vidro nav{padding:.5rem .6rem;border-bottom:0}
  html.vidro main{padding:0 1rem 3.4rem}
  html.vidro .previa-pe{left:auto;right:16px;bottom:16px;width:auto}
  .pc{grid-template-columns:auto minmax(0,1fr)}
  .pc-acoes{grid-column:1/-1;grid-row:auto;margin-top:.4rem}
  .pcs-rodape{flex-direction:column;align-items:flex-start}
}
@media (max-width:520px){body.robo-ativo .previa-pe{display:none}}
@media (prefers-reduced-motion:reduce){html.vidro :is(button,a.botao,input[role=switch]::after){transition:none}}

/* ================= LIQUID GLASS dos botões (receita do BT Agro + legibilidade à moda do iPhone) =================
   Cada botão marcado com .lg (pelo script) é uma peça de vidro transparente. Camadas, de trás para a frente:
   .lg-fundo = o que está ATRÁS da janela naquele ponto, nítido;  .lg-lente = o vidro (refrata a borda, satura);
   ::after = reflexos;  ::before = aro de luz na borda.
   Legibilidade, como no vidro do iPhone: o vidro ADAPTA a tinta ao que está atrás — fundo escuro: véu escuro no
   miolo e letra branca; fundo claro (.lg-claro): véu branco no miolo e letra escura. O véu fica só no miolo, onde
   mora o texto; a borda continua limpa, refratando. O :not(#_) só dá peso para vencer as regras antigas. */
${L}:not(#_) .lg{position:relative;isolation:isolate;overflow:hidden;border:0;border-radius:999px;background:transparent;-webkit-backdrop-filter:none;backdrop-filter:none;filter:none;color:#fff;font-weight:550;letter-spacing:-.01em;
  text-shadow:0 1px 1px rgb(0 0 0/.38);--lg-apoio:rgb(8 12 16/.4);--lg-sombra:attr(data-lg-sombra type(<color>),rgb(12 16 20/.22));
  box-shadow:0 1px 1.5px rgb(0 0 0/.19),0 5px 10px -4px var(--lg-sombra);transition:transform 120ms ease}
${L}:not(#_) .lg.lg-claro{color:#11151a;text-shadow:0 1px 1px rgb(255 255 255/.32);--lg-apoio:rgb(255 255 255/.86);box-shadow:0 1px 2px rgb(0 0 0/.22),0 6px 12px -4px rgb(20 26 34/.34),0 14px 18px -12px rgb(255 255 255/.9)}
${L}:not(#_) .lg.lg-claro>.lg-lente{background:linear-gradient(180deg,rgb(255 255 255/.5),transparent 28%,transparent 60%,rgb(20 28 38/.1));box-shadow:inset 0 0 0 1px rgb(255 255 255/.9),inset 0 0 0 3px rgb(20 28 38/.05),inset 0 0 6px 3px rgb(20 28 38/.13),inset 0 2px 2px rgb(255 255 255/1),inset 0 -5px 6px -2px rgb(20 28 38/.26),inset 0 -1px 1px rgb(255 255 255/.8)}
${L}:not(#_) .lg>:is(.lg-fundo,.lg-lente),${L}:not(#_) .lg::before,${L}:not(#_) .lg::after{display:block;position:absolute;inset:0;pointer-events:none}
${L}:not(#_) .lg>.lg-fundo{width:100%;height:100%;z-index:-3}
/* A lente não tem tinta nem desfoque: só a luz de cima e a sombra da base, por dentro. A refração está no próprio fundo. */
${L}:not(#_) .lg>.lg-lente{z-index:-2;border-radius:inherit;-webkit-backdrop-filter:none;backdrop-filter:none;
  /* Vidro grosso: a quina clareia e logo depois escurece (a espessura), o topo recebe a luz e a base faz sombra por dentro. */
  background:linear-gradient(180deg,rgb(255 255 255/.16),transparent 30%,transparent 62%,rgb(10 14 18/.12));
  box-shadow:inset 0 0 0 1px rgb(255 255 255/.34),inset 0 0 0 3px rgb(255 255 255/.1),inset 0 0 5px 3px rgb(10 14 18/.16),inset 0 2px 2px rgb(255 255 255/.55),inset 0 -4px 5px -2px rgb(10 14 18/.34),inset 0 -1px 1px rgb(255 255 255/.4)}
/* Aro de 1 px: forte no alto à esquerda, some ao longo da reta, volta embaixo à direita. */
${L}:not(#_) .lg::before{content:"";z-index:1;padding:1px;border-radius:inherit;opacity:1;-webkit-backdrop-filter:none;backdrop-filter:none;box-shadow:none;
  background:linear-gradient(135deg,rgb(255 255 255/.94),rgb(255 255 255/.42) 15%,rgb(255 255 255/.06) 34%,rgb(24 30 36/.12) 61%,rgb(255 255 255/.3) 80%,rgb(255 255 255/.82));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude}
/* Especular: um fio de 2–3 px no alto e a volta da luz na base. */
${L}:not(#_) .lg::after{content:"";z-index:-1;border-radius:inherit;opacity:1;box-shadow:none;
  background:radial-gradient(ellipse 25% 3px at 22% 1px,rgb(255 255 255/.6),transparent),radial-gradient(ellipse 18% 2px at 81% calc(100% - 1px),rgb(255 255 255/.39),transparent)}
/* Só quando o fundo sob as letras não dá contraste: um apoio do tamanho do rótulo, não da peça inteira. */
${L}:not(#_) .lg.lg-misto>.lg-lente::after{content:"";position:absolute;left:attr(data-x px,0px);top:attr(data-y px,0px);width:attr(data-w px,0px);height:attr(data-h px,0px);border-radius:999px;background:var(--lg-apoio);box-shadow:0 0 7px 5px var(--lg-apoio)}
${L}:not(#_) .lg svg{filter:none}
${L}:not(#_) nav button.lg{min-height:44px;padding-inline:16px;margin-block:2px;font-size:15px}
${L}:not(#_) nav button.lg[aria-current=page]{font-weight:600}
${L}:not(#_) nav button.lg[aria-current=page] svg{color:#ffd25a}
${L}:not(#_) nav button.lg.lg-claro[aria-current=page] svg{color:#855000}
${L}:not(#_) .lg:hover::after{opacity:.85}
${L}:not(#_) .lg:hover{filter:brightness(1.06)}
${L}:not(#_) .lg:active{transform:translateY(1px)}
${L}:not(#_) .lg:focus-visible{outline:2px solid currentColor;outline-offset:3px}
${L}:not(#_) .lg:disabled{opacity:.55;transform:none}
/* Placas de leitura (título, cartões, marca): o mesmo vidro, fosco no miolo para o texto corrido; a tinta
   acompanha o fundo — escuro atrás: véu escuro e letra clara; claro atrás: vidro leitoso e letra escura. */
${L}:not(#_) .lg.lg-placa{border-radius:18px;font-weight:inherit;letter-spacing:normal;text-shadow:none;--letra:none;box-shadow:0 1px 1.5px rgb(0 0 0/.16),0 10px 22px -12px var(--lg-sombra)}
${L}:not(#_) .lg.lg-placa>.lg-lente{background:rgb(17 22 26/.28);box-shadow:inset 0 0 0 1px rgb(255 255 255/.3),inset 0 0 0 4px rgb(255 255 255/.07),inset 0 0 8px 4px rgb(10 14 18/.14),inset 0 2px 2px rgb(255 255 255/.45),inset 0 -5px 7px -3px rgb(10 14 18/.34)}
${L}:not(#_) .lg.lg-placa.lg-claro{--texto:#12161b;--muted:#3b424b;--link:#8a5600;--linha:rgb(0 0 0/.13);color:#12161b}
${L}:not(#_) .lg.lg-placa.lg-claro>.lg-lente{background:rgb(249 250 252/.44);box-shadow:inset 0 0 0 1px rgb(255 255 255/.95),inset 0 0 0 4px rgb(20 28 38/.04),inset 0 0 9px 4px rgb(20 28 38/.1),inset 0 2px 2px rgb(255 255 255/1),inset 0 -6px 8px -3px rgb(20 28 38/.22)}
${L}:not(#_) .lg.lg-placa.lg-claro :is(h1,h2,h3,strong,b,p,li,label,span,summary,small){color:inherit;text-shadow:none}
${L}:not(#_) .lg.lg-placa.lg-claro :is(.link,a:not(.botao)){color:#8a5600;text-shadow:none}
${L}:not(#_) .lg.lg-placa.lg-misto>.lg-lente::after{display:none}
${L}:not(#_) .lg.lg-placa:hover{filter:none}
${L}:not(#_) .lg.lg-placa:active{transform:none}
${L}:not(#_) .lg.lg-placa:hover::after{opacity:1}
${L}:not(#_) .lg.lg-claro :is(.marca,h1){color:#11151a;text-shadow:none}
${L}:not(#_) h1.lg.lg-claro{color:#11151a}
/* Peças pequenas que não são botão (título da tela, marca): vidro limpo, sem reação de clique. */
${L}:not(#_) :is(h1,.topo,.marca).lg:hover{filter:none}
${L}:not(#_) :is(h1,.topo,.marca).lg:active{transform:none}
/* Fundo ao vivo (Windows): enquanto a captura é conferida, um ponto magenta de 6 px diz se a janela aparece no
   próprio vídeo (não pode aparecer). Some assim que a conferência termina. */
.previa-marca-viva{display:none}
html.vivo-conferindo .previa-marca-viva{display:block;position:fixed;z-index:9;left:40px;top:10px;width:6px;height:6px;background:#f0f;pointer-events:none}
/* Janela NÃO transparente (Windows): atrás de tudo, a janela inteira mostra o que está atrás dela, sem lente — é o
   que faz os cantos e as margens da cápsula parecerem transparentes. */
.vidro-atras{display:none}
${TRANSPARENTE} .vidro-atras{display:block;position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:0;pointer-events:none}
/* O desenho também cobre de preto os cantos fora do canvas arredondado. */
html.vidro.fundo-desenhado:not(.capsula-ligada){background:#000}
${O}.capsula-ligada .lg>:is(.lg-fundo,.lg-lente){display:none!important}
/* ================= CÁPSULA DO ROBÔ =================
   Enquanto a extensão é conectada, o painel vira uma placa de vidro de 436 × 124: a frase do passo, a etapa e
   um tubo de vidro que enche de âmbar. O momento autoral é um só: a frente do líquido avança e assenta (680 ms). */
.capsula{display:none}
html.capsula-sua-vez .capsula{--sua-vez:1}
html.capsula-ligada :is(.janela,.previa-pe,.previa-controles,.vidro-lamina,.vidro-placa,.previa-arrasto,.vidro-fundo){display:none!important}
html.capsula-ligada,html.capsula-ligada body{overflow:hidden!important}
html.capsula-ligada body{-webkit-app-region:drag}
html.capsula-ligada:not(#_) .capsula{display:grid;position:fixed!important;inset:8px;z-index:6;box-sizing:border-box;grid-template-columns:20px minmax(0,1fr) auto auto;grid-template-rows:40px 22px 16px;column-gap:10px;row-gap:7px;align-items:center;padding:10px 14px 14px;border-radius:18px;-webkit-app-region:drag;--nivel:0;--assentar:680ms cubic-bezier(.16,1,.3,1)}
html.capsula-ligada:not(#_) .capsula.lg-placa{border-radius:18px}
/* Cápsula no estado opaco (fundo ao vivo indisponível ou ainda sendo conferido): a mesma caixinha, preta. */
${O}.capsula-ligada:not(#_) .capsula{color:var(--texto);background:radial-gradient(120% 80% at 70% -10%,rgb(255 203 5/.07),transparent 60%),linear-gradient(180deg,#17181d,#0b0c10 60%,#08090c);box-shadow:inset 0 1px 0 rgb(255 255 255/.14),inset 0 0 0 1px rgb(255 255 255/.07)}
${O}.capsula-ligada:not(#_) .capsula-abrir{border:0;color:inherit;background:rgb(255 255 255/.08);cursor:pointer}
.capsula-raio{cursor:pointer;-webkit-app-region:no-drag;width:20px;height:20px;border-radius:5px;align-self:start;margin-top:1px}
.capsula-msg{grid-column:2/-1;align-self:start;margin:0;font-size:15px;line-height:20px;font-weight:600;letter-spacing:-.01em;text-wrap:balance;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.capsula-etapa{grid-column:2;margin:0;font-size:12.5px;line-height:22px;font-weight:500;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.capsula[data-espera] .capsula-etapa{opacity:1;font-weight:650}
html.capsula-ligada:not(#_) .capsula-parar{-webkit-app-region:no-drag;padding:0 8px;height:22px;border:0;border-radius:6px;background:none;box-shadow:none;color:inherit;font:inherit;font-size:12.5px;font-weight:600;text-shadow:inherit;opacity:.86;cursor:pointer}
html.capsula-ligada:not(#_) .capsula-parar:hover{opacity:1;text-decoration:underline;text-underline-offset:3px}
html.capsula-ligada:not(#_) .capsula-parar:focus-visible{outline:2px solid currentColor;outline-offset:2px}
html.capsula-ligada:not(#_) .capsula-abrir{display:grid;place-items:center;width:32px;height:32px;margin:-5px -6px -5px 0;padding:0;border-radius:50%;-webkit-app-region:no-drag}
.capsula-medidor{grid-column:1/-1;position:relative;isolation:isolate}
/* Cáustica: a luz âmbar que o líquido projeta embaixo do tubo, só sob a parte cheia. */
.capsula-medidor::before{content:"";position:absolute;inset:100% 2px auto;height:5px;background:radial-gradient(ellipse at 50% 0,rgb(255 176 0/.52),rgb(255 203 5/.16) 45%,transparent 74%);transform-origin:left center;transform:scaleX(clamp(0,var(--nivel),1));transition:transform var(--assentar);pointer-events:none}
.capsula-tubo{position:relative;height:16px;overflow:hidden;border-radius:999px;background:linear-gradient(180deg,rgb(26 32 38/.34),rgb(95 108 120/.07) 55%,rgb(255 255 255/.17));box-shadow:inset 0 0 0 1px rgb(26 32 38/.38),inset 0 2px 3px rgb(12 17 20/.28),0 1px 0 rgb(255 255 255/.48)}
.capsula-volume{position:absolute;inset:2px;overflow:hidden;border-radius:inherit}
.capsula-liquido{position:absolute;inset:0;--ambar:linear-gradient(180deg,rgb(255 236 151/.78) 0%,rgb(255 203 5/.94) 27%,rgb(255 194 0/.82) 51%,rgb(255 176 0/.95) 76%,rgb(167 94 0/.94) 100%);transform:translateX(calc((clamp(0,var(--nivel),1) - 1) * 100%));transition:transform var(--assentar)}
.capsula-liquido::before{content:"";position:absolute;inset:0 5px 0 0;background:var(--ambar)}
.capsula-menisco{position:absolute;inset:0 0 0 auto;width:7px;border-radius:0 85% 75% 0;transform-origin:left center;background:radial-gradient(ellipse at 65% 23%,rgb(255 253 220/.94),transparent 38%),var(--ambar);box-shadow:inset -1px 0 0 rgb(123 68 0/.65),inset -2px 0 0 rgb(255 233 145/.85)}
/* A linha de luz imóvel do vidro, que atravessa a parte cheia e a vazia. */
.capsula-tubo::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;background:linear-gradient(180deg,transparent 1px,rgb(255 255 255/.74) 2px,rgb(255 255 255/.18) 3px,transparent 5px);box-shadow:inset 0 -2px 1px rgb(44 41 31/.22),inset 0 -1px 0 rgb(255 255 255/.52)}
.capsula[data-espera] :is(.capsula-liquido,.capsula-medidor::before){transition:none}
.capsula-troca .capsula-msg{animation:capsula-fala 260ms cubic-bezier(.16,1,.3,1)}
@keyframes capsula-fala{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.capsula .capsula-liquido,.capsula .capsula-medidor::before{transition:none}.capsula .capsula-menisco{transform:none!important}.capsula-troca .capsula-msg{animation:none}}
/* Arrastar a janela sem moldura: uma faixa no topo (fora dos botões de minimizar e fechar), a marca e o título. */
.previa-arrasto{display:none}
html.previa-sem-moldura .previa-arrasto{display:block;position:fixed;z-index:4;left:0;top:0;right:96px;height:30px;-webkit-app-region:drag}
html.previa-sem-moldura:not(#_) :is(.topo,.marca,h1){-webkit-app-region:drag;cursor:default}
/* ---- Espessura e brilhos (15/12) ---- */
/* Placa escura: vidro grosso. Segundo aro por dentro (a espessura), reflexo na base e luz no alto. */
html.vidro:not(#_) .lg.lg-placa:not(.lg-claro)>.lg-lente{box-shadow:inset 0 0 0 1px rgb(255 255 255/.34),inset 0 0 0 5px rgb(0 0 0/.2),inset 0 0 0 6px rgb(255 255 255/.075),inset 0 2px 2px rgb(255 255 255/.5),inset 0 -1px 0 rgb(255 255 255/.26),inset 0 -12px 12px -10px rgb(255 255 255/.13),inset 0 0 10px 4px rgb(10 14 18/.16) !important}
/* Pontos de brilho no aro (a luz pega na quina do vidro) e um véu de luz vindo do canto de cima. */
html.vidro:not(#_) .lg.lg-placa:not(.lg-claro)>.lg-lente{background-image:radial-gradient(90px 2.5px at 78% 0,rgb(255 255 255/1),transparent 70%),radial-gradient(2.5px 38px at 100% 34%,rgb(255 255 255/.85),transparent 70%),radial-gradient(64px 2.5px at 16% 100%,rgb(255 255 255/.8),transparent 70%),radial-gradient(2.5px 30px at 0 70%,rgb(255 255 255/.6),transparent 70%),linear-gradient(135deg,rgb(255 255 255/.085),transparent 30%) !important}
/* Botão principal: âmbar maciço com base (a espessura aparece embaixo) e sombra de contato. */
html.vidro:not(#_) main button.principal{box-shadow:0 3px 0 -1px rgb(150 92 0/.95),0 5px 8px rgb(0 0 0/.62),0 18px 26px -12px rgb(var(--ambar)/.8) !important}
html.vidro:not(#_) main button.principal:active{transform:translateY(2px);box-shadow:0 1px 0 -1px rgb(150 92 0/.95),0 2px 4px rgb(0 0 0/.6),0 8px 14px -10px rgb(var(--ambar)/.7) !important}
/* Cápsula «sua vez»: o vidro fica verde (sinal de pode clicar, é seguro) e o ponto pulsa devagar. */
html.capsula-sua-vez:not(#_) .capsula{box-shadow:0 0 0 1px rgb(52 211 153/.6),0 0 28px rgb(16 185 129/.38),0 12px 26px -12px rgb(0 0 0/.7) !important}
html.capsula-sua-vez:not(#_) .capsula>.lg-lente{background:linear-gradient(180deg,rgb(16 185 129/.34),rgb(6 78 59/.42)) !important;box-shadow:inset 0 0 0 1px rgb(110 231 183/.75),inset 0 0 0 5px rgb(0 0 0/.16),inset 0 2px 2px rgb(255 255 255/.55),inset 0 -12px 14px -9px rgb(52 211 153/.55) !important}
html.capsula-sua-vez:not(#_) .capsula{color:#f0fff8 !important}
html.vidro:not(#_) .capsula-ponto{grid-column:1;grid-row:2;justify-self:center;pointer-events:none;color:#34d399;font-size:.8rem;text-shadow:0 0 10px rgb(52 211 153/.9);animation:sua-vez 1.6s ease-in-out infinite}
@keyframes sua-vez{50%{opacity:.45}}
@media(prefers-reduced-motion:reduce){html.vidro:not(#_) .capsula-ponto{animation:none}}
/* ---- Primeira tela (computador ainda não ligado): sem a coluna vazia, cartão no centro ---- */
html.vidro:not(#_) .janela.sem-vinculo{grid-template-columns:minmax(0,1fr) !important}
html.vidro:not(#_) .janela.sem-vinculo nav{position:absolute;left:14px;top:14px;z-index:3;padding:0 !important;background:none;overflow:visible;width:auto}
html.vidro:not(#_) .janela.sem-vinculo main{display:flex;align-items:center;justify-content:center;padding:3.2rem 1.5rem 2rem}
html.vidro:not(#_) .janela.sem-vinculo main form{width:min(31rem,100%)}
html.vidro:not(#_) .janela.sem-vinculo h1{width:fit-content;margin:0 auto 1rem;padding-right:1.1rem !important;font-size:1.7rem;text-align:center}
html.vidro:not(#_) .janela.sem-vinculo .chegada{text-align:center;padding:1.5rem 1.6rem 1.4rem}
html.vidro:not(#_) .janela.sem-vinculo .chegada h2{font-size:1.12rem;margin:.9rem auto 1.2rem;max-width:22ch;line-height:1.35}
html.vidro:not(#_) .janela.sem-vinculo .chegada button.principal.grande{padding:.9rem 2.3rem;font-size:1.1rem}
html.vidro:not(#_) .janela.sem-vinculo .chegada .nota{text-align:center}
html.vidro:not(#_) .janela.sem-vinculo .chegada details{text-align:center}
/* Mac (html.fundo-nativo): parado fica o vidro escuro de cima. No trabalho e na cápsula a página
   abre — o sistema desenha o material — e a peça guarda tinta fixa, borda e brilho, sem foto.
   rgb(8 10 14 / .82) e rgb(4 40 32 / .88) sobre branco, com #fbfaf7, passam de 4,5:1. */
html.fundo-nativo{--tinta-nativa:rgb(8 10 14/.82);--texto-nativo:#fbfaf7;--tinta-sua-vez:rgb(4 40 32/.88)}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido),html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido) body{background:transparent!important}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido) :is(.vidro-fundo,.vidro-atras){display:none!important;background:transparent!important}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido):not(#_) .lg>.lg-fundo{display:none!important}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido):not(#_) .lg>.lg-lente{background-color:var(--tinta-nativa)!important}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido):not(#_) :is([data-painel]>:not(.pcs,.nota,.aviso,.aceite),.pc,.topo,nav button,main>.ok)::before{background-color:var(--tinta-nativa)!important}
html.fundo-nativo:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido):not(#_) :is(.lg,nav button,.topo){color:var(--texto-nativo)!important}
html.fundo-nativo.capsula-sua-vez:is(.liquido,.capsula-ligada,:has(body.robo-ativo)):not(.solido):not(#_) .capsula>.lg-lente{background-color:var(--tinta-sua-vez)!important}
`;

// O Windows constrói as lentes do tamanho medido na própria página. feImage não permite
// escolher o socket nem enviar cabeçalhos. Só img-src admite as URLs de dados.
const LENTES_WINDOWS = `const pintarMapa = ${pintarMapa};
  const mapaSvg = ${svgDaLente};
  function canvasDaLente(l, a, raio, faixa) {
    const tela = document.createElement("canvas");
    tela.width = l; tela.height = a;
    const ctx = tela.getContext("2d"), pixels = ctx.createImageData(l, a);
    pintarMapa(pixels.data, l, a, Math.min(raio, l / 2, a / 2), faixa, l * 4, 0);
    ctx.putImageData(pixels, 0, 0);
    return tela;
  }
  const urlPng = (l, a, r, f) => canvasDaLente(l, a, r, f).toDataURL("image/png");
  const imagemPng = async (l, a, r, f) => canvasDaLente(l, a, r, f);
  const urlSvg = (l, a, e) => "data:image/svg+xml," + encodeURIComponent(mapaSvg(new URLSearchParams({l, a, e}), ${JSON.stringify(ESTILO_MAPA_SVG)}));
`;
const LENTES_EXTERNAS = `const urlPng = (l, a, r, f) => "/previa/lente.png?" + new URLSearchParams({l, a, r, f});
  const imagemPng = async (...medidas) => {
    const r = await fetch(urlPng(...medidas));
    if (!r.ok) throw Error("Lente indisponível");
    return createImageBitmap(await r.blob());
  };
  const urlSvg = (l, a, e) => "/previa/lente.svg?" + new URLSearchParams({l, a, e});
`;

export function scriptDoVidro(windows, previa = true) {
  return `document.addEventListener("tcf-painel-inserido", () => {
  ${windows ? LENTES_WINDOWS : LENTES_EXTERNAS}
  // O painel já existe. Lê o endereço antes de ele ser limpo e põe a aba nova no menu
  // antes de as abas serem contadas (assim a troca de abas da própria janela cuida dela).
  const raiz = document.documentElement;
  const entrada = document.querySelector('meta[name="tcf-sessao"]');
  let segredo = entrada ? entrada.content : "";
  // O estado forçado pelo botão da prévia: "robo", "painel" ou nada (segue a página).
  const previa = ${previa};
  let forcado = previa && /[?&]liquido=1(?:&|$)/.test(location.search) ? "robo" : "";
  try {
    if (!segredo) segredo = sessionStorage.getItem("tcf-sessao") || "";
    if (previa && !entrada) forcado = sessionStorage.getItem("tcf-previa-vidro") || "";
  } catch {}
  // Dentro do Electron a janela não tem barra do sistema: a página cuida de arrastar, minimizar e fechar.
  if (/ Electron[/]/.test(navigator.userAgent)) raiz.classList.add("previa-sem-moldura");
  const janela = document.querySelector(".janela"), menu = document.querySelector("nav"), form = document.querySelector("[data-form]");
  if (!segredo || !janela || !menu || !form) return;
  raiz.classList.add("vidro", "fundo-desenhado");
  // A ponte com a janela que hospeda a página (Electron, pelo preload): minimizar, posição e refazer a foto.
  const ponte = window.tcfRaioJanela || {};
  // Mac: o sistema desenha o vidro. Sem foto, sem captura e sem laço pintando o fundo.
  const nativo = ponte.transparenteNativo === true;
  if (nativo) raiz.classList.add("fundo-nativo");
  const imagensEmbutidas = document.getElementById("imagens-vidro")?.dataset;

  const NS = "http://www.w3.org/2000/svg";
  const DO_SVG = new Set(["svg", "path", "rect", "circle", "defs", "filter", "feImage", "feDisplacementMap", "feColorMatrix", "feBlend"]);
  // Monta um elemento: el("p", { class: "x" }, "texto", outroElemento).
  const el = (nome, attrs, ...filhos) => {
    const no = DO_SVG.has(nome) ? document.createElementNS(NS, nome) : document.createElement(nome);
    for (const [k, v] of Object.entries(attrs || {})) no.setAttribute(k, v);
    for (const f of filhos) if (f != null) no.append(f);
    return no;
  };
  const icone = (tamanho, ...partes) => el("svg", { viewBox: "0 0 24 24", width: tamanho, height: tamanho, fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, ...partes);
  const tela = () => [el("rect", { x: "3.5", y: "4.5", width: "17", height: "11.5", rx: "2" }), el("path", { d: "M2 19.5h20" })];

  // ----- As camadas de vidro: a foto do fundo, a lâmina e as duas placas -----
  const fundo = el("canvas", { class: "vidro-fundo", "aria-hidden": "true" });
  document.body.prepend(fundo);
  janela.prepend(el("div", { class: "vidro-lamina", "aria-hidden": "true" }), el("div", { class: "vidro-placa da-lateral", "aria-hidden": "true" }), el("div", { class: "vidro-placa do-conteudo", "aria-hidden": "true" }));

  // ----- A aba «Meus computadores» -----
  const aba = el("button", { type: "button", "data-aba": "computadores" }, icone(18, ...tela()), el("span", null, "Meus computadores"));
  menu.insertBefore(aba, menu.querySelector(".fechar"));
  const lista = el("ul", { class: "pcs", "data-pcs": "" });
  const linkPainel = el("a", { class: "botao", target: "_blank", rel: "noopener noreferrer", href: "#" }, "Abrir o painel do site");
  const avisoPrevia = el("p", { class: "pcs-previa", role: "status" }, "Prévia do desenho: as linhas marcadas «exemplo» não são computadores de verdade.");
  const painel = el("section", { "data-painel": "computadores", hidden: "" },
    el("h1", null, "Meus computadores"),
    el("p", { class: "pcs-intro" }, "Os computadores ligados à sua conta do TCF Raio."),
    lista,
    el("p", { class: "pcs-rodape" }, el("span", null, "Renomear e tirar da conta são feitos no painel do site."), linkPainel),
    avisoPrevia);
  form.append(painel);

  const EXEMPLOS = [
    { nome: "Notebook do escritório", sistema: "Windows", ligado: true },
    { nome: "PC de casa", sistema: "Linux", ligado: false },
  ];
  function linha(pc, enderecoPainel) {
    const acao = (texto, perigo) => {
      const classe = "botao" + (perigo ? " perigo" : "");
      if (!pc.exemplo) return el("a", { class: classe, href: enderecoPainel, target: "_blank", rel: "noopener noreferrer" }, texto);
      const botao = el("button", { type: "button", class: perigo ? "perigo" : "" }, texto);
      botao.addEventListener("click", () => {
        avisoPrevia.textContent = "«" + pc.nome + "» é uma linha de exemplo: nada acontece. No computador de verdade, o botão abre o painel do site.";
        avisoPrevia.setAttribute("data-chamou", "");
      });
      return botao;
    };
    // A versão do programa não aparece: a janela não sabe a do programa em execução, só a do próprio código.
    return el("li", { class: "pc" + (pc.ligado ? " ligado" : "") + (pc.este ? " este" : "") + (pc.exemplo ? " exemplo" : "") },
      el("span", { class: "pc-desenho" }, icone(26, ...tela(), el("path", { class: "pc-raio", d: "M12.9 6.2l-3.4 4.4h2.3l-.7 3.2 3.4-4.4h-2.3z" }))),
      el("span", { class: "pc-nome" }, el("span", null, pc.nome),
        pc.este ? el("span", { class: "pc-selo" }, "Este computador") : null,
        pc.exemplo ? el("span", { class: "pc-selo exemplo" }, "exemplo") : null),
      el("span", { class: "pc-meta" }, el("span", null, pc.sistema), el("i"), el("span", { class: "pc-estado" }, pc.estado || (pc.ligado ? "Ligado" : "Desligado"))),
      el("span", { class: "pc-acoes" }, acao("Renomear", false), acao("Tirar da conta", true)));
  }
  let buscando = false;
  async function carregarComputadores() {
    if (buscando) return;
    buscando = true;
    try {
      const r = await fetch("/previa/computador", { headers: { "x-tcf-sessao": segredo } });
      if (!r.ok) return;
      const d = await r.json();
      linkPainel.href = d.painel;
      const este = { nome: d.nome, sistema: d.sistema, este: true, ligado: d.vinculado && d.agente,
        estado: !d.vinculado ? "Não ligado à conta" : d.agente ? "Ligado" : "Desligado" };
      lista.replaceChildren(linha(este, d.painel), ...EXEMPLOS.map((pc) => linha({ ...pc, exemplo: true }, d.painel)));
    } catch {} finally { buscando = false; }
  }
  aba.addEventListener("click", carregarComputadores);
  carregarComputadores();
  setInterval(() => { if (!painel.hidden && !document.hidden) carregarComputadores(); }, 5000);

  // ----- Minimizar e fechar: um de cada, no canto de cima -----
  const controles = el("div", { class: "previa-controles" });
  // Minimizar só existe quando a janela que hospeda a página oferece a função.
  if (typeof ponte.minimizar === "function") {
    const minimizar = el("button", { type: "button", class: "previa-minimizar", "aria-label": "Minimizar", title: "Minimizar" }, icone(14, el("path", { d: "M6 12h12" })));
    minimizar.addEventListener("click", () => ponte.minimizar());
    controles.append(minimizar);
  }
  // Fechar usa o mesmo fluxo do «Fechar» do menu, que no vidro sai de cena.
  const fechar = el("button", { type: "button", class: "previa-fechar", "aria-label": "Fechar", title: "Fechar" }, icone(14, el("path", { d: "M6 6l12 12M18 6L6 18" })));
  fechar.addEventListener("click", () => document.querySelector("[data-fechar]")?.click());
  controles.append(fechar);
  document.body.append(controles);
  // O texto-base ainda fala do «Fechar» do menu: aqui ele aponta para o ✕.
  for (const nota of document.querySelectorAll('[data-painel="navegador"] small'))
    if (nota.textContent.includes("Clique em Fechar, no menu")) nota.textContent = "O navegador fica parado. Feche esta janela no ✕, no canto de cima, quando terminar.";

  // ----- O fundo: a foto da tela (Linux) ou o vídeo ao vivo do monitor (Windows), recortado pela posição real da janela -----
  // Com o fundo ao vivo as telas são de leitura rápida (na memória): o custo não depende de placa de vídeo.
  const AO_VIVO = ponte.foraDaCaptura === true;
  const pincel = fundo.getContext("2d", { willReadFrequently: AO_VIVO });
  let foto = null, lugar = null, ultimo = "", lgRefazer = false;
  // Fundo «ao vivo limpo»: a janela avisou que está FORA da captura de tela, então o vídeo do monitor mostra o
  // que está atrás dela. Até a captura ser conferida, a página fica opaca (html.sem-vivo).
  // Os quadros chegam um a um (MediaStreamTrackProcessor), sem <video>: dá para olhar se algo mudou antes de converter a imagem.
  const VIVO_LIMPO = !nativo && ponte.foraDaCaptura === true && Boolean(navigator.mediaDevices) && typeof navigator.mediaDevices.getDisplayMedia === "function" && typeof MediaStreamTrackProcessor === "function";
  let vivoImagem = null;
  let vivoOk = false, quadros = 0, vivoVisto = 0;
  // Janela não transparente: uma tela a mais, atrás de tudo, com o fundo sem lente (cantos e margens «transparentes»).
  const atras = VIVO_LIMPO && ponte.janelaOpaca === true ? el("canvas", { class: "vidro-atras", "aria-hidden": "true" }) : null;
  const pincelAtras = atras ? atras.getContext("2d", { willReadFrequently: true }) : null;
  // O recorte do vídeo do tamanho da janela, sem lente: dele saem o fundo ampliado, a tela de trás e a conferência de mudança.
  const recorte = VIVO_LIMPO ? document.createElement("canvas") : null, pincelRecorte = recorte ? recorte.getContext("2d", { willReadFrequently: true }) : null;
  let recorteChave = "";
  function vivoRecortar(x, y, largura, altura) {
    const chave = [x, y, largura, altura, vivoVisto].join();
    if (chave === recorteChave) return;
    recorteChave = chave;
    if (recorte.width !== largura) recorte.width = largura;
    if (recorte.height !== altura) recorte.height = altura;
    // O recorte é feito em pontos da tela (DIP) a partir da origem do monitor e convertido pela razão do vídeo —
    // vale para escala de 100 %, 150 % e para captura redimensionada.
    const t = lugar.tela, kx = vivoImagem.displayWidth / t.w, ky = vivoImagem.displayHeight / t.h;
    pincelRecorte.fillStyle = "#0b0c10";
    pincelRecorte.fillRect(0, 0, largura, altura);
    pincelRecorte.drawImage(vivoImagem, (x - t.x) * kx, (y - t.y) * ky, window.innerWidth * kx, window.innerHeight * ky, 0, 0, largura, altura);
  }
  if (atras) document.body.prepend(atras);
  if (!nativo && (VIVO_LIMPO || (raiz.classList.contains("previa-sem-moldura") && /Windows/.test(navigator.userAgent)))) raiz.classList.add("sem-vivo");
  const diz = (texto) => console.info("[vivo] " + texto);
  // Cada vidro empilhado amplia mais um pouco: fundo do painel (1), peça sobre ele (2), botão dentro de cartão (3).
  const LG_ZOOM = 1.04;
  const desenhos = new Map();
  let fonte = "desenho";
  function fundoDesenhado(w, h) {
    const tamanho = w + "x" + h;
    if (desenhos.has(tamanho)) return desenhos.get(tamanho);
    const arcos = document.createElement("canvas");
    arcos.width = w; arcos.height = h;
    const ctx = arcos.getContext("2d"), escala = w / 1920;
    function arco(x, y, raio, traco, cor) {
      ctx.beginPath();
      ctx.arc(x * w, y * h, raio * w, 0, 2 * Math.PI);
      ctx.lineWidth = traco * escala;
      ctx.strokeStyle = cor;
      ctx.stroke();
    }
    arco(.65, -.24, .47, 26, "rgb(255,170,20)");
    arco(.65, -.24, .40, 16, "rgb(120,150,170)");
    arco(.65, -.24, .55, 34, "rgb(200,60,20)");
    arco(.65, -.24, .32, 10, "rgb(255,220,120)");
    arco(-.16, .83, .36, 22, "rgb(90,110,130)");
    const desenho = document.createElement("canvas");
    desenho.width = w; desenho.height = h;
    const base = desenho.getContext("2d");
    base.fillStyle = "#000";
    base.fillRect(0, 0, w, h);
    base.filter = "blur(" + (38 * escala) + "px)";
    base.globalAlpha = .35;
    base.drawImage(arcos, 0, 0);
    desenhos.set(tamanho, desenho);
    return desenho;
  }
  function pintar() {
    if (nativo && (raiz.matches("${TRANSPARENTE}") || raiz.classList.contains("capsula-ligada"))) return;
    const dpr = window.devicePixelRatio || 1;
    // A posição vem da janela (processo principal do Electron); sem ela, a que o navegador informar.
    const x = lugar ? lugar.x : window.screenX, y = lugar ? lugar.y : window.screenY + Math.max(0, window.outerHeight - window.innerHeight);
    const monitor = lugar && lugar.tela;
    const w = monitor ? monitor.w : screen.width, h = monitor ? monitor.h : screen.height;
    const origemX = monitor ? monitor.x : (screen.availLeft || 0), origemY = monitor ? monitor.y : (screen.availTop || 0);
    const transparente = raiz.matches("${TRANSPARENTE}");
    const novaFonte = transparente && vivoOk && vivoImagem && monitor ? "vivo" : transparente && foto ? "foto" : "desenho";
    if (novaFonte !== fonte) {
      fonte = novaFonte;
      raiz.classList.toggle("fundo-desenhado", fonte === "desenho");
      lgRefazer = true;
    }
    const chave = [x, y, window.innerWidth, window.innerHeight, dpr, origemX, origemY, w, h, fonte, fonte === "vivo" ? quadros : 0].join();
    if (chave === ultimo) return;
    ultimo = chave;
    const largura = Math.round(window.innerWidth * dpr), altura = Math.round(window.innerHeight * dpr);
    if (fundo.width !== largura) fundo.width = largura;
    if (fundo.height !== altura) fundo.height = altura;
    // O vidro do fundo do painel já amplia um pouco o que está atrás (1º vidro).
    const lw = window.innerWidth / LG_ZOOM, lh = window.innerHeight / LG_ZOOM, lx = x + (window.innerWidth - lw) / 2, ly = y + (window.innerHeight - lh) / 2;
    if (fonte === "vivo") {
      vivoRecortar(x, y, largura, altura);
      pincel.drawImage(recorte, (largura - largura / LG_ZOOM) / 2, (altura - altura / LG_ZOOM) / 2, largura / LG_ZOOM, altura / LG_ZOOM, 0, 0, largura, altura);
      if (atras) {
        if (atras.width !== largura) atras.width = largura;
        if (atras.height !== altura) atras.height = altura;
        pincelAtras.drawImage(recorte, 0, 0);
      }
      return;
    }
    if (fonte === "desenho") {
      pincel.fillStyle = "#000";
      pincel.fillRect(0, 0, largura, altura);
      pincel.drawImage(fundoDesenhado(w, h), lx - origemX, ly - origemY, lw, lh, 0, 0, largura, altura);
      return;
    }
    // Fora da foto, conserva o fundo da prévia.
    const escuro = pincel.createLinearGradient(0, 0, 0, altura);
    escuro.addColorStop(0, "#2a2418"); escuro.addColorStop(0.35, "#0e0f14"); escuro.addColorStop(1, "#08090c");
    pincel.fillStyle = escuro;
    pincel.fillRect(0, 0, largura, altura);
    pincel.drawImage(foto, lx * dpr, ly * dpr, lw * dpr, lh * dpr, 0, 0, largura, altura);
  }
  // Desenho por evento: quem muda alguma coisa (posição, tamanho, rolagem, DOM, foto, quadro do vídeo) pede um
  // redesenho; vários pedidos no mesmo quadro viram um só, antes da próxima pintura da página.
  let pedido = false;
  function redesenhar() {
    if (nativo && (raiz.matches("${TRANSPARENTE}") || raiz.classList.contains("capsula-ligada"))) { lgPintar(); return; }
    if (pedido) return;
    pedido = true;
    requestAnimationFrame(() => { pedido = false; pintar(); lgPintar(); });
  }
  async function pedirFoto() {
    // Mac com «Reduzir transparência»: janela opaca, e mesmo assim nada de foto do fundo.
    if (VIVO_LIMPO || ponte.semCaptura === true) return;
    try {
      if (imagensEmbutidas) {
        if (!imagensEmbutidas.fundo) return;
        const imagem = new Image();
        imagem.src = imagensEmbutidas.fundo;
        await imagem.decode();
        foto = imagem;
      } else {
        const r = await fetch("/previa/fundo.png", { headers: { "x-tcf-sessao": segredo }, cache: "no-store" });
        if (!r.ok) return;
        foto = await createImageBitmap(await r.blob());
      }
      ultimo = "";
      lgRefazer = true;
      redesenhar();
    } catch {}
  }
  if (typeof ponte.aoMover === "function") ponte.aoMover((p) => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    lugar = { x: p.x, y: p.y, tela: p.tela && p.tela.w > 0 && p.tela.h > 0 ? p.tela : null };
    redesenhar();
    vivoConferir();
  });
  if (!nativo && typeof ponte.aoRefazerFundo === "function") ponte.aoRefazerFundo(pedirFoto);
  addEventListener("resize", redesenhar);
  // Só no ensaio: o diário da janela registra o tamanho da página e se ela está visível.
  if (ponte.prova === true) {
    addEventListener("resize", () => diz("página " + innerWidth + "x" + innerHeight));
    document.addEventListener("visibilitychange", () => diz("página " + (document.hidden ? "escondida" : "visível")));
  }
  document.addEventListener("scroll", redesenhar, { capture: true, passive: true });
  if (!nativo) pedirFoto();

  // ----- FUNDO AO VIVO (Windows): o vídeo do monitor em que a janela está. Como a janela está fora da captura,
  // cada quadro já é «o que está atrás» — vira o fundo direto, sem piscada. A captura só roda enquanto o vidro
  // transparente está na tela; antes de valer, é conferida: não pode vir preta nem mostrar a própria janela. -----
  // No produto, um recibo antigo do navegador nunca assume o painel de vínculo.
  const painelNavegador = document.querySelector('[data-painel="navegador"]');
  const permiteCapsula = () => previa || (!janela.hidden && !janela.classList.contains("sem-vinculo") &&
    painelNavegador && !painelNavegador.hidden);
  const QUER_VIDRO = "html.vidro:is(.liquido,:has(body.robo-ativo)):not(.solido)";
  let vivoFalhou = false, vivoLigando = null, vivoTrilha = null, vivoTela = "", vivoInicio = 0, vivoLimpos = 0, vivoPretos = 0, vivoPrazo = 0, vivoQuadroEm = 0, vivoOlhadoEm = 0, vivoTentativas = 0, vivoCusto = 0;
  let medeQuadros = 0, medeMs = 0, medeDesde = 0, medeParados = 0, vivoDesenhadoEm = 0;
  const vivoSonda = document.createElement("canvas");
  vivoSonda.width = 32; vivoSonda.height = 18;
  const vivoLeitor = vivoSonda.getContext("2d", { willReadFrequently: true });
  // O quadro inteiro do monitor está preto? (captura que não funciona — sessão remota antiga, tela protegida.)
  function vivoPreto() {
    vivoLeitor.drawImage(vivoImagem, 0, 0, 32, 18);
    const d = vivoLeitor.getImageData(0, 0, 32, 18).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 10 || d[i + 1] > 10 || d[i + 2] > 10) return false;
    return true;
  }
  // A marca magenta da janela aparece no vídeo? Então a janela NÃO está fora da captura (haveria um espelho dentro do outro).
  function vivoComMarca() {
    const t = lugar.tela, kx = vivoImagem.displayWidth / t.w, ky = vivoImagem.displayHeight / t.h;
    vivoLeitor.drawImage(vivoImagem, (lugar.x + 43 - t.x) * kx - 1, (lugar.y + 13 - t.y) * ky - 1, 2, 2, 0, 0, 2, 2);
    const d = vivoLeitor.getImageData(0, 0, 1, 1).data;
    return d[0] > 190 && d[1] < 100 && d[2] > 190;
  }
  // Mudou alguma coisa atrás da janela? Copia do quadro só o retângulo da janela, no formato em que ele veio (sem
  // converter cor), e compara uma amostra espalhada com a do quadro anterior. É barato o bastante para todo quadro.
  let vivoBruto = null, vivoAssinatura = null, vivoAssinaturaDe = "";
  async function vivoMudou(imagem) {
    const t = lugar.tela, v = imagem.visibleRect, kx = imagem.displayWidth / t.w, ky = imagem.displayHeight / t.h;
    // Alinhado a pontos pares (os formatos de vídeo guardam a cor de dois em dois pontos) e dentro do quadro.
    const x1 = Math.max(0, Math.floor((lugar.x - t.x) * kx / 2) * 2), y1 = Math.max(0, Math.floor((lugar.y - t.y) * ky / 2) * 2);
    const x2 = Math.min(Math.floor(v.width / 2) * 2, Math.ceil((lugar.x - t.x + window.innerWidth) * kx / 2) * 2), y2 = Math.min(Math.floor(v.height / 2) * 2, Math.ceil((lugar.y - t.y + window.innerHeight) * ky / 2) * 2);
    if (x2 - x1 < 2 || y2 - y1 < 2) return true;
    const rect = { x: v.x + x1, y: v.y + y1, width: x2 - x1, height: y2 - y1 }, tamanho = imagem.allocationSize({ rect });
    if (!vivoBruto || vivoBruto.byteLength < tamanho) vivoBruto = new Uint8Array(tamanho);
    const planos = await imagem.copyTo(vivoBruto, { rect });
    // Plano 0: a luz (I420/NV12) ou as cores intercaladas (RGBA/BGRA). Uma amostra a cada 3 linhas e a cada 5 bytes.
    const porPonto = /^(I4|NV)/.test(imagem.format || "") ? 1 : 4, linha = Math.min(planos[0].stride, rect.width * porPonto), passo = planos[0].stride;
    const de = [rect.x, rect.y, rect.width, rect.height, imagem.format, linha].join(), n = Math.ceil(rect.height / 3) * Math.ceil(linha / 5);
    let mudou = de !== vivoAssinaturaDe || !vivoAssinatura || vivoAssinatura.length !== n;
    if (mudou) { vivoAssinatura = new Uint8Array(n); vivoAssinaturaDe = de; }
    for (let y = 0, k = 0; y < rect.height; y += 3) for (let i = planos[0].offset + y * passo, fim = i + linha; i < fim; i += 5, k++) {
      const valor = vivoBruto[i];
      if (!mudou && Math.abs(valor - vivoAssinatura[k]) > 6) mudou = true;
      vivoAssinatura[k] = valor;
    }
    return mudou;
  }
  let vivoLeitura = null;
  function vivoParar() {
    clearTimeout(vivoPrazo);
    if (vivoLigando) vivoLigando.cancelado = true;
    const trilha = vivoTrilha, leitura = vivoLeitura, imagem = vivoImagem;
    vivoTrilha = null; vivoLeitura = null; vivoImagem = null; vivoAssinatura = null;
    if (leitura) leitura.cancel().catch(() => {});
    if (imagem) imagem.close();
    if (trilha) { trilha.onended = null; trilha.stop(); }
    recorteChave = "";
    vivoOk = false;
    raiz.classList.add("sem-vivo");
    raiz.classList.remove("vivo-conferindo", "vivo-ok");
  }
  function vivoFalhar(motivo) {
    vivoFalhou = true;
    vivoParar();
    diz("falhou: " + motivo + " — o painel usa o fundo desenhado");
  }
  function vivoValer(agora) {
    vivoOk = true; vivoTentativas = 0;
    clearTimeout(vivoPrazo);
    raiz.classList.remove("sem-vivo", "vivo-conferindo");
    raiz.classList.add("vivo-ok");
    vivoAssinatura = null; quadros++; lgRefazer = true; medeDesde = agora; medeQuadros = 0; medeMs = 0; medeParados = 0;
    diz("ok em " + Math.round(agora - vivoInicio) + " ms; vídeo " + vivoImagem.displayWidth + "x" + vivoImagem.displayHeight + " (" + vivoImagem.format + "), monitor " + JSON.stringify(lugar.tela) + ", dpr " + devicePixelRatio);
    redesenhar();
  }
  // Um quadro novo do monitor. Devolve só depois de terminar: o próximo quadro espera (e os que sobrarem são descartados).
  async function vivoQuadro(agora) {
    const imagem = vivoImagem;
    if (!imagem || !lugar || !lugar.tela) return;
    if (!vivoOk) {
      // Conferência (≈ meio segundo, com a página ainda opaca e a marca magenta na tela).
      if (!vivoInicio) vivoInicio = agora;
      if (vivoComMarca()) return vivoFalhar("a janela aparece na própria captura");
      const preto = vivoPreto();
      if (preto) vivoPretos++; else vivoLimpos++;
      if (!preto && agora - vivoInicio >= 450) vivoValer(agora);
      else if (!vivoLimpos && agora - vivoInicio >= 2500) vivoFalhar("a captura da tela veio preta");
      return;
    }
    // De segundo em segundo: se a tela capturada apagar (bloqueio, tela protegida), o painel volta a ficar opaco até ela voltar.
    if (agora - vivoOlhadoEm >= 1000) {
      vivoOlhadoEm = agora;
      const preto = vivoPreto();
      if (preto !== raiz.classList.contains("sem-vivo")) recorteChave = "";
      raiz.classList.toggle("sem-vivo", preto);
    }
    // Só com o vidro na tela, e num ritmo que acompanha o custo real de cada quadro (desenho + composição): o
    // painel ocupa no máximo ~um terço do tempo, mesmo em computador sem placa de vídeo (lá o fundo anda aos saltos).
    if (document.hidden || !raiz.matches("${TRANSPARENTE}") || agora - vivoQuadroEm < Math.min(500, Math.max(33, vivoCusto * 3)) - 4) return;
    // Sem mudança atrás da janela, nada é redesenhado (uma vez por segundo redesenha de qualquer jeito, para
    // mudanças pequenas demais para a amostra).
    let mudou = true;
    try { mudou = await vivoMudou(imagem); } catch {}
    if (vivoImagem !== imagem) return;
    if (!mudou && agora - vivoDesenhadoEm < 1000) { medeParados++; return; }
    const t0 = performance.now();
    vivoQuadroEm = agora; vivoDesenhadoEm = agora;
    vivoVisto++; quadros++;
    pintar(); lgPintar();
    const gasto = performance.now() - t0;
    medeMs += gasto; medeQuadros++;
    // O custo de verdade inclui a composição: conta até o próximo quadro da página sair (menos a espera normal de 16 ms).
    requestAnimationFrame(() => { const total = Math.max(gasto, performance.now() - t0 - 16); vivoCusto = vivoCusto ? vivoCusto * 0.75 + total * 0.25 : total; });
    if (ponte.prova === true && agora - medeDesde >= 5000) {
      diz("medida: " + (medeQuadros * 1000 / (agora - medeDesde)).toFixed(1) + " desenhos/s (" + (medeParados * 1000 / (agora - medeDesde)).toFixed(1) + " quadros/s sem mudança, pulados), desenho médio " + (medeQuadros ? medeMs / medeQuadros : 0).toFixed(2) + " ms, custo com composição " + vivoCusto.toFixed(0) + " ms, peças na tela " + [...lgPecas.keys()].filter((no) => no.offsetWidth >= 8).length);
      medeDesde = agora; medeQuadros = 0; medeMs = 0; medeParados = 0;
    }
  }
  async function vivoLer(leitura) {
    try {
      for (;;) {
        const { value, done } = await leitura.read();
        if (vivoLeitura !== leitura) { if (value) value.close(); return; }
        if (done) { vivoTrilha.onended(); return; }
        const anterior = vivoImagem;
        vivoImagem = value;
        if (anterior) anterior.close();
        await vivoQuadro(performance.now());
      }
    } catch (erro) { if (vivoLeitura === leitura) vivoFalhar("leitura dos quadros parou: " + ((erro && erro.message) || erro)); }
  }
  async function vivoLigar() {
    if (vivoLigando || vivoTrilha || vivoFalhou || !lugar || !lugar.tela) return;
    const pedido = { tela: lugar.tela.id, cancelado: false };
    vivoLigando = pedido;
    raiz.classList.add("vivo-conferindo");
    try {
      const fluxo = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 }, cursor: "never" }, audio: false });
      const trilha = fluxo.getVideoTracks()[0];
      if (pedido.cancelado || !raiz.matches(QUER_VIDRO) || pedido.tela !== lugar?.tela?.id) {
        trilha.stop();
      } else {
        vivoTrilha = trilha;
        vivoTela = pedido.tela;
        vivoInicio = 0; vivoLimpos = 0; vivoPretos = 0;
        // A captura acabou sozinha (monitor desligado, sessão trocada): opaco, e uma nova tentativa na próxima vez.
        vivoTrilha.onended = () => { diz("a captura terminou sozinha"); vivoParar(); if (++vivoTentativas > 3) vivoFalhar("a captura não se mantém"); else setTimeout(vivoConferir, 1500); };
        vivoLeitura = new MediaStreamTrackProcessor({ track: vivoTrilha, maxBufferSize: 1 }).readable.getReader();
        vivoLer(vivoLeitura);
        vivoPrazo = setTimeout(() => { if (!vivoOk && !vivoLimpos) vivoFalhar(vivoPretos ? "a captura da tela veio preta" : "a captura não entregou nenhum quadro"); }, 4000);
      }
    } catch (erro) {
      if (!pedido.cancelado) vivoFalhar("a captura não foi liberada (" + ((erro && erro.name) || "erro") + ")");
    } finally { vivoLigando = null; }
    vivoConferir();
  }
  // Só o modo transparente pode pedir e manter a captura, inclusive enquanto a autorização está pendente.
  function vivoConferir() {
    if (!VIVO_LIMPO || vivoFalhou) return;
    if (!raiz.matches(QUER_VIDRO) || !lugar?.tela) {
      if (vivoTrilha || (vivoLigando && !vivoLigando.cancelado)) vivoParar();
      return;
    }
    if (vivoTrilha && lugar.tela.id !== vivoTela) { diz("mudou de monitor: troca a fonte"); vivoParar(); }
    vivoLigar();
  }
  if (VIVO_LIMPO) document.body.append(el("i", { class: "previa-marca-viva", "aria-hidden": "true" }));
  // Trocar a fonte e a tinta é uma única pintura, inclusive ao perder ou recuperar o vídeo.
  let topoAnterior;
  function atualizarModo() {
    const topo = permiteCapsula() && !capManual && (raiz.matches(QUER_VIDRO) || raiz.classList.contains("capsula-ligada"));
    if (topo !== topoAnterior) { topoAnterior = topo; ponte.porCima?.(topo); }
    vivoConferir();
    pintar();
    lgPintar();
  }
  new MutationObserver(atualizarModo).observe(raiz, { attributes: true, attributeFilter: ["class"] });

  // ----- As lentes: um filtro de refração por tamanho de peça, entregue em --lente -----
  const filtros = el("defs");
  document.body.append(el("svg", { class: "vidro-filtros", "aria-hidden": "true" }, filtros));
  // Faixa de borda (px) e força do deslocamento por tipo de peça.
  const TIPOS = { lamina: { e: 30, s: 46, cor: true }, placa: { e: 20, s: 34 }, peca: { e: 11, s: 20 } };
  // ----- LIQUID GLASS dos botões (receita do BT Agro): fundo nítido + lente que refrata a borda + tinta adaptativa -----
  const LG_PECAS = "nav button, .previa-pe button, .previa-controles button, main button:not(.link):not(.principal):not(.acesso-op), a.botao, .capsula, .capsula .capsula-abrir, [data-painel]>*:not(.pcs):not(.nota):not(.aviso):not(.aceite), .pc, .topo, main>.ok";
  const lgPecas = new Map(), lgFiltros = new Set();
  // Um filtro por tamanho de peça: faixa de refração de ~9 px numa peça de 44 px, desvio de pico ~5,2 px e uma
  // franja de cor de meio pixel só na quina (vermelho dobra um fio menos, azul um fio mais).
  function lgFiltro(l, a, raio) {
    const id = "lg-optica-" + l + "x" + a + "r" + raio;
    if (lgFiltros.has(id)) return id;
    const faixa = Math.max(2, Math.min(15, Math.round(Math.min(l, a) * 11 / 44)));
    const pico = faixa * 7.4 / 11, franja = Math.min(0.4, pico * 0.06);
    const filtro = el("filter", { id, x: "0", y: "0", width: l, height: a, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
    filtro.append(el("feImage", { href: urlPng(l, a, raio, faixa), x: "0", y: "0", width: l, height: a, preserveAspectRatio: "none", result: "mapa" }));
    const canais = [["r", pico - franja, "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"], ["g", pico, "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"], ["b", pico + franja, "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"]];
    for (const [canal, desvio, matriz] of canais)
      filtro.append(el("feDisplacementMap", { in: "SourceGraphic", in2: "mapa", scale: String(2 * desvio), xChannelSelector: "R", yChannelSelector: "B", result: "d" + canal }),
        el("feColorMatrix", { in: "d" + canal, type: "matrix", values: matriz, result: canal }));
    filtro.append(el("feBlend", { in: "r", in2: "g", mode: "screen", result: "rg" }), el("feBlend", { in: "rg", in2: "b", mode: "screen" }));
    filtros.append(filtro);
    lgFiltros.add(id);
    return id;
  }
  function lgAchar() {
    for (const no of document.querySelectorAll(LG_PECAS)) {
      if (lgPecas.has(no) || no.closest(".acesso-chips")) continue;
      const fundoDaPeca = el("canvas", { class: "lg-fundo", "aria-hidden": "true" }), lenteDaPeca = el("span", { class: "lg-lente", "aria-hidden": "true" });
      no.classList.add("lg");
      no.prepend(fundoDaPeca, lenteDaPeca);
      lgPecas.set(no, { tela: fundoDaPeca, pincel: fundoDaPeca.getContext("2d"), lente: lenteDaPeca, chave: "", tamanho: "", forma: "", tintaEm: 0 });
    }
    for (const no of lgPecas.keys()) if (!no.isConnected) lgPecas.delete(no);
  }
  // Tinta do rótulo: mede o fundo SOB AS LETRAS (não a peça inteira) e escolhe letra escura ou branca; se nem
  // assim houver contraste, liga um apoio só do tamanho do rótulo (.lg-misto).
  const lgSonda = document.createElement("canvas");
  lgSonda.width = 96; lgSonda.height = 16;
  const lgLeitor = lgSonda.getContext("2d", { willReadFrequently: true });
  const lgLinear = Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  function lgAreaDoRotulo(no, caixa) {
    const textos = document.createTreeWalker(no, NodeFilter.SHOW_TEXT), range = document.createRange();
    let x1 = caixa.right, y1 = caixa.bottom, x2 = caixa.left, y2 = caixa.top;
    const incluir = (r) => { if (!r.width || !r.height) return; x1 = Math.min(x1, r.left); y1 = Math.min(y1, r.top); x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom); };
    while (textos.nextNode()) {
      const t = textos.currentNode;
      if (!t.textContent.trim() || t.parentElement.closest("svg,[aria-hidden=true]")) continue;
      range.selectNodeContents(t);
      incluir(range.getBoundingClientRect());
    }
    if (x2 <= x1) incluir((no.querySelector("svg") || no).getBoundingClientRect());
    const x = Math.max(0, x1 - caixa.left - 2), y = Math.max(0, y1 - caixa.top - 1);
    return { x, y, w: Math.max(1, Math.min(caixa.width - x, x2 - caixa.left + 2 - x)), h: Math.max(1, Math.min(caixa.height - y, y2 - caixa.top + 1 - y)) };
  }
  function lgTinta(no, p, caixa) {
    const area = p.area || (p.area = lgAreaDoRotulo(no, caixa)), sx = p.tela.width / caixa.width, sy = p.tela.height / caixa.height;
    const por = (alvo, nome, valor) => { if (alvo.dataset[nome] !== String(valor)) alvo.dataset[nome] = valor; };
    lgLeitor.drawImage(p.tela, area.x * sx, area.y * sy, area.w * sx, area.h * sy, 0, 0, 96, 16);
    const dados = lgLeitor.getImageData(0, 0, 96, 16).data, valores = [];
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < dados.length; i += 4) {
      const R = dados[i], G = dados[i + 1], B = dados[i + 2];
      r += R; g += G; b += B;
      valores.push(0.2126 * lgLinear[R] + 0.7152 * lgLinear[G] + 0.0722 * lgLinear[B]);
    }
    valores.sort((x, y) => x - y);
    const n = valores.length;
    const escura = (valores[Math.floor(n * 0.03)] + 0.05) / 0.0574, branca = 1.05 / (valores[Math.floor(n * 0.97)] + 0.05);
    const eraEscura = no.classList.contains("lg-claro");
    const usarEscura = eraEscura ? escura * 1.12 >= branca : escura > branca * 1.12;
    no.classList.toggle("lg-claro", usarEscura);
    no.classList.toggle("lg-misto", (usarEscura ? escura : branca) < 6);
    for (const [k, v] of Object.entries(area)) por(p.lente, k, Math.round(v));
    // A cor da sombra só é trocada quando muda de verdade (em passos de 8), para a página não recalcular estilo a cada quadro.
    por(no, "lgSombra", "rgb(" + [r, g, b].map((v) => Math.round(v / n * 0.28 / 8) * 8).join(" ") + " / .30)");
  }
  // ----- Com o fundo AO VIVO as peças são pintadas dezenas de vezes por segundo. Para o custo não depender de placa
  // de vídeo, a refração da borda é feita aqui mesmo (a mesma conta do filtro SVG, com o mesmo mapa PNG), em telas
  // de leitura rápida; o filtro SVG fica para o fundo de foto, que só é pintado quando algo muda. -----
  const lgMapas = new Map();
  function lgTelaSolta() {
    const tela = document.createElement("canvas");
    return { tela, pincel: tela.getContext("2d", { willReadFrequently: true }) };
  }
  const lgRascunho = lgTelaSolta(), lgMolde = lgTelaSolta();
  const lgCaber = (solta, w, h) => { if (solta.tela.width < w) solta.tela.width = w; if (solta.tela.height < h) solta.tela.height = h; return solta.pincel; };
  // Para cada ponto da peça (w × h px da tela), de que ponto do fundo sai cada cor: vermelho dobra um fio menos, azul um fio mais.
  function lgMapaVivo(l, a, raio, w, h) {
    const chave = [l, a, raio, w, h].join();
    if (lgMapas.has(chave)) return lgMapas.get(chave);
    lgMapas.set(chave, null);
    if (lgMapas.size > 400) lgMapas.clear();
    const faixa = Math.max(2, Math.min(15, Math.round(Math.min(l, a) * 11 / 44))), pico = faixa * 7.4 / 11, franja = Math.min(0.4, pico * 0.06);
    imagemPng(l, a, raio, faixa).then((figura) => {
      const molde = lgCaber(lgMolde, w, h);
      molde.drawImage(figura, 0, 0, w, h);
      const d = molde.getImageData(0, 0, w, h).data, n = w * h, ex = w / l, ey = h / a;
      const indices = [pico - franja, pico, pico + franja].map((desvio, canal) => {
        const para = new Int32Array(n);
        for (let i = 0, y = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
          const ox = Math.min(w - 1, Math.max(0, Math.round(x + 2 * desvio * ex * (d[i * 4] / 255 - 0.5)))), oy = Math.min(h - 1, Math.max(0, Math.round(y + 2 * desvio * ey * (d[i * 4 + 2] / 255 - 0.5))));
          para[i] = (oy * w + ox) * 4 + canal;
        }
        return para;
      });
      lgMapas.set(chave, indices);
      lgRefazer = true;
      redesenhar();
    }).catch(() => {});
    return null;
  }
  function lgPintar() {
    // Mac com o fundo aberto: nada a pintar, mas a forma da peça (placa × botão) continua sendo classificada.
    if (nativo && (raiz.matches("${TRANSPARENTE}") || raiz.classList.contains("capsula-ligada"))) {
      for (const [no] of lgPecas) { const a = no.offsetHeight; if (a >= 8) no.classList.toggle("lg-placa", !no.matches("button,a,h1,.topo") && a > 26); }
      return;
    }
    if ((raiz.classList.contains("capsula-ligada") && !raiz.matches("${TRANSPARENTE}")) || !fundo.width || !innerWidth || !innerHeight) return;
    const aoVivo = fonte === "vivo";
    const sx = fundo.width / innerWidth, sy = fundo.height / innerHeight, agora = performance.now();
    // Primeiro só LER a página (medidas de todas as peças), depois só ESCREVER (telas, classes): misturar os dois
    // obrigava a página a refazer o leiaute uma vez por peça, a cada quadro.
    const medidas = [];
    for (const [no, p] of lgPecas) {
      const l = no.offsetWidth, a = no.offsetHeight;
      if (l < 8 || a < 8 || l > 1600 || a > 1600) continue;
      const caixa = no.getBoundingClientRect(), tamanho = l + "x" + a + (aoVivo ? "v" : "");
      const raio = p.tamanho !== tamanho ? Math.min(Math.round(parseFloat(getComputedStyle(no).borderTopLeftRadius) || 0), Math.floor(Math.min(l, a) / 2)) : p.raio;
      const forma = [caixa.left, caixa.top, caixa.width, caixa.height, no.textContent, tamanho].join("|");
      if (p.forma !== forma) p.area = lgAreaDoRotulo(no, caixa);
      medidas.push([no, p, caixa, l, a, tamanho, raio, forma]);
    }
    for (const [no, p, caixa, l, a, tamanho, raio, forma] of medidas) {
      if (p.tamanho !== tamanho) {
        p.tamanho = tamanho;
        p.raio = raio;
        p.tela.style.setProperty("filter", aoVivo ? "none" : "url(#" + lgFiltro(l, a, p.raio) + ")");
      }
      const chave = ultimo + "|" + forma;
      if (p.chave === chave && !lgRefazer) continue;
      p.chave = chave;
      // Peça grande com texto corrido = placa de leitura: vidro fosco (o fundo entra desfocado), borda refratando.
      const placa = !no.matches("button,a,h1,.topo") && a > 26;
      no.classList.toggle("lg-placa", placa);
      // Com o fundo ao vivo, a placa fosca inteira é pintada a um terço do tamanho e esticada pela página: como ela
      // já é desfocada, a diferença não se vê, e o trabalho por quadro cai para um nono.
      const q = placa && aoVivo ? 1 / 3 : 1;
      const w = Math.max(1, Math.round(l * sx * q)), h = Math.max(1, Math.round(a * sy * q));
      if (p.tela.width !== w) p.tela.width = w;
      if (p.tela.height !== h) p.tela.height = h;
      // Lupa: cada vidro por cima amplia mais (peça sobre o painel = 2 vidros; botão dentro de cartão = 3).
      let dentro = 0;
      for (let pai = no.parentElement; pai; pai = pai.parentElement) if (pai.classList.contains("lg")) dentro++;
      const zoom = Math.pow(LG_ZOOM, 1 + dentro);
      const sw = caixa.width * sx / zoom, sh = caixa.height * sy / zoom;
      const x = (caixa.left + caixa.width / 2) * sx - sw / 2, y = (caixa.top + caixa.height / 2) * sy - sh / 2;
      const m = 48;
      if (aoVivo) {
        const rascunho = lgCaber(lgRascunho, w, h);
        if (placa) {
          rascunho.filter = "blur(" + Math.max(1, Math.round(6 * sx * q)) + "px) saturate(1.2)";
          rascunho.drawImage(fundo, x - m * sx / zoom, y - m * sy / zoom, sw + 2 * m * sx / zoom, sh + 2 * m * sy / zoom, -m * sx * q, -m * sy * q, w + 2 * m * sx * q, h + 2 * m * sy * q);
          rascunho.filter = "none";
        } else rascunho.drawImage(fundo, x, y, sw, sh, 0, 0, w, h);
        const mapa = lgMapaVivo(l, a, p.raio, w, h);
        if (mapa) {
          const de = rascunho.getImageData(0, 0, w, h).data;
          if (!p.saida || p.saida.width !== w || p.saida.height !== h) p.saida = new ImageData(w, h);
          const para = p.saida.data, [r, g, b] = mapa;
          for (let i = 0, j = 0, n = w * h; i < n; i++, j += 4) { para[j] = de[r[i]]; para[j + 1] = de[g[i]]; para[j + 2] = de[b[i]]; para[j + 3] = 255; }
          p.pincel.putImageData(p.saida, 0, 0);
        } else p.pincel.drawImage(lgRascunho.tela, 0, 0, w, h, 0, 0, w, h);
      } else {
        p.pincel.filter = "none";
        p.pincel.fillStyle = "#15181c";
        p.pincel.fillRect(0, 0, w, h);
        if (placa) {
          const mx = m * sx, my = m * sy;
          p.pincel.filter = "blur(" + Math.round(6 * sx) + "px) saturate(1.2)";
          p.pincel.drawImage(fundo, x - mx / zoom, y - my / zoom, sw + 2 * mx / zoom, sh + 2 * my / zoom, -mx, -my, w + 2 * mx, h + 2 * my);
          p.pincel.filter = "none";
        } else p.pincel.drawImage(fundo, x, y, sw, sh, 0, 0, w, h);
      }
      // A tinta do rótulo é medida quando a peça muda; com o fundo ao vivo, no máximo ~5 vezes por segundo.
      if (!aoVivo || lgRefazer || p.forma !== forma || agora - p.tintaEm >= (placa ? 1000 : 220)) { lgTinta(no, p, caixa); p.tintaEm = agora; }
      p.forma = forma;
    }
    lgRefazer = false;
  }
  document.body.append(el("div", { class: "previa-arrasto", "aria-hidden": "true" }));
  // Sem ponte, o navegador só informa o movimento ao consultar as coordenadas.
  const posicao = () => [window.screenX, window.screenY, screen.width, screen.height, screen.availLeft, screen.availTop].join();
  let posicaoAnterior = posicao();
  setInterval(() => {
    if (document.hidden) return;
    if (!nativo && raiz.matches(QUER_VIDRO)) { lgAchar(); redesenhar(); }
    else if (typeof ponte.aoMover !== "function") {
      const atual = posicao();
      if (atual !== posicaoAnterior) { posicaoAnterior = atual; redesenhar(); }
    }
  }, 400);
  const LENTE_LIGADA = new URLSearchParams(location.search).has("lente") || sessionStorage.getItem("tcf-lente") === "1";
  const feitas = new Set();
  function lente(l, a, tipo) {
    const t = TIPOS[tipo], e = Math.max(2, Math.min(t.e, Math.floor(Math.min(l, a) / 2)));
    const id = "lente-" + tipo + "-" + l + "x" + a;
    if (feitas.has(id)) return id;
    feitas.add(id);
    const mapa = el("feImage", { href: urlSvg(l, a, e), x: "0", y: "0", width: l, height: a, preserveAspectRatio: "none", result: "mapa" });
    const dobra = (forca, saida) => el("feDisplacementMap", { in: "SourceGraphic", in2: "mapa", scale: forca, xChannelSelector: "R", yChannelSelector: "G", ...(saida ? { result: saida } : {}) });
    const so = (canal, entrada, saida) => el("feColorMatrix", { in: entrada, type: "matrix", result: saida,
      values: (canal === 0 ? "1 0 0 0 0 " : "0 0 0 0 0 ") + (canal === 1 ? "0 1 0 0 0 " : "0 0 0 0 0 ") + (canal === 2 ? "0 0 1 0 0 " : "0 0 0 0 0 ") + "0 0 0 1 0" });
    const partes = !t.cor ? [mapa, dobra(t.s)] : [
      // Dispersão cromática sutil na peça grande: cada cor dobra um pouco diferente, como em vidro grosso.
      mapa, dobra(t.s * 1.04, "dr"), so(0, "dr", "r"), dobra(t.s, "dg"), so(1, "dg", "g"), dobra(t.s * 0.96, "db"), so(2, "db", "b"),
      el("feBlend", { in: "r", in2: "g", mode: "screen", result: "rg" }), el("feBlend", { in: "rg", in2: "b", mode: "screen" }),
    ];
    filtros.append(el("filter", { id, x: "0", y: "0", width: "100%", height: "100%", "color-interpolation-filters": "sRGB", primitiveUnits: "userSpaceOnUse" }, ...partes));
    return id;
  }
  const PECAS = ".vidro-lamina,.vidro-placa,.topo,nav button,.previa-controles button,.previa-pe button,main button:not(.link),a.botao,select,.nova input,[data-painel]>*,.pc,.nota,.aviso,.aceite,.erro,.ok-conectado,.ok-fixo,.robo-trabalhando,.guia-etapa,.pastas ul,main>.ok";
  const tipoDe = (no) => (no.classList.contains("vidro-lamina") ? "lamina" : no.classList.contains("vidro-placa") ? "placa" : "peca");
  const medidor = new ResizeObserver((entradas) => {
    redesenhar();
    for (const { target } of entradas) {
      const caixa = target.getBoundingClientRect();
      // Tamanhos pares: peças que diferem por 1 px dividem o mesmo filtro.
      const l = Math.round(caixa.width / 2) * 2, a = Math.round(caixa.height / 2) * 2;
      if (LENTE_LIGADA && l >= 16 && a >= 16) target.style.setProperty("--lente", "url(#" + lente(l, a, tipoDe(target)) + ")");
    }
  });
  const vistas = new WeakSet();
  function registrar(base) {
    for (const no of base.querySelectorAll(PECAS)) if (!vistas.has(no)) { vistas.add(no); medidor.observe(no); }
  }
  // Peças que a janela desenha depois (listas de pastas, etapas do robô) entram na medição quando aparecem.
  let agendado = false;
  new MutationObserver(() => { if (!agendado) { agendado = true; requestAnimationFrame(() => { agendado = false; registrar(document.body); lgAchar(); redesenhar(); }); } })
    .observe(document.body, { childList: true, subtree: true, characterData: true });

  // ----- CÁPSULA DO ROBÔ: enquanto o robô configura o ChatGPT, o painel encolhe para uma placa de vidro com a
  // frase do passo e um tubo que enche de líquido âmbar. A pessoa vê o robô trabalhando atrás. -----
  const CAP_MARCOS = 13;
  const capMsg = el("p", { class: "capsula-msg", role: "status", "aria-atomic": "true" }), capEtapa = el("p", { class: "capsula-etapa" });
  const capFrente = el("span", { class: "capsula-menisco" });
  const capTubo = el("div", { class: "capsula-tubo", role: "progressbar", "aria-label": "Configuração do TCF Raio", "aria-valuemin": "0", "aria-valuemax": String(CAP_MARCOS), "aria-valuenow": "0" },
    el("div", { class: "capsula-volume", "aria-hidden": "true" }, el("div", { class: "capsula-liquido" }, capFrente)));
  const capParar = el("button", { type: "button", class: "capsula-parar" }, "Parar");
  const capAbrir = el("button", { type: "button", class: "capsula-abrir", title: "Abrir o painel inteiro", "aria-label": "Abrir o painel inteiro" }, icone(15, el("path", { d: "M9 4.500H4.500V9M15 19.500h4.500V15M4.500 4.500l6 6M19.500 19.500l-6-6" })));
  const capRaio = el("img", { class: "capsula-raio", src: imagensEmbutidas?.icone || "/logo.png", alt: "", width: "20", height: "20" });
  const capPonto = el("span", { class: "capsula-ponto", "aria-hidden": "true", hidden: "" }, "●");
  const capsula = el("section", { class: "capsula", "aria-label": "Conexão opcional do navegador" },
    capRaio, capPonto, capMsg, capEtapa, capParar, capAbrir,
    el("div", { class: "capsula-medidor" }, capTubo));
  document.body.append(capsula);
  let capLigada = false, capManual = false, capDemo = 0;
  // marcos = quantos passos já foram confirmados (0–13); espera = o robô parou para a pessoa agir.
  function capMostrar({ msg, etapa, marcos, espera }) {
    if (capMsg.textContent !== msg) { capMsg.textContent = msg; capsula.classList.remove("capsula-troca"); void capsula.offsetWidth; capsula.classList.add("capsula-troca"); }
    raiz.classList.toggle("capsula-sua-vez", Boolean(espera));
    capRaio.hidden = false;
    capPonto.hidden = !espera;
    if (capEtapa.textContent !== (etapa || "")) capEtapa.textContent = etapa || "";
    const anterior = Number(capTubo.getAttribute("aria-valuenow")), atual = Math.max(0, Math.min(CAP_MARCOS, Math.trunc(marcos)));
    capsula.toggleAttribute("data-espera", Boolean(espera));
    capsula.style.setProperty("--nivel", String(atual / CAP_MARCOS));
    capTubo.setAttribute("aria-valuenow", String(atual));
    if (espera || atual !== anterior) for (const efeito of capFrente.getAnimations()) efeito.cancel();
    // O momento autoral: a frente do líquido comprime, passa um fio do ponto e assenta.
    if (!espera && atual > anterior && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      capFrente.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(.66) skewX(-6deg)", offset: 0.22 }, { transform: "scaleX(1.10) skewX(2deg)", offset: 0.55 }, { transform: "scaleX(1)" }], { duration: 680, easing: "cubic-bezier(.16, 1, .3, 1)" });
  }
  function capLigar() {
    if (capLigada) return;
    capLigada = true;
    raiz.classList.add("liquido", "capsula-ligada");
    raiz.classList.remove("solido");
    capTubo.setAttribute("aria-valuenow", "0");
    if (typeof ponte.compacto === "function") ponte.compacto(true);
    ultimo = ""; lgRefazer = true; redesenhar();
  }
  function capDesligar() {
    if (!capLigada) return;
    capLigada = false;
    raiz.classList.remove("capsula-ligada", "capsula-sua-vez");
    aplicar();
    if (typeof ponte.compacto === "function") ponte.compacto(false);
    ultimo = ""; lgRefazer = true; redesenhar();
  }
  const capSair = () => { capManual = true; clearTimeout(capDemo); capDemo = 0; capDesligar(); };
  ponte.aoExpandir?.(capSair);
  capAbrir.addEventListener("click", capSair);
  capRaio.setAttribute("role", "button");
  capRaio.setAttribute("aria-label", "Abrir o painel do TCF Raio");
  capRaio.tabIndex = 0;
  capRaio.addEventListener("click", capSair);
  capRaio.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); capSair(); }
  });
  // Parar: na demonstração só fecha; com o robô de verdade, aciona o «Parar» que a própria janela já tem.
  capParar.addEventListener("click", () => {
    const real = !capDemo && (navegadorAtivo() ? cancelarNavegador : document.querySelector("[data-guia-parar]:not([hidden])"));
    capSair();
    if (real) real.click();
  });
  let reciboNavegador, transicaoChrome = 0;
  function conferirPrioridade() {
    if (!permiteCapsula()) {
      reciboNavegador = null;
      transicaoChrome = 0;
      capSair();
    } else if (!navegadorAtivo()) capManual = false;
    aplicar();
  }
  if (!previa && painelNavegador) {
    const observar = new MutationObserver(conferirPrioridade);
    observar.observe(painelNavegador, { attributes: true, attributeFilter: ["hidden"] });
    observar.observe(document.querySelector(".janela"), { attributes: true, attributeFilter: ["class","hidden"] });
  }
  document.addEventListener("tcf-recibo-navegador", e => { if (!permiteCapsula()) return; reciboNavegador = e.detail; transicaoChrome = e.detail?.estado === "conectado" ? Date.now() + 2200 : 0; });
  setInterval(() => {
    if (capDemo || !permiteCapsula()) return;
    if (!navegadorAtivo() && Date.now() >= transicaoChrome) reciboNavegador = null;
    const pareando = reciboNavegador && (["instalar", "localizar", "pausada"].includes(reciboNavegador.fase) || ["aguardando_permitir", "conectado"].includes(reciboNavegador.estado));
    if (!document.body.classList.contains("robo-ativo") && !pareando) {
      capManual = false; capDesligar(); return;
    }
    if (capManual) return;
    const res = reciboNavegador || {};
    const feitas = res.feitas?.length || 0, n = res.etapa || 0;
    let etapa = n ? "Etapa " + n + " — " + res.titulo : "";
    let instrucao = "";
    if (res.fase === "instalar") instrucao = "Na loja, confira TCF Raio Navegador e clique em Usar no Chrome.";
    else if (res.fase === "pausada" || res.fase === "localizar") instrucao = res.mensagem;
    else if (res.atualizarExtensao) instrucao = "Para Todos os sites, atualize a extensão para 2.3.0 ou superior.";
    if (res.estado === "aguardando_permitir") {
      if (res.motivo === "permissao_site") instrucao = "Confira o site e escolha se quer permitir o acesso.";
      else instrucao = res.codigo ? "Se o código for igual, clique em «Sim, é o meu computador»." : "Confira o código na extensão antes de autorizar.";
    }
    if (instrucao) etapa = res.codigo ? "Confira o código " + res.codigo : "Sua vez · No Chrome";
    if (res.estado === "aguardando_avanco") { capDesligar(); return; }
    capLigar();
    capMostrar({ msg: instrucao || res.mensagem || "Conectando o navegador.", etapa,
      marcos: Math.min(CAP_MARCOS - 1, Math.max(feitas * 3, n * 3 - 2, 0)), espera: Boolean(instrucao) });
  }, 400);
  // A cápsula acompanha somente a conexão opcional do navegador.
  const cancelarNavegador = document.querySelector("[data-pp-cancelar]");
  const navegadorAtivo = () => cancelarNavegador && !cancelarNavegador.hidden;
  const liquido = () => (forcado ? forcado === "robo" : navegadorAtivo() || document.body.classList.contains("robo-ativo"));
  let rotulo;
  function aplicar() {
    const livre = permiteCapsula() && !capManual;
    raiz.classList.toggle("liquido", livre && (capLigada || forcado === "robo" || (!forcado && navegadorAtivo())));
    raiz.classList.toggle("solido", !livre || (!capLigada && forcado === "painel"));
    ${previa ? 'if (rotulo) rotulo.textContent = liquido() ? "Ver vidro do painel" : "Ver vidro do navegador";' : ""}
    if (previa) try { sessionStorage.setItem("tcf-previa-vidro", forcado); } catch {}
    atualizarModo();
  }
  ${previa ? `
  // ----- Os botões temporários da prévia: alternar o vidro e refazer a foto do fundo -----
  // No produto a troca é automática: a página marca body.robo-ativo e a folha já responde a isso.
  rotulo = el("span");
  const alternar = el("button", { type: "button", class: "previa-alternar" },
    icone(13, el("rect", { x: "3.5", y: "3.5", width: "17", height: "17", rx: "5" }), el("path", { d: "M8 16.500L16.500 8M8 11.500L11.500 8" })), rotulo);
  const pe = el("div", { class: "previa-pe" });
  if (!nativo && typeof ponte.refazerFundo === "function") {
    const refazer = el("button", { type: "button", class: "previa-fundo", title: "A janela some por um instante, a tela é fotografada de novo e ela volta" },
      icone(13, el("path", { d: "M20 12a8 8 0 1 1-2.500-5.800M20 4.500v4.200h-4.200" })), el("span", null, "Atualizar fundo"));
    refazer.addEventListener("click", () => ponte.refazerFundo());
    pe.append(refazer);
  }
  // Demonstração (só na prévia): a sequência do caminho feliz, com uma pausa em que o robô espera a pessoa.
  const CAP_ROTEIRO = [
    [0, "Navegador opcional", "Conferindo a extensão no Chrome."],
    [6, "Confira o código", "Compare os seis dígitos na extensão.", true],
    [13, "Navegador conectado", "O plugin de arquivos é independente."],
  ];
  function capDemonstrar() {
    clearTimeout(capDemo);
    capManual = false;
    capLigar();
    let i = 0;
    const passo = () => {
      const [marcos, etapa, msg, espera] = CAP_ROTEIRO[i];
      capMostrar({ msg, etapa, marcos, espera });
      i++;
      if (i < CAP_ROTEIRO.length) capDemo = setTimeout(passo, espera ? 3400 : 2000);
      else capDemo = setTimeout(() => { capDemo = 0; capDesligar(); }, 4200);
    };
    capDemo = setTimeout(passo, 700);
  }
  if (new URLSearchParams(location.search).has("capsula")) setTimeout(capDemonstrar, 600);
  const demonstrar = el("button", { type: "button", class: "previa-demo", title: "Mostra as etapas do navegador sem iniciar a conexão" },
    icone(13, el("path", { d: "M8 5.500v13l11-6.500z" })), el("span", null, "Demonstrar conexão"));
  demonstrar.addEventListener("click", capDemonstrar);
  pe.append(demonstrar);
  pe.append(alternar);
  document.body.append(pe);
  alternar.addEventListener("click", () => { forcado = liquido() ? "painel" : "robo"; aplicar(); });
  ` : ""}
  if (cancelarNavegador) new MutationObserver(aplicar).observe(cancelarNavegador, { attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(aplicar).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  lgAchar();
  aplicar();
  registrar(document.body);
}, { once: true });
`;
}

export const VIDRO_JS = scriptDoVidro(false);
