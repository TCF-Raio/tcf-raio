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

## Windows

[Download for Windows](https://tcfraio.com.br/instalar.html#windows) · [Current installer SHA-256](https://tcfraio.com.br/download/TCF-Raio-Instalar.exe.sha256)

Before opening the EXE, compare its SHA-256 with the checksum published for the version you downloaded.
If the checksums differ, do not run the file.

### Windows 0.4.42 in this repository

The website may offer a newer version. The following steps describe 0.4.42.

After installing on Windows, use the **Instalar o TCF Raio** tab in the same browser where you signed in. If the app is in front, click **Vincular este computador** in the app. If Chrome does not advance automatically, click **Continuar neste navegador** in the installation tab. Compare the markers in both windows before sending the request. Approve only if the account, computer and four digits match. If you started in ChatGPT, return to the original authorization tab to review file access.

<details>
<summary>Verify the 0.4.42 installer</summary>

The Windows 0.4.42 installer is unsigned. The [0.4.42 installer SHA-256](https://tcfraio.com.br/download/TCF-Raio-Instalar-0.4.42.exe.sha256) applies only to that EXE.

`5031527428b621b2c59da9ccd972a205898fe3b1e2f18751c121fbb09b0019de`

</details>

## Requirements and availability

The installation scripts support **Linux amd64** (Ubuntu, Debian and derivatives) and **Windows 10/11 x64**.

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

## 🔌 Connect to ChatGPT

1. After linking your computer, select the folders and file permissions in TCF Raio.
2. If you started in ChatGPT, return to the authorization tab and refresh the computer list.
   If you started on the website, open the [official TCF Raio plugin](https://chatgpt.com/plugins/plugin_asdk_app_6b16a9c5863c8191b183d14d44c2154a) in the correct browser profile and workspace.
3. Check the yellow lightning bolt, account and computer. Review the requested access before authorizing.
   Choose **read-only** if you only want to view files.
4. On the plugin page, select **Testar no chat** (test in chat). In the desktop app, select **Preparar teste de leitura**
   (prepare a read test). Send the suggested request in chat using the official plugin and wait for confirmation on your computer.

Grant access only to the folders you need. File access works without the extension. To use the browser, check that your connection includes the browser tool and that the extension is connected to the desktop app.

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
- **Files.** In this revision, limiting access to specific folders or choosing **read-only** disables the terminal. Browser access has its own setting. Chrome can still save downloads.
- **Browser.** Check the tabs in the «⚡ TCF Raio» group and your saved site permissions. On Windows, if the extension asks you to confirm six digits, check that they match the desktop app.
- **Temporary access in version 0.4.42.** After you manually confirm the extension pairing, TCF Raio can read and click on `https://chatgpt.com` in new tabs it opens for up to 20 minutes without a second prompt. This can include conversations and what you type. **Encerrar agora** ends this temporary access. Review **Todos os sites** (all sites) separately in the [browser guide](navegador/LEIA-ME.md).
- When it edits or replaces a file up to 5 MB, the previous version is kept on your computer. A
  file deleted by a command does not come back: keep backups or use read-only mode.
- Choose **Parar** in the extension to stop new browser requests. Use **Revoke device** in the website dashboard to revoke computer access. Actions already sent may still take effect.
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

**Can I use the plugin with my account?** Open the plugin in your chosen account and workspace to check availability and the tools you can use. ChatGPT limits depend on your account.

**How much does it cost?** Check [current plans](https://tcfraio.com.br) and review the allowance in your account dashboard.

**Does it work on Mac?** A [test version for Mac](https://tcfraio.com.br/instalar.html#mac) is available for macOS 12 and later.

**Is TCF Raio made by OpenAI?** No. It is an independent service made in Brazil. ChatGPT is a trademark of OpenAI.

Need help? See [Support](https://tcfraio.com.br/suporte.html) or write to **suporte@tcfraio.com.br**.

## 📄 License

[Elastic License 2.0](LICENSE). In short: you may read, use, copy and modify this code. You may not
offer it to third parties as a hosted service, nor remove the license and authorship notices. The
license text is what counts.

The browser component derives from Browser MCP (Apache-2.0); its original license is in
`navegador/LICENSE`. See also [NOTICE](NOTICE).
