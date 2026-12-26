import type { Finding, Gap, Notice, Span, Trace, TraceSummary } from '../shared/types.js';

export interface RawTrace { id: string; spans: Map<string, Span>; notices: Notice[]; hashes: Record<string, string>; dropped: number; first: number }
const ROOTS = new Set(['interaction', 'load', 'request']);
export const layerOf = (s: Span): string => s.k === 'db' ? 'data' : s.o === 'server' ? 'server' : s.k === 'fetch' ? 'network' : s.k === 'interaction' || s.k === 'load' ? 'page' : 'ui';

/** Turn whatever arrived into a trace, naming every hole instead of papering over it. */
export function assemble(raw: RawTrace, live: boolean): Trace {
  const spans = [...raw.spans.values()].map((s) => ({ ...s, q: s.q && { ...s.q } })).sort((a, b) => a.a - b.a || b.d - a.d);
  const by = new Map(spans.map((s) => [s.id, s])), gaps: Gap[] = [], kids = childMap(spans);
  // One machine, two clocks: only correct a server span that provably escapes its client span.
  for (const f of spans) if (f.k === 'fetch' && f.d > 0) for (const c of kids.get(f.id) ?? []) if (c.k === 'request') {
    const off = c.a < f.a - 0.5 ? f.a - c.a : c.a + c.d > f.a + f.d + 0.5 && c.d <= f.d ? f.a + f.d - (c.a + c.d) : 0;
    if (Math.abs(off) > 0.5) shift(c, off, kids);
  }
  const root = spans.find((s) => ROOTS.has(s.k) && !s.p) ?? spans.find((s) => ROOTS.has(s.k)) ?? spans[0];
  if (!live) {
    const host = raw.notices.find((n) => n.type === 'bundler')?.msg;
    const orphans = spans.filter((s) => s.p && !by.has(s.p));
    if (orphans.length) gaps.push({ kind: 'missing-parent', span: orphans[0].id, msg: `${orphans.length} span${orphans.length > 1 ? 's' : ''} arrived without the parent that called ${orphans.length > 1 ? 'them' : 'it'}. The caller was still running, or its process exited first.` });
    for (const f of spans) if (f.k === 'fetch' && !f.e && f.q?.status !== undefined && !(kids.get(f.id) ?? []).some((c) => c.k === 'request'))
      gaps.push({ kind: 'backend-not-observed', span: f.id, msg: host ? `${f.n} was answered inside ${host}'s own process, which X-RAY does not record. Run that API as its own server to see inside.` : `${f.n} got a ${f.q.status} response, but no instrumented server handled it. Start that server under xray to see inside.` });
  }
  // A long recording can cap hundreds of functions. One sentence says so better than hundreds.
  const capped = new Map<string, number>(); for (const n of raw.notices) if (n.type === 'truncated' && n.site) capped.set(n.site, (capped.get(n.site) ?? 0) + (n.count ?? 0));
  if (capped.size > 3) { const top = [...capped].sort((a, b) => b[1] - a[1]), num = (v: number): string => v.toLocaleString('en-US'); gaps.push({ kind: 'truncated', msg: `${num(top.reduce((a, x) => a + x[1], 0))} more calls, in ${num(top.length)} functions, were counted but not recorded one by one. The most were in ${top[0][0]}, with ${num(top[0][1])}.` }); }
  for (const n of raw.notices) if (n.type !== 'bundler') if (n.type !== 'truncated' || !n.site || capped.size <= 3) gaps.push({ kind: n.type === 'truncated' ? 'truncated' : n.type === 'lost' ? 'lost' : 'unsupported', msg: `${n.site ? n.site + ': ' : ''}${n.msg}` });
  if (raw.dropped) gaps.push({ kind: 'lost', msg: `${raw.dropped.toLocaleString('en-US')} ${raw.dropped === 1 ? 'step is' : 'steps are'} missing. The recording was full, or X-RAY could not be reached.` });
  const t0 = root?.a ?? raw.first, end = spans.reduce((m, s) => Math.max(m, s.a + Math.max(0, s.d)), t0);
  const failed = spans.some((s) => s.e || Number(s.q?.status) >= 400);
  return { id: raw.id, name: root?.n ?? 'Unknown action', started: t0, dur: end - t0, status: failed ? 'error' : 'ok', live, spans, gaps, hashes: raw.hashes };
}
function shift(s: Span, by: number, kids: Map<string, Span[]>): void { s.a += by; (s.q ??= {}).clockAdjustedMs = Math.round(by * 100) / 100; for (const c of kids.get(s.id) ?? []) if (c.o === 'server') shift(c, by, kids); }
export function childMap(spans: Span[]): Map<string, Span[]> { const m = new Map<string, Span[]>(); for (const s of spans) if (s.p) { const l = m.get(s.p); if (l) l.push(s); else m.set(s.p, [s]); } return m; }

