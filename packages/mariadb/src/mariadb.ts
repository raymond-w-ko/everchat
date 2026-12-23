// The store on MariaDB
// ====================
// MariaDB's dialect of the shared store (`mariadbDialect(lease)`, a
// `Dialect` of `@everchat/sqlite/sql`) and the layers of the tag `Chats`
// over it: the shared store's statements, with MariaDB's own words where
// the two databases differ, over the store's client (`./session`). MariaDB
// serves a hosted deployment only through `Chats`: no layer of `Store` or
// `Reads` for one chat of a file.
//
// What it gives:
//
// - `checkedStore(options, texts, stage, timing)`, the product's, in two
//   steps. The first, the effect itself: the driver's client (`./client`),
//   the store's client over it (`./session`), then, in this order, the
//   start's check of the schema against `texts` (`./check`: the tables'
//   files, the kinds, the binary log), which fails with `WrongSchema` and
//   every difference, and the check of the stage's name in the database
//   against `stage` (`./stage`), which fails with `WrongStage`. The second,
//   `take` of what it gives: the lease (`./lease`), taken on a client of one
//   connection of its own: it waits while another process holds it, and
//   fails with `LeaseMissing` when its row is not there. Then `Chats`, and
//   the `Lease` with it, so that a host can end at its loss (`Lease.lost`).
//   Between the two a host opens its port.
// - `checkedFromConfig(config, texts)`: the same from the config
//   (`./config`): the user and the password from `Credentials`, read again
//   when the server refuses them (`./logins`), the certificate authorities'
//   file read by `FileSystem`, the lease's times.
// - `chatsLayer(options, texts, stage)`: the two steps as one layer.
// - `chatsLayerNoDatabase`: `Chats` over the `SqlClient` and the `Lease` in
//   the context, with no check and no take: for the tests and the
//   comparison of the two stores, which make their schemas from the files
//   and set the lease's row by hand.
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
// - `ownerLive`: false, with no probe of a pid or a host. It is asked only
//   in the launch's transaction, whose first statement is the fence: a
//   launch that gets there holds the lease to its commit (the fence's
//   shared lock), so it is the one process that may write, and a launch
//   that is not ended is of a process that may not (a crash, or a holder
//   that lost the lease): `open` closes it as a crash and takes the chat.
//   Only the holder of the lease closes a launch so; a process that lost
//   it fails at the fence before.
// - `snapshotBegin`: `set transaction isolation level repeatable read;
//   start transaction read only`, two statements in one text. The session
//   reads at READ COMMITTED (`./session`), where each statement of a
//   snapshot would see what committed before it: the host's snapshot of a
//   chat (its `seq`, its count, its messages) would then hold a message
//   that the next event gives again. `set transaction` without `session`
//   holds for the next transaction alone, so the writes stay at READ
//   COMMITTED; the snapshot's state is that of its first read.
// - `beforeWrite`: first the lease's fence (`Lease.fence`, `./lease`), the
//   first statement of each write's transaction, with or without a chat:
//   a locking read of the lease's row (`lock in share mode`); when the row
//   is not this process's holding, or the lease was lost or released
//   before, the write fails with a `StoreError` (op `lease`) whose cause is
//   `LeaseLost`, writes nothing, and the lease is lost (`Lease.lost`).
//   Then, with a chat, the statement that locks the chat's row by its id
//   and its tenant (` for update`); with no such row it fails with a
//   `StoreError`, and the write writes nothing. So the writes of one chat
//   run one after another, and each reads, after its lock, what the one
//   before committed. With null (the launch's transaction of `open`,
//   `Chats.make`): the fence alone.
//
// An id: the schema holds an id's 16 bytes (`varbinary(16)` with a check
// of its length, which refuses a short one; `binary(16)` would pad it with
// zero bytes, and the start's check refuses that type). The store's edge
// holds it first: `Chats` takes a tenant and a chat as texts and makes 16
// bytes only of a UUID (`parsed`, in the shared store).

