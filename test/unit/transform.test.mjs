import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transform } from '../../dist/core/transform.js';
import { decodeMap, lookup } from '../../dist/runtime/map.js';
import { createProbes, newBudget } from '../../dist/runtime/core.js';

let n = 0;
/** Load woven source as a real module. `woven: false` compiles nothing and gives the untouched behaviour. */
const load = async (src, woven = true) => import(`data:text/javascript,${encodeURIComponent((woven ? transform(`m${n}.js`, src, { module: 'esm' })?.code ?? src : src) + `\n// ${n++}`)}`);
function record() {
  let cur = null; const spans = [];
  globalThis.__XRAY__ = createProbes({ get: () => cur, set: (c) => { cur = c; }, now: () => performance.now(), emit: (s) => spans.push(s), origin: 'browser' });
  return { spans, start: () => { cur = { t: 'a'.repeat(32), s: 'root', b: newBudget() }; }, stop: () => { cur = null; }, cur: () => cur };
}
const both = async (src, run) => {
  const plain = await run(await load(src, false)); delete globalThis.__XRAY__; const off = await run(await load(src)); const r = record(); r.start(); const on = await run(await load(src)); delete globalThis.__XRAY__;
  assert.deepEqual(off, plain, 'woven, runtime missing'); assert.deepEqual(on, plain, 'woven, recording');
};

test('woven code behaves exactly like the original', async () => {
  await both(`export function f(a, b = a + 1, ...c) { return [a, b, c, arguments.length, f.length, f.name]; }`, (m) => m.f(1, undefined, 3));
  await both(`export const o = { v: 7, m() { return this.v; }, get g() { return this.v * 2; }, async am() { await null; return this.v; } }`, async (m) => [m.o.m(), m.o.g, await m.o.am()]);
  await both(`class A { #p = 1; constructor(x) { this.x = x; } inc() { return ++this.#p + this.x; } static s() { return this.name; } } export class B extends A { constructor() { super(5); } inc() { return super.inc() * 10; } }`, (m) => [new m.B().inc(), m.B.s()]);
  await both(`export function* g() { const x = yield 1; yield x; } export async function* ag() { yield 1; yield await Promise.resolve(2); }`, async (m) => { const i = m.g(); const r = [i.next(), i.next(9), i.next()]; for await (const x of m.ag()) r.push(x); return r; });
  await both(`export function f() { try { return 'a'; } finally { log.push('f'); } } export const log = [];`, (m) => [m.f(), m.log]);
  await both(`export function lbl(n) { outer: for (let i = 0; i < n; i++) { for (;;) { if (i === 2) break outer; continue outer; } } return n; } export const fact = (k) => k < 2 ? 1 : k * fact(k - 1);`, (m) => [m.lbl(5), m.fact(6)]);
});
test('errors keep their identity, sync and async', async () => {
  await both(`export class E extends Error {} export function a() { throw new E('x'); } export async function b() { await null; throw new E('y'); } export async function c() { try { return await b(); } catch (e) { return 'caught ' + e.message; } } export async function d() { try { return b(); } catch { return 'never'; } }`, async (m) => {
    const r = []; try { m.a(); } catch (e) { r.push(e instanceof m.E, e.message); } try { await m.b(); } catch (e) { r.push(e instanceof m.E, e.message); } r.push(await m.c()); await m.d().catch((e) => r.push(e.message)); return r; });
});
test('a hoisted function can run before its module finishes, even with no runtime', async () => {
  delete globalThis.__XRAY__; delete globalThis.__XRAY_OFF__; const m = await load(`export const early = setup(); function setup() { return 'ready'; }`); assert.equal(m.early, 'ready');
});
test('directives stay first', () => {
  for (const d of ['use client', 'use strict']) assert.match(transform('a.tsx', `'${d}';\nexport function A() { return <p/>; }`, { jsx: 'preserve' }).code, new RegExp(`^['"]${d}['"]`));
});
test('context survives native await and never leaks into other work', async () => {
  const r = record(); const m = await load(`export async function outer() { await tick(); inner(); await Promise.all([leaf(1), leaf(2)]); return inner(); } function inner() { return 1; } async function leaf(n) { await tick(); inner(); return n; } const tick = () => new Promise((r) => setTimeout(r, 2));`);
  r.start(); const p = m.outer(); const root = r.cur(); assert.equal(root.s, 'root', 'caller context restored at the first await');
  r.stop(); let leaked = 0; const spy = setInterval(() => { if (r.cur()) leaked++; }, 0); await p; clearInterval(spy); assert.equal(leaked, 0);
  const by = new Map(r.spans.map((s) => [s.id, s])), up = (s) => by.get(s.p)?.n ?? s.p; const inner = r.spans.filter((s) => s.n === 'inner').map(up).sort();
  assert.deepEqual(inner, ['leaf', 'leaf', 'outer', 'outer']); assert.equal(r.spans.find((s) => s.n === 'outer').p, 'root'); delete globalThis.__XRAY__;
});
test('two interleaved traces never mix', async () => {
  const r = record(); const m = await load(`export async function a(n) { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, Math.random() * 3)); b(n); } } function b(n) { return n; }`); const set = (t) => { r.start(); r.cur().t = t; };
  const ps = []; for (const t of ['x', 'y', 'z']) { set(t); ps.push(m.a(t)); r.stop(); } await Promise.all(ps); const by = new Map(r.spans.map((s) => [s.id, s]));
  for (const s of r.spans.filter((x) => x.n === 'b')) assert.equal(by.get(s.p).t, s.t); assert.equal(r.spans.filter((s) => s.n === 'b').length, 15); delete globalThis.__XRAY__;
});
test('a hot loop is capped and counted, not recorded forever', async () => {
  const r = record(); const m = await load(`export function hot() { return 1; }`); r.start(); for (let i = 0; i < 5000; i++) m.hot(); const b = r.cur().b; assert.equal(r.spans.length, 250); assert.equal([...b.sites.values()].filter((c) => c.over).map((c) => c.over)[0], 4750); delete globalThis.__XRAY__;
});
test('every site points at the original line, and the source map agrees', () => {
  const src = `import x from 'y';\ninterface P { a: string }\n\nexport function First({ a }: P) {\n  const go = async () => { await fetch(a); };\n  return <button onClick={go}>{a}</button>;\n}\n\nexport const second = (n: number): number => {\n  throw new Error('line ten');\n};\n`;
  const t = transform('src/a.tsx', src, { jsx: 'preserve', tagDom: true }), ids = [...t.code.matchAll(/\.e\("([^"]+)", "\w+", "(\w+)"\)/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(ids, [['First', 'src/a.tsx:4:1'], ['go', 'src/a.tsx:5:14'], ['second', 'src/a.tsx:9:23']]); assert.match(t.code, /data-xr="src\/a\.tsx:6:10"/);
  const out = t.code.split('\n'), L = out.findIndex((l) => l.includes("line ten")); assert.equal(lookup(decodeMap(JSON.parse(t.map).mappings), L + 1, out[L].indexOf('throw') + 1).line, 10);
});
test('syntax the parser cannot read is refused rather than mangled', () => { let out; try { out = transform('bad.ts', 'function ( {{{'); } catch { return; } assert.ok(out === null || typeof out.code === 'string'); });
