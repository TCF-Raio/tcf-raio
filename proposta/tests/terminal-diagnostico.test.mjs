import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepararBashMac, orientarMac } from '../apps/agent/sistema/terminal-mac.mjs';

function bash(fonte, args = [], cwd = process.cwd(), env = {}) {
  const r = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', fonte, 'ensaio', ...args],
    { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '', HOME: cwd, ...env }, encoding: 'utf8', timeout: 5000 });
  assert.ifError(r.error);
  return r;
}

test('atalhos só no Bash filho preservam espaços, apóstrofo, stdin e argumentos literais', t => {
  const dir = mkdtempSync(join(process.cwd(), 'tests', "d'Água teste "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const node = join(dir, 'node');
  writeFileSync(node, '#!/bin/sh\nprintf "%s\\n" "$@"\nread -r linha; echo "$linha"\n', { mode: 0o700 });
  writeFileSync(join(dir, 'tcf-mac'), 'printf "%s\\n" "$@"\n');
  const script = prepararBashMac('printf "dados\\n" | tcf-planilha ler "a b.xlsx" \'$HOME; *\' A1 && tcf-mac status', node);
  const r = bash(script, [], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, join(dir, 'planilha-cli.mjs') + '\nler\na b.xlsx\n$HOME; *\nA1\ndados\nstatus\n');
  assert.equal(bash('declare -F tcf-planilha || declare -F tcf-mac', [], dir).status, 1);
});

test('Bash em compatibilidade 3.2 aceita pasta explícita literal sem mudar o PATH', t => {
  const dir = mkdtempSync(join(process.cwd(), 'tests', 'bash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const node = join(dir, "node d'água");
  const pasta = join(dir, "d'água $(printf erro) ; *");
  mkdirSync(pasta);
  writeFileSync(node, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  writeFileSync(join(pasta, 'tcf-mac'), 'printf "mac %s\\n" "$@"\n');
  const comando = 'tcf-planilha "$1" && tcf-mac status && printf "PATH=%s" "$PATH"';
  const script = prepararBashMac(comando, node, pasta);
  const literal = '$(printf erro); *';
  const r = bash(script, [literal], dir, { BASH_COMPAT: '3.2' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, join(pasta, 'planilha-cli.mjs') + '\n' + literal + '\nmac status\nPATH=');
  writeFileSync(join(pasta, 'python3'), '#!/bin/sh\nprintf "alternativo %s" "$1"\n', { mode: 0o700 });
  const alternativa = prepararBashMac('command python3 "$1"', node, pasta)
    .replace('/usr/bin/xcode-select -p', 'false');
  const python = bash(alternativa, [literal], dir, { PATH: pasta, BASH_COMPAT: '3.2' });
  assert.equal(python.status, 0, python.stderr);
  assert.equal(python.stdout, 'alternativo ' + literal);
  assert.throws(() => prepararBashMac(comando, 'node'), /absolutos/);
  assert.throws(() => prepararBashMac(comando, node, 'relativa'), /absolutos/);
});

test('sem ferramentas Apple, bloqueia os atalhos do sistema e preserva alternativas', () => {
  for (const nome of ['python3', 'sdef']) {
    const apple = '/usr/bin/' + nome;
    function ensaio(comando, caminho, final = 'exit 90', ferramentas = false) {
      const fonte = prepararBashMac(comando);
      assert.ok(fonte.endsWith('\n' + comando));
      // Substitui também o comando absoluto final. Mesmo uma regressão não o executa.
      const corpo = fonte.slice(0, -comando.length)
        .replace('/usr/bin/xcode-select -p', ferramentas ? 'true' : 'false')
        .replace('$(type -P ' + nome + ')', caminho);
      assert.doesNotMatch(corpo, /xcode-select/);
      return bash(corpo + final, [], process.cwd(), { BASH_COMPAT: '3.2' });
    }
    for (const comando of [
      nome + ' --version', 'command ' + apple + ' --version', 'command -- "' + nome + '"',
      '/usr/bin/env ' + nome, 'env VAR=1 "' + apple + '"', 'exec ' + apple + '>saida',
      "true && '" + apple + "';", 'false || (' + apple + ')', 'printf x | ' + apple + '| cat',
      'VAR="a b" command -- ' + apple, 'true\n' + apple, 'env -i ' + nome, 'command -p ' + nome,
      '/usr/bin/env -u VAR ' + apple, 'env -u PATH ' + nome,
    ]) {
      const r = ensaio(comando, apple);
      assert.equal(r.status, 127);
      assert.match(r.stderr, /da Apple indisponível.*tcf-planilha/);
    }
    const alternativo = '/alternativo/' + nome;
    assert.equal(ensaio('declare -F ' + nome, alternativo, 'declare -F ' + nome).status, 1);
    assert.equal(ensaio('env ' + nome, alternativo).status, 90);
    assert.equal(ensaio('env -i PATH=/alternativo ' + nome, apple).status, 90);
    assert.equal(ensaio(alternativo, apple).status, 90);
    assert.equal(ensaio(apple, apple, 'exit 90', true).status, 90);
    assert.equal(ensaio('printf "%s" "texto; ' + apple + '"', apple).status, 90);
    assert.equal(ensaio('command -v ' + nome, apple).status, 90);
    assert.equal(ensaio('true # ' + apple, apple).status, 90);
  }
});

test('orientação diferencia acessibilidade, automação, arquivos e erro comum', () => {
  assert.match(orientarMac('acesso assistivo (-25211)'), /Acessibilidade/);
  assert.match(orientarMac('error (-1743)'), /Automação/);
  assert.match(orientarMac('EACCES'), /Arquivos e Pastas/);
  assert.equal(orientarMac('arquivo ausente'), '');
});

const fonte = readFileSync('scripts/macos/tcf-mac', 'utf8');
const chamada = 'exec /usr/bin/osascript -l JavaScript';
assert.equal(fonte.split(chamada).length, 2);
const shell = fonte.replace(chamada, 'while IFS= read -r linha; do printf "%s\\n" "$linha"; done');
assert.doesNotMatch(shell.split("<<'JXA'")[0], /osascript/);
assert.doesNotMatch(shell, /\/usr\/bin\/osascript/);

test('diagnóstico rejeita argumentos inválidos antes de emitir o programa JXA', () => {
  for (const args of [[], ['abrir'], ['status', 'extra']]) {
    const r = bash(shell, args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /Use tcf-mac status/);
  }
});

function status({ localizado, pasta, confiavel, falha }) {
  const r = bash(shell, ['status']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /WithOptions|activate\(|launch\(|System Events|Application\(|openURL|openFile|doShellScript/);
  const consultas = [];
  const $ = {
    NSWorkspace: { sharedWorkspace: { URLForApplicationWithBundleIdentifier(id) {
      consultas.push(id);
      if (falha === 'registro') throw new Error('registro indisponível');
      return localizado ? { isNil: () => false, path: { js: '/alternativo/Renomeado.app' } } : null;
    } } },
    NSHomeDirectory: () => ({ js: '/sintetico' }),
    NSFileManager: { defaultManager: { fileExistsAtPath(caminho) {
      consultas.push(caminho);
      if (falha === caminho) throw new Error('consulta indisponível');
      return caminho === pasta;
    } } },
    AXIsProcessTrusted() {
      if (confiavel === undefined) throw new Error('inconclusivo');
      return confiavel;
    },
  };
  if (localizado === undefined) {
    delete $.NSWorkspace;
    delete $.NSFileManager;
  }
  // Executa o texto do heredoc sem AppleScript. Captura a expressão JSON final.
  let resposta;
  const executar = new Function('ObjC', '$', 'JSON', r.stdout);
  executar({ import() {} }, $, { stringify(valor) { resposta = valor; } });
  assert.match(resposta.aviso, /Nenhuma mensagem enviada/);
  assert.match(resposta.aviso, /osascript.*permissão do aplicativo.*Login não verificado/);
  assert.equal(resposta.processoConsultado, 'osascript');
  assert.equal(resposta.acessibilidadeDoAplicativo, null);
  assert.equal(resposta.loginConfirmado, null);
  assert.doesNotMatch(JSON.stringify(resposta), /\/alternativo|\/sintetico/);
  return { resposta, consultas };
}

test('JXA simulado diferencia app localizado, falta de acesso e ausência', () => {
  for (const confiavel of [false, true]) {
    const { resposta, consultas } = status({ localizado: true, confiavel });
    assert.deepEqual(consultas, ['net.whatsapp.WhatsApp']);
    assert.equal(resposta.whatsappLocalizado, true);
    assert.equal(resposta.origemLocalizacao, 'registro do macOS');
    assert.equal(resposta.acessibilidadeNesteProcesso, confiavel);
    assert.match(resposta.orientacao, confiavel ? /não confirma login/ : /Acessibilidade/);
  }
  const { resposta } = status({ localizado: false, confiavel: true });
  assert.equal(resposta.whatsappLocalizado, false);
  assert.match(resposta.orientacao, /outro local/);
  assert.match(resposta.orientacao, /WhatsApp Web/);
});

test('JXA simulado consulta a pasta pessoal e distingue falha de ausência', () => {
  const pasta = '/sintetico/Applications/WhatsApp.app';
  const { resposta, consultas } = status({ localizado: false, pasta });
  assert.deepEqual(consultas, ['net.whatsapp.WhatsApp', '/Applications/WhatsApp.app', '/Applications/WhatsApp Beta.app', pasta]);
  assert.equal(resposta.whatsappLocalizado, true);
  assert.equal(resposta.acessibilidadeNesteProcesso, null);
  const incerto = status({}).resposta;
  assert.equal(incerto.whatsappLocalizado, null);
  assert.equal(incerto.acessibilidadeNesteProcesso, null);
  assert.match(incerto.orientacao, /Não consegui confirmar/);
});

test('JXA simulado mantém incerteza parcial e aproveita indício positivo em pasta alternativa', () => {
  for (const falha of ['registro', '/Applications/WhatsApp.app']) {
    const opcoes = { localizado: false, falha, confiavel: null };
    const incerto = status(opcoes).resposta;
    assert.equal(incerto.whatsappLocalizado, null);
    assert.equal(incerto.acessibilidadeNesteProcesso, null);
    const { resposta } = status({ ...opcoes, pasta: '/sintetico/Applications/WhatsApp Beta.app' });
    assert.equal(resposta.whatsappLocalizado, true);
    assert.match(resposta.origemLocalizacao, /nome do pacote/);
    assert.match(resposta.orientacao, /Acessibilidade.*inconclusiva/);
  }
});
