/** How we know something. This is the most important type in the project: every edge and claim carries one. */
export type Evidence = 'observed' | 'static' | 'heuristic' | 'ai';

export type SiteKind = 'component' | 'hook' | 'handler' | 'effect' | 'route' | 'method' | 'function' | 'callback';

/** A function in the user's source. `id` is `file:line:col` (1-based) in the ORIGINAL source, so the
 *  static index and the runtime agree on identity without exchanging any registry. */
export interface Site {
  id: string; file: string; line: number; col: number; endLine: number;
  name: string; kind: SiteKind; async: boolean; parent?: string; exported?: boolean;
}

export type SpanKind =
  | 'interaction' | 'load' | 'component' | 'hook' | 'handler' | 'effect' | 'function' | 'method' | 'callback' | 'route'
  | 'state' | 'fetch' | 'request' | 'db' | 'commit' | 'render' | 'paint';

export interface Span {
  id: string;
  /** trace id */ t: string;
  /** parent span id */ p?: string;
  k: SpanKind;
  /** name */ n: string;
  /** site id, `file:line:col` */ s?: string;
  /** start, epoch ms */ a: number;
  /** duration ms; -1 while open */ d: number;
  /** error message */ e?: string;
  /** redacted attributes */ q?: Record<string, unknown>;
  /** causal links to other spans (e.g. a commit caused by a state update) */ l?: string[];
  /** process that observed it */ o?: 'browser' | 'server';
}

export interface Notice { t: string; type: 'truncated' | 'lost' | 'unsupported' | 'timeout' | /** answered by a bundler's own dev server, named in msg */ 'bundler'; msg: string; site?: string; count?: number }
export interface Patch { id: string; t: string; q: Record<string, unknown> }
export interface IngestBatch { token: string; spans?: Span[]; notices?: Notice[]; patches?: Patch[]; /** spans that never arrived, by trace, so only a recording that really has a hole says so */ dropped?: Record<string, number>; done?: string[]; from: 'browser' | 'server'; hashes?: Record<string, string> }

export interface Gap { kind: 'backend-not-observed' | 'missing-parent' | 'truncated' | 'open-span' | 'lost' | 'unsupported'; msg: string; span?: string }

export interface Trace {
  id: string; name: string; started: number; dur: number; status: 'ok' | 'error'; live: boolean;
  spans: Span[]; gaps: Gap[]; /** file → content hash at record time */ hashes: Record<string, string>;
}
export type TraceSummary = Omit<Trace, 'spans' | 'gaps' | 'hashes'> & { spanCount: number; gapCount: number; findings: number; queries: number; layers: string[] };

export type Layer = 'ui' | 'client' | 'network' | 'server' | 'data' | 'shared' | 'test';
export interface GraphNode { id: string; label: string; kind: SiteKind | 'table' | 'file' | 'module' | 'test'; layer: Layer; file?: string; line?: number; endLine?: number; seen: number }
export interface GraphEdge { from: string; to: string; type: 'call' | 'render' | 'ref' | 'http' | 'sql' | 'test' | 'runtime'; evidence: Evidence; seen: number; line?: number }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; files: number; version: number; /** files left out: too large, or unreadable */ skipped?: number }

export interface Finding {
  id: string; rule: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string;
  /** milliseconds attributable to this problem, measured from spans */ costMs: number;
  spans: string[]; site?: string; evidence: Evidence; fix?: string; /** an index worth testing on a copy of the database */ index?: { table: string; cols: string[] };
}
