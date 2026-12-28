import test from 'node:test';
import assert from 'node:assert/strict';
import {
  criarProcessosMac, criarProcessosLinux, processosDaCamada, processosDoSistema,
  processosLinux, processosMac,
} from '../apps/agent/sistema/processos-posix.mjs';

const boot = 'abcd1234-5678-9012-abcd-123456789abc';
const inicio = 'Wed Dec  2 01:02:03 2026';
const identidade = pid => [boot.toUpperCase(), pid, inicio].join(':');
const sysctl = ['/usr/sbin/sysctl', '-n', 'kern.bootsessionuuid'];
const ps = ['/bin/ps', '-o', 'stat=,lstart=', '-p', '42'];
const grupo = ['/bin/ps', '-A', '-o', 'pid=,pgid=,stat=,lstart='];
const outro = inicio.replace('01:02:03', '01:02:04');

function simular(...respostas) {
  const chamadas = [];
  const mac = criarProcessosMac({
    execFile(bin, args, { env, timeout, maxBuffer, killSignal }, fim) {
      chamadas.push([bin, ...args, env.LC_ALL, env.TZ, timeout, maxBuffer, killSignal]);
      const valor = respostas.shift();
      if (valor instanceof Error) fim(valor);
      else if (Array.isArray(valor)) fim(null, ...valor);
      else fim(null, valor);
    },
  });
  return { mac, conferir(...esperadas) {
    assert.deepEqual(chamadas, esperadas.map(args => [...args, 'C', 'UTC', 2000, 4194304, 'SIGKILL']));
  } };
}

test('Mac compartilha uma consulta de boot e distingue reutilização do PID', async () => {
  const { mac, conferir } = simular(Buffer.from(boot + '\n'), 'S+ ' + inicio, 'R ' + inicio, 'R ' + outro, 'S ' + outro);
  assert.deepEqual(await Promise.all([mac.geracao(), mac.identidade(42)]), [boot.toUpperCase(), identidade(42)]);
  assert.equal(await mac.identidade(42), identidade(42).replace(inicio, outro));
  conferir(sysctl, ps, ps, ps, ps);
});

test('Mac rejeita identificadores inválidos e tenta novamente após boot inconclusivo', async () => {
  const { mac, conferir } = simular(new Error('prazo'), boot.replace(/\w/g, '0'), 'inválido', boot, '? ' + inicio, 'H ' + inicio);
  for (const id of [-1, 0, 1.5, '42']) {
    assert.equal(await mac.identidade(id), null);
    assert.deepEqual(await mac.membrosDoGrupo(id), []);
  }
  assert.equal(await mac.identidade(42), null);
  await assert.rejects(mac.membrosDoGrupo(42), /inconclusiva/);
  assert.equal(await mac.identidade(42), null);
  assert.equal(await mac.identidade(42), identidade(42));
  conferir(sysctl, sysctl, sysctl, sysctl, ps, ps);
});

test('Mac rejeita zumbi, estado ou data inválidos, saída ambígua e falha de ps', async () => {
  for (const saida of ['Z+ ' + inicio, 'X ' + inicio, 'S sem data', 'R ' + inicio + '\nS ' + inicio, new Error('prazo')]) {
    const { mac, conferir } = simular(boot, saida);
    assert.equal(await mac.identidade(42), null);
    conferir(sysctl, ps);
  }
});

test('Mac não confirma identidade se o PID muda, morre ou a revalidação falha', async () => {
  for (const segunda of ['S ' + outro, 'Z ' + inicio, '', new Error('prazo')]) {
    const { mac, conferir } = simular(boot, 'R ' + inicio, segunda);
    assert.equal(await mac.identidade(42), null);
    conferir(sysctl, ps, ps);
  }
});

test('Mac revalida em lote, aceita reordenação e distingue grupo vazio', async () => {
  const linhas = ['42 7 H', '43 7 ?', '44 8 S', '45 7 Z', '0 0 R'].map(l => l + ' ' + inicio);
  const vazio = linhas.slice(2).join('\n');
  const { mac, conferir } = simular(boot, linhas.join('\r\n'), linhas.reverse().join('\n'), vazio, vazio);
  assert.deepEqual(await mac.membrosDoGrupo(7), [42, 43].map(pid => ({ pid, identidade: identidade(pid) })));
  assert.deepEqual(await mac.membrosDoGrupo(7), []);
  conferir(sysctl, grupo, grupo, grupo, grupo);
});

test('Mac rejeita consulta incompleta sem apagar os membros conhecidos pelo chamador', async () => {
  const linha = '42 7 S ' + inicio;
  const timeout = Object.assign(new Error('prazo'), { killed: true, signal: 'SIGKILL' });
  for (const respostas of [
    [new Error('ps')], [timeout], [''], ['lixo'], [[linha, 'saída parcial']],
    [linha + '\n46 7 X ' + inicio], [linha + '\n' + linha],
    [linha, timeout], [linha, '42 7 R ' + outro], [linha, '42 8 R ' + inicio], [linha, '42 7 Z ' + inicio],
    [linha, linha + '\n43 7 R ' + inicio], ['42 8 R ' + inicio, linha],
  ]) {
    const { mac, conferir } = simular(boot, ...respostas);
    const conhecidos = [{ pid: 42, identidade: identidade(42) }];
    let membros = conhecidos;
    await assert.rejects(async () => { membros = await mac.membrosDoGrupo(7); }, /inconclusiva/);
    assert.equal(membros, conhecidos);
    conferir(sysctl, ...respostas.map(() => grupo));
  }
});

test('Linux usa somente /proc simulado e exclui mortos, ausentes e outro grupo', async () => {
  const arquivos = new Map([['/proc/sys/kernel/random/boot_id', boot + '\n']]);
  for (const [pid, estado, grupo] of [[7, 'R', 7], [8, 'Z', 7], [9, 'X', 7], [10, 'S', 8]]) {
    arquivos.set('/proc/' + pid + '/stat', pid + ' (nome ) difícil) ' + [estado, 1, grupo, ...Array(16).fill(0), 456].join(' '));
  }
  const linux = criarProcessosLinux({
    readdir: async dir => dir === '/proc' ? ['7', '8', '9', '10', '11', 'self'] : [],
    readFile: async caminho => arquivos.get(caminho),
  });
  assert.deepEqual(await linux.membrosDoGrupo(7), [{ pid: 7, identidade: boot + ':456' }]);
  assert.equal(await linux.identidade(11), null);
});

test('seleção separa Mac e Linux e rejeita camada POSIX herdada pelo Windows', () => {
  assert.equal(processosDoSistema('darwin'), processosMac);
  assert.equal(processosDoSistema('linux'), processosLinux);
  assert.equal(processosDoSistema('win32'), null);
  assert.equal(processosDaCamada({ nome: 'windows', processos: processosLinux }), null);
  assert.equal(processosDaCamada({ nome: 'mac' }), processosMac);
  assert.equal(processosDaCamada({ nome: 'linux' }), processosLinux);
  assert.deepEqual([processosMac.PIPE_BUF, processosLinux.PIPE_BUF], [512, 4096]);
});
