# Limitations

**Frameworks.** The tests run against React 19 with Vite 8, and Next.js 16 with the App Router. Other versions may work but have not been tried. Vue, Svelte, Angular and Solid have no component inspection. A Vite page without React is tested: clicks, handlers and requests are followed, and components are not. A dev server that starts Vite from its own code is attached only if the project has a `vite.config` file. Bun and Deno are not supported.

**Databases.** `node:sqlite` is tested against the real thing. PostgreSQL (`pg`) and `better-sqlite3` are experimental: they are tested only against stand-ins, never a real server or build. Any other driver needs one line of code: `globalThis.__XRAY__?.query('mysql', sql, () => run(sql))`.

**What is not recorded**
- Generators, constructors, getters and setters. Their time counts towards their caller.
- The part of a promise-returning function that runs after it returns, unless the function is `async`.
- Next.js files that start with `"use server"`.
- The original source of files that are already compiled. X-RAY points at the compiled file.
- Code inside `node_modules` or `vendor`.
- An API that runs inside Vite's own dev server, for example as a Vite plugin. The recording says so. Run it as its own server to see inside.
- Every call in very heavy actions. One action keeps up to 4,000 steps from each process, and 250 from each function. Later calls are counted, and their time is shown as part of the step they happened in, with the number of unrecorded calls beside it.
- Files larger than 1.5 MB are left off the map, and the map says how many. Their calls are still recorded.
- Workers, WebSockets and server-sent events.
- TypeScript run through `tsx` or `ts-node` is untested. Node's own type stripping is tested.

**Accuracy**
- Timings come from development builds, which are slower than production.
- Impact prediction over-reports when many functions share one request helper, and can miss dynamic calls.
- State kept in external stores is linked to renders only by timing.
- In Next.js, a query's location can fall back to its enclosing function.
- "Network" time is what remains between the browser's fetch and the server's request, so it includes proxies.

**Side effects**
- Instrumented code changes `Function.prototype.toString()` output.
- The React Compiler may skip instrumented components, because it does not optimise around `try…finally`.
- Your app process uses more memory (see the benchmarks), because it loads the TypeScript compiler.

**Rewinding the page**
- It works for actions you open from the page itself, until the page reloads. Recordings opened in their own tab show outlines instead of the page.
- The last 4,000 changes are kept. If an action is older than that, the page is shown as it is now and X-RAY says so. The same goes for pages with more than 60,000 elements, or with visible web components, because copying those would run their code. On such pages, fixed-position elements can shift if the page was scrolled.
- Embedded frames and videos are left blank. A canvas shows its latest picture, not the one from that moment.
- Passwords are never read. The copy shows dots.
- Other tools replay pages too, such as rrweb, Sentry and Replay. What is different here is that the page moves together with the code behind it.

**Testing a fix**
- Only missing indexes, only in `node:sqlite`, and only up to 512 MB. PostgreSQL is not covered.
- It measures one query with the values it was called with. Other values may gain less.
- Your computer is not your production server, and a busy computer gives slower and less steady times.
- Times marked "about", and the time for the whole action, are estimates: the recorded time minus the measured saving.
- Queries that call functions your app added to SQLite cannot be tested.
- An in-memory database is copied by your app's own process, which takes a moment for large ones.

**Platforms.** Developed and tested on macOS with Node 25. Linux and Windows code paths exist but have not been run.
