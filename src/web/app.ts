import type { Finding, Graph, TraceSummary } from '../shared/types.js';
import { api, h } from './dom.js';
import { ms, systemScene, traceScene, type FullTrace } from './layout.js';
import { Panel, type AppState, type Host } from './panel.js';
import { Scene, type Item, type SceneData } from './scene.js';
import { Timeline } from './timeline.js';

const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!; const embed = new URLSearchParams(location.search).has('embed'), body = document.body, still = matchMedia('(prefers-reduced-motion: reduce)').matches; if (embed) body.classList.add('embed');
const scene = new Scene($<HTMLCanvasElement>('#scene')), time = new Timeline($<HTMLCanvasElement>('#lanes')); scene.embedPage = embed;
type View = 'system' | 'trace';
let view: View = 'system', traces: TraceSummary[] = [], graph: Graph = { nodes: [], edges: [], files: 0, version: 0 }, trace: FullTrace | null = null, state!: AppState, leaving = false, exploded = false, refresh = 0, /** earliest moment the page can show, or null if it can only show the present */ since: number | null = null;
const parentOrigin = (location.ancestorOrigins as DOMStringList | undefined)?.[0] ?? '*', tell = (m: object): void => { if (embed) parent.postMessage({ xray: 1, ...m }, parentOrigin); };
const small = (): boolean => innerWidth <= 900;

const host: Host = {
  get state() { return state; }, get graph() { return graph; }, get trace() { return trace; }, embed,
  goSpan(id, t) { void (async () => { if (t && t !== trace?.id || view !== 'trace') { const w = t ?? trace?.id; if (!w) return; await openTrace(w); } const s = trace?.spans.find((x) => x.id === id); if (!s || !trace) return; const i = scene.data.items.find((x) => x.span === id) ?? scene.data.items.find((x) => x.plane > 0 && !!x.site && x.site === s.s) ?? (s.k === 'db' ? scene.data.items.find((x) => x.site === `table:${(s.q?.tables as string[])?.[0]?.toLowerCase()}`) : undefined); scene.selected = i?.id ?? null; time.selected = id; time.draw(); scene.touch(); panel.span(s, trace); })(); },
  goSite(id) { if (!graph.nodes.some((n) => n.id === id)) { panel.site(id); return; } if (body.classList.contains('inspect')) { panel.site(id); return; } if (view !== 'system') setView('system', true); scene.lit = null; scene.selected = id; scene.reveal(id); panel.site(id); },
  goHome() { scene.selected = null; time.selected = null; scene.lit = null; scene.touch(); time.draw(); if (view === 'trace' && trace) panel.recording(trace); else panel.home(); },
  light(m) { if (m && view !== 'system' && !body.classList.contains('inspect')) setView('system', true); scene.lit = m; if (m) scene.isolate(null); scene.touch(); },
  run() { tell({ type: 'run' }); }, play() { time.play(); }, openTrace(id) { void openTrace(id); },
  latest() { return traces[0]?.id; },
  earlier() { return traces.find((t) => trace && t.id !== trace.id && t.name === trace.name && t.started < trace.started) ?? null; },
  fixed(f: Finding, p) { if (!trace || view !== 'trace') return; const k = p ? p.after.ms / p.before.ms : 1, m = p ? new Map(f.spans.map((id) => [id, (trace!.spans.find((s) => s.id === id)?.d ?? 0) * k])) : null; time.proof = m; time.draw(); scene.become(annotate(trace, m)); },
  pageNote() { return !exploded || pageKnown() ? null : since === null ? 'This page cannot be copied, so it stays as it is now while the code replays.' : 'The page loaded after this recording began, so it stays as it is now while the code replays.'; },
};
const panel = new Panel($('#panel'), host);
const pageKnown = (): boolean => since !== null && !!trace && trace.started >= since - 1;

