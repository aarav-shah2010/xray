/**
 * Preloaded into the user's dev process via NODE_OPTIONS=--import. Does nothing unless `xray` launched it.
 * Must never throw into, or change the behaviour of, the host application.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import dc from 'node:diagnostics_channel';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import Module, { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngestBatch, Notice, Patch, Span } from '../shared/types.js';
import { cleanUrl, normalizeSql, pack, preview } from '../shared/redact.js';
import { budgetNotices, createProbes, errText, newBudget, newTraceId, traceparent, type Ctx } from './core.js';
import { decodeMap, lookup, type Decoded } from './map.js';

const PROVE_MAX = 512 * 1048576;

const { XRAY_URL, XRAY_TOKEN, XRAY_ROOT } = process.env;
if (XRAY_URL && XRAY_TOKEN && XRAY_ROOT && !(globalThis as any).__XRAY__) install(XRAY_URL, XRAY_TOKEN, XRAY_ROOT);

function install(url: string, token: string, root: string): void {
  const als = new AsyncLocalStorage<Ctx | null>();
  const target = new URL(url);
  const captureValues = process.env.XRAY_VALUES === '1';
  const SLOW_SQL_MS = Number(process.env.XRAY_SLOW_SQL_MS ?? 8);
  // A Vite/Next CLI process serves assets; only app servers should turn every request into a trace.
  const BUNDLER = /node_modules[\\/](?:\.bin[\\/])?(vite|webpack|rollup|esbuild)/.exec(process.argv[1] ?? '')?.[1] ?? '', isBundler = !!BUNDLER;

  // ── transport ────────────────────────────────────────────────────────────────────────────────────────
  let spans: Span[] = [], notices: Notice[] = [], patches: Patch[] = [], hashes: Record<string, string> = {}, dropped: Record<string, number> = {}, timer: NodeJS.Timeout | null = null, inflight = 0;
  const lose = (l: Span[]): void => { for (const s of l) dropped[s.t] = (dropped[s.t] ?? 0) + 1; };
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
  const rawRequest = http.request;
  // A busy app can finish many thousands of steps before it is free to send any. They wait here, and leave in parts so that no single send holds the app up.
  const MAX_WAITING = 60_000, PART = 8000;
  const flush = (all = false): void => {
    timer = null; if (inflight > 8 && !all) return schedule();
    if (!spans.length && !notices.length && !patches.length && !Object.keys(dropped).length) return;
    const rest = spans.length > PART ? spans.splice(PART) : []; const body: IngestBatch = { token, from: 'server', spans, notices, patches, dropped, hashes };
    const sent = body.spans!; spans = rest; notices = []; patches = []; hashes = {}; dropped = {}; inflight++;
    als.exit(() => {
      const r = rawRequest({ host: target.hostname, port: target.port, path: '/ingest', method: 'POST', agent, headers: { 'content-type': 'text/plain', 'x-xray-internal': '1' } }, (res) => { res.resume(); inflight--; });
      r.on('error', () => { inflight--; lose(sent); if (Object.keys(dropped).length > 500) dropped = {}; });
      r.on('socket', (s) => s.unref());
      r.end(JSON.stringify(body));
    });
    if (rest.length) { if (all) flush(true); else schedule(); }
  };
  const schedule = (): void => { if (!timer) { timer = setTimeout(() => flush(), 30); timer.unref(); } };
  const push = (s: Span): void => { if (spans.length >= MAX_WAITING && s.k !== 'request') { lose([s]); return; } spans.push(s); schedule(); };
  process.on('beforeExit', () => flush(true));

  // ── probes ───────────────────────────────────────────────────────────────────────────────────────────
  const X = createProbes({ get: () => als.getStore() ?? null, set: (c) => als.enterWith(c), now: () => performance.timeOrigin + performance.now(), emit: push, origin: 'server' });
  (globalThis as any).__XRAY__ = X;

  // ── source transform ─────────────────────────────────────────────────────────────────────────────────
  const rootPrefix = path.resolve(root) + path.sep;
  const maps = new Map<string, { raw: string; dec?: Decoded; rel: string }>();
  const inProject = (f: string): boolean => f.startsWith(rootPrefix) && !/[\\/](node_modules|vendor|\.next|\.vite|\.xray|dist|build)[\\/]/.test(f.slice(rootPrefix.length - 1)) && /\.[cm]?[jt]sx?$/.test(f) && !/\.config\.[cm]?[jt]s(\.|$)|\.d\.ts$/.test(f);
  let transform: typeof import('../core/transform.js').transform | null = null;
  const req = Module.createRequire(import.meta.url);
  const frameworkConfig = /[\\/](vite|next)\.config(\.[^\\/]*)?\.(?:[cm]?[jt]s)$/;

  registerHooks({
    load(u, ctx, next) {
      if (!u.startsWith('file:')) { if (u === 'node:sqlite') queueMicrotask(patchSqlite); return next(u, ctx); }
      const f = fileURLToPath(u.split('?')[0]);
      try {
        // Zero-config onboarding: wrap the framework's own config as it loads, without touching the file on disk.
        const fw = frameworkConfig.exec(f);
        if (fw && f.startsWith(rootPrefix) && !u.includes('xray-inner') && process.env.XRAY_NO_INJECT !== '1') {
          const inner = JSON.stringify(u + (u.includes('?') ? '&' : '?') + 'xray-inner');
          const helper = JSON.stringify(new URL(`../adapters/${fw[1]}.js`, import.meta.url).href);
          return { format: 'module', shortCircuit: true, source: `import * as m from ${inner};\nimport { withXray } from ${helper};\nexport default withXray(m.default?.default ?? m.default);\n` };
        }
        // A Vite project may have no config file to wrap, so the `vite` command also passes the plugin itself. Whichever copy comes second stays inert.
        if (/[\\/]vite[\\/]dist[\\/]node[\\/]cli\.js$/.test(f) && process.env.XRAY_NO_INJECT !== '1') {
          const r = next(u, ctx), src = String(r.source ?? fs.readFileSync(f, 'utf8')), helper = JSON.stringify(new URL('../adapters/vite.js', import.meta.url).href);
          const out = src.replace(/await createServer\(\{/, (m) => `${m} plugins: [(await import(${helper})).xray()],`);
          if (out === src) process.stderr.write('[xray] this version of Vite starts in a way X-RAY does not know. It attaches only if the project has a vite.config file.\n');
          return { ...r, format: 'module', shortCircuit: true, source: out };
        }
        // Next compiles next.config.ts itself, and may have no config at all, so wrap its two loading functions instead.
        const nx = /[\\/]next[\\/]dist[\\/](build[\\/]next-config-ts[\\/]transpile-config|server[\\/]config)\.js$/.exec(f);
        if (nx && process.env.XRAY_NO_INJECT !== '1') {
          const r = next(u, ctx), helper = JSON.stringify(new URL('../adapters/next.js', import.meta.url).href), src = String(r.source ?? fs.readFileSync(f, 'utf8')).replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');
          const add = nx[1].startsWith('build')
            ? `;if(typeof transpileConfig==='function'){const o=transpileConfig;transpileConfig=async function(a){const c=await o(a);return (await import(${helper})).withXray(c&&c.default||c)}}`
            : `;if(typeof loadConfig==='function'&&typeof _findup!=='undefined'&&typeof _constants!=='undefined'){const o=loadConfig;loadConfig=async function(p,d,x={}){if(!x.customConfig&&!(await _findup.default(_constants.CONFIG_FILES,{cwd:d}))?.length)x={...x,customConfig:(await import(${helper})).withXray({})};return o(p,d,x)}}`;
          return { ...r, format: 'commonjs', shortCircuit: true, source: src + add };
        }
        if (/[\\/]node_modules[\\/](pg[\\/]lib[\\/]client|better-sqlite3[\\/]lib[\\/]database)\.js$/.test(f)) {
          const r = next(u, ctx); const which = /better-sqlite3/.test(f) ? 'patchBetterSqlite' : 'patchPg';
          return { ...r, source: `${r.source ?? fs.readFileSync(f, 'utf8')}\n;globalThis.__XRAY__?.${which}?.(module.exports);` };
        }
        if (!isBundler && inProject(f)) {
          transform ??= req('../core/transform.js').transform as typeof import('../core/transform.js').transform;
          const r = next(u, ctx); const src = String(r.source ?? fs.readFileSync(f, 'utf8'));
          const cjs = /commonjs/.test(r.format ?? '');
          const rel = path.relative(root, f).split(path.sep).join('/');
          const out = transform(rel, src, { module: cjs ? 'cjs' : 'esm', jsx: 'react-jsx' });
          hashes[rel] = createHash('sha1').update(src).digest('hex').slice(0, 12); schedule();
          if (out) {
            maps.set(f, { raw: out.map, rel });
            return { format: cjs ? 'commonjs' : 'module', shortCircuit: true, source: `${out.code}//# sourceMappingURL=data:application/json;base64,${Buffer.from(out.map).toString('base64')}\n` };
          }
          return { ...r, source: src };
        }
      } catch (e) { process.stderr.write(`[xray] could not instrument ${f}: ${(e as Error).message}. Running it untouched.\n`); }
      return next(u, ctx);
    },
  });
  process.setSourceMapsEnabled(true);

  /** First project frame above a driver call, mapped to original source. */
  function callsite(): string | undefined {
    const prep = Error.prepareStackTrace, lim = Error.stackTraceLimit;
    try {
      Error.stackTraceLimit = 16; Error.prepareStackTrace = (_e, cs) => cs;
      const cs = (new Error().stack as unknown as NodeJS.CallSite[]);
      for (const c of cs) {
        let f = c.getFileName(); if (!f) continue; if (f.startsWith('file:')) f = fileURLToPath(f.split('?')[0]);
        const m = maps.get(f); if (!m) continue;
        m.dec ??= decodeMap(JSON.parse(m.raw).mappings);
        const at = lookup(m.dec, c.getLineNumber() ?? 1, c.getColumnNumber() ?? 1);
        return at ? `${m.rel}:${at.line}:${at.col}` : undefined;
      }
    } catch { /* never surface */ } finally { Error.prepareStackTrace = prep; Error.stackTraceLimit = lim; }
    return undefined;
  }

  // ── inbound HTTP ─────────────────────────────────────────────────────────────────────────────────────
  const PARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-/;
  for (const S of [http.Server, https.Server]) {
    const emit = S.prototype.emit;
    S.prototype.emit = function (this: http.Server, ev: string, ...a: any[]): boolean {
      if (ev === 'request' && isBundler) { // the dev server's own code is not recorded, but a page that called it deserves to know why it sees nothing
        const [q, r] = a as [http.IncomingMessage, http.ServerResponse], t = PARENT.exec(String(q.headers.traceparent ?? ''))?.[1];
        if (t) r.once('finish', () => { notices.push({ t, type: 'bundler', msg: BUNDLER[0].toUpperCase() + BUNDLER.slice(1) }); schedule(); });
      }
      if (ev !== 'request' || isBundler) return (emit as any).call(this, ev, ...a);
      const [rq, rs] = a as [http.IncomingMessage, http.ServerResponse];
      const m = PARENT.exec(String(rq.headers.traceparent ?? ''));
      if (rq.headers['x-xray-internal'] || !m && /^\/(_next|__next|@|node_modules)/.test(rq.url ?? '')) return (emit as any).call(this, ev, ...a);
      const b = newBudget();
      const c: Ctx = { t: m ? m[1] : newTraceId(), s: m ? m[2] : '', b };
      const s = X.start(c, 'request', `${rq.method} ${cleanUrl(rq.url ?? '/').split('?')[0]}`, undefined, { method: rq.method, url: cleanUrl(rq.url ?? '/'), pid: process.pid });
      const own: Ctx = { t: c.t, s: s.id, b, hid: 0 }; let done = false;
      const finish = (aborted: boolean) => () => {
        if (done) return; done = true;
        const route = (rq as any).route?.path; if (typeof route === 'string') s.q!.route = ((rq as any).baseUrl ?? '') + route;
        s.q!.status = rs.statusCode; if (aborted) s.q!.aborted = true; if (own.hid) s.q!.unseen = own.hid;
        if (!m && b.spans <= 1) return; // static asset or untouched code: nothing to learn
        X.end(s); if (rs.statusCode >= 500) s.e ??= `HTTP ${rs.statusCode}`;
        notices.push(...budgetNotices(c.t, b)); schedule();
      };
      rs.once('finish', finish(false)); rs.once('close', finish(true));
      return als.run(own, () => (emit as any).call(this, ev, ...a));
    } as typeof emit;
  }

  // ── outbound HTTP ────────────────────────────────────────────────────────────────────────────────────
  const rawFetch = globalThis.fetch;
  globalThis.fetch = async function fetch(input: any, init?: any): Promise<Response> {
    const c = als.getStore(); if (!c) return rawFetch(input, init);
    const u = String(input?.url ?? input), s = X.start(c, 'fetch', '', callsite(), { method: init?.method ?? input?.method ?? 'GET', url: cleanUrl(u) });
    s.n = `${s.q!.method} ${cleanUrl(u).split('?')[0]}`;
    try {
      let i = init;
      if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(u)) { const h = new Headers(init?.headers ?? input?.headers); h.set('traceparent', traceparent({ ...c, s: s.id })); i = { ...init, headers: h }; }
      const r = await rawFetch(input, i); s.q!.status = r.status; X.end(s); return r;
    } catch (e) { X.end(s, e); throw e; }
  };
  const clientSpans = new WeakMap<object, Span>();
  dc.subscribe('http.client.request.start', (msg: any) => {
    const c = als.getStore(), r = msg.request as http.ClientRequest; if (!c || r.getHeader('x-xray-internal')) return;
    const u = `${r.protocol}//${r.host}${r.path}`; clientSpans.set(r, X.start(c, 'fetch', `${r.method} ${cleanUrl(u).split('?')[0]}`, callsite(), { method: r.method, url: cleanUrl(u) }));
  });
  dc.subscribe('http.client.response.finish', (msg: any) => { const s = clientSpans.get(msg.request); if (s) { s.q!.status = msg.response.statusCode; X.end(s); } });

  // ── databases ────────────────────────────────────────────────────────────────────────────────────────
  const plans = new Map<string, unknown>();
  // Slow queries whose fix could be tested later. The real parameter values stay here, in the memory of the app that already had them.
  interface Case { db: import('node:sqlite').DatabaseSync; sql: string; params: string } const cases = new Map<string, Case>(); let listening = false;
  const prove = async (span: string, table: string, cols: string[]): Promise<unknown> => {
    const c = cases.get(span); if (!c) throw new Error('That query is no longer in memory. Run the action again, then try.'); if (![table, ...cols].every((x) => typeof x === 'string' && /^\w{1,64}$/.test(x)) || !cols.length || cols.length > 6) throw new Error('Not an index X-RAY can test.');
    if ((c.db as { isOpen?: boolean }).isOpen === false) throw new Error('Your app has closed this database since. Run the action again, then try.'); const sq = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite'), one = (sql: string): any => Object.values(rawGet.call(rawPrepare.call(c.db, sql)) as object)[0], loc = rawGet.call(rawPrepare.call(c.db, "SELECT file FROM pragma_database_list WHERE name='main'")) as { file?: string } | undefined, size = Number(one('PRAGMA page_count')) * Number(one('PRAGMA page_size'));
    if (size > PROVE_MAX) throw new Error(`This database is ${Math.round(size / 1048576)} MB. X-RAY only copies databases up to ${PROVE_MAX / 1048576} MB.`);
    for (const f of fs.readdirSync(os.tmpdir())) if (f.startsWith('xray-prove-')) try { const d = path.join(os.tmpdir(), f); if (Date.now() - fs.statSync(d).mtimeMs > 600_000) fs.rmSync(d, { recursive: true, force: true }); } catch { /* not ours to remove */ } // left by an app that was killed
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-prove-')), file = path.join(dir, 'copy.db'); try {
      const free = fs.statfsSync(dir); if (Number(free.bavail) * Number(free.bsize) < size * 3) throw new Error('There is not enough free disk space for a temporary copy.');
      const t = performance.now(); let source: string | undefined, paused = 0;
      if (loc?.file) source = loc.file; else if (typeof (sq as any).backup === 'function') await (sq as any).backup(c.db, file, { rate: 2000 }); else { rawExec.call(c.db, `VACUUM INTO '${file.replace(/'/g, "''")}'`); paused = performance.now() - t; } // an in-memory database can only be copied by the app itself
      const copyMs = performance.now() - t, script = fileURLToPath(new URL('./prove.js', import.meta.url));
      const out = await new Promise<string>((ok, no) => { let o = ''; const p = spawn(process.execPath, ['--no-warnings', script, 'xray-prove'], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } }), stop = setTimeout(() => { p.kill('SIGKILL'); no(new Error('The test took longer than 60 seconds and was stopped.')); }, 60_000); stop.unref(); p.stdout.on('data', (d) => { o += d; }); p.on('error', no); p.on('close', () => { clearTimeout(stop); ok(o); }); p.stdin.on('error', () => {}); p.stdin.end(JSON.stringify({ file, source, sql: c.sql, params: c.params, table, cols, name: `idx_${table}_${cols.join('_')}` })); });
      const r = JSON.parse(out || '{"error":"The test process stopped without an answer."}'); if (r.error) throw new Error(r.error); if (!source) r.copyMs = copyMs; r.pausedMs = paused; r.dbBytes = size; return r;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  /** Wait for work from the X-RAY server. The connection never keeps the app alive and carries only names of tables and columns. */
  const listen = (): void => {
    if (listening) return; listening = true; const say = (b: object): void => { void rawFetch(`${url}/work`, { method: 'POST', body: JSON.stringify({ token, ...b }) }).catch(() => {}); };
    const rq = rawRequest(`${url}/work`, { headers: { 'x-xray-internal': '1', 'x-xray-token': token } }, (rs) => { let b = ''; rs.setEncoding('utf8'); rs.on('data', (d: string) => { b += d; const l = b.split('\n'); b = l.pop()!; for (const x of l) if (x) { const j = JSON.parse(x) as { job: string; span: string; table: string; cols: string[] }; void als.exit(() => prove(j.span, j.table, j.cols)).then((proof) => say({ job: j.job, proof }), (e) => say({ job: j.job, error: errText(e).replace(/^Error: /, '') })); } }); rs.on('close', again); });
    const again = (): void => { listening = false; if (cases.size) setTimeout(listen, 2000).unref(); }; rq.on('socket', (s) => s.unref()); rq.on('error', again); rq.end();
  };
  function dbSpan(system: string, sql: string, params: unknown[], explain?: (sql: string) => unknown[], db?: Case['db']): { done(rows?: number, err?: unknown): void } | null {
    const c = als.getStore(); if (!c) return null;
    const norm = normalizeSql(sql), op = /^\W*(\w+)/.exec(norm)?.[1]?.toUpperCase() ?? 'SQL';
    const tables = [...norm.matchAll(/\b(?:from|join|into|update|table)\s+["`[]?(\w+)/gi)].map((m) => m[1]);
    const at = callsite();
    const s = X.start(c, 'db', `${op} ${tables[0] ?? ''}`.trim(), at, { system, sql: norm, op, tables: [...new Set(tables)] });
    if (params.length) s.q!.params = params.slice(0, 12).map((p) => preview(p, captureValues ? 'values' : 'shape'));
    return { done(rows, err) {
      if (rows !== undefined) s.q!.rows = rows; X.end(s, err);
      if (explain && err === undefined && s.d >= SLOW_SQL_MS && op === 'SELECT') setImmediate(() => als.exit(() => {
        try { if (!plans.has(sql)) { if (plans.size > 500) plans.clear(); plans.set(sql, explain(sql)); } let provable = false; if (db && /^\s*(select|with)\b/i.test(sql)) try { cases.set(s.id, { db, sql, params: pack(params) }); if (cases.size > 20) cases.delete(cases.keys().next().value!); provable = true; listen(); } catch { /* parameters that cannot be copied */ }
          patches.push({ id: s.id, t: s.t, q: { plan: plans.get(sql), ...(provable ? { provable } : {}) } }); schedule(); } catch { /* connection closed or not explainable */ }
      }));
    } };
  }
  const size = (r: any): number | undefined => Array.isArray(r) ? r.length : r && typeof r === 'object' && 'changes' in r ? Number(r.changes) : r === undefined ? 0 : 1;

  let sqliteDone = false; let rawPrepare: any, rawExec: any, rawGet: any;
  function patchSqlite(): void {
    if (sqliteDone) return; sqliteDone = true;
    const { DatabaseSync, StatementSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const meta = new WeakMap<object, { sql: string; db: Case['db']; explain(s: string): unknown[] }>();
    const { prepare, exec } = DatabaseSync.prototype, SP = StatementSync.prototype as any, all = SP.all; rawPrepare = prepare; rawExec = exec; rawGet = SP.get;
    DatabaseSync.prototype.prepare = function (sql: string, ...r: any[]) {
      const st = (prepare as any).call(this, sql, ...r);
      meta.set(st, { sql, db: this, explain: (q) => all.call(prepare.call(this, `EXPLAIN QUERY PLAN ${q}`)).map((x: any) => x.detail) }); return st;
    };
    DatabaseSync.prototype.exec = function (sql: string) {
      const d = dbSpan('sqlite', sql, []); if (!d) return exec.call(this, sql);
      try { exec.call(this, sql); d.done(); } catch (e) { d.done(undefined, e); throw e; }
    };
    for (const m of ['all', 'get', 'run', 'iterate']) {
      const raw = SP[m]; if (!raw) continue;
      SP[m] = function (...a: any[]) {
        const i = meta.get(this), d = i && dbSpan('sqlite', i.sql, a, i.explain, i.db); if (!d) return raw.apply(this, a);
        try { const r = raw.apply(this, a); d.done(m === 'iterate' ? undefined : size(r)); return r; } catch (e) { d.done(undefined, e); throw e; }
      };
    }
  }
  if (process.versions.node && Module.isBuiltin('node:sqlite')) {
    // CommonJS `require('node:sqlite')` may bypass load hooks on some versions; patch on first resolution too.
    registerHooks({ resolve(s, c, n) { const r = n(s, c); if (r.url === 'node:sqlite') patchSqlite(); return r; } });
  }
  Object.assign(X, {
    /** Experimental: verified against a stub of the documented API, not a live server. */
    patchPg(Client: any) {
      const P = Client.prototype, q = P.query; P.query = function (cfg: any, vals: any, cb: any) {
        const sql = typeof cfg === 'string' ? cfg : cfg?.text; const d = sql && dbSpan('postgres', sql, Array.isArray(vals) ? vals : cfg?.values ?? []); if (!d) return q.apply(this, arguments);
        const last = [vals, cb].find((x) => typeof x === 'function');
        if (last) { const w = (e: any, r: any): void => { d.done(r?.rowCount, e ?? undefined); last(e, r); }; return typeof vals === 'function' ? q.call(this, cfg, w) : q.call(this, cfg, vals, w); }
        const r = q.apply(this, arguments); if (typeof r?.then === 'function') return r.then((x: any) => { d.done(x?.rowCount); return x; }, (e: any) => { d.done(undefined, e); throw e; });
        return r;
      };
    },
    patchBetterSqlite(Database: any) {
      const P = Database.prototype, prep = P.prepare; P.prepare = function (sql: string) {
        const db = this, st = prep.call(this, sql); for (const m of ['all', 'get', 'run']) { const raw = st[m]; if (typeof raw !== 'function') continue; Object.defineProperty(st, m, { configurable: true, value(...a: any[]) {
          const d = dbSpan('sqlite', sql, a, (q) => prep.call(db, `EXPLAIN QUERY PLAN ${q}`).all().map((x: any) => x.detail)); if (!d) return raw.apply(this, a);
          try { const r = raw.apply(this, a); d.done(size(r)); return r; } catch (e) { d.done(undefined, e); throw e; }
        } }); } return st;
      };
    },
    /** Public escape hatch for any other driver: `globalThis.__XRAY__?.query('mysql', sql, () => driver.run(sql))` */
    query(system: string, sql: string, run: () => any) {
      const d = dbSpan(system, sql, []); if (!d) return run();
      try { const r = run(); if (typeof r?.then === 'function') return r.then((x: any) => { d.done(size(x)); return x; }, (e: any) => { d.done(undefined, e); throw e; }); d.done(size(r)); return r; } catch (e) { d.done(undefined, e); throw e; }
    },
  });

}
