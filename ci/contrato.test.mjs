// A prova usa apenas três trechos do supervisor público. Não inicia o supervisor.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { criarProcessosMac } from '../proposta/apps/agent/sistema/processos-posix.mjs'

const fonte = 'apps/agent/processo-executor.mjs'
const sha = s => createHash('sha256').update(s).digest('hex')
function obter(t) {
  const original = readFileSync(join('referencia',fonte))
  assert.equal(sha(original),'27765814cbef8a4754d2548059c6d1bbee7e47540c21bfd9afbec998e757de47')
  const cwd = mkdtempSync(join(tmpdir(),'tcf-executor-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  mkdirSync(join(cwd,'apps/agent'),{recursive:true})
  writeFileSync(join(cwd,fonte),original,{flag:'wx'})
  for (const op of [['--check'],[]]) {
    execFileSync('git',['apply',...op,resolve('ci/executor-mac.patch')],{cwd})
  }
  const texto = readFileSync(join(cwd,fonte),'utf8')
  assert.equal(sha(texto),'4f1d5bcacf57d876052cf2df1c576ba0373aafa7b7f54c4c122bbc86e5f2323d')
  execFileSync(process.execPath,['--check',join(cwd,fonte)])
  function trecho(inicio,fim) {
    const i=texto.indexOf(inicio), j=texto.indexOf(fim,i+1)
    assert.ok(i>=0 && j>i)
    return texto.slice(i,j)
  }
  return new Function('state','processos','finish',
    'const groupMembers=(pgid,p)=>p.membrosDoGrupo(pgid);\n'+
    trecho('const membrosDe =','const sinalizar =')+
    trecho('const rememberMembers =','let complete;')+
    'return {rememberMembers, fechar:async()=>{\n'+
    trecho('const remaining = await membrosDe(state.pgid);','\n    }')+'}}')
}

test('executor conserva a última lista e o prazo quando a consulta do grupo falha',async t=>{
  const executar=obter(t)
  const sentinela={pid:10,identidade:'anterior'}
  const membros=[sentinela,{pid:11,identidade:'observado'}]
  const state={pgid:8,sentinela_pid:10,membros}
  let finais=0
  const mac=criarProcessosMac({execFile(bin,args,opts,fim){
    if(bin.endsWith('sysctl')) return fim(null,'ABCD1234-5678-9012-ABCD-123456789ABC')
    fim(new Error('ps indisponível'))
  }})
  const falha=executar(state,mac,()=>{finais++})
  await falha.rememberMembers()
  await falha.fechar()
  assert.equal(state.membros,membros)
  assert.equal(finais,0)
  const vazio=executar(state,{membrosDoGrupo:async()=>[]},()=>{finais++})
  await vazio.rememberMembers()
  assert.deepEqual(state.membros,[sentinela])
  await vazio.fechar()
  assert.equal(finais,1)
  const inesperado=executar(state,{membrosDoGrupo:async()=>{throw Error('falha desconhecida')}},()=>{finais++})
  await assert.rejects(inesperado.rememberMembers(),/falha desconhecida/)
  assert.equal(finais,1)
})