// ── phone: the details are a sheet you can drag ──
let stop = 1; const stops = (): number[] => [92, Math.round(innerHeight * 0.38), innerHeight - 64], sheet = (px: number): void => { document.documentElement.style.setProperty('--sheet', `${Math.round(px)}px`); body.classList.toggle('covered', px > innerHeight - 200); };
const settle = (i: number): void => { stop = i; if (small()) sheet(stops()[i]); else document.documentElement.style.removeProperty('--sheet'); insets(); scene.fit(); };
{ const g = $('#grab'); let y0 = 0, h0 = 0, moved = false; g.onpointerdown = (e) => { g.setPointerCapture(e.pointerId); y0 = e.clientY; h0 = stops()[stop]; moved = false; }; g.onpointermove = (e) => { if (!g.hasPointerCapture(e.pointerId)) return; if (Math.abs(e.clientY - y0) > 5) moved = true; if (moved) { body.classList.add('dragging'); sheet(Math.max(70, Math.min(innerHeight - 64, h0 + y0 - e.clientY))); } }; g.onpointerup = (e) => { body.classList.remove('dragging'); if (!moved) return; const at = h0 + y0 - e.clientY, l = stops(); settle(l.reduce((b, v, i) => Math.abs(v - at) < Math.abs(l[b] - at) ? i : b, 0)); }; g.onclick = () => { if (!moved) settle((stop + 1) % 3); moved = false; }; }

