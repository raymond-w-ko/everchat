// The guard's view of the web standards that the client's files use beyond
// `ESNext` and the core's declarations (`../core/tsconfig.core.d.ts`), for
// the package's own program (tsconfig.json of this package) only. The guard
// has no Node and no Bun types. A new global goes here, in its smallest
// shape, never into a file of `src`. Bun, Node and workerd have them all.

declare class URL {
  constructor(url: string)
}

declare class Headers {
  get(name: string): string | null
}

// Beside what the core's declarations have of it.
interface AbortSignal {
  addEventListener(type: "abort", listener: () => void, options: { readonly once: boolean }): void
}

interface ReadableStreamDefaultReader<A> {
  read(): Promise<{ readonly done: false; readonly value: A } | { readonly done: true; readonly value: undefined }>
  cancel(): Promise<void>
}
interface ReadableStreamDefaultController<A> {
  enqueue(chunk: A): void
  close(): void
  error(cause: unknown): void
}
declare class ReadableStream<A> {
  constructor(source: { pull(controller: ReadableStreamDefaultController<A>): Promise<void>; cancel(): Promise<void> })
  getReader(): ReadableStreamDefaultReader<A>
  cancel(): Promise<void>
}

interface RequestInit {
  readonly headers?: Headers | Readonly<Record<string, string>>
}
declare class Response {
  constructor(body: ReadableStream<Uint8Array> | null, init: { readonly status: number; readonly headers: Readonly<Record<string, string>> })
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly body: ReadableStream<Uint8Array> | null
}
declare function fetch(url: string | URL, init?: RequestInit): Promise<Response>
