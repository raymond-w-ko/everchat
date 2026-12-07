// Tests of the store's user's rights (`schema/mariadb-admin/grants.sql`,
// which `make` of `../tests/schema.ts` runs after the tables and the seed).
// On each server that `EVERCHAT_MARIADB` names, each case on a schema of its
// own, as the store's user (`USER` of `../tests/server.ts`, which `start`
// makes) over the driver's client:
//
// - what the store needs passes: the start's check, a read and an insert of
//   each table, an update of a column that changes, the delete of old
//   diagnostics;
// - what the rights refuse, each with the server's number: an update of
//   each table of the log and of the other tables that refuse one (1142), an
//   update of a column that does not change (a row's chat, key or tenant,
//   by any name, 1143), a delete of each table but the diagnostics', the
//   parents of a cascade among them (1142), a `replace` (it needs delete),
//   an insert of a kind, a read of a table that is not EverChat's in the
//   same schema (1142, and `show tables` does not list it), and a table
//   made, altered or dropped.
//
// With no server: each table's update right in the file names the columns
// that change of the table's description (`@everchat/core/tables`), and
// no other table has one: the description makes the file's column lists.
// The delete right is the log's alone: the one table that the store's SQL
// deletes from (the scan of `@everchat/sqlite/testing/scan`), which the
// description's `deletes` allows. That field drives SQLite's triggers,
// what the database lets pass (a cascade's deletes too), not the right.
//
// With the variable not there (the unit tier, the scoped check), the cases
// on a server skip, and their name says so; set with no path in it, one
// case fails.

import { describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Redacted } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { changing, TABLES as DESCRIPTION, table, type TableName } from "@everchat/core/tables"
import { writeFaults, writes } from "@everchat/sqlite/testing/scan"
import { grants, make, texts } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { check } from "./check.ts"
import { client } from "./client.ts"
import { errnoOf } from "./session.ts"
import { TABLES } from "./tables.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a case that starts a server: no measure of speed.
const SLOW = 4 * WAIT_MAX

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// The tables whose rows may change, with the columns that the user may
// update (docs/schema.html, section 1).
const UPDATES: Readonly<Record<string, ReadonlyArray<string>>> = {
  everchat_chat: ["pick", "goal", "draft", "taken", "seq", "wakeups", "updated"],
  everchat_launch: ["ended", "why"],
  everchat_turn: ["status", "ended", "why"],
  everchat_call: ["status", "output", "size", "shown", "pgid", "ended"],
  everchat_view: ["parts", "batch", "updated"],
  everchat_approval: ["status", "who", "answer", "answered", "output", "ended", "msg", "updated"],
  everchat_wake: ["due", "slot", "pending", "missed", "fired", "last_turn", "settled", "failed", "stopped", "why", "stop_call", "updated"]
}

// The one table with delete.
const DELETES = ["everchat_log"]

// The SQL of the store on MariaDB: the shared store's source (`@everchat/sqlite/sql`)
// and MariaDB's dialect (`./mariadb.ts`), as texts.
const STORE_SQL = [Bun.resolveSync("@everchat/sqlite/sql", import.meta.dir), path.join(import.meta.dir, "mariadb.ts")]
  .map((file) => fs.readFileSync(file, "utf8"))
  .join("\n")

test("the file's update rights are the description's: each table with columns that change has update on them (in any order: a grant's list has none), and no other table has update", () => {
  const rights = Object.fromEntries(
    [...grants().matchAll(/^grant ([^\n]*) on (everchat_\w+) to everchat;$/gm)].map((m) => [m[2]!, /update \(([^)]*)\)/.exec(m[1]!)?.[1]?.split(", ").sort() ?? []])
  )
  expect(Object.keys(rights)).toEqual(DESCRIPTION.map((table) => table.name))
  expect(rights).toEqual(Object.fromEntries(DESCRIPTION.map((table) => [table.name, [...changing(table.name)].sort()])))
  // The literal list of this file's cases is the description's too.
  expect(Object.fromEntries(Object.entries(rights).filter(([, columns]) => columns.length > 0))).toEqual(Object.fromEntries(Object.entries(UPDATES).map(([name, columns]) => [name, [...columns].sort()])))
})

