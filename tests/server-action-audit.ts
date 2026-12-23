/**
 * Finds every server action in the source tree and says whether it checks who is calling, for
 * tests/rbac-matrix.test.ts. Reads the syntax tree (TypeScript compiler API), not the text, so an
 * action counts however it is written, and a check counts only when its result decides something.
 *
 * An action is an exported function of a file that starts with "use server", or any function whose
 * own body starts with it. In each one:
 *
 *   - at least one policy check (POLICY_MODULES) must be called in the action's own body, with its
 *     result used: in a condition, returned, or kept in a variable that ends up in one;
 *   - no policy check may be called with its result dropped, or an async one without `await` (the
 *     promise is always truthy, so such a condition never refuses anybody);
 *   - no policy check may be called in an async callback of every/some/find/filter, for the same
 *     reason, even next to a check that works.
 *
 * An export that can't be followed to a function in the same file is a problem too: write it so that
 * it can. Whether the check is the right one for the action is for review.
 */
import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript";

/** Where policy checks live, and which of a module's exports are checks. */
export const POLICY_MODULES: Record<string, RegExp> = {
  "@/lib/admin-auth": /^(canAdmin\w+|isAnyOfferingOwner)$/,
  "@/lib/authz": /^(canViewOffering|canEditOffering\w*)$/,
  "@/lib/contact-access": /^canAdmin\w+$/,
  "@/lib/my-messages": /^canOwnerActOnContact$/,
};

/** `<module>#<export>` → whether it is async. */
export type PolicyChecks = ReadonlyMap<string, { async: boolean }>;
export type ActionReport = { name: string; line: number; problems: string[] };

const SOURCE_FILE = /\.(ts|tsx|mts|js|jsx|mjs)$/;

export function sourceFiles(root: string, dirs: readonly string[]): string[] {
  return dirs.flatMap((dir) =>
    fs
      .readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && SOURCE_FILE.test(e.name))
      .map((e) => path.relative(root, path.join(e.parentPath, e.name)))
  ).sort();
}

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : /js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) => ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((m) => m.kind === kind));

/** The policy checks the modules export now, so a new or renamed one needs no change here. */
export function loadPolicyChecks(root: string): Map<string, { async: boolean }> {
  const checks = new Map<string, { async: boolean }>();
  for (const [policyModule, names] of Object.entries(POLICY_MODULES)) {
    const file = `${policyModule.replace("@/", "")}.ts`;
    for (const s of parse(file, fs.readFileSync(path.join(root, file), "utf8")).statements) {
      if (ts.isFunctionDeclaration(s) && s.name && hasModifier(s, ts.SyntaxKind.ExportKeyword) && names.test(s.name.text)) {
        checks.set(`${policyModule}#${s.name.text}`, { async: hasModifier(s, ts.SyntaxKind.AsyncKeyword) });
      }
    }
  }
  return checks;
}

function startsWithUseServer(statements: readonly ts.Statement[]): boolean {
  for (const s of statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false;
    if (s.expression.text === "use server") return true;
  }
  return false;
}

type Fn = ts.FunctionLikeDeclaration;
const isFn = (n: ts.Node): n is Fn => ts.isFunctionLike(n) && "body" in n;

/** The expression without what doesn't change its value: parentheses, `as`, `satisfies`, `!`. */
function bare(e: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e) ? bare(e.expression) : e;
}

function forEachDescendant(node: ts.Node, visit: (n: ts.Node) => void): void {
  ts.forEachChild(node, (c) => {
    visit(c);
    forEachDescendant(c, visit);
  });
}

type Found = { name: string; node: ts.Node; fn: Fn | null };

