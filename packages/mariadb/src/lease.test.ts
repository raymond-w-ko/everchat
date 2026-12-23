// Tests of the lease (lease.ts).
//
// With no server, over statements of the test's own (`fake`) and the test
// clock, the holding's rules: a take that waits (its line once), a renew
// every `renew`, a hiccup shorter than the lease's time (renews that fail,
// then one that passes: the lease is kept), renews that fail or do not
// answer until the deadline (lost, `late`), a renew that changes no row
// (lost, `renew`), the release at the scope's end (the fence refuses from
// then on, and no loss is told), a take that is busy (1205) and one with
// no row (`LeaseMissing`).
//
// On each server that `EVERCHAT_MARIADB` names, each case on a schema of
// its own from the repository's files, as the store's user:
//
// - The statements: a take of the seed's row gives epoch 1; another
//   owner's take gives none while it is live; after the release it gives
//   epoch 2, and the first owner's renew then changes no row.
// - The fence: A holds the lease and writes; root ends A's `until`; B
//   takes (epoch 2); A's next write fails with the lease's `StoreError`
//   and `LeaseLost` (`fence`), writes nothing, and A's `lost` fails.
// - A takeover waits for a write in flight: A's write holds the fence's
//   shared lock and waits for the chat's row, which root holds; root's end
//   of A's `until` and B's take wait behind it (the server's list of lock
//   waits says so); when root lets the row go, A's write commits first,
//   then B takes epoch 2. The order is the database's: each wait is read
//   from `information_schema.innodb_trx`, not timed.
// - Different chats at the same time: A's write of a chat waits for that
//   chat's row (root holds it), while A's write of another chat commits;
//   the shared locks of the fence do not wait for each other.
//
// With the variable not there (the unit tier, the scoped check), the cases
// on a server skip, and their name says so.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Option, Redacted, Scope } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { TestClock } from "effect/testing"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { type LaunchInput, type Pick } from "@everchat/core/store"
import { chatsOf } from "@everchat/sqlite/sql"
import { make } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { holding, idleOf, type Lease, LeaseLost, LeaseMissing, lockOf, NOW, type Statements, statements, takeLease, type Timing } from "./lease.ts"
import { mariadbDialect } from "./mariadb.ts"
import { session, SESSION, sessionText } from "./session.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX

const TIMING: Timing = { time: 3_000, renew: 1_000, wait: 200 }

// A server's error of number `errno`, as the driver gives it.
const failure = (errno: number) =>
  new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause: { errno }, message: `error ${errno}`, operation: "execute" }) })

// A connection reset under a statement, as mysql2 gives it: a code of the
// platform, `fatal`, and no number of the server.
const reset = () =>
  new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause: { code: "ECONNRESET", fatal: true }, message: "reset", operation: "execute" }) })

// One answer of a fake statement: "error" is 2013 (the connection lost in
// a statement), "reset" a reset with no number, "denied" 1142 (no right),
// "commit" a take whose answer never comes (its commit in flight), "near"
// a take that answers after 0.99 s. "slow" is a take that answers after
// 1.1 s, or a renew that answers yes after 50 ms.
type Answer = "ok" | "none" | "zero" | "error" | "reset" | "denied" | "busy" | "hang" | "missing" | "commit" | "slow" | "near"