import { Clock, Context, Effect, FileSystem, Layer, Schema, type Scope } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { Chats, type Pick, StoreError } from "@everchat/core/store"
import { chatsOf, type Dialect, inserted, only } from "@everchat/sqlite/sql"
import { check, type WrongSchema } from "./check.ts"
import { client, loginsOf, type Options, POOL } from "./client.ts"
import { type Config, Credentials, type CredentialsFailed } from "./config.ts"
import { idleOf, Lease, type LeaseMissing, lockOf, statements, takeLease, type Timing, TIMING } from "./lease.ts"
import { makeLogins } from "./logins.ts"
import { matched, session, sessionOver, Taken } from "./session.ts"
import { checkStage, type WrongStage } from "./stage.ts"

// The text after the select of the chat's row that locks it.
const FOR_UPDATE = " for update"

// The id of a pick, read by its four columns.
const pickRows = (sql: SqlClient.SqlClient, { effort, model, speed, vendor }: Pick) =>
  sql<{ id: number }>`
    select id from everchat_pick
    where vendor = ${vendor} and model = ${model} and effort = ${effort} and speed = ${speed}`

// MariaDB's dialect, with the lease of this process.
export const mariadbDialect = (lease: typeof Lease.Service): Dialect => ({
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
  // No probe: the launch's transaction passed the fence first, so this
  // process holds the lease, and a launch that is not ended is of a
  // process that may no longer write.
  ownerLive: () => Effect.succeed(false),
  snapshotBegin: "set transaction isolation level repeatable read; start transaction read only",
  beforeWrite: (sql, bound) =>
    Effect.gen(function*() {
      yield* lease.fence(sql).pipe(
        Effect.catchTag("LeaseLost", (lost) => Effect.fail(new StoreError({ op: "lease", cause: lost })))
      )
      if (bound === null) return
      const rows = yield* sql<{ id: number }>`
        select id from everchat_chat where id = ${bound.chat} and tenant = ${bound.tenant}${sql.literal(FOR_UPDATE)}`
      if (rows.length === 0) {
        return yield* new StoreError({ op: "lock", cause: new Error("the chat is not there: its row is gone") })
      }
    })
})

// The tag `Chats` over the `SqlClient` and the `Lease` in the context, with
// no start's check and no take: the lease is the caller's (a test's, which
// sets the row by hand, `holding` of `./lease`).
export const chatsLayerNoDatabase: Layer.Layer<Chats, never, SqlClient.SqlClient | Lease> = Layer.effect(
  Chats,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const lease = yield* Lease
    return chatsOf(sql, mariadbDialect(lease))
  })
)

// A store whose start's checks passed, and which does not hold the lease
// yet: so it can write nothing, and gives no `Chats`.
export interface Checked {
  // The take of the lease, on a connection of its own (a pool of one, so
  // that no write of the store holds a renew back): it waits while another
  // process holds it, and runs `waiting` once then. Then `Chats`, and the
  // `Lease` with it, so that a host can end at its loss (`Lease.lost`). The
  // end of its scope releases the lease; that scope must end before the one
  // that the checks ran in, which closes the store's pool.
  readonly take: (waiting?: Effect.Effect<void>) => Effect.Effect<Context.Context<Chats | Lease>, SqlError.SqlError | LeaseMissing, Scope.Scope>
}

