# How X-RAY works

```
your app in the browser                 your Node server
  woven source + client.js                woven source + register.js
  clicks, state, renders, fetch           requests, functions, SQL
            |  traceparent header  ------------->  |
            |                                      |
            +------ POST /ingest (localhost) ------+
                              |
                        X-RAY server
          index (static)  +  store (SQLite)  +  analysis
                              |
                        visualizer, CLI
```

## One identifier

Every function has a site id: `file:line:column` in the source you wrote. The index and the runtime compute it with the same code ([src/core/sites.ts](../src/core/sites.ts)), so a recorded call and a function on the map can be joined without guessing.

## Weaving

[src/core/transform.ts](../src/core/transform.ts) adds enter and exit calls to each function. Vite, Next.js (Turbopack and webpack) and plain Node all use this one transform.

The hard part is `await` in a browser. A page has no equivalent of Node's `AsyncLocalStorage`, and native `await` cannot be patched, which is why OpenTelemetry's browser setup uses Zone.js and [does not follow native async functions](https://github.com/open-telemetry/opentelemetry-js/issues/5104). X-RAY rewrites the await itself:

```js
await save(order)
// becomes
__xr().r(frame, await __xr().p(frame, save(order)))
```

`p` hands the context back to the caller when the function pauses. `r` restores it when the function resumes. Timers and `.then` callbacks are bound separately in the client.

If the runtime is missing, `__xr()` returns stand-ins that do nothing, so woven code still runs.

## Following a click

1. The first instrumented function that runs during a DOM event starts a trace.
2. State setters are recorded, and React's commit hook reports what rendered and why: state, context, props, or only because the parent did.
3. `fetch` and `XMLHttpRequest` carry a W3C `traceparent` header to the same origin, and to any origin listed in `propagateTo`. No other origin receives it.
4. The Node runtime continues the trace in `AsyncLocalStorage`, and records SQL with the exact calling line. Slow SELECTs are explained afterwards with `EXPLAIN QUERY PLAN`.

## Evidence

Each relationship says how it is known:

| Drawn as | Name | Meaning |
|---|---|---|
| Solid block | `observed` | It ran, and X-RAY recorded it |
| Dashed outline | `static` | Resolved from imports and calls in the source |
| Faint outline | `heuristic` | Matched by name; may be wrong |
| Green | `ai` | Written by a model |

A missing link stays missing. If a response came from a server X-RAY did not see, or spans were lost, the recording lists that gap. It never connects the two sides itself.

## Rewinding the page

[src/client/film.ts](../src/client/film.ts) keeps a log of what changed in the page, from a `MutationObserver` and from typing. When you open a recording, the page is cloned into a separate frame without its scripts and handlers, and the log is played backwards or forwards on the clone. The live page stays in place, hidden behind it. If the action is still running when the copy is made, the copy is renewed once the timeline reaches a later moment. The log never leaves the browser.

A test makes 400 random changes to a page, jumps to 1,200 random moments and compares each with the real page at that time.

## Testing a fix

1. The X-RAY server asks your app to test an index. It sends only the query's id, the table and the columns.
2. Your app still holds the real values of the last 20 slow queries in memory. They are never sent to the X-RAY server.
3. A separate process, with a minimal environment, copies the database with `VACUUM INTO`. The original is opened read-only.
4. It times the query, creates the index and times it again. It compares checksums of the results, and times inserts with and without the index.
5. The copy is deleted, also when the test fails or the app is stopped.

If a query gives different results each time by itself, the report says the comparison is unknown.

## Storage and limits

Recordings live in `.xray/traces.db` in your project (SQLite, git-ignored). By default the last 200 are kept, up to 64 MB. One trace holds up to 4,000 spans per process and 250 per function; calls beyond that are counted and the recording says so.

## What could break

Prediction walks callers outward through static and recorded edges. "Run affected tests" goes further: it copies the project to a temporary folder, runs the reachable tests before and after your edit, and reports only tests that passed before and fail now. Tests that were already failing are reported separately.

## The assistant

Questions are answered from the index and the recording first, with no model. If you configure one, it receives numbered evidence and must cite it. Citations that do not exist are removed, sentences without evidence are marked, and figures that appear nowhere in the evidence are flagged. The reasoning itself is not checked.

## Security

- The server listens on 127.0.0.1 only and rejects other `Host` headers.
- The token in your page can only send spans. Reading source, opening files and running tests need a second token that your page never receives.
- Values are recorded as shapes (`string(19)`), not contents. `--values` records contents after scrubbing. Keys that look secret are always hidden.
- URLs lose query values. SQL loses its literals.
- The channel that asks your app to test an index needs the ingest token and refuses any request that comes from a browser.
- File access is limited to indexed files inside the project, with symlinks resolved.
- Tests run with a minimal environment, so secrets in your shell are not passed on. They are still your project's code and run with your permissions.
