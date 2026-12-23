// Tests of the logins (logins.ts). With no server, on the tests' clock: how
// often the credentials are read, and a refused login tried. On each server
// that `EVERCHAT_MARIADB` names, one server for the file, as the store's
// user, whose password root changes while the store works:
//
// - The rotation: every connection of the store and of its lease ended and
//   the password another one; many writes at once go on, the credentials
//   are read once more, and the lease is renewed at the same epoch.
// - A password that stays wrong: many statements at once, two times, make
//   no more logins than the pool has room for, and one read; an open
//   transaction goes on, on its own connection; no line, no error holds a
//   password; and once the credentials give the right one, the statements
//   pass again.
// - The driver's one-off connection that ends an interrupted statement logs
//   in with the new password.
//
// The server counts the logins that it refused (`Access_denied_errors`).
// With the variable not there (the unit tier, the scoped check), the cases
// on a server skip, and their name says so; set with no path in it, one
// case fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Clock, Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Logger, Redacted, Result } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { TestClock } from "effect/testing"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type Pick, unreached } from "@everchat/core/store"
import { make, STAGE, texts } from "../tests/schema.ts"
import { type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { Credentials, CredentialsFailed, type Login } from "./config.ts"
import { Lease } from "./lease.ts"
import { type Logins, makeLogins, PAUSE, READ_MAX } from "./logins.ts"
import { checkedFromConfig } from "./mariadb.ts"
import { errnoOf, session } from "./session.ts"

// Credentials whose password the case sets, and the count of their reads.
const source = (first: string) => {
  const state = { password: first, reads: 0, read: undefined as Effect.Effect<Login, CredentialsFailed> | undefined }
  const get = Effect.suspend(() => {
    state.reads += 1
    return state.read ?? Effect.succeed({ user: USER, password: Redacted.make(state.password) })
  })
  return { state, credentials: Credentials.of({ get }) }
}

// Each line that is logged, whole.
const capture = () => {
  const lines: Array<string> = []
  return { lines, layer: Logger.layer([Logger.make((options) => void lines.push(Logger.formatJson.log(options)))]) }
}

const passwordOf = (logins: Logins) => {
  const login = logins.next()
  return login?.password === undefined ? undefined : Redacted.value(login.password)
}

// Runs `body` with the logins of a new source, whose first login the server
// took, on the tests' clock.
const onClock = <A>(body: (logins: Logins, state: ReturnType<typeof source>["state"]) => Effect.Effect<A>) => {
  const { state, credentials } = source("the first")
  const { lines, layer } = capture()
  return Effect.runPromise(Effect.gen(function*() {
    const logins = yield* makeLogins(credentials)
    logins.accepted()
    const got = yield* body(logins, state)
    return { got, lines }
  }).pipe(Effect.provide(Layer.merge(TestClock.layer(), layer)), Effect.orDie))
}

test("many connections refused at one time read the credentials once, and each tries again with the new login; a refusal of the login before the new one reads nothing", async () => {
  const { got, lines } = await onClock((logins, state) =>
    Effect.gen(function*() {
      const before = passwordOf(logins)
      state.password = "the second"
      const again = yield* Effect.all(Array.from({ length: 50 }, () => logins.refused(0)), { concurrency: "unbounded" })
      return { before, again: new Set(again), reads: state.reads, version: logins.version(), after: passwordOf(logins), late: yield* logins.refused(0), all: state.reads }
    }))
  expect(got).toEqual({ before: "the first", again: new Set([true]), reads: 2, version: 1, after: "the second", late: true, all: 2 })
  expect(lines.length).toBe(1)
  expect(lines[0]).not.toMatch(/the first|the second|everchat"/)
})

test("a login that stays refused: none is given from the refusal on, before the read's answer too; then one try and one read for each PAUSE; a login that the server takes ends it", async () => {
  const { got } = await onClock((logins, state) =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const steps: Array<unknown> = []
      const note = () => steps.push([passwordOf(logins), state.reads])
      state.read = Effect.as(Deferred.await(gate), { user: USER, password: Redacted.make("the first") })
      const refused = yield* Effect.forkChild(logins.refused(0), { startImmediately: true })
      note()
      yield* Deferred.succeed(gate, undefined)
      steps.push(yield* Fiber.join(refused), yield* logins.refused(0))
      note()
      yield* TestClock.adjust(PAUSE - 1)
      note()
      yield* TestClock.adjust(1)
      // One try, and none beside it; its refusal reads again.
      note()
      note()
      steps.push(yield* logins.refused(0))
      note()
      yield* TestClock.adjust(PAUSE)
      note()
      logins.accepted()
      note()
      return steps
    }))
  expect(got).toEqual([[undefined, 2], false, false, [undefined, 2], [undefined, 2], ["the first", 2], [undefined, 2], false, [undefined, 3], ["the first", 3], ["the first", 3]])
})

