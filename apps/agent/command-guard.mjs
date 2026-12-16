// Lista de bloqueio no estilo Desktop Commander. É uma proteção contra acidentes,
// não um isolamento: variáveis, scripts e programas podem executar qualquer coisa.
import { posix } from "node:path";

const BLOCKED = new Set([
  "sudo", "sudoedit", "su", "doas", "pkexec",
  "passwd", "chpasswd", "chsh", "visudo",
  "mke2fs", "mkswap", "fdisk", "sfdisk", "cfdisk", "gdisk", "sgdisk", "parted", "wipefs",
  "dd", "mount", "umount",
  "shutdown", "reboot", "halt", "poweroff", "init", "telinit",
  "iptables", "ip6tables", "iptables-restore", "ip6tables-restore", "nft",
  "useradd", "usermod", "userdel", "adduser", "deluser",
  "groupadd", "groupmod", "groupdel", "addgroup", "delgroup",
]);
const POWER = new Set([
  "poweroff", "reboot", "halt", "kexec", "soft-reboot", "suspend",
  "hibernate", "hybrid-sleep", "suspend-then-hibernate", "emergency", "rescue",
]);
const SHELLS = new Set(["bash", "sh", "dash", "zsh", "ksh", "mksh", "fish"]);
const KEYWORDS = new Set([
  "!", "{", "}", "then", "do", "else", "elif", "if", "while", "until",
  "time", "fi", "done", "esac", "coproc",
]);
// Wrappers that run another command; values list the options that take an argument.
const WRAPPERS = {
  env: ["-u", "--unset", "-C", "--chdir"],
  nohup: [],
  time: ["-f", "--format", "-o", "--output"],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid", "-u", "--uid"],
  exec: ["-a"],
  command: [],
  builtin: [],
  setsid: [],
  stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  timeout: ["-s", "--signal", "-k", "--kill-after"],
  xargs: ["-I", "-n", "-P", "-d", "-E", "-L", "-s", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--replace", "--max-lines", "--max-chars", "--eof"],
  watch: ["-n", "--interval"],
};
const PLACEHOLDER = "\u0000";

function matchClose(src, start, open, close) {
  // start points just after the opening character.
  let depth = 1;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      i = end === -1 ? src.length : end;
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") i++;
        i++;
      }
    } else if (c === open) {
      depth++;
    } else if (c === close && --depth === 0) {
      return i;
    }
  }
  return src.length;
}

function findBacktick(src, start) {
  for (let i = start; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === "`") return i;
  }
  return src.length;
}

