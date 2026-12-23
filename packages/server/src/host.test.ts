// Tests of the host (host.ts; docs/host.md, section 1, `HostOptions`;
// section 2, "The deadline of the work under the lock"; section 3,
// "Admission", 4, 5 and 8; section 5): the checks of the layer's start, a
// message in (its load, its numbers, a key, its refusals, the tenant
// boundary, the wait for the lock, the deadline of the work, a caller that
// goes away, a failed write, a chat deleted while it is loaded), a turn
// loop that a fault of the store stopped (the chat loaded again by itself),
// the turns that the last process left (the host's start goes on with them),
// the errors of the loader, the rate, and the layer's end. Each case runs on the SQLite store of a test file and Effect's
// TestClock, with a stack of the core's hosted set over the tests' fake wire.

import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Redacted, Scheduler, Scope, Semaphore, Stream } from "effect"
import * as SqlError from "effect/sql/SqlError"
import { TestClock } from "effect/testing"
import { Ask } from "@everchat/core/ask"
import { Cache } from "@everchat/core/cache"
import * as Compactor from "@everchat/core/compactor"
import { HOSTED, hostedLayer } from "@everchat/core/functions"
import { head } from "@everchat/core/head"
import { noFileLayer } from "@everchat/core/limit"
import { Memory } from "@everchat/core/memory"
import type { Reply, Request } from "@everchat/core/request"
import { Sandbox } from "@everchat/core/sandbox"
import { Chats, LaunchLive, NoChat, SENDER_KEY, Store, StoreError } from "@everchat/core/store"
import { Turns } from "@everchat/core/turn"
import { compactor, fakeWire, newFile, PICK, reply, rows } from "@everchat/local/testing"
import { chatsLayer, ProcessAlive } from "@everchat/sqlite/bun"
import { type Channel, type Client, ClientRefused } from "./channel.ts"
import { ChatBusy, Host, type HostOptions, MessageRefused, SecretTooShort, TooMany } from "./host.ts"
import { DEFAULTS, type Limits, LimitsRefused } from "./limits.ts"
import { type LoadedChat, LoadedFull } from "./loaded.ts"

const LAUNCH = { pid: process.pid, host: "test-host", cwd: "/work", version: "0.0.0-test" }
const SECRET = Redacted.make(new Uint8Array(32).fill(7))
const TENANT_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
const TENANT_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b"

type Run = (program: string) => Effect.Effect<{ output: string; failed: boolean }>

const runs = (asked: Request, id: string, program: string): Reply =>
  reply(asked, {
    text: "",
    output: [{ type: "custom_tool_call", call_id: id, name: "run", input: program }],
    calls: [{ id, name: "run", input: program }]
  })
const says = (asked: Request, text: string): Reply =>
  reply(asked, { text, output: [{ type: "message", content: [{ type: "output_text", text }] }] })

// What a case changes: the wire's answers, the sandbox, the gates of the
// store's `append` (one time each): a wait before it, or a fault, and a
// wait before the load's `Chats.store` (one time).
interface World {
  answer: (asked: Request, n: number) => Reply
  run: Run
  stall: Effect.Effect<void> | undefined
  fail: boolean
  // The next `append` passes, but is reported as failed (one time).
  unsaid: boolean
  // How often each of these fails from now on, with the error that `error`
  // gives (the driver's `ConnectionError`, if nothing else is given): the
  // read of a turn's items, the write of a model's step, the read of the
  // messages that wait (after a step's results are kept), `Chats.store`, and
  // `Chats.running`; the write of a compaction's node, and the read of the
  // events in a load (after some ms in real time, as a server's answer).
  faults: { read: number; step: number; waiting: number; open: number; running: number; node: number; after: number }
  // Whether `Chats.store` fails for this chat now.
  refuses: (chat: string) => boolean
  // The compactor of the core, over the same wire (its requests name the
  // model `compactor`), in place of the fake one, which sends nothing.
  compacts: boolean
  // What the vendor waits for before its answer, and the requests that
  // reached it, by their model.
  slow: (asked: Request) => Effect.Effect<void>
  sent: Array<string>
  error: (op: string) => StoreError
  appends: number
  open: Effect.Effect<void> | undefined
  opens: number
  // What the first read of the events waits for, one time.
  reading: Effect.Effect<void> | undefined
}

// The store's error over the driver's `ConnectionError`.
const away = (op: string) =>
  new StoreError({ op, cause: new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause: new Error("the test's fault") }) }) })

// The same over its `LockTimeoutError`: a table or a row that another
// transaction holds.
const locked = (op: string) =>
  new StoreError({ op, cause: new SqlError.SqlError({ reason: new SqlError.LockTimeoutError({ cause: new Error("the test's lock") }) }) })

const world = (over: Partial<World> = {}): World => ({
  answer: (asked) => says(asked, "A reply."),
  run: () => Effect.succeed({ output: "2", failed: false }),
  stall: undefined,
  fail: false,
  unsaid: false,
  faults: { read: 0, step: 0, waiting: 0, open: 0, running: 0, node: 0, after: 0 },
  refuses: () => false,
  compacts: false,
  slow: () => Effect.void,
  sent: [],
  error: away,
  appends: 0,
  open: undefined,
  opens: 0,
  reading: undefined,
  ...over
})

const stackOf = (w: World) => {
  const wire = fakeWire((asked, n) => w.answer(asked, n))
  const { send } = wire.wire
  wire.wire.send = (asked) =>
    Stream.unwrap(Effect.suspend(() => {
      w.sent.push(asked.pick.model)
      return Effect.as(w.slow(asked), send(asked))
    }))
  return (store: typeof Store.Service) => {
    const base = Layer.succeed(Store, store)
    const asking = Ask.layer.pipe(Layer.provide(Layer.merge(Cache.layer, wire.layer)))
    const compacts = w.compacts
      ? Compactor.layer({ pick: { ...PICK, model: "compactor" }, head: head(HOSTED) }).pipe(Layer.provide(Layer.merge(asking, base)))
      : compactor(() => "a summary")
    const memory = Memory.layer.pipe(Layer.provideMerge(base), Layer.provide(compacts))
    const sandbox = Layer.succeed(Sandbox, Sandbox.of({ run: (program) => w.run(program) }))
    const functions = hostedLayer(HOSTED).pipe(Layer.provide(memory))
    return Turns.layer({ head: head(HOSTED) }).pipe(
      Layer.provideMerge(memory),
      Layer.provide(Layer.mergeAll(asking, sandbox, noFileLayer(), functions))
    )
  }
}

// Fails one time for each of the faults of `w` that `kind` still has.
const faulty = <A, E>(w: World, kind: keyof World["faults"], effect: Effect.Effect<A, E>) =>
  Effect.suspend((): Effect.Effect<A, E | StoreError> => {
    if (w.faults[kind] === 0) return effect
    w.faults[kind] -= 1
    return Effect.fail(w.error(kind))
  })
const isStep = (change: Parameters<typeof Store.Service["commit"]>[0]) =>
  change.event?._tag === "logged" && change.event.then.some((one) => one._tag === "addTurnItem")

// `Chats` over the real one, with the gates of `w` on the store's `append`
// and before `store`, and its faults.
const wrap = (real: typeof Chats.Service, w: World) =>
  Chats.of({
    running: () => faulty(w, "running", real.running()),
    make: real.make,
    reads: real.reads,
    store: (tenant, chat, launch) =>
      Effect.map(Effect.andThen(Effect.suspend(() => {
        w.opens += 1
        const open = w.open
        w.open = undefined
        return open ?? Effect.void
      }), Effect.suspend(() => w.faults.open === 0 && !w.refuses(chat) ? real.store(tenant, chat, launch) : Effect.suspend(() => {
        w.faults.open = Math.max(0, w.faults.open - 1)
        return Effect.fail(w.error("launch"))
      }))), (store) => ({
        ...store,
        turnItems: (turn) => faulty(w, "read", store.turnItems(turn)),
        messagesAfter: (after, kinds) => faulty(w, "waiting", store.messagesAfter(after, kinds)),
        eventsAfter: (after, limit) => Effect.andThen(Effect.suspend(() => {
          const reading = w.reading
          w.reading = undefined
          return reading ?? Effect.void
        }), Effect.suspend(() =>
          w.faults.after === 0 ? store.eventsAfter(after, limit) : Effect.andThen(Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5))), faulty(w, "after", store.eventsAfter(after, limit))))),
        commit: (change) =>
          change.event === null && change.nodes.length > 0 && w.faults.node > 0 ? faulty(w, "node", store.commit(change)) : isStep(change) && w.faults.step > 0 ? faulty(w, "step", store.commit(change)) : change.messages.length === 0 ? store.commit(change) : Effect.gen(function*() {
            w.appends += 1
            const stall = w.stall
            w.stall = undefined
            if (stall !== undefined) yield* stall
            if (w.fail) {
              w.fail = false
              return yield* new StoreError({ op: "append", cause: new Error("the test's fault") })
            }
            const done = yield* store.commit(change)
            if (w.unsaid) {
              w.unsaid = false
              return yield* w.error("append")
            }
            return done
          })
      }))
  })

interface Built {
  readonly host: typeof Host.Service
  readonly real: typeof Chats.Service
  readonly close: Effect.Effect<void>
}

// The host's layer over `w`, in a scope of its own.
const build = (w: World, over: Partial<HostOptions> = {}) =>
  Effect.gen(function*() {
    const real = yield* Chats
    const scope = yield* Scope.make()
    const layer = Host.layer({ stack: stackOf(w), launch: LAUNCH, secret: SECRET, origins: [], ...over }).pipe(
      Layer.provide(Layer.succeed(Chats, wrap(real, w)))
    )
    const context = yield* Layer.buildWithScope(layer, scope)
    return { host: Context.get(context, Host), real, close: Scope.close(scope, Exit.void) } satisfies Built
  })

// Runs a case over a new file, on Effect's TestClock.
const run = <A, E>(body: (file: string) => Effect.Effect<A, E, Chats | Scope.Scope>) => {
  const file = newFile()
  return Effect.runPromise(body(file).pipe(Effect.scoped, Effect.provide(chatsLayer(file)), Effect.provide(TestClock.layer())))
}

// Waits, in real time, until `check` holds (2 s at most).
const until = (check: () => boolean) =>
  Effect.gen(function*() {
    for (let k = 0; k < 2_000 && !check(); k++) {
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1)))
    }
    if (!check()) return yield* Effect.die(new Error("the case waited for a state that did not come"))
  })
// Lets the fibers run, in real time, with the clock still.
const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)))

// The free permits of a channel's lock (the semaphore's own count, which
// its type does not show).
const free = (channel: Channel<LoadedChat>) => (channel.lock as unknown as { readonly free: number }).free

interface LaunchRow {
  readonly pid: number
  readonly ended: number | null
  readonly why: string | null
}
const launches = (file: string) => rows<LaunchRow>(file, "select pid, ended, why from everchat_launch order by chat, n")
const events = (file: string) => rows<{ n: number; type: string }>(file, "select n, type from everchat_event order by chat, n")

const logged = <A, E, R>(effect: Effect.Effect<A, E, R>, lines: Array<string>) => {
  const logger = Logger.make((line) => {
    const message = line.message
    lines.push(`${line.logLevel}: ${Array.isArray(message) ? message.join(" ") : String(message)}`)
  })
  return Effect.provide(effect, Logger.layer([logger]))
}

