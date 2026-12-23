// The backend's routes (docs/host.md, section 3, "The backend's routes"):
// R11, a new chat (newchat.ts), and R12, a chat's token use (usage.ts), each
// behind the gate's `backend` (http.ts), over a real SQLite file, on the
// test clock. serve.test.ts has them on a real server, and
// packages/host/tests/hosted.test.ts on MariaDB, under the lease.

import { afterAll, expect, test } from "bun:test"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Redacted, Scope } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { TestClock } from "effect/testing"
import * as SqlError from "effect/sql/SqlError"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type NewUsage, type Pick, StoreError } from "@everchat/core/store"
import { rows } from "@everchat/local/testing"
import { chatsLayer } from "@everchat/sqlite/bun"
import { ERRORS, type Gate, makeGate } from "./http.ts"
import { DEFAULTS, type Limits } from "./limits.ts"
import { NEW_CHAT_BODY, newChatRoute } from "./newchat.ts"
import { makeReads } from "./reads.ts"
import { makeBackendToken, makeToken } from "./token.ts"
import { usageRoute } from "./usage.ts"

const PICK: Pick = { vendor: "openai", model: "gpt-test", effort: "medium", speed: "slow" }
const SECRET = Redacted.make(Uint8Array.from({ length: 32 }, (_, i) => 3 * i + 5))
const ORIGIN = "https://app.example"
const AUTHORITY = "127.0.0.1:4681"
const S = 1_800_000_000
const NOW = S * 1000
const TENANT_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
const TENANT_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b"

const home = fs.mkdtempSync(path.join(os.tmpdir(), "everchat-backendroutes-"))
const file = path.join(home, "chats.db")
const scope = Effect.runSync(Scope.make())
const sqlChats = Context.get(await Effect.runPromise(Layer.buildWithScope(chatsLayer(file), scope)), Chats)
afterAll(async () => {
  await Effect.runPromise(Scope.close(scope, Exit.void))
  fs.rmSync(home, { recursive: true, force: true })
})

// The log, as its lines' annotations.
const lines: Array<string> = []
const capture = Logger.layer([Logger.make((options) => {
  lines.push(Logger.formatJson.log(options))
})])
const lastLine = () => (JSON.parse(lines.at(-1)!) as { annotations: Record<string, unknown> }).annotations

const run = <A, E>(effect: Effect.Effect<A, E>, at = NOW) =>
  Effect.runPromise(Effect.andThen(TestClock.setTime(at), effect).pipe(Effect.provide(Layer.merge(TestClock.layer(), capture))))

const own = (tenant: string) => run(makeBackendToken(SECRET, { tenant, exp: S + 300 }))
const BACKEND_A = await own(TENANT_A)
const BACKEND_B = await own(TENANT_B)

// The two routes over one gate, and the gate.
const routesOf = ({ limits = {}, overrides = {}, authority }: { limits?: Partial<Limits>; overrides?: Partial<typeof Chats.Service>; authority?: string } = {}) => {
  const used: Limits = { ...DEFAULTS, ...limits }
  const chats = Chats.of({ ...sqlChats, ...overrides })
  const gate = makeGate({ secret: SECRET, origins: [ORIGIN], limits: used, chats, ...(authority === undefined ? {} : { authority }) })
  const places = makeReads(used)
  return { gate, places, newChat: newChatRoute(gate, chats, used), usage: usageRoute(gate, chats, places, used) }
}
type Handler = Gate["none"]

interface Asked {
  readonly method?: string
  readonly headers?: Record<string, string>
  readonly token?: string | null
  readonly body?: NonNullable<RequestInit["body"]>
  readonly at?: number
}

// An answer as the web sees it: no answer of these routes has a CORS header.
const ask = async (handler: Handler, url: string, { method, headers = {}, token = BACKEND_A, body, at = NOW }: Asked) => {
  const init: RequestInit & { duplex?: "half" } = {
    method: method ?? "GET",
    headers: { ...(token === null ? {} : { authorization: "Bearer " + token }), ...headers }
  }
  if (body !== undefined) Object.assign(init, { body, duplex: "half" })
  const request = HttpServerRequest.fromWeb(new Request("http://127.0.0.1" + url, init))
  const web = HttpServerResponse.toWeb(await run(handler.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)), at))
  expect([web.headers.get("cache-control"), web.headers.get("access-control-allow-origin")]).toEqual(["no-store", null])
  const text = await web.text()
  return { status: web.status, text, json: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>), retry: web.headers.get("retry-after") }
}

