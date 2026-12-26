import { Component, Suspense, createContext, lazy, memo, useContext, useDeferredValue, useEffect, useMemo, useReducer, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
const Report = lazy(() => import('./Report.jsx')); const User = createContext('nobody');
const reducer = (s, a) => a.type === 'loaded' ? { ...s, list: a.list } : a.type === 'pick' ? { ...s, picked: a.id } : a.type === 'error' ? { ...s, error: a.error } : s;
class Boundary extends Component { state = { failed: null }; static getDerivedStateFromError(e) { return { failed: e.message }; } render() { return this.state.failed ? <p id="boundary">Could not show this: {this.state.failed}</p> : this.props.children; } }
function Clock() { const [t, set] = useState(0); useEffect(() => { const i = setInterval(() => set((x) => x + 1), 250); return () => clearInterval(i); }, []); return <span id="clock">{t}</span>; }
const Row = memo(function Row({ t, onPick }) { return <tr><td>{t.id}</td><td>{t.title}</td><td>{t.owner}</td><td>{t.open ? 'Open' : 'Closed'}</td><td><button onClick={() => onPick(t.id)}>View</button></td></tr>; });
function Table({ list, onPick }) { return <table><tbody>{list.map((t) => <Row key={t.id} t={t} onPick={onPick} />)}</tbody></table>; }
function Modal({ t, onClose, onFail, error }) { const user = useContext(User); async function closeTicket() { const r = await fetch('/api/close?id=' + t.id, { method: 'POST' }); if (!r.ok) onFail((await r.json()).error); } return createPortal(<div className="modal" role="dialog"><h2>{t.title}</h2><p>Seen by {user}</p>{error && <p id="error">{error}</p>}<button onClick={closeTicket}>Close ticket</button> <button onClick={onClose}>Back</button></div>, document.body); }
function Broken() { throw new Error('bad chart'); }
export function App() {
  const [s, send] = useReducer(reducer, { list: [], picked: null, error: null }), [q, setQ] = useState(''), dq = useDeferredValue(q), [tab, setTab] = useState('list'), [pending, start] = useTransition();
  useEffect(() => { fetch('/api/tickets').then((r) => r.json()).then((list) => send({ type: 'loaded', list })); }, []);
  const shown = useMemo(() => s.list.filter((t) => t.title.toLowerCase().includes(dq.toLowerCase())), [s.list, dq]), picked = s.list.find((t) => t.id === s.picked);
  const go = (t) => start(() => { setTab(t); history.pushState({}, '', '/' + t); });
  return <User value="Ada"><header><b>Tickets</b><input aria-label="Filter tickets" value={q} onChange={(e) => setQ(e.target.value)} /><button onClick={() => go('list')}>List</button><button onClick={() => go('report')}>Report</button><button onClick={() => go('broken')}>Chart</button><Clock />{pending && ' loading'}</header>
    <main>{tab === 'list' ? <Table list={shown} onPick={(id) => send({ type: 'pick', id })} /> : <Boundary key={tab}><Suspense fallback={<p>Loading</p>}>{tab === 'report' ? <Report list={s.list} /> : <Broken />}</Suspense></Boundary>}</main>
    {picked && <Modal t={picked} error={s.error} onClose={() => send({ type: 'pick', id: null })} onFail={(error) => send({ type: 'error', error })} />}</User>;
}
