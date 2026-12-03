// Worker de análise sintática JS/TS via TypeScript embutido e índice SQLite por raiz
// via node:sqlite (DatabaseSync). O Worker NÃO lê arquivos do projeto: recebe o texto
// e os metadados já validados pelas guardas no processo do agente.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { obterLibsPadraoTs } from "./codigo-ts-libs.mjs";

let tsCache = null;
let DatabaseSyncCache = null;
const bancos = new Map();
const servicosSemantica = new Map();

const VROOT = "/__tcf_root__";
const VLIB = "/__tcf_lib__";

async function carregarTs() {
  if (!tsCache) {
    if (typeof globalThis.__filename === "undefined") {
      const self = fileURLToPath(import.meta.url);
      globalThis.__filename = self;
      globalThis.__dirname = dirname(self);
    }
    const mod = await import("typescript");
    tsCache = mod.default ?? mod;
  }
  return tsCache;
}

async function carregarDatabaseSync() {
  if (!DatabaseSyncCache) {
    const mod = await import("node:sqlite");
    DatabaseSyncCache = mod.DatabaseSync ?? mod.default?.DatabaseSync;
  }
  return DatabaseSyncCache;
}

function scriptKindDe(ts, linguagem) {
  switch (linguagem) {
    case "tsx":
      return ts.ScriptKind.TSX;
    case "jsx":
      return ts.ScriptKind.JSX;
    case "js":
    case "mjs":
    case "cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

export function extrairSimbolos(texto, arquivo, linguagem, ts, maxAssinatura = 200) {
  const sf = ts.createSourceFile(
    arquivo,
    texto,
    ts.ScriptTarget.Latest,
    true,
    scriptKindDe(ts, linguagem),
  );
  const cobertura =
    Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length > 0
      ? "parcial"
      : "completa_no_escopo";
  const simbolos = [];

  const posDe = (offset) => {
    const lc = sf.getLineAndCharacterOfPosition(offset);
    return { linha: lc.line + 1, coluna: lc.character + 1 };
  };

  const limparAssinatura = (bruto) => {
    const limpo = String(bruto ?? "")
      .replace(/\s+/g, " ")
      .replace(/\s*;$/, "")
      .trim();
    return limpo.length > maxAssinatura ? limpo.slice(0, maxAssinatura) : limpo;
  };

  const assinaturaAte = (startOffset, endOffset) =>
    limparAssinatura(texto.slice(startOffset, Math.max(startOffset, endOffset)));

  const assinaturaComCorpoChave = (node, startOffset = node.getStart(sf)) => {
    if (node.body && (ts.isBlock(node.body) || ts.isModuleBlock(node.body))) {
      return assinaturaAte(startOffset, node.body.getStart(sf));
    }
    const afterName = node.name ? node.name.getEnd() : startOffset;
    const brace = texto.indexOf("{", afterName);
    if (brace >= startOffset && brace < node.getEnd()) {
      return assinaturaAte(startOffset, brace);
    }
    return assinaturaAte(startOffset, node.getEnd());
  };

  const nomeDeNo = (nameNode) => {
    if (!nameNode) return null;
    if (
      ts.isIdentifier(nameNode) ||
      ts.isPrivateIdentifier(nameNode) ||
      ts.isStringLiteral(nameNode) ||
      ts.isNumericLiteral(nameNode)
    ) {
      return nameNode.text;
    }
    return nameNode.getText(sf);
  };

  const temModificadorExport = (node) => {
    const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : node.modifiers;
    if (!Array.isArray(mods)) return false;
    return mods.some(
      (m) =>
        m.kind === ts.SyntaxKind.ExportKeyword ||
        m.kind === ts.SyntaxKind.DefaultKeyword,
    );
  };

  const ehModuleExports = (expr) => {
    if (ts.isIdentifier(expr) && expr.text === "exports") return true;
    return (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "module" &&
      expr.name.text === "exports"
    );
  };

  const alvoPropriedadeExports = (expr) => {
    if (!ts.isPropertyAccessExpression(expr)) return null;
    if (ts.isIdentifier(expr.expression) && expr.expression.text === "exports") {
      return expr.name;
    }
    if (ehModuleExports(expr.expression)) {
      return expr.name;
    }
    return null;
  };

  const qualificar = (pai, nome) => (pai ? pai + "." + nome : nome);
  // Nomes absurdos (70 mil letras) não podem estourar os 60 KiB da resposta.
  const curtoNome = (texto, max = 300) => {
    const chars = Array.from(String(texto));
    return chars.length > max ? chars.slice(0, max).join("") + "…" : String(texto);
  };

  const emitir = ({
    nome,
    tipo,
    pai,
    assinatura,
    exportado,
    startOffset,
    endOffset,
    nameOffset,
  }) => {
    simbolos.push({
      nome: curtoNome(nome),
      tipo,
      nome_qualificado: curtoNome(qualificar(pai, nome), 600),
      assinatura,
      exportado: Boolean(exportado),
      inicio: posDe(startOffset),
      fim: posDe(endOffset),
      nome_em: posDe(nameOffset),
    });
  };

  // Funções, classes e const/let que guardam função declaradas DENTRO de um corpo de função
  // ou método (ex.: as dezenas de funções internas de uma fábrica createX). Variáveis comuns
  // ficam de fora para a lista não virar ruído; blocos if/for/try não são percorridos.
  const ehFuncaoExpr = (init) => init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
  const temFuncao = (obj) =>
    obj.properties.some((p) => ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) ||
      (ts.isPropertyAssignment(p) && (ehFuncaoExpr(p.initializer) || (ts.isObjectLiteralExpression(p.initializer) && temFuncao(p.initializer)))));
  // Métodos e funções de um objeto literal (const api = { rodar() {}, ler: () => {} }).
  const visitarObjeto = (obj, paiQualificado, profundidade = 0) => {
    if (!obj || !ts.isObjectLiteralExpression(obj) || profundidade > 8) return;
    for (const prop of obj.properties) {
      const start = prop.getStart(sf);
      const end = prop.getEnd();
      const nome = prop.name ? nomeDeNo(prop.name) : undefined;
      if (!nome) continue;
      const nameOffset = prop.name.getStart(sf);
      if (ts.isMethodDeclaration(prop)) {
        emitir({ nome, tipo: "metodo", pai: paiQualificado, assinatura: assinaturaComCorpoChave(prop, start), exportado: false, startOffset: start, endOffset: end, nameOffset });
        visitarCorpo(prop.body, qualificar(paiQualificado, nome), profundidade + 1);
      } else if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
        emitir({ nome, tipo: ts.isGetAccessorDeclaration(prop) ? "getter" : "setter", pai: paiQualificado, assinatura: assinaturaComCorpoChave(prop, start), exportado: false, startOffset: start, endOffset: end, nameOffset });
      } else if (ts.isPropertyAssignment(prop) && ehFuncaoExpr(prop.initializer)) {
        const init = prop.initializer;
        const sigEnd = init.body && ts.isBlock(init.body) ? init.body.getStart(sf) : end;
        emitir({ nome, tipo: "metodo", pai: paiQualificado, assinatura: assinaturaAte(start, sigEnd), exportado: false, startOffset: start, endOffset: end, nameOffset });
        visitarCorpo(init.body, qualificar(paiQualificado, nome), profundidade + 1);
      } else if (ts.isPropertyAssignment(prop) && ts.isObjectLiteralExpression(prop.initializer) && temFuncao(prop.initializer)) {
        emitir({ nome, tipo: "propriedade", pai: paiQualificado, assinatura: assinaturaAte(start, prop.initializer.getStart(sf)), exportado: false, startOffset: start, endOffset: end, nameOffset });
        visitarObjeto(prop.initializer, qualificar(paiQualificado, nome), profundidade + 1);
      }
    }
  };

  const visitarCorpo = (corpo, paiQualificado, profundidade = 0) => {
    if (!corpo || !ts.isBlock(corpo) || profundidade > 8) return;
    for (const stmt of corpo.statements) {
      const start = stmt.getStart(sf);
      const end = stmt.getEnd();
      // Funções dentro de if/try/for/while/blocos ficam sob o mesmo pai.
      if (ts.isBlock(stmt)) { visitarCorpo(stmt, paiQualificado, profundidade + 1); continue; }
      if (ts.isIfStatement(stmt)) {
        for (const ramo of [stmt.thenStatement, stmt.elseStatement]) if (ramo && ts.isBlock(ramo)) visitarCorpo(ramo, paiQualificado, profundidade + 1);
        continue;
      }
      if (ts.isTryStatement(stmt)) {
        for (const bloco of [stmt.tryBlock, stmt.catchClause?.block, stmt.finallyBlock]) visitarCorpo(bloco, paiQualificado, profundidade + 1);
        continue;
      }
      if ((ts.isForStatement(stmt) || ts.isForOfStatement(stmt) || ts.isForInStatement(stmt) || ts.isWhileStatement(stmt) || ts.isDoStatement(stmt)) && ts.isBlock(stmt.statement)) {
        visitarCorpo(stmt.statement, paiQualificado, profundidade + 1);
        continue;
      }
      // return function nome() {} / return { metodo() {} }
      if (ts.isReturnStatement(stmt) && stmt.expression) {
        const expr = stmt.expression;
        if (ts.isFunctionExpression(expr) && expr.name) {
          const nome = expr.name.text;
          const sigEnd = expr.body ? expr.body.getStart(sf) : end;
          emitir({ nome, tipo: "funcao", pai: paiQualificado, assinatura: assinaturaAte(expr.getStart(sf), sigEnd), exportado: false, startOffset: expr.getStart(sf), endOffset: expr.getEnd(), nameOffset: expr.name.getStart(sf) });
          visitarCorpo(expr.body, qualificar(paiQualificado, nome), profundidade + 1);
        } else if (ts.isObjectLiteralExpression(expr)) visitarObjeto(expr, paiQualificado, profundidade + 1);
        continue;
      }
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        const nome = stmt.name.text;
        emitir({ nome, tipo: "funcao", pai: paiQualificado, assinatura: assinaturaComCorpoChave(stmt, start), exportado: false, startOffset: start, endOffset: end, nameOffset: stmt.name.getStart(sf) });
        visitarCorpo(stmt.body, qualificar(paiQualificado, nome), profundidade + 1);
      } else if (ts.isClassDeclaration(stmt) && stmt.name) {
        const nome = stmt.name.text;
        emitir({ nome, tipo: "classe", pai: paiQualificado, assinatura: assinaturaComCorpoChave(stmt, start), exportado: false, startOffset: start, endOffset: end, nameOffset: stmt.name.getStart(sf) });
        visitarMembrosClasse(stmt.members, qualificar(paiQualificado, nome), profundidade + 1);
      } else if (ts.isVariableStatement(stmt)) {
        const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
        for (const decl of stmt.declarationList.declarations) {
          const init = decl.initializer;
          const objeto = init && ts.isObjectLiteralExpression(init) && temFuncao(init);
          if (!ts.isIdentifier(decl.name) || !(ehFuncaoExpr(init) || objeto || (init && ts.isClassExpression(init)))) continue;
          const nome = decl.name.text;
          const declStart = stmt.declarationList.declarations.length === 1 ? start : decl.getStart(sf);
          const declEnd = stmt.declarationList.declarations.length === 1 ? end : decl.getEnd();
          const sigEnd = ehFuncaoExpr(init) && init.body && ts.isBlock(init.body) ? init.body.getStart(sf) : declEnd;
          const classe = ts.isClassExpression(init);
          emitir({ nome, tipo: classe ? "classe" : isConst ? "constante" : "variavel", pai: paiQualificado, assinatura: assinaturaAte(declStart, sigEnd), exportado: false, startOffset: declStart, endOffset: declEnd, nameOffset: decl.name.getStart(sf) });
          if (classe) visitarMembrosClasse(init.members, qualificar(paiQualificado, nome), profundidade + 1);
          else if (objeto) visitarObjeto(init, qualificar(paiQualificado, nome), profundidade + 1);
          else visitarCorpo(init.body, qualificar(paiQualificado, nome), profundidade + 1);
        }
      }
    }
  };

  const visitarMembrosClasse = (members, paiQualificado, profundidade = 0) => {
    for (const member of members ?? []) {
      const start = member.getStart(sf);
      const end = member.getEnd();
      if (ts.isConstructorDeclaration(member)) {
        // O token da palavra constructor pela AST (comentários antes dela não confundem).
        const token = member.getChildren(sf).find((filho) => filho.kind === ts.SyntaxKind.ConstructorKeyword);
        const nameOffset = token ? token.getStart(sf) : start;
        emitir({
          nome: "constructor",
          tipo: "construtor",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset,
        });
        visitarCorpo(member.body, qualificar(paiQualificado, "constructor"), profundidade + 1);
      } else if (ts.isMethodDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "metodo",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
        visitarCorpo(member.body, qualificar(paiQualificado, nome), profundidade + 1);
      } else if (ts.isGetAccessorDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "getter",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isSetAccessorDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "setter",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isPropertyDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        const init = member.initializer;
        const sigEnd =
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
          init.body &&
          ts.isBlock(init.body)
            ? init.body.getStart(sf)
            : end;
        emitir({
          nome,
          tipo: "propriedade",
          pai: paiQualificado,
          assinatura: assinaturaAte(start, sigEnd),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      }
    }
  };

  const visitarMembrosInterface = (members, paiQualificado) => {
    for (const member of members ?? []) {
      const start = member.getStart(sf);
      const end = member.getEnd();
      if (ts.isMethodSignature(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "metodo",
          pai: paiQualificado,
          assinatura: assinaturaAte(start, end),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isPropertySignature(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "propriedade",
          pai: paiQualificado,
          assinatura: assinaturaAte(start, end),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isGetAccessorDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "getter",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isSetAccessorDeclaration(member)) {
        const nome = nomeDeNo(member.name);
        if (!nome) continue;
        emitir({
          nome,
          tipo: "setter",
          pai: paiQualificado,
          assinatura: assinaturaComCorpoChave(member, start),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: member.name.getStart(sf),
        });
      } else if (ts.isConstructSignatureDeclaration(member)) {
        emitir({
          nome: "new",
          tipo: "construtor",
          pai: paiQualificado,
          assinatura: assinaturaAte(start, end),
          exportado: false,
          startOffset: start,
          endOffset: end,
          nameOffset: start,
        });
      }
    }
  };

  const visitarMembrosEnum = (members, paiQualificado) => {
    for (const member of members ?? []) {
      const nome = nomeDeNo(member.name);
      if (!nome) continue;
      const start = member.getStart(sf);
      const end = member.getEnd();
      emitir({
        nome,
        tipo: "propriedade",
        pai: paiQualificado,
        assinatura: assinaturaAte(start, end),
        exportado: false,
        startOffset: start,
        endOffset: end,
        nameOffset: member.name.getStart(sf),
      });
    }
  };

  const visitarModuleDeclaration = (node, pai, exportadosNoEscopo) => {
    const nome = nomeDeNo(node.name);
    if (!nome) return;
    const start = node.getStart(sf);
    const end = node.getEnd();
    const ehNamespace = (node.flags & ts.NodeFlags.Namespace) !== 0;
    const exportado = temModificadorExport(node) || exportadosNoEscopo.has(nome);
    const qualificado = qualificar(pai, nome);
    emitir({
      nome,
      tipo: ehNamespace ? "namespace" : "modulo",
      pai,
      assinatura: assinaturaComCorpoChave(node, start),
      exportado,
      startOffset: start,
      endOffset: end,
      nameOffset: node.name.getStart(sf),
    });
    if (!node.body) return;
    if (ts.isModuleBlock(node.body)) {
      visitarStatements(node.body.statements, qualificado);
    } else if (ts.isModuleDeclaration(node.body)) {
      visitarModuleDeclaration(node.body, qualificado, new Set());
    }
  };

  const coletarBindingIdentifiers = (pattern, lista = []) => {
    for (const el of pattern.elements ?? []) {
      if (ts.isOmittedExpression(el)) continue;
      if (ts.isIdentifier(el.name)) {
        lista.push(el.name);
      } else if (ts.isObjectBindingPattern(el.name) || ts.isArrayBindingPattern(el.name)) {
        coletarBindingIdentifiers(el.name, lista);
      }
    }
    return lista;
  };

  const visitarStatements = (statements, pai) => {
    const exportadosNoEscopo = new Set();
    const declaradosNoEscopo = new Set();

    for (const stmt of statements ?? []) {
      if (
        ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isModuleDeclaration(stmt)
      ) {
        const n = nomeDeNo(stmt.name);
        if (n) declaradosNoEscopo.add(n);
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            declaradosNoEscopo.add(decl.name.text);
          } else if (
            ts.isObjectBindingPattern(decl.name) ||
            ts.isArrayBindingPattern(decl.name)
          ) {
            for (const id of coletarBindingIdentifiers(decl.name)) {
              declaradosNoEscopo.add(id.text);
            }
          }
        }
      } else if (
        ts.isExportDeclaration(stmt) &&
        !stmt.moduleSpecifier &&
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause)
      ) {
        for (const el of stmt.exportClause.elements) {
          exportadosNoEscopo.add((el.propertyName ?? el.name).text);
        }
      } else if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
        exportadosNoEscopo.add(stmt.expression.text);
      } else if (
        ts.isExpressionStatement(stmt) &&
        ts.isBinaryExpression(stmt.expression) &&
        stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const { left, right } = stmt.expression;
        if (ehModuleExports(left)) {
          if (ts.isIdentifier(right)) {
            exportadosNoEscopo.add(right.text);
          } else if (ts.isObjectLiteralExpression(right)) {
            for (const prop of right.properties) {
              if (ts.isShorthandPropertyAssignment(prop)) {
                exportadosNoEscopo.add(prop.name.text);
              } else if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)) {
                exportadosNoEscopo.add(prop.initializer.text);
              }
            }
          }
        } else {
          const propName = alvoPropriedadeExports(left);
          if (propName && ts.isIdentifier(right)) {
            exportadosNoEscopo.add(right.text);
          }
        }
      }
    }

    for (const stmt of statements ?? []) {
      const start = stmt.getStart(sf);
      const end = stmt.getEnd();

      if (ts.isClassDeclaration(stmt)) {
        const nome = nomeDeNo(stmt.name) ?? "default";
        const nameOffset = stmt.name ? stmt.name.getStart(sf) : start;
        const exportado = temModificadorExport(stmt) || exportadosNoEscopo.has(nome);
        const qualificado = qualificar(pai, nome);
        emitir({
          nome,
          tipo: "classe",
          pai,
          assinatura: assinaturaComCorpoChave(stmt, start),
          exportado,
          startOffset: start,
          endOffset: end,
          nameOffset,
        });
        visitarMembrosClasse(stmt.members, qualificado);
      } else if (ts.isInterfaceDeclaration(stmt)) {
        const nome = nomeDeNo(stmt.name);
        if (!nome) continue;
        const exportado = temModificadorExport(stmt) || exportadosNoEscopo.has(nome);
        const qualificado = qualificar(pai, nome);
        emitir({
          nome,
          tipo: "interface",
          pai,
          assinatura: assinaturaComCorpoChave(stmt, start),
          exportado,
          startOffset: start,
          endOffset: end,
          nameOffset: stmt.name.getStart(sf),
        });
        visitarMembrosInterface(stmt.members, qualificado);
      } else if (ts.isEnumDeclaration(stmt)) {
        const nome = nomeDeNo(stmt.name);
        if (!nome) continue;
        const exportado = temModificadorExport(stmt) || exportadosNoEscopo.has(nome);
        const qualificado = qualificar(pai, nome);
        emitir({
          nome,
          tipo: "enum",
          pai,
          assinatura: assinaturaComCorpoChave(stmt, start),
          exportado,
          startOffset: start,
          endOffset: end,
          nameOffset: stmt.name.getStart(sf),
        });
        visitarMembrosEnum(stmt.members, qualificado);
      } else if (ts.isModuleDeclaration(stmt)) {
        visitarModuleDeclaration(stmt, pai, exportadosNoEscopo);
      } else if (ts.isFunctionDeclaration(stmt)) {
        const nome = nomeDeNo(stmt.name) ?? "default";
        const nameOffset = stmt.name ? stmt.name.getStart(sf) : start;
        const exportado = temModificadorExport(stmt) || exportadosNoEscopo.has(nome);
        emitir({
          nome,
          tipo: "funcao",
          pai,
          assinatura: assinaturaComCorpoChave(stmt, start),
          exportado,
          startOffset: start,
          endOffset: end,
          nameOffset,
        });
        visitarCorpo(stmt.body, qualificar(pai, nome));
      } else if (ts.isTypeAliasDeclaration(stmt)) {
        const nome = nomeDeNo(stmt.name);
        if (!nome) continue;
        const exportado = temModificadorExport(stmt) || exportadosNoEscopo.has(nome);
        emitir({
          nome,
          tipo: "tipo",
          pai,
          assinatura: assinaturaAte(start, end),
          exportado,
          startOffset: start,
          endOffset: end,
          nameOffset: stmt.name.getStart(sf),
        });
      } else if (ts.isVariableStatement(stmt)) {
        const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
        const tipoVar = isConst ? "constante" : "variavel";
        const stmtExport = temModificadorExport(stmt);
        const decls = stmt.declarationList.declarations;
        const unica = decls.length === 1;

        for (const decl of decls) {
          const declStart = unica ? start : decl.getStart(sf);
          const declEnd = unica ? end : decl.getEnd();
          if (ts.isIdentifier(decl.name)) {
            const nome = decl.name.text;
            const exportado = stmtExport || exportadosNoEscopo.has(nome);
            const init = decl.initializer;
            let sigEnd = declEnd;
            if (
              init &&
              (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
              init.body &&
              ts.isBlock(init.body)
            ) {
              sigEnd = init.body.getStart(sf);
            } else if (init && ts.isClassExpression(init)) {
              const afterClass = init.name ? init.name.getEnd() : init.getStart(sf);
              const brace = texto.indexOf("{", afterClass);
              if (brace >= declStart && brace < declEnd) sigEnd = brace;
            }
            const tipoFinal =
              init && ts.isClassExpression(init) ? "classe" : tipoVar;
            emitir({
              nome,
              tipo: tipoFinal,
              pai,
              assinatura: assinaturaAte(declStart, sigEnd),
              exportado,
              startOffset: declStart,
              endOffset: declEnd,
              nameOffset: decl.name.getStart(sf),
            });
            if (init && ts.isClassExpression(init)) {
              visitarMembrosClasse(init.members, qualificar(pai, nome));
            } else if (ehFuncaoExpr(init)) {
              visitarCorpo(init.body, qualificar(pai, nome));
            } else if (init && ts.isObjectLiteralExpression(init)) {
              visitarObjeto(init, qualificar(pai, nome));
            }
          } else if (
            ts.isObjectBindingPattern(decl.name) ||
            ts.isArrayBindingPattern(decl.name)
          ) {
            for (const id of coletarBindingIdentifiers(decl.name)) {
              const nome = id.text;
              const exportado = stmtExport || exportadosNoEscopo.has(nome);
              emitir({
                nome,
                tipo: tipoVar,
                pai,
                assinatura: assinaturaAte(declStart, declEnd),
                exportado,
                startOffset: declStart,
                endOffset: declEnd,
                nameOffset: id.getStart(sf),
              });
            }
          }
        }
      } else if (ts.isExportAssignment(stmt) && !ts.isIdentifier(stmt.expression)) {
        const expr = stmt.expression;
        if (
          ts.isFunctionExpression(expr) ||
          ts.isArrowFunction(expr) ||
          ts.isClassExpression(expr)
        ) {
          const nome = nomeDeNo(expr.name) ?? "default";
          const nameOffset = expr.name ? expr.name.getStart(sf) : expr.getStart(sf);
          const ehClasse = ts.isClassExpression(expr);
          emitir({
            nome,
            tipo: ehClasse ? "classe" : "funcao",
            pai,
            assinatura: assinaturaComCorpoChave(expr, start),
            exportado: true,
            startOffset: start,
            endOffset: end,
            nameOffset,
          });
          if (ehClasse) {
            visitarMembrosClasse(expr.members, qualificar(pai, nome));
          }
        }
      } else if (
        ts.isExpressionStatement(stmt) &&
        ts.isBinaryExpression(stmt.expression) &&
        stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const { left, right } = stmt.expression;
        if (ehModuleExports(left)) {
          if (ts.isClassExpression(right) || ts.isFunctionExpression(right) || ts.isArrowFunction(right)) {
            const nome = nomeDeNo(right.name) ?? "default";
            const nameOffset = right.name ? right.name.getStart(sf) : left.getStart(sf);
            const ehClasse = ts.isClassExpression(right);
            emitir({
              nome,
              tipo: ehClasse ? "classe" : "funcao",
              pai,
              assinatura: assinaturaComCorpoChave(right, start),
              exportado: true,
              startOffset: start,
              endOffset: end,
              nameOffset,
            });
            if (ehClasse) {
              visitarMembrosClasse(right.members, qualificar(pai, nome));
            }
          } else if (ts.isObjectLiteralExpression(right)) {
            for (const prop of right.properties) {
              const pStart = prop.getStart(sf);
              const pEnd = prop.getEnd();
              if (ts.isMethodDeclaration(prop)) {
                const nome = nomeDeNo(prop.name);
                if (!nome) continue;
                emitir({
                  nome,
                  tipo: "funcao",
                  pai,
                  assinatura: assinaturaComCorpoChave(prop, pStart),
                  exportado: true,
                  startOffset: pStart,
                  endOffset: pEnd,
                  nameOffset: prop.name.getStart(sf),
                });
              } else if (ts.isGetAccessorDeclaration(prop)) {
                const nome = nomeDeNo(prop.name);
                if (!nome) continue;
                emitir({
                  nome,
                  tipo: "getter",
                  pai,
                  assinatura: assinaturaComCorpoChave(prop, pStart),
                  exportado: true,
                  startOffset: pStart,
                  endOffset: pEnd,
                  nameOffset: prop.name.getStart(sf),
                });
              } else if (ts.isSetAccessorDeclaration(prop)) {
                const nome = nomeDeNo(prop.name);
                if (!nome) continue;
                emitir({
                  nome,
                  tipo: "setter",
                  pai,
                  assinatura: assinaturaComCorpoChave(prop, pStart),
                  exportado: true,
                  startOffset: pStart,
                  endOffset: pEnd,
                  nameOffset: prop.name.getStart(sf),
                });
              } else if (ts.isPropertyAssignment(prop)) {
                const nome = nomeDeNo(prop.name);
                if (!nome) continue;
                const init = prop.initializer;
                if (ts.isIdentifier(init) && init.text === nome && declaradosNoEscopo.has(nome)) {
                  continue;
                }
                const ehFunc = ts.isArrowFunction(init) || ts.isFunctionExpression(init);
                const ehClasse = ts.isClassExpression(init);
                const sigEnd =
                  ehFunc && init.body && ts.isBlock(init.body)
                    ? init.body.getStart(sf)
                    : ehClasse
                      ? assinaturaComCorpoChave(init, pStart)
                      : pEnd;
                emitir({
                  nome,
                  tipo: ehClasse ? "classe" : ehFunc ? "funcao" : "propriedade",
                  pai,
                  assinatura:
                    typeof sigEnd === "string" ? sigEnd : assinaturaAte(pStart, sigEnd),
                  exportado: true,
                  startOffset: pStart,
                  endOffset: pEnd,
                  nameOffset: prop.name.getStart(sf),
                });
                if (ehClasse) {
                  visitarMembrosClasse(init.members, qualificar(pai, nome));
                }
              }
            }
          }
        } else {
          const propName = alvoPropriedadeExports(left);
          if (propName) {
            const nome = propName.text;
            if (ts.isIdentifier(right) && right.text === nome && declaradosNoEscopo.has(nome)) {
              continue;
            }
            const ehFunc = ts.isArrowFunction(right) || ts.isFunctionExpression(right);
            const ehClasse = ts.isClassExpression(right);
            const sigEnd =
              ehFunc && right.body && ts.isBlock(right.body)
                ? right.body.getStart(sf)
                : end;
            emitir({
              nome,
              tipo: ehClasse ? "classe" : ehFunc ? "funcao" : "propriedade",
              pai,
              assinatura: ehClasse
                ? assinaturaComCorpoChave(right, start)
                : assinaturaAte(start, sigEnd),
              exportado: true,
              startOffset: start,
              endOffset: end,
              nameOffset: propName.getStart(sf),
            });
            if (ehClasse) {
              visitarMembrosClasse(right.members, qualificar(pai, nome));
            }
          }
        }
      }
    }
  };

  visitarStatements(sf.statements, "");

  return {
    motor: "typescript",
    versao_motor: ts.version,
    cobertura,
    simbolos,
  };
}

