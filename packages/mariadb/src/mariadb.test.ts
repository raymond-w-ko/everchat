// Tests of the store on MariaDB (mariadb.ts): MariaDB's dialect and the tag
// `Chats` over the store's client, on each server that `EVERCHAT_MARIADB`
// names (`just test-mariadb` gives 10.11 and 11.8): one server for each
// version, started under the file's temporary directory before its cases
// and stopped after them. Each case makes a schema of its own from the
// repository's files (`tests/schema.ts`), with a random name, and builds
// the layers for it.
//
// - The story: a chat made, its store, writes of several kinds, the
//   launch's end, and the reads of them through `Chats`.
// - The numbers: two fibers of one chat, each with 100 appends and 100
//   events, over the pool: each number once and in order.
// - `pickOf`: a pick that another connection puts in just before the
//   dialect's insert (outside a transaction: its id; inside one whose
//   snapshot is older: `PickRaced`), and eight `pickOf` of one new pick at
//   once.
// - A pick's race in a write (the same hook): each write that makes a pick
//   alone, the four forms of the store's transaction that hold one, a body
//   that counts its runs, and eight chats that start a turn with one new
//   pick at once, three times: each passes in its second run, with that
//   pick, and the pick has one row. A body with two new picks passes in
//   three runs; one with three fails with the store's error over
//   `PickRaced` and leaves no row of its own; a member inside a
//   transaction that is not the store's own fails so too, and writes
//   nothing.
// - `putView`: the same values two times, another value, and two writes of
//   one new key at once, ordered by the test's hook.
// - `version`, `ownerLive` (a launch left open is closed as a crash),
//   `beforeWrite` (a chat whose row is gone; the lock as each write's first
//   statement), the ids that are no UUID, the lock's wait (1205), three
//   once-only acts under contention, and two stores of one chat at once.
//
// A statement's trace and the test's hooks are `effect`'s
// `Statement.CurrentTransformer`, which each statement of the store passes
// through before it runs. No case asserts a time or waits on the clock: the
// one wait is the server's own (`innodb_lock_wait_timeout`, set to 1
// globally in its case before its layer is built, and set back after it).
//
// With the variable not there (the unit tier, the scoped check), the cases
// skip, and their name says so; set with no path in it, one case fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer, Option, Scope } from "effect"
import { SqlClient, SqlError, Statement } from "effect/sql"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type LaunchInput, type Pick, type Store } from "@everchat/core/store"
import { ProcessAlive } from "@everchat/sqlite/bun"
import { uuidBytes } from "@everchat/sqlite/sql"
import { make } from "../tests/schema.ts"
import { type Server, serverPaths, start, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { chatsLayer, chatsLayerNoDatabase, MARIADB } from "./mariadb.ts"
import { errnoOf, session } from "./session.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a start or a stop of a server, and of a case: no
// measure of speed.
const SLOW = 4 * WAIT_MAX

const PICK: Pick = { vendor: "vendor-a", model: "model-a", effort: "medium", speed: "slow" }
const LAUNCH: LaunchInput = { pid: process.pid, host: "host-a", cwd: "/work", version: "0.0.0-test", runTag: "tag" }

// A routine's wake-up, and the hour.
const ROUTINE = { text: "stand up", cron: "0 9 * * 1-5", zone: "Europe/Berlin", first: 1_800_000_000_000 }
const H = 3_600_000

// The version that a server's Nix output path names: `...-mariadb-server-10.11.18`.
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

// A new schema's name for a case.
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// The lock of a chat's row, as `beforeWrite` sends it.
const LOCK = "select id from everchat_chat where id = ? and tenant = ? for update"

// A statement's text with its spaces made one.
const flat = (text: string) => text.replace(/\s+/g, " ").trim()

// What an error is, as a text that a case compares: its class, and for the
// store's error its op and its cause, for the client's its reason and the
// server's number.
const told = (error: unknown): string => {
  if (SqlError.isSqlError(error)) return `SqlError ${error.reason._tag} ${errnoOf(error) ?? "-"}`
  if (typeof error === "object" && error !== null && "_tag" in error) {
    if (error._tag === "StoreError" && "op" in error && "cause" in error) return `StoreError ${String(error.op)}: ${told(error.cause)}`
    return String(error._tag)
  }
  return error instanceof Error ? error.message : String(error)
}

// How an effect ended, as a text: its value, its failure (`told`), or a
// defect. A failure is no throw: under a mutant, the case fails by an
// assertion.
const ended = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return "ok " + JSON.stringify(exit.value ?? null)
  const reason = exit.cause.reasons[0]
  if (reason?._tag === "Fail") return "fail " + told(reason.error)
  return "defect " + String(exit.cause)
}

// The server's error number somewhere under a failure's causes.
const errnoUnder = (exit: Exit.Exit<unknown, unknown>): number | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  const reason = exit.cause.reasons[0]
  let error: unknown = reason?._tag === "Fail" ? reason.error : undefined
  for (let depth = 0; depth < 4 && error !== undefined; depth++) {
    if (SqlError.isSqlError(error)) return errnoOf(error)
    error = typeof error === "object" && error !== null && "cause" in error ? error.cause : undefined
  }
  return undefined
}

// The first statement of a launch's run (`find`) and of a make's (the
// tenant's row), as a trace has them.
const FIND = "select id from everchat_chat where tenant = ? and uuid = ?"
const TENANT = "select id from everchat_tenant where id = ?"

