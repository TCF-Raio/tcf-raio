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
# Como no Terminal de um Mac em português (h): o instalador roda com pt_BR; o launchd sobe o lançador sem idioma.
pt() { LANG=pt_BR.UTF-8 LC_ALL=pt_BR.UTF-8 "$@"; }
instalar() { # instalar <log>
  curl -fsSL "$site/instalar-mac.sh" -o "$RUNNER_TEMP/instalar-mac.sh"
  TCF_RAIO_ORIGEM="$site" pt bash "$RUNNER_TEMP/instalar-mac.sh" >"$1" 2>&1
}
instalar_fundo() { # instalar_fundo <log>: deixa em $! o PID
  curl -fsSL "$site/instalar-mac.sh" -o "$RUNNER_TEMP/instalar-mac.sh"
  TCF_RAIO_ORIGEM="$site" pt bash "$RUNNER_TEMP/instalar-mac.sh" >"$1" 2>&1 &
}
fechar_tudo() { # deixa o Mac sem TCF Raio rodando (agente e janela), como depois de um desligamento
  launchctl bootout "$dominio" "$plist" >/dev/null 2>&1 || true
  pkill -TERM -f "$lib/node $lib/" 2>/dev/null || true
  # Só o Electron principal (os auxiliares saem com ele; TERM direto neles derruba o Electron com aviso na tela).
  pkill -TERM -f "$base/vidro/electron/Electron.app/Contents/MacOS/" 2>/dev/null || true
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
  TCF_RAIO_ORIGEM="$site" pt bash "$RUNNER_TEMP/instalar-mac.sh" >"$PROVAS/cenario-a-1.log" 2>&1 &
  pai=$!
  pegou=0
  for _ in $(seq 1 1200); do
    if grep -q 'Baixando a janela' "$PROVAS/cenario-a-1.log"; then
      # Como uma queda de energia: TODOS morrem juntos (lockf, o instalar.sh sob ele, o curl e o comando do site).
      sh_pid=$(pgrep -f 'TCF Raio/instalar.sh' | tr '\n' ' ')
      curl_pid=$(pgrep -f 'electron-v.*darwin.*zip' | tr '\n' ' ')
      kill -9 $sh_pid $curl_pid "$pai" 2>/dev/null && pegou=1
      echo "kill -9: instalador=[$sh_pid] curl=[$curl_pid] site=$pai" >>"$PROVAS/cenario-a-1.log"
      break
    fi
    kill -0 "$pai" 2>/dev/null || break
    sleep 0.05
  done
  sleep 1
  echo "--- depois do kill -9 ---" >>"$PROVAS/cenario-a-1.log"
  ls -la "$base" >>"$PROVAS/cenario-a-1.log" 2>&1
  if [ "$pegou" != 1 ] || ! ls -d "$base"/.instalacao.* >/dev/null 2>&1; then falha "a) o kill -9 não pegou o meio do download (pegou=$pegou; diário: $(ls -d "$base"/.instalacao.* 2>&1))"; exit 0; fi
  instalar "$PROVAS/cenario-a-2.log"; codigo=$?
  echo "código $codigo" >>"$PROVAS/cenario-a-2.log"
  if [ "$codigo" != 0 ]; then falha "a) 2ª instalação depois do kill -9 saiu com $codigo"; exit 0; fi
  grep -q 'parou no meio' "$PROVAS/cenario-a-2.log" || echo '(aviso de recuperação não apareceu no registro)' >>"$res"
  espera_janela 45 && j=1 || j=0
  bash ci-mac/provas.sh foto 10a-depois-do-kill9
  depois=$(soma "$estado/vinculo.json")
  sobras=$(ls -d "$base"/.instalacao.* 2>/dev/null | wc -l | tr -d ' ')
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
f)
  # Segurar o primeiro dentro da seção protegida. A trava espera até 2 s,
  # portanto uma rede rápida pode deixar a segunda instalação passar em série.
  antes=$(soma "$estado/vinculo.json")
  [ -n "$antes" ] || { falha "f) não há vínculo de teste para comparar"; exit 1; }
  pacote=$(mktemp -d "$RUNNER_TEMP/concorrencia.XXXXXX") || exit 1
  nome="tcf-raio-macos-$TCF_ARCH-latest.tar.gz"
  (cd "$RUNNER_TEMP/site/download" && shasum -a 256 -c "$nome.sha256" && tar -xzf "$nome" -C "$pacote") || exit 1
  instalador="$pacote/TCF Raio/instalar.sh"
  retomar() {
    if [ -n "$pausado" ]; then kill -CONT "$pausado" 2>/dev/null || :; pausado=; fi
  }
  pausado=
  trap retomar EXIT
  TCF_RAIO_ORIGEM="$site" LANG=pt_BR.UTF-8 LC_ALL=pt_BR.UTF-8 /bin/sh "$instalador" > "$PROVAS/cenario-f-1.log" 2>&1 &
  primeiro=$!
  # Só o shell do pacote de teste, filho de lockf e neto da chamada acima.
  for _ in $(seq 1 600); do
    kill -0 "$primeiro" 2>/dev/null || break
    if ls -d "$base"/.instalacao.* >/dev/null 2>&1; then
      filho=$(/bin/ps -ww -axo pid=,ppid=,command= | awk -v p="$primeiro" -v cmd="/bin/sh $instalador" '
        { pid=$1; pai=$2; if (pai==p && ($3=="/usr/bin/lockf" || $3=="lockf")) lock[pid]=1
          sub(/^[ \t]*[0-9]+[ \t]+[0-9]+[ \t]+/, ""); if ($0==cmd) candidato[pid]=pai }
        END { for (pid in candidato) if (lock[candidato[pid]]) print pid }')
      case "$filho" in ''|*[!0-9]*) ;; *) if kill -STOP "$filho"; then pausado="$filho"; break; fi ;; esac
    fi
    sleep 0.05
  done
  if [ -z "$pausado" ]; then wait "$primeiro"; falha 'f) não foi possível confirmar a sobreposição'; exit 1; fi
  # Deixa a cópia que possa ter sido iniciada pelo shell terminar antes da leitura.
  sleep 1
  ocupado() {
    /usr/bin/lockf -k -s -t 0 "$base/instalacao.lock" /bin/sh -c :
    [ "$?" = 75 ] && /bin/ps -p "$pausado" -o state= | grep -q T
  }
  inventario() {
    /usr/bin/find "$base" -path "$base/estado" -prune -o -path "$base/vidro" -prune -o -exec /usr/bin/stat -f '%i %m %z %N' {} + | LC_ALL=C sort
  }
  ocupado || { retomar; wait "$primeiro"; falha 'f) trava do primeiro não foi confirmada'; exit 1; }
  inventario > "$pacote/antes"
  instalar "$PROVAS/cenario-f-2.log"; c2=$?
  ocupado && travado=1 || travado=0
  inventario > "$pacote/depois"
  cmp -s "$pacote/antes" "$pacote/depois" && [ -s "$pacote/antes" ] && intacto=1 || intacto=0
  retomar
  wait "$primeiro"; c1=$?
  depois=$(soma "$estado/vinculo.json")
  sobras=$(ls -d "$base"/.instalacao.* 2>/dev/null | wc -l | tr -d ' ')
  espera_janela 45 && j=1 || j=0
  if [ "$c1" = 0 ] && [ "$c2" = 75 ] && [ "$travado" = 1 ] && [ "$intacto" = 1 ] &&
     grep -q 'Outra instalação ou remoção do TCF Raio está em andamento' "$PROVAS/cenario-f-2.log" &&
     [ "$sobras" = 0 ] && [ "$j" = 1 ] && [ "$antes" = "$depois" ]; then
    ok "f) trava mantida, diário e arquivos intactos, 2º recusado com 75, 1º terminou com 0, janela e vínculo preservados"
  else
    falha "f) c1=$c1 c2=$c2 trava=$travado intacto=$intacto sobras=$sobras janela=$j mesma_chave=$([ "$antes" = "$depois" ] && echo sim || echo não)"
    exit 1
  fi
  ;;