// Statements whose answers are `takes` and `renews`, in order (the last
// one again when they run out), and the list of what was run, each with
// the test clock's time.
const fake = (takes: ReadonlyArray<Answer>, renews: ReadonlyArray<Answer>) => {
  const calls: Array<string> = []
  let t = 0
  let r = 0
  const at = (what: string) => Effect.flatMap(Effect.clockWith((clock) => clock.currentTimeMillis), (now) => Effect.sync(() => calls.push(`${now} ${what}`)))
  const statements: Statements = {
    take: (owner) =>
      Effect.gen(function*() {
        const answer = takes[Math.min(t++, takes.length - 1)]!
        yield* at(`take ${answer}`)
        if (answer === "busy") return yield* Effect.fail(failure(1205))
        if (answer === "missing") return yield* new LeaseMissing()
        if (answer === "error") return yield* Effect.fail(failure(2013))
        if (answer === "reset") return yield* Effect.fail(reset())
        if (answer === "denied") return yield* Effect.fail(failure(1142))
        if (answer === "commit") return yield* Effect.never
        // A take that waits 1.1 s (for a write in flight), then takes.
        if (answer === "slow") yield* Effect.sleep(1_100)
        // A take that answers just before its first deadline (1 s).
        if (answer === "near") yield* Effect.sleep(990)
        return (answer === "ok" || answer === "slow" || answer === "near") && owner.length === 36
          ? Option.some(4)
          : Option.none<number>()
      }),
    renew: (_owner, epoch) =>
      Effect.gen(function*() {
        const answer = renews[Math.min(r++, renews.length - 1)]!
        yield* at(`renew ${epoch} ${answer}`)
        if (answer === "hang") return yield* Effect.never.pipe(Effect.onInterrupt(() => at(`renew ${epoch} stopped`)))
        if (answer === "error") return yield* Effect.fail(failure(2013))
        if (answer === "slow") yield* Effect.sleep(50)
        return answer === "ok" || answer === "slow"
      }),
    release: (owner) => at(owner.length === 36 ? "release" : "release of another owner")
  }
  return { calls, statements }
}

// A client that no statement may reach: the fence of a holding that is
// over runs none.
const NO_SQL = new Proxy({}, {
  get: () => {
    throw new Error("the fence ran a statement")
  }
}) as SqlClient.SqlClient

// Whether `lost` has failed yet, and with what.
const lostYet = (lease: typeof Lease.Service) =>
  Effect.map(Effect.exit(Effect.timeoutOption(lease.lost, 0)), (exit) =>
    Exit.isFailure(exit) ? `lost ${(Cause.squash(exit.cause) as LeaseLost).how}` : "held")

// Runs `body` with the test clock, in a scope that it closes, with no
// logger (a failed renew's warning).
const clocked = <A, E>(body: Effect.Effect<A, E, Scope.Scope | TestClock.TestClock>) =>
  Effect.runPromise(Effect.scoped(body).pipe(Effect.provide(TestClock.layer()), Effect.provide(Logger.layer([]))))

test("a take waits while another holds the lease: tried every wait, the line once, then epoch 4; renews every renew keep it", async () => {
  const { calls, statements } = fake(["none", "none", "busy", "ok"], ["ok"])
  let told = 0
  const got = await clocked(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(takeLease(statements, TIMING, Effect.sync(() => void told++)))
    yield* TestClock.adjust(600)
    const lease = yield* Fiber.join(fiber)
    yield* TestClock.adjust(2_000)
    return { epoch: lease.epoch, owner: lease.owner.length, state: yield* lostYet(lease) }
  }))
  expect(got).toEqual({ epoch: 4, owner: 36, state: "held" })
  expect(told).toBe(1)
  expect(calls).toEqual(["0 take none", "200 take none", "400 take busy", "600 take ok", "1600 renew 4 ok", "2600 renew 4 ok", "2600 release"])
})

test("a take that loses its connection (2013, or a reset with no number) is tried again every wait, as a busy one is, and then takes", async () => {
  const { calls, statements } = fake(["error", "reset", "ok"], ["ok"])
  let told = 0
  const got = await clocked(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(takeLease(statements, TIMING, Effect.sync(() => void told++)))
    yield* TestClock.adjust(400)
    return (yield* Fiber.join(fiber)).epoch
  }))
  expect({ got, told }).toEqual({ got: 4, told: 1 })
  expect(calls).toEqual(["0 take error", "200 take reset", "400 take ok", "400 release"])
})

test("an interruption while a take commits (its answer never comes) still releases this owner's row at the scope's end", async () => {
  const { calls, statements } = fake(["commit"], ["ok"])
  await clocked(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(Effect.scoped(takeLease(statements, TIMING)))
    yield* TestClock.adjust(100)
    yield* Fiber.interrupt(fiber)
  }))
  expect(calls).toEqual(["0 take commit", "100 release"])
})