function insets(): void {
  const s = small(), tr = view === 'trace', side = 400; scene.edge = s ? innerWidth : innerWidth - side; scene.left = s || embed && tr ? 0 : 236;
  scene.insets = s ? { l: 0, r: tr ? 46 : 0, t: 62, b: Math.min(innerHeight * 0.38, stops()[stop]) + (tr ? 148 : 0) } : { l: embed && tr ? 14 : 240, r: side + (tr ? 86 : 0), t: 66, b: tr ? 204 : 0 };
}
const press = (): void => { for (const b of document.querySelectorAll<HTMLElement>('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.view === view)); };
/** `keep` leaves the panel alone: lighting up the map must never throw away what someone is reading or editing. */
function setView(v: View, keep = false, start?: 'flat'): void {
  if (v === 'trace' && !trace) { const t = traces[0]; if (t) void openTrace(t.id); else { panel.message('No recordings yet', 'Open your app and click something. The recording appears here as soon as the action finishes.'); } return; }
  view = v; body.classList.toggle('trace', v === 'trace'); $('#strip').hidden = v !== 'trace'; press(); insets(); time.pause(); scene.playhead = null;
  if (v === 'system') { if (exploded) { exploded = false; scene.embedPage = false; body.classList.remove('embed'); tell({ type: 'quad', q: [[0, 0], [0, 0], [0, 0], [0, 0]] }); } scene.set(systemScene(graph), start); if (!keep) panel.home(); } else { scene.set(annotate(trace!)); time.set(trace!); if (!keep) panel.recording(trace!); } reel();
}
async function openTrace(id: string, from?: 'flat'): Promise<void> {
  try { trace = await api<FullTrace>(`trace?id=${encodeURIComponent(id)}`); } catch (e) { panel.message('That recording is gone', (e as Error).message); return; }
  view = 'trace'; body.classList.add('trace'); body.classList.remove('inspect'); $('#strip').hidden = false; press(); insets(); scene.set(annotate(trace), from); time.set(trace); panel.recording(trace); reel();
}
/** The slowest real problem gets its share of the total written next to it. */
function annotate(t: FullTrace, proof: Map<string, number> | null = null): SceneData {
  const d = traceScene(t, proof, small() ? 3 : 9); for (const i of d.items) if (i.hot && i.times) { const sum = i.times.reduce((a, [x, y]) => a + y - x, 0), n = i.count! > 1 ? `×${i.count}  ` : ''; if (proof?.size && i.span && proof.has(i.span)) i.sub = small() ? `${i.sub}, on a copy` : `${i.sub}, measured on a copy`; else i.sub = small() ? `${n}${ms(sum)}` : `${n}${ms(sum)}, ${Math.round(sum / Math.max(.01, t.dur) * 100)}% of total`; } return d;
}
function reel(): void {
  const el = $('#reel'); if (!traces.length) { el.replaceChildren(h('p', {}, 'Recordings appear here when you use your app.')); return; }
  // The same quiet request over and over (polling, health checks) becomes one row, so it cannot bury what you did.
  const rows: { t: TraceSummary; n: number }[] = []; for (const t of traces) { const l = rows[rows.length - 1]; if (l && l.t.name === t.name && !t.findings && !l.t.findings && t.status !== 'error' && l.t.status !== 'error') { l.n++; if (t.id === trace?.id) l.t = t; } else if (rows.length < 80) rows.push({ t, n: 1 }); else break; }
  el.replaceChildren(...rows.map(({ t, n }) => h('button', { 'aria-current': view === 'trace' && t.id === trace?.id ? 'true' : undefined, class: t.status === 'error' ? 'bad' : t.findings ? 'warn' : '', onclick: () => void openTrace(t.id) }, h('b', {}, t.name), h('span', {}, ms(t.dur)), h('small', {}, n > 1 ? `${n} in a row, latest ${note(t)}` : note(t)))));
}
const note = (t: TraceSummary): string => t.live ? 'Recording' : t.status === 'error' ? 'Failed' : t.findings ? `${t.findings} ${t.findings === 1 ? 'problem' : 'problems'}` : new Date(t.started).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
function leave(): void { if (leaving) return; if (!exploded) { tell({ type: 'close' }); return; } leaving = true; time.pause(); tell({ type: 'at', t: Infinity, tell: false }); body.classList.add('leaving'); scene.focus = null; scene.collapse(); setTimeout(() => { tell({ type: 'close' }); leaving = false; exploded = false; body.classList.remove('leaving', 'trace'); attend(); }, still ? 0 : 560); }

// ── the page itself is the front film ──
const look = (): void => { const c = getComputedStyle(document.documentElement), rgb = (n: string): number[] => { const x = parseInt(c.getPropertyValue(n).trim().slice(1), 16); return [x >> 16 & 255, x >> 8 & 255, x & 255].map((v) => v / 255); }, neg = c.getPropertyValue('--print').trim() === 'negative'; tell({ type: 'look', look: neg ? { lo: [0.03, 0.1, 0.15], hi: rgb('--ink'), blend: 'screen', base: c.getPropertyValue('--base').trim() } : { lo: rgb('--ink'), hi: [0.85, 0.92, 0.945], blend: 'multiply', base: c.getPropertyValue('--base').trim() } }); };
const flip = (): void => { const r = document.documentElement, dark = r.dataset.film === 'dark'; if (dark) delete r.dataset.film; else r.dataset.film = 'dark'; try { localStorage.setItem('xray-film', dark ? '' : 'dark'); } catch { /* private mode */ } scene.theme(); time.draw(); if (exploded) look(); };
try { if (localStorage.getItem('xray-film') === 'dark') document.documentElement.dataset.film = 'dark'; } catch { /* private mode */ } scene.theme();
// The film stops where the panel and the timeline begin, wherever they are on their way in or out.
scene.onQuad = (q, alpha) => { if (exploded) tell({ type: 'quad', q, alpha, clip: [0, small() ? 0 : Math.max(0, innerWidth - $('#sheet').getBoundingClientRect().left), Math.max(0, innerHeight - $('#strip').getBoundingClientRect().top), 0] }); };
scene.onPick = (i: Item | null) => { if (!i) { host.goHome(); return; } if (i.group) { panel.home(); return; } if (view === 'trace' && trace) { const s = trace.spans.find((x) => x.id === i.span); if (s) { time.pause(); time.selected = s.id; time.draw(); panel.span(s, trace); } } else if (i.site) panel.site(i.site); if (small() && stop === 0) settle(1); };
const tip = (x: number, y: number, ...k: (string | Node)[]): void => { const t = $('#tip'); t.hidden = !k.length; if (!k.length) return; t.replaceChildren(...k); t.style.left = `${Math.min(x + 14, innerWidth - t.offsetWidth - 8)}px`; t.style.top = `${y + 16 + t.offsetHeight > innerHeight ? y - t.offsetHeight - 12 : y + 16}px`; };
const place = (s: string | undefined): string => s && !s.startsWith('table:') ? s.replace(/:\d+$/, '') : '';
scene.onHover = (i, x, y) => { if (!i || i.group) tip(0, 0); else tip(x, y, i.label + (i.sub ? `  ${i.sub}` : ''), h('code', {}, place(i.site) || (i.tone === 'observed' ? 'Observed' : 'Only seen in the source'))); };
time.onHover = (s, x, y) => { if (!s) tip(0, 0); else tip(x, y, `${s.n}  ${ms(s.d)}`, h('code', {}, place(s.s) || (s.q?.sql ? String(s.q.sql).slice(0, 90) : 'Observed'))); };
let shown = 0; time.onSeek = (v) => { const end = v >= (trace?.dur ?? 0) && !time.playing; scene.pulseMs = time.pulse; scene.playhead = end ? null : v; scene.touch(); $('#clock').textContent = `${v.toFixed(v < 100 ? 1 : 0)} ms`; if (exploded && pageKnown()) tell({ type: 'at', t: trace!.started + v + (end ? 40 : 0), tell: time.playing && v > shown }); shown = v; };
time.onPick = (s) => host.goSpan(s.id); time.onState = () => { const p = time.playing ? 'Pause' : 'Play'; $('#play').textContent = p; $('#play').setAttribute('aria-label', p); const x = time.slowdown; $('#pace').textContent = time.t ? x > 1.5 ? `of ${ms(time.t.dur)}, ${small() ? '' : 'shown '}${x >= 10 ? Math.round(x) : x.toFixed(1)}× slower` : `of ${ms(time.t.dur)}` : ''; if (!time.playing && time.t && time.head >= time.t.dur) { scene.playhead = null; scene.touch(); } };
$('#play').onclick = () => { if (time.playing) time.pause(); else time.play(); };
for (const b of document.querySelectorAll<HTMLElement>('.seg button')) b.onclick = () => setView(b.dataset.view as View);
$('#close').hidden = !embed; $('#close').onclick = leave;
const all = (): void => { scene.lit = null; scene.isolate(null); }, walk = (d: 1 | -1): void => { const i = scene.step(d); if (i) scene.onPick(i); };

// ── one field to find, ask or run ──
interface Hit { label: string; note: string; key?: boolean; go: () => void }
const commands = (): Hit[] => {
  const l: (Hit | false | null)[] = [
    view === 'trace' && { label: time.playing ? 'Pause' : 'Play the recording', note: 'Space', key: true, go: () => $('#play').click() }, view === 'trace' && { label: 'Go to the start', note: 'time 0', go: () => { time.pause(); time.seek(0); } },
    view === 'trace' && !!trace?.findings.length && { label: 'Show the biggest problem', note: ms(trace.findings[0].costMs), go: () => host.goSpan(trace!.findings[0].spans[0]) }, view === 'trace' && !!trace?.findings.some((f) => f.index) && { label: 'Test the fix on a copy', note: 'safe', go: () => { host.goHome(); $<HTMLButtonElement>('#panel .act.dye')?.click(); } },
    ...scene.data.planes.map((p, i) => ({ label: `Open ${p.name}`, note: String(i + 1), key: true, go: () => scene.isolate(i) })), { label: 'Show all films', note: '0', key: true, go: all }, view !== 'system' && { label: 'Show the whole system', note: '', go: () => setView('system') }, view === 'system' && traces.length > 0 && { label: 'Show the latest recording', note: traces[0].name, go: () => void openTrace(traces[0].id) },
    { label: document.documentElement.dataset.film === 'dark' ? 'Use light films' : 'Use dark films', note: '', go: flip }, { label: 'Keyboard and mouse', note: '?', key: true, go: () => panel.help() }, embed && { label: 'Close X-RAY', note: 'Esc', key: true, go: leave }]; return l.filter((x): x is Hit => !!x);
};
const q = $<HTMLInputElement>('#q'), hits = $('#hits'); let sel = 0, found: Hit[] = [];
const search = (): void => {
  const s = q.value.trim().toLowerCase(), score = (l: string): number => { const x = l.toLowerCase(); return x === s ? 0 : x.startsWith(s) ? 1 : x.includes(s) ? 2 : 9; }; sel = 0;
  if (!s) found = commands(); else {
    const words = s.split(/\s+/), cmd = commands().filter((c) => words.every((w) => c.label.toLowerCase().includes(w))).slice(0, 4), sites = graph.nodes.map((x) => ({ x, r: Math.min(score(x.label), (x.file ?? '').toLowerCase().includes(s) ? 3 : 9) })).filter((x) => x.r < 9).sort((a, b) => a.r - b.r || b.x.seen - a.x.seen).slice(0, 8).map(({ x }) => ({ label: x.label, note: x.file ? `${x.file}:${x.line}` : 'table', go: () => host.goSite(x.id) })), rec = traces.filter((t) => t.name.toLowerCase().includes(s)).slice(0, 3).map((t) => ({ label: t.name, note: `${ms(t.dur)}, ${note(t).toLowerCase()}`, go: () => void openTrace(t.id) })), ask = { label: `Ask “${q.value.trim()}”`, note: '', go: () => panel.askNow(text) }, text = q.value.trim(), asks = /\?$|^(why|what|how|where|who|when|which|does|is|can|explain|teach|walk)\b/i.test(s) && words.length > 1; found = asks ? [ask, ...cmd, ...sites, ...rec] : [...cmd, ...sites, ...rec, ask];
  } paint();
};
const paint = (): void => { hits.hidden = false; q.setAttribute('aria-expanded', 'true'); hits.replaceChildren(...found.map((f, i) => h('li', { role: 'option', id: `hit${i}`, 'aria-selected': String(i === sel), onpointermove: () => { if (sel !== i) { sel = i; mark(); } }, onmousedown: (e: Event) => { e.preventDefault(); choose(i); } }, h('span', {}, f.label), f.note && h(f.key ? 'kbd' : 'small', {}, f.note)))); mark(); clear(); };
/** The page film lies above this interface, so it steps aside when a list opens over it. */
const clear = (): void => { const r = hits.getBoundingClientRect(), p = scene.pageQuad(), xs = p.map((v) => v[0]), ys = p.map((v) => v[1]); scene.pageHidden = exploded && !hits.hidden && Math.min(...xs) < r.right && Math.max(...xs) > r.left && Math.min(...ys) < r.bottom && Math.max(...ys) > r.top; };
const mark = (): void => { [...hits.children].forEach((e, i) => { e.setAttribute('aria-selected', String(i === sel)); if (i === sel) e.scrollIntoView({ block: 'nearest' }); }); q.setAttribute('aria-activedescendant', `hit${sel}`); };
const shut = (): void => { hits.hidden = true; scene.pageHidden = false; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); }, choose = (i: number): void => { const f = found[i]; shut(); q.value = ''; q.blur(); f?.go(); };
q.oninput = search; q.onfocus = search; q.onblur = shut; q.onkeydown = (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % Math.max(1, found.length); mark(); } else if (e.key === 'Enter') choose(sel); else if (e.key === 'Escape') { q.value = ''; q.blur(); e.stopPropagation(); } };
addEventListener('keydown', (e) => {
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); q.focus(); return; } const el = e.target as HTMLElement; if (el.matches?.('input,textarea') || e.metaKey || e.ctrlKey) return; const onButton = el.matches?.('button,summary'), scrolls = !!el.closest?.('.src,#panel') && !onButton;
  if (e.key === 'Escape') { if (body.classList.contains('inspect')) tell({ type: 'hide' }); else if (scene.back()) { /* one step out */ } else if (scene.selected || scene.lit) host.goHome(); else if (embed) leave(); }
  else if (e.altKey && e.code === 'KeyX') { if (embed) leave(); } else if (body.classList.contains('inspect')) return; else if (e.key === '0') all(); else if (e.key >= '1' && e.key <= String(Math.min(9, scene.data.planes.length))) scene.isolate(+e.key - 1); else if (e.key === '/') { e.preventDefault(); q.focus(); } else if (e.key === '?') panel.help();
  else if (e.key === ' ' && view === 'trace' && !onButton) { e.preventDefault(); $('#play').click(); } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && view === 'trace' && !scrolls) { e.preventDefault(); time.step(e.key === 'ArrowRight' ? 1 : -1); } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !scrolls) { e.preventDefault(); walk(e.key === 'ArrowDown' ? 1 : -1); }
});
addEventListener('resize', () => settle(stop));
addEventListener('message', (e) => {
  if (!embed || e.source !== parent || !e.data?.xray) return; const m = e.data;
  if (m.type === 'inspect') { body.classList.add('inspect'); attend(); void ready.then(() => panel.inspect(m)); } else if (m.type === 'since') since = m.since; else if (m.type === 'hidden') { body.classList.remove('inspect'); attend(); } else if (m.type === 'collapse') leave(); else if (m.type === 'changed') scene.flash(m.rects);
  else if (m.type === 'trace') { body.classList.add('embed', 'arriving'); body.classList.remove('inspect'); scene.embedPage = true; exploded = true; since = m.since; attend(); void ready.then(async () => { look(); await openTrace(m.id, 'flat'); requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove('arriving'))); if (!still) setTimeout(() => { if (exploded && view === 'trace' && !scene.selected) time.play(); }, 700); }); }
});
// A browser opens at most six connections to one address. A tab that nobody is looking at must not hold one, or enough open tabs would stop the app itself from loading.
let live: AbortController | null = null, evicted = false;
const watching = (): boolean => !document.hidden && !evicted && (!embed || exploded || !body.classList.contains('embed') || body.classList.contains('inspect'));
async function connect(): Promise<void> {
  if (live || !watching()) return; const c = live = new AbortController();
  try { const r = await fetch('/api/stream', { signal: c.signal, headers: { 'x-xray-token': (window as any).__UI_TOKEN__ } }), rd = r.body!.pipeThrough(new TextDecoderStream()).getReader(); void catchUp(); let b = ''; for (;;) { const { value, done } = await rd.read(); if (done) break; b += value; const p = b.split('\n\n'); b = p.pop()!; for (const x of p) if (x.startsWith('data: ')) on(JSON.parse(x.slice(6))); } } catch { /* server restarting, or this tab was hidden */ }
  live = null; if (watching()) setTimeout(() => void connect(), 1500);
}
const attend = (): void => { if (watching()) void connect(); else live?.abort(); };
/** Whatever happened while nobody was looking. */
async function catchUp(): Promise<void> { const l = await api<TraceSummary[]>('traces').catch(() => null); if (l && (l.length !== traces.length || l[0]?.id !== traces[0]?.id)) { traces = l; reel(); on({ type: 'graph', data: null }); } }
document.addEventListener('visibilitychange', attend); for (const e of ['focus', 'pointerdown'] as const) addEventListener(e, () => { evicted = false; attend(); });
function on(m: { type: string; data: any }): void {
  if (m.type === 'evicted') { evicted = true; return; }
  if (m.type === 'cleared') { traces = []; trace = null; reel(); setView('system'); return; }
  if (m.type === 'trace') { const i = traces.findIndex((t) => t.id === m.data.id); if (i >= 0) traces[i] = m.data; else traces.unshift(m.data); traces.sort((a, b) => b.started - a.started); reel(); if (trace?.id === m.data.id && view === 'trace' && (m.data.spanCount !== trace!.spans.length || m.data.gapCount !== trace!.gaps.length || m.data.findings !== trace!.findings.length)) void grow(m.data.id); }
  if (m.type === 'index') panel.forget(); clearTimeout(refresh); refresh = window.setTimeout(async () => { graph = await api('graph'); if (view === 'system' && !body.classList.contains('embed') && scene.focus === null && !scene.selected && !scene.lit) { scene.become(systemScene(graph)); if (panel.atHome) panel.home(); } }, 350);
}
/** Late server spans join a recording that is already on screen, without moving the camera or restarting playback. */
async function grow(id: string): Promise<void> { const n = await api<FullTrace>(`trace?id=${id}`); if (trace?.id !== id || n.spans.length < trace.spans.length) return; const typing = !!document.querySelector<HTMLInputElement>('#ask input')?.value;
  if (n.spans.length === trace.spans.length) { trace = n; scene.become(annotate(n)); if (!scene.selected && panel.atHome && !typing) panel.recording(n); return; } // only what is known about it changed, for example what could not be observed
  const was = time.playing, at = time.head, full = at >= trace.dur, sel0 = scene.selected, planes = scene.data.planes.length, idle = !scene.selected; trace = n; const d = annotate(n); if (d.planes.length === planes) scene.become(d); else { const cam = { ...scene.cam }; scene.set(d); scene.cam = cam; scene.selected = sel0; } time.set(n); if (was) { time.head = at; time.play(); } else if (!full) time.seek(at); if (idle && panel.atHome && !typing) panel.recording(n); }
const ready = (async () => { state = await api('state'); [graph, traces] = await Promise.all([api('graph'), api('traces')]); $('#project').textContent = state.project; document.title = `${state.project}, X-RAY`; if (small()) sheet(stops()[stop]); if (!body.classList.contains('inspect') && !exploded) { insets(); if (embed) scene.data = { planes: [], items: [], wires: [], W: innerWidth, H: innerHeight }; else { const want = new URLSearchParams(location.search).get('trace'); if (want) await openTrace(want, 'flat'); else setView('system', false, 'flat'); } } reel(); attend(); })().catch((e) => { panel.message('X-RAY could not load', e.message); throw e; });
(window as any).__xrayUi = { scene, time, open: (id: string) => ready.then(() => openTrace(id)) }; void ready.then(() => tell({ type: 'ready' }));
