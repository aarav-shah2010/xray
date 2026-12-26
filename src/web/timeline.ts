import type { FullTrace } from './layout.js';
import type { Span } from '../shared/types.js';
const LANES: [string, (s: Span) => boolean][] = [['Browser', (s) => s.o === 'browser' && !['render', 'state', 'commit', 'paint'].includes(s.k)], ['Updates', (s) => ['commit', 'paint'].includes(s.k)], ['Server', (s) => s.o === 'server' && s.k !== 'db'], ['Database', (s) => s.k === 'db']];

/** Linear time, four lanes. The playhead runs on a warped clock so fast steps stay visible next to slow ones. */
export class Timeline {
  t: FullTrace | null = null; head = 0; playing = false; selected: string | null = null; /** measured on a copy, with the fix in place */ proof: Map<string, number> | null = null; onSeek: (v: number) => void = () => {}; onPick: (s: Span) => void = () => {}; onState: () => void = () => {}; onHover: (s: Span | null, x: number, y: number) => void = () => {};
  private rows: { s: Span; lane: number; row: number }[] = []; private laneRows: number[] = []; private g: CanvasRenderingContext2D; private warp: [number, number][] = [[0, 0]]; total = 1; private clock = 0; private last = 0; private hot = new Set<string>();
  constructor(readonly cv: HTMLCanvasElement) {
    this.g = cv.getContext('2d')!; new ResizeObserver(() => this.draw()).observe(cv); let drag = false, x0 = 0;
    const at = (e: PointerEvent): number => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.x - this.pad) / (r.width - this.pad - 8))) * (this.t?.dur ?? 1); };
    cv.addEventListener('pointerdown', (e) => { drag = true; x0 = e.clientX; cv.setPointerCapture(e.pointerId); this.pause(); this.seek(at(e)); }); cv.addEventListener('pointermove', (e) => { if (drag) { this.seek(at(e)); this.onHover(null, 0, 0); } else if (e.pointerType === 'mouse') this.onHover(this.hit(e), e.clientX, e.clientY); }); cv.addEventListener('pointerleave', () => this.onHover(null, 0, 0));
    cv.addEventListener('pointerup', (e) => { drag = false; if (Math.abs(e.clientX - x0) < 4) { const h = this.hit(e); if (h) this.onPick(h); } });
    cv.addEventListener('keydown', (e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); e.stopPropagation(); this.step(d); } });
    // Follows real time, so a slow computer shows fewer steps and not a longer replay. A long gap means the tab was hidden or the computer slept.
    const loop = (n: number): void => { requestAnimationFrame(loop); if (!this.playing || !this.t) { this.last = n; return; } const gone = n - this.last; this.clock += (gone > 1500 ? 16 : gone) / 1000; this.last = n; if (this.clock >= this.total) { this.playing = false; this.head = this.t.dur; this.onState(); } else this.head = this.unwarp(this.clock); this.onSeek(this.head); this.draw(); }; requestAnimationFrame(loop);
  }
  set(t: FullTrace): void {
    this.t = t; this.proof = null; this.rows = []; this.laneRows = LANES.map(() => 0); this.hot = new Set(t.findings.filter((f) => f.costMs > 0).flatMap((f) => f.spans));
    LANES.forEach(([, f], lane) => { const ends: number[] = []; for (const s of t.spans.filter(f)) { let r = ends.findIndex((e) => e <= s.a + 0.001); if (r < 0) r = ends.length; if (r > 5) continue; ends[r] = s.a + Math.max(s.d, t.dur * 0.002); this.rows.push({ s, lane, row: r }); } this.laneRows[lane] = ends.length; });
    const pts = [...new Set(t.spans.filter((s) => s.k !== 'render').flatMap((s) => [s.a - t.started, s.a + s.d - t.started]).map((x) => Math.round(Math.max(0, Math.min(t.dur, x)) * 50) / 50))].sort((a, b) => a - b); if (pts[pts.length - 1] < t.dur) pts.push(t.dur);
    let c = 0; this.warp = [[0, 0]]; const slow = 3.2 / Math.max(t.dur, 0.1); for (let i = 1; i < pts.length; i++) { c += Math.max(Math.min(0.13, 5 / pts.length), (pts[i] - pts[i - 1]) * slow); this.warp.push([pts[i], c]); } this.total = Math.max(1.2, c); if (this.warp.length === 1) this.warp.push([t.dur, this.total]); this.seek(t.dur); this.playing = false; this.onState();
  }
  private unwarp(c: number): number { const w = this.warp; let i = 1; while (i < w.length - 1 && w[i][1] < c) i++; const [a, ca] = w[i - 1], [b, cb] = w[i]; return a + (b - a) * Math.min(1, (c - ca) / Math.max(1e-6, cb - ca)); }
  private rewarp(h: number): number { const w = this.warp; if (w.length < 2) return 0; let i = 1; while (i < w.length - 1 && w[i][0] < h) i++; const [a, ca] = w[i - 1], [b, cb] = w[i]; return ca + (cb - ca) * Math.min(1, (h - a) / Math.max(1e-6, b - a)); }
  /** real ms that a 0.3 s light pulse covers at the current playback speed */
  get pulse(): number { const c = this.rewarp(this.head); return Math.max(0.02, this.unwarp(Math.min(this.total, c + 0.3)) - this.unwarp(Math.max(0, c))); }
  get slowdown(): number { return this.t ? this.total * 1000 / Math.max(0.1, this.t.dur) : 1; }
  play(): void { if (!this.t) return; if (this.head >= this.t.dur - 0.01) this.head = 0; this.clock = this.head <= 0 ? 0 : this.rewarp(this.head); this.playing = true; this.onState(); }
  pause(): void { this.playing = false; this.onState(); }
  seek(v: number): void { this.head = this.t ? Math.max(0, Math.min(this.t.dur, v)) : 0; this.clock = this.rewarp(this.head); this.onSeek(this.head); this.draw(); }
  private get pad(): number { return this.cv.clientWidth < 600 ? 62 : 76; }
  /** Move to the next moment something starts or ends. */
  step(d: 1 | -1): void { if (!this.t) return; this.pause(); const ev = this.warp.map((w) => w[0]); this.seek(d > 0 ? ev.find((x) => x > this.head + 1e-3) ?? this.t.dur : [...ev].reverse().find((x) => x < this.head - 1e-3) ?? 0); }
  private geo(): { w: number; h: number; rh: number; y: number[] } { const w = this.cv.clientWidth, h = this.cv.clientHeight - 16, tot = this.laneRows.reduce((a, b) => a + (b ? Math.max(2, b) + 0.5 : 0), 0), rh = Math.min(17, h / Math.max(1, tot)), y: number[] = []; let c = 0; for (const n of this.laneRows) { y.push(c); c += n ? (Math.max(2, n) + 0.5) * rh : 0; } return { w, h, rh, y }; }
  private hit(e: PointerEvent): Span | null { if (!this.t) return null; const r = this.cv.getBoundingClientRect(), { w, rh, y } = this.geo(), mx = e.clientX - r.x, my = e.clientY - r.y, k = (w - this.pad - 8) / this.t.dur; let best: Span | null = null; for (const b of this.rows) { const x = this.pad + (b.s.a - this.t.started) * k, t = y[b.lane] + b.row * rh; if (my >= t && my <= t + rh && mx >= x - 3 && mx <= x + Math.max(3, b.s.d * k) + 3 && (!best || b.s.d < best.d)) best = b.s; } return best; }
  draw(): void {
    const { g, cv, t } = this; if (!t) return; const d = devicePixelRatio || 1, cs = getComputedStyle(document.documentElement), c = (n: string): string => cs.getPropertyValue('--' + n).trim(); cv.width = cv.clientWidth * d; cv.height = cv.clientHeight * d; g.setTransform(d, 0, 0, d, 0, 0); const { w, h, rh, y } = this.geo(), k = (w - this.pad - 8) / Math.max(t.dur, 0.01); if (w < 100) return;
    g.font = '400 12.5px Geist, system-ui'; g.textBaseline = 'middle'; LANES.forEach(([n], i) => { if (!this.laneRows[i]) return; g.fillStyle = c('mid'); g.fillText(n, 0, Math.max(8, y[i] + rh / 2 + 1)); }); const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((s) => t.dur / s <= 9) ?? 30000; g.font = '400 12px "Geist Mono", monospace';
    for (let v = 0; v <= t.dur; v += step) { const x = this.pad + v * k; g.strokeStyle = c('line'); g.globalAlpha = 0.6; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.globalAlpha = 1; g.fillStyle = c('ghost'); g.textAlign = v > t.dur - step / 2 && x > w - 40 ? 'right' : 'left'; if (v !== step || step * k > 44) g.fillText(`${Math.round(v * 10) / 10}${v === 0 ? ' ms' : ''}`, x, h + 9); g.textAlign = 'left'; }
    for (const { s, lane, row } of this.rows) {
      const x = this.pad + (s.a - t.started) * k, full = Math.max(2, s.d * k), now = this.proof?.get(s.id), bw = now === undefined ? full : Math.max(2, now * k), top = y[lane] + row * rh, on = this.head >= s.a - t.started, hot = this.hot.has(s.id), waits = s.k === 'fetch' || s.k === 'paint' || s.k === 'request';
      const f = this.head >= t.dur ? 1 : on ? this.head <= s.a + s.d - t.started ? 1 : 0.7 : 0.2; g.globalAlpha = f * (s.e || hot ? 1 : waits ? 0.26 : 0.78); g.fillStyle = s.e ? c('break') : hot ? c('dye') : c('ink'); g.fillRect(x, top + 1, bw, rh - 2);
      if (now !== undefined) { g.globalAlpha = 1; g.strokeStyle = c('dye-ink'); g.lineWidth = 1; g.setLineDash([3, 3]); g.strokeRect(x + 0.5, top + 1.5, full - 1, rh - 3); g.setLineDash([]); }
      if (this.selected === s.id) { g.strokeStyle = c('ink'); g.globalAlpha = 1; g.lineWidth = 2; g.strokeRect(x - 2, top - 1, full + 4, rh + 2); }
      if (bw > 54 && rh > 12) { g.fillStyle = hot && !s.e ? '#251300' : waits ? c('ink') : c('paper'); g.globalAlpha = f < 0.5 ? 0.5 : 1; g.font = '500 12px Geist, system-ui'; let l = s.n; while (l.length > 4 && g.measureText(l).width > bw - 10) l = l.slice(0, -2) + '…'; g.fillText(l, x + 5, top + rh / 2 + 0.5); }
    }
    g.globalAlpha = 1; const x = this.pad + this.head * k; g.strokeStyle = c('ink'); g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h + 2); g.stroke(); g.fillStyle = c('ink'); g.beginPath(); g.moveTo(x - 5, h + 8); g.lineTo(x + 5, h + 8); g.lineTo(x, h); g.fill();
  }
}
