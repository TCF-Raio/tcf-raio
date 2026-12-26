// Transporte das rotinas Win32 de posicionamento e foco da 0.4.30.
// Não recebe comandos do terminal nem dados de autenticação.
import { execFile } from "node:child_process";

export function argumentosJanela(script) {
  return ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

export function consultaDeJanela(powershell) {
  return (script, args, { execFileImpl = execFile, env = process.env, timeout = 10_000, signal } = {}) =>
    new Promise((done, fail) => execFileImpl(powershell(env),
      ["-NoProfile", "-NonInteractive", "-Command", script, ...args],
      { windowsHide: true, timeout, maxBuffer: 1024 * 1024, encoding: "utf8", ...(signal ? {signal} : {}) },
      (error, stdout) => error ? fail(error) : done(String(stdout).trim())));
}
