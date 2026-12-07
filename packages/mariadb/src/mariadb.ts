// The store on MariaDB
// ====================
// MariaDB's dialect of the shared store (`mariadbDialect(guard)`, a
// `Dialect` of `@everchat/sqlite/sql`) and the layers of the tag `Chats`
// over it: the shared store's statements, with MariaDB's own words where
// the two databases differ, over the store's client (`./session`). MariaDB
// serves a hosted deployment only through `Chats`: no layer of `Store` or
// `Reads` for one chat of a file.
//
// The layers:
//
// - `chatsLayer(options, texts)`, the product's: the driver's client
//   (`./client`), the store's client over it (`./session`), then, at its
//   build and in this order, the start's check of the schema against
//   `texts` (`./check`: the tables' files, the kinds, the binary log),
//   which fails the build with `WrongSchema` and every difference, and the
//   guard (`./guard`), which fails it with `GuardTaken` while another
//   process serves the schema. Then `Chats`, and the `Guard` with it, so
//   that a host can end at its loss (`Guard.lost`).
// - `chatsFromConfig(config, texts)`: the same from the config
//   (`./config`): the user and the password from `Credentials`, the
//   certificate authorities' file read by `FileSystem`.
// - `chatsLayerNoDatabase`: `Chats` over the `SqlClient` and the `Guard` in
//   the context, with no check: for the tests and the comparison of the two
//   stores, which make their schemas from the files.
//
// The dialect's rules (the package's `AGENTS.md`, "The store on MariaDB"):
//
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
// - `ownerLive`: the opposite of the guard's `held` (`./guard`). While this
//   process holds the guard, it is the one process on the schema, and a
//   launch that is not ended is of a process that is gone: `open` closes it
//   as a crash and takes the chat, with no probe of a pid or a host. When
//   the guard is not held (its connection lost), such a launch is refused
//   as live (`LaunchLive`), and the chat is not taken.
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
// An id: the schema holds an id's 16 bytes (`varbinary(16)` with a check
// of its length, which refuses a short one; `binary(16)` would pad it with
// zero bytes, and the start's check refuses that type). The store's edge
// holds it first: `Chats` takes a tenant and a chat as texts and makes 16
// bytes only of a UUID (`parsed`, in the shared store).

import { Clock, Context, Effect, FileSystem, Layer, Schema } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { Chats, type Pick, StoreError } from "@everchat/core/store"
import { chatsOf, type Dialect, only } from "@everchat/sqlite/sql"
import { check, type WrongSchema } from "./check.ts"
import { client, type Options, POOL } from "./client.ts"
import { type Config, Credentials, type CredentialsFailed } from "./config.ts"
import { Guard, type GuardTaken, takeGuard } from "./guard.ts"
import { errnoOf, sessionOver } from "./session.ts"

// The text after the select of the chat's row that locks it.
const FOR_UPDATE = " for update"

// A duplicate key (1062), under the driver's class of a unique key's
// refusal (`UniqueViolation`), which the client keeps.
const duplicate = (error: SqlError.SqlError) => error.reason._tag === "UniqueViolation" && errnoOf(error) === 1062

// Runs `statement`, an insert: true when it wrote, false when the key was
// there (1062).
const inserted = <E, R>(statement: Effect.Effect<unknown, SqlError.SqlError | E, R>) =>
  statement.pipe(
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

// The error that the store logs when its guard is not held.
const notHeld = Effect.logError("the guard of this process is not held: a launch that is not ended is taken as live").pipe(
  Effect.annotateLogs("source", "mariadb")
)

// MariaDB's dialect, with the guard of this process.
export const mariadbDialect = (guard: typeof Guard.Service): Dialect => ({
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
      if (yield* inserted(sql`insert into everchat_view ${sql.insert({ chat: row.chat, name: row.name, parts: row.parts, batch: row.batch, created: row.created, updated: row.updated })}`)) return
      yield* update
    }),
  version: () =>
    Effect.fail(
      new StoreError({
        op: "version",
        cause: new Error("the store on MariaDB has no version number: SQLite's data_version has no counterpart there")
      })
    ),
  // No probe: the guard decides whether a launch's process is gone.
  ownerLive: () =>
    Effect.flatMap(guard.held, (held) => (held ? Effect.succeed(false) : Effect.as(notHeld, true))),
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
})

// The tag `Chats` over the `SqlClient` and the `Guard` in the context, with
// no start's check.
export const chatsLayerNoDatabase: Layer.Layer<Chats, never, SqlClient.SqlClient | Guard> = Layer.effect(
  Chats,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const guard = yield* Guard
    return chatsOf(sql, mariadbDialect(guard))
  })
)

// The tag `Chats` over the server of `options`, the product's: the start's
// check of the schema against `texts` (each table's file, by its name),
// then the guard of `options.schema`, then `Chats`. It gives the guard too,
// so that a host can end at its loss (`Guard.lost`). The pool has
// `options.pool` connections for the store, and one more, the guard's. Its
// build fails with the client's `SqlError`, `WrongSchema` or `GuardTaken`.
export const chatsLayer = (
  options: Options & { readonly schema: string },
  texts: Readonly<Record<string, string>>
): Layer.Layer<Chats | Guard, SqlError.SqlError | WrongSchema | GuardTaken> =>
  Layer.effectContext(
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* check(texts)
      const guard = yield* takeGuard(options.schema)
      return Context.make(Chats, chatsOf(sql, mariadbDialect(guard))).pipe(Context.add(Guard, guard))
    })
  ).pipe(Layer.provide(sessionOver), Layer.provide(client({ ...options, pool: (options.pool ?? POOL) + 1 })))

// The certificate authorities' file of a config could not be read. It
// names the field and the platform's reason, never the path or the text.
export class CaUnreadable extends Schema.TaggedError<CaUnreadable>()("CaUnreadable", {
  reason: Schema.String
}) {
  override get message() {
    return `the file of server.tls.ca could not be read (${this.reason})`
  }
}

// The tags `Chats` and `Guard` from a config (`./config`): `chatsLayer` over its server,
// its schema and its pool, with the user and the password of
// `Credentials`, and with the text of its certificate authorities' file,
// when it names one, read by `FileSystem`.
export const chatsFromConfig = (
  config: Config,
  texts: Readonly<Record<string, string>>
): Layer.Layer<Chats | Guard, SqlError.SqlError | WrongSchema | GuardTaken | CredentialsFailed | CaUnreadable, Credentials | FileSystem.FileSystem> =>
  Layer.unwrap(Effect.gen(function*() {
    const login = yield* (yield* Credentials).get
    const { server } = config
    const common = { user: login.user, password: login.password, schema: config.schema, pool: config.pool }
    if ("socket" in server) return chatsLayer({ ...common, socket: server.socket }, texts)
    const path = server.tls.ca
    const fs = yield* FileSystem.FileSystem
    const ca = path === undefined
      ? undefined
      : yield* fs.readFileString(path).pipe(Effect.mapError((error) => new CaUnreadable({ reason: error.reason._tag })))
    return chatsLayer({ ...common, host: server.host, port: server.port, tls: ca === undefined ? {} : { ca } }, texts)
  }))
