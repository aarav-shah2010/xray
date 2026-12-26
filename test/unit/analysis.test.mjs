import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble, diffTraces, findProblems, selfTimes } from '../../dist/analysis/trace.js';
const T = 'c'.repeat(32); let i = 0; const sp = (k, n, a, d, p, x = {}) => ({ id: x.id ?? `s${++i}`, t: T, k, n, a, d, p, o: 'browser', ...x });
const tr = (spans, x = {}) => assemble({ id: T, spans: new Map(spans.map((s) => [s.id, s])), notices: [], hashes: {}, dropped: 0, first: 0, ...x }, false);

test('waiting on a request is not blamed on the function that awaited it', () => {
  const h = sp('handler', 'save', 0, 100, undefined, { id: 'h', s: 'a.ts:1:1' }), w = sp('function', 'post', 1, 0.5, 'h', { id: 'w' }), f = sp('fetch', 'POST /x', 1.2, 95, 'w'); const m = selfTimes([h, w, f]); assert.ok(m.get('h') < 6, String(m.get('h'))); assert.ok(!findProblems(tr([h, w, f])).some((x) => x.rule === 'long-function'));
});
test('self time survives overlap, cycles and orphans', () => { const m = selfTimes([sp('function', 'a', 0, 10, undefined, { id: 'a' }), sp('function', 'b', 1, 5, 'a'), sp('function', 'c', 3, 5, 'a'), sp('function', 'x', 0, 1, 'y', { id: 'x' }), sp('function', 'y', 0, 1, 'x', { id: 'y' }), sp('function', 'o', 0, 2, 'gone', { id: 'o' })]); assert.equal(m.get('a'), 3); assert.equal(m.get('o'), 2); });
test('holes are named, never bridged', () => {
  const t = tr([sp('interaction', 'Click', 0, 1, undefined, { id: 'r' }), sp('fetch', 'GET /other', 1, 9, 'r', { id: 'f', q: { status: 200 } }), sp('function', 'lost', 2, 1, 'nobody')]);
  assert.deepEqual(t.gaps.map((g) => g.kind).sort(), ['backend-not-observed', 'missing-parent']); assert.equal(t.spans.length, 3); assert.equal(t.spans.find((s) => s.n === 'lost').p, 'nobody', 'the parent is not rewritten');
  assert.match(tr([sp('interaction', 'c', 0, 1)], { dropped: 4 }).gaps[0].msg, /4 steps are missing/);
});
test('only a server clock that provably disagrees is corrected, and the correction is recorded', () => {
  const mk = (a) => tr([sp('interaction', 'c', 0, 1, undefined, { id: 'i' }), sp('fetch', 'GET /x', 10, 20, 'i', { id: 'f' }), sp('request', 'GET /x', a, 10, 'f', { id: 'q', o: 'server' }), sp('db', 'SELECT', a + 2, 3, 'q', { id: 'd', o: 'server' })]).spans;
  assert.equal(mk(15).find((s) => s.id === 'q').a, 15); const s = mk(500); assert.ok(s.find((x) => x.id === 'q').a <= 30); assert.ok(s.find((x) => x.id === 'q').q.clockAdjustedMs < 0); assert.equal(s.find((x) => x.id === 'd').a - s.find((x) => x.id === 'q').a, 2);
});
test('each rule fires on its pattern and stays quiet near it', () => {
  const rules = (s) => findProblems(tr(s)).map((f) => f.rule); const root = sp('request', 'GET /', 0, 100, undefined, { id: 'r', o: 'server' }); const q = (sql, a, d, x = {}) => sp('db', 'SELECT t', a, d, 'r', { o: 'server', q: { sql, op: 'SELECT', tables: ['t'], ...x } });
  assert.deepEqual(rules([root, ...Array.from({ length: 6 }, (_, k) => q('SELECT * FROM t WHERE id = ?', k, 0.5))]), ['n-plus-one']); assert.deepEqual(rules([root, ...Array.from({ length: 4 }, (_, k) => q('SELECT * FROM t WHERE id = ?', k, 0.5))]), []);
  const slow = findProblems(tr([root, q('SELECT * FROM t WHERE owner = ?', 1, 40, { plan: ['SCAN t'], rows: 1 })]))[0]; assert.equal(slow.rule, 'slow-query'); assert.match(slow.fix, /CREATE INDEX \w+ ON t\(owner\)/);
  const indexed = findProblems(tr([root, q('SELECT * FROM t WHERE owner = ?', 1, 40, { plan: ['SEARCH t USING INDEX x (owner=?)'] })]))[0]; assert.equal(indexed.fix, undefined, 'no index advice when an index was used');
  const get = (a, d, key, x = {}) => sp('fetch', 'GET /a', a, d, 'r', { q: { method: 'GET', status: 200, key }, ...x }); assert.ok(rules([root, get(0, 5, 'k1'), get(1, 5, 'k1')]).includes('duplicate-request')); assert.ok(!rules([root, get(0, 5, 'k1'), get(1, 5, 'k2')]).includes('duplicate-request')); assert.ok(rules([root, get(0, 5, 'k1'), get(6, 5, 'k2')]).includes('request-waterfall')); assert.ok(!rules([root, get(0, 5, 'k1'), get(2, 5, 'k2')]).includes('request-waterfall'));
});
test('comparing recordings reports calls and time by location', () => { const a = tr([sp('function', 'f', 0, 10, undefined, { s: 'a.ts:1:1' })]), b = tr([sp('function', 'f', 0, 4, undefined, { s: 'a.ts:9:1' })]); const d = diffTraces(a, b); assert.equal(d.length, 1, 'moving a function to another line is not a change'); assert.equal(d[0].before - d[0].after, 6); });
test('hundreds of capped functions are reported in one sentence, and a few are named', () => {
  const cap = (k) => Array.from({ length: k }, (_, i) => ({ type: 'truncated', site: `a.js:${i + 1}:1`, count: i + 1, msg: `${i + 1} more calls were counted but not recorded one by one` }));
  const many = tr([sp('interaction', 'c', 0, 1)], { notices: cap(300) }).gaps; assert.equal(many.length, 1); assert.equal(many[0].msg, '45,150 more calls, in 300 functions, were counted but not recorded one by one. The most were in a.js:300:1, with 300.');
  assert.equal(tr([sp('interaction', 'c', 0, 1)], { notices: cap(2) }).gaps.length, 2);
});