async function obterBanco(dbPath) {
  let ctx = bancos.get(dbPath);
  if (ctx) return ctx;
  const DatabaseSync = await carregarDatabaseSync();
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = TRUNCATE;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    CREATE TABLE IF NOT EXISTS meta (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS arquivos (
      arquivo TEXT PRIMARY KEY,
      tamanho INTEGER NOT NULL,
      mtime_ns TEXT NOT NULL,
      hash TEXT NOT NULL,
      geracao INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS simbolos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      arquivo TEXT NOT NULL,
      nome TEXT NOT NULL,
      nome_minusculo TEXT NOT NULL,
      tipo TEXT NOT NULL,
      nome_qualificado TEXT NOT NULL,
      assinatura TEXT NOT NULL,
      exportado INTEGER NOT NULL,
      inicio_linha INTEGER NOT NULL,
      inicio_coluna INTEGER NOT NULL,
      fim_linha INTEGER NOT NULL,
      fim_coluna INTEGER NOT NULL,
      nome_linha INTEGER NOT NULL,
      nome_coluna INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_simbolos_nome_minusculo ON simbolos(nome_minusculo);
    CREATE INDEX IF NOT EXISTS idx_simbolos_arquivo ON simbolos(arquivo);
  `);

  const stmts = {
    getMeta: db.prepare("SELECT valor FROM meta WHERE chave = ?"),
    setMeta: db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)"),
    countArquivos: db.prepare("SELECT COUNT(*) AS total FROM arquivos"),
    listArquivos: db.prepare("SELECT arquivo, tamanho, mtime_ns, hash, geracao FROM arquivos"),
    deleteSimbolosArquivo: db.prepare("DELETE FROM simbolos WHERE arquivo = ?"),
    deleteArquivo: db.prepare("DELETE FROM arquivos WHERE arquivo = ?"),
    upsertArquivo: db.prepare(
      "INSERT OR REPLACE INTO arquivos (arquivo, tamanho, mtime_ns, hash, geracao) VALUES (?, ?, ?, ?, ?)",
    ),
    updateMtimeArquivo: db.prepare(
      "UPDATE arquivos SET tamanho = ?, mtime_ns = ?, geracao = ? WHERE arquivo = ?",
    ),
    insertSimbolo: db.prepare(`
      INSERT INTO simbolos (
        arquivo, nome, nome_minusculo, tipo, nome_qualificado, assinatura, exportado,
        inicio_linha, inicio_coluna, fim_linha, fim_coluna, nome_linha, nome_coluna
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getPorId: db.prepare(
      "SELECT id, arquivo, nome_minusculo, inicio_linha, inicio_coluna, nome_linha, nome_coluna FROM simbolos WHERE id = ?",
    ),
    pageCount: db.prepare("PRAGMA page_count"),
    pageSize: db.prepare("PRAGMA page_size"),
    buscarInicio: db.prepare(`
      SELECT
        id, arquivo, nome, tipo, nome_qualificado, assinatura, exportado,
        inicio_linha, inicio_coluna, fim_linha, fim_coluna, nome_linha, nome_coluna,
        CASE
          WHEN nome_minusculo = ? THEN 0
          WHEN INSTR(nome_minusculo, ?) = 1 THEN 1
          ELSE 2
        END AS ordem_match
      FROM simbolos
      WHERE INSTR(nome_minusculo, ?) > 0
        AND (? IS NULL OR tipo = ?)
      ORDER BY
        ordem_match ASC,
        arquivo ASC,
        inicio_linha ASC,
        inicio_coluna ASC,
        nome_linha ASC,
        nome_coluna ASC,
        id ASC
      LIMIT ?
    `),
    buscarApos: db.prepare(`
      SELECT * FROM (
        SELECT
          id, arquivo, nome, tipo, nome_qualificado, assinatura, exportado,
          inicio_linha, inicio_coluna, fim_linha, fim_coluna, nome_linha, nome_coluna,
          CASE
            WHEN nome_minusculo = ? THEN 0
            WHEN INSTR(nome_minusculo, ?) = 1 THEN 1
            ELSE 2
          END AS ordem_match
        FROM simbolos
        WHERE INSTR(nome_minusculo, ?) > 0
          AND (? IS NULL OR tipo = ?)
      )
      WHERE (ordem_match, arquivo, inicio_linha, inicio_coluna, nome_linha, nome_coluna, id) > (?, ?, ?, ?, ?, ?, ?)
      ORDER BY
        ordem_match ASC,
        arquivo ASC,
        inicio_linha ASC,
        inicio_coluna ASC,
        nome_linha ASC,
        nome_coluna ASC,
        id ASC
      LIMIT ?
    `),
  };

  ctx = { db, stmts };
  bancos.set(dbPath, ctx);
  return ctx;
}

function lerGeracao(stmts) {
  const row = stmts.getMeta.get("geracao");
  const num = row ? Number(row.valor) : 0;
  return Number.isSafeInteger(num) && num >= 0 ? num : 0;
}

function contarArquivos(stmts) {
  const row = stmts.countArquivos.get();
  return Number(row?.total ?? 0);
}

function tamanhoBancoBytes(stmts) {
  const pc = Number(stmts.pageCount.get()?.page_count ?? 0);
  const ps = Number(stmts.pageSize.get()?.page_size ?? 4096);
  return pc * ps;
}

function fecharBancos(dbPath = null) {
  if (dbPath) {
    const ctx = bancos.get(dbPath);
    if (ctx) {
      bancos.delete(dbPath);
      try {
        ctx.db.close();
      } catch {}
    }
    return;
  }
  for (const [chave, ctx] of bancos.entries()) {
    bancos.delete(chave);
    try {
      ctx.db.close();
    } catch {}
  }
}

// ---------- Host virtual e Language Service (lote 3) ----------

function normalizarCaminhoVirtual(p) {
  const str = String(p ?? "").replaceAll("\\", "/");
  const partes = [];
  for (const seg of str.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (partes.length > 0) partes.pop();
    } else {
      partes.push(seg);
    }
  }
  return "/" + partes.join("/");
}

function scriptKindPorCaminho(ts, caminho) {
  const lower = String(caminho ?? "").toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  if (lower.endsWith(".json")) return ts.ScriptKind.JSON;
  return ts.ScriptKind.TS;
}

function ehArquivoJs(caminho) {
  const lower = String(caminho ?? "").toLowerCase();
  return (
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  );
}

function limitarListaPaths(pathsBrutos) {
  const chaves = Array.isArray(pathsBrutos)
    ? pathsBrutos.map((p) => String(p))
    : pathsBrutos && typeof pathsBrutos === "object"
      ? Object.keys(pathsBrutos)
      : [];
  const paths = [];
  for (const chave of chaves) {
    if (paths.length >= 50) break;
    paths.push(chave.length > 300 ? chave.slice(0, 300) : chave);
  }
  const pathsOmitidos = Math.max(0, chaves.length - paths.length);
  return paths.length > 0 || pathsOmitidos > 0 ? { paths, pathsOmitidos } : null;
}

function compilarConfiguracaoTs(ts, tsconfigCadeia, tsconfigRel) {
  const rawCompilerOptions = {};
  let baseUrlVirtual = null;
  let pathsBaseVirtual = null;

  for (const item of tsconfigCadeia ?? []) {
    const vFile = VROOT + "/" + item.arquivoRel;
    const vDir = item.dirRel ? VROOT + "/" + item.dirRel : VROOT;
    const parsed = ts.parseConfigFileTextToJson(vFile, String(item.texto ?? ""));
    const cfg = parsed?.config;
    if (!cfg || typeof cfg !== "object") continue;
    const co = cfg.compilerOptions;
    if (!co || typeof co !== "object") continue;
    for (const [k, v] of Object.entries(co)) {
      if (k === "plugins") continue;
      rawCompilerOptions[k] = v;
    }
    if (typeof co.baseUrl === "string" && co.baseUrl.trim()) {
      baseUrlVirtual = normalizarCaminhoVirtual(vDir + "/" + co.baseUrl.trim());
    }
    if (co.paths && typeof co.paths === "object") {
      pathsBaseVirtual = vDir;
    }
  }

  delete rawCompilerOptions.plugins;
  if (baseUrlVirtual) {
    rawCompilerOptions.baseUrl = baseUrlVirtual;
  }

  const finalItem =
    Array.isArray(tsconfigCadeia) && tsconfigCadeia.length > 0
      ? tsconfigCadeia[tsconfigCadeia.length - 1]
      : null;
  const dirFinalVirtual = finalItem?.dirRel ? VROOT + "/" + finalItem.dirRel : VROOT;
  const fileFinalVirtual = finalItem?.arquivoRel
    ? VROOT + "/" + finalItem.arquivoRel
    : VROOT + "/tsconfig.json";

  const converted = ts.convertCompilerOptionsFromJson(
    rawCompilerOptions,
    dirFinalVirtual,
    fileFinalVirtual,
  );
  const convertedOpts = { ...(converted?.options ?? {}) };
  delete convertedOpts.plugins;

  if (convertedOpts.paths && !convertedOpts.pathsBasePath) {
    convertedOpts.pathsBasePath =
      baseUrlVirtual || pathsBaseVirtual || dirFinalVirtual;
  }

  const ehJsConfig =
    typeof tsconfigRel === "string" && tsconfigRel.toLowerCase().endsWith("jsconfig.json");
  const checkJsExplicito = Boolean(convertedOpts.checkJs);
  const allowJsExplicito =
    convertedOpts.allowJs !== undefined
      ? Boolean(convertedOpts.allowJs)
      : Boolean(ehJsConfig || checkJsExplicito);

  const compilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    ...convertedOpts,
    // Se o tsconfig definiu module sem moduleResolution (ex.: module CommonJS ou ES2020 em TS 6),
    // garante moduleResolution capaz de resolver node_modules e paths caso não tenha sido fixado.
    ...(rawCompilerOptions.moduleResolution === undefined
      ? { moduleResolution: ts.ModuleResolutionKind.Bundler }
      : {}),
    allowJs: true,
    checkJs: checkJsExplicito,
    noEmit: true,
    allowNonTsExtensions: true,
    skipLibCheck: true,
  };

  const opcoesRelevantes = {
    target:
      rawCompilerOptions.target !== undefined ? String(rawCompilerOptions.target) : "ES2022",
    module:
      rawCompilerOptions.module !== undefined ? String(rawCompilerOptions.module) : "ESNext",
    moduleResolution:
      rawCompilerOptions.moduleResolution !== undefined
        ? String(rawCompilerOptions.moduleResolution)
        : "bundler",
    strict: Boolean(compilerOptions.strict),
    allowJs: allowJsExplicito,
    checkJs: checkJsExplicito,
    ...(rawCompilerOptions.jsx !== undefined ? { jsx: String(rawCompilerOptions.jsx) } : {}),
    ...(rawCompilerOptions.baseUrl !== undefined
      ? { baseUrl: String(tsconfigCadeia?.at(-1)?.baseUrlOriginal ?? ".") }
      : {}),
  };
  const pathsLimitados = limitarListaPaths(rawCompilerOptions.paths);
  if (pathsLimitados) {
    if (pathsLimitados.paths.length > 0) opcoesRelevantes.paths = pathsLimitados.paths;
    if (pathsLimitados.pathsOmitidos > 0) {
      opcoesRelevantes.paths_omitidos = pathsLimitados.pathsOmitidos;
    }
  }
  for (const [chave, valor] of Object.entries(opcoesRelevantes)) {
    if (typeof valor === "string" && valor.length > 300) {
      opcoesRelevantes[chave] = valor.slice(0, 300);
    }
  }

  return { compilerOptions, opcoesRelevantes };
}

