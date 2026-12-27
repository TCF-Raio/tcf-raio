<div align="center">

<a href="https://tcfraio.com.br"><img src="docs/img/cover-en.png" alt="TCF Raio. Ask in ChatGPT. It gets done on your computer." width="100%"></a>

<br>

**English** · [Português](README.md)

</div>

**TCF Raio** connects your regular ChatGPT chat to your own computer. You ask in ChatGPT and it
organizes files, writes code, runs terminal commands and uses the browser on your machine, with
your permission.

It is a **remote MCP server** (Streamable HTTP, OAuth sign-in) plus a small program that runs on
your computer. This repository contains the [Windows 0.4.42 client](apps/agent/agent.mjs), the [installer](scripts/windows/instalador-exe/) and the [browser component](navegador/). The client source is available under the [Elastic License 2.0](LICENSE). Third-party components retain their own licenses.

After installing on Windows, use the **Instalar o TCF Raio** tab in the same browser where you signed in. If the app is in front, click **Vincular este computador** in the app. If Chrome does not advance automatically, click **Continuar neste navegador** in the installation tab. Compare the markers in both windows before sending the request. Approve only if the account, computer and four digits match. If you started in ChatGPT, return to the original authorization tab to review file access.

[Download for Windows](https://tcfraio.com.br/instalar.html#windows) · [Installer SHA-256](https://tcfraio.com.br/download/TCF-Raio-Instalar-0.4.42.exe.sha256)

The Windows 0.4.42 installer is unsigned. Its SHA-256 is `5031527428b621b2c59da9ccd972a205898fe3b1e2f18751c121fbb09b0019de`. If the checksum differs, do not run the file.

- Works with **ChatGPT free or paid**, in the normal chat (not Codex, so your Codex limit stays untouched).
- **Linux 64-bit** (Ubuntu, Debian and derivatives) and **Windows 10/11 64-bit**.
- Free to start, no credit card: 20,000 actions in the first month.

## ⚡ Install

Installs only for your user, no administrator password.

**🐧 Linux**: open the Terminal (`Ctrl` + `Alt` + `T`) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.sh | bash
```

**🪟 Windows**: click Start, type `powershell`, press Enter and paste:

```powershell
irm https://raw.githubusercontent.com/TCF-Raio/tcf-raio/main/instalar.ps1 | iex
```

Do not use «Run as administrator». Prefer a two-click installer? Use the
[website](https://tcfraio.com.br).

<details>
<summary><b>What the installer does</b></summary>

<br>

1. Downloads the TCF Raio package from `tcfraio.com.br`.
2. Checks the package `sha256` before opening any file.
3. Installs TCF Raio in your user folder.
4. Link your computer in TCF Raio. Confirm only if the account, computer and four digits match.

</details>

## 🔌 Connect it to ChatGPT

1. Install the program above and link your computer.
2. Open [chatgpt.com/plugins](https://chatgpt.com/plugins), click **Add** and add a custom MCP server with this URL:

```
https://relay.tcfraio.com.br/mcp
```

3. Create the plugin, continue to TCF Raio, pick your computer and click **Authorize**.
4. Open a chat and ask: «list the files in my Documents folder».

By default TCF Raio reaches the whole computer. To limit it, open the TCF Raio settings on your
computer and choose only some folders, read-only, with or without terminal and browser.

The step-by-step guide with pictures is at [tcfraio.com.br/conectar.html](https://tcfraio.com.br/conectar.html).

## 💬 What you can ask

| Area | Examples |
|---|---|
| 📁 Files | list, search, read, create, edit, move and delete files and folders |
| 💻 Terminal | run commands, start long-running processes, read their output and answer prompts |
| 🧑‍💻 Code | create and change projects, find symbols and references, check diagnostics |
| 🌐 Browser | open pages, click, type and read, in a Chrome tab group of its own |

In the chat, TCF Raio shows every step it takes. The computer needs to be on and online; when it
comes back, TCF Raio reconnects by itself.

## 🛡️ You stay in control

- The program runs only with your user's permissions and refuses administrator windows.
- You choose what ChatGPT can do (folders, read-only, terminal, browser) in the Settings window.
- The browser only acts on tabs in the «⚡ TCF Raio» group, asks for a 6-digit code the first time
  and for your permission on each new site.
- When it edits or replaces a file up to 5 MB, the previous version is kept on your computer. A
  file deleted by a command does not come back: keep backups or use read-only mode.
- **Revoke device** on the website panel cuts that computer's access immediately.
- Found a vulnerability? See [SECURITY.md](SECURITY.md).

## 📦 What is in here

| Folder | What it is |
|---|---|
| [`apps/agent/`](apps/agent) | The program that runs on your computer (Node.js): files, terminal, permissions, settings window |
| [`packages/protocol/`](packages/protocol) | The tool list ChatGPT sees and the limits of each tool |
| [`navegador/`](navegador) | The «TCF Raio Navegador» extension: upstream (Browser MCP, Apache-2.0) and TCF changes in `tcf.patch` |
| [`scripts/`](scripts) | How the Linux and Windows packages are built, and the installers |
| [`instalar.sh`](instalar.sh), [`instalar.ps1`](instalar.ps1) | The install commands above |

**Not in here:** the TCF Raio service (website, accounts, billing and the server that delivers
ChatGPT's requests to your computer) is closed source. It does not run on your machine.

## 🧹 Uninstall

First, revoke the computer on the website panel.

**Linux** (no sudo):

```bash
curl -fsSL https://tcfraio.com.br/download/install-user.sh | bash -s -- --desinstalar
```

**Windows** (in PowerShell):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\TCF Raio\desinstalar.ps1"
```

This stops and removes the program, its shortcuts and its state folder (link, history and recovery
copies of your files). Remove the Chrome extension at `chrome://extensions` › Remove.

## ❓ FAQ

**Does it work with free ChatGPT?** Yes, free or paid. It works in the regular ChatGPT chat, not in Codex.

**How much does it cost?** Free to start, no credit card: 20,000 actions in the first month. Plans at [tcfraio.com.br](https://tcfraio.com.br).

**Does it work on Mac?** A [test version for Mac](https://tcfraio.com.br/instalar.html#mac) is available for macOS 12 and later.

**Is TCF Raio made by OpenAI?** No. It is an independent service made in Brazil. ChatGPT is a trademark of OpenAI.

Need help? See [Support](https://tcfraio.com.br/suporte.html) or write to **suporte@tcfraio.com.br**.

## 📄 License

[Elastic License 2.0](LICENSE). In short: you may read, use, copy and modify this code. You may not
offer it to third parties as a hosted service, nor remove the license and authorship notices. The
license text is what counts.

The browser component derives from Browser MCP (Apache-2.0); its original license is in
`navegador/LICENSE`. See also [NOTICE](NOTICE).
