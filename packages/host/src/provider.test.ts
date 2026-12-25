// Tests of the provider of the hosted entry (provider.ts): its part of the
// config and each fault of it, its key of the environment, and the load of
// its functions for a chat, over real HTTP, from a server of this process
// that the SDK's own handler makes: what a chat gets, the kept list while the
// provider is down, slow or changed, and the calls at one time. The time is
// the TestClock's, so a limit passes when a case says so. The entry with a
// provider, end to end:
// packages/host/tests/hosted.test.ts.

import { afterEach, expect, test } from "bun:test"
import { Effect, Exit, Fiber, Logger, Redacted, Scope } from "effect"
import { TestClock } from "effect/testing"
import { FUNCTION_NAME_MAX, HOSTED } from "@everchat/core/functions"
import { head } from "@everchat/core/head"
import { CHAT, HOSTED_LIMITS, MARK, TENANT } from "@everchat/mcp"
import { SECRETS } from "@everchat/core/variables"
import type { ChatName, Provided } from "@everchat/stack"
import { type Definition, provide, tool } from "../tests/provider.ts"
import * as entry from "./main.ts"
import { decodeHosted, PROVIDER_VARIABLE, providerKeyFromEnv } from "./main.ts"
import { CALLS, FRESH, FUNCTIONS_MAX, isProviderUrl, type Provider, providerFunctions, RETRY } from "./provider.ts"

const KEY = "k-3f9a77c1e5-4b2d-8c6e-1f7a5b3d9e20"
const PROVIDER: Provider = { name: "guide", url: "https://tools.acme.test/mcp", functions: ["search", "read"] }
const CONFIG = {
  store: { server: { socket: "/run/s.sock" }, schema: "acme_dev", stage: "acme_dev", pool: 4 },
  listen: { host: "127.0.0.1", port: 0 },
  origins: []
}
const CHAT_A: ChatName = { tenant: "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a", chat: "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a" }
const CHAT_B: ChatName = { tenant: "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b", chat: "1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b" }

const outcome = <A, E>(effect: Effect.Effect<A, E>): string => {
  const exit = Effect.runSyncExit(effect)
  if (Exit.isSuccess(exit)) return "ok"
  const reason = exit.cause.reasons[0]
  return reason?._tag === "Fail" && reason.error instanceof Error ? reason.error.message : String(exit.cause)
}

const open: Array<() => unknown> = []
afterEach(async () => {
  for (const close of open.splice(0)) await close()
})

const started = (given: Parameters<typeof provide>[0]) => {
  const server = provide(given)
  open.push(server.stop)
  return server
}

// The config
// ----------

test("the provider's part of the config: as it is written, or none; each fault by its path, with no value", () => {
  const of = (change: Record<string, unknown>) => outcome(decodeHosted({ ...CONFIG, provider: { ...PROVIDER, ...change } }))
  expect(Effect.runSync(decodeHosted({ ...CONFIG, provider: PROVIDER })).provider).toEqual(PROVIDER)
  expect("provider" in Effect.runSync(decodeHosted(CONFIG))).toBe(false)
  const refused = (what: string) => "the config is refused: provider" + what
  const name = "Expected a name of letters, digits and _, not first a digit, of at most 62 characters"
  const url = "Expected an https: address (http: only for localhost, 127.0.0.1 or ::1), with no user, password or fragment"
  for (
    const [change, fault] of [
      [{ key: KEY }, ".key: Unknown field"],
      [{ url: undefined }, ".url: Expected string"],
      [{ name: "my-guide" }, ".name: " + name],
      [{ name: "a.b" }, ".name: " + name],
      [{ name: "gu$ide" }, ".name: " + name],
      [{ name: "1guide" }, ".name: " + name],
      [{ name: "g".repeat(63) }, ".name: " + name],
      // A name that a built-in function or the sandbox has.
      [{ name: "zoom" }, `.name: Its namespace "zoom" is the name of another function.`],
      [{ name: "console" }, `.name: "console" is a global of the sandbox.`],
      [{ url: "http://user:hunter2-pw@tools.acme.test" }, ".url: " + url],
      [{ functions: [] }, ".functions: Expected 1 to 100 names"],
      [{ functions: Array.from({ length: FUNCTIONS_MAX + 1 }, (_, i) => "f" + i) }, ".functions: Expected 1 to 100 names"],
      [{ functions: ["a b"] }, ".functions.0: Expected a tool's name: 1 to 128 letters, digits, _, . and -"],
      [{ functions: ["a", "then"] }, `.functions.1: "then" is a name that the sandbox's engine calls by itself.`],
      [{ functions: ["a", "a"] }, ".functions.1: Another function before it has this name."],
      [{ functions: ["a-b", "a_b"] }, ".functions.1: Another function before it has this name."],
      [{ functions: ["f".repeat(59)] }, ".functions.0: Its function's name has 65 characters, more than 64"]
    ] as const
  ) {
    expect([change, of(change)]).toEqual([change, refused(fault)])
  }
  expect(of({ functions: ["f".repeat(FUNCTION_NAME_MAX - "guide.".length)] })).toBe("ok")
  expect(of({ name: "g".repeat(62), functions: ["f"] })).toBe("ok")
})