function reconstruirIndiceDiretorios(servico) {
  const dirs = new Set([VROOT, VLIB]);
  const addAncestrais = (vPath) => {
    let idx = vPath.lastIndexOf("/");
    while (idx > 0) {
      const dir = vPath.slice(0, idx);
      if (dirs.has(dir)) break;
      dirs.add(dir);
      idx = dir.lastIndexOf("/");
    }
  };
  for (const vPath of servico.arquivos.keys()) {
    addAncestrais(vPath);
  }
  servico.diretorios = dirs;
  if (!servico.caseSensitive) {
    servico.arquivosLower = new Map();
    for (const k of servico.arquivos.keys()) {
      servico.arquivosLower.set(k.toLowerCase(), k);
    }
    servico.diretoriosLower = new Set();
    for (const d of dirs) {
      servico.diretoriosLower.add(d.toLowerCase());
    }
  }
}

function obterOuCriarServicoSemantica(ts, { chaveServico, caseSensitive = true }) {
  let servico = servicosSemantica.get(chaveServico);
  if (servico) return servico;

  const libsPadrao = obterLibsPadraoTs();

  servico = {
    chaveServico,
    caseSensitive: Boolean(caseSensitive),
    arquivos: new Map(),
    arquivosLower: new Map(),
    arquivosAtivos: [],
    diretorios: new Set([VROOT, VLIB]),
    diretoriosLower: new Set([VROOT.toLowerCase(), VLIB.toLowerCase()]),
    configHash: "",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      allowNonTsExtensions: true,
      skipLibCheck: true,
    },
    opcoesRelevantes: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: false,
      allowJs: false,
      checkJs: false,
    },
    projectVersion: 1,
    ls: null,
  };

  const resolverArquivo = (fileName) => {
    const norm = normalizarCaminhoVirtual(fileName);
    if (norm.startsWith(VLIB + "/")) {
      const libName = norm.slice(VLIB.length + 1).toLowerCase();
      if (Object.hasOwn(libsPadrao, libName)) {
        return { ehLib: true, libName, texto: libsPadrao[libName] };
      }
      return null;
    }
    const direto = servico.arquivos.get(norm);
    if (direto) return direto;
    if (!servico.caseSensitive) {
      const realKey = servico.arquivosLower.get(norm.toLowerCase());
      if (realKey) return servico.arquivos.get(realKey) ?? null;
    }
    return null;
  };

  const libSnapshots = new Map();

  const host = {
    getProjectVersion: () => String(servico.projectVersion),
    getScriptFileNames: () => servico.arquivosAtivos,
    getScriptVersion: (fileName) => {
      const entry = resolverArquivo(fileName);
      if (!entry) return "0";
      return entry.ehLib ? "1" : String(entry.versao);
    },
    getScriptSnapshot: (fileName) => {
      const entry = resolverArquivo(fileName);
      if (!entry) return undefined;
      if (entry.ehLib) {
        let snap = libSnapshots.get(entry.libName);
        if (!snap) {
          snap = ts.ScriptSnapshot.fromString(entry.texto);
          libSnapshots.set(entry.libName, snap);
        }
        return snap;
      }
      if (!entry.snapshot) {
        entry.snapshot = ts.ScriptSnapshot.fromString(entry.texto);
      }
      return entry.snapshot;
    },
    getScriptKind: (fileName) => scriptKindPorCaminho(ts, fileName),
    getCurrentDirectory: () => VROOT,
    getCompilationSettings: () => servico.compilerOptions,
    getDefaultLibFileName: (options) => {
      const def = ts.getDefaultLibFileName(options);
      return VLIB + "/" + def;
    },
    fileExists: (fileName) => resolverArquivo(fileName) !== null,
    readFile: (fileName) => {
      const entry = resolverArquivo(fileName);
      return entry ? entry.texto : undefined;
    },
    directoryExists: (dirName) => {
      const norm = normalizarCaminhoVirtual(dirName);
      if (servico.diretorios.has(norm)) return true;
      if (!servico.caseSensitive && servico.diretoriosLower.has(norm.toLowerCase())) {
        return true;
      }
      return false;
    },
    getDirectories: (dirName) => {
      const norm = normalizarCaminhoVirtual(dirName);
      const prefix = (norm === "/" ? "" : norm) + "/";
      const prefixCmp = servico.caseSensitive ? prefix : prefix.toLowerCase();
      const subdirs = new Set();
      for (const d of servico.diretorios) {
        const dCmp = servico.caseSensitive ? d : d.toLowerCase();
        if (dCmp.startsWith(prefixCmp) && d.length > prefix.length) {
          const rest = d.slice(prefix.length);
          const slash = rest.indexOf("/");
          subdirs.add(slash >= 0 ? rest.slice(0, slash) : rest);
        }
      }
      return [...subdirs];
    },
    realpath: (p) => normalizarCaminhoVirtual(p),
    useCaseSensitiveFileNames: () => servico.caseSensitive,
  };

  // Um registro por serviço: o DocumentRegistry reaproveita o SourceFile quando
  // o caminho virtual e a versão coincidem, e duas raízes compartilhariam o texto.
  // Recriar o registro descarta SourceFile com impliedNodeFormat antigo (package.json).
  servico.recriarLinguagem = () => {
    servico.registro = ts.createDocumentRegistry(servico.caseSensitive, VROOT);
    servico.ls = ts.createLanguageService(host, servico.registro);
  };
  servico.recriarLinguagem();

  servicosSemantica.set(chaveServico, servico);
  return servico;
}

