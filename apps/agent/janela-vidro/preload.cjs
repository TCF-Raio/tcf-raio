// Ponte mínima entre a página do painel e a janela de vidro (Windows). Nada de Node chega à página: só isto.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("tcfRaioJanela", {
  // A janela está fora da captura de tela (setContentProtection): o vídeo do monitor mostra o que está ATRÁS dela.
  foraDaCaptura: process.argv.includes("--tcf-fora-da-captura"),
  // A janela não é transparente: a página pinta a janela inteira com o que está atrás dela.
  janelaOpaca: process.argv.includes("--tcf-janela-opaca"),
  // Vidro nativo do macOS, sem captura; ausente quando «Reduzir transparência» está ligado.
  transparenteNativo: process.platform === "darwin" && process.argv.includes("--tcf-transparente-nativo"),
  // Permite à página dispensar a foto do fundo no Mac, inclusive com transparência reduzida.
  semCaptura: process.platform === "darwin",
  // Só no ensaio: a página registra a taxa de quadros e o tempo de desenho no diário da janela.
  prova: process.argv.includes("--tcf-prova"),
  porCima: (ligar) => ipcRenderer.send("tcf-por-cima", Boolean(ligar)),
  // Exceção pós-clique. Nenhum argumento livre passa para a janela nativa.
  minimizar: (alvo) => alvo === "instalacao" && process.platform === "win32" && navigator.userActivation?.isActive
    ? ipcRenderer.send("tcf-minimizar", "instalacao") : ipcRenderer.send("tcf-minimizar"),
  ...(process.platform === "win32" && {lateralVinculo: ligar => {
    if (typeof ligar === "boolean" || ligar === "decisao") ipcRenderer.send("tcf-lateral-vinculo",ligar);
  }}),
  // Cápsula do navegador: encolhe a janela para o canto (true) ou devolve o tamanho de antes (false).
  aoExpandir: (abrir) => ipcRenderer.on("tcf-expandir", () => abrir()),
  compacto: (ligar) => ipcRenderer.send("tcf-compacto", Boolean(ligar)),
  // Onde a janela está (x, y do canto do conteúdo, em pontos da tela) e em que monitor: a página recorta o fundo por aí.
  aoMover: (avisar) => { ipcRenderer.on("tcf-lugar", (_evento, lugar) => avisar(lugar)); ipcRenderer.send("tcf-lugar-agora"); },
});
