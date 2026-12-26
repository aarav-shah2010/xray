/** A stack of films on a light table, drawn on a 2D canvas with our own camera. No 3D library.
 *  Ink is structure. Dye is time: it runs along the paths as the signal passes and pools where the time was spent. */
export interface Item {
  id: string; plane: number; x: number; y: number; w: number; h: number; label: string; sub?: string;
  /** observed = really ran. inferred = only seen in source. */
  tone: 'observed' | 'inferred'; hot?: boolean; bad?: boolean; box?: boolean; group?: boolean; parent?: string; rise?: number; prio: number; /** 0..1, how often it ran */ glow?: number;
  /** 0..1, its own time next to the slowest block's */ share?: number; /** named only when pointed at, or while it runs */ quiet?: boolean;
  /** when it was running, relative ms */ times?: [number, number][]; site?: string; span?: string; count?: number;
}
export interface Wire { from: string; to: string; at?: number[]; back?: number[]; evidence: 'observed' | 'static' | 'heuristic'; /** leads from the action to the slowest step */ main?: boolean }
export interface Plane { name: string; note?: string; page?: boolean }
export interface SceneData { planes: Plane[]; items: Item[]; wires: Wire[]; W: number; H: number; click?: [number, number]; clickRect?: number[] }
interface Cam { yaw: number; pitch: number; gap: number; s: number; ox: number; oy: number }
interface Label { x: number; y: number; t: string; s?: string; prio: number; c: string; big?: boolean; plate?: boolean; max?: number; id?: string; keep?: number[] }
type P = [number, number];
type Pose = Pick<Item, 'x' | 'y' | 'w' | 'h' | 'share'> & { rise: number };

const css = (n: string): string => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const KEYS = ['yaw', 'pitch', 'gap', 's', 'ox', 'oy'] as const, FINE: Record<string, number> = { yaw: 4e-4, pitch: 4e-4, s: 4e-4 };
const MONO = '"Geist Mono", ui-monospace, monospace', SANS = 'Geist, system-ui, sans-serif', PLATE = 'Literata, Georgia, serif';

export class Scene {
  data: SceneData = { planes: [], items: [], wires: [], W: 1280, H: 800 };
  cam: Cam = { yaw: 0, pitch: 0, gap: 0, s: 1, ox: 0, oy: 0 }; private goal: Cam = { ...this.cam }; private vel: Cam = { yaw: 0, pitch: 0, gap: 0, s: 0, ox: 0, oy: 0 };
  /** playhead in relative ms; null = show the finished state */ playhead: number | null = null; pulseMs = 1;
  selected: string | null = null; hover: string | null = null; focus: number | null = null; lit: Map<string, number> | null = null;
  insets = { l: 0, r: 0, t: 52, b: 0 }; embedPage = false; /** right limit for labels */ edge = 0; /** left limit for labels */ left = 0;
  onPick: (i: Item | null) => void = () => {}; onHover: (i: Item | null, x: number, y: number) => void = () => {}; /** hide the page while something is open on top of it */ pageHidden = false; onQuad: ((q: P[], alpha: number) => void) | null = null; onFocus: () => void = () => {};
  private g: CanvasRenderingContext2D; private dirty = true; private map = new Map<string, Item>(); private col: Record<string, string> = {}; negative = false; private orbit = { yaw: -0.8, pitch: 0.4 }; private zoomed = false; frames: number[] = [];
  /** how fast the camera spring pulls, in 1/s */ private pull = 9; private last = 0; private pageAlpha = 1; private tags: { id: string; r: number[] }[] = []; private lean = { x: 0, y: 0, tx: 0, ty: 0 };
  private morph: { from: Map<string, Pose>; to: Map<string, Pose>; t0: number } | null = null; private flashes: { r: number[]; t0: number }[] = [];