g)
  # Ícone clicado durante uma reinstalação, no meio do download do vidro: o instalador vivo termina intacto.
  rm -rf "$base/vidro"
  instalar_fundo "$PROVAS/cenario-g-1.log"; inst=$!
  for _ in $(seq 1 600); do grep -q 'Baixando a janela' "$PROVAS/cenario-g-1.log" && break; sleep 0.05; done
  grep -q 'Baixando a janela' "$PROVAS/cenario-g-1.log" || { falha "g) o download do vidro não começou"; wait "$inst"; exit 0; }
  # Pelo Finder/launchd: sem idioma, outro fuso.
  env -u LANG -u LC_ALL TZ=Asia/Tokyo "$HOME/Applications/TCF Raio.app/Contents/MacOS/tcf-raio-agent" >"$PROVAS/cenario-g-icone.log" 2>&1; ci=$?
  diario=$(ls -d "$base"/.instalacao.* 2>/dev/null | wc -l | tr -d ' ')
  wait "$inst"; c=$?
  sobras=$(ls -d "$base"/.instalacao.* 2>/dev/null | wc -l | tr -d ' ')
  vidro=$(cat "$base/vidro/electron/tcf-runtime.txt" 2>/dev/null | cut -c1-12)
  espera_janela 45 && j=1 || j=0
  bash ci-mac/provas.sh foto 10g-icone-na-reinstalacao
  if [ "$c" = 0 ] && grep -q 'instalação em andamento' "$PROVAS/cenario-g-icone.log" && [ "$diario" -ge 1 ] && [ "$sobras" = 0 ] && [ -n "$vidro" ] && [ "$j" = 1 ] && ! grep -q 'parou no meio' "$PROVAS/cenario-g-1.log"; then
    ok "g) ícone no meio do download do vidro → «instalação em andamento» (código $ci), o diário do instalador ficou intacto, a instalação terminou com o vidro e a janela"
  else falha "g) instalador=$c ícone=$ci [$(head -c 200 "$PROVAS/cenario-g-icone.log")] diario_durante=$diario sobras=$sobras vidro=[$vidro] janela=$j"; fi
  ;;
