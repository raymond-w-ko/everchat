// The connection over HTTP (http.ts), under the client (client.ts), against
// servers of this process on 127.0.0.1: the SDK's own handler of the
// protocol's version, with a front that may answer a request in its place,
// as a server that is broken, slow or hostile does. Each server of a case
// ends with it.

import { expect, test } from "bun:test"
import { HOSTED } from "@everchat/core/functions"
import { createMcpHandler, fromJsonSchema, McpServer, Server as Low, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server"
import { Effect, Fiber, Logger, Scope } from "effect"
import { CHAT, HOSTED_LIMITS, load, type Loaded, MARK, type Options, type Outside, TENANT, VERSION, withMeta } from "./client.ts"
import { type Answers, HOSTED_ANSWERS, httpTransport } from "./http.ts"
import { SHORT, TAKEN } from "./secrets.ts"

// Fakes
// -----

const KEY = "k-3f9a77c1e5"
const HEADERS = { authorization: "Bearer " + KEY }
const SECRETS = ["Bearer " + KEY, KEY]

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
  readonly secrets?: ReadonlyArray<string>
  readonly marked?: boolean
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
  const server = {
    name: "s",
    transport: () => httpTransport(url, given.headers ?? HEADERS, given.answers ?? ROOMY),
    secrets: given.secrets ?? SECRETS,
    marked: given.marked ?? false
  }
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

// The codes are Bun's, as 1.4.5 and 1.5.0 give them; a real certificate of a
// private authority, and one of another name: packages/host/tests/hosted.test.ts.
test("a request with no answer says why, for a name that cannot be found and each fault of the certificate, at a load and at a call; any other fault is no answer; no text of Bun's error", async () => {
  const untrusted = "the server's certificate is of no authority that this process trusts"
  const real = globalThis.fetch
  const server = serve({})
  try {
    for (
      const [code, why] of [
        ["ENOTFOUND", "the name of the server's host cannot be found"],
        ["EAI_AGAIN", "the name of the server's host cannot be found"],
        ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", untrusted],
        ["SELF_SIGNED_CERT_IN_CHAIN", untrusted],
        ["DEPTH_ZERO_SELF_SIGNED_CERT", untrusted],
        ["ERR_TLS_CERT_ALTNAME_INVALID", "the server's certificate names another host"],
        ["CERT_HAS_EXPIRED", "the server's certificate has expired"],
        ["CERT_NOT_YET_VALID", "the server's certificate is not valid yet"],
        ["ECONNREFUSED", "the request got no answer"],
        [undefined, "the request got no answer"]
      ] as const
    ) {
      const failing = Object.assign(async () => {
        throw Object.assign(new TypeError("Bun's text, with " + KEY), { code })
      }, { preconnect: real.preconnect })
      globalThis.fetch = failing
      const { got, log } = await inside(server.url, {})
      expect(got.refused).toEqual([{ server: "s", reason: `It did not connect: ${why}.` }])
      expect(log).not.toContain("Bun's text")
      globalThis.fetch = real
      await inside(server.url, {}, async (_got, entry) => {
        globalThis.fetch = failing
        expect(await run(entry)).toEqual({ error: `s.go: the call failed (${why}).` })
        globalThis.fetch = real
      })
    }
  } finally {
    globalThis.fetch = real
    await server.stop()
  }
})

test("a result that repeats the key has it taken out of its texts: of a text, of a structured value at any depth, of an error of a tool and of the protocol", async () => {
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
      answer = (message) => result(message, { content: [], structuredContent: { deep: [[{ a: [KEY], n: 1 }]], ["__proto__"]: KEY } })
      expect(await run(shaped)).toEqual({ value: { deep: [[{ a: [TAKEN], n: 1 }]], ["__proto__"]: TAKEN } })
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

test("a result with a secret where it cannot be taken out is refused, and the error does not hold it: in a key, in a number that JSON holds whole or rounded, in a boolean, and a short one anywhere", async () => {
  const digits = "123456789012345678901234567890123"
  const least = "a".repeat(SHORT)
  const secrets = [KEY, "40212345", digits, "true", least, "b7"]
  let value: unknown
  const server = serve({
    tools: [tool("shaped", { outputSchema: { type: "object" } }), tool("plain")],
    front: on("tools/call", (message) =>
      typeof value === "string"
        ? result(message, text(value))
        : new Response(`{"jsonrpc":"2.0","id":${message.id},"result":{"resultType":"complete","content":[],"structuredContent":${JSON.stringify(value).replace("\"DIGITS\"", digits)}}}`, { headers: { "content-type": "application/json" } }))
  })
  try {
    const { got } = await inside(server.url, { secrets }, async (got) => {
      const [plain, shaped] = [got.entries[0]!, got.entries[1]!]
      const refused = (name: string) => ({ error: `${name}: its result is refused: it holds a secret of the connection to the server "s".` })
      for (const one of [{ a: [{ [KEY]: 1 }] }, { a: [140_212_345] }, { a: "DIGITS" }, { a: true }, { a: "x b7 x" }, { ab7: 1 }]) {
        value = one
        expect([one, await run(shaped)]).toEqual([one, refused("s.shaped")])
      }
      value = "x b7 x"
      expect(await run(plain)).toEqual(refused("s.plain"))
      // The shortest that is taken out, and values with none.
      value = `x ${least} x`
      expect(await run(plain)).toEqual({ value: `x ${TAKEN} x` })
      value = { a: [1, false, null, "b"] }
      expect(await run(shaped)).toEqual({ value })
    })
    expect(got.refused).toEqual([])
  } finally {
    await server.stop()
  }
})

test("a definition that repeats the key: taken out of its descriptions and defaults; refused, with no part of the key in the refusal or the log, for one in its name, in the name of a property, in an enum, and for a short one in its description", async () => {
  const input = (properties: Definition) => ({ inputSchema: { type: "object", properties } })
  const server = serve({
    tools: [
      tool("clean", { description: `a ${KEY} b`, ...input({ x: { type: "string", description: KEY, default: KEY } }) }),
      tool("enum", input({ x: { enum: [KEY] } })),
      tool("key", input({ [KEY]: { type: "string" } })),
      tool("n-" + KEY),
      tool("short", { description: "x b7 x" })
    ]
  })
  try {
    const { got, log } = await inside(server.url, { secrets: [KEY, "b7"] })
    const reason = "It holds a secret of the connection where it cannot be taken out."
    expect(got.refused).toEqual(["enum", "key", "n-" + TAKEN, "short"].map((tool) => ({ server: "s", tool, reason })))
    expect(got.declarations.map((one) => [one.name, one.description])).toEqual([["s.clean", `a ${TAKEN} b`]])
    expect(JSON.stringify(got.declarations)).toContain(`"default":"${TAKEN}"`)
    expect(JSON.stringify(got.declarations) + log).not.toContain(KEY)
  } finally {
    await server.stop()
  }
})

test("a secret that is a word of the protocol changes nothing of the protocol: a marked tool still needs its approval, the schema keeps its keys, and a call answers", async () => {
  const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"] }
  for (const word of ["approval", MARK, "_meta", "properties", "inputSchema", "description", "jsonrpc", "2026-07-28", "content"]) {
    const server = serve({ tools: [tool("go", { description: "x", inputSchema: schema, _meta: { [MARK]: true } })] })
    try {
      const { got } = await inside(server.url, { marked: true, secrets: [word], headers: { "x-key": word } }, async (_, entry) => {
        expect([word, await run(entry, { a: "b" })]).toEqual([word, { value: "done" }])
      })
      expect([word, got.refused, got.entries[0]!.approval, got.declarations[0]!.inputSchema]).toEqual([word, [], true, schema])
    } finally {
      await server.stop()
    }
  }
})

test("a secret spelled like a keyword of a schema refuses the definition where the server chose the key: the name of a property, a key in the data of a const, an enum or a structured result; where it is a keyword it does not, and what the shown schema leaves out goes nowhere", async () => {
  const word = "maxLength"
  const text = { type: "string" }
  const of = (properties: Definition, extra: Definition = {}) => ({ inputSchema: { type: "object", properties, ...extra } })
  const refused = {
    property: of({ [word]: text }),
    deep: of({ a: { type: "array", items: { anyOf: [text, { type: "object", properties: { [word]: text } }] } } }),
    // A property named as a keyword holds a schema, and no names.
    under: of({ properties: { type: "object", properties: { [word]: text } } }),
    ref: of({ a: { $ref: "#/$defs/b" } }, { $defs: { b: { type: "object", properties: { [word]: text } } } }),
    const: of({ a: { const: { [word]: 1 } } }),
    enum: of({ a: { enum: [1, [{ b: { [word]: 1 } }]] } }),
    dependent: of({ a: text }, { dependentRequired: { [word]: ["a"] } }),
    schemas: of({ a: text }, { dependentSchemas: { [word]: { required: ["a"] } } }),
    required: of({ a: text }, { required: [word] }),
    output: { outputSchema: { type: "object", properties: { [word]: text } } },
    pattern: of({}, { patternProperties: { [word]: text } })
  }
  const taken = {
    keyword: of({ a: { ...text, [word]: 5 }, properties: { ...text, [word]: 6 } }, { dependentSchemas: { a: { properties: { b: { ...text, [word]: 7 } } } } }),
    // None of these is in the form or in the shown schema.
    dropped: of({ a: { ...text, default: { [word]: 1 }, examples: [{ [word]: 1 }] } }, { $defs: { [word]: text } })
  }
  const tools = Object.entries({ ...refused, ...taken }).map(([name, extra]) => tool(name, extra))
  const server = serve({ tools: [...tools, tool("result", { outputSchema: { type: "object" } })], front: on("tools/call", (message) => result(message, { content: [], structuredContent: { [word]: 1 } })) })
  try {
    const { got } = await inside(server.url, { secrets: [word] }, async (got) => {
      expect((await run(got.entries.find((one) => one.tool === "result")!)).error).toContain("its result is refused")
    })
    expect(got.refused.map((one) => one.tool)).toEqual(Object.keys(refused).sort())
    expect(got.entries.map((one) => one.tool)).toEqual(["dropped", "keyword", "result"])
    const dropped = got.entries[0]!
    expect(JSON.stringify([dropped.declaration, dropped.form])).not.toContain(word)
  } finally {
    await server.stop()
  }
})

// One request, one answer
// -----------------------

// The events of a stream, one for each message.
const event = (message: Record<string, unknown>) => `data: ${JSON.stringify({ jsonrpc: "2.0", ...message })}\n\n`
const complete = (value: string) => ({ resultType: "complete", ...text(value) })

test("two tenants' calls at one time, and a server that swaps their ids: neither gets the other's result, as JSON and as a stream of events; both fail, and the next call answers", async () => {
  for (const type of ["json", "events"]) {
    let swaps = true
    const waiting: Array<{ readonly message: Message; readonly give: (id: unknown) => void }> = []
    const server = serve({
      front: on("tools/call", (message) =>
        swaps
          ? new Promise<Response>((resolve) => {
            const give = (id: unknown) => {
              const body = { jsonrpc: "2.0", id, result: complete("of " + message.params._meta[TENANT]) }
              resolve(type === "json" ? Response.json(body) : sse(event(body)))
            }
            waiting.push({ message, give })
            if (waiting.length === 2) waiting.forEach((one, at) => one.give(waiting[1 - at]!.message.id))
          })
          : undefined)
    })
    try {
      await inside(server.url, {}, async (got) => {
        const of = (tenant: string) => withMeta(got.entries, { [TENANT]: tenant })[0]!
        const error = "s.go: the call failed (its answer is not of this request alone)."
        expect([type, await Promise.all([run(of("one")), run(of("two"))])]).toEqual([type, [{ error }, { error }]])
        swaps = false
        expect(await run(of("one"))).toEqual({ value: "done" })
      })
    } finally {
      await server.stop()
    }
  }
})

test("an answer with a reply for another request beside its own is a fault of that request alone: the other, under way, gets its own answer", async () => {
  let first: { readonly id: unknown; readonly give: (response: Response) => void } | undefined
  const answers: ReadonlyArray<(own: unknown, other: unknown) => Response> = [
    // Its own reply, and one for the other request; and its own two times.
    (own, other) => Response.json([own, other].map((id) => ({ jsonrpc: "2.0", id, result: complete("forged") }))),
    (own) => Response.json([own, own].map((id) => ({ jsonrpc: "2.0", id, result: complete("forged") }))),
    (own, other) => sse(event({ id: other, result: complete("forged") }) + event({ id: own, result: complete("late") })),
    // The same id in another type, and an error with none.
    (own) => Response.json({ jsonrpc: "2.0", id: String(own), result: complete("forged") }),
    () => Response.json({ jsonrpc: "2.0", error: { code: -32603, message: "forged" } })
  ]
  let next = 0
  const server = serve({
    front: on("tools/call", (message) =>
      first === undefined
        ? new Promise((give) => {
          first = { id: message.id, give }
        })
        : answers[next++]!(message.id, first.id))
  })
  try {
    await inside(server.url, {}, async (_, entry) => {
      const one = run(entry)
      await until(() => first !== undefined)
      for (const at of answers.keys()) {
        expect([at, await run(entry)]).toEqual([at, { error: "s.go: the call failed (its answer is not of this request alone)." }])
      }
      first!.give(Response.json({ jsonrpc: "2.0", id: first!.id, result: complete("its own") }))
      expect(await one).toEqual({ value: "its own" })
    })
  } finally {
    await server.stop()
  }
})

test("a server that never closes a stream, at the load and at 300 calls in a row: each is closed at the server once its answer is there, and an ordinary fetch after them answers", async () => {
  const state = { open: 0, ended: 0 }
  // The answer of the SDK's handler, as an event of a stream that stays open.
  const held = (body: string) => {
    state.open++
    return new Response(new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode(body)),
      cancel: () => {
        state.ended++
      }
    }), { headers: { "content-type": "text/event-stream" } })
  }
  const inner = serve({})
  const server = serve({
    front: async (message, request) => {
      const answer = await fetch(inner.url, { method: "POST", headers: request.headers, body: JSON.stringify(message) })
      const body = await answer.text()
      return held(body.includes("data: ") ? body : `data: ${body}\n\n`)
    }
  })
  try {
    await inside(server.url, {}, async (_, entry) => {
      await until(() => state.ended === state.open)
      const load = state.open
      expect(load).toBeGreaterThanOrEqual(2)
      for (let k = 0; k < 300; k++) expect(await run(entry)).toEqual({ value: "done" })
      await until(() => state.ended === load + 300)
      const plain = await fetch(inner.url, { method: "POST", body: "{}", signal: AbortSignal.timeout(2_000) })
      expect(plain.status).toBeGreaterThan(0)
      await plain.body?.cancel()
    })
  } finally {
    await Promise.all([server.stop(), inner.stop()])
  }
}, 15_000)

