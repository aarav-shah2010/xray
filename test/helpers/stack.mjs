// Starts `xray dev` on an example exactly as a user would, and gives tests a client for its API.
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { launch, until } from './browser.mjs';
export const ROOT = path.resolve(import.meta.dirname, '../..');
export const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
export async function startStack({ example = 'shop', env = {}, args = [], ready } = {}) {
  const api = await freePort(), web = await freePort(), port = await freePort(); let out = '';
  const p = spawn(process.execPath, [path.join(ROOT, 'dist/cli/main.js'), 'dev', '--cwd', path.resolve(ROOT, 'examples', example), '--port', String(port), ...args], { env: { ...process.env, API_PORT: String(api), WEB_PORT: String(web), PORT: String(web), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const app = `http://127.0.0.1:${web}`, xray = `http://127.0.0.1:${port}`; let token = '', since = Date.now();
  const call = async (route, body) => { token ||= /__UI_TOKEN__="(\w+)"/.exec(await (await fetch(xray)).text())[1]; const r = await fetch(`${xray}/api/${route}`, { method: body ? 'POST' : 'GET', headers: { 'x-xray-token': token }, body: body && JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j; };
  await until(async () => { if (p.exitCode !== null) return 'exited'; return (await fetch(app + (ready ?? '/api/customers/me'))).ok; }, 40000, `${example} to start\n${out}`).then((r) => { if (r === 'exited') throw new Error('dev command exited early'); }).catch((e) => { p.kill(); throw new Error(e.message + '\n' + out); });
  return { app, xray, api: `http://127.0.0.1:${api}`, call, pid: p.pid, proc: p, output: () => out, stop: () => new Promise((r) => { if (p.exitCode !== null) return r(p.exitCode); p.once('exit', r); p.kill('SIGINT'); }),
    /** Forget everything recorded so far, so a test can never match a recording from an earlier step or an earlier run. */
    mark: () => { since = Date.now(); },
    trace: async (match, ms = 9000) => { const s = await until(async () => (await call('traces')).find((t) => t.started >= since - 1 && match(t) && !t.live), ms, 'a finished trace'); return call(`trace?id=${s.id}`); } };
}
/** Start the app and a browser together. If either fails, the other is stopped, so a failed start can never leave a process behind or hang the run. */
export async function startBoth(stack, browser) {
  const [s, b] = await Promise.allSettled([startStack(stack), launch(browser)]); if (s.status === 'fulfilled' && b.status === 'fulfilled') return [s.value, b.value];
  await b.value?.close(); await s.value?.stop(); throw s.reason ?? b.reason;
}
