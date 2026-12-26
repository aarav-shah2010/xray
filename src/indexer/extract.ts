import ts from 'typescript';
import { collectSites, nextRoutePath, parse } from '../core/sites.js';
import type { Site } from '../shared/types.js';

export interface CallRef { from: string | null; name: string; obj?: string; line: number; type: 'call' | 'ref' | 'render' }
export interface Extract {
  file: string; hash: string; lines: number; sites: Site[];
  imports: { local: string; imported: string; spec: string }[];
  exports: { name: string; local?: string; spec?: string }[];
  refs: CallRef[];
  /** DOM element source positions, for click-to-source */
  elements: { id: string; tag: string; line: number; endLine: number; owner: string | null; handlers: { event: string; expr: string }[] }[];
  fetches: { from: string | null; method: string; path: string; line: number }[];
  routes: { method: string; path: string; handler: string; inline: boolean; line: number }[];
  sql: { from: string | null; tables: string[]; op: string; line: number }[];
  test: boolean; jsx: boolean;
  /** names bound at some scope → site ids */
  names: Record<string, string[]>;
}
const SQL = /^\s*(?:with\b[\s\S]+?\b)?(select|insert|update|delete)\b[\s\S]*?\b(?:from|into|set|join)\b/i;
export const isTestFile = (f: string): boolean => /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f);

