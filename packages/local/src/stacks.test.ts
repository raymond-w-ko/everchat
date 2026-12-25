// Tests of the two stacks of the local program side by side: the
// terminal's (main.ts, `layer`) and the host's (`@everchat/stack`), as
// `everchat serve` builds it (serve.ts: the terminal's wire over the
// inference gateway, and the terminal's worker). Each runs over its own
// SQLite file and a fake vendor on this machine, reached through the
// gateway's variables. No request goes to a real model. The host's stack
// alone: packages/stack/src/stack.test.ts.

import { expect, test } from "bun:test"
import { Context, Effect, Layer, type Scope } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { AskDelay } from "@everchat/core/ask"
import { Functions } from "@everchat/core/functions"
import { head } from "@everchat/core/head"
import type { Head } from "@everchat/core/request"
import { Chats, type Event, type Message, Store } from "@everchat/core/store"
import { Turns } from "@everchat/core/turn"
import { hostedStack } from "@everchat/stack"
import { openaiLayer } from "@everchat/openai"
import { chatsLayer } from "@everchat/sqlite/bun"
import { newFile, PICK } from "../tests/help.ts"
import { program as vendorProgram, text as vendorText, vendor } from "../tests/vendor.ts"
import { gatewayLayer, KEY_VARIABLE, URL_VARIABLE } from "./gateway.ts"
import { layer as terminalLayer } from "./main.ts"

const TENANT_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
const COMPACTOR = { ...PICK, model: "gpt-test-compactor" }
const WORKER = new URL("./worker.ts", import.meta.url)
const launchOf = () => ({ pid: process.pid, host: "test-host", cwd: "/work", version: "0.0.0-test", runTag: "tag-" + crypto.randomUUID() })

interface Chat {
  readonly uuid: string
  readonly store: typeof Store.Service
  readonly turns: typeof Turns.Service
}

// The host's stack as `everchat serve` builds it, over `Chats` of a new
// SQLite file, and `open`, which makes a chat of a tenant and builds its
// stack over the store that `Chats.store` gives, in the case's scope.
const hosted = <A, E>(
  _options: Record<string, never>,
  body: (open: (tenant: string) => Effect.Effect<Chat, unknown, Scope.Scope>) => Effect.Effect<A, E, Scope.Scope>
) =>
  Effect.runPromise(Effect.gen(function*() {
    const chats = Context.get(yield* Layer.build(chatsLayer(newFile())), Chats)
    const stack = yield* hostedStack({ compactor: COMPACTOR, hub: 1_024, wire: openaiLayer.pipe(Layer.provide(gatewayLayer)), worker: WORKER })
    const open = (tenant: string) =>
      Effect.gen(function*() {
        const uuid = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const store = yield* chats.store(tenant, uuid, launchOf())
        const context = yield* Layer.build(stack(store, { tenant, chat: uuid }))
        return { uuid, store, turns: Context.get(context, Turns) }
      })
    return yield* body(open)
  }).pipe(Effect.scoped, Effect.provideService(AskDelay, () => Effect.succeed(0))))

const say = (chat: { readonly turns: typeof Turns.Service }, text: string) => Effect.andThen(chat.turns.say(text), chat.turns.idle)

// Waits, in real time, until `check` holds (5 s at most).
const until = (check: () => boolean) =>
  Effect.gen(function*() {
    for (let k = 0; k < 1_000 && !check(); k++) yield* Effect.sleep("5 millis")
    if (!check()) return yield* Effect.die(new Error("the case waited for a state that did not come"))
  })

// The log and the events of a chat, with what differs between two runs
// aside: the times, the launch, and a time of day that `date` gives.
const DATE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g
const plain = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (key, field) => (key === "created" || key === "launch" ? undefined : field)).replace(DATE, "<date>"))
const stateOf = (store: typeof Store.Service) =>
  Effect.gen(function*() {
    const count = yield* store.count
    const log: Array<Message> = yield* store.messages(0, count + 1)
    const events: Array<Event> = yield* store.eventsAfter(0, 1_000)
    return plain({ log, events }) as { log: Array<Record<string, unknown>>; events: Array<Record<string, unknown>> }
  })

