import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';

const cli = process.env.CLI || fileURLToPath(new URL('../apps/agent/planilha-cli.mjs', import.meta.url));
const xmlns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function preparar(t, extra = '') {
  const dir = mkdtempSync(join(tmpdir(), 'tcf-planilha-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origem = join(dir, 'origem.xlsx');
  const saida = join(dir, 'cópia.xlsx');
  const sheet = 'xl/worksheets/sheet2.xml';
  const partes = {
    'xl/workbook.xml': '<workbook ' + xmlns + ' xmlns:r="' + rel + '"><sheets><sheet name="Goiás" sheetId="7" r:id="rId5"/></sheets><calcPr fullCalcOnLoad="0"/></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Target="worksheets/sheet2.xml" Type="' + rel + '/worksheet"/></Relationships>',
    'xl/sharedStrings.xml': '<sst ' + xmlns + '><si><r><t>To</t></r><r><t>tal</t></r></si></sst>',
    'xl/styles.xml': '<styleSheet ' + xmlns + '/>',
    [sheet]: '<worksheet ' + xmlns + '><dimension ref="A1:D4"/><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="2"><v>3.14</v></c>' +
      '<c r="D1"><f>B1+1</f><v>4.14</v></c></row>' +
      '<row r="4"><c r="A4"><f t="array" ref="A4:B4">A1:B1</f></c></row>' +
      '</sheetData>' + extra + '</worksheet>',
  };
  const bytes = Buffer.from(zipSync(Object.fromEntries(Object.entries(partes).map(([k, v]) => [k, Buffer.from(v)]))));
  writeFileSync(origem, bytes);
  function rodar(args, input = '') {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
    assert.ifError(error);
    return { status, stdout, stderr };
  }
  function ok(args, input) {
    const { status, stdout, stderr } = rodar(args, input);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  }
  return { rodar, ok, partes, sheet, origem, saida, bytes };
}

test('lista abas, lê tipos e informa que o resultado da fórmula é cache', t => {
  const h = preparar(t);
  assert.deepEqual(h.ok(['abas', h.origem]), { abas: ['Goiás'] });
  assert.deepEqual(h.ok(['ler', h.origem, 'Goiás'.normalize('NFD'), 'a1:D1']).celulas, {
    A1: 'Total', B1: 3.14, D1: { formula: 'B1+1', cache: 4.14 },
  });
  assert.match(h.rodar(['ler', h.origem, 'Goiás', 'A1:ZZ99']).stderr, /1000/);
});

test('altera uma cópia por JSON na entrada, conserva fórmulas, estilo, partes e original', t => {
  const h = preparar(t);
  const valores = { B1: 28, C1: true, E7: ' =1+2 <3 & ç ', A3: '=SUM(B1)', A1: null, D6: 'olá\r_x000D_' };
  const r = h.ok(['editar', h.origem, 'Goiás', h.saida], JSON.stringify(valores));
  assert.deepEqual(r.alteradas, Object.keys(valores));
  assert.deepEqual(readFileSync(h.origem), h.bytes);
  const celulas = h.ok(['ler', h.saida, 'Goiás', 'A1:E7']).celulas;
  for (const [id, valor] of Object.entries(valores)) assert.equal(celulas[id], valor);
  assert.equal(celulas.D1.formula, 'B1+1');
  const novas = unzipSync(readFileSync(h.saida));
  const resultado = Buffer.from(novas[h.sheet]).toString();
  assert.match(resultado, /r="B1" s="2"/);
  assert.match(resultado, /ref="A1:E7"/);
  assert.match(resultado, /r="1".*r="3".*r="4".*r="7"/);
  assert.match(Buffer.from(novas['xl/workbook.xml']).toString(), /fullCalcOnLoad="1"/);
  for (const nome of ['xl/styles.xml', 'xl/sharedStrings.xml', 'xl/_rels/workbook.xml.rels']) {
    assert.equal(Buffer.from(novas[nome]).toString(), h.partes[nome]);
  }
});

test('recusa sobrescrita, fórmulas, referências inválidas, mesclas e valores inválidos sem produzir cópia parcial', t => {
  const h = preparar(t, '<mergeCells><mergeCell ref="C5:D5"/></mergeCells>');
  for (const [json, erro] of [
    ['{"A2":12,"D1":1}', /fórmula/], ['{"B4":false}', /fórmula/], ['{"XFE1":0}', /limites/],
    ['{"C5":13}', /mescla/], ['{"a2":1,"A2":2}', /repetida/], ['{"B1":{}}', /Valor/], ['{"A1":9007199254740993}', /texto/],
  ]) {
    const r = h.rodar(['editar', h.origem, 'Goiás', h.saida, json]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, erro);
    assert.equal(existsSync(h.saida), false);
  }
  assert.match(h.rodar(['editar', h.origem, 'Goiás', h.origem, '{"B1":1}']).stderr, /já existe/);
  assert.deepEqual(readFileSync(h.origem), h.bytes);
});

test('não grava em aba protegida', t => {
  const h = preparar(t, '<sheetProtection sheet="1"/>');
  assert.match(h.rodar(['editar', h.origem, 'Goiás', h.saida, '{"A1":"x"}']).stderr, /protegida/);
  assert.equal(existsSync(h.saida), false);
});