test("the file's delete right is the store's: only the log, the one table that the store's SQL deletes from, a table whose rows the description deletes; and no write of MariaDB's dialect breaks the scan's rule", () => {
  // The description's `deletes` says what the database lets pass (SQLite's
  // triggers): many tables' rows go, by the cascade of a chat or a tenant.
  // The right of the store's user is narrower: the deletes of its SQL.
  const rights = [...grants().matchAll(/^grant ([^\n]*) on (everchat_\w+) to everchat;$/gm)]
  const deletes = rights.filter((m) => /(^|, )delete(,|$)/.test(m[1]!)).map((m) => m[2]!)
  expect(deletes).toEqual(DELETES)
  const found = writes(STORE_SQL)
  expect([...new Set(found.filter((one) => one.form.startsWith("delete")).map((one) => one.table))]).toEqual(DELETES)
  expect(DELETES.map((name) => table(name as TableName).deletes)).toEqual(["yes"])
  expect(writeFaults(found)).toEqual([])
  // The dialect's own writes: the pick's insert and the view's update and insert.
  expect(writes(fs.readFileSync(path.join(import.meta.dir, "mariadb.ts"), "utf8")).map((one) => [one.form, one.table, one.columns])).toEqual([
    ["insert", "everchat_pick", []],
    ["update", "everchat_view", ["parts", "batch", "updated"]],
    ["insert", "everchat_view", []]
  ])
})