// The channel of a chat that the host's registry has now.
const channelOf = (b: Built, tenant: string, uuid: string) => {
  const channel = b.host.registry.find(tenant, uuid)
  if (channel === undefined) throw new Error("the host has no channel of this chat")
  return channel
}
const loadedOf = (b: Built, tenant: string, uuid: string) => {
  const chat = channelOf(b, tenant, uuid).loaded
  if (chat === undefined) throw new Error("the chat is not loaded")
  return chat
}

// Counts each hold that the host's registry gives from now on: `say` takes
// its hold with `registry.held` of the object that `Host` gives, so a hold
// is counted when it is taken.
const countHolds = (b: Built) => {
  const registry = b.host.registry as { held: typeof b.host.registry.held }
  const held = registry.held
  const counter = { holds: 0 }
  registry.held = (tenant, uuid) =>
    Effect.tap(held(tenant, uuid), () =>
      Effect.sync(() => {
        counter.holds += 1
      }))
  return counter
}

// The layer's start
// -----------------

test("a secret of 31 bytes fails the layer, and the error's text has no byte of it and not its length", async () => {
  await run(() =>
    Effect.gen(function*() {
      const bytes = new TextEncoder().encode("Zq9".repeat(10) + "W")
      expect(bytes.length).toBe(31)
      const error = yield* Effect.flip(build(world(), { secret: Redacted.make(bytes) }))
      expect(error).toBeInstanceOf(SecretTooShort)
      const texts = [String(error), error.message, JSON.stringify(error), Bun.inspect(error)].join("\n")
      expect(texts).not.toContain("Zq9")
      expect(texts).not.toContain("W")
      expect(texts).not.toContain("31")
      // 32 bytes start.
      const b = yield* build(world(), { secret: Redacted.make(new Uint8Array(32)) })
      yield* b.close
    })
  )
})

test("limits that break a relation fail the layer", async () => {
  await run(() =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(build(world(), { limits: { body: 100, text: 100 } }))
      expect(error).toBeInstanceOf(LimitsRefused)
      expect((error as LimitsRefused).limits).toEqual(["body", "text"])
    })
  )
})

test("limits with key 129 fail the layer with LimitsRefused that names key: no channel, launch row or log line of a message exists after it", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const uuid = yield* (yield* Chats).make(TENANT_A, crypto.randomUUID(), PICK)
      const error = yield* Effect.flip(logged(build(world(), { limits: { key: 129 } }), lines))
      expect(error).toBeInstanceOf(LimitsRefused)
      expect({ limits: (error as LimitsRefused).limits, rule: (error as LimitsRefused).rule }).toEqual({
        limits: ["key"],
        rule: "a whole number from 1 to 128"
      })
      expect(launches(file)).toEqual([])
      expect(events(file)).toEqual([])
      expect(lines).toEqual([])
      // 128 starts, and its chat has no channel until a message comes.
      const b = yield* build(world(), { limits: { key: 128 } })
      expect(b.host.limits.key).toBe(128)
      expect(b.host.registry.find(TENANT_A, uuid)).toBeUndefined()
      yield* b.close
    })
  )
})

// A message in
// ------------

test("a first message loads the chat and gives its accepted number and its pages; its turn runs after the answer; a second finds the loaded chat", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const release = yield* Deferred.make<void>()
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () => Effect.as(Deferred.await(release), { output: "2", failed: false })
      })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const sent = yield* b.host.say(TENANT_A, uuid, "hello", null)
      expect({ accepted: sent.accepted, repeat: sent.repeat, pages: sent.messages.map((m) => [m.i, m.kind, m.text]) }).toEqual({
        accepted: 1,
        repeat: false,
        pages: [[0, "user", "hello"]]
      })
      const chat = loadedOf(b, TENANT_A, uuid)
      // The answer came before the turn's end.
      yield* until(() => events(file).some((row) => row.type === "call"))
      expect(events(file).map((row) => row.type)).not.toContain("end")
      expect(yield* chat.turns.busy).toBe(true)
      yield* Deferred.succeed(release, undefined)
      yield* chat.turns.idle
      expect(events(file).map((row) => row.type)).toContain("end")
      // The second finds the loaded chat: one launch row, the say's hold let go.
      const second = yield* b.host.say(TENANT_A, uuid, "and again", null)
      expect(second.repeat).toBe(false)
      expect(loadedOf(b, TENANT_A, uuid)).toBe(chat)
      expect(launches(file).length).toBe(1)
      expect(channelOf(b, TENANT_A, uuid).holders).toBe(1)
      yield* chat.turns.idle
      yield* b.close
    })
  )
})

test("a message with a key that the chat has gives the first numbers with repeat true and writes nothing", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const first = yield* b.host.say(TENANT_A, uuid, "hello", "key-1")
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const before = { events: events(file), appends: w.appends }
      const again = yield* b.host.say(TENANT_A, uuid, "another text", "key-1")
      expect(again).toEqual({ messages: first.messages, accepted: first.accepted, repeat: true })
      expect({ events: events(file), appends: w.appends }).toEqual(before)
      yield* b.close
    })
  )
})

test("a message while a turn runs is logged at once", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const release = yield* Deferred.make<void>()
      const started = yield* Deferred.make<void>()
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () => Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(release), { output: "2", failed: false }))
      })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "do the slow thing", null)
      yield* Deferred.await(started)
      const steer = yield* b.host.say(TENANT_A, uuid, "and this too", null)
      const chat = loadedOf(b, TENANT_A, uuid)
      expect(yield* chat.turns.busy).toBe(true)
      expect(events(file).find((row) => row.n === steer.accepted)?.type).toBe("accepted")
      yield* Deferred.succeed(release, undefined)
      yield* chat.turns.idle
      yield* b.close
    })
  )
})

test("the refusals of a text and a key come before any hold or write: 0 bytes, text + 1 bytes, a key of 129 bytes, with a space, with a byte above 0x7E", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const counter = countHolds(b)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const text = b.host.limits.text
      const cases: Array<[string, string | null, "text" | "key"]> = [
        ["", null, "text"],
        ["a".repeat(text + 1), null, "text"],
        // A lone surrogate is 3 bytes once well formed: 65,535 + 3 bytes.
        ["a".repeat(text - 2) + "\ud800", null, "text"],
        ["hello", "", "key"],
        ["hello", "k".repeat(129), "key"],
        ["hello", "a key", "key"],
        ["hello", "key\u007f", "key"],
        ["hello", "clé", "key"]
      ]
      for (const [given, key, field] of cases) {
        const error = yield* Effect.flip(b.host.say(TENANT_A, uuid, given, key))
        expect(error).toEqual(new MessageRefused({ field }))
      }
      expect(b.host.registry.size().channels).toBe(0)
      expect(launches(file)).toEqual([])
      // No refusal took a hold, not even one that it let go before its end.
      expect(counter.holds).toBe(0)
      // At the bounds: `text` bytes, a lone surrogate alone, a key of 128 bytes.
      yield* b.host.say(TENANT_A, uuid, "a".repeat(text), null)
      expect(counter.holds).toBe(1)
      const lone = yield* b.host.say(TENANT_A, uuid, "\ud800", "k".repeat(128))
      expect(lone.messages.map((m) => m.text)).toEqual(["�"])
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

test("with key 16, a key of 17 bytes is MessageRefused (key) with no hold, on a cold chat and on a chat whose turn runs: the turn goes on and its launch row stays live", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const release = yield* Deferred.make<void>()
      const started = yield* Deferred.make<void>()
      let stopped = false
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(release), { output: "2", failed: false })).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                stopped = true
              })
            )
          )
      })
      const b = yield* build(w, { limits: { key: 16 } })
      const counter = countHolds(b)
      const cold = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const busy = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      // A cold chat: refused before any hold; no channel and no launch row.
      expect(yield* Effect.flip(b.host.say(TENANT_A, cold, "hello", "k".repeat(17)))).toEqual(new MessageRefused({ field: "key" }))
      expect(counter.holds).toBe(0)
      expect(b.host.registry.find(TENANT_A, cold)).toBeUndefined()
      expect(launches(file)).toEqual([])
      // A chat whose turn runs.
      yield* b.host.say(TENANT_A, busy, "do the slow thing", null)
      yield* Deferred.await(started)
      const chat = loadedOf(b, TENANT_A, busy)
      const held = counter.holds
      expect(yield* Effect.flip(b.host.say(TENANT_A, busy, "and this", "k".repeat(17)))).toEqual(new MessageRefused({ field: "key" }))
      expect(counter.holds).toBe(held)
      expect(stopped).toBe(false)
      expect(yield* chat.turns.busy).toBe(true)
      expect(loadedOf(b, TENANT_A, busy)).toBe(chat)
      expect(launches(file)).toEqual([{ pid: process.pid, ended: null, why: null }])
      // A key of 16 bytes passes, on the same chat while its turn runs.
      const sent = yield* b.host.say(TENANT_A, busy, "and this", "k".repeat(16))
      expect(sent.repeat).toBe(false)
      expect(counter.holds).toBe(held + 1)
      yield* Deferred.succeed(release, undefined)
      yield* chat.turns.idle
      expect(stopped).toBe(false)
      expect(events(file).map((row) => row.type)).toContain("end")
      yield* b.close
    })
  )
})

test("the limit key's largest number is the core's bound of a sender's key: a key of 128 bytes is logged by say, and the core refuses one of 129", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const most = "k".repeat(b.host.limits.key)
      expect(b.host.limits.key).toBe(128)
      // The host's largest key: the core logs it.
      const sent = yield* b.host.say(TENANT_A, uuid, "hello", most)
      expect(events(file).find((row) => row.n === sent.accepted)?.type).toBe("accepted")
      const chat = loadedOf(b, TENANT_A, uuid)
      yield* chat.turns.idle
      // One byte more: the core's own check refuses it, and so does its say,
      // with StoreError, on the chat that the host loaded.
      expect(SENDER_KEY.test(most)).toBe(true)
      expect(SENDER_KEY.test(most + "k")).toBe(false)
      const refused = yield* Effect.flip(chat.turns.say("hello", most + "k"))
      expect(refused).toBeInstanceOf(StoreError)
      yield* b.close
    })
  )
})

test("a message of tenant A for a chat of tenant B gives NoChat, and B's rows are the same before and after", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const uuid = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_B, uuid, "a message of B", null)
      yield* loadedOf(b, TENANT_B, uuid).turns.idle
      const state = () =>
        Effect.gen(function*() {
          const reads = yield* Effect.orDie(b.real.reads(TENANT_B, uuid))
          return {
            messages: yield* Effect.orDie(reads.messages(0, 100)),
            events: yield* Effect.orDie(reads.eventsAfter(0, 1000)),
            launches: yield* Effect.orDie(reads.launches(100)),
            rows: launches(file)
          }
        })
      const before = yield* state()
      expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "a message of A", null))).toBeInstanceOf(NoChat)
      expect(yield* state()).toEqual(before)
      expect(b.host.registry.find(TENANT_A, uuid)).toBeUndefined()
      yield* b.close
    })
  )
})

test("two messages at one time for a chat that is not loaded load it once", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const both = yield* Effect.all([b.host.say(TENANT_A, uuid, "one", null), b.host.say(TENANT_A, uuid, "two", null)], { concurrency: 2 })
      expect(both.map((sent) => sent.repeat)).toEqual([false, false])
      expect(launches(file).length).toBe(1)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

// The lock and the deadline
// -------------------------

test("a message that waits lockWait for the lock gets busy and logs nothing", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const channel = yield* b.host.registry.held(TENANT_A, uuid)
      yield* Semaphore.take(channel.lock, 1)
      const waiting = yield* Effect.forkChild(Effect.flip(b.host.say(TENANT_A, uuid, "hello", null)))
      yield* settle
      yield* TestClock.adjust(b.host.limits.lockWait - 1)
      yield* settle
      expect(waiting.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(waiting)).toEqual(new ChatBusy({ at: "lock" }))
      expect({ events: events(file), launches: launches(file), holders: channel.holders, free: free(channel) }).toEqual({ events: [], launches: [], holders: 1, free: 0 })
      yield* Semaphore.release(channel.lock, 1)
      yield* b.close
    })
  )
})

