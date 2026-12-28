// Utilitário local do Mac. Nenhum código, fórmula ou link da pasta de trabalho é executado.
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, linkSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const uso = 'Use tcf-planilha abas origem.xlsx | ler origem.xlsx "Aba" A1:B5 | editar origem.xlsx "Aba" copia.xlsx \'{"A1":"texto","B2":123}\' (ou JSON na entrada padrão).';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const maxJson = 256 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function exigir(ok, erro) {
  if (!ok) throw new Error(erro);
}

function carregar(nome) {
  const fd = openSync(nome, 'r');
  let dados;
  try {
    const info = fstatSync(fd);
    exigir(info.isFile() && info.size <= 16 * 1024 ** 2, 'Escolha um arquivo de até 16 MiB.');
    dados = Buffer.alloc(info.size);
    exigir(readSync(fd, dados) === info.size, 'Leitura incompleta do arquivo.');
  } finally {
    closeSync(fd);
  }
  let tamanho = 0;
  const nomes = new Set();
  return unzipSync(dados, { filter: ({ name, originalSize }) => {
    tamanho += originalSize;
    exigir(nomes.size < 4096 && tamanho <= 48 * 1024 ** 2, 'Arquivo descompactado excede os limites.');
    exigir(!nomes.has(name) && !name.startsWith('/') && !name.includes('\\') &&
      !name.split('/').some(p => ['..', '__proto__', 'constructor', 'prototype'].includes(p)),
      'Nome inválido ou duplicado no XLSX.');
    nomes.add(name);
    return true;
  } });
}

function xml(partes, nome, raiz) {
  const dados = partes[nome];
  exigir(dados && dados.length < 6 * 1024 ** 2, 'Parte ausente ou muito grande: ' + nome);
  const fonte = utf8.decode(dados);
  exigir(!/<!DOCTYPE|<!ENTITY/i.test(fonte), 'Declarações XML não suportadas.');
  const doc = new DOMParser({ onError: () => { throw new Error('XML inválido em ' + nome); } })
    .parseFromString(fonte, 'application/xml');
  exigir(doc.documentElement.localName === raiz, 'Estrutura inesperada em ' + nome);
  return doc.documentElement;
}

const filhos = (pai, tipo) => Array.from(pai.childNodes)
  .filter(no => no.localName === tipo && no.namespaceURI === pai.namespaceURI);
const filho = (pai, tipo) => filhos(pai, tipo)[0];

function novo(pai, nome, antes = null) {
  const tag = pai.prefix ? pai.prefix + ':' + nome : nome;
  const no = pai.ownerDocument.createElementNS(pai.namespaceURI, tag);
  return pai.insertBefore(no, antes);
}