// The store over the server of `options`, the product's, in the first of
// its two steps: the driver's client, then the start's check of the schema
// against `texts` (each table's file, by its name), then the check that the
// database names the stage `stage`. It fails with the client's `SqlError`,
// `WrongSchema` or `WrongStage`. The second step is `Checked.take`. A caller
// has something to do between the two: a host opens its port there, so that
// a deploy sees it, and only once its config and its database are right.
export const checkedStore = Effect.fnUntraced(function*(
  options: Options & { readonly schema: string },
  texts: Readonly<Record<string, string>>,
  stage: string,
  timing: Timing = TIMING
): Effect.fn.Return<Checked, SqlError.SqlError | WrongSchema | WrongStage | LeaseMissing, Scope.Scope> {
  const idle = idleOf(timing.time)
  // The pool's sessions alone bound a wait for a lock: the lease's own
  // connection keeps its place behind a write (`./lease`, "A long lock").
  const store = yield* Layer.build(sessionOver(loginsOf(options), { idle, lock: lockOf(timing.time) }).pipe(Layer.provide(client({ ...options, pool: options.pool ?? POOL }))))
  yield* Effect.provideContext(Effect.andThen(check(texts), checkStage(stage)), store)
  const sql = Context.get(store, SqlClient.SqlClient)
  const taken = Context.get(store, Taken)
  return {
    take: Effect.fnUntraced(function*(waiting: Effect.Effect<void> = Effect.void) {
      const own = Context.get(yield* Layer.build(session({ ...options, pool: 1 }, { idle })), SqlClient.SqlClient)
      // The store's statements in flight, ended on the server from the
      // lease's own connection: each connection of the store's pool that
      // is taken now, by its id (the store's user may end its own).
      // The ids are read when it runs (`suspend`), not at the build.
      const stop = Effect.suspend(() =>
        Effect.forEach(taken.threads(), (thread) => Effect.ignore(own.unsafe(`kill connection ${thread}`)), { discard: true }))
      const lease = yield* takeLease(statements(own, timing.time), timing, waiting, stop)
      return Context.make(Chats, chatsOf(sql, mariadbDialect(lease))).pipe(Context.add(Lease, lease))
    })
  }
})

// The two steps as one layer of `Chats` and `Lease`, for a caller with
// nothing to do between them (the tests).
export const chatsLayer = (
  options: Options & { readonly schema: string },
  texts: Readonly<Record<string, string>>,
  stage: string
): Layer.Layer<Chats | Lease, SqlError.SqlError | WrongSchema | WrongStage | LeaseMissing> =>
  Layer.effectContext(Effect.flatMap(checkedStore(options, texts, stage), (checked) => checked.take()))

// The certificate authorities' file of a config could not be read. It
// names the field and the platform's reason, never the path or the text.
export class CaUnreadable extends Schema.TaggedError<CaUnreadable>()("CaUnreadable", {
  reason: Schema.String
}) {
  override get message() {
    return `the file of server.tls.ca could not be read (${this.reason})`
  }
}

// The checked store of a config (`./config`): `checkedStore` over its
// server, its schema, its stage, its pool and its lease's times, with the
// logins of `Credentials` (`./logins`: read here, and again when the server
// refuses one, for the pool and for the lease), and with the text of its
// certificate authorities' file, when it names one, read by `FileSystem`.
export const checkedFromConfig = Effect.fnUntraced(function*(
  config: Config,
  texts: Readonly<Record<string, string>>
): Effect.fn.Return<
  Checked,
  SqlError.SqlError | WrongSchema | WrongStage | LeaseMissing | CredentialsFailed | CaUnreadable,
  Credentials | FileSystem.FileSystem | Scope.Scope
> {
  // One for the pool and for the lease's own connection.
  const logins = yield* makeLogins(yield* Credentials)
  const { server } = config
  const common = { logins, schema: config.schema, pool: config.pool }
  if ("socket" in server) return yield* checkedStore({ ...common, socket: server.socket }, texts, config.stage, config.lease)
  const path = server.tls.ca
  const fs = yield* FileSystem.FileSystem
  const ca = path === undefined
    ? undefined
    : yield* fs.readFileString(path).pipe(Effect.mapError((error) => new CaUnreadable({ reason: error.reason._tag })))
  return yield* checkedStore({ ...common, host: server.host, port: server.port, tls: ca === undefined ? {} : { ca } }, texts, config.stage, config.lease)
})
