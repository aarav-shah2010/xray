import ts from 'typescript';
import { calleeName, collectSites, isAsync, isFn, parse } from './sites.js';

export interface TransformResult { code: string; map: string; sites: number }
export interface TransformOptions { /** keep JSX for a later plugin */ jsx?: 'preserve' | 'react-jsx'; module?: 'esm' | 'cjs'; /** tag DOM elements with their source location */ tagDom?: boolean; /** add the browser runtime to the root layout's <head> */ clientSrc?: string; /** same, but read the address from this environment variable on every render, so it is never baked into a bundler's cache */ clientEnv?: string }

const F = ts.factory;
const FN = '__xr', FRAME = '__xf';
const FALLBACK = 'e(){},x(){},c(){},k(...a){(globalThis.__XRAY_Q__ ||= []).push(a)},f(a,e){return e},p(a,v){return v},r(a,v){return v},h(a,b,v){return v}';
const id = (s: string): ts.Identifier => F.createIdentifier(s);
const str = (s: string): ts.StringLiteral => F.createStringLiteral(s);
const probe = (m: string, ...a: ts.Expression[]): ts.CallExpression => F.createCallExpression(F.createPropertyAccessExpression(F.createCallExpression(id(FN), undefined, []), m), undefined, a);
const isDirective = (s: ts.Statement): boolean => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression);
/** Only calls can return a promise worth waiting for; leave plain values alone to avoid extra ticks. */
const mayBePromise = (e: ts.Expression): boolean => ts.isParenthesizedExpression(e) ? mayBePromise(e.expression) : ts.isConditionalExpression(e) ? mayBePromise(e.whenTrue) || mayBePromise(e.whenFalse) : ts.isCallExpression(e);

/**
 * Weave probes into one module.
 *
 *   function f() { body }        →  function f() { const __xf = __xr().e(id, kind, name); try { body } catch (e) { throw __xr().f(__xf, e) } finally { __xr().x(__xf) } }
 *   await expr                   →  __xr().r(__xf, await __xr().p(__xf, expr))
 *
 * The await form is what lets a browser trace survive NATIVE async/await: `p` hands the context back to the
 * caller at the moment of suspension and `r` restores it on resumption. No Zone.js, no down-levelling.
 */
