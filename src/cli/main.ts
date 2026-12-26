#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { answerFromEvidence, answerWithModel } from '../analysis/ask.js';
import { gitAvailable, gitDiffSites, predict } from '../analysis/impact.js';
import { createProvider } from '../analysis/providers.js';
import { childMap, findProblems } from '../analysis/trace.js';
import { Indexer } from '../indexer/indexer.js';
import { loadConfig, startServer } from '../server/server.js';
import { TraceStore } from '../server/store.js';
import { detectEditor } from '../server/editor.js';
import type { Span, Trace } from '../shared/types.js';

const warn = process.emitWarning; process.emitWarning = ((w: any, ...a: any[]) => { if (!/SQLite is an experimental/.test(String(w?.message ?? w))) (warn as any).call(process, w, ...a); }) as typeof warn;
const tty = process.stdout.isTTY && !process.env.NO_COLOR, c = (n: number) => (s: unknown) => tty ? `\x1b[${n}m${s}\x1b[0m` : String(s); const bold = c(1), dim = c(2), amber = c(33), red = c(31);
const ms = (n: number): string => n >= 100 ? `${Math.round(n)} ms` : `${n.toFixed(1)} ms`;
const HELP = `${bold('xray')}  See exactly how your application works, from pixels to database.

  ${bold('xray dev')} [-- command]     Start your dev command with X-RAY attached
  ${bold('xray open')}                 Explore the code and past recordings without starting the app
  ${bold('xray traces')}               List recordings
  ${bold('xray trace')} <id|last>      Print one recording as a call tree
  ${bold('xray ask')} "question"       Answer from the index and the latest recording
  ${bold('xray impact')} [name]        What depends on a function, or on your uncommitted changes
  ${bold('xray index')}                Index the project and print statistics
  ${bold('xray export')} <id|last>     Write a recording as OpenTelemetry JSON to stdout
  ${bold('xray doctor')}               Check that this project and machine are supported
  ${bold('xray clean')}                Delete X-RAY's cache and recordings for this project

  --cwd <dir>   project folder        --port <n>   port for the X-RAY server (default 4777)
  --values      record scrubbed value previews instead of only their shape
  --model       with "ask": use the model set in xray.config.json
  --json        machine-readable output`;

