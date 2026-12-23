// Tests of the store on MariaDB (mariadb.ts): MariaDB's dialect and the tag
// `Chats` over the store's client, on each server that `EVERCHAT_MARIADB`
// names (`just test-mariadb` gives 10.11 and 11.8): one server for each
// version, started under the file's temporary directory before its cases
// and stopped after them. Each case makes a schema of its own from the
// repository's files (`tests/schema.ts`), with a random name, and builds
// the layers for it.
//
// Each schema's lease is the harness's holding (`HELD`, `HOLD` of
// `../tests/harness.ts`), but the story's, which the product's layer takes.
//
// - The story: a chat made, its store, writes of several kinds, the
//   launch's end, and the reads of them through `Chats`.
// - The numbers: two fibers of one chat, each with 100 commits of a
//   message and its event, over the pool: each number once and in order.
// - A pick's race: a pick that another connection puts in just before the
//   dialect's insert, which then fails with 1062. Under READ COMMITTED,
//   `pickOf` gives that row's id, outside a transaction and inside one, and
//   each write that makes a pick (a commit of a message and a usage, a
//   launch, `Chats.make`) passes in one run with it, with no 1020 on 11.8;
//   eight chats that commit a usage with one new pick at once each pass
//   with it, and the pick has one row.
// - Another failure runs once: a second message of one sender's key fails
//   with 1062, after one lock of the chat, and writes nothing.
// - `putView`: the same values two times, another value, and two writes of
//   one new key at once, ordered by the test's hook.
// - `version`, `ownerLive` (a launch left open is closed as a crash),
//   `beforeWrite` (a chat whose row is gone; the lease's fence as each
//   write's first statement, and the chat's lock as its second, and a
//   transition's statements after them), the ids that are
//   no UUID, the lock's wait (1205), three once-only acts under contention
//   (`pendCall`, and the commits that tell an approval and fire a
//   wake-up), and two stores of one chat at once.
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
import { Deferred, Effect, Exit, Fiber, Layer, Option, Redacted, Scope } from "effect"
import { SqlClient, SqlError, Statement } from "effect/sql"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type Committed, type LaunchInput, type Pick } from "@everchat/core/store"
import { ProcessAlive } from "@everchat/sqlite/bun"
import { change } from "@everchat/sqlite/contract/harness"
import { putView } from "@everchat/sqlite/contract/writes"
import { uuidBytes } from "@everchat/sqlite/sql"
import { HELD, HOLD } from "../tests/harness.ts"
import { make, STAGE, texts } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { Lease } from "./lease.ts"
import { chatsLayer, chatsLayerNoDatabase, mariadbDialect } from "./mariadb.ts"
import { errnoOf, session } from "./session.ts"

// The dialect, for its members that write no transaction of their own
// (`pickOf`, `putView`): a lease whose fence runs no statement.
const MARIADB = mariadbDialect(Lease.of({ owner: "harness", epoch: 1, fence: () => Effect.void, lost: Effect.never, abandon: Effect.void }))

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

