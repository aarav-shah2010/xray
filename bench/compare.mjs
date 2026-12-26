// The same click in the same app, recorded by the tools you already have and by X-RAY: node bench/compare.mjs
// Each question is checked by machine against the raw files. A tool gets a yes if the answer is anywhere in its output, even if you would have to dig for it.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { launch, sleep, until } from '../test/helpers/browser.mjs'; import { ROOT, freePort, startStack } from '../test/helpers/stack.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-compare-')), SHOP = path.join(ROOT, 'examples/shop'), B = (t) => `([...document.querySelectorAll('button')].find((x) => new RegExp(${JSON.stringify(t)}, 'i').test(x.textContent)))`;
const line = (f, re) => fs.readFileSync(path.join(SHOP, f), 'utf8').split('\n').findIndex((l) => re.test(l)) + 1, b = await launch({ width: 1280, height: 800 });
async function existing() {
  // Node's own CPU profiler, five times finer than its default, started inside the API process only.
  const probe = path.join(dir, 'probe.mjs'), prof = path.join(dir, 'api.cpuprofile'); fs.writeFileSync(probe, `if (/server[\\\\/]index\\.ts$/.test(process.argv[1] ?? '')) { const { Session } = await import('node:inspector'), fs = await import('node:fs'); const s = new Session(); s.connect(); const go = (m, p) => new Promise((r) => s.post(m, p, (e, v) => r(v))); await go('Profiler.enable'); await go('Profiler.setSamplingInterval', { interval: 200 }); process.on('SIGUSR2', async () => { fs.writeFileSync(${JSON.stringify(prof)}, JSON.stringify((await go('Profiler.stop')).profile)); }); await go('Profiler.start'); globalThis.__pid = fs.writeFileSync(${JSON.stringify(path.join(dir, 'pid'))}, String(process.pid)); }`);
  const api = await freePort(), web = await freePort(), app = `http://127.0.0.1:${web}`, p = spawn(process.execPath, ['dev.js'], { cwd: SHOP, env: { ...process.env, API_PORT: String(api), WEB_PORT: String(web), NODE_OPTIONS: `--import "${probe}"` }, stdio: 'ignore' });
  try {
    await until(async () => (await fetch(app + '/api/customers/me')).ok, 30000, 'the app'); const g = await b.page(app); await g.wait(B('add to cart'), 12000); await sleep(600); await g.click(...await g.center(B('add to cart'))); await sleep(400);
    const ev = []; let done = false; g.subs.push((m) => { if (m.method === 'Tracing.dataCollected') ev.push(...m.params.value); if (m.method === 'Tracing.tracingComplete') done = true; });
    await g.cdp('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.stack', 'v8.execute', 'blink.user_timing', 'blink.console', 'loading', 'latencyInfo', 'disabled-by-default-v8.cpu_profiler'] } }); await sleep(300);
    await g.click(...await g.center(B('place order'))); await g.wait(`/order \\d+ placed/i.test(document.body.innerText)`, 8000); await sleep(400); await g.cdp('Tracing.end'); await until(() => done, 15000, 'the Chrome trace'); process.kill(+fs.readFileSync(path.join(dir, 'pid'), 'utf8'), 'SIGUSR2'); await until(() => fs.existsSync(prof) && fs.statSync(prof).size > 100, 8000, 'the Node profile'); await sleep(100);
    return { chrome: JSON.stringify(ev), node: fs.readFileSync(prof, 'utf8') };
  } finally { p.kill('SIGTERM'); }
}
async function ours() {
  const s = await startStack(); try { const g = await b.page(s.app); await g.wait(B('add to cart'), 12000); await sleep(600); await g.click(...await g.center(B('add to cart'))); await sleep(400); s.mark(); await g.click(...await g.center(B('place order'))); let t = await s.trace((x) => /place order/i.test(x.name)); await sleep(500); t = await s.call('trace?id=' + t.id); const f = t.findings.find((x) => x.index); return { t, text: JSON.stringify(t), proof: await s.call('prove', { trace: t.id, span: f.spans[0] }) }; } finally { await s.stop(); }
}
try {
  const { chrome, node } = await existing(), x = await ours(), by = new Map(x.t.spans.map((s) => [s.id, s])), slow = x.t.spans.find((s) => s.k === 'db' && s.q.plan), up = []; for (let s = slow; s; s = by.get(s.p)) up.push(s); const at = (f, re) => `${f}:${line(f, re)}:`, sumLine = line('server/pricing.ts', /SELECT SUM/);
  const nodes = JSON.parse(node).nodes, sampled = (n) => nodes.some((k) => k.callFrame.functionName === n), slowNode = nodes.find((k) => k.callFrame.functionName === 'lifetimeSpend');
  const rows = [
    ['Which function handled the click', /"handleCheckout"/.test(chrome), false, x.text.includes('"handleCheckout"')],
    ['Which components rendered again', /ProductCard/.test(chrome), false, x.t.spans.some((s) => s.k === 'render' && s.n === 'ProductCard')],
    ['Which prop made them render again', /onAdd/.test(chrome), false, x.t.spans.some((s) => s.k === 'render' && s.q.changed?.some((c) => c.startsWith('prop onAdd')))],
    ['Which request was sent', /ResourceSendRequest/.test(chrome) && /api\/checkout/.test(chrome), false, x.t.spans.some((s) => s.k === 'fetch' && /checkout/.test(s.n))],
    ['Which server function was slow', false, sampled('lifetimeSpend'), up.some((s) => s.n === 'lifetimeSpend')],
    ['The exact line of the slow query', false, !!slowNode?.positionTicks?.some((p) => p.line === sumLine), slow.s.startsWith(at('server/pricing.ts', /SELECT SUM/))],
    ['The SQL that ran', false, /SELECT SUM/i.test(node), /SELECT SUM/.test(slow.q.sql)],
    ['Why the query was slow', false, /SCAN order_items/.test(node), slow.q.plan.includes('SCAN order_items')],
    ['Every server function that ran, even the fast ones', false, ['checkout', 'priceCart', 'saveOrder', 'sendReceipt', 'lifetimeSpend'].every(sampled), ['checkout', 'priceCart', 'saveOrder', 'sendReceipt', 'lifetimeSpend'].every((n) => x.t.spans.some((s) => s.n === n))],
    ['One unbroken path from the click to the query', false, false, up.at(-1).k === 'interaction'],
    ['What the fix would change, measured', false, false, x.proof.same === true && x.proof.after.ms < x.proof.before.ms],
  ];
  const yes = (v) => v ? 'yes' : 'no'; console.log(`| Question about one click on "Place order" | Chrome Performance | Node CPU profile | X-RAY |\n| --- | --- | --- | --- |`); for (const [q, c, n, o] of rows) console.log(`| ${q} | ${yes(c)} | ${yes(n)} | ${yes(o)} |`);
  console.log(`\nSizes: Chrome trace ${(chrome.length / 1e6).toFixed(1)} MB, Node profile ${(node.length / 1e6).toFixed(2)} MB, X-RAY recording ${(x.text.length / 1e6).toFixed(2)} MB.`);
  const f = path.join(ROOT, 'bench/results.json'), old = JSON.parse(fs.readFileSync(f, 'utf8')); old['Compared with built-in tools'] = Object.fromEntries(rows.map(([q, c, n, o]) => [q, { chrome: c, node: n, xray: o }])); if (process.argv.includes('--save')) fs.writeFileSync(f, JSON.stringify(old, null, 2) + '\n'); if (process.argv.includes('--keep')) { fs.writeFileSync(path.join(dir, 'chrome.json'), chrome); console.log(dir); }
} finally { await b.close(); if (!process.argv.includes('--keep')) fs.rmSync(dir, { recursive: true }); }