test("a message to a chat built over Chats.store runs a turn whose programs call date and result: the log and the events are those of the terminal's stack for the same answers (the fake vendor, over the gateway's wire)", async () => {
  const PROGRAMS = ["return 'the first result'", "return [await date(1), await result(1)].join(' | ')"]
  const answers = (n: number) => (n <= PROGRAMS.length ? vendorProgram("c" + n, PROGRAMS[n - 1]!) : vendorText("Done."))
  const setGateway = (address: string) => {
    process.env[URL_VARIABLE] = address
    process.env[KEY_VARIABLE] = "test-key"
  }
  const terminalVendor = vendor((n) => answers(n))
  const hostVendor = vendor((n) => answers(n))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "everchat-hosted-"))
  try {
    // The terminal's stack (main.ts, `layer`), over its own file.
    setGateway(terminalVendor.address)
    const terminal = await Effect.runPromise(Effect.gen(function*() {
      yield* say({ turns: yield* Turns }, "what is the date?")
      return yield* stateOf(yield* Store)
    }).pipe(
      Effect.provide(terminalLayer({ home: root, file: path.join(root, "terminal.db"), cwd: root, pick: PICK, compactor: COMPACTOR })),
      Effect.provideService(AskDelay, () => Effect.succeed(0))
    ))
    // The host's stack, with the terminal's wire over the gateway.
    setGateway(hostVendor.address)
    const host = await hosted({}, (open) =>
      Effect.gen(function*() {
        const chat = yield* open(TENANT_A)
        yield* say(chat, "what is the date?")
        return yield* stateOf(chat.store)
      }))
    // The second program got the date of message 1 and the first result.
    const echoes = host.log.filter((message) => message["kind"] === "echo").map((message) => message["text"])
    expect(echoes).toEqual(["the first result", "<date> | the first result"])
    expect(host.events.map((event) => event["type"])).toEqual(terminal.events.map((event) => event["type"]))
    expect(host).toEqual(terminal)
    // Each vendor got the three requests of the turn.
    expect([terminalVendor.bodies.length, hostVendor.bodies.length]).toEqual([3, 3])
  } finally {
    terminalVendor.stop()
    hostVendor.stop()
    delete process.env[URL_VARIABLE]
    delete process.env[KEY_VARIABLE]
  }
}, 20_000)

// One list for each stack (ec-0di3a): the head of each turn's row, the head
// of each compaction's request and the names of the stack's `Functions`
// name the same functions, `names`, in the same order.
const oneList = (functions: typeof Functions.Service, names: ReadonlyArray<string>, turns: ReadonlyArray<string>, compactions: ReadonlyArray<Head>) => {
  expect(functions.names).toEqual(names)
  expect(functions.declarations.map((one) => one.name)).toEqual([...names])
  const shown = head(functions.declarations)
  expect(turns.length).toBeGreaterThan(0)
  expect(turns).toEqual(turns.map(() => JSON.stringify(shown)))
  expect(compactions.length).toBeGreaterThan(0)
  expect(compactions).toEqual(compactions.map(() => shown))
}

test("one list in the terminal's stack: the head in a turn's row, the head that the compactor sends and Functions.names name shell, read, write, edit, zoom, date and result in that order (the fake vendor, over the gateway's wire)", async () => {
  const sentCompaction = (body: unknown) => JSON.stringify(body).includes("Compaction: ")
  const fake = vendor((_n, body) => vendorText(sentCompaction(body) ? "a line" : "Done."))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "everchat-hosted-list-"))
  process.env[URL_VARIABLE] = fake.address
  process.env[KEY_VARIABLE] = "test-key"
  try {
    const got = await Effect.runPromise(Effect.gen(function*() {
      // A message longer than a node: its leaf is a compaction.
      yield* say({ turns: yield* Turns }, "a long one " + "and more ".repeat(80))
      yield* until(() => fake.bodies.some(sentCompaction))
      return { functions: yield* Functions, turns: (yield* (yield* Store).turns(null, 10)).map((turn) => turn.head) }
    }).pipe(
      Effect.provide(terminalLayer({ home: root, file: path.join(root, "terminal.db"), cwd: root, pick: PICK, compactor: COMPACTOR })),
      Effect.provideService(AskDelay, () => Effect.succeed(0))
    ))
    // The head of a compaction's body: its developer message and its tools.
    type Tool = { readonly type: string; readonly name: string; readonly description: string }
    const sent = fake.bodies.filter(sentCompaction)
    const compactions = sent.map((body): Head => ({ system: body.input[0].content[0].text, tools: body.tools.map((tool: Tool) => ({ name: tool.name, description: tool.description })) }))
    expect(sent.flatMap((body) => body.tools.map((tool: Tool) => tool.type))).toEqual(sent.map(() => "custom"))
    oneList(got.functions, ["shell", "read", "write", "edit", "zoom", "date", "result"], got.turns, compactions)
  } finally {
    fake.stop()
    delete process.env[URL_VARIABLE]
    delete process.env[KEY_VARIABLE]
  }
}, 20_000)
