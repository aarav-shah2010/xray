import { useStore } from './store.ts';
export function Side() { const n = useStore((s) => s.count); return <aside className="foot" id="side">Second root {n}</aside>; }
