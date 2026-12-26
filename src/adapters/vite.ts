import path from 'node:path';
import { transform } from '../core/transform.js';

interface VitePlugin { name: string; enforce?: 'pre'; apply?: 'serve'; configResolved?(c: { root: string; plugins?: readonly { name: string }[] }): void; transform?(code: string, id: string): { code: string; map: string } | null; transformIndexHtml?(): { tag: string; attrs: Record<string, string>; injectTo: 'head-prepend' }[] }
/** Set by `xray dev`. Absent means this process was not started by X-RAY. */
export const clientSrc = (): string | null => process.env.XRAY_CLIENT_SRC || null;

/** Inert unless the dev server was started by `xray`: no transform, no script tag, no overhead. */
export function xray(): VitePlugin {
  const src = clientSrc(); let root = process.env.XRAY_ROOT ?? process.cwd();
  if (!src) return { name: 'xray' };
  let on = true; const self: VitePlugin = {
    name: 'xray', enforce: 'pre', apply: 'serve',
    configResolved(c) { root = process.env.XRAY_ROOT ?? c.root; const first = c.plugins?.find((p) => p.name === 'xray'); on = !first || first === self; }, // never weave twice
    transform(code, id) {
      if (!on) return null;
      const f = id.split('?')[0]; if (id.includes('?') && !/\?(t|v|import)\b/.test(id.slice(f.length))) return null;
      if (!/\.[cm]?[jt]sx?$/.test(f) || /[\\/](node_modules|vendor)[\\/]/.test(f) || f.startsWith('\0')) return null;
      const rel = path.relative(root, f).split(path.sep).join('/'); if (rel.startsWith('..')) return null;
      try { const r = transform(rel, code, { jsx: 'preserve', tagDom: true }); return r && { code: r.code, map: r.map }; } catch (e) { console.warn(`[xray] left ${rel} uninstrumented: ${(e as Error).message}`); return null; }
    },
    transformIndexHtml: () => on ? [{ tag: 'script', attrs: { src }, injectTo: 'head-prepend' }] : [],
  };
  return self;
}
/** Accepts a config object, promise or function, like Vite does. */
export function withXray(config: any): any {
  const add = (c: any): any => ({ ...c, plugins: [xray(), ...[c?.plugins ?? []].flat(9)] });
  return typeof config === 'function' ? async (env: unknown) => add(await config(env)) : typeof config?.then === 'function' ? config.then(add) : add(config ?? {});
}
export default xray;