// Splits a bash command line into simple-command segments (lists of words) and
// collects the text of every command substitution for a recursive check.
// Each segment also carries `sep` (the operator that ends it: ";", "&&", "||",
// "|", "&", "\n", "(", ")" or ""), `depth` (subshell nesting) and `redirects`
// (file names after <, > and >>).
export function lex(src) {
  const segments = [],
    nested = [];
  let words = [],
    redirects = [],
    word = null,
    redirect = false,
    heredocNext = null,
    heredocs = [],
    depth = 0;
  const pushWord = () => {
    if (word === null) return;
    if (heredocNext) {
      heredocs.push({ delim: word, strip: heredocNext.strip });
      heredocNext = null;
      redirect = false;
    } else if (redirect) {
      redirects.push(word);
      redirect = false;
    } else {
      words.push(word);
    }
    word = null;
  };
  const endSegment = (sep = "") => {
    pushWord();
    if (words.length || redirects.length) {
      words.sep = sep;
      words.depth = depth;
      words.redirects = redirects;
      segments.push(words);
    }
    words = [];
    redirects = [];
  };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "\\") {
      if (src[i + 1] !== "\n") word = (word ?? "") + (src[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      const stop = end === -1 ? n : end;
      word = (word ?? "") + src.slice(i + 1, stop);
      i = stop + 1;
      continue;
    }
    if (c === '"') {
      let s = word ?? "";
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < n && '"\\$`\n'.includes(src[i + 1])) {
          s += src[i + 1];
          i += 2;
        } else if (src[i] === "$" && src[i + 1] === "(") {
          const end = matchClose(src, i + 2, "(", ")");
          nested.push(src.slice(i + 2, end));
          s += PLACEHOLDER;
          i = end + 1;
        } else if (src[i] === "`") {
          const end = findBacktick(src, i + 1);
          nested.push(src.slice(i + 1, end));
          s += PLACEHOLDER;
          i = end + 1;
        } else {
          s += src[i++];
        }
      }
      word = s;
      i++;
      continue;
    }
    if ((c === "$" || c === "<" || c === ">") && src[i + 1] === "(") {
      // $( ), $(( )), <( ) and >( ): inspect the inner text as a command line.
      const end = matchClose(src, i + 2, "(", ")");
      nested.push(src.slice(i + 2, end));
      word = (word ?? "") + PLACEHOLDER;
      i = end + 1;
      continue;
    }
    if (c === "`") {
      const end = findBacktick(src, i + 1);
      nested.push(src.slice(i + 1, end));
      word = (word ?? "") + PLACEHOLDER;
      i = end + 1;
      continue;
    }
    if (c === "#" && word === null) {
      const end = src.indexOf("\n", i);
      i = end === -1 ? n : end;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      pushWord();
      i++;
      continue;
    }
    if (c === "&" && src[i + 1] === ">") {
      pushWord();
      i += src[i + 2] === ">" ? 3 : 2;
      redirect = true;
      continue;
    }
    if (c === "<" || c === ">") {
      if (word !== null && /^\d+$/.test(word)) word = null;
      else pushWord();
      if (src.startsWith("<<<", i)) {
        i += 3;
        redirect = true;
      } else if (src.startsWith("<<", i)) {
        i += 2;
        const strip = src[i] === "-";
        if (strip) i++;
        heredocNext = { strip };
      } else {
        i++;
        while (i < n && (src[i] === ">" || src[i] === "&" || src[i] === "|")) i++;
        redirect = true;
      }
      continue;
    }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      let sep = c;
      if ((c === "&" || c === "|" || c === ";") && src[i + 1] === c) sep = c + c;
      else if (c === "|" && src[i + 1] === "&") sep = "|&";
      endSegment(sep === ";;" ? ";" : sep === "|&" ? "|" : sep);
      i += sep.length;
      if (c === "(") depth++;
      else if (c === ")") depth = Math.max(0, depth - 1);
      if (c === "\n" && heredocs.length) {
        for (const doc of heredocs) {
          while (i < n) {
            const end = src.indexOf("\n", i);
            const line = src.slice(i, end === -1 ? n : end);
            i = end === -1 ? n : end + 1;
            if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) break;
          }
        }
        heredocs = [];
      }
      continue;
    }
    word = (word ?? "") + c;
    i++;
  }
  endSegment();
  return { segments, nested };
}

