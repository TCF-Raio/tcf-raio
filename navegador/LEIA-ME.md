# Componente de navegador do TCF Raio

É opcional. O plugin oficial de arquivos funciona sem esta extensão.
Para integrações que autorizam o navegador, permite controlar o Chrome em abas próprias com cursor visível,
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
  local, portas 19710–19712 e, no Windows, até 19721. Pasta de estado própria. A extensão do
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
- **Identificação no Windows (candidata 0.4.31 com extensão 2.3.1).** O agente busca a
  primeira porta livre de 19710 a 19721. O navegador próprio recebe a pista em
  `tcf-programa.json`. A loja consulta `br.com.tcfraio.navegador` após a permissão opcional
  `nativeMessaging`. O auxiliar lê o estado local e só responde com a porta ou a chave
  pública. Uma pista ausente ou desatualizada não impede a busca limitada.
- **Primeiro vínculo no Windows.** A extensão verifica a assinatura específica do Windows e a chave esperada.
  Confira os seis dígitos exibidos no aplicativo e na extensão antes de clicar em **Sim, é o meu computador**.
  Essa conferência da extensão é separada da comparação dos quatro dígitos para vincular o computador à conta.
  A cada reconexão, o agente verifica o usuário e a sessão novamente.
- **Acesso temporário na referência Windows 0.4.42.** Depois de confirmar manualmente
  o pareamento, o programa pode ler e clicar em `https://chatgpt.com` por até 20 minutos
  nas abas novas que ele mesmo abrir. Isso pode incluir conversas e o texto digitado.
  A permissão temporária respeita bloqueios e não se estende às abas que já estavam abertas.
  **Encerrar agora** termina essa autorização temporária. **Parar** suspende novos pedidos.
  As permissões permanentes, inclusive **Todos os sites**, devem ser revistas separadamente.
- **«Todos os sites» (opcional).** A extensão pede confirmação em dois passos.
  Essa escolha só vale para sites da internet e preserva as recusas anteriores.
  Endereços deste computador e da rede interna continuam exigindo permissão.
  Se um site se conectar a um desses endereços, a extensão solta a aba ao detectar a conexão.
- **A mensagem seguinte continua na mesma aba (componente 2.5.1, 09/12/2026, desenho menor):** o
  programa manda ao componente uma chave por vínculo (`TCF_NAVEGADOR_CONTINUIDADE`, serviço + aparelho;
  vínculo novo = chave nova). Para cada chave o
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
- No Windows o primeiro vínculo exige a conferência dos seis dígitos. O auxiliar da
  loja só localiza e identifica o agente. O arquivo do navegador próprio também exige
  prova de abertura. Sem prova suficiente, reconecte ou atualize o programa e a extensão.
- O estado fica em `%LOCALAPPDATA%\TCF Raio\estado\navegador` no Windows e em
  `~/.local/state/tcf-cloud-desktop/navegador` no Linux. Nunca distribua o estado local.

## Compilar e conferir o resultado

Use uma cópia descartável do repositório, com Git, Node.js 24, pnpm, zip e acesso à rede.
Se o Node.js 24 estiver fora do NVM, defina `NODE24` com o caminho da pasta `bin` dessa versão.
O [script de compilação](../scripts/build-navegador.sh) recria a pasta de fontes e substitui a saída.
Mantenha o trabalho em andamento fora dessas pastas. Execute na raiz da cópia.

```sh
npm ci &&
  bash scripts/build-navegador.sh &&
  test -s dist/navegador/extensao/manifest.json &&
  test -s dist/navegador/servidor/index.js &&
  test -s dist/navegador/tcf-raio-navegador-loja.zip
```