function posicao(ref) {
  const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  exigir(m, 'Endereço de célula inválido: ' + ref);
  const coluna = [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const linha = Number(m[2]);
  exigir(coluna <= 16384 && linha <= 1048576, 'Célula fora dos limites do Excel.');
  return { linha, coluna };
}

function endereco(linha, coluna) {
  let letras = '';
  while (coluna) {
    letras = String.fromCharCode(65 + (coluna - 1) % 26) + letras;
    coluna = Math.floor((coluna - 1) / 26);
  }
  return letras + linha;
}

function intervalo(ref) {
  const [de, ate = de, ...resto] = ref.toUpperCase().split(':');
  const a = posicao(de);
  const b = posicao(ate);
  exigir(resto.length === 0 && a.linha <= b.linha && a.coluna <= b.coluna, 'Intervalo inválido.');
  return [a, b];
}

function texto(no) {
  const direto = filho(no, 't');
  const valor = direto ? direto.textContent : filhos(no, 'r').map(r => filho(r, 't')?.textContent ?? '').join('');
  return valor.replace(/_x([a-fA-F0-9]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function ler(aba, dados, ref, partes) {
  const [a, b] = intervalo(ref);
  exigir((b.linha - a.linha + 1) * (b.coluna - a.coluna + 1) <= 1000, 'Leia até 1000 células por vez.');
  let strings;
  const celulas = {};
  for (const linha of filhos(dados, 'row')) {
    const n = Number(linha.getAttribute('r'));
    if (n < a.linha || n > b.linha) continue;
    for (const c of filhos(linha, 'c')) {
      const id = c.getAttribute('r');
      const { coluna } = posicao(id);
      if (coluna < a.coluna || coluna > b.coluna) continue;
      const t = c.getAttribute('t');
      const v = filho(c, 'v')?.textContent;
      let valor = v ?? null;
      if (t === 'inlineStr' && filho(c, 'is')) valor = texto(filho(c, 'is'));
      else if (t === 's' && v != null) {
        strings ??= filhos(xml(partes, 'xl/sharedStrings.xml', 'sst'), 'si');
        exigir(strings[Number(v)], 'Índice de texto compartilhado inválido.');
        valor = texto(strings[Number(v)]);
      } else if (t === 'b' && v != null) valor = v === '1' || v === 'true';
      else if ((!t || t === 'n') && v && Number.isFinite(Number(v))) valor = Number(v);
      const formula = filho(c, 'f');
      celulas[id] = formula ? { formula: formula.textContent, cache: valor } : valor;
    }
  }
  return { aba, celulas };
}

function entrada() {
  exigir(!process.stdin.isTTY, uso);
  const dados = Buffer.alloc(maxJson + 1);
  let total = 0;
  while (total <= maxJson) {
    const n = readSync(0, dados, total, dados.length - total);
    if (!n) break;
    total += n;
  }
  exigir(total <= maxJson, 'JSON muito grande.');
  return utf8.decode(dados.subarray(0, total));
}

function definir(c, valor) {
  exigir(valor === null || typeof valor === 'boolean' || Number.isFinite(valor) ||
    (typeof valor === 'string' && valor.length <= 32767 && valor.isWellFormed() &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(valor)), 'Valor incompatível com o Excel.');
  exigir(!Number.isInteger(valor) || Number.isSafeInteger(valor), 'Envie números inteiros longos como texto.');
  exigir(!filho(c, 'f') && !c.hasAttribute('cm') && !c.hasAttribute('vm'), 'Célula com fórmula ou metadados especiais.');
  for (const nome of ['v', 'is']) {
    const no = filho(c, nome);
    if (no) c.removeChild(no);
  }
  c.removeAttribute('t');
  const ext = filho(c, 'extLst') ?? null;
  if (typeof valor === 'string') {
    // Mesmo um texto iniciado por "=" deve permanecer texto.
    c.setAttribute('t', 'inlineStr');
    const t = novo(novo(c, 'is', ext), 't');
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    t.textContent = valor.replace(/_x([a-fA-F0-9]{4})_/g, '_x005F_x$1_').replace(/\r/g, '_x000D_');
  } else if (valor !== null) {
    if (typeof valor === 'boolean') c.setAttribute('t', 'b');
    novo(c, 'v', ext).textContent = String(Number(valor));
  }
}

function editar(planilha, dados, valores) {
  exigir(!filho(planilha, 'sheetProtection'), 'Não é possível editar uma aba protegida.');
  exigir(valores && typeof valores === 'object' && !Array.isArray(valores), uso);
  const mudancas = Object.entries(valores);
  exigir(mudancas.length > 0 && mudancas.length <= 500, 'Altere de 1 a 500 células por vez.');
  const limites = [];
  const mesclas = filho(planilha, 'mergeCells');
  if (mesclas) {
    for (const m of filhos(mesclas, 'mergeCell')) limites.push(intervalo(m.getAttribute('ref')));
  }
  const linhas = filhos(dados, 'row');
  const mapa = new Map();
  for (const linha of linhas) {
    const n = Number(linha.getAttribute('r'));
    exigir(n > 0 && !mapa.has(n), 'Numeração de linhas incompatível.');
    mapa.set(n, linha);
    let anterior = 0;
    for (const c of filhos(linha, 'c')) {
      const pos = posicao(c.getAttribute('r'));
      exigir(pos.linha === n && pos.coluna > anterior, 'Células fora de ordem ou repetidas na linha ' + n);
      anterior = pos.coluna;
      const f = filho(c, 'f');
      if (f?.hasAttribute('ref')) limites.push(intervalo(f.getAttribute('ref')));
    }
  }
  const dimensao = filho(planilha, 'dimension');
  const faixa = dimensao && intervalo(dimensao.getAttribute('ref'));
  const feitas = new Set();
  for (const [nome, valor] of mudancas) {
    const id = nome.toUpperCase();
    const { linha: n, coluna: k } = posicao(id);
    exigir(!feitas.has(id), 'Célula repetida: ' + id);
    feitas.add(id);
    exigir(!limites.some(([a, b]) => a.linha <= n && n <= b.linha && a.coluna <= k && k <= b.coluna),
      'A célula ' + id + ' pertence a uma mescla ou fórmula.');
    let linha = mapa.get(n);
    if (!linha) {
      const antes = filhos(dados, 'row').find(r => Number(r.getAttribute('r')) > n);
      linha = novo(dados, 'row', antes);
      linha.setAttribute('r', String(n));
      mapa.set(n, linha);
    }
    const celulas = filhos(linha, 'c');
    let c = celulas.find(no => no.getAttribute('r') === id);
    if (!c) {
      const antes = celulas.find(no => posicao(no.getAttribute('r')).coluna > k);
      c = novo(linha, 'c', antes ?? filho(linha, 'extLst'));
      c.setAttribute('r', id);
      linha.removeAttribute('spans');
    }
    definir(c, valor);
    if (faixa) {
      const [a, b] = faixa;
      a.linha = Math.min(a.linha, n);
      a.coluna = Math.min(a.coluna, k);
      b.linha = Math.max(b.linha, n);
      b.coluna = Math.max(b.coluna, k);
    }
  }
  if (faixa) dimensao.setAttribute('ref', faixa.map(p => endereco(p.linha, p.coluna)).join(':'));
  return [...feitas];
}

// A edição pode afetar outras abas. Um leitor pode confiar em <v> mesmo com
// fullCalcOnLoad. Na cópia, retire apenas resultados de fórmulas, nunca os
// valores de entrada. Preserve a fórmula e o estilo para o recálculo.
function invalidarResultados(raiz) {
  const dados = filho(raiz, 'sheetData');
  if (!dados || filho(raiz, 'sheetProtection')) return false;
  let mudou = false;
  for (const linha of filhos(dados, 'row')) {
    for (const c of filhos(linha, 'c')) {
      if (!filho(c, 'f')) continue;
      const valor = filho(c, 'v');
      if (!valor) continue;
      c.removeChild(valor);
      mudou = true;
    }
  }
  return mudou;
}

function solicitarRecalculo(livro) {
  let calculo = filho(livro, 'calcPr');
  if (!calculo) {
    // CT_Workbook exige calcPr após definedNames e antes de oleSize e demais opcionais.
    const anterior = filho(livro, 'definedNames') ?? filho(livro, 'externalReferences') ??
      filho(livro, 'functionGroups') ?? filho(livro, 'sheets');
    calculo = novo(livro, 'calcPr', anterior.nextSibling);
  }
  calculo.setAttribute('calcMode', 'auto');
  calculo.setAttribute('fullCalcOnLoad', '1');
  calculo.setAttribute('forceFullCalc', '1');
  calculo.setAttribute('calcCompleted', '0');
}

function gravarCopia(destino, bytes) {
  const temporario = posix.dirname(destino) + '/.tcf-' + randomUUID() + '.tmp';
  const fd = openSync(temporario, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // A criação do link é exclusiva, inclusive se outro escritor acabou de vencer.
    // Se o volume não aceitar links físicos, falhe sem tocar no destino.
    linkSync(temporario, destino);
  } finally {
    unlinkSync(temporario);
  }
}

function executar([acao, origem, aba, destino, json, ...resto]) {
  exigir(['abas', 'ler', 'editar'].includes(acao) && /\.xlsx$/i.test(origem ?? '') && !resto.length, uso);
  const partes = carregar(origem);
  const livro = xml(partes, 'xl/workbook.xml', 'workbook');
  const abas = filhos(filho(livro, 'sheets'), 'sheet');
  if (acao === 'abas') {
    exigir(aba === undefined, uso);
    return { abas: abas.map(s => s.getAttribute('name')) };
  }
  exigir(aba && destino, uso);
  // O Terminal do Mac também pode fornecer o nome em Unicode decomposto.
  const correspondentes = abas.filter(s => s.getAttribute('name').normalize() === aba.normalize());
  const folha = correspondentes.find(s => s.getAttribute('name') === aba) ??
    (correspondentes.length === 1 ? correspondentes[0] : null);
  exigir(folha, 'Aba não encontrada. Confira o nome com tcf-planilha abas.');
  const rels = xml(partes, 'xl/_rels/workbook.xml.rels', 'Relationships');
  const id = folha.getAttributeNS(relNs, 'id');
  const rel = filhos(rels, 'Relationship').find(r => r.getAttribute('Id') === id);
  exigir(id && rel && rel.getAttribute('TargetMode') !== 'External', 'Relação da aba não suportada.');
  const nome = posix.resolve('/xl', rel.getAttribute('Target')).slice(1);
  exigir(/^xl\/worksheets\/[^/]+\.xml$/.test(nome), 'Somente abas de dados são suportadas.');
  const planilha = xml(partes, nome, 'worksheet');
  const dados = filho(planilha, 'sheetData');
  exigir(dados, 'Aba sem estrutura de dados.');
  if (acao === 'ler') {
    exigir(json === undefined, uso);
    return ler(aba, dados, destino, partes);
  }
  exigir(/\.xlsx$/i.test(destino), uso);
  exigir(!Object.keys(partes).some(n => /^_xmlsignatures\/|vbaProject\.bin$/i.test(n)),
    'Não é possível editar planilhas assinadas ou com macros.');
  const alteradas = editar(planilha, dados, JSON.parse(json ?? entrada()));
  const serializar = no => Buffer.from(new XMLSerializer().serializeToString(no.ownerDocument));
  invalidarResultados(planilha);
  partes[nome] = serializar(planilha);
  for (const caminho of Object.keys(partes)) {
    if (caminho === nome || !/^xl\/worksheets\/[^/]+\.xml$/.test(caminho)) continue;
    const outra = xml(partes, caminho, 'worksheet');
    if (invalidarResultados(outra)) partes[caminho] = serializar(outra);
  }
  solicitarRecalculo(livro);
  partes['xl/workbook.xml'] = serializar(livro);
  gravarCopia(destino, zipSync(partes, { level: 4 }));
  return { saida: destino, alteradas, aviso: 'Recalcule e salve no Excel. As fórmulas foram preservadas e os valores em cache podem estar desatualizados até o recálculo.' };
}

try {
  const resposta = JSON.stringify(executar(process.argv.slice(2)));
  // O terminal do agente transporta 32 KiB. Não entregue JSON cortado à IA.
  exigir(Buffer.byteLength(resposta) < 32 * 1024, 'Resposta muito grande. Reduza o intervalo.');
  console.log(resposta);
} catch (erro) {
  const motivo = erro.code === 'EEXIST' ? 'O arquivo de saída já existe. Escolha outra cópia .xlsx.' :
    ['EACCES', 'EPERM'].includes(erro.code) ? 'Sem acesso à pasta. Confira Arquivos e Pastas em Privacidade e Segurança.' :
    erro.message;
  console.error('tcf-planilha: ' + motivo);
  process.exitCode = 1;
}
