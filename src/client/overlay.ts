import { CFG, compOf, installRuntime, labelOf, onTrace, reactFiber, setMuted, states } from './client.js';
import { Film, History } from './film.js';
import { preview } from '../shared/redact.js';

export function boot(): void { installRuntime(); if (window.top === window || !document.referrer.startsWith(CFG.origin)) (document.readyState === 'loading' ? addEventListener('DOMContentLoaded', overlay, { once: true }) : overlay()); }

/** The page-side half of the experience: point at pixels, and hand the page itself over to become the top film. */
export function overlay(): void {
  const host = document.createElement('xray-overlay'); host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none'; const sh = host.attachShadow({ mode: 'closed' });
  sh.innerHTML = `<style>
    *{box-sizing:border-box;margin:0} :host{font:400 13px/1.35 Geist,system-ui,sans-serif}
    .box{position:fixed;border:1.5px solid #0c3350;background:rgba(136,177,198,.28);box-shadow:0 0 0 1.5px rgba(248,251,250,.85);display:none;transition:all .09s cubic-bezier(.2,.8,.3,1)}
    .comp{border:1.5px dashed #0c3350;background:none}
    .tag{position:fixed;display:none;font:400 13px/1.35 Geist,system-ui,sans-serif;max-width:min(560px,92vw);padding:6px 10px 7px;background:#f8fbfa;color:#0c3350;border-radius:8px;box-shadow:0 6px 24px rgba(12,51,80,.25),0 0 0 1px #a9c0cb;white-space:nowrap}
    .tag b{font-weight:600;font-size:14px}.tag i{font:400 12px/1.3 "Geist Mono",ui-monospace,monospace;color:#37566a;margin-left:9px}.tag em{display:block;font-style:normal;color:#37566a;font-size:12px;margin-top:2px}
    .dock{position:fixed;right:16px;bottom:16px;pointer-events:auto;display:flex;border-radius:20px;background:#f8fbfa;box-shadow:0 4px 20px rgba(12,51,80,.25),0 0 0 1px #a9c0cb}
    button{all:unset;cursor:pointer;color:#0c3350;border-radius:20px;padding:12px 16px;font:500 13px/1 Geist,system-ui,sans-serif}button:hover{background:#e3ecee}button:focus-visible{outline:2px solid #0c3350;outline-offset:2px}
    button[aria-pressed=true]{background:#0c3350;color:#f8fbfa} kbd{font:400 11px "Geist Mono",ui-monospace,monospace;opacity:.65;margin-left:7px}
    iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent;color-scheme:normal;pointer-events:none;opacity:0;visibility:hidden}
    iframe.on{pointer-events:auto;opacity:1;visibility:visible} iframe.side{left:auto;width:min(460px,100vw);box-shadow:-10px 0 40px rgba(12,51,80,.25)}
    @media (prefers-reduced-motion:reduce){*{transition:none!important}}
  </style><div class="box comp"></div><div class="box el"></div><div class="tag" role="status"></div><iframe title="X-RAY" tabindex="-1"></iframe>
  <div class="dock"><button class="last" hidden>Open last trace</button><button class="mode" aria-pressed="false">X-ray<kbd>⌥X</kbd></button></div>`;
  document.documentElement.append(host);
  for (const [n, f] of [['Geist', 'Geist-Variable'], ['Geist Mono', 'GeistMono-Variable']]) try { const ff = new FontFace(n, `url(${CFG.origin}/ui/fonts/${f}.woff2)`, { weight: '100 900' }); void ff.load().then((x) => document.fonts.add(x), () => {}); } catch { /* system font is fine */ }
  const $ = (q: string): HTMLElement => sh.querySelector(q)!; const frame = $('iframe') as HTMLIFrameElement;
  const side = (v: boolean): void => { if (!v && ready && !exploded) send({ type: 'hidden' }); frame.className = v ? 'on side' : ''; $('.dock').style.display = v ? 'none' : ''; };
  let on = false, target: Element | null = null, exploded = false, last = '', capture: 'next' | null = null, ready = false; const queue: any[] = [];
  const send = (m: any): void => { if (!frame.src) frame.src = `${CFG.origin}/?embed=1`; if (ready) frame.contentWindow!.postMessage({ xray: 1, ...m }, CFG.origin); else queue.push(m); };

  interface Info { element: string | null; tag: string; label: string; chain: { name: string; site?: string }[]; props: [string, string][]; state: { name: string; value: string; site?: string }[]; library: boolean; compRect: DOMRect | null }
  const inspect = (el: Element): Info => {
    const tagged = el.closest('[data-xr]'), chain: Info['chain'] = []; let own: any = null;
    for (let f = reactFiber(el); f; f = f.return) if ([0, 1, 11, 14, 15].includes(f.tag)) { const c = compOf(f.type); if (c) { if (!own && c.site) own = f; chain.push(c); } }
    const st: Info['state'] = []; for (let h = own?.memoizedState, i = 0; h && typeof h === 'object' && 'next' in h && i < 100; h = h.next, i++) if (h.queue) { const r = states.get(h.queue.dispatch); st.push({ name: r?.name ?? `state #${i + 1}`, value: preview(h.memoizedState, CFG.values ? 'values' : 'shape'), site: r?.site }); }
    const props = Object.entries(own?.memoizedProps ?? {}).filter(([k]) => k !== 'children').slice(0, 20).map(([k, v]) => [k, /pass|token|secret|auth|key$/i.test(k) && k !== 'key' ? '‹redacted›' : preview(v, CFG.values ? 'values' : 'shape')] as [string, string]);
    let hostEl: Element | null = null; for (let c = own?.child, i = 0; c && i < 50; c = c.child, i++) if (c.tag === 5) { hostEl = c.stateNode; break; }
    return { element: tagged?.getAttribute('data-xr') ?? null, tag: el.tagName.toLowerCase(), label: labelOf(el), chain: chain.slice(0, 24), props, state: st, library: !!chain[0] && !chain[0].site, compRect: hostEl?.getBoundingClientRect() ?? null };
  };
  const place = (b: HTMLElement, r: DOMRect | null): void => { b.style.display = r ? 'block' : 'none'; if (r) Object.assign(b.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` }); };
  const show = (el: Element | null): void => {
    target = el; const t = $('.tag'); if (!el) { place($('.el'), null); place($('.comp'), null); t.style.display = 'none'; return; }
    const i = inspect(el), r = el.getBoundingClientRect(); place($('.el'), r); place($('.comp'), i.compRect);
    const c = i.chain.find((x) => x.site) ?? i.chain[0]; t.textContent = ''; const b = document.createElement('b'), p = document.createElement('i'), e = document.createElement('em');
    b.textContent = c?.name ?? `<${i.tag}>`; p.textContent = (i.element ?? c?.site ?? 'no source mapping').replace(/:\d+$/, ''); e.textContent = 'Click to inspect. Shift-click to run it and follow the signal.'; t.append(b, p, e);
    t.style.display = 'block'; const h = t.offsetHeight, wd = t.offsetWidth; t.style.left = `${Math.max(8, Math.min(r.x, innerWidth - wd - 8))}px`; t.style.top = `${r.y > h + 10 ? r.y - h - 7 : Math.min(r.bottom + 7, innerHeight - h - 8)}px`;
  };
  const setOn = (v: boolean): void => { on = v; $('.mode').setAttribute('aria-pressed', String(v)); document.documentElement.style.cursor = v ? 'crosshair' : ''; if (v) send({ type: 'warm' }); else { show(null); if (!exploded) side(false); } };

  // ── the page becomes a film: a copy of it, mapped onto any quad the visualizer asks for, that can go back through its own history ──
  const past = new History(host); let copy: Film | null = null, page: HTMLElement = document.body;
  let stop: HTMLStyleElement | null = null, saved: { body: string; html: string; rect: DOMRect; light: boolean } | null = null;
  // Print the page like a cyanotype: its luminance is mapped between two inks the visualizer chooses. Dark pages are printed inverted, so every page ends up on the same paper.
  interface Look { lo: number[]; hi: number[]; blend: string; base: string } let svg: SVGSVGElement | null = null, look: Look | null = null, from: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], step = 0;
  const develop = (l: Look): void => {
    if (!saved || JSON.stringify(l) === JSON.stringify(look)) return; look = l; document.documentElement.style.background = l.base; (copy?.frame ?? page).style.mixBlendMode = l.blend;
    if (!svg) { svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('style', 'position:absolute;width:0;height:0'); svg.innerHTML = '<filter id="xray-film" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1"><feColorMatrix type="matrix"/></filter>'; document.documentElement.append(svg); page.style.filter = 'url(#xray-film)'; }
    const m = svg.querySelector('feColorMatrix')!, Y = [0.3, 0.59, 0.11], flip = saved.light !== (l.blend === 'multiply'), start = from, end = l.lo.flatMap((lo, i) => { const d = (l.hi[i] - lo) * (flip ? -1 : 1); return [...Y.map((y) => y * d), flip ? l.hi[i] : lo]; });
    const t0 = performance.now(), len = matchMedia('(prefers-reduced-motion:reduce)').matches ? 1 : 900, my = ++step, tick = (): void => { if (!svg || my !== step) return; const k = Math.min(1, (performance.now() - t0) / len), e = k * k * (3 - 2 * k); from = start.map((v, i) => v + (end[i] - v) * e); m.setAttribute('values', [0, 1, 2].flatMap((r) => [...from.slice(r * 4, r * 4 + 3), 0, from[r * 4 + 3]]).map((v) => v.toFixed(4)).join(' ') + ' 0 0 0 1 0'); if (k < 1) requestAnimationFrame(tick); }; tick();
  };
  const explode = (): void => {
    if (exploded) return; show(null); exploded = true; const live = document.body, r = live.getBoundingClientRect();
    const bg = getComputedStyle(live).backgroundColor, hb = getComputedStyle(document.documentElement).backgroundColor, solid = [bg, hb].find((c) => !/, 0\)|transparent/.test(c)) ?? 'rgb(255,255,255)';
    const [R, G, B] = solid.match(/[\d.]+/g)!.map(Number); saved = { body: live.style.cssText, html: document.documentElement.style.cssText, rect: r, light: R * 0.3 + G * 0.59 + B * 0.11 > 110 };
    try { copy = Film.can() ? new Film(past, live) : null; } catch (e) { console.debug('[xray] could not copy this page, so it is shown live', e); copy = null; document.querySelector('body[data-xray-film]')?.parentElement?.remove(); }
    page = copy?.sheet ?? live; document.documentElement.style.background = solid; document.documentElement.style.overflow = 'hidden'; const b = page.style; if (copy || /, 0\)|transparent/.test(bg)) b.background = solid;
    if (copy) b.clipPath = 'inset(0)'; else { b.clipPath = `inset(${-r.y}px ${Math.max(0, r.right - innerWidth)}px ${Math.max(0, r.bottom - innerHeight)}px ${-r.x}px)`; b.minHeight = `${innerHeight - Math.min(0, r.y)}px`; } b.transformOrigin = '0 0'; b.willChange = 'transform'; b.pointerEvents = 'none';
    // The page has to be the frontmost film, so it goes above the visualizer and lets every click through to it.
    if (!copy && getComputedStyle(live).position === 'static') b.position = 'relative'; (copy?.frame ?? page).style.zIndex = '2147483647'; if (copy) live.style.opacity = '0'; host.style.zIndex = '2147483646'; stop = document.createElement('style'); stop.textContent = 'body *{pointer-events:none!important}'; document.head.append(stop); $('.dock').style.display = 'none';
    void page.offsetWidth; frame.className = 'on'; frame.focus();
  };
  const restore = (): void => { if (!exploded || !saved) return; exploded = false; copy?.remove(); copy = null; page = document.body; document.body.style.cssText = saved.body; if (!saved.body) document.body.removeAttribute('style'); document.documentElement.style.cssText = saved.html; frame.className = ''; saved = null; look = null; from = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]; step++; stop?.remove(); svg?.remove(); svg = null; host.style.zIndex = '2147483647'; $('.dock').style.display = ''; setOn(false); };
  /** Take the copy to a moment, and say where its pixels changed. */
  const rewind = (t: number, tell: boolean): void => {
    if (!copy || !saved) return;
    if (copy.stale(t)) try {
      copy.print(); send({ type: 'since', since: past.since });
    } catch (e) { console.debug('[xray] could not renew the copy of this page', e); }
    const hit = copy.seek(t); if (!tell || !hit.length) return; const top = hit.filter((e) => !hit.some((o) => o !== e && o.contains(e))).slice(0, 24), W = innerWidth * innerHeight;
    const rects = top.map((e) => { let x = 0, y = 0, n: HTMLElement | null = (e instanceof HTMLElement ? e : e.closest('svg')?.parentElement ?? null); const w = n?.offsetWidth ?? 0, h = n?.offsetHeight ?? 0; for (; n && n !== page; n = n.offsetParent as HTMLElement | null) { x += n.offsetLeft - n.scrollLeft; y += n.offsetTop - n.scrollTop; } return [x, y, w, h].map(Math.round); }).filter((r) => r[2] * r[3] > 40 && r[2] * r[3] < W * 0.6);
    if (rects.length) send({ type: 'changed', rects });
  };
  const quad = (q: [number, number][], alpha = 1, clip?: number[]): void => {
    if (!exploded || !saved) return; if (copy && clip) copy.frame.style.clipPath = `inset(${clip.map((v) => `${Math.round(v)}px`).join(' ')})`; const W = innerWidth, H = innerHeight, [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q; // tl tr br bl
    const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1; if (Math.abs(den) < 1e-6) { page.style.opacity = '0'; return; }
    const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den; const a = (x1 - x0 + g * x1) / W, b = (x3 - x0 + h * x3) / H, d = (y1 - y0 + g * y1) / W, e = (y3 - y0 + h * y3) / H;
    const { x, y } = copy ? { x: 0, y: 0 } : saved.rect; page.style.transform = `translate(${-x}px,${-y}px) matrix3d(${a},${d},0,${g / W},${b},${e},0,${h / H},0,0,1,0,${x0},${y0},0,1) translate(${x}px,${y}px)`; page.style.opacity = alpha < 1 ? String(alpha) : ''; // another layer has the stage
  };

  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.origin !== CFG.origin || !e.data?.xray) return; const m = e.data;
    if (m.type === 'ready') { ready = true; for (const q of queue.splice(0)) send(q); }
    else if (m.type === 'quad') quad(m.q, m.alpha, m.clip); else if (m.type === 'at') rewind(m.t, m.tell); else if (m.type === 'look') develop(m.look); else if (m.type === 'close') restore(); else if (m.type === 'hide') { side(false); if (on) show(null); }
    else if (m.type === 'run' && target) { const el = target as HTMLElement; side(false); runAndFollow(el); }
    else if (m.type === 'pick') { const el = [...document.querySelectorAll('[data-xr]')].find((x) => x.getAttribute('data-xr') === m.element); if (el) show(el); }
  });
  let waiting: ((t: string) => void) | null = null;
  onTrace.push((t) => { last = t; $('.last').hidden = false; if (waiting) { const f = waiting; waiting = null; f(t); } });
  const follow = (at?: MouseEvent): void => {
    const mine = waiting = (t) => { setTimeout(() => { explode(); send({ type: 'trace', id: t, since: copy ? past.since : null }); }, 60); };
    setTimeout(() => { if (waiting === mine) say('Nothing in your code answered that click. Try a button.', at); }, 350); setTimeout(() => { if (waiting === mine) waiting = null; }, 1500);
  };
  const runAndFollow = (el: HTMLElement): void => { setOn(false); follow(); el.click(); };
  /** A short message beside the pointer. X-ray mode stays on, so the next try is one click away. */
  let quiet = 0; const say = (s: string, at?: MouseEvent): void => { show(null); const t = $('.tag'); t.textContent = s; t.style.display = 'block'; t.style.left = `${Math.max(8, Math.min((at?.clientX ?? 8) + 12, innerWidth - t.offsetWidth - 8))}px`; t.style.top = `${Math.max(8, Math.min((at?.clientY ?? 8) + 14, innerHeight - t.offsetHeight - 8))}px`; const until = quiet = performance.now() + 2600; setTimeout(() => { if (quiet === until && !target) t.style.display = 'none'; }, 2600); };

  const inside = (e: Event): boolean => e.composedPath().includes(host);
  addEventListener('mousemove', (e) => { if (on && !exploded && !waiting && performance.now() > quiet - 1200 && !inside(e) && !frame.classList.contains('on')) { const el = document.elementFromPoint(e.clientX, e.clientY); if (el && el !== target && el !== document.documentElement) show(el); } }, { capture: true, passive: true });
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const) addEventListener(type, (e) => {
    if (!on || exploded || inside(e) || capture) return;
    if ((e as MouseEvent).shiftKey) { if (type === 'click') { show(null); follow(e as MouseEvent); } return; }
    e.preventDefault(); e.stopImmediatePropagation();
    if (type === 'click') { const el = document.elementFromPoint((e as MouseEvent).clientX, (e as MouseEvent).clientY); if (el) { show(el); const { compRect: _c, ...i } = inspect(el); send({ type: 'inspect', ...i }); side(true); } }
  }, true);
  addEventListener('keydown', (e) => { if (e.altKey && e.code === 'KeyX') { e.preventDefault(); if (exploded) send({ type: 'collapse' }); else setOn(!on); } else if (e.key === 'Escape' && !exploded && (on || frame.classList.contains('on'))) { if (frame.classList.contains('on')) side(false); else setOn(false); } }, true);
  $('.mode').onclick = () => setOn(!on); $('.last').onclick = () => { if (last) { explode(); send({ type: 'trace', id: last, since: copy ? past.since : null }); } };
  addEventListener('scroll', () => { if (on && target && !exploded) show(target); }, { capture: true, passive: true });
  void setMuted;
}
