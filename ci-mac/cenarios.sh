#!/bin/bash
# Cenários de falha provocada (fase 3). Uso: cenarios.sh <a|b|c|d|e>
# Cada um grava «OK …» ou «FALHA …» em $PROVAS/cenarios.txt; o passo Veredito deixa a rodada vermelha com qualquer FALHA.
# Nunca imprime o conteúdo de vinculo.json (tem a chave do aparelho): só o sha256 para provar que não mudou.
set -u
base="$HOME/Library/Application Support/TCF Raio"
lib="$base/programa"
estado="$base/estado"
plist="$HOME/Library/LaunchAgents/br.com.tcfraio.agente.plist"
dominio="gui/$(id -u)"
site="http://127.0.0.1:$PORTA"
res="$PROVAS/cenarios.txt"
ok() { echo "OK   $*" | tee -a "$res"; }
falha() { echo "FALHA $*" | tee -a "$res"; }
janela_na_tela() { "$JANELAS" | awk -F'\t' '$3=="\"TCF Raio\""' | grep -q .; }
espera_janela() { # espera_janela <s>
  for _ in $(seq 1 "$1"); do janela_na_tela && return 0; sleep 1; done
  return 1
}
nossos() { /bin/ps -axo pid=,args= | grep -F -- "$lib/node $lib/" | grep -v grep; }
# Impressão digital da CHAVE do aparelho em vinculo.json (o agente reescreve outros campos, como o estado do convite).
soma() { node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const k=c.privateKey??c.device??null;if(!k)process.exit(1);console.log(require("crypto").createHash("sha256").update(JSON.stringify(k)).digest("hex"))' "$1" 2>/dev/null; }
instalar() { # instalar <log>
  curl -fsSL "$site/instalar-mac.sh" -o "$RUNNER_TEMP/instalar-mac.sh"
  TCF_RAIO_ORIGEM="$site" bash "$RUNNER_TEMP/instalar-mac.sh" >"$1" 2>&1
}
fechar_tudo() { # deixa o Mac sem TCF Raio rodando (agente e janela), como depois de um desligamento
  launchctl bootout "$dominio" "$plist" >/dev/null 2>&1 || true
  pkill -TERM -f "$lib/node $lib/" 2>/dev/null || true
  pkill -TERM -f "$base/vidro/electron/Electron.app/" 2>/dev/null || true
  sleep 3
}

case "$1" in
a)
  # kill -9 no instalador durante o download do vidro; instalar de novo tem de terminar, abrir a janela e manter estado/.
  antes=$(soma "$estado/vinculo.json")
  fechar_tudo
  rm -rf "$base/vidro"   # força o download do vidro de novo
  curl -fsSL "$site/instalar-mac.sh" -o "$RUNNER_TEMP/instalar-mac.sh"
  : >"$PROVAS/cenario-a-1.log"
  TCF_RAIO_ORIGEM="$site" bash "$RUNNER_TEMP/instalar-mac.sh" >"$PROVAS/cenario-a-1.log" 2>&1 &
  pai=$!
  pegou=0
  for _ in $(seq 1 1200); do
    if grep -q 'Baixando a janela' "$PROVAS/cenario-a-1.log"; then
      sh_pid=$(pgrep -f 'TCF Raio/instalar.sh' | head -1)
      curl_pid=$(pgrep -f 'electron-v.*darwin.*zip' | head -1)
      kill -9 $sh_pid $curl_pid "$pai" 2>/dev/null && pegou=1
      break
    fi
    kill -0 "$pai" 2>/dev/null || break
    sleep 0.05
  done
  sleep 1
  echo "--- depois do kill -9 ---" >>"$PROVAS/cenario-a-1.log"
  ls -la "$base" >>"$PROVAS/cenario-a-1.log" 2>&1
  if [ "$pegou" != 1 ] || [ ! -d "$base/instalacao.lock.d" ]; then falha "a) o kill -9 não pegou o meio do download (pegou=$pegou; trava: $(ls -d "$base/instalacao.lock.d" 2>&1))"; exit 0; fi
  instalar "$PROVAS/cenario-a-2.log"; codigo=$?
  echo "código $codigo" >>"$PROVAS/cenario-a-2.log"
  if [ "$codigo" != 0 ]; then falha "a) 2ª instalação depois do kill -9 saiu com $codigo"; exit 0; fi
  grep -q 'parou no meio' "$PROVAS/cenario-a-2.log" || echo '(aviso de recuperação não apareceu no registro)' >>"$res"
  espera_janela 45 && j=1 || j=0
  bash ci-mac/provas.sh foto 10a-depois-do-kill9
  depois=$(soma "$estado/vinculo.json")
  sobras=$(ls -d "$base"/.instalacao.* "$base/instalacao.lock.d" 2>/dev/null | wc -l | tr -d ' ')
  vidro=$(cat "$base/vidro/electron/tcf-runtime.txt" 2>/dev/null | cut -c1-12)
  if [ "$j" = 1 ] && [ "$antes" = "$depois" ] && [ -n "$antes" ] && [ "$sobras" = 0 ] && [ -n "$vidro" ]; then
    ok "a) kill -9 no download do vidro → 2ª instalação terminou, janela na tela, mesma chave do aparelho em vinculo.json (sha ${antes:0:12}), sem trava/diário, vidro instalado"
  else falha "a) janela=$j mesma_chave=$([ -n "$antes" ] && [ "$antes" = "$depois" ] && echo sim || echo não) sobras=$sobras vidro=[$vidro]"; fi
  ;;
