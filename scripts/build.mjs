// Build = tsc + copy static files + wrap the browser runtime into one classic script. No bundler needed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
try { execFileSync(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', root], { stdio: 'inherit' }); }
catch { process.exit(1); }
for (const f of ['web/index.html', 'web/style.css', 'web/fonts', 'adapters/next-loader.cjs'])
  fs.cpSync(path.join(root, 'src', f), path.join(dist, f), { recursive: true });
// The browser runtime must run before any app module, so it ships as one synchronous script.
const strip = (f) => fs.readFileSync(path.join(dist, f), 'utf8').replace(/^import .*$/gm, '').replace(/^export \{.*\};?$/gm, '').replace(/^export (const|function|class|async)/gm, '$1');
fs.writeFileSync(path.join(dist, 'client/bundle.js'), `(()=>{\n${['shared/redact.js', 'runtime/core.js', 'client/client.js', 'client/film.js', 'client/overlay.js'].map(strip).join('\n')}\nboot();\n})();\n`);
fs.chmodSync(path.join(dist, 'cli/main.js'), 0o755);
