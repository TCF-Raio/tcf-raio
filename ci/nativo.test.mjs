// Somente dados de teste e o próprio processo. Nenhum sinal, serviço ou autorização.
import test from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { criarProcessosMac } from '../proposta/apps/agent/sistema/processos-posix.mjs'
import { prepararBashMac } from '../proposta/apps/agent/sistema/terminal-mac.mjs'

const local = process.argv.includes('--ensaio-linux') && process.platform === 'linux' && !process.env.CI
const ambiente = { LANG:'en_US.UTF-8', LC_ALL:'C', TZ:'UTC', PATH:'/usr/bin:/bin' }
const origem = 'proposta/apps/agent/planilha-cli.mjs'
const dados = 'proposta/tests/amostra.xlsx'

test('Node e sistema têm a arquitetura nativa esperada', () => {
  assert.equal(process.version,'v22.23.2')
  if (local) return
  assert.equal(process.platform, 'darwin')
  assert.equal(process.arch, process.env.TCF_ARCH)
  const CPU = execFileSync('/usr/bin/uname',['-m'],{encoding:'utf8'}).trim()
  assert.equal(CPU, process.arch === 'arm64' ? 'arm64' : 'x86_64')
})

test('sysctl e ps confirmam geração, grupo e tempo de início do teste', { skip:local, timeout:20000 }, async () => {
  const mac = criarProcessosMac()
  const boot = await mac.geracao()
  assert.match(boot,/^[0-9A-F-]{36}$/)
  const id = await mac.identidade(process.pid)
  assert.ok(id && id.startsWith(boot + ':' + process.pid + ':'))
  // ps é transitório. Isolar o filho evita medir o próprio ps como parte do grupo.
  const filho=spawn(process.execPath,['-e',
    "process.stdin.resume();process.stdin.on('end',()=>process.exit(0));setTimeout(()=>process.exit(2),15000);console.log('ok')"
  ],{detached:true,stdio:['pipe','pipe','ignore'],env:ambiente})
  const fim=once(filho,'exit')
  try {
    await once(filho.stdout,'data')
    const pgid = Number(execFileSync('/bin/ps',['-o','pgid=','-p',String(filho.pid)],{env:ambiente,encoding:'utf8'}))
    assert.equal(pgid,filho.pid)
    const alvo=await mac.identidade(filho.pid)
    assert.ok(alvo)
    const membros = await mac.membrosDoGrupo(pgid)
    assert.ok(membros.some(m => m.pid===filho.pid && m.identidade===alvo))
    assert.equal(await mac.identidade(process.pid),id)
  } finally {
    filho.stdin.end()
    assert.equal((await fim)[0],0)
  }
  assert.equal(await mac.identidade(filho.pid),null)
  assert.deepEqual(await mac.membrosDoGrupo(filho.pid),[])
})

