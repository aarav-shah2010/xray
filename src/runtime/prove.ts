/** Runs in its own process, on a private copy of the database, and measures one query with and without one index.
 *  Everything it needs arrives on stdin. It prints measurements only: never rows, never parameter values. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pack } from '../shared/redact.js';

export interface Side { ms: number; low: number; high: number; runs: number; plan: string[]; insertUs: number | null }
export interface Proof { before: Side; after: Side; /** null: the query does not even agree with itself, so there is nothing to compare */ same: boolean | null; index: string; buildMs: number; indexBytes: number; tableRows: number; copyMs: number }
interface Job { file: string; source?: string; sql: string; params: string; table: string; cols: string[]; name: string }

export const unpack = (s: string): any => JSON.parse(s, (_k, x) => x && typeof x === 'object' ? typeof x.$n === 'string' ? BigInt(x.$n) : typeof x.$b === 'string' ? new Uint8Array(Buffer.from(x.$b, 'base64')) : x : x);
const q = (id: string): string => `"${id.replace(/"/g, '""')}"`;

export function measure(j: Job): Proof {
  let copyMs = 0; if (j.source) { const t = performance.now(), s = new DatabaseSync(j.source, { readOnly: true }); s.exec(`VACUUM INTO '${j.file.replace(/'/g, "''")}'`); s.close(); copyMs = performance.now() - t; }
  const db = new DatabaseSync(j.file); db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF');
  try {
    const args = unpack(j.params) as any[], num = (sql: string): number => Number(Object.values(db.prepare(sql).get() as object)[0]), bytes = (): number => num('PRAGMA page_count') * num('PRAGMA page_size');
    const rows = num(`SELECT count(*) FROM ${q(j.table)}`), hash = (r: unknown[]): string => createHash('sha256').update(r.map((x) => pack(x)).sort().join('\n')).digest('hex');
    const cols = (db.prepare(`PRAGMA table_info(${q(j.table)})`).all() as { name: string; pk: number }[]).filter((c) => !c.pk).map((c) => q(c.name)).join(', ');
    // What the index costs on every insert: the same 2,000 rows added inside a transaction that is always rolled back.
    const inserts = (): number | null => { const n = Math.min(2000, rows); if (!cols || n < 200) return null; const l: number[] = []; try { for (let i = 0; i < 5; i++) { db.exec('SAVEPOINT x'); const t = performance.now(); db.exec(`INSERT INTO ${q(j.table)}(${cols}) SELECT ${cols} FROM ${q(j.table)} LIMIT ${n}`); l.push((performance.now() - t) * 1000 / n); db.exec('ROLLBACK TO x; RELEASE x'); } } catch { try { db.exec('ROLLBACK TO x; RELEASE x'); } catch { /* nothing open */ } return null; } return l.sort((a, b) => a - b)[2]; };
    const side = (): Side & { h: string; again: string } => {
      const st = db.prepare(j.sql); st.setReadBigInts(true); const h = hash(st.all(...args)), again = hash(st.all(...args)), l: number[] = [], end = performance.now() + 1500;
      while (l.length < 5 || l.length < 41 && performance.now() < end) { const t = performance.now(); st.all(...args); l.push(performance.now() - t); }
      l.sort((a, b) => a - b); return { ms: l[l.length >> 1], low: l[0], high: l[l.length - 1], runs: l.length, plan: (db.prepare(`EXPLAIN QUERY PLAN ${j.sql}`).all(...args) as { detail: string }[]).map((x) => x.detail), h, again, insertUs: null };
    };
    const a = side(); a.insertUs = inserts(); const size = bytes(), t = performance.now(); db.exec(`CREATE INDEX ${q(j.name)} ON ${q(j.table)}(${j.cols.map(q).join(', ')})`); const buildMs = performance.now() - t, grown = bytes() - size, b = side(); b.insertUs = inserts();
    const { h: ha, again: ha2, ...before } = a, { h: hb, again: _b, ...after } = b; return { before, after, same: ha !== ha2 ? null : ha === hb, index: `CREATE INDEX ${j.name} ON ${j.table}(${j.cols.join(', ')});`, buildMs, indexBytes: Math.max(0, grown), tableRows: rows, copyMs };
  } finally { db.close(); }
}
if (process.argv[2] === 'xray-prove') {
  let dir = ''; process.stdout.on('error', () => {}); // the app may have been stopped meanwhile
  try { process.stdout.write(JSON.stringify(measure(((j: Job) => { dir = path.dirname(j.file); return j; })(JSON.parse(fs.readFileSync(0, 'utf8')))))); } catch (e) { process.stdout.write(JSON.stringify({ error: (e as Error).message.replace(/^no such function: (\w+)$/, 'This query calls $1(), a function your app adds to SQLite. The separate copy does not have it, so this fix cannot be tested.') })); process.exitCode = 1; }
  if (path.basename(dir).startsWith('xray-prove-')) fs.rmSync(dir, { recursive: true, force: true });
}