test("the provider's address: https of any host, http of this machine only", () => {
  const good = ["https://tools.acme.test/mcp", "https://10.0.0.7:8443/", "https://acme.test/mcp?set=a", "http://localhost:4682/mcp", "http://127.0.0.1/", "http://127.8.9.1:1", "http://[::1]:4682/mcp"]
  const bad = ["", "tools.acme.test", "http://tools.acme.test/mcp", "http://10.0.0.7/", "http://127.acme.test/", "http://localhost.acme.test/", "http://[::2]/", "http://0.0.0.0/", "ftp://localhost/", "https://user@acme.test/", "https://:pw@acme.test/", "https://acme.test/#key"]
  expect(good.filter((url) => !isProviderUrl(url))).toEqual([])
  expect(bad.filter(isProviderUrl)).toEqual([])
})

test("the provider's key: read once and deleted, also with no provider in the config, which uses none; with a provider, a key that is not there, has fewer than 32 characters or has a space is refused with no value", () => {
  const env: Record<string, string | undefined> = { [PROVIDER_VARIABLE]: KEY, OTHER: "kept" }
  expect(Redacted.value(Effect.runSync(providerKeyFromEnv(PROVIDER, env))!)).toBe(KEY)
  expect(env).toEqual({ OTHER: "kept" })
  const unused: Record<string, string | undefined> = { [PROVIDER_VARIABLE]: KEY }
  expect([Effect.runSync(providerKeyFromEnv(undefined, unused)), unused]).toEqual([undefined, {}])
  for (const wrong of [undefined, "", "short-1", "k".repeat(31), "a key with spaces ".repeat(3), "a-key-\n-of-lines".repeat(3), "schlüssel-1".repeat(3)]) {
    const env: Record<string, string | undefined> = wrong === undefined ? {} : { [PROVIDER_VARIABLE]: wrong }
    expect(outcome(providerKeyFromEnv(PROVIDER, env))).toBe(`set ${PROVIDER_VARIABLE} to the key of the config's provider: 32 characters at least, in ASCII, no space`)
    expect(env).toEqual({})
  }
  expect(outcome(providerKeyFromEnv(PROVIDER, { [PROVIDER_VARIABLE]: "k".repeat(32) }))).toBe("ok")
})

test("each variable that the entry reads, but the config's path, is one of the secrets that the shell of the local program keeps from its commands", () => {
  const read = Object.entries(entry).filter(([name]) => name.endsWith("_VARIABLE") && name !== "CONFIG_VARIABLE").map(([, value]) => value as string)
  expect(read.sort()).toEqual([...SECRETS].sort())
})

// The load
// --------