b)
  # Trava de execução com PID de outro processo vivo (como depois de um boot): o agente tem de ligar.
  fechar_tudo
  sleep 600 & alheio=$!
  mkdir -p "$estado/instance.lock.d"; printf '%s\n' "$alheio" >"$estado/instance.lock.d/pid"
  launchctl bootstrap "$dominio" "$plist"
  ligou=0
  for _ in $(seq 1 30); do
    if pgrep -f "$lib/node $lib/desktop.mjs" >/dev/null && [ "$(cat "$estado/instance.lock.d/pid" 2>/dev/null)" != "$alheio" ]; then ligou=1; break; fi
    sleep 1
  done
  bash ci-mac/provas.sh processos 10b-trava-alheia
  if [ "$ligou" = 1 ] && kill -0 "$alheio" 2>/dev/null; then ok "b) trava com PID $alheio (sleep vivo, alheio) → agente ligou e o processo alheio não foi tocado"
  else falha "b) agente não ligou com a trava alheia (ligou=$ligou)"; fi
  kill "$alheio" 2>/dev/null || true
  ;;
c)
  # vinculo.json com pairState expired + reinstalar: a janela tem de aparecer.
  fechar_tudo
  [ -f "$estado/vinculo.json" ] || { falha "c) sem vinculo.json para vencer"; exit 0; }
  node -e '
    const fs = require("fs"), f = process.argv[1], c = JSON.parse(fs.readFileSync(f, "utf8"));
    c.pairState = "expired"; c.expires = 0; if (!c.verification) c.verification = c.origin + "/vincular";
    fs.writeFileSync(f, JSON.stringify(c), { mode: 0o600 });
    console.log("vinculo.json marcado como vencido; campos: " + Object.keys(c).sort().join(","));
  ' "$estado/vinculo.json" | tee -a "$PROVAS/cenario-c.log"
  instalar "$PROVAS/cenario-c.log"; codigo=$?
  if espera_janela 45; then j=1; else j=0; fi
  bash ci-mac/provas.sh foto 10c-vencido-reinstalado
  bash ci-mac/provas.sh processos 10c-vencido-reinstalado
  if [ "$codigo" = 0 ] && [ "$j" = 1 ]; then ok "c) convite vencido + reinstalar → janela na tela (partida --atualizado)"
  else falha "c) código $codigo, janela=$j"; fi
  ;;
