import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extract } from '../indexer/extract.js';
import type { Indexer } from '../indexer/indexer.js';
import type { Evidence, Graph, GraphNode } from '../shared/types.js';

export interface Affected { node: GraphNode; distance: number; via: string; evidence: Evidence }
export interface Impact { targets: GraphNode[]; affected: Affected[]; components: string[]; routes: string[]; tests: string[]; flows: { trace: string; name: string; hits: number }[]; note: string }

/** Predicted impact: everything that can reach the target through known edges. This is a prediction, never a verdict. */
export function predict(g: Graph, targets: string[], flows: Impact['flows'], maxDepth = 12): Impact {
  const nodes = new Map(g.nodes.map((n) => [n.id, n])), rev = new Map<string, { from: string; evidence: Evidence }[]>();
  for (const e of g.edges) (rev.get(e.to) ?? rev.set(e.to, []).get(e.to)!).push({ from: e.from, evidence: e.evidence });
  const seen = new Map<string, Affected>(); let q = targets.filter((t) => nodes.has(t)); const start = new Set(q);
  for (let d = 1; q.length && d <= maxDepth; d++) {
    const next: string[] = [];
    for (const id of q) for (const e of rev.get(id) ?? []) {
      if (start.has(e.from) || seen.has(e.from) || !nodes.has(e.from)) continue;
      const up = seen.get(id)?.evidence ?? 'observed', rank: Evidence[] = ['observed', 'static', 'heuristic', 'ai'];
      seen.set(e.from, { node: nodes.get(e.from)!, distance: d, via: id, evidence: rank[Math.max(rank.indexOf(up), rank.indexOf(e.evidence))] }); next.push(e.from);
    }
    q = next;
  }
  const affected = [...seen.values()], pick = (k: string): string[] => affected.filter((a) => a.node.kind === k).map((a) => a.node.id);
  return { targets: [...start].map((t) => nodes.get(t)!), affected, components: pick('component'), routes: pick('route'), tests: [...new Set(affected.filter((a) => a.node.layer === 'test').map((a) => a.node.file!))], flows, note: 'Predicted from code structure and recorded traces. Dynamic dispatch and reflection can hide callers.' };
}

export function sitesInLines(ix: Indexer, file: string, ranges: [number, number][]): string[] {
  const x = ix.files.get(file); if (!x) return []; const out = new Set<string>();
  for (const [a, b] of ranges) { const inside = x.sites.filter((s) => s.line <= b && s.endLine >= a); for (const s of inside) if (!inside.some((o) => o.parent === s.id && o.line <= a && o.endLine >= b)) out.add(s.id); }
  return [...out];
}
export function changedRange(before: string, after: string): [number, number] | null {
  if (before === after) return null; const a = before.split('\n'), b = after.split('\n'); let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++; return [i + 1, Math.max(i + 1, a.length - j)];
}
/** Sites touched by the working tree's uncommitted changes. */
export function gitDiffSites(ix: Indexer): { file: string; sites: string[] }[] {
  const d = execFileSync('git', ['diff', '-U0', '--no-color', '--no-ext-diff', '--relative', 'HEAD', '--'], { cwd: ix.root, encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] });
  const files = new Map<string, [number, number][]>(); let f = '';
  for (const l of d.split('\n')) { if (l.startsWith('+++ ')) f = l.slice(6); const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l); if (m && f) (files.get(f) ?? files.set(f, []).get(f)!).push([+m[1], +m[1] + Math.max(0, +(m[2] ?? 1) - 1)]); }
  return [...files].map(([file, r]) => ({ file, sites: sitesInLines(ix, file, r) })).filter((x) => x.sites.length);
}

export interface TestRun { ok: boolean; results: Record<string, 'pass' | 'fail'>; exit: number | null; ms: number; output: string }
export interface Verdict { status: 'verified-breakage' | 'no-breakage-found' | 'baseline-failing' | 'no-tests' | 'could-not-run' | 'does-not-parse'; broke: string[]; fixed: string[]; baseline?: TestRun; patched?: TestRun; tests: string[]; msg: string }