test("work that passes lock is asked to stop; the lock and the hold are free only when it has ended, the lock first", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const channel = yield* b.host.registry.held(TENANT_A, uuid)
      // Each let go of a holder notes whether the lock was free then.
      const atLetGo: Array<number> = []
      const removeHolder = channel.removeHolder.bind(channel)
      channel.removeHolder = () => {
        atLetGo.push(free(channel))
        return removeHolder()
      }
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      expect(atLetGo).toEqual([1])
      const appends = w.appends
      w.stall = Effect.sleep("25 seconds")
      const saying = yield* Effect.forkChild(b.host.say(TENANT_A, uuid, "stalled", null))
      yield* until(() => w.appends > appends)
      yield* TestClock.adjust(b.host.limits.lock)
      yield* settle
      // The deadline asked; the append cannot be cut: all is still held.
      expect({ done: saying.pollUnsafe() !== undefined, free: free(channel), holders: channel.holders }).toEqual({ done: false, free: 0, holders: 3 })
      yield* TestClock.adjust("5 seconds")
      // The append committed: the work ended with success, and its end
      // decides (lead, ec-y11ev, 2).
      const sent = yield* Fiber.join(saying)
      expect(sent.repeat).toBe(false)
      expect(events(file).find((row) => row.n === sent.accepted)?.type).toBe("accepted")
      expect({ free: free(channel), holders: channel.holders, atLetGo }).toEqual({ free: 1, holders: 2, atLetGo: [1, 1] })
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

test("a caller that is interrupted while its append stalls: the lock stays held until the append ends, and the next message then takes it", async () => {
  await run(() =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      const channel = channelOf(b, TENANT_A, uuid)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const appends = w.appends
      w.stall = Effect.sleep("5 seconds")
      const first = yield* Effect.forkChild(b.host.say(TENANT_A, uuid, "stalled", null))
      yield* until(() => w.appends > appends)
      const stopping = yield* Effect.forkChild(Fiber.interrupt(first))
      const next = yield* Effect.forkChild(b.host.say(TENANT_A, uuid, "next", null))
      yield* settle
      expect({ stopped: stopping.pollUnsafe() !== undefined, next: next.pollUnsafe() !== undefined, free: free(channel) }).toEqual({ stopped: false, next: false, free: 0 })
      yield* TestClock.adjust("5 seconds")
      yield* Fiber.join(stopping)
      expect(Exit.hasInterrupts(yield* Fiber.await(first))).toBe(true)
      const sent = yield* Fiber.join(next)
      expect(sent.repeat).toBe(false)
      expect({ free: free(channel), holders: channel.holders }).toEqual({ free: 1, holders: 1 })
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

test("after a failed write the chat is unloaded under the same lock, with a log line of the store's operation and no text; the next message loads it again", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const channel = channelOf(b, TENANT_A, uuid)
      w.fail = true
      const lines: Array<string> = []
      const error = yield* logged(Effect.flip(b.host.say(TENANT_A, uuid, "a private text", null)), lines)
      expect(error).toBeInstanceOf(StoreError)
      expect(channel.loaded).toBeUndefined()
      expect(free(channel)).toBe(1)
      expect(launches(file).map((row) => row.why)).toEqual(["exit"])
      expect(lines).toEqual(["Warn: a message in failed in the store's append"])
      const again = yield* b.host.say(TENANT_A, uuid, "again", null)
      expect(again.repeat).toBe(false)
      expect(launches(file).map((row) => row.why)).toEqual(["exit", null])
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

// A loop that a fault of the store stopped
// ----------------------------------------

const saidIn = (file: string) => rows<{ kind: string; text: string }>(file, "select kind, text from everchat_msg_read order by i").map((row) => `${row.kind} ${row.text}`)
const turnRows = (file: string) => rows<{ n: number; status: string }>(file, "select n, status from everchat_turn order by n").map((row) => `${row.n} ${row.status}`)
const asks = (w: World) => {
  const answer = w.answer
  const counter = { n: 0 }
  w.answer = (asked, n) => {
    counter.n += 1
    return answer(asked, n)
  }
  return counter
}
// `run`, with no line of the loops that the faults stop.
const quietly = <A, E>(body: (file: string) => Effect.Effect<A, E, Chats | Scope.Scope>) => run((file) => Effect.provide(body(file), Logger.layer([])))
// Moves the clock by a second at a time until `check` holds; the seconds.
const seconds = (check: () => boolean) =>
  Effect.gen(function*() {
    for (let k = 0; k < 400; k++) {
      yield* settle
      if (check()) return k
      yield* TestClock.adjust(1_000)
    }
    return yield* Effect.die(new Error("the case waited for a state that did not come"))
  })

// Moves the clock by `n` minutes, a minute at a time.
const minutes = (n: number) =>
  Effect.gen(function*() {
    for (let k = 0; k < n; k++) {
      yield* TestClock.adjust(60_000)
      yield* settle
    }
  })
const LONG = "Warn: a chat lost the results of 5 requests to the model in a row, as its store failed: from now on it is tried again only every 600 s, or at its next message"
const ENDED = "Error: a chat sent requests to the model in 20 tries that its store then cut: it is not loaded again before its next message"
// The lines of the loads again, of those that a case kept.
const ofTries = (lines: ReadonlyArray<string>) => lines.filter((line) => line.includes("a chat lost") || line.includes("a chat sent"))

for (const fault of ["read", "step"] as const) {
  test(`a turn whose ${fault === "read" ? "read of its items" : "write of the model's step"} fails: the host loads the chat again by itself, and the turn gives its one reply with no new message; the key gives repeat, before and after; a client that stayed gets each event once`, async () => {
    await quietly((file) =>
      Effect.gen(function*() {
        const w = world()
        w.faults[fault] = 1
        const b = yield* build(w)
        const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
        const channel = yield* b.host.registry.held(TENANT_A, uuid)
        const client = yield* channel.addClient(0)
        expect(yield* channel.join(client)).toBe(true)
        const sent = yield* b.host.say(TENANT_A, uuid, "hello", "key-1")
        yield* until(() => w.faults[fault] === 0 && channel.loaded === undefined && free(channel) === 1)
        expect(turnRows(file)).toEqual(["1 running"])
        expect(yield* seconds(() => events(file).some((row) => row.type === "end"))).toBe(1)
        expect(saidIn(file)).toEqual(["user hello", "asst A reply."])
        expect(turnRows(file)).toEqual(["1 done"])
        expect(yield* b.host.say(TENANT_A, uuid, "hello", "key-1")).toEqual({ ...sent, repeat: true })
        yield* b.host.say(TENANT_A, uuid, "again", "key-2")
        yield* loadedOf(b, TENANT_A, uuid).turns.idle
        yield* settle
        expect(saidIn(file)).toEqual(["user hello", "asst A reply.", "user again", "asst A reply."])
        expect(turnRows(file)).toEqual(["1 done", "2 done"])
        const got: Array<number> = []
        while (client.size.entries > 0) {
          const taken = yield* client.take
          const n = taken._tag === "Text" ? (JSON.parse(taken.text) as { n?: number }).n : undefined
          if (n !== undefined) got.push(n)
        }
        expect(got).toEqual(events(file).map((row) => row.n))
        yield* b.close
      })
    )
  })
}

test("a message while a loop that stopped is not loaded yet loads the chat at once: the turn that was cut gives its reply, then the message has its own turn and its own reply, with one request to the model for each; the host's own load then does nothing", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const got: Array<string> = []
      const w = world({
        answer: (asked, n) => {
          // The message that the turn is for, as the request names it.
          got.push(/the user's new message:\\n\\n([^"]*)"/.exec(JSON.stringify(asked.items))?.[1] ?? "none")
          return says(asked, `Reply ${n}.`)
        }
      })
      w.faults.read = 1
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "one", "key-1")
      const channel = channelOf(b, TENANT_A, uuid)
      yield* until(() => channel.loaded === undefined && free(channel) === 1)
      yield* b.host.say(TENANT_A, uuid, "two", "key-2")
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const before = { texts: saidIn(file), launches: launches(file).length }
      expect(before.texts).toEqual(["user one", "asst Reply 1.", "user two", "asst Reply 2."])
      expect(got).toEqual(["one", "two"])
      expect(turnRows(file)).toEqual(["1 done", "2 done"])
      for (let k = 0; k < 3; k++) {
        yield* TestClock.adjust(1_000)
        yield* settle
      }
      expect({ texts: saidIn(file), launches: launches(file).length }).toEqual(before)
      expect(got.length).toBe(2)
      expect(channel.holders).toBe(1)
      yield* b.close
    })
  )
})

test("a message in whose write fails while a turn runs: the turn that its unload cut goes on by itself, and the message is not in the log until it is sent again", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const started = yield* Deferred.make<void>()
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () => Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
      })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "one", "key-1")
      yield* Deferred.await(started)
      w.fail = true
      expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "two", "key-2"))).toBeInstanceOf(StoreError)
      yield* seconds(() => events(file).some((row) => row.type === "end"))
      expect(turnRows(file)).toEqual(["1 done"])
      expect(saidIn(file).filter((text) => !text.startsWith("tool") && !text.startsWith("echo"))).toEqual(["user one", "asst Done."])
      yield* b.close
    })
  )
})

test("the store away for 100 s after the fault: the host tries again with longer pauses, 30 s at the most, until it answers, and the turn goes on", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      w.faults.open = 0
      yield* b.host.say(TENANT_A, uuid, "hello", null)
      w.faults.open = 7
      // 1 + 2 + 4 + 8 + 16 + 30 + 30 s of tries that fail, then 30 s more.
      expect(yield* seconds(() => events(file).some((row) => row.type === "end"))).toBe(121)
      expect(w.opens).toBe(9)
      expect(saidIn(file)).toEqual(["user hello", "asst A reply."])
      yield* b.close
    })
  )
})

test("the write of the model's step fails each time: 5 requests in a row, then one every 10 minutes, with one line; the reply comes by itself once the store is well", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1_000
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", null), lines)
      // 1 + 2 + 4 + 8 s.
      expect(yield* seconds(() => w.sent.length === 5)).toBe(15)
      yield* minutes(9)
      expect(w.sent.length).toBe(5)
      yield* minutes(1)
      expect(w.sent.length).toBe(6)
      yield* minutes(9)
      expect({ sent: w.sent.length, turns: turnRows(file), lines: ofTries(lines) }).toEqual({ sent: 6, turns: ["1 running"], lines: [LONG] })
      w.faults.step = 0
      yield* minutes(1)
      expect({ sent: w.sent.length, said: saidIn(file), turns: turnRows(file) }).toEqual({ sent: 7, said: ["user hello", "asst A reply."], turns: ["1 done"] })
      yield* b.close
    })
  )
})