h)
  # Instalador com pt_BR no Terminal × launchd sem idioma: nenhuma trava viva é tomada por diferença de idioma/fuso.
  instalar "$PROVAS/cenario-h.log"; c=$?
  espera_janela 45 && j=1 || j=0
  amb=$(launchctl print "$dominio/br.com.tcfraio.agente" 2>/dev/null | grep -cE 'LANG|LC_ALL' | tr -d ' ')
  if [ "$c" = 0 ] && [ "$j" = 1 ] && ! grep -q 'parou no meio' "$PROVAS/cenario-h.log"; then
    ok "h) instalação com LANG=pt_BR.UTF-8 (launchd do agente sem idioma: $amb linhas LANG/LC_ALL) → código 0, janela, nenhuma «recuperação» indevida"
  else falha "h) código $c janela=$j"; fi
  ;;
j)
  # kill -9 no lançador (lockf + supervisor) e no agente: o launchd liga de novo sozinho.
  antes=$(pgrep -f "$lib/node $lib/desktop.mjs" | head -1)
  job=$(launchctl list | awk '$3=="br.com.tcfraio.agente"{print $1}')
  sup=$(pgrep -f "tcf-raio-agent --supervisionado" | tr '\n' ' ')
  kill -9 $job $sup $antes 2>/dev/null
  echo "kill -9: lockf=$job supervisor=[$sup] agente=$antes" >"$PROVAS/cenario-j.log"
  novo=
  for _ in $(seq 1 45); do novo=$(pgrep -f "$lib/node $lib/desktop.mjs --segundo-plano" | head -1); [ -n "$novo" ] && [ "$novo" != "$antes" ] && break; novo=; sleep 1; done
  bash ci-mac/provas.sh processos 10j-depois-do-kill9 >>"$PROVAS/cenario-j.log"
  if [ -n "$antes" ] && [ -n "$novo" ]; then ok "j) kill -9 em lockf/supervisor/agente → o launchd religou sozinho (agente $antes → $novo), sem colher trava nenhuma"
  else falha "j) antes=[$antes] novo=[$novo] job=[$job]"; fi
  ;;
