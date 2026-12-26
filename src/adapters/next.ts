import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientSrc } from './vite.js';

const loader = fileURLToPath(new URL('./next-loader.cjs', import.meta.url));
/** Bundlers key cached loader output by loader options. A fingerprint of the weaving code keeps an upgrade from meeting modules woven by an older version. */
const v = createHash('sha256').update(['../core/transform.js', '../core/sites.js', './next-loader.cjs'].map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')).join()).digest('hex').slice(0, 12);
const DONE = Symbol.for('xray.next');
/** Adds the X-RAY loader to webpack and Turbopack. Returns the config untouched unless `xray` started the process. */
export function withXray(config: any): any {
  if (typeof config === 'function') return async (phase: string, ctx: unknown) => withXray(await config(phase, ctx));
  if (!clientSrc()) return config; const c = config ?? {}; if (c[DONE]) return c; const root = process.env.XRAY_ROOT ?? process.cwd();
  const rule = { loaders: [{ loader, options: { v } }] }, prev = c.webpack;
  return { ...c, [DONE]: true,
    turbopack: { ...c.turbopack, rules: { ...c.turbopack?.rules, '*.tsx': rule, '*.jsx': rule, '*.ts': rule } },
    webpack(cfg: any, opt: any) { cfg.module.rules.push({ test: /\.[jt]sx?$/, exclude: /node_modules|[\\/]vendor[\\/]/, include: path.resolve(root), enforce: 'pre', use: [{ loader, options: { v } }] }); return prev ? prev(cfg, opt) : cfg; } };
}
export default withXray;
