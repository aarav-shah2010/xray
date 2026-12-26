import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IngestBatch, Trace, TraceSummary } from '../shared/types.js';
import { assemble, summarize, type RawTrace } from '../analysis/trace.js';

const QUIET_MS = 1500, MAX_LIVE = 60, MAX_SPANS = 12_000;
export interface StoreOptions { dir: string | null; maxTraces?: number; maxBytes?: number }

/** Live traces in memory, finished ones in SQLite. Both sides are bounded; the oldest recordings go first. */
export class TraceStore {
  /** `owed` holds callers we have heard of but not received. Calls arrive as they finish, so the outermost ones come last, and a full recording must still have room for them. */
  private live = new Map<string, RawTrace & { timer?: NodeJS.Timeout; owed: Set<string> }>();
  private db: import('node:sqlite').DatabaseSync | null = null;
  private mem = new Map<string, Trace>(); private hashes: Record<string, string> = {};
  private max: number; private maxBytes: number;
  seen = { nodes: new Map<string, number>(), edges: new Map<string, number>() };
  onUpdate: (s: TraceSummary, live: boolean) => void = () => {};
  constructor(o: StoreOptions) {
    this.max = o.maxTraces ?? 200; this.maxBytes = o.maxBytes ?? 64 * 1024 * 1024;
    if (o.dir) {
      fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(o.dir, '.gitignore'), '*\n');
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite'); const f = path.join(o.dir, 'traces.db');
      const open = (): void => { this.db = new DatabaseSync(f); this.db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA auto_vacuum=INCREMENTAL; CREATE TABLE IF NOT EXISTS traces(id TEXT PRIMARY KEY, started REAL, bytes INT, summary TEXT, body TEXT); CREATE INDEX IF NOT EXISTS by_start ON traces(started);'); };
      // Another X-RAY process may hold the file for a moment. Only a file SQLite itself calls damaged is set aside; a locked one is full of good recordings.
      for (let tries = 0; ; tries++) try { open(); break; } catch (e) {
        try { this.db?.close(); } catch { /* already closed */ } this.db = null; const code = ((e as { errcode?: number }).errcode ?? 0) & 0xff;
        if ((code === 11 || code === 26) && tries < 3) fs.renameSync(f, `${f}.corrupt-${Date.now()}`);
        else if ((code === 5 || code === 6) && tries < 3) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        else throw new Error(code === 5 || code === 6 ? `Another program is using ${f}. Close it and try again.` : `Could not open ${f}: ${(e as Error).message}`);
      }
    }
    for (const s of this.list()) { const t = this.get(s.id); if (t) this.count(t); }
  }
  ingest(b: IngestBatch): void {
    Object.assign(this.hashes, b.hashes); const touched = new Set<string>();
    const raw = (id: string, at = Date.now()): RawTrace & { timer?: NodeJS.Timeout; owed: Set<string> } => {
      let r = this.live.get(id); if (!r) {
        const old = this.get(id); r = { id, spans: new Map(old?.spans.map((s) => [s.id, s])), notices: [], hashes: old?.hashes ?? {}, dropped: 0, first: at, owed: new Set() }; for (const s of r.spans.values()) if (s.p && !r.spans.has(s.p)) r.owed.add(s.p); this.live.set(id, r);
        if (this.live.size > MAX_LIVE) this.finish(this.live.keys().next().value!);
      } touched.add(id); return r; };
    for (const s of b.spans ?? []) { if (typeof s?.id !== 'string' || !/^[0-9a-f]{32}$/.test(s.t) || !Number.isFinite(s.a)) continue; const r = raw(s.t, s.a); if (r.spans.size >= MAX_SPANS && !r.owed.has(s.id) && !r.spans.has(s.id)) { r.dropped++; continue; } r.spans.set(s.id, { ...s, o: b.from }); r.owed.delete(s.id); if (s.p && !r.spans.has(s.p)) r.owed.add(s.p); const f = s.s?.replace(/:\d+:\d+$/, ''); if (f && this.hashes[f]) r.hashes[f] = this.hashes[f]; }
    for (const p of b.patches ?? []) { const s = (this.live.get(p.t) ?? (this.get(p.t) ? raw(p.t) : null))?.spans.get(p.id); if (s) { s.q = { ...s.q, ...p.q }; touched.add(p.t); } }
    for (const n of b.notices ?? []) if (/^[0-9a-f]{32}$/.test(n.t)) raw(n.t).notices.push(n);
    if (b.dropped && typeof b.dropped === 'object') for (const [id, n] of Object.entries(b.dropped)) if (Number.isFinite(n) && n > 0 && (this.live.has(id) || this.get(id))) raw(id).dropped += n;
    for (const id of touched) { const r = this.live.get(id)!; if (r.timer) clearTimeout(r.timer); r.timer = setTimeout(() => this.finish(id), QUIET_MS); r.timer.unref(); if (r.spans.size) this.onUpdate(summarize(assemble(r, true)), true); }
  }
  setHash(file: string, h: string): void { this.hashes[file] = h; }
  finish(id: string): void {
    const r = this.live.get(id); if (!r) return; if (r.timer) clearTimeout(r.timer); this.live.delete(id); if (!r.spans.size) return;
    const t = assemble(r, false), had = !!this.get(id); if (!had) this.count(t); const s = summarize(t);
    if (this.db) { const body = JSON.stringify(t); this.db.prepare('INSERT OR REPLACE INTO traces VALUES(?,?,?,?,?)').run(id, t.started, body.length, JSON.stringify(s), body); this.evict(); }
    else { this.mem.set(id, t); while (this.mem.size > this.max) this.mem.delete(this.mem.keys().next().value!); }
    this.onUpdate(s, false);
  }
  private evict(): void {
    const db = this.db!; db.prepare('DELETE FROM traces WHERE id NOT IN (SELECT id FROM traces ORDER BY started DESC LIMIT ?)').run(this.max);
    let { b } = db.prepare('SELECT COALESCE(SUM(bytes),0) b FROM traces').get() as { b: number };
    while (b > this.maxBytes) { const o = db.prepare('SELECT id, bytes FROM traces ORDER BY started LIMIT 1').get() as { id: string; bytes: number } | undefined; if (!o) break; db.prepare('DELETE FROM traces WHERE id=?').run(o.id); b -= o.bytes; }
    db.exec('PRAGMA incremental_vacuum(64)');
  }
  /** Which functions and which caller→callee pairs have really been seen running. */
  private count(t: Trace): void {
    const by = new Map(t.spans.map((s) => [s.id, s])), FN = new Set(['component', 'hook', 'handler', 'effect', 'function', 'method', 'callback', 'route', 'render']);
    const inc = (m: Map<string, number>, k: string): void => { m.set(k, (m.get(k) ?? 0) + 1); }, edges = new Set<string>(), nodes = new Set<string>();
    for (const s of t.spans) {
      const keys = s.k === 'db' ? ((s.q?.tables as string[]) ?? []).map((x) => `table:${x.toLowerCase()}`) : FN.has(s.k) && s.s ? [s.s] : []; if (!keys.length) continue;
      let p = s.p ? by.get(s.p) : undefined; while (p && !(FN.has(p.k) && p.k !== 'render' && p.s)) p = p.k === 'commit' ? undefined : p.p ? by.get(p.p) : undefined;
      for (const k of keys) { nodes.add(k); if (p?.s && p.s !== k) edges.add(`${p.s}>${k}`); }
    }
    for (const n of nodes) inc(this.seen.nodes, n); for (const e of edges) inc(this.seen.edges, e);
  }
  get(id: string): Trace | null {
    const l = this.live.get(id); if (l?.spans.size) return assemble(l, true); const m = this.mem.get(id); if (m) return m;
    const r = this.db?.prepare('SELECT body FROM traces WHERE id=?').get(id) as { body: string } | undefined; return r ? JSON.parse(r.body) : null;
  }
  list(limit = 200): TraceSummary[] {
    const live = [...this.live.values()].filter((r) => r.spans.size).map((r) => summarize(assemble(r, true)));
    const old = this.db ? (this.db.prepare('SELECT summary FROM traces ORDER BY started DESC LIMIT ?').all(limit) as { summary: string }[]).map((r) => JSON.parse(r.summary) as TraceSummary) : [...this.mem.values()].map(summarize);
    const ids = new Set(live.map((l) => l.id)); return [...live, ...old.filter((o) => !ids.has(o.id))].sort((a, b) => b.started - a.started).slice(0, limit);
  }
  recent(n = 40): Trace[] { return this.list(n).map((s) => this.get(s.id)!).filter(Boolean); }
  clear(): void { this.live.forEach((r) => clearTimeout(r.timer)); this.live.clear(); this.mem.clear(); this.db?.exec('DELETE FROM traces; VACUUM'); this.seen = { nodes: new Map(), edges: new Map() }; }
  close(): void { for (const id of [...this.live.keys()]) this.finish(id); this.db?.close(); this.db = null; }
}