// R11 with a body of JSON.
const make = (handler: Handler, body: unknown, asked: Asked = {}) =>
  ask(handler, "/v1/chats", { method: "POST", body: JSON.stringify(body), ...asked, headers: { "content-type": "application/json", ...asked.headers } })
const usageUrl = (chat: string, query = "") => "/v1/chats/" + chat + "/usage" + query
const errorText = (code: keyof typeof ERRORS) => JSON.stringify({ error: code, message: ERRORS[code].message })
const counts = () => rows(file, "select (select count(*) from everchat_tenant) as tenants, (select count(*) from everchat_chat) as chats, (select count(*) from everchat_pick) as picks")

// Both routes
// -----------

test("the token: with none, an access token of the tenant that names the chat, a token of another secret and one that ended, R11 and R12 give the one 401 and touch no store; the log has the check's number", async () => {
  const chat = await Effect.runPromise(sqlChats.make(TENANT_A, crypto.randomUUID(), PICK))
  const other = Redacted.make(Uint8Array.from({ length: 32 }, (_, i) => 99 - i))
  const cases: ReadonlyArray<readonly [number, string | null]> = [
    [1, null],
    [5, await run(makeToken(SECRET, { tenant: TENANT_A, chats: [chat], exp: S + 300 }))],
    [4, await run(makeBackendToken(other, { tenant: TENANT_A, exp: S + 300 }))],
    [6, await run(makeBackendToken(SECRET, { tenant: TENANT_A, exp: S - 1 }), NOW - 60_000)]
  ]
  const touched = () => Effect.die(new Error("the store was asked"))
  const { gate, newChat, usage } = routesOf({ overrides: { make: touched, reads: touched } })
  for (const [check, token] of cases) {
    for (const [route, answer] of [["R11", await make(newChat, { chat: crypto.randomUUID(), pick: PICK }, { token })], ["R12", await ask(usage(chat), usageUrl(chat), { token })]] as const) {
      expect([route, check, answer.status, answer.text]).toEqual([route, check, 401, errorText("unauthorized")])
    }
    expect(lastLine()).toEqual({ route: "R12", status: 401, error: "unauthorized", check })
  }
  expect(gate.inFlight()).toBe(0)
})

test("the backend's token opens no chat: each of R1 to R5 gives 401, and R6's auth is refused as unauthorized", async () => {
  const chat = await Effect.runPromise(sqlChats.make(TENANT_A, crypto.randomUUID(), PICK))
  const { gate } = routesOf()
  const work = () => Effect.die(new Error("the work ran"))
  for (const name of ["R1", "R2", "R3", "R4", "R5"] as const) {
    const answer = await ask(gate.route(name, chat, work), "/v1/chats/" + chat, { method: name === "R1" ? "POST" : "GET" })
    expect([name, answer.status, answer.text]).toEqual([name, 401, errorText("unauthorized")])
  }
  expect((await run(Effect.flip(gate.token(BACKEND_A, chat)))).code).toBe("unauthorized")
})

test("an Origin, one on the host's list too, gets 403 before the token is read; another method is no route; a wrong Host is refused under an authority; with every place taken, 503", async () => {
  const chat = await Effect.runPromise(sqlChats.make(TENANT_A, crypto.randomUUID(), PICK))
  const { newChat, usage } = routesOf()
  for (const origin of [ORIGIN, "https://evil.example", "null"]) {
    for (const token of [BACKEND_A, null]) {
      expect((await make(newChat, { chat: crypto.randomUUID(), pick: PICK }, { headers: { origin }, token })).text).toBe(errorText("forbidden_origin"))
      expect((await ask(usage(chat), usageUrl(chat), { headers: { origin }, token })).text).toBe(errorText("forbidden_origin"))
    }
  }
  expect((await ask(newChat, "/v1/chats", { method: "GET" })).status).toBe(404)
  expect((await ask(usage(chat), usageUrl(chat), { method: "POST" })).status).toBe(404)
  const local = routesOf({ authority: AUTHORITY })
  expect((await make(local.newChat, {}, { headers: { host: "evil.example" } })).status).toBe(403)
  expect((await ask(local.usage(chat), usageUrl(chat), { headers: { host: AUTHORITY } })).status).toBe(200)
  const full = routesOf({ limits: { requests: 0 } })
  const busy = await make(full.newChat, {})
  expect([busy.status, busy.retry]).toEqual([503, "1"])
})