test("a read that fails, or gives no answer in READ_MAX, keeps the login and says why; the next read that gives another one is taken", async () => {
  const { got, lines } = await onClock((logins, state) =>
    Effect.gen(function*() {
      state.read = Effect.fail(new CredentialsFailed({ reason: "the store of secrets is away" }))
      const failed = yield* logins.refused(0)
      yield* TestClock.adjust(PAUSE)
      state.read = Effect.never
      const hangs = yield* Effect.forkChild(logins.refused(0), { startImmediately: true })
      yield* TestClock.adjust(READ_MAX)
      const hung = yield* Fiber.join(hangs)
      yield* TestClock.adjust(PAUSE)
      const kept = passwordOf(logins)
      state.read = undefined
      state.password = "the second"
      return [failed, hung, kept, yield* logins.refused(0), passwordOf(logins)]
    }))
  expect(got).toEqual([false, false, "the first", true, "the second"])
  expect(lines.map((line) => /the store of secrets is away|no answer in 10 s|gave another one/.exec(line)?.[0])).toEqual(["the store of secrets is away", "no answer in 10 s", "gave another one"])
})

test("a login that the server never took is not read again in the first PAUSE, and no line says it", async () => {
  const { state, credentials } = source("the first")
  const { lines, layer } = capture()
  const got = await Effect.runPromise(Effect.gen(function*() {
    const logins = yield* makeLogins(credentials)
    const first = [yield* logins.refused(0), state.reads, lines.length]
    yield* TestClock.adjust(PAUSE)
    return [...first, yield* logins.refused(0), state.reads, lines.length]
  }).pipe(Effect.provide(Layer.merge(TestClock.layer(), layer))))
  expect(got).toEqual([false, 1, 0, false, 2, 1])
})