async function main(): Promise<number> {
  const argv = process.argv.slice(2), sep = argv.indexOf('--'), pass = sep >= 0 ? argv.slice(sep + 1) : [];
  let parsed; try { parsed = parseArgs({ args: sep >= 0 ? argv.slice(0, sep) : argv, allowPositionals: true, options: { cwd: { type: 'string' }, port: { type: 'string' }, values: { type: 'boolean' }, model: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } }); } catch (e) { console.error(`${(e as Error).message}\nRun "xray --help" to see the options.`); return 2; }
  const { values: v, positionals: [cmd, ...rest] } = parsed;
  if (v.version) { console.log(JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version); return 0; }
  if (!cmd || v.help) { console.log(HELP); return 0; }
  const root = path.resolve(v.cwd ?? '.'); if (!fs.existsSync(root)) { console.error(`There is no folder at ${root}.`); return 2; }
  const cfg = loadConfig(root), port = v.port ? Number(v.port) : undefined; if (v.values) cfg.captureValues = true;
  const out = (o: unknown, text: () => void): number => { if (v.json) console.log(JSON.stringify(o, null, 2)); else text(); return 0; };
  const withStore = <T>(f: (s: TraceStore) => T): T => { const s = new TraceStore({ dir: path.join(root, '.xray') }); try { return f(s); } finally { s.close(); } };
  const pick = (s: TraceStore, id = 'last'): Trace | null => { const l = s.list(); const m = id === 'last' ? l[0] : l.find((t) => t.id.startsWith(id)); return m ? s.get(m.id) : null; };

  switch (cmd) {
    case 'dev': case 'open': {
      let run: { cmd: string; args: string[] } | null = null;
      if (cmd === 'dev') {
        if (pass.length) run = { cmd: pass[0], args: pass.slice(1) };
        else { const pj = path.join(root, 'package.json'); const scripts = fs.existsSync(pj) ? JSON.parse(fs.readFileSync(pj, 'utf8')).scripts ?? {} : {}; const name = ['dev', 'start'].find((n) => scripts[n]); if (!name) { console.error('No "dev" or "start" script in package.json. Tell xray what to run: xray dev -- node server.js'); return 2; }
          const pm = fs.existsSync(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm' : fs.existsSync(path.join(root, 'yarn.lock')) ? 'yarn' : 'npm'; run = { cmd: pm, args: ['run', name] }; }
      }
      const s = await startServer({ root, port, config: cfg });
      console.log(`${bold('X-RAY')} ${s.url}\n${dim(`Indexed ${s.index.stats.files} files in ${ms(s.index.stats.ms)}${s.index.stats.cached ? ` (${s.index.stats.cached} from cache)` : ''}.`)}${run ? `\n${dim('In your app, press Alt+X (Option+X on a Mac) and click anything.')}\n` : ''}`);
      let child: ChildProcess | null = null, stopping = false, code = 0; const posix = process.platform !== 'win32';
      return new Promise((done) => {
        const stop = async (sig: NodeJS.Signals): Promise<void> => {
          if (stopping) { if (child?.pid) try { posix ? process.kill(-child.pid, 'SIGKILL') : child.kill('SIGKILL'); } catch { /* gone */ } return; } stopping = true;
          if (child?.pid && child.exitCode === null && child.signalCode === null) { const p = child; await new Promise<void>((r) => { const t = setTimeout(() => { try { posix ? process.kill(-p.pid!, 'SIGKILL') : p.kill('SIGKILL'); } catch { /* gone */ } r(); }, 4000); p.once('exit', () => { clearTimeout(t); r(); }); try { posix ? process.kill(-p.pid!, sig) : p.kill(sig); } catch { r(); } }); }
          await s.close(); done(code); };
        for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop(sig === 'SIGHUP' ? 'SIGTERM' : sig));
        if (run) {
          const reg = pathToFileURL(fileURLToPath(new URL('../runtime/register.js', import.meta.url))).href;
          child = spawn(run.cmd, run.args, { cwd: root, stdio: 'inherit', detached: posix, shell: !posix, env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${reg}`.trim(), XRAY_URL: s.url, XRAY_TOKEN: s.ingestToken, XRAY_ROOT: s.index.root, XRAY_CLIENT_SRC: `${s.url}/client.js?k=${s.ingestToken}${cfg.propagateTo?.length ? `&to=${encodeURIComponent(cfg.propagateTo.join(','))}` : ''}${cfg.captureValues ? '&values=1' : ''}`, ...(cfg.captureValues ? { XRAY_VALUES: '1' } : {}) } });
          child.on('error', (e) => { console.error(`Could not start "${run.cmd}": ${e.message}`); code = 1; void stop('SIGTERM'); });
          child.on('exit', (n, sig) => { if (!stopping) { code = n ?? (sig ? 1 : 0); console.log(dim(`\nYour dev command exited${n === null ? '' : ` with code ${n}`}. X-RAY stopped too. Recordings are kept; run "xray open" to see them.`)); void stop('SIGTERM'); } });
        }
      });
    }
    case 'index': { const ix = new Indexer(root).build(), g = ix.graph; return out({ ...ix.stats, nodes: g.nodes.length, edges: g.edges.length }, () => console.log(`${ix.stats.files} files, ${g.nodes.length} functions and tables, ${g.edges.length} relationships in ${ms(ix.stats.ms)}. ${ix.stats.cached} files came from cache.`)); }
    case 'traces': return withStore((s) => { const l = s.list(); return out(l, () => { if (!l.length) console.log('No recordings yet. Run "xray dev" and use your app.'); for (const t of l) console.log(`${dim(t.id.slice(0, 8))}  ${ms(t.dur).padStart(9)}  ${t.status === 'error' ? red('failed') : '      '}  ${t.name}${t.findings ? amber(`  ${t.findings} finding${t.findings > 1 ? 's' : ''}`) : ''}`); }); });
    case 'trace': case 'export': return withStore((s) => { const t = pick(s, rest[0]); if (!t) { console.error('No matching recording. Run "xray traces" to list them.'); return 1; } if (cmd === 'export') { console.log(JSON.stringify(toOtlp(t))); return 0; } return out({ ...t, findings: findProblems(t) }, () => printTrace(t)); });
    case 'ask': { const q = rest.join(' '); if (!q) { console.error('Ask something, for example: xray ask "why is this slow?"'); return 2; } const ix = new Indexer(root).build(), st = new TraceStore({ dir: path.join(root, '.xray') }); try {
      const input = { q, trace: pick(st), graph: ix.graph, ix, traces: st.recent(40), read: (f: string) => { const p = ix.resolveInside(f); return p ? fs.readFileSync(p, 'utf8') : null; } }; let a; if (v.model) { const p = createProvider(cfg.ai, root); if (!p) { console.error('No model is configured. Add an "ai" section to xray.config.json.'); return 1; } if (!p.local) console.error(dim(`Sending the question, evidence and source snippets to ${p.destination}.`)); a = await answerWithModel(input, p); } else a = answerFromEvidence(input);
      return out(a, () => { for (const x of a.claims) console.log(`${x.text}\n${dim('  ' + (x.cites.map((y) => y.site?.replace(/:\d+$/, '') ?? y.label).filter((y, i, l) => l.indexOf(y) === i).join('  ') || (x.evidence === 'ai' ? 'no evidence cited' : 'project index')) + `  [${x.evidence}]`)}`); }); } finally { st.close(); } }
    case 'impact': { const ix = new Indexer(root).build(); let targets: string[]; if (rest[0]) targets = ix.graph.nodes.filter((n) => n.id === rest[0] || n.id.startsWith(rest[0] + ':') || n.label === rest[0] || n.label.endsWith('.' + rest[0])).map((n) => n.id); else { if (!await gitAvailable(root)) { console.error('Name a function, for example: xray impact priceCart. Without a name, xray needs a git repository with a commit to compare against.'); return 2; } targets = gitDiffSites(ix).flatMap((d) => d.sites); }
      if (!targets.length) { console.error(rest[0] ? `Nothing named "${rest[0]}" in this project.` : 'No uncommitted change touches a function.'); return 1; } const r = predict(ix.graph, targets, []);
      return out(r, () => { console.log(`${bold('Changing')} ${r.targets.map((t) => t.label).join(', ')} ${bold('could affect')}`); for (const a of r.affected) console.log(`  ${'  '.repeat(a.distance - 1)}${a.node.label} ${dim(`${a.node.file ?? ''}${a.node.line ? ':' + a.node.line : ''}  ${a.evidence}`)}`); console.log(r.tests.length ? `\nTests that reach it: ${r.tests.join(', ')}` : '\nNo test reaches it.'); console.log(dim(r.note)); }); }
    case 'doctor': { const [maj, min] = process.versions.node.split('.').map(Number), okNode = maj > 22 || maj === 22 && min >= 15, pj = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return null; } })(), deps = { ...pj?.dependencies, ...pj?.devDependencies };
      const L: [boolean | null, string][] = [[okNode, `Node ${process.versions.node}${okNode ? '' : ' is too old; X-RAY needs 22.15 or later'}`], [!!pj, pj ? 'package.json found' : 'No package.json here'], [!!(pj?.scripts?.dev ?? pj?.scripts?.start), pj?.scripts?.dev || pj?.scripts?.start ? 'dev script found' : 'No dev script; use xray dev -- <command>'],
        [deps.react ? true : null, deps.react ? 'React: components, state and re-render reasons' : 'No React: the UI layer will show handlers and requests only'], [deps.vite || deps.next ? true : null, deps.vite ? 'Vite: attached automatically' : deps.next ? 'Next.js: attached automatically' : 'No Vite or Next.js: the browser side will not be instrumented'], ...(['vue', 'svelte', '@angular/core', 'solid-js'].filter((d) => deps[d]).map((d) => [null, `${d}: component inspection is not supported yet`] as [null, string])), [detectEditor(cfg.editor) ? true : null, detectEditor(cfg.editor) ? `Editor: ${detectEditor(cfg.editor)!.name}` : 'No editor found; set "editor" in xray.config.json']];
      return out(L.map(([ok, msg]) => ({ ok, msg })), () => L.forEach(([ok, m]) => console.log(`${ok ? '  ok  ' : ok === null ? dim('  --  ') : red(' fail ')} ${m}`))) || (L.some(([ok]) => ok === false) ? 1 : 0); }
    case 'clean': fs.rmSync(path.join(root, '.xray'), { recursive: true, force: true }); console.log('Deleted the X-RAY cache and recordings for this project.'); return 0;
    default: console.error(`There is no "${cmd}" command. Run "xray --help" to see them all.`); return 2;
  }
}
function printTrace(t: Trace): void {
  const kids = childMap(t.spans), ids = new Set(t.spans.map((s) => s.id)); console.log(`${bold(t.name)}  ${ms(t.dur)}\n`);
  const go = (s: Span, d: number): void => { console.log(`${ms(s.d).padStart(9)}  ${'  '.repeat(d)}${s.e ? red(s.n) : s.n} ${dim(`${s.k}${s.s ? '  ' + s.s : ''}`)}`); const g = new Map<string, Span[]>(); for (const c of kids.get(s.id) ?? []) { const k = `${c.k}|${c.n}|${c.s}`; (g.get(k) ?? g.set(k, []).get(k)!).push(c); } for (const l of g.values()) { go(l[0], d + 1); if (l.length > 1) console.log(`${ms(l.slice(1).reduce((a, x) => a + x.d, 0)).padStart(9)}  ${'  '.repeat(d + 1)}${dim(`and ${l.length - 1} more like it`)}`); } };
  t.spans.filter((s) => !s.p || !ids.has(s.p)).forEach((s) => go(s, 0)); const f = findProblems(t); if (f.length) console.log(); for (const x of f) console.log(`${amber(x.title)}${x.site ? dim('  ' + x.site) : ''}`); for (const g of t.gaps) console.log(dim(`Not observed: ${g.msg}`));
}
function toOtlp(t: Trace): unknown {
  const attr = (o: Record<string, unknown> = {}): unknown[] => Object.entries(o).map(([key, x]) => ({ key, value: typeof x === 'number' ? { doubleValue: x } : typeof x === 'boolean' ? { boolValue: x } : { stringValue: typeof x === 'string' ? x : JSON.stringify(x) } })), ns = (n: number): string => (BigInt(Math.round(n * 1000)) * 1000n).toString();
  return { resourceSpans: (['browser', 'server'] as const).map((o) => ({ resource: { attributes: attr({ 'service.name': o }) }, scopeSpans: [{ scope: { name: 'xray' }, spans: t.spans.filter((s) => s.o === o).map((s) => ({ traceId: s.t, spanId: s.id, parentSpanId: s.p, name: s.n, kind: s.k === 'request' ? 2 : s.k === 'fetch' || s.k === 'db' ? 3 : 1, startTimeUnixNano: ns(s.a), endTimeUnixNano: ns(s.a + Math.max(0, s.d)), attributes: attr({ 'xray.kind': s.k, 'code.location': s.s ?? '', ...s.q }), status: s.e ? { code: 2, message: s.e } : { code: 0 } })) }] })).filter((r) => r.scopeSpans[0].spans.length) };
}
main().then((n) => { process.exitCode = n; if (n !== undefined) setTimeout(() => process.exit(n), 50).unref(); }, (e) => { console.error(`xray: ${e.message}`); process.exit(1); });
