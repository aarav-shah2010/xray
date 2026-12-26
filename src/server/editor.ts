import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const onPath = (c: string): boolean => (process.env.PATH ?? '').split(path.delimiter).some((d) => ['', '.cmd', '.exe'].some((e) => { try { fs.accessSync(path.join(d, c + e), fs.constants.X_OK); return true; } catch { return false; } }));
const CLI: [string, (f: string, l: number, c: number) => string[]][] = [
  ['cursor', (f, l, c) => ['-g', `${f}:${l}:${c}`]], ['code', (f, l, c) => ['-g', `${f}:${l}:${c}`]], ['codium', (f, l, c) => ['-g', `${f}:${l}:${c}`]], ['windsurf', (f, l, c) => ['-g', `${f}:${l}:${c}`]],
  ['zed', (f, l, c) => [`${f}:${l}:${c}`]], ['subl', (f, l, c) => [`${f}:${l}:${c}`]], ['webstorm', (f, l) => ['--line', String(l), f]], ['idea', (f, l) => ['--line', String(l), f]],
];
const APPS: [string, string][] = [['Cursor', 'cursor'], ['Visual Studio Code', 'vscode'], ['Windsurf', 'windsurf'], ['Zed', 'zed']];
/** `file` must already be validated as inside the project. Never goes through a shell. */
export function detectEditor(pref?: string): { name: string; open(f: string, l: number, c: number): Promise<void> } | null {
  const run = (cmd: string, args: string[]): Promise<void> => new Promise((ok, no) => { const p = spawn(cmd, args, { detached: true, stdio: 'ignore' }); p.once('error', no); p.once('spawn', () => { p.unref(); ok(); }); });
  const want = pref ?? process.env.XRAY_EDITOR;
  for (const [n, a] of CLI) if ((!want || want === n) && onPath(n)) return { name: n, open: (f, l, c) => run(n, a(f, l, c)) };
  if (process.platform === 'darwin') for (const [app, scheme] of APPS) if ((!want || want === scheme || want === app.toLowerCase()) && ['/Applications', path.join(process.env.HOME ?? '', 'Applications')].some((d) => fs.existsSync(path.join(d, `${app}.app`))))
    return { name: app, open: (f, l, c) => new Promise((ok, no) => execFile('open', [`${scheme}://file${encodeURI(f)}:${l}:${c}`], (e) => e ? no(e) : ok())) };
  if (want) return { name: want, open: (f, l) => run(want, [`${f}:${l}`]) };
  return null;
}