test("the deadline: a make that does not end is interrupted at `request`, and the answer is 503 busy with retry-after 1; its place is free then", async () => {
  let interrupted = false
  const started = Deferred.makeUnsafe<void>()
  const { gate, newChat } = routesOf({
    overrides: { make: () => Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(Effect.onInterrupt(() => Effect.sync(() => (interrupted = true)))) }
  })
  const request = HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1/v1/chats", {
      method: "POST",
      headers: { authorization: "Bearer " + BACKEND_A, "content-type": "application/json" },
      body: JSON.stringify({ chat: crypto.randomUUID(), pick: PICK })
    })
  )
  const answer = await run(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(newChat.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)))
    yield* Deferred.await(started)
    expect(gate.inFlight()).toBe(1)
    yield* TestClock.adjust(DEFAULTS.request)
    return yield* Fiber.join(fiber)
  }))
  expect([answer.status, answer.headers["retry-after"], interrupted, gate.inFlight()]).toEqual([503, "1", true, 0])
})

// R11: a new chat
// ---------------

test("R11 makes the chat that the body names, of the token's tenant, with the pick; the same request again gives the same answer and makes no second chat", async () => {
  const { newChat } = routesOf()
  const chat = crypto.randomUUID()
  const first = await make(newChat, { chat, pick: PICK })
  expect([first.status, first.text]).toEqual([200, JSON.stringify({ chat })])
  const before = counts()
  const again = await make(newChat, { pick: { speed: PICK.speed, effort: PICK.effort, model: PICK.model, vendor: PICK.vendor }, chat })
  expect([again.status, again.text]).toEqual([200, first.text])
  expect(counts()).toEqual(before)
  const read = await Effect.runPromise(Effect.flatMap(sqlChats.reads(TENANT_A, chat), (reads) => reads.chat))
  expect([read.uuid, read.pick]).toEqual([chat, PICK])
})

test("R11: a UUID that another tenant's chat has, and one of the tenant's own chat with another pick, get the same 409 chat_taken, and nothing is written", async () => {
  const { newChat } = routesOf()
  const chat = crypto.randomUUID()
  expect((await make(newChat, { chat, pick: PICK })).status).toBe(200)
  const before = counts()
  const elsewhere = await make(newChat, { chat, pick: PICK }, { token: BACKEND_B })
  const repicked = await make(newChat, { chat, pick: { ...PICK, model: "gpt-other" } })
  for (const answer of [elsewhere, repicked]) expect([answer.status, answer.text]).toEqual([409, errorText("chat_taken")])
  expect(counts()).toEqual(before)
})

test("R11's body: another type is 415; one over its bound 413; no JSON, a field missing or more (a tenant), a chat that is no lower-case UUID, and a pick of a wrong form 400; no chat is made; a pick at its columns' lengths passes", async () => {
  const { newChat } = routesOf({ limits: { tenantChats: 1_000 } })
  const chat = crypto.randomUUID()
  const before = counts()
  expect((await make(newChat, {}, { headers: { "content-type": "text/plain" } })).text).toBe(errorText("unsupported_type"))
  expect((await make(newChat, {}, { body: " ".repeat(NEW_CHAT_BODY + 1) })).text).toBe(errorText("too_large"))
  expect((await make(newChat, {}, { body: "no json" })).text).toBe(errorText("bad_request"))
  const wrong: ReadonlyArray<unknown> = [
    null,
    [],
    {},
    { chat },
    { pick: PICK },
    { chat, pick: PICK, tenant: TENANT_B },
    { chat: chat.toUpperCase().replace(/^./, "A"), pick: PICK },
    { chat: "acme", pick: PICK },
    { chat: 1, pick: PICK },
    { chat, pick: null },
    { chat, pick: "gpt-test" },
    { chat, pick: { ...PICK, more: "x" } },
    { chat, pick: { vendor: "openai", model: "gpt-test", effort: "medium" } },
    { chat, pick: { ...PICK, model: "" } },
    { chat, pick: { ...PICK, model: 1 } },
    { chat, pick: { ...PICK, model: "\ud800" } },
    { chat, pick: { ...PICK, vendor: "v".repeat(65) } },
    { chat, pick: { ...PICK, model: "m".repeat(129) } },
    { chat, pick: { ...PICK, effort: "e".repeat(33) } },
    { chat, pick: { ...PICK, speed: "s".repeat(33) } }
  ]
  for (const body of wrong) expect([JSON.stringify(body), (await make(newChat, body)).text]).toEqual([JSON.stringify(body), errorText("bad_request")])
  expect(counts()).toEqual(before)
  // Characters, as MariaDB counts them: each of these is two of UTF-16.
  const longest = { vendor: "v".repeat(64), model: "\u{1F600}".repeat(128), effort: "e".repeat(32), speed: "s".repeat(32) }
  expect((await make(newChat, { chat, pick: longest })).status).toBe(200)
})

