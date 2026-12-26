/** Browser runtime. Bundled into one classic script that runs before any application module. */
import type { IngestBatch, Notice, Patch, Span, SpanKind } from '../shared/types.js';
import { cleanUrl, preview, scrub } from '../shared/redact.js';
import { budgetNotices, createProbes, errText, newBudget, newTraceId, traceparent, type Budget, type Ctx, type Frame } from '../runtime/core.js';

export interface CompInfo { name: string; site?: string }
interface StateRec { name: string; site: string; set: (...a: any[]) => any; value: unknown; /** sets that no finished update has shown yet */ pending: Span[]; /** useActionState also returns whether its action is still running */ busy?: boolean }

const script = document.currentScript as HTMLScriptElement;
export const CFG = { origin: new URL(script.src).origin, token: new URL(script.src).searchParams.get('k') ?? '', propagate: (new URL(script.src).searchParams.get('to') ?? '').split(',').filter(Boolean), values: new URL(script.src).searchParams.get('values') === '1' };
export const comps = new WeakMap<object, CompInfo>();
export const states = new WeakMap<Function, StateRec>();
export const onTrace: ((t: string, name: string) => void)[] = [];
let muted = false; export const setMuted = (m: boolean): void => { muted = m; };

export function reactFiber(el: Element): any { for (const k in el) if (k.startsWith('__reactFiber$')) return (el as any)[k]; return null; }
export function compOf(type: any): CompInfo | null {
  for (let t = type, i = 0; t && i < 4; i++) { const h = (typeof t === 'object' || typeof t === 'function') && comps.get(t); if (h) return h; if (typeof t === 'function') return { name: t.displayName || t.name || 'Anonymous' }; t = t.type ?? t.render; }
  return null;
}
export function labelOf(el: Element | null): string {
  const b = el?.closest?.('button,a,[role=button],label,summary,input,select,textarea,form') ?? el; if (!b) return 'page';
  const inp = b as HTMLInputElement; const isField = /^(INPUT|SELECT|TEXTAREA)$/.test(b.tagName);
  const s = b.getAttribute('aria-label') || (isField ? inp.name || inp.placeholder || inp.type : b.tagName === 'FORM' ? b.getAttribute('name') || 'form' : (b.textContent ?? '').trim().replace(/\s+/g, ' ')) || b.tagName.toLowerCase();
  return scrub(s, 40);
}
const box = (r: DOMRect): number[] => [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10);
const fnv = (s: string): string => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); return (h >>> 0).toString(36); };