// The lock of a chat's row, as `beforeWrite` sends it, and the lease's
// fence before it (./lease.ts).
const LOCK = "select id from everchat_chat where id = ? and tenant = ? for update"
const FENCE = "select owner, epoch, until > cast(unix_timestamp(sysdate(3)) * 1000 as signed) as live from everchat_lease where id = ? lock in share mode"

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

    // A new schema of the store, from the files, with the seed, and its
    // lease given to the harness's holding (`HELD`); with `taken` false,
    // its lease as the seed made it, for the product's layer to take.
    const schema = async (taken = true) => {
      const name = named()
      await make(one(), name)
      if (taken) await one().query(`use ${name}; ${HOLD}`)
      return name
    }

    // The store's user, with its rights on the schema `name`.
    const options = (name: string) => ({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: name })

    // Runs `body` with `Chats` and the store's client over the schema
    // `name`, one pool for both, built for this run and closed after it,
    // in a scope that closes at its end, with the lease `lease` (the
    // harness's holding with none): how it ended.
    const run = <A, E>(name: string, body: Effect.Effect<A, E, Chats | SqlClient.SqlClient | Scope.Scope>, lease: Layer.Layer<Lease> = HELD) =>
      Effect.runPromise(Effect.exit(Effect.scoped(body).pipe(Effect.provide(chatsLayerNoDatabase.pipe(Layer.provide(lease), Layer.provideMerge(session(options(name))))))))

    // The rows of a query as root, one line each.
    const lines = async (name: string, query: string) => (await one().query(`use ${name}; ${query}`)).split("\n").filter((line) => line !== "")

    // The chat's id in the database, by its UUID.
    const idOf = (sql: SqlClient.SqlClient, chat: string) =>
      Effect.map(sql<{ id: number }>`select id from everchat_chat where uuid = ${uuidBytes(chat)}`, (rows) => rows[0]!.id)

    test("the story: a chat made, its store, writes of several kinds, the launch's end, and the reads of them equal what was written", async () => {
      const name = await schema(false)
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.exit(Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const written = yield* Effect.scoped(Effect.gen(function*() {
          const store = yield* chats.store(tenant, chat, LAUNCH)
          // The person's message with the memory's rows and its `accepted`
          // event, a view's row replaced, then a turn with its `start`.
          const committed = yield* store.commit(change({
            messages: [{ kind: "user", text: "hello" }, { kind: "asst", text: "world", more: true }],
            nodes: [{ l: 0, i: 0, text: "a" }, { l: 0, i: 1, text: "b" }],
            views: [{ name: "chat", parts: [[0, 0]], batch: true }],
            event: { _tag: "accepted", turn: null }
          }))
          yield* putView(store, { name: "chat", parts: [[0, 0], [0, 1]], batch: false })
          const begun = yield* store.beginTurn({ head: "{}" }, 0)
          const call = yield* store.startCall({ turn: begun.turn.id, vendorId: "call_1", fn: "run", input: "return 1" })
          return { launch: store.launch, messages: committed.messages, turn: begun.turn, call, events: [...committed.events, begun.n] }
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
      }).pipe(Effect.provide(chatsLayer(options(name), texts(), STAGE)))))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { chat, written, row, messages, nodes, view, turn, calls, events, launches } = got.value
      expect({ uuid: row.uuid, pick: row.pick, seq: row.seq }).toEqual({ uuid: chat, pick: PICK, seq: 2 })
      expect(messages).toEqual(written.messages)
      expect(nodes.map(({ l, i, text, size }) => ({ l, i, text, size }))).toEqual([{ l: 0, i: 0, text: "a", size: 1 }, { l: 0, i: 1, text: "b", size: 1 }])
      expect(view).toEqual({ name: "chat", parts: [[0, 0], [0, 1]], batch: false })
      expect(turn).toEqual(written.turn)
      expect({ pick: turn?.pick, head: turn?.head, firstMsg: turn?.firstMsg, status: turn?.status }).toEqual({ pick: PICK, head: "{}", firstMsg: 0, status: "running" })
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

    test("the stage: the product's layer on a database of another stage, or of none, fails with WrongStage before the take (the lease's row as it was), and with the row's name changed by the administrator it takes the lease; with no row it is LeaseMissing", async () => {
      const name = await schema(false)
      const build = async (stage: string) => ended(await Effect.runPromise(Effect.exit(Effect.scoped(Effect.asVoid(Layer.build(chatsLayer(options(name), texts(), stage)))))))
      const row = () => lines(name, "select owner, epoch, until, stage from everchat_lease")
      const seeded = await row()
      expect(seeded).toEqual(["\t0\t0\tacme_dev"])
      expect(await build("acme_qa")).toBe("fail WrongStage")
      // The name is compared as it is written, letter case too.
      expect(await build("ACME_DEV")).toBe("fail WrongStage")
      expect(await row()).toEqual(seeded)
      await one().query(`use ${name}; update everchat_lease set stage = '' where id = 1`)
      expect(await build("acme_qa")).toBe("fail WrongStage")
      expect(await row()).toEqual(["\t0\t0\t"])
      await one().query(`use ${name}; update everchat_lease set stage = 'acme_qa' where id = 1`)
      expect(await build("acme_qa")).toBe("ok null")
      expect(await lines(name, "select epoch, stage from everchat_lease")).toEqual(["1\tacme_qa"])
      await one().query(`use ${name}; delete from everchat_lease`)
      expect(await build("acme_qa")).toBe("fail LeaseMissing")
    }, SLOW)

    test("the numbers: two fibers of one chat, each with 100 commits of a message and its event over the pool, give each message's and event's number once and in order, and seq is the count", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const store = yield* chats.store(tenant, chat, LAUNCH)
        const fiber = (f: number) =>
          Effect.forEach(Array.from({ length: 100 }, (_, k) => k), (k) =>
            Effect.map(
              store.commit(change({ messages: [{ kind: "user", text: `${f}:${k}` }], event: { _tag: "logged", then: [] } })),
              (committed) => ({ i: committed.messages[0]!.i, n: committed.events[0]! })
            ))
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

    // A pick's race. The hook: before the dialect's first insert of a pick
    // whose model is one of `models`, the server's root puts the same pick
    // in (created 1), through its own connection, and commits it; once for
    // each model.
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
      const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
      return { tenant, chat, store: yield* chats.store(tenant, chat, LAUNCH) }
    })

    // Each pick's model, its rows' count and its first `created`, but the
    // chats' first pick.
    const pickCounts = (name: string) => lines(name, "select model, count(*), min(created) from everchat_pick where model <> 'model-a' group by model order by model")

    test("a pick's race under READ COMMITTED: with the pick put in by another connection just before the dialect's insert, pickOf gives that row's id outside a transaction and inside one; a commit of a message and a usage, a launch with a pick and Chats.make each pass in one run with that pick, its one insert refused; eight chats commit a usage with one new pick at once, and each passes with it", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const outside = yield* racing(name, ["outside"], "-", MARIADB.pickOf(sql, pickOf("outside")))
        const inside = yield* racing(name, ["inside"], "-", sql.withTransaction(MARIADB.pickOf(sql, pickOf("inside"))))
        const a = yield* opened
        const commit = yield* racing(
          name,
          ["commit"],
          LOCK,
          Effect.andThen(
            a.store.commit(change({ messages: [{ kind: "asst", text: "commit" }], usage: [usageOf("commit")] })),
            Effect.map(a.store.usage(), (rows) => rows.map((row) => row.pick.model))
          )
        )
        const messages = (yield* sql<{ text: string }>`select text from everchat_msg where chat = ${yield* idOf(sql, a.chat)}`).map((row) => row.text)
        const tenant = crypto.randomUUID()
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const launch = yield* racing(name, ["launch"], FIND, Effect.scoped(Effect.map(chats.store(tenant, chat, { ...LAUNCH, pick: pickOf("launch") }), (store) => store.launch.pick?.model)))
        const made = yield* racing(name, ["make"], TENANT, Effect.flatMap(chats.make(crypto.randomUUID(), crypto.randomUUID(), pickOf("make")), (uuid) => Effect.succeed(uuid.length)))
        const stores = yield* Effect.forEach(Array.from({ length: 8 }), () => opened)
        const eight = yield* Effect.forEach(stores, ({ store }) =>
          Effect.exit(Effect.andThen(store.commit(change({ usage: [usageOf("eight")] })), Effect.map(store.usage(), (rows) => rows.map((row) => row.pick.model)))), {
          concurrency: "unbounded"
        })
        return { outside, inside, commit, messages, launch, made, eight: eight.map(ended) }
      }))
      expect(ended(got)).toStartWith("ok")
      if (!Exit.isSuccess(got)) return
      const rows = await lines(name, "select model, id from everchat_pick where model in ('inside', 'outside') order by model")
      const idOfModel = (model: string) => rows.find((line) => line.startsWith(model + "\t"))?.split("\t")[1]
      expect(got.value.outside).toEqual({ exit: `ok ${idOfModel("outside")}`, runs: 0, inserts: 1 })
      expect(got.value.inside).toEqual({ exit: `ok ${idOfModel("inside")}`, runs: 0, inserts: 1 })
      // Each write ran once, and its insert of the pick was refused: it
      // read the root's row.
      expect(got.value.commit).toEqual({ exit: `ok ["commit"]`, runs: 1, inserts: 1 })
      expect(got.value.messages).toEqual(["commit"])
      expect(got.value.launch).toEqual({ exit: `ok "launch"`, runs: 1, inserts: 1 })
      expect(got.value.made).toEqual({ exit: "ok 36", runs: 1, inserts: 1 })
      expect(got.value.eight).toEqual(Array.from({ length: 8 }, () => `ok ["eight"]`))
      const counts = await pickCounts(name)
      expect(counts.map((line) => line.split("\t").slice(0, 2).join("\t"))).toEqual(
        ["commit", "eight", "inside", "launch", "make", "outside"].map((model) => `${model}\t1`)
      )
      // The raced picks are the root's rows.
      expect(counts.filter((line) => line.endsWith("\t1")).map((line) => line.split("\t")[0])).toEqual(["commit", "inside", "launch", "make", "outside"])
    }, SLOW)

    test("another failure runs once: a second message of one sender's key fails with the store's error over 1062 after one lock of the chat, and writes nothing", async () => {
      const name = await schema()
      const got = await run(name, Effect.gen(function*() {
        const { store } = yield* opened
        const keyed = change({ messages: [{ kind: "user", text: "once" }], key: "key-1", event: { _tag: "accepted", turn: null } })
        yield* store.commit(keyed)
        const trace: Array<string> = []
        const again = yield* Effect.exit(store.commit(keyed).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(trace))))
        return { again: ended(again), errno: errnoUnder(again), trace, count: yield* store.count, seq: (yield* store.chat).seq }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      expect(got.value.again).toStartWith("fail StoreError append: SqlError")
      expect(got.value.errno).toBe(1062)
      expect(got.value.trace.filter((text) => text === LOCK).length).toBe(1)
      expect(got.value.trace.filter((text) => text.startsWith("insert into everchat_msg")).length).toBe(1)
      expect({ count: got.value.count, seq: got.value.seq }).toEqual({ count: 1, seq: 1 })
    }, SLOW)

    test("putView: the same values two times leave one row and the second is one update; another value changes it; two writes of one new key at once give one row, the last value, and no error", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const at = { created: 1, updated: 1 }
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chat = yield* idOf(sql, yield* (yield* Chats).make(tenant, crypto.randomUUID(), PICK))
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
        const reads = yield* chats.reads(tenant, yield* chats.make(tenant, crypto.randomUUID(), PICK))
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
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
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
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const id = yield* idOf(sql, chat)
        const store = yield* chats.store(tenant, chat, LAUNCH)
        yield* Effect.promise(() => one().query(`use ${name}; delete from everchat_chat where id = ${id}`))
        const writes = [
          ended(yield* Effect.exit(store.commit(change({ messages: [{ kind: "user", text: "lost" }], event: { _tag: "logged", then: [] } })))),
          ended(yield* Effect.exit(putView(store, { name: "chat", parts: [[0, 0]], batch: false }))),
          ended(yield* Effect.exit(store.beginTurn({ head: "{}" }, 0)))
        ]
        const counts = yield* sql<{ msg: number; view: number; event: number; chat: number }>`
          select (select count(*) from everchat_msg where chat = ${id}) as msg, (select count(*) from everchat_view where chat = ${id}) as view,
                 (select count(*) from everchat_event where chat = ${id}) as event, (select count(*) from everchat_chat where id = ${id}) as chat`
        return { writes, counts: counts[0] }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const gone = "StoreError lock: the chat is not there: its row is gone"
      expect(got.value.writes).toEqual([`fail StoreError commit: ${gone}`, `fail StoreError commit: ${gone}`, `fail StoreError beginTurn: ${gone}`])
      expect(got.value.counts).toEqual({ msg: 0, view: 0, event: 0, chat: 0 })
    }, SLOW)

    test("a make's race: another connection commits the tenant's row, or the tenant and the chat, just before the make's insert of the tenant: the make passes with those rows, and with another tenant's chat of that UUID it fails with ChatTaken and leaves no tenant", async () => {
      const name = await schema()
      const hex = (uuid: string) => `unhex('${uuid.replaceAll("-", "")}')`
      // A make of `chat` for `tenant`, with `query` run by the root, and
      // committed, just before its insert of the tenant.
      const make = async (tenant: string, chat: string, query: string) => {
        let put = 0
        const hook: Statement.Transformer = (self) =>
          Effect.gen(function*() {
            if (flat(self.compile()[0]).startsWith("insert into everchat_tenant")) {
              put += 1
              yield* Effect.promise(() => one().query(`use ${name}; ${query}`))
            }
            return self
          })
        const exit = await run(name, Effect.provideService(Effect.flatMap(Chats, (chats) => chats.make(tenant, chat, PICK)), Statement.CurrentTransformer, hook))
        return [put, ended(exit)]
      }
      const insertTenant = (tenant: string) => `insert into everchat_tenant (id, created) values (${hex(tenant)}, 1);`
      const insertChat = (tenant: string, chat: string) =>
        `insert into everchat_chat (tenant, uuid, pick, created, updated) select ${hex(tenant)}, ${hex(chat)}, id, 1, 1 from everchat_pick where model = '${PICK.model}';`
      const [a, b, c, d] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      const [one1, two, three] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      expect(await make(a, one1, insertTenant(a))).toEqual([1, `ok "${one1}"`])
      expect(await make(b, two, insertTenant(b) + insertChat(b, two))).toEqual([1, `ok "${two}"`])
      expect(await make(c, three, insertTenant(d) + insertChat(d, three))).toEqual([1, "fail ChatTaken"])
      const rows = await lines(name, "select lower(hex(t.id)), lower(hex(c.uuid)), c.created = 1 from everchat_tenant t left join everchat_chat c on c.tenant = t.id")
      const plain = (uuid: string) => uuid.replaceAll("-", "")
      expect(rows.sort()).toEqual([`${plain(a)}\t${plain(one1)}\t0`, `${plain(b)}\t${plain(two)}\t1`, `${plain(d)}\t${plain(three)}\t1`].sort())
    }, SLOW)

    test("beforeWrite: the lease's fence is the first statement of each of three writes and of Chats.make, once, then the chat's lock, once; they are the two locking reads of each; a transition is a plain select and an update by the key of the changed columns; Chats.make locks no chat", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const madeTrace: Array<string> = []
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(madeTrace)))
        const store = yield* chats.store(tenant, chat, LAUNCH)
        const traces: Array<Array<string>> = [[], [], []]
        yield* store.setDraft("a draft").pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[0]!)))
        yield* store.commit(change({ messages: [{ kind: "user", text: "one" }, { kind: "asst", text: "two" }], views: [{ name: "chat", parts: [[0, 0]], batch: false }] }))
          .pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[1]!)))
        yield* store.setWakeups(false).pipe(Effect.provideService(Statement.CurrentTransformer, tracing(traces[2]!)))
        return { madeTrace, traces }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      const { madeTrace, traces } = got.value
      for (const trace of traces) {
        expect(trace.slice(0, 2)).toEqual([FENCE, LOCK])
        expect(trace.filter((text) => text.includes("for update") || text.includes("lock in share mode"))).toEqual([FENCE, LOCK])
        expect(trace.length).toBeGreaterThan(2)
      }
      // The chat's switch, a transition: the row read by its key, with no
      // lock of its own, then the changed columns updated by the key.
      expect(traces[2]).toEqual([
        FENCE,
        LOCK,
        "select wakeups, updated from everchat_chat where tenant = ? and id = ?",
        "update everchat_chat set wakeups = ?, updated = ? where tenant = ? and id = ?"
      ])
      expect(madeTrace.filter((text) => text.includes("for update") || text.includes("lock in share mode"))).toEqual([FENCE])
      expect(madeTrace.slice(0, 2)).toEqual([FENCE, "select id from everchat_tenant where id = ?"])
    }, SLOW)

    test("an id: a tenant that is no UUID fails make with the store's error, store and reads with NoChat, and no row of a tenant or a chat is added", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const count = Effect.map(sql<{ tenants: number; chats: number }>`select (select count(*) from everchat_tenant) as tenants, (select count(*) from everchat_chat) as chats`, (rows) => rows[0])
        const before = yield* count
        const outcomes: Array<[string, string, string]> = []
        for (const bad of ["0123abcd", "", "0".repeat(33)]) {
          outcomes.push([
            ended(yield* Effect.exit(chats.make(bad, crypto.randomUUID(), PICK))),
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
          const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
          const id = yield* idOf(sql, chat)
          const store = yield* chats.store(tenant, chat, LAUNCH)
          yield* putView(store, { name: "chat", parts: [[0, 0]], batch: false })
          const held = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const holder = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function*() {
            yield* sql`select id from everchat_chat where id = ${id} for update`
            yield* Deferred.succeed(held, undefined)
            yield* Deferred.await(release)
          })))
          yield* Deferred.await(held)
          const waited = yield* Effect.exit(putView(store, { name: "chat", parts: [[0, 1]], batch: true }))
          const during = (yield* store.view("chat")).pipe(Option.getOrUndefined)
          yield* Deferred.succeed(release, undefined)
          const holderEnd = ended(yield* Effect.exit(Fiber.join(holder)))
          const next = ended(yield* Effect.exit(putView(store, { name: "chat", parts: [[0, 2]], batch: false })))
          const after = (yield* store.view("chat")).pipe(Option.getOrUndefined)
          return { waited: ended(waited), errno: errnoUnder(waited), during, holderEnd, next, after }
        }))
        expect(ended(got).slice(0, 2)).toBe("ok")
        if (!Exit.isSuccess(got)) return
        expect(got.value.waited).toStartWith("fail StoreError commit: SqlError")
        expect(got.value.errno).toBe(1205)
        expect(got.value.during).toEqual({ name: "chat", parts: [[0, 0]], batch: false })
        expect(got.value.holderEnd).toBe("ok null")
        expect(got.value.next).toBe("ok null")
        expect(got.value.after).toEqual({ name: "chat", parts: [[0, 2]], batch: false })
      } finally {
        await one().query(`set global innodb_lock_wait_timeout = ${Number(was)}`)
      }
    }, SLOW)

    // The expiry's plan (ec-10.6): the store's own select of the
    // candidates, as it ran, with its values, goes to the server's
    // `explain`, on a chat with 200 approvals: 100 closed (`done`) and 100
    // fresh `pending` ones. The server reads the index (chat, status,
    // created) by a range of all three: the type `range`, and the key's
    // length 82 (8 for the chat, 66 for the status, 4 × 16 bytes of
    // utf8mb4 and 2 of length, 8 for the time). With the index of mark 8,
    // (chat, status), it is 74, and this case fails.
    test("expireApprovals: the select of the candidates reads the index everchat_approval_pending by a range of chat, status and created (type range, key length 82)", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const ran: Array<{ text: string; params: ReadonlyArray<unknown> }> = []
      const heard: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          const [text, params] = statement.compile()
          if (text.trimStart().startsWith("select") && text.includes("everchat_approval")) ran.push({ text, params })
          return statement
        })
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const sql = yield* SqlClient.SqlClient
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const store = yield* chats.store(tenant, chat, LAUNCH)
        const { turn } = yield* store.beginTurn({ head: "{}" }, 0)
        const program = yield* store.startCall({ turn: turn.id, vendorId: "call_1", fn: "run", input: "return 1" })
        const id = yield* idOf(sql, chat)
        const rows = Array.from({ length: 200 }, (_, k) => k)
        yield* sql.unsafe(
          "insert into everchat_call (chat, n, turn, parent, fn, input, status, launch, created, ended) values " +
            rows.map((k) => `(${id}, ${program + 1 + k}, ${turn.id}, ${program}, 'send', '{}', '${k < 100 ? "done" : "pending"}', ${store.launch.id}, 1000, 1000)`).join(", ")
        )
        const now = Date.now()
        yield* sql.unsafe(
          "insert into everchat_approval (chat, n, turn, `call`, fn, input, status, answered, ended, created, updated) values " +
            rows.map((k) => k < 100
              ? `(${id}, ${1 + k}, ${turn.id}, ${program + 1 + k}, 'send', '{}', 'done', 1000, 1000, 1000, 1000)`
              : `(${id}, ${1 + k}, ${turn.id}, ${program + 1 + k}, 'send', '{}', 'pending', null, null, ${now}, ${now})`).join(", ")
        )
        yield* sql.unsafe("analyze table everchat_approval")
        const expired = yield* store.expireApprovals().pipe(Effect.provideService(Statement.CurrentTransformer, heard))
        const plan = yield* sql.unsafe<Record<string, unknown>>("explain " + ran[0]!.text, [...ran[0]!.params] as Array<string | number>)
        return { expired: expired.length, plan: plan.map((step) => ({ table: step["table"], type: step["type"], key: step["key"], key_len: step["key_len"] })) }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      expect(ran.length).toBe(1)
      expect(got.value).toEqual({ expired: 0, plan: [{ table: "a", type: "range", key: "everchat_approval_pending", key_len: "82" }] })
    }, SLOW)

    // The plan of the host's start (`Chats.running`): the store's own
    // select, as it ran, on a database with 2,000 turns that ended and 2
    // that run. The server reads the running turns by the index (status,
    // chat), a few rows, and never the whole of the table.
    test("Chats.running: the select reads the turns by the index everchat_turn_running, and of 2,002 turns only a few", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const ran: Array<string> = []
      const heard: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          ran.push(statement.compile()[0])
          return statement
        })
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        const sql = yield* SqlClient.SqlClient
        const made: Array<string> = []
        for (const _ of [1, 2]) {
          const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
          const store = yield* chats.store(tenant, chat, LAUNCH)
          const { turn } = yield* store.beginTurn({ head: "{}" }, 0)
          made.push(chat)
          const id = yield* idOf(sql, chat)
          const pick = (yield* sql<{ pick: number }>`select pick from everchat_turn where chat = ${id}`)[0]!.pick
          yield* sql.unsafe(
            `insert into everchat_turn (chat, n, agent, launch, pick, head, first_msg, status, created, ended) values ` +
              Array.from({ length: 1_000 }, (_, k) => `(${id}, ${turn.id + 1 + k}, null, ${store.launch.id}, ${pick}, 1, 0, 'done', 1000, 1000)`).join(", ")
          )
        }
        yield* sql.unsafe("analyze table everchat_turn")
        const running = yield* chats.running().pipe(Effect.provideService(Statement.CurrentTransformer, heard))
        const plan = yield* sql.unsafe<Record<string, unknown>>("explain " + ran[0]!)
        return {
          running: running.map((one) => made.indexOf(one.chat)),
          plan: plan.filter((step) => step["table"] === "everchat_turn").map((step) => ({ key: step["key"], few: Number(step["rows"]) < 10 }))
        }
      }))
      expect(ended(got).slice(0, 2)).toBe("ok")
      if (!Exit.isSuccess(got)) return
      expect(ran.length).toBe(1)
      expect(got.value).toEqual({ running: [0, 1], plan: [{ key: "everchat_turn_running", few: true }] })
    }, SLOW)

    test("pendCall, a commit that tells an approval and a commit that fires a wake-up: 20 calls of each at once on one chat give the answers of the same calls one after the other, with no SqlError", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const chats = yield* Chats
        // A chat with a running function's call, an approval that ended
        // (`no`), and a wake-up whose fire waits: the three acts, each
        // once-only. The tell's note and the fire's message and turn are
        // written with their act, in its commit.
        const ready = Effect.gen(function*() {
          const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
          const store = yield* chats.store(tenant, chat, LAUNCH)
          const { turn } = yield* store.beginTurn({ head: "{}" }, 0)
          const program = yield* store.startCall({ turn: turn.id, vendorId: "call_1", fn: "run", input: "return 1" })
          const told = yield* store.startCall({ turn: turn.id, parent: program, fn: "shell", input: "[\"ls\"]" })
          const pending = yield* store.startCall({ turn: turn.id, parent: program, fn: "shell", input: "[\"rm\"]" })
          const approval = yield* store.pendCall(told, (n) => `waits ${n}`)
          yield* store.answerApproval(approval, { yes: false, who: "person" })
          const made = yield* store.makeWake(ROUTINE, 20)
          if (made._tag !== "made") return yield* Effect.die(new Error("no wake-up made"))
          yield* store.pendWake(made.wake.id, { pending: ROUTINE.first, missed: 0, due: ROUTINE.first + H })
          const read = { pending: ROUTINE.first, missed: 0 }
          // A commit's answer: its pages' ids and its turn.
          const shown = (committed: Committed) => ({ messages: committed.messages.map((message) => message.i), turn: committed.turn?.id ?? null })
          const acts: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
            store.pendCall(pending, (n) => `waits ${n}`),
            Effect.map(store.commit(change({ messages: [{ kind: "note", text: "no" }], event: { _tag: "logged", then: [{ _tag: "tellApproval", approval }] } })), shown),
            Effect.map(store.commit(change({ messages: [{ kind: "wake", text: ROUTINE.text }], event: { _tag: "offered", turn: { head: "{}" }, write: { _tag: "fireWake", wake: made.wake.id, read } } })), shown)
          ]
          return acts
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
      expect(inTurn.map((all) => all.filter((one) => one.startsWith("ok")))).toEqual([["ok 2"], [`ok {"messages":[0],"turn":null}`], [`ok {"messages":[1],"turn":2}`]])
      expect(atOnce.map((all) => all.toSorted())).toEqual(inTurn.map((all) => all.toSorted()))
      expect(atOnce.flat().filter((one) => one.includes("SqlError") || one.includes("1020"))).toEqual([])
    }, SLOW)

    test("two Chats.store of one chat at once: each opens or fails with the store's error, the chat has at most one open launch, and each launch's number once", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, crypto.randomUUID(), PICK)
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