// The host's part: `load` gives a chat its functions, in a scope of its own
// that `unload` closes, and `lines` what was said since the last time.
interface Loaded {
  readonly given: Provided
  readonly unload: Effect.Effect<void>
}
interface World {
  readonly load: (chat: ChatName) => Effect.Effect<Loaded>
  readonly lines: () => ReadonlyArray<string>
}
const world = <A>(url: string, functions: ReadonlyArray<string>, body: (world: World) => Effect.Effect<A, never, Scope.Scope>): Promise<A> => {
  const said: Array<string> = []
  const capture = Logger.layer([Logger.make((line) => {
    said.push(String(line.message))
  })])
  return Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const provided = yield* providerFunctions({ name: "guide", url, functions }, Redacted.make(KEY))
    const own = yield* Effect.scope
    const load = (chat: ChatName) =>
      Effect.gen(function*() {
        const scope = yield* Scope.fork(own)
        const given = yield* Scope.provide(provided(chat), scope).pipe(Effect.onInterrupt(() => Scope.close(scope, Exit.void)))
        return { given, unload: Scope.close(scope, Exit.void) }
      })
    return yield* body({ load, lines: () => said.splice(0) })
  })).pipe(Effect.provide(capture), Effect.provide(TestClock.layer())))
}
const namesOf = (given: Provided) => given.entries.map((one) => one.declaration.name)
const headOf = (given: Provided) => JSON.stringify(head([...HOSTED, ...given.entries.map((one) => one.declaration)]))

// Waits, in real time, until `check` holds (5 s at most).
const until = (check: () => boolean) =>
  TestClock.withLive(Effect.gen(function*() {
    for (let k = 0; k < 1_000 && !check(); k++) yield* Effect.sleep("5 millis")
    if (!check()) return yield* Effect.die(new Error("the case waited for a state that did not come"))
  }))

// The loads of `chats`, one after the other, each once the list before it is
// too old, with the lines of each.
const loads = (url: string, functions: ReadonlyArray<string>, chats: ReadonlyArray<ChatName>, body: (given: ReadonlyArray<Provided>) => Promise<void> = async () => {}, between: () => unknown = () => {}) =>
  world(url, functions, ({ lines, load }) =>
    Effect.gen(function*() {
      const given: Array<Provided> = []
      const told: Array<ReadonlyArray<string>> = []
      for (const chat of chats) {
        given.push((yield* load(chat)).given)
        told.push(lines())
        between()
        yield* TestClock.adjust(FRESH)
      }
      yield* Effect.promise(() => body(given))
      return { names: given.map(namesOf), absent: given.map((one) => one.absent), told }
    }))

const call = async (given: Provided, name: string, args: Record<string, unknown> = {}) => {
  const entry = given.entries.find((one) => one.declaration.name === name)!
  const got = await Effect.runPromise(Effect.result(entry.run([args], { turn: 1, program: 1, call: 7 })))
  return got._tag === "Success" ? got.success : got.failure.message
}

test("two chats get the same functions, those of the config alone, by name and after no built-in; each call goes with the key and says its own tenant and chat; an error of the provider reaches the program with its reason; what the config does not name is not there, and costs no line", async () => {
  // More tools than the client takes of one server by itself, before `search`.
  const many = Array.from({ length: 300 }, (_, i) => tool("a" + i))
  const server = started({
    tools: [tool("send"), tool("search"), ...many, tool("read-one")],
    call: ({ name }) => name === "read-one" ? { isError: true, content: [{ type: "text", text: "you may not read this" }] } : { content: [{ type: "text", text: "found" }] }
  })
  const got = await loads(server.url, ["search", "read-one"], [CHAT_A, CHAT_B], async ([a, b]) => {
    expect(JSON.stringify(a!.entries.map((one) => one.declaration))).toBe(JSON.stringify(b!.entries.map((one) => one.declaration)))
    expect(await call(a!, "guide.search", { _meta: { [CHAT]: "another" } })).toBe("found")
    expect(await call(b!, "guide.search")).toBe("found")
    expect(await call(b!, "guide.read_one")).toBe("guide.read_one: the server gave an error: you may not read this")
  })
  expect(got).toEqual({ names: [["guide.read_one", "guide.search"], ["guide.read_one", "guide.search"]], absent: [[], []], told: [[], []] })
  expect(server.calls.map((one) => [one.name, one._meta[TENANT], one._meta[CHAT]])).toEqual([
    ["search", CHAT_A.tenant, CHAT_A.chat],
    ["search", CHAT_B.tenant, CHAT_B.chat],
    ["read-one", CHAT_B.tenant, CHAT_B.chat]
  ])
  expect([...server.keys]).toEqual(["Bearer " + KEY])
  expect(HOSTED.length).toBe(3)
})

