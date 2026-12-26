type Kid = Node | string | number | null | undefined | false | Kid[];
/** Tiny element builder. Text always goes through text nodes, so recorded data can never become markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, at: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(at)) if (v === undefined || v === false || v === null) continue; else if (k.startsWith('on')) (e as any)[k] = v; else if (k === 'class') e.className = v; else if (k === 'value') (e as any).value = v; else e.setAttribute(k, v === true ? '' : String(v));
  const add = (x: Kid): void => { if (Array.isArray(x)) x.forEach(add); else if (x !== null && x !== undefined && x !== false) e.append(x instanceof Node ? x : String(x)); }; kids.forEach(add); return e;
}
export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-xray-token': (window as any).__UI_TOKEN__, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }).catch(() => { throw new Error('X-RAY is not running any more. Start it again in your terminal, then reload.'); });
  const j = await r.json().catch(() => ({ error: `The X-RAY server answered ${r.status}.` })); if (!r.ok) throw new Error(j.error); return j;
}
const KW = /^(?:const|let|var|function|return|if|else|for|while|await|async|import|from|export|default|new|class|extends|try|catch|finally|throw|of|in|type|interface|typeof|null|undefined|true|false)$/;
export function code(line: string): Node[] {
  return (line.match(/\/\/.*$|\/\*.*?\*\/|(['"`])(?:\\.|(?!\1).)*\1?|[A-Za-z_$][\w$]*|[^A-Za-z_$'"`/]+|./g) ?? []).map((t) => /^\/[/*]/.test(t) && t.length > 1 ? h('span', { class: 'c' }, t) : /^['"`]/.test(t) ? h('span', { class: 's' }, t) : KW.test(t) ? h('span', { class: 'k' }, t) : document.createTextNode(t));
}