test("R11's rate: `tenantChats` in a window for one tenant, a repeat and a refused request counted; past it 429 with the seconds to the window's end; another tenant has its own; a new window starts at the end", async () => {
  const { newChat } = routesOf({ limits: { tenantChats: 3 } })
  const body = { chat: crypto.randomUUID(), pick: PICK }
  expect((await make(newChat, body)).status).toBe(200)
  expect((await make(newChat, body)).status).toBe(200)
  expect((await make(newChat, {})).status).toBe(400)
  const many = await make(newChat, body, { at: NOW + 1_500 })
  expect([many.status, many.text, many.retry]).toEqual([429, errorText("too_many"), "59"])
  expect((await make(newChat, { chat: crypto.randomUUID(), pick: PICK }, { token: BACKEND_B })).status).toBe(200)
  expect((await make(newChat, body, { at: NOW + 60_000 })).status).toBe(200)
})

// The driver's error for a database that was not reached: a `StoreError`
// with it is `503 busy`, and no `500`.
const GONE = new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause: new Error("SECRET-HOST") }) })

test("R11 and R12: a store that was not reached is 503 busy with retry-after, with its tag in the log", async () => {
  const gone = () => Effect.fail(new StoreError({ op: "make", cause: GONE }))
  const { newChat, usage } = routesOf({ overrides: { make: gone, reads: gone } })
  const made = await make(newChat, { chat: crypto.randomUUID(), pick: PICK })
  expect([made.status, made.text, made.retry]).toEqual([503, errorText("busy"), "1"])
  expect(lastLine()).toEqual({ route: "R11", status: 503, error: "busy", fault: "StoreError" })
  const chat = crypto.randomUUID()
  const read = await ask(usage(chat), usageUrl(chat), {})
  expect([read.status, read.text, read.retry]).toEqual([503, errorText("busy"), "1"])
  expect(lastLine()).toEqual({ route: "R12", status: 503, error: "busy", fault: "StoreError" })
  expect(lines.join("\n")).not.toContain("SECRET-HOST")
})

test("R11: a fault of the store is 500 internal, with its tag in the log and nothing of the body", async () => {
  const { newChat } = routesOf({ overrides: { make: () => Effect.fail(new StoreError({ op: "make", cause: new Error("SECRET-CAUSE") })) } })
  const chat = crypto.randomUUID()
  const answer = await make(newChat, { chat, pick: PICK })
  expect([answer.status, answer.text]).toEqual([500, errorText("internal")])
  expect(lastLine()).toEqual({ route: "R11", status: 500, error: "internal", fault: "StoreError" })
  expect(lines.join("\n")).not.toContain("SECRET-CAUSE")
  expect(lines.join("\n")).not.toContain(chat)
})

// R12: the token use
// ------------------

// A new chat of A with a turn, and `count` rows of usage after it: a step of
// the turn, then compactions.
const used = (count: number, pick = PICK) =>
  Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const chat = yield* sqlChats.make(TENANT_A, crypto.randomUUID(), PICK)
    const store = yield* sqlChats.store(TENANT_A, chat, { pid: process.pid, host: "test-host", cwd: "/work", version: "0.0.0-test", runTag: "tag" })
    const change = { key: null, nodes: [], views: [], event: null }
    yield* store.commit({ ...change, messages: [{ kind: "user", text: "hello" }], usage: [] })
    const { turn } = yield* store.beginTurn({ head: "{}" }, 0)
    const usage = Array.from({ length: count }, (_, k): NewUsage =>
      k === 0
        ? { served: "turn", turn: turn.id, pick, request: "req_1", input: 10, cacheRead: 20, cacheWrite: 30, output: 4, searches: 2, expected: 25 }
        : { served: "compaction", node: [0, k], pick, input: k, cacheRead: 0, cacheWrite: 0, output: 1 })
    yield* store.commit({ ...change, messages: [], usage })
    return { chat, turn: turn.id }
  })))