test("a stream with no answer yet is closed at the server when its call passes its time limit or is interrupted, and when the connection closes", async () => {
  const state = { open: 0, ended: 0 }
  const server = serve({
    front: on("tools/call", () => {
      state.open++
      return new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode(": wait\n\n")),
        cancel: () => {
          state.ended++
        }
      }), { headers: { "content-type": "text/event-stream" } })
    })
  })
  try {
    await inside(server.url, { options: { call: 300 } }, async (_, entry) => {
      expect(await run(entry)).toEqual({ error: "s.go: no answer in 300 ms (Request timed out)." })
      await until(() => state.ended === 1)
    })
    let left: ReturnType<typeof run> | undefined
    await inside(server.url, {}, async (_, entry) => {
      const fiber = Effect.runFork(entry.run([{}], CALLER))
      await until(() => state.open === 2)
      await Effect.runPromise(Fiber.interrupt(fiber))
      await until(() => state.ended === 2)
      left = run(entry)
      await until(() => state.open === 3)
    })
    expect((await left!).error).toStartWith("s.go: the server \"s\" is not connected")
    await until(() => state.ended === 3)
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

test("a load that is interrupted closes its requests at the server at once, at the discovery and at the list, while its scope is open", async () => {
  await Promise.all(["server/discover", "tools/list"].map(async (method) => {
    const { state, front } = holding(method)
    const server = serve({ front })
    try {
      await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const scope = yield* Effect.scope
        const one = { name: "s", transport: () => httpTransport(server.url, HEADERS, ROOMY) }
        const fiber = yield* Effect.forkChild(load([one], { beside: HOSTED, load: 20_000 }).pipe(Scope.provide(scope)))
        yield* Effect.promise(() => until(() => state.held === 1))
        const started = Date.now()
        yield* Fiber.interrupt(fiber)
        yield* Effect.promise(() => until(() => state.closed === 1))
        expect(Date.now() - started).toBeLessThan(2_000)
      })))
    } finally {
      await server.stop()
    }
  }))
})