// The server's number of a statement's failure, or "ok".
const outcome = (exit: Exit.Exit<unknown, unknown>): number | string => {
  if (Exit.isSuccess(exit)) return "ok"
  const reason = exit.cause.reasons[0]
  const error = reason?._tag === "Fail" ? reason.error : undefined
  return SqlError.isSqlError(error) ? (errnoOf(error) ?? "SqlError") : "defect " + String(exit.cause)
}

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/mariadb/src/grants.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)})`)
  })
}

for (const server of PATHS) {
  describe(`the store's user's rights on MariaDB ${versionOf(server)} (${server})`, () => {
    // Runs `body` on a schema of its own, made by `make` (the grants
    // too), with the driver's client as the store's user; root's `query`
    // first makes `orders`, a table of the product beside EverChat's.
    const asUser = async <A>(body: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>): Promise<A> => {
      const one: Server = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      try {
        const name = named()
        await make(one, name)
        await one.query(`use ${name}; create table orders (id int primary key, total int); insert into orders values (1, 10)`)
        const layer = client({ socket: one.socket, user: USER, password: Redacted.make(PASSWORD), schema: name })
        return await Effect.runPromise(Effect.gen(function*() {
          return yield* body(yield* SqlClient.SqlClient)
        }).pipe(Effect.provide(Layer.fresh(layer))))
      } finally {
        await one.stop()
      }
    }

    test("the store's user: the start's check passes; each table can be read; each but the kinds takes an insert's right; each column of UPDATES can be updated, and the old diagnostics deleted", async () => {
      const got = await asUser((sql) =>
        Effect.gen(function*() {
          const user = (yield* sql.unsafe<{ user: string }>("select current_user() as user"))[0]?.user
          const checked = outcome(yield* Effect.exit(check(texts()).pipe(Effect.provideService(SqlClient.SqlClient, sql))))
          const reads = yield* Effect.forEach(TABLES, (table) => Effect.map(Effect.exit(sql.unsafe(`select * from ${table} limit 1`)), (exit) => [table, outcome(exit)]))
          // An insert with no row (a select of none): the right alone.
          const inserts = yield* Effect.forEach(TABLES, (table) =>
            Effect.map(Effect.exit(sql.unsafe(`insert into ${table} select * from ${table} where false`)), (exit) => [table, outcome(exit)]))
          const updates = yield* Effect.forEach(Object.entries(UPDATES), ([table, columns]) =>
            Effect.map(Effect.exit(sql.unsafe(`update ${table} set ${columns.map((column) => `\`${column}\` = \`${column}\``).join(", ")} where false`)), (exit) => [table, outcome(exit)]))
          const deleted = outcome(yield* Effect.exit(sql.unsafe("delete from everchat_log where created < 0")))
          return { user, checked, reads, inserts, updates, deleted }
        })
      )
      expect(got.user).toBe(`${USER}@%`)
      expect(got.checked).toBe("ok")
      expect(got.reads).toEqual(TABLES.map((table): Array<string | number> => [table, "ok"]) as typeof got.reads)
      expect(got.inserts).toEqual(TABLES.map((table): Array<string | number> => [table, table === "everchat_kind" ? 1142 : "ok"]) as typeof got.inserts)
      expect(got.updates).toEqual(Object.keys(UPDATES).map((table) => [table, "ok"]))
      expect(got.deleted).toBe("ok")
    }, SLOW)

    test("the refusals: an update of the log and of each table that refuses one (1142), of a column that does not change, a row's chat, key or tenant by any name (1143), a delete of each table but the diagnostics', the parents of a cascade among them (1142), a replace, a read of a table that is not EverChat's, and a table made, altered or dropped", async () => {
      const got = await asUser((sql) =>
        Effect.gen(function*() {
          const run = (text: string) => Effect.map(Effect.exit(sql.unsafe(text)), outcome)
          const noUpdate = TABLES.filter((table) => !(table in UPDATES))
          const updates = yield* Effect.forEach(noUpdate, (table) => Effect.map(run(`update ${table} set created = created where false`), (code) => [table, code]))
          const columns = yield* Effect.forEach([
            "update everchat_chat set tenant = tenant where false",
            "update everchat_chat set id = id where false",
            "update everchat_chat set _rowid = _rowid where false",
            "update everchat_chat set uuid = uuid where false",
            "update everchat_launch set chat = chat where false",
            "update everchat_launch set n = n where false",
            "update everchat_turn set steps = steps where false",
            "update everchat_call set fn = fn where false",
            "update everchat_view set chat = chat, name = name where false",
            "update everchat_approval set input = input where false",
            "update everchat_wake set text = text where false"
          ], (text) => Effect.map(run(text), (code) => [text, code]))
          const deletes = yield* Effect.forEach(TABLES.filter((table) => !DELETES.includes(table)), (table) =>
            Effect.map(run(`delete from ${table} where false`), (code) => [table, code]))
          const others = yield* Effect.forEach([
            "replace into everchat_view select * from everchat_view where false",
            "insert into everchat_kind (id, name) values (9, 'more')",
            "select * from orders",
            "update orders set total = 0",
            "create table everchat_more (a int)",
            "alter table everchat_msg add column extra int",
            "drop table everchat_log",
            "truncate table everchat_log"
          ], (text) => Effect.map(run(text), (code) => [text, code]))
          const shown = (yield* sql.unsafe<Record<string, string>>("show tables")).map((row) => Object.values(row)[0])
          return { updates, columns, deletes, others, shown }
        })
      )
      expect(got.updates).toEqual(TABLES.filter((table) => !(table in UPDATES)).map((table) => [table, 1142]))
      expect(got.columns.map(([text, code]) => [text, code === 1143 ? "refused" : code])).toEqual(got.columns.map(([text]) => [text, "refused"]))
      expect(got.deletes).toEqual(TABLES.filter((table) => !DELETES.includes(table)).map((table) => [table, 1142]))
      expect(got.others).toEqual([
        ["replace into everchat_view select * from everchat_view where false", 1142],
        ["insert into everchat_kind (id, name) values (9, 'more')", 1142],
        ["select * from orders", 1142],
        ["update orders set total = 0", 1142],
        ["create table everchat_more (a int)", 1142],
        ["alter table everchat_msg add column extra int", 1142],
        ["drop table everchat_log", 1142],
        ["truncate table everchat_log", 1142]
      ])
      expect(got.shown.toSorted()).toEqual([...TABLES].sort())
    }, SLOW)
  })
}
