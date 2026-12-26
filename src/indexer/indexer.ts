import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Graph, GraphEdge, GraphNode, Layer, Site } from '../shared/types.js';
import { extract, type Extract } from './extract.js';

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.next', '.xray', '.vite', '.turbo', '.cache', 'vendor', 'public']);
const SRC = /\.[cm]?[jt]sx?$/;
const CACHE_VERSION = 6;
export const sha = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** Path pattern match: `:id`, `*` and template holes are single-segment wildcards. */
export function matchPath(a: string, b: string): boolean {
  const x = a.split('/').filter(Boolean), y = b.split('/').filter(Boolean), wild = (s: string): boolean => s.startsWith(':') || s.includes('*');
  return x.length === y.length && x.every((s, i) => s === y[i] || wild(s) || wild(y[i]));
}

export class Indexer {
  files = new Map<string, Extract>();
  sites = new Map<string, Site>();
  graph: Graph = { nodes: [], edges: [], files: 0, version: 0 };
  stats = { files: 0, parsed: 0, cached: 0, ms: 0, skipped: 0 };
  private aliases: [string, string][] = [];
  private stat = new Map<string, string>();
  private watcher: fs.FSWatcher | null = null;
  constructor(readonly root: string, private cacheDir: string | null = path.join(root, '.xray')) {}

  /** All paths from outside go through here: no reads beyond the project root, symlinks included. */
  resolveInside(rel: string): string | null {
    const abs = path.resolve(this.root, rel);
    try { const real = fs.realpathSync(abs), r = fs.realpathSync(this.root); return real.startsWith(r + path.sep) ? real : null; } catch { return null; }
  }