/** A recorded render can stand for more just like it, in the same update and with the same cause. */
export const renders = (l: Span[]): number => l.reduce((a, s) => a + (s.q?.reason === 'crash' ? 0 : 1) + Number(s.q?.same ?? 0), 0);
const renderMs = (s: Span): number => Number(s.q?.selfMs ?? 0) + Number(s.q?.sameMs ?? 0);
/** Own time = a span's duration minus every moment in which any descendant was running. Descendants count even when they
 *  outlive their direct parent: a function that returns a promise ends at once, but the request it started keeps going. */
export function selfTimes(spans: Span[]): Map<string, number> {
  type Iv = [number, number]; const kids = childMap(spans), out = new Map<string, number>(), cover = new Map<string, Iv[]>(), ids = new Set(spans.map((s) => s.id));
  const merge = (l: Iv[]): Iv[] => { l.sort((a, b) => a[0] - b[0]); const r: Iv[] = []; for (const [a, b] of l) { const e = r[r.length - 1]; if (e && a <= e[1]) e[1] = Math.max(e[1], b); else r.push([a, b]); } return r; };
  const finish = (s: Span): void => { const c = merge((kids.get(s.id) ?? []).flatMap((k) => [...(cover.get(k.id) ?? []), ...(k.d > 0 ? [[k.a, k.a + k.d] as Iv] : [])])); cover.set(s.id, c); const end = s.a + Math.max(0, s.d); let t = 0; for (const [a, b] of c) t += Math.max(0, Math.min(b, end) - Math.max(a, s.a)); out.set(s.id, s.k === 'render' && s.q?.selfMs !== undefined ? renderMs(s) : Math.max(0, s.d - t)); }; // renders are all listed under their update, so only React knows which part of the time was their own
  const seen = new Set<string>(); const visit = (r: Span): void => { const st: [Span, boolean][] = [[r, false]]; while (st.length) { const [s, done] = st.pop()!; if (done) { finish(s); continue; } if (seen.has(s.id)) continue; seen.add(s.id); st.push([s, true]); for (const k of kids.get(s.id) ?? []) st.push([k, false]); } };
  for (const s of spans) if (!s.p || !ids.has(s.p)) visit(s); for (const s of spans) if (!seen.has(s.id)) visit(s); return out;
}
export const ancestor = (s: Span, by: Map<string, Span>, test: (x: Span) => boolean): Span | undefined => { let c: Span | undefined = s; for (let i = 0; c && i < 500; i++) { if (test(c)) return c; c = c.p ? by.get(c.p) : undefined; } return undefined; };
export const siteOfSpan = (s: Span | undefined, by: Map<string, Span>): string | undefined => { for (let i = 0; s && i < 500; i++) { if (s.s) return s.s; s = s.p ? by.get(s.p) : undefined; } return undefined; };

