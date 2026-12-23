// The store's cases, part 2 (packages/sqlite/AGENTS.md, "The contract's
// suites"): the tag of a deployment, the events and their read, and the
// key of a message's sender. `storeCases2(h)` registers its cases for the
// store of the harness `h`; SQLite's store.test.ts runs it after
// `storeCases1` with the same harness (the helpers of part 1 that these
// cases use, `owners` and `launches`, read the harness that `storeCases1`
// set), and keeps the cases that need SQLite itself (the local layers, a
// second connection, the reads over a file, a trigger's refusal, a change
// of the schema). The count of the seeds of the seeded comparisons
// (`seedCount`, `SEEDS`), `seeded`, and the helpers that the test file's
// own cases use too are exported here: one text of each.
//
// The comparison of a wake-up's states with a model of them ran here, on
// each database, until ec-10. The rules of a wake-up are pure functions of
// the core now (`@everchat/core/wake`), and the comparison runs on them in
// memory (packages/core/src/wake.test.ts), with its model. Each database
// keeps the cases of the wiring (`storeCases1`: `makeWake`, `pendWake`, an
// offer's `fireWake`, `settleWake`, `stopWake`) and the fixed cases of the
// reads (`readsCases`: `dueWakes`, `pendingWake`, `unsettledWakes` in the
// order of the rows' ids).

import { expect, test } from "bun:test"
import { Cause, Effect, Exit, Option, type Scope } from "effect"
import { SqlError } from "effect/sql"
import { Chats, ChatTaken, type NewEvent, NoChat, Store, StoreError } from "@everchat/core/store"
import { change, type Harness, options, PICK } from "./harness.ts"
import { launches, owners } from "./store1.ts"
import { append, endTurn, startTurn } from "./writes.ts"

// The harness of the store under test: `storeCases2` sets it, before it
// registers a case.
let h: Harness

// The count of the seeds: `EVERCHAT_SEEDS`, a whole number from 1 on; with
// none (not there, or empty), the depth's (`EVERCHAT_DEPTH`, which the
// `justfile` sets: AGENTS.md, "Checks"): 100 at `deep`, else 20. The
// comparison of the two stores (`@everchat/mariadb`, compare.test.ts) takes
// the same seeds.
export const seedCount = (env: Record<string, string | undefined>): number => {
  const given = env["EVERCHAT_SEEDS"]
  if (given === undefined || given === "") return env["EVERCHAT_DEPTH"] === "deep" ? 100 : 20
  if (!/^[1-9][0-9]{0,5}$/.test(given)) throw new Error(`EVERCHAT_SEEDS is a whole number from 1 to 999999, not ${JSON.stringify(given)}`)
  return Number(given)
}
export const SEEDS = Array.from({ length: seedCount(process.env) }, (_, k) => 1 + k)

// A seeded generator (mulberry32), the one of the harness: compare.test.ts
// of `@everchat/mariadb` takes it from here, with `SEEDS`.
export { seeded } from "./harness.ts"

// Two tenants of a hosted deployment, by their UUIDs.
export const TENANT_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
export const TENANT_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b"
const TENANT_C = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c"
export const LAUNCH = options().launch

const range = (count: number) => Array.from({ length: count }, (_, k) => k)

// A UUID of the file's hex, as text.
export const asUuid = (hex: string) => {
  const h = hex.toLowerCase()
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-")
}

const eventRows = (file: string) =>
  h.rows(file, "select chat, n, type, turn, e.call, msg, msg_last as msgLast from everchat_event e order by n")

// Writes `rounds` rounds of the five types of event through the store's own
// members, each in the transaction of what it reports, as the turn loop
// writes them: a turn starts, two messages of the person are accepted, a
// program starts, a reply is in the log, and the turn ends. Five events
// each round.
export const story = (store: typeof Store.Service, rounds: number) =>
  Effect.gen(function*() {
    for (let r = 1; r <= rounds; r++) {
      const turn = (yield* store.beginTurn({ head: "{}" }, yield* store.count)).turn.id
      yield* store.commit(change({
        messages: [{ kind: "user", text: `one ${r}`, turn }, { kind: "user", text: `two ${r}`, turn }],
        event: { _tag: "accepted", turn: null }
      }))
      yield* store.startProgram({ turn, vendorId: `v${r}`, fn: "run", input: `program ${r}` })
      yield* store.commit(change({ messages: [{ kind: "asst", text: `reply ${r}`, turn }], event: { _tag: "logged", then: [] } }))
      yield* store.commit(change({
        event: { _tag: "logged", then: [{ _tag: "endTurn", turn, status: r % 2 === 0 ? "failed" : "done", why: r % 2 === 0 ? `why ${r}` : null }] }
      }))
    }
  })

// A message of the person as the turn loop logs it: its pages with the key
// on the first, and its `accepted` event, in one transaction. Its
// `accepted` number.
export const keyedSay = (store: typeof Store.Service, texts: ReadonlyArray<string>, key: string | null) =>
  Effect.map(
    store.commit(change({
      messages: texts.map((text, k) => ({ kind: "user" as const, text, more: k < texts.length - 1 })),
      key,
      event: { _tag: "accepted", turn: null }
    })),
    (committed) => committed.events[0]!
  )

// The counts of the chat's messages and events, and its seq.
const counts = async (file: string) =>
  (await h.rows<{ messages: number; events: number; seq: number }>(
    file,
    "select (select count(*) from everchat_msg) as messages, (select count(*) from everchat_event) as events, (select seq from everchat_chat) as seq"
  ))[0]

