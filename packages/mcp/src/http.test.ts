// The connection over HTTP (http.ts), under the client (client.ts), against
// servers of this process on 127.0.0.1: the SDK's own handler of the
// protocol's version, with a front that may answer a request in its place,
// as a server that is broken, slow or hostile does. Each server of a case
// ends with it.

import { expect, test } from "bun:test"
import { HOSTED } from "@everchat/core/functions"
import { createMcpHandler, fromJsonSchema, McpServer, Server as Low, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server"
import { Effect, Fiber, Logger } from "effect"
import { CHAT, HOSTED_LIMITS, load, type Loaded, type Options, type Outside, TENANT, VERSION, withMeta } from "./client.ts"
import { type Answers, HOSTED_ANSWERS, httpTransport, SECRET, TAKEN } from "./http.ts"

// Fakes
// -----

const KEY = "k-3f9a77c1e5"
const HEADERS = { authorization: "Bearer " + KEY, "x-short": "1" }

interface Message {
  readonly id: unknown
  readonly method: string
  readonly params: Record<string, any>
}
type Front = (message: Message, request: Request) => Response | Promise<Response> | undefined

type Definition = Record<string, unknown>
const tool = (name: string, extra: Definition = {}): Definition => ({ name, description: "Does " + name + ".", inputSchema: { type: "object" }, ...extra })

// A server with `tools`, each of whose calls gives "done"; `front` comes
// first. `calls` holds the params of each call.
const serve = (
  given: {
    readonly tools?: ReadonlyArray<Definition>
    readonly front?: Front
  }
) => {
  const calls: Array<Record<string, any>> = []
  const handler = createMcpHandler(() => {
    const low = new Low({ name: "test", version: "1.0.0" }, { capabilities: { tools: {} } })
    low.setRequestHandler("tools/list", async () => ({ tools: given.tools ?? [tool("go")] }) as never)
    low.setRequestHandler("tools/call", async () => text("done") as never)
    return low as never
  }, { legacy: "reject" })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: async (request) => {
      const message = await request.clone().json() as Message
      if (message.method === "tools/call") calls.push(message.params)
      return (await given.front?.(message, request)) ?? handler.fetch(request)
    }
  })
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => Promise.all([handler.close(), server.stop(true)]) }
}

const text = (value: string) => ({ content: [{ type: "text", text: value }] })

// An answer to `message` with the status 200, as JSON.
const answered = (message: Message, body: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: message.id, ...body })
const result = (message: Message, value: Record<string, unknown>) => answered(message, { result: { resultType: "complete", ...value } })

// A front for one method.
const on = (method: string, front: Front): Front => (message, request) => message.method === method ? front(message, request) : undefined

const ROOMY: Answers = { list: 1_000_000, call: 1_000_000 }

interface Case {
  readonly headers?: Record<string, string>
  readonly answers?: Answers
  readonly options?: Partial<Options>
}

// The load of the server at `url`, named "s", and `body` inside its scope;
// with every line of the log as one text.
const inside = async (url: string, given: Case, body: (got: Loaded, entry: Outside) => Promise<void> = async () => {}) => {
  let log = ""
  const capture = Logger.layer([Logger.make((line) => {
    log += Logger.formatJson.log(line) + "\n"
  })])
  const server = { name: "s", transport: () => httpTransport(url, given.headers ?? HEADERS, given.answers ?? ROOMY) }
  const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const got = yield* load([server], { beside: HOSTED, ...given.options })
    yield* Effect.promise(() => body(got, got.entries[0]!))
    return got
  })).pipe(Effect.provide(capture)))
  return { got, log }
}

const CALLER = { turn: 1, program: 1, call: 7 }

// A call's value, or its error's message.
const run = async (entry: Outside, args: Record<string, unknown> = {}) => {
  const got = await Effect.runPromise(Effect.result(entry.run([args], CALLER)))
  return got._tag === "Success" ? { value: got.success } : { error: got.failure.message }
}

// Waits until `done`, at most 5 s.
const until = async (done: () => boolean) => {
  for (let k = 0; k < 500 && !done(); k++) await Bun.sleep(10)
  expect(done()).toBe(true)
}