test("20 tries of a turn that sent a request end it, with one line: then no refused message and no repeat costs a request or keeps a place, however late; an accepted message makes the turn go on, one reply each", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1_000
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", "key-0"), lines)
      yield* seconds(() => w.sent.length === 5)
      yield* minutes(300)
      expect({ sent: w.sent.length, holds: b.host.registry.find(TENANT_A, uuid), lines: ofTries(lines) }).toEqual({ sent: 20, holds: undefined, lines: [LONG, ENDED] })
      const nothing = Effect.gen(function*() {
        yield* TestClock.adjust(601_000)
        yield* settle
        expect({ sent: w.sent.length, holds: b.host.registry.find(TENANT_A, uuid), lines: ofTries(lines) }).toEqual({ sent: 20, holds: undefined, lines: [LONG, ENDED] })
      })
      for (let k = 0; k < 6; k++) {
        w.fail = true
        expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", "key-1"))).toBeInstanceOf(StoreError)
        yield* nothing
      }
      // A repeat: its load is unloaded at once, with no time passed.
      expect((yield* b.host.say(TENANT_A, uuid, "hello", "key-0")).repeat).toBe(true)
      yield* until(() => b.host.registry.find(TENANT_A, uuid) === undefined)
      yield* nothing
      w.faults.step = 0
      expect((yield* b.host.say(TENANT_A, uuid, "again", "key-1")).repeat).toBe(false)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      expect({ sent: w.sent.length, said: saidIn(file), turns: turnRows(file) }).toEqual({
        sent: 22,
        said: ["user hello", "user again", "asst A reply.", "asst A reply."],
        // The turn takes the message in after the step that waited.
        turns: ["1 done"]
      })
      yield* b.close
    })
  )
}, 20_000)

test("a message whose write is refused, sent 20 times with one key while the cut turn's requests are lost: the sends add no request and change no pause; once the store is well, the message and the turn go on", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world({ slow: () => Effect.sleep(300) })
      w.faults.step = 1_000
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", "key-0")
      yield* settle
      // One send each second, each refused; then one each minute.
      const refused = (count: number, pause: number) =>
        Effect.gen(function*() {
          for (let k = 0; k < count; k++) {
            w.fail = true
            expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "two", "key-1"))).toBeInstanceOf(StoreError)
            yield* settle
            for (let part = 0; part < 4; part++) {
              yield* TestClock.adjust(pause / 4)
              yield* settle
            }
          }
        })
      yield* refused(20, 1_000)
      const sent = w.sent.length
      expect(sent).toBe(5)
      yield* refused(9, 60_000)
      expect(w.sent.length).toBe(5)
      // The 10 minutes ran on under the sends: the sixth comes in time.
      w.fail = false
      yield* minutes(2)
      expect(w.sent.length).toBe(6)
      w.faults.step = 0
      yield* b.host.say(TENANT_A, uuid, "two", "key-1")
      yield* seconds(() => w.sent.length >= 8 && turnRows(file).every((row) => row.endsWith("done")))
      expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 8, said: ["user hello", "user two", "asst A reply.", "asst A reply."] })
      yield* b.close
    })
  )
}, 20_000)

test("a message with a key that the chat has, during the long pause: `repeat`, no request before the pause has passed, then the reply", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 5
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", "key-0")
      yield* seconds(() => w.sent.length === 5)
      expect((yield* b.host.say(TENANT_A, uuid, "hello", "key-0")).repeat).toBe(true)
      yield* minutes(9)
      expect(w.sent.length).toBe(5)
      yield* minutes(1)
      expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 6, said: ["user hello", "asst A reply."] })
      yield* b.close
    })
  )
})

// A chat at the end of its 20 tries: its turn of the message "hello" (the key
// `key-0`) still runs, the write of each step fails, and nobody holds it.
const atCeiling = (b: Built, w: World) =>
  Effect.gen(function*() {
    w.faults.step = 1_000
    const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
    yield* b.host.say(TENANT_A, uuid, "hello", "key-0")
    yield* toCeiling(b, w, uuid, 20)
    return uuid
  })
// Loses requests until `sent` were sent in all, the last of 20 in a row.
const toCeiling = (b: Built, w: World, uuid: string, sent: number) =>
  Effect.gen(function*() {
    yield* seconds(() => w.sent.length === sent - 15)
    for (let k = 0; k < 17; k++) {
      yield* TestClock.adjust(600_000)
      yield* settle
    }
    expect({ sent: w.sent.length, holds: b.host.registry.find(TENANT_A, uuid) }).toEqual({ sent, holds: undefined })
  })
const quiet = (b: Built, w: World, uuid: string) =>
  Effect.gen(function*() {
    const sent = w.sent.length
    for (let k = 0; k < 6; k++) {
      yield* TestClock.adjust(601_000)
      yield* settle
    }
    expect({ sent: w.sent.length, holds: b.host.registry.find(TENANT_A, uuid) }).toEqual({ sent, holds: undefined })
  })
const allDone = (file: string) => turnRows(file).every((row) => row.endsWith("done"))

for (const key of ["key-1", null]) {
  test(`after the 20 tries, a message ${key === null ? "with no key" : "with a key"} whose commit passed but was reported as failed, and that nobody sends again: the host asks the store, also while that is away at first, and the turn goes on, one reply for each message`, async () => {
    await quietly((file) =>
      Effect.gen(function*() {
        const w = world()
        const b = yield* build(w)
        const uuid = yield* atCeiling(b, w)
        w.faults.step = 0
        w.unsaid = true
        expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", key))).toBeInstanceOf(StoreError)
        w.faults.open = 4
        // 1 + 2 + 4 + 8 s of checks that fail, then 16 s.
        expect(yield* seconds(() => allDone(file))).toBe(31)
        expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 22, said: ["user hello", "user again", "asst A reply.", "asst A reply."] })
        yield* b.close
      })
    )
  })
}

test("after the 20 tries, a message whose commit passed but was reported as failed, sent again at once: `repeat`, and the turn and the message get their replies with no new message", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* atCeiling(b, w)
      w.faults.step = 0
      w.unsaid = true
      expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", "key-1"))).toBeInstanceOf(StoreError)
      expect(saidIn(file)).toEqual(["user hello", "user again"])
      expect((yield* b.host.say(TENANT_A, uuid, "again", "key-1")).repeat).toBe(true)
      yield* until(() => allDone(file))
      expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 22, said: ["user hello", "user again", "asst A reply.", "asst A reply."] })
      yield* b.close
    })
  )
})

test("in the pause of 10 minutes, a message with no key whose commit passed but was reported as failed: the count begins again and the turn goes on, in seconds", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 5
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", null)
      yield* seconds(() => w.sent.length === 5)
      yield* settle
      w.unsaid = true
      expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", null))).toBeInstanceOf(StoreError)
      expect(yield* seconds(() => allDone(file))).toBe(1)
      expect({ sent: w.sent.length, said: saidIn(file).slice(0, 2) }).toEqual({ sent: 7, said: ["user hello", "user again"] })
      yield* b.close
    })
  )
})

// Message A was accepted before B, so the count that B began has A in it: A
// had its 20 tries too. Its key again is no news, and a new message is.
test("a message A whose commit was reported as failed begins the 20 tries again, and so does B, accepted after it; when those are lost, neither A nor B sent again costs a request once the store is well, and a new message C brings every reply", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* atCeiling(b, w)
      w.unsaid = true
      expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "message A", "key-a"))).toBeInstanceOf(StoreError)
      // The check, then a lost request of A's own tries.
      yield* seconds(() => w.sent.length === 21)
      yield* settle
      expect((yield* b.host.say(TENANT_A, uuid, "message B", "key-b")).repeat).toBe(false)
      yield* until(() => w.sent.length === 22)
      yield* toCeiling(b, w, uuid, 41)
      w.faults.step = 0
      for (const [text, key] of [["message A", "key-a"], ["message B", "key-b"]] as const) {
        expect((yield* b.host.say(TENANT_A, uuid, text, key)).repeat).toBe(true)
        yield* until(() => b.host.registry.find(TENANT_A, uuid) === undefined)
        yield* quiet(b, w, uuid)
      }
      yield* b.host.say(TENANT_A, uuid, "message C", "key-c")
      yield* until(() => allDone(file))
      expect(saidIn(file)).toEqual(["user hello", "user message A", "user message B", "user message C", "asst A reply.", "asst A reply."])
      expect(w.sent.length).toBe(43)
      yield* b.close
    })
  )
})

test("after the 20 tries, 60 messages with new keys, each refused: no request, one check at a time that ends, and the host keeps none of the keys", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* atCeiling(b, w)
      const opens = w.opens
      const mark = "refused" + crypto.randomUUID().replaceAll("-", "")
      for (let k = 0; k < 60; k++) {
        w.fail = true
        expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", `${mark}-${k}`))).toBeInstanceOf(StoreError)
        yield* settle
        if (k % 2 === 1) yield* TestClock.adjust(2_000)
      }
      yield* quiet(b, w, uuid)
      // A load for each message, and at most one check for each.
      expect(w.opens - opens).toBeLessThanOrEqual(120)
      expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 20, said: ["user hello"] })
      // What the process still holds, by a snapshot of its heap: some of the
      // last keys may be in a frame that ended.
      Bun.gc(true)
      const kept = new Set(Bun.generateHeapSnapshot("v8").match(new RegExp(`${mark}-[0-9]+`, "g")) ?? [])
      expect(kept.size).toBeLessThan(10)
      yield* b.close
    })
  )
})

test("a check that the store does not answer keeps no place of `loaded` and asks at most every 30 s; it ends with the chat's deletion, and with the host", async () => {
  for (const end of ["deletion", "host"] as const) {
    await quietly((file) =>
      Effect.gen(function*() {
        const w = world()
        const b = yield* build(w, { limits: { loaded: 1 } })
        const uuid = yield* atCeiling(b, w)
        w.fail = true
        expect(yield* Effect.flip(b.host.say(TENANT_A, uuid, "again", null))).toBeInstanceOf(StoreError)
        w.refuses = (chat) => chat === uuid
        const opens = w.opens
        yield* minutes(10)
        const asked = w.opens - opens
        expect(asked).toBeGreaterThanOrEqual(15)
        expect(asked).toBeLessThanOrEqual(25)
        // The one place is free for another tenant's chat.
        const other = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
        w.faults.step = 0
        yield* b.host.say(TENANT_B, other, "a message of B", null)
        yield* loadedOf(b, TENANT_B, other).turns.idle
        if (end === "deletion") {
          w.refuses = () => false
          const db = new Database(file)
          db.run("pragma foreign_keys = on")
          db.run("delete from everchat_tenant where id = ?", [Buffer.from(TENANT_A.replaceAll("-", ""), "hex")])
          db.close()
          yield* minutes(10)
          expect(b.host.registry.find(TENANT_A, uuid)).toBeUndefined()
        } else yield* b.close
        const last = w.opens
        yield* minutes(10)
        expect(w.opens).toBe(last)
        expect(w.sent.length).toBe(21)
        yield* b.close
      })
    )
  }
})

test("five lost requests, then a repeat of the key each 40 s, each with a read that fails before any request: the 10 minutes stay whole", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1_000
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", "key-0")
      yield* seconds(() => w.sent.length === 5)
      yield* settle
      // 14 × 40 s, then 39 s: a second before the end of the pause.
      for (let k = 0; k < 14; k++) {
        w.faults.read = 1
        yield* Effect.exit(b.host.say(TENANT_A, uuid, "hello", "key-0"))
        yield* until(() => w.faults.read === 0)
        for (let part = 0; part < 4; part++) {
          yield* settle
          yield* TestClock.adjust(10_000)
        }
        yield* settle
        expect(w.sent.length).toBe(5)
      }
      yield* TestClock.adjust(39_000)
      yield* settle
      expect(w.sent.length).toBe(5)
      w.faults.step = 0
      yield* TestClock.adjust(1_000)
      yield* seconds(() => doneTurns(file) === 1)
      expect(w.sent.length).toBe(6)
      yield* b.close
    })
  )
}, 20_000)

