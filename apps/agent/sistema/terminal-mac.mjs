// Adiciona atalhos só ao shell filho do agente. Não grava perfis, não pede
// permissões e não altera o PATH global do cliente.
import { dirname } from "node:path";

export function prepararBashMac(comando, executavel = process.execPath) {
  const pasta = dirname(executavel);
  const q = s => "'" + s.replaceAll("'", "'\\''") + "'";
  // A guarda de caminhos já conferiu o pedido original. Os atalhos chamam
  // somente o runtime e utilitários empacotados, com os argumentos separados.
  const funcoes = [
    'function tcf-planilha { ' + q(executavel) + ' ' + q(pasta + '/planilha-cli.mjs') + ' "$@"; }',
    'function tcf-mac { /bin/sh ' + q(pasta + '/tcf-mac') + ' "$@"; }',
  ];
  // /usr/bin/python3 e sdef podem ser apenas lançadores do instalador da
  // Apple. Não confundir um Python real do usuário com o atalho do macOS.
  for (const nome of ["python3", "sdef"]) {
    if (!comando.includes(nome)) continue;
    const aviso = nome + " da Apple indisponível. Não é necessário instalar as ferramentas de desenvolvimento para XLSX. Use tcf-planilha ou tcf-mac status para verificar o WhatsApp.";
    const direto = new RegExp("(?:^|[;&|\\n])\\s*(?:/usr/bin/env\\s+|env\\s+|command\\s+)?/usr/bin/" + nome + "(?=\\s|$)");
    funcoes.push(
      'if ! /usr/bin/xcode-select -p >/dev/null 2>&1; then',
      '  if [ "$(type -P ' + nome + ')" = /usr/bin/' + nome + ' ]; then',
      '    function ' + nome + ' { echo ' + q(aviso) + ' >&2; return 127; }',
      '  fi',
      ...(direto.test(comando) ? ['  echo ' + q(aviso) + ' >&2; exit 127'] : []),
      'fi',
    );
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
