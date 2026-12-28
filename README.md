<div align="center">

<a href="https://tcfraio.com.br"><img src="docs/img/capa.png" alt="TCF Raio. Peça no ChatGPT. Ele faz no seu computador." width="100%"></a>

<br>

**Português** · [English](README.en.md)

<br><br>

<a href="#-instalar"><img src="docs/img/bt-instalar.svg" alt="Instalar agora" height="44"></a>&nbsp;
<a href="#-o-que-você-pode-pedir"><img src="docs/img/bt-usar.svg" alt="O que pedir" height="44"></a>&nbsp;
<a href="#-você-no-controle"><img src="docs/img/bt-controle.svg" alt="Você no controle" height="44"></a>&nbsp;
<a href="https://tcfraio.com.br"><img src="docs/img/bt-site.svg" alt="tcfraio.com.br" height="44"></a>

<br><br>

<img src="docs/img/como.svg" alt="Como funciona: você pede no ChatGPT, o TCF Raio faz no seu computador e você fica no controle." width="100%">

</div>

O **TCF Raio** liga a conversa comum do ChatGPT ao seu computador. Você pede no ChatGPT e ele organiza
arquivos, programa, roda comandos e usa o navegador na sua máquina, com a sua permissão.

## Windows

[Baixar para Windows](https://tcfraio.com.br/instalar.html#windows) · [SHA-256 do instalador atual](https://tcfraio.com.br/download/TCF-Raio-Instalar.exe.sha256)

Antes de abrir o arquivo, compare o SHA-256 do EXE com o publicado para a versão baixada.
Se os valores forem diferentes, não execute o arquivo.

### Cliente Windows 0.4.42 neste repositório

O site pode oferecer uma versão mais recente. As instruções a seguir descrevem a 0.4.42.

Confira o [código do programa](apps/agent/agent.mjs), a [janela do aplicativo](apps/agent/janela-vidro/), o [instalador](scripts/windows/instalador-exe/) e o [componente do navegador](navegador/). O código do cliente é público sob a [Elastic License 2.0](LICENSE). Os componentes de terceiros mantêm suas licenças.

Depois de instalar no Windows, use a aba **Instalar o TCF Raio** no navegador em que você entrou. Se o aplicativo estiver na frente, clique em **Vincular este computador** no aplicativo. Se a aba do Chrome não avançar sozinha, clique em **Continuar neste navegador** na aba de instalação. Compare a marca nas duas janelas antes de enviar o pedido. Só permita o vínculo se a conta, o computador e os quatro dígitos coincidirem. Se começou no ChatGPT, volte à aba original de autorização para conferir o acesso aos arquivos.

<details>
<summary>Como conferir o instalador 0.4.42</summary>

O instalador 0.4.42 não tem assinatura digital. O [SHA-256 do instalador 0.4.42](https://tcfraio.com.br/download/TCF-Raio-Instalar-0.4.42.exe.sha256) vale somente para esse EXE.

`5031527428b621b2c59da9ccd972a205898fe3b1e2f18751c121fbb09b0019de`

O [pacote 0.4.42](https://tcfraio.com.br/download/tcf-raio-windows-0.4.42.zip) está incorporado no executável. Seu SHA-256 é `1a63f55efe6eee4a58456b8bebc88545c9f728050903656a6d2a91315bc84ef3`.

O [build do navegador](scripts/build-navegador.sh) usa a origem fixada e o patch da pasta `navegador`. O [build do cliente](scripts/build-agent-windows.sh) empacota o programa com Node.js 22.23.2 x64 e a extensão 2.3.1.53909. O [build do instalador](scripts/build-instalador-exe.sh) incorpora o ZIP. As datas dos arquivos e os nomes dos diretórios de compilação podem mudar o hash de um ZIP recriado. O número 0.4.42 identifica a distribuição **Windows**.

</details>

## ⚡ Instalar

Os scripts deste repositório atendem **Linux amd64** (Ubuntu, Debian e derivados) e **Windows 10/11 x64**.
Instala só no seu usuário, sem senha de administrador.

**🐧 Linux** — abra o Terminal (`Ctrl` + `Alt` + `T`) e cole:

```bash
curl -fsSL https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.sh | bash
```

**🪟 Windows** — clique em Iniciar, digite `powershell`, aperte Enter e cole:

```powershell
irm https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.ps1 | iex
```

Não use «Executar como administrador». Você também pode usar o [instalador do Windows](https://tcfraio.com.br/instalar.html#windows).

<details>
<summary><b>O que o instalador faz</b></summary>

<br>

1. Baixa o pacote do TCF Raio de `tcfraio.com.br`.
2. Confere o `sha256` do pacote antes de abrir qualquer arquivo.
3. Instala o TCF Raio na pasta do seu usuário.
4. Vincule seu computador no TCF Raio. Só confirme se a conta, o computador e os quatro dígitos coincidirem.

Os mesmos comandos também existem no site (`https://tcfraio.com.br/instalar.sh` e
`https://tcfraio.com.br/instalar.ps1`).

</details>

<div align="center">

<br>

<img src="docs/img/comecar.svg" alt="Instale o cliente, confira os quatro dígitos do vínculo e autorize o plugin oficial." width="100%">

</div>

## 🔌 Conectar ao ChatGPT

1. Depois de vincular o computador, escolha as pastas e as permissões no TCF Raio.
2. Se começou pelo ChatGPT, volte à aba de autorização e atualize a lista de computadores.
   Se começou pelo site, abra o [plugin oficial TCF Raio](https://chatgpt.com/plugins/plugin_asdk_app_6b16a9c5863c8191b183d14d44c2154a) no perfil e no espaço de trabalho corretos.
3. Confira o raio amarelo, a conta e o computador. Revise o acesso solicitado antes de autorizar.
   Para apenas consultar arquivos, escolha **Somente leitura**.
4. Na ficha do plugin, clique em **Testar no chat**. No aplicativo, use **Preparar teste de leitura**
   e envie o pedido indicado no chat com o plugin oficial. Aguarde a confirmação no computador.

Conceda acesso apenas às pastas necessárias. O acesso aos arquivos funciona sem a extensão. Para usar o navegador, confira se a ferramenta está disponível na conexão escolhida e se o aplicativo e a extensão estão conectados.

## 💬 O que você pode pedir

<div align="center">

<img src="docs/img/pedir.svg" alt="Exemplos de pedidos: arquivos, programar, terminal e navegador." width="100%">

</div>

Na conversa, o TCF Raio mostra cada passo que faz. O computador precisa estar ligado e com internet;
quando ele volta, o TCF Raio reconecta sozinho.

## 🛡️ Você no controle

<div align="center">

<img src="docs/img/controle.svg" alt="Você no controle: pastas, terminal, navegador e revogar o computador." width="100%">

</div>

- O programa roda só com as permissões do seu usuário e recusa janela de administrador.
- **Arquivos.** No cliente desta revisão, restringir as pastas ou escolher **Somente leitura** desativa o terminal. O navegador tem uma permissão própria. O Chrome ainda pode salvar downloads.
- **Navegador.** Confira as abas do grupo «⚡ TCF Raio» e as permissões salvas. No Windows, se a extensão pedir os seis dígitos, confira se coincidem com os do aplicativo.
- **Acesso temporário na referência 0.4.42.** Após a confirmação manual da extensão, o TCF Raio pode ler e clicar em `https://chatgpt.com` nas novas abas que ele abrir por até 20 minutos, sem outra pergunta. Isso pode incluir conversas e o que você digitar. **Encerrar agora** termina essa janela. Confira também o acesso a **Todos os sites** no [guia do navegador](navegador/LEIA-ME.md).
- Quando ele edita ou substitui um arquivo de até 5 MB, a versão anterior fica guardada no seu computador. Arquivo apagado por comando não volta: tenha cópia de segurança ou use Somente leitura.
- Achou uma falha? Veja [SECURITY.md](SECURITY.md).

## 📦 O que tem aqui

<div align="center">

<img src="docs/img/onde.svg" alt="O que roda onde: o ChatGPT, o serviço do TCF Raio (fechado) e o seu computador (código neste repositório)." width="100%">

</div>

| Pasta | O que é |
|---|---|
| [`apps/agent/`](apps/agent) | O programa que roda no seu computador (Node.js): arquivos, terminal, permissões, janela de configurações |
| [`packages/protocol/`](packages/protocol) | A lista de ferramentas que o ChatGPT enxerga e os limites de cada uma |
| [`navegador/`](navegador) | A extensão «TCF Raio Navegador»: origem (Browser MCP, Apache-2.0) e as mudanças do TCF em `tcf.patch` |
| [`scripts/`](scripts) | Como os pacotes de Linux e Windows são montados, e os instaladores |
| [`instalar.sh`](instalar.sh), [`instalar.ps1`](instalar.ps1) | Os comandos de instalação acima |

**O que não está aqui:** o serviço do TCF Raio (site, contas, cobrança e o servidor que entrega os
pedidos do ChatGPT ao seu computador) é fechado. Ele não roda na sua máquina.

## 🧹 Desinstalar

Primeiro, revogue o computador no painel do site.

**Linux** (sem sudo):

```bash
curl -fsSL https://tcfraio.com.br/download/install-user.sh | bash -s -- --desinstalar
```

**Windows** (no PowerShell):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\TCF Raio\desinstalar.ps1"
```

Isso para o programa e apaga o programa, os atalhos e a pasta de estado (vínculo, histórico e cópias
de recuperação dos seus arquivos). A extensão do Chrome sai em `chrome://extensions` › Remover.

## ❓ Dúvidas comuns

<details>
<summary><b>Como saber se posso usar o plugin nesta conta?</b></summary>
<br>
Abra o plugin na conta e no espaço de trabalho que pretende usar. Confira se a conexão está disponível e quais ferramentas aparecem. Os limites do ChatGPT dependem da sua conta.
</details>

<details>
<summary><b>Quanto custa?</b></summary>
<br>
Consulte os planos e as condições vigentes em <a href="https://tcfraio.com.br">tcfraio.com.br</a>. Confira a franquia disponível no painel da sua conta.
</details>

<details>
<summary><b>Funciona no Mac?</b></summary>
<br>
Há uma [versão de teste para Mac](https://tcfraio.com.br/instalar.html#mac) com macOS 12 ou mais novo.
</details>

<details>
<summary><b>Como paro tudo agora?</b></summary>
<br>
Para bloquear novos pedidos no navegador, use <b>Parar</b> na extensão. Para revogar o acesso ao computador, selecione o aparelho no painel do site e clique em <b>Revogar aparelho</b>. Ações já enviadas podem ter efeito.
</details>

<details>
<summary><b>O TCF Raio é da OpenAI?</b></summary>
<br>
Não. É um serviço independente, feito no Brasil. ChatGPT é marca da OpenAI.
</details>

Precisa de ajuda? Veja o [Suporte](https://tcfraio.com.br/suporte.html) ou escreva para **suporte@tcfraio.com.br**.

## 📄 Licença

[Elastic License 2.0](LICENSE). Em resumo: você pode ler, usar, copiar e modificar este código. Não
pode oferecê-lo a terceiros como um serviço hospedado, nem remover os avisos de licença e de autoria.
O texto da licença é o que vale.

O componente de navegador deriva do Browser MCP (Apache-2.0); a licença original está em
`navegador/LICENSE`. Veja também [NOTICE](NOTICE).

<div align="center">

<br>

<a href="https://tcfraio.com.br"><img src="docs/img/rodape.svg" alt="TCF Raio · tcfraio.com.br" width="100%"></a>

</div>
