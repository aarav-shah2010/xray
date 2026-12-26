import assert from 'node:assert/strict'; import { test } from 'node:test';
import { traceScene } from '../../dist/web/layout.js';
const span = (id, p, n, a, d) => ({ id, p, t: 't', k: id === 'r' ? 'request' : 'function', n, s: id === 'r' ? undefined : `${n}.js:1:1`, a, d, o: 'server' });
test('a function that calls itself never shows more time than the action took', () => {
  const spans = [span('r', undefined, 'GET /tree', 0, 10), span('a', 'r', 'walk', 0, 9), span('b', 'a', 'walk', 1, 7), span('m', 'b', 'visit', 2, 5), span('c', 'm', 'walk', 3, 3), span('d', 'r', 'walk', 9.2, 0.5)];
  const s = traceScene({ id: 't', name: 'GET /tree', started: 0, dur: 10, status: 'ok', live: false, spans, gaps: [], findings: [], hashes: {}, self: { r: 0.5, a: 2, b: 2, m: 2, c: 3, d: 0.5 } }), walk = s.items.find((i) => i.label === 'walk');
  assert.equal(walk.sub, '×4  9.5 ms');
});