function ehPackageJsonVirtual(rel) {
  const norm = String(rel ?? "").replaceAll("\\", "/");
  return norm === "package.json" || norm.endsWith("/package.json");
}

function packageJsonFornecidoMudou(servico, msg) {
  for (const rel of msg.removidos ?? []) {
    if (ehPackageJsonVirtual(rel)) return true;
  }
  for (const item of msg.atualizados ?? []) {
    if (!ehPackageJsonVirtual(item.arquivo)) continue;
    const vPath = normalizarCaminhoVirtual(VROOT + "/" + item.arquivo);
    const anterior = servico.arquivos.get(vPath);
    if (!anterior || anterior.texto !== item.texto) return true;
  }
  return false;
}

function sincronizarServicoSemantica(ts, msg) {
  const servico = obterOuCriarServicoSemantica(ts, {
    chaveServico: msg.chaveServico,
    caseSensitive: msg.caseSensitive !== false,
  });

  let mudou = false;
  const packageJsonAlterado = packageJsonFornecidoMudou(servico, msg);

  if (typeof msg.configHash === "string" && msg.configHash !== servico.configHash) {
    const { compilerOptions, opcoesRelevantes } = compilarConfiguracaoTs(
      ts,
      msg.tsconfigCadeia ?? [],
      msg.tsconfigRel ?? null,
    );
    servico.compilerOptions = compilerOptions;
    servico.opcoesRelevantes = opcoesRelevantes;
    servico.configHash = msg.configHash;
    mudou = true;
  }

  let mudouEstrutura = false;
  for (const rel of msg.removidos ?? []) {
    const vPath = normalizarCaminhoVirtual(VROOT + "/" + rel);
    if (servico.arquivos.delete(vPath)) {
      mudou = true;
      mudouEstrutura = true;
    }
  }

  for (const item of msg.atualizados ?? []) {
    const vPath = normalizarCaminhoVirtual(VROOT + "/" + item.arquivo);
    const anterior = servico.arquivos.get(vPath);
    if (!anterior) {
      servico.arquivos.set(vPath, {
        texto: item.texto,
        versao: item.versao ?? 1,
        snapshot: null,
      });
      mudou = true;
      mudouEstrutura = true;
    } else {
      const versaoNova = Number(item.versao);
      const versaoAtual = Number(anterior.versao);
      if (Number.isFinite(versaoNova) && Number.isFinite(versaoAtual) && versaoNova < versaoAtual) {
        continue;
      }
      if (anterior.versao !== item.versao || anterior.texto !== item.texto) {
        anterior.texto = item.texto;
        anterior.versao = item.versao ?? anterior.versao + 1;
        anterior.snapshot = null;
        mudou = true;
      }
    }
  }

  if (packageJsonAlterado) {
    servico.recriarLinguagem?.();
    mudou = true;
  }

  if (Array.isArray(msg.arquivosAtivos)) {
    const novosAtivos = msg.arquivosAtivos.map((rel) =>
      normalizarCaminhoVirtual(VROOT + "/" + rel),
    );
    if (
      novosAtivos.length !== servico.arquivosAtivos.length ||
      novosAtivos.some((v, i) => v !== servico.arquivosAtivos[i])
    ) {
      servico.arquivosAtivos = novosAtivos;
      mudou = true;
    }
  }

  if (mudouEstrutura) {
    reconstruirIndiceDiretorios(servico);
  }
  if (mudou) {
    servico.projectVersion++;
  }

  return servico;
}