  constructor(readonly cv: HTMLCanvasElement) { this.g = cv.getContext('2d')!; this.theme(); this.input(); new ResizeObserver(() => { this.fit(); this.dirty = true; }).observe(cv); void document.fonts?.ready.then(() => { this.dirty = true; }); requestAnimationFrame(this.loop); }
  theme(): void { for (const k of ['base', 'lamp', 'film', 'line', 'ghost', 'mid', 'ink', 'dye', 'dye-ink', 'break']) this.col[k] = css('--' + k); this.negative = css('--print') === 'negative'; this.dirty = true; }
  set(d: SceneData, start?: 'flat'): void { this.morph = null; this.data = d; this.map = new Map(d.items.map((i) => [i.id, i])); this.focus = null; this.zoomed = false; this.selected = this.hover = null; this.lit = null; this.flashes = []; if (start) { this.cam = { yaw: 0, pitch: 0, gap: 0, s: 1, ox: 0, oy: 0 }; for (const k of KEYS) this.vel[k] = 0; } this.fit(); if (still) this.cam = { ...this.goal }; this.dirty = true; }
  /** Same films, new measurements: every block moves from where it is to where it belongs. */
  become(d: SceneData): void { const pose = (i: Item): Pose => ({ x: i.x, y: i.y, w: i.w, h: i.h, share: i.share, rise: i.rise ?? 0 }), from = new Map(this.data.items.map((i) => [i.id, pose(i)])), keep = [this.selected, this.focus] as const; this.data = d; this.map = new Map(d.items.map((i) => [i.id, i])); this.morph = still ? null : { from, to: new Map(d.items.map((i) => [i.id, pose(i)])), t0: performance.now() }; [this.selected, this.focus] = keep; this.dirty = true; }
  touch(): void { this.dirty = true; }
  item(id: string): Item | undefined { return this.map.get(id); }
  /** Dye behind the page film, where its pixels just changed. */
  flash(rects: number[][]): void { if (this.playhead === null) return; const t0 = performance.now(); this.flashes = [...this.flashes, ...rects.map((r) => ({ r, t0 }))].slice(-40); this.dirty = true; }

  // ── camera ──
  private project(x: number, y: number, plane: number, c = this.cam, rise = 0): P {
    const { W, H } = this.data, px = x - W / 2, py = y - H / 2, mid = (this.data.planes.length - 1) / 2, pz = (plane - mid) * c.gap - rise, own = c === this.cam && c.gap > 1;
    const yaw = c.yaw + (own ? this.lean.x : 0), pitch = c.pitch + (own ? this.lean.y : 0), cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = px * cy - pz * sy, z1 = px * sy + pz * cy, y2 = py * cp - z1 * sp, z2 = py * sp + z1 * cp; const f = Math.max(W, H) * 9, k = f / Math.max(f * 0.15, f + z2);
    const vw = this.cv.clientWidth, vh = this.cv.clientHeight; return [vw / 2 + (x1 * k) * c.s + c.ox, vh / 2 + (y2 * k) * c.s + c.oy];
  }
  /** Choose scale and offset so the visible planes (or the focused one) fill the free area. */
  fit(rect?: { plane: number; x: number; y: number; w: number; h: number }): void {
    const { W, H, planes } = this.data; if (!planes.length) return; const foc = rect ? rect.plane : this.focus; const flat = foc !== null, vw = this.cv.clientWidth, vh = this.cv.clientHeight, tall = W < H;
    const c: Cam = { yaw: flat ? 0 : this.orbit.yaw, pitch: flat ? 0 : this.orbit.pitch, gap: flat ? 0 : Math.max(W, H * 0.8) * (planes.length > 4 ? 0.5 : 0.58) * (tall ? 1.3 : 1), s: 1, ox: 0, oy: 0 };
    const pts: P[] = []; const r = rect ?? { x: 0, y: 0, w: W, h: H };
    for (let i = 0; i < planes.length; i++) if (!flat || i === foc) for (const [x, y] of [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]) pts.push(this.project(x, y, i, c));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const m = vw < 700 ? 14 : flat ? 34 : 26, aw = vw - this.insets.l - this.insets.r - m * 2, ah = vh - this.insets.t - this.insets.b - m * 2 - 16;
    c.s = Math.max(0.01, Math.min(aw / (x1 - x0), ah / (y1 - y0))); const cx = this.insets.l + m + aw / 2, cy = this.insets.t + m + ah / 2 + 12;
    c.ox = cx - vw / 2 - ((x0 + x1) / 2 - vw / 2) * c.s; c.oy = cy - vh / 2 - ((y0 + y1) / 2 - vh / 2) * c.s; this.goal = c; this.pull = 8.5; this.dirty = true; if (still) this.cam = { ...c };
  }
  collapse(): void { this.goal = { yaw: 0, pitch: 0, gap: 0, s: 1, ox: 0, oy: 0 }; this.pull = 12; this.lean.tx = this.lean.ty = 0; this.dirty = true; if (still) this.cam = { ...this.goal }; }
  isolate(plane: number | null, rect?: { x: number; y: number; w: number; h: number }): void { this.focus = plane; this.zoomed = !!rect; if (plane !== null && rect) this.fit({ plane, ...rect }); else this.fit(); this.onFocus(); }
  reveal(id: string): void { const i = this.map.get(id); if (!i) return; if (this.focus !== null || i.h * this.goal.s < 9) { const g = i.parent ? this.map.get(i.parent) : null; const t = g ?? i; this.isolate(i.plane, { x: t.x - 20, y: t.y - 20, w: t.w + 40, h: t.h + 40 }); } this.dirty = true; }
  back(): boolean { if (this.zoomed) { this.isolate(this.focus); return true; } if (this.focus !== null) { this.isolate(null); return true; } return false; }
  /** Walk the blocks in the order they ran. */
  step(d: 1 | -1): Item | null { const l = this.data.items.filter((i) => !i.group && !i.quiet && i.prio > -1e6 && (this.focus === null || i.plane === this.focus)).sort((a, b) => (a.times?.[0]?.[0] ?? 0) - (b.times?.[0]?.[0] ?? 0) || a.plane - b.plane); if (!l.length) return null; const k = l.findIndex((i) => i.id === this.selected), i = l[k < 0 ? (d > 0 ? 0 : l.length - 1) : (k + d + l.length) % l.length]; this.selected = i.id; this.dirty = true; return i; }