test("a renew that fails is tried again at the renew's interval when the wait is longer: one error, then one that passes, keep the lease", async () => {
  const { calls, statements } = fake(["ok"], ["error", "ok"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, { time: 3_000, renew: 1_000, wait: 60_000 })
    yield* TestClock.adjust(3_000)
    return yield* lostYet(lease)
  }))
  expect(got).toBe("held")
  expect(calls).toEqual(["0 take ok", "1000 renew 4 error", "2000 renew 4 ok", "3000 renew 4 ok", "3000 release"])
})

test("a hiccup shorter than the lease's time: renews that fail are tried every wait, one passes, and the lease is kept from that renew on", async () => {
  const { calls, statements } = fake(["ok"], ["error", "error", "error", "ok", "ok"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, TIMING)
    yield* TestClock.adjust(1_600)
    const after = yield* lostYet(lease)
    // The deadline is the passing renew's (1600) and the time after it.
    yield* TestClock.adjust(1_400)
    return { after, later: yield* lostYet(lease) }
  }))
  expect(got).toEqual({ after: "held", later: "held" })
  expect(calls).toEqual(["0 take ok", "1000 renew 4 error", "1200 renew 4 error", "1400 renew 4 error", "1600 renew 4 ok", "2600 renew 4 ok", "3000 release"])
})

test("renews that fail until the lease's end: tried every wait, then lost (late) at the deadline, and the fence refuses with no statement", async () => {
  const { calls, statements } = fake(["ok"], ["error"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, TIMING)
    yield* TestClock.adjust(2_999)
    const before = yield* lostYet(lease)
    yield* TestClock.adjust(1)
    const fenced = yield* Effect.flip(lease.fence(NO_SQL))
    return { before, after: yield* lostYet(lease), fenced: fenced._tag === "LeaseLost" ? fenced.how : fenced._tag }
  }))
  expect(got).toEqual({ before: "held", after: "lost late", fenced: "late" })
  expect(calls).toEqual([
    "0 take ok",
    ...[1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600, 2800, 2900, 2950].map((at) => `${at} renew 4 error`),
    "3000 release"
  ])
})

test("a take whose answer came after its first deadline (it waited 1.1 s, the lease's time 1 s): a renew is tried at once, the database's yes keeps the lease, and the renews go on", async () => {
  const { calls, statements } = fake(["slow"], ["ok"])
  const got = await clocked(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(takeLease(statements, { time: 1_000, renew: 500, wait: 100 }))
    yield* TestClock.adjust(1_100)
    const lease = yield* Fiber.join(fiber)
    yield* TestClock.adjust(600)
    return yield* lostYet(lease)
  }))
  expect(got).toBe("held")
  expect(calls).toEqual(["0 take slow", "1100 renew 4 ok", "1600 renew 4 ok", "1700 release"])
})

test("a take whose answer came just before its first deadline (after 0.99 s, the lease's time 1 s): the first renew, which answers after 50 ms, is waited for `renew`, not the 5 ms left, and its yes keeps the lease", async () => {
  const { calls, statements } = fake(["near"], ["slow", "ok"])
  const got = await clocked(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(takeLease(statements, { time: 1_000, renew: 500, wait: 100 }))
    yield* TestClock.adjust(990)
    const lease = yield* Fiber.join(fiber)
    yield* TestClock.adjust(610)
    return yield* lostYet(lease)
  }))
  expect(got).toBe("held")
  expect(calls).toEqual(["0 take near", "995 renew 4 slow", "1545 renew 4 ok", "1600 release"])
})

test("a renew that fails with the time 1 s, renew 0.5 s, wait 0.5 s: tried again at half of the time left, and the second try keeps the lease", async () => {
  const { calls, statements } = fake(["ok"], ["error", "ok"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, { time: 1_000, renew: 500, wait: 500 })
    yield* TestClock.adjust(1_000)
    return yield* lostYet(lease)
  }))
  expect(got).toBe("held")
  expect(calls).toEqual(["0 take ok", "500 renew 4 error", "750 renew 4 ok", "1000 release"])
})