export function installRuntime(): void {
  const w = window as any; if (w.__XRAY__) return;
  const now = (): number => performance.timeOrigin + performance.now();
  const mode = CFG.values ? 'values' : 'shape';
  let cur: Ctx | null = null, spans: Span[] = [], patches: Patch[] = [], notices: Notice[] = [], timer = 0, dropped: Record<string, number> = {}; const MAX_WAITING = 60_000, PART = 8000;
  const raw = { fetch: w.fetch.bind(w) as typeof fetch, setTimeout: w.setTimeout.bind(w) as typeof setTimeout, then: Promise.prototype.then };

  const lose = (l: Span[]): void => { for (const s of l) dropped[s.t] = (dropped[s.t] ?? 0) + 1; };
  // Browsers cap keepalive requests at 64 KB in flight, so only the last flush of a closing page uses it.
  const post = (b: IngestBatch, last: boolean, tries = 0): void => { const text = JSON.stringify(b); raw.then.call(raw.fetch(CFG.origin + '/ingest', { method: 'POST', body: text, headers: { 'content-type': 'text/plain' }, keepalive: last && text.length < 60_000 }), undefined, () => { if (tries < 3) raw.setTimeout(() => post(b, false, tries + 1), 250 * 2 ** tries); else lose(b.spans ?? []); }); };
  const flush = (last = false): void => {
    timer = 0; if (!spans.length && !patches.length && !notices.length && !Object.keys(dropped).length) return;
    const rest = spans.length > PART ? spans.splice(PART) : [], b: IngestBatch = { token: CFG.token, from: 'browser', spans, patches, notices, dropped }; spans = rest; patches = []; notices = []; dropped = {}; post(b, last); if (rest.length) { if (last) flush(true); else schedule(); }
  };
  const schedule = (): void => { if (!timer) timer = raw.setTimeout(() => flush(), 40) as unknown as number; };
  const push = (s: Span): void => { if (spans.length >= MAX_WAITING && s.p) { lose([s]); schedule(); return; } spans.push(s); schedule(); };
  addEventListener('pagehide', () => flush(true));

  // ── roots: a trace begins when application code runs because of a real DOM event ──
  const roots = new WeakMap<Event, { ctx: Ctx; span: Span }>(), budgets = new Map<string, Budget>();
  const EVENTS = new Set(['click', 'submit', 'change', 'input', 'keydown', 'dblclick', 'drop']);
  const VERB: Record<string, string> = { click: 'Click', submit: 'Submit', change: 'Change', input: 'Type in', keydown: 'Press key in', dblclick: 'Double-click', drop: 'Drop on' };
  const watch = (t: string, b: Budget): void => { budgets.set(t, b); raw.setTimeout(() => { notices.push(...budgetNotices(t, b)); budgets.delete(t); if (notices.length) schedule(); }, 4000); };
  function fromEvent(): Ctx | null {
    const ev = w.event as Event | undefined; if (!ev || !EVENTS.has(ev.type) || muted) return null;
    const hit = roots.get(ev); if (hit) return hit.ctx;
    const el = ((ev as SubmitEvent).submitter ?? ev.target) as Element | null, b = newBudget(), t = newTraceId(), tagged = el?.closest?.('[data-xr]');
    const span: Span = { id: t.slice(0, 16), t, k: 'interaction', n: `${VERB[ev.type]} ${labelOf(el)}`, a: performance.timeOrigin + ev.timeStamp, d: 0, o: 'browser', q: { event: ev.type, element: tagged?.getAttribute('data-xr') ?? undefined, tag: el?.tagName?.toLowerCase(), viewport: [innerWidth, innerHeight], rect: el?.getBoundingClientRect ? box(el.getBoundingClientRect()) : undefined } };
    if (ev instanceof MouseEvent && ev.clientX + ev.clientY > 0) span.q!.point = [ev.clientX, ev.clientY];
    span.d = Math.max(0, now() - span.a); (span.q as any).inputDelayMs = Math.round(span.d * 10) / 10;
    const ctx: Ctx = { t, s: span.id, b }; roots.set(ev, { ctx, span }); watch(t, b); push(span);
    for (const f of onTrace) f(t, span.n); return ctx;
  }

  let load: Ctx | null = null, lastCommit: Ctx | null = null, rendering = 0;
  const base = createProbes({ get: () => cur, set: (c) => { cur = c; }, now, emit: push, origin: 'browser', adopt: () => rendering ? null : fromEvent() });
  const X = { ...base,
    e(site: string, kind: SpanKind, name: string): any {
      if (kind === 'component') { const f = { barrier: cur, site, name }; cur = null; rendering++; return f; } // rendering is React's work, not the caller's; commits record it
      if (kind === 'effect' && name === 'useEffect' && lastCommit) { const saved = cur; cur = lastCommit; const f = base.e(site, kind, name); if (f) f.prev = saved; else cur = saved; return f; }
      return base.e(site, kind, name);
    },
    x(f?: any): void { if (f && 'barrier' in f) { rendering--; cur = f.barrier; return; } base.x(f as Frame); },
    f(f: any, e: any): any {
      if (!f || !('barrier' in f)) return base.f(f, e);
      if (typeof e?.then !== 'function' && !/^Suspense Exception/.test(e?.message ?? '') && !/DetermineComponentFrameRoot/.test(e?.stack ?? '')) { const msg = errText(e); if (!crashed.some((c) => c.site === f.site && c.msg === msg)) crashed.push({ site: f.site, name: f.name, msg }); } // React retries, runs twice in strict mode, and calls components with nothing set up to build its own stack traces
      return e;
    },
    /** useState / useReducer: name each piece of state and record who sets it. */
    h(site: string, name: string, v: any): any {
      if (!Array.isArray(v) || typeof v[1] !== 'function') return v;
      const set = v[1]; let r = states.get(set);
      if (!r) {
        const rec: StateRec = { name, site, value: v[0], pending: [], set(a: any, ...more: any[]) {
          const c = cur ?? (rendering ? null : fromEvent()); if (!c || muted) return set(a, ...more);
          const s = base.start(c, 'state', `set ${name}`, site, { name, prev: preview(rec.value, mode), next: typeof a === 'function' ? '(computing)' : preview(a, mode) }); s.d = 0; push(s);
          if (typeof a === 'function' || rec.pending.length || !Object.is(a, rec.value)) { rec.pending.push(s); unshown.add(rec); }
          if (typeof a === 'function') { let once = false; return set((p: any) => { const n = a(p); if (!once) { once = true; patches.push({ id: s.id, t: s.t, q: { next: preview(n, mode) } }); schedule(); } return n; }, ...more); }
          return set(a, ...more);
        } };
        r = rec; states.set(set, r);
      }
      r.value = v[0]; if (v.length === 3) r.busy = !!v[2]; const out = [...v]; out[1] = r.set; return out;
    },
    k(c: any, site: string, name: string): void { for (let t = c, i = 0; t && i < 4 && (typeof t === 'object' || typeof t === 'function'); i++) { comps.set(t, { name, site }); t = t.type ?? t.render; } },
  };
  w.__XRAY__ = X; for (const a of w.__XRAY_Q__ ?? []) (X.k as any)(...a); // components whose module ran before this script
  const /** placeholders on screen, and the action that put them there */ held = new WeakMap<object, Ctx>(); let holding = 0;
  const unshown = new Set<StateRec>(), mounted = new Set<any>(), /** components that threw since the last commit */ crashed: { site: string; name: string; msg: string }[] = [];

  // ── context through callbacks (native await is handled by the woven probes) ──
  const bind = (cb: any): any => { const c = cur; if (!c || typeof cb !== 'function') return cb; return function (this: any, ...a: any[]) { const p = cur; cur = c; try { return cb.apply(this, a); } finally { cur = p; } }; };
  Promise.prototype.then = function (this: any, a: any, b: any) { return cur ? raw.then.call(this, bind(a), bind(b)) : raw.then.call(this, a, b); } as any;
  for (const k of ['setTimeout', 'queueMicrotask', 'requestAnimationFrame', 'requestIdleCallback']) { const o = w[k]; if (o) w[k] = function (cb: any, ...a: any[]) { return o.call(w, cur ? bind(cb) : cb, ...a); }; }

  // ── network ──
  const mayTag = (u: URL): boolean => u.origin === location.origin || CFG.propagate.includes(u.origin);
  const netSpan = (method: string, u: URL): Span | null => { const c = cur ?? (rendering ? null : fromEvent()); if (!c || u.origin === CFG.origin) return null; const same = u.origin === location.origin; return base.start(c, 'fetch', `${method} ${cleanUrl(same ? u.pathname : u.origin + u.pathname)}`, undefined, { method, url: cleanUrl(same ? u.pathname + u.search : u.href), key: fnv(method + u.href), ...(mayTag(u) ? {} : { untagged: true }) }); };
  w.fetch = function (input: any, init?: any): Promise<Response> {
    let u: URL; try { u = new URL(input?.url ?? input, location.href); } catch { return raw.fetch(input, init); }
    const s = netSpan(String(init?.method ?? input?.method ?? 'GET').toUpperCase(), u); if (!s) return raw.fetch(input, init);
    let i = init; if (mayTag(u)) { const h = new Headers(init?.headers ?? input?.headers); h.set('traceparent', traceparent({ t: s.t, s: s.id, b: null as any })); i = { ...init, headers: h }; }
    const p = raw.fetch(input, i);
    raw.then.call(p, (r: any) => { s.q!.status = r.status; base.end(s); }, (e: any) => { if (e?.name === 'AbortError') s.q!.aborted = true; base.end(s, e); });
    return p;
  };
  const XP = XMLHttpRequest.prototype, xo = XP.open, xs = XP.send, meta = new WeakMap<XMLHttpRequest, [string, URL]>();
  XP.open = function (this: XMLHttpRequest, m: string, u: string | URL, ...r: any[]) { try { meta.set(this, [m.toUpperCase(), new URL(u, location.href)]); } catch { /* let the browser report it */ } return (xo as any).call(this, m, u, ...r); };
  // What runs when the response arrives belongs to the action that sent the request.
  const sent = new WeakMap<XMLHttpRequest, Ctx>(), wrapped = new WeakMap<object, any>(), origin = new WeakMap<object, any>();
  const later = (cb: any): any => { if (!cb || typeof cb !== 'function' && typeof cb !== 'object') return cb; let g = wrapped.get(cb); if (!g) { g = function (this: any, ev: any) { const c = sent.get(ev?.currentTarget ?? this), p = cur; if (c) cur = c; try { return typeof cb === 'function' ? cb.call(this, ev) : cb.handleEvent(ev); } finally { cur = p; } }; wrapped.set(cb, g); origin.set(g, cb); } return g; };
  for (let o: any = XP; o && o !== EventTarget.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) { const d = /^on/.test(k) && Object.getOwnPropertyDescriptor(o, k); if (d && d.set && d.get && d.configurable) Object.defineProperty(XP, k, { configurable: true, enumerable: d.enumerable, get() { const g = d.get!.call(this); return origin.get(g) ?? g; }, set(v) { d.set!.call(this, later(v)); } }); }
  for (const k of ['addEventListener', 'removeEventListener'] as const) { const o = XP[k]; (XP as any)[k] = function (this: XMLHttpRequest, type: string, cb: any, opt?: any) { return (o as any).call(this, type, later(cb), opt); }; }
  XP.send = function (this: XMLHttpRequest, b?: any) { const m = meta.get(this), s = m && netSpan(m[0], m[1]), c = cur ?? (s ? fromEvent() : null); if (c) sent.set(this, c); else sent.delete(this); if (s) { if (mayTag(m![1])) this.setRequestHeader('traceparent', traceparent({ t: s.t, s: s.id, b: null as any })); this.addEventListener('loadend', () => { s.q!.status = this.status; base.end(s, this.status ? undefined : 'Network error'); }); } return xs.call(this, b); };

  // ── React commits: which components rendered, and why ──
  const COMPOSITE = new Set([0, 1, 11, 15]); // 14 is only the wrapper memo() puts around one of these
  const hooksOf = (f: any): any[] => { const o: any[] = []; for (let h = f?.memoizedState, i = 0; h && typeof h === 'object' && 'next' in h && i < 200; h = h.next, i++) o.push(h); return o; };
  function why(f: any): { reason: string; changed: string[] } {
    const p = f.alternate; if (!p) return { reason: 'mount', changed: [] };
    const changed: string[] = []; let reason = 'parent';
    const a = f.memoizedProps ?? {}, b = p.memoizedProps ?? {}; if (a !== b) for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!Object.is(a[k], b[k])) { const twin = typeof a[k] === 'function' && typeof b[k] === 'function' && String(a[k]) === String(b[k]); changed.push(`prop ${k}${twin ? ' (new function, same code)' : ''}`); reason = 'props'; }
    const ctxs = (x: any): any[] => { const o = []; for (let c = x.dependencies?.firstContext; c; c = c.next) o.push(c.memoizedValue); return o; };
    const c1 = ctxs(f), c0 = ctxs(p); if (c1.some((v, i) => !Object.is(v, c0[i]))) { changed.push('context'); reason = 'context'; }
    if (f.tag === 1) { if (f.memoizedState !== p.memoizedState) { changed.push('state'); reason = 'state'; } }
    else { const h1 = hooksOf(f), h0 = hooksOf(p); h1.forEach((h, i) => { if (h.queue && h0[i] && !Object.is(h.memoizedState, h0[i].memoizedState)) { changed.push(`state ${states.get(h.queue.dispatch)?.name ?? '#' + i}`); reason = 'state'; } }); }
    return { reason, changed: changed.slice(0, 8) };
  }
  const hostOf = (f: any): Element | null => { for (let c = f.child, i = 0; c && i < 50; c = c.child, i++) if (c.tag === 5) return c.stateNode; return null; };
  function onCommit(root: any): void {
    const threw = crashed.splice(0); let caught: any = null; const top = root.current, first = !top.alternate?.child; mounted.add(root);
    const list: { f: any; info: CompInfo }[] = [], waiting: any[] = []; let total = 0, filled: Ctx | null = null as Ctx | null; // the last two follow Suspense
    const visit = (f: any): void => {
      for (let c = f; c; c = c.sibling) {
        const fresh = !c.alternate;
        if (COMPOSITE.has(c.tag) && (fresh || c.flags & 1)) { const info = compOf(c.type) ?? { name: 'Anonymous', site: undefined }; if (info.site || !/^(?:[a-z]|..?$)/.test(info.name)) { total++; list.push({ f: c, info }); } if (c.tag === 1 && c.flags & 128) caught = c; } // minified library internals say nothing useful
        if (c.tag === 13) { const h = held.get(c) ?? held.get(c.alternate ?? c); if (c.memoizedState) waiting.push(c); else if (h) { filled ??= h; held.delete(c); if (c.alternate) held.delete(c.alternate); } }
        if (c.child && (fresh || c.child !== c.alternate.child)) visit(c.child);
      }
    };
    const walk = (): void => { if (!total && top.child && (first || top.child !== top.alternate?.child)) visit(top.child); };
    // Which sets does this update show? React can start a render and throw it away, or show a transition two updates later, so only the finished tree can say.
    const causes: Span[] = []; if (unshown.size) {
      walk(); for (const { f } of list) if (f.alternate && f.tag !== 1) { const was = hooksOf(f.alternate), is = hooksOf(f), moved = (i: number): boolean => !!was[i] && !!is[i] && !Object.is(is[i].memoizedState, was[i].memoizedState);
        is.forEach((h, i) => {
          const r = h.queue && states.get(h.queue.dispatch); if (!r?.pending.length || !(moved(i) || r.busy !== undefined && (moved(i - 1) || moved(i - 2)))) return; // useActionState keeps its result and its busy flag in the two slots before its dispatcher
          causes.push(...r.pending); if (!r.busy) { r.pending = []; unshown.delete(r); } // first the busy state shows, later the result
        }); }
      causes.sort((a, b) => a.a - b.a); if ([...mounted].every((r) => !r.pendingLanes)) { for (const r of unshown) r.pending = []; unshown.clear(); } // nothing left to show: those sets changed nothing
    }
    if (now() < holding) walk(); let ctx: Ctx | null = null, inferred = false;
    if (causes.length) { const s = causes[causes.length - 1]; ctx = { t: s.t, s: s.id, b: budgets.get(s.t) ?? newBudget() }; }
    else if (filled) ctx = filled; // a placeholder this action put up now shows its content
    else if (first && !load) { const t = newTraceId(), b = newBudget(); const s: Span = { id: t.slice(0, 16), t, k: 'load', n: `Load ${cleanUrl(location.pathname)}`, a: now() - (top.actualDuration || 0), d: 0, o: 'browser', q: { viewport: [innerWidth, innerHeight] } }; load = ctx = { t, s: s.id, b }; watch(t, b); push(s); }
    else if (lastCommit === null && load && now() < performance.timeOrigin + 1) ctx = load;
    else if (cur) { ctx = cur; inferred = true; } // e.g. an external store: same turn as the handler, but no state hook to prove the link
    if (!ctx || muted) { lastCommit = null; return; }
    walk();
    const end = now(), ms = top.actualDuration ?? 0, floor = causes.length ? causes[causes.length - 1].a : 0;
    const s = base.start(ctx, 'commit', 'UI update', undefined, { rendered: total, renderMs: Math.round(ms * 100) / 100, ...(inferred ? { inferred: true } : {}) });
    s.a = Math.max(floor, end - ms); s.d = end - s.a; if (causes.length) s.l = causes.map((c) => c.id);
    // A batched update can be caused by several actions; the link list keeps all of them, the parent is the latest.
    push(s); const own: Ctx = { t: ctx.t, s: s.id, b: ctx.b }; lastCommit = own; for (const c of waiting) { held.set(c, own); holding = now() + 30_000; }
    const rects: [Span, Element][] = [], groups = new Map<string, Span>(), cents = (v: number): number => Math.max(0, Math.round(v * 100) / 100); let kept = 0;
    // The first 200 renders are recorded one by one. The rest are added to a recorded render of the same component with the same cause, so every total is still right.
    for (const { f, info } of list) {
      const y = why(f); let self = f.actualDuration ?? 0; for (let c = f.child; c; c = c.sibling) self -= c.actualDuration ?? 0; self = Math.max(0, self);
      const key = `${info.site ?? info.name}|${y.reason}|${y.changed.join()}`, twin = groups.get(key);
      if (kept >= 200 && twin) { twin.q!.same = Number(twin.q!.same ?? 0) + 1; twin.q!.sameMs = Number(twin.q!.sameMs ?? 0) + self; continue; }
      const r = base.start(own, 'render', info.name, info.site, { reason: y.reason, ...(y.changed.length ? { changed: y.changed } : {}), selfMs: cents(self), ...(f.tag === 15 || f.return?.tag === 14 ? { memo: true } : {}) }); kept++; if (!twin) groups.set(key, r);
      r.a = f.actualStartTime > 0 ? performance.timeOrigin + f.actualStartTime : s.a; r.d = f.actualDuration ?? 0; push(r); const el = hostOf(f); if (el && rects.length < 80) rects.push([r, el]);
    }
    for (const r of groups.values()) if (r.q!.sameMs !== undefined) r.q!.sameMs = cents(r.q!.sameMs as number);
    if (caught || !top.child) for (const c of threw) { const r = base.start(own, 'render', c.name, c.site, { reason: 'crash', selfMs: 0 }); r.a = s.a; r.d = 0; r.e = c.msg; push(r); const el = caught && hostOf(caught); if (el) rects.push([r, el]); } // otherwise React tried again and it worked
    w.requestAnimationFrame(() => { for (const [r, el] of rects) if (el.isConnected) patches.push({ id: r.id, t: r.t, q: { rect: box(el.getBoundingClientRect()) } }); const ch = new MessageChannel(); ch.port1.onmessage = () => { const p = base.start(own, 'paint', 'Next frame', undefined, { estimated: true }); p.a = end; p.d = now() - end; push(p); ch.port1.close(); }; ch.port2.postMessage(0); schedule(); });
  }
  // Chain, never replace: React DevTools or React Refresh may already own this hook.
  const hook = (w.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= { renderers: new Map(), supportsFiber: true, inject(this: any, r: any) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id; }, onCommitFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, checkDCE() {} });
  const prev = hook.onCommitFiberRoot; hook.onCommitFiberRoot = function (id: any, root: any, ...r: any[]) { try { onCommit(root); } catch (e) { console.debug('[xray] could not read this React update', e); } return prev?.call(this, id, root, ...r); };
}
