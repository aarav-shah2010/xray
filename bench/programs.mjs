// Random async programs that write down their own true call tree, so trace accuracy is scored against something X-RAY did not produce.
export function program(seed, fns = 14) {
  let r = seed * 2654435761 >>> 0; const rnd = (n) => { r = Math.imul(r ^ r >>> 15, 2246822519) + 0x9e3779b9 >>> 0; return r % n; };
  const lines = ['const wait = (ms) => new Promise((r) => setTimeout(r, ms));'];
  for (let i = fns - 1; i >= 0; i--) {
    const kids = i > fns - 4 ? [] : Array.from({ length: 1 + rnd(3) }, () => i + 1 + rnd(Math.min(5, fns - i - 1))), call = (k) => `f${k}(me, log)`, asy = rnd(4) > 0;
    const shape = !asy ? 0 : 1 + rnd(5), b = [];
    if (shape === 1) kids.forEach((k) => b.push(`await wait(${rnd(3)}); await ${call(k)};`)); else if (shape === 2) b.push(`await Promise.all([${kids.map(call)}]);`);
    else if (shape === 3) b.push(`for (const f of [${kids.map((k) => `f${k}`)}]) { await null; await f(me, log); }`); else if (shape === 4) b.push(`try { await wait(1); ${kids.map((k) => `await ${call(k)};`).join(' ')} throw new Error('x'); } catch { await wait(0); }`);
    else if (shape === 5) b.push(`await new Promise((ok) => setTimeout(async () => { ${kids.map((k) => `await ${call(k)};`).join(' ')} ok(); }, 1));`); else kids.forEach((k) => b.push(`void ${call(k)};`));
    lines.push(`${asy ? 'async ' : ''}function f${i}(parent, log) { const me = 'f${i}'; log.push(parent + '>' + me); ${b.join(' ')} }`);
  }
  return lines.reverse().join('\n') + '\nexport const root = f0;\n';
}
