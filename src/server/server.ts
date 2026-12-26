import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerFromEvidence, answerWithModel } from '../analysis/ask.js';
import { changedRange, predict, sitesInLines, verify, type Impact } from '../analysis/impact.js';
import { createProvider, type AiConfig } from '../analysis/providers.js';
import { diffTraces, findProblems, selfTimes } from '../analysis/trace.js';
import { Indexer } from '../indexer/indexer.js';
import type { Graph, GraphEdge, IngestBatch } from '../shared/types.js';
import { detectEditor } from './editor.js';
import { TraceStore } from './store.js';

export interface XrayConfig { ai?: AiConfig; test?: string; editor?: string; captureValues?: boolean; propagateTo?: string[]; maxTraces?: number; maxStorageMb?: number; port?: number }
export interface ServerOptions { root: string; port?: number; config?: XrayConfig; persist?: boolean; ephemeral?: boolean }
export interface XrayServer { url: string; port: number; ingestToken: string; uiToken: string; index: Indexer; store: TraceStore; close(): Promise<void> }

export function loadConfig(root: string): XrayConfig {
  const f = path.join(root, 'xray.config.json'); if (!fs.existsSync(f)) return {};
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`xray.config.json is not valid JSON: ${(e as Error).message}`); }
}
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json' };
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function startServer(o: ServerOptions): Promise<XrayServer> {
  const root = fs.realpathSync(o.root), cfg = o.config ?? loadConfig(root), dir = o.persist === false ? null : path.join(root, '.xray');
  const store = new TraceStore({ dir, maxTraces: cfg.maxTraces, maxBytes: cfg.maxStorageMb ? cfg.maxStorageMb * 1048576 : undefined });
  const index = new Indexer(root, dir).build(); const ingestToken = randomBytes(18).toString('hex'), uiToken = randomBytes(24).toString('hex');
  for (const [f, x] of index.files) store.setHash(f, x.hash);
  const workers = new Set<http.ServerResponse>(), jobs = new Map<string, (r: { proof?: unknown; error?: string; gone?: boolean }) => void>();
  const streams = new Set<http.ServerResponse>(); const cast = (type: string, data: unknown): void => { const m = `data: ${JSON.stringify({ type, data })}\n\n`; for (const s of streams) if (s.writableLength < 2e6) s.write(m); };
  store.onUpdate = (s) => cast('trace', s);
  index.watch((files) => { for (const f of files) { const x = index.files.get(f); if (x) store.setHash(f, x.hash); } cast('index', { files, version: index.graph.version }); });
  let editor: ReturnType<typeof detectEditor> | undefined; let verifying = false;
  const project = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name ?? path.basename(root); } catch { return path.basename(root); } })();

  /** Static graph with runtime evidence laid over it. Edges only ever seen at runtime are added and marked as such. */
  const graph = (): Graph => {
    const g = index.graph, nodes = g.nodes.map((n) => ({ ...n, seen: store.seen.nodes.get(n.id) ?? 0 })), ids = new Set(nodes.map((n) => n.id)), keys = new Set<string>();
    const edges: GraphEdge[] = g.edges.map((e) => { const k = `${e.from}>${e.to}`, seen = store.seen.edges.get(k) ?? 0; keys.add(k); return { ...e, seen, evidence: seen ? 'observed' : e.evidence }; });
    for (const [k, seen] of store.seen.nodes) if (k.startsWith('table:') && !ids.has(k)) { ids.add(k); nodes.push({ id: k, label: k.slice(6), kind: 'table', layer: 'data', seen }); }
    for (const [k, seen] of store.seen.edges) if (!keys.has(k)) { const [from, to] = k.split('>'); if (ids.has(from) && ids.has(to)) edges.push({ from, to, type: 'runtime', evidence: 'observed', seen }); }
    return { ...g, nodes, edges };
  };
  const read = (rel: string): string | null => { const f = index.files.has(rel) ? index.resolveInside(rel) : null; try { return f && fs.readFileSync(f, 'utf8'); } catch { return null; } };
  const flows = (t: string[]): Impact['flows'] => store.recent(60).flatMap((x) => { const hits = x.spans.filter((s) => s.s && t.includes(s.s) || s.k === 'db' && (s.q?.tables as string[] | undefined)?.some((q) => t.includes(`table:${q.toLowerCase()}`))).length; return hits ? [{ trace: x.id, name: x.name, hits }] : []; });

  const api: Record<string, (q: URLSearchParams, body: any) => Promise<unknown> | unknown> = {
    'GET state': () => { let ai = null, aiError = null; try { const p = createProvider(cfg.ai, root); ai = p && { label: p.label, destination: p.destination, local: p.local }; } catch (e) { aiError = (e as Error).message; } editor ??= detectEditor(cfg.editor); return { project, root, ai, aiError, editor: editor?.name ?? null, index: index.stats, version: index.graph.version, captureValues: !!cfg.captureValues, platform: process.platform }; },
    'GET graph': graph,
    'GET traces': () => store.list(),
    'GET trace': (q) => { const t = store.get(q.get('id') ?? ''); if (!t) throw new HttpError(404, 'That recording no longer exists.'); return { ...t, findings: findProblems(t), self: Object.fromEntries(selfTimes(t.spans)), stale: Object.entries(t.hashes).filter(([f, h]) => index.files.get(f)?.hash !== h).map(([f]) => f) }; },
    'GET diff': (q) => { const a = store.get(q.get('a') ?? ''), b = store.get(q.get('b') ?? ''); if (!a || !b) throw new HttpError(404, 'One of those recordings no longer exists.'); return { a: { name: a.name, dur: a.dur, started: a.started }, b: { name: b.name, dur: b.dur, started: b.started }, rows: diffTraces(a, b).slice(0, 60) }; },
    'GET source': (q) => { const f = q.get('file') ?? '', t = read(f); if (t === null) throw new HttpError(404, `${f || 'That file'} is not part of the indexed project.`); return { file: f, text: t, hash: index.files.get(f)!.hash, sites: index.files.get(f)!.sites }; },
    'GET element': (q) => index.element(q.get('id') ?? '') ?? { missing: true },
    'POST clear': () => { store.clear(); cast('cleared', {}); return { ok: true }; },
    'POST open': async (_q, b) => {
      const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(String(b.site ?? '')), f = m && index.files.has(m[1]) ? index.resolveInside(m[1]) : null; if (!f) throw new HttpError(400, 'That location is not in the indexed project.');
      editor ??= detectEditor(cfg.editor); if (!editor) throw new HttpError(409, 'No editor found. Set "editor" in xray.config.json, for example "code".'); await editor.open(f, +m![2], +(m![3] ?? 1)); return { opened: editor.name };
    },
    'POST impact': (_q, b) => { let t: string[] = Array.isArray(b.targets) ? b.targets.map(String) : []; if (b.file && typeof b.content === 'string') { const cur = read(b.file); if (cur === null) throw new HttpError(404, 'That file is not part of the indexed project.'); const r = changedRange(cur, b.content); t = r ? sitesInLines(index, b.file, [r]) : []; } return predict(graph(), t, flows(t)); },
    'POST verify': async (_q, b) => { if (verifying) throw new HttpError(409, 'A verification is already running.'); if (typeof b.file !== 'string' || typeof b.content !== 'string') throw new HttpError(400, 'Send a file and its new content.'); verifying = true; try { const tests = (Array.isArray(b.tests) ? b.tests : []).filter((t: string) => index.files.get(t)?.test); return await verify(index, { file: b.file, content: b.content }, tests, { command: cfg.test }); } finally { verifying = false; } },
    // Only names travel to the app: which recorded query, and which columns. The app finds its own copy of the query and its values.
    'POST prove': async (_q, b) => {
      const t = store.get(String(b.trace ?? '')), s = t?.spans.find((x) => x.id === b.span); if (!t || !s) throw new HttpError(404, 'That recording no longer exists.'); const f = findProblems(t).find((x) => x.index && x.spans.includes(s.id)); if (!f?.index || !s.q?.provable) throw new HttpError(409, 'There is no index to test for this query.');
      if (!workers.size) throw new HttpError(409, 'Your app is not running, or has restarted since this recording. Run the action again, then try.'); const job = randomBytes(12).toString('hex');
      try { const n = workers.size; return await new Promise((ok, no) => { const stop = setTimeout(() => no(new HttpError(504, 'The app did not answer within 75 seconds.')), 75_000); let left = n, last = ''; jobs.set(job, (r) => { if (r.gone) { clearTimeout(stop); no(new HttpError(409, 'Your app stopped before the test finished.')); } else if (r.proof) { clearTimeout(stop); ok(r.proof); } else { last = r.error && !/no longer in memory/.test(r.error) ? r.error : last || r.error || ''; if (--left <= 0) { clearTimeout(stop); no(new HttpError(409, last)); } } }); for (const w of workers) w.write(JSON.stringify({ job, span: s.id, ...f.index }) + '\n'); }); } finally { jobs.delete(job); }
    },
    'POST ask': async (_q, b) => {
      const q = String(b.q ?? '').slice(0, 2000); if (!q.trim()) throw new HttpError(400, 'Type a question first.');
      const input = { q, site: b.site ? String(b.site) : undefined, trace: b.trace ? store.get(String(b.trace)) : null, graph: graph(), ix: index, traces: store.recent(40), read };
      if (!b.model) return answerFromEvidence(input); const p = createProvider(cfg.ai, root); if (!p) throw new HttpError(409, 'No model is configured. Add an "ai" section to xray.config.json.'); return answerWithModel(input, p);
    },
  };

  const srv = http.createServer(async (rq, rs) => {
    const send = (code: number, body: string | Buffer, type = 'application/json', h: Record<string, string> = {}): void => { rs.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'origin', ...h }); rs.end(body); };
    try {
      // DNS-rebinding guard: only loopback names are valid, whatever the resolver says.
      const host = (rq.headers.host ?? '').replace(/:\d+$/, ''); if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return send(403, '{"error":"X-RAY only answers on localhost."}');
      const u = new URL(rq.url ?? '/', 'http://x'), p = u.pathname;
      if (p === '/ingest') {
        const cors = { 'access-control-allow-origin': '*' }; if (rq.method !== 'POST') return send(405, '{}', undefined, cors);
        const b = JSON.parse(await body(rq, 24e6)) as IngestBatch; if (typeof b.token !== 'string' || !same(b.token, ingestToken)) return send(401, '{"error":"wrong ingest token"}', undefined, cors); store.ingest(b); return send(204, '', undefined, cors);
      }
      // App processes wait here for a fix to test. Browsers always send sec-fetch-site, and are never workers.
      if (p === '/work') {
        if (rq.headers['sec-fetch-site'] || rq.headers.origin) return send(403, '{"error":"not for browsers"}');
        if (rq.method === 'POST') { const b = JSON.parse(await body(rq, 1e6)); if (!same(String(b.token ?? ''), ingestToken)) return send(401, '{}'); jobs.get(String(b.job))?.(b); return send(204, ''); }
        if (!same(String(rq.headers['x-xray-token'] ?? ''), ingestToken)) return send(401, '{}'); rs.writeHead(200, { 'content-type': 'application/x-ndjson' }); rs.write('\n'); workers.add(rs); rq.on('close', () => { workers.delete(rs); if (!workers.size) for (const f of [...jobs.values()]) f({ gone: true }); }); return;
      }
      if (p === '/client.js') { if (!same(u.searchParams.get('k') ?? '', ingestToken)) return send(200, 'console.info("[xray] This page was opened by an earlier xray run. Reload it.")', MIME['.js']); return send(200, fs.readFileSync(path.join(DIST, 'client/bundle.js')), MIME['.js'], { 'access-control-allow-origin': '*' }); }
      if (p === '/') { const csp = `default-src 'none'; script-src 'self' 'nonce-${uiToken.slice(0, 16)}'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors http://localhost:* http://127.0.0.1:* https://localhost:*`;
        return send(200, fs.readFileSync(path.join(DIST, 'web/index.html'), 'utf8').replace('<!--boot-->', `<script nonce="${uiToken.slice(0, 16)}">window.__UI_TOKEN__=${JSON.stringify(uiToken)}</script>`), MIME['.html'], { 'content-security-policy': csp }); }
      if (p.startsWith('/ui/')) { const f = path.join(DIST, 'web', path.normalize(decodeURIComponent(p.slice(4)))); if (!f.startsWith(path.join(DIST, 'web') + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(404, 'Not found', 'text/plain'); return send(200, fs.readFileSync(f), MIME[path.extname(f)] ?? 'application/octet-stream', /\.(woff2|ttf)$/.test(f) ? { 'access-control-allow-origin': '*', 'cache-control': 'max-age=86400' } : {}); }
      if (p.startsWith('/api/')) {
        if (!same(String(rq.headers['x-xray-token'] ?? ''), uiToken)) return send(401, '{"error":"This page is from an earlier xray run. Reload it."}');
        if (p === '/api/stream') { rs.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); rs.write(': open\n\n'); streams.add(rs); while (streams.size > 3) { const old = streams.values().next().value!; streams.delete(old); old.end('data: {"type":"evicted"}\n\n'); } rq.on('close', () => streams.delete(rs)); return; }
        const h = api[`${rq.method} ${p.slice(5)}`]; if (!h) return send(404, '{"error":"unknown endpoint"}'); const b = rq.method === 'POST' ? JSON.parse(await body(rq, 4e6) || '{}') : {}; return send(200, JSON.stringify(await h(u.searchParams, b)));
      }
      send(404, 'Not found', 'text/plain');
    } catch (e) { const code = e instanceof HttpError ? e.code : e instanceof SyntaxError ? 400 : 500; if (!rs.headersSent) send(code, JSON.stringify({ error: (e as Error).message })); else rs.end(); }
  });
  const port = await listen(srv, o.port ?? cfg.port ?? 4777, !!o.ephemeral);
  return { url: `http://127.0.0.1:${port}`, port, ingestToken, uiToken, index, store, close: () => new Promise((r) => { index.close(); for (const s of streams) s.end(); srv.closeAllConnections(); srv.close(() => { store.close(); r(); }); }) };
}
class HttpError extends Error { constructor(readonly code: number, m: string) { super(m); } }
const body = (rq: http.IncomingMessage, max: number): Promise<string> => new Promise((ok, no) => { const c: Buffer[] = []; let n = 0; rq.on('data', (d) => { n += d.length; if (n > max) { no(new HttpError(413, 'Too large')); rq.destroy(); } else c.push(d); }); rq.on('end', () => ok(Buffer.concat(c).toString())); rq.on('error', no); });
function listen(s: http.Server, port: number, any: boolean): Promise<number> {
  return new Promise((ok, no) => { let p = any ? 0 : port; s.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EADDRINUSE' && p && p < port + 20) s.listen(++p, '127.0.0.1'); else no(e); }); s.listen(p, '127.0.0.1', () => ok((s.address() as { port: number }).port)); });
}
