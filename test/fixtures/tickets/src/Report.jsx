function count(list) { const by = {}; for (const t of list) by[t.owner] = (by[t.owner] ?? 0) + 1; return by; }
export default function Report({ list }) { return <ul id="report">{Object.entries(count(list)).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>; }
