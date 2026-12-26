// Gera a imagem lateral (164x314, BMP 24 bits) das páginas «Instalar» e «Pronto» do
// TCF-Raio-Instalar.exe: fundo do site (#212121) com a logo oficial no centro.
// Uso: node imagem-lateral.mjs marca/tcf-raio-logo-256.png saida.bmp
// Sem dependências: lê o PNG (RGBA 8 bits, sem entrelaçamento) com o zlib do Node.
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const [entrada, saida] = process.argv.slice(2);
if (!entrada || !saida) { console.error('Uso: node imagem-lateral.mjs <logo-256.png> <saida.bmp>'); process.exit(1); }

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
if (logo.w !== 256 || logo.h !== 256) throw new Error('use a logo de 256x256');
const L = 164, A = 314, fundo = [0x21, 0x21, 0x21], lado = 128, x0 = (L - lado) >> 1, y0 = 72;
const img = Buffer.alloc(L * A * 3);
for (let i = 0; i < L * A; i++) img.set(fundo, i * 3);
// Reduz 256 -> 128 pela média de 2x2 (com alfa) e compõe sobre o fundo.
for (let y = 0; y < lado; y++) for (let x = 0; x < lado; x++) {
  let r = 0, g = 0, bl = 0, al = 0;
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const i = ((y * 2 + dy) * 256 + x * 2 + dx) * 4, a = logo.px[i + 3];
    r += logo.px[i] * a; g += logo.px[i + 1] * a; bl += logo.px[i + 2] * a; al += a;
  }
  const alfa = al / (4 * 255), cor = al ? [r / al, g / al, bl / al] : fundo;
  const o = ((y0 + y) * L + x0 + x) * 3;
  for (let k = 0; k < 3; k++) img[o + k] = Math.round(cor[k] * alfa + fundo[k] * (1 - alfa));
}
// BMP 24 bits de baixo para cima, em BGR; 164*3 = 492 bytes por linha (já múltiplo de 4).
const linhaBmp = L * 3, cab = Buffer.alloc(54);
cab.write('BM', 0, 'ascii'); cab.writeUInt32LE(54 + linhaBmp * A, 2); cab.writeUInt32LE(54, 10);
cab.writeUInt32LE(40, 14); cab.writeInt32LE(L, 18); cab.writeInt32LE(A, 22); cab.writeUInt16LE(1, 26); cab.writeUInt16LE(24, 28);
cab.writeUInt32LE(linhaBmp * A, 34); cab.writeInt32LE(2835, 38); cab.writeInt32LE(2835, 42);
const corpo = Buffer.alloc(linhaBmp * A);
for (let y = 0; y < A; y++) for (let x = 0; x < L; x++) {
  const s = (y * L + x) * 3, d = (A - 1 - y) * linhaBmp + x * 3;
  corpo[d] = img[s + 2]; corpo[d + 1] = img[s + 1]; corpo[d + 2] = img[s];
}
writeFileSync(saida, Buffer.concat([cab, corpo]));
