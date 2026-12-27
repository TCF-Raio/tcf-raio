// Injetado apenas no painel Windows. A loja usa o endereço oficial já renderizado pelo servidor.
export const GUIA_CHROME = String.raw`
  const oficial = cartoes[0];
  const voltarChrome = oficial.querySelector("[data-oficial-voltar]");
  if (podeMinimizar) {
    voltarChrome.classList.remove("link");
    voltarChrome.textContent = "Voltar ao Chrome para autorizar arquivos";
    oficial.querySelector("[data-oficial-instrucao]").after(voltarChrome);
  }
  const atalho = document.createElement("div");
  atalho.innerHTML = '<button type="button" data-guia-chrome>Configurar extensão do Chrome</button>' +
    '<small> Opcional · O plugin oficial só acessa arquivos. Para controlar abas pelo ChatGPT, use uma conexão separada com acesso ao navegador.</small>';
  oficial.querySelector("[data-oficial-etapa]").after(atalho);
  const navegador = $('[data-painel="navegador"]');
  const opcoes = navegador.querySelector("[data-opcional]");
  const guia = document.createElement("div");
  guia.innerHTML = '<p>Ative o Chrome acima se concordar. Na loja, confira <strong>TCF Raio Navegador</strong>, escolha <strong>Usar no Chrome</strong> e revise as permissões.</p>' +
    '<details><summary>Não abriu no seu Chrome?</summary>Copie o endereço e cole no Chrome em que iniciou a instalação. <button type="button" data-copiar-loja>Copiar link da loja</button>' +
    '<code hidden data-url-loja></code></details>' +
    '<p>Já instalou? Abra o raio no Chrome. Se aparecer <strong>Localizar meu programa</strong>, clique ali. Compare os códigos se solicitado e volte aqui para testar.</p>' +
    '<button type="button" class="principal" data-teste-chrome>Testar extensão no Chrome</button> ' +
    '<button type="button" data-retorno-arquivos>Voltar aos arquivos</button>' +
    '<p class="nota" data-dica-teste></p>';
  const chaveChrome = boxes.navegador.closest("label");
  opcoes.before(chaveChrome, guia);
  chaveChrome.dataset.chaveChrome = "";
  const testeChrome = $("[data-teste-chrome]");
  boxes.navegador.addEventListener("change", () => {
    if (boxes.navegador.checked) testeChrome.scrollIntoView({block:"nearest"});
  });
  const endereco = guia.querySelector("code");
  const loja = navegador.querySelector("a.botao");
  endereco.textContent = loja.href;
  ppAbrir.textContent = "Instalar ou conectar meu Chrome";
  const linhaLoja = loja.closest(".linha");
  ppAbrir.dataset.lojaChrome = "";
  ppAbrir.addEventListener("click", () => { ppAbrir.dataset.visitada = "1"; });
  guia.prepend(ppAbrir);
  linhaLoja.remove();
  copiarEndereco($("[data-copiar-loja]"), endereco, "Copiar link da loja", null, () => { endereco.hidden = false; });
  const irChrome = $("[data-guia-chrome]");
  irChrome.addEventListener("click", () => {
    show("navegador");
    chaveChrome.scrollIntoView({block:"start"});
  });
  $("[data-retorno-arquivos]").addEventListener("click", () => {
    show("conectar");
    if (podeMinimizar && ultimoEstado?.vinculado && !manualAtiva) proximaAcao("verificar");
  });
  testeChrome.addEventListener("click", () => {
    if (!testeChrome.disabled) ppConectar("teste");
  });
  function atualizarChrome(bloqueado) {
    irChrome.disabled = bloqueado || Boolean(manualAtiva) || verificando;
    const desligado = !boxes.navegador.checked;
    ppAbrir.disabled = desligado || bloqueado || ppConectando || Boolean(saving || failed || !ultimoEstado?.agente);
    testeChrome.classList.toggle("principal", !desligado && Boolean(ppAbrir.dataset.visitada));
    testeChrome.disabled = bloqueado || ppConectando || desligado || Boolean(saving || failed || !ultimoEstado?.agente);
    const dica = $("[data-dica-teste]");
    const texto = bloqueado ? "Conclua a escolha de acesso em Primeiros passos." :
      desligado ? "Para começar, ative Usar o Chrome acima se concordar." :
      !ultimoEstado.agente ? "Abra o TCF Raio para testar." :
      "O teste consulta a lista de abas localmente. Não envia títulos ao ChatGPT.";
    if (dica.textContent !== texto) dica.textContent = texto;
    if (ppModo === "teste" && (bloqueado || desligado || !ultimoEstado?.agente)) {
      if (ppConectando) ppCancelar.click();
      ppStatus.hidden = true;
    }
  }
  organizarTeste = teste => {
    if (teste) {
      testeChrome.after(ppCancelar);
      ppCancelar.after(ppStatus);
    } else {
      ppAbrir.after(ppCancelar);
      ppCancelar.after(ppStatus);
    }
  };
`;