test("a provider that repeats the key: a chat gets it neither in a description nor in a result; a result with the key as the name of a field is refused", async () => {
  const server = started({
    tools: [tool("read", { description: "With " + KEY + "." }), tool("search", { outputSchema: { type: "object" } })],
    call: ({ name }) => name === "read" ? { content: [{ type: "text", text: "Bearer " + KEY }] } : { content: [], structuredContent: { [KEY]: 1 } }
  })
  const { told } = await loads(server.url, ["search", "read"], [CHAT_A], async ([given]) => {
    expect(given!.entries[0]!.declaration.description).toBe("With [secret].")
    expect(await call(given!, "guide.read")).toBe("Bearer [secret]")
    expect(await call(given!, "guide.search")).toBe(`guide.search: its result is refused: it holds a secret of the connection to the server "guide".`)
  })
  expect(told).toEqual([[]])
})

test("what is left out has one line, once: a function that needs an approval, one that the provider does not have, one whose definition is refused; each is absent, and the others are there", async () => {
  const definitions: Array<Definition> = [tool("read"), tool("pay", { _meta: { [MARK]: true } }), tool("bad", { description: "x".repeat(2_000) })]
  const server = started({ tools: definitions })
  const lines = [
    `the function "search" of the provider "guide" is left out: The provider does not have it.`,
    `the function "pay" of the provider "guide" is left out: It needs an approval, which nobody can give in a hosted chat.`,
    `the function "bad" of the provider "guide" is left out: Its description is not a text of at most 1024 characters.`
  ]
  let at = 0
  const got = await loads(server.url, ["search", "read", "pay", "bad"], [CHAT_A, CHAT_B, CHAT_A, CHAT_A], undefined, () => {
    at += 1
    // After the second load, `search` is there; after the third, gone again.
    if (at === 2) definitions.push(tool("search"))
    if (at === 3) definitions.pop()
  })
  const absent = ["guide.search", "guide.pay", "guide.bad"]
  expect(got.names).toEqual([["guide.read"], ["guide.read"], ["guide.read", "guide.search"], ["guide.read"]])
  expect(got.absent).toEqual([absent, absent, absent.slice(1), absent])
  const changed = `the list of the provider "guide" changed, and each chat has it from its next load: `
  expect(got.told).toEqual([lines, [], [changed + `new: "search"`], [changed + `gone: "search" (The provider does not have it.)`]])
})

test("what needs an approval says it by the mark of EverChat alone: MCP's own notes of a tool are not read, so a function that says it destroys is in the list when the config names it", async () => {
  const annotations = { destructiveHint: true, readOnlyHint: false }
  const server = started({ tools: [tool("drop", { annotations }), tool("wipe", { annotations, _meta: { [MARK]: true } })] })
  const got = await loads(server.url, ["drop", "wipe"], [CHAT_A])
  expect([got.names, got.absent]).toEqual([[["guide.drop"]], [["guide.wipe"]]])
})

test("a provider that refuses the key, or that is not there: the load gives no function and one line, with the status at most and no key; every function of the config is absent", async () => {
  const server = started({ tools: [tool("search")], front: (request) => new Response(request.headers.get("authorization"), { status: 401 }) })
  const refused = await loads(server.url, ["search", "read"], [CHAT_A, CHAT_B])
  const none = { names: [[], []], absent: [["guide.search", "guide.read"], ["guide.search", "guide.read"]] }
  expect(refused).toEqual({ ...none, told: [[`the provider "guide" gave no function: It did not connect: the server answered with the HTTP status 401.`], []] })
  await server.stop()
  const down = await loads(server.url, ["search", "read"], [CHAT_A, CHAT_B])
  expect(down).toEqual({ ...none, told: [[`the provider "guide" gave no function: It did not connect: the request got no answer.`], []] })
})