/** Every value a "use server" file exports. `fn` is null when it isn't a function of this file. */
function exportedActions(sf: ts.SourceFile): Found[] {
  const local = new Map<string, Fn | null>();
  const asFn = (e: ts.Expression | undefined): Fn | null => {
    if (!e) return null;
    const v = bare(e);
    return ts.isArrowFunction(v) || ts.isFunctionExpression(v) ? v : ts.isIdentifier(v) ? (local.get(v.text) ?? null) : null;
  };
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name && s.body) local.set(s.name.text, s);
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) local.set(d.name.text, asFn(d.initializer));
  }
  const out: Found[] = [];
  for (const s of sf.statements) {
    if (ts.isExportAssignment(s)) {
      out.push({ name: "default", node: s, fn: asFn(s.expression) });
    } else if (ts.isExportDeclaration(s)) {
      if (s.isTypeOnly) continue;
      if (!s.exportClause || ts.isNamespaceExport(s.exportClause)) {
        out.push({ name: "*", node: s, fn: null });
        continue;
      }
      for (const e of s.exportClause.elements) {
        if (!e.isTypeOnly) out.push({ name: e.name.text, node: e, fn: s.moduleSpecifier ? null : (local.get((e.propertyName ?? e.name).text) ?? null) });
      }
    } else if (hasModifier(s, ts.SyntaxKind.ExportKeyword)) {
      if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || hasModifier(s, ts.SyntaxKind.DeclareKeyword)) continue;
      if (ts.isFunctionDeclaration(s)) {
        // An overload signature has no body; its implementation is listed.
        if (s.body) out.push({ name: s.name?.text ?? "default", node: s, fn: s });
      } else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) out.push({ name: d.name.getText(sf), node: d, fn: ts.isIdentifier(d.name) ? asFn(d.initializer) : null });
      } else {
        out.push({ name: "name" in s && s.name ? (s.name as ts.Node).getText(sf) : "export", node: s, fn: null });
      }
    }
  }
  return out;
}

/** Functions anywhere in the file whose own body starts with "use server". */
function inlineActions(sf: ts.SourceFile): Found[] {
  const out: Found[] = [];
  forEachDescendant(sf, (n) => {
    if (!isFn(n) || !n.body || !ts.isBlock(n.body) || !startsWithUseServer(n.body.statements)) return;
    const named = n.name ?? (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent) ? n.parent.name : undefined);
    out.push({ name: named?.getText(sf) ?? "inline action", node: n, fn: n });
  });
  return out;
}

/** Local names of the policy checks a file imports (`import { a as b }` counts as b). */
function importedChecks(sf: ts.SourceFile, checks: PolicyChecks): Map<string, { async: boolean }> {
  const out = new Map<string, { async: boolean }>();
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
    const bindings = s.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const spec = s.moduleSpecifier.text;
    const from = spec.startsWith(".") ? `@/${path.posix.join(path.posix.dirname(sf.fileName.replace(/\\/g, "/")), spec)}` : spec;
    for (const e of bindings.elements) {
      const check = checks.get(`${from}#${(e.propertyName ?? e.name).text}`);
      if (check) out.set(e.name.text, check);
    }
  }
  return out;
}

function enclosingFn(node: ts.Node): ts.Node | undefined {
  let n = node.parent;
  while (n && !ts.isFunctionLike(n)) n = n.parent;
  return n;
}

const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);
const COMPARISON = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
/** Array methods whose callback's answer decides the method's own: `courses.every((c) => canAdmin…(email, c))`. */
const PREDICATE_METHODS = new Set(["every", "some", "find", "filter"]);

/**
 * What becomes of an expression's value: "used" when it decides something in the action (a
 * condition, or the action's own answer), "dropped" when nothing reads it, "other" when it goes
 * somewhere this can't follow (an argument, a property, a nested function).
 */
function fate(expr: ts.Expression, action: Fn, seen: Set<string>): "used" | "dropped" | "other" {
  const here = (n: ts.Node) => (enclosingFn(n) === action ? "used" : "other");
  const p = expr.parent;
  if (
    ts.isParenthesizedExpression(p) ||
    ts.isAsExpression(p) ||
    ts.isSatisfiesExpression(p) ||
    ts.isNonNullExpression(p) ||
    ts.isAwaitExpression(p) ||
    (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken)
  ) {
    return fate(p, action, seen);
  }
  if (ts.isExpressionStatement(p) || ts.isVoidExpression(p)) return "dropped";
  if (ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p) || ts.isForStatement(p) || ts.isSwitchStatement(p)) return here(p);
  if (ts.isConditionalExpression(p)) return p.condition === expr ? here(p) : fate(p, action, seen);
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind;
    // `allowed && act()`: the left side decides whether the right one runs.
    if (LOGICAL.has(op)) return p.left === expr && ts.isExpressionStatement(p.parent) ? here(p) : fate(p, action, seen);
    if (COMPARISON.has(op)) return fate(p, action, seen);
    if (op === ts.SyntaxKind.CommaToken) return p.left === expr ? "dropped" : fate(p, action, seen);
    if (op === ts.SyntaxKind.EqualsToken && p.right === expr && ts.isIdentifier(p.left)) return variableFate(p.left, p, action, seen);
    return "other";
  }
  if (ts.isVariableDeclaration(p) && p.initializer === expr && ts.isIdentifier(p.name)) return variableFate(p.name, p, action, seen);
  const returnedFrom = ts.isReturnStatement(p) ? enclosingFn(p) : ts.isArrowFunction(p) && p.body === expr ? p : undefined;
  if (returnedFrom) {
    if (returnedFrom === action) return "used";
    // `list.every(async (x) => …)`: every/some/find/filter read a promise, which always counts as true.
    if (isAsyncFn(returnedFrom)) return "other";
    const predicate = predicateCall(returnedFrom);
    return predicate ? fate(predicate.call, action, seen) : "other";
  }
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "Boolean") return fate(p, action, seen);
  return "other";
}

