// Um PowerShell por janela. O script é constante: portas e ids só entram por JSON.
// Compatível com Windows PowerShell 5.1 e .NET Framework (sem pwsh/PS 7).
export const SCRIPT_PROVA = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
try {
  # O guardião não usa runspace e continua vivo mesmo se uma consulta CIM travar.
  # Mantém um handle do pai; reutilização posterior do PID não muda esse handle.
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Threading;
public static class TcfProvaParent {
  public static void Start(int pid) {
    Process parent = Process.GetProcessById(pid);
    if (parent.Handle == IntPtr.Zero) throw new Exception("parent");
    Thread thread = new Thread(new ThreadStart(delegate {
      try { parent.WaitForExit(); } catch { }
      Process.GetCurrentProcess().Kill();
    }));
    thread.IsBackground = true;
    thread.Start();
  }
}
'@
  [TcfProvaParent]::Start([int]$env:TCF_JANELA_PARENT_PID)
  Import-Module NetTCPIP -ErrorAction Stop
  Import-Module CimCmdlets -ErrorAction Stop
  # Mesmo SID que a consulta avulsa obtém de um PowerShell com token herdado.
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  # Aquece o provedor TCP uma vez, antes de sinalizar prontidão.
  $null = Get-NetTCPConnection -ErrorAction Stop
  [Console]::WriteLine((@{ ready = $true; sid = $sid } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  while ($null -ne ($line = [Console]::ReadLine())) {
    $id = $null
    try {
      $q = $line | ConvertFrom-Json -ErrorAction Stop
      foreach ($value in @($q.id, $q.localPort, $q.remotePort)) {
        if (($value -isnot [int]) -and ($value -isnot [long])) { throw 'numero' }
      }
      if ($q.id -le 0 -or $q.id -gt 9007199254740991 -or
          $q.localPort -le 0 -or $q.localPort -gt 65535 -or
          $q.remotePort -le 0 -or $q.remotePort -gt 65535) { throw 'limite' }
      $id = $q.id
      $c = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort $q.localPort -RemotePort $q.remotePort -State Established)
      if ($c.Count -ne 1) { throw 'socket' }
      $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c[0].OwningProcess)
      $o = $p | Invoke-CimMethod -MethodName GetOwnerSid
      if ($o.ReturnValue -ne 0) { throw 'dono' }
      $response = @{ id = $id; sid = $o.Sid }
    } catch {
      $response = @{ id = $id; erro = $true }
    }
    [Console]::WriteLine(($response | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
} catch { exit 1 }
`;

const SID = /^S-1-\d+(?:-\d+)+$/i;
export function socketValido(socket) {
  return socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1' &&
    [socket.localPort, socket.remotePort].every(p => Number.isInteger(p) && p > 0 && p <= 65535);
}

/** Falha inutiliza o canal inteiro: nenhuma resposta tardia pode servir a outra consulta. */
export function criarProvaResidente({ programa, spawnImpl, env, avulsa,
  onReady = () => {}, onProof = () => {}, timeoutMs = 5000, startupTimeoutMs = 30_000 }) {
  let child, parou = false, closing = false, buffer = '', sequencia = 0, ativo, startup, sid;
  const fila = [];
  let finish, readyFinish;
  const closed = new Promise(resolve => { finish = resolve; });
  const ready = new Promise(resolve => { readyFinish = resolve; });
  const encerrarProcesso = () => { try { child?.kill('SIGKILL'); } catch {} };
  const parar = () => {
    if (parou) return;
    parou = true;
    clearTimeout(startup);
    readyFinish(false);
    for (const q of [ativo, ...fila]) if (q) { clearTimeout(q.timer); q.resolve(null); }
    ativo = undefined; fila.length = 0;
    encerrarProcesso();
  };
  const proxima = () => {
    if (parou || ativo || !fila.length) return;
    ativo = fila.shift();
    const { id, localPort, remotePort } = ativo;
    try {
      child.stdin.write(JSON.stringify({id,localPort,remotePort}) + '\n', error => { if (error) parar(); });
    } catch { parar(); }
  };
  const linha = line => {
    let value;
    try { value = JSON.parse(line); } catch { return parar(); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return parar();
    if (!sid) {
      if (Object.keys(value).sort().join(',') !== 'ready,sid' || value.ready !== true ||
          typeof value.sid !== 'string' || !SID.test(value.sid)) return parar();
      sid = value.sid;
      clearTimeout(startup); readyFinish(true); onReady(); return;
    }
    if (!ativo || value.id !== ativo.id || typeof value.sid !== 'string' || !SID.test(value.sid) ||
        Object.keys(value).sort().join(',') !== 'id,sid') return parar();
    const q = ativo; ativo = undefined;
    clearTimeout(q.timer); q.resolve(value.sid === sid);
    // Uma resposta excedente no mesmo chunk é lixo, não a resposta de um próximo pedido.
    queueMicrotask(proxima);
  };
  try {
    child = spawnImpl(programa, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
      Buffer.from(SCRIPT_PROVA,'utf16le').toString('base64')], {
      windowsHide:true, stdio:['pipe','pipe','pipe'], env:{...env,TCF_JANELA_PARENT_PID:String(process.pid)},
    });
    process.once('exit', encerrarProcesso);
    child.once('close', () => { parar(); process.removeListener('exit',encerrarProcesso); finish(); });
    child.once('exit', parar);
    child.on('error', parar);
    child.stdin.on('error', parar);
    child.stdout.on('error', parar);
    child.stdout.on('end', parar);
    // Drena stderr sem acumular logs nem vazar informações do sistema.
    child.stderr.on('data', () => {});
    child.stderr.on('error', parar);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (parou) return;
      buffer += chunk;
      if (buffer.length > 8192) return parar();
      while (!parou && buffer.includes('\n')) {
        const end = buffer.indexOf('\n');
        const line = buffer.slice(0,end).replace(/\r$/, ''); buffer = buffer.slice(end+1);
        linha(line);
      }
    });
    startup = setTimeout(parar, startupTimeoutMs);
  } catch { parar(); finish(); }

  return {
    ready, closed,
    close() { closing = true; parar(); },
    async mesmoUsuarioDaConexao(socket) {
      if (closing || !socketValido(socket)) return false;
      const inicioMs = performance.now();
      const tentouAuxiliar = !parou;
      let result = null;
      if (await ready && !parou && !closing) {
        result = await new Promise(resolve => {
          if (fila.length >= 128) { resolve(null); return; }
          const q = {id:++sequencia,localPort:socket.remotePort,remotePort:socket.localPort,resolve};
          // Inclui espera na fila; um canal travado não mantém sockets aguardando sem limite.
          q.timer = setTimeout(parar, timeoutMs);
          fila.push(q); proxima();
        });
      }
      if (closing) return false;
      // A mesma leitura pode conter uma resposta válida seguida de lixo/duplicata.
      // Também nesse caso, a prova em curso precisa do fallback independente.
      if (parou) result = null;
      if (tentouAuxiliar) onProof({inicioMs,duracaoMs:performance.now()-inicioMs,via:'auxiliar',aprovada:result===true});
      if (result !== null) return result;
      const inicioAvulsa = performance.now();
      let ok = false;
      try { ok = (await avulsa(socket)) === true; } catch {}
      onProof({inicioMs:inicioAvulsa,duracaoMs:performance.now()-inicioAvulsa,via:'avulsa',aprovada:ok});
      return !closing && ok;
    },
  };
}
