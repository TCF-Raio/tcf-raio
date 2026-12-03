# TCF Raio

O TCF Raio liga a conversa comum do ChatGPT ao seu computador. Você pede no ChatGPT e ele organiza
arquivos, programa, roda comandos e usa o navegador na sua máquina, com a sua permissão.

Este repositório traz **tudo o que roda no seu computador**: o programa, os instaladores e a
extensão do navegador. Assim você pode ler antes de instalar.

Site: https://tcfraio.com.br

## Instalar

Funciona em **Linux 64 bits** (Ubuntu, Debian e derivados) e em **Windows 10/11 64 bits**.
Instala só no seu usuário, sem senha de administrador.

**Linux** — abra o Terminal e cole:

```bash
curl -fsSL https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.sh | bash
```

**Windows** — abra o PowerShell (sem «Executar como administrador») e cole:

```powershell
irm https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.ps1 | iex
```

Os mesmos comandos também existem no site (`https://tcfraio.com.br/instalar.sh` e
`https://tcfraio.com.br/instalar.ps1`).

### O que o instalador faz

1. Baixa o pacote do TCF Raio de `tcfraio.com.br`.
2. Confere o `sha256` do pacote antes de abrir qualquer arquivo.
3. Instala na pasta do seu usuário e abre a janela do TCF Raio.
4. A janela pede para você ligar o computador à sua conta (e-mail e um código de 6 números, sem senha).

Depois disso, os «Primeiros passos» da janela ligam o TCF Raio ao seu ChatGPT.

## Desinstalar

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

## O que tem aqui

| Pasta | O que é |
|---|---|
| `apps/agent/` | O programa que roda no seu computador (Node.js): arquivos, terminal, permissões, janela de configurações |
| `packages/protocol/` | A lista de ferramentas que o ChatGPT enxerga e os limites de cada uma |
| `navegador/` | A extensão «TCF Raio Navegador»: origem (Browser MCP, Apache-2.0) e as mudanças do TCF em `tcf.patch` |
| `scripts/` | Como os pacotes de Linux e Windows são montados, e os instaladores |
| `instalar.sh`, `instalar.ps1` | Os comandos de instalação acima |

## O que não está aqui

O serviço do TCF Raio (site, contas, cobrança e o servidor que entrega os pedidos do ChatGPT ao seu
computador) é fechado. Ele não roda na sua máquina.

## Segurança

- O programa roda só com as permissões do seu usuário e recusa janela de administrador.
- Você escolhe o que o ChatGPT pode fazer: pastas, terminal e navegador, na janela de Configurações.
- O navegador só age nas abas do grupo «⚡ TCF Raio», pede um código de 6 números na primeira vez e a sua permissão em cada site novo.
- Achou uma falha? Veja [SECURITY.md](SECURITY.md).

## Licença

[Elastic License 2.0](LICENSE). Em resumo: você pode ler, usar, copiar e modificar este código. Não
pode oferecê-lo a terceiros como um serviço hospedado, nem remover os avisos de licença e de autoria.
O texto da licença é o que vale.

O componente de navegador deriva do Browser MCP (Apache-2.0); a licença original está em
`navegador/LICENSE`. Veja também [NOTICE](NOTICE).