Essas verificações confirmam a presença do manifesto da extensão desktop, do servidor e do ZIP da loja.
Para testar a comunicação com o navegador, siga o [ensaio de conexão](#ensaio-de-conexão-da-candidata).

## Limites conhecidos

- Só navegadores Chromium (Chrome, Edge, Brave). O Firefox não tem a API `debugger`.
- A foto da tela (`screenshot`) de uma aba em segundo plano pode passar do limite de 5 s do motor
  quando outra aba está na frente; cliques, digitação e leitura não dependem disso.
- Download iniciado por um site é salvo pelo próprio Chrome na pasta de downloads dele; a extensão
  não consegue bloqueá-lo, e as regras de arquivos do TCF não o alcançam.
- No Windows, se a política da empresa bloquear o auxiliar, a extensão da loja permanece
  desconectada. Solicite a revisão da política ao administrador. A versão 2.3.1 requer o
  agente atualizado com prova de sessão.
- A aba de trabalho não volta quando o Chrome a descarregou para poupar memória e ela ainda está
  descarregada no momento da mensagem (a extensão não a informa), nem depois de reiniciar o Chrome (o
  grupo restaurado vira grupo comum e a próxima aba do agente cria outro grupo). As duas só a extensão
  resolveria; nesses casos a mensagem abre uma aba nova, como antes.

## Como o `tcf.patch` é gerado

Na raiz do repositório, defina `CLONE` com o caminho do clone do componente, `BASE` com o commit de `ORIGEM` e `TOPO` com o commit final. O comando substitui `navegador/tcf.patch`. Guarde as alterações locais antes de gerar o patch.

```sh
git -C "${CLONE:?}" diff --binary "${BASE:?}" "${TOPO:?}" -- . \
  ':!RELATORIO-*' ':!TESTES-*' ':!custo.log' ':!.serena' > navegador/tcf.patch
```

08/12/2026: topo `2834c8fd2d9a1c4344df53dc88918abe77bdef0e` (ramo `ligacao-nativa-227`, extensão 2.2.7).
09/12/2026: topo `c738567` (ramo `janela2-daemon`, sobre `8a566c9` = o mesmo componente da 0.4.16 com
a extensão 2.2.7 da loja; só `packages/mcp` muda, componente 2.5.1). Antes deste, o `tcf.patch` da 0.4.16
correspondia a `8a566c9` (o texto de 08/12 acima cita o topo anterior).

## Manutenção da descoberta no Windows

O contrato de portas fica em `packages/protocol/src/index.ts` no patch. Mantenha o intervalo
sincronizado com a validação de portas em `apps/agent/navegador-nativo.mjs` e
`apps/agent/sistema/perfil-navegador.mjs`. O registro local por usuário pode ficar obsoleto.
A assinatura da sessão, o SID e a conexão TCP sempre prevalecem.

O verificador em `windows-peer.ts` mantém um PowerShell sem perfil por até 30 s ocioso.
Cada pedido identifica um socket e confere o PID na ponta inversa antes e depois da consulta
do SID e da sessão. Há até 16 pedidos pendentes. O excesso é recusado. Um prazo de 8 s
vencido ou uma resposta inválida encerra o processo e recusa a fila restante.
A próxima tentativa inicia outro processo. Não há cache de autorização.

Para reproduzir, use um clone descartável no commit de `ORIGEM`. Aplique o patch e rode
`pnpm install --frozen-lockfile`, `pnpm typecheck` e os testes de descoberta e do relay.
Ao atualizar o patch, inclua módulos novos no índice descartável e use `git diff --cached --binary HEAD`.
Valide com `scripts/build-navegador.sh` em diretório próprio do script. Confira os dois
manifestos e a ausência de arquivos locais no ZIP. Não aponte o script para uma árvore de trabalho.

### Ensaio de conexão da candidata

Com Node 24 e Chromium do Playwright no Linux, rode `pnpm smoke` na cópia
do motor com o patch aplicado. O perfil é descartável e o acesso de rede é
restrito ao teste. A porta legada está desativada. Uma resposta de protocolo
incompatível deve ser recusada antes do WebSocket. O daemon atual deve chegar
à confirmação, com comando bloqueado. Exija saída zero e PASS. Esse ensaio
termina antes do clique humano. O ensaio original `smoke:upstream` da extensão
pressupõe servidor 0.1.x e telas do projeto de origem. Não valida o TCF.
Na VM valide em separado as duas variantes, a permissão local na loja e a
recuperação do agente após saturação, sem reaproveitar prova entre conexões.
