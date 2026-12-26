# X-RAY

> **Live Demo:** [aarav-xray.vercel.app](https://aarav-xray.vercel.app) — Interactive trace explorer + OpenAI/Claude BYOK debugger


Click anything in your application and see exactly how it works, from pixels to database.

![A click on "Place order" lifts the page into films. Time is dragged back until the receipt disappears, then a missing index is tested on a copy of the database](docs/media/demo.gif)

This is the example shop, recorded live ([full-quality video](docs/media/demo.mp4)). One click on "Place order" lifts the page off the screen as the first of five films: the page, its components, the browser code, the server and the database. Amber marks where the time went. Drag the timeline back and the page itself goes back, to before the receipt appeared.

X-RAY runs on your machine. It has no account and sends nothing anywhere unless you configure a cloud model.

## Try the example

You need Node 22.15 or later. X-RAY is not on npm yet, so run it from this folder:

```bash
npm install && npm install --prefix examples/shop && npm run build
npm run demo
```

Open http://127.0.0.1:5180, add something to the cart, press **Alt+X** (Option+X on a Mac), then **Shift-click "Place order"**.

## Use it on your project

In your project folder, put `xray dev` where you would normally run your dev script:

```bash
node /path/to/xray/dist/cli/main.js dev
```

That runs your `dev` script with X-RAY attached. Vite and Next.js are set up automatically and no files in your project are edited. For anything else, name the command: `xray dev -- node server.js`.

Then, in your app:

| Do this | To get this |
|---|---|
| Alt+X, then hover | The component and its file and line |
| Click | Props, state, handlers, source, and a button to open your editor |
| Shift-click | Run the action for real and watch the signal travel |

## What you can do with it

**Follow one action.** Every step shows its source line and time. Play it, or drag through it.

**Rewind the page.** The page film shows what was on screen at each moment. It is a copy, so your running app is never touched, and it stays in your browser.

![The same click, dragged back to its first moments, before anything reached the server](docs/media/rewind.png)

**Test a fix before you make it.** When a query needs an index, press "Test this fix on a copy". X-RAY copies your SQLite database to a temporary file, runs the real query with and without the index, checks that the results match, and deletes the copy. You see the speed-up, the disk space and what each insert will cost.

![The index measured on a temporary copy, with the films showing the action as it would be](docs/media/proof.png)

**Find what is slow.** X-RAY reports slow queries (with the query plan and a suggested index), N+1 queries, repeated or chained requests, long functions, slow updates and wasted renders, along with the reason each component rendered.

**See what a change breaks.** Edit a function in the panel and run the affected tests. They run in a temporary copy, and X-RAY tells you which tests passed before and fail now.

![A one-line edit, and the test it breaks](docs/media/verify.png)

**See the whole system.** Functions grouped by file and layer. Solid blocks have run, and darker ones ran more often. Dashed ones are only known from the source.

![The system map of the example shop](docs/media/system.png)

**Ask questions.** "Why did this rerender?", "Where is this data coming from?", "What might break?" Answers come from the recording and the source, with links to both. No model is needed.

**Use the keyboard, or a phone.** Press `/` to find, ask or run anything, and `?` for every key. The arrow keys step through time and through the code that ran. The phone layout has the same films, timeline and answers.

### Always clear about how it knows

X-RAY labels every connection as **observed** (it ran), **read from the source**, **matched by name** (may be wrong) or **written by a model**. When it cannot see something, such as a backend it is not attached to, it says so and leaves the gap.

## Commands

```
xray dev [-- command]    start your app with X-RAY attached
xray open                explore past recordings without starting the app
xray traces              list recordings
xray trace last          print a recording as a call tree
xray ask "question"      answer from the index and the latest recording
xray impact [name]       what depends on a function, or on your uncommitted changes
xray export last         write a recording as OpenTelemetry JSON
xray doctor              check that this project is supported
xray clean               delete recordings and cache for this project
```

## Settings

Everything is optional. Create `xray.config.json` in your project:

```json
{
  "editor": "cursor",
  "propagateTo": ["http://localhost:4000"],
  "maxTraces": 200,
  "maxStorageMb": 64,
  "ai": { "provider": "ollama", "model": "qwen3.5:4b" }
}
```

`propagateTo` lists other local origins that should receive tracing headers. Without it, only your app's own origin does.

`ai.provider` can be `ollama`, `anthropic` or `openai-compatible`. With a cloud provider, your question, the evidence and source snippets are sent to it. For Claude, install `@anthropic-ai/sdk` in your project and sign in:

```bash
export ANTHROPIC_API_KEY=your-key
```


## Measurements

From `npm run bench` on an Apple M5 with 16 GB and Node 25.8.1. Raw results are in [bench/results.json](bench/results.json).

| | Result |
|---|---|
| Calls recorded under the right caller, browser | 5,311 of 5,311 |
| Calls recorded under the right caller, Node | 5,311 of 5,311 |
| Output of TypeScript's compiler, React's server renderer and Express, with all 25,219 of their functions rewritten and recorded | identical, byte for byte (`npm run bench:real`) |
| The slowest of those three, TypeScript compiling this project | 0.7 s untouched, 1.7 s rewritten, 2.2 s recorded (2.2 to 2.3 s across three runs) |
| Function names correct at their location | 756 of 756, in 57 files |
| Cost of recording one call | 0.54 µs; 0.4 to 1.1 µs across five runs |
| Added to a request with 25 queries | 0.48 ms (0.37 to 0.85 ms); 0.22 to 0.48 ms across runs |
| Added to a click that re-renders 29 components | Too small to separate from noise: -0.4 to +0.5 ms across runs |
| Added to app memory | 85 MB; 85 to 91 MB across runs |
| Index 5,000 files, first time / one file changed | 0.81 s / 0.09 s |
| Map of 5,000 files | 60 frames per second |

Call accuracy is scored on 120 random async programs that log their own true call tree while all running at once. They cover `await`, `Promise.all`, timers, loops and errors, but they are synthetic.

### Next to the tools you already have

The same click on "Place order", recorded by Chrome's Performance panel, Node's CPU profiler and X-RAY. A script searches each recording for the answer (`npm run bench:compare`).

| | Chrome Performance | Node CPU profile | X-RAY |
|---|---|---|---|
| The handler, the components that rendered, the prop that caused it, the request | Yes | No | Yes |
| The slow server function and the line of the query | No | Yes | Yes |
| The SQL, and why it was slow | No | No | Yes |
| Every server function that ran, even fast ones | No | No | Yes |
| One path from the click to the query | No | No | Yes |
| What the fix would change, measured | No | No | Yes |

We wrote the questions, and they are about this tool's job. Chrome and Node answer many that X-RAY cannot: layout, paint, garbage collection, native code and anything in production.

The assistant was scored on eight questions about the example shop (`npm run bench:ask`). Built-in answers got all eight right. A small local model, `qwen3.5:4b`, got seven: it left out why a component rendered. Eight questions on one project is a smoke test, not proof of general accuracy. Claude has not been tested.

## Limitations

The main ones, with the rest in [docs/limitations.md](docs/limitations.md):

- React only for components. Vue, Svelte and Angular are not supported.
- `node:sqlite` is properly tested. PostgreSQL and `better-sqlite3` support is experimental and has only been run against stand-ins.
- Generators, constructors and getters are not recorded.
- Developed on macOS. Linux and Windows are untested.
- Fixes are measured for missing indexes in `node:sqlite` databases up to 512 MB, and nothing else.
- For local development only. Do not run it in production.

## More

[How it works](docs/architecture.md), [research and comparisons](docs/research.md), [contributing](CONTRIBUTING.md). MIT licensed. The bundled Geist and Literata fonts are under the SIL Open Font License.

---

Author: [Aarav Shah](https://github.com/aarav-shah2010) (`aarav-shah2010`)
