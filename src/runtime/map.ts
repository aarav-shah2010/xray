/** Minimal source-map reader (VLQ). Decoded lazily, once per file, only when a call site is needed. */
const B64 = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));
export type Decoded = [col: number, srcLine: number, srcCol: number][][];
export function decodeMap(mappings: string): Decoded {
  let sl = 0, sc = 0; const out: Decoded = [];
  for (const line of mappings.split(';')) {
    let col = 0; const row: [number, number, number][] = [];
    if (line) for (const seg of line.split(',')) {
      const v: number[] = []; let shift = 0, n = 0;
      for (const ch of seg) { const d = B64.get(ch)!; n += (d & 31) << shift; if (d & 32) shift += 5; else { v.push(n & 1 ? -(n >> 1) : n >> 1); n = shift = 0; } }
      col += v[0]; if (v.length >= 4) { sl += v[2]; sc += v[3]; row.push([col, sl, sc]); }
    }
    out.push(row);
  }
  return out;
}
/** 1-based generated position → 1-based original position. */
export function lookup(m: Decoded, line: number, col: number): { line: number; col: number } | null {
  const row = m[line - 1]; if (!row?.length) return null;
  let best = row[0]; for (const s of row) { if (s[0] > col - 1) break; best = s; }
  return { line: best[1] + 1, col: best[2] + 1 };
}
