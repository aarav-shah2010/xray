import type { Notice, Span, SpanKind } from '../shared/types.js';
import { scrub } from '../shared/redact.js';

/** Per-trace, per-process budget. Bounds memory and keeps a hot loop from drowning a recording. */
export interface Budget { spans: number; /** calls seen at each function, and how many of those were only counted */ sites: Map<string, { seen: number; over: number }> }
export interface Ctx { t: string; s: string; b: Budget; /** calls inside this step that were only counted */ hid?: number }
export interface Frame { span: Span; own: Ctx; prev: Ctx | null; resumed: boolean }

export interface Host {
  get(): Ctx | null;
  set(c: Ctx | null): void;
  now(): number;
  emit(s: Span): void;
  /** Called when a probed function starts with no active trace; may adopt it into one. */
  adopt?(site: string, kind: SpanKind, name: string): Ctx | null;
  origin: 'browser' | 'server';
}

const MAX_SPANS = 4000, MAX_PER_SITE = 250;
export const newBudget = (): Budget => ({ spans: 0, sites: new Map() });
const hex = (n: number): string => { let s = ''; for (let i = 0; i < n; i += 8) s += ((Math.random() * 0x100000000) >>> 0).toString(16).padStart(8, '0'); return s.slice(0, n); };
export const newTraceId = (): string => hex(32);
export const newSpanId = (): string => hex(16);
export const traceparent = (c: Ctx): string => `00-${c.t}-${c.s}-01`;
export const errText = (e: unknown): string => { try { return scrub(e instanceof Error ? `${e.name}: ${e.message}` : String(e), 300); } catch { return 'unknown error'; } };

export function budgetNotices(t: string, b: Budget): Notice[] {
  return [...b.sites].filter(([, c]) => c.over).map(([site, { over: count }]) => ({ t, type: 'truncated' as const, site, count, msg: `${count.toLocaleString('en-US')} more calls were counted but not recorded one by one` }));
}

/** The probe object that woven code talks to as globalThis.__XRAY__. Every method must be safe when no trace is active. */
export function createProbes(h: Host) {
  const start = (c: Ctx, k: SpanKind, n: string, s?: string, q?: Record<string, unknown>): Span => { c.b.spans++; return { id: newSpanId(), t: c.t, p: c.s || undefined, k, n, s, a: h.now(), d: -1, q, o: h.origin }; };
  const end = (s: Span, err?: unknown): void => { s.d = Math.max(0, h.now() - s.a); if (err !== undefined) s.e = errText(err); h.emit(s); };
  return {
    start, end,
    /** enter */
    e(site: string, kind: SpanKind, name: string): Frame | undefined {
      const c = h.get() ?? h.adopt?.(site, kind, name);
      if (!c) return undefined;
      const b = c.b; let n = b.sites.get(site); if (!n) b.sites.set(site, n = { seen: 0, over: 0 }); // the busiest line in the recorder: one lookup, then plain counting
      if (++n.seen > MAX_PER_SITE || b.spans >= MAX_SPANS) { n.over++; c.hid = (c.hid ?? 0) + 1; return undefined; }
      const span = start(c, kind, name, site);
      const own: Ctx = { t: c.t, s: span.id, b, hid: 0 }, prev = h.get();
      h.set(own);
      return { span, own, prev, resumed: false };
    },
    /** exit */
    x(f?: Frame): void { if (!f) return; if (f.own.hid) (f.span.q ??= {}).unseen = f.own.hid; end(f.span); h.set(f.resumed ? null : f.prev); },
    /** fail: record and hand the same error back to be rethrown */
    f<T>(f: Frame | undefined, e: T): T {
      if (f) { if (e && typeof (e as any).then === 'function') (f.span.q ??= {}).suspended = true; else f.span.e = errText(e); }
      return e;
    },
    /** pause before a native await */
    p(f: Frame | undefined, v: any): any {
      if (!f) return v;
      let box: any;
      // `.then` runs while our context is still active, so lazy thenables (query builders) execute inside this span.
      if (v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function')
        box = new Promise((res) => { try { v.then((x: any) => res({ v: x }), (e: any) => res({ e, x: 1 })); } catch (e) { res({ e, x: 1 }); } });
      else box = { v };
      h.set(f.resumed ? null : f.prev);
      return box;
    },
    /** resume after a native await */
    r(f: Frame | undefined, b: any): any {
      if (!f) return b;
      f.resumed = true; h.set(f.own);
      if (b.x) throw b.e;
      return b.v;
    },
    /** re-enter inside `for await` */
    c(f?: Frame): void { if (f) { f.resumed = true; h.set(f.own); } },
    h(_site: string, _name: string, v: any): any { return v; },
    k(_c: any, _site: string, _name: string): void {},
  };
}
export type Probes = ReturnType<typeof createProbes>;
