# Contributing

You need Node 22.15 or later. Browser tests also need Chrome; set `CHROME_PATH` if it is somewhere unusual.

```bash
npm install
npm install --prefix examples/shop
npm install --prefix examples/next-notes
npm run build
npm test
```

| Command | What it does |
|---|---|
| `npm run test:unit` | Transform, redaction, index, store, server. Under a second. |
| `npm run test:runtime` | Real Node processes and the CLI |
| `npm run test:e2e` | Real Chrome against both example apps |
| `npm run bench` | Reproduces the benchmark numbers |
| `npm run record` | Re-records the demo and screenshots (needs ffmpeg for video) |

Where things are: `src/core` weaves code, `src/runtime` and `src/client` record, `src/indexer` reads source, `src/analysis` draws conclusions, `src/server` stores and serves, `src/web` is the interface, `src/adapters` connects bundlers.

Three rules:

1. **Never invent a link.** If X-RAY did not see something, say so with a gap or a weaker evidence level.
2. **Never change what the app does.** New weaving needs a test in `test/unit/transform.test.mjs` that compares it with the untouched code.
3. **Keep dependencies at one.** `typescript` is the only runtime dependency.

Report security problems privately to the maintainers, not in a public issue.
