// Janela de vidro do TCF Raio no Windows. Recebe o endereço de uso único do servidor local.
// Uso: electron.exe painel.cjs <endereço>
//
// Fundo AO VIVO: a janela fica fora da captura de tela (setContentProtection → WDA_EXCLUDEFROMCAPTURE, Windows 10
// versão 2004, compilação 19041, ou mais novo) e a página recebe o vídeo do monitor em que a janela está. Como a
// janela não aparece nesse vídeo, cada quadro é exatamente o que está atrás dela — sem piscada. Em Windows mais
// antigo a ponte não anuncia «foraDaCaptura» e a página fica no estado opaco.
//
// A janela NÃO é transparente: no ensaio (Windows Server 2022, sem placa de vídeo) a janela transparente do
// Electron não aceitou sair da captura (afinidade 0), e a não transparente aceitou. Então a página pinta a janela
// inteira com o que está atrás dela, e o contorno arredondado é um recorte da janela (setShape).
// TCF_JANELA_VIDRO_TRANSPARENTE=1 volta à janela transparente (para experimentar em computador com placa de vídeo;
// se ela não sair da captura, a página percebe e fica opaca).
//
// Variáveis só de ensaio: TCF_JANELA_VIDRO_PROVA=<pasta> (diário, fotos do conteúdo e pedidos por arquivo),
// TCF_JANELA_VIDRO_SEM_VIVO=1 (finge Windows antigo), TCF_JANELA_VIDRO_SEM_PROTECAO=1 (anuncia o fundo ao vivo
// SEM tirar a janela da captura — para ver a página recusar a captura em que ela mesma aparece).
const { app, BrowserWindow, ipcMain, shell, desktopCapturer, session, screen, nativeTheme } = require("electron");
const { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } = require("node:fs");
const { release } = require("node:os");
const { join } = require("node:path");

