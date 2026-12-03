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

Nada mais foi alterado: a conexão local, o pareamento com código de seis dígitos, o relay do
`chrome.debugger`, os grupos de abas e o motor de comandos são os do original.

## Como o TCF usa

`ChatGPT → relay do TCF → agente → este componente → extensão → Chrome`, e a resposta volta
pelo mesmo caminho.

- O agente (`apps/agent/navegador.mjs`) inicia `servidor/index.js` como processo filho e fala MCP
  por stdio; esse processo sobe um daemon local.
- O daemon e a extensão conversam só por `127.0.0.1`. Nenhuma aba, cookie ou página vai para o
  servidor do TCF por este caminho: volta apenas o texto que cada comando imprime.
- Na primeira vez, o usuário clica em **Permitir** na extensão depois de conferir o código de seis
  dígitos, que é o mesmo que a resposta da ferramenta informa.
- O estado fica em `~/.local/state/tcf-cloud-desktop/navegador` (pasta interna, recusada pelas
  ferramentas de arquivo).

## Compilar e provar

```sh
scripts/build-navegador.sh          # gera dist/navegador (precisa de Node 24 só para compilar)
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
