/** The page's own history. Every DOM change is kept with its time, so a copy of the page can be taken back to any moment of a recording.
 *  Only the copy is ever rewound. The real page, its state and its framework never notice. Nothing here leaves the browser. */
interface Change { n: Node; kind: 'kids' | 'attr' | 'text'; add?: Node[]; gone?: Node[]; prev?: Node | null; next?: Node | null; ns?: string | null; name?: string; was?: string | null; now?: string | null }
interface Batch { at: number; l: Change[]; fields?: [Element, string, string][] }
const MAX = 4000, FIELD = 'input,textarea,select';
const now = (): number => performance.timeOrigin + performance.now();

export class History {
  private log: Batch[] = []; private size = 0; private n = 0; /** changes before this moment are no longer known */ since = now(); private mo: MutationObserver; private values = new WeakMap<Element, string>();
  constructor(private ignore: Node) {
    this.mo = new MutationObserver((l) => this.take(l)); this.mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true, characterDataOldValue: true });
    for (const e of document.querySelectorAll(FIELD)) this.values.set(e, val(e)); document.addEventListener('input', (e) => { if (e.target instanceof Element && e.target.matches(FIELD)) this.push({ at: now(), l: [], fields: this.typed([e.target]) }); }, { capture: true, passive: true });
  }
  /** What someone types is a property, not a DOM change, so it needs its own note. Passwords are never read. */
  private typed(l: Iterable<Element>): [Element, string, string][] { const o: [Element, string, string][] = []; for (const e of l) { const v = val(e), was = this.values.get(e) ?? ''; if (v !== was) { o.push([e, was, v]); this.values.set(e, v); } } return o; }
  private take(l: MutationRecord[]): void {
    const o: Change[] = []; for (const r of l) { if (r.target === this.ignore) continue; if (r.type === 'childList') o.push({ n: r.target, kind: 'kids', add: [...r.addedNodes], gone: [...r.removedNodes], prev: r.previousSibling, next: r.nextSibling }); else if (r.type === 'attributes') o.push({ n: r.target, kind: 'attr', ns: r.attributeNamespace, name: r.attributeName!, was: r.oldValue }); else o.push({ n: r.target, kind: 'text', was: r.oldValue }); }
    if (o.length) this.push({ at: now(), l: o, fields: this.typed(document.querySelectorAll(FIELD)) });
  }
  private push(b: Batch): void { if (!b.l.length && !b.fields?.length) return; this.log.push(b); this.n++; this.size += b.l.length + 1; while (this.size > MAX && this.log.length > 1) { const d = this.log.shift()!; this.size -= d.l.length + 1; this.since = d.at; } }
  /** goes up with every change */
  get count(): number { this.take(this.mo.takeRecords()); return this.n; }
  /** The history up to this instant, with the "after" value of each change filled in by walking back from the present. */
  freeze(): Batch[] {
    this.take(this.mo.takeRecords()); const cur = new Map<Node, Map<string, string | null>>(); const out = this.log.map((b) => ({ ...b, l: b.l.map((c) => ({ ...c })) }));
    for (let i = out.length - 1; i >= 0; i--) for (let j = out[i].l.length - 1; j >= 0; j--) { const c = out[i].l[j]; if (c.kind === 'kids') continue; const k = c.kind === 'text' ? '#' : `${c.ns ?? ''}|${c.name}`, m = cur.get(c.n) ?? cur.set(c.n, new Map()).get(c.n)!; c.now = m.has(k) ? m.get(k)! : c.kind === 'text' ? (c.n as CharacterData).data : (c.n as Element).getAttributeNS(c.ns ?? null, c.name!); m.set(k, c.was ?? null); }
    return out;
  }
}
/** Its insides are its own: copying it would run its code, or lose what it draws. */
const opaque = (e: Element): boolean => !!e.shadowRoot || e.localName.includes('-') && !!customElements.get(e.localName);
const val = (e: Element): string => { const i = e as HTMLInputElement; return i.type === 'password' ? '•'.repeat(i.value.length) : i.type === 'checkbox' || i.type === 'radio' ? String(i.checked) : i.type === 'file' ? '' : i.value; };
const setVal = (e: Element, v: string): void => { const i = e as HTMLInputElement; try { if (i.type === 'checkbox' || i.type === 'radio') i.checked = v === 'true'; else if (i.type !== 'file') i.value = v; } catch { /* a field type that refuses text */ } };

