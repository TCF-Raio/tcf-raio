// Adiciona atalhos só ao shell filho do agente. Não grava perfis, não pede
// permissões e não altera o PATH global do cliente.
import { dirname, isAbsolute } from "node:path";

const citar = s => "'" + s.replaceAll("'", "'\\''") + "'";

// Reconhece palavras literais em posição de comando. Não expande variáveis,
// substituições ou aliases, nem substitui a guarda aplicada pelo chamador.
function lancadores(comando) {
  const diretos = new Set();
  const viaPath = { python3: new Set(), sdef: new Set() };
  const tokens = /#[^\n]*|[;&|\n()<>]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s;&|()<>'"\\])+/g;
  let inicio = true, wrapper = "", caminho = "", remover = false;
  for (const [token] of comando.matchAll(tokens)) {
    if (/^[;&|\n()]$/.test(token)) {
      inicio = true;
      wrapper = "";
      caminho = "";
      remover = false;
      continue;
    }
    if (!inicio || token.startsWith("#")) continue;
    const palavra = token.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
      (_, simples, dupla, escape) => simples ?? dupla ?? escape);
    if (remover) {
      if (palavra === "PATH") caminho = null;
      remover = false;
      continue;
    }
    if (palavra.startsWith("PATH=") && !/[$`]/.test(palavra)) {
      caminho = "PATH=" + citar(palavra.slice(5)) + " ";
      continue;
    }
    if (/^[a-zA-Z_]\w*=/.test(palavra) || /^(?:!|\{|if|then|elif|else|while|until|do|time)$/.test(palavra)) continue;
    if (/^(?:command|exec|env|\/usr\/bin\/env)$/.test(palavra)) {
      wrapper = palavra;
      continue;
    }
    if (wrapper && palavra === "--") continue;
    if (wrapper.endsWith("env") && palavra === "-u") { remover = true; continue; }
    if ((wrapper === "command" && palavra === "-p") ||
        (wrapper.endsWith("env") && ["-", "-i", "--ignore-environment"].includes(palavra))) {
      caminho = null;
      continue;
    }
    inicio = false;
    const alvo = /^(\/usr\/bin\/)?(python3|sdef)$/.exec(palavra);
    if (!alvo) continue;
    if (alvo[1] || caminho === null) diretos.add(alvo[2]);
    else viaPath[alvo[2]].add(caminho);
  }
  return { diretos, viaPath };
}

export function prepararBashMac(comando, executavel = process.execPath, pasta = dirname(executavel)) {
  if (![executavel, pasta].every(p => isAbsolute(p) && !p.includes("\0")))
    throw new Error("Use caminhos absolutos para o runtime e os utilitários do Mac.");
  const funcoes = [
    'function tcf-planilha { ' + citar(executavel) + ' ' + citar(pasta + '/planilha-cli.mjs') + ' "$@"; }',
    'function tcf-mac { /bin/sh ' + citar(pasta + '/tcf-mac') + ' "$@"; }',
  ];
  // command e env podem ignorar funções do Bash. Confira o executável antes
  // de iniciar o pedido, mantendo disponíveis os interpretadores alternativos.
  const { diretos, viaPath } = lancadores(comando);
  for (const nome of ["python3", "sdef"]) {
    const caminhos = viaPath[nome];
    if (!comando.includes(nome) && !diretos.has(nome) && !caminhos.size) continue;
    const aviso = citar(nome + " da Apple indisponível. Não é necessário instalar as ferramentas de desenvolvimento para XLSX. Use tcf-planilha ou tcf-mac status para verificar o WhatsApp.");
    funcoes.push('if ! /usr/bin/xcode-select -p >/dev/null 2>&1; then');
    const bloquear = 'echo ' + aviso + ' >&2; exit 127';
    if (diretos.has(nome)) funcoes.push('  ' + bloquear);
    else if (caminhos.size) {
      for (const prefixo of caminhos)
        funcoes.push('  if [ "$(' + prefixo + 'type -P ' + nome + ')" = /usr/bin/' + nome + ' ]; then ' + bloquear + '; fi');
    } else {
      funcoes.push(
        '  if [ "$(type -P ' + nome + ')" = /usr/bin/' + nome + ' ]; then',
        '    function ' + nome + ' { echo ' + aviso + ' >&2; return 127; }',
        '  fi',
      );
    }
    funcoes.push('fi');
  }
  return funcoes.join("\n") + "\n" + comando;
}

export function orientarMac(texto) {
  if (/not allowed assistive access|not allowed to send keystrokes|assistive devices|acesso assistivo|\(-25211\)/i.test(texto))
    return "Confira Privacidade e Segurança → Acessibilidade para o processo indicado pelo Mac. Autorize só se quiser controlar o aplicativo.";
  if (/not authorized to send apple events|\(-1743\)/i.test(texto))
    return "O Mac recusou o controle entre aplicativos. Confira Privacidade e Segurança → Automação e o aplicativo de destino.";
  if (/operation not permitted|operação não permitida|permission denied|sem permissão|\bEPERM\b|\bEACCES\b/i.test(texto))
    return "Confira as permissões do arquivo e Privacidade e Segurança → Arquivos e Pastas. O TCF Raio pode aparecer como «node». Libere só a pasta necessária.";
  return "";
}