  private *walk(dir: string, depth = 0): Generator<string> {
    if (depth > 24) return;
    let es: fs.Dirent[]; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) yield* this.walk(path.join(dir, e.name), depth + 1); }
      else if (e.isFile() && SRC.test(e.name) && !e.name.endsWith('.d.ts') && !/\.min\.js$/.test(e.name)) yield path.join(dir, e.name);
    }
  }

  build(): this {
    const t = performance.now(); this.stats = { files: 0, parsed: 0, cached: 0, ms: 0, skipped: 0 };
    this.loadAliases();
    const cacheFile = this.cacheDir && path.join(this.cacheDir, 'index.json');
    let cache: Record<string, { stat: string; x: Extract }> = {};
    if (cacheFile) try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c.v === CACHE_VERSION) cache = c.files; } catch { /* first run, or corrupt: rebuild */ }
    this.files.clear();
    for (const abs of this.walk(this.root)) {
      const rel = path.relative(this.root, abs).split(path.sep).join('/'), st = fs.statSync(abs), key = `${st.mtimeMs}:${st.size}`;
      this.stats.files++;
      if (st.size > 1_500_000) { this.stats.skipped++; continue; }
      const hit = cache[rel];
      if (hit?.stat === key) { this.files.set(rel, hit.x); this.stat.set(rel, key); this.stats.cached++; continue; }
      if (this.parseOne(rel, abs, key)) this.stats.parsed++;
    }
    this.link();
    if (cacheFile && this.stats.parsed) this.save(cacheFile);
    this.stats.ms = performance.now() - t; return this;
  }
  private save(f: string): void {
    const files: Record<string, unknown> = {}; for (const [k, x] of this.files) files[k] = { stat: this.stat.get(k), x };
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify({ v: CACHE_VERSION, files })); fs.renameSync(f + '.tmp', f); } catch { /* read-only checkout: run without a cache */ }
  }
  private parseOne(rel: string, abs: string, key: string): boolean {
    try { const text = fs.readFileSync(abs, 'utf8'); this.files.set(rel, extract(rel, text, sha(text))); this.stat.set(rel, key); return true; }
    catch { this.stats.skipped++; return false; }
  }
  /** Re-read only the named files, then relink. Returns true when something actually changed. */
  update(rels: string[]): boolean {
    let changed = false;
    for (const rel of rels) {
      const abs = path.join(this.root, rel); let st: fs.Stats | null = null; try { st = fs.statSync(abs); } catch { /* deleted */ }
      if (!st) { changed = this.files.delete(rel) || changed; continue; }
      const key = `${st.mtimeMs}:${st.size}`; if (this.stat.get(rel) === key) continue;
      const before = this.files.get(rel)?.hash; this.parseOne(rel, abs, key); if (this.files.get(rel)?.hash !== before) changed = true;
    }
    if (changed) this.link(); return changed;
  }
  watch(cb: (files: string[]) => void): void {
    const dirty = new Set<string>(); let t: NodeJS.Timeout | null = null;
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (_e, f) => {
        if (!f) return; const rel = f.split(path.sep).join('/');
        if (!SRC.test(rel) || rel.split('/').some((s) => SKIP.has(s))) return;
        dirty.add(rel); if (t) clearTimeout(t);
        t = setTimeout(() => { const l = [...dirty]; dirty.clear(); if (this.update(l)) cb(l); }, 80);
      });
    } catch { /* recursive watch unsupported here; index refreshes on restart */ }
  }
  close(): void { this.watcher?.close(); }

  private loadAliases(): void {
    this.aliases = [];
    for (const n of ['tsconfig.json', 'jsconfig.json']) try {
      const raw = fs.readFileSync(path.join(this.root, n), 'utf8').replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m[0] === '"' ? m : '').replace(/,(\s*[}\]])/g, '$1');
      const c = JSON.parse(raw).compilerOptions ?? {}, base = path.posix.normalize(c.baseUrl ?? '.');
      for (const [k, v] of Object.entries(c.paths ?? {}) as [string, string[]][]) this.aliases.push([k.replace(/\*$/, ''), path.posix.join(base, v[0].replace(/\*$/, ''))]);
    } catch { /* no config */ }
  }
  resolveModule(from: string, spec: string): string | null {
    let p: string | null = null;
    if (spec.startsWith('.')) p = path.posix.join(path.posix.dirname(from), spec);
    else for (const [k, v] of this.aliases) if (k && spec.startsWith(k)) { p = path.posix.join(v, spec.slice(k.length)); break; }
    if (p === null) return null;
    const stem = p.replace(/\.[cm]?jsx?$/, '');
    for (const c of [p, ...['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs'].flatMap((e) => [p + e, stem + e]), ...['.ts', '.tsx', '.js', '.jsx'].map((e) => `${p}/index${e}`)]) if (this.files.has(c)) return c;
    return null;
  }
  /** Follow an export (through re-exports) to the site that implements it. */
  private exported(file: string, name: string, depth = 0): string | null {
    const x = this.files.get(file); if (!x || depth > 8) return null;
    for (const e of x.exports) if (e.name === name) {
      if (e.spec) { const f = this.resolveModule(file, e.spec); return f ? this.exported(f, e.local ?? name, depth + 1) : null; }
      const l = e.local ?? name; if (x.names[l]) return x.names[l][0];
      const im = x.imports.find((i) => i.local === l); if (im) { const f = this.resolveModule(file, im.spec); return f ? this.exported(f, im.imported, depth + 1) : null; }
    }
    for (const e of x.exports) if (e.name === '*' && e.spec) { const f = this.resolveModule(file, e.spec); const r = f && this.exported(f, name, depth + 1); if (r) return r; }
    return x.names[name]?.[0] ?? null;
  }
  private resolveRef(x: Extract, name: string, obj: string | undefined, from: string | null): string | null {
    if (obj === 'this') { const cls = from && this.sites.get(from)?.name.split('.')[0]; return cls ? x.names[`${cls}.${name}`]?.[0] ?? null : null; }
    if (obj) {
      const local = x.names[`${obj}.${name}`]; if (local) return local[0];
      const im = x.imports.find((i) => i.local === obj); const f = im && this.resolveModule(x.file, im.spec); if (!f) return null;
      return im.imported === '*' ? this.exported(f, name) : this.files.get(f)!.names[`${im.imported === 'default' ? obj : im.imported}.${name}`]?.[0] ?? null;
    }
    const cands = x.names[name];
    if (cands) {
      if (cands.length === 1) return cands[0];
      for (let s: string | undefined = from ?? undefined; ; s = this.sites.get(s)?.parent) { const hit = cands.find((c) => this.sites.get(c)?.parent === s); if (hit) return hit; if (!s) break; }
      return cands[0];
    }
    const im = x.imports.find((i) => i.local === name); const f = im && this.resolveModule(x.file, im.spec);
    return f ? this.exported(f, im.imported) : null;
  }

  link(): void {
    this.sites.clear(); for (const x of this.files.values()) for (const s of x.sites) this.sites.set(s.id, s);
    const nodes = new Map<string, GraphNode>(), edges = new Map<string, GraphEdge>(), layers = this.classify();
    for (const x of this.files.values()) for (const s of x.sites)
      nodes.set(s.id, { id: s.id, label: s.name, kind: s.kind, layer: layers.get(x.file)!, file: x.file, line: s.line, endLine: s.endLine, seen: 0 });
    const add = (from: string | null, to: string | null, type: GraphEdge['type'], evidence: GraphEdge['evidence'], line?: number): void => {
      if (!from || !to || from === to || !nodes.has(from) || !nodes.has(to)) return; const k = `${from}>${to}`; if (!edges.has(k)) edges.set(k, { from, to, type, evidence, seen: 0, line });
    };
    const routes: { method: string; path: string; id: string }[] = [];
    for (const x of this.files.values()) {
      if (x.test) nodes.set(`test:${x.file}`, { id: `test:${x.file}`, label: x.file.split('/').pop()!, kind: 'test', layer: 'test', file: x.file, line: 1, seen: 0 });
      for (const r of x.routes) { const id = r.inline ? r.handler : this.resolveRef(x, r.handler, undefined, null); if (id) { routes.push({ method: r.method, path: r.path, id }); const n = nodes.get(id)!; if (!r.inline) { n.label = `${r.method} ${r.path}`; n.kind = 'route'; } } }
    }
    for (const x of this.files.values()) {
      for (const r of x.refs) { const to = this.resolveRef(x, r.name, r.obj, r.from); add(r.from ?? (x.test ? `test:${x.file}` : null), to, x.test && !r.from ? 'test' : r.type, 'static', r.line); }
      for (const s of x.sites) if (s.parent) add(s.parent, s.id, 'ref', 'static', s.line);
      if (x.test) for (const im of x.imports) { const f = this.resolveModule(x.file, im.spec); if (f) add(`test:${x.file}`, this.exported(f, im.imported), 'test', 'static'); }
      for (const f of x.fetches) { const hit = routes.filter((r) => (r.method === f.method || f.method === 'ANY') && matchPath(r.path, f.path)); if (hit.length === 1) add(f.from, hit[0].id, 'http', 'heuristic', f.line); }
      for (const q of x.sql) for (const t of q.tables) { const id = `table:${t.toLowerCase()}`; if (!nodes.has(id)) nodes.set(id, { id, label: t.toLowerCase(), kind: 'table', layer: 'data', seen: 0 }); add(q.from, id, 'sql', 'static', q.line); }
    }
    this.graph = { nodes: [...nodes.values()], edges: [...edges.values()], files: this.files.size, version: this.graph.version + 1, skipped: this.stats.skipped };
  }

  private classify(): Map<string, Layer> {
    const out = new Map<string, Layer>(), importers = new Map<string, Set<string>>();
    for (const x of this.files.values()) for (const i of x.imports) { const f = this.resolveModule(x.file, i.spec); if (f) (importers.get(f) ?? importers.set(f, new Set()).get(f)!).add(x.file); }
    for (const x of this.files.values()) {
      const ext = x.imports.map((i) => i.spec);
      if (x.test) out.set(x.file, 'test');
      else if (x.routes.length || x.sql.length || ext.some((s) => /^(node:|express$|fastify$|koa$|hono|next\/server|better-sqlite3$|pg$|mysql2|mongoose$|@prisma)/.test(s))) out.set(x.file, 'server');
      else if (x.jsx || ext.some((s) => /^react(-dom)?(\/|$)/.test(s))) out.set(x.file, 'ui');
    }
    for (let pass = 0, moved = true; moved && pass < 12; pass++) {
      moved = false;
      for (const f of this.files.keys()) {
        const cur = out.get(f); if (cur && cur !== 'client' && cur !== 'shared' && cur !== 'server') continue;
        if (cur === 'server' || cur === 'shared') continue;
        const by = new Set([...(importers.get(f) ?? [])].map((i) => out.get(i)).filter((l) => l && l !== 'test').map((l) => l === 'ui' ? 'client' : l));
        const next: Layer | undefined = by.size > 1 ? 'shared' : by.size === 1 ? [...by][0] as Layer : undefined;
        if (next && next !== cur) { out.set(f, next); moved = true; }
      }
    }
    for (const f of this.files.keys()) if (!out.has(f)) out.set(f, 'shared');
    return out;
  }
  routes(): { method: string; path: string; id: string }[] {
    const out: { method: string; path: string; id: string }[] = [];
    for (const x of this.files.values()) for (const r of x.routes) { const id = r.inline ? r.handler : this.resolveRef(x, r.handler, undefined, null); if (id) out.push({ method: r.method, path: r.path, id }); }
    return out;
  }
  element(id: string): (Extract['elements'][number] & { file: string; handlerSites: (string | null)[] }) | null {
    const file = id.replace(/:\d+:\d+$/, ''), x = this.files.get(file), el = x?.elements.find((e) => e.id === id); if (!x || !el) return null;
    return { ...el, file, handlerSites: el.handlers.map((h) => this.sites.has(h.expr) ? h.expr : /^\w+$/.test(h.expr) ? this.resolveRef(x, h.expr, undefined, el.owner) : null) };
  }
}