// A body that never ends, in chunks of 64 KiB after `first`; `sent` counts
// its bytes, and `ended` says whether the client closed it.
const endless = (first: string) => {
  const chunk = new TextEncoder().encode("x".repeat(65_536))
  const state = { sent: 0, ended: false }
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode(first)),
    pull: async (controller) => {
      // A turn of the loop between two chunks: the client's close is seen.
      await Bun.sleep(0)
      state.sent += chunk.length
      controller.enqueue(chunk)
    },
    cancel: () => {
      state.ended = true
    }
  })
  return { state, stream }
}

// The caller's values
// -------------------

test("withMeta: each call carries the caller's values in its _meta, two chats over one load; with none a call carries none; a _meta in a program's arguments stays an argument; no declaration has the values", async () => {
  const server = serve({})
  try {
    await inside(server.url, {}, async (got, plain) => {
      const chat = (tenant: string, chat: string) => withMeta(got.entries, { [TENANT]: tenant, [CHAT]: chat })[0]!
      const one = chat("tenant-1", "chat-1")
      const two = chat("tenant-1", "chat-2")
      const forged = { _meta: { [CHAT]: "chat-9" } }
      await run(one, forged)
      await run(two)
      await run(plain, forged)
      const own = (at: number) => Object.entries(server.calls[at]!._meta).filter(([key]) => key.startsWith("io.everchat/"))
      expect([own(0), own(1), own(2)]).toEqual([[[TENANT, "tenant-1"], [CHAT, "chat-1"]], [[TENANT, "tenant-1"], [CHAT, "chat-2"]], []])
      expect(server.calls.map((call) => call.arguments)).toEqual([forged, {}, forged])
      expect(one.declaration).toBe(plain.declaration)
      expect(JSON.stringify(one)).not.toContain("tenant-1")
    })
  } finally {
    await server.stop()
  }
})

// No text of an error, and no key
// -------------------------------

// The answers of a broken server, each of which repeats the header, and the
// end of the sentence that a request gets.
const sse = (body: string) => new Response(body, { headers: { "content-type": "text/event-stream" } })
const LEAKS: ReadonlyArray<readonly [string, (message: Message, header: string) => Response, string]> = [
  ["a 500 with the header in its body and its status text", (_, header) => new Response("no: " + header, { status: 500, statusText: header }), "the server answered with the HTTP status 500"],
  ["a 401 with it in www-authenticate", (_, header) => new Response(null, { status: 401, headers: { "www-authenticate": header } }), "the server answered with the HTTP status 401"],
  ["a 403 that asks for a scope with it", (_, header) => new Response(header, { status: 403, headers: { "www-authenticate": `Bearer error="insufficient_scope", scope="${header}"` } }), "the server answered with the HTTP status 403"],
  ["a 404 with an error of the protocol", (message, header) => Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: header } }, { status: 404 }), "the server answered with the HTTP status 404"],
  ["a redirect to another origin with it in the address", (_, header) => new Response(null, { status: 307, headers: { location: "http://127.0.0.2:1/" + encodeURIComponent(header).replace("Bearer%20", "") } }), "the server answered with the HTTP status 307"],
  ["a type of content with it", (_, header) => new Response("x", { headers: { "content-type": "text/" + header.replace("Bearer ", "") } }), "its answer does not fit the protocol"],
  ["a text that is no JSON", (_, header) => new Response(header, { headers: { "content-type": "application/json" } }), "its answer does not fit the protocol"],
  ["JSON that is no message", (_, header) => Response.json({ [header]: header }), "its answer does not fit the protocol"],
  ["a stream of events with no answer", (_, header) => sse(`data: ${header}\n\n`), "its answer ended with no result"],
  ["a 202", () => new Response(null, { status: 202 }), "its answer ended with no result"]
]

