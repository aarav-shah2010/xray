import type { Finding, Graph, GraphNode, Span, Trace } from '../shared/types.js';
import type { Item, SceneData, Wire } from './scene.js';

export type FullTrace = Trace & { findings: Finding[]; self: Record<string, number>; stale: string[] };
/** One recorded render can stand for more just like it. */
export const renderCount = (l: Span[]): number => l.reduce((a, s) => a + (s.q?.reason === 'crash' ? 0 : 1) + Number(s.q?.same ?? 0), 0);
export const ms = (n: number): string => n >= 100 ? `${Math.round(n)} ms` : n >= 1 ? `${n.toFixed(1)} ms` : `${n.toFixed(2)} ms`;
const plural = (n: number, w: string): string => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;

interface Agg { id: string; plane: string; label: string; spans: Span[]; parent: Agg | null; kids: Agg[]; self: number; site?: string; order: number }

/** One recording → planes. Calls to the same function collapse into one block, so a trace of thousands stays legible. */
export function traceScene(t: FullTrace, proof: Map<string, number> | null = null, names = 9): SceneData {
  const root = t.spans.find((s) => s.k === 'interaction' || s.k === 'load') ?? t.spans[0], vp = (root?.q?.viewport as number[]) ?? [1280, 800], W = vp[0], H = vp[1], t0 = t.started, by = new Map(t.spans.map((s) => [s.id, s]));
  const planeOf = (s: Span): string => s.k === 'interaction' || s.k === 'load' ? 'page' : s.k === 'render' ? 'comp' : s.k === 'commit' || s.k === 'paint' ? '' : s.k === 'db' ? 'db' : s.o === 'server' ? 'srv' : 'code';
  const aggs = new Map<string, Agg>(), aggOf = new Map<string, Agg>(); const items: Item[] = [], wires = new Map<string, Wire>(); let order = 0;
  const up = (s: Span): Span | undefined => { let p = s.p ? by.get(s.p) : undefined; while (p && !planeOf(p)) p = p.p ? by.get(p.p) : undefined; return p; };
  for (const s of t.spans) {
    const pl = planeOf(s); if (!pl || pl === 'comp' || pl === 'page') continue; const tables = s.q?.tables as string[] | undefined;
    const key = pl === 'db' ? `db:${tables?.[0]?.toLowerCase() ?? 'transaction'}` : `${pl}:${s.k === 'state' ? 'state:' : ''}${s.s && s.k !== 'fetch' ? s.s : s.k + s.n}`; let a = aggs.get(key);
    if (!a) { const ps = up(s), pa = ps && aggOf.get(ps.id); a = { id: key, plane: pl, label: pl === 'db' ? tables?.[0] ?? 'transaction' : s.n, spans: [], parent: pa?.plane === pl ? pa : null, kids: [], self: 0, site: pl === 'db' ? tables?.[0] ? `table:${tables[0].toLowerCase()}` : undefined : s.s, order: order++ }; aggs.set(key, a); a.parent?.kids.push(a); }
    a.spans.push(s); a.self += proof?.get(s.id) ?? t.self[s.id] ?? 0; aggOf.set(s.id, a);
  }
  // A caller that waited for a faster query would finish sooner by the same amount. That is an estimate, and is worded as one.
  const saved = new Map<string, number>(); if (proof) for (const [id, now] of proof) { const s = by.get(id); if (!s) continue; const seen = new Set([id]); for (let p = s.p ? by.get(s.p) : undefined; p && !seen.has(p.id); p = p.p ? by.get(p.p) : undefined) { seen.add(p.id); if (p.a <= s.a + 1 && p.a + p.d >= s.a + s.d - 1) saved.set(p.id, (saved.get(p.id) ?? 0) + Math.max(0, s.d - now)); } }
  const planes: { key: string; name: string; note: string }[] = []; const has = (k: string): boolean => [...aggs.values()].some((a) => a.plane === k), renders = t.spans.filter((s) => s.k === 'render');
  if (root && planeOf(root) === 'page') planes.push({ key: 'page', name: 'Page', note: '' });
  if (renders.length) planes.push({ key: 'comp', name: 'Components', note: plural(renderCount(renders), 'render') });
  if (has('code')) planes.push({ key: 'code', name: 'Browser code', note: '' }); if (has('srv')) planes.push({ key: 'srv', name: 'Server', note: '' });
  if (has('db')) planes.push({ key: 'db', name: 'Database', note: plural(t.spans.filter((s) => s.k === 'db').length, 'query').replace('querys', 'queries') });
  const pi = (k: string): number => planes.findIndex((p) => p.key === k);
  const hotSpans = new Set(t.findings.filter((f) => ['slow-query', 'n-plus-one', 'long-function'].includes(f.rule)).slice(0, 2).flatMap((f) => f.spans));
  const worst = [...aggs.values()].filter((a) => !a.spans[0].k.match(/fetch|request/)).sort((a, b) => b.self - a.self)[0]; const compSelf = new Map<string, number>(); for (const s of renders) compSelf.set(s.n, (compSelf.get(s.n) ?? 0) + (t.self[s.id] ?? 0));
  // Amber means time spent, so code and components are measured against the same longest piece of work.
  const maxSelf = Math.max(1, ...compSelf.values(), proof ? Math.max(...t.spans.map((s) => /fetch|request|route/.test(s.k) ? 0 : t.self[s.id] ?? 0)) : worst?.self ?? 1), rank = new Set([...aggs.values()].sort((a, b) => b.self - a.self).slice(0, names));
  /** A function that calls itself has already counted the inner call's time in the outer one. */
  const nested = (a: Agg, s: Span): boolean => { let p = s.p ? by.get(s.p) : undefined; for (let i = 0; p && i < 400; i++) { if (aggOf.get(p.id) === a) return true; p = p.p ? by.get(p.p) : undefined; } return false; };
  const time = (l: Span[]): [number, number][] => l.map((s) => [s.a - t0, s.a - t0 + s.d]);
  for (const k of ['code', 'srv', 'db']) {
    const p = pi(k); if (p < 0) continue; const all = [...aggs.values()].filter((a) => a.plane === k), roots = all.filter((a) => !a.parent), flat: [Agg, number][] = []; const walk = (a: Agg, d: number): void => { flat.push([a, d]); a.kids.sort((x, y) => x.order - y.order).forEach((c) => walk(c, d + 1)); }; roots.forEach((r) => walk(r, 0));
    // Progressive disclosure: keep the 24 blocks that matter most (time, then breadth), plus their ancestors.
    const keep = new Set<Agg>(); for (const a of [...all].sort((x, y) => Number(y.spans.some((s) => hotSpans.has(s.id) || s.e)) - Number(x.spans.some((s) => hotSpans.has(s.id) || s.e)) || y.self - x.self).slice(0, 24)) for (let c: Agg | null = a; c; c = c.parent) keep.add(c);
    const list = flat.filter(([a]) => keep.has(a)), depth = Math.max(1, ...list.map(([, d]) => d)), n = list.length; if (n < flat.length) planes[p].note = `${flat.length - n} small calls hidden`;
    const mx = W * 0.4, my = H * 0.1, step = Math.min(H * (k === 'db' ? 0.19 : 0.13), (H - my * 2) / Math.max(1, n)), bw = W * (k === 'db' ? 0.24 : 0.13), bh = Math.min(H * 0.08, step * 0.7), oy = my + Math.max(0, (H - my * 2 - step * n) * 0.35), dx = Math.min(W * 0.13, (W * 0.8 - mx) / depth);
    list.forEach(([a, d], i) => { const hot = a.spans.some((s) => hotSpans.has(s.id)), bad = a.spans.some((s) => s.e), f = a.spans.reduce((x, s) => nested(a, s) ? x : x + (proof?.get(s.id) ?? Math.max(0, s.d - (saved.get(s.id) ?? 0))), 0), waits = /fetch|request/.test(a.spans[0].k);
      items.push({ id: a.id, plane: p, x: k === 'db' ? W * 0.5 + (i % 2) * W * 0.06 : mx + d * dx, y: oy + i * step, w: bw, h: k === 'db' ? Math.min(H * 0.13, bh * 1.8) : bh, label: a.spans[0].k === 'route' ? 'Route handler' : a.label, sub: a.spans[0].k === 'state' ? '' : `${a.spans.length > 1 ? `×${a.spans.length}  ` : ''}${a.spans.some((s) => (saved.get(s.id) ?? 0) > 0.5) ? 'about ' : ''}${ms(f)}`, tone: 'observed', hot, bad, rise: a.spans[0].k === 'fetch' || a.spans[0].k === 'request' ? 6 : 6 + Math.sqrt(a.self / maxSelf) * W * 0.085 * (a.self > 1 ? 1 : 0.2), share: waits ? 0 : a.self / maxSelf * Math.min(1, a.self / 8), quiet: !hot && !bad && k !== 'db' && !rank.has(a), prio: a.self * 10 + 100 - d, times: time(a.spans), site: a.site, span: a.spans.reduce((x, s) => s.d > x.d ? s : x).id, count: a.spans.length }); });
  }
  if (pi('comp') >= 0) {
    const loud = names > 5 ? 3 : 0; let shown = 0; const g = new Map<string, Span[]>(); for (const s of renders) { const r = s.q?.rect as number[] | undefined; if (!r || r[2] < 1 || r[1] > H || r[1] + r[3] < 0) continue; const k = `${s.s ?? s.n}|${r[0]}|${r[1]}`; (g.get(k) ?? g.set(k, []).get(k)!).push(s); } const total = new Map<string, number>(); for (const s of renders) total.set(s.n, (total.get(s.n) ?? 0) + renderCount([s])); const named = new Set<string>();
    for (const [k, l] of [...g].sort(([, a], [, b]) => (total.get(b[0].n) ?? 0) - (total.get(a[0].n) ?? 0))) { const s = l[l.length - 1], r = s.q!.rect as number[], x = Math.max(0, r[0]), y = Math.max(0, r[1]), first = !named.has(s.n); named.add(s.n); if (first) shown++;
      items.push({ id: `comp:${k}`, plane: pi('comp'), x, y, w: Math.min(W, r[0] + r[2]) - x, h: Math.min(H, r[1] + r[3]) - y, label: s.n, bad: l.some((x) => x.e), share: compSelf.get(s.n)! / maxSelf * Math.min(1, compSelf.get(s.n)! / 16), sub: s.e ? 'crashed' : [total.get(s.n)! > 1 && `×${total.get(s.n)!.toLocaleString('en-US')}`, compSelf.get(s.n)! >= 5 && ms(compSelf.get(s.n)!)].filter(Boolean).join('  '), tone: 'observed', box: true, quiet: shown > loud && !s.e, prio: s.e ? 900 : first ? 50 + Math.min(40, r[2] * r[3] / 9000) : -1e7, times: time(l), site: s.s, span: s.id, count: l.length }); }
  }
  if (pi('page') >= 0) { const r = root.q?.rect as number[] | undefined; for (const i of items.filter((x) => x.box)) items.push({ ...i, id: `page:${i.id}`, plane: 0, prio: -1e7, label: i.label, tone: 'inferred', times: undefined, rise: 0, share: undefined, bad: false }); items.push({ id: 'page', plane: 0, x: r?.[0] ?? W * 0.4, y: r?.[1] ?? H * 0.45, w: r?.[2] ?? W * 0.2, h: r?.[3] ?? H * 0.08, label: root.n, tone: 'observed', prio: 1000, times: [[0, Math.max(root.d, t.dur * 0.004)]], span: root.id, site: (root.q?.element as string) ?? undefined, rise: 4 }); }
  const ids = new Set(items.map((i) => i.id)), wire = (from: string, to: string, at: number, back?: number): void => { if (from === to || !ids.has(from) || !ids.has(to)) return; const k = `${from}>${to}`, w = wires.get(k) ?? wires.set(k, { from, to, at: [], back: [], evidence: 'observed' }).get(k)!; if (w.at!.length < 30) { w.at!.push(at); if (back !== undefined) w.back!.push(back); } };
  for (const s of t.spans) {
    if (s.k === 'commit') { const src = s.p && aggOf.get(s.p)?.id || (s.p === root?.id ? 'page' : ''); for (const r of t.spans) if (r.p === s.id && r.k === 'render' && (r.q?.reason === 'state' || r.q?.reason === 'mount')) { const rr = r.q?.rect as number[]; if (rr) { const c = `comp:${r.s ?? r.n}|${rr[0]}|${rr[1]}`; if (src !== 'page') wire(src, c, s.a - t0); } } continue; }
    const a = aggOf.get(s.id); if (!a) continue; let ps = up(s); while (ps && planeOf(ps) !== 'page' && !ids.has(aggOf.get(ps.id)?.id ?? '')) ps = up(ps); const from = ps ? planeOf(ps) === 'page' ? 'page' : aggOf.get(ps.id)?.id : undefined; if (from) wire(from, a.id, s.a - t0, ['fetch', 'request', 'db', 'route'].includes(s.k) ? s.a - t0 + s.d : undefined);
  }
  // Follow the calls back from the slowest step to the action that caused it.
  if (worst && worst.self >= 4) { let at = worst.id; for (let i = 0; i < 30 && at !== 'page'; i++) { const w = [...wires.values()].find((x) => x.to === at && !x.main); if (!w) break; w.main = true; at = w.from; } }
  return { planes: planes.map((p) => ({ name: p.name, note: p.note, page: p.key === 'page' })), items, wires: [...wires.values()], W, H, clickRect: root?.q?.rect as number[] | undefined };
}

