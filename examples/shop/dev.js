// Starts the API and Vite together, the way many real projects do. Nothing here knows about X-RAY.
import { spawn } from 'node:child_process';
const API_PORT = process.env.API_PORT ?? '4100', WEB_PORT = process.env.WEB_PORT ?? '5180';
const env = { ...process.env, API_PORT, WEB_PORT };
const kids = [
  spawn(process.execPath, ['server/index.ts'], { stdio: 'inherit', env }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', WEB_PORT, '--strictPort', '--host', '127.0.0.1'], { stdio: 'inherit', env }),
];
const stop = () => { for (const k of kids) k.kill('SIGTERM'); };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, stop);
for (const k of kids) k.on('exit', (c) => { process.exitCode ??= c ?? 0; stop(); });
