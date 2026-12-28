import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { buildSync, version } from 'esbuild';

const script = 'scripts/macos/tcf-mac';
const modosFonte = [0o644, 0o664, 0o660];
const modosExecutavel = [0o755, 0o775, 0o770];
function modoPermitido(nome, modo) {
  const aceitos = nome === script ? modosExecutavel : modosFonte;
  return aceitos.includes(modo & 0o7777);
}
const fontes = {
  'apps/agent/sistema/processos-posix.mjs': '6108b4445e72b6de2fdec10ce7001ff1d29e721501227ea05895ee7ee777533c',
  'apps/agent/sistema/terminal-mac.mjs': '91165d4a87e63523ec83a0666c9e08790dca73014b19a1e530f5c83395a32db9',
  'apps/agent/planilha-cli.mjs': 'ac3d94a4d4a413d0f1eebf25b9ebc6eba47a85c411fdc3c5c6611f87dbd0f53f',
  [script]: 'a3ecaafc49ecea3ad66ccb3206ae4f8f34a747f4df77a454d60a1fbbcb53c13d',
};
const vetado = /configurador\.mjs|vigiarConfiguradorChatGPT/i;
const pacotes = { fflate: '0.8.3', '@xmldom/xmldom': '0.9.12' };

function arquivos(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const nome = dir + '/' + item.name;
    return item.isDirectory() ? arquivos(nome) : [nome];
  });
}

test('somente os quatro componentes previstos, com bytes auditados e sem referência ao robô', () => {
  assert.deepEqual(readdirSync('.').sort(), ['README.md', 'apps', 'scripts', 'tests']);
  assert.deepEqual([...arquivos('apps'), ...arquivos('scripts')].sort(), Object.keys(fontes).sort());
  for (const [nome, hash] of Object.entries(fontes)) {
    const stat = lstatSync(nome);
    assert.ok(stat.isFile());
    assert.ok(modoPermitido(nome, stat.mode), nome + ' com modo inesperado ' + (stat.mode & 0o7777).toString(8));
    const bytes = readFileSync(nome);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, nome);
    assert.doesNotMatch(bytes.toString(), vetado);
  }
});

test('somente o launcher deve ser executável e nenhum arquivo admite bits especiais ou escrita pública', () => {
  const fonte = 'apps/agent/planilha-cli.mjs';
  for (const modo of [0o644, 0o664, 0o660]) {
    assert.ok(modoPermitido(fonte, modo));
    assert.ok(!modoPermitido(script, modo));
  }
  for (const modo of [0o755, 0o775, 0o770]) {
    assert.ok(modoPermitido(script, modo));
    assert.ok(!modoPermitido(fonte, modo));
  }
  for (const modo of [0o666, 0o777, 0o4755, 0o2664, 0o1770]) {
    assert.ok(!modoPermitido(fonte, modo));
    assert.ok(!modoPermitido(script, modo));
  }
});

test('esbuild em memória inclui somente as entradas autorizadas, os dois pacotes e nativos do Node', () => {
  assert.equal(version, '0.28.2');
  for (const [nome, versao] of Object.entries(pacotes)) {
    const dados = JSON.parse(readFileSync('../node_modules/' + nome + '/package.json', 'utf8'));
    assert.equal(dados.version, versao);
  }
  const entradas = Object.keys(fontes).filter(f => f.endsWith('.mjs'));
  const opcoes = { bundle: true, write: false, metafile: true, platform: 'node', target: 'node22', format: 'esm' };
  const js = buildSync({ ...opcoes, entryPoints: entradas, outdir: 'memoria' });
  const trecho = readFileSync(script, 'utf8').match(/<<'JXA'\n([\s\S]+)\nJXA\n$/);
  assert.ok(trecho);
  const jxa = buildSync({ ...opcoes, stdin: { contents: trecho[1], sourcefile: 'diagnostico.js' } });
  assert.deepEqual(Object.keys(jxa.metafile.inputs), ['diagnostico.js']);
  assert.deepEqual(jxa.metafile.inputs['diagnostico.js'].imports, []);
  assert.equal(js.outputFiles.length, entradas.length);
  const usados = new Set();
  for (const nome of Object.keys(js.metafile.inputs)) {
    if (entradas.includes(nome)) continue;
    const pacote = Object.keys(pacotes).find(p => nome.startsWith('../node_modules/' + p + '/'));
    assert.ok(pacote, 'Dependência inesperada ' + nome);
    usados.add(pacote);
  }
  assert.deepEqual(usados, new Set(Object.keys(pacotes)));
  for (const { metafile, outputFiles, warnings } of [js, jxa]) {
    assert.deepEqual(warnings, []);
    assert.doesNotMatch(JSON.stringify(metafile), vetado);
    for (const parte of [...Object.values(metafile.inputs), ...Object.values(metafile.outputs)]) {
      for (const dep of parte.imports) {
        if (dep.external) assert.ok(isBuiltin(dep.path), dep.path);
        else assert.ok(Object.hasOwn(metafile.inputs, dep.path), dep.path);
      }
    }
    for (const saida of outputFiles) assert.doesNotMatch(saida.text, vetado);
  }
});
