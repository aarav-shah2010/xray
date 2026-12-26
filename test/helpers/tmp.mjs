// Temporary folders for tests. `drop` only ever removes a folder that `project` made in this process.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const made = new Set();
export const project = (files = {}) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xray-test-'))); made.add(d); for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); } return d; };
export const drop = (d) => { if (made.delete(d)) fs.rmSync(d, { recursive: true }); };