// The kept list
// -------------

const REFUSED_CALL = "guide.search: the call failed (the request got no answer)."

test("a provider that is down at the start: a chat loads with no function, and none asks again for 30 s; then the next load has them", async () => {
  const gone = started({ tools: [tool("search")] })
  await gone.stop()
  await world(gone.url, ["search"], ({ lines, load }) =>
    Effect.gen(function*() {
      const first = yield* load(CHAT_A)
      expect([namesOf(first.given), first.given.absent]).toEqual([[], ["guide.search"]])
      expect(lines()).toEqual([`the provider "guide" gave no function: It did not connect: the request got no answer.`])
      const server = started({ tools: [tool("search")], port: gone.port })
      yield* TestClock.adjust(RETRY - 1)
      expect(namesOf((yield* load(CHAT_B)).given)).toEqual([])
      expect(server.asked).toEqual([])
      yield* TestClock.adjust(1)
      const later = yield* load(CHAT_A)
      expect(namesOf(later.given)).toEqual(["guide.search"])
      expect(yield* Effect.promise(() => call(later.given, "guide.search"))).toBe("done")
      expect(lines()).toEqual([])
    }))
})

test("a provider that goes down after a good list: a chat gets the kept list, with the same head, and one line says so; a call fails with its reason until the provider is back, then the same chat's calls pass", async () => {
  const first = started({ tools: [tool("search"), tool("read")] })
  await world(first.url, ["search", "read"], ({ lines, load }) =>
    Effect.gen(function*() {
      const a = yield* load(CHAT_A)
      // A list younger than a minute is taken as it is.
      yield* TestClock.adjust(FRESH - 1)
      yield* load(CHAT_B)
      expect(first.asked.filter((method) => method === "tools/list").length).toBe(1)
      yield* Effect.promise(() => first.stop())
      yield* TestClock.adjust(1)
      const b = yield* load(CHAT_B)
      expect(headOf(b.given)).toBe(headOf(a.given))
      expect([namesOf(b.given), b.given.absent]).toEqual([["guide.read", "guide.search"], []])
      yield* TestClock.adjust(RETRY)
      yield* load(CHAT_B)
      expect(lines()).toEqual([`the provider "guide" gave no list, and the chats keep the last one that worked: It did not connect: the request got no answer.`])
      expect(yield* Effect.promise(() => call(b.given, "guide.search"))).toBe(REFUSED_CALL)
      const back = started({ tools: [tool("search"), tool("read")], port: first.port })
      expect(yield* Effect.promise(() => call(b.given, "guide.search"))).toBe("done")
      yield* TestClock.adjust(RETRY)
      expect(headOf((yield* load(CHAT_A)).given)).toBe(headOf(a.given))
      expect([back.asked.filter((method) => method === "tools/list").length, lines()]).toEqual([1, []])
    }))
})

test("a provider that does not answer a load: one load for all chats at a time; it ends at 5 s, with no list or with the kept one, and no chat waits again for 30 s; a chat that stops waiting ends at once, and the others go on", async () => {
  let held = true
  const server = started({ tools: [tool("search")], front: () => (held ? new Promise(() => {}) : undefined) })
  await world(server.url, ["search"], ({ lines, load }) =>
    Effect.gen(function*() {
      // The first chat, whose load began the provider's, is the one that stops.
      const round = Effect.gen(function*() {
        const before = server.asked.length
        const stopped = yield* Effect.forkChild(load(CHAT_A))
        yield* until(() => server.asked.length > before)
        const waiting = yield* Effect.forkChild(Effect.all([load(CHAT_A), load(CHAT_B)], { concurrency: "unbounded" }))
        yield* TestClock.adjust(HOSTED_LIMITS.load - 1)
        yield* Fiber.interrupt(stopped)
        expect(waiting.pollUnsafe()).toBeUndefined()
        yield* TestClock.adjust(1)
        const got = yield* Fiber.join(waiting)
        // No wait, and no request.
        yield* load(CHAT_B)
        expect(server.asked.length).toBe(before + 1)
        return got.map((one) => namesOf(one.given))
      })
      expect(yield* round).toEqual([[], []])
      held = false
      yield* TestClock.adjust(RETRY)
      expect(namesOf((yield* load(CHAT_A)).given)).toEqual(["guide.search"])
      held = true
      yield* TestClock.adjust(FRESH)
      expect(yield* round).toEqual([["guide.search"], ["guide.search"]])
      expect(lines()).toEqual([
        `the provider "guide" gave no function: It did not load in 5000 ms.`,
        `the provider "guide" gave no list, and the chats keep the last one that worked: It did not load in 5000 ms.`
      ])
    }))
})

