// Tests of the provider of the hosted entry (provider.ts): its part of the
// config and each fault of it, its key of the environment, and the load of
// its functions for a chat, over real HTTP, from a server of this process
// that the SDK's own handler makes. The entry with a provider, end to end:
// packages/host/tests/hosted.test.ts.

import { afterEach, expect, test } from "bun:test"
import { Effect, Exit, Logger, Redacted } from "effect"
import { FUNCTION_NAME_MAX, HOSTED } from "@everchat/core/functions"
import { CHAT, MARK, TENANT } from "@everchat/mcp"
import { SECRET } from "@everchat/mcp/http"
import type { ChatName, Provided } from "@everchat/stack"
import { type Definition, provide, tool } from "../tests/provider.ts"
import { decodeHosted, PROVIDER_KEY_MIN, PROVIDER_VARIABLE, providerKeyFromEnv } from "./main.ts"
import { FUNCTIONS_MAX, isProviderUrl, type Provider, providerFunctions } from "./provider.ts"

const KEY = "k-3f9a77c1e5"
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
  const name = "Expected a name that is an identifier (letters, digits, _ and $, not first a digit), of at most 62 characters"
  const url = "Expected an https: address (http: only for localhost, 127.0.0.1 or ::1), with no user, password or fragment"
  for (
    const [change, fault] of [
      [{ key: KEY }, ".key: Unknown field"],
      [{ url: undefined }, ".url: Expected string"],
      [{ name: "my-guide" }, ".name: " + name],
      [{ name: "a.b" }, ".name: " + name],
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

test("the provider's key: read once and deleted, also with no provider in the config, which uses none; with a provider, a key that is not there, is short or has a space is refused with no value", () => {
  const env: Record<string, string | undefined> = { [PROVIDER_VARIABLE]: KEY, OTHER: "kept" }
  expect(Redacted.value(Effect.runSync(providerKeyFromEnv(PROVIDER, env))!)).toBe(KEY)
  expect(env).toEqual({ OTHER: "kept" })
  const unused: Record<string, string | undefined> = { [PROVIDER_VARIABLE]: KEY }
  expect([Effect.runSync(providerKeyFromEnv(undefined, unused)), unused]).toEqual([undefined, {}])
  for (const wrong of [undefined, "", "short-1", "a key with spaces", "a-key-\n-of-lines", "schlüssel-1"]) {
    const env: Record<string, string | undefined> = wrong === undefined ? {} : { [PROVIDER_VARIABLE]: wrong }
    expect(outcome(providerKeyFromEnv(PROVIDER, env))).toBe(`set ${PROVIDER_VARIABLE} to the key of the config's provider: 8 characters at least, in ASCII, no space`)
    expect(env).toEqual({})
  }
  // A shorter key would stay in what the provider answers.
  expect(PROVIDER_KEY_MIN).toBe(SECRET)
})

// The load
// --------

// The loads of `chats`, one after the other, with the lines of each.
const loads = (url: string, functions: ReadonlyArray<string>, chats: ReadonlyArray<ChatName>, body: (given: ReadonlyArray<Provided>) => Promise<void> = async () => {}, between: () => unknown = () => {}) => {
  let lines: Array<string> = []
  const capture = Logger.layer([Logger.make((line) => {
    lines.push(String(line.message))
  })])
  return Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const load = yield* providerFunctions({ name: "guide", url, functions }, Redacted.make(KEY))
    const given: Array<Provided> = []
    const told: Array<Array<string>> = []
    for (const chat of chats) {
      given.push(yield* load(chat))
      told.push(lines)
      lines = []
      between()
    }
    yield* Effect.promise(() => body(given))
    return { names: given.map((one) => one.entries.map((entry) => entry.declaration.name)), absent: given.map((one) => one.absent), told }
  })).pipe(Effect.provide(capture)))
}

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

test("what is left out has one line, once: a function that needs an approval, one that the provider does not have, one whose definition is refused; each is absent, and the others are there", async () => {
  const definitions: Array<Definition> = [tool("read"), tool("pay", { _meta: { [MARK]: true } }), tool("bad", { description: "x".repeat(2_000) })]
  const server = started({ tools: definitions })
  const lines = [
    `the function "pay" of the provider "guide" is left out: It needs an approval, which nobody can give in a hosted chat.`,
    `the function "search" of the provider "guide" is left out: The provider does not have it.`,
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
  expect(got.told).toEqual([lines, [], [], [lines[1]!]])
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