test("a message that is accepted begins the count of 20 and the pauses again: 18 requests lost, the message, 5 lost more, and the turn still gets its reply by itself", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1_000
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", null), lines)
      yield* seconds(() => w.sent.length === 5)
      yield* minutes(130)
      expect(w.sent.length).toBe(18)
      yield* logged(b.host.say(TENANT_A, uuid, "two", null), lines)
      // At once, then after 1 + 2 + 4 + 8 s.
      expect(yield* seconds(() => w.sent.length === 23)).toBe(15)
      yield* minutes(9)
      expect({ sent: w.sent.length, lines: ofTries(lines) }).toEqual({ sent: 23, lines: [LONG, LONG] })
      w.faults.step = 0
      yield* minutes(2)
      expect(turnRows(file).filter((row) => !row.endsWith("done"))).toEqual([])
      expect(saidIn(file).at(-1)).toBe("asst A reply.")
      yield* b.close
    })
  )
}, 20_000)

test("a cut turn that stops while its load still reads the events, for longer than the rest of the start's chats: the stop is seen, and the turn gives its one reply with no new message", async () => {
  for (const wait of [1_000, 3_000]) {
    await quietly((file) =>
      Effect.gen(function*() {
        yield* cutTurns(1)
        const w = world({ reading: Effect.sleep(wait) })
        w.faults.read = 1
        const b = yield* build(w)
        yield* seconds(() => doneTurns(file) === 1)
        expect({ sent: w.sent.length, opens: w.opens, faults: w.faults.read }).toEqual({ sent: 1, opens: 2, faults: 0 })
        yield* b.close
      })
    )
  }
})

// A chat with a long reply, whose compaction waits at the vendor for `gate`,
// and a second message in its log, whose turn waits for that compaction.
const compacting = (file: string, lines: Array<string>, over: Partial<World> = {}) =>
  Effect.gen(function*() {
    const gate = Deferred.makeUnsafe<void>()
    const w = world({
      compacts: true,
      answer: (asked, n) => says(asked, n === 1 ? "A long reply. ".repeat(200) : asked.pick.model === "compactor" ? "a summary" : "A reply."),
      slow: (asked) => (asked.pick.model === "compactor" ? Deferred.await(gate) : Effect.void),
      ...over
    })
    const b = yield* build(w)
    const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
    yield* logged(b.host.say(TENANT_A, uuid, "one", null), lines)
    yield* until(() => w.sent.includes("compactor") && doneTurns(file) === 1)
    yield* logged(b.host.say(TENANT_A, uuid, "two", null), lines)
    expect(w.sent).toEqual([PICK.model, "compactor"])
    return { w, b, gate }
  })

test("the write of a compaction fails each time: its paid requests count as a turn's do, 5 in a row, then one every 10 minutes; the message that waits for it gets its one reply by itself once the store is well", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const { w, b, gate } = yield* compacting(file, lines)
      w.faults.node = 1_000
      yield* Deferred.succeed(gate, undefined)
      expect(yield* seconds(() => w.sent.length === 6)).toBe(15)
      yield* minutes(9)
      expect(w.sent.length).toBe(6)
      yield* minutes(10)
      expect({ sent: w.sent.length, lines: ofTries(lines), turns: turnRows(file) }).toEqual({ sent: 7, lines: [LONG], turns: ["1 done", "2 running"] })
      w.faults.node = 0
      yield* minutes(1)
      expect(turnRows(file)).toEqual(["1 done", "2 done"])
      expect(w.sent).toEqual([PICK.model, ...Array.from({ length: 7 }, () => "compactor"), PICK.model])
      expect(saidIn(file).at(-1)).toBe("asst A reply.")
      yield* b.close
    })
  )
})

test("a compaction that was written sets the count back: 4 lost compactions, one that is kept, 4 lost requests of the turn, and the turn gives its reply with no long pause", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const lines: Array<string> = []
      const { w, b, gate } = yield* compacting(file, lines)
      w.faults.node = 4
      w.faults.step = 4
      yield* Deferred.succeed(gate, undefined)
      expect(yield* seconds(() => doneTurns(file) === 2)).toBe(30)
      expect(w.sent).toEqual([PICK.model, ...Array.from({ length: 5 }, () => "compactor"), ...Array.from({ length: 5 }, () => PICK.model)])
      expect(ofTries(lines)).toEqual([])
      yield* b.close
    })
  )
})

test("a slow vendor, and a read of the events that fails in the load: no request goes to the model before a load is whole, then one, and the turn gives its one reply", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world({ slow: () => Effect.sleep(5_000) })
      w.faults.read = 1
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", null)
      yield* until(() => w.faults.read === 0)
      w.faults.after = 6
      yield* seconds(() => w.faults.after === 0)
      expect(w.sent.length).toBe(0)
      yield* seconds(() => events(file).some((row) => row.type === "end"))
      expect({ sent: w.sent.length, said: saidIn(file) }).toEqual({ sent: 1, said: ["user hello", "asst A reply."] })
      yield* b.close
    })
  )
})

// No request was sent, so no try costs anything.
test("the store busy at 12 tries of a turn in a row, before any request: the host goes on with its pauses, 30 s at the most, and the turn gives its one reply for one request, with no new message", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world({ error: locked })
      const asked = asks(w)
      w.faults.read = 12
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", null), lines)
      // 1 + 2 + 4 + 8 + 16 s, then 7 pauses of 30 s.
      expect(yield* seconds(() => events(file).some((row) => row.type === "end"))).toBe(241)
      expect({ asked: asked.n, said: saidIn(file), turns: turnRows(file) }).toEqual({ asked: 1, said: ["user hello", "asst A reply."], turns: ["1 done"] })
      expect(ofTries(lines)).toEqual([])
      yield* b.close
    })
  )
}, 20_000)

test("a fault that is no passing one, before any request: the host goes on with its pauses, asks the model nothing, and the turn gives its reply once the fault is gone, with no new message", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world({ error: (op) => new StoreError({ op, cause: new Error("a refused statement") }) })
      w.faults.read = 9
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", null), lines)
      // 1 + 2 + 4 + 8 + 16 s, then 4 pauses of 30 s.
      expect(yield* seconds(() => events(file).some((row) => row.type === "end"))).toBe(151)
      expect({ sent: w.sent.length, said: saidIn(file), lines: ofTries(lines) }).toEqual({ sent: 1, said: ["user hello", "asst A reply."], lines: [] })
      yield* b.close
    })
  )
}, 20_000)

test("a step that was written sets the count back: 4 lost requests, a step, 4 more, and the turn gives its reply", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w: World = world({
        answer: (asked, n) => (n === 5 ? runs(asked, "call_1", "return 1 + 1") : says(asked, "Done.")),
        run: () =>
          Effect.sync(() => {
            w.faults.step = 4
            return { output: "2", failed: false }
          })
      })
      const asked = asks(w)
      w.faults.step = 4
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", null)
      // 1 + 2 + 4 + 8 s to the step, then the same again: no long pause.
      expect(yield* seconds(() => events(file).some((row) => row.type === "end"))).toBe(30)
      expect({ asked: asked.n, turns: turnRows(file), last: saidIn(file).at(-1) }).toEqual({ asked: 10, turns: ["1 done"], last: "asst Done." })
      yield* b.close
    })
  )
})

test("a turn that writes a step at each load and is stopped after it: the host ends it after 20 loads, with one line, so a turn never asks the model for ever", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w: World = world({
        answer: (asked, n) => runs(asked, `call_${n}`, "return 1 + 1"),
        run: () =>
          Effect.sync(() => {
            w.faults.waiting = 1
            return { output: "2", failed: false }
          })
      })
      const asked = asks(w)
      const lines: Array<string> = []
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* logged(b.host.say(TENANT_A, uuid, "hello", null), lines)
      yield* seconds(() => asked.n === 20)
      for (let k = 0; k < 5; k++) {
        yield* TestClock.adjust(60_000)
        yield* settle
      }
      expect({ asked: asked.n, turns: turnRows(file) }).toEqual({ asked: 20, turns: ["1 running"] })
      expect(ofTries(lines)).toEqual([ENDED])
      yield* b.close
    })
  )
})

test("the layer's end while a chat waits to be loaded again: it ends, with no load after it and no hold", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const w = world()
      w.faults.step = 1
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "hello", null)
      const channel = channelOf(b, TENANT_A, uuid)
      yield* until(() => channel.loaded === undefined && free(channel) === 1)
      expect(channel.holders).toBe(1)
      yield* b.close
      yield* TestClock.adjust(60_000)
      yield* settle
      expect({ opens: w.opens, holders: channel.holders, turns: turnRows(file) }).toEqual({ opens: 1, holders: 0, turns: ["1 running"] })
    })
  )
})

// The turns that the last process left
// ------------------------------------

// A host that ends while a turn of each of `count` new chats is in flight:
// each turn's program never ends. The chats' UUIDs.
const cutTurns = (count: number) =>
  Effect.gen(function*() {
    let started = 0
    const b = yield* build(world({
      answer: (asked) => runs(asked, "call_1", "slow()"),
      run: () => Effect.andThen(Effect.sync(() => (started += 1)), Effect.never)
    }))
    const uuids: Array<string> = []
    for (let k = 0; k < count; k++) {
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, `hello ${k}`, null)
      uuids.push(uuid)
    }
    yield* until(() => started === count)
    yield* b.close
    return uuids
  })
const doneTurns = (file: string) => rows<{ n: number }>(file, "select count(*) as n from everchat_turn where status = 'done'")[0]!.n
const change = (file: string, statement: string) => {
  const db = new Database(file)
  db.run(statement)
  db.close()
}

test("the host's start goes on with each turn that the last process cut, with no message: one reply each; a chat whose turns ended is not loaded, and a third host finds nothing", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const first = yield* build(world())
      const over = yield* first.real.make(TENANT_B, crypto.randomUUID(), PICK)
      yield* first.host.say(TENANT_B, over, "an old message", null)
      yield* loadedOf(first, TENANT_B, over).turns.idle
      yield* first.close
      yield* cutTurns(3)
      expect(turnRows(file)).toEqual(["1 done", "1 running", "1 running", "1 running"])
      const w = world()
      const asked = asks(w)
      const b = yield* build(w)
      yield* until(() => doneTurns(file) === 4)
      expect({ opens: w.opens, asked: asked.n, replies: saidIn(file).filter((text) => text === "asst A reply.").length }).toEqual({ opens: 3, asked: 3, replies: 4 })
      yield* b.close
      const last = world()
      const third = yield* build(last)
      yield* TestClock.adjust(60_000)
      yield* settle
      expect(last.opens).toBe(0)
      yield* third.close
    })
  )
})

// A world whose turns' programs wait for `gate`; `started` counts them. Each
// turn runs one program, then ends.
const heldWorld = (over: Partial<World> = {}) => {
  const gate = Deferred.makeUnsafe<void>()
  const held = { gate, started: 0 }
  const w = world({
    answer: (asked, n) => (JSON.stringify(asked.items.at(-1)).includes("held:") ? says(asked, "Done.") : runs(asked, `again_${n}`, "slow()")),
    run: () => Effect.andThen(Effect.sync(() => (held.started += 1)), Effect.as(Deferred.await(gate), { output: "held: 2", failed: false })),
    ...over
  })
  return { w, held }
}