const base = (word) => {
  const clean = word.replace(/^\\+/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
};
const isAssignment = (word) => /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(word);

const expandHome = (word, home) =>
  word.replace(/^~(?=\/|$)/, home).replace(/^\$\{HOME\}|^\$HOME(?![A-Za-z0-9_])/, home);
const inside = (path, dir) => path === dir || path.startsWith(dir === "/" ? "/" : dir + "/");

// Absolute, normalized path of a word for a given cwd; null when it cannot be known
// (other variables, substitutions, ~user, or a relative path with an unknown cwd).
function resolveWord(word, cwd, home) {
  const value = expandHome(word, home);
  if (value.includes(PLACEHOLDER) || /[$`]/.test(value) || value.startsWith("~")) return null;
  if (value.startsWith("/")) return posix.resolve(value);
  return cwd === null ? null : posix.resolve(cwd, value);
}

// True when deleting `word` would wipe /, the home folder or a folder that contains it.
// "*", ".", "dir/*" and "dir/." count as the folder itself; relative paths use every
// cwd the segment may run in.
function dangerousTarget(word, ctx) {
  let value = word;
  for (;;) {
    const before = value;
    value = value.replace(/\/+$/, "");
    if (value === "*" || value === ".") break;
    value = value.replace(/\/(?:\*|\.)$/, "");
    if (value === before) break;
  }
  if (value === "") value = "/";
  if (value === "*") value = ".";
  return ctx.cwds.some((cwd) => {
    const path = resolveWord(value, cwd, ctx.home);
    return path !== null && (path === "/" || path === ctx.home || ctx.home.startsWith(path + "/"));
  });
}

// Protected folders (agent state, program) may appear as a path or inside a longer
// word (scripts, -c strings, --dir=...). Readable sub-folders (recovery copies) pass.
function protectedPath(path, ctx) {
  return ctx.protectedPaths.some((dir) => inside(path, dir)) && !ctx.readablePaths.some((dir) => inside(path, dir));
}

const GLOB = /[*?[]/;
const HOME_VARS = /\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g;
const unknownText = (text) => /[$`\u0000]/.test(text.replace(HOME_VARS, ""));

// One path component against a bash glob (*, ?, [...]); a leading dot must be explicit.
function componentMatcher(pattern) {
  if (!GLOB.test(pattern)) return (name) => name === pattern;
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 2);
      if (end === -1) {
        re += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, end).replace(/\\/g, "\\\\");
      if (body[0] === "!" || body[0] === "^") body = "^" + body.slice(1);
      re += "[" + body + "]";
      i = end;
    } else re += c.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  let regex;
  try {
    regex = new RegExp("^" + re + "$", "s");
  } catch {
    return () => true;
  }
  return (name) => !(name.startsWith(".") && !pattern.startsWith(".")) && regex.test(name);
}

const parts = (path) => path.split("/").filter(Boolean);

// A resolved glob that may name the protected folder or something inside it. Readable
// sub-folders pass only when the pattern names them literally.
function globProtected(pattern, ctx) {
  const p = parts(pattern);
  const matches = (dir) => {
    const d = parts(dir);
    return p.length >= d.length && d.every((name, i) => componentMatcher(p[i])(name));
  };
  const literally = (dir) => {
    const d = parts(dir);
    return p.length >= d.length && d.every((name, i) => p[i] === name);
  };
  return ctx.protectedPaths.some(matches) && !ctx.readablePaths.some(literally);
}

// A word that starts unknown ($VAR, $( ), `...`) may still reach a protected folder by
// its name ("$XDG_STATE_HOME"/tcf-cloud-desktop/...). Pure wildcards like $X/* pass.
function unknownPrefixProtected(word, ctx) {
  if (!unknownText(word)) return false;
  const pieces = word.split("/");
  for (let j = 1; j < pieces.length; j++) {
    const piece = pieces[j];
    if (!piece || !unknownText(pieces.slice(0, j).join("/"))) continue;
    if (GLOB.test(piece) && piece.replace(/\[[^\]]*\]|[*?]/g, "").length < 3) continue;
    const match = componentMatcher(piece);
    for (const dir of ctx.protectedPaths) {
      if (!match(posix.basename(dir))) continue;
      const rest = pieces.slice(j + 1).filter(Boolean);
      const readable = ctx.readablePaths.some((path) => {
        if (!inside(path, dir) || path === dir) return false;
        return parts(path.slice(dir.length)).every((name, i) => rest[i] === name) && !rest.includes("..");
      });
      if (!readable) return true;
    }
  }
  return false;
}

function touchesProtected(word, ctx) {
  if (!ctx.protectedPaths.length) return false;
  const candidates = [word];
  const eq = word.indexOf("=");
  if (eq > 0) candidates.push(word.slice(eq + 1));
  for (const candidate of candidates) {
    if (unknownPrefixProtected(candidate, ctx)) return true;
    for (const cwd of ctx.cwds) {
      const path = resolveWord(candidate, cwd, ctx.home);
      if (path === null) continue;
      if (GLOB.test(path) ? globProtected(path, ctx) : protectedPath(path, ctx)) return true;
    }
  }
  for (const { form, dir } of ctx.forms) {
    for (let at = word.indexOf(form); at !== -1; at = word.indexOf(form, at + 1)) {
      const after = word.slice(at + form.length);
      if (/^[\w.-]/.test(after)) continue; // another name, e.g. tcf-cloud-desktop-backup
      const readable = ctx.readablePaths.some((path) => {
        if (!inside(path, dir) || path === dir) return false;
        const suffix = path.slice(dir.length);
        return after.startsWith(suffix) && !/^[\w.-]/.test(after.slice(suffix.length)) && !after.includes("/..");
      });
      if (!readable) return true;
    }
  }
  return false;
}

function pathForms(paths, home) {
  const forms = [];
  for (const dir of paths) {
    forms.push({ form: dir, dir });
    if (home !== "/" && dir.startsWith(home + "/")) {
      const rel = dir.slice(home.length + 1);
      for (const prefix of ["~/", "$HOME/", "${HOME}/"]) forms.push({ form: prefix + rel, dir });
    }
  }
  return forms;
}

const DELETERS = new Set(["rm", "unlink", "shred", "rmdir"]);

