// A page X-RAY has no component support for: Vite without React. Clicks and handlers are followed, and nothing about components is made up.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { test } from 'node:test';
import { launch, until } from '../helpers/browser.mjs'; import { ROOT, startStack, startBoth } from '../helpers/stack.mjs'; import { drop, project } from '../helpers/tmp.mjs';
const mods = path.join(ROOT, 'examples/shop/node_modules');
test('a Vite page without React still gets its clicks traced', { skip: !fs.existsSync(path.join(mods, 'vite')) && 'example dependencies are not installed' }, async () => {
  const d = project({ 'package.json': '{"type":"module","scripts":{"dev":"node node_modules/vite/bin/vite.js --port $WEB_PORT --strictPort --host 127.0.0.1"}}', 'index.html': '<!doctype html><button id="go">Go</button><p id="out"></p><script type="module" src="/main.ts"></script>',
    'main.ts': `async function load(): Promise<string> {\n  const r = await fetch('/data.json');\n  return show(await r.json());\n}\nfunction show(d: { n: number }): string {\n  document.querySelector('#out')!.textContent = String(d.n);\n  return 'ok';\n}\ndocument.querySelector('#go')!.addEventListener('click', function onGo() { void load(); });\n`, 'public/data.json': '{"n":42}' });
  const link = path.join(d, 'node_modules/vite'); fs.mkdirSync(path.dirname(link)); fs.symlinkSync(path.join(mods, 'vite'), link); let s, b;
  try {
    [s, b] = await startBoth({ example: d, ready: '/' }, { width: 900, height: 700 }); const p = await b.page(s.app); await p.wait(`document.querySelector('#go') && globalThis.__XRAY__`, 9000); s.mark(); await p.click(...await p.center('#go')); await until(() => p.evaluate(`document.querySelector('#out').textContent === '42'`), 5000, 'the page to work');
    const t = await s.trace((x) => /^Click/i.test(x.name)), by = new Map(t.spans.map((x) => [x.id, x])), up = (x) => { const r = []; for (; x; x = by.get(x.p)) r.push(x.n); return r; }; const show = t.spans.find((x) => x.n === 'show');
    assert.equal(await p.evaluate(`document.querySelectorAll('script[src*="client.js?k="]').length`), 1); assert.equal(show.s, 'main.ts:5:1'); assert.ok(up(show).includes('load') && up(show).includes('onGo'), up(show).join(' < ')); assert.equal(t.spans.filter((x) => x.k === 'render').length, 0); assert.deepEqual(p.logs.filter((l) => /EXC/.test(l)), []);
  } finally { await b?.close(); await s?.stop(); fs.unlinkSync(link); drop(d); }
});
