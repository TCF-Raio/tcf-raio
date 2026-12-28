import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { zipSync, unzipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';

const cli = resolve('apps/agent/planilha-cli.mjs');
const aba = 'Preços';
const origem = 'livro base.xlsx';
const copia = 'cópia.xlsx';
const folha = 'xl/worksheets/sheet1.xml';
const livro = 'xl/workbook.xml';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pacote = 'http://schemas.openxmlformats.org/package/2006/';
const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const tipo = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';

function preparar(t, { protecao = '', modo = '', prefixo = '', extras = {} } = {}) {
  const dir = mkdtempSync(resolve('tests', 'xlsx-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const partes = {
    '[Content_Types].xml': `<Types xmlns="${pacote}content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/${livro}" ContentType="${tipo}sheet.main+xml"/>
      <Override PartName="/${folha}" ContentType="${tipo}worksheet+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${tipo}sharedStrings+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${pacote}relationships">
      <Relationship Id="rId1" Type="${rel}/officeDocument" Target="${livro}"/>
    </Relationships>`,
    [livro]: `<workbook xmlns="${ns}" xmlns:r="${rel}">
      <sheets><sheet name="${aba}" sheetId="1" r:id="rId4"/></sheets><calcPr calcId="1" fullCalcOnLoad="0"/>
    </workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pacote}relationships">
      <Relationship Id="rId4" Target="worksheets/sheet1.xml" Type="${rel}/worksheet" ${modo}/>
      <Relationship Id="rId5" Target="sharedStrings.xml" Type="${rel}/sharedStrings"/>
    </Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${ns}"><si><t>Café</t></si></sst>`,
    [folha]: `${prefixo}<worksheet xmlns="${ns}"><dimension ref="A1:D2"/><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>3.5</v></c>
      <c r="C1"><f>B1*2</f><v>7</v></c><c r="D1" t="b"><v>1</v></c></row>
    </sheetData>${protecao}<mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells></worksheet>`,
    ...extras,
  };
  const bytes = Buffer.from(zipSync(Object.fromEntries(Object.entries(partes).map(([k, v]) => [k, Buffer.from(v)]))));
  const caminho = nome => resolve(dir, nome);
  writeFileSync(caminho(origem), bytes);
  function rodar(args, entrada, simulacao) {
    let stdin = 'ignore';
    if (entrada !== undefined) {
      writeFileSync(caminho('entrada.json'), entrada);
      stdin = openSync(caminho('entrada.json'), 'r');
    }
    // Arquivos privados permitem capturar a saída mesmo com pipes restritos.
    const out = openSync(caminho('stdout'), 'w');
    const err = openSync(caminho('stderr'), 'w');
    try {
      const opcoes = simulacao ? ['--import=data:text/javascript,' + encodeURIComponent(simulacao)] : [];
      const r = spawnSync(process.execPath, [...opcoes, cli, ...args], {
        cwd: dir, env: {}, stdio: [stdin, out, err], timeout: 10000,
      });
      assert.ifError(r.error);
      assert.deepEqual(readFileSync(caminho(origem)), bytes);
      return {
        status: r.status,
        stdout: readFileSync(caminho('stdout'), 'utf8'),
        stderr: readFileSync(caminho('stderr'), 'utf8'),
      };
    } finally {
      closeSync(out);
      closeSync(err);
      if (typeof stdin === 'number') closeSync(stdin);
    }
  }
  function ok(args, entrada) {
    const r = rodar(args, entrada);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    return JSON.parse(r.stdout);
  }
  function recusar(args, motivo) {
    const r = rodar(args);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, motivo);
    assert.equal(existsSync(caminho(copia)), false);
  }
  return { caminho, partes, ok, recusar, rodar };
}

test('XLSX real em ZIP lista abas, lê Unicode decomposto, edita cópia por stdin e relê', t => {
  const { ok, partes, caminho } = preparar(t);
  assert.deepEqual(ok(['abas', origem]), { abas: [aba] });
  const C1 = { formula: 'B1*2', cache: 7 };
  assert.deepEqual(ok(['ler', origem, aba.normalize('NFD'), 'a1:d1']).celulas,
    { A1: 'Café', B1: 3.5, C1, D1: true });
  const valores = { B1: 12, D1: false, E4: '=1+2', A3: ' ç <&> _x0041_ ', B3: null };
  const resultado = ok(['editar', origem, aba, copia], JSON.stringify(valores));
  assert.deepEqual(resultado.alteradas, Object.keys(valores));
  assert.equal(resultado.saida, copia);
  assert.match(resultado.aviso, /Recalcule/);
  assert.equal(statSync(caminho(copia)).mode & 0o777, 0o600);
  assert.deepEqual(ok(['ler', copia, aba, 'A1:E4']), { aba, celulas: { A1: 'Café', C1: { formula: C1.formula, cache: null }, ...valores } });
  const zip = unzipSync(readFileSync(caminho(copia)));
  assert.deepEqual(Object.keys(zip).sort(), Object.keys(partes).sort());
  const xml = nome => Buffer.from(zip[nome]).toString();
  assert.match(xml(folha), /dimension ref="A1:E4"/);
  assert.match(xml(folha), /r="E4" t="inlineStr"/);
  assert.match(xml(livro), /fullCalcOnLoad="1"/);
  for (const nome of Object.keys(partes)) {
    if (![livro, folha].includes(nome)) assert.equal(xml(nome), partes[nome]);
  }
});

test('XLSX insere calcPr na sequência OOXML ou corrige cálculo manual sem duplicar', t => {
  for (const existente of ['', '<x:calcPr calcMode="manual" forceFullCalc="0" iterate="1"/>']) {
    const xml = `<x:workbook xmlns:x="${ns}" xmlns:r="${rel}">
      <x:sheets><x:sheet name="${aba}" sheetId="1" r:id="rId4"/></x:sheets>
      <x:definedNames/>${existente}<x:customWorkbookViews/><x:extLst/></x:workbook>`;
    const { caminho, ok } = preparar(t, { extras: { [livro]: xml } });
    const resposta = ok(['editar', origem, aba, copia, '{"B1":9}']);
    assert.match(resposta.aviso, /cache.*desatualizados/);
    assert.deepEqual(ok(['ler', copia, aba, 'B1:C1']).celulas, { B1: 9, C1: { formula: 'B1*2', cache: null } });
    const salvo = Buffer.from(unzipSync(readFileSync(caminho(copia)))[livro]).toString();
    const raiz = new DOMParser().parseFromString(salvo, 'application/xml').documentElement;
    const tags = Array.from(raiz.childNodes).filter(n => n.nodeType === 1);
    assert.deepEqual(tags.map(n => n.tagName), ['x:sheets', 'x:definedNames', 'x:calcPr', 'x:customWorkbookViews', 'x:extLst']);
    const calc = tags[2];
    assert.equal(calc.namespaceURI, ns);
    assert.equal(calc.getAttribute('calcMode'), 'auto');
    assert.equal(calc.getAttribute('fullCalcOnLoad'), '1');
    assert.equal(calc.getAttribute('forceFullCalc'), '1');
    assert.equal(calc.getAttribute('calcCompleted'), '0');
    if (existente) assert.equal(calc.getAttribute('iterate'), '1');
  }
});

test('XLSX não substitui cópia concorrente e limpa o temporário em cada falha', t => {
  const { caminho, rodar } = preparar(t);
  const args = ['editar', origem, aba, copia, '{"B1":9}'];
  // Intercepta só no filho, no instante da gravação ou da criação do link.
  for (const [falha, motivo, concorrente = false] of [
    [`fs.writeFileSync = fd => {
       fs.writeSync(fd, 'parcial');
       throw new Error("gravação interrompida");
     };`, /gravação interrompida/],
    ['fs.fsyncSync = () => { throw new Error("falha de sincronização"); };', /falha de sincronização/],
    ['fs.linkSync = () => { throw new Error("link indisponível"); };', /link indisponível/],
    [`const link = fs.linkSync;
      fs.linkSync = (tmp, destino) => {
        assert.equal(dirname(resolve(tmp)), dirname(resolve(destino)));
        assert.equal(fs.statSync(tmp).mode & 0o777, 0o600);
        assert.equal(fs.readFileSync(tmp).readUInt32LE(0), 0x04034b50);
        fs.writeFileSync(destino, 'concorrente', { flag: 'wx' });
        link(tmp, destino);
      };`, /já existe/, true],
  ]) {
    const r = rodar(args, undefined, `
      import fs from 'node:fs';
      import { dirname, resolve } from 'node:path';
      import assert from 'node:assert/strict';
      import { syncBuiltinESMExports } from 'node:module';
      ${falha}
      syncBuiltinESMExports();`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, motivo);
    assert.equal(r.stdout, '');
    const esperados = [origem, 'stdout', 'stderr'];
    if (concorrente) esperados.push(copia);
    assert.deepEqual(readdirSync(caminho('.')).sort(), esperados.sort());
  }
  assert.match(rodar(args).stderr, /já existe/);
  assert.equal(readFileSync(caminho(copia), 'utf8'), 'concorrente');
});

test('XLSX recusa sobrescrita, edição parcial, fórmulas, mesclas e limites inválidos', t => {
  const { recusar } = preparar(t);
  recusar(['editar', origem, aba, origem, '{"B1":5}'], /já existe/);
  recusar(['ler', origem, aba, 'A1:A1001'], /1000 células/);
  recusar(['ler', origem, 'outra', 'A1'], /Aba não encontrada/);
  for (const [valores, motivo] of [
    [{ B1: 2, C1: 3 }, /fórmula/], [{ B2: 5 }, /mescla/], [{ XFE1: 2 }, /limites/],
    [{ B1: 1, b1: 2 }, /repetida/], [{ B1: 2 ** 53 }, /como texto/],
  ]) recusar(['editar', origem, aba, copia, JSON.stringify(valores)], motivo);
});

test('XLSX recusa aba protegida, relação externa, DTD, macro e assinatura', t => {
  for (const [opcoes, motivo] of [
    [{ protecao: '<sheetProtection sheet="1"/>' }, /protegida/],
    [{ modo: 'TargetMode="External"' }, /Relação da aba/],
    [{ prefixo: '<!DOCTYPE worksheet>' }, /Declarações XML/],
    [{ extras: { 'xl/vbaProject.bin': 'simulação' } }, /macros/],
    [{ extras: { '_xmlsignatures/sig1.xml': '<Signature/>' } }, /assinadas/],
  ]) preparar(t, opcoes).recusar(['editar', origem, aba, copia, '{"A1":1}'], motivo);
});

test('XLSX limpa resultados antigos também em outra aba e mantém valores, estilos e proteção', t => {
  const outra = 'xl/worksheets/resumo.xml';
  const protegida = 'xl/worksheets/fechada.xml';
  const folhaExtra = '<worksheet xmlns="' + ns + '"><sheetData><row r="1">' +
    '<c r="A1" s="3"><f>Preços!B1*2</f><v>7</v></c><c r="B1"><v>13</v></c>' +
    '</row></sheetData></worksheet>';
  const bloqueada = folhaExtra.replace('</worksheet>', '<sheetProtection sheet="1"/></worksheet>');
  const { ok, caminho } = preparar(t,{ extras:{ [outra]:folhaExtra, [protegida]:bloqueada } });
  const inicial = readFileSync(caminho(origem));
  ok(['editar', origem, aba, copia, '{"B1":30}']);
  const partes = unzipSync(readFileSync(caminho(copia)));
  const resumo = Buffer.from(partes[outra]).toString();
  assert.equal(resumo,folhaExtra.replace('<v>7</v>',''));
  assert.equal(Buffer.from(partes[protegida]).toString(),bloqueada);
  assert.deepEqual(readFileSync(caminho(origem)),inicial);
});