type Box = { x: number; y: number; w: number; h: number };
/** Squarified treemap: area = amount of code, position = where it lives. Stable, and it cannot become a hairball. */
export function treemap<T>(l: { v: number; d: T }[], b: Box): [T, Box][] {
  const out: [T, Box][] = []; let q = [...l].sort((x, y) => y.v - x.v); let { x, y, w, h } = b; let left = q.reduce((a, i) => a + i.v, 0);
  while (q.length && left > 0) { const short = Math.min(w, h), scale = w * h / left; let row: typeof q = [], sum = 0, worst = Infinity;
    for (const i of q) { const s = (sum + i.v) * scale, side = s / short, r = Math.max(...[...row, i].map((k) => { const e = k.v * scale / side; return Math.max(e / side, side / e); })); if (r > worst) break; worst = r; row.push(i); sum += i.v; }
    const side = sum * scale / short; let o = 0; for (const i of row) { const e = i.v * scale / side; out.push([i.d, w >= h ? { x, y: y + o, w: side, h: e } : { x: x + o, y, w: e, h: side }]); o += e; } if (w >= h) { x += side; w -= side; } else { y += side; h -= side; } q = q.slice(row.length); left -= sum; row = []; }
  return out;
}
const PLANES: [string, string, (n: GraphNode) => boolean][] = [['ui', 'Components and hooks', (n) => n.layer === 'ui'], ['client', 'Browser code', (n) => n.layer === 'client'], ['shared', 'Shared code', (n) => n.layer === 'shared'], ['srv', 'Server', (n) => n.layer === 'server'], ['db', 'Database', (n) => n.layer === 'data']];
export function systemScene(g: Graph, withTests = false): SceneData {
  const W = 1280, H = 800, items: Item[] = [], planes: SceneData['planes'] = [], top = Math.log1p(Math.max(1, ...g.nodes.map((n) => n.seen))), glow = (n: GraphNode): number => Math.log1p(n.seen) / top, defs = withTests ? [...PLANES, ['test', 'Tests', (n: GraphNode) => n.layer === 'test'] as typeof PLANES[number]] : PLANES;
  for (const [, name, test] of defs) {
    const nodes = g.nodes.filter(test); if (!nodes.length) continue; const p = planes.length, ran = nodes.filter((n) => n.seen).length; planes.push({ name, note: `${ran.toLocaleString('en-US')} of ${nodes.length.toLocaleString('en-US')} ran` });
    const byFile = new Map<string, GraphNode[]>(); for (const n of nodes) { const f = n.file ?? n.id; (byFile.get(f) ?? byFile.set(f, []).get(f)!).push(n); }
    let groups = [...byFile].map(([k, l]) => ({ k, l })); if (groups.length > 40) { const m = new Map<string, GraphNode[]>(); for (const { k, l } of groups) { const d = k.split('/').slice(0, groups.length > 400 ? 3 : 4).join('/'); (m.get(d) ?? m.set(d, []).get(d)!).push(...l); } groups = [...m].map(([k, l]) => ({ k, l })); }
    for (const [gr, b] of treemap(groups.map((x) => ({ v: x.l.reduce((a, n) => a + weight(n), 0), d: x })), { x: 26, y: 26, w: W - 52, h: H - 52 })) {
      const table = gr.l[0].kind === 'table', gid = `file:${p}:${gr.k}`, pad = Math.min(5, b.w * 0.04, b.h * 0.04); const inner = { x: b.x + pad * 2, y: b.y + Math.min(38, b.h * 0.24), w: b.w - pad * 4, h: b.h - Math.min(38, b.h * 0.24) - pad * 2 };
      if (table) { const n = gr.l[0]; items.push({ id: n.id, plane: p, x: b.x + pad, y: b.y + pad, w: b.w - pad * 2, h: Math.min(b.h - pad * 2, 120), label: n.label, sub: n.seen ? `seen ${n.seen}×` : '', tone: n.seen ? 'observed' : 'inferred', prio: 50, site: n.id, glow: glow(n) }); continue; }
      items.push({ id: gid, plane: p, x: b.x + pad, y: b.y + pad, w: b.w - pad * 2, h: b.h - pad * 2, label: gr.k.split('/').slice(-2).join('/'), tone: gr.l.some((n) => n.seen) ? 'observed' : 'inferred', group: true, prio: 1000 + b.w * b.h / 1000 });
      for (const [n, c] of treemap(gr.l.map((d) => ({ v: weight(d), d })), inner)) items.push({ id: n.id, plane: p, x: c.x + 1.5, y: c.y + 1.5, w: Math.max(1, c.w - 3), h: Math.max(1, c.h - 3), label: n.label, sub: n.seen ? `×${n.seen}` : '', tone: n.seen ? 'observed' : 'inferred', parent: gid, prio: 10 + n.seen, site: n.id, glow: glow(n) });
    }
  }
  return { planes, items, wires: g.edges.map((e) => ({ from: e.from, to: e.to, evidence: e.evidence === 'observed' ? 'observed' as const : e.evidence === 'heuristic' ? 'heuristic' as const : 'static' as const })), W, H };
}
const weight = (n: GraphNode): number => Math.sqrt(Math.max(3, (n.endLine ?? 1) - (n.line ?? 1) + 1)) + 1.2;