test("the first read's failure is the credentials' own", async () => {
  const failed = await Effect.runPromise(Effect.flip(makeLogins(Credentials.of({ get: Effect.fail(new CredentialsFailed({ reason: "why" })) }))))
  expect(failed.message).toBe("the credentials of the store on MariaDB could not be read: why")
})

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)
const PICK: Pick = { vendor: "openai", model: "model-a", effort: "low", speed: "slow" }

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/mariadb/src/logins.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)})`)
  })
}

for (const server of PATHS) {
  describe(`the logins on MariaDB ${versionOf(server)} (${server})`, () => {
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
    const ask = (sql: string) => Effect.promise(() => one().query(sql))

    // The store's user gets a new password, which it returns.
    const rotate = async () => {
      const password = "pw-" + crypto.randomUUID()
      await one().query(`set password for '${USER}'@'%' = password('${password}')`)
      return password
    }
    // The server's count of the logins that it refused.
    const denied = Effect.map(ask("show global status like 'Access_denied_errors'"), (text) => Number(text.trim().split("\t")[1]))
    // Ends each connection of the store's user.
    const endAll = Effect.gen(function*() {
      const ids = (yield* ask(`select id from information_schema.processlist where user = '${USER}'`)).trim().split("\n")
      yield* ask(ids.map((id) => `kill connection ${id}`).join("; "))
      return ids.length
    })
    // Waits until `done` gives true: a poll, under a bound that only a
    // fault reaches.
    const until = (what: string, done: Effect.Effect<boolean>) =>
      Effect.gen(function*() {
        const end = (yield* Clock.currentTimeMillis) + 15_000
        while (!(yield* done)) {
          if ((yield* Clock.currentTimeMillis) > end) return yield* Effect.die(new Error("it never came: " + what))
          yield* Effect.sleep(20)
        }
      })

    test("the password changes and each connection ends while the store works: 40 writes at once go on, the credentials are read once more, and the lease is renewed at its epoch", async () => {
      const name = named()
      await make(one(), name)
      const { state, credentials } = source(await rotate())
      const { lines, layer } = capture()
      const tenant = crypto.randomUUID()
      const old = state.password
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const checked = yield* checkedFromConfig({ server: { socket: one().socket }, schema: name, stage: STAGE, pool: 8, lease: { time: 10_000, renew: 200, wait: 50 } }, texts())
        const store = yield* checked.take()
        const chats = Context.get(store, Chats)
        const held = Effect.map(ask(`select epoch, until from ${name}.everchat_lease`), (text) => text.trim().split("\t").map(Number))
        yield* chats.make(tenant, crypto.randomUUID(), PICK)
        const before = yield* denied
        state.password = yield* Effect.promise(rotate)
        const ended = yield* endAll
        const [, was] = yield* held
        // A make names its chat, so one that lost its connection runs again.
        yield* Effect.forEach(
          Array.from({ length: 40 }, () => crypto.randomUUID()),
          (chat) => Effect.retry(chats.make(tenant, chat, PICK), { while: unreached, times: 20 }),
          { concurrency: "unbounded" }
        )
        yield* until("a renew after the rotation", Effect.map(held, ([, now]) => now! > was! + 400))
        const lost = yield* Effect.timeoutOption(Effect.exit(Context.get(store, Lease).lost), 1)
        return { ended: ended >= 2, reads: state.reads, denied: (yield* denied) - before, epoch: (yield* held)[0], lost: lost._tag, chats: Number(yield* ask(`select count(*) from ${name}.everchat_chat`)) }
      })).pipe(Effect.provide(Layer.mergeAll(Layer.succeed(Credentials, credentials), FileSystem.layerNoop({}), layer))))
      expect(got.denied).toBeGreaterThan(0)
      expect(got.denied).toBeLessThanOrEqual(9)
      expect({ ...got, denied: 0 }).toEqual({ ended: true, reads: 2, denied: 0, epoch: 1, lost: "None", chats: 41 })
      expect(lines.filter((line) => line.includes("gave another one")).length).toBe(1)
      for (const hidden of [old, state.password]) expect(lines.join("\n")).not.toContain(hidden)
    }, SLOW)

    test("a password that stays wrong: 100 statements at once, two times, make at most the pool's count of logins and one read, each fails as a connection not made, with no password in it; an open transaction goes on; the right password then ends it", async () => {
      const { state, credentials } = source(await rotate())
      const { lines, layer } = capture()
      const old = state.password
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const logins = yield* makeLogins(credentials)
        const sql = Context.get(yield* Layer.build(session({ socket: one().socket, logins, pool: 4 })), SqlClient.SqlClient)
        const opened = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        const id = Effect.map(sql<{ id: number }>`select connection_id() as id`, (rows) => rows[0]!.id)
        const open = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function*() {
          const first = yield* id
          yield* Deferred.succeed(opened, undefined)
          yield* Deferred.await(go)
          return first === (yield* id)
        })))
        yield* Deferred.await(opened)
        const right = yield* Effect.promise(rotate)
        const before = yield* denied
        const many = Effect.all(Array.from({ length: 100 }, () => Effect.result(sql`select 1`)), { concurrency: "unbounded" })
        const first = yield* many
        const after = yield* denied
        const second = yield* many
        const seen = { logins: after - before, more: (yield* denied) - after, reads: state.reads }
        state.password = right
        yield* until("a statement with the new password", Effect.map(Effect.result(sql`select 1`), Result.isSuccess))
        yield* Deferred.succeed(go, undefined)
        return { right, seen, failures: [...first, ...second], tries: (yield* denied) - after, open: yield* Fiber.join(open) }
      })).pipe(Effect.provide(layer)))
      expect(got.seen.logins).toBeGreaterThan(0)
      expect(got.seen.logins).toBeLessThanOrEqual(3)
      expect({ ...got.seen, logins: 0 }).toEqual({ logins: 0, more: 0, reads: 2 })
      expect({ tries: got.tries, open: got.open }).toEqual({ tries: 1, open: true })
      expect(got.failures.length).toBe(200)
      const texts = [...lines]
      for (const one of got.failures) {
        const error = Result.isFailure(one) ? one.failure : undefined
        expect(SqlError.isSqlError(error) && [error.reason._tag, errnoOf(error)]).toEqual(["ConnectionError", 1045])
        texts.push(String(error), JSON.stringify(error), Bun.inspect(error, { depth: 12 }))
      }
      expect(lines.length).toBeGreaterThan(0)
      for (const hidden of [old, got.right]) expect(texts.filter((text) => text.includes(hidden))).toEqual([])
    }, SLOW)

    test("a statement interrupted after the rotation ends on the server: the driver's one-off connection has the new password", async () => {
      const { state, credentials } = source(await rotate())
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const logins = yield* makeLogins(credentials)
        const sql = Context.get(yield* Layer.build(session({ socket: one().socket, logins, pool: 2 })), SqlClient.SqlClient)
        const sleeping = Effect.map(ask(`select count(*) from information_schema.processlist where user = '${USER}' and info like 'select sleep%'`), (text) => Number(text))
        const sleeps = yield* Effect.forkChild(sql`select sleep(600)`)
        yield* until("the statement", Effect.map(sleeping, (n) => n === 1))
        state.password = yield* Effect.promise(rotate)
        // A new connection: the store learns the new password.
        yield* sql`select 1`
        const before = yield* denied
        yield* Fiber.interrupt(sleeps)
        return { sleeping: yield* sleeping, denied: (yield* denied) - before, exit: Exit.hasInterrupts(yield* Fiber.await(sleeps)) }
      })).pipe(Effect.provide(Logger.layer([]))))
      expect(got).toEqual({ sleeping: 0, denied: 0, exit: true })
    }, SLOW)
  })
}
