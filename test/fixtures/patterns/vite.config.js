import react from '@vitejs/plugin-react';
import { api } from './api.js';
export default { plugins: [react(), { name: 'api', configureServer: (s) => { s.middlewares.use('/api', api); } }], server: { port: Number(process.env.WEB_PORT), strictPort: true, host: '127.0.0.1' } };