type Entry = { readonly n: number; readonly input: number }
const entries = (answer: { readonly json: Record<string, unknown> | undefined }) => answer.json!["usage"] as ReadonlyArray<Entry>

test("R12 gives one entry for each request to a model, a turn's step and a compaction, with its number, turn, pick, tokens and time", async () => {
  const { chat, turn } = await used(2)
  const { usage, places } = routesOf()
  const answer = await ask(usage(chat), usageUrl(chat), {})
  expect(answer.status).toBe(200)
  expect(answer.json).toEqual({
    usage: [
      { n: 1, served: "turn", turn, pick: PICK, request: "req_1", input: 10, cacheRead: 20, cacheWrite: 30, output: 4, searches: 2, created: expect.any(Number) },
      { n: 2, served: "compaction", turn: null, pick: PICK, request: null, input: 1, cacheRead: 0, cacheWrite: 0, output: 1, searches: 0, created: expect.any(Number) }
    ]
  })
  expect(places.taken()).toBe(0)
})

test("R12's pages: 100 entries when no limit is given; from the last number on until the list is empty, each entry comes one time, by a count and by the bound in bytes", async () => {
  const { chat } = await used(230, { ...PICK, model: "\u0001".repeat(128) })
  const all = Array.from({ length: 230 }, (_, k) => k + 1)
  const walk = async (usage: ReturnType<typeof routesOf>["usage"], query: string) => {
    const pages: Array<Array<number>> = []
    for (let after = 0;;) {
      const page = entries(await ask(usage(chat), usageUrl(chat, "?after=" + after + query), {})).map((entry) => entry.n)
      if (page.length === 0) return pages
      pages.push(page)
      after = page.at(-1)!
    }
  }
  const byCount = await walk(routesOf().usage, "")
  expect([byCount.map((page) => page.length), byCount.flat()]).toEqual([[100, 100, 30], all])
  // An entry is about 1,000 bytes here: a page of 4,000 bytes holds some.
  const byBytes = await walk(routesOf({ limits: { pageBytes: 4_000 } }).usage, "&limit=1000")
  expect(byBytes.flat()).toEqual(all)
  expect(byBytes[0]!.length).toBeGreaterThan(1)
  expect(byBytes[0]!.length).toBeLessThan(10)
  // A bound under one entry still gives one.
  expect((await walk(routesOf({ limits: { pageBytes: 1 } }).usage, "&limit=1000")).every((page) => page.length === 1)).toBe(true)
})

test("R12's query: an after or a limit of a wrong form or out of its range is 400; its edges pass", async () => {
  const { chat } = await used(3)
  const { usage } = routesOf()
  for (const query of ["?after=-1", "?after=1.5", "?after=", "?after=x", "?after=9007199254740992", "?limit=0", "?limit=1001", "?limit=1e2"]) {
    expect([query, (await ask(usage(chat), usageUrl(chat, query), {})).text]).toEqual([query, errorText("bad_request")])
  }
  expect(entries(await ask(usage(chat), usageUrl(chat, "?after=1&limit=1"), {})).map((entry) => entry.n)).toEqual([2])
  expect(entries(await ask(usage(chat), usageUrl(chat, "?limit=1000"), {}))).toHaveLength(3)
  expect(entries(await ask(usage(chat), usageUrl(chat, "?after=9007199254740991"), {}))).toEqual([])
})

test("R12: another tenant's chat, a UUID that no chat has and a text that is no UUID get the same 404 no_chat", async () => {
  const { chat } = await used(1)
  const { usage } = routesOf()
  for (const [asked, token] of [[chat, BACKEND_B], [crypto.randomUUID(), BACKEND_A], ["acme", BACKEND_A]] as const) {
    const answer = await ask(usage(asked), usageUrl(asked), { token })
    expect([answer.status, answer.text]).toEqual([404, errorText("no_chat")])
  }
})
