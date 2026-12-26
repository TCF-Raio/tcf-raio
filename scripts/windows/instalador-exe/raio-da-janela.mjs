// Gera a silhueta do raio (PNG 512x512, branco com alfa) usada como marca-d'água na janela do
// TCF-Raio-Instalar.exe. O contorno sai da PRÓPRIA logo oficial: a mancha escura ligada ao centro
// do quadrado dourado. Nada é desenhado à mão; trocar a logo troca o raio.
// Uso: node raio-da-janela.mjs marca/tcf-raio-logo-1024.png saida.png
// Sem dependências: lê e grava PNG (RGBA 8 bits, sem entrelaçamento) com o zlib do Node.
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const [entrada, saida] = process.argv.slice(2);
if (!entrada || !saida) { console.error('Uso: node raio-da-janela.mjs <logo-1024.png> <saida.png>'); process.exit(1); }

function lerPng(arquivo) {
  const b = readFileSync(arquivo);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('não é PNG');
  let pos = 8, w = 0, h = 0;
  const dados = [];
  while (pos < b.length) {
    const tam = b.readUInt32BE(pos), tipo = b.toString('ascii', pos + 4, pos + 8), corpo = b.subarray(pos + 8, pos + 8 + tam);
    if (tipo === 'IHDR') {
      w = corpo.readUInt32BE(0); h = corpo.readUInt32BE(4);
      if (corpo[8] !== 8 || corpo[9] !== 6 || corpo[12] !== 0) throw new Error('esperado PNG RGBA 8 bits sem entrelaçamento');
    } else if (tipo === 'IDAT') dados.push(corpo);
    else if (tipo === 'IEND') break;
    pos += 12 + tam;
  }
  const bruto = inflateSync(Buffer.concat(dados)), linha = w * 4, px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const filtro = bruto[y * (linha + 1)], src = y * (linha + 1) + 1;
    for (let x = 0; x < linha; x++) {
      const a = x >= 4 ? px[y * linha + x - 4] : 0, c0 = y > 0 ? px[(y - 1) * linha + x] : 0;
      const c = x >= 4 && y > 0 ? px[(y - 1) * linha + x - 4] : 0, v = bruto[src + x];
      let r;
      if (filtro === 0) r = v;
      else if (filtro === 1) r = v + a;
      else if (filtro === 2) r = v + c0;
      else if (filtro === 3) r = v + ((a + c0) >> 1);
      else if (filtro === 4) { const p = a + c0 - c, pa = Math.abs(p - a), pb = Math.abs(p - c0), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? c0 : c); }
      else throw new Error('filtro PNG desconhecido');
      px[y * linha + x] = r & 255;
    }
  }
  return { w, h, px };
}

const logo = lerPng(entrada);
if (logo.w !== 1024 || logo.h !== 1024) throw new Error('use a logo de 1024x1024');
const N = 1024, LIMITE = 70;
const escuro = (i) => logo.px[i * 4 + 3] > 200 && (logo.px[i * 4] * 299 + logo.px[i * 4 + 1] * 587 + logo.px[i * 4 + 2] * 114) / 1000 < LIMITE;
// Mancha escura ligada ao centro (o raio); a borda escura do quadrado não toca nela.
const dentro = new Uint8Array(N * N), fila = new Int32Array(N * N);
let ini = 0, fim = 0;
const centro = (N >> 1) * N + (N >> 1);
if (!escuro(centro)) throw new Error('o centro da logo não é o raio: confira a logo');
dentro[centro] = 1; fila[fim++] = centro;
while (ini < fim) {
  const i = fila[ini++], x = i % N, y = (i / N) | 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
    const j = ny * N + nx;
    if (!dentro[j] && escuro(j)) { dentro[j] = 1; fila[fim++] = j; }
  }
}
if (fim < N * N * 0.08 || fim > N * N * 0.4) throw new Error('a mancha do raio saiu com tamanho estranho (' + fim + ' pontos)');
// 1024 -> 512 pela média de 2x2: a borda fica suave.
const M = 512, bruto = Buffer.alloc(M * (M * 4 + 1));
for (let y = 0; y < M; y++) {
  const o = y * (M * 4 + 1);
  bruto[o] = 0;
  for (let x = 0; x < M; x++) {
    const a = dentro[(y * 2) * N + x * 2] + dentro[(y * 2) * N + x * 2 + 1] + dentro[(y * 2 + 1) * N + x * 2] + dentro[(y * 2 + 1) * N + x * 2 + 1];
    const p = o + 1 + x * 4;
    bruto[p] = 255; bruto[p + 1] = 255; bruto[p + 2] = 255; bruto[p + 3] = Math.round(a * 255 / 4);
  }
}
const parte = (tipo, corpo) => {
  const t = Buffer.from(tipo, 'ascii'), tam = Buffer.alloc(4), soma = Buffer.alloc(4);
  tam.writeUInt32BE(corpo.length); soma.writeUInt32BE(crc32(Buffer.concat([t, corpo])) >>> 0);
  return Buffer.concat([tam, t, corpo, soma]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(M, 0); ihdr.writeUInt32BE(M, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync(saida, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), parte('IHDR', ihdr), parte('IDAT', deflateSync(bruto, { level: 9 })), parte('IEND', Buffer.alloc(0))]));