function pacote(t) {
  const raiz = mkdtempSync(join(realpathSync(tmpdir()), "TCF d'Água "))
  t.after(()=>rmSync(raiz,{recursive:true,force:true}))
  const node = join(raiz,'node')
  symlinkSync(process.execPath,node)
  copyFileSync('proposta/scripts/macos/tcf-mac',join(raiz,'tcf-mac'))
  const js = 'import {createRequire as cr} from "node:module";const require=cr(import.meta.url);'
  const b = buildSync({entryPoints:[origem],bundle:true,platform:'node',format:'esm',target:'node22',write:false,banner:{js},metafile:true})
  for (const p of Object.keys(b.metafile.inputs)) {
    assert.ok(p===origem || /^node_modules\/(?:fflate|@xmldom\/xmldom)\//.test(p),p)
  }
  assert.equal(b.outputFiles.length,1)
  assert.doesNotMatch(b.outputFiles[0].text,/configurador\.mjs|vigiarConfiguradorChatGPT|Create as a plugin|Criar como plugin/i)
  writeFileSync(join(raiz,'planilha-cli.mjs'),b.outputFiles[0].contents,{flag:'wx'})
  function rodar(comando,args=[],input='') {
    const script = prepararBashMac(comando,node)
    return spawnSync('/bin/bash',['--noprofile','--norc','-c',script,'ensaio',...args],{
      cwd:raiz, encoding:'utf8',env:{...ambiente,HOME:raiz},input,timeout:16000
    })
  }
  return {raiz,rodar}
}

function validarDiagnostico(d) {
  const leituras=[d.whatsappLocalizado,d.acessibilidadeNesteProcesso]
  assert.ok(leituras.every(v => v===true || v===false || v===null))
  const conclusivas=leituras.filter(v => typeof v==='boolean').length
  assert.ok(conclusivas>0,'As duas consultas nativas foram inconclusivas')
  assert.equal(d.processoConsultado,'osascript')
  assert.equal(d.acessibilidadeDoAplicativo,null)
  assert.equal(d.loginConfirmado,null)
  assert.equal(typeof d.orientacao,'string')
  assert.ok(d.orientacao.length>0)
  return conclusivas
}

test('a prova recusa duas respostas inconclusivas ou inferência de login e permissão', () => {
  const parcial={whatsappLocalizado:null,acessibilidadeNesteProcesso:false,
    processoConsultado:'osascript',acessibilidadeDoAplicativo:null,loginConfirmado:null,
    orientacao:'Confira o acesso.'}
  assert.equal(validarDiagnostico(parcial),1)
  assert.throws(()=>validarDiagnostico({...parcial,acessibilidadeNesteProcesso:null}),/inconclusivas/)
  assert.throws(()=>validarDiagnostico({...parcial,loginConfirmado:true}),assert.AssertionError)
  assert.throws(()=>validarDiagnostico({...parcial,acessibilidadeDoAplicativo:true}),assert.AssertionError)
})

test('atalho real do pacote executa JXA somente para diagnóstico', {skip:local,timeout:25000}, t => {
  const {rodar} = pacote(t)
  const ret = rodar('tcf-mac status')
  assert.ifError(ret.error)
  assert.equal(ret.status,0,ret.stderr)
  const total=validarDiagnostico(JSON.parse(ret.stdout))
  t.diagnostic(total+' de 2 consultas nativas conclusivas. Nenhum aplicativo aberto.')
  assert.equal(rodar('tcf-mac abrir').status,2)
})

test('Bash, pacote e XLSX preservam o original e recusam sobrescrita', {timeout:30000}, t => {
  const {raiz,rodar} = pacote(t)
  const a=join(raiz,'Origem 1.xlsx'),b=join(raiz,'Resultado.xlsx')
  copyFileSync(dados,a)
  const editar='tcf-planilha editar "$1" "Orçamento Goiás" "$2"'
  const conteudo=JSON.stringify({B2:8,C2:7.5})
  const gravar=rodar(editar,[a,b],conteudo)
  assert.ifError(gravar.error)
  assert.equal(gravar.status,0,gravar.stderr)
  assert.equal(statSync(b).mode & 0o777,0o600)
  const feito=readFileSync(b)
  const ler=rodar('tcf-planilha ler "$1" "Orçamento Goiás" B2:D2',[b])
  assert.equal(ler.status,0,ler.stderr)
  const {celulas} = JSON.parse(ler.stdout)
  assert.equal(celulas.B2,8)
  assert.equal(celulas.D2.formula,'B2*C2')
  assert.equal(celulas.D2.cache,null)
  for(const alvo of [b,a]) {
    const tentativa = rodar(editar,[a,alvo],JSON.stringify({B2:9}))
    assert.equal(tentativa.status,1)
    assert.match(tentativa.stderr,/já existe/)
  }
  assert.deepEqual(readFileSync(a),readFileSync(dados))
  assert.deepEqual(readFileSync(b),feito)
})
