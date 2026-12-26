import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.API_PORT ?? 4100);
createApp(openDb()).listen(port, '127.0.0.1', () => console.log(`API ready on http://127.0.0.1:${port}`));