// A statement's trace: each statement's text, in the order that they run.
const tracing = (into: Array<string>): Statement.Transformer => (self) =>
  Effect.sync(() => {
    into.push(flat(self.compile()[0]))
    return self
  })

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/mariadb.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

for (const server of PATHS) {
  const version = versionOf(server)
  describe(`the store on MariaDB ${version} (${server})`, () => {
    let started: Server | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
    }, SLOW)
    afterAll(async () => {
      await started?.stop()
    }, SLOW)

    const one = (): Server => {
      if (started === undefined) throw new Error("the file's server did not start")
      return started
    }

    // A new schema of the store, from the files, with the seed.
    const schema = async () => {
      const name = named()
      await make(one(), name)
      return name
    }

    const options = (name: string) => ({ socket: one().socket, user: "root", schema: name })

    // Runs `body` with `Chats` and the store's client over the schema
    // `name`, one pool for both, built for this run and closed after it,
    // in a scope that closes at its end: how it ended.
    const run = <A, E>(name: string, body: Effect.Effect<A, E, Chats | SqlClient.SqlClient | Scope.Scope>) =>
      Effect.runPromise(Effect.exit(Effect.scoped(body).pipe(Effect.provide(chatsLayerNoDatabase.pipe(Layer.provideMerge(session(options(name))))))))

    // The rows of a query as root, one line each.
    const lines = async (name: string, query: string) => (await one().query(`use ${name}; ${query}`)).split("\n").filter((line) => line !== "")

    // The chat's id in the database, by its UUID.
    const idOf = (sql: SqlClient.SqlClient, chat: string) =>
      Effect.map(sql<{ id: number }>`select id from everchat_chat where uuid = ${uuidBytes(chat)}`, (rows) => rows[0]!.id)

    test("the story: a chat made, its store, writes of several kinds, the launch's end, and the reads of them equal what was written", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.exit(Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        const written = yield* Effect.scoped(Effect.gen(function*() {
          const store = yield* chats.store(tenant, chat, LAUNCH)
          const messages = yield* store.append([{ kind: "user", text: "hello" }, { kind: "asst", text: "world", more: true }])
          const nodes = yield* store.putNodes([{ l: 0, i: 0, text: "a" }, { l: 0, i: 1, text: "b" }])
          yield* store.putView({ name: "chat", parts: [[0, 0]], batch: true })
          yield* store.putView({ name: "chat", parts: [[0, 0], [0, 1]], batch: false })
          const turn = yield* store.startTurn({ pick: PICK, head: "{}", firstMsg: 0 })
          const call = yield* store.startCall({ turn: turn.id, vendorId: "call_1", fn: "run", input: "return 1" })
          const events = [yield* store.addEvent({ type: "accepted", msg: 0, msgLast: 1 }), yield* store.addEvent({ type: "start", turn: turn.id })]
          return { launch: store.launch, messages, nodes, turn, call, events }
        }))
        const reads = yield* chats.reads(tenant, chat)
        return {
          chat,
          written,
          row: yield* reads.chat,
          messages: yield* reads.messages(0, 10),
          nodes: yield* reads.nodesIn(0, 0, 10),
          view: Option.getOrUndefined(yield* reads.view("chat")),
          turn: Option.getOrUndefined(yield* reads.turn(written.turn.id)),
          calls: yield* reads.calls(written.turn.id),
          events: yield* reads.eventsAfter(0, 100),
          launches: yield* reads.launches(10)
        }
      }).pipe(Effect.provide(chatsLayer(options(name))))))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { chat, written, row, messages, nodes, view, turn, calls, events, launches } = got.value
      expect({ uuid: row.uuid, pick: row.pick, seq: row.seq }).toEqual({ uuid: chat, pick: PICK, seq: 2 })
      expect(messages).toEqual(written.messages)
      expect(nodes).toEqual(written.nodes)
      expect(view).toEqual({ name: "chat", parts: [[0, 0], [0, 1]], batch: false })
      expect(turn).toEqual(written.turn)
      expect(calls.map(({ id, turn, parent, vendorId, fn, input, status }) => ({ id, turn, parent, vendorId, fn, input, status }))).toEqual([
        { id: written.call, turn: written.turn.id, parent: null, vendorId: "call_1", fn: "run", input: "return 1", status: "running" }
      ])
      expect(written.events).toEqual([1, 2])
      expect(events).toEqual([
        { type: "accepted", n: 1, messages: written.messages },
        { type: "start", n: 2, turn: written.turn.id }
      ])
      expect(launches.map(({ id, pid, host, why }) => ({ id, pid, host, why }))).toEqual([{ id: written.launch.id, pid: LAUNCH.pid, host: LAUNCH.host, why: "exit" }])
      expect(launches[0]?.ended).not.toBeNull()
    }, SLOW)

    test("the numbers: two fibers of one chat, each with 100 appends and 100 events over the pool, give each message's and event's number once and in order, and seq is the count", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        const store = yield* chats.store(tenant, chat, LAUNCH)
        const fiber = (f: number) =>
          Effect.forEach(Array.from({ length: 100 }, (_, k) => k), (k) =>
            Effect.gen(function*() {
              const [message] = yield* store.append([{ kind: "user", text: `${f}:${k}` }])
              const n = yield* store.addEvent({ type: "message", msg: message!.i, msgLast: message!.i })
              return { i: message!.i, n }
            }))
        const both = yield* Effect.all([fiber(0), fiber(1)], { concurrency: 2 })
        return { both, messages: yield* store.messages(0, 1000), events: yield* store.eventsAfter(0, 1000), seq: (yield* store.chat).seq }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { both, messages, events, seq } = got.value
      const all = Array.from({ length: 200 }, (_, k) => k)
      expect(messages.map((message) => message.i)).toEqual(all)
      expect(events.map((event) => event.n)).toEqual(all.map((k) => k + 1))
      expect(seq).toBe(200)
      for (const [f, mine] of both.entries()) {
        // Each fiber's numbers rise in the order of its writes, and its
        // texts are where its numbers say.
        expect(mine.map((one) => one.i)).toEqual(mine.map((one) => one.i).toSorted((a, b) => a - b))
        expect(mine.map((one) => one.n)).toEqual(mine.map((one) => one.n).toSorted((a, b) => a - b))
        expect(mine.map((one) => messages[one.i]?.text)).toEqual(mine.map((_, k) => `${f}:${k}`))
      }
      expect(events.map((event) => (event.type === "message" ? event.message.i : -1)).toSorted((a, b) => a - b)).toEqual(all)
    }, SLOW)

    test("pickOf: a pick that another connection puts in just before its insert gives that row's id outside a transaction, and PickRaced inside one whose snapshot is older; eight pickOf of one new pick at once give one id, inside transactions the id or PickRaced", async () => {
      const name = await schema()
      const picks = { outside: { ...PICK, model: "outside" }, inside: { ...PICK, model: "inside" }, eight: { ...PICK, model: "eight" }, eightInside: { ...PICK, model: "eight-inside" } }
      // The hook: before the dialect's insert of the pick `model`, the
      // server's root puts the same pick in, through its own connection.
      const putBefore = (model: string): Statement.Transformer => (self) =>
        Effect.gen(function*() {
          if (flat(self.compile()[0]).startsWith("insert into everchat_pick") && self.compile()[1].includes(model)) {
            yield* Effect.promise(() =>
              one().query(`use ${name}; insert into everchat_pick (vendor, model, effort, speed, created) values ('${PICK.vendor}', '${model}', '${PICK.effort}', '${PICK.speed}', 1)`)
            )
          }
          return self
        })
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const outside = yield* Effect.exit(MARIADB.pickOf(sql, picks.outside).pipe(Effect.provideService(Statement.CurrentTransformer, putBefore("outside"))))
        const inside = yield* Effect.exit(sql.withTransaction(MARIADB.pickOf(sql, picks.inside)).pipe(Effect.provideService(Statement.CurrentTransformer, putBefore("inside"))))
        const eight = yield* Effect.forEach(Array.from({ length: 8 }), () => Effect.exit(MARIADB.pickOf(sql, picks.eight)), { concurrency: "unbounded" })
        const eightInside = yield* Effect.forEach(Array.from({ length: 8 }), () => Effect.exit(sql.withTransaction(MARIADB.pickOf(sql, picks.eightInside))), {
          concurrency: "unbounded"
        })
        // Each transaction of the eight committed nothing but the pick: one
        // that met another's commit fails with PickRaced, the others give
        // the id.
        return { outside: ended(outside), inside: ended(inside), eight: eight.map(ended), eightInside: eightInside.map(ended) }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const rows = await lines(name, "select model, id, created from everchat_pick order by model")
      const idOfModel = (model: string) => rows.find((line) => line.startsWith(model + "\t"))?.split("\t")[1]
      // The root's rows (created 1), and their ids as the dialect gave them.
      expect(rows.filter((line) => line.endsWith("\t1")).map((line) => line.split("\t")[0])).toEqual(["inside", "outside"])
      expect(got.value.outside).toBe(`ok ${idOfModel("outside")}`)
      expect(got.value.inside).toBe("fail PickRaced")
      expect(got.value.eight).toEqual(Array.from({ length: 8 }, () => `ok ${idOfModel("eight")}`))
      const gave = got.value.eightInside.filter((one) => one !== "fail PickRaced")
      expect(gave.length).toBeGreaterThan(0)
      expect(gave).toEqual(gave.map(() => `ok ${idOfModel("eight-inside")}`))
      expect(rows.map((line) => line.split("\t")[0])).toEqual(["eight", "eight-inside", "inside", "outside"])
    }, SLOW)

    // A pick's race in a write. The hook: before the dialect's first insert
    // of a pick whose model is one of `models`, the server's root puts the
    // same pick in (created 1), through its own connection, and commits it;
    // once for each model.
    const putPicksBefore = (name: string, models: ReadonlyArray<string>): Statement.Transformer => {
      const put = new Set<string>()
      return (self) =>
        Effect.gen(function*() {
          const [text, params] = self.compile()
          const model = models.find((one) => params.includes(one) && !put.has(one))
          if (flat(text).startsWith("insert into everchat_pick") && model !== undefined) {
            put.add(model)
            yield* Effect.promise(() =>
              one().query(`use ${name}; insert into everchat_pick (vendor, model, effort, speed, created) values ('${PICK.vendor}', '${model}', '${PICK.effort}', '${PICK.speed}', 1)`)
            )
          }
          return self
        })
    }

    // `write` under the hook for `models`, each statement traced: how it
    // ended, how many times it ran (`start`, the first statement of each of
    // its runs: the chat's lock for a write of a chat) and how many times
    // it inserted a pick.
    const racing = <A, E>(name: string, models: ReadonlyArray<string>, start: string, write: Effect.Effect<A, E>) =>
      Effect.gen(function*() {
        const said: Array<string> = []
        const hook = putPicksBefore(name, models)
        const exit = yield* Effect.exit(write.pipe(Effect.provideService(Statement.CurrentTransformer, (self, sql, fiber, span) =>
          Effect.flatMap(tracing(said)(self, sql, fiber, span), (traced) => hook(traced, sql, fiber, span)))))
        return { exit: ended(exit), runs: said.filter((text) => text === start).length, inserts: said.filter((text) => text.startsWith("insert into everchat_pick")).length }
      })

    const pickOf = (model: string): Pick => ({ ...PICK, model })
    const usageOf = (model: string) => ({ served: "turn" as const, pick: pickOf(model), input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })

    // A new chat of a new tenant, and its store for a launch.
    const opened = Effect.gen(function*() {
      const chats = yield* Chats
      const tenant = crypto.randomUUID()
      const chat = yield* chats.make(tenant, PICK)
      return { tenant, chat, store: yield* chats.store(tenant, chat, LAUNCH) }
    })

    // Each pick's model and its rows' count, but the chats' first pick.
    const pickCounts = (name: string) => lines(name, "select model, count(*), min(created) from everchat_pick where model <> 'model-a' group by model order by model")

    test("a pick's race in a write: with the pick put in by another connection just before the dialect's insert, startTurn, setPick, addUsage, a launch with a pick and Chats.make each pass with that pick in two runs, and the pick has one row; eight chats of eight tenants start a turn with one new pick at once, three times, and each passes with it", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const a = yield* opened
        const turn = yield* racing(name, ["turn"], LOCK, Effect.map(a.store.startTurn({ pick: pickOf("turn"), head: "{}", firstMsg: 0 }), (one) => one.pick.model))
        const b = yield* opened
        const setPick = yield* racing(name, ["set"], LOCK, Effect.andThen(b.store.setPick(pickOf("set")), Effect.map(b.store.chat, (chat) => chat.pick.model)))
        const c = yield* opened
        const usage = yield* racing(name, ["usage"], LOCK, Effect.andThen(c.store.addUsage(usageOf("usage")), Effect.map(c.store.usage(), (rows) => rows.map((row) => row.pick.model))))
        const tenant = crypto.randomUUID()
        const chat = yield* chats.make(tenant, PICK)
        const launch = yield* racing(name, ["launch"], FIND, Effect.scoped(Effect.map(chats.store(tenant, chat, { ...LAUNCH, pick: pickOf("launch") }), (store) => store.launch.pick?.model)))
        const launches = (yield* (yield* chats.reads(tenant, chat)).launches(10)).map(({ id, why }) => ({ id, why }))
        const made = yield* racing(name, ["make"], TENANT, Effect.flatMap(chats.make(crypto.randomUUID(), pickOf("make")), (uuid) => Effect.succeed(uuid.length)))
        const eight: Array<string> = []
        for (let round = 0; round < 3; round++) {
          const pick = pickOf(`eight-${round}`)
          const stores = yield* Effect.forEach(Array.from({ length: 8 }), () => opened)
          const all = yield* Effect.forEach(stores, ({ store }) => Effect.exit(Effect.map(store.startTurn({ pick, head: "{}", firstMsg: 0 }), (one) => one.pick.model)), {
            concurrency: "unbounded"
          })
          eight.push(...all.map(ended))
        }
        return { turn, setPick, usage, launch, launches, made, eight }
      }))
      expect(ended(got)).toStartWith("ok")
      if (!Exit.isSuccess(got)) return
      // Each write ran twice, and inserted the pick once: its second run
      // found the root's row.
      expect(got.value.turn).toEqual({ exit: `ok "turn"`, runs: 2, inserts: 1 })
      expect(got.value.setPick).toEqual({ exit: `ok "set"`, runs: 2, inserts: 1 })
      expect(got.value.usage).toEqual({ exit: `ok ["usage"]`, runs: 2, inserts: 1 })
      expect(got.value.launch).toEqual({ exit: `ok "launch"`, runs: 2, inserts: 1 })
      // One launch's row (its end registered once), ended at the scope.
      expect(got.value.launches).toEqual([{ id: 1, why: "exit" }])
      expect(got.value.made).toEqual({ exit: "ok 36", runs: 2, inserts: 1 })
      expect(got.value.eight).toEqual(Array.from({ length: 24 }, (_, k) => `ok "eight-${Math.floor(k / 8)}"`))
      const counts = await pickCounts(name)
      expect(counts.map((line) => line.split("\t").slice(0, 2).join("\t"))).toEqual(
        ["eight-0", "eight-1", "eight-2", "launch", "make", "set", "turn", "usage"].map((model) => `${model}\t1`)
      )
      // The raced picks are the root's rows.
      expect(counts.filter((line) => line.endsWith("\t1")).map((line) => line.split("\t")[0])).toEqual(["launch", "make", "set", "turn", "usage"])
    }, SLOW)

    test("a pick's race in the store's transaction: transaction(setPick; chat), transaction(chat; startTurn), transaction(count; addUsage) and transaction(addUsage; usage) each pass with the raced pick in two runs and one insert of it; a body that counts its runs runs twice under the hook and once with the pick there", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const forms: Record<string, (store: typeof Store.Service, model: string) => Effect.Effect<unknown, unknown>> = {
          setPickChat: (store: typeof Store.Service, model: string) => store.transaction(Effect.andThen(store.setPick(pickOf(model)), Effect.map(store.chat, (chat) => chat.pick.model))),
          chatStartTurn: (store: typeof Store.Service, model: string) =>
            store.transaction(Effect.andThen(store.chat, Effect.map(store.startTurn({ pick: pickOf(model), head: "{}", firstMsg: 0 }), (one) => one.pick.model))),
          countAddUsage: (store: typeof Store.Service, model: string) => store.transaction(Effect.andThen(store.count, Effect.as(store.addUsage(usageOf(model)), model))),
          addUsageUsage: (store: typeof Store.Service, model: string) => store.transaction(Effect.andThen(store.addUsage(usageOf(model)), Effect.map(store.usage(), (rows) => rows.map((row) => row.pick.model))))
        }
        const composed: Record<string, unknown> = {}
        for (const [form, write] of Object.entries(forms)) {
          const { store } = yield* opened
          composed[form] = yield* racing(name, [form], LOCK, write(store, form))
        }
        // The body counts its own runs.
        const { store } = yield* opened
        let runs = 0
        const counted = store.transaction(Effect.andThen(Effect.sync(() => runs++), Effect.map(store.startTurn({ pick: pickOf("counted"), head: "{}", firstMsg: 0 }), (one) => one.pick.model)))
        const hooked = yield* racing(name, ["counted"], LOCK, counted)
        const underHook = runs
        runs = 0
        const there = yield* racing(name, ["counted"], LOCK, counted)
        return { composed, counted: { hooked, underHook, there, withPick: runs } }
      }))
      expect(ended(got)).toStartWith("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.composed).toEqual({
        setPickChat: { exit: `ok "setPickChat"`, runs: 2, inserts: 1 },
        chatStartTurn: { exit: `ok "chatStartTurn"`, runs: 2, inserts: 1 },
        countAddUsage: { exit: `ok "countAddUsage"`, runs: 2, inserts: 1 },
        addUsageUsage: { exit: `ok ["addUsageUsage"]`, runs: 2, inserts: 1 }
      })
      expect(got.value.counted).toEqual({
        hooked: { exit: `ok "counted"`, runs: 2, inserts: 1 },
        underHook: 2,
        there: { exit: `ok "counted"`, runs: 1, inserts: 0 },
        withPick: 1
      })
      expect((await pickCounts(name)).map((line) => line.split("\t").slice(0, 2).join("\t"))).toEqual(
        ["addUsageUsage", "chatStartTurn", "counted", "countAddUsage", "setPickChat"].toSorted().map((model) => `${model}\t1`)
      )
    }, SLOW)

    test("a pick's race, the bound of runs: a body of the store's transaction with two new picks, both raced, passes in three runs with one row of each pick; one with three fails in three runs with the store's error over PickRaced, and no row of the body's stays", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        // A turn with the pick `turn`, a usage row with `usage`, and the
        // chat's pick `set` when it is given: a run fails at each pick
        // that the root put in after its snapshot.
        const body = (store: typeof Store.Service, models: { turn: string; usage: string; set?: string }, counted: { runs: number }) =>
          store.transaction(Effect.gen(function*() {
            counted.runs++
            const turn = yield* store.startTurn({ pick: pickOf(models.turn), head: "{}", firstMsg: 0 })
            yield* store.addUsage({ ...usageOf(models.usage), turn: turn.id })
            if (models.set !== undefined) yield* store.setPick(pickOf(models.set))
            return turn.pick.model
          }))
        const two = yield* opened
        const twoRuns = { runs: 0 }
        const twoPicks = yield* racing(name, ["two-turn", "two-usage"], LOCK, body(two.store, { turn: "two-turn", usage: "two-usage" }, twoRuns))
        const twoRows = { turns: (yield* two.store.turns(null, 10)).map((turn) => turn.pick.model), usage: (yield* two.store.usage()).map((row) => row.pick.model) }
        const three = yield* opened
        const threeRuns = { runs: 0 }
        const threePicks = yield* racing(name, ["three-turn", "three-usage", "three-set"], LOCK, body(three.store, { turn: "three-turn", usage: "three-usage", set: "three-set" }, threeRuns))
        const id = yield* idOf(sql, three.chat)
        const [left] = yield* sql<{ turns: number; usages: number }>`
          select (select count(*) from everchat_turn where chat = ${id}) as turns, (select count(*) from everchat_usage where chat = ${id}) as usages`
        return { twoPicks, twoRuns: twoRuns.runs, twoRows, threePicks, threeRuns: threeRuns.runs, left, pick: (yield* three.store.chat).pick.model }
      }))
      expect(ended(got)).toStartWith("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.twoPicks).toEqual({ exit: `ok "two-turn"`, runs: 3, inserts: 2 })
      expect(got.value.twoRuns).toBe(3)
      expect(got.value.twoRows).toEqual({ turns: ["two-turn"], usage: ["two-usage"] })
      expect(got.value.threePicks).toEqual({ exit: "fail StoreError setPick: PickRaced", runs: 3, inserts: 3 })
      expect(got.value.threeRuns).toBe(3)
      expect(got.value.left).toEqual({ turns: 0, usages: 0 })
      expect(got.value.pick).toBe(PICK.model)
      // Each pick has one row; the three of the failed body are the root's.
      expect(await pickCounts(name)).toEqual(["three-set", "three-turn", "three-usage", "two-turn", "two-usage"].map((model) => `${model}\t1\t1`))
    }, SLOW)

    test("a pick's race inside a transaction that is not the store's own: the member fails with the store's error over PickRaced and writes nothing; the transaction around it goes on", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const { chat, store } = yield* opened
        const id = yield* idOf(sql, chat)
        const inside = yield* racing(name, ["foreign"], LOCK, sql.withTransaction(Effect.exit(store.startTurn({ pick: pickOf("foreign"), head: "{}", firstMsg: 0 }))).pipe(Effect.map(ended)))
        const [left] = yield* sql<{ turns: number }>`select count(*) as turns from everchat_turn where chat = ${id}`
        return { inside, left }
      }))
      expect(ended(got)).toStartWith("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.inside).toEqual({ exit: `ok "fail StoreError startTurn: PickRaced"`, runs: 1, inserts: 1 })
      expect(got.value.left).toEqual({ turns: 0 })
      expect(await pickCounts(name)).toEqual(["foreign\t1\t1"])
    }, SLOW)

    test("putView: the same values two times leave one row and the second is one update; another value changes it; two writes of one new key at once give one row, the last value, and no error", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const at = { created: 1, updated: 1 }
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chat = yield* idOf(sql, yield* (yield* Chats).make(tenant, PICK))
        const first: Array<string> = []
        const second: Array<string> = []
        const third: Array<string> = []
        const row = { chat, name: "chat" as const, parts: "[[0,0]]", batch: 0 as const, ...at }
        const results = [
          ended(yield* Effect.exit(MARIADB.putView(sql, row).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(first))))),
          ended(yield* Effect.exit(MARIADB.putView(sql, row).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(second))))),
          ended(yield* Effect.exit(MARIADB.putView(sql, { ...row, parts: "[[0,1]]", batch: 1, updated: 2 }).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(third)))))
        ]
        const afterThree = yield* sql`select name, parts, batch, created, updated from everchat_view where chat = ${chat}`
        // Two writes of the key (chat, seen), A and B, at once. The hook
        // holds each insert: A's until B has reached its insert (so both
        // updates matched no row), B's until A's write has ended. So B's
        // insert fails with 1062, and B updates the row that A made.
        const bAtInsert = yield* Deferred.make<void>()
        const aDone = yield* Deferred.make<void>()
        const traceB: Array<string> = []
        const hold: Statement.Transformer = (self) =>
          Effect.gen(function*() {
            const [text, params] = self.compile()
            if (flat(text).startsWith("insert into everchat_view")) {
              if (params.includes("[[1,0]]")) yield* Deferred.await(bAtInsert)
              if (params.includes("[[2,0]]")) {
                yield* Deferred.succeed(bAtInsert, undefined)
                yield* Deferred.await(aDone)
              }
            }
            if (params.includes("[[2,0]]")) traceB.push(flat(text).split(" ")[0]!)
            return self
          })
        const seen = { chat, name: "seen" as const, batch: 0 as const, ...at }
        const [a, b] = yield* Effect.all([
          Effect.exit(MARIADB.putView(sql, { ...seen, parts: "[[1,0]]" })).pipe(Effect.tap(() => Deferred.succeed(aDone, undefined))),
          Effect.exit(MARIADB.putView(sql, { ...seen, parts: "[[2,0]]", updated: 2 }))
        ], { concurrency: 2 }).pipe(Effect.provideService(Statement.CurrentTransformer, hold))
        const afterTwo = yield* sql`select name, parts, batch, created, updated from everchat_view where chat = ${chat} and name = 'seen'`
        return { results, first: first.map((text) => text.split(" ")[0]), second: second.map((text) => text.split(" ")[0]), third: third.map((text) => text.split(" ")[0]), afterThree, two: [ended(a!), ended(b!)], traceB, afterTwo }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { results, first, second, third, afterThree, two, traceB, afterTwo } = got.value
      expect(results).toEqual(["ok null", "ok null", "ok null"])
      // The first write: no row, so an insert; the second, of the same
      // values: the key matched its row, which did not change, and no insert.
      expect(first).toEqual(["update", "insert"])
      expect(second).toEqual(["update"])
      expect(third).toEqual(["update"])
      expect(afterThree).toEqual([{ name: "chat", parts: "[[0,1]]", batch: 1, created: 1, updated: 2 }])
      expect(two).toEqual(["ok null", "ok null"])
      expect(traceB).toEqual(["update", "insert", "update"])
      expect(afterTwo).toEqual([{ name: "seen", parts: "[[2,0]]", batch: 0, created: 1, updated: 2 }])
    }, SLOW)

    test("version fails with the store's error, which says that the store on MariaDB has no such number", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const reads = yield* chats.reads(tenant, yield* chats.make(tenant, PICK))
        return yield* Effect.exit(reads.version)
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect(ended(got.value)).toBe("fail StoreError version: StoreError version: the store on MariaDB has no version number: SQLite's data_version has no counterpart there")
    }, SLOW)

    test("ownerLive: a launch left open is closed as a crash by the next store of that chat, and no one asks whether its process runs", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const asked: Array<number> = []
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        // The first launch's scope is never closed: its launch stays open.
        const left = yield* Scope.make()
        const first = yield* chats.store(tenant, chat, { ...LAUNCH, pid: process.pid }).pipe(Effect.provideService(Scope.Scope, left))
        const second = yield* Effect.exit(chats.store(tenant, chat, { ...LAUNCH, pid: process.pid + 1 }))
        const launches = yield* (yield* chats.reads(tenant, chat)).launches(10)
        return { first: first.launch.id, second: ended(Exit.map(second, (store) => store.launch.id)), launches: launches.map(({ id, ended, why }) => ({ id, open: ended === null, why })) }
      }).pipe(Effect.provideService(ProcessAlive, (pid) => {
        asked.push(pid)
        return true
      })))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.second).toBe("ok 2")
      expect(got.value.launches).toEqual([{ id: 2, open: true, why: null }, { id: 1, open: false, why: "crash" }])
      expect(asked).toEqual([])
    }, SLOW)

    test("beforeWrite: a write of a chat whose row the root deleted fails with the store's error and writes nothing", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        const id = yield* idOf(sql, chat)
        const store = yield* chats.store(tenant, chat, LAUNCH)
        yield* Effect.promise(() => one().query(`use ${name}; delete from everchat_chat where id = ${id}`))
        const writes = [
          ended(yield* Effect.exit(store.append([{ kind: "user", text: "lost" }]))),
          ended(yield* Effect.exit(store.putView({ name: "chat", parts: [[0, 0]], batch: false }))),
          ended(yield* Effect.exit(store.addEvent({ type: "start", turn: 1 })))
        ]
        const counts = yield* sql<{ msg: number; view: number; event: number; chat: number }>`
          select (select count(*) from everchat_msg where chat = ${id}) as msg, (select count(*) from everchat_view where chat = ${id}) as view,
                 (select count(*) from everchat_event where chat = ${id}) as event, (select count(*) from everchat_chat where id = ${id}) as chat`
        return { writes, counts: counts[0] }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const gone = "StoreError lock: the chat is not there: its row is gone"
      expect(got.value.writes).toEqual([`fail StoreError append: ${gone}`, `fail StoreError putView: ${gone}`, `fail StoreError addEvent: ${gone}`])
      expect(got.value.counts).toEqual({ msg: 0, view: 0, event: 0, chat: 0 })
    }, SLOW)

    test("beforeWrite: the chat's lock is the first statement of each of three writes, once, and Chats.make sends none", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const madeTrace: Array<string> = []
        const chat = yield* chats.make(tenant, PICK).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(madeTrace)))
        const store = yield* chats.store(tenant, chat, LAUNCH)
        const traces: Array<Array<string>> = [[], [], []]
        yield* store.setGoal("a goal").pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[0]!)))
        yield* store.append([{ kind: "user", text: "one" }, { kind: "asst", text: "two" }]).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[1]!)))
        yield* store.putView({ name: "chat", parts: [[0, 0]], batch: false }).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[2]!)))
        return { madeTrace, traces }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { madeTrace, traces } = got.value
      for (const trace of traces) {
        expect(trace[0]).toBe(LOCK)
        expect(trace.filter((text) => text === LOCK).length).toBe(1)
        expect(trace.length).toBeGreaterThan(1)
      }
      expect(madeTrace.filter((text) => text.includes("for update"))).toEqual([])
      expect(madeTrace[0]).toBe("select id from everchat_tenant where id = ?")
    }, SLOW)

    test("an id: a tenant that is no UUID fails make with the store's error, store and reads with NoChat, and no row of a tenant or a chat is added", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        const count = Effect.map(sql<{ tenants: number; chats: number }>`select (select count(*) from everchat_tenant) as tenants, (select count(*) from everchat_chat) as chats`, (rows) => rows[0])
        const before = yield* count
        const outcomes: Array<[string, string, string]> = []
        for (const bad of ["0123abcd", "", "0".repeat(33)]) {
          outcomes.push([
            ended(yield* Effect.exit(chats.make(bad, PICK))),
            ended(yield* Effect.exit(Effect.scoped(chats.store(bad, chat, LAUNCH)))),
            ended(yield* Effect.exit(chats.reads(bad, chat)))
          ])
        }
        return { before, outcomes, after: yield* count }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.outcomes).toEqual(Array.from({ length: 3 }, () => ["fail StoreError make: the tenant is no UUID", "fail NoChat", "fail NoChat"]))
      expect(got.value.before).toEqual({ tenants: 1, chats: 1 })
      expect(got.value.after).toEqual({ tenants: 1, chats: 1 })
    }, SLOW)

    test("the lock's wait: while the root holds the chat's row, a write fails with the store's error over 1205 and writes nothing; after the root's commit the next write passes", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const was = (await one().query("select @@global.innodb_lock_wait_timeout")).trim()
      // The wait of 1205, the server's own: set before the layer is built.
      await one().query("set global innodb_lock_wait_timeout = 1")
      try {
        const got = await run(name, Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const chats = yield* Chats
          const chat = yield* chats.make(tenant, PICK)
          const id = yield* idOf(sql, chat)
          const store = yield* chats.store(tenant, chat, LAUNCH)
          yield* store.putView({ name: "chat", parts: [[0, 0]], batch: false })
          const held = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const holder = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function*() {
            yield* sql`select id from everchat_chat where id = ${id} for update`
            yield* Deferred.succeed(held, undefined)
            yield* Deferred.await(release)
          })))
          yield* Deferred.await(held)
          const waited = yield* Effect.exit(store.putView({ name: "chat", parts: [[0, 1]], batch: true }))
          const during = (yield* store.view("chat")).pipe(Option.getOrUndefined)
          yield* Deferred.succeed(release, undefined)
          const holderEnd = ended(yield* Effect.exit(Fiber.join(holder)))
          const next = ended(yield* Effect.exit(store.putView({ name: "chat", parts: [[0, 2]], batch: false })))
          const after = (yield* store.view("chat")).pipe(Option.getOrUndefined)
          return { waited: ended(waited), errno: errnoUnder(waited), during, holderEnd, next, after }
        }))
        expect(ended(got).slice(0, 2)).toBe("ok")
        if (!Exit.isSuccess(got)) return
        expect(got.value.waited).toStartWith("fail StoreError putView: SqlError")
        expect(got.value.errno).toBe(1205)
        expect(got.value.during).toEqual({ name: "chat", parts: [[0, 0]], batch: false })
        expect(got.value.holderEnd).toBe("ok null")
        expect(got.value.next).toBe("ok null")
        expect(got.value.after).toEqual({ name: "chat", parts: [[0, 2]], batch: false })
      } finally {
        await one().query(`set global innodb_lock_wait_timeout = ${Number(was)}`)
      }
    }, SLOW)

    test("pendCall, tellApproval and fireWake: 20 calls of each at once on one chat give the answers of the same calls one after the other, with no SqlError", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        // A chat with a running function's call, an approval that ended
        // (`no`) and a message to tell it with, and a wake-up whose fire
        // waits: the three acts, each once-only.
        const ready = Effect.gen(function*() {
          const chat = yield* chats.make(tenant, PICK)
          const store = yield* chats.store(tenant, chat, LAUNCH)
          const turn = yield* store.startTurn({ pick: PICK, head: "{}", firstMsg: 0 })
          const program = yield* store.startCall({ turn: turn.id, vendorId: "call_1", fn: "run", input: "return 1" })
          const told = yield* store.startCall({ turn: turn.id, parent: program, fn: "shell", input: "[\"ls\"]" })
          const pending = yield* store.startCall({ turn: turn.id, parent: program, fn: "shell", input: "[\"rm\"]" })
          const approval = yield* store.pendCall(told, (n) => `waits ${n}`)
          yield* store.answerApproval(approval, { yes: false, who: "person" })
          const [message] = yield* store.append([{ kind: "note", text: "no" }])
          const made = yield* store.makeWake(ROUTINE, 20)
          if (made._tag !== "made") return yield* Effect.die(new Error("no wake-up made"))
          yield* store.pendWake(made.wake.id, { pending: ROUTINE.first, missed: 0, due: ROUTINE.first + H })
          const read = { pending: ROUTINE.first, missed: 0 }
          return [
            store.pendCall(pending, (n) => `waits ${n}`),
            store.tellApproval(approval, message!.i),
            store.fireWake(made.wake.id, turn.id, read)
          ] as const
        })
        const together = yield* ready
        const alone = yield* ready
        const atOnce = yield* Effect.forEach(together, (act) => Effect.forEach(Array.from({ length: 20 }), () => Effect.exit(act), { concurrency: "unbounded" }).pipe(Effect.map((all) => all.map(ended))))
        const inTurn = yield* Effect.forEach(alone, (act) => Effect.forEach(Array.from({ length: 20 }), () => Effect.exit(act)).pipe(Effect.map((all) => all.map(ended))))
        return { atOnce, inTurn }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { atOnce, inTurn } = got.value
      // One after the other: each act wins once, at its first call.
      expect(inTurn.map((all) => all.filter((one) => one.startsWith("ok")))).toEqual([["ok 2"], ["ok null"], ["ok null"]])
      expect(atOnce.map((all) => all.toSorted())).toEqual(inTurn.map((all) => all.toSorted()))
      expect(atOnce.flat().filter((one) => one.includes("SqlError") || one.includes("1020"))).toEqual([])
    }, SLOW)

    test("two Chats.store of one chat at once: each opens or fails with the store's error, the chat has at most one open launch, and each launch's number once", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        const id = yield* idOf(sql, chat)
        const rounds: Array<{ readonly outcomes: ReadonlyArray<string>; readonly open: number }> = []
        for (let round = 0; round < 5; round++) {
          const scopes = [yield* Scope.make(), yield* Scope.make()]
          const outcomes = yield* Effect.forEach(scopes, (scope) =>
            Effect.exit(chats.store(tenant, chat, LAUNCH)).pipe(Effect.map((exit) => ended(Exit.map(exit, (store) => store.launch.id))), Effect.provideService(Scope.Scope, scope)), {
            concurrency: 2
          })
          const [open] = yield* sql<{ n: number }>`select count(*) as n from everchat_launch where chat = ${id} and ended is null`
          rounds.push({ outcomes, open: open!.n })
          for (const scope of scopes) yield* Scope.close(scope, Exit.void)
        }
        const ns = (yield* sql<{ n: number }>`select n from everchat_launch where chat = ${id} order by n`).map((row) => row.n)
        return { rounds, ns }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { rounds, ns } = got.value
      for (const { outcomes, open } of rounds) {
        expect(outcomes.filter((one) => !/^ok \d+$/.test(one) && !one.startsWith("fail StoreError launch:"))).toEqual([])
        expect(outcomes.some((one) => one.startsWith("ok"))).toBe(true)
        expect(open).toBeLessThanOrEqual(1)
      }
      const opened = rounds.flatMap(({ outcomes }) => outcomes.filter((one) => one.startsWith("ok")).map((one) => Number(one.slice(3))))
      expect(new Set(opened).size).toBe(opened.length)
      expect(ns).toEqual(ns.toSorted((a, b) => a - b).filter((n, k, all) => all.indexOf(n) === k))
      expect(opened.every((n) => ns.includes(n))).toBe(true)
    }, SLOW)
  })
}