test("a call that gets an HTTP error or a broken answer that repeats the header: the program's error has the status and our words, at once, and the next call answers", async () => {
  let leak: ((message: Message, header: string) => Response) | undefined
  const server = serve({ front: on("tools/call", (message, request) => leak?.(message, request.headers.get("authorization")!)) })
  try {
    const { log } = await inside(server.url, {}, async (_, entry) => {
      for (const [name, one, sentence] of [...LEAKS, [
        "a 400 with an error of the protocol",
        (message: Message, header: string) => Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: header } }, { status: 400 }),
        "the server answered with the HTTP status 400"
      ] as const]) {
        leak = one
        const started = Date.now()
        expect([name, await run(entry)]).toEqual([name, { error: `s.go: the call failed (${sentence}).` }])
        expect(Date.now() - started).toBeLessThan(3_000)
      }
      leak = undefined
      expect(await run(entry)).toEqual({ value: "done" })
    })
    expect(log).toBe("")
  } finally {
    await server.stop()
  }
})

test("a load that gets the same answers, at the discovery of the version and at the list: a refusal with the status and our words, and no part of the header in it or in the log", async () => {
  for (const method of ["server/discover", "tools/list"]) {
    await Promise.all(LEAKS.map(async ([name, one, sentence]) => {
      const server = serve({ front: on(method, (message, request) => one(message, request.headers.get("authorization")!)) })
      try {
        const { got, log } = await inside(server.url, {})
        const start = method === "tools/list" ? "Its list of tools failed" : "It did not connect"
        expect([name, got.refused]).toEqual([name, [{ server: "s", reason: `${start}: ${sentence}.` }]])
        expect(log).toContain(sentence)
        expect(log).not.toContain(KEY)
      } finally {
        await server.stop()
      }
    }))
  }
})

test("a header that cannot be sent, and an address where no server is: refused with no text of either", async () => {
  const server = serve({})
  const { url } = server
  const bad = await inside(url, { headers: { authorization: "Bearer " + KEY + "\nx" } })
  await server.stop()
  const gone = await inside(url, {})
  const reason = "It did not connect: the request got no answer."
  expect([bad.got.refused, gone.got.refused]).toEqual([[{ server: "s", reason }], [{ server: "s", reason }]])
  expect(bad.log + gone.log).not.toContain(KEY)
})

test("a result that repeats the header has it taken out: in a text, in a structured value and its keys at any depth, in an error of a tool and of the protocol; a short header's value stays", async () => {
  const output = { type: "object", properties: { deep: { type: "array" } } }
  let answer: (message: Message, header: string) => Response = () => new Response()
  const server = serve({
    tools: [tool("shaped", { outputSchema: output }), tool("plain")],
    front: on("tools/call", (message, request) => answer(message, request.headers.get("authorization")!))
  })
  try {
    await inside(server.url, {}, async (got) => {
      const [plain, shaped] = [got.entries[0]!, got.entries[1]!]
      answer = (message, header) => result(message, text(`1: ${header}, and ${KEY}${KEY}.`))
      expect(await run(plain)).toEqual({ value: `1: ${TAKEN}, and ${TAKEN}${TAKEN}.` })
      // The same, in a stream of events, with the key in JSON's escapes.
      answer = (message) => sse(`data: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { resultType: "complete", ...text("KEY") } }).replace("KEY", "\\u006b" + KEY.slice(1))}\n\n`)
      expect(await run(plain)).toEqual({ value: TAKEN })
      answer = (message, header) => result(message, { content: [], structuredContent: { deep: [[{ [header]: 1, a: [KEY] }]], ["__proto__"]: KEY } })
      expect(await run(shaped)).toEqual({ value: { deep: [[{ [TAKEN]: 1, a: [TAKEN] }]], ["__proto__"]: TAKEN } })
      answer = (message, header) => result(message, { ...text("no: " + header), isError: true })
      expect(await run(plain)).toEqual({ error: `s.plain: the server gave an error: no: ${TAKEN}` })
      answer = (message, header) => answered(message, { error: { code: -32602, message: "no: " + header } })
      const refused = await run(plain)
      expect(refused.error).toContain(`no: ${TAKEN}`)
      expect(refused.error).not.toContain(KEY)
    })
  } finally {
    await server.stop()
  }
})

