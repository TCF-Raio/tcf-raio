// Ensaio de integração local. Usar Node 22 a partir de proposta/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, symlinkSync, rmSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'
import { prepararBashMac } from '../apps/agent/sistema/terminal-mac.mjs'

test('o atalho do terminal usa a ferramenta XLSX empacotada e respeita o original', (t) => {
  const pasta = mkdtempSync(join(tmpdir(), "TCF d'Água "))
  t.after(() => rmSync(pasta, { recursive: true, force: true }))
  const arquivo = 'apps/agent/planilha-cli.mjs'
  const js = 'import { createRequire as __tcfCriarRequire } from "node:module";const require=__tcfCriarRequire(import.meta.url);'
  const compilado = buildSync({
    entryPoints: [arquivo], bundle: true, platform: 'node', format: 'esm',
    target: 'node22', banner: { js }, write: false, metafile: true
  })
  assert.equal(compilado.outputFiles.length,1)
  const fontes = Object.keys(compilado.metafile.inputs)
  for (const fonte of fontes) {
    assert.ok(fonte === arquivo || /^\.\.\/node_modules\/(fflate|@xmldom\/xmldom)\//.test(fonte), fonte)
  }
  const cli = compilado.outputFiles[0].text
  assert.doesNotMatch(cli, /vigiarConfiguradorChatGPT|configurador\.mjs|Create as a plugin|Criar como plugin/i)
  writeFileSync(join(pasta, 'planilha-cli.mjs'), cli, { flag: 'wx' })
  const node = join(pasta, 'node')
  symlinkSync(process.execPath, node)
  const original = join(pasta, "Custo d'Água.xlsx")
  const saida = join(pasta, 'Cópia nova.xlsx')
  copyFileSync('tests/amostra.xlsx',original)
  const inicial = readFileSync(original)
  function executar(comando, args, input='') {
    const fonte = prepararBashMac(comando, node)
    const ret = spawnSync('/bin/bash', ['--noprofile','--norc','-c',fonte,'ensaio',...args], {
      cwd: pasta, input, encoding: 'utf8', timeout: 6000, env: { PATH: '', HOME: pasta, LANG:'C.UTF-8' }
    })
    assert.ifError(ret.error)
    return ret
  }
  const ler = 'tcf-planilha ler "$1" "Orçamento Goiás" A2:E2'
  const editar = 'tcf-planilha editar "$1" "Orçamento Goiás" "$2"'
  const dados = JSON.stringify({B2:8,E2:'=teste literal çç',C2:25.75})
  const antes = executar(ler, [original])
  assert.equal(antes.status,0,antes.stderr)
  assert.equal(JSON.parse(antes.stdout).celulas.B2,3)
  const gravacao = executar(editar,[original,saida],dados)
  assert.equal(gravacao.status,0,gravacao.stderr)
  const leitura = executar(ler,[saida])
  assert.equal(leitura.status,0,leitura.stderr)
  const linha = JSON.parse(leitura.stdout).celulas
  assert.equal(linha.B2,8)
  assert.equal(linha.C2,25.75)
  assert.equal(linha.E2,'=teste literal çç')
  assert.equal(linha.D2.formula,'B2*C2')
  const indevida = executar(editar,[original,original],dados)
  assert.equal(indevida.status,1)
  assert.match(indevida.stderr,/já existe/)
  assert.deepEqual(readFileSync(original),inicial)
})