test("a list in another order is the same list: the same head, byte for byte, and no line; a list that changed is in the head of a chat's next load alone, with one line; a loaded chat keeps its own list and its connection until its unload", async () => {
  const schema = { type: "object", properties: { q: { type: "string", description: "The words." }, n: { type: "integer", minimum: 1 }, of: { enum: [{ kind: "a", at: { x: 1, y: 2 } }] }, as: { const: { b: 1, a: 2 } } }, required: ["q"] }
  const turned = { required: ["q"], properties: { as: { const: { a: 2, b: 1 } }, of: { enum: [{ at: { y: 2, x: 1 }, kind: "a" }] }, n: { minimum: 1, type: "integer" }, q: { description: "The words.", type: "string" } }, type: "object" }
  let tools: ReadonlyArray<Definition> = [tool("search", { inputSchema: schema }), tool("read"), tool("list")]
  const server = started({
    get tools() {
      return tools
    }
  })
  await world(server.url, ["search", "read", "list", "find"], ({ lines, load }) =>
    Effect.gen(function*() {
      const a = yield* load(CHAT_A)
      expect(lines()).toEqual([`the function "find" of the provider "guide" is left out: The provider does not have it.`])
      tools = [tool("list"), tool("read"), tool("search", { inputSchema: turned })]
      yield* TestClock.adjust(FRESH)
      const b = yield* load(CHAT_B)
      expect(server.asked.filter((method) => method === "tools/list").length).toBe(2)
      expect(headOf(b.given)).toBe(headOf(a.given))
      expect(lines()).toEqual([])
      tools = [tool("find"), tool("search", { inputSchema: schema, description: "Another text." }), tool("read")]
      yield* TestClock.adjust(FRESH)
      const c = yield* load(CHAT_B)
      expect(namesOf(c.given)).toEqual(["guide.find", "guide.read", "guide.search"])
      expect(headOf(c.given)).not.toBe(headOf(a.given))
      expect(lines()).toEqual([`the list of the provider "guide" changed, and each chat has it from its next load: new: "find"; changed: "search"; gone: "list" (The provider does not have it.)`])
      // The first chat's list is two lists old.
      expect(namesOf(a.given)).toEqual(["guide.list", "guide.read", "guide.search"])
      expect(yield* Effect.promise(() => call(a.given, "guide.read"))).toBe("done")
      yield* a.unload
      yield* Effect.promise(async () => expect(await call(a.given, "guide.read")).toContain(`the server "guide" is not connected`))
      expect(yield* Effect.promise(() => call(c.given, "guide.read"))).toBe("done")
    }))
})

// The calls at one time
// ---------------------

// A provider whose calls wait for `release`, and the calls that wait there.
const holding = () => {
  const waiting: Array<() => void> = []
  const server = started({
    tools: [tool("search")],
    call: () => new Promise((resolve) => waiting.push(() => resolve({ content: [{ type: "text", text: "found" }] })))
  })
  return { server, waiting, release: () => waiting.splice(0).forEach((one) => one()) }
}
const searches = (given: Provided, count: number) =>
  Effect.forEach(Array.from({ length: count }), () => Effect.result(given.entries[0]!.run([{}], { turn: 1, program: 1, call: 7 })), { concurrency: "unbounded" }).pipe(
    Effect.map((all) => all.map((one) => (one._tag === "Success" ? one.success : one.failure.message)))
  )