test("the host's start takes half of the places of `loaded` at the most: a message in for another chat finds a place, and the other cut chats go on as those end", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      yield* cutTurns(9)
      const { w, held } = heldWorld()
      const b = yield* build(w, { limits: { loaded: 12 } })
      yield* until(() => held.started === 6)
      yield* seconds(() => true)
      expect(w.opens).toBe(6)
      const uuid = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_B, uuid, "one of now", null)
      yield* until(() => held.started === 7)
      yield* Deferred.succeed(held.gate, undefined)
      // The other three start when the first end: seconds, not the 6 minutes.
      expect(yield* seconds(() => doneTurns(file) === 10)).toBeLessThan(6)
      expect(w.opens).toBe(10)
      yield* b.close
    })
  )
})

test("3 cut chats with `loaded` 4 and two chats that messages keep busy: every cut turn ends, for the busy ones do not count against the start's places", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      yield* cutTurns(3)
      const gate = Deferred.makeUnsafe<void>()
      let busy = 0
      const w = world({
        answer: (asked, n) => (JSON.stringify(asked.items).includes("a long work") ? runs(asked, `busy_${n}`, "slow()") : says(asked, "Done.")),
        run: () => Effect.andThen(Effect.sync(() => (busy += 1)), Effect.as(Deferred.await(gate), { output: "2", failed: false }))
      })
      // The start's first tries fail, so that the two messages come first.
      w.faults.open = 2
      const b = yield* build(w, { limits: { loaded: 4 } })
      yield* until(() => w.faults.open === 0)
      for (let k = 0; k < 2; k++) {
        const uuid = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
        yield* b.host.say(TENANT_B, uuid, "a long work", null)
      }
      yield* until(() => busy === 2)
      expect(yield* seconds(() => doneTurns(file) === 3)).toBeLessThan(15)
      expect(turnRows(file).filter((row) => row.endsWith("running")).length).toBe(2)
      yield* b.close
    })
  )
})

test("9 cut chats, each of whose first load fails, and `loaded` 8: the chats that wait for another try stay in the start's half, so another tenant's message is served; then every cut turn ends", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const failing = new Set(yield* cutTurns(9))
      const { w, held } = heldWorld({ refuses: (chat) => failing.delete(chat) })
      const b = yield* build(w, { limits: { loaded: 8 } })
      yield* seconds(() => held.started === 4)
      for (let k = 0; k < 40; k++) {
        yield* TestClock.adjust(1_000)
        yield* settle
      }
      // Four at work, of which each failed once: no other was tried.
      expect({ started: held.started, opens: w.opens, untried: failing.size }).toEqual({ started: 4, opens: 8, untried: 5 })
      const uuid = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_B, uuid, "one of now", null)
      yield* until(() => held.started === 5)
      yield* Deferred.succeed(held.gate, undefined)
      yield* seconds(() => doneTurns(file) === 10)
      expect(w.opens).toBe(19)
      yield* b.close
    })
  )
})

test("a chat of the start that cannot load gives its place to the others after 5 tries, and is tried on, also after a message for it failed; its turn ends once it loads, with no new message", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      yield* cutTurns(2)
      let bad: string | undefined
      let refusing = true
      const w = world({
        refuses: (chat) => {
          bad ??= chat
          return refusing && chat === bad
        }
      })
      const b = yield* build(w, { limits: { loaded: 2 } })
      // 1 + 2 + 4 + 8 + 16 s: the start has one place.
      const other = yield* seconds(() => doneTurns(file) === 1)
      expect(other).toBeGreaterThanOrEqual(15)
      expect(other).toBeLessThanOrEqual(31)
      expect(yield* Effect.flip(b.host.say(TENANT_A, bad!, "again", null))).toBeInstanceOf(StoreError)
      refusing = false
      expect(yield* seconds(() => doneTurns(file) === 2)).toBeLessThanOrEqual(31)
      yield* b.close
    })
  )
})

test("a message for a chat of the start has it from then on: the start's place is free while that turn still runs, and the chat stays loaded for the 6 minutes; a chat that no message came for is unloaded after 2 s", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const uuids = yield* cutTurns(2)
      const { w, held } = heldWorld()
      const b = yield* build(w, { limits: { loaded: 3 } })
      const loaded = (uuid: string) => b.host.registry.find(TENANT_A, uuid)?.loaded !== undefined
      yield* until(() => held.started === 1)
      const [mine, other] = loaded(uuids[0]!) ? [uuids[0]!, uuids[1]!] : [uuids[1]!, uuids[0]!]
      yield* seconds(() => true)
      expect({ started: held.started, other: loaded(other) }).toEqual({ started: 1, other: false })
      yield* b.host.say(TENANT_A, mine, "again", null)
      yield* until(() => held.started === 2)
      expect({ mine: loaded(mine), other: loaded(other) }).toEqual({ mine: true, other: true })
      yield* Deferred.succeed(held.gate, undefined)
      yield* until(() => rows(file, "select n from everchat_turn where status = 'running'").length === 0)
      yield* seconds(() => !loaded(other))
      yield* minutes(5)
      expect(loaded(mine)).toBe(true)
      yield* minutes(2)
      expect(loaded(mine)).toBe(false)
      yield* b.close
    })
  )
})

test("the store away at the host's start: it asks again with the pauses until the store answers, and the turn goes on; a fault that cannot pass is one line, and the next message loads the chat", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      yield* cutTurns(1)
      const w = world()
      w.faults.running = 3
      const b = yield* build(w)
      // 1 + 2 + 4 s.
      expect(yield* seconds(() => doneTurns(file) === 1)).toBe(7)
      yield* b.close
      const [uuid] = yield* cutTurns(1)
      const refused = world({ error: (op) => new StoreError({ op, cause: new Error("a refused statement") }) })
      refused.faults.running = 1
      const lines: Array<string> = []
      const last = yield* logged(build(refused), lines)
      yield* TestClock.adjust(60_000)
      yield* settle
      expect({ opens: refused.opens, lines }).toEqual({
        opens: 0,
        lines: ["Error: the turns that the last process left could not be read (the store's running): each goes on with its chat's next message"]
      })
      yield* last.host.say(TENANT_A, uuid!, "again", null)
      yield* loadedOf(last, TENANT_A, uuid!).turns.idle
      expect(rows(file, "select n from everchat_turn where status <> 'done'")).toEqual([])
      yield* last.close
    })
  )
})

// What a turn that ends the process does: a launch that no end closed.
test("a turn that ran in 5 crashes since it began is not loaded at the host's start, with one line: the starts and the paid requests end; one of 4 crashes is; the next message makes the first go on", async () => {
  await quietly((file) =>
    Effect.gen(function*() {
      const [often, other] = yield* cutTurns(2)
      // Four starts more, each of which cuts the turns again.
      for (let k = 0; k < 4; k++) {
        let started = 0
        const w = world({ answer: (asked) => runs(asked, `call_${k + 2}`, "slow()"), run: () => Effect.andThen(Effect.sync(() => (started += 1)), Effect.never) })
        const b = yield* build(w)
        yield* until(() => started === 2)
        yield* b.close
      }
      // Each launch crashed, but one of the second chat.
      const ofChat = (uuid: string) => `chat = (select id from everchat_chat where uuid = X'${uuid.replaceAll("-", "")}')`
      change(file, `update everchat_launch set why = 'crash' where not (${ofChat(other!)} and n = 3)`)
      const w = world()
      const lines: Array<string> = []
      const b = yield* logged(build(w), lines)
      yield* until(() => doneTurns(file) === 1)
      yield* TestClock.adjust(60_000)
      yield* settle
      expect({ opens: w.opens, lines: lines.filter((line) => line.startsWith("Error")) }).toEqual({ opens: 1, lines: ["Error: 1 of the chats has a turn that ran in 5 crashes or more: not loaded before its next message"] })
      expect(rows(file, `select status from everchat_turn where ${ofChat(often!)}`)).toEqual([{ status: "running" }])
      yield* b.host.say(TENANT_A, often!, "again", null)
      yield* loadedOf(b, TENANT_A, often!).turns.idle
      expect(rows(file, "select n from everchat_turn where status <> 'done'")).toEqual([])
      yield* b.close
    })
  )
})

// An administrator deletes a chat with its tenant (SQLite lets a chat go
// only so), by a connection of its own, while the host has the chat loaded.
test("a chat deleted while it is loaded, its turn in flight: the next message gives NoChat, as for a chat that was never there, unloads it, and writes no row; another tenant's chat goes on", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const held = yield* Deferred.make<void>()
      const b = yield* build({ ...w, run: () => Effect.as(Deferred.await(held), { output: "2", failed: false }), answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "return 1 + 1") : says(asked, "A reply.")) })
      const gone = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const kept = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, gone, "start a program", null)
      yield* until(() => rows<{ n: number }>(file, "select count(*) as n from everchat_call")[0]!.n === 1)
      const channel = channelOf(b, TENANT_A, gone)
      const db = new Database(file)
      db.run("pragma foreign_keys = on")
      db.run("delete from everchat_tenant where id = ?", [Buffer.from(TENANT_A.replaceAll("-", ""), "hex")])
      db.close()
      const lines: Array<string> = []
      expect(yield* logged(Effect.flip(b.host.say(TENANT_A, gone, "a private text", null)), lines)).toBeInstanceOf(NoChat)
      expect(lines.filter((line) => line.includes("a message in"))).toEqual(["Warn: a message in failed in the store's append"])
      expect(channel.loaded).toBeUndefined()
      expect(free(channel)).toBe(1)
      // The same answer from a chat that is not loaded.
      expect(yield* Effect.flip(b.host.say(TENANT_A, gone, "again", null))).toBeInstanceOf(NoChat)
      yield* b.host.say(TENANT_B, kept, "a message of B", null)
      yield* loadedOf(b, TENANT_B, kept).turns.idle
      // The load by itself finds no chat, and tries no more.
      const opens = w.opens
      for (let k = 0; k < 5; k++) {
        yield* TestClock.adjust(60_000)
        yield* settle
      }
      expect(w.opens).toBeLessThanOrEqual(opens + 1)
      expect(b.host.registry.find(TENANT_A, gone)).toBeUndefined()
      yield* b.close
      expect(launches(file).map((row) => row.why)).toEqual(["exit"])
      expect(rows(file, "select text from everchat_msg order by i")).toEqual([{ text: "a message of B" }, { text: "A reply." }])
    })
  )
})

test("a turn that started goes on after its caller was interrupted", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const release = yield* Deferred.make<void>()
      const started = yield* Deferred.make<void>()
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () => Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(release), { output: "2", failed: false }))
      })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const caller = yield* Effect.forkChild(Effect.andThen(b.host.say(TENANT_A, uuid, "do the slow thing", null), Effect.never))
      yield* Deferred.await(started)
      yield* Fiber.interrupt(caller)
      const chat = loadedOf(b, TENANT_A, uuid)
      expect(yield* chat.turns.busy).toBe(true)
      yield* Deferred.succeed(release, undefined)
      yield* chat.turns.idle
      expect(rows<{ status: string }>(file, "select status from everchat_turn")).toEqual([{ status: "done" }])
      yield* b.close
    })
  )
})

