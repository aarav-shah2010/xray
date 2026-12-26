import { createRoot } from 'react-dom/client'; import { App } from './App.tsx'; import { Side } from './Side.tsx';
createRoot(document.getElementById('root')!).render(<App />); const d = document.createElement('div'); d.id = 'second'; document.body.append(d); createRoot(d).render(<Side />);
