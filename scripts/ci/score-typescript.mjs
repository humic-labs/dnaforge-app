import ts from 'typescript';

const LOGICAL_OPS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

export function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function hasBody(node) {
  return Boolean(node.body);
}

function scriptKindFor(fileName) {
  if (fileName.endsWith('.tsx') || fileName.endsWith('.jsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.js') || fileName.endsWith('.cjs') || fileName.endsWith('.mjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function nameOf(node, sourceFile) {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (ts.isGetAccessorDeclaration(node) && node.name) {
    return `get ${node.name.getText(sourceFile)}`;
  }
  if (ts.isSetAccessorDeclaration(node) && node.name) {
    return `set ${node.name.getText(sourceFile)}`;
  }
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (node.name) return node.name.getText(sourceFile);
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && parent.name) {
    return parent.name.getText(sourceFile);
  }
  if (parent && ts.isPropertyAssignment(parent) && parent.name) {
    return parent.name.getText(sourceFile);
  }
  if (parent && ts.isPropertyDeclaration(parent) && parent.name) {
    return parent.name.getText(sourceFile);
  }
  return '<anonymous>';
}

function cyclomaticOf(fn) {
  let score = 1;
  const visit = (node) => {
    if (node !== fn && isFunctionLike(node)) return;
    switch (node.kind) {
      case ts.SyntaxKind.IfStatement:
      case ts.SyntaxKind.ForStatement:
      case ts.SyntaxKind.ForInStatement:
      case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement:
      case ts.SyntaxKind.DoStatement:
      case ts.SyntaxKind.CatchClause:
      case ts.SyntaxKind.ConditionalExpression:
        score += 1;
        break;
      case ts.SyntaxKind.CaseClause:
        score += 1;
        break;
      case ts.SyntaxKind.BinaryExpression:
        if (LOGICAL_OPS.has(node.operatorToken.kind)) score += 1;
        break;
      default:
        break;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return score;
}

function cognitiveOf(fn) {
  let score = 0;

  const visit = (node, nest) => {
    if (node !== fn && isFunctionLike(node)) return;

    if (ts.isIfStatement(node)) {
      visitIf(node, nest, false);
      return;
    }
    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      score += 1 + nest;
      ts.forEachChild(node, (child) => visit(child, nest + 1));
      return;
    }
    if (ts.isCatchClause(node)) {
      score += 1 + nest;
      ts.forEachChild(node, (child) => visit(child, nest + 1));
      return;
    }
    if (ts.isConditionalExpression(node)) {
      score += 1 + nest;
      visit(node.condition, nest);
      visit(node.whenTrue, nest + 1);
      visit(node.whenFalse, nest + 1);
      return;
    }
    if (ts.isSwitchStatement(node)) {
      score += 1 + nest;
      visit(node.expression, nest);
      visit(node.caseBlock, nest + 1);
      return;
    }
    if (ts.isBinaryExpression(node) && LOGICAL_OPS.has(node.operatorToken.kind)) {
      const parent = node.parent;
      const continues =
        parent &&
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === node.operatorToken.kind;
      if (!continues) score += 1;
      visit(node.left, nest);
      visit(node.right, nest);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nest));
  };

  const visitIf = (node, nest, isElseIf) => {
    score += isElseIf ? 1 : 1 + nest;
    visit(node.expression, nest);
    visit(node.thenStatement, nest + 1);
    if (!node.elseStatement) return;
    if (ts.isIfStatement(node.elseStatement)) {
      visitIf(node.elseStatement, nest, true);
      return;
    }
    score += 1;
    visit(node.elseStatement, nest + 1);
  };

  visit(fn, 0);
  return score;
}

function isAsUnknownAs(node) {
  if (!ts.isAsExpression(node)) return false;
  const inner = node.expression;
  if (!ts.isAsExpression(inner)) return false;
  return inner.type.kind === ts.SyntaxKind.UnknownKeyword;
}

function typeDebtIn(root) {
  let anyCount = 0;
  let unknownCount = 0;
  let asUnknownAs = 0;
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) anyCount += 1;
    if (node.kind === ts.SyntaxKind.UnknownKeyword) unknownCount += 1;
    if (isAsUnknownAs(node)) asUnknownAs += 1;
    ts.forEachChild(node, visit);
  };
  visit(root);
  return { anyCount, unknownCount, asUnknownAs };
}

function functionLoc(node, sourceFile) {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.end);
  return end.line - start.line + 1;
}

export function scoreTypeScript(text, fileName = 'file.ts') {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName)
  );
  const parseErrors = (sourceFile.parseDiagnostics ?? []).length;
  const functions = [];
  const visit = (node) => {
    if (isFunctionLike(node) && hasBody(node)) {
      const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      functions.push({
        name: nameOf(node, sourceFile),
        line: start.line + 1,
        loc: functionLoc(node, sourceFile),
        cyclomatic: cyclomaticOf(node),
        cognitive: cognitiveOf(node),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return {
    fileName,
    parseErrors,
    functions,
    typeDebt: typeDebtIn(sourceFile),
  };
}