test("abandon: the fence refuses at once (released), the store's statements are stopped, then the lease is released; no loss is told", async () => {
  const { calls, statements } = fake(["ok"], ["ok"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, TIMING, Effect.void, Effect.sync(() => void calls.push("stop")))
    yield* lease.abandon
    const fenced = yield* Effect.flip(lease.fence(NO_SQL))
    return { fenced: fenced._tag === "LeaseLost" ? fenced.how : fenced._tag, state: yield* lostYet(lease) }
  }))
  expect(got).toEqual({ fenced: "released", state: "held" })
  expect(calls).toEqual(["0 take ok", "stop", "0 release", "0 release"])
})

test("a renew that does not answer: lost (late) at the deadline, not later, and that renew stopped at the loss", async () => {
  const { calls, statements } = fake(["ok"], ["hang"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, TIMING)
    yield* TestClock.adjust(2_999)
    const before = yield* lostYet(lease)
    yield* TestClock.adjust(1)
    return { before, after: yield* lostYet(lease) }
  }))
  expect(got).toEqual({ before: "held", after: "lost late" })
  expect(calls).toEqual(["0 take ok", "1000 renew 4 hang", "3000 renew 4 stopped", "3000 release"])
})

test("a renew that changes no row: lost (renew) at once, no other renew; the scope's end releases this owner's row only", async () => {
  const { calls, statements } = fake(["ok"], ["zero"])
  const got = await clocked(Effect.gen(function*() {
    const lease = yield* takeLease(statements, TIMING)
    yield* TestClock.adjust(999)
    const before = yield* lostYet(lease)
    yield* TestClock.adjust(1)
    const after = yield* lostYet(lease)
    yield* TestClock.adjust(5_000)
    return { before, after }
  }))
  expect(got).toEqual({ before: "held", after: "lost renew" })
  expect(calls).toEqual(["0 take ok", "1000 renew 4 zero", "6000 release"])
})

test("the scope's end releases the lease once; then the fence refuses (released) with no statement, and no loss is told", async () => {
  const { calls, statements } = fake(["ok"], ["ok"])
  const got = await Effect.runPromise(Effect.gen(function*() {
    const scope = yield* Scope.make()
    const lease = yield* takeLease(statements, TIMING).pipe(Scope.provide(scope))
    yield* Scope.close(scope, Exit.void)
    const fenced = yield* Effect.flip(lease.fence(NO_SQL))
    return { fenced: fenced._tag === "LeaseLost" ? fenced.how : fenced._tag, state: yield* lostYet(lease) }
  }).pipe(Effect.provide(TestClock.layer())))
  expect(got).toEqual({ fenced: "released", state: "held" })
  expect(calls).toEqual(["0 take ok", "0 release"])
})

test("a take with no row fails with LeaseMissing, and one with another error fails with it: neither waits", async () => {
  const missing = await clocked(Effect.flip(takeLease(fake(["missing"], ["ok"]).statements, TIMING)))
  expect(missing._tag).toBe("LeaseMissing")
  expect(missing.message).toBe("the lease's row is not there: run the seed (schema/mariadb-admin/seed.sql)")
  const other = await clocked(Effect.flip(takeLease(fake(["denied"], ["ok"]).statements, TIMING)))
  expect(other._tag).toBe("SqlError")
})

test("the bound on an idle transaction: half of the lease's time in whole seconds, 1 at least, after the session's text", () => {
  expect([idleOf(30_000), idleOf(3_000), idleOf(1_000), idleOf(600_000)]).toEqual([15, 2, 1, 300])
  expect(sessionText({ idle: 2 })).toBe(SESSION + "; set session idle_transaction_timeout = 2")
  expect(sessionText(undefined)).toBe(SESSION)
})

