# Research notes

Repository figures were read on 25 December 2026.

## What exists

| Kind | Examples (stars) | What it does well | What it leaves open |
|---|---|---|---|
| Click to source | [React Grab](https://github.com/aidenybai/react-grab) (7,793), [code-inspector](https://github.com/zh-lx/code-inspector) (3,056), click-to-component (2,347), LocatorJS (1,826) | Fast jump from an element to its file | Stops at the file: no behaviour, no backend |
| Render inspection | React DevTools, [React Scan](https://github.com/aidenybai/react-scan) (21,888) | Which components rendered | Not which request or query came of it |
| Tracing | [OpenTelemetry JS](https://github.com/open-telemetry/opentelemetry-js) (3,570), Jaeger (23,586), Grafana (78,580), Sentry (46,050) | Services and production traffic | Function-level detail needs manual spans; browser async context is an [open problem](https://github.com/open-telemetry/opentelemetry-js/issues/5104) |
| Code graphs | [GitNexus](https://github.com/abhigyanpatwari/GitNexus) (49,303), [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) (50,380), dependency-cruiser (7,574), madge (10,198) | Whole-repository structure, often for AI agents | Static: possible calls, not the ones that happened |
| Runtime recording | [AppMap](https://github.com/getappmap/appmap-js) (55), Replay | Recorded executions | AppMap's JavaScript agent is server-focused; Replay needs its own browser |

The nearest idea found is [Flowtrace](https://marketplace.visualstudio.com/items?itemName=tanmay0922.flowtrace-vscode), which draws screen-to-database paths in VS Code from static analysis.

## Complaints that shaped the design

- Whole-program call graphs turn into hairballs, and static ones [can be wrong](https://dev.to/kakacheaper/i-deleted-4080-lines-and-rebuilt-from-scratch-heres-why-call-graphs-are-wrong-for-ai-generated-1606). X-RAY opens on one recorded action, groups by layer, and draws call lines only when you ask about something.
- Source locators break with new React versions and bundlers ([LocatorJS #161](https://github.com/infi-pc/locatorjs/issues/161), [code-inspector #584](https://github.com/zh-lx/code-inspector/issues/584)). X-RAY writes the location into the element at compile time and does not depend on React internals for it.
- React Scan users ask [why something rendered](https://github.com/aidenybai/react-scan/issues/404), not only that it did.

## Ideas that are not new

- Replaying a page from its changes: rrweb, Sentry and Replay.
- Trying an index without committing to it: HypoPG does this in PostgreSQL by asking the planner, and the SQLite shell's `.expert` command suggests indexes. X-RAY builds the index on a copy and times it, starting from the click that was slow.

These notes come from general knowledge of the tools. They were not run for this comparison.

## The gap

We found no open-source tool that joins a click, its handler, the request, the server functions, the SQL and the resulting re-render in one local recording, and links each step to its line. [Chrome's Performance panel and Node's profiler](../README.md#next-to-the-tools-you-already-have) each cover part of it. That is a statement about this search, not proof that none exists.

## Naming

"X-RAY" collides with AWS X-Ray, Xray-core and at least one [static code viewer](https://github.com/ivanstnsk/xray). Choose a more distinct name before publishing. Availability of `xray-devtools` on npm has not been checked.