// Mac: material do vidro, foco real, Spaces e tela cheia ainda exigem homologação no macOS.
const MAC = process.platform === "darwin";
// Mac: sem nome próprio os itens do menu do app dizem «Electron» («Sair de Electron»). O perfil vem do
// --user-data-dir, então o nome não muda pasta nenhuma. (O título em negrito da barra vem do Info.plist do runtime.)
if (MAC) try { app.setName?.("TCF Raio"); } catch {}
const endereco = process.argv.find((a) => /^http:\/\/127\.0\.0\.1:\d+\//.test(a));
if (!endereco) { console.error("Faltou o endereço local da janela."); process.exit(2); }
// Sem trava de instância única (como no Linux): cada página local sobe a própria janela e a antiga fecha quando
// a página dela termina. Com trava, reabrir as Configurações fazia a janela nova sair com 0 e fechar a página nova.
const origem = new URL(endereco).origin;
// Só a prévia aceita variáveis que alteram a captura ou habilitam comandos por arquivo.
const ensaio = process.env.TCF_RAIO_PREVIA_VIDRO === "1" ? process.env : {};
const PROVA = ensaio.TCF_JANELA_VIDRO_PROVA || "";
const compilacao = Number(release().split(".")[2]) || 0;
const VIVO = process.platform === "win32" && compilacao >= 19041 && ensaio.TCF_JANELA_VIDRO_SEM_VIVO !== "1";
const PROTEGER = VIVO && ensaio.TCF_JANELA_VIDRO_SEM_PROTECAO !== "1";
const TRANSPARENTE = MAC || ensaio.TCF_JANELA_VIDRO_TRANSPARENTE === "1";
const CAPSULA = { largura: 452, altura: 140, margem: 20 };
// O contorno da janela: retângulo de cantos redondos (raio r), recuado de m px, descrito linha a linha.
function contorno(l, a, r, m) {
  const partes = [], li = l - 2 * m, ai = a - 2 * m;
  r = Math.min(r, Math.floor(li / 2), Math.floor(ai / 2));
  for (let y = 0; y < r; y++) {
    const dx = Math.max(0, Math.floor(r - Math.sqrt(r * r - (r - y - 0.5) ** 2)));
    partes.push({ x: m + dx, y: m + y, width: li - 2 * dx, height: 1 }, { x: m + dx, y: m + ai - 1 - y, width: li - 2 * dx, height: 1 });
  }
  partes.push({ x: m, y: m + r, width: li, height: ai - 2 * r });
  return partes;
}

const diario = (texto) => {
  if (!PROVA) return;
  try { appendFileSync(join(PROVA, "janela.log"), new Date().toISOString().slice(11, 23) + " " + texto + "\r\n"); } catch {}
};

// O supervisor só interpreta zero como fechamento normal.
const FALHA_VIDRO = 78;
let encerrando = false, fechamentoPedido = false;
function encerrar() {
  if (encerrando) return;
  encerrando = true;
  app.exit(fechamentoPedido ? 0 : FALHA_VIDRO);
}
app.whenReady().then(() => {
  if (MAC && process.env.TCF_JANELA_VIDRO_ICONE) try { app.dock?.setIcon(process.env.TCF_JANELA_VIDRO_ICONE); } catch {}
  if (PROVA) try { mkdirSync(PROVA, { recursive: true }); } catch {}
  // Abre no monitor em que o ponteiro está, do tamanho do painel (ou do que couber na área útil).
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const largura = Math.min(900, area.width - 24), altura = Math.min(660, area.height - 24);
  const minimo = [Math.min(520, largura), Math.min(420, altura)];
  // Preferência lida uma vez: no modo reduzido a janela abre opaca, com fundo escuro.
  const transparenteNativo = MAC && nativeTheme?.prefersReducedTransparency !== true;
  const transparente = MAC ? transparenteNativo : TRANSPARENTE;
  const instalacao = process.platform === "win32" && process.env.TCF_INICIO_INSTALADOR === "1";
  const janela = new BrowserWindow({
    width: largura, height: altura, minWidth: minimo[0], minHeight: minimo[1],
    x: Math.round(area.x + (area.width - largura) / 2), y: Math.round(area.y + (area.height - altura) / 2),
    show: false, transparent: transparente, frame: false, backgroundColor: transparente ? "#00000000" : "#0b0c10", hasShadow: false,
    ...(MAC ? { roundedCorners: true, ...(transparenteNativo ? { vibrancy: "under-window", visualEffectState: "active" } : {}) } : { thickFrame: false }),
    resizable: false, maximizable: false, fullscreenable: false,
    title: "TCF Raio",
    ...(process.env.TCF_JANELA_VIDRO_ICONE && existsSync(process.env.TCF_JANELA_VIDRO_ICONE) ? { icon: process.env.TCF_JANELA_VIDRO_ICONE } : {}),
    webPreferences: {
      ...(instalacao && {backgroundThrottling:false}),
      contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(__dirname, "preload.cjs"),
      additionalArguments: [...(VIVO ? ["--tcf-fora-da-captura"] : []), ...(TRANSPARENTE ? [] : ["--tcf-janela-opaca"]), ...(PROVA ? ["--tcf-prova"] : []), ...(transparenteNativo ? ["--tcf-transparente-nativo"] : [])],
    },
  });
  // A janela sai de toda captura de tela (e, com isso, do vídeo que ela mesma recebe). Pedido antes de aparecer
  // e repetido depois de aparecer (TCF_JANELA_VIDRO_PROTEGER=antes|depois escolhe um só, para ensaio).
  const QUANDO = ensaio.TCF_JANELA_VIDRO_PROTEGER || "antes,depois";
  const proteger = (momento) => {
    if (!PROTEGER || !QUANDO.includes(momento) || janela.isDestroyed()) return;
    janela.setContentProtection(true);
    diario("fora da captura pedido (" + momento + "); o Electron diz: " + (typeof janela.isContentProtected === "function" ? janela.isContentProtected() : "?"));
  };
  // Janela não transparente: o contorno arredondado (do painel, ou da cápsula com a margem de 8 px) é um recorte
  // da própria janela, 1 px maior que o desenho para a borda do vidro continuar suave.
  let emCapsula = false, painelAtivo = false;
  const recortar = () => {
    if (TRANSPARENTE || janela.isDestroyed()) return;
    const [l, a] = janela.getSize();
    try { janela.setShape(emCapsula ? contorno(l, a, 19, 7) : contorno(l, a, 25, 0)); } catch (erro) { diario("recorte: " + erro.message); }
  };
  recortar();
  janela.on("resize", recortar);
  proteger("antes");
  janela.on("show", () => proteger("depois"));
  diario("janela criada; Windows compilação " + compilacao + "; fundo ao vivo " + (VIVO ? "anunciado" : "não anunciado") + "; fora da captura " + (PROTEGER ? "sim" : "não") + "; área útil " + JSON.stringify(area));
  const falhar = () => {
    try { if (!janela.isDestroyed()) janela.setAlwaysOnTop(false); }
    finally { encerrar(); }
  };
  let travamento;
  janela.webContents.on("render-process-gone", (_e, d) => {
    diario("processo da página caiu: " + d.reason);
    falhar();
  });
  janela.on("unresponsive", () => { travamento ??= setTimeout(falhar, 10000); });
  janela.on("responsive", () => { clearTimeout(travamento); travamento = undefined; });
  janela.on("close", () => { fechamentoPedido = true; });
  janela.once("ready-to-show", () => {
    // Primeiro uso no Windows. Apresentar o próximo passo uma vez, sem prender a janela acima do Chrome.
    if (instalacao && !antesDoVinculo && !painelAtivo && !emCapsula) { janela.show(); janela.focus(); janela.moveTop(); return; }
    if (painelAtivo || emCapsula) janela.showInactive(); else {
      janela.show();
      // Mac: aberta pelo agente (sem clique da pessoa) a janela nasceria atrás das outras. Só o painel parado,
      // que a pessoa pediu para abrir, traz o app para a frente; durante a conexão do navegador nunca.
      if (MAC) try { app.focus({ steal: true }); } catch {}
    }
  });

  const daPagina = (evento) => evento.sender === janela.webContents && evento.senderFrame?.url.startsWith(origem + "/");
  // Links para fora (painel do site, loja da extensão) abrem no navegador do computador, nunca aqui dentro.
  janela.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  janela.webContents.on("will-navigate", (evento, url) => { if (!url.startsWith(origem + "/")) evento.preventDefault(); });

  // Onde a janela está e em que monitor (tudo em pontos da tela, DIP): a página recorta o vídeo por aí.
  const monitorDaJanela = () => screen.getDisplayMatching(janela.getBounds());
  const dizerLugar = () => {
    if (janela.isDestroyed()) return;
    const { x, y } = janela.getContentBounds(), d = monitorDaJanela();
    janela.webContents.send("tcf-lugar", { x, y, tela: { id: String(d.id), x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height, escala: d.scaleFactor } });
  };
  ipcMain.on("tcf-lugar-agora", (evento) => { if (daPagina(evento)) dizerLugar(); });
  for (const quando of ["move", "moved", "resize", "show", "restore"]) janela.on(quando, dizerLugar);
  // PROTEGIDO · 0.4.40. Mesma tela e ordem até o clique. Exceção privada só para avançar
  // na aba que já está na frente. Sem teclas, troca de perfil, aprovação ou busca em outras janelas.
  let avancando = false;
  ipcMain.on("tcf-minimizar", (evento, alvo) => {
    if (!daPagina(evento)) return;
    const iniciar = alvo === "instalacao" && process.platform === "win32" &&
      evento.senderFrame === janela.webContents.mainFrame && janela.isFocused() && !avancando;
    janela.minimize();
    if (!iniciar) return;
    avancando = true;
    try {
      const bin = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      // O script é constante e não aceita URL, comando ou texto do renderizador.
      // Se a aba não puder ser comprovada, permanece a opção manual original.
      require("node:child_process").execFile(bin,
        ["-NoProfile", "-NonInteractive", "-Command", String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$ui=[Windows.Automation.AutomationElement]
$type=[Windows.Automation.ControlType]
$tree=[Windows.Automation.TreeScope]::Descendants
$walker=[Windows.Automation.TreeWalker]::ControlViewWalker
$url='https://tcfraio.com.br/instalar.html?passo=abrir#windows'
function JanelaAtiva {
 $el=$ui::FocusedElement
 for($i=0;$i -lt 36 -and $el;$i++){
  if($el.Current.ClassName -ceq 'Chrome_WidgetWin_1' -and $el.Current.ControlType -eq $type::Window){return $el}
  $el=$walker.GetParent($el)
 }
}
function Endereco($el){$el.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)}
$janela=JanelaAtiva
if(!$janela -or $janela.Current.Name -notmatch '^Instalar o TCF Raio(?: - |$)'){return}
$chrome=Get-Process -Id $janela.Current.ProcessId
$paths=@($env:ProgramFiles,([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')),$env:LOCALAPPDATA) | Where-Object {$_} | ForEach-Object {Join-Path $_ 'Google\Chrome\Application\chrome.exe'}
if($chrome.ProcessName -ne 'chrome' -or $paths -notcontains $chrome.Path){return}
$docType=New-Object Windows.Automation.PropertyCondition($ui::ControlTypeProperty,$type::Document)
for($j=0;$j -lt 7;$j++){
 $docs=$janela.FindAll($tree,$docType)
 if($docs.Count){break}
 Start-Sleep -Milliseconds 140
}
if($docs.Count -ne 1){return}
$doc=$docs[0]
function Confere {
 $agora=JanelaAtiva
 return ($agora -and [Windows.Automation.Automation]::Compare($janela,$agora) -and !$doc.Current.IsOffscreen -and $doc.Current.Name -ceq 'Instalar o TCF Raio' -and (Endereco $doc) -ceq $url)
}
if(!(Confere)){return}
$nome='Continuar neste navegador'
$alvos=$doc.FindAll($tree,(New-Object Windows.Automation.PropertyCondition($ui::NameProperty,$nome)))
if($alvos.Count -ne 1){return}
$b=$alvos[0]
if($b.Current.ControlType -ne $type::Button -or !$b.Current.IsEnabled){return}
$acao=$b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
if((Confere) -and $b.Current.Name -ceq $nome -and $b.Current.IsEnabled){$acao.Invoke()}
`], { windowsHide: true, timeout: 4400, maxBuffer: 4096 },
        () => { avancando = false; });
    } catch { avancando = false; }
  });

  // Fundo ao vivo: só a página local, no quadro principal, recebe a tela — e só a do monitor em que a janela está.
  const permiteCaptura = (conteudo, permissao, url, detalhes) => VIVO && conteudo === janela.webContents &&
    permissao === "display-capture" && detalhes.isMainFrame === true && (url === origem || url?.startsWith(origem + "/") === true);
  session.defaultSession.setPermissionRequestHandler((conteudo, permissao, responder, detalhes) =>
    responder(permiteCaptura(conteudo, permissao, detalhes.requestingUrl, detalhes)));
  session.defaultSession.setPermissionCheckHandler(permiteCaptura);
  session.defaultSession.setDisplayMediaRequestHandler((pedido, responder) => {
    const negar = () => { try { responder(null); } catch { try { responder({}); } catch {} } };
    if (!VIVO || pedido.frame !== janela.webContents.mainFrame || String(pedido.securityOrigin || "").replace(/\/$/, "") !== origem) return negar();
    const telas = screen.getAllDisplays(), alvo = monitorDaJanela();
    desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).then((fontes) => {
      const fonte = fontes.find((f) => f.display_id === String(alvo.id)) || (fontes.length === telas.length ? fontes[telas.findIndex((t) => t.id === alvo.id)] : null) || (fontes.length === 1 ? fontes[0] : null);
      diario("captura pedida: monitor " + alvo.id + " (" + alvo.bounds.width + "x" + alvo.bounds.height + ", escala " + alvo.scaleFactor + "); fontes " + fontes.map((f) => f.id + "=" + f.display_id).join(", ") + "; escolhida " + (fonte ? fonte.id : "nenhuma"));
      if (fonte) responder({ video: fonte }); else negar();
    }).catch((erro) => { diario("captura: " + erro.message); negar(); });
  });

  // Cápsula do navegador: a janela encolhe para o canto de baixo à direita da área útil, fica por cima das outras SEM
  // tomar o foco do Chrome e, ao terminar, volta ao tamanho e ao lugar de antes.
  let antesDaCapsula = null;
  // Ficar por cima SEM tomar o foco. No ensaio (Chrome na frente, a janela atrás e sem foco) um pedido só não bastou:
  // o Windows não aplicou e o Electron passou a achar que já estava aplicado. O que funcionou: mostrar sem ativar,
  // pedir, conferir e, se não pegou, desligar e ligar de novo. Nível «screen-saver» porque o «floating» é encaixado
  // atrás da barra de tarefas e também não pegou.
  const ficarPorCima = () => {
    janela.showInactive();
    if (MAC) { janela.setAlwaysOnTop(true, "floating"); return; }
    janela.setAlwaysOnTop(true, "screen-saver");
    for (const ms of [150, 400, 900, 1800]) setTimeout(() => {
      if (encerrando || (!emCapsula && !painelAtivo) || janela.isDestroyed() || janela.isAlwaysOnTop()) return;
      janela.setAlwaysOnTop(false);
      janela.setAlwaysOnTop(true, "screen-saver");
      janela.moveTop();
      diario("não estava por cima: pedido repetido; agora " + janela.isAlwaysOnTop());
    }, ms);
  };
  // Mac: o programa pede «para a frente» com SIGUSR2 (o equivalente do SetForegroundWindow do Windows; o Linux faz o
  // mesmo). Clicar no ícone com a janela aberta trazia uma janela NOVA (a antiga fechava): agora a mesma vem para a
  // frente, com foco. Com a cápsula ou o painel por cima ligados, só sobe sem tomar o foco do Chrome.
  const paraFrente = () => {
    if (encerrando || janela.isDestroyed()) return;
    if (emCapsula || painelAtivo) return ficarPorCima();
    if (janela.isMinimized()) janela.restore();
    if (process.platform === "linux") janela.setAlwaysOnTop(true, "screen-saver");
    janela.show();
    try { app.focus({ steal: true }); } catch {}
    janela.focus();
    janela.moveTop();
    if (process.platform === "linux") setTimeout(() => { if (!encerrando && !janela.isDestroyed() && !emCapsula && !painelAtivo) janela.setAlwaysOnTop(false); }, 1500);
    diario("para a frente (SIGUSR2)");
  };
  if (MAC || process.platform === "linux") process.on?.("SIGUSR2", paraFrente);
  ipcMain.on("tcf-por-cima", (evento, ligar) => {
    if (!daPagina(evento) || typeof ligar !== "boolean" || painelAtivo === ligar) return;
    painelAtivo = ligar;
    if (emCapsula) return;
    if (ligar) ficarPorCima(); else janela.setAlwaysOnTop(false);
  });

  // workArea e getBounds já usam DIP, inclusive em monitores com escala e origem diferentes.
  const encaixar = (alvo, margem = 0, canto = false) => {
    const atual = janela.getBounds(), area = screen.getDisplayMatching(atual).workArea;
    margem = Math.min(margem, Math.floor((Math.min(area.width, area.height) - 1) / 2));
    const width = Math.min(alvo.width, area.width - 2 * margem), height = Math.min(alvo.height, area.height - 2 * margem);
    const direita = area.x + area.width - margem - width, baixo = area.y + area.height - margem - height;
    const x = canto ? direita : Math.min(direita, Math.max(area.x + margem, alvo.x));
    const y = canto ? baixo : Math.min(baixo, Math.max(area.y + margem, alvo.y));
    if (atual.width !== width || atual.height !== height || atual.x !== x || atual.y !== y)
      janela.setBounds({ x, y, width, height });
    return { width, height };
  };
  // O cliente só reposiciona a própria janela, nunca escolhe um navegador.
  let antesDoVinculo = null;
  function posicionarVinculo() {
    if (!antesDoVinculo || emCapsula || encerrando || janela.isDestroyed()) return;
    const area = monitorDaJanela().workArea;
    const width = Math.min(antesDoVinculo.decisao ? 600 : 520, Math.max(1, area.width - 24));
    const height = Math.min(antesDoVinculo.decisao ? 172 : 124, Math.max(1, area.height - 24));
    encaixar({ x:area.x + Math.floor((area.width - width)/2), y:area.y + area.height - height - 10, width, height });
    janela.setAlwaysOnTop(!antesDoVinculo.decisao || painelAtivo || antesDoVinculo.porCima);
  }
  function restaurarVinculo() {
    if (!antesDoVinculo || janela.isDestroyed()) return;
    const anterior = antesDoVinculo;
    antesDoVinculo = null;
    const {width,height} = encaixar(anterior.limites);
    janela.setMinimumSize(Math.min(minimo[0],width),Math.min(minimo[1],height));
    janela.setAlwaysOnTop(painelAtivo || anterior.porCima);
  }
  if (process.platform === "win32") {
    ipcMain.on("tcf-lateral-vinculo", (evento, ligar) => {
      if (!daPagina(evento) || evento.senderFrame !== janela.webContents.mainFrame ||
          (typeof ligar !== "boolean" && ligar !== "decisao") || encerrando || emCapsula || janela.isDestroyed()) return;
      if (ligar && antesDoVinculo?.decisao === (ligar === "decisao")) return;
      if (ligar) {
        antesDoVinculo ??= { limites:janela.getBounds(), porCima:janela.isAlwaysOnTop() };
        antesDoVinculo.decisao = ligar === "decisao";
        janela.setMinimumSize(1,1);
        // Exibir sem ativar a janela durante a comparação. O agente pede foco na decisão.
        if (janela.isMinimized()) janela.showInactive();
        if (janela.isMinimized()) janela.restore();
        posicionarVinculo();
        janela.showInactive();
        janela.moveTop();
      } else restaurarVinculo();
      recortar();
      dizerLugar();
    });
    janela.webContents.on("did-start-navigation", (_e,_url,mesmaPagina,principal)=>{
      if (principal && !mesmaPagina && antesDoVinculo) restaurarVinculo();
    });
  }

  const encaixarCapsula = (canto = false) => {
    if (emCapsula && !janela.isDestroyed())
      encaixar({ ...janela.getBounds(), width: CAPSULA.largura, height: CAPSULA.altura }, CAPSULA.margem, canto);
  };
  // No Linux nem todo gerenciador envia «moved». Reconfere quando os eventos de arrasto assentarem.
  let fimDoMovimento;
  janela.on("move", () => {
    if (!emCapsula) return;
    clearTimeout(fimDoMovimento);
    fimDoMovimento = setTimeout(() => encaixarCapsula(), 100);
  });
  for (const quando of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(quando, () => {
    encaixarCapsula();
    posicionarVinculo();
    dizerLugar();
  });
  function expandirAoReabrir() {
    if (emCapsula && !encerrando && !janela.isDestroyed()) janela.webContents.send("tcf-expandir");
  }
  janela.on("restore", expandirAoReabrir);
  if (process.platform === "win32") {
    // WM_ACTIVATE: WA_ACTIVE (barra/teclado), nunca WA_CLICKACTIVE (Parar ou arrasto).
    janela.hookWindowMessage(0x0006, wParam => {
      if (wParam.readUInt16LE(0) === 1) expandirAoReabrir();
    });
    // WM_APP + 0x433. O atalho também funciona se a janela já estiver ativa.
    janela.hookWindowMessage(0x8433, expandirAoReabrir);
  }
  let vigiaCapsula;
  ipcMain.on("tcf-compacto", (evento, ligar) => {
    if (!daPagina(evento) || typeof ligar !== "boolean" || emCapsula === ligar) return;
    if (ligar) restaurarVinculo();
    emCapsula = ligar;
    if (ligar) {
      antesDaCapsula = janela.getBounds();
      if (janela.isFocused?.()) janela.blur();
      janela.setMinimumSize(1, 1);
      encaixarCapsula(true);
      ficarPorCima();
      // Linux: gerenciadores como o COSMIC podem tirar o «por cima» ou o lugar quando o Chrome ganha o foco ou
      // é maximizado. Enquanto a cápsula estiver ligada, reconfere a cada 2 s, sem tomar o foco do Chrome.
      if (process.platform === "linux") {
        clearInterval(vigiaCapsula);
        vigiaCapsula = setInterval(() => {
          if (!emCapsula || encerrando || janela.isDestroyed()) { clearInterval(vigiaCapsula); return; }
          const antes = JSON.stringify(janela.getBounds()), porCima = janela.isAlwaysOnTop(), visivel = janela.isVisible();
          if (!visivel || janela.isMinimized()) janela.showInactive();
          if (!porCima) janela.setAlwaysOnTop(true, "screen-saver");
          janela.moveTop();
          encaixarCapsula();
          const agora = JSON.stringify(janela.getBounds());
          if (!porCima || !visivel || agora !== antes) diario("cápsula reconferida; estava por cima " + porCima + ", visível " + visivel + "; limites " + antes + " -> " + agora);
        }, 2000);
      }
    } else {
      clearInterval(vigiaCapsula);
      const { width, height } = encaixar(antesDaCapsula);
      antesDaCapsula = null;
      janela.setMinimumSize(Math.min(minimo[0], width), Math.min(minimo[1], height));
      if (!painelAtivo) janela.setAlwaysOnTop(false);
    }
    recortar();
    diario("cápsula " + (ligar ? "ligada" : "desligada") + "; limites " + JSON.stringify(janela.getBounds()) + "; por cima " + janela.isAlwaysOnTop() + "; com foco " + janela.isFocused());
    dizerLugar();
  });

  // O que a página avisa com «[vivo]» vai para o diário do ensaio.
  janela.webContents.on("console-message", (...args) => {
    const texto = String(typeof args[2] === "string" ? args[2] : args[0]?.message ?? "");
    if (texto.startsWith("[vivo]")) diario(texto);
  });
  janela.on("always-on-top-changed", (_e, porCima) => diario("por cima das outras janelas: " + porCima));

  // ----- Só no ensaio: pedidos por arquivo (<pasta>\pedido.txt, um por linha) -----
  //   foto <nome>       guarda o conteúdo da janela em <nome>.png (a janela não sai em foto de tela: está fora da captura)
  //   clique <.classe>  clica num botão da página      mover <x> <y>  muda a janela de lugar
  //   estado            grava estado.json (limites, monitor, foco, classes da página)
  if (PROVA) {
    const pedidoEm = join(PROVA, "pedido.txt");
    let ocupado = false;
    const atender = async (linha) => {
      const [acao, a, b] = linha.trim().split(/\s+/);
      if (acao === "foto" && /^[a-z0-9-]+$/.test(a || "")) {
        const imagem = await janela.webContents.capturePage();
        writeFileSync(join(PROVA, a + ".png"), imagem.toPNG());
        writeFileSync(join(PROVA, a + ".json"), JSON.stringify({ limites: janela.getContentBounds(), escala: monitorDaJanela().scaleFactor, tamanho: imagem.getSize() }));
      } else if (acao === "clique" && /^\.[a-z-]+$/.test(a || "")) {
        const r = await janela.webContents.executeJavaScript("(() => { const b = document.querySelector('" + a + "'); if (!b) return 'sem botão'; b.click(); return 'clicado'; })()", true);
        diario("clique " + a + ": " + r);
      } else if (acao === "mover" && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) {
        janela.setPosition(Math.round(Number(a)), Math.round(Number(b)));
      } else if (acao === "estado") {
        const pagina = await janela.webContents.executeJavaScript("document.documentElement.className + ' || ' + document.body.className + ' || dpr ' + devicePixelRatio + ' || ' + innerWidth + 'x' + innerHeight", true);
        const d = monitorDaJanela();
        writeFileSync(join(PROVA, "estado.json"), JSON.stringify({ limites: janela.getBounds(), conteudo: janela.getContentBounds(), monitor: { id: d.id, limites: d.bounds, util: d.workArea, escala: d.scaleFactor }, porCima: janela.isAlwaysOnTop(), comFoco: janela.isFocused(), minimizada: janela.isMinimized(), visivel: janela.isVisible(), pagina }, null, 1));
      }
    };
    setInterval(async () => {
      if (ocupado || janela.isDestroyed() || !existsSync(pedidoEm)) return;
      ocupado = true;
      try {
        const linhas = readFileSync(pedidoEm, "utf8").split(/\r?\n/).filter((l) => l.trim());
        unlinkSync(pedidoEm);
        for (const linha of linhas) await atender(linha).catch((erro) => diario("pedido «" + linha + "» falhou: " + erro.message));
        writeFileSync(join(PROVA, "feito.txt"), String(Date.now()));
      } catch (erro) { diario("pedidos: " + erro.message); }
      ocupado = false;
    }, 200);
  }

  // Falha na carga inicial também chega ao supervisor da janela.
  janela.webContents.once("preload-error", falhar);
  janela.loadURL(endereco).catch(falhar);
  // A página local acabou (fechada pelo ✕ dela, ou venceu): a janela não fica morta na tela. Quem abriu informa o
  // processo da página (TCF_JANELA_VIDRO_PAGINA_PID) e a janela só olha se ele continua vivo — sem abrir conexões
  // novas, que no Windows custam uma conferência de usuário cada uma. Sem essa informação, pergunta de 30 em 30 s.
  const pidDaPagina = Number(process.env.TCF_JANELA_VIDRO_PAGINA_PID) || 0;
  const paginaViva = () => { try { process.kill(pidDaPagina, 0); return true; } catch (erro) { return erro.code === "EPERM"; } };
  const acabou = () => { clearInterval(vigia); diario("a página local acabou: a janela fecha"); if (!janela.isDestroyed()) janela.close(); };
  const vigia = pidDaPagina
    ? setInterval(() => { if (!paginaViva()) acabou(); }, 1500)
    : setInterval(() => { fetch(origem + "/logo.png").catch(acabou); }, 30000);
  // A janela foi fechada por fora (Alt+F4): a página local que foi aberta para ela termina junto.
  janela.on("closed", () => { clearInterval(vigia); if (process.env.TCF_JANELA_VIDRO_GERENCIADA !== "1" && pidDaPagina && paginaViva()) { try { process.kill(pidDaPagina); } catch {} } });
}).catch(encerrar);
app.on("window-all-closed", encerrar);