function posDeSourceFile(sf, offset) {
  const seguro = Math.max(0, Math.min(Number(offset ?? 0), sf.text.length));
  const lc = sf.getLineAndCharacterOfPosition(seguro);
  return { linha: lc.line + 1, coluna: lc.character + 1 };
}

function offsetDeLinhaColuna(sf, linha1Based, coluna1Based) {
  const lineStarts = sf.getLineStarts();
  const lineIdx = Number(linha1Based) - 1;
  const colIdx = Number(coluna1Based) - 1;
  if (!Number.isSafeInteger(lineIdx) || lineIdx < 0 || lineIdx >= lineStarts.length) {
    return null;
  }
  const lineStart = lineStarts[lineIdx];
  const lineEnd = lineIdx + 1 < lineStarts.length ? lineStarts[lineIdx + 1] : sf.text.length;
  let lineLen = lineEnd - lineStart;
  while (
    lineLen > 0 &&
    (sf.text[lineStart + lineLen - 1] === "\n" || sf.text[lineStart + lineLen - 1] === "\r")
  ) {
    lineLen--;
  }
  if (!Number.isSafeInteger(colIdx) || colIdx < 0 || colIdx > lineLen) {
    return null;
  }
  return lineStart + colIdx;
}

function trechoDaLinhaSourceFile(sf, linha1Based, maxChars = 200) {
  const lineStarts = sf.getLineStarts();
  const idx = Number(linha1Based) - 1;
  if (idx < 0 || idx >= lineStarts.length) return "";
  const start = lineStarts[idx];
  const end = idx + 1 < lineStarts.length ? lineStarts[idx + 1] : sf.text.length;
  let textoLinha = sf.text.slice(start, end).replace(/\r?\n$/, "");
  if (idx === 0 && textoLinha.startsWith("\uFEFF")) {
    textoLinha = textoLinha.slice(1);
  }
  return textoLinha.length > maxChars ? textoLinha.slice(0, maxChars) : textoLinha;
}

