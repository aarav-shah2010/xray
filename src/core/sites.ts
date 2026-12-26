import ts from 'typescript';
import type { Site, SiteKind } from '../shared/types.js';

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;
export const isFn = (n: ts.Node): n is Fn =>
  (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)) && !!n.body;

const HTTP_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options']);
const EFFECTS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']);
const HOOK_WRAPPERS = new Set(['useCallback', 'useMemo', 'memo', 'forwardRef', 'cache', 'lazy']);
const NEXT_ROUTE = /(?:^|\/)app\/(.*?)route\.[cm]?[jt]sx?$/;
const NEXT_VERB = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

export const isAsync = (n: ts.Node): boolean => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
const isExported = (n: ts.Node): boolean => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
export const calleeName = (e: ts.Expression): string => ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';
const unwrapUp = (n: ts.Node): ts.Node => { let p = n.parent; while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isNonNullExpression(p))) p = p.parent; return p; };
export const nextRoutePath = (file: string): string | null => {
  const m = NEXT_ROUTE.exec(file); if (!m) return null;
  return '/' + m[1].split('/').filter((s) => s && !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[\.\.\.(.+)\]$/, '*$1').replace(/^\[(.+)\]$/, ':$1')).join('/');
};

function className(n: ts.Node): string { const c = n.parent; return ts.isClassLike(c) ? (c.name?.text ?? 'class') + '.' : ''; }
function hasJsx(n: ts.Node): boolean {
  let found = false;
  const v = (x: ts.Node): void => { if (found) return; if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x) || ts.isJsxFragment(x)) { found = true; return; } ts.forEachChild(x, v); };
  ts.forEachChild(n, v); return found;
}

function named(name: string, fn: Fn, file: string): { name: string; kind: SiteKind } {
  const rp = NEXT_VERB.test(name) ? nextRoutePath(file) : null;
  if (rp) return { name: `${name} ${rp}`, kind: 'route' };
  if (/^[A-Z]/.test(name) && /\.[jt]sx$/.test(file)) return { name, kind: 'component' };
  if (/^use[A-Z]/.test(name)) return { name, kind: 'hook' };
  if (/^(handle|on)[A-Z]/.test(name) && /\.[jt]sx$/.test(file)) return { name, kind: 'handler' };
  if (/^[A-Z]/.test(name) && hasJsx(fn)) return { name, kind: 'component' };
  return { name, kind: 'function' };
}

/** Decide whether a function is worth a probe, and what a human would call it. Null = leave it alone. */
export function describe(fn: Fn, file: string): { name: string; kind: SiteKind } | null {
  if (fn.asteriskToken) return null; // generators: suspending mid-body breaks span nesting, so we do not pretend
  if (ts.isMethodDeclaration(fn)) {
    const m = fn.name.getText();
    if (ts.isObjectLiteralExpression(fn.parent)) { const v = fn.parent.parent; return { name: (ts.isVariableDeclaration(v) && ts.isIdentifier(v.name) ? v.name.text + '.' : '') + m, kind: 'method' }; }
    return { name: className(fn) + m, kind: 'method' };
  }
  if (ts.isFunctionDeclaration(fn)) return named(fn.name?.text ?? 'default', fn, file);
  const p = unwrapUp(fn), own = ts.isFunctionExpression(fn) ? fn.name?.text : undefined; // a name the author wrote beats any label made up here
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return named(p.name.text, fn, file);
  if (ts.isPropertyAssignment(p)) {
    const o = p.parent.parent, key = p.name.getText();
    return { name: (ts.isVariableDeclaration(o) && ts.isIdentifier(o.name) ? o.name.text + '.' : '') + key, kind: 'method' };
  }
  if (ts.isPropertyDeclaration(p)) return { name: className(p) + p.name.getText(), kind: 'method' };
  if (ts.isExportAssignment(p)) return named(fn.name?.text ?? 'default', fn, file);
  if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) {
    const attr = p.parent.name.getText();
    if (/^on[A-Z]/.test(attr)) return { name: own ?? attr, kind: 'handler' };
  }
  if (ts.isCallExpression(p) && p.arguments.includes(fn as ts.Expression)) {
    const cn = calleeName(p.expression), a0 = p.arguments[0];
    if (EFFECTS.has(cn)) return { name: own ?? cn, kind: 'effect' };
    if (HOOK_WRAPPERS.has(cn)) {
      const v = unwrapUp(p);
      if (ts.isVariableDeclaration(v) && ts.isIdentifier(v.name)) return named(v.name.text, fn, file);
      return { name: ts.isFunctionExpression(fn) && fn.name ? fn.name.text : cn, kind: cn === 'memo' || cn === 'forwardRef' ? 'component' : 'callback' };
    }
    if (ts.isPropertyAccessExpression(p.expression) && HTTP_VERBS.has(cn) && a0 && ts.isStringLiteralLike(a0) && a0.text.startsWith('/'))
      return { name: `${cn.toUpperCase()} ${a0.text}`, kind: 'route' };
    if (cn === 'use') return { name: own ?? 'middleware', kind: 'function' };
    if (/^(setTimeout|setInterval|addEventListener|createServer|on|once|startTransition|transaction)$/.test(cn))
      return { name: own ?? (a0 && ts.isStringLiteralLike(a0) ? `${cn}(${a0.text})` : `${cn} callback`), kind: 'callback' };
  }
  if (fn.name && ts.isFunctionExpression(fn)) return named(fn.name.text, fn, file);
  return isAsync(fn) ? { name: '(async callback)', kind: 'callback' } : null;
}

export function siteId(sf: ts.SourceFile, file: string, n: ts.Node): string {
  const { line, character } = sf.getLineAndCharacterOfPosition(n.getStart(sf)); return `${file}:${line + 1}:${character + 1}`;
}

export function parse(file: string, text: string): ts.SourceFile {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  return ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, kind);
}

/** Enumerate sites and map each AST node to its site. Used by both the indexer and the transform. */
export function collectSites(sf: ts.SourceFile, file: string): Map<ts.Node, Site> {
  const out = new Map<ts.Node, Site>();
  const walk = (n: ts.Node, parent?: string): void => {
    let me = parent;
    if (isFn(n)) {
      const d = describe(n, file);
      if (d) {
        const s = sf.getLineAndCharacterOfPosition(n.getStart(sf));
        const id = `${file}:${s.line + 1}:${s.character + 1}`;
        const decl = ts.isVariableDeclaration(unwrapUp(n)) ? unwrapUp(n).parent?.parent : n;
        out.set(n, { id, file, line: s.line + 1, col: s.character + 1, endLine: sf.getLineAndCharacterOfPosition(n.end).line + 1, ...d, async: isAsync(n), parent, exported: !!decl && isExported(decl) || undefined });
        me = id;
      }
    }
    ts.forEachChild(n, (c) => walk(c, me));
  };
  walk(sf); return out;
}