test("a log that commits after lock gives Sent with its numbers, and the same key again gives them with repeat true", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const channel = channelOf(b, TENANT_A, uuid)
      const appends = w.appends
      w.stall = Effect.sleep(b.host.limits.lock + 5_000)
      const saying = yield* Effect.forkChild(b.host.say(TENANT_A, uuid, "late", "key-late"))
      yield* until(() => w.appends > appends)
      yield* TestClock.adjust(b.host.limits.lock)
      yield* settle
      expect(saying.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(5_000)
      const sent = yield* Fiber.join(saying)
      expect({ repeat: sent.repeat, pages: sent.messages.map((m) => m.text) }).toEqual({ repeat: false, pages: ["late"] })
      expect(events(file).find((row) => row.n === sent.accepted)?.type).toBe("accepted")
      expect({ loaded: channel.loaded !== undefined, free: free(channel) }).toEqual({ loaded: true, free: 1 })
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      const before = events(file)
      const again = yield* b.host.say(TENANT_A, uuid, "late", "key-late")
      expect(again).toEqual({ messages: sent.messages, accepted: sent.accepted, repeat: true })
      expect(events(file)).toEqual(before)
      yield* b.close
    })
  )
})

test("work that the deadline cut (a load whose Chats.store waits past lock) gives ChatBusy at work and logs nothing; the next message loads the chat", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world({ open: Effect.sleep("1 hour") })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const channel = yield* b.host.registry.held(TENANT_A, uuid)
      const saying = yield* Effect.forkChild(Effect.flip(b.host.say(TENANT_A, uuid, "cut", "key-cut")))
      yield* until(() => w.opens > 0)
      yield* settle
      yield* TestClock.adjust(b.host.limits.lock - 1)
      yield* settle
      expect(saying.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(saying)).toEqual(new ChatBusy({ at: "work" }))
      expect({ events: events(file), launches: launches(file), appends: w.appends, loaded: channel.loaded, free: free(channel) }).toEqual({
        events: [],
        launches: [],
        appends: 0,
        loaded: undefined,
        free: 1
      })
      // The same key again is a new message: nothing was logged.
      const sent = yield* b.host.say(TENANT_A, uuid, "cut", "key-cut")
      expect(sent.repeat).toBe(false)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

// The deadline cuts say's waits (lead, ec-p9osd)
// ----------------------------------------------
// `Turns.say` runs with no uninterruptible region around it: the deadline
// cuts each of its waits, and the core tells the `Sent` (`told`) in the
// step that commits the message.

const texts = (file: string) => rows<{ text: string }>(file, "select text from everchat_msg order by chat, i").map((row) => row.text)
const accepted = (file: string) => events(file).filter((row) => row.type === "accepted").length

// A cut `say` of the loaded chat `uuid` while `holder` holds a lock that its
// `Turns.say` waits for: `ChatBusy` at work at the deadline, not before;
// nothing of it in the log; the channel's lock free and its hold given back
// while the holder still holds. Then `gate` lets the holder go, and the
// same key is a new message. A failed check lets the holder go too, so the
// case's scope can close.
const cutWhileHeld = (b: Built, file: string, uuid: string, holder: Fiber.Fiber<unknown, unknown>, gate: Deferred.Deferred<void>) =>
  Effect.gen(function*() {
    const channel = channelOf(b, TENANT_A, uuid)
    const before = { texts: texts(file), accepted: accepted(file) }
    const saying = yield* Effect.forkChild(Effect.flip(b.host.say(TENANT_A, uuid, "cut", "key-cut")))
    yield* settle
    expect(free(channel)).toBe(0)
    yield* TestClock.adjust(b.host.limits.lock - 1)
    yield* settle
    expect(saying.pollUnsafe()).toBeUndefined()
    yield* TestClock.adjust(1)
    yield* until(() => saying.pollUnsafe() !== undefined)
    expect(yield* Fiber.join(saying)).toEqual(new ChatBusy({ at: "work" }))
    // The holder still holds; the channel's lock and the hold are back.
    expect({ holder: holder.pollUnsafe(), free: free(channel), holders: channel.holders }).toEqual({ holder: undefined, free: 1, holders: 1 })
    expect({ texts: texts(file), accepted: accepted(file) }).toEqual(before)
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(holder)
    expect(texts(file)).not.toContain("cut")
    // Nothing was logged: the same key again is a new message, one time.
    const again = yield* b.host.say(TENANT_A, uuid, "cut", "key-cut")
    expect(again.repeat).toBe(false)
    expect(texts(file).filter((text) => text === "cut")).toEqual(["cut"])
    yield* loadedOf(b, TENANT_A, uuid).turns.idle
  }).pipe(Effect.ensuring(Deferred.succeed(gate, undefined)))

test("a say whose wait for the memory's lock, behind a held write, passes the deadline is cut there: ChatBusy at work, nothing in the log, and the channel's lock is free before the holder ends", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      const chat = loadedOf(b, TENANT_A, uuid)
      yield* chat.turns.idle
      // A write of the memory whose append waits for the gate: it holds the
      // memory's lock, and not the loop's `lock` or `order`.
      const gate = yield* Deferred.make<void>()
      const appends = w.appends
      w.stall = Deferred.await(gate)
      const holder = yield* Effect.forkChild(chat.memory.push([{ kind: "user", text: "held" }]))
      yield* until(() => w.appends > appends)
      yield* cutWhileHeld(b, file, uuid, holder, gate)
      // The held write is in the log before the message that was cut and sent again.
      expect(texts(file).filter((text) => text === "held" || text === "cut")).toEqual(["held", "cut"])
      yield* b.close
    })
  )
})

test("a say whose wait for the loop's lock (a say of the core that holds it) or for order (a turn's log that holds it) passes the deadline is cut there: ChatBusy at work, nothing in the log, and the channel's lock is free before the holder ends", async () => {
  // The loop's `lock`: a `Turns.say` of the core itself, outside the
  // channel's lock, whose append waits for the gate.
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      const chat = loadedOf(b, TENANT_A, uuid)
      yield* chat.turns.idle
      const gate = yield* Deferred.make<void>()
      const appends = w.appends
      w.stall = Deferred.await(gate)
      const holder = yield* Effect.forkChild(chat.turns.say("held"))
      yield* until(() => w.appends > appends)
      yield* cutWhileHeld(b, file, uuid, holder, gate)
      yield* b.close
    })
  )
  // `order`: a turn's log of its call's output, whose append waits for the
  // gate; the turn runs outside the loop's `lock`.
  await run((file) =>
    Effect.gen(function*() {
      const release = yield* Deferred.make<void>()
      const started = yield* Deferred.make<void>()
      const w = world({
        answer: (asked, n) => (n === 1 ? runs(asked, "call_1", "slow()") : says(asked, "Done.")),
        run: () => Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(release), { output: "2", failed: false }))
      })
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "do the slow thing", null)
      const chat = loadedOf(b, TENANT_A, uuid)
      yield* Deferred.await(started)
      const gate = yield* Deferred.make<void>()
      const appends = w.appends
      w.stall = Deferred.await(gate)
      yield* Deferred.succeed(release, undefined)
      yield* until(() => w.appends > appends)
      expect(yield* chat.turns.busy).toBe(true)
      // The turn's own fiber holds `order`; it ends when the turn ends.
      const holder = yield* Effect.forkChild(chat.turns.idle)
      yield* cutWhileHeld(b, file, uuid, holder, gate)
      expect(rows<{ status: string }>(file, "select status from everchat_turn order by rowid")[0]).toEqual({ status: "done" })
      yield* b.close
    })
  )
})

test("a deadline that comes while the commit's step runs gives Sent: the message is in the log one time and its turn started", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "load it", null)
      const chat = loadedOf(b, TENANT_A, uuid)
      yield* chat.turns.idle
      const channel = channelOf(b, TENANT_A, uuid)
      const turns = rows(file, "select * from everchat_turn").length
      // The append runs in the memory's step, under its lock: the step that
      // commits the message. It waits for the gate past the deadline.
      const gate = yield* Deferred.make<void>()
      const appends = w.appends
      w.stall = Deferred.await(gate)
      const saying = yield* Effect.forkChild(b.host.say(TENANT_A, uuid, "in the step", "key-step"))
      yield* until(() => w.appends > appends)
      yield* TestClock.adjust(b.host.limits.lock)
      yield* settle
      // The deadline asked; the step runs whole: all is still held.
      expect({ done: saying.pollUnsafe(), free: free(channel) }).toEqual({ done: undefined, free: 0 })
      yield* Deferred.succeed(gate, undefined)
      const exit = yield* Fiber.await(saying)
      expect(Exit.isSuccess(exit) ? "Sent" : exit.cause).toBe("Sent")
      if (!Exit.isSuccess(exit)) return
      const sent = exit.value
      expect({ repeat: sent.repeat, pages: sent.messages.map((m) => m.text) }).toEqual({ repeat: false, pages: ["in the step"] })
      expect(events(file).find((row) => row.n === sent.accepted)?.type).toBe("accepted")
      expect(texts(file).filter((text) => text === "in the step")).toEqual(["in the step"])
      // Its turn started: a new turn row, and a `start` after `accepted`.
      expect(rows(file, "select * from everchat_turn").length).toBe(turns + 1)
      expect(events(file).some((row) => row.n > sent.accepted && row.type === "start")).toBe(true)
      expect(free(channel)).toBe(1)
      yield* chat.turns.idle
      expect(rows<{ status: string }>(file, "select status from everchat_turn order by rowid").at(-1)).toEqual({ status: "done" })
      // The same key again: a repeat, and nothing more in the log.
      const again = yield* b.host.say(TENANT_A, uuid, "in the step", "key-step")
      expect(again).toEqual({ messages: sent.messages, accepted: sent.accepted, repeat: true })
      yield* b.close
    })
  )
})

// The end and the registry's stop (lead, ec-yculc)
// ------------------------------------------------
// The layer's end stops the registry first: after it, no `addClient` of a
// channel of the host's registry adds a client; then each client ends with
// `stop`; then the loader's end.

// An `addClient` of `channel`, as its outcome: a client, or the refusal's
// reason and bound.
const tryAdd = (channel: Channel<LoadedChat>) =>
  Effect.map(Effect.result(channel.addClient(0)), (result) =>
    result._tag === "Success"
      ? { _tag: "Client" as const, client: result.success }
      : { _tag: "Refused" as const, refused: result.failure instanceof ClientRefused, reason: result.failure.reason, bound: result.failure.bound })
const refusedByHost = { _tag: "Refused", refused: true, reason: "busy", bound: "host" } as const

test("after the layer's end, and inside it (after the registry's stop, while a load under way holds the loader's end), addClient on a channel of the host's registry is refused; the clients of before end with stop, and no client is left", async () => {
  // A failed check lets the load go too, so the case's scope can close.
  const gate = Deferred.makeUnsafe<void>()
  await run(() =>
    Effect.gen(function*() {
      const w = world()
      const b = yield* build(w)
      const loaded = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const cold = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, loaded, "load it", null)
      yield* loadedOf(b, TENANT_A, loaded).turns.idle
      const channel = channelOf(b, TENANT_A, loaded)
      const before = yield* channel.addClient(0)
      // A load of the cold chat whose `Chats.store` waits for the gate with no
      // interruption: the loader's end waits for it.
      w.open = Effect.uninterruptible(Deferred.await(gate))
      const loading = yield* Effect.forkChild(b.host.say(TENANT_A, cold, "a cold chat", null))
      yield* until(() => w.opens > 1)
      const ending = yield* Effect.forkChild(b.close)
      // Inside the end: the client of before got `stop`, and the end waits.
      yield* until(() => before.ended !== null)
      yield* settle
      expect(ending.pollUnsafe()).toBeUndefined()
      expect(before.ended).toEqual({ reason: "stop" })
      const inside = yield* tryAdd(channel)
      const coldChannel = channelOf(b, TENANT_A, cold)
      const insideCold = yield* tryAdd(coldChannel)
      // A channel that the registry makes inside the end.
      const other = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      const made = yield* b.host.registry.hold(TENANT_B, other)
      const insideMade = yield* tryAdd(made)
      const during = b.host.registry.size().clients
      yield* b.host.registry.letGo(made)
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(ending)
      yield* Fiber.await(loading)
      // After the end.
      const after = yield* tryAdd(channel)
      expect({ inside, insideCold, insideMade, during, after }).toEqual({
        inside: refusedByHost,
        insideCold: refusedByHost,
        insideMade: refusedByHost,
        during: 0,
        after: refusedByHost
      })
      expect(b.host.registry.size()).toEqual({ channels: 0, clients: 0 })
    }).pipe(Effect.ensuring(Deferred.succeed(gate, undefined)))
  )
})

