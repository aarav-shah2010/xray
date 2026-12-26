# X-RAY: click anything, and see the code that made it happen

*Draft. Not published anywhere.*

You click "Place order", and it feels slow. Finding out why usually means a browser profiler, a server log and a database console, while you hold the connection between them in your head.

X-RAY shows it as one thing. The page you were using lifts off the screen and becomes the front of a stack. Behind it are the components, the browser code, the server and the database, with the path your click took through all of them. Blocks stand taller the more time they took, so you see the problem before you read anything.

![One click, from the page to the database](media/demo.gif)

## What it can do

**Rewind the page together with its code.** Drag the timeline back and the receipt disappears, the button is pressed again, and the query has not run yet. Your running app is not touched.

**Measure a fix before you make it.** X-RAY finds the query that reads every row. One button copies your database, builds the index there and runs your real query both ways. In the example shop, on an otherwise idle laptop, the query went from 26 ms to 0.01 ms with identical results. The index costs 17 MB of disk and about a microsecond per inserted row. The copy is then deleted.

**Say how it knows.** What ran is drawn solid. What was only read from the source is dashed. Guesses and model-written text have their own marks, and a missing link is shown as missing.

## The evidence

- 120 random async programs, all running at once, logged their own true call tree. X-RAY put 5,311 of 5,311 calls under the right caller, in Node and again in Chrome.
- It does not change what your program does, in the hardest test we could give it. We rewrote all 25,219 functions of TypeScript's compiler, React's server renderer and Express, and recorded them at work. Their output was identical, byte for byte. That is far more than X-RAY records in normal use, and there it was slow: compiling this project took 2.2 seconds instead of 0.7.
- We recorded one click with Chrome's Performance panel, Node's CPU profiler and X-RAY, and searched each recording for eleven answers. Chrome held four, Node two and X-RAY all eleven. We chose the questions, and they are about this tool's job.
- Recording a call costs 0.4 to 1.1 microseconds. The interface holds 60 frames per second on a map of 5,000 files.

You can repeat all of it with `npm run bench`, `npm run bench:real` and `npm run bench:compare`. The figures are from one Apple M5 laptop.

## The limits

- The example shop is ours, and its missing index is deliberate. X-RAY has also run on Express, React and TypeScript's compiler set up as if they were a project, but not on a large production codebase, or by anyone outside this project.
- It supports React with Vite or Next.js, and Node.
- Fixes are measured only for missing indexes in SQLite. PostgreSQL recording is experimental and has never run against a real server.
- It was developed on macOS. Linux and Windows are untested.
- It is for development, not production.

## Try it

It runs on your computer, needs no account, and sends nothing anywhere unless you set up a cloud model.

```bash
npm install && npm install --prefix examples/shop && npm run build
npm run demo
```

Open http://127.0.0.1:5180, add something to the cart, press Alt+X (Option+X on a Mac), and Shift-click "Place order".