k)
  # Remoção num pseudo-terminal ESTREITO (40 colunas), com a janela aberta: tem de achar e parar os processos.
  janela_na_tela || { open "$HOME/Applications/TCF Raio.app"; espera_janela 30; }
  j0=0; janela_na_tela && j0=1
  antes=$(nossos | wc -l | tr -d ' ')
  script -q "$PROVAS/cenario-k-terminal.txt" /bin/sh -c "stty cols 40 2>/dev/null; export COLUMNS=40; stty size; /bin/sh '$lib/desinstalar.sh' --manter-vinculo; echo \"código \$?\"" </dev/null >/dev/null 2>&1
  sleep 2
  resto=$(nossos | wc -l | tr -d ' ')
  bash ci-mac/provas.sh foto 10k-terminal-estreito
  if [ "$j0" = 1 ] && [ "$antes" -ge 1 ] && grep -q 'código 0' "$PROVAS/cenario-k-terminal.txt" && [ "$resto" = 0 ] && ! janela_na_tela && [ ! -e "$lib" ]; then
    ok "k) remoção dentro de um terminal de $(grep -m1 -E '^[0-9]+ [0-9]+' "$PROVAS/cenario-k-terminal.txt" | tr -d '\r') (linhas colunas), com a janela aberta e $antes processo(s) → todos parados, programa removido"
  else falha "k) janela_antes=$j0 processos_antes=$antes processos_depois=$resto [$(tr -d '\r' < "$PROVAS/cenario-k-terminal.txt" | tail -3 | tr '\n' ' ')]"; fi
  instalar "$PROVAS/cenario-k-reinstalar.log"
  ;;
l)
  # A2: remoção cortada no meio do .app (já renomeado para lixo, com o Info.plist apagado) → reinstalar e desinstalar seguem.
  lixo="$HOME/Applications/.TCF Raio.app.lixo.4242"
  fechar_tudo
  mv "$HOME/Applications/TCF Raio.app" "$lixo" && rm -f "$lixo/Contents/Info.plist"
  instalar "$PROVAS/cenario-l-1.log"; c1=$?
  espera_janela 45 && j=1 || j=0
  l1=0; [ -e "$lixo" ] && l1=1
  fechar_tudo
  mv "$HOME/Applications/TCF Raio.app" "$lixo" && rm -f "$lixo/Contents/Info.plist"
  /bin/sh "$lib/desinstalar.sh" --manter-vinculo >"$PROVAS/cenario-l-2.log" 2>&1; c2=$?
  l2=0; [ -e "$lixo" ] && l2=1
  if [ "$c1" = 0 ] && [ "$j" = 1 ] && [ "$l1" = 0 ] && [ "$c2" = 0 ] && [ "$l2" = 0 ] && ! grep -q 'outro aplicativo' "$PROVAS"/cenario-l-*.log; then
    ok "l) .app cortado no meio da remoção → reinstalar (janela) e desinstalar seguiram e tiraram o lixo"
  else falha "l) inst=$c1 janela=$j lixo_depois_inst=$l1 desinst=$c2 lixo_depois_desinst=$l2"; fi
  instalar "$PROVAS/cenario-l-3.log"
  ;;
m)
  # A1: queda entre as duas trocas do programa (programa/ ausente, cópia anterior no diário) → o ícone devolve e liga.
  fechar_tudo
  work="$base/.instalacao.morta"; mkdir -p "$work/troca.1"
  mv "$lib" "$work/troca.1/anterior"; printf '%s\n' "$lib" >"$work/troca.1/destino"
  open "$HOME/Applications/TCF Raio.app"
  ligou=0; for _ in $(seq 1 30); do pgrep -f "$lib/node $lib/desktop.mjs" >/dev/null && { ligou=1; break; }; sleep 1; done
  espera_janela 45 && j=1 || j=0
  bash ci-mac/provas.sh foto 10m-icone-recuperou
  if [ -x "$lib/node" ] && [ ! -e "$work" ] && [ "$ligou" = 1 ] && [ "$j" = 1 ]; then
    ok "m) programa/ sumido entre as trocas → o ícone devolveu a versão anterior (rotina fora de programa/), ligou e mostrou a janela"
  else falha "m) programa=$([ -x "$lib/node" ] && echo sim || echo não) diario=$([ -e "$work" ] && echo ficou || echo saiu) ligou=$ligou janela=$j"; fi
  ;;