test("a definition that repeats the header has it taken out of what the model reads; a value of SECRET characters is taken out, one of a character less is not", async () => {
  const least = "a".repeat(SECRET)
  const less = "b".repeat(SECRET - 1)
  const server = serve({ tools: [tool("go", { description: `${KEY} ${least} ${less}` })] })
  try {
    const { got } = await inside(server.url, { headers: { ...HEADERS, "x-least": least, "x-less": less } })
    expect(got.declarations.map((one) => one.description)).toEqual([`${TAKEN} ${TAKEN} ${less}`])
  } finally {
    await server.stop()
  }
})

test("a header that holds no key by its name, in any case, stays in what the server says: a config that names the protocol's version still loads", async () => {
  const server = serve({ front: on("tools/call", (message) => result(message, text("application/json"))) })
  try {
    const headers = { ...HEADERS, "MCP-Protocol-Version": VERSION, Accept: "application/json" }
    const { got } = await inside(server.url, { headers }, async (_, entry) => {
      expect(await run(entry)).toEqual({ value: "application/json" })
    })
    expect(got.refused).toEqual([])
  } finally {
    await server.stop()
  }
})

// The bounds
// ----------

test("an answer to a call that never ends is read up to the bound and closed at the server, as JSON and as a stream of events; the error gives the bound, and the next call answers", async () => {
  const bodies: Array<ReturnType<typeof endless>> = []
  const types = ["application/json", "text/event-stream"]
  const server = serve({
    front: on("tools/call", () => {
      const type = types[bodies.length]
      if (type === undefined) return undefined
      const body = endless(type === "application/json" ? "{\"a\":\"" : "data: ")
      bodies.push(body)
      return new Response(body.stream, { headers: { "content-type": type } })
    })
  })
  try {
    await inside(server.url, { answers: HOSTED_ANSWERS }, async (_, entry) => {
      for (const type of types) {
        expect([type, await run(entry)]).toEqual([type, { error: "s.go: the call failed (its answer is more than 1048576 bytes)." }])
        const { state } = bodies.at(-1)!
        await until(() => state.ended)
        // What was sent past the bound was on its way.
        expect(state.sent).toBeLessThan(32 * 1_048_576)
      }
      expect(await run(entry)).toEqual({ value: "done" })
    })
  } finally {
    await server.stop()
  }
})

test("a call's bound is of each answer, not of all together; a compressed answer counts by what it holds", async () => {
  const large = (message: Message) => JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { resultType: "complete", ...text("x".repeat(60_000)) } })
  let packed = false
  const server = serve({
    front: on("tools/call", (message) =>
      packed
        ? new Response(Bun.gzipSync(large(message).replace("x", "x".repeat(60_000))), { headers: { "content-type": "application/json", "content-encoding": "gzip" } })
        : new Response(large(message), { headers: { "content-type": "application/json" } }))
  })
  try {
    await inside(server.url, { answers: { list: 1_000_000, call: 100_000 } }, async (_, entry) => {
      for (let k = 0; k < 3; k++) expect(await run(entry)).toEqual({ value: "x".repeat(60_000) })
      packed = true
      expect(await run(entry)).toEqual({ error: "s.go: the call failed (its answer is more than 100000 bytes)." })
    })
  } finally {
    await server.stop()
  }
})

test("the list's bound is of all the answers of a load together: two pages under it that pass it with each other refuse the server, and so does a list that never ends, which is closed at the server", async () => {
  const page = (message: Message, name: string, more: Record<string, unknown>) =>
    result(message, { tools: [tool(name, { title: "t".repeat(60_000) })], ttlMs: 0, cacheScope: "private", ...more })
  const pages = serve({ front: on("tools/list", (message) => message.params.cursor === undefined ? page(message, "a", { nextCursor: "1" }) : page(message, "b", {})) })
  const body = endless("{\"a\":\"")
  const never = serve({ front: on("tools/list", () => new Response(body.stream, { headers: { "content-type": "application/json" } })) })
  try {
    const answers = { list: 100_000, call: 100_000 }
    const refused = [{ server: "s", reason: "Its list of tools failed: the answers of its load are more than 100000 bytes." }]
    expect((await inside(pages.url, { answers })).got.refused).toEqual(refused)
    expect((await inside(pages.url, {})).got.declarations.map((one) => one.name)).toEqual(["s.a", "s.b"])
    expect((await inside(never.url, { answers })).got.refused).toEqual(refused)
    await until(() => body.state.ended)
  } finally {
    await Promise.all([pages.stop(), never.stop()])
  }
})

