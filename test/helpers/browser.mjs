// A tiny Chrome DevTools Protocol driver, so end-to-end tests need no extra packages.
// It always uses a throwaway profile and never touches the user's own browser session.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
export const chromePath = () => CANDIDATES.find((p) => p && fs.existsSync(p)) ?? null;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 10_000, what = 'condition') { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(40); } throw new Error(`Timed out waiting for ${what}: ${last}`); }

export async function launch({ width = 1280, height = 800, scale = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-chrome-'));
  const p = spawn(chromePath(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, `--window-size=${width},${height}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((ok, no) => { let b = ''; p.stderr.on('data', (d) => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) ok(m[0]); }); p.on('exit', () => no(new Error('Chrome exited: ' + b.slice(-400)))); });
  const sock = new WebSocket(ws); await new Promise((r) => { sock.onopen = r; }); let id = 0; const wait = new Map(), subs = [];
  sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.no(new Error(`${w.method}: ${m.error.message}`)) : w.ok(m.result); } else for (const s of subs) s(m); };
  const raw = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, { ok, no, method }); sock.send(JSON.stringify({ id, method, params, sessionId })); });
  const close = async () => { try { await Promise.race([raw('Browser.close'), sleep(1500)]); } catch { /* already gone */ } p.kill('SIGKILL'); await sleep(150); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
  const page = async (url) => {
    const { targetId } = await raw('Target.createTarget', { url: 'about:blank' }), { sessionId } = await raw('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (m, p) => raw(m, p, sessionId), logs = [], frames = new Map();
    subs.push((m) => { if (m.sessionId !== sessionId) return; if (m.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)); if (m.method === 'Runtime.consoleAPICalled') logs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`); if (m.method === 'Runtime.executionContextCreated') { const c = m.params.context; if (c.auxData?.isDefault) frames.set(c.origin, c.id); } });
    await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    const evaluate = async (expression, contextId) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
    const mouse = (type, x, y, o = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...o });
    const api = { cdp, evaluate, logs, sessionId, subs, frames,
      goto: async (u) => { await cdp('Page.navigate', { url: u }); await until(() => evaluate('document.readyState === "complete"'), 15000, 'page load'); },
      wait: (expr, ms) => until(() => evaluate(`!!(${expr})`), ms, expr),
      move: (x, y) => mouse('mouseMoved', x, y),
      click: async (x, y, modifiers = 0) => { await mouse('mouseMoved', x, y, { modifiers }); await mouse('mousePressed', x, y, { modifiers }); await mouse('mouseReleased', x, y, { modifiers }); },
      center: (sel) => evaluate(`(()=>{const r=(${sel.startsWith('(') ? sel : `document.querySelector(${JSON.stringify(sel)})`}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`),
      type: (text) => cdp('Input.insertText', { text }),
      key: async (key, code, modifiers = 0, vk = 0) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers, windowsVirtualKeyCode: vk }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk }); },
      shot: async (file, clip) => { const r = await cdp('Page.captureScreenshot', { format: 'png', clip }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file; } };
    if (url) await api.goto(url); return api;
  };
  return { page, close, raw };
}
