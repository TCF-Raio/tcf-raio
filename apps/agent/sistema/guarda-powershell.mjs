// Proteção textual contra acidentes, não parser completo nem sandbox PowerShell.
// Não executa texto para analisá-lo. Ambiguidades relevantes (localização dinâmica,
// nomes 8.3, EncodedCommand) são recusadas. O terminal resolve os caminhos coletados
// antes de repetir a análise com caminhosCanonicos; nenhuma resolução ocorre no Linux.
import path from 'node:path';
const w = path.win32;
const DISCO = new Set(['format-volume','clear-disk','initialize-disk','remove-partition','diskpart','format','bcdedit']);
const REMOVER = new Set(['remove-item','rm','ri','del','erase','rd','rmdir']);
const LISTAR = new Set(['get-childitem','gci','ls','dir']);
const MUDAR = new Set(['cd','chdir','sl','set-location','pushd','push-location']);
const VOLTAR = new Set(['popd','pop-location']);
const INICIAR = new Set(['start-process','saps','start']);
const SHELL = new Set(['powershell','pwsh','cmd']);
// Texto aninhado do cmd lido pelas regras do cmd (não do PowerShell): só " abre e fecha aspas,
// ^ escapa o caractere seguinte, & | < > ( ) separam comandos e ; = , tab valem como espaço.
// Devolve cada comando reescrito em PowerShell literal (cada palavra entre aspas simples).
// Devolve null quando o texto não dá para conferir (quem chama recusa).
const INTERNOS_CMD = /^(rd|rmdir|del|erase|md|mkdir|copy|move|ren|rename|type|echo|cd|chdir|pushd|popd|set|start|call|for|if|dir|cls|mklink|attrib)(?=[\\/.+(\[\]:;,=]|$)/i;
export function comandosDoCmd(texto, env = {}, semTirarAspas = false) {
  texto=String(texto);
  // Expansão atrasada (!VAR!) e formas %VAR:~…% / %VAR:a=b% ou variável desconhecida: não conferível.
  if(texto.includes('!')) return null;
  let incerto=false;
  texto=texto.replace(/%([^%]*)%/g,(todo,nome)=>{
    if(!nome || nome.includes(':')) { incerto=true; return todo; }
    const k=Object.keys(env).find(c=>c.toLowerCase()===nome.toLowerCase());
    if(!k) { incerto=true; return todo; }
    return env[k];
  });
  if(incerto) return null;
  // Regra do cmd /c sobre as aspas de fora: não dá para saber se o PowerShell já as consumiu.
  // Começando por aspas, confere as DUAS leituras (com e sem tirar a primeira e a última).
  const nAspas=(texto.match(/"/g)||[]).length;
  if(!semTirarAspas && texto.trimStart().startsWith('"') && nAspas>=2) {
    const a=texto.indexOf('"'), b=texto.lastIndexOf('"');
    const sem=comandosDoCmd(texto.slice(0,a)+texto.slice(a+1,b)+texto.slice(b+1), env, true);
    const com=comandosDoCmd(texto, env, true);
    return sem===null || com===null ? null : [...sem, ...com];
  }
  const comandos=[]; let palavras=[], atual='', temPalavra=false, aspas=false;
  const fechaPalavra=()=>{ if(temPalavra) palavras.push(atual); atual=''; temPalavra=false; };
  const fechaComando=()=>{ fechaPalavra(); if(palavras.length) comandos.push(palavras); palavras=[]; };
  for(let i=0;i<texto.length;i++) {
    const c=texto[i];
    if(c==='"') { aspas=!aspas; temPalavra=true; continue; }
    if(aspas) { atual+=c; continue; }
    if(c==='^') { if(i+1<texto.length) { atual+=texto[++i]; temPalavra=true; } continue; }
    if('&|<>()'.includes(c)) { fechaComando(); continue; }
    if(/[\s;=,]/.test(c)) { fechaPalavra(); continue; }
    atual+=c; temPalavra=true;
  }
  fechaComando();
  // Nome do comando: sem @ no início; «rd/s», «rd.», «del\…» separados como o cmd separa.
  for(const ps of comandos) {
    ps[0]=ps[0].replace(/^@+/,'');
    const m=ps[0].match(INTERNOS_CMD);
    if(m && ps[0].length>m[1].length) { const resto=ps[0].slice(m[1].length).replace(/^[.+]/,''); ps.splice(0,1,m[1],...(resto?[resto]:[])); }
    else { const k=ps[0].indexOf('/'); if(k>0) ps.splice(0,1,ps[0].slice(0,k),ps[0].slice(k)); }
    if(!ps[0]) return null;
    // Opções grudadas («/s/q», «/S/Q»): separadas, como o cmd as lê.
    // Só em comandos internos do cmd e só opções de uma letra (/s/q, /a:h/s): caminhos com «/» e
    // argumentos de programas externos nunca são partidos.
    if(INTERNOS_CMD.test(ps[0]) || /^(?:cmd|powershell|pwsh)(?:\.exe)?$/i.test(ps[0]))
      for(let w=ps.length-1;w>=1;w--) if(/^(?:\/[a-z?](?::[^/]*)?){2,}$/i.test(ps[w])) ps.splice(w,1,...ps[w].match(/\/[^/]+/g));
  }
  // Em PowerShell, 'nome' sozinho é texto, não comando: o nome vai sem aspas (ou com &).
  const lit=p=>"'"+p.replaceAll("'","''")+"'";
  return comandos.map(([nome,...resto])=>[/^[A-Za-z0-9_.-]+$/.test(nome) ? nome : '& '+lit(nome), ...resto.map(lit)].join(' '));
}
// Onde começa o texto do comando aninhado (índice em args; o comando vai de tokens[at+1] em diante).
// cmd: o primeiro /c ou /k. PowerShell: qualquer abreviação de -Command (-c, -co, -com…, também com «/»),
// ou o primeiro argumento posicional — o PowerShell 5.1 trata o resto da linha como o comando.
// Opções do powershell.exe/pwsh com valor e sem valor (nomes completos; formas curtas por prefixo
// e os apelidos oficiais). Opção desconhecida: não dá para saber onde começa o comando, recusa.
const PS_COM_VALOR = ['executionpolicy','windowstyle','outputformat','inputformat','psconsolefile','version','configurationname','workingdirectory','settingsfile','custompipename'];
const PS_APELIDO_VALOR = new Set(['ep','ex','exec','w','wi','win','o','of','if','inp','v','wd','config']);
const PS_SEM_VALOR = ['nologo','noprofile','noninteractive','noexit','sta','mta','help','login','interactive','nop','noni','nol'];
const DESCONHECIDO = { desconhecido: true };
function inicioDoComandoAninhado(name,args) {
  // cmd: /C, /K ou /R, também grudado no texto (cmd /c"rd /s /q C:\"): devolve {at, resto}.
  if(name==='cmd') {
    // /c, /k ou /r também no meio de um grupo de opções (/q/c, /d/q/k…).
    const GRUPO=/^(?:\/[a-z?](?::[^/\s]*)?)*?\/[ckr]/i;
    const i=args.findIndex(a=>GRUPO.test(a));
    if(i<0) return -1;
    const corte=args[i].match(GRUPO)[0].length;
    return args[i].length>corte ? {at:i+1, corte} : i+1;
  }
  for(let i=0;i<args.length;i++) {
    const a=String(args[i]);
    if(!/^[-/]/.test(a)) return i;
    const p=a.slice(1).toLowerCase().replace(/:.*$/,'');
    if(p==='?' ) continue;
    if(p.length>=1 && 'command'.startsWith(p)) return i+1;
    if(p.length>=1 && 'file'.startsWith(p) || p==='f') return -1;
    if(p.length>=1 && ('encodedcommand'.startsWith(p) || p==='ec' || p==='enc')) return DESCONHECIDO;
    const comValor = PS_APELIDO_VALOR.has(p) || (p.length>=2 && PS_COM_VALOR.some(v=>v.startsWith(p)));
    const semValor = PS_SEM_VALOR.includes(p) || (p.length>=3 && PS_SEM_VALOR.some(v=>v.startsWith(p)));
    if(comValor && semValor) return DESCONHECIDO;
    if(comValor) { if(!a.includes(':')) i++; continue; }
    if(semValor) continue;
    return DESCONHECIDO;
  }
  return -1;
}
const base = value => w.basename(value.toLowerCase()).replace(/\.(?:exe|com|cmd|bat)$/,'');
const parametroCodificado = token => {
  const name = /^[-/]/.test(token) ? token.slice(1).split(':')[0] : '';
  return name === 'ec' || name.length > 0 && 'encodedcommand'.startsWith(name);
};

// Guarda valor e grafia original: reconstruir comandos aninhados pelos valores perde
// as aspas que separam um caminho com espaços de vários argumentos.
function segmentos(texto) {
  const groups = [];
  let tokens = [], word = '', quote = null, start = -1, before = '';
  const flush = end => {
    if (start >= 0) tokens.push({value:word, raw:texto.slice(start,end)});
    word=''; start=-1;
  };
  const split = (at, separator) => {
    flush(at);
    if(tokens.length) { groups.push({tokens,before}); tokens=[]; }
    before=separator;
  };
  for(let i=0;i<texto.length;i++) {
    const c=texto[i];
    if(c==='`' && quote!=="'") {
      if(start<0) start=i;
      if(i+1<texto.length) word+=texto[++i];
      continue;
    }
    if(quote) {
      if(c===quote) {
        if(texto[i+1]===quote) {word+=c;i++;}
        else quote=null;
      } else word+=c;
      continue;
    }
    if(c==='"' || c==="'") { if(start<0) start=i; quote=c; }
    else if(/[^\S\r\n]/.test(c)) flush(i);
    else if(c==='$' && texto[i+1]==='{') {
      if(start<0) start=i;
      const end=texto.indexOf('}',i+2);
      if(end<0) return null;
      word+=texto.slice(i,end+1); i=end;
    }
    else if(/[;|&(){}\r\n]/.test(c)) split(i,c);
    else if(c===',') {flush(i);tokens.push({value:',',raw:','});}
    else {if(start<0) start=i;word+=c;}
  }
  if(quote) return null;
  flush(texto.length);
  if(tokens.length) groups.push({tokens,before});
  return groups;
}

function expandir(value, {home, cwd = home, env = process.env, caminhosEncontrados, caminhosCanonicos}, {registrar = false, minusculas = true} = {}) {
  let text=value.replace(/^\$\{?env:USERPROFILE\}?|^\$\{?HOME\}?|^~(?=[\\/]|$)|^%USERPROFILE%/i,home || '');
  text=text.replace(/\$\{?env:([a-z0-9_()]+)\}?|%([a-z0-9_()]+)%/ig,(all,a,b)=>{
    const key=Object.keys(env).find(k=>k.toLowerCase()===(a||b).toLowerCase());
    return key ? env[key] : all;
  });
  // Um curinga da raiz mantém a barra: C:\* não pode virar C: antes de resolve.
  const wildcard=text.search(/[*?]/);
  if(wildcard>=0) text=text.slice(0,wildcard) || '.';
  const literal=w.resolve(cwd || 'C:\\',text);
  if(registrar) caminhosEncontrados?.add(literal);
  const canonical=caminhosCanonicos?.get(literal.toLowerCase()) ?? literal;
  const result=canonical.replace(/[\\/]+$/,'');
  return minusculas ? result.toLowerCase() : result;
}
const dentro = (a,b) => a===b || a.startsWith(b+'\\');
const raiz = text => /^[a-z]:$/i.test(text) || /^\\\\[^\\]+\\[^\\]+$/.test(text);
function perigoso(value,ctx) {
  const n=expandir(value,ctx,{registrar:true}), home=expandir(ctx.home || '',ctx);
  return raiz(n) || dentro(home,n) || /^[a-z]:\\users\\[^\\]+$/i.test(n) || /^[a-z]:\\(?:windows|program files[^\\]*)(?:\\|$)/i.test(n);
}
// Inclui -Path:valor e -LiteralPath:valor, além de parâmetros com valor separado.
function valores(tokens) {
  return tokens.flatMap(token=>{
    const value=token.value;
    if(value===',') return [];
    if(value.startsWith('-')) {
      const colon=value.indexOf(':');
      return colon<0 ? [] : [value.slice(colon+1)];
    }
    return /^\/[a-z]+(?::[^\\]*)?$/i.test(value) ? [] : [value];
  });
}
const pareceCaminho = value => /[\\/]|^[a-z]:|^~(?:$|[\\/])|^[$%]|^\.{1,2}$/i.test(value);
const ARQUIVOS = new Set(['get-content','gc','cat','type','set-content','sc','add-content','ac','out-file','copy-item','cp','cpi','move-item','mv','mi','test-path','get-item','gi']);
function alvosArquivo(tokens) {
  const named=[], positional=[];
  for(let i=1;i<tokens.length;i++) {
    const value=tokens[i].value;
    if(/^-(?:path|literalpath|lp|destination|outfile)(?::|$)/i.test(value)) {
      const target=value.includes(':') ? value.slice(value.indexOf(':')+1) : tokens[++i]?.value;
      if(target) named.push(target);
    } else if(/^-(?:encoding|filter|include|exclude|erroraction|ea|warningaction|informationaction)(?::|$)/i.test(value)) {
      if(!value.includes(':')) i++;
    } else if(!value.startsWith('-') && value!==',') positional.push(value);
  }
  return named.length ? named : positional.slice(0,['copy-item','cp','cpi','move-item','mv','mi'].includes(base(tokens[0].value)) ? 2 : 1);
}
function protegido(tokens,ctx,{ancestral=false}={}) {
  const name=base(tokens[0].value);
  const targets=ARQUIVOS.has(name) ? alvosArquivo(tokens) : [];
  for(const word of valores(tokens)) {
    // Inclui redirecionamentos sem espaço, como >C:\programa\arquivo.
    for(const part of word.split(/[<>]/).filter(Boolean)) {
      const registrar=(word===tokens[0].value ? pareceCaminho(part) : !SHELL.has(name) && !INICIAR.has(name) && (pareceCaminho(part) || targets.includes(word)));
      const value=expandir(part,ctx,{registrar});
      for(const p of ctx.protectedPaths || []) {
        const folder=expandir(p,ctx);
        if(dentro(value,folder) || ancestral && dentro(folder,value)) {
          if(ancestral || !(ctx.readablePaths || []).some(r=>dentro(value,expandir(r,ctx)))) return true;
        }
      }
    }
  }
  return false;
}
const dinamico = value => /\$(?!true\b|false\b|null\b)|%[^%]+%/i.test(value);
const possuiNomeCurto = value => /(?:^|[\\/])[\w.-]*~\d+(?:[\\/.]|$)/i.test(value);
const recursivo = args => args.some(t=>/^-(?:r|re|rec|recu|recur|recurs|recurse)(?::|$)/.test(t) || t==='/s');
// Um único argumento entre aspas contém todo o comando. Com vários argumentos,
// preserva cada grafia; a próxima análise retira só as aspas da camada corrente.
const conteudo = tokens => tokens.length===1 ? tokens[0].value : tokens.map(t=>t.raw).join(' ');

// PowerShell aceita prefixos inequívocos e o alias Args. A classificação por
// família também permite parar ArgumentList antes de -FilePath/-WorkingDirectory.
function parametroStart(value) {
  if(!value.startsWith('-')) return null;
  const name=value.slice(1).split(':')[0].toLowerCase();
  if(!name) return null;
  const definitions=[
    ['file',['filepath']], ['args',['argumentlist','args']], ['cwd',['workingdirectory']],
    ['verb',['verb']], ['flag',['wait','passthru','nonewwindow','loaduserprofile','usenewenvironment']],
    ['value',['windowstyle','credential','redirectstandarderror','redirectstandardinput','redirectstandardoutput']],
  ];
  const matches=definitions.filter(([,names])=>names.some(full=>full.startsWith(name)));
  return matches.length===1 ? matches[0][0] : matches.length ? 'ambiguous' : null;
}
function processoIniciado(tokens,ctx,depth) {
  let executable, workingDirectory, argumentTokens=[];
  for(let i=1;i<tokens.length;i++) {
    const token=tokens[i], value=token.value, option=parametroStart(value);
    const inline=value.includes(':');
    const nextValue=()=>inline ? value.slice(value.indexOf(':')+1) : tokens[++i]?.value;
    if(option==='file') executable=nextValue();
    else if(option==='cwd') workingDirectory=nextValue();
    else if(option==='args') {
      if(inline) argumentTokens.push({value:value.slice(value.indexOf(':')+1),raw:value.slice(value.indexOf(':')+1)});
      while(i+1<tokens.length) {
        const next=tokens[i+1];
        if(!/^['"]/.test(next.raw) && parametroStart(next.value)) break;
        i++;
        if(next.value!==',') argumentTokens.push(next);
      }
    } else if(option==='verb') {
      const verb=nextValue();
      if(!verb || dinamico(verb) || verb.toLowerCase()==='runas') return {motivo:'elevação de privilégios'};
    } else if(option==='value') nextValue();
    else if(option==='ambiguous') return {motivo:'parâmetro Start-Process ambíguo não pode ser conferido'};
    else if(option!=='flag' && (!value.startsWith('-') || /^['"]/.test(token.raw)) && value!==',') {
      if(!executable) executable=value;
      else argumentTokens.push(token);
    }
  }
  if(!executable || dinamico(executable) || argumentTokens.some(t=>dinamico(t.value.replace(/\$env:[\w()]+/ig,''))))
    return {motivo:'Start-Process com programa ou argumentos dinâmicos não pode ser conferido'};
  let nestedContext=ctx;
  if(workingDirectory!==undefined) {
    const cwd=expandir(workingDirectory,ctx,{registrar:true,minusculas:false});
    if(dinamico(cwd)) return {motivo:'Start-Process com pasta de trabalho dinâmica não pode ser conferido'};
    nestedContext={...ctx,cwd:raiz(cwd) ? cwd+'\\' : cwd};
  }
  return checkCommand('"'+executable.replaceAll('"','')+'" '+conteudo(argumentTokens),nestedContext,depth+1);
}

export function checkCommand(command, ctx = {}, depth = 0) {
  const deny=motivo=>({motivo});
  if(depth>6) return deny('comando PowerShell aninhado demais para conferir');
  const cleaned=String(command).replace(/`\r?\n/g,'');
  if(/\b(?:invoke-expression|iex)\b/i.test(cleaned.replace(/`/g,'')) && /\b(?:invoke-webrequest|iwr|invoke-restmethod|irm|downloadstring)\b/i.test(cleaned.replace(/`/g,''))) return deny('PowerShell executando conteúdo baixado');
  const groups=segmentos(cleaned);
  if(!groups) return deny('aspas ou expressão PowerShell incompletas');
  let current={...ctx}, uncertain=false, pipelineSensitive=false, sensitiveLocationSeen=false;
  const stack=[];
  for(const group of groups) {
    if(group.before!=='|') pipelineSensitive=false;
    let tokens=group.tokens;
    if(/^\$[\w:]+$/.test(tokens[0].value) && tokens[1]?.value==='=') tokens=tokens.slice(2);
    else if(/^\$[\w:]+=/.test(tokens[0].value)) tokens=[{...tokens[0],value:tokens[0].value.replace(/^\$[\w:]+=/,''),raw:tokens[0].raw.replace(/^\$[\w:]+=/,'')},...tokens.slice(1)];
    if(!tokens.length || !tokens[0].value) continue;
    const name=base(tokens[0].value), args=tokens.slice(1).map(t=>t.value.toLowerCase()), joined=args.join(' ');
    if(SHELL.has(name) && name!=='cmd' && args.some(parametroCodificado)) return deny('PowerShell -EncodedCommand não pode ser conferido');
    if(DISCO.has(name)) return deny(name+' pode alterar discos ou a inicialização');
    if(name==='cipher' && args.some(t=>/^\/w(?::|$)/.test(t))) return deny('cipher /w apaga dados');
    if(['vssadmin','wbadmin'].includes(name) && args.includes('delete')) return deny(name+' delete apaga cópias de segurança');
    if(name==='manage-bde' && args.includes('-off')) return deny('manage-bde -off desliga criptografia');
    if(name==='wmic' && args.includes('shadowcopy') && args.includes('delete')) return deny('wmic shadowcopy delete apaga cópias de segurança');
    if(valores(tokens).some(possuiNomeCurto)) return deny('nome 8.3 não permite conferir o caminho protegido');
    if(name==='set-mppreference' && /-(?:disable\w*|drtm)(?:\b|:)/.test(joined)) return deny('Set-MpPreference desliga proteção');
    if(name==='add-mppreference' && /-exclusion\w*/.test(joined)) return deny('Add-MpPreference exclui arquivos da proteção');
    if(name==='netsh' && /\badvfirewall\s+set\b.*\bstate\s+off\b/.test(joined)) return deny('netsh desliga o firewall');
    if(['reg','set-itemproperty','sp','new-itemproperty'].includes(name) && /[\\/]policies[\\/]system\b/.test(joined) && /\b(?:enablelua|consentpromptbehavior\w*)\b/.test(joined)) return deny('alteração da proteção UAC');
    if(name==='runas' || name==='sudo' || INICIAR.has(name) && /-v(?:e(?:r(?:b)?)?)?(?:\s+|:)runas\b/.test(joined)) return deny('elevação de privilégios');
    if(name==='wevtutil' && /^(?:cl|clear-log)\b/.test(joined) || name==='clear-eventlog') return deny('apagar logs do Windows');
    if(protegido(tokens,current,{ancestral:REMOVER.has(name)})) return deny('caminho protegido do TCF Raio');
    if(REMOVER.has(name)) {
      if(group.before==='|' && pipelineSensitive) return deny('Remove-Item recebe pipeline de pasta inteira protegida');
      if(recursivo(args)) {
        const targets=valores(tokens.slice(1));
        for(const target of targets) expandir(target,current,{registrar:true});
        if(uncertain || sensitiveLocationSeen || !targets.length || targets.some(t=>perigoso(t,current) || dinamico(expandir(t,current)))) return deny('Remove-Item recursivo em pasta inteira protegida ou localização incerta');
      }
    }
    if(LISTAR.has(name)) {
      const targets=valores(tokens.slice(1));
      if(!targets.length) targets.push('.');
      pipelineSensitive ||= uncertain || targets.some(t=>perigoso(t,current)) || protegido(tokens,current,{ancestral:true});
    }
    if(MUDAR.has(name)) {
      if(name==='pushd' || name==='push-location') stack.push({current:{...current},uncertain});
      const target=valores(tokens.slice(1))[0] ?? current.home;
      const destination=expandir(target || '',current,{registrar:true,minusculas:false});
      sensitiveLocationSeen ||= perigoso('.',current) || perigoso(target || '',current);
      uncertain ||= dinamico(destination);
      current={...current,cwd:raiz(destination) ? destination+'\\' : destination};
    } else if(VOLTAR.has(name)) {
      const previous=stack.pop();
      if(previous) {current=previous.current;uncertain=previous.uncertain;}
      else uncertain=true;
    }
    if(INICIAR.has(name)) {
      const nested=processoIniciado(tokens,current,depth);
      if(nested) return nested;
    }
    if(SHELL.has(name)) {
      const inicio=inicioDoComandoAninhado(name,args);
      if(inicio===DESCONHECIDO) return deny('opção do PowerShell que não dá para conferir');
      const at=typeof inicio==='object' ? inicio.at : inicio;
      if(at>=0) {
        // Grudado (cmd /c"..."): confere as duas leituras — a grafia original (aspas internas
        // preservadas) e o valor que o PowerShell entrega — e recusa se qualquer uma for perigosa.
        // Se a grafia não começa literalmente pela opção (aspas, crase antes), não dá para conferir.
        const tiraAspas = t => (t.length>1 && t.startsWith('"') && t.endsWith('"')) ? t.slice(1,-1) : t;
        let textos;
        if(typeof inicio==='object') {
          if(!/^(?:\/[a-z?](?::[^/\s]*)?)*?\/[ckr]/i.test(tokens[at].raw) || tokens[at].raw.match(/^(?:\/[a-z?](?::[^/\s]*)?)*?\/[ckr]/i)[0].length!==inicio.corte) return deny('cmd com /c em forma que não dá para conferir');
          const resto=tokens.slice(at+1);
          textos=[
            tiraAspas([tokens[at].raw.slice(inicio.corte),...resto.map(t=>t.raw)].join(' ').trim()),
            tiraAspas([tokens[at].value.slice(inicio.corte),...resto.map(t=>t.value)].join(' ').trim()),
          ];
        } else {
          textos=[conteudo(tokens.slice(at+1))];
          // O que o cmd recebe de fato: os valores já sem as aspas do PowerShell, que recoloca
          // aspas duplas só onde há espaço. Confere também essa leitura.
          if(name==='cmd') textos.push(tokens.slice(at+1).map(t=>/\s/.test(t.value) ? '"'+t.value+'"' : t.value).join(' '));
        }
        // O cmd lê aspas e escapes diferente do PowerShell (só " conta; ^ escapa; & | < > separam).
        // Mistura de ' ` ^ com separadores do cmd não dá para conferir com segurança: recusa.
        if(name==='cmd' && textos.some(t=>/['`^]/.test(t) && /[&|<>]/.test(t)))
          return deny('comando do cmd com aspas simples, crase ou ^ junto de & | < > não dá para conferir');
        // cmd: cada comando separado pelas regras do próprio cmd.
        if(name==='cmd') {
          const lidos=textos.map(t=>comandosDoCmd(t,current?.env ?? process.env));
          if(lidos.some(l=>l===null)) return deny('comando do cmd com variável ou forma que não dá para conferir');
          textos=lidos.flat();
        }
        let nested=null;
        for(const texto of textos) { nested=checkCommand(texto,current,depth+1); if(nested) break; }
        if(nested) return nested;
      }
    }
  }
  return null;
}