  private input(): void {
    const cv = this.cv, held = new Map<number, P>(); let down: { x: number; y: number; cam: Cam; pan: boolean; moved: boolean } | null = null, pinch: { d: number; s: number; mid: P } | null = null, flick = { x: 0, y: 0, t: 0 };
    const zoom = (k: number, x: number, y: number): void => { const c = this.goal, mx = x - cv.clientWidth / 2, my = y - cv.clientHeight / 2, s = Math.max(0.05, Math.min(14, c.s * k)), q = s / c.s; c.ox = mx - (mx - c.ox) * q; c.oy = my - (my - c.oy) * q; c.s = s; this.pull = 22; this.dirty = true; };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); held.set(e.pointerId, [e.clientX, e.clientY]); if (held.size === 2) { const [a, b] = [...held.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: this.goal.s, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; if (down) down.moved = true; return; } down = { x: e.clientX, y: e.clientY, cam: { ...this.goal }, pan: e.shiftKey || e.button > 0 || this.focus !== null, moved: false }; flick = { x: 0, y: 0, t: e.timeStamp }; });
    cv.addEventListener('pointermove', (e) => {
      if (held.has(e.pointerId)) held.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && held.size === 2) { const [a, b] = [...held.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); zoom(pinch.s * d / Math.max(1, pinch.d) / this.goal.s, ...pinch.mid); return; }
      if (down) {
        const dx = e.clientX - down.x, dy = e.clientY - down.y; if (Math.hypot(dx, dy) > 4) down.moved = true; if (!down.moved) return; cv.classList.add('drag'); this.pull = 30; const dt = Math.max(1, e.timeStamp - flick.t); flick = { x: 0.6 * flick.x + 0.4 * e.movementX / dt, y: 0.6 * flick.y + 0.4 * e.movementY / dt, t: e.timeStamp };
        if (down.pan) { this.goal.ox = down.cam.ox + dx; this.goal.oy = down.cam.oy + dy; } else this.turn(down.cam.yaw + dx * 0.004, down.cam.pitch + dy * 0.004); this.dirty = true; return;
      }
      if (e.pointerType === 'mouse' && this.focus === null && !still) { this.lean.tx = (e.clientX / innerWidth - 0.5) * 0.045; this.lean.ty = (e.clientY / innerHeight - 0.5) * 0.025; this.dirty = true; }
      const h = this.hit(e.clientX, e.clientY); if ((h?.id ?? null) !== this.hover) { this.hover = h?.id ?? null; this.dirty = true; } cv.classList.toggle('over', !!h); this.onHover(h, e.clientX, e.clientY);
    });
    const up = (e: PointerEvent): void => {
      held.delete(e.pointerId); if (pinch) { if (!held.size) { pinch = null; down = null; } return; } cv.classList.remove('drag'); const d = down; down = null; if (!d) return;
      if (d.moved) { if (e.timeStamp - flick.t < 40 && !still) { this.pull = 5; if (d.pan) { this.goal.ox += flick.x * 160; this.goal.oy += flick.y * 160; } else this.turn(this.goal.yaw + flick.x * 0.5, this.goal.pitch + flick.y * 0.5); this.dirty = true; } return; } // a flick keeps turning, then settles
      const h = this.hit(e.clientX, e.clientY); if (h?.group) { this.selected = h.id; this.isolate(h.plane, { x: h.x - 14, y: h.y - 14, w: h.w + 28, h: h.h + 28 }); this.onPick(h); } else if (h) { this.selected = h.id; this.onPick(h); } else { const p = this.planeAt(e.clientX, e.clientY); if (p !== null && this.focus === null) this.isolate(p); else this.onPick(null); } this.dirty = true;
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', (e) => { held.delete(e.pointerId); down = null; pinch = null; }); cv.addEventListener('pointerleave', () => { this.hover = null; this.lean.tx = this.lean.ty = 0; this.onHover(null, 0, 0); this.dirty = true; });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX, e.clientY); }, { passive: false });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  private turn(yaw: number, pitch: number): void { this.goal.yaw = Math.max(-1.3, Math.min(1.3, yaw)); this.goal.pitch = Math.max(-0.5, Math.min(1.15, pitch)); this.orbit = { yaw: this.goal.yaw, pitch: this.goal.pitch }; }
  private inside(p: P[], x: number, y: number): boolean { let s = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length], k = (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1); if (k !== 0) { if (s && Math.sign(k) !== s) return false; s = Math.sign(k); } } return true; }
  private quad(plane: number, x: number, y: number, w: number, h: number, rise = 0): P[] { return [this.project(x, y, plane, this.cam, rise), this.project(x + w, y, plane, this.cam, rise), this.project(x + w, y + h, plane, this.cam, rise), this.project(x, y + h, plane, this.cam, rise)]; }
  pageQuad(): P[] { return this.quad(0, 0, 0, this.data.W, this.data.H); }
  private planeAt(x: number, y: number): number | null { const { W, H, planes } = this.data; for (let i = 0; i < planes.length; i++) if (this.inside(this.quad(i, 0, 0, W, H), x, y)) return i; return null; }
  /** What is drawn is what you can click: the label, the raised face, the base and the sides between them. */
  private body(i: Item): P[][] { const rise = this.height(i), a = this.quad(i.plane, i.x, i.y, i.w, i.h); if (!rise) return [a]; const b = this.quad(i.plane, i.x, i.y, i.w, i.h, rise); return [b, a, ...[0, 1, 2, 3].map((m) => [a[m], a[(m + 1) % 4], b[(m + 1) % 4], b[m]] as P[])]; }
  hit(x: number, y: number): Item | null {
    const tag = this.tags.find(({ r }) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]); if (tag) return this.map.get(tag.id) ?? null;
    let best: Item | null = null; for (let p = 0; p < this.data.planes.length; p++) { if (this.focus !== null && p !== this.focus) continue; if (this.embedPage && this.data.planes[p].page) { if (this.inside(this.quad(p, 0, 0, this.data.W, this.data.H), x, y)) return null; continue; }
      for (const i of this.data.items) if (i.plane === p && this.visible(i) && this.body(i).some((f) => this.inside(f, x, y)) && (!best || i.w * i.h < best.w * best.h)) best = i; if (best) return best; } return null; }
  private visible(i: Item): boolean { return !i.parent || i.h * this.cam.s > 3.2; }

  // ── drawing ──
  private loop = (now: number): void => {
    requestAnimationFrame(this.loop); const dt = Math.min(1, Math.max(0.001, (now - this.last) / 1000)); this.last = now; const c = this.cam, t = this.goal, v = this.vel, w = this.pull; let moving = false;
    // Critically damped springs, solved exactly, so the motion takes the same time at 120 frames a second and at one.
    const e = Math.exp(-w * dt); for (const k of KEYS) { const x = c[k] - t[k], fine = FINE[k] ?? 0.12; if (Math.abs(x) < fine && Math.abs(v[k]) < fine * 6) { if (x || v[k]) { c[k] = t[k]; v[k] = 0; moving = true; } continue; } const b = v[k] + w * x; c[k] = t[k] + (x + b * dt) * e; v[k] = (v[k] - b * w * dt) * e; moving = true; }
    const l = this.lean, tx = this.focus === null && this.goal.gap > 1 ? l.tx : 0, ty = this.focus === null && this.goal.gap > 1 ? l.ty : 0, q = 1 - Math.exp(-7 * dt); if (Math.abs(tx - l.x) + Math.abs(ty - l.y) > 2e-4) { l.x += (tx - l.x) * q; l.y += (ty - l.y) * q; moving = true; }
    const pa = this.pageHidden ? 0 : this.focus === null || this.data.planes[this.focus]?.page ? 1 : 0; if (this.pageAlpha !== pa) { this.pageAlpha = still || Math.abs(pa - this.pageAlpha) < 0.02 ? pa : this.pageAlpha + (pa - this.pageAlpha) * (1 - Math.exp(-13 * dt)); moving = true; }
    if (this.morph) { const k = Math.min(1, (now - this.morph.t0) / 820), u = 1 - (1 - k) ** 4; for (const i of this.data.items) { const a = this.morph.from.get(i.id), b = this.morph.to.get(i.id); if (a && b) { for (const m of ['x', 'y', 'w', 'h', 'rise'] as const) i[m] = a[m] + (b[m] - a[m]) * u; if (b.share !== undefined) i.share = (a.share ?? 0) + (b.share - (a.share ?? 0)) * u; } } if (k >= 1) this.morph = null; moving = true; }
    if (this.flashes.length) { this.flashes = this.flashes.filter((f) => now - f.t0 < 1100); moving = true; }
    if (!moving && !this.dirty) return; this.dirty = false; const a = performance.now(); this.draw(now); this.frames.push(performance.now() - a); if (this.frames.length > 240) this.frames.shift();
  };
  private path(p: P[], close = true): void { const g = this.g; g.beginPath(); g.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) g.lineTo(p[i][0], p[i][1]); if (close) g.closePath(); }
  /** 0 = not reached yet, 1 = running now, between = finished and fading */
  private heat(i: Item): number { const t = this.playhead; if (t === null || !i.times) return -1; let best = 0; for (const [a, b] of i.times) { if (t >= a && t <= Math.max(b, a + this.pulseMs)) return 1; if (t > b) best = Math.max(best, Math.max(0.35, 0.9 - (t - b) / (this.pulseMs * 8))); } return best; }
  /** How much of its time a block has spent by now. A block stands as tall as the time that has pooled in it. */
  private spent(i: Item): number { const t = this.playhead; if (t === null || !i.times) return 1; let all = 0, now = 0; for (const [a, b] of i.times) { all += b - a; now += Math.max(0, Math.min(t, b) - a); } return all > 0 ? now / all : t >= i.times[0][0] ? 1 : 0; }
  private height(i: Item): number { return i.rise && this.focus === null ? i.rise * this.spent(i) : 0; }
  private center(i: Item): P { return this.project(i.x + i.w / 2, i.y + i.h / 2, i.plane, this.cam, this.height(i)); }
  private draw(now: number): void {
    const { g, cv, data, col } = this, dpr = devicePixelRatio || 1, vw = cv.clientWidth, vh = cv.clientHeight; if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(vh * dpr)) { cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.clearRect(0, 0, vw, vh);
    if (data.planes.length) { const cx = this.insets.l + (vw - this.insets.l - this.insets.r) / 2, cy = (this.insets.t + vh - this.insets.b) / 2, lamp = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(vw, vh) * 0.72); lamp.addColorStop(0, col.lamp); lamp.addColorStop(1, col.base); g.fillStyle = lamp; g.fillRect(0, 0, vw, vh); }
    const labels: Label[] = [], open = data.W ? Math.min(1, this.cam.gap / (data.W * 0.3)) : 1; this.fade = this.embedPage && this.focus === null ? Math.min(1, open * 1.6) : 1;
    if (this.embedPage && this.onQuad) this.onQuad(this.pageQuad(), this.pageAlpha);
    const film = this.negative ? 'screen' : 'multiply'; g.lineJoin = 'round';
    for (let p = data.planes.length - 1; p >= 0; p--) {
      const pl = data.planes[p]; if (this.focus !== null && this.focus !== p) continue; const live = pl.page && this.embedPage, q = this.quad(p, 0, 0, data.W, data.H); g.globalCompositeOperation = film;
      if (!live) { this.path(q); g.globalAlpha = this.fade * 0.92; g.fillStyle = col.film; g.fill(); g.globalAlpha = this.fade; g.strokeStyle = col.line; g.lineWidth = 1; g.stroke(); }
      if (this.focus === null || !live) { const at = this.project(0, 0, p); labels.push({ x: at[0] + 1, y: at[1] - 9, t: pl.name, s: pl.note, prio: 1e6, c: col.ink, big: true }); }
      this.wires(p, this.focus !== null); g.globalCompositeOperation = film; if (live) this.under(p, now); else for (const i of data.items) if (i.plane === p && this.visible(i)) this.block(i, labels);
    }
    g.globalCompositeOperation = 'source-over'; if (this.fade > 0.85 || !this.embedPage) this.text(labels);
  }
  private fade = 1;
  /** Marks under the real page: the thing that was pressed, and the pixels that changed because of it. */
  private under(p: number, now: number): void {
    const { g, col } = this, hit = this.map.get('page'), M = Math.max(10, this.data.W * 0.012); this.path(this.quad(p, 0, 0, this.data.W, this.data.H)); g.globalAlpha = this.fade; g.strokeStyle = col.line; g.lineWidth = 1; g.stroke(); g.fillStyle = col.dye;
    if (hit) { const h = this.heat(hit); g.globalAlpha = this.fade * (h === 1 ? 0.95 : 0.5); this.path(this.quad(p, hit.x - M, hit.y - M, hit.w + M * 2, hit.h + M * 2)); g.fill(); }
    for (const f of this.flashes) { const k = Math.max(0, (now - f.t0) / 1100); g.globalAlpha = 0.72 * (1 - k) ** 1.6; this.path(this.quad(p, f.r[0] - 4, f.r[1] - 4, f.r[2] + 8, f.r[3] + 8)); g.fill(); } g.globalAlpha = 1;
  }
  private block(i: Item, labels: Label[]): void {
    const { g, col } = this, heat = this.heat(i), sel = this.selected === i.id, hov = this.hover === i.id, lit = this.lit?.get(i.id), dim = this.lit && lit === undefined && !i.group, seen = i.tone === 'observed', reached = heat !== 0, F = this.fade * (dim ? 0.25 : 1);
    const rise = this.height(i), q0 = this.quad(i.plane, i.x, i.y, i.w, i.h), q = rise > 0.5 ? this.quad(i.plane, i.x, i.y, i.w, i.h, rise) : q0, dye = i.bad ? 1 : (i.share ?? 0) ** 0.75 * (reached ? 1 : 0), tint = i.bad ? col.break : col.dye;
    let ink = i.group ? 0.04 : i.box ? 0.045 : seen ? i.glow !== undefined ? 0.1 + 0.6 * i.glow : 0.2 : 0; if (heat >= 0 && !i.group) ink = heat === 0 ? 0.02 : i.box ? 0.03 + heat * 0.2 : 0.1 + heat * 0.45; if (lit !== undefined) ink = Math.max(0.2, 0.8 - lit * 0.12); if (hov && !i.group) ink += 0.12; ink *= 1 - dye * 0.85;
    if (q !== q0) for (const [m, n] of [[3, 0], [0, 1], [1, 2], [2, 3]]) { this.path([q0[m], q0[n], q[n], q[m]]); if (dye > 0.02) { g.fillStyle = tint; g.globalAlpha = F * dye * 0.5; g.fill(); } g.fillStyle = col.ink; g.globalAlpha = F * (0.05 + ink * 0.4); g.fill(); }
    this.path(q); if (ink > 0) { g.fillStyle = col.ink; g.globalAlpha = F * ink; g.fill(); } if (dye > 0.02) { g.fillStyle = tint; g.globalAlpha = F * Math.min(1, dye) * (i.box ? 0.5 : 1); g.fill(); }
    g.globalAlpha = F * (heat === 0 ? 0.35 : i.group ? 0.35 : i.box ? 0.55 : 0.9); g.strokeStyle = i.bad ? col.break : dye > 0.6 ? col['dye-ink'] : seen || i.group ? col.ink : col.ghost; g.lineWidth = i.group || i.box ? 0.8 : 1; if (!seen && !i.group) g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]);
    if (sel || hov) { g.globalAlpha = 1; g.lineWidth = sel ? 3 : 2; g.strokeStyle = col.ink; g.stroke(); } g.globalAlpha = 1;
    const hpx = Math.abs(q[3][1] - q[0][1]), wpx = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]); if (dim && !sel && !hov || i.prio < 0 && !sel && !hov) return;
    if (i.quiet && !sel && !hov && this.focus === null && lit === undefined) return;
    if (!(i.group ? wpx > 46 && hpx > 20 : sel || hov || i.hot || i.bad || this.focus !== null || !i.parent || lit !== undefined)) return; if (i.parent && this.focus !== null && hpx < 11 && !sel && !hov) return;
    // On the map, blocks stand side by side, so a name printed next to one would land on its neighbour. It goes inside its own block or nowhere.
    const plate = !!i.group || !i.parent && !i.times && !i.box && this.focus === null, table = !i.parent && !i.times && !i.group && !i.box, inside = table || !!i.parent && this.focus !== null || i.group || i.box && this.focus !== null; const all = q === q0 ? q : [...q, ...q0], bx = all.map((v) => v[0]), by = all.map((v) => v[1]);
    labels.push({ id: i.id, keep: i.hot && !inside ? [Math.min(...bx), Math.min(...by), Math.max(...bx), Math.max(...by)] : undefined, x: inside ? q[0][0] + 6 : Math.max(...bx) + 7, y: inside ? q[0][1] + (i.group ? 14 : Math.min(hpx / 2 + 4, 15)) : (Math.min(...by) + Math.max(...by)) / 2 + 4, t: i.label, s: i.sub, prio: (sel ? 9e5 : hov ? 8e5 : heat === 1 ? 7e5 : 0) + (i.hot || i.bad ? 6e5 : 0) + i.prio, c: inside && !plate && seen && !dim && ink > 0.42 ? col.base : i.bad ? col.break : i.hot ? col['dye-ink'] : seen || i.group ? col.ink : col.mid, max: inside ? wpx - 10 : undefined, plate });
  }
  /** Paths leave a film at right angles and arrive at right angles, so depth is readable even where they cross. */
  private wires(p: number, flat = false): void {
    const { g, col } = this; g.lineCap = 'round'; const t = this.playhead;
    for (const w of this.data.wires) {
      const a = this.map.get(w.from), b = this.map.get(w.to); if (!a || !b || Math.min(a.plane, b.plane) !== p || flat && a.plane !== b.plane || !this.visible(a) || !this.visible(b)) continue;
      const touch = this.selected === a.id || this.selected === b.id || this.hover === a.id || this.hover === b.id, lit = this.lit && this.lit.has(a.id) && this.lit.has(b.id), timed = w.at?.length; if (!timed && !touch && !lit) continue; if (this.lit && !lit && !touch) continue;
      const reached = !timed || t === null || t >= w.at![0] - this.pulseMs, soft = b.box && !touch; if (!reached) continue; const dyed = !!timed && (t === null ? w.main : true) && !soft;
      const kin = !flat && a.plane === b.plane, A = kin ? this.project(a.x, a.y + a.h / 2, a.plane) : this.center(a), B = kin ? this.project(b.x, b.y + b.h / 2, b.plane) : this.center(b), ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2, d = Math.sign(b.plane - a.plane), C: P = flat ? [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2 - 26] : d ? this.project(ax, ay, a.plane + d * 0.45) : this.project(a.x - a.w * 0.12, ay, a.plane), D: P = flat ? C : d ? this.project(bx, by, b.plane - d * 0.45) : this.project(a.x - a.w * 0.12, by, b.plane);
      g.beginPath(); g.moveTo(...A); g.bezierCurveTo(...C, ...D, ...B); g.globalCompositeOperation = this.negative ? 'screen' : 'multiply'; g.globalAlpha = this.fade * (touch ? 0.95 : soft ? 0.12 : dyed ? 0.7 : timed ? 0.3 : 0.5); g.strokeStyle = dyed ? col.dye : w.evidence === 'observed' ? col.ink : col.ghost; g.lineWidth = touch ? 2.2 : dyed ? w.main ? 2.4 : 1.2 : 1; if (w.evidence === 'heuristic') g.setLineDash([5, 5]); g.stroke(); g.setLineDash([]);
      if (t !== null) for (const [l, dir] of [[w.at, 1], [w.back, -1]] as [number[] | undefined, number][]) for (const at of l ?? []) { const k = dir > 0 ? (t - at + this.pulseMs) / this.pulseMs : (t - at) / this.pulseMs; if (k < 0 || k > 1) continue; const u = dir > 0 ? k : 1 - k; g.fillStyle = col.dye; for (let n = 0; n < 9; n++) { const v = Math.max(0, Math.min(1, u - dir * n * 0.032)), m = 1 - v, x = m ** 3 * A[0] + 3 * m * m * v * C[0] + 3 * m * v * v * D[0] + v ** 3 * B[0], y = m ** 3 * A[1] + 3 * m * m * v * C[1] + 3 * m * v * v * D[1] + v ** 3 * B[1]; g.globalAlpha = (1 - n / 9) * (dir > 0 ? 1 : 0.7); g.beginPath(); g.arc(x, y, Math.max(0.8, 6 - n * 0.6), 0, 7); g.fill(); } }
      g.globalAlpha = 1;
    }
    g.globalAlpha = 1;
  }
  /** what the last frame printed, and where */
  printed: { t: string; r: number[]; c: string; plate: boolean }[] = [];
  /** Labels always face the reader. The most important text wins its space, and nothing is ever printed over anything else. */
  private text(l: Label[]): void {
    const g = this.g, used: number[][] = [], limit = (this.edge || this.cv.clientWidth) - 6, tiny = this.cv.clientWidth < 700; this.tags = []; this.printed = []; g.textBaseline = 'alphabetic'; for (const b of l) if (b.keep) used.push(b.keep);
    const rank = (b: Label): number => b.big ? 2 : b.keep ? 1 : 0; // the names of the films, then the slowest steps, then whatever is running now
    for (const b of l.sort((x, y) => rank(y) - rank(x) || y.prio - x.prio)) {
      const f1 = b.big ? `500 ${tiny ? 14 : 17}px ${PLATE}` : `500 13px ${SANS}`, f2 = b.big ? `400 13px ${SANS}` : `400 12px ${MONO}`; g.font = f1; let t = b.t; if (b.max !== undefined) { if (b.max < 22) continue; if (t.includes('/') && g.measureText(t).width > b.max) t = t.split('/').pop()!; const whole = t.length; while (t.length > 3 && g.measureText(t).width > b.max) t = t.slice(0, -2) + '…'; if (t.length < whole && t.length < 7) continue; }
      const w = g.measureText(t).width; g.font = f2; let sub = b.s && !(tiny && b.big) && (b.max === undefined || w + 12 + g.measureText(b.s).width < b.max) ? b.s : ''; const wide = (): number => w + (sub ? g.measureText(sub).width + 9 : 0), box = (): number[] => [b.x - 3, b.y - 14, b.x + wide() + 4, b.y + 5], clash = (r: number[]): boolean => used.some((u) => u !== b.keep && r[0] < u[2] && r[2] > u[0] && r[1] < u[3] && r[3] > u[1]) || !!b.keep && r[0] < b.keep[2] && r[2] > b.keep[0] && r[1] < b.keep[3] && r[3] > b.keep[1];
      if (b.max === undefined && b.x + wide() > limit) { if (b.keep) { b.x = Math.max(this.left + 6, limit - wide()); b.y = b.keep[3] + 17; } else if (b.big) sub = ''; else { sub = ''; if (b.x + w > limit) continue; } } // no room beside a marked block: go below it, never over it
      let r = box(); if (clash(r)) { const y = b.y; let ok = false; if (!b.big && !b.plate) for (const dy of b.max !== undefined ? [4] : b.keep ? [b.keep[3] + 17 - y, b.keep[1] - 8 - y, b.keep[3] + 37 - y, b.keep[1] - 28 - y, b.keep[3] + 57 - y, b.keep[1] - 48 - y] : [15, -15]) { b.y = y + dy; r = box(); if (!clash(r)) { ok = true; break; } } if (!ok) { b.y = y; if (!sub || b.keep) continue; else { sub = ''; r = box(); if (clash(r)) continue; } } }
      if (r[0] < this.left) continue; used.push(r); if (b.id && !b.big) this.tags.push({ id: b.id, r }); this.printed.push({ t, r, c: b.c, plate: b.max === undefined || !!b.plate }); if (b.max === undefined || b.plate) { g.globalAlpha = 0.8; g.fillStyle = this.col.lamp; g.fillRect(r[0], r[1], r[2] - r[0], 19); } g.globalAlpha = 1;
      g.font = f1; g.fillStyle = b.c; g.fillText(t, b.x, b.y); if (sub) { g.font = f2; g.fillStyle = b.big ? this.col.mid : b.c; g.fillText(sub, b.x + w + 9, b.y); }
    }
  }
}