test("Host's registry has the real stop: host.registry.stop on a live host refuses addClient on a channel of the host's registry with busy host, and the clients that were there are as they were", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const channel = yield* b.host.registry.hold(TENANT_A, uuid)
      const one = yield* channel.addClient(0)
      const two = yield* channel.addClient(0, { pieces: false })
      const state = () => ({
        size: b.host.registry.size(),
        clients: channel.clients.length,
        ended: [one.ended, two.ended],
        given: [one.given, two.given]
      })
      const before = state()
      yield* b.host.registry.stop
      const refused = yield* tryAdd(channel)
      const after = state()
      expect(before).toEqual({ size: { channels: 1, clients: 2 }, clients: 2, ended: [null, null], given: [0, 0] })
      expect(refused).toEqual(refusedByHost)
      expect(after).toEqual(before)
      yield* b.host.registry.letGo(channel)
      yield* b.close
    })
  )
})

test("an addClient that races the layer's end, at each order that a Deferred and the steps between make: the client gets stop or is refused, never a client with no end", async () => {
  const tally = { stop: 0, refused: 0 }
  await run(() =>
    Effect.gen(function*() {
      const uuid = yield* (yield* Chats).make(TENANT_A, crypto.randomUUID(), PICK)
      for (const first of ["add", "end"] as const) {
        for (let k = 0; k <= 120; k++) {
          const b = yield* build(world())
          const channel = yield* b.host.registry.hold(TENANT_A, uuid)
          // A client of before, so that the end's loop over the clients has
          // steps of its own.
          const old = yield* channel.addClient(0)
          const goAdd = yield* Deferred.make<void>()
          const goEnd = yield* Deferred.make<void>()
          // Few steps before each yield: each step of the two fibers can
          // fall between two of the other.
          const few = Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)
          const adder = yield* Effect.forkChild(few(Effect.andThen(Deferred.await(goAdd), tryAdd(channel))))
          const ender = yield* Effect.forkChild(few(Effect.andThen(Deferred.await(goEnd), b.close)))
          yield* Deferred.succeed(first === "add" ? goAdd : goEnd, undefined)
          for (let n = 0; n < k; n++) yield* Effect.yieldNow
          yield* Deferred.succeed(first === "add" ? goEnd : goAdd, undefined)
          const added = yield* Fiber.join(adder)
          yield* Fiber.join(ender)
          expect(old.ended).toEqual({ reason: "stop" })
          if (added._tag === "Client") {
            const client: Client = added.client
            expect([first, k, client.ended]).toEqual([first, k, { reason: "stop" }])
            tally.stop += 1
          } else {
            expect([first, k, added]).toEqual([first, k, refusedByHost])
            tally.refused += 1
          }
          expect(b.host.registry.size().clients).toBe(0)
          yield* b.host.registry.letGo(channel)
        }
      }
    })
  )
  console.log("the race of addClient and the end:", JSON.stringify(tally))
  // Both outcomes happen.
  expect(tally.stop).toBeGreaterThan(0)
  expect(tally.refused).toBeGreaterThan(0)
  expect(tally.stop + tally.refused).toBe(2 * 121)
}, 20_000)

// The loader's errors
// -------------------

test("the chat held by another launch gives LaunchLive (409), and the bound of loaded chats gives LoadedFull (503, 5)", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world(), { limits: { loaded: 1 } })
      const one = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const two = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const three = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const other = yield* Scope.make()
      yield* Scope.provide(other)(Effect.orDie(b.real.store(TENANT_A, three, { ...LAUNCH, pid: 999_999, runTag: "other" })))
      expect(yield* Effect.flip(b.host.say(TENANT_A, three, "hello", null))).toBeInstanceOf(LaunchLive)
      yield* b.host.say(TENANT_A, one, "hello", null)
      expect(yield* Effect.flip(b.host.say(TENANT_A, two, "hello", null))).toEqual(new LoadedFull({ loaded: 1 }))
      yield* loadedOf(b, TENANT_A, one).turns.idle
      yield* Scope.close(other, Exit.void)
      yield* b.close
    }).pipe(Effect.provideService(ProcessAlive, () => true))
  )
})

// The rate
// --------

test("the 31st count in a window is refused with the whole seconds to its end, rounded up; a window that ended starts again", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const chat = "11111111-1111-4111-8111-111111111111"
      yield* b.host.count(TENANT_A, chat)
      yield* TestClock.adjust("20 seconds")
      for (let k = 0; k < 29; k++) yield* b.host.count(TENANT_A, chat)
      yield* TestClock.adjust(30_500)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 10 }))
      yield* TestClock.adjust(9_499)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 1 }))
      yield* TestClock.adjust(1)
      // A new window, from now.
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, chat)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 60 }))
      yield* b.close
    })
  )
})

test("two tenants with one UUID text have two windows; a message in does not count", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const uuid = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      yield* b.host.say(TENANT_A, uuid, "not counted", null)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, uuid)
      expect(yield* Effect.flip(b.host.count(TENANT_A, uuid))).toBeInstanceOf(TooMany)
      yield* b.host.count(TENANT_B, uuid)
      yield* loadedOf(b, TENANT_A, uuid).turns.idle
      yield* b.close
    })
  )
})

// The reviewer's probe (lead, ec-y11ev, 1): X counted at 1,000 s, the clock
// set back to 0, Y counted 30 times; at 100 s Y's window has ended.
test("the clock set back: Y's window counts from 1 again at 100 s with no refusal under 1 second, and ends saidWindow after its own start", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const x = "11111111-1111-4111-8111-111111111111"
      const y = "22222222-2222-4222-8222-222222222222"
      yield* TestClock.setTime(1_000_000)
      yield* b.host.count(TENANT_A, x)
      yield* TestClock.setTime(0)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, y)
      expect(yield* Effect.flip(b.host.count(TENANT_A, y))).toEqual(new TooMany({ seconds: 60 }))
      yield* TestClock.setTime(100_000)
      // A new window from 100 s: 30 pass, then the refusal's seconds.
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, y)
      expect(yield* Effect.flip(b.host.count(TENANT_A, y))).toEqual(new TooMany({ seconds: 60 }))
      yield* TestClock.setTime(159_999)
      expect(yield* Effect.flip(b.host.count(TENANT_A, y))).toEqual(new TooMany({ seconds: 1 }))
      yield* TestClock.setTime(160_000)
      yield* b.host.count(TENANT_A, y)
      yield* b.close
    })
  )
})

test("a pair whose window ended counts from 1 again though another pair's window, counted before it, has not ended", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const x = "11111111-1111-4111-8111-111111111111"
      const y = "22222222-2222-4222-8222-222222222222"
      yield* TestClock.setTime(1_000_000)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, x)
      yield* TestClock.setTime(0)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, y)
      yield* TestClock.setTime(60_000)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, y)
      expect(yield* Effect.flip(b.host.count(TENANT_A, y))).toEqual(new TooMany({ seconds: 60 }))
      // X's window started after now: X too counts from 1, from now.
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, x)
      expect(yield* Effect.flip(b.host.count(TENANT_A, x))).toEqual(new TooMany({ seconds: 60 }))
      yield* b.close
    })
  )
})

test("a clock that steps back before the asked pair's start gives a new window from now; seconds is 1 in its last millisecond", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const chat = "11111111-1111-4111-8111-111111111111"
      yield* TestClock.setTime(50_000)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, chat)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 60 }))
      yield* TestClock.setTime(49_999)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, chat)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 60 }))
      yield* TestClock.setTime(109_998)
      expect(yield* Effect.flip(b.host.count(TENANT_A, chat))).toEqual(new TooMany({ seconds: 1 }))
      yield* TestClock.setTime(109_999)
      yield* b.host.count(TENANT_A, chat)
      yield* b.close
    })
  )
})

// The sweep's case (ec-eutgw, 4; draft ec-wgtoi, A6 and A9): after the clock
// steps back, the sweep goes past a live window to drop one whose start is
// after now. Y counted at 0 is first in the map; X, full at 59 s, follows.
// The clock steps back to 10 s, below X's start, and Y is counted (Y is live
// then); at 60 s, inside X's old window, X counts from 1.
test("the clock stepped back: the sweep goes past a live window and drops a later one that starts after now, so in its old window that pair counts from 1", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const x = "11111111-1111-4111-8111-111111111111"
      const y = "22222222-2222-4222-8222-222222222222"
      yield* TestClock.setTime(0)
      yield* b.host.count(TENANT_A, y)
      yield* TestClock.setTime(59_000)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, x)
      expect(yield* Effect.flip(b.host.count(TENANT_A, x))).toEqual(new TooMany({ seconds: 60 }))
      yield* TestClock.setTime(10_000)
      yield* b.host.count(TENANT_A, y)
      yield* TestClock.setTime(60_000)
      // X's window from 60 s: 30 pass, then the refusal of a whole window.
      const counted: Array<string> = []
      for (let k = 0; k < 30; k++) counted.push((yield* Effect.exit(b.host.count(TENANT_A, x)))._tag)
      expect(counted).toEqual(Array.from({ length: 30 }, () => "Success"))
      expect(yield* Effect.flip(b.host.count(TENANT_A, x))).toEqual(new TooMany({ seconds: 60 }))
      yield* b.close
    })
  )
})

test("two chats of one tenant have two windows: 30 of each pass", async () => {
  await run(() =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const one = "11111111-1111-4111-8111-111111111111"
      const two = "22222222-2222-4222-8222-222222222222"
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, one)
      for (let k = 0; k < 30; k++) yield* b.host.count(TENANT_A, two)
      expect(yield* Effect.flip(b.host.count(TENANT_A, one))).toBeInstanceOf(TooMany)
      expect(yield* Effect.flip(b.host.count(TENANT_A, two))).toBeInstanceOf(TooMany)
      yield* b.close
    })
  )
})

// The layer's end
// ---------------

test("the layer's end ends each client with stop and ends each launch row", async () => {
  await run((file) =>
    Effect.gen(function*() {
      const b = yield* build(world())
      const one = yield* b.real.make(TENANT_A, crypto.randomUUID(), PICK)
      const two = yield* b.real.make(TENANT_B, crypto.randomUUID(), PICK)
      const channel = yield* b.host.registry.held(TENANT_A, one)
      const client = yield* channel.addClient(0)
      const waiting = yield* channel.addClient(0)
      yield* b.host.say(TENANT_A, one, "hello", null)
      yield* b.host.say(TENANT_B, two, "hello", null)
      yield* loadedOf(b, TENANT_A, one).turns.idle
      yield* loadedOf(b, TENANT_B, two).turns.idle
      yield* b.close
      expect([client.ended, waiting.ended]).toEqual([{ reason: "stop" }, { reason: "stop" }])
      expect(launches(file).map((row) => [row.ended !== null, row.why])).toEqual([[true, "exit"], [true, "exit"]])
      expect(channel.loaded).toBeUndefined()
    })
  )
})