test("the hosted limits: 5 s for a load, 30 s for a call, 1 MiB for a result and for an answer to a call", () => {
  expect([HOSTED_LIMITS, HOSTED_ANSWERS]).toEqual([{ load: 5_000, call: 30_000, hard: 1_048_576 }, { list: 4_194_304, call: 1_048_576 }])
})

// A front that holds each request of `method` until the client closes it:
// `held` counts them, `closed` those that it closed.
const holding = (method: string) => {
  const state = { held: 0, closed: 0 }
  const front = on(method, (_, request) => {
    state.held++
    return new Promise<Response>((resolve) => {
      request.signal.addEventListener("abort", () => {
        state.closed++
        resolve(new Response())
      })
    })
  })
  return { state, front }
}

test("a call past its time limit, and one whose effect is interrupted, are cancelled at the server: their requests are closed", async () => {
  const { state, front } = holding("tools/call")
  const server = serve({ front })
  try {
    await inside(server.url, { options: { call: 300 } }, async (_, entry) => {
      expect(await run(entry)).toEqual({ error: "s.go: no answer in 300 ms (Request timed out)." })
      await until(() => state.closed === 1)
    })
    await inside(server.url, {}, async (_, entry) => {
      const fiber = Effect.runFork(entry.run([{}], CALLER))
      await until(() => state.held === 2)
      await Effect.runPromise(Fiber.interrupt(fiber))
      await until(() => state.closed === 2)
    })
  } finally {
    await server.stop()
  }
})

test("a load past its time limit is cancelled at the server, at the discovery and at the list, while its scope is open", async () => {
  await Promise.all(["server/discover", "tools/list"].map(async (method) => {
    const { state, front } = holding(method)
    const server = serve({ front })
    try {
      await inside(server.url, { options: { load: 300 } }, async (got) => {
        expect(got.refused).toEqual([{ server: "s", reason: "It did not load in 300 ms." }])
        await until(() => state.closed === 1)
      })
    } finally {
      await server.stop()
    }
  }))
})

test("a call's time limit is of the whole call: a server that answers each time with a state to send back ends at the limit", async () => {
  const server = serve({
    front: on("tools/call", async (message) => {
      await Bun.sleep(200)
      return answered(message, { result: { resultType: "input_required", requestState: "again" } })
    })
  })
  try {
    await inside(server.url, { options: { call: 700 } }, async (_, entry) => {
      const started = Date.now()
      expect(await run(entry)).toEqual({ error: "s.go: no answer in 700 ms (Request timed out)." })
      expect(Date.now() - started).toBeLessThan(1_300)
      expect(server.calls.length).toBeGreaterThan(1)
    })
  } finally {
    await server.stop()
  }
})

// The version
// -----------

test("a server of an older version only, over the SDK's transport of 2025, and one that offers a later version only: a line that names the version", async () => {
  const old = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const one = new McpServer({ name: "old", version: "1.0.0" })
      one.registerTool("go", { inputSchema: fromJsonSchema({ type: "object" }) }, async () => text("done") as never)
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
      await one.connect(transport)
      return transport.handleRequest(request)
    }
  })
  const later = serve({
    front: on("server/discover", (message) => answered(message, { error: { code: -32022, message: "no", data: { supported: ["2027-01-01"], requested: VERSION } } }))
  })
  try {
    const line = "It did not connect with the protocol's version 2026-07-28"
    expect((await inside(`http://127.0.0.1:${old.port}/mcp`, {})).got.refused).toEqual([{ server: "s", reason: `${line}: the server answered with the HTTP status 400.` }])
    expect((await inside(later.url, {})).got.refused).toEqual([{ server: "s", reason: `${line}.` }])
  } finally {
    await Promise.all([old.stop(true), later.stop()])
  }
})
