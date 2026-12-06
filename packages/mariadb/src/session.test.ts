// Tests of the store's client (session.ts), on each server that
// `EVERCHAT_MARIADB` names (`just test-mariadb` gives 10.11 and 11.8): one
// server for each version, started under the file's temporary directory
// before its cases and stopped after them, with `innodb_lock_wait_timeout`
// set to 1 globally before any layer is built. Each case makes a schema of
// its own, with a random name, and builds the layer for each of its runs.
//
// A session's value is proved against a server that has another: before a
// connection of a layer opens, each server's global value differs from the
// session's for each of the five things that the session sets (`GLOBAL`:
// an empty mode, `sql_quote_show_create` 0, a time zone that is not
// `+00:00`, autocommit 0, READ-COMMITTED), so a connection has the
// session's values only if the layer set them; the servers' own defaults
// (quoting on, autocommit on, and REPEATABLE-READ) would hide a session
// that leaves one out. The expected values stay the test's own literals
// (`WANT`). The root's own connections (`query`: a schema's making, a
// count, a kill, a change or a read of a row, each a statement of its own)
// rely on none of the five: each of their writes ends with its own
// `commit`.
//
// - The session (R13): every connection of a full pool, inside a
//   transaction and outside, and one that the pool makes after the server's
//   root killed one, has the mode (the test's own four words), the quoting,
//   the time zone, autocommit and the isolation; a plain read outside a
//   transaction leaves none open on its connection, and the next read
//   there sees another connection's commit; the session's two `set` statements run
//   at a connection's first use and none after it, counted by the server's
//   `Com_set_option`; strict mode by what it does, on each connection of a
//   full pool, in a transaction and outside: a value too long for its
//   column is refused (1406).
// - Bytes (R19): ids with bytes of 0x80 and more and a last 0x00, through
//   `sql.insert`, `where id = ?` and `sql.in`, and alone as a statement's
//   value; a 1 MB blob of every byte's value; two ids that differ only in a
//   letter's case, in a column and compared as values; a text with a
//   trailing space, an emoji and an accent.
// - The errors' classes (R23): 1062 as the driver's `UniqueViolation`, and
//   1451, 1452 and 4025 as `ConstraintError`, each with the driver's `errno`
//   under it.
// - The transaction (R18): with `BeginTransaction` given as another text
//   than Effect's (`BEGIN;`, `START` and `TRANSACTION READ WRITE` with a
//   newline between, and in small letters), a body that fails is rolled
//   back, and the next transaction commits its own row alone; after a
//   deadlock that a body catches, at depth 1 and at depth 2, nothing is
//   written: the next statement is not sent, and fails with the deadlock's
//   error, whether the body then ends well or fails; nor is a write of the
//   same transaction that waited, in another fiber, behind the statement
//   that the deadlock ended. An interrupted statement ends the taking: one
//   interrupted while the server ends its transaction with 1213 (the
//   server's count of deadlocks shows it), at depth 1 and 2, and one
//   interrupted while it waits for a lock, which the server takes back
//   alone; after each, the body's own write and another fiber's that
//   waited on the permit are not sent, the transaction fails typed with no
//   defect, nothing is written, and the connection goes back to the pool
//   with no transaction open. A stream of a taking reads all its rows
//   first, as one statement: one whose statement gets 1213 ends the
//   taking; one that fails with 1054 fails with it, and the taking goes on;
//   a consumer that runs a statement of the same transaction for each row
//   ends. A body that fails while another fiber's statement holds the
//   permit, at depth 1 and 2, when that statement then gets 1213 or is
//   interrupted: the clean-up that waited adds no defect, and nothing is
//   written. A taking ends when its scope closes: a fiber that the body
//   forked apart and that runs an insert after the rollback or the commit,
//   or one whose insert queued on the permit behind the COMMIT, is not
//   sent, and fails with the layer's error that the transaction is over. Rolled back after
//   1213, after 1205, and on 11.8 after 1020 (on 10.11 the same steps give
//   the new row and no error); the pool's next statement runs. In a
//   nested transaction: a deadlock of a statement at depth 1, 2 and 3 ends
//   each level with the typed failure (no defect, no 1305); after it, the
//   connection has no transaction open, keeps its session, and runs a
//   nested transaction whole; 1205 keeps the transaction and its savepoints
//   (the clean-up is sent), and on 11.8 1020 ends them, each with its typed
//   failure at depth 2. The other side of a deadlock or of a lock's wait is
//   a second layer, so the layer under test has the one connection of the
//   victim.
// - `SIMULTANEOUS_ASSIGNMENT` in force.
//
// With the variable not there (the unit tier, the scoped check), the cases
// skip, and their name says so; set with no path in it, one case fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Ref, Stream } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { type Server, serverPaths, start, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { errnoOf, session } from "./session.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a start or a stop of a server, and of a case: no
// measure of speed.
const SLOW = 4 * WAIT_MAX

// mysql2's pool holds at most 10 connections (its `connectionLimit`, which
// `./client.ts` leaves as it is).
const POOL = 10

// The version that a server's Nix output path names: `...-mariadb-server-10.11.18`.
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

// A new schema's name for a case.
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// What an effect ended with, as a value that a case compares: its value, or
// its error's class, number and text. A failure is no throw: under a
// mutant, the case fails by an assertion.
type Outcome<A> = { readonly ok: A } | { readonly failed: { readonly tag: string; readonly errno: number | undefined; readonly text: string } }
const outcome = <A>(exit: Exit.Exit<A, unknown>): Outcome<A> => {
  if (Exit.isSuccess(exit)) return { ok: exit.value }
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")
  const failure = error?._tag === "Fail" ? error.error : undefined
  return SqlError.isSqlError(failure)
    ? { failed: { tag: failure.reason._tag, errno: errnoOf(failure), text: String(failure.reason) } }
    : { failed: { tag: "(no SqlError)", errno: undefined, text: String(exit.cause) } }
}

// A list of rows that is not empty, as `sql.insert` takes it.
type Rows = readonly [Record<string, unknown>, ...Array<Record<string, unknown>>]
const nonEmpty = (all: ReadonlyArray<Record<string, unknown>>): Rows => {
  if (all.length === 0) throw new Error("no rows")
  return all as Rows
}

// The bytes of `values`, in order.
const bytes = (...values: ReadonlyArray<number>) => new Uint8Array(values)

// A session's values, as one row reads them.
const SESSION_SQL = "select connection_id() as id, @@session.sql_mode as mode, @@session.sql_quote_show_create as quote, @@session.time_zone as zone, @@session.autocommit as autocommit, @@session.tx_isolation as isolation"
interface Session {
  readonly id: number
  readonly mode: string
  readonly quote: number
  readonly zone: string
  readonly autocommit: number
  readonly isolation: string
}
// The server writes a mode's words in its own order: compared as a set.
const words = (mode: string) => mode.split(",").sort()
// The mode of H2, in the test's own words.
const MODE = ["STRICT_ALL_TABLES", "SIMULTANEOUS_ASSIGNMENT", "ERROR_FOR_DIVISION_BY_ZERO", "NO_ENGINE_SUBSTITUTION"]
const WANT = { mode: words(MODE.join(",")), quote: 1, zone: "+00:00", autocommit: 1, isolation: "REPEATABLE-READ" }
const withoutId = ({ id: _, mode, ...rest }: Session) => ({ mode: words(mode), ...rest })
// The servers' global values, set before a layer's connection opens: each
// one another than the session's (the file's head).
const GLOBAL = { mode: "", quote: 0, zone: "+05:30", autocommit: 0, isolation: "READ-COMMITTED" }

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/session.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

