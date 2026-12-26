import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanUrl, isSecretKey, normalizeSql, preview, scrub } from '../../dist/shared/redact.js';
// Assembled at run time so secret scanners do not flag this file.
const SECRETS = { jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'c2lnbmF0dXJlMTIz'].join('.'), key: 'sk' + '-live-abcdefghijklmnop1234', card: '4242 4242 ' + '4242 4242', mail: 'person@example.com', hash: 'a1b2c3d4'.repeat(5) };
test('the default mode never contains a string', () => { for (const v of Object.values(SECRETS)) assert.ok(!preview({ note: v, list: [v] }).includes(v)); assert.equal(preview({ name: 'Ada' }), '{ name: string(3) }'); });
test('value mode still removes secrets, by key and by shape', () => { for (const [k, v] of Object.entries(SECRETS)) assert.ok(!preview({ text: `before ${v} after` }, 'values').includes(v.slice(0, 14)), k); for (const k of ['password', 'userPassword', 'apiKey', 'api_key', 'accessToken', 'Authorization', 'sessionId', 'cvv', 'client_secret']) { assert.ok(isSecretKey(k), k); assert.ok(!preview({ [k]: 'hunter2' }, 'values').includes('hunter2')); } });
test('URLs lose query values, fragments and credentials', () => { const u = cleanUrl('https://me:pw@host.dev/a?token=abc&q=find#frag'); for (const x of ['pw', 'abc', 'find', 'frag', 'me:']) assert.ok(!u.includes(x), u); assert.match(u, /host\.dev\/a\?token=…&q=…/); });
test('SQL literals become placeholders', () => { assert.equal(normalizeSql("SELECT * FROM u WHERE mail = 'it''s@x.y' AND id = 42 -- secret"), 'SELECT * FROM u WHERE mail = ? AND id = ?'); assert.equal(normalizeSql('SELECT 1 WHERE id IN (1, 2, 3)'), 'SELECT ? WHERE id IN (?…)'); });
test('hostile values cannot break a preview', () => { const bad = { get x() { throw new Error('no'); } }; assert.equal(preview(bad), '‹unreadable›'); const loop = {}; loop.a = loop; assert.ok(preview(loop).length < 200); assert.ok(scrub('x'.repeat(1e5)).length < 200); });
test('huge inputs are fast and a secret cut in half is still hidden', () => {
  const t = performance.now(); for (const c of ['x', 'a.', '1', 'eyJ', "'"]) { scrub(c.repeat(1e6)); normalizeSql(c.repeat(1e6)); cleanUrl('http://h/' + c.repeat(1e6)); } assert.ok(performance.now() - t < 400, `${performance.now() - t} ms`);
  assert.ok(!scrub('a'.repeat(150) + ' eyJ' + 'Q'.repeat(5000)).includes('QQQ')); assert.ok(!normalizeSql(`INSERT INTO t VALUES ('${'z'.repeat(30000)}')`).includes('zz'));
});