export const storeCases2 = (harness: Harness) => {
  h = harness

  // The tag of a deployment
  // -----------------------

  test("Chats: two tenants with a chat each in one file", async () => {
    const file = h.newFile()
    const made = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      const a = yield* chats.make(TENANT_A, crypto.randomUUID(), PICK)
      const b = yield* chats.make(TENANT_B, crypto.randomUUID(), { ...PICK, model: "gpt-other" })
      const storeA = yield* chats.store(TENANT_A, a, LAUNCH)
      const storeB = yield* chats.store(TENANT_B, b, LAUNCH)
      const readsA = yield* chats.reads(TENANT_A, a)
      return {
        a,
        b,
        seen: [(yield* storeA.chat).uuid, (yield* storeB.chat).uuid, (yield* readsA.chat).uuid],
        models: [(yield* storeA.chat).pick.model, (yield* storeB.chat).pick.model]
      }
    }))
    expect(made.a).not.toBe(made.b)
    expect(made.seen).toEqual([made.a, made.b, made.a])
    expect(made.models).toEqual(["gpt-test", "gpt-other"])
    const { chats, tenants } = await owners(file)
    expect(tenants.map((tenant) => asUuid(tenant.id)).sort()).toEqual([TENANT_A, TENANT_B])
    expect(chats.map((chat) => [asUuid(chat.tenant), asUuid(chat.uuid)]).sort()).toEqual([[TENANT_A, made.a], [TENANT_B, made.b]])
  })

  test("Chats: store and reads with tenant A and the UUID of B's chat fail with NoChat, equal in every field to a UUID that no chat has and a text that is no UUID", async () => {
    const file = h.newFile()
    const failures = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      const a = yield* chats.make(TENANT_A, crypto.randomUUID(), PICK)
      const b = yield* chats.make(TENANT_B, crypto.randomUUID(), PICK)
      // The tenant and the chat that each call names.
      const asked: ReadonlyArray<readonly [string, string]> = [
        [TENANT_A, b], // B's chat
        [TENANT_A, crypto.randomUUID()], // no chat has it
        [TENANT_A, "not a uuid"], // no UUID
        [TENANT_A, a.toUpperCase() + "0"], // no UUID: one digit too many
        [crypto.randomUUID(), a], // a tenant that is not there
        [TENANT_B, a] // A's chat, asked by B
      ]
      const got: Array<unknown> = []
      for (const [tenant, chat] of asked) {
        got.push(yield* Effect.flip(chats.store(tenant, chat, LAUNCH)))
        got.push(yield* Effect.flip(chats.reads(tenant, chat)))
      }
      return got
    }))
    expect(failures).toHaveLength(12)
    const shape = (error: unknown) => ({
      isNoChat: error instanceof NoChat,
      tag: (error as NoChat)._tag,
      message: (error as NoChat).message,
      keys: Object.keys(error as object),
      json: JSON.stringify(error),
      text: String(error)
    })
    const first = shape(failures[0])
    expect(first).toEqual({
      isNoChat: true,
      tag: "NoChat",
      message: "This tenant has no chat with this UUID.",
      keys: ["_tag"],
      json: "{\"_tag\":\"NoChat\"}",
      text: "NoChat: This tenant has no chat with this UUID."
    })
    for (const failure of failures) expect(shape(failure)).toEqual(first)
    // A store that was refused took no launch.
    expect(await launches(file)).toEqual([])
  })

  test("Chats: make for a tenant that is there makes no second tenant's row", async () => {
    const file = h.newFile()
    const made = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      return [yield* chats.make(TENANT_A, crypto.randomUUID(), PICK), yield* chats.make(TENANT_A, crypto.randomUUID(), PICK)]
    }))
    const { chats, tenants } = await owners(file)
    expect(tenants.map((tenant) => asUuid(tenant.id))).toEqual([TENANT_A])
    expect(chats.map((chat) => asUuid(chat.uuid)).sort()).toEqual([...made].sort())
    expect(chats.every((chat) => asUuid(chat.tenant) === TENANT_A)).toBe(true)
    // A tenant that is no UUID makes nothing.
    const refused = await h.withChats(file, Effect.flip(Chats.use((chats) => chats.make("not a uuid", crypto.randomUUID(), PICK))))
    expect(refused).toBeInstanceOf(StoreError)
    expect((await owners(file)).chats).toHaveLength(2)
  })

  test("Chats: make with the UUID that the caller chose gives that UUID in lower case; the same tenant, UUID and pick again, one after another and eight at one time, give the same answer and one chat, also after the chat was used", async () => {
    const file = h.newFile()
    const chosen = "ABCDEF01-0a0a-4a0a-8a0a-0a0a0a0a0a01"
    const together = crypto.randomUUID()
    const got = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      const first = yield* chats.make(TENANT_A, chosen, PICK)
      const store = yield* chats.store(TENANT_A, first, LAUNCH)
      yield* story(store, 1)
      const again = yield* chats.make(TENANT_A, chosen.toLowerCase(), PICK)
      // A tenant that is not there yet, too.
      const same = yield* Effect.forEach(range(8), () => chats.make(TENANT_B, together, PICK), { concurrency: "unbounded" })
      const others = yield* Effect.forEach(range(8), () => chats.make(TENANT_C, crypto.randomUUID(), PICK), { concurrency: "unbounded" })
      return { first, again, seq: (yield* (yield* chats.reads(TENANT_A, first)).chat).seq, same, others }
    }))
    expect([got.first, got.again, got.seq]).toEqual([chosen.toLowerCase(), chosen.toLowerCase(), 5])
    expect(got.same).toEqual(range(8).map(() => together))
    const { chats, tenants } = await owners(file)
    expect(tenants.map((tenant) => asUuid(tenant.id)).sort()).toEqual([TENANT_A, TENANT_B, TENANT_C])
    expect(chats.map((chat) => [asUuid(chat.tenant), asUuid(chat.uuid)]).sort()).toEqual(
      [[TENANT_A, got.first], [TENANT_B, together], ...got.others.map((chat) => [TENANT_C, chat])].sort()
    )
  })

  test("Chats: make with the UUID of another tenant's chat, and with the UUID of the tenant's own chat and another pick, fail with ChatTaken, equal in every field, and write nothing: no tenant, pick or chat; a chat that is no UUID is a StoreError", async () => {
    const file = h.newFile()
    const counts = () =>
      h.rows<Record<string, number>>(file, "select (select count(*) from everchat_tenant) as tenants, (select count(*) from everchat_chat) as chats, (select count(*) from everchat_pick) as picks")
    const made = await h.withChats(file, Chats.use((chats) => chats.make(TENANT_A, crypto.randomUUID(), PICK)))
    const got = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      return {
        elsewhere: yield* Effect.flip(chats.make(TENANT_B, made, PICK)),
        repicked: yield* Effect.flip(chats.make(TENANT_A, made, { ...PICK, model: "gpt-other" })),
        odd: yield* Effect.flip(chats.make(TENANT_B, "not a uuid", PICK)),
        found: (yield* (yield* chats.reads(TENANT_A, made)).chat).pick
      }
    }))
    expect(got.elsewhere).toBeInstanceOf(ChatTaken)
    expect(JSON.stringify(got.elsewhere)).toBe("{\"_tag\":\"ChatTaken\"}")
    expect([JSON.stringify(got.repicked), String(got.repicked)]).toEqual([JSON.stringify(got.elsewhere), String(got.elsewhere)])
    expect(got.odd).toBeInstanceOf(StoreError)
    expect(got.found).toEqual(PICK)
    expect(await counts()).toEqual([{ tenants: 1, chats: 1, picks: 1 }])
  })

  test("Chats: inputs past the types (a Symbol, a number for a text, a pick or a launch of the wrong shape) are refused by make, store and reads with StoreError, never a defect, and write nothing (ec-11.9)", async () => {
    const file = h.newFile()
    const made = await h.withChats(file, Chats.use((chats) => chats.make(TENANT_A, crypto.randomUUID(), PICK)))
    const counts = () =>
      h.rows<Record<string, number>>(file, "select (select count(*) from everchat_tenant) as tenants, (select count(*) from everchat_chat) as chats, (select count(*) from everchat_launch) as launches, (select count(*) from everchat_pick) as picks")
    const before = await counts()
    const odd = Symbol("tenant") as never
    const got = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      // Each a failure of its StoreError: a defect would leave `exit`
      // with a cause that is no plain failure.
      const tried = (effect: Effect.Effect<unknown, unknown, Chats | Scope.Scope>) =>
        Effect.map(Effect.exit(Effect.scoped(effect)), (exit) => {
          if (Exit.isSuccess(exit)) return "passed"
          const error = Cause.squash(exit.cause)
          return Cause.hasDies(exit.cause) || !(error instanceof StoreError) ? `a defect: ${String(error)}` : [error.op, String(error.cause)]
        })
      return [
        yield* tried(chats.make(odd, crypto.randomUUID(), PICK)),
        yield* tried(chats.make(TENANT_A, crypto.randomUUID(), { ...PICK, vendor: 1 as never })),
        yield* tried(chats.store(odd, made, LAUNCH)),
        yield* tried(chats.store(TENANT_A, 5 as never, LAUNCH)),
        yield* tried(chats.store(TENANT_A, made, { ...LAUNCH, pid: "1" as never })),
        yield* tried(chats.store(TENANT_A, made, null as never)),
        yield* tried(chats.reads(odd, made)),
        yield* tried(chats.reads(TENANT_A, null as never))
      ]
    }))
    expect(got).toEqual([
      ["make", "Error: chat.tenant: Expected string"],
      ["make", "Error: pick.vendor: Expected string"],
      ["open", "Error: chat.tenant: Expected string"],
      ["open", "Error: chat.chat: Expected string"],
      ["open", "Error: launch.pid: Expected number"],
      ["open", "Error: launch: Expected object"],
      ["open", "Error: chat.tenant: Expected string"],
      ["open", "Error: chat.chat: Expected string"]
    ])
    expect(await counts()).toEqual(before)
  })

  test("Chats: two stores of two chats, open at the same time, each with its own launch, write and read their own rows", async () => {
    const file = h.newFile()
    const seen = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      const a = yield* chats.store(TENANT_A, yield* chats.make(TENANT_A, crypto.randomUUID(), PICK), LAUNCH)
      const b = yield* chats.store(TENANT_B, yield* chats.make(TENANT_B, crypto.randomUUID(), PICK), LAUNCH)
      const say = (store: typeof a, text: string) => append(store, [{ kind: "user", text, line: null, turn: null, call: null }])
      // The writes interleave: a, b, a, b.
      yield* say(a, "a 1")
      yield* say(b, "b 1")
      const turnA = yield* startTurn(a, { head: "{}", firstMsg: 0 })
      yield* say(b, "b 2")
      const turnB = yield* startTurn(b, { head: "{}", firstMsg: 0 })
      yield* say(a, "a 2")
      yield* a.addDiagnostics([{ level: "info", source: "test", text: "from a", created: 1 }])
      yield* b.addDiagnostics([{ level: "info", source: "test", text: "from b", created: 1 }])
      const of = (store: typeof a) =>
        Effect.gen(function*() {
          return {
            launch: store.launch.id,
            texts: (yield* store.messages(0, 10)).map((message) => message.text),
            turns: (yield* store.turns(null, 10)).map((turn) => turn.id),
            diagnostics: (yield* store.diagnostics()).map((line) => line.text),
            launches: (yield* store.launches(10)).map((launch) => [launch.id, launch.ended])
          }
        })
      return { a: yield* of(a), b: yield* of(b), turns: [turnA.id, turnB.id] }
    }))
    expect(seen.turns).toEqual([1, 1])
    expect(seen.a).toEqual({ launch: 1, texts: ["a 1", "a 2"], turns: [1], diagnostics: ["from a"], launches: [[1, null]] })
    expect(seen.b).toEqual({ launch: 1, texts: ["b 1", "b 2"], turns: [1], diagnostics: ["from b"], launches: [[1, null]] })
    // Two launch rows, one for each chat, both ended with the scope.
    expect(await h.rows(file, "select chat, n, why from everchat_launch order by chat")).toEqual([
      { chat: 1, n: 1, why: "exit" },
      { chat: 2, n: 1, why: "exit" }
    ])
  })

  // Events
  // ------

  test("beginTurn, startProgram and resumeTurn: their three events get 1, 2, 3 with no gap, seq is 3, and the chat's updated moved to the last one's time", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      // The turn's first message, a page with no event.
      yield* append(store, [{ kind: "user", text: "one" }])
      const before = (yield* store.chat).updated
      // The next millisecond at least, so that a move of `updated` shows.
      yield* Effect.sleep("5 millis")
      const begun = yield* store.beginTurn({ head: "{}" }, 0)
      const numbers = [
        begun.n,
        (yield* store.startProgram({ turn: begun.turn.id, vendorId: "v1", fn: "run", input: "1" })).n,
        yield* store.resumeTurn(begun.turn.id)
      ]
      return { before, numbers, after: (yield* store.chat).updated }
    }))
    expect(got.numbers).toEqual([1, 2, 3])
    expect(await h.rows(file, "select n from everchat_event order by n")).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
    const [chat] = await h.rows<{ seq: number; updated: number }>(file, "select seq, updated from everchat_chat")
    const [last] = await h.rows<{ created: number }>(file, "select created from everchat_event where n = 3")
    expect(chat!.seq).toBe(3)
    expect(chat!.updated).toBeGreaterThan(got.before)
    expect(chat!.updated).toBe(last!.created)
    expect(got.after).toBe(chat!.updated)
  })

  test("commit, beginTurn and startProgram: each type's event row holds what the union gives, and null for the rest", async () => {
    // The type refuses a row that section 7 does not have: a message's row
    // copies no turn.
    // @ts-expect-error: a `message` row has no turn
    const refused: NewEvent = { type: "message", msg: 0, msgLast: 0, turn: 1 }
    expect(refused.type).toBe("message")
    const file = h.newFile()
    await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const said = (yield* store.commit(change({ messages: [{ kind: "user", text: "one" }, { kind: "user", text: "two" }], event: { _tag: "accepted", turn: null } }))).messages
      const turn = (yield* store.beginTurn({ head: "{}" }, said[0]!.i)).turn
      yield* store.startProgram({ turn: turn.id, vendorId: "v1", fn: "run", input: "1" })
      yield* store.commit(change({ messages: [{ kind: "asst", text: "three", turn: turn.id }], event: { _tag: "logged", then: [] } }))
      yield* endTurn(store, turn.id, "done")
    }))
    expect(await eventRows(file)).toEqual([
      { chat: 1, n: 1, type: "accepted", turn: null, call: null, msg: 0, msgLast: 1 },
      { chat: 1, n: 2, type: "start", turn: 1, call: null, msg: null, msgLast: null },
      { chat: 1, n: 3, type: "call", turn: 1, call: 1, msg: null, msgLast: null },
      { chat: 1, n: 4, type: "message", turn: null, call: null, msg: 2, msgLast: 2 },
      { chat: 1, n: 5, type: "end", turn: 1, call: null, msg: null, msgLast: null }
    ])
  })

  test("commit: a commit that fails after its events (a note that tells an approval the chat does not have, an offer that fires a wake-up the chat does not have) is refused, and the next event takes the next number, with no gap", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const first = yield* keyedSay(store, ["one"], null)
      const before = yield* Effect.promise(() => h.rows(file, "select seq, updated from everchat_chat"))
      yield* Effect.sleep("5 millis")
      // Each writes its page and its `message` event (the offer its turn and
      // its `start` too), then its own write fails: approval 1 and wake-up 1
      // are not there.
      const refused = yield* Effect.flip(store.commit(change({
        messages: [{ kind: "note", text: "told" }],
        event: { _tag: "logged", then: [{ _tag: "tellApproval", approval: 1 }] }
      })))
      const offer = yield* Effect.flip(store.commit(change({
        messages: [{ kind: "wake", text: "fired" }],
        event: { _tag: "offered", turn: { head: "{}" }, write: { _tag: "fireWake", wake: 1, read: { pending: 1, missed: 0 } } }
      })))
      const after = yield* Effect.promise(() => h.rows(file, "select seq, updated from everchat_chat"))
      const next = (yield* store.commit(change({ messages: [{ kind: "asst", text: "two" }], event: { _tag: "logged", then: [] } }))).events[0]
      return { first, refused, offer, before, after, next }
    }))
    expect(got.refused).toBeInstanceOf(StoreError)
    expect(got.offer).toBeInstanceOf(StoreError)
    expect([got.refused.op, got.offer.op]).toEqual(["tellApproval", "fireWake"])
    expect(got.after).toEqual(got.before)
    expect([got.first, got.next]).toEqual([1, 2])
    expect(await eventRows(file)).toEqual([
      { chat: 1, n: 1, type: "accepted", turn: null, call: null, msg: 0, msgLast: 0 },
      { chat: 1, n: 2, type: "message", turn: null, call: null, msg: 1, msgLast: 1 }
    ])
    expect(await h.rows(file, "select seq from everchat_chat")).toEqual([{ seq: 2 }])
    // Neither page, nor the offer's turn, stayed.
    expect((await h.rows<{ text: string }>(file, "select text from everchat_msg order by i")).map((row) => row.text)).toEqual(["one", "two"])
    expect(await h.rows(file, "select n from everchat_turn")).toEqual([])
  })

  test("commit: a commit that fails after a turn's end and its event leaves no row, and seq, updated and the turn as they were", async () => {
    const file = h.newFile()
    const failed = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      // The turn and its `start`, the event 1.
      const turn = yield* startTurn(store, { head: "{}", firstMsg: 0 })
      const before = yield* Effect.promise(() => h.rows(file, "select seq, updated from everchat_chat"))
      yield* Effect.sleep("5 millis")
      const error = (yield* Effect.flip(store.commit(change({
        event: { _tag: "logged", then: [{ _tag: "endTurn", turn: turn.id, status: "done", why: null }, { _tag: "stopWake", wake: 1, why: "person", call: 1 }] }
      })))).op
      return { error, before, after: yield* Effect.promise(() => h.rows(file, "select seq, updated from everchat_chat")), status: Option.map(yield* store.turn(turn.id), (t) => t.status) }
    }))
    expect(failed.error).toBe("stopWake")
    expect(failed.after).toEqual(failed.before)
    expect(failed.after).toEqual([{ seq: 1, updated: expect.any(Number) }])
    expect(failed.status).toEqual(Option.some("running"))
    expect((await eventRows(file)).map((row) => row.n)).toEqual([1])
  })

  // A turn's end with the next turn (`endTurn`, `next`), and what a new
  // process goes on with (`Chats.running`)
  // --------------------------------------------------------------------

  const ends = (turn: number, next: { readonly head: string; readonly steps?: number; readonly tokens?: number }) =>
    change({ event: { _tag: "logged", then: [{ _tag: "endTurn", turn, status: "done", why: null, next }] } })

  test("commit of a turn's end with its next turn: the first message of the kinds user and work after the chat's taken starts it, with its head, ceiling and start event, after the end's; with none of them after it, only the turn ends", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      // Page 0 is taken in; 1 to 3 are of the kinds that start no turn.
      yield* append(store, [{ kind: "user", text: "one" }, { kind: "asst", text: "two" }, { kind: "note", text: "three" }, { kind: "wake", text: "four" }])
      const first = yield* startTurn(store, { head: "{}", firstMsg: 0 })
      yield* store.takeIn(first.id, "{}", 0)
      const none = yield* store.commit(ends(first.id, { head: "{\"next\":0}" }))
      // Then a report of an agent, and a message of the person after it.
      const second = yield* startTurn(store, { head: "{}", firstMsg: 3 })
      yield* append(store, [{ kind: "work", text: "five" }, { kind: "user", text: "six" }])
      const work = yield* store.commit(ends(second.id, { head: "{\"next\":1}", steps: 20, tokens: 100 }))
      // The report is taken in, and the person's message is not.
      yield* store.takeIn(work.turn!.id, "{}", 4)
      const user = yield* store.commit(ends(work.turn!.id, { head: "{}" }))
      const turns = (yield* store.turns(null, 10)).map((turn) => [turn.id, turn.status, turn.firstMsg, turn.steps, turn.tokens])
      return { none: [none.turn, none.events], work: [work.turn?.id, work.turn?.head, work.events], user: [user.turn?.id, user.events], turns }
    }))
    expect(got).toEqual({
      none: [null, [2]],
      work: [3, "{\"next\":1}", [4, 5]],
      user: [4, [6, 7]],
      turns: [[4, "running", 5, null, null], [3, "done", 4, 20, 100], [2, "done", 3, null, null], [1, "done", 0, null, null]]
    })
    expect((await eventRows(file)).map((row) => [row["type"], row["turn"]])).toEqual([["start", 1], ["end", 1], ["start", 2], ["end", 2], ["start", 3], ["end", 3], ["start", 4]])
  })

  test("commit of a turn's end with a next turn whose ceiling is refused: StoreError, and the turn runs as before", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* append(store, [{ kind: "user", text: "one" }])
      const { id } = yield* startTurn(store, { head: "{}", firstMsg: 0 })
      const refused = yield* Effect.flip(store.commit(ends(id, { head: "{}", steps: 20 })))
      return { refused: [refused instanceof StoreError, refused.op], turns: (yield* store.turns(null, 10)).map((turn) => [turn.id, turn.status]), seq: (yield* store.chat).seq }
    }))
    expect(got).toEqual({ refused: [true, "startTurn"], turns: [[1, "running"]], seq: 1 })
  })

  test("Chats.running: the chats of every tenant with a turn that runs, in the order of their making, each with its launches since that turn began that a crash ended or that are still open; no chat whose turns ended, and none with no turn", async () => {
    const file = h.newFile()
    const names = await h.withChats(file, Effect.gen(function*() {
      const chats = yield* Chats
      const made: Array<string> = []
      for (const tenant of [TENANT_A, TENANT_A, TENANT_B, TENANT_B]) made.push(yield* chats.make(tenant, crypto.randomUUID(), PICK))
      expect(yield* chats.running()).toEqual([])
      const [a, over, b] = made as [string, string, string]
      // One launch of a chat, from its start to its end.
      const launched = (tenant: string, chat: string, effect: (store: typeof Store.Service) => Effect.Effect<unknown, StoreError>) =>
        Effect.scoped(Effect.flatMap(chats.store(tenant, chat, LAUNCH), effect))
      const begins = (store: typeof Store.Service) => startTurn(store, { head: "{}", firstMsg: 0 })
      // A's first chat: a launch before its turn's, the turn's, and three
      // after it.
      yield* launched(TENANT_A, a, () => Effect.void)
      yield* launched(TENANT_A, a, begins)
      for (const _ of [1, 2, 3]) yield* launched(TENANT_A, a, () => Effect.void)
      yield* launched(TENANT_A, over, (store) => Effect.flatMap(begins(store), (turn) => endTurn(store, turn.id, "done")))
      yield* launched(TENANT_B, b, begins)
      return { a, b }
    }))
    const running = () => h.withChats(file, Effect.flatMap(Chats, (chats) => chats.running()))
    const of = (a: number, b: number) => [{ tenant: TENANT_A, chat: names.a, crashes: a }, { tenant: TENANT_B, chat: names.b, crashes: b }]
    // Each launch ended as it should.
    expect(await running()).toEqual(of(0, 0))
    const crashed = (chat: string, n: number, how: string) => h.write(file, `update everchat_launch set ${how} where n = ? and chat = (select id from everchat_chat where hex(uuid) = ?)`, [n, chat.replaceAll("-", "").toUpperCase()])
    // The launch before the turn's does not count; the turn's own does, and
    // one that is still open: its process may have died.
    await crashed(names.a, 1, "why = 'crash'")
    expect(await running()).toEqual(of(0, 0))
    await crashed(names.a, 2, "why = 'crash'")
    await crashed(names.a, 5, "why = null, ended = null")
    expect(await running()).toEqual(of(2, 0))
    await crashed(names.b, 1, "why = 'crash'")
    expect(await running()).toEqual(of(2, 1))
  })

  // The events, read again
  // ----------------------

  test("eventsAfter: the five types come back with what each reports, in the order of their numbers", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 2)
      return { events: yield* store.eventsAfter(0, 1000), messages: yield* store.messages(0, 100) }
    }))
    const [m0, m1, m2, m3, m4, m5] = got.messages
    expect(got.events).toEqual([
      { type: "start", n: 1, turn: 1 },
      { type: "accepted", n: 2, messages: [m0!, m1!] },
      { type: "call", n: 3, turn: 1, call: 1, program: "program 1" },
      { type: "message", n: 4, message: m2! },
      { type: "end", n: 5, turn: 1, status: "done", why: null },
      { type: "start", n: 6, turn: 2 },
      { type: "accepted", n: 7, messages: [m3!, m4!] },
      { type: "call", n: 8, turn: 2, call: 2, program: "program 2" },
      { type: "message", n: 9, message: m5! },
      { type: "end", n: 10, turn: 2, status: "failed", why: "why 2" }
    ])
    expect(got.messages.map((message) => message.text)).toEqual(["one 1", "two 1", "reply 1", "one 2", "two 2", "reply 2"])
  })

  test("eventsAfter: after the last event number gives none, and so does a number past it", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 1)
      return { last: yield* store.eventsAfter(4, 1000), at: yield* store.eventsAfter(5, 1000), past: yield* store.eventsAfter(6, 1000) }
    }))
    expect(got.last.map((event) => event.n)).toEqual([5])
    expect(got.at).toEqual([])
    expect(got.past).toEqual([])
  })

  test("eventsAfter: limit cuts at exactly that count, and the next read from the last number continues with no gap and no repeat", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 3)
      const whole = yield* store.eventsAfter(0, 1000)
      const parts: Array<Array<number>> = []
      const read: Array<unknown> = []
      let after = 0
      for (;;) {
        const part = yield* store.eventsAfter(after, 4)
        if (part.length === 0) break
        parts.push(part.map((event) => event.n))
        read.push(...part)
        after = part.at(-1)!.n
      }
      return { whole, parts, read, one: yield* store.eventsAfter(7, 1) }
    }))
    expect(got.whole.map((event) => event.n)).toEqual(Array.from({ length: 15 }, (_, k) => k + 1))
    expect(got.parts).toEqual([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15]])
    expect(got.read).toEqual(got.whole)
    expect(got.one).toEqual([got.whole[7]!])
  })

  test("eventsAfter: an after or a limit out of its range is a defect that names the field, and the edges of each range pass", async () => {
    const file = h.newFile()
    const BAD = [0.5, -1, Number.NaN, 2 ** 53, Number.POSITIVE_INFINITY]
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 1)
      const defect = (after: number, limit: number) =>
        Effect.map(Effect.exit(store.eventsAfter(after, limit)), (exit) =>
          Exit.isFailure(exit) && Cause.hasDies(exit.cause) && !Cause.hasFails(exit.cause) ? String(Cause.squash(exit.cause)) : "no defect")
      return {
        after: yield* Effect.forEach(BAD, (after) => defect(after, 10)),
        limit: yield* Effect.forEach([...BAD, 0, 1001], (limit) => defect(0, limit)),
        edges: [
          (yield* store.eventsAfter(0, 1)).length,
          (yield* store.eventsAfter(0, 1000)).length,
          (yield* store.eventsAfter(Number.MAX_SAFE_INTEGER, 1000)).length
        ]
      }
    }))
    expect(got.after).toHaveLength(5)
    expect(got.after.filter((text) => !/^Error: eventsAfter: after must be an integer from 0, and it is /.test(text))).toEqual([])
    expect(got.limit).toHaveLength(7)
    expect(got.limit.filter((text) => !/^Error: eventsAfter: limit must be an integer from 1 to 1000, and it is /.test(text))).toEqual([])
    expect(got.edges).toEqual([1, 5, 0])
  })

  // The key of a message's sender
  // ------------------------------

  test("keyed: a message of three pages with a key gives its pages and its accepted number; the key is on its first row only", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 1)
      const accepted = yield* keyedSay(store, ["page one", "page two", "page three"], "key-3-pages")
      yield* keyedSay(store, ["after it"], null)
      return { accepted, keyed: yield* store.keyed("key-3-pages"), pages: yield* store.messages(3, 6) }
    }))
    expect(got.accepted).toBe(6)
    expect(got.keyed).toEqual(Option.some({ messages: got.pages, accepted: 6 }))
    expect(got.pages.map((page) => [page.i, page.text, page.more])).toEqual([[3, "page one", true], [4, "page two", true], [5, "page three", false]])
    expect(await h.rows(file, "select i, sender_key from everchat_msg where i >= 3 order by i")).toEqual([
      { i: 3, sender_key: "key-3-pages" },
      { i: 4, sender_key: null },
      { i: 5, sender_key: null },
      { i: 6, sender_key: null }
    ])
  })

  test("keyed: the same key twice in one chat: the second write fails with StoreError, and the counts of messages and events are as before it", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* keyedSay(store, ["first", "its second page"], "key-twice")
      const before = { count: yield* store.count, seq: (yield* store.chat).seq }
      const error = yield* Effect.flip(keyedSay(store, ["second", "its second page"], "key-twice"))
      const alone = yield* Effect.flip(append(store, [{ kind: "user", text: "alone" }], "key-twice"))
      return { before, error, alone, count: yield* store.count, seq: (yield* store.chat).seq, keyed: yield* store.keyed("key-twice") }
    }))
    expect(got.error).toBeInstanceOf(StoreError)
    expect(got.alone).toBeInstanceOf(StoreError)
    expect(got.alone.op).toBe("append")
    // The cause of each, on every store: the database's refusal of a key
    // that the chat has, a SqlError of the class UniqueViolation.
    expect([got.error, got.alone].map((one) => (SqlError.isSqlError(one.cause) ? one.cause.reason._tag : "(no SqlError)"))).toEqual(["UniqueViolation", "UniqueViolation"])
    expect({ count: got.count, seq: got.seq }).toEqual(got.before)
    expect(await counts(file)).toEqual({ messages: 2, events: 1, seq: 1 })
    expect(Option.map(got.keyed, (one) => [one.messages.map((page) => page.text), one.accepted])).toEqual(Option.some([["first", "its second page"], 1]))
  })

  test("keyed: two keys that differ in letter case are two messages", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* keyedSay(store, ["small"], "key-case")
      yield* keyedSay(store, ["large"], "KEY-CASE")
      yield* keyedSay(store, ["mixed"], "Key-Case")
      return yield* Effect.forEach(["key-case", "KEY-CASE", "Key-Case"], (key) => store.keyed(key))
    }))
    expect(got.map((one) => Option.map(one, (it) => [it.messages[0]!.text, it.accepted]))).toEqual([
      Option.some(["small", 1]),
      Option.some(["large", 2]),
      Option.some(["mixed", 3])
    ])
  })

  test("keyed: a key of 129 bytes, an empty one, one with a space, one with a byte under 0x21 or over 0x7E, and a key with no message are refused, and nothing is written; 1 and 128 bytes from ! to ~ pass", async () => {
    const file = h.newFile()
    const bad = ["k".repeat(129), "", "key one", "key\tone", "key\x7fone", "kéy", "key\u{1F600}", "\x20", "key\none"]
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const refused = yield* Effect.forEach(bad, (key) => Effect.flip(keyedSay(store, ["refused", "page two"], key)))
      const empty = yield* Effect.flip(append(store, [], "key-of-nothing"))
      const after = { count: yield* store.count, seq: (yield* store.chat).seq }
      yield* keyedSay(store, ["edges"], "!".repeat(64) + "~".repeat(64))
      yield* keyedSay(store, ["one byte"], "~")
      yield* keyedSay(store, ["the range"], Array.from({ length: 94 }, (_, k) => String.fromCharCode(0x21 + k)).join(""))
      return { refused, empty, after, keys: yield* Effect.forEach(["!".repeat(64) + "~".repeat(64), "~"], (key) => store.keyed(key)) }
    }))
    expect(got.refused.map((error) => [error instanceof StoreError, error.op])).toEqual(bad.map(() => [true, "append"]))
    expect(got.refused.map((error) => String(error.cause))).toEqual(bad.map(() => "Error: the sender's key is not 1 to 128 bytes of visible ASCII"))
    expect([got.empty instanceof StoreError, String(got.empty.cause)]).toEqual([true, "Error: the sender's key has no message"])
    expect(got.after).toEqual({ count: 0, seq: 0 })
    expect(got.keys.map(Option.isSome)).toEqual([true, true])
    expect(await h.rows(file, "select i, length(sender_key) as bytes from everchat_msg order by i")).toEqual([{ i: 0, bytes: 128 }, { i: 1, bytes: 1 }, { i: 2, bytes: 94 }])
  })

  test("keyed: a keyed append after an append that ended with more 1 fails with StoreError and writes nothing; the same append with no key passes, and a key after the message's last page passes", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* append(store, [{ kind: "user", text: "page one", more: true }])
      const before = yield* Effect.promise(() => counts(file))
      const keyed = yield* Effect.flip(keyedSay(store, ["not a start"], "key-continued"))
      const alone = yield* Effect.flip(append(store, [{ kind: "user", text: "not a start" }], "key-continued"))
      const after = yield* Effect.promise(() => counts(file))
      const plain = yield* append(store, [{ kind: "user", text: "page two" }])
      const later = yield* keyedSay(store, ["a start"], "key-continued")
      return { before, keyed, alone, after, plain, later, found: yield* store.keyed("key-continued") }
    }))
    for (const error of [got.keyed, got.alone]) {
      expect(error).toBeInstanceOf(StoreError)
      expect([(error as StoreError).op, String((error as StoreError).cause)]).toEqual(["append", "Error: the sender's key is not at a message's start"])
    }
    expect(got.before).toEqual({ messages: 1, events: 0, seq: 0 })
    expect(got.after).toEqual(got.before)
    expect(got.plain.map((message) => [message.i, message.text, message.more])).toEqual([[1, "page two", false]])
    expect(got.later).toBe(1)
    expect(Option.map(got.found, (one) => [one.messages.map((page) => [page.i, page.text]), one.accepted])).toEqual(Option.some([[[2, "a start"]], 1]))
    expect(await h.rows(file, "select i, more, sender_key from everchat_msg order by i")).toEqual([
      { i: 0, more: 1, sender_key: null },
      { i: 1, more: 0, sender_key: null },
      { i: 2, more: 0, sender_key: "key-continued" }
    ])
  })

  test("keyed: an event of another type whose msg is the keyed message's first page is not its accepted: keyed gives the accepted number", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const accepted = yield* keyedSay(store, ["the message", "its second page"], "key-typed")
      // A `message` event over both pages, the chat's next: no member writes
      // one (a logged page's `message` event is that page's own), so plain
      // SQL does.
      yield* Effect.promise(() => h.write(file, "insert into everchat_event (chat, n, type, msg, msg_last, created) values (1, 2, 'message', 0, 1, 1)"))
      yield* Effect.promise(() => h.write(file, "update everchat_chat set seq = 2 where id = 1"))
      return { accepted, other: (yield* store.chat).seq, keyed: yield* store.keyed("key-typed") }
    }))
    expect([got.accepted, got.other]).toEqual([1, 2])
    expect(await h.rows(file, "select n, type, msg from everchat_event order by n")).toEqual([{ n: 1, type: "accepted", msg: 0 }, { n: 2, type: "message", msg: 0 }])
    expect(Option.map(got.keyed, (one) => one.accepted)).toEqual(Option.some(1))
  })

  test("keyed: a key of another form than append takes gives none on a chat with a message keyed k: é, U+00A0, k with a space after or before, the empty key and 129 bytes; k gives its message", async () => {
    const file = h.newFile()
    const others = ["é", "\u00a0", "k ", " k", "", "k".repeat(129)]
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const accepted = yield* keyedSay(store, ["the message"], "k")
      // Each answer as a text, so that one wrong answer does not hide the
      // others: none, a message's texts, or the failure: the store's error,
      // its cause's class, and the database's own error under it (its
      // number, where the driver gives one, and its text).
      const failure = (error: unknown) => {
        const cause = error instanceof StoreError ? error.cause : error
        const driver = SqlError.isSqlError(cause) ? (cause.reason.cause as { errno?: unknown; message?: unknown } | undefined) : undefined
        return [String(error), SqlError.isSqlError(cause) ? cause.reason._tag : "", driver === undefined ? "" : `${String(driver.errno ?? "-")} ${String(driver.message)}`].join(" | ")
      }
      const answer = (key: string) =>
        Effect.map(Effect.exit(store.keyed(key)), (exit) =>
          Exit.isSuccess(exit)
            ? Option.match(exit.value, { onNone: () => "none", onSome: (one) => "message " + one.messages.map((page) => page.text).join("|") })
            : "fail " + failure(Cause.squash(exit.cause)))
      return { accepted, others: yield* Effect.forEach(others, answer), k: yield* store.keyed("k") }
    }))
    expect(got.others).toEqual(others.map(() => "none"))
    expect(Option.map(got.k, (one) => [one.messages.map((page) => page.text), one.accepted])).toEqual(Option.some([["the message"], got.accepted]))
  })
}