const ms = (n: number): string => n >= 100 ? `${Math.round(n)} ms` : `${n.toFixed(1)} ms`;
const sum = (l: Span[]): number => l.reduce((a, s) => a + s.d, 0);
/** Group the statement's columns compared in WHERE/ON for a scanned table, to propose (not promise) an index. */
function indexHint(sql: string, table: string): { table: string; cols: string[] } | null {
  const alias = new RegExp(`\\b${table}\\s+(?:as\\s+)?(\\w+)`, 'i').exec(sql)?.[1];
  const a = alias && !/^(where|on|join|inner|left|order|group|limit|set)$/i.test(alias) ? alias : table;
  const where = /\b(?:where|on)\b([\s\S]*)/i.exec(sql)?.[1]; if (!where) return null;
  const cols = [...where.matchAll(/(?:(\w+)\.)?(\w+)\s*(?:=|>=?|<=?|\bin\b|\blike\b)/gi)].filter((m) => !m[1] || m[1] === a || m[1] === table).map((m) => m[2]).filter((c) => !/^\d|^(and|or|not|where|on)$/i.test(c));
  return cols[0] ? { table, cols: [cols[0]] } : null;
}

export function findProblems(t: Trace): Finding[] {
  const out: Finding[] = [], by = new Map(t.spans.map((s) => [s.id, s])), self = selfTimes(t.spans);
  const add = (f: Omit<Finding, 'id'>): void => { out.push({ ...f, id: `${f.rule}:${f.spans[0]}` }); };
  const group = (l: Span[], key: (s: Span) => string): Span[][] => { const m = new Map<string, Span[]>(); for (const s of l) { const k = key(s); (m.get(k) ?? m.set(k, []).get(k)!).push(s); } return [...m.values()]; };
  const db = t.spans.filter((s) => s.k === 'db');
  const nPlus = new Set<string>();
  for (const g of group(db.filter((s) => s.q?.op === 'SELECT'), (s) => `${ancestor(s, by, (x) => x.k === 'request')?.id}|${s.q?.sql}`)) if (g.length >= 5) {
    g.forEach((s) => nPlus.add(s.id));
    add({ rule: 'n-plus-one', severity: g.length >= 20 || sum(g) > 50 ? 'high' : 'medium', title: `The same query ran ${g.length} times in one request`, detail: `${g[0].q?.sql}\nTogether these took ${ms(sum(g))}.`, costMs: sum(g) - Math.max(...g.map((s) => s.d)), spans: g.map((s) => s.id), site: g[0].s, evidence: 'observed', fix: 'Fetch all the rows in one query, using IN (…) or a JOIN, then group them in memory.' });
  }
  for (const g of group(db.filter((s) => s.d >= 20 && !nPlus.has(s.id)), (s) => String(s.q?.sql))) {
    const s = g.reduce((a, b) => b.d > a.d ? b : a), plan = (s.q?.plan as string[] | undefined) ?? [];
    const scans = plan.map((p) => /^SCAN (?:TABLE )?(\w+)(?! USING)/.exec(p)?.[1]).filter(Boolean) as string[];
    const tables = (s.q?.tables as string[]) ?? [], sql = String(s.q?.sql);
    const real = scans.map((a) => tables.includes(a) ? a : new RegExp(`\\b(\\w+)\\s+(?:as\\s+)?${a}\\b`, 'i').exec(sql.replace(/^.*?\bfrom\b/i, ''))?.[1] ?? a);
    const hint = real.map((r) => indexHint(sql, r)).find(Boolean);
    add({ rule: 'slow-query', severity: s.d >= 100 ? 'high' : 'medium', title: real.length ? `Query reads every row of ${real.join(' and ')}` : 'Slow database query', detail: `${sql}\nTook ${ms(s.d)}${s.q?.rows !== undefined ? ` and returned ${s.q.rows} row${s.q.rows === 1 ? '' : 's'}` : ''}.${plan.length ? `\nQuery plan: ${plan.join('; ')}` : ''}`, costMs: sum(g), spans: g.map((x) => x.id), site: s.s, evidence: 'observed', fix: hint ? `An index would probably avoid the full scan: CREATE INDEX idx_${hint.table}_${hint.cols.join('_')} ON ${hint.table}(${hint.cols.join(', ')});` : undefined, index: hint ?? undefined });
  }
  const net = t.spans.filter((s) => s.k === 'fetch' && s.o === 'browser');
  for (const g of group(net.filter((s) => s.q?.method === 'GET'), (s) => String(s.q?.key ?? s.id))) if (g.length > 1)
    add({ rule: 'duplicate-request', severity: 'medium', title: `${g[0].n} was requested ${g.length} times`, detail: `Same method and same full URL within one action. The repeats spent ${ms(sum(g.slice(1)))} in flight.`, costMs: sum(g.slice(1)), spans: g.map((s) => s.id), site: siteOfSpan(g[1], by), evidence: 'observed', fix: 'Share the first result: lift the fetch to a common parent, or cache it by URL.' });
  for (const g of group(net.filter((s) => s.q?.method === 'GET' && !s.e), (s) => s.p ?? '')) {
    const l = [...g].sort((a, b) => a.a - b.a); const seq = l.filter((s, i) => i > 0 && s.a >= l[i - 1].a + l[i - 1].d - 0.5);
    if (seq.length && seq.length === l.length - 1) add({ rule: 'request-waterfall', severity: sum(l) > 200 ? 'medium' : 'low', title: `${l.length} requests ran one after another`, detail: `${l.map((s) => s.n).join(', then ')}. Each waited for the previous one. X-RAY cannot tell whether a later request needs an earlier response, so check before changing it.`, costMs: sum(l) - Math.max(...l.map((s) => s.d)), spans: l.map((s) => s.id), site: siteOfSpan(l[0], by), evidence: 'heuristic', fix: 'If they are independent, start them together with Promise.all.' });
  }
  for (const s of t.spans) if (!['db', 'fetch', 'interaction', 'load', 'paint', 'commit', 'render', 'state', 'request'].includes(s.k) && !(s.q as any)?.async) {
    const own = self.get(s.id)!; if (own >= 50) add({ rule: 'long-function', severity: own >= 150 ? 'high' : 'medium', title: s.q?.unseen ? `${s.n} and the small calls inside it took ${ms(own)}` : `${s.n} spent ${ms(own)} on its own work`, detail: s.q?.unseen ? `It made ${Number(s.q.unseen).toLocaleString('en-US')} calls that were counted but not recorded, so this time cannot be split between them.` : `That is time not explained by any recorded call it made. It can include waiting on timers or uninstrumented code.`, costMs: own, spans: [s.id], site: s.s, evidence: 'observed' });
  }
  const wasted = t.spans.filter((s) => s.k === 'render' && s.q?.reason === 'parent');
  for (const g of group(wasted, (s) => s.s ?? s.n)) { const cost = g.reduce((a, s) => a + renderMs(s), 0), count = renders(g); if (count < 5 || count < 40 && cost < 1) continue; add({ rule: 'wasted-renders', severity: cost > 16 ? 'high' : 'low', title: `${g[0].n} re-rendered ${count.toLocaleString('en-US')} times with nothing changed`, detail: `Its props, state and context were all identical. It rendered only because its parent did. Render time: ${ms(cost)} (React development build).`, costMs: cost, spans: g.map((s) => s.id), site: g[0].s, evidence: 'observed', fix: `Wrap ${g[0].n} in memo(), or move the changing state closer to where it is used.` }); }
  const twin = / \(new function, same code\)$/, unstable = t.spans.filter((s) => s.k === 'render' && s.q?.reason === 'props' && (s.q.changed as string[])?.every((c) => twin.test(c)));
  for (const g of group(unstable, (s) => s.s ?? s.n)) { const cost = g.reduce((a, s) => a + renderMs(s), 0), count = renders(g); if (count < 5) continue; const props = [...new Set(g.flatMap((s) => s.q!.changed as string[]))].map((c) => c.replace(twin, '').slice(5)).join(', '); add({ rule: 'unstable-props', severity: cost > 16 ? 'high' : 'low', title: `${g[0].n} re-rendered ${count.toLocaleString('en-US')} times because ${props} is a new function each time`, detail: `The function has the same source code on every render, only a new identity. A closure can still capture different values, so check before you memoize it. Render time: ${ms(cost)}.`, costMs: cost, spans: g.map((s) => s.id), site: g[0].s, evidence: 'observed', fix: g[0].q?.memo ? `Wrap ${props} in useCallback. ${g[0].n} is already in memo(), which only helps when its props stay the same.` : `Wrap ${props} in useCallback and ${g[0].n} in memo().` }); }
  for (const s of t.spans) if (s.k === 'commit' && Number(s.q?.renderMs) >= 16) add({ rule: 'slow-commit', severity: Number(s.q!.renderMs) >= 50 ? 'high' : 'medium', title: `One UI update took ${ms(Number(s.q!.renderMs))} to render`, detail: `${Number(s.q!.rendered).toLocaleString('en-US')} ${s.q!.rendered === 1 ? 'component' : 'components'} rendered. A 60 Hz frame allows 16.7 ms. Development builds of React are slower than production.`, costMs: Number(s.q!.renderMs) - 16, spans: [s.id], site: undefined, evidence: 'observed' });
  for (const s of t.spans) if (s.e && !['interaction', 'load'].includes(s.k) && !(t.spans.some((c) => c.p === s.id && c.e === s.e))) add({ rule: 'error', severity: 'high', title: s.k === 'render' ? `${s.n} crashed while rendering` : `${s.n} failed`, detail: s.e, costMs: 0, spans: [s.id], site: siteOfSpan(s, by), evidence: 'observed' });
  // A server X-RAY watched explains its own failure. For any other, the status is all there is.
  for (const s of t.spans) if (s.k === 'fetch' && !s.e && Number(s.q?.status) >= 400 && !t.spans.some((c) => c.p === s.id && c.k === 'request' && (c.e || t.spans.some((x) => x.e && ancestor(x, by, (y) => y.id === c.id))))) add({ rule: 'error', severity: Number(s.q!.status) >= 500 ? 'high' : 'medium', title: `${s.n} returned ${s.q!.status}`, detail: Number(s.q!.status) >= 500 ? 'The server failed to answer this request.' : 'The server refused this request. That can be intended, for example when someone is not signed in.', costMs: 0, spans: [s.id], site: siteOfSpan(s, by), evidence: 'observed' });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.costMs - a.costMs);
}
export function summarize(t: Trace): TraceSummary {
  return { id: t.id, name: t.name, started: t.started, dur: t.dur, status: t.status, live: t.live, spanCount: t.spans.length, gapCount: t.gaps.length, findings: findProblems(t).length, queries: t.spans.filter((s) => s.k === 'db').length, layers: [...new Set(t.spans.map(layerOf))] };
}
/** Compare two recordings of the same action, matched by code location. */
export function diffTraces(a: Trace, b: Trace): { site: string; name: string; before: number; after: number; callsBefore: number; callsAfter: number }[] {
  const roll = (t: Trace): Map<string, { name: string; ms: number; n: number }> => { const m = new Map(), self = selfTimes(t.spans); for (const s of t.spans) { const k = s.k === 'db' ? `db|${s.q?.sql}` : s.s?.replace(/:\d+:\d+$/, '') + '|' + s.n; const e = m.get(k) ?? { name: s.n, ms: 0, n: 0 }; e.ms += self.get(s.id)!; e.n++; m.set(k, e); } return m; };
  const x = roll(a), y = roll(b); return [...new Set([...x.keys(), ...y.keys()])].map((k) => ({ site: k, name: (x.get(k) ?? y.get(k))!.name, before: x.get(k)?.ms ?? 0, after: y.get(k)?.ms ?? 0, callsBefore: x.get(k)?.n ?? 0, callsAfter: y.get(k)?.n ?? 0 })).sort((p, q) => Math.abs(q.after - q.before) - Math.abs(p.after - p.before));
}