/** A value kept in a variable: the best that becomes of any later use of that name in the action. */
function variableFate(name: ts.Identifier, from: ts.Node, action: Fn, seen: Set<string>): "used" | "dropped" | "other" {
  const key = `${name.text}@${from.pos}`;
  if (seen.has(key)) return "dropped";
  seen.add(key);
  const fates: string[] = [];
  forEachDescendant(action, (n) => {
    if (!ts.isIdentifier(n) || n.text !== name.text || n.pos < from.end) return;
    const p = n.parent;
    // Names that aren't reads of the variable: `x.name`, `{ name: … }`, a declaration, `name = …`.
    if (ts.isPropertyAccessExpression(p) && p.name === n) return;
    if ((ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) && p.name === n) return;
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return;
    fates.push(fate(n, action, seen));
  });
  return fates.includes("used") ? "used" : fates.includes("other") ? "other" : "dropped";
}

const isAsyncFn = (n: ts.Node) => (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && Boolean(n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));

/** The every/some/find/filter a function is the callback of, if any. */
function predicateCall(fn: ts.Node): { call: ts.CallExpression; method: string } | undefined {
  const call = fn.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== fn || !ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  return PREDICATE_METHODS.has(method) ? { call, method } : undefined;
}

/** The method whose async callback this call is in: `every` in `list.every(async (x) => …)`. */
function asyncPredicateAround(node: ts.Node, action: Fn): string | undefined {
  for (let fn = enclosingFn(node); fn && fn !== action; fn = enclosingFn(fn)) {
    const method = isAsyncFn(fn) ? predicateCall(fn)?.method : undefined;
    if (method) return method;
  }
  return undefined;
}

function awaited(call: ts.CallExpression, action: Fn): boolean {
  let n: ts.Node = call.parent;
  while (ts.isParenthesizedExpression(n)) n = n.parent;
  // `return check(…)` hands the promise to the caller, which waits for it.
  return ts.isAwaitExpression(n) || (ts.isReturnStatement(n) && enclosingFn(n) === action);
}

function problemsOf(action: Fn, sf: ts.SourceFile, checks: ReadonlyMap<string, { async: boolean }>): string[] {
  const problems: string[] = [];
  let used = 0;
  forEachDescendant(action, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
    const name = n.expression.text;
    const check = checks.get(name);
    if (!check) return;
    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    if (check.async && !awaited(n, action)) {
      problems.push(`line ${line}: ${name} is async and isn't awaited`);
      return;
    }
    const method = asyncPredicateAround(n, action);
    if (method) {
      problems.push(`line ${line}: ${name} is called in an async callback of ${method}(), which counts as true whatever the answer`);
      return;
    }
    const result = fate(n, action, new Set());
    if (result === "used") used++;
    else if (result === "dropped") problems.push(`line ${line}: the result of ${name} is ignored`);
  });
  if (!used && !problems.length) problems.push("no policy check decides anything in the action itself (canAdmin…, canViewOffering, isAnyOfferingOwner, canOwnerActOnContact)");
  return problems;
}

/** The server actions of one file (`file`: its path from the repository root), with what is wrong in each. */
export function auditServerActions(file: string, text: string, checks: PolicyChecks): ActionReport[] {
  if (!text.includes("use server")) return [];
  const sf = parse(file, text);
  const imported = importedChecks(sf, checks);
  const found = startsWithUseServer(sf.statements) ? exportedActions(sf) : [];
  for (const a of inlineActions(sf)) if (!found.some((f) => f.fn === a.fn)) found.push(a);
  return found.map(({ name, node, fn }) => ({
    name,
    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
    problems: fn ? problemsOf(fn, sf, imported) : ["not a function written in this file, so its check can't be seen: export an async function here"],
  }));
}
