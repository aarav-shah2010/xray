// An app shaped like real ones, not like the demo: 3,000 rows, a dialog drawn outside the root, a sticky header, a component that crashes, and an API inside Vite's own server.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { after, before, test } from 'node:test';
import { chromePath, sleep, until } from '../helpers/browser.mjs'; import { ROOT, startBoth } from '../helpers/stack.mjs'; import { drop, project } from '../helpers/tmp.mjs';
const mods = path.join(ROOT, 'examples/shop/node_modules'), skip = !chromePath() ? 'Chrome is not installed (set CHROME_PATH)' : !fs.existsSync(path.join(mods, 'vite')) && 'example dependencies are not installed';
const B = (t) => `([...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t)}))`; let d, s, b, p; const links = [];
before(async () => {
  if (skip) return; d = project({}); fs.cpSync(path.join(ROOT, 'test/fixtures/tickets'), d, { recursive: true }); fs.mkdirSync(path.join(d, 'node_modules/@vitejs'), { recursive: true });
  for (const m of ['vite', 'react', 'react-dom', 'scheduler', '@vitejs/plugin-react']) { const l = path.join(d, 'node_modules', m); fs.symlinkSync(path.join(mods, m), l); links.push(l); }
  [s, b] = await startBoth({ example: d, ready: '/' }, { width: 1280, height: 800 }); p = await b.page(s.app); await p.wait('document.querySelectorAll("tr").length === 3000', 20000); await sleep(500);
});
after(async () => { await b?.close(); await s?.stop(); for (const l of links) fs.unlinkSync(l); if (d) drop(d); });
const act = async (js, name) => { s.mark(); await p.evaluate(js); return s.trace((t) => name.test(t.name), 12000); };
const times = (t, n) => t.spans.filter((x) => x.k === 'render' && (!n || x.n === n)).reduce((a, x) => a + 1 + (x.q.same ?? 0), 0);

test('every render is counted, though only some are recorded one by one', { skip }, async () => {
  const t = await act(B('View') + '.click()', /Click View/), commit = t.spans.find((x) => x.k === 'commit'), f = t.findings.find((x) => x.rule === 'unstable-props');
  assert.ok(t.spans.filter((x) => x.k === 'render').length < 300); assert.equal(times(t, 'Row'), 3000); assert.equal(times({ spans: t.spans.filter((x) => x.p === commit.id) }), commit.q.rendered);
  assert.match(f.title, /^Row re-rendered 3,000 times because onPick/); assert.doesNotMatch(f.fix, /Row in memo/, 'Row is in memo() already'); assert.match(f.fix, /onPick in useCallback/);
  const own = t.spans.filter((x) => x.k === 'render').reduce((a, x) => a + t.self[x.id], 0); assert.ok(own <= commit.q.renderMs * 1.05 + 1, `components add up to ${own} ms of a ${commit.q.renderMs} ms update`);
});
test('a request answered inside Vite says so, instead of asking for a server that is already running', { skip }, async () => {
  const t = await act(B('Close ticket') + '.click()', /Close ticket/); assert.equal(t.status, 'error'); assert.ok(t.findings.some((f) => f.title === 'POST /api/close returned 500')); assert.match(t.gaps.map((g) => g.msg).join('\n'), /POST \/api\/close was answered inside Vite/);
});
test('the page film of a large page keeps its dialog and its sticky header', { skip }, async () => {
  await p.evaluate('scrollTo(0, 4000)'); await sleep(200); const at = (q) => `(() => { const r = document.querySelector(${JSON.stringify(q)}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`, live = [await p.evaluate(at('.modal')), await p.evaluate(at('header'))];
  // The copy is measured flat: its films are laid down for a moment, then put back.
  const flat = (q) => `(() => { const s = document.querySelector('body[data-xray-film]').parentElement.parentElement, was = s.style.transform; s.style.transform = 'translateZ(0)'; const e = s.querySelector(${JSON.stringify(q)}), r = e?.getBoundingClientRect(); s.style.transform = was; return r ? [r.x, r.y, r.width, r.height].map(Math.round) : null; })()`;
  await p.key('≈', 'KeyX', 1, 88); await sleep(200); await p.click(...await p.center(B('Back')), 8); await until(() => p.evaluate(`!!document.querySelector('body[data-xray-film]')`), 8000, 'the page to be copied');
  const ui = (j) => p.evaluate(j, p.frames.get(s.xray)); await until(() => ui('globalThis.__xrayUi?.time.t'), 9000); await until(() => ui('!__xrayUi.time.playing'), 15000); await sleep(300);
  assert.equal(await p.evaluate(flat('.modal')), null, 'the dialog has closed'); assert.deepEqual(await p.evaluate(flat('header')), live[1]);
  await ui('__xrayUi.time.seek(0),1'); await sleep(300); assert.deepEqual(await p.evaluate(flat('.modal')), live[0], 'the dialog is back where it was'); assert.deepEqual(await p.evaluate(flat('header')), live[1]); assert.equal(await ui(`document.querySelector('#panel').innerText.includes('cannot be copied')`), false);
  await ui(B('Close X-RAY') + '.click()'); await sleep(900); assert.equal(await p.evaluate(`!!document.querySelector('body[data-xray-film]')`), false);
});
test('a transition is followed to the update that shows it, not just to the first one', { skip }, async () => {
  const t = await act(B('Report') + '.click()', /Click Report/), shown = t.spans.find((x) => x.k === 'render' && x.n === 'Report'); assert.ok(shown, 'Report was not recorded: ' + [...new Set(t.spans.map((x) => x.n))].join(', '));
  const set = t.spans.find((x) => x.k === 'state' && x.n === 'set tab'), commit = t.spans.find((x) => x.id === shown.p); assert.equal(commit?.k, 'commit'); assert.ok(t.spans.some((x) => x.k === 'commit' && x.l?.includes(set.id)), 'no update is linked to set tab');
  for (const c of t.spans.filter((x) => x.k === 'commit' && x.l)) assert.ok(t.spans.some((x) => x.p === c.id && x.n === 'App'), 'an unrelated update took the credit');
});
test('a component that crashes is named, with its error', { skip }, async () => {
  const t = await act(B('Chart') + '.click()', /Click Chart/), f = t.findings.find((x) => x.rule === 'error'); assert.equal(t.status, 'error'); assert.match(f?.title ?? 'nothing found', /^Broken crashed while rendering/); assert.match(f.detail, /bad chart/); assert.match(f.site, /^src\/App\.jsx:/); assert.equal(t.findings.filter((x) => x.rule === 'error').length, 1);
});