d)
  # Desinstalar com a janela aberta e com um processo durável (executor de verdade, comando sleep 600).
  # Diagnóstico (sem segredos): estado do convite e o que a 2ª instância responde ao ícone.
  node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log("vinculo.json: pairState="+c.pairState+" expira_em_s="+Math.round(((c.expires||0)-Date.now())/1000)+" verification="+Boolean(c.verification)+" device="+Boolean(c.device))' "$estado/vinculo.json" >"$PROVAS/cenario-d-icone.log" 2>&1
  /bin/ps -axo pid,etime,args | grep -F "$lib/" | grep -v grep >>"$PROVAS/cenario-d-icone.log"
  if ! janela_na_tela; then
    "$HOME/Applications/TCF Raio.app/Contents/MacOS/tcf-raio-agent" >>"$PROVAS/cenario-d-icone.log" 2>&1
    echo "ícone: código $?" >>"$PROVAS/cenario-d-icone.log"
    if espera_janela 30; then ok "d0) ícone com o agente esperando em silêncio → janela na tela"
    else
      falha "d0) ícone com o agente esperando em silêncio não mostrou a janela em 30 s (ver cenario-d-icone.log)"
      tail -n 8 "$HOME/Library/Logs/TCF Raio/agente.log" >>"$PROVAS/cenario-d-icone.log" 2>&1
      bash ci-mac/provas.sh foto 10d0-icone-sem-janela
      # Para seguir com o cenário d: a janela pelas Configurações.
      nohup "$lib/tcf-raio-agent" --permissoes >/dev/null 2>&1 &
      espera_janela 30
    fi
  fi
  id=$(uuidgen | tr 'A-Z' 'a-z'); dir="$RUNNER_TEMP/processos/$id"; mkdir -p "$dir"; chmod 700 "$RUNNER_TEMP/processos" "$dir"
  node -e '
    const fs = require("fs"), [dir, home] = process.argv.slice(1);
    fs.writeFileSync(dir + "/pedido.json", JSON.stringify({ comando: "sleep 600", pasta: home, duracao_max_s: 900, digest: "teste" }));
    fs.writeFileSync(dir + "/estado.json", JSON.stringify({ estado: "rodando", pid_executor: null, pid: null, pgid: null, inicio: new Date().toISOString(), fim: null, codigo_saida: null, sinal: null, bytes_saida: 0, cursor_mais_antigo: 0, truncado_no_disco: false }));
  ' "$dir" "$HOME"
  nohup "$lib/node" "$lib/processo-executor.mjs" "$dir" >/dev/null 2>&1 &
  sleep 4
  { echo '### antes de desinstalar'; nossos; pgrep -fl 'sleep 600'; cat "$dir/estado.json" 2>/dev/null | head -c 600; echo; } >"$PROVAS/cenario-d.log" 2>&1
  executor=$(pgrep -f "$lib/node $lib/processo-executor.mjs" | head -1)
  j0=0; janela_na_tela && j0=1
  /bin/sh "$lib/desinstalar.sh" --manter-vinculo >>"$PROVAS/cenario-d.log" 2>&1; codigo=$?
  sleep 2
  { echo "### depois: código $codigo"; nossos; pgrep -fl 'sleep 600'; ls -la "$base"; } >>"$PROVAS/cenario-d.log" 2>&1
  bash ci-mac/provas.sh foto 10d-desinstalado-com-trabalho
  resto=$(nossos | wc -l | tr -d ' ')
  if [ "$codigo" = 0 ] && [ -n "$executor" ] && [ "$j0" = 1 ] && [ "$resto" = 0 ] && ! janela_na_tela && [ ! -e "$lib" ]; then
    ok "d) desinstalar com a janela aberta e o executor $executor (sleep 600) → removido, nenhum processo da instalação nem janela sobrou"
  else falha "d) código=$codigo executor=[$executor] janela_antes=$j0 processos_restantes=$resto programa_existe=$([ -e "$lib" ] && echo sim || echo não)"; fi
  pkill -f 'sleep 600' 2>/dev/null || true
  ;;
e)
  # Instalar duas vezes seguidas e desinstalar duas vezes.
  instalar "$PROVAS/cenario-e-1.log"; c1=$?
  instalar "$PROVAS/cenario-e-2.log"; c2=$?
  frente() { /usr/bin/lsappinfo info -only name "$(/usr/bin/lsappinfo front)" 2>/dev/null | tr -d '\n'; }
  echo "app na frente antes de procurar a janela: $(frente)" | tee -a "$PROVAS/cenario-e-2.log"
  espera_janela 45 && j=1 || j=0
  echo "app na frente depois: $(frente); janela=$j" | tee -a "$PROVAS/cenario-e-2.log"
  [ "$j" = 1 ] || { bash ci-mac/provas.sh foto 10e-sem-janela; bash ci-mac/provas.sh processos 10e-sem-janela; tail -n 12 "$HOME/Library/Logs/TCF Raio/agente.log" >>"$PROVAS/cenario-e-2.log" 2>&1; }
  /bin/sh "$lib/desinstalar.sh" >"$PROVAS/cenario-e-3.log" 2>&1; c3=$?
  # O desinstalar.sh foi apagado junto com o programa: a 2ª remoção usa a cópia do pacote baixado.
  pacote=$(mktemp -d); curl -fsSL "$site/download/tcf-raio-macos-$TCF_ARCH-latest.tar.gz" | tar -xz -C "$pacote"
  /bin/sh "$pacote/TCF Raio/desinstalar.sh" >"$PROVAS/cenario-e-4.log" 2>&1; c4=$?
  resto=$(nossos | wc -l | tr -d ' ')
  if [ "$c1$c2$c3$c4" = 0000 ] && [ "$j" = 1 ] && [ "$resto" = 0 ] && [ ! -e "$lib" ] && [ ! -e "$plist" ]; then
    ok "e) instalar 2× seguidas (janela na tela) e desinstalar 2× → todos com código 0, nada sobrou"
  else falha "e) códigos $c1 $c2 $c3 $c4, janela=$j, processos=$resto"; fi
  ;;
esac
exit 0