function encontrarNoNaPosicao(ts, sf, start, end) {
  let achado = sf;
  const visitar = (node) => {
    const nStart = node.getStart(sf);
    const nEnd = node.getEnd();
    if (start >= nStart && end <= nEnd) {
      achado = node;
      ts.forEachChild(node, visitar);
    }
  };
  ts.forEachChild(sf, visitar);
  return achado;
}

function ehDeclaracaoComNome(ts, parent, node) {
  if (!parent || parent.name !== node) return false;
  return (
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isClassExpression(parent) ||
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeAliasDeclaration(parent) ||
    ts.isEnumDeclaration(parent) ||
    ts.isEnumMember(parent) ||
    ts.isModuleDeclaration(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isBindingElement(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isTypeParameterDeclaration(parent)
  );
}

function ehShorthandEmDestructuringEscrita(ts, propNode) {
  let cur = propNode.parent;
  while (cur && (ts.isObjectLiteralExpression(cur) || ts.isArrayLiteralExpression(cur) || ts.isPropertyAssignment(cur) || ts.isParenthesizedExpression(cur))) {
    const pai = cur.parent;
    if (pai && ts.isBinaryExpression(pai) && pai.operatorToken.kind === ts.SyntaxKind.EqualsToken && pai.left === cur) {
      return true;
    }
    cur = pai;
  }
  return false;
}

function classificarPapelOcorrencia(
  ts,
  sf,
  start,
  length,
  { isDefinition = false, isWriteAccess, modo = "referencias" } = {},
) {
  const end = start + Math.max(0, length);
  const node = encontrarNoNaPosicao(ts, sf, start, end);

  // 1. Import / export specifiers e cláusulas de importação/reexportação
  for (let cur = node; cur && cur !== sf; cur = cur.parent) {
    if (
      ts.isImportSpecifier(cur) ||
      ts.isImportClause(cur) ||
      ts.isNamespaceImport(cur) ||
      ts.isImportEqualsDeclaration(cur) ||
      ts.isExportSpecifier(cur) ||
      ts.isNamespaceExport(cur)
    ) {
      return "importacao";
    }
  }

  // 2. Callee de CallExpression, NewExpression ou TaggedTemplateExpression
  let exprAlvo = node;
  if (
    node.parent &&
    ((ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
      (ts.isElementAccessExpression(node.parent) &&
        node.parent.argumentExpression === node))
  ) {
    exprAlvo = node.parent;
  }
  while (
    exprAlvo.parent &&
    (ts.isParenthesizedExpression(exprAlvo.parent) ||
      ts.isNonNullExpression(exprAlvo.parent) ||
      ts.isAsExpression(exprAlvo.parent) ||
      ts.isTypeAssertionExpression?.(exprAlvo.parent))
  ) {
    exprAlvo = exprAlvo.parent;
  }
  const paiExpr = exprAlvo.parent;
  if (paiExpr) {
    if (
      (ts.isCallExpression(paiExpr) && paiExpr.expression === exprAlvo) ||
      (ts.isNewExpression(paiExpr) && paiExpr.expression === exprAlvo) ||
      (ts.isTaggedTemplateExpression(paiExpr) && paiExpr.tag === exprAlvo)
    ) {
      return "chamada";
    }
  }

  // 3. Declaração
  if (modo === "definicao" || modo === "implementacoes") {
    return "declaracao";
  }
  if (ehDeclaracaoComNome(ts, node.parent, node) || isDefinition) {
    return "declaracao";
  }

  // 4. ShorthandPropertyAssignment ({ x }): é leitura a menos que esteja em destructuring assignment
  if (node.parent && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
    return ehShorthandEmDestructuringEscrita(ts, node.parent) ? "escrita" : "leitura";
  }

  // 5. Escrita / leitura pelo isWriteAccess
  if (isWriteAccess === true) return "escrita";
  if (isWriteAccess === false) return "leitura";
  return "referencia";
}

function caminhoVirtualParaRelativo(vFileName) {
  const norm = normalizarCaminhoVirtual(vFileName);
  if (norm.startsWith(VROOT + "/")) {
    return { tipo: "raiz", arquivoRel: norm.slice(VROOT.length + 1) };
  }
  if (norm.startsWith(VLIB + "/")) {
    return { tipo: "lib", libName: norm.slice(VLIB.length + 1) };
  }
  return { tipo: "externo", caminho: norm };
}

function executarConsultaReferencias(ts, servico, msg) {
  const vAlvo = normalizarCaminhoVirtual(VROOT + "/" + msg.arquivo);
  const program = servico.ls.getProgram();
  const sfAlvo = program?.getSourceFile(vAlvo);
  if (!sfAlvo) {
    throw new Error("O arquivo não pôde ser carregado no serviço semântico: " + msg.arquivo);
  }

  const pos = offsetDeLinhaColuna(sfAlvo, msg.linha, msg.coluna);
  if (pos === null) {
    throw new Error(
      "Posição fora dos limites do arquivo (linha " +
        msg.linha +
        ", coluna " +
        msg.coluna +
        "): " +
        msg.arquivo,
    );
  }

  const modo = msg.modo;
  const incluirDeclaracao = msg.incluir_declaracao !== false;
  const maxTrecho = msg.maxTrecho ?? 200;
  const brutos = [];
  const definicoesOriginais = new Set();

  if (modo === "definicao") {
    const defs = servico.ls.getDefinitionAtPosition(vAlvo, pos) ?? [];
    for (const d of defs) {
      brutos.push({
        fileName: d.fileName,
        textSpan: d.textSpan,
        isDefinition: true,
        isWriteAccess: undefined,
      });
    }
  } else if (modo === "implementacoes") {
    const impls = servico.ls.getImplementationAtPosition(vAlvo, pos) ?? [];
    for (const im of impls) {
      brutos.push({
        fileName: im.fileName,
        textSpan: im.textSpan,
        isDefinition: true,
        isWriteAccess: undefined,
      });
    }
  } else {
    const grupos = servico.ls.findReferences(vAlvo, pos) ?? [];
    for (const g of grupos) {
      if (g.definition && g.definition.kind !== "alias" && g.definition.textSpan) {
        definicoesOriginais.add(
          normalizarCaminhoVirtual(g.definition.fileName) +
            ":" +
            g.definition.textSpan.start +
            ":" +
            g.definition.textSpan.length,
        );
      }
      for (const r of g.references ?? []) {
        brutos.push(r);
      }
    }
  }

  const vistos = new Set();
  const itens = [];

  for (const r of brutos) {
    if (!r || !r.textSpan || typeof r.fileName !== "string") continue;
    const vFile = normalizarCaminhoVirtual(r.fileName);
    const start = Number(r.textSpan.start ?? 0);
    const length = Number(r.textSpan.length ?? 0);
    const chaveUnica = vFile + ":" + start + ":" + length;
    if (vistos.has(chaveUnica)) continue;
    vistos.add(chaveUnica);

    const sf = program?.getSourceFile(vFile);
    if (!sf) continue;

    const ehDef = Boolean(r.isDefinition) || definicoesOriginais.has(chaveUnica);
    const papel = classificarPapelOcorrencia(ts, sf, start, length, {
      isDefinition: ehDef,
      isWriteAccess: r.isWriteAccess,
      modo,
    });

    if (modo === "referencias" && !incluirDeclaracao && papel === "declaracao") {
      continue;
    }

    const inicio = posDeSourceFile(sf, start);
    const fim = posDeSourceFile(sf, start + Math.max(0, length));
    const trecho = trechoDaLinhaSourceFile(sf, inicio.linha, maxTrecho);
    const origem = caminhoVirtualParaRelativo(vFile);

    itens.push({
      origem,
      inicio,
      fim,
      papel,
      trecho,
    });
  }

  return {
    motor: "typescript",
    versao_motor: ts.version,
    arquivos_carregados: servico.arquivosAtivos.length,
    itens,
  };
}

function executarConsultaDiagnosticos(ts, servico, msg) {
  const vAlvo = normalizarCaminhoVirtual(VROOT + "/" + msg.arquivo);
  const program = servico.ls.getProgram();
  const sfAlvo = program?.getSourceFile(vAlvo);
  if (!sfAlvo) {
    throw new Error("O arquivo não pôde ser carregado no serviço semântico: " + msg.arquivo);
  }

  const nivel = msg.nivel ?? "tipos";
  const maxMensagem = msg.maxMensagem ?? 500;
  const ehJs = ehArquivoJs(msg.arquivo);
  const temCheckJs =
    Boolean(servico.compilerOptions.checkJs) ||
    Boolean(sfAlvo.checkJsDirective?.enabled);
  const apenasSintaxePorJs = nivel === "tipos" && ehJs && !temCheckJs;
  const soSintaxe = nivel === "sintaxe" || apenasSintaxePorJs;

  const sintaticos = servico.ls.getSyntacticDiagnostics(vAlvo) ?? [];
  const semanticos = soSintaxe ? [] : (servico.ls.getSemanticDiagnostics(vAlvo) ?? []);

  const vistos = new Set();
  const diagnosticos = [];

  for (const d of [...sintaticos, ...semanticos]) {
    if (!d) continue;
    const codigo = Number(d.code ?? 0);
    const start = typeof d.start === "number" ? d.start : 0;
    const length = typeof d.length === "number" ? Math.max(0, d.length) : 0;
    const chave = codigo + ":" + start + ":" + length;
    if (vistos.has(chave)) continue;
    vistos.add(chave);

    const severidade =
      d.category === ts.DiagnosticCategory.Error
        ? "erro"
        : d.category === ts.DiagnosticCategory.Warning
          ? "aviso"
          : "sugestao";

    let mensagem = ts
      .flattenDiagnosticMessageText(d.messageText, "\n")
      .replaceAll(VROOT + "/", "")
      .replaceAll(VROOT, ".");
    if (mensagem.length > maxMensagem) {
      mensagem = mensagem.slice(0, maxMensagem);
    }

    const sfDiag = d.file ?? sfAlvo;
    const inicio = typeof d.start === "number" ? posDeSourceFile(sfDiag, start) : { linha: 1, coluna: 1 };
    const fim =
      typeof d.start === "number"
        ? posDeSourceFile(sfDiag, start + length)
        : { linha: 1, coluna: 1 };

    diagnosticos.push({
      codigo,
      severidade,
      mensagem,
      inicio,
      fim,
    });
  }

  return {
    motor: "typescript",
    versao_motor: ts.version,
    opcoes_relevantes: servico.opcoesRelevantes,
    apenasSintaxePorJs,
    diagnosticos,
  };
}

export function iniciarWorkerCodigo() {
  if (!parentPort) return;
  parentPort.on("message", async (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.simulateHang === true) {
      while (true) {}
    }
    try {
      const acao = msg.acao ?? "extrair_arquivo";
      if (acao === "extrair_arquivo") {
        const ts = await carregarTs();
        const resultado = extrairSimbolos(
          msg.texto,
          msg.arquivo,
          msg.linguagem,
          ts,
          msg.maxAssinatura ?? 200,
        );
        parentPort.postMessage({ id: msg.id, ok: true, resultado });
        return;
      }

      if (acao === "indice_fechar") {
        fecharBancos(msg.dbPath ?? null);
        if (!msg.dbPath) {
          servicosSemantica.clear();
        }
        parentPort.postMessage({ id: msg.id, ok: true, resultado: { fechado: true } });
        return;
      }

      if (acao === "semantica_limpar") {
        if (msg.chaveServico) {
          servicosSemantica.delete(msg.chaveServico);
        } else {
          servicosSemantica.clear();
        }
        parentPort.postMessage({ id: msg.id, ok: true, resultado: { limpo: true } });
        return;
      }

      if (acao === "semantica_referencias" || acao === "semantica_diagnosticos") {
        const ts = await carregarTs();
        const maxRssMiB = Number(msg.maxRssMiB ?? 900);
        const ignorarChecagemRss = msg.ignorarChecagemRss === true;
        const rssAntesMiB = process.memoryUsage.rss() / (1024 * 1024);
        if (!ignorarChecagemRss && maxRssMiB > 0 && rssAntesMiB > maxRssMiB) {
          servicosSemantica.clear();
          parentPort.postMessage({
            id: msg.id,
            ok: true,
            resultado: {
              motor: "typescript",
              versao_motor: ts.version,
              descartadoPorRss: true,
              rssMiB: Math.round(rssAntesMiB),
              arquivos_carregados: 0,
              opcoes_relevantes: {},
              itens: [],
              diagnosticos: [],
            },
          });
          return;
        }

        const servico = sincronizarServicoSemantica(ts, msg);
        const res =
          acao === "semantica_referencias"
            ? executarConsultaReferencias(ts, servico, msg)
            : executarConsultaDiagnosticos(ts, servico, msg);

        const rssDepoisMiB = process.memoryUsage.rss() / (1024 * 1024);
        if (!ignorarChecagemRss && maxRssMiB > 0 && rssDepoisMiB > maxRssMiB) {
          servicosSemantica.clear();
          res.descartadoPorRss = true;
          res.rssMiB = Math.round(rssDepoisMiB);
        }

        parentPort.postMessage({ id: msg.id, ok: true, resultado: res });
        return;
      }

      if (acao === "indice_abrir") {
        const [ts, { stmts }] = await Promise.all([carregarTs(), obterBanco(msg.dbPath)]);
        parentPort.postMessage({
          id: msg.id,
          ok: true,
          resultado: {
            motor: "typescript",
            versao_motor: ts.version,
            geracao: lerGeracao(stmts),
            indexados: contarArquivos(stmts),
            tamanhoBytes: tamanhoBancoBytes(stmts),
          },
        });
        return;
      }

      if (acao === "indice_listar_arquivos") {
        const { stmts } = await obterBanco(msg.dbPath);
        parentPort.postMessage({
          id: msg.id,
          ok: true,
          resultado: {
            geracao: lerGeracao(stmts),
            arquivos: stmts.listArquivos.all(),
          },
        });
        return;
      }

      if (acao === "indice_aplicar_lote") {
        const [ts, { db, stmts }] = await Promise.all([carregarTs(), obterBanco(msg.dbPath)]);
        const arquivos = Array.isArray(msg.arquivos) ? msg.arquivos : [];
        const removidos = Array.isArray(msg.removidos) ? msg.removidos : [];
        const apenasMtime = Array.isArray(msg.apenasMtime) ? msg.apenasMtime : [];
        const maxAssinatura = msg.maxAssinatura ?? 200;
        const maxBancoBytes = Number(msg.maxBancoBytes ?? 0);
        const forcarCommitGeracao = msg.forcarCommitGeracao === true;

        const geracaoAtual = lerGeracao(stmts);
        let geracaoFinal = geracaoAtual;
        const novaGeracao = geracaoAtual + 1;
        let gravadosNoLote = 0;
        let truncadoPorBytes = false;

        if (
          arquivos.length > 0 &&
          removidos.length === 0 &&
          apenasMtime.length === 0 &&
          !forcarCommitGeracao &&
          maxBancoBytes > 0 &&
          tamanhoBancoBytes(stmts) >= maxBancoBytes
        ) {
          parentPort.postMessage({
            id: msg.id,
            ok: true,
            resultado: {
              motor: "typescript",
              versao_motor: ts.version,
              geracao: geracaoAtual,
              indexados: contarArquivos(stmts),
              gravadosNoLote: 0,
              truncadoPorBytes: true,
              tamanhoBytes: tamanhoBancoBytes(stmts),
            },
          });
          return;
        }

        const arquivosComErro = [];
        const arquivosGrandes = [];
        const arquivosGravados = [];
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const arq of removidos) {
            stmts.deleteSimbolosArquivo.run(arq);
            stmts.deleteArquivo.run(arq);
          }
          for (const item of apenasMtime) {
            stmts.updateMtimeArquivo.run(
              item.tamanho,
              String(item.mtime_ns),
              novaGeracao,
              item.arquivo,
            );
          }
          for (const item of arquivos) {
            if (maxBancoBytes > 0 && tamanhoBancoBytes(stmts) >= maxBancoBytes) {
              truncadoPorBytes = true;
              break;
            }
            // A extração fica fora do savepoint: um RangeError (pilha) não pode
            // abortar a transação nem desfazer os outros arquivos do lote.
            let ext;
            try {
              ext = extrairSimbolos(
                item.texto,
                item.arquivo,
                item.linguagem,
                ts,
                maxAssinatura,
              );
            } catch {
              arquivosComErro.push(item.arquivo);
              continue;
            }
            db.exec("SAVEPOINT tcf_arquivo");
            try {
              stmts.deleteSimbolosArquivo.run(item.arquivo);
              stmts.upsertArquivo.run(
                item.arquivo,
                item.tamanho,
                String(item.mtime_ns),
                item.hash,
                novaGeracao,
              );
              for (const s of ext.simbolos) {
                stmts.insertSimbolo.run(
                  item.arquivo,
                  s.nome,
                  s.nome.toLowerCase(),
                  s.tipo,
                  s.nome_qualificado,
                  s.assinatura,
                  s.exportado ? 1 : 0,
                  s.inicio.linha,
                  s.inicio.coluna,
                  s.fim.linha,
                  s.fim.coluna,
                  s.nome_em.linha,
                  s.nome_em.coluna,
                );
              }
              const tamanhoApos = tamanhoBancoBytes(stmts);
              if (maxBancoBytes > 0 && tamanhoApos > maxBancoBytes) {
                // Só este arquivo não cabe: desfaz ele e segue com os próximos (menores).
                db.exec("ROLLBACK TO tcf_arquivo");
                db.exec("RELEASE tcf_arquivo");
                arquivosGrandes.push(item.arquivo);
                continue;
              }
              db.exec("RELEASE tcf_arquivo");
              arquivosGravados.push(item.arquivo);
              gravadosNoLote++;
              if (maxBancoBytes > 0 && tamanhoApos >= maxBancoBytes) {
                truncadoPorBytes = true;
                break;
              }
            } catch (err) {
              try {
                db.exec("ROLLBACK TO tcf_arquivo");
              } catch {}
              try {
                db.exec("RELEASE tcf_arquivo");
              } catch {}
              const msg = String(err?.message ?? err);
              if (/full|SQLITE_FULL|cheio/i.test(msg)) {
                truncadoPorBytes = true;
                break;
              }
              arquivosComErro.push(item.arquivo);
            }
          }

          if (
            removidos.length > 0 ||
            apenasMtime.length > 0 ||
            gravadosNoLote > 0 ||
            forcarCommitGeracao
          ) {
            stmts.setMeta.run("geracao", String(novaGeracao));
            geracaoFinal = novaGeracao;
          }
          db.exec("COMMIT");
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {}
          throw err;
        }

        const tamanhoBytes = tamanhoBancoBytes(stmts);
        if (maxBancoBytes > 0 && tamanhoBytes >= maxBancoBytes) {
          truncadoPorBytes = true;
        }

        parentPort.postMessage({
          id: msg.id,
          ok: true,
          resultado: {
            motor: "typescript",
            versao_motor: ts.version,
            geracao: geracaoFinal,
            indexados: contarArquivos(stmts),
            gravadosNoLote,
            truncadoPorBytes,
            tamanhoBytes,
            arquivosComErro,
            arquivosGrandes,
            arquivosGravados,
            arquivosRemovidos: removidos,
          },
        });
        return;
      }

      if (acao === "indice_buscar") {
        const [ts, { stmts }] = await Promise.all([carregarTs(), obterBanco(msg.dbPath)]);
        const termo = String(msg.nomeMinusculo ?? "");
        const tipo = msg.tipo ?? null;
        const limite = Number(msg.limite ?? 250);
        const geracao = lerGeracao(stmts);
        const geracaoEsperada = msg.geracaoEsperada;
        if (
          geracaoEsperada != null &&
          Number.isFinite(Number(geracaoEsperada)) &&
          Number(geracaoEsperada) !== geracao
        ) {
          parentPort.postMessage({
            id: msg.id,
            ok: true,
            resultado: {
              motor: "typescript",
              versao_motor: ts.version,
              geracao,
              geracaoAlterada: true,
              indexados: contarArquivos(stmts),
              linhas: [],
            },
          });
          return;
        }
        let k = Array.isArray(msg.aposChave) && msg.aposChave.length === 7 ? msg.aposChave : null;
        if (!k && msg.aposId != null && Number.isSafeInteger(Number(msg.aposId))) {
          const row = stmts.getPorId.get(Number(msg.aposId));
          if (!row) {
            parentPort.postMessage({
              id: msg.id,
              ok: true,
              resultado: {
                motor: "typescript",
                versao_motor: ts.version,
                geracao,
                ancoraAusente: true,
                indexados: contarArquivos(stmts),
                linhas: [],
              },
            });
            return;
          }
          const nome = String(row.nome_minusculo ?? "");
          const ordem = nome === termo ? 0 : nome.startsWith(termo) ? 1 : 2;
          k = [
            ordem,
            String(row.arquivo),
            Number(row.inicio_linha),
            Number(row.inicio_coluna),
            Number(row.nome_linha),
            Number(row.nome_coluna),
            Number(row.id),
          ];
        }

        const linhas = k
          ? stmts.buscarApos.all(
              termo,
              termo,
              termo,
              tipo,
              tipo,
              k[0],
              k[1],
              k[2],
              k[3],
              k[4],
              k[5],
              k[6],
              limite,
            )
          : stmts.buscarInicio.all(termo, termo, termo, tipo, tipo, limite);

        parentPort.postMessage({
          id: msg.id,
          ok: true,
          resultado: {
            motor: "typescript",
            versao_motor: ts.version,
            geracao: lerGeracao(stmts),
            indexados: contarArquivos(stmts),
            linhas,
          },
        });
        return;
      }

      throw new Error("Ação desconhecida no worker de código: " + acao);
    } catch (error) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        error: String(error?.message || error),
      });
    }
  });
}

if (!isMainThread && workerData?.tcfCodigoWorker === true) {
  iniciarWorkerCodigo();
}