export function extract(file: string, text: string, hash: string): Extract {
  const sf = parse(file, text), siteOf = collectSites(sf, file);
  const x: Extract = { file, hash, lines: sf.getLineStarts().length, sites: [...siteOf.values()], imports: [], exports: [], refs: [], elements: [], fetches: [], routes: [], sql: [], test: isTestFile(file), jsx: false, names: {} };
  const ln = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const pos = (n: ts.Node): string => { const p = sf.getLineAndCharacterOfPosition(n.getStart(sf)); return `${file}:${p.line + 1}:${p.character + 1}`; };
  for (const s of x.sites) if (/^[\w$.]+$/.test(s.name)) (x.names[s.name] ??= []).push(s.id);
  const strOf = (e: ts.Node | undefined): string | null => {
    if (!e) return null;
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((t) => '*' + t.literal.text).join('');
    return null;
  };
  const RESERVED = new Set(['undefined', 'null', 'true', 'false', 'e', 'event', 'props', 'children']);
  const walk = (n: ts.Node, owner: string | null): void => {
    const s = siteOf.get(n); if (s) owner = s.id;
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text, c = n.importClause;
      if (c?.name) x.imports.push({ local: c.name.text, imported: 'default', spec });
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) x.imports.push({ local: c.namedBindings.name.text, imported: '*', spec });
        else for (const el of c.namedBindings.elements) if (!el.isTypeOnly && !c.isTypeOnly) x.imports.push({ local: el.name.text, imported: (el.propertyName ?? el.name).text, spec });
      }
      if (!c) x.imports.push({ local: '', imported: '', spec });
      return;
    }
    if (ts.isExportDeclaration(n)) {
      const spec = n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : undefined;
      if (n.exportClause && ts.isNamedExports(n.exportClause)) for (const el of n.exportClause.elements) x.exports.push({ name: el.name.text, local: (el.propertyName ?? el.name).text, spec });
      else if (spec) x.exports.push({ name: '*', spec });
      return;
    }
    if (ts.isExportAssignment(n)) { let e = n.expression; while (ts.isCallExpression(e) && e.arguments[0]) e = e.arguments[0]; x.exports.push({ name: 'default', local: ts.isIdentifier(e) ? e.text : 'default' }); }
    if ((ts.isFunctionDeclaration(n) || ts.isVariableStatement(n) || ts.isClassDeclaration(n)) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      const def = ts.getModifiers(n)!.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      const names = ts.isVariableStatement(n) ? n.declarationList.declarations.flatMap((d) => ts.isIdentifier(d.name) ? [d.name.text] : []) : [n.name?.text ?? 'default'];
      for (const nm of names) x.exports.push({ name: def ? 'default' : nm, local: nm });
    }
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      x.jsx = true;
      const tag = n.tagName.getText(sf), handlers: { event: string; expr: string }[] = [];
      for (const a of n.attributes.properties) if (ts.isJsxAttribute(a) && a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression) {
        const e = a.initializer.expression, nm = a.name.getText(sf);
        if (/^on[A-Z]/.test(nm)) handlers.push({ event: nm, expr: siteOf.get(e)?.id ?? e.getText(sf).slice(0, 80) });
        if (ts.isIdentifier(e) && !RESERVED.has(e.text)) x.refs.push({ from: owner, name: e.text, line: ln(a), type: 'ref' });
      }
      if (/^[a-z]/.test(tag)) { const whole = ts.isJsxOpeningElement(n) ? n.parent : n; x.elements.push({ id: pos(n), tag, line: ln(n), endLine: sf.getLineAndCharacterOfPosition(whole.end).line + 1, owner, handlers }); }
      else { const [a, b] = tag.split('.'); x.refs.push(b ? { from: owner, obj: a, name: b, line: ln(n), type: 'render' } : { from: owner, name: a, line: ln(n), type: 'render' }); }
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const c = n.expression, args = n.arguments ?? ([] as unknown as ts.NodeArray<ts.Expression>);
      if (ts.isIdentifier(c)) x.refs.push({ from: owner, name: c.text, line: ln(n), type: 'call' });
      else if (ts.isPropertyAccessExpression(c)) {
        const o = c.expression;
        if (ts.isIdentifier(o)) x.refs.push({ from: owner, obj: o.text, name: c.name.text, line: ln(n), type: 'call' });
        else if (o.kind === ts.SyntaxKind.ThisKeyword) x.refs.push({ from: owner, obj: 'this', name: c.name.text, line: ln(n), type: 'call' });
        const verb = c.name.text, p0 = args[0] && ts.isStringLiteralLike(args[0]) ? args[0].text : null;
        if (/^(get|post|put|patch|delete)$/.test(verb) && p0?.startsWith('/') && args.length > 1) {
          const h = args[args.length - 1], inline = siteOf.get(h);
          if (inline || ts.isIdentifier(h)) x.routes.push({ method: verb.toUpperCase(), path: p0, handler: inline?.id ?? (h as ts.Identifier).text, inline: !!inline, line: ln(n) });
        }
      }
      for (const a of args) if (ts.isIdentifier(a) && !RESERVED.has(a.text)) x.refs.push({ from: owner, name: a.text, line: ln(a), type: 'ref' });
      const cn = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) && c.expression.getText(sf) === 'window' ? c.name.text : '';
      if (cn === 'fetch') {
        const p = strOf(args[0]); let method = 'GET';
        if (args[1] && ts.isObjectLiteralExpression(args[1])) for (const pr of args[1].properties) if (ts.isPropertyAssignment(pr) && pr.name.getText(sf) === 'method') method = strOf(pr.initializer)?.toUpperCase() ?? 'ANY';
        if (p) x.fetches.push({ from: owner, method, path: p.replace(/^https?:\/\/[^/]+/, '').split('?')[0], line: ln(n) });
      }
    }
    if ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n))) {
      const t = strOf(n)!; const m = t.length > 12 ? SQL.exec(t) : null;
      if (m) x.sql.push({ from: owner, op: m[1].toUpperCase(), line: ln(n), tables: [...new Set([...t.matchAll(/\b(?:from|join|into|update)\s+["`]?(\w+)/gi)].map((k) => k[1]))] });
    }
    ts.forEachChild(n, (c) => walk(c, owner));
  };
  walk(sf, null);
  const np = nextRoutePath(file);
  if (np) for (const s of x.sites) if (s.kind === 'route' && !s.parent) { const [method] = s.name.split(' '); x.routes.push({ method, path: np, handler: s.id, inline: true, line: s.line }); x.names[method] = [s.id]; }
  return x;
}