test("the bound on a wait for a lock: a tenth of the lease's time in whole seconds, 1 at least, in the session's text", () => {
  expect([lockOf(30_000), lockOf(60_000), lockOf(3_000), lockOf(1_000), lockOf(600_000)]).toEqual([3, 6, 1, 1, 60])
  expect(sessionText({ idle: 15, lock: 3 })).toBe(SESSION + "; set session idle_transaction_timeout = 15, innodb_lock_wait_timeout = 3, lock_wait_timeout = 3")
})

test("the loss's line names its epoch and how it was seen", () => {
  expect(new LeaseLost({ epoch: 3, how: "renew" }).message).toBe(
    "the lease of epoch 3 is lost (a renew found it taken or ended): this process may no longer write, and stops"
  )
  expect(new LeaseLost({ epoch: 3, how: "fence" }).message).toBe(
    "the lease of epoch 3 is lost (a write found it taken or ended): this process may no longer write, and stops"
  )
})

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/mariadb/src/lease.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)})`)
  })
}

const PICK: Pick = { vendor: "vendor-a", model: "model-a", effort: "medium", speed: "slow" }
const LAUNCH: LaunchInput = { pid: process.pid, host: "host-a", cwd: "/work", version: "0.0.0-test", runTag: "tag" }
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// The times of the cases on a server: no renew comes within a case; a
// holding of `SHORT` ends 1.5 s after its take.
const LONG: Timing = { time: 120_000, renew: 60_000, wait: 50 }
const SHORT: Timing = { time: 1_500, renew: 60_000, wait: 50 }

// What a failure is, as a text: the store's error with its op and its
// cause, a lost lease with how.
const told = (error: unknown): string => {
  if (error instanceof LeaseLost) return `LeaseLost ${error.how}`
  if (typeof error === "object" && error !== null && "_tag" in error && error._tag === "StoreError" && "op" in error && "cause" in error) {
    return `StoreError ${String(error.op)}: ${told(error.cause)}`
  }
  return SqlError.isSqlError(error) ? "SqlError" : String(error)
}

for (const server of PATHS) {
  describe(`the lease on MariaDB ${versionOf(server)} (${server})`, () => {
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

    // A schema of its own, with the seed's row of the lease.
    const schema = async () => {
      const name = named()
      await make(one(), name)
      return name
    }

    // A client of the store's user on `name`, in the scope.
    const client = (name: string, pool = 2) =>
      Effect.map(Layer.build(session({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: name, pool })), (context) =>
        Context.get(context, SqlClient.SqlClient))

    // Root's client on `name`, in the scope.
    const rootOf = (name: string) =>
      Effect.map(Layer.build(session({ socket: one().socket, user: "root", schema: name, pool: 4 })), (context) => Context.get(context, SqlClient.SqlClient))

    // The statements of the store's user that the server runs now, whose
    // text starts with `start` (the server's list of its threads: a
    // statement that waits for a lock stays there until it gets it).
    const running = (root: SqlClient.SqlClient, start: string) =>
      Effect.map(
        root<{ n: number }>`select count(*) as n from information_schema.processlist where user = ${USER} and command in ('Query', 'Execute') and info like ${start + "%"}`,
        (rows) => Number(rows[0]!.n)
      )

    // Waits until the store's user runs a statement whose text starts with
    // `start`: a poll of the server's list, under a bound that only a fault
    // reaches.
    const waitsFor = (root: SqlClient.SqlClient, start: string) =>
      Effect.gen(function*() {
        for (let k = 0; k < 500; k++) {
          if ((yield* running(root, start)) === 1) return
          yield* Effect.sleep(20)
        }
        return yield* Effect.die(new Error(`no statement ${start} waited`))
      })

    // The texts of the statements that wait: the chat's lock, and a take.
    const CHAT_LOCK = "select id from everchat_chat where id = ? and tenant = ? for update"
    const TAKE = "update everchat_lease set owner = ?"

    // Waits until the lease's `until` has passed, by the database's clock
    // (a plain read, which waits for no lock).
    const endsFor = (root: SqlClient.SqlClient) =>
      Effect.gen(function*() {
        for (let k = 0; k < 500; k++) {
          const rows = yield* root<{ ended: number }>`select until <= ${root.literal(NOW)} as ended from everchat_lease where id = 1`
          if (Number(rows[0]!.ended) === 1) return
          yield* Effect.sleep(20)
        }
        return yield* Effect.die(new Error("the lease's until never passed"))
      })

    // A holder of the lease on `name`: the store's client, its lease, and
    // `Chats` over them, in the scope.
    const holder = (name: string, timing: Timing = LONG) =>
      Effect.gen(function*() {
        const sql = yield* client(name)
        const own = yield* client(name, 1)
        const lease = yield* takeLease(statements(own, timing.time), timing)
        return { sql, lease, chats: chatsOf(sql, mariadbDialect(lease)) }
      })

    test("the statements: the seed's row taken at epoch 1; another owner's take gives none while it lives; after the release epoch 2, and the first owner's renew changes no row; a renew of a lease that ended changes no row", async () => {
      const name = await schema()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const sql = yield* client(name)
        const said = statements(sql, LONG.time)
        const a = yield* said.take("owner-a")
        const b = yield* said.take("owner-b")
        const renewed = yield* said.renew("owner-a", 1)
        yield* said.release("owner-a")
        const later = yield* said.take("owner-b")
        const stale = yield* said.renew("owner-a", 1)
        // B's holding ends while no one takes it: its renew may not bring
        // it back, since its fence refused writes in between.
        yield* sql`update everchat_lease set until = 0 where id = 1`
        const ended = yield* said.renew("owner-b", 2)
        return { a, b, renewed, later, stale, ended }
      })))
      expect(got).toEqual({ a: Option.some(1), b: Option.none(), renewed: true, later: Option.some(2), stale: false, ended: false })
      expect((await one().query(`use ${name}; select owner, epoch, until from everchat_lease`)).trim()).toBe("owner-b\t2\t0")
    }, SLOW)

    test("the fence: after B's take, A's next write is refused with LeaseLost (fence), writes nothing, and A's lease is lost", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const a = yield* holder(name)
        const chat = yield* a.chats.make(tenant, crypto.randomUUID(), PICK)
        const store = yield* a.chats.store(tenant, chat, LAUNCH)
        yield* store.setDraft("before")
        const root = yield* rootOf(name)
        yield* root`update everchat_lease set until = 0 where id = 1`
        const b = yield* holder(name)
        const write = told(yield* Effect.flip(store.setDraft("after")))
        const make = told(yield* Effect.flip(a.chats.make(tenant, crypto.randomUUID(), PICK)))
        const lost = told(yield* Effect.flip(a.lease.lost))
        return { a: a.lease.epoch, b: b.lease.epoch, write, make, lost }
      })))
      expect(got).toEqual({
        a: 1,
        b: 2,
        write: "StoreError setDraft: StoreError lease: LeaseLost fence",
        make: "StoreError make: StoreError lease: LeaseLost fence",
        lost: "LeaseLost fence"
      })
      // A's draft is the one before B's take, and A made one chat only.
      expect((await one().query(`use ${name}; select draft from everchat_chat`)).trim()).toBe("before")
    }, SLOW)

    test("a takeover waits for a write in flight: A's write commits first, then B takes epoch 2", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        // A's holding ends by its time (`SHORT`), with no renew in the case.
        const a = yield* holder(name, SHORT)
        const chat = yield* a.chats.make(tenant, crypto.randomUUID(), PICK)
        const store = yield* a.chats.store(tenant, chat, LAUNCH)
        const root = yield* rootOf(name)
        const order: Array<string> = []
        // Root holds the chat's row.
        const hold = yield* root.reserve
        yield* hold.executeUnprepared("start transaction", [], undefined)
        yield* hold.executeUnprepared("select id from everchat_chat for update", [], undefined)
        // A's write passes the fence, then waits for the chat's row.
        const writing = yield* Effect.forkChild(Effect.tap(store.setDraft("in flight"), () => Effect.sync(() => order.push("A wrote"))))
        yield* waitsFor(root, CHAT_LOCK)
        // A's `until` passes, by the database's clock; then B's take
        // waits for A's write, which holds the row's shared lock.
        yield* endsFor(root)
        const taking = yield* Effect.forkChild(Effect.tap(statements(yield* client(name, 1), LONG.time).take("owner-b"), () => Effect.sync(() => order.push("B took"))))
        yield* waitsFor(root, TAKE)
        const before = [...order]
        yield* hold.executeUnprepared("commit", [], undefined)
        yield* Fiber.join(writing)
        const taken = yield* Fiber.join(taking)
        return { before, order, taken }
      })))
      expect(got).toEqual({ before: [], order: ["A wrote", "B took"], taken: Option.some(2) })
      expect((await one().query(`use ${name}; select draft from everchat_chat`)).trim()).toBe("in flight")
      expect((await one().query(`use ${name}; select owner, epoch from everchat_lease`)).trim()).toBe("owner-b\t2")
    }, SLOW)

    // Root's transaction that holds the lease's row with a shared lock, as
    // a write in flight does after its fence; `commit` ends it.
    const fenceHeld = (root: SqlClient.SqlClient) =>
      Effect.gen(function*() {
        const hold = yield* root.reserve
        yield* hold.executeUnprepared("start transaction", [], undefined)
        yield* hold.executeUnprepared("select owner from everchat_lease where id = 1 lock in share mode", [], undefined)
        return { commit: hold.executeUnprepared("commit", [], undefined) }
      })

    // Waits until the database's clock is `ms` past the time `from` (ms),
    // by a poll of its clock, under a bound that only a fault reaches.
    const dbPast = (root: SqlClient.SqlClient, from: number, ms: number) =>
      Effect.gen(function*() {
        for (let k = 0; k < 500; k++) {
          const rows = yield* root<{ now: number }>`select ${root.literal(NOW)} as now`
          if (Number(rows[0]!.now) > from + ms) return
          yield* Effect.sleep(20)
        }
        return yield* Effect.die(new Error("the database's clock did not pass"))
      })
    const dbNow = (root: SqlClient.SqlClient) => Effect.map(root<{ now: number }>`select ${root.literal(NOW)} as now`, (rows) => Number(rows[0]!.now))

    test("a take that waits for a write in flight longer than its time takes a lease that is live after the wait: its time is read when it runs, not at its start", async () => {
      const name = await schema()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const root = yield* rootOf(name)
        yield* root`update everchat_lease set owner = 'owner-a', epoch = 1, until = 0 where id = 1`
        const write = yield* fenceHeld(root)
        const taking = yield* Effect.forkChild(statements(yield* client(name, 1), 500).take("owner-b"))
        yield* waitsFor(root, TAKE)
        // The write holds the take for more than the take's time (500 ms).
        yield* dbPast(root, yield* dbNow(root), 700)
        yield* write.commit
        const taken = yield* Fiber.join(taking)
        const rows = yield* root<{ live: number }>`select until > ${root.literal(NOW)} as live from everchat_lease where id = 1`
        return { taken, live: Number(rows[0]!.live) }
      })))
      expect(got).toEqual({ taken: Option.some(2), live: 1 })
    }, SLOW)

    test("a renew that waits for a write in flight past the lease's until changes no row: the until is compared when it runs, not at its start", async () => {
      const name = await schema()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const root = yield* rootOf(name)
        yield* root`update everchat_lease set owner = 'owner-a', epoch = 1, until = ${root.literal(NOW)} + 500 where id = 1`
        const until = Number((yield* root<{ until: number }>`select until from everchat_lease where id = 1`)[0]!.until)
        const write = yield* fenceHeld(root)
        const renewing = yield* Effect.forkChild(statements(yield* client(name, 1), LONG.time).renew("owner-a", 1))
        yield* waitsFor(root, "update everchat_lease set until")
        yield* dbPast(root, until, 100)
        yield* write.commit
        const renewed = yield* Fiber.join(renewing)
        const after = Number((yield* root<{ until: number }>`select until from everchat_lease where id = 1`)[0]!.until)
        return { renewed, same: after === until }
      })))
      expect(got).toEqual({ renewed: false, same: true })
    }, SLOW)

    test("a holder stopped inside a write: the server ends its idle transaction after the session's bound (1 s), its shared lock goes, and a take passes", async () => {
      const name = await schema()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const root = yield* rootOf(name)
        yield* root`update everchat_lease set owner = 'owner-a', epoch = 1, until = 0 where id = 1`
        const own = Context.get(yield* Layer.build(session({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: name, pool: 1 }, { idle: 1 })), SqlClient.SqlClient)
        const locked = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        // The holder's write: the fence's shared lock, then no statement.
        const holder = yield* Effect.forkChild(own.withTransaction(Effect.gen(function*() {
          yield* own`select owner from everchat_lease where id = 1 lock in share mode`
          yield* Deferred.succeed(locked, undefined)
          yield* Deferred.await(go)
          return yield* own`select 1 as one`
        })))
        yield* Deferred.await(locked)
        const taken = yield* Effect.timeoutOption(statements(yield* client(name, 1), LONG.time).take("owner-b"), 15_000)
        yield* Deferred.succeed(go, undefined)
        const ended = yield* Fiber.await(holder)
        return { taken, holder: Exit.isFailure(ended) ? told(Cause.squash(ended.cause)) : "committed" }
      })))
      expect(got).toEqual({ taken: Option.some(Option.some(2)), holder: "SqlError" })
    }, SLOW)

    test("different chats write at the same time under one lease: A's write of one chat waits for its row, and A's write of another commits meanwhile", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const a = yield* holder(name)
        const first = yield* a.chats.make(tenant, crypto.randomUUID(), PICK)
        const second = yield* a.chats.make(tenant, crypto.randomUUID(), PICK)
        const one = yield* a.chats.store(tenant, first, LAUNCH)
        const two = yield* a.chats.store(tenant, second, LAUNCH)
        const root = yield* rootOf(name)
        const hold = yield* root.reserve
        yield* hold.executeUnprepared("start transaction", [], undefined)
        yield* hold.executeUnprepared(`select id from everchat_chat where uuid = unhex('${first.replaceAll("-", "")}') for update`, [], undefined)
        const done = yield* Deferred.make<void>()
        const waiting = yield* Effect.forkChild(Effect.andThen(one.setDraft("first"), Deferred.succeed(done, undefined)))
        yield* waitsFor(root, CHAT_LOCK)
        // The other chat's write, while the first waits.
        const other = yield* Effect.exit(Effect.timeoutOption(two.setDraft("second"), 10_000))
        const meanwhile = { other: Exit.isSuccess(other) && Option.isSome(other.value) ? "committed" : "waited", first: (yield* Deferred.isDone(done)) ? "done" : "waiting" }
        yield* hold.executeUnprepared("commit", [], undefined)
        yield* Fiber.join(waiting)
        return meanwhile
      })))
      expect(got).toEqual({ other: "committed", first: "waiting" })
      expect((await one().query(`use ${name}; select draft from everchat_chat order by id`)).trim().split("\n")).toEqual(["first", "second"])
    }, SLOW)

    test("a holding of the harness's kind (holding, with no take) fences with the row as it is: refused while the row is another's", async () => {
      const name = await schema()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const sql = yield* client(name)
        const held = yield* holding("owner-a", 1)
        const chats = chatsOf(sql, mariadbDialect(held.lease))
        return told(yield* Effect.flip(chats.make(crypto.randomUUID(), crypto.randomUUID(), PICK)))
      })))
      expect(got).toBe("StoreError make: StoreError lease: LeaseLost fence")
      expect((await one().query(`use ${name}; select count(*) from everchat_chat`)).trim()).toBe("0")
    }, SLOW)
  })
}
