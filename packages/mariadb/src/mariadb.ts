// The store on MariaDB
// ====================
// MariaDB's dialect of the shared store (`MARIADB`, the `Dialect` of
// `@everchat/sqlite/sql`) and the layers of the tag `Chats` over it: the
// shared store's statements, with MariaDB's own words where the two
// databases differ, over the store's client (`./session`). MariaDB serves
// a hosted deployment only through `Chats`: no layer of `Store` or `Reads`
// for one chat of a file.
//
// The dialect's rules (the package's `AGENTS.md`, "The store on MariaDB"):
//
// - `forUpdate` is ` for update`: the select of the keys that an update
//   then changes locks them.
// - `pickOf`: a select of the pick's id by its four columns; with no row, a
//   plain insert, then the select; when that insert fails with 1062 (the
//   pick came in from another connection between the two, and committed:
//   the insert waited for it), the select again, which gives the id, inside
//   a transaction too. The session's isolation is READ COMMITTED
//   (`./session`): each plain read sees what committed before it, so the
//   other's row, and a reference to it is no snapshot's conflict (no 1020
//   on 11.8). 1062 ends only its statement. Never `insert ignore` (it cuts
//   a text with no error), never `on duplicate key update` (the rights of a
//   hosted deployment's user refuse it).
// - `putView`: an update by the key `(chat, name)`; when the key matched no
//   row, an insert; when that insert fails with 1062, the update again.
//   "No row" is the count of the rows that the key matched, which the
//   driver gives as `affectedRows` (mysql2 sets the client's flag
//   `FOUND_ROWS`), not of the rows that changed: a second write of the same
//   values matches its row, changes none, and is no insert.
// - `version`: none. `Reads.version` is SQLite's `data_version`; MariaDB has
//   no such number, and the store fails with a `StoreError`.
// - `ownerLive`: always false. A launch that is not ended is of an owner
//   that lost the chat: `open` closes it as a crash and takes the chat, with
//   no probe of a pid or a host. Only the lease (a later batch) makes this
//   true for two processes on one chat; until then a second process takes
//   the chat from the first.
// - `snapshotBegin`: `set transaction isolation level repeatable read;
//   start transaction read only`, two statements in one text. The session
//   reads at READ COMMITTED (`./session`), where each statement of a
//   snapshot would see what committed before it: the host's snapshot of a
//   chat (its `seq`, its count, its messages) would then hold a message
//   that the next event gives again. `set transaction` without `session`
//   holds for the next transaction alone, so the writes stay at READ
//   COMMITTED; the snapshot's state is that of its first read.
// - `beforeWrite`: with a chat, one statement, the first of each write's
//   transaction, which locks the chat's row by its id and its tenant
//   (` for update`); with no such row it fails with a `StoreError`, and the
//   write writes nothing. So the writes of one chat run one after another,
//   and each reads, after its lock, what the one before committed.
//   With null (the launch's transaction of `open`, `Chats.make`): no
//   statement yet. The lease's epoch, read by a locking read, comes here
//   with the lease (a later batch), before the chat's lock.
//
// An id: the schema does not hold an id's 16 bytes (`binary(16)` pads a
// short value with zero bytes). The store's edge does: `Chats` takes a
// tenant and a chat as texts and makes 16 bytes only of a UUID (`parsed`,
// in the shared store).

import { Clock, Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { Chats, type Pick, StoreError } from "@everchat/core/store"
import { chatsOf, type Dialect, only } from "@everchat/sqlite/sql"
import type { Options } from "./client.ts"
import { errnoOf, session } from "./session.ts"

// The text after a select of the keys that a write then changes.
const FOR_UPDATE = " for update"

// A duplicate key (1062), under the driver's class of a unique key's
// refusal (`UniqueViolation`), which the client keeps.
const duplicate = (error: SqlError.SqlError) => error.reason._tag === "UniqueViolation" && errnoOf(error) === 1062

// Runs `insert`: true when it wrote, false when the key was there (1062).
const inserted = <E, R>(insert: Effect.Effect<unknown, SqlError.SqlError | E, R>) =>
  insert.pipe(
    Effect.as(true),
    Effect.catchIf((error): error is SqlError.SqlError => SqlError.isSqlError(error) && duplicate(error), () => Effect.succeed(false))
  )

// The id of a pick, read by its four columns.
const pickRows = (sql: SqlClient.SqlClient, { effort, model, speed, vendor }: Pick) =>
  sql<{ id: number }>`
    select id from everchat_pick
    where vendor = ${vendor} and model = ${model} and effort = ${effort} and speed = ${speed}`

// The rows that an update's key matched: the driver's `affectedRows`,
// which counts them under the client's flag `FOUND_ROWS` (mysql2's default).
const matched = (header: unknown): Effect.Effect<number> => {
  const count = typeof header === "object" && header !== null && "affectedRows" in header ? header.affectedRows : undefined
  return typeof count === "number" ? Effect.succeed(count) : Effect.die(new Error("the driver gave no count of an update's rows"))
}

// MariaDB's dialect.
export const MARIADB: Dialect = {
  forUpdate: FOR_UPDATE,
  pickOf: (sql, pick) =>
    Effect.gen(function*() {
      const have = (yield* pickRows(sql, pick))[0]
      if (have !== undefined) return have.id
      const { effort, model, speed, vendor } = pick
      const created = yield* Clock.currentTimeMillis
      yield* inserted(sql`insert into everchat_pick ${sql.insert({ vendor, model, effort, speed, created })}`)
      return (yield* only(yield* pickRows(sql, pick))).id
    }),
  putView: (sql, row) =>
    Effect.gen(function*() {
      const update = sql`
        update everchat_view set parts = ${row.parts}, batch = ${row.batch}, updated = ${row.updated}
        where chat = ${row.chat} and name = ${row.name}`.raw
      if ((yield* Effect.flatMap(update, matched)) > 0) return
      if (yield* inserted(sql`insert into everchat_view ${sql.insert({ ...row })}`)) return
      yield* update
    }),
  version: () =>
    Effect.fail(
      new StoreError({
        op: "version",
        cause: new Error("the store on MariaDB has no version number: SQLite's data_version has no counterpart there")
      })
    ),
  // No probe: the lease, a later batch, decides who holds a chat.
  ownerLive: () => Effect.succeed(false),
  snapshotBegin: "set transaction isolation level repeatable read; start transaction read only",
  beforeWrite: (sql, bound) =>
    bound === null
      ? Effect.void
      : Effect.gen(function*() {
        const rows = yield* sql<{ id: number }>`
          select id from everchat_chat where id = ${bound.chat} and tenant = ${bound.tenant}${sql.literal(FOR_UPDATE)}`
        if (rows.length === 0) {
          return yield* new StoreError({ op: "lock", cause: new Error("the chat is not there: its row is gone") })
        }
      })
}

// The tag `Chats` over the `SqlClient` in the context.
export const chatsLayerNoDatabase = Layer.effect(Chats, Effect.map(SqlClient.SqlClient, (sql) => chatsOf(sql, MARIADB)))

// The tag `Chats` over the store's client (`session(options)`). Its build
// fails as the client's does.
export const chatsLayer = (options: Options) => chatsLayerNoDatabase.pipe(Layer.provide(session(options)))
