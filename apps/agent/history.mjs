// Registros locais do agente. O histórico guarda só metadados (nunca conteúdo) e
// mascara as credenciais reconhecíveis na linha de comando (melhor esforço: um
// segredo sem formato conhecido pode passar); a recuperação guarda a versão
// anterior de arquivos alterados.
import { randomBytes } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { sistema } from "./sistema/index.mjs";

const MiB = 1024 * 1024;

function serial() {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => {});
    return run;
  };
}

// Names that make the value next to them a credential (variables, options, JSON keys, query strings).
const SECRET_NAME =
  /pass(?:word|wd|phrase)?|pwd|senha|token|secret|segredo|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth|cookie|session/i;
// Every pattern has bounded repetition or a fixed prefix, so masking stays linear (no ReDoS).
const SECRET_PATTERNS = [
  // -----BEGIN ... PRIVATE KEY----- blocks pasted into a command.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, "-----BEGIN PRIVATE KEY-----***"],
  // scheme://user:password@host (git, http, postgres, redis, amqp…).
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@'"]{1,256}:)[^\s@/'"]{1,512}@/gi, "$1***@"],
  // Headers that carry credentials: mask up to the closing quote or end of line.
  [
    /\b((?:proxy-)?authorization|cookie|set-cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|private-token|x-csrf-token|x-amz-security-token)(\s*:\s*)[^"'\n]*/gi,
    "$1$2***",
  ],
  [/\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1$2***"],
  // curl -u user:password, --user=user:password, --proxy-user user:password.
  [/(^|\s)(-u\s*|--(?:proxy-)?user(?:=|\s+))(["']?)([^\s:"'%]{1,256}):([^\s"']{1,512})/g, "$1$2$3$4:***"],
  // smbclient -U user%password.
  [/(^|\s)(-U\s*|--user(?:=|\s+))(["']?)([^\s%"']{1,256})%([^\s"']{1,512})/g, "$1$2$3$4%***"],
  // Long options named after a secret: --password X, --api-key=X, --client-secret X.
  [
    /(^|\s)(--[a-z0-9-]{0,40}?(?:pass(?:word|wd|phrase)?|pwd|token|secret|api-?key|apikey|credential|auth)[a-z0-9-]{0,40})(=|\s+)("[^"]*"|'[^']*'|[^\s"']+)/gi,
    "$1$2$3***",
  ],
  // Well-known token formats anywhere in the text.
  [/\b((?:sk|rk)_(?:live|test)_)[A-Za-z0-9]{4,}/g, "$1***"],
  [/\b(whsec_|github_pat_|gh[pousr]_|glpat-|npm_|xox[abposr]-|sk-(?:proj-|ant-)?)[A-Za-z0-9_-]{8,}/g, "$1***"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "$1***"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "AIza***"],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "eyJ***"],
];
// Tools whose -p takes the password (mysql -pSENHA, sshpass -p SENHA).
const PASSWORD_P =
  /(^|[\s;&|(])((?:[\w.-]{0,64}\/)?(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlcheck|mysqlshow|mariadb|mariadb-dump|mariadb-admin|sshpass)\b[^;&|\n]*?\s-p)(\s*)([^\s;&|]+)/g;

// name=value / name: value where the name looks like a secret (PGPASSWORD=, ?access_token=, "token": …).
function maskAssignments(text) {
  const pattern = /([A-Za-z_][\w.-]{0,63})(["']?\s*(?:=|:(?!\/\/))\s*)("[^"]*"|'[^']*'|[^\s"'&;|,?]+)/g;
  let out = "",
    last = 0,
    match;
  while ((match = pattern.exec(text))) {
    const [whole, name, separator, value] = match;
    if (SECRET_NAME.test(name) && !value.replace(/^["']/, "").startsWith("***")) {
      out += text.slice(last, match.index) + name + separator + "***";
      last = match.index + whole.length;
    } else {
      // Not a secret: look again inside the value (a=1?token=x).
      pattern.lastIndex = match.index + name.length + separator.length;
    }
  }
  return out + text.slice(last);
}

/** Masks credentials in a command line before it goes to the local history. */
export function redact(text) {
  // Only the first characters are ever kept, so bound the work up front.
  let value = String(text).slice(0, 4000);
  for (const [pattern, replacement] of SECRET_PATTERNS) value = value.replace(pattern, replacement);
  value = value.replace(PASSWORD_P, (match, lead, head, gap, secret) =>
    secret.startsWith("***") ? match : lead + head + gap + "***",
  );
  return maskAssignments(value);
}

export const truncate = (text, size = 200) => {
  const chars = [...String(text)];
  return chars.length > size ? chars.slice(0, size - 1).join("") + "…" : chars.join("");
};

export function createHistory(file, { maxBytes = MiB } = {}) {
  const queue = serial();
  return {
    append(entry) {
      return queue(async () => {
        const line = JSON.stringify(entry) + "\n";
        let size = 0;
        try {
          size = (await stat(file)).size;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes)
          await rename(file, file + ".1");
        await appendFile(file, line, { mode: 0o600 });
      });
    },
  };
}

let sequence = 0;
export function copyName(path, camada = sistema) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const flat = camada.nomeDaCopia(path);
  const prefix =
    stamp + "-" + String(++sequence % 1e6).padStart(6, "0") + "-" + randomBytes(2).toString("hex") + "__";
  let tail = flat;
  while (Buffer.byteLength(prefix + tail) > 240) tail = tail.slice(1);
  return prefix + tail;
}

export function createRecovery(
  dir,
  { maxFiles = 200, maxBytes = 200 * MiB, maxFileBytes = 5 * MiB, sistema: camada = sistema } = {},
) {
  const queue = serial();
  async function prune() {
    const names = (await readdir(dir)).sort();
    const sizes = await Promise.all(
      names.map((name) => stat(join(dir, name)).then((s) => s.size, () => 0)),
    );
    let total = sizes.reduce((sum, size) => sum + size, 0);
    let count = names.length;
    for (let i = 0; i < names.length && (count > maxFiles || total > maxBytes); i++) {
      await unlink(join(dir, names[i])).catch(() => {});
      count--;
      total -= sizes[i];
    }
  }
  return {
    dir,
    /** Saves the previous bytes of `path`; returns the copy's path, or null when too large. */
    save(path, data) {
      if (data.byteLength > maxFileBytes) return Promise.resolve(null);
      return queue(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700);
        const target = join(dir, copyName(path, camada));
        await writeFile(target, data, { flag: "wx", mode: 0o600 });
        await prune();
        return target;
      });
    },
  };
}