function checkWords(words, ctx, depth) {
  let i = 0;
  while (i < words.length && (isAssignment(words[i]) || KEYWORDS.has(words[i]))) i++;
  if (i >= words.length) return null;
  let name = base(words[i]);
  for (let hops = 0; Object.hasOwn(WRAPPERS, name) && hops < 8; hops++) {
    const valued = WRAPPERS[name];
    let positional = name === "timeout" ? 1 : 0;
    i++;
    while (i < words.length) {
      const w = words[i];
      if (name === "command" && /^-[a-zA-Z]*[vV]/.test(w)) return null;
      if (name === "env" && (w === "-S" || w === "--split-string")) {
        const inner = checkLine(words[i + 1] ?? "", ctx, depth + 1);
        if (inner) return inner;
        i += 2;
        continue;
      }
      if (w === "--") {
        i++;
        break;
      }
      if (w.startsWith("-") && w.length > 1) {
        i += valued.includes(w) ? 2 : 1;
        continue;
      }
      if (name === "env" && isAssignment(w)) {
        i++;
        continue;
      }
      if (positional > 0) {
        positional--;
        i++;
        continue;
      }
      break;
    }
    if (i >= words.length) return null;
    name = base(words[i]);
  }
  const args = words.slice(i + 1);
  if (BLOCKED.has(name) || /^mkfs(\.|$)/.test(name)) return { motivo: name };
  if (name === "systemctl" || name === "loginctl") {
    const verb = args.find((a) => POWER.has(a));
    if (verb) return { motivo: name + " " + verb };
  }
  if (name === "rm") {
    const recursive = args.some(
      (a) => a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a),
    );
    if (args.includes("--no-preserve-root")) return { motivo: "rm --no-preserve-root" };
    if (recursive && args.some((a) => !a.startsWith("-") && dangerousTarget(a, ctx)))
      return { motivo: "rm recursivo na raiz ou na pasta pessoal" };
  }
  if (name === "chown" || name === "chmod" || name === "chgrp") {
    const recursive = args.some((a) => a === "--recursive" || /^-[a-zA-Z]*R/.test(a));
    if (recursive && args.some((a) => !a.startsWith("-") && dangerousTarget(a, ctx)))
      return { motivo: name + " -R na raiz ou na pasta pessoal" };
  }
  if (SHELLS.has(name)) {
    let script = false;
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (a === "-o" || a === "+o") {
        j++;
        continue;
      }
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) {
        script = true;
        continue;
      }
      if (a.startsWith("-") || a.startsWith("+")) continue;
      if (script) return checkLine(a, ctx, depth + 1);
      break;
    }
  }
  if (name === "eval") return checkLine(args.join(" "), ctx, depth + 1);
  if (name === "find") {
    // Starting points come after -H/-L/-P/-O/-D and before the first test or action.
    let j = 0;
    while (j < args.length && /^-(?:[HLP]|O\d*|D)$/.test(args[j])) j += args[j] === "-D" ? 2 : 1;
    const starts = [];
    while (j < args.length && !/^[-(!)]/.test(args[j])) starts.push(args[j++]);
    let deletes = args.includes("-delete");
    for (let k = 0; k < args.length; k++)
      if (["-exec", "-execdir", "-ok", "-okdir"].includes(args[k]) && DELETERS.has(base(args[k + 1] ?? ""))) deletes = true;
    if (deletes && (starts.length ? starts : ["."]).some((start) => dangerousTarget(start, ctx)))
      return { motivo: "find apagando na raiz ou na pasta pessoal" };
    for (let j = 0; j < args.length; j++) {
      if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[j])) continue;
      const end = args.findIndex((a, k) => k > j && (a === ";" || a === "+"));
      const inner = checkWords(args.slice(j + 1, end === -1 ? undefined : end), ctx, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

// Folder a top-level cd/pushd leads to; null when it cannot be known.
function cdTarget(name, args, cwd, home) {
  if (name === "popd") return null;
  let rest = args.filter((a) => !/^-[LPe@]+$/.test(a));
  if (rest[0] === "--") rest = rest.slice(1);
  if (rest.length === 0) return name === "pushd" ? null : home;
  if (rest[0] === "-" || /^[+-]\d/.test(rest[0]) || /[*?[]/.test(rest[0])) return null;
  return resolveWord(rest[0], cwd, home);
}

function commandName(words) {
  let i = 0;
  while (i < words.length && (isAssignment(words[i]) || KEYWORDS.has(words[i]))) i++;
  return i < words.length ? { name: base(words[i]), args: words.slice(i + 1) } : null;
}

const unique = (values) => [...new Set(values)];

const MAX_FOLDERS = 64;
const leaves = (words) => ["exit", "return"].includes(commandName(words)?.name);

// Tracks every folder the shell may be in, split by the exit status of the last command:
// && runs the next command only where it succeeded, || only where it failed, and ';',
// '&' or a new line run it everywhere. A cd that may fail keeps the folder of before.
function checkLine(command, ctx, depth) {
  if (depth > 8) return { motivo: "comando aninhado demais" };
  const { segments, nested } = lex(String(command));
  let ok = [...ctx.cwds],
    fail = [],
    last = null;
  const stack = [],
    seen = new Set(ctx.cwds);
  const all = () => unique([...ok, ...fail]);
  for (let k = 0; k < segments.length; k++) {
    const words = segments[k];
    while (stack.length < words.depth) stack.push(all());
    while (stack.length > words.depth) {
      // A subshell never moves the folder of the shell around it.
      ok = stack.pop();
      fail = ok;
      last = null;
    }
    const sep = k > 0 ? segments[k - 1].sep : "";
    let run,
      keepOk = [],
      keepFail = [];
    if (sep === "|" && last) ({ run, keepOk, keepFail } = last);
    else if (sep === "&&") {
      run = ok;
      keepFail = fail;
    } else if (sep === "||") {
      run = fail;
      keepOk = ok;
    } else run = all();
    // A command that cannot run here is still judged, in every folder the line passed.
    if (!run.length) run = [...seen];
    last = { run, keepOk, keepFail };
    const here = { ...ctx, cwds: run };
    for (const cwd of run) seen.add(cwd);
    const found = checkWords(words, here, depth);
    if (found) return found;
    if ([...words, ...words.redirects].some((word) => touchesProtected(word, here)))
      return { motivo: "caminho protegido do TCF Raio (estado do agente ou programa)" };
    // Only cd/pushd in the current shell moves the folder; a pipeline or & runs in a subshell.
    const command = commandName(words);
    const piped = words.sep === "|" || words.sep === "&" || sep === "|";
    let okOut = run,
      failOut = run;
    if (!piped && leaves(words)) okOut = failOut = [];
    else if (!piped && command && ["cd", "pushd", "popd"].includes(command.name)) {
      const targets = run.map((cwd) => cdTarget(command.name, command.args, cwd, ctx.home));
      // Where the probe says the folder exists, cd succeeds (unless an || handles its
      // failure). Every target is probed, so cdTargets collects them all.
      const sure = targets.map(
        (path) => words.sep !== "||" && path !== null && (!ctx.isDirectory || ctx.isDirectory(path) === true),
      );
      okOut = unique(targets);
      failOut = run.filter((_, i) => !sure[i]);
    }
    ok = unique([...okOut, ...keepOk]);
    fail = unique([...failOut, ...keepFail]);
    if (ok.length + fail.length > MAX_FOLDERS) return { motivo: "mudanças de pasta demais para conferir" };
  }
  // $( ), `` and <( ) may run in any folder the line passed through.
  for (const cwd of all()) seen.add(cwd);
  for (const inner of nested) {
    const found = checkLine(inner, { ...ctx, cwds: [...seen] }, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Returns null when allowed, or { motivo } with the blocked command.
 * ctx: { home, cwd, protectedPaths?, readablePaths?, isDirectory?(path) -> true/false/undefined }.
 */
export function checkCommand(command, ctx = {}, depth = 0) {
  const home = ctx.home ?? "/";
  const protectedPaths = unique((ctx.protectedPaths ?? []).map((path) => posix.resolve(path)));
  const readablePaths = unique((ctx.readablePaths ?? []).map((path) => posix.resolve(path)));
  return checkLine(
    command,
    {
      home,
      cwds: [ctx.cwd ?? home],
      protectedPaths,
      readablePaths,
      forms: pathForms(protectedPaths, home),
      isDirectory: ctx.isDirectory,
    },
    depth,
  );
}

/** Folders that cd/pushd may reach in a command, for an isDirectory probe before checkCommand. */
export function cdTargets(command, ctx = {}) {
  const seen = new Set();
  // Unknown answers keep both outcomes of every cd, so the folders reached after a
  // failed cd are probed too.
  checkCommand(command, {
    ...ctx,
    isDirectory: (path) => {
      seen.add(path);
      return undefined;
    },
  });
  return [...seen];
}
