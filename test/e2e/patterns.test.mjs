// The React patterns real apps use, each with an answer known in advance: which components must appear, which must not, and how many updates one click causes.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { after, before, test } from 'node:test';
import { chromePath, sleep, until } from '../helpers/browser.mjs'; import { ROOT, startBoth } from '../helpers/stack.mjs'; import { drop, project } from '../helpers/tmp.mjs';
const mods = path.join(ROOT, 'examples/shop/node_modules'), skip = !chromePath() ? 'Chrome is not installed (set CHROME_PATH)' : !fs.existsSync(path.join(mods, 'vite')) && 'example dependencies are not installed'; let d, s, b, p; const links = [];
before(async () => {
  if (skip) return; d = project({}); fs.cpSync(path.join(ROOT, 'test/fixtures/patterns'), d, { recursive: true }); fs.mkdirSync(path.join(d, 'node_modules/@vitejs'), { recursive: true }); for (const m of ['vite', 'react', 'react-dom', 'scheduler', '@vitejs/plugin-react']) { const l = path.join(d, 'node_modules', m); fs.symlinkSync(path.join(mods, m), l); links.push(l); }
  [s, b] = await startBoth({ example: d, ready: '/' }, { width: 1280, height: 800 }); p = await b.page(s.app); await p.wait('document.querySelector("#second aside")', 15000); await sleep(500);
});
after(async () => { await b?.close(); await s?.stop(); for (const l of links) fs.unlinkSync(l); if (d) drop(d); });
const cases = {
  'a class component': ['class', { has: ['Counter'], not: ['App', 'Label'] }], 'context, through memo': ['theme', { has: ['App', 'Label'] }], 'forwardRef and a dialog': ['fancy', { has: ['App', 'Dialog'] }], 'an external store read by two roots': ['bump', { has: ['StoreView', 'Side'], steps: ['bump'] }],
  'an optimistic update and its real one': ['like', { has: ['Likes'], steps: ['POST /api/like'], updates: 2 }], 'a form action with useActionState': ['save', { has: ['Form'], steps: ['GET /api/save'], updates: 2 }], 'XMLHttpRequest with onload': ['xhr', { has: ['Xhr'], steps: ['GET /api/x', 'set v'] }], 'XMLHttpRequest with addEventListener': ['xhr2', { has: ['Xhr'], steps: ['GET /api/x2', 'set v'] }],
  'an effect that sets state': ['chain', { has: ['Chained'], steps: ['set a', 'set b'], updates: 2 }], 'an error in a handler': ['boom', { steps: ['boom'], error: /no such plan/ }], 'a set that changes nothing': ['noop', { not: ['App'] }], 'a timer started by a click': ['later', { has: ['App'], steps: ['set same'] }] };
for (const [name, [id, w]] of Object.entries(cases)) test(name, { skip }, async () => {
  s.mark(); await p.evaluate(`document.querySelector('#${id}').click()`); const t = await s.trace((x) => /^(Click|Submit)/.test(x.name)), comps = new Set(t.spans.filter((x) => x.k === 'render').map((x) => x.n)), names = t.spans.map((x) => x.n), said = names.join(' > ');
  for (const c of w.has ?? []) assert.ok(comps.has(c), `${c} is missing from ${said}`); for (const c of w.not ?? []) assert.ok(!comps.has(c), `${c} did not render`); for (const n of w.steps ?? []) assert.ok(names.includes(n), `${n} is missing from ${said}`);
  assert.ok(t.spans.filter((x) => x.k === 'commit').length >= (w.updates ?? 0), `too few updates in ${said}`); assert.equal(t.findings.some((f) => f.rule === 'error'), !!w.error); if (w.error) assert.ok(t.findings.some((f) => w.error.test(f.detail)));
});
test('every fixed, nested and scrolled part of the page is where it was, after going back', { skip }, async () => {
  await p.evaluate(`document.querySelector('.deeper0').click()`); await sleep(200); await p.evaluate(`document.querySelector('.box').scrollTop=400;scrollTo(0,300)`); await sleep(200);
  const at = (root) => `['#nav','.foot','[role=dialog]','.close1','.box p:nth-child(20)','#far'].map((q) => { const e = (${root}).querySelector(q); if (!e) return q + ' is missing'; const r = e.getBoundingClientRect(); return q + ' ' + [r.x, r.y, r.width, r.height].map(Math.round); })`, live = await p.evaluate(at('document')), ui = (j) => p.evaluate(j, p.frames.get(s.xray));
  await p.key('≈', 'KeyX', 1, 88); await sleep(200); await p.click(...await p.center('.close1'), 8); await until(() => ui('globalThis.__xrayUi?.time.t'), 9000); await until(() => ui('!__xrayUi.time.playing'), 15000); await ui('__xrayUi.time.seek(0),1'); await sleep(300);
  assert.deepEqual(await p.evaluate(`(() => { const f = document.querySelector('body[data-xray-film]'), s = f.parentElement.parentElement, w = s.style.transform; s.style.transform = 'translateZ(0)'; const o = ${at('f')}; s.style.transform = w; return o; })()`), live); await ui(`document.querySelector('#close').click()`); await until(() => p.evaluate(`!document.querySelector('[data-xray-film]')`), 4000);
});
