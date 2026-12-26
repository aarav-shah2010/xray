// Loader for webpack and Turbopack. CommonJS because both load it with require().
const path = require('node:path');
let mod;
module.exports = function xrayLoader(source) {
  const cb = this.async(), root = process.env.XRAY_ROOT || this.rootContext, rel = path.relative(root, this.resourcePath).split(path.sep).join('/');
  if (!process.env.XRAY_CLIENT_SRC || rel.startsWith('..') || /(^|\/)node_modules\//.test(rel) || /^(next|proxy|middleware|instrumentation)(\.config|-client)?\.[cm]?[jt]s$/.test(rel)) return cb(null, source);
  (mod ??= import('../core/transform.js')).then(({ transform }) => {
    // Next validates the exports of "use server" files, and its compiler still has to see types and JSX pragmas.
    if (/^\s*['"]use server['"]/.test(source)) return cb(null, source);
    const layout = /(^|\/)app\/layout\.[jt]sx$/.test(rel), client = /^\s*['"]use client['"]/.test(source);
    // The address changes on every start, and bundlers keep compiled modules on disk. A server layout reads it while
    // rendering; a client layout cannot, so that one file is never cached.
    if (layout && client) this.cacheable?.(false);
    const inject = !layout ? {} : client ? { clientSrc: process.env.XRAY_CLIENT_SRC } : { clientEnv: 'XRAY_CLIENT_SRC' };
    const r = transform(rel, source, { jsx: 'preserve', tagDom: true, ...inject });
    if (!r) return cb(null, source); cb(null, r.code, JSON.parse(r.map));
  }).catch((e) => { console.warn(`[xray] left ${rel} uninstrumented: ${e.message}`); cb(null, source); });
};
