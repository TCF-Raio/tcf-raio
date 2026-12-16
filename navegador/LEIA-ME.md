# Componente de navegador do TCF Raio

Dá ao ChatGPT, pelo TCF Raio, o controle do Chrome do usuário em abas próprias: cursor visível,
cliques, digitação, rolagem, grupo de abas «TCF Raio», parar e retomar pela extensão.

## De onde vem

É uma versão modificada do **Browser MCP** (https://github.com/BrowserMCP/mcp), licença
**Apache-2.0** (cópia em `LICENSE`), no commit fixado em `ORIGEM`. O código original não fica
neste repositório: `scripts/build-navegador.sh` baixa aquele commit, aplica `tcf.patch` e compila.

Este componente **não é o Browser MCP oficial nem é endossado por ele**. Tem nome, ícone,
identificador de extensão e portas próprios, para as duas coisas conviverem na mesma máquina.

## O que o TCF mudou (`tcf.patch`)

- **Nome e marca:** extensão «TCF Raio Navegador», logo do TCF, cursor amarelo com o rótulo
  «TCF Raio», janela da extensão em português.
- **Identidade própria:** chave pública e ID de extensão do TCF; produto `tcfraio` no protocolo
  local; portas 19710–19712 (o original usa 9010–9012); pasta de estado própria. A extensão do
  TCF só fala com o TCF, e a do Browser MCP não conecta no TCF.
- **Sem a sondagem da porta antiga (9009)** do Browser MCP 0.1.x, que o TCF nunca teve.
- **Regras de arquivos do TCF** (`packages/mcp/src/thin/files.ts`): `upload`, `download`, `pdf` e
  `screenshot --path` conferem, no caminho real, as pastas negadas, as pastas liberadas e o modo
  somente leitura que o agente passa em `TCF_NAVEGADOR_REGRAS`. «Nada liberado» é o campo
  explícito `tudoRecusado: true` (nunca `negados: ["/"]`, que no Windows seria só a unidade
  atual). Sem a variável, com JSON ilegível ou com algo que não seja um objeto, o componente
  recusa todo arquivo. O mesmo vale para `{}`, `negados` vazio ou de formato errado, um
  `permitidos` que não seja lista de caminhos absolutos, opções que não sejam booleanas e campos
  desconhecidos: tudo isso recusa todo arquivo (nos dois lados: o agente confere o objeto
  inteiro antes de mandar, e o componente confere de novo ao ler). O agente sempre manda a
  variável; sem política, manda `tudoRecusado`.
- **Arquivos locais nunca pelo navegador:** endereços `file://` são sempre recusados pela
  extensão, mesmo que o usuário ligue «Permitir acesso a URLs de arquivo» no Chrome, inclusive ao
  voltar e avançar no histórico. Arquivo é assunto das ferramentas de arquivo do agente, que
  seguem as permissões do computador.
- **Só as abas do grupo «TCF Raio»:** o original deixa o agente listar e assumir qualquer aba do
  usuário; aqui a extensão só informa e só deixa usar as abas que estão no grupo agora (as que o
  agente abre, as que elas abrem e as que o usuário arrasta para o grupo). A aba fixada sai do
  grupo e deixa de ser do agente; a que sai do grupo é solta na hora.
- **Só páginas da web:** além de `file://`, ficam de fora `data:`, `blob:`, `javascript:` e qualquer
  esquema que não seja http(s) (o original usa uma lista de proibidos; aqui a lista é do que pode).
- **Parar sobrevive ao reinício do navegador** (o original guarda a pausa só na sessão).
- **Sem cabeçalhos nem corpos de rede na conversa:** o comando `request` foi retirado (cookies,
  credenciais, tokens); `get value` recusa campo de senha.
- **Cada comando confere a página de agora e a que está carregando**, e a aba filha só entra no
  grupo se a de origem ainda estiver nele.
- **Acesso só a `http://*/*` e `https://*/*`** (o original pede `<all_urls>`).
- **Erro de anexar não cita extensões de fora da aba** (o original consulta os alvos do navegador inteiro).
- **Aviso de dados antes de Permitir** e botão «Instalar o TCF Raio» enquanto o programa não responde.
- **Licença e aviso de modificação dentro do pacote** (`LICENSE`, `AVISO.txt`).
- **Sessão encerrada para o lote:** quando o agente fecha o componente, o motor para o lote em
  andamento antes do passo seguinte e não abre nem usa mais abas.
- **Campo «rodou» na resposta** (`_meta["tcfraio/ran"]`), para o agente saber, sem depender do
  texto, se algum passo chegou a rodar (cobrança).
- **Mensagens para o modelo** sem citar o pacote `@browsermcp/mcp`: falam do TCF Raio e apontam a
  página de ajuda do TCF.
- **Ligação sem código pelo auxiliar nativo (2.2.7):** com a permissão `nativeMessaging`, a extensão
  da loja pergunta ao auxiliar `br.com.tcfraio.navegador` (registrado pelo instalador do TCF Raio,
  só esta extensão pode chamá-lo) a chave pública do componente deste computador. Igual à do
  servidor local já assinado: conecta sem código. Outra chave: a busca segue nas outras portas e,
  sem nenhuma igual, vale o código. O auxiliar não recebe nada além do pedido da chave.
  **Desligar** e **Ligar de novo** ficam em Configurações.
- **Permitir por código numa aba:** a reserva do código de seis dígitos abre como aba na janela do
  Chrome em uso (antes era uma janela pequena separada).
- **«Todos os sites» (opcional):** confirmação em dois passos na página da extensão; vale só para
  sites da internet; as negativas continuam valendo; endereços deste computador e da rede interna
  continuam perguntando, e um site que conecta num deles é solto na hora em que isso aparece. Os
  limites estão em `docs/NAVEGADOR.md`.
- **A mensagem seguinte continua na mesma aba (componente 2.5.1, 09/12/2026, desenho menor):** o
  programa manda ao componente uma chave por vínculo (`TCF_NAVEGADOR_CONTINUIDADE`, serviço + aparelho;
  vínculo novo = chave nova; o robô de configuração usa outro processo, sem chave). Para cada chave o
  daemon guarda a «aba de trabalho», em memória e em `continuidade.json` na pasta do componente (relido
  quando o daemon sobe). Regra única: toda chamada da chave TIRA o que estava guardado (memória e disco;
  se o disco não deixa, a chamada é recusada antes de qualquer passo) e só uma chamada que termina
  LIMPA grava de novo (sessão viva, nenhum passo falhou, nenhum passo deixado rodando ou ainda sem fim,
  nenhum diálogo aberto, e sem `browser use` apontando para outro navegador): em qualquer dúvida não
  sobra nada, e a próxima abre aba nova como antes. Quando a pessoa arrasta uma aba para o grupo, nada
  é retomado até a próxima chamada limpa. Uma
  sessão nova (o programa reinicia o processo do componente em vários casos) continua na aba de
  trabalho na primeira chamada admitida, só depois de conferir no estado de agora: a aba existe, está no
  grupo do app, não está fixada, o site está permitido (a extensão informa o endereço inteiro), o
  navegador está utilizável e ninguém mais está nela (outra sessão viva, passo, anexo, soltura); de outra
  execução do daemon, pelo ID do Chrome no mesmo perfil (resumo da identidade estável), mesma janela e
  mesmo site, e só se houver exatamente uma. `goto <url>`/`tab new <url>` com o endereço em que a aba
  ATUAL já está (pela própria página) ficam nela, sem recarregar; outra aba nunca é escolhida pelo
  endereço. Toda chamada de uma chave passa por uma fila só; a sessão encerrada passa a vez na hora.
  `tab close` continua só para o que a própria sessão abriu. Só `packages/mcp` muda: a extensão é a
  mesma.
- **Dois sabores no build:** o desktop (pacotes, com `key` e a ligação por arquivo do programa) e o
  da loja (`TCF_STORE_BUILD=1`, sem `key` e sem nada do programa).

Nada mais foi alterado: a conexão local assinada, o pareamento com código de seis dígitos (agora a
reserva), o relay do `chrome.debugger`, os grupos de abas e o motor de comandos são os do original.

## Como o TCF usa

`ChatGPT → relay do TCF → agente → este componente → extensão → Chrome`, e a resposta volta
pelo mesmo caminho.

- O agente (`apps/agent/navegador.mjs`) inicia `servidor/index.js` como processo filho e fala MCP
  por stdio; esse processo sobe um daemon local.
- O daemon e a extensão conversam só por `127.0.0.1`. Nenhuma aba, cookie ou página vai para o
  servidor do TCF por este caminho: volta apenas o texto que cada comando imprime.
- Na primeira vez, a extensão se liga sozinha: no navegador do TCF Raio pelo arquivo do programa,
  no Chrome do usuário pelo auxiliar nativo. Sem um deles, o usuário confere o código de seis
  dígitos (o mesmo que a resposta da ferramenta informa) e clica em **Permitir**.
- O estado fica em `~/.local/state/tcf-cloud-desktop/navegador` (pasta interna, recusada pelas
  ferramentas de arquivo).

## Compilar e provar

```sh
scripts/build-navegador.sh          # gera dist/navegador (Node 24 só para compilar): extensao/ (sabor
                                    # desktop) e tcf-raio-navegador-loja.zip (sabor loja)
TCF_NAVEGADOR_FONTE=dist/navegador-fonte \
TCF_PROVA_EXTENSAO=dist/navegador/extensao \
TCF_PROVA_SERVIDOR=dist/navegador/servidor/index.js \
  node scripts/prova-navegador.mjs  # prova de ponta a ponta num Chromium isolado
```

## Limites conhecidos

- Só navegadores Chromium (Chrome, Edge, Brave). O Firefox não tem a API `debugger`.
- A foto da tela (`screenshot`) de uma aba em segundo plano pode passar do limite de 5 s do motor
  quando outra aba está na frente; cliques, digitação e leitura não dependem disso.
- Download iniciado por um site é salvo pelo próprio Chrome na pasta de downloads dele; a extensão
  não consegue bloqueá-lo, e as regras de arquivos do TCF não o alcançam.
- A versão da extensão segue a numeração do original, para a compatibilidade entre extensão e
  daemon continuar valendo como lá.
- A ligação pelo auxiliar nativo não funciona com o Chrome em Flatpak ou Snap (a caixa de areia não
  executa programas de fora), nem quando uma política da empresa bloqueia auxiliares do usuário:
  nesses casos vale o código.
- A aba de trabalho não volta quando o Chrome a descarregou para poupar memória e ela ainda está
  descarregada no momento da mensagem (a extensão não a informa), nem depois de reiniciar o Chrome (o
  grupo restaurado vira grupo comum e a próxima aba do agente cria outro grupo). As duas só a extensão
  resolveria; nesses casos a mensagem abre uma aba nova, como antes.

## Como o `tcf.patch` é gerado

No clone de trabalho do componente (histórico que parte do commit de `ORIGEM`):

```sh
git -C <clone> diff --binary <commit de ORIGEM> <topo> -- . \
  ':!RELATORIO-*' ':!TESTES-*' ':!custo.log' ':!.serena' > navegador/tcf.patch
```

08/12/2026: topo `2834c8fd2d9a1c4344df53dc88918abe77bdef0e` (ramo `ligacao-nativa-227`, extensão 2.2.7).
09/12/2026: topo `c738567` (ramo `janela2-daemon`, sobre `8a566c9` = o mesmo componente da 0.4.16 com
a extensão 2.2.7 da loja; só `packages/mcp` muda, componente 2.5.1). Antes deste, o `tcf.patch` da 0.4.16
correspondia a `8a566c9` (o texto de 08/12 acima cita o topo anterior).