export function transform(file: string, text: string, opt: TransformOptions = {}): TransformResult | null {
  const original = parse(file, text);
  const sites = collectSites(original, file);
  const isJsx = /\.[jt]sx$/.test(file) || /<[A-Za-z]/.test(text);
  if (!sites.size && !isJsx) return null;
  // transpileModule re-parses, so match nodes by position.
  const byPos = new Map<string, { id: string; kind: string; name: string }>();
  for (const [n, s] of sites) byPos.set(`${n.pos}:${n.end}`, s);
  const components: [string, string][] = [];

  const factory: ts.TransformerFactory<ts.SourceFile> = (ctx) => (sf) => {
    type Scope = { frame: boolean; inTry: boolean };
    const visit = (scope: Scope) => (n: ts.Node): ts.VisitResult<ts.Node> => {
      if (isFn(n)) return fn(n, scope);
      if (ts.isFunctionLike(n) || ts.isClassStaticBlockDeclaration(n)) return ts.visitEachChild(n, visit({ frame: false, inTry: false }), ctx); // ctor, accessor
      if (ts.isAwaitExpression(n) && scope.frame) {
        const inner = ts.visitNode(n.expression, visit(scope)) as ts.Expression;
        return ts.setTextRange(probe('r', id(FRAME), F.createAwaitExpression(probe('p', id(FRAME), inner))), n);
      }
      if (ts.isTryStatement(n)) {
        const v = visit({ ...scope, inTry: true });
        return F.updateTryStatement(n, ts.visitNode(n.tryBlock, v) as ts.Block, ts.visitNode(n.catchClause, v) as ts.CatchClause | undefined, ts.visitNode(n.finallyBlock, v) as ts.Block | undefined);
      }
      if (ts.isReturnStatement(n) && scope.frame && !scope.inTry && n.expression && mayBePromise(n.expression)) {
        const inner = ts.visitNode(n.expression, visit(scope)) as ts.Expression;
        return F.updateReturnStatement(n, probe('r', id(FRAME), F.createAwaitExpression(probe('p', id(FRAME), inner))));
      }
      if (ts.isForOfStatement(n) && n.awaitModifier && scope.frame) {
        const body = ts.visitNode(n.statement, visit(scope)) as ts.Statement;
        return F.updateForOfStatement(n, n.awaitModifier, n.initializer, ts.visitNode(n.expression, visit(scope)) as ts.Expression,
          F.createBlock([F.createExpressionStatement(probe('c', id(FRAME))), ...(ts.isBlock(body) ? body.statements : [body])], true));
      }
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && ts.isArrayBindingPattern(n.name) && /^(useState|useReducer|useOptimistic|useActionState)$/.test(calleeName(n.initializer.expression))) {
        const first = n.name.elements[0];
        const label = first && ts.isBindingElement(first) && ts.isIdentifier(first.name) ? first.name.text : 'state';
        return F.updateVariableDeclaration(n, n.name, n.exclamationToken, n.type, probe('h', str(at(n.initializer)), str(label), ts.visitEachChild(n.initializer, visit(scope), ctx)));
      }
      if ((opt.clientSrc || opt.clientEnv) && ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === 'html') {
        const el = ts.visitEachChild(n, visit(scope), ctx);
        const tag = (src: ts.JsxAttributeValue): ts.JsxSelfClosingElement => F.createJsxSelfClosingElement(id('script'), undefined, F.createJsxAttributes([F.createJsxAttribute(id('src'), src), F.createJsxAttribute(id('suppressHydrationWarning'), undefined)]));
        const env = (): ts.Expression => F.createPropertyAccessExpression(F.createPropertyAccessExpression(F.createPropertyAccessExpression(id('globalThis'), 'process'), 'env'), opt.clientEnv!);
        const script: ts.JsxChild = opt.clientEnv ? F.createJsxExpression(undefined, F.createConditionalExpression(env(), undefined, tag(F.createJsxExpression(undefined, env())), undefined, F.createNull())) : tag(str(opt.clientSrc!));
        const at = el.children.findIndex((c, i) => ts.isJsxElement(c) && (n.children[i] as ts.JsxElement).openingElement.tagName.getText(sf) === 'head');
        const head = at >= 0 ? el.children[at] as ts.JsxElement : null;
        const withScript = head ? F.updateJsxElement(head, head.openingElement, [script, ...head.children], head.closingElement) : F.createJsxElement(F.createJsxOpeningElement(id('head'), undefined, F.createJsxAttributes([])), [script], F.createJsxClosingElement(id('head')));
        return F.updateJsxElement(el, el.openingElement, head ? el.children.map((c) => c === head ? withScript : c) : [withScript, ...el.children], el.closingElement);
      }
      if (opt.tagDom && (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName) && /^[a-z]/.test(n.tagName.text)) {
        const attrs = ts.visitNode(n.attributes, visit(scope)) as ts.JsxAttributes;
        const tagged = F.updateJsxAttributes(attrs, [F.createJsxAttribute(id('data-xr'), str(at(n))), ...attrs.properties]);
        return ts.isJsxOpeningElement(n) ? F.updateJsxOpeningElement(n, n.tagName, n.typeArguments, tagged) : F.updateJsxSelfClosingElement(n, n.tagName, n.typeArguments, tagged);
      }
      return ts.visitEachChild(n, visit(scope), ctx);
    };
    const at = (n: ts.Node): string => { const p = original.getLineAndCharacterOfPosition(n.getStart(sf)); return `${file}:${p.line + 1}:${p.character + 1}`; };

    const fn = (n: ts.Node, outer: Scope): ts.Node => {
      const site = byPos.get(`${n.pos}:${n.end}`);
      const f = n as ts.FunctionLikeDeclaration & { body: ts.ConciseBody };
      if (!site) { // unprobed sync callback: awaits cannot occur here (async callbacks always get a probe)
        return ts.visitEachChild(n, visit({ frame: false, inTry: false }), ctx);
      }
      const asy = isAsync(n);
      const inner: Scope = { frame: asy, inTry: false };
      let head: ts.Statement[] = [], body: ts.Statement[];
      if (ts.isBlock(f.body)) {
        const st = f.body.statements; let i = 0; while (i < st.length && isDirective(st[i])) i++;
        head = st.slice(0, i); body = st.slice(i).map((s) => ts.visitNode(s, visit(inner)) as ts.Statement);
      } else {
        const e = ts.visitNode(f.body, visit(inner)) as ts.Expression;
        const ret = asy && mayBePromise(f.body as ts.Expression) ? probe('r', id(FRAME), F.createAwaitExpression(probe('p', id(FRAME), e))) : e;
        body = [ts.setTextRange(F.createReturnStatement(ret), f.body)];
      }
      const enter = F.createVariableStatement(undefined, F.createVariableDeclarationList([F.createVariableDeclaration(FRAME, undefined, undefined, probe('e', str(site.id), str(site.kind), str(site.name)))], ts.NodeFlags.Const));
      const guard = F.createTryStatement(F.createBlock(body, true),
        F.createCatchClause('__xe', F.createBlock([F.createThrowStatement(probe('f', id(FRAME), id('__xe')))])),
        F.createBlock([F.createExpressionStatement(probe('x', id(FRAME)))]));
      const block = ts.setTextRange(F.createBlock([...head, enter, guard], true), f.body);
      const params = f.parameters.map((p) => ts.visitNode(p, visit({ frame: false, inTry: false })) as ts.ParameterDeclaration);
      void outer;
      if (ts.isFunctionDeclaration(n)) return F.updateFunctionDeclaration(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, params, n.type, block);
      if (ts.isFunctionExpression(n)) return F.updateFunctionExpression(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, params, n.type, block);
      if (ts.isArrowFunction(n)) return F.updateArrowFunction(n, n.modifiers, n.typeParameters, params, n.type, n.equalsGreaterThanToken, block);
      const m = n as ts.MethodDeclaration;
      return F.updateMethodDeclaration(m, m.modifiers, m.asteriskToken, m.name, m.questionToken, m.typeParameters, params, m.type, block);
    };

    const st = sf.statements; let i = 0; while (i < st.length && isDirective(st[i])) i++;
    const rest = st.slice(i).map((s) => ts.visitNode(s, visit({ frame: false, inTry: false })) as ts.Statement);
    for (const s of original.statements) {
      const note = (name: string | undefined, node: ts.Node): void => { const hit = sites.get(node); if (name && hit?.kind === 'component') components.push([name, hit.id]); };
      if (ts.isFunctionDeclaration(s)) note(s.name?.text, s);
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        let e: ts.Expression | undefined = d.initializer;
        while (e && ts.isCallExpression(e)) e = e.arguments[0];
        if (e && ts.isIdentifier(d.name)) note(d.name.text, e);
      }
    }
    const reg = components.map(([name, sid]) => F.createExpressionStatement(probe('k', id(name), str(sid), str(name))));
    // A hoisted function (not a const) so circular imports can never hit a temporal dead zone.
    const accessor = F.createFunctionDeclaration(undefined, undefined, FN, undefined, [], undefined, F.createBlock([F.createReturnStatement(
      F.createBinaryExpression(F.createPropertyAccessExpression(id('globalThis'), '__XRAY__'), ts.SyntaxKind.BarBarToken, F.createCallExpression(id('__xrOff'), undefined, [])))]));
    return F.updateSourceFile(sf, [...st.slice(0, i), ...rest, ...reg, accessor]);
  };

  const js = /\.[cm]?jsx?$/.test(file);
  const out = ts.transpileModule(text, {
    fileName: js && isJsx && !file.endsWith('x') ? file + 'x' : file,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext, module: opt.module === 'cjs' ? ts.ModuleKind.Preserve : ts.ModuleKind.ESNext, allowJs: true, useDefineForClassFields: true, isolatedModules: true,
      jsx: opt.jsx === 'react-jsx' ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve, sourceMap: true, inlineSources: true, experimentalDecorators: /@\w+\s*\(/.test(text) && /experimentalDecorators/.test(text) || undefined,
    },
    transformers: { before: [factory] },
  });
  const map = JSON.parse(out.sourceMapText!); map.sources = [file]; map.sourcesContent = [text]; map.sourceRoot = '';
  const code = out.outputText.replace(/\/\/# sourceMappingURL=.*\s*$/, '') + `function __xrOff() { return globalThis.__XRAY_OFF__ ||= {${FALLBACK}}; }\n`;
  return { code, map: JSON.stringify(map), sites: sites.size };
}
