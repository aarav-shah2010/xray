/** Redaction runs in the process that observed the value, before anything is sent, even to localhost. */
const SECRET_KEY = /pass(word|wd|phrase|code)?$|secret|token|auth|cookie|session|api[-_]?key|private|credential|ssn|cvv|cvc|card|iban|^pin$|otp|signature/i;
const SECRET_VALUE: [RegExp, string][] = [
  [/\beyJ[\w-]{8,}(?:\.[\w-]*){0,2}/g, '‹jwt›'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abp]|glpat|AKIA|AIza)[-_A-Za-z0-9]{12,}/g, '‹key›'],
  [/\b(bearer|basic)\s+[\w.~+/=-]{6,}/gi, '$1 ‹redacted›'],
  [/[\w.+-]{1,64}@[\w-]{1,63}\.[\w.-]{1,190}/g, '‹email›'],
  [/\b(?:\d[ -]?){13,19}\b/g, '‹number›'],
  [/\b[a-f0-9]{32,}\b/gi, '‹hash›'],
];
export const isSecretKey = (k: string): boolean => SECRET_KEY.test(k);
/** Only a window a little past `max` is scanned, so a huge string costs no more than a short one. Patterns match cut-off secrets too. */
export function scrub(s: string, max = 160): string {
  const long = s.length > max; if (s.length > max + 512) s = s.slice(0, max + 512);
  for (const [re, to] of SECRET_VALUE) s = s.replace(re, to);
  return s.length > max || long ? s.slice(0, max) + '…' : s;
}
/** Describe a value. `shape` (default) never includes string contents; `values` includes scrubbed previews. */
export function preview(v: unknown, mode: 'shape' | 'values' = 'shape', depth = 0): string {
  try {
    if (v === null) return 'null';
    switch (typeof v) {
      case 'undefined': return 'undefined';
      case 'boolean': return String(v);
      case 'number': case 'bigint': return Math.abs(Number(v)) > 1e11 ? 'number' : String(v);
      case 'string': return mode === 'values' ? JSON.stringify(scrub(v, 60)) : v === '' ? '""' : `string(${v.length})`;
      case 'function': return `ƒ ${(v as Function).name || 'anonymous'}`;
      case 'symbol': return 'symbol';
    }
    if (Array.isArray(v)) return depth > 1 || !v.length ? `Array(${v.length})` : `Array(${v.length}) [${preview(v[0], mode, depth + 1)}${v.length > 1 ? ', …' : ''}]`;
    const name = (v as object).constructor?.name;
    if (name && name !== 'Object') return name;
    if (depth > 1) return '{…}';
    const keys = Object.keys(v as object);
    return `{ ${keys.slice(0, 5).map((k) => `${k}: ${isSecretKey(k) ? '‹redacted›' : preview((v as any)[k], mode, depth + 1)}`).join(', ')}${keys.length > 5 ? ', …' : ''} }`;
  } catch { return '‹unreadable›'; }
}
export function cleanUrl(u: string): string {
  const [p, q] = String(u).split('#')[0].split('?');
  const path = p.replace(/^(\w+:\/\/)[^/@]*@/, '$1');
  if (q === undefined) return scrub(path, 300);
  return scrub(path, 300) + '?' + q.split('&').slice(0, 12).map((kv) => { const k = kv.split('=')[0]; return kv.includes('=') ? `${k}=…` : k; }).join('&');
}
/** Collapse literals so statements group by shape and never leak inlined values. */
export function normalizeSql(sql: string): string {
  if (sql.length > 20_000) sql = sql.slice(0, 20_000);
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:[^']|'')*(?:'|$)/g, '?').replace(/\b\d+(\.\d+)?\b/g, '?')
    .replace(/\(\s*\?(?:\s*,\s*\?)+\s*\)/g, '(?…)').replace(/\s+/g, ' ').trim().slice(0, 1200);
}

/** Values that must survive a trip between two processes on this machine, exactly. */
export const pack = (v: unknown): string => JSON.stringify(v, (_k, x) => typeof x === 'bigint' ? { $n: String(x) } : x instanceof Uint8Array ? { $b: btoa(String.fromCharCode(...x)) } : x);