function runTests(cwd: string, files: string[], custom: string | undefined, timeout: number): Promise<TestRun> {
  // No inherited secrets: tests run with a minimal environment.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', CI: '1', NO_COLOR: '1' };
  const t = performance.now();
  return new Promise((res) => {
    const p = custom ? spawn(custom, { cwd, env, shell: true, detached: process.platform !== 'win32' }) : spawn(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd, env, detached: process.platform !== 'win32' });
    let out = ''; const add = (d: Buffer): void => { if (out.length < 2e6) out += d; }; p.stdout!.on('data', add); p.stderr!.on('data', add);
    const kill = setTimeout(() => { try { process.platform === 'win32' ? p.kill() : process.kill(-p.pid!, 'SIGKILL'); } catch { /* gone */ } }, timeout);
    const done = (exit: number | null): void => { clearTimeout(kill); const results: TestRun['results'] = {}; const stack: string[] = [];
      for (const l of out.split('\n')) { const s = /^(\s*)# Subtest: (.*)$/.exec(l); if (s) { const d = s[1].length / 4; stack.length = d; stack[d] = s[2]; } const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?: # .*)?$/.exec(l); if (m) { const d = m[1].length / 4; results[[...stack.slice(0, d), m[3]].join(' › ')] = m[2] === 'ok' ? 'pass' : 'fail'; } }
      res({ ok: exit === 0, results, exit, ms: performance.now() - t, output: out.slice(-6000) }); };
    p.on('close', done); p.on('error', (e) => { out += e.message; done(null); });
  });
}

/** Apply the change to a throwaway copy, run the affected tests before and after, and report only what really changed. */
export async function verify(ix: Indexer, change: { file: string; content: string }, tests: string[], opt: { command?: string; timeout?: number } = {}): Promise<Verdict> {
  const abs = ix.resolveInside(change.file); if (!abs) return { status: 'could-not-run', broke: [], fixed: [], tests, msg: 'That file is outside the project.' };
  try { extract(change.file, change.content, ''); const ts = (await import('typescript')).default; const d = ts.transpileModule(change.content, { fileName: change.file, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext } }).diagnostics ?? []; if (d.length) return { status: 'does-not-parse', broke: [], fixed: [], tests, msg: `The change has a syntax error: ${ts.flattenDiagnosticMessageText(d[0].messageText, ' ')}` }; } catch (e) { return { status: 'does-not-parse', broke: [], fixed: [], tests, msg: String(e) }; }
  if (!tests.length && !opt.command) return { status: 'no-tests', broke: [], fixed: [], tests, msg: 'No test reaches this code, so there is nothing to run. The predicted impact stays unverified.' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-verify-'));
  try {
    const skip = new Set(['node_modules', '.git', '.xray', '.next', 'dist', 'coverage']);
    fs.cpSync(ix.root, tmp, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, filter: (s) => !skip.has(path.basename(s)) || s === ix.root });
    const nm = path.join(ix.root, 'node_modules'); if (fs.existsSync(nm)) fs.symlinkSync(nm, path.join(tmp, 'node_modules'), 'junction');
    const timeout = opt.timeout ?? 120_000, baseline = await runTests(tmp, tests, opt.command, timeout);
    fs.writeFileSync(path.join(tmp, change.file), change.content);
    const patched = await runTests(tmp, tests, opt.command, timeout);
    const names = new Set([...Object.keys(baseline.results), ...Object.keys(patched.results)]);
    const broke = [...names].filter((n) => baseline.results[n] === 'pass' && patched.results[n] !== 'pass'), fixed = [...names].filter((n) => baseline.results[n] === 'fail' && patched.results[n] === 'pass');
    const base = { broke, fixed, baseline, patched, tests };
    if (!names.size && baseline.exit === null) return { ...base, status: 'could-not-run', msg: 'The tests could not start.' };
    if (broke.length || baseline.ok && !patched.ok) return { ...base, status: 'verified-breakage', msg: broke.length ? `${broke.length} test${broke.length > 1 ? 's' : ''} passed before this change and fail${broke.length > 1 ? '' : 's'} with it.` : 'The test command succeeded before this change and fails with it.' };
    if (!baseline.ok) return { ...base, status: 'baseline-failing', msg: 'Some tests already failed before this change, so those say nothing about it.' };
    return { ...base, status: 'no-breakage-found', msg: `${names.size} test${names.size === 1 ? '' : 's'} passed before and after. That covers only what these tests check.` };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
export const gitAvailable = (root: string): Promise<boolean> => new Promise((r) => execFile('git', ['rev-parse', 'HEAD'], { cwd: root }, (e) => r(!e)));