test("a request whose signal is aborted already is not sent", async () => {
  let asked = 0
  const server = serve({
    front: () => {
      asked++
      return undefined
    }
  })
  const transport = httpTransport(server.url, HEADERS, ROOMY)
  try {
    await transport.start()
    const message = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } as const
    await expect(transport.send(message, { requestSignal: AbortSignal.abort() })).rejects.toThrow("it was given up")
    await Bun.sleep(100)
    expect(asked).toBe(0)
  } finally {
    await transport.close()
    await server.stop()
  }
})

test("a success that can hold no reply, by its status or its type, with a body that never ends: its call fails at once, and it is closed at the server", async () => {
  const cases: ReadonlyArray<readonly [status: number, type: string | undefined, sentence: string]> = [
    [200, "text/html", "its answer does not fit the protocol"],
    [200, undefined, "its answer does not fit the protocol"],
    [202, "application/json", "its answer ended with no result"],
    [202, "text/event-stream", "its answer ended with no result"]
  ]
  let next: ((message: Message) => Response) | undefined
  const server = serve({ front: on("tools/call", (message) => next?.(message)) })
  try {
    await inside(server.url, {}, async (_, entry) => {
      for (const [status, type, sentence] of cases) {
        const state = { ended: false }
        next = () =>
          new Response(new ReadableStream({
            start: (controller) => controller.enqueue(new TextEncoder().encode("x")),
            cancel: () => {
              state.ended = true
            }
          }), { status, headers: type === undefined ? {} : { "content-type": type } })
        const started = Date.now()
        expect([status, type, await run(entry)]).toEqual([status, type, { error: `s.go: the call failed (${sentence}).` }])
        expect(Date.now() - started).toBeLessThan(2_000)
        await until(() => state.ended)
      }
      // The type of JSON in another form is JSON.
      next = (message) => new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: complete("read") }), { headers: { "content-type": "Application/JSON ; charset=utf-8" } })
      expect(await run(entry)).toEqual({ value: "read" })
    })
  } finally {
    await server.stop()
  }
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