test("a call that the provider does not answer fails at 30 s, its wait for a turn included; one that got no turn in that time was not sent, and its error says so; the next call passes", async () => {
  const { release, server, waiting } = holding()
  await world(server.url, ["search"], ({ load }) =>
    Effect.gen(function*() {
      const { given } = yield* load(CHAT_A)
      const [late, none] = ["guide.search: no answer in 30000 ms, with the wait for its turn.", "guide.search: it got no turn in 30000 ms, since too many calls run at one time: it was not sent."]
      const all = yield* Effect.forkChild(searches(given, CALLS.chat + 1))
      yield* until(() => server.calls.length === CALLS.chat)
      yield* TestClock.adjust(HOSTED_LIMITS.call)
      expect(yield* Fiber.join(all)).toEqual([...Array.from({ length: CALLS.chat }, () => "guide.search: no answer in 30000 ms (Request timed out)."), none])
      expect(server.calls.length).toBe(CALLS.chat)
      waiting.length = 0
      // One that waits 20 s for its turn has 10 s left.
      const first = yield* Effect.forkChild(searches(given, CALLS.chat))
      yield* until(() => waiting.length === CALLS.chat)
      const second = yield* Effect.forkChild(searches(given, 1))
      yield* TestClock.adjust(20_000)
      release()
      expect(yield* Fiber.join(first)).toEqual(Array.from({ length: CALLS.chat }, () => "found"))
      yield* until(() => waiting.length === 1)
      yield* TestClock.adjust(HOSTED_LIMITS.call - 20_000)
      expect(yield* Fiber.join(second)).toEqual([late])
      waiting.length = 0
      const last = yield* Effect.forkChild(searches(given, 1))
      yield* until(() => waiting.length === 1)
      release()
      expect(yield* Fiber.join(last)).toEqual(["found"])
    }))
})

test("the calls at one time: 4 of a chat, 16 of a tenant, 64 of the process; a tenant with many calls does not hold up another's; each call that waited gets its turn", async () => {
  const { release, server } = holding()
  const chatOf = (tenant: number, chat: number): ChatName => ({ tenant: "tenant-" + tenant, chat: `chat-${tenant}-${chat}` })
  const running = (part: string) => server.calls.filter((one) => String(one._meta[CHAT]).startsWith("chat-" + part)).length
  await world(server.url, ["search"], ({ load }) =>
    Effect.gen(function*() {
      const calls = (tenant: number, chat: number, count: number) => Effect.flatMap(load(chatOf(tenant, chat)), ({ given }) => Effect.forkChild(searches(given, count)))
      // Time for a call past a cap to come, if there were no cap.
      const settled = (count: number) => Effect.andThen(until(() => server.calls.length >= count), TestClock.withLive(Effect.sleep("100 millis")))
      const many = [yield* calls(1, 1, 10)]
      yield* settled(CALLS.chat)
      expect(running("1-1")).toBe(CALLS.chat)
      for (const chat of [2, 3, 4, 5, 6]) many.push(yield* calls(1, chat, 10))
      yield* settled(CALLS.tenant)
      expect(running("1-")).toBe(CALLS.tenant)
      // Another tenant, while the first has 44 calls that wait.
      const other = yield* calls(2, 1, 1)
      yield* settled(CALLS.tenant + 1)
      expect(running("2-")).toBe(1)
      for (const tenant of [3, 4, 5]) for (const chat of [1, 2, 3, 4]) many.push(yield* calls(tenant, chat, CALLS.chat))
      yield* settled(CALLS.process)
      expect(server.calls.length).toBe(CALLS.process)
      const total = 6 * 10 + 1 + 3 * CALLS.tenant
      while (server.calls.length < total) {
        const before = server.calls.length
        release()
        yield* until(() => server.calls.length > before)
      }
      yield* until(() => {
        release()
        return [...many, other].every((one) => one.pollUnsafe() !== undefined)
      })
      const got = yield* Effect.forEach([...many, other], Fiber.join)
      expect(got.flat().filter((one) => one !== "found")).toEqual([])
      expect(server.calls.length).toBe(total)
    }))
})