/** A printed copy of the page that can move through its history. */
export class Film {
  body!: HTMLBodyElement; /** clips the film to the part of the screen it may cover */ readonly frame = document.createElement('div'); /** the page's window: what the visualizer moves */ readonly sheet = document.createElement('div'); private scroll = document.createElement('div'); private map = new WeakMap<Node, Node>(); private at = 0; private style: HTMLStyleElement; private log: Batch[] = []; private made = 0; private seen = 0;
  /** Pages this cannot copy faithfully are shown live instead: copying a custom element would run its code. The size limit is measured: 42,000 elements copy in about 0.12 s and still move at 60 frames per second. */
  static can(): boolean { const l = [...document.body.getElementsByTagName('*')]; return l.length < 60_000 && !l.some((e) => { if (!opaque(e)) return false; const r = e.getBoundingClientRect(); return r.width * r.height > 0; }); }
  constructor(private h: History, private live: HTMLElement) {
    this.style = document.createElement('style'); this.style.textContent = `body[data-xray-film],body[data-xray-film] *{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition:none!important}`; document.head.append(this.style);
    Object.assign(this.frame.style, { position: 'fixed', inset: '0', pointerEvents: 'none', margin: '0', padding: '0', border: '0' });
    // The sheet is as large as the window and moves as one piece, so fixed elements hold on to it. The scroller inside it scrolls as the page did, so sticky ones stick. The browser places both, at every moment of the replay.
    Object.assign(this.sheet.style, { position: 'absolute', inset: '0', boxSizing: 'border-box', margin: '0', padding: '0', border: '0 solid transparent', borderRightWidth: `${innerWidth - document.documentElement.clientWidth}px`, transform: 'translateZ(0)' });
    Object.assign(this.scroll.style, { position: 'absolute', inset: '0', overflow: 'hidden', margin: '0', padding: '0', border: '0' }); this.sheet.append(this.scroll); this.frame.append(this.sheet); document.documentElement.append(this.frame); this.print();
  }
  /** The copy knows nothing that happened after it was made. An action can still be running then, so its ending needs a new copy. */
  stale(t: number): boolean { return t > this.made && this.h.count !== this.seen; }
  /** Copies the page as it is now, in place of the copy before it. */
  print(): void {
    const live = this.live, r = live.getBoundingClientRect(); this.map = new WeakMap(); this.log = this.h.freeze(); this.at = this.log.length; this.made = now(); this.seen = this.h.count;
    const b = this.copy(live) as HTMLBodyElement; b.setAttribute('data-xray-film', ''); b.setAttribute('aria-hidden', 'true'); b.inert = true;
    Object.assign(b.style, { position: 'absolute', margin: '0', left: `${r.x + scrollX}px`, top: `${r.y + scrollY}px`, width: `${r.width}px`, height: `${r.height}px`, boxSizing: 'border-box', opacity: '' }); this.scroll.replaceChildren(b); this.body = b; this.scroll.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' }); this.settle(live);
  }
  /** Copies a node without anything that could act: no scripts, no inline handlers, no frames, no shared radio groups. */
  private copy(n: Node): Node {
    const old = this.map.get(n); if (old) return old; let c: Node;
    if (n instanceof HTMLIFrameElement || n instanceof HTMLObjectElement || n instanceof HTMLEmbedElement || n instanceof Element && opaque(n)) { const r = n.getBoundingClientRect(); c = document.createElement('div'); (c as HTMLElement).className = n.className; Object.assign((c as HTMLElement).style, { width: `${r.width}px`, height: `${r.height}px`, display: 'inline-block' }); } else if (n instanceof HTMLScriptElement) { c = document.createElement('script'); (c as HTMLScriptElement).type = 'text/plain'; } else {
      c = n.cloneNode(false); if (c instanceof Element) { for (const a of [...c.attributes]) if (/^on/i.test(a.name) || a.name === 'autofocus' || a.name === 'autoplay') c.removeAttribute(a.name); if (/^(INPUT|DETAILS)$/.test(c.tagName)) c.removeAttribute('name'); if (/^(VIDEO|AUDIO)$/.test(c.tagName)) c.removeAttribute('src'); else if (c.tagName === 'SOURCE' && n.parentElement?.tagName !== 'PICTURE') c.removeAttribute('src'); }
      if (n instanceof HTMLCanvasElement && n.width && n.height) try { (c as HTMLCanvasElement).getContext('2d')!.drawImage(n, 0, 0); } catch { /* a canvas the browser will not let us read */ }
      if (n instanceof Element) for (const k of n.childNodes) c.appendChild(this.copy(k)); if (n instanceof Element && n.matches(FIELD)) setVal(c as Element, val(n));
    }
    this.map.set(n, c); return c;
  }
  private settle(root: HTMLElement): void { for (const e of root.querySelectorAll('*')) if (e.scrollTop || e.scrollLeft) { const c = this.map.get(e) as Element | undefined; if (c) { c.scrollTop = e.scrollTop; c.scrollLeft = e.scrollLeft; } } }
  /** Move the copy to the moment `t`. Returns the elements that changed, so they can be pointed out. */
  seek(t: number): Element[] {
    const hit = new Set<Element>(); this.net.clear(); let to = 0; while (to < this.log.length && this.log[to].at <= t) to++;
    while (this.at > to) { const b = this.log[--this.at]; for (const [e, was] of b.fields ?? []) setVal(this.copy(e) as Element, was); for (let i = b.l.length - 1; i >= 0; i--) this.apply(b.l[i], false, hit); }
    while (this.at < to) { const b = this.log[this.at++]; for (const c of b.l) this.apply(c, true, hit); for (const [e, , v] of b.fields ?? []) setVal(this.copy(e) as Element, v); }
    // React sets and clears some attributes on every update. What ends as it began did not change.
    for (const [e, m] of this.net) for (const [k, v] of m) if (e.getAttribute(k) !== v) { hit.add(e); break; }
    return [...hit].filter((e) => e.isConnected && e !== this.body);
  }
  private net = new Map<Element, Map<string, string | null>>();
  /** how far back this page can go */ get since(): number { return this.h.since; }
  private apply(c: Change, fwd: boolean, hit: Set<Element>): void {
    const n = this.copy(c.n);
    if (c.kind === 'text') { const v = (fwd ? c.now : c.was) ?? ''; if ((n as CharacterData).data === v) return; (n as CharacterData).data = v; if (n.parentElement) hit.add(n.parentElement); return; }
    if (c.kind === 'attr') { const v = fwd ? c.now : c.was, e = n as Element; if (/^on/i.test(c.name!) || e === this.body && c.name === 'style' || /^(IFRAME|VIDEO|AUDIO|SCRIPT)$/.test((c.n as Element).tagName) && c.name === 'src') return; const old = e.getAttributeNS(c.ns ?? null, c.name!); if (old === (v ?? null)) return; const m = this.net.get(e) ?? this.net.set(e, new Map()).get(e)!; if (!m.has(c.name!)) m.set(c.name!, old); if (v === null || v === undefined) e.removeAttributeNS(c.ns ?? null, c.name!); else e.setAttributeNS(c.ns ?? null, c.name!, v); return; }
    const out = fwd ? c.gone! : c.add!, into = fwd ? c.add! : c.gone!; for (const x of out) { const y = this.map.get(x); if (y?.parentNode === n) n.removeChild(y); }
    const nx = c.next && this.map.get(c.next), pv = c.prev && this.map.get(c.prev), ref = nx?.parentNode === n ? nx : pv?.parentNode === n ? pv.nextSibling : null; for (const x of into) { const y = this.copy(x); n.insertBefore(y, ref); if (y instanceof Element) hit.add(y); else if (n instanceof Element) hit.add(n); }
  }
  remove(): void { this.frame.remove(); this.style.remove(); }
}