for (const server of PATHS) {
  const version = versionOf(server)
  describe(`the store's client on MariaDB ${version} (${server})`, () => {
    let started: Server | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      // The wait of 1205, the server's own: set before any layer is built.
      // The five things of the session, each another value than the
      // session's (`GLOBAL`, the file's head): the mode is empty, as a
      // server of a hosted deployment may have it, so strict mode too comes
      // from the session alone (the server's default holds
      // `STRICT_TRANS_TABLES`, which would refuse a long value without it).
      await started.query(
        `set global innodb_lock_wait_timeout = 1; set global sql_mode = '${GLOBAL.mode}'; set global sql_quote_show_create = ${GLOBAL.quote}; ` +
          `set global time_zone = '${GLOBAL.zone}'; set global autocommit = ${GLOBAL.autocommit}; set global transaction isolation level read committed`
      )
      const [mode, quote, zone, autocommit, isolation] = (await started.query("select @@global.sql_mode, @@global.sql_quote_show_create, @@global.time_zone, @@global.autocommit, @@global.tx_isolation")).replace(/\n+$/, "").split("\t")
      if (JSON.stringify({ mode, quote: Number(quote), zone, autocommit: Number(autocommit), isolation }) !== JSON.stringify(GLOBAL)) {
        throw new Error(`the server's global values are not the file's: ${JSON.stringify({ mode, quote, zone, autocommit, isolation })}`)
      }
    }, SLOW)
    afterAll(async () => {
      await started?.stop()
    }, SLOW)

    const one = (): Server => {
      if (started === undefined) throw new Error("the file's server did not start")
      return started
    }

    // A new schema `name` on the server, with the statements `ddl` in it,
    // committed (the global autocommit is 0).
    const schema = async (ddl: ReadonlyArray<string>) => {
      const name = named()
      await one().query([`create database ${name} default character set utf8mb4 collate utf8mb4_nopad_bin`, `use ${name}`, ...ddl, "commit"].join("; "))
      return name
    }

    // Runs `body` with the layer over the schema `name`, built for this run
    // and closed after it: how it ended.
    const run = <A, E>(name: string, body: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.runPromise(Effect.exit(body.pipe(Effect.provide(session({ socket: one().socket, user: "root", schema: name })))))

    // The server's count of `set` statements since it started.
    const sets = async () => Number((await one().query("show global status like 'Com_set_option'")).trim().split("\t")[1])

    // `n` fibers, each in a transaction of its own, that each run `body`
    // and then wait until all `n` have: so `n` connections at one time.
    const together = <A, E>(sql: SqlClient.SqlClient, n: number, body: Effect.Effect<A, E>) =>
      Effect.gen(function*() {
        const count = yield* Ref.make(0)
        const all = yield* Deferred.make<void>()
        return yield* Effect.forEach(
          Array.from({ length: n }),
          () =>
            sql.withTransaction(Effect.gen(function*() {
              const got = yield* body
              if ((yield* Ref.updateAndGet(count, (k) => k + 1)) === n) yield* Deferred.succeed(all, undefined)
              yield* Deferred.await(all)
              return got
            })),
          { concurrency: "unbounded" }
        )
      })

    // Runs `body` with the layer over the schema `name` and a second layer
    // over it (another pool: the other side of a deadlock or of a lock's
    // wait), both built for this run and closed after it: how it ended. The
    // layer under test then makes only the connections that its own
    // statements need.
    const runTwo = <A, E>(name: string, body: (sql: SqlClient.SqlClient, other: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.exit(Effect.scoped(Effect.gen(function*() {
        const options = { socket: one().socket, user: "root", schema: name }
        const sql = Context.get(yield* Layer.build(session(options)), SqlClient.SqlClient)
        const other = Context.get(yield* Layer.build(session(options)), SqlClient.SqlClient)
        return yield* body(sql, other)
      }))))

    test("every connection of a full pool has the session, in a transaction and outside it, and so has one that the pool makes after the root killed one", async () => {
      const name = await schema([])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const read = Effect.map(sql.unsafe<Session>(SESSION_SQL), (rows) => rows[0]!)
        const full = yield* together(sql, POOL, read)
        const outside = yield* Effect.forEach(Array.from({ length: POOL }), () => read, { concurrency: "unbounded" })
        // A transaction's connection, killed by the root between two of its
        // statements: the second fails, and the pool makes another.
        const victim = yield* Deferred.make<number>()
        const killed = yield* Deferred.make<void>()
        const lost = yield* Effect.forkChild(Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* Deferred.succeed(victim, (yield* read).id)
          yield* Deferred.await(killed)
          return yield* read
        }))))
        const id = yield* Deferred.await(victim)
        yield* Effect.promise(() => one().query(`kill connection ${id}`))
        yield* Deferred.succeed(killed, undefined)
        const afterKill = yield* Fiber.join(lost)
        const again = yield* together(sql, POOL, read)
        return { full, outside, id, afterKill: Exit.isFailure(afterKill), again }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { full, outside, id, afterKill, again } = got.value
      expect(new Set(full.map((one) => one.id)).size).toBe(POOL)
      expect(full.map(withoutId)).toEqual(Array.from({ length: POOL }, () => WANT))
      expect(outside.map(withoutId)).toEqual(Array.from({ length: POOL }, () => WANT))
      expect(full.map((one) => one.id)).toContain(id)
      expect(afterKill).toBe(true)
      // A full pool again, with a connection that is new.
      expect(new Set(again.map((one) => one.id)).size).toBe(POOL)
      expect(again.map((one) => one.id)).not.toContain(id)
      expect(again.filter((one) => !full.some((before) => before.id === one.id)).length).toBe(1)
      expect(again.map(withoutId)).toEqual(Array.from({ length: POOL }, () => WANT))
    }, SLOW)

    test("the session's two set statements run at a connection's first use, and none after it for 20 statements and a transaction: the server's count of set statements", async () => {
      const name = await schema([])
      const quiet = await sets()
      const baseline = (await sets()) - quiet
      const before = await sets()
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        // One connection: statements one after another reuse it.
        for (let i = 0; i < 5; i++) yield* sql`select ${i} as n`
        const first = yield* Effect.promise(sets)
        for (let i = 0; i < 20; i++) yield* sql`select ${i} as n`
        yield* sql.withTransaction(sql`select 1 as n`)
        const later = yield* Effect.promise(sets)
        return { first, later }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      // The session's text holds two `set` statements, run at the first use.
      expect(got.value.first - before - baseline).toBe(2)
      expect(got.value.later - got.value.first - baseline).toBe(0)
    }, SLOW)

    test("on a server whose global autocommit is 0, a plain read outside a transaction leaves no transaction open on its connection, and the next read on that connection sees another connection's commit", async () => {
      const name = await schema(["create table t (id int not null primary key, v int not null)", "insert into t values (1, 0)"])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        // Statements one after another: one connection of the pool.
        const value = Effect.map(sql<{ v: number }>`select v from t where id = ${1}`, (rows) => rows[0]!.v)
        const state = Effect.map(sql<{ id: number; open: number }>`select connection_id() as id, @@in_transaction as open`, (rows) => rows[0]!)
        const before = yield* value
        const first = yield* state
        yield* Effect.promise(() => one().query(`update ${name}.t set v = 7 where id = 1; commit`))
        const after = yield* value
        const next = yield* state
        return { before, open: first.open, after, same: next.id === first.id }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect(got.value).toEqual({ before: 0, open: 0, after: 7, same: true })
    }, SLOW)

    test("ids with bytes of 0x80 and more and a last 0x00 go through sql.insert and come back by where id = ? and by sql.in, as plain Uint8Arrays", async () => {
      const name = await schema(["create table tenant (id binary(16) not null primary key, created bigint not null)"])
      const ids = [
        bytes(0x80, 0x81, 0xfe, 0xff, 0xc3, 0x28, 0xa0, 0xa1, 0xe2, 0x28, 0xa1, 0xf0, 0x90, 0x28, 0xbc, 0x00),
        bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x80, 0x00),
        bytes(0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x00)
      ]
      const got = outcome(await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`insert into tenant ${sql.insert(nonEmpty(ids.map((id, i) => ({ id, created: i }))))}`
        const each = []
        for (const id of ids) each.push(yield* sql<{ id: Uint8Array; created: number }>`select id, created from tenant where id = ${id}`)
        const listed = yield* sql<{ id: Uint8Array }>`select id from tenant where id in ${sql.in(ids)} order by created`
        const lengths = yield* sql<{ n: number }>`select length(id) as n from tenant order by created`
        // A parameter alone, in no column: it comes back as the bytes that
        // went, which a text in the connection's character set would not.
        const echoed = []
        for (const id of ids) echoed.push(...(yield* sql<{ id: Uint8Array }>`select ${id} as id`))
        return { each, listed, lengths: lengths.map((row) => row.n), echoed }
      })))
      expect(got).toEqual({
        ok: {
          each: ids.map((id, i) => [{ id, created: i }]),
          listed: ids.map((id) => ({ id })),
          lengths: [16, 16, 16],
          echoed: ids.map((id) => ({ id }))
        }
      })
      if ("ok" in got) {
        for (const row of [...got.ok.each.flat(), ...got.ok.listed, ...got.ok.echoed]) expect(Object.getPrototypeOf(row.id)).toBe(Uint8Array.prototype)
      }
    }, SLOW)

    test("a 1 MB blob of every byte's value is written and read back equal", async () => {
      const name = await schema(["create table image (n bigint not null primary key, bytes mediumblob not null)"])
      const blob = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => (i * 7 + (i >> 8)) & 0xff)
      expect(new Set(blob).size).toBe(256)
      const got = outcome(await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`insert into image ${sql.insert({ n: 1, bytes: blob })}`
        const rows = yield* sql<{ bytes: Uint8Array; size: number }>`select bytes, length(bytes) as size from image where n = ${1}`
        return rows.map((row) => ({ plain: Object.getPrototypeOf(row.bytes) === Uint8Array.prototype, size: row.size, same: row.bytes.length === blob.length && row.bytes.every((value, i) => value === blob[i]) }))
      })))
      expect(got).toEqual({ ok: [{ plain: true, size: blob.length, same: true }] })
    }, SLOW)

    test("two tenants whose ids differ only in a letter's case (0x41, 0x61) are each found by their own id only", async () => {
      const name = await schema(["create table tenant (id binary(16) not null primary key, created bigint not null)"])
      const upper = bytes(0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f, 0x41)
      const lower = bytes(0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f, 0x61)
      const got = outcome(await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`insert into tenant ${sql.insert([{ id: upper, created: 1 }, { id: lower, created: 2 }])}`
        const byUpper = yield* sql`select id, created from tenant where id = ${upper}`
        const byLower = yield* sql`select id, created from tenant where id = ${lower}`
        // The two as parameters alone, in no column: bytes, not texts that a
        // collation of the connection may take as equal.
        const compared = yield* sql`select ${upper} = ${lower} as same, ${upper} in ${sql.in([lower])} as listed`
        return { byUpper, byLower, compared }
      })))
      expect(got).toEqual({
        ok: { byUpper: [{ id: upper, created: 1 }], byLower: [{ id: lower, created: 2 }], compared: [{ same: 0, listed: 0 }] }
      })
    }, SLOW)

    test("a text with a trailing space, an emoji and an accent is written and read back equal", async () => {
      const name = await schema(["create table note (n bigint not null primary key, body varchar(64) not null)"])
      const texts = ["a trailing space ", "an emoji 🦊 and 🇫🇷", "an accent: é, ü, ñ, Å", " both ends ", "é decomposed"]
      const got = outcome(await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`insert into note ${sql.insert(nonEmpty(texts.map((body, n) => ({ n, body }))))}`
        const all = yield* sql<{ body: string }>`select body from note order by n`
        const found = []
        for (const body of texts) found.push((yield* sql<{ n: number }>`select n from note where body = ${body}`).map((row) => row.n))
        return { all: all.map((row) => row.body), found }
      })))
      expect(got).toEqual({ ok: { all: texts, found: texts.map((_, n) => [n]) } })
    }, SLOW)

    test("SIMULTANEOUS_ASSIGNMENT is in force: update t set a = a + 1, b = a gives b the old a", async () => {
      const name = await schema(["create table t (id int not null primary key, a int not null, b int not null)", "insert into t values (1, 5, 0)"])
      const got = outcome(await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`update t set a = a + 1, b = a where id = ${1}`
        return yield* sql`select a, b from t where id = ${1}`
      })))
      expect(got).toEqual({ ok: [{ a: 6, b: 5 }] })
    }, SLOW)

    test("error 1062 has the driver's reason UniqueViolation, and errors 1451, 1452 and 4025 the reason ConstraintError, each with the driver's errno under it", async () => {
      const name = await schema([
        "create table parent (id int not null primary key)",
        "create table child (id int not null primary key, parent int not null, n int not null, unique key child_n (n), constraint child_parent_fk foreign key (parent) references parent (id), constraint child_ck1 check (n > 0))",
        "insert into parent values (1)",
        "insert into child values (1, 1, 1)"
      ])
      const tries = {
        1062: (sql: SqlClient.SqlClient) => sql`insert into child values (${2}, ${1}, ${1})`,
        1451: (sql: SqlClient.SqlClient) => sql`delete from parent where id = ${1}`,
        1452: (sql: SqlClient.SqlClient) => sql`insert into child values (${3}, ${9}, ${3})`,
        4025: (sql: SqlClient.SqlClient) => sql`insert into child values (${4}, ${1}, ${-4})`
      }
      const got: Record<string, unknown> = {}
      for (const [errno, statement] of Object.entries(tries)) {
        const ended = outcome(await run(name, Effect.flatMap(SqlClient.SqlClient, statement)))
        got[errno] = "failed" in ended ? { tag: ended.failed.tag, errno: ended.failed.errno, named: ended.failed.text.includes(ended.failed.tag) } : ended
      }
      const tag = (errno: string) => (errno === "1062" ? "UniqueViolation" : "ConstraintError")
      expect(got).toEqual(Object.fromEntries(Object.keys(tries).map((errno) => [errno, { tag: tag(errno), errno: Number(errno), named: true }])))
    }, SLOW)

    test("a transaction that a deadlock (1213) ends is rolled back, the error is the driver's DeadlockError with its errno, and the pool's next statement runs", async () => {
      const name = await schema([
        "create table t (id int not null primary key, v int not null)",
        "insert into t values " + Array.from({ length: 12 }, (_, i) => `(${i + 1}, 0)`).join(", ")
      ])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const held = { victim: yield* Deferred.make<void>(), other: yield* Deferred.make<void>() }
        // The victim changes one row, the other eleven: the server ends the
        // lighter one. Each then asks for a row that the other holds.
        const victim = yield* Effect.forkChild(Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`update t set v = 1 where id = ${1}`
          yield* Deferred.succeed(held.victim, undefined)
          yield* Deferred.await(held.other)
          yield* sql`update t set v = 1 where id = ${2}`
        }))))
        const other = yield* Effect.forkChild(Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`update t set v = 2 where id between ${2} and ${12}`
          yield* Deferred.succeed(held.other, undefined)
          yield* Deferred.await(held.victim)
          yield* sql`update t set v = 2 where id = ${1}`
        }))))
        const ended = outcome(yield* Fiber.join(victim))
        const otherEnded = outcome(yield* Fiber.join(other))
        const after = yield* sql<{ id: number; v: number }>`select id, v from t order by id`
        return { ended, otherEnded, after: after.map((row) => row.v) }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { ended, otherEnded, after } = got.value
      expect("failed" in ended ? [ended.failed.tag, ended.failed.errno] : ended).toEqual(["DeadlockError", 1213])
      expect(otherEnded).toEqual({ ok: undefined })
      expect(after).toEqual(Array.from({ length: 12 }, () => 2))
    }, SLOW)

    test("a transaction that a lock's wait (1205) ends is rolled back, the error is the driver's LockTimeoutError with its errno, and the pool's next statement runs", async () => {
      const name = await schema(["create table t (id int not null primary key, v int not null)", "insert into t values (1, 0), (2, 0)"])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const holding = yield* Deferred.make<void>()
        const done = yield* Deferred.make<void>()
        const holder = yield* Effect.forkChild(Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`update t set v = 9 where id = ${2}`
          yield* Deferred.succeed(holding, undefined)
          yield* Deferred.await(done)
        }))))
        yield* Deferred.await(holding)
        // Changes row 1, then waits for row 2 until the server's limit.
        const ended = outcome(
          yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`update t set v = 1 where id = ${1}`
            yield* sql`update t set v = 1 where id = ${2}`
          })))
        )
        yield* Deferred.succeed(done, undefined)
        const holderEnded = outcome(yield* Fiber.join(holder))
        const after = yield* sql<{ v: number }>`select v from t order by id`
        return { ended, holderEnded, after: after.map((row) => row.v) }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { ended, holderEnded, after } = got.value
      expect("failed" in ended ? [ended.failed.tag, ended.failed.errno] : ended).toEqual(["LockTimeoutError", 1205])
      expect(holderEnded).toEqual({ ok: undefined })
      // Row 1 is as it was: the transaction's first change was rolled back.
      expect(after).toEqual([0, 9])
    }, SLOW)

    const snapshot = version.startsWith("10.11.") ?
      "on 10.11 a plain read, another connection's commit, then a locking read give the new row and no error" :
      "a plain read, another connection's commit, then a locking read end the transaction with 1020 (the driver's unknown class, its errno readable); it is rolled back, and the pool's next statement runs"
    test(snapshot, async () => {
      const name = await schema(["create table t (id int not null primary key, v int not null)", "create table mark (n int not null primary key)", "insert into t values (1, 0)"])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const ended = outcome(
          yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${1})`
            const plain = yield* sql<{ v: number }>`select v from t where id = ${1}`
            yield* Effect.promise(() => one().query(`update ${name}.t set v = 7 where id = 1; commit`))
            const locking = yield* sql<{ v: number }>`select v from t where id = ${1} for update`
            return { plain: plain.map((row) => row.v), locking: locking.map((row) => row.v) }
          })))
        )
        const marks = yield* sql<{ n: number }>`select n from mark`
        return { ended, marks: marks.map((row) => row.n) }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { ended, marks } = got.value
      if (version.startsWith("10.11.")) {
        expect(ended).toEqual({ ok: { plain: [0], locking: [7] } })
        expect(marks).toEqual([1])
      } else {
        expect("failed" in ended ? [ended.failed.tag, ended.failed.errno] : ended).toEqual(["UnknownError", 1020])
        expect(marks).toEqual([])
      }
    }, SLOW)

    test("strict mode on each connection of a full pool, in a transaction and outside: 17 bytes for a binary(16) and 5 characters for a varchar(4) are each refused with 1406, and nothing of them is written; 16 bytes and 4 characters pass", async () => {
      const name = await schema(["create table s (n int not null primary key, id binary(16) not null, code varchar(4) not null)"])
      const sixteen = bytes(0x80, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 0xff)
      const seventeen = bytes(0x80, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 0xff, 0x01)
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const next = yield* Ref.make(0)
        // Each try on one connection: the two refused, then the one that
        // passes, with keys of its own.
        const tries = Effect.gen(function*() {
          const k = 10 * (yield* Ref.getAndUpdate(next, (n) => n + 1))
          const id = (yield* sql<{ id: number }>`select connection_id() as id`)[0]!.id
          const long = outcome(yield* Effect.exit(sql`insert into s values (${k + 1}, ${seventeen}, ${"abcd"})`))
          const wide = outcome(yield* Effect.exit(sql`insert into s values (${k + 2}, ${sixteen}, ${"abcde"})`))
          yield* sql`insert into s values (${k + 3}, ${sixteen}, ${"abcd"})`
          return { id, refused: [long, wide].map((one) => ("failed" in one ? one.failed.errno : "written")) }
        })
        const inside = yield* together(sql, POOL, tries)
        const outside = yield* Effect.forEach(Array.from({ length: POOL }), () => tries, { concurrency: "unbounded" })
        const rows = yield* sql<{ n: number; id: Uint8Array; code: string }>`select n, id, code from s order by n`
        return { inside, outside, rows }
      }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { inside, outside, rows } = got.value
      // A full pool: the tries ran on ten connections, the first one too.
      expect(new Set(inside.map((one) => one.id)).size).toBe(POOL)
      expect([...inside, ...outside].map((one) => one.refused)).toEqual(Array.from({ length: 2 * POOL }, () => [1406, 1406]))
      expect(rows).toEqual(Array.from({ length: 2 * POOL }, (_, k) => ({ n: 10 * k + 3, id: sixteen, code: "abcd" })))
    }, SLOW)

    // Each reason of an effect's end, as a text: its kind, and for a
    // `SqlError` its class and the server's number.
    const reasons = (exit: Exit.Exit<unknown, unknown> | undefined): ReadonlyArray<string> => {
      if (exit === undefined) return ["(not ended)"]
      if (Exit.isSuccess(exit)) return ["ok"]
      return exit.cause.reasons.map((reason) => {
        const value = reason._tag === "Fail" ? reason.error : reason._tag === "Die" ? reason.defect : undefined
        const what = SqlError.isSqlError(value) ? `${value.reason._tag} ${errnoOf(value) ?? "-"}` : String(value)
        return `${reason._tag} ${what}`
      })
    }

    // `depth` nested transactions: `first` at the outermost level, then
    // `last` at the innermost. Each level's end goes into `ended`, the
    // outermost first; the outermost's is given.
    const nest = <E>(sql: SqlClient.SqlClient, depth: number, first: Effect.Effect<unknown, E>, last: Effect.Effect<unknown, E>, ended: Array<Exit.Exit<unknown, unknown>>) => {
      const level = (k: number): Effect.Effect<unknown, E | SqlError.SqlError> => {
        const body = k === depth ? last : level(k + 1)
        return sql.withTransaction(k === 1 ? Effect.andThen(first, body) : body).pipe(Effect.onExit((exit) =>
          Effect.sync(() => {
            ended[k - 1] = exit
          })
        ))
      }
      return Effect.exit(level(1))
    }

    // A deadlock whose victim is a statement of the layer's transaction at
    // `depth`: the victim changes row 1 (at the outermost level), then row 2
    // (at the innermost); the other (the second layer) changes rows 2 to 12,
    // then row 1. Each asks for its second row once the other holds its
    // first: the server ends the victim, which changed fewer rows. Gives
    // each level's end, the other's end, and the victim's connection.
    const deadlock = (sql: SqlClient.SqlClient, other: SqlClient.SqlClient, depth: number) =>
      Effect.gen(function*() {
        const held = { victim: yield* Deferred.make<void>(), other: yield* Deferred.make<void>() }
        const connection = yield* Deferred.make<number>()
        const ended: Array<Exit.Exit<unknown, unknown>> = []
        const victim = yield* Effect.forkChild(nest(
          sql,
          depth,
          Effect.gen(function*() {
            const id = (yield* sql<{ id: number }>`select connection_id() as id`)[0]!.id
            yield* Deferred.succeed(connection, id)
            yield* sql`update t set v = v + 1 where id = ${1}`
          }),
          Effect.gen(function*() {
            yield* Deferred.succeed(held.victim, undefined)
            yield* Deferred.await(held.other)
            yield* sql`update t set v = v + 1 where id = ${2}`
          }),
          ended
        ).pipe(
          // A victim that ended before it held its row (a fault) lets the
          // other go on, and gives no connection (-1): the case then fails
          // by its assertions, not by a hang.
          Effect.tap(() => Effect.andThen(Deferred.succeed(held.victim, undefined), Deferred.succeed(connection, -1)))
        ))
        const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
          yield* other`update t set v = v + 1 where id between ${2} and ${12}`
          yield* Deferred.succeed(held.other, undefined)
          yield* Deferred.await(held.victim)
          yield* other`update t set v = v + 1 where id = ${1}`
        }))))
        const top = yield* Fiber.join(victim)
        const otherEnded = yield* Fiber.join(otherSide)
        return { levels: ended.map(reasons), top: reasons(top), other: reasons(otherEnded), connection: yield* Deferred.await(connection) }
      })

    const TABLE_T = ["create table t (id int not null primary key, v int not null)", "insert into t values " + Array.from({ length: 12 }, (_, i) => `(${i + 1}, 0)`).join(", ")]

    test("a deadlock (1213) of a statement of a nested transaction at depth 1, 2 and 3 ends each level with the driver's DeadlockError and its errno: no defect and no 1305 in what the caller gets", async () => {
      const name = await schema(TABLE_T)
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const runs = []
          for (const depth of [1, 2, 3]) runs.push({ depth, ...(yield* deadlock(sql, other, depth)) })
          const after = yield* sql<{ v: number }>`select v from t order by id`
          return { runs: runs.map(({ depth, levels, other, top }) => ({ depth, levels, top, other })), after: after.map((row) => row.v) }
        }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const deadlocked = ["Fail DeadlockError 1213"]
      expect(got.value.runs).toEqual([1, 2, 3].map((depth) => ({ depth, levels: Array.from({ length: depth }, () => deadlocked), top: deadlocked, other: ["ok"] })))
      // The victim's changes are gone; the other's three are there.
      expect(got.value.after).toEqual(Array.from({ length: 12 }, () => 3))
    }, SLOW)

    test("after a deadlock at depth 3, the victim's connection has no transaction open and keeps its session, and on it a nested transaction runs whole: its inner level that fails by 1062 is rolled back to its savepoint, and the outer commits its own rows", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const { connection, top } = yield* deadlock(sql, other, 3)
          const [state] = yield* sql<Session & { open: number }>`${sql.literal(SESSION_SQL)}, @@in_transaction as open`
          const nested = yield* sql.withTransaction(Effect.gen(function*() {
            const id = (yield* sql<{ id: number }>`select connection_id() as id`)[0]!.id
            yield* sql`insert into mark values (${1})`
            const inner = outcome(yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
              yield* sql`insert into mark values (${2})`
              yield* sql`insert into mark values (${1})`
            }))))
            yield* sql`insert into mark values (${3})`
            return { id, inner: "failed" in inner ? [inner.failed.tag, inner.failed.errno] : inner }
          }))
          const marks = yield* sql<{ n: number }>`select n from mark order by n`
          return { connection, top, state: state!, nested, marks: marks.map((row) => row.n) }
        }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { connection, marks, nested, state, top } = got.value
      expect(top).toEqual(["Fail DeadlockError 1213"])
      // The same connection, the layer's one: no transaction, its session.
      expect({ id: state.id, open: state.open }).toEqual({ id: connection, open: 0 })
      expect(withoutId({ id: state.id, mode: state.mode, quote: state.quote, zone: state.zone, autocommit: state.autocommit, isolation: state.isolation })).toEqual(WANT)
      expect(nested).toEqual({ id: connection, inner: ["UniqueViolation", 1062] })
      expect(marks).toEqual([1, 3])
    }, SLOW)

    const others = version.startsWith("10.11.") ?
      "1205 at depth 2 keeps the transaction and its savepoints: each level ends with LockTimeoutError and its errno, nothing is written, and an outer level that takes the inner one's failure commits its own rows only; on 10.11 a plain read, another's commit and a locking read at depth 2 give the new row and no error" :
      "1205 at depth 2 keeps the transaction and its savepoints: each level ends with LockTimeoutError and its errno, nothing is written, and an outer level that takes the inner one's failure commits its own rows only; 1020 at depth 2 ends the transaction: each level ends with its typed failure and errno, no defect, and nothing is written"
    test(others, async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          // The other holds row 2 until `done`.
          const holding = yield* Deferred.make<void>()
          const done = yield* Deferred.make<void>()
          const holder = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
            yield* other`update t set v = 9 where id = ${2}`
            yield* Deferred.succeed(holding, undefined)
            yield* Deferred.await(done)
          }))))
          yield* Deferred.await(holding)
          const waited: Array<Exit.Exit<unknown, unknown>> = []
          yield* nest(sql, 2, sql`insert into mark values (${11})`, Effect.andThen(sql`insert into mark values (${12})`, sql`update t set v = 1 where id = ${2}`), waited)
          const open = (yield* sql<{ open: number }>`select @@in_transaction as open`)[0]!.open
          const taken = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${13})`
            const inner = yield* Effect.exit(sql.withTransaction(Effect.andThen(sql`insert into mark values (${14})`, sql`update t set v = 1 where id = ${2}`)))
            yield* sql`insert into mark values (${15})`
            return reasons(inner)
          })))
          yield* Deferred.succeed(done, undefined)
          const held = reasons(yield* Fiber.join(holder))
          // A plain read at depth 2, the root's commit of a change of its
          // row, then a locking read of it.
          const changed: Array<Exit.Exit<unknown, unknown>> = []
          yield* nest(
            sql,
            2,
            sql`insert into mark values (${16})`,
            Effect.gen(function*() {
              yield* sql`insert into mark values (${17})`
              yield* sql`select v from t where id = ${3}`
              yield* Effect.promise(() => one().query(`update ${name}.t set v = 7 where id = 3; commit`))
              return (yield* sql<{ v: number }>`select v from t where id = ${3} for update`).map((row) => row.v)
            }),
            changed
          )
          const marks = yield* sql<{ n: number }>`select n from mark order by n`
          return {
            waited: waited.map(reasons),
            open,
            taken: Exit.isSuccess(taken) ? taken.value : reasons(taken),
            held,
            changed: changed.map(reasons),
            changedValue: Exit.isSuccess(changed[1]!) ? changed[1].value : null,
            marks: marks.map((row) => row.n)
          }
        }))
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const { changed, changedValue, held, marks, open, taken, waited } = got.value
      expect(waited).toEqual([["Fail LockTimeoutError 1205"], ["Fail LockTimeoutError 1205"]])
      expect(open).toBe(0)
      expect(taken).toEqual(["Fail LockTimeoutError 1205"])
      expect(held).toEqual(["ok"])
      if (version.startsWith("10.11.")) {
        expect(changed).toEqual([["ok"], ["ok"]])
        expect(changedValue).toEqual([7])
        // 11 and 12 rolled back; 14 rolled back to its savepoint.
        expect(marks).toEqual([13, 15, 16, 17])
      } else {
        expect(changed).toEqual([["Fail UnknownError 1020"], ["Fail UnknownError 1020"]])
        expect(marks).toEqual([13, 15])
      }
    }, SLOW)

    // The texts of `BeginTransaction` that are not Effect's own, and that
    // the server takes as a begin.
    const BEGINS = ["BEGIN;", "START\nTRANSACTION READ WRITE", "begin;"]

    for (const begin of BEGINS) {
      test(`with BeginTransaction given as ${JSON.stringify(begin)}, a transaction on one connection that inserts a row and fails its body is rolled back: the failure is the body's, the connection has no transaction open at its next use, and after the next transaction a second connection sees that one's row alone`, async () => {
        const name = await schema(["create table mark (n int not null primary key)"])
        const got = await run(name, Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const state = Effect.map(sql<{ id: number; open: number }>`select connection_id() as id, @@in_transaction as open`, (rows) => rows[0]!)
          // Statements one after another: one connection of the pool.
          const first = yield* state
          const failed = yield* Effect.exit(
            sql.withTransaction(Effect.andThen(sql`insert into mark values (${1})`, Effect.fail("the body's own failure"))).pipe(Effect.provideService(SqlClient.BeginTransaction, begin))
          )
          const next = yield* state
          yield* sql.withTransaction(sql`insert into mark values (${2})`)
          const seen = (yield* Effect.promise(() => one().query(`select n from ${name}.mark order by n`))).trim()
          return { failed: reasons(failed), same: next.id === first.id, open: next.open, seen }
        }))
        expect(Exit.isSuccess(got)).toBe(true)
        if (!Exit.isSuccess(got)) return
        expect(got.value).toEqual({ failed: ["Fail the body's own failure"], same: true, open: 0, seen: "2" })
      }, SLOW)
    }

    // A deadlock that the body of a transaction catches (`catchTag`), at
    // `depth` 1 (its own write) or 2 (a nested transaction's write), after
    // the body inserted mark 1; then the body inserts mark 2, and ends well
    // or fails with an error of its own. The victim changes row 1 and the
    // mark, then row 2; the other (the second layer) rows 2 to 12, then row
    // 1. Gives what the catch got, the insert of mark 2, the outermost's
    // end and the other's.
    const caught = (sql: SqlClient.SqlClient, other: SqlClient.SqlClient, depth: 1 | 2, then: "ends well" | "fails") =>
      Effect.gen(function*() {
        const held = { victim: yield* Deferred.make<void>(), other: yield* Deferred.make<void>() }
        const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
          yield* other`update t set v = v + 1 where id between ${2} and ${12}`
          yield* Deferred.succeed(held.other, undefined)
          yield* Deferred.await(held.victim)
          yield* other`update t set v = v + 1 where id = ${1}`
        }))))
        let got: ReadonlyArray<string> = ["(no catch)"]
        let second: ReadonlyArray<string> = ["(not run)"]
        const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`insert into mark values (${1})`
          yield* sql`update t set v = v + 1 where id = ${1}`
          const write = Effect.gen(function*() {
            yield* Deferred.succeed(held.victim, undefined)
            yield* Deferred.await(held.other)
            yield* sql`update t set v = v + 1 where id = ${2}`
          })
          yield* (depth === 2 ? sql.withTransaction(write) : write).pipe(
            Effect.andThen(Effect.sync(() => {
              got = ["ok"]
            })),
            Effect.catchTag("SqlError", (error) =>
              Effect.sync(() => {
                got = reasons(Exit.fail(error))
              }))
          )
          second = reasons(yield* Effect.exit(sql`insert into mark values (${2})`))
          if (then === "fails") return yield* Effect.fail("the body's own failure")
        })))
        // A victim that ended before it held its row (a fault) lets the other
        // go on: the case then fails by its assertions, not by a hang.
        yield* Deferred.succeed(held.victim, undefined)
        return { depth, then, caught: got, second, outer: reasons(outer), other: reasons(yield* Fiber.join(otherSide)) }
      })

    test("after a deadlock (1213) that a transaction's body catches, at depth 1 and at depth 2, its next insert is not sent and fails with the driver's DeadlockError and its errno, the outermost transaction fails typed with no defect whether the body then ends well or fails, and a second connection sees no mark", async () => {
      const cases = [[1, "ends well"], [1, "fails"], [2, "ends well"], [2, "fails"]] as const
      const ran = []
      for (const [depth, then] of cases) {
        const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
        const got = await runTwo(name, (sql, other) => caught(sql, other, depth, then))
        const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
        ran.push(Exit.isSuccess(got) ? { ...got.value, seen } : { depth, then, failed: reasons(got), seen })
      }
      const deadlocked = ["Fail DeadlockError 1213"]
      expect(ran).toEqual(cases.map(([depth, then]) => ({
        depth,
        then,
        caught: deadlocked,
        second: deadlocked,
        outer: then === "fails" ? ["Fail the body's own failure"] : deadlocked,
        other: ["ok"],
        seen: ""
      })))
    }, SLOW)

    test("a write of a transaction that waits, in another fiber, behind a statement of the same transaction that a deadlock (1213) ends is not sent: it fails with the driver's DeadlockError and its errno, the transaction fails typed, and a second connection sees no mark", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const held = { victim: yield* Deferred.make<void>(), other: yield* Deferred.make<void>() }
          // The other side (the second layer): rows 2 to 12, then row 1.
          const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
            yield* other`update t set v = v + 1 where id between ${2} and ${12}`
            yield* Deferred.succeed(held.other, undefined)
            yield* Deferred.await(held.victim)
            yield* other`update t set v = v + 1 where id = ${1}`
          }))))
          let ended: ReadonlyArray<string> = ["(not run)"]
          let queued: ReadonlyArray<string> = ["(not run)"]
          const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${1})`
            yield* sql`update t set v = v + 1 where id = ${1}`
            yield* Deferred.await(held.other)
            // Each fiber starts at once, and runs until it waits: the first
            // on the server, for row 2; the second behind it, on the
            // connection of the same transaction. A second that ran first
            // would end well, and the case would fail.
            const first = yield* Effect.forkChild(Effect.exit(sql`update t set v = v + 1 where id = ${2}`), { startImmediately: true })
            const second = yield* Effect.forkChild(Effect.exit(sql`insert into mark values (${2})`), { startImmediately: true })
            yield* Deferred.succeed(held.victim, undefined)
            ended = reasons(yield* Fiber.join(first))
            queued = reasons(yield* Fiber.join(second))
          })))
          // A victim that ended before it held its row (a fault) lets the
          // other go on: the case then fails by its assertions, not by a hang.
          yield* Deferred.succeed(held.victim, undefined)
          return { ended, queued, outer: reasons(outer), other: reasons(yield* Fiber.join(otherSide)) }
        }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const deadlocked = ["Fail DeadlockError 1213"]
      expect({ ...got.value, seen }).toEqual({ ended: deadlocked, queued: deadlocked, outer: deadlocked, other: ["ok"], seen: "" })
    }, SLOW)

    // The server's count of deadlocks since it started.
    const deadlocks = async () => Number((await one().query("show global status like 'Innodb_deadlocks'")).trim().split("\t")[1])
    // What a statement of a taking gets after an interruption: the layer's
    // own error, with no errno.
    const cutOff = ["Fail UnknownError -"]

    // A statement interrupted while the server ends its transaction with a
    // deadlock, at `depth` 1 (the transaction's own) or 2 (a nested
    // transaction's), after the body inserted mark 1; a write of another
    // fiber waits behind it on the permit (mark 3), and the body goes on
    // after the interruption, as after a timeout (mark 2), then ends well or
    // fails with an error of its own. The victim changes row 1 and the mark;
    // the other (the second layer) rows 2 to 12, and gives the context of
    // its transaction. Then, in one step that does not wait (each fiber
    // started at once runs until it waits, and each statement is unprepared,
    // so its text is written at once): the other asks for row 1, the victim
    // for row 2, and the victim's statement is interrupted. So the two texts
    // that close the cycle are on their way before the driver's kill (which
    // first opens a connection of its own), and the server's 1213 comes
    // while the driver drops the statement's answer; the count of the
    // server's deadlocks shows that it came. Gives what each got, the
    // outermost's end and the other's.
    const interruptedDeadlock = (sql: SqlClient.SqlClient, other: SqlClient.SqlClient, depth: 1 | 2, then: "ends well" | "fails") =>
      Effect.gen(function*() {
        const held = { other: yield* Deferred.make<Context.Context<never>>(), done: yield* Deferred.make<void>() }
        const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
          yield* other`update t set v = v + 1 where id between ${2} and ${12}`
          yield* Deferred.succeed(held.other, yield* Effect.context<never>())
          yield* Deferred.await(held.done)
        }))))
        let cut: ReadonlyArray<string> = ["(not run)"]
        let queued: ReadonlyArray<string> = ["(not run)"]
        let next: ReadonlyArray<string> = ["(not run)"]
        let closing: ReadonlyArray<string> = ["(not run)"]
        const level = Effect.gen(function*() {
          const otherContext = yield* Deferred.await(held.other)
          const closes = yield* Effect.forkChild(Effect.exit(Effect.provideContext(other`update t set v = v + 1 where id = ${1}`.unprepared, otherContext)), { startImmediately: true })
          const waiting = yield* Effect.forkChild(sql`update t set v = v + 1 where id = ${2}`.unprepared, { startImmediately: true })
          const behind = yield* Effect.forkChild(Effect.exit(sql`insert into mark values (${3})`), { startImmediately: true })
          const interrupting = yield* Effect.forkChild(Fiber.interrupt(waiting), { startImmediately: true })
          yield* Fiber.join(interrupting)
          cut = reasons(yield* Fiber.await(waiting))
          queued = reasons(yield* Fiber.join(behind))
          next = reasons(yield* Effect.exit(sql`insert into mark values (${2})`))
          closing = reasons(yield* Fiber.join(closes))
          if (then === "fails") return yield* Effect.fail("the body's own failure")
        })
        const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`insert into mark values (${1})`
          yield* sql`update t set v = v + 1 where id = ${1}`
          yield* depth === 2 ? sql.withTransaction(level) : level
        })))
        yield* Deferred.succeed(held.done, undefined)
        return { depth, then, cut, queued, next, closing, outer: reasons(outer), other: reasons(yield* Fiber.join(otherSide)) }
      })

    test("a statement interrupted while the server ends its transaction with a deadlock (1213), at depth 1 and at depth 2, ends the taking: a write of another fiber that waited on the permit, and the body's own write after the interruption, are not sent and fail with the layer's error; the outermost transaction fails with it, or with the body's own failure, and no defect (no 1305); the server counted each deadlock, and a second connection sees no mark", async () => {
      const cases = [[1, "ends well"], [1, "fails"], [2, "ends well"], [2, "fails"]] as const
      const ran = []
      for (const [depth, then] of cases) {
        const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
        const before = await deadlocks()
        const got = await runTwo(name, (sql, other) => interruptedDeadlock(sql, other, depth, then))
        const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
        const counted = (await deadlocks()) - before
        ran.push(Exit.isSuccess(got) ? { ...got.value, seen, counted } : { depth, then, failed: reasons(got), seen, counted })
      }
      expect(ran).toEqual(cases.map(([depth, then]) => ({
        depth,
        then,
        cut: ["Interrupt undefined"],
        queued: cutOff,
        next: cutOff,
        closing: ["ok"],
        outer: then === "fails" ? ["Fail the body's own failure"] : cutOff,
        other: ["ok"],
        seen: "",
        counted: 1
      })))
    }, SLOW)

    test("a statement of a transaction interrupted while it waits for a lock, which the server takes back alone, ends the taking: the body's next write is not sent, the transaction fails with the layer's error, its connection goes back to the pool with no transaction open, and a second connection sees no mark", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const held = { other: yield* Deferred.make<void>(), done: yield* Deferred.make<void>() }
          // The other side holds row 2 until the end, and asks for nothing.
          const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
            yield* other`update t set v = v + 1 where id = ${2}`
            yield* Deferred.succeed(held.other, undefined)
            yield* Deferred.await(held.done)
          }))))
          yield* Deferred.await(held.other)
          let id = -1
          let cut: ReadonlyArray<string> = ["(not run)"]
          let next: ReadonlyArray<string> = ["(not run)"]
          const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            id = (yield* sql<{ id: number }>`select connection_id() as id`)[0]!.id
            yield* sql`insert into mark values (${1})`
            const waiting = yield* Effect.forkChild(sql`update t set v = v + 1 where id = ${2}`, { startImmediately: true })
            yield* Fiber.interrupt(waiting)
            cut = reasons(yield* Fiber.await(waiting))
            next = reasons(yield* Effect.exit(sql`insert into mark values (${2})`))
          })))
          yield* Deferred.succeed(held.done, undefined)
          const otherEnded = reasons(yield* Fiber.join(otherSide))
          const after = (yield* sql<{ id: number; open: number }>`select connection_id() as id, @@in_transaction as open`)[0]!
          return { cut, next, outer: reasons(outer), other: otherEnded, same: after.id === id, open: after.open }
        }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect({ ...got.value, seen }).toEqual({ cut: ["Interrupt undefined"], next: cutOff, outer: cutOff, other: ["ok"], same: true, open: 0, seen: "" })
    }, SLOW)

    // The stream of a statement of a transaction: what it gave, then the
    // body's next write (mark 2), the outermost's end, and the marks that
    // a second connection sees.
    test("a stream of a transaction whose statement gets 1213 ends the taking: the stream fails with the driver's DeadlockError, the body's next write and the COMMIT are not sent, and a second connection sees no mark", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const held = { victim: yield* Deferred.make<void>(), other: yield* Deferred.make<void>() }
          // The other side (the second layer): rows 2 to 12, then row 1.
          const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
            yield* other`update t set v = v + 1 where id between ${2} and ${12}`
            yield* Deferred.succeed(held.other, undefined)
            yield* Deferred.await(held.victim)
            yield* other`update t set v = v + 1 where id = ${1}`
          }))))
          let streamed: ReadonlyArray<string> = ["(not run)"]
          let next: ReadonlyArray<string> = ["(not run)"]
          const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${1})`
            yield* sql`update t set v = v + 1 where id = ${1}`
            yield* Deferred.await(held.other)
            yield* Deferred.succeed(held.victim, undefined)
            // A locking read of row 2, which the other holds: the cycle.
            streamed = reasons(yield* Effect.exit(Stream.runCollect(sql`select v from t where id = ${2} for update`.stream)))
            next = reasons(yield* Effect.exit(sql`insert into mark values (${2})`))
          })))
          yield* Deferred.succeed(held.victim, undefined)
          return { streamed, next, outer: reasons(outer), other: reasons(yield* Fiber.join(otherSide)) }
        }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      const deadlocked = ["Fail DeadlockError 1213"]
      expect({ ...got.value, seen }).toEqual({ streamed: deadlocked, next: deadlocked, outer: deadlocked, other: ["ok"], seen: "" })
    }, SLOW)

    test("a stream of a transaction that fails with 1054 fails with that error and its errno, not with the layer's, and the taking goes on: the body's next write is sent, and the transaction commits both marks", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        let failed: ReadonlyArray<string> = ["(not run)"]
        let said = { message: "(not run)", cause: "(not run)" }
        let next: ReadonlyArray<string> = ["(not run)"]
        const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
          yield* sql`insert into mark values (${1})`
          const exit = yield* Effect.exit(Stream.runCollect(sql`select nothing from t`.stream))
          failed = reasons(exit)
          // The driver's words, and the server's under them.
          const error = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === "Fail") : undefined
          if (error !== undefined && SqlError.isSqlError(error.error)) {
            const cause: unknown = error.error.reason.cause
            said = { message: error.error.reason.message ?? "", cause: cause instanceof Error ? cause.message : String(cause) }
          }
          next = reasons(yield* Effect.exit(sql`insert into mark values (${2})`))
        })))
        return { failed, message: said.message, unknownColumn: said.cause.startsWith("Unknown column 'nothing'"), next, outer: reasons(outer) }
      }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect({ ...got.value, seen }).toEqual({ failed: ["Fail SqlSyntaxError 1054"], message: "Failed to execute statement", unknownColumn: true, next: ["ok"], outer: ["ok"], seen: "1\n2" })
    }, SLOW)

    test("a consumer of a stream of a transaction that runs a statement of the same transaction for each row ends: each row's mark is written, and the transaction commits them", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await run(name, Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        return reasons(yield* Effect.exit(sql.withTransaction(
          Stream.runForEach(sql<{ id: number }>`select id from t where id <= ${3} order by id`.stream, (row) => sql`insert into mark values (${row.id})`)
        )))
      }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect({ outer: got.value, seen }).toEqual({ outer: ["ok"], seen: "1\n2\n3" })
    }, SLOW)

    // A body that fails while another fiber's statement holds the permit,
    // at `depth` 1 (the transaction's own) or 2 (a nested transaction's),
    // after the outermost inserted mark 1 and changed row 1: its clean-up
    // (`ROLLBACK`, or `ROLLBACK TO SAVEPOINT`) waits on the permit, with
    // the yes of `isTransaction`. Then (`how`) the statement that holds the
    // permit, which waits for row 2, gets 1213 (the other side, the second
    // layer, asks for row 1), or is interrupted. The fiber that does it
    // waits for the body's failure: the body's fiber goes on to its
    // clean-up without a wait before it. Gives what each got, the
    // outermost's end, the other's, and the state of the connection at its
    // next use.
    const cleanupBehind = (sql: SqlClient.SqlClient, other: SqlClient.SqlClient, depth: 1 | 2, how: "deadlock" | "interrupt") =>
      Effect.gen(function*() {
        const held = { other: yield* Deferred.make<Context.Context<never>>(), done: yield* Deferred.make<void>() }
        const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
          yield* other`update t set v = v + 1 where id between ${2} and ${12}`
          yield* Deferred.succeed(held.other, yield* Effect.context<never>())
          yield* Deferred.await(held.done)
        }))))
        const otherContext = yield* Deferred.await(held.other)
        const failing = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>()
        const trigger = yield* Effect.forkChild(Effect.gen(function*() {
          const waiting = yield* Deferred.await(failing)
          if (how === "deadlock") return reasons(yield* Effect.exit(Effect.provideContext(other`update t set v = v + 1 where id = ${1}`, otherContext)))
          yield* Fiber.interrupt(waiting)
          return ["(none)"]
        }))
        let id = -1
        let waiting: Fiber.Fiber<unknown, unknown> | undefined
        const level = Effect.gen(function*() {
          waiting = yield* Effect.forkChild(sql`update t set v = v + 1 where id = ${2}`, { startImmediately: true })
          yield* Deferred.succeed(failing, waiting)
          return yield* Effect.fail("the body's own failure")
        })
        const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
          id = (yield* sql<{ id: number }>`select connection_id() as id`)[0]!.id
          yield* sql`insert into mark values (${1})`
          yield* sql`update t set v = v + 1 where id = ${1}`
          yield* depth === 2 ? sql.withTransaction(level) : level
        })))
        const closing = yield* Fiber.join(trigger)
        const held2 = waiting === undefined ? ["(not run)"] : reasons(yield* Fiber.await(waiting))
        yield* Deferred.succeed(held.done, undefined)
        const otherEnded = reasons(yield* Fiber.join(otherSide))
        const after = (yield* sql<{ id: number; open: number }>`select connection_id() as id, @@in_transaction as open`)[0]!
        return { depth, how, waiting: held2, closing, outer: reasons(outer), other: otherEnded, same: after.id === id, open: after.open }
      })

    test("a body that fails while another fiber's statement holds the permit, at depth 1 and at depth 2, and that statement then gets 1213 or is interrupted: the clean-up that waited is not sent and adds no defect, the transaction fails with the body's own failure alone, its connection has no transaction open at its next use, and a second connection sees no mark", async () => {
      const cases = [[1, "deadlock"], [2, "deadlock"], [1, "interrupt"], [2, "interrupt"]] as const
      const ran = []
      for (const [depth, how] of cases) {
        const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
        const got = await runTwo(name, (sql, other) => cleanupBehind(sql, other, depth, how))
        const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
        ran.push(Exit.isSuccess(got) ? { ...got.value, seen } : { depth, how, failed: reasons(got), seen })
      }
      expect(ran).toEqual(cases.map(([depth, how]) => ({
        depth,
        how,
        waiting: how === "deadlock" ? ["Fail DeadlockError 1213"] : ["Interrupt undefined"],
        closing: how === "deadlock" ? ["ok"] : ["(none)"],
        outer: ["Fail the body's own failure"],
        other: ["ok"],
        same: true,
        open: 0,
        seen: ""
      })))
    }, SLOW)

    // The error of a taking whose scope closed, as the layer words it.
    const OVER = "The transaction of this taking is over: its connection went back to the pool, and no later statement of it is sent"
    // The reasons of an end, and the message of its first SqlError.
    const said = (exit: Exit.Exit<unknown, unknown>) => {
      const fail = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === "Fail") : undefined
      return { reasons: reasons(exit), message: fail !== undefined && SqlError.isSqlError(fail.error) ? fail.error.reason.message : "(none)" }
    }

    test("a fiber that a transaction's body forked apart, held until the transaction rolled back or committed, then runs an insert: it is not sent, and fails with the layer's error that the transaction is over; a second connection sees the transaction's own mark only if it committed, and never the late one", async () => {
      const cases = ["rolls back", "commits"] as const
      const ran = []
      for (const end of cases) {
        const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
        const got = await run(name, Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const go = yield* Deferred.make<void>()
          let late: Fiber.Fiber<Exit.Exit<unknown, unknown>> | undefined
          const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${1})`
            late = yield* Effect.forkDetach(Effect.andThen(Deferred.await(go), Effect.exit(sql`insert into mark values (${99})`)))
            if (end === "rolls back") return yield* Effect.fail("the body's own failure")
          })))
          yield* Deferred.succeed(go, undefined)
          const lateEnded = late === undefined ? { reasons: ["(not forked)"], message: "(none)" } : said(yield* Fiber.join(late))
          return { end, outer: reasons(outer), late: lateEnded }
        }))
        const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
        ran.push(Exit.isSuccess(got) ? { ...got.value, seen } : { end, failed: reasons(got), seen })
      }
      expect(ran).toEqual([
        { end: "rolls back", outer: ["Fail the body's own failure"], late: { reasons: ["Fail UnknownError -"], message: OVER }, seen: "" },
        { end: "commits", outer: ["ok"], late: { reasons: ["Fail UnknownError -"], message: OVER }, seen: "1" }
      ])
    }, SLOW)

    test("a fiber of a transaction whose insert queues on the permit behind the COMMIT is not sent: it fails with the layer's error that the transaction is over, and a second connection sees the transaction's rows but not its mark", async () => {
      const name = await schema([...TABLE_T, "create table mark (n int not null primary key)"])
      const got = await runTwo(name, (sql, other) =>
        Effect.gen(function*() {
          const held = { other: yield* Deferred.make<void>(), done: yield* Deferred.make<void>(), late: yield* Deferred.make<void>() }
          // The other side holds row 2 until `done`.
          const otherSide = yield* Effect.forkChild(Effect.exit(other.withTransaction(Effect.gen(function*() {
            yield* other`update t set v = v + 1 where id = ${2}`
            yield* Deferred.succeed(held.other, undefined)
            yield* Deferred.await(held.done)
          }))))
          yield* Deferred.await(held.other)
          let waiting: Fiber.Fiber<unknown, unknown> | undefined
          let late: Fiber.Fiber<Exit.Exit<unknown, unknown>> | undefined
          const outer = yield* Effect.exit(sql.withTransaction(Effect.gen(function*() {
            yield* sql`insert into mark values (${1})`
            // A statement that holds the permit while it waits for row 2,
            // and a fiber that inserts once the body has ended.
            waiting = yield* Effect.forkDetach(sql`update t set v = v + 1 where id = ${2}`, { startImmediately: true })
            late = yield* Effect.forkDetach(Effect.andThen(Deferred.await(held.late), Effect.exit(sql`insert into mark values (${99})`)))
            // The body ends: its COMMIT waits on the permit behind the
            // statement. The late fiber then queues behind the COMMIT, and
            // only then does the other side let row 2 go.
            yield* Deferred.succeed(held.late, undefined)
            yield* Deferred.succeed(held.done, undefined)
          })))
          const lateEnded = late === undefined ? { reasons: ["(not forked)"], message: "(none)" } : said(yield* Fiber.join(late))
          const waited = waiting === undefined ? ["(not forked)"] : reasons(yield* Fiber.await(waiting))
          return { outer: reasons(outer), waited, late: lateEnded, other: reasons(yield* Fiber.join(otherSide)) }
        }))
      const seen = (await one().query(`select n from ${name}.mark order by n`)).trim()
      const row = (await one().query(`select v from ${name}.t where id = 2`)).trim()
      expect(Exit.isSuccess(got)).toBe(true)
      if (!Exit.isSuccess(got)) return
      expect({ ...got.value, seen, row }).toEqual({ outer: ["ok"], waited: ["ok"], late: { reasons: ["Fail UnknownError -"], message: OVER }, other: ["ok"], seen: "1", row: "2" })
    }, SLOW)
  })
}