n)
  # lockf indisponível (simulado): mensagem clara, nada trocado; o lançador também avisa.
  marca="$lib/.marca-n"; echo antes >"$marca"
  curl -fsSL "$site/instalar-mac.sh" -o "$RUNNER_TEMP/instalar-mac.sh"
  TCF_RAIO_SEM_LOCKF=1 TCF_RAIO_ORIGEM="$site" pt bash "$RUNNER_TEMP/instalar-mac.sh" >"$PROVAS/cenario-n-1.log" 2>&1; c1=$?
  TCF_RAIO_SEM_LOCKF=1 /bin/sh "$lib/desinstalar.sh" >"$PROVAS/cenario-n-2.log" 2>&1; c2=$?
  TCF_RAIO_SEM_LOCKF=1 "$lib/tcf-raio-agent" --segundo-plano >"$PROVAS/cenario-n-3.log" 2>&1; c3=$?
  if [ "$c1" != 0 ] && [ "$c2" != 0 ] && grep -q 'Nada foi alterado' "$PROVAS/cenario-n-1.log" && grep -q 'Nada foi alterado' "$PROVAS/cenario-n-2.log" && grep -q 'falta o utilitário de travas' "$PROVAS/cenario-n-3.log" && [ "$(cat "$marca" 2>/dev/null)" = antes ] && ! grep -qiE 'not found|No such file' "$PROVAS"/cenario-n-*.log; then
    ok "n) lockf indisponível → instalar ($c1) e desinstalar ($c2) recusam com «…Nada foi alterado…», o lançador avisa; nada foi trocado"
  else falha "n) códigos $c1 $c2 $c3; $(head -c 300 "$PROVAS/cenario-n-1.log" | tr '\n' ' ')"; fi
  rm -f "$marca"
  ;;
o)
  # Nenhum «Electron quit unexpectedly» durante todo o roteiro (relatórios de falha do macOS).
  ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -iE 'electron|tcf' >"$PROVAS/cenario-o.txt" || true
  n=$(grep -c . "$PROVAS/cenario-o.txt" | tr -d ' ')
  if [ "$n" = 0 ]; then ok "o) nenhum relatório de falha do Electron/TCF Raio em ~/Library/Logs/DiagnosticReports durante o roteiro todo"
  else falha "o) $n relatório(s) de falha: $(tr '\n' ' ' < "$PROVAS/cenario-o.txt")"; fi
  ;;
i)
  # desinstalar --apagar-dados depois de uma remoção interrompida (programa já apagado): estado/ some.
  launchctl bootout "$dominio" "$plist" >/dev/null 2>&1 || true
  pkill -TERM -f "$lib/node $lib/" 2>/dev/null || true; pkill -TERM -f "$base/vidro/electron/Electron.app/Contents/MacOS/" 2>/dev/null || true; sleep 3
  pacote=$(mktemp -d); curl -fsSL "$site/download/tcf-raio-macos-$TCF_ARCH-latest.tar.gz" | tar -xz -C "$pacote"
  rm -rf "$lib"   # remoção cortada depois de apagar o programa
  /bin/sh "$pacote/TCF Raio/desinstalar.sh" --apagar-dados >"$PROVAS/cenario-i.log" 2>&1; c=$?
  if [ "$c" = 0 ] && [ ! -e "$estado" ] && grep -q 'removido, com os dados' "$PROVAS/cenario-i.log" && [ ! -e "$plist" ]; then
    ok "i) --apagar-dados depois de remoção interrompida → estado/ apagado e só então «removido, com os dados»"
  else falha "i) código $c estado_existe=$([ -e "$estado" ] && echo sim || echo não) [$(head -c 200 "$PROVAS/cenario-i.log")]"; fi
  ;;
esac
exit 0
