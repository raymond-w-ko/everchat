// The store's client
// ==================
// The one layer of `effect`'s `SqlClient` through which every statement of
// the store on MariaDB goes to the server (`session(options)`): the shared
// store (`@everchat/sqlite/sql`) has one form for both databases, and the
// driver (`@effect/sql-mysql2` 4.1.2, the layer of `./client`) differs from
// SQLite's in what this layer puts right. The layer gives `SqlClient` alone,
// not the driver's own tag: a statement cannot go around it.
//
// The mechanism: a `SqlClient` made with `effect/sql`'s `SqlClient.make`,
// with the driver's compiler, over one acquirer: the driver's `reserve`, a
// connection of its pool for each statement outside a transaction and one
// for each transaction (a "taking"). Each connection that it gives out is
// the driver's wrapped, so that each of its statements, the transaction's
// `BEGIN`, `COMMIT` and `ROLLBACK` too, goes through what follows.
//
// - The session (R13). Before a connection runs its first statement for the
//   layer, it runs `SESSION`: `sql_mode` is `SQL_MODE`,
//   `sql_quote_show_create = 1`, `time_zone = '+00:00'`, `autocommit = 1`
//   (a server whose global is 0 would leave a plain read's transaction
//   open on the pooled connection), and the isolation READ COMMITTED: each
//   write locks its chat's row first (`./mariadb`, `beforeWrite`), so a
//   snapshot of the whole transaction buys nothing, and each plain read
//   sees what committed before it (a pick that another connection made:
//   `pickOf`). READ COMMITTED needs a binary log by rows; the start's check
//   (`./check`) refuses a server whose `binlog_format` is STATEMENT. With
//   `bounds` (`sessionOver(logins, bounds)`, `session(options, bounds)`), it
//   runs `sessionText(bounds)`: `SESSION`, `idle_transaction_timeout` (the
//   bound of the lease's store on a process stopped inside a write), and
//   `innodb_lock_wait_timeout` (its bound on a write that waits for a lock,
//   so that it does not hold back the lease's renew). The
//   layer keeps the driver's connections that have run `SESSION` (by
//   mysql2's connection of the pool, its `conn`, held weakly), so a
//   connection that the pool makes later runs it at its first use, and
//   none runs it twice. A connection whose `conn` the layer cannot read
//   (another version of the driver) runs it before each statement.
// - Bytes (R19). A parameter that is a `Uint8Array` goes to the driver as a
//   `Buffer` over the same memory, at any depth of a list: the driver sends
//   another `Uint8Array` as a text of the connection's character set, which
//   the server compares under a collation. A `Buffer` in a row comes back
//   as a plain `Uint8Array`, a copy of its bytes.
// - The login. When the server refuses the login of a new connection, the
//   acquirer asks the store's logins (`./logins`), and tries again when they
//   have another one: a password may change while the pool lives. The first
//   use of a connection tells them that the server took the login.
// - The errors' classes (R23). The reason of an error of a connection that
//   was lost or could not be made (`lostConnection`, or a login refused), in
//   a statement or before it, is a `ConnectionError`, which the core's
//   `unreached` reads (a host then answers `503 busy`). The reason of the
//   `SqlError` of errors 1451 and 1452 (a refused reference) and 4025 (a
//   failed CHECK) is a `ConstraintError`, with the driver's cause under it.
//   Each other error keeps the driver's class, with its `errno` readable in
//   the same place: 1062 the driver's `UniqueViolation`, as SQLite's driver
//   gives a UNIQUE refusal; 1213 `DeadlockError`; 1205 `LockTimeoutError`.
// - The end of a transaction. A write of the store is flat: its statements
//   one after another, in one fiber, and none after a failure (store.ts,
//   "One event, one transaction"). Two things the server does are put right
//   here, for each taking:
//   - After a deadlock (1213, `ENDS`) the server has rolled the whole
//     transaction back; after a lost connection (the driver's `fatal`: a
//     killed connection, a server gone) it rolls it back as it drops the
//     connection. A later statement of the taking is not sent, and fails
//     with that error: after 1213, a step that caught it and went on would
//     write in autocommit. `isTransaction` then gives no, so Effect sends
//     no `ROLLBACK` for a transaction that is gone (on a lost connection it
//     would fail, and Effect makes that a defect: the write would not fail
//     with its `StoreError`). On 1205 the server takes back the statement
//     alone, and the transaction is rolled back as any.
//   - An interrupted statement (a turn's stop, a timeout) ends the taking
//     too: the driver kills it and drops its answer, and the layer cannot
//     tell whether the server did it, took it back, or ended the
//     transaction. A later statement fails with `interrupted`, Effect sends
//     no `ROLLBACK` (which would fail, as a defect, on a connection that the
//     driver destroyed), and the taking's end, before the driver gives the
//     connection back to the pool, sends a plain `ROLLBACK`, which the
//     server takes when no transaction is open too. If that fails, the
//     connection is broken, and the pool drops it. So no transaction stays
//     open on a pooled connection.
// - No stream: the store runs none, and `executeStream` fails.
//
// `session(options)` builds its own driver's client (`./client`);
// `sessionOver` takes the one in the context, so that a caller can share
// one pool among its layers.
//
// What it is not: no statement of the store and no dialect; the server, TCP and TLS are the
// driver's client's (`./client`).

import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Effect, Layer, Stream } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection, SqlError } from "effect/sql"
import { client, loginRefused, loginsOf, type Options, withLogins } from "./client.ts"
import type { Logins } from "./logins.ts"

// The session's `sql_mode`.
export const SQL_MODE = "STRICT_ALL_TABLES,SIMULTANEOUS_ASSIGNMENT,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION"

// The text that sets a connection's session: two statements, sent at once
// (the driver's pool allows several statements in one text).
export const SESSION = `set session sql_mode = '${SQL_MODE}', sql_quote_show_create = 1, time_zone = '+00:00', autocommit = 1; ` +
  "set session transaction isolation level read committed"

// The bounds of a session, in whole seconds: on a transaction that waits
// with no statement (`idle`), and on a statement's wait for a lock (`lock`;
// none: the server's own, 50 s for a row and a day for a table by default).
export interface Bounds {
  readonly idle: number
  readonly lock?: number | undefined
}

// The text that sets a connection's session with `bounds`: `SESSION`, then
// `idle_transaction_timeout`, then `innodb_lock_wait_timeout`, for a row's
// lock, and `lock_wait_timeout`, for a table's (`lock tables`, an `alter
// table` of an administrator that copies the table or waits its turn). A
// statement that waits past `lock` for either fails with 1205, and its write
// is rolled back.
// `idle`: the server ends the connection (and so rolls its transaction
// back) when a transaction waits that long with no statement: a process
// that stopped inside a write (a pause, a frozen machine) then holds the
// fence's lock, and the chat's, no longer than that. Not
// `idle_write_transaction_timeout`: on 10.11 and 11.8 a transaction with
// only locking reads (the fence) is not a write to the server, and it
// does not end it.
export const sessionText = (bounds: Bounds | undefined): string =>
  bounds === undefined
    ? SESSION
    : `${SESSION}; set session idle_transaction_timeout = ${bounds.idle}` + (bounds.lock === undefined ? "" : `, innodb_lock_wait_timeout = ${bounds.lock}, lock_wait_timeout = ${bounds.lock}`)

// The server's errors whose reason is a `ConstraintError`.
export const CONSTRAINTS: ReadonlySet<number> = new Set([1451, 1452, 4025])

// The server's errors that end the whole transaction: a deadlock.
export const ENDS: ReadonlySet<number> = new Set([1213])

// The rows that an update's key matched: the driver's `affectedRows`,
// which counts them under the client's flag `FOUND_ROWS` (mysql2's default).
export const matched = (header: unknown): Effect.Effect<number> => {
  const count = typeof header === "object" && header !== null && "affectedRows" in header ? header.affectedRows : undefined
  return typeof count === "number" ? Effect.succeed(count) : Effect.die(new Error("the driver gave no count of an update's rows"))
}

// The error's number that the driver's cause holds, if any.
export const errnoOf = (error: SqlError.SqlError): number | undefined => {
  const cause: unknown = error.reason.cause
  if (typeof cause !== "object" || cause === null || !("errno" in cause)) return undefined
  return typeof cause.errno === "number" ? cause.errno : undefined
}

// The codes of mysql2 and of the platform for a connection that was lost
// or could not be made, and the server's numbers of the same (1053 the
// server's shutdown, 1927 a killed connection, 2002, 2003, 2006 and 2013
// the client's: no socket, no answer, the server gone, the connection lost
// in a statement).
const LOST_CODES: ReadonlySet<string> = new Set([
  "PROTOCOL_CONNECTION_LOST", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "ENOENT", "EHOSTUNREACH", "ENETUNREACH"
])
const LOST_ERRNOS: ReadonlySet<number> = new Set([1053, 1927, 2002, 2003, 2006, 2013])

// Whether `error` is of a connection that was lost or could not be made:
// the driver's `ConnectionError`, mysql2's `fatal`, or one of the codes
// above. Such an error says nothing of the database's state: a later try
// may pass.
export const lostConnection = (error: SqlError.SqlError): boolean => {
  if (error.reason._tag === "ConnectionError") return true
  const errno = errnoOf(error)
  if (errno !== undefined && LOST_ERRNOS.has(errno)) return true
  const cause: unknown = error.reason.cause
  if (typeof cause !== "object" || cause === null) return false
  if ("fatal" in cause && cause.fatal === true) return true
  return "code" in cause && typeof cause.code === "string" && LOST_CODES.has(cause.code)
}

// Whether the server ended the transaction with `error`: an error of
// `ENDS`, or one after which the driver holds the connection lost (mysql2's
// `fatal`: a killed connection, a server gone), with the server's rollback
// of what the connection's transaction wrote.
const ends = (error: SqlError.SqlError): boolean => {
  const errno = errnoOf(error)
  if (errno !== undefined && ENDS.has(errno)) return true
  const cause: unknown = error.reason.cause
  return typeof cause === "object" && cause !== null && "fatal" in cause && cause.fatal === true
}

// The error with the class that the store's contract reads: a
// `ConnectionError` for a connection that was lost or could not be made
// (the driver gives most of them as an `UnknownError`; the core's
// `unreached` reads the class), a `ConstraintError` for `CONSTRAINTS`. A
// login that the server refused is a connection that could not be made
// too: the credentials are read again (`./logins`), so a later try may pass.
const classed = (error: SqlError.SqlError): SqlError.SqlError => {
  const errno = errnoOf(error)
  if ((error.reason._tag === "UnknownError" && lostConnection(error)) || loginRefused(error)) {
    const { cause, message, operation } = error.reason
    return new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause, message, operation }) })
  }
  if (errno === undefined || !CONSTRAINTS.has(errno) || error.reason._tag === "ConstraintError") return error
  const { cause, message, operation } = error.reason
  return new SqlError.SqlError({ reason: new SqlError.ConstraintError({ cause, message, operation }) })
}

// A value as it goes to the driver: a `Uint8Array` that is not a `Buffer`
// as a `Buffer` over its memory, a list with each of its values so.
const out = (value: unknown): unknown => {
  if (value instanceof Uint8Array) return Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return Array.isArray(value) ? value.map(out) : value
}
const outs = (params: ReadonlyArray<unknown>): ReadonlyArray<unknown> => params.map(out)

// A value of a row as it comes back: a `Buffer` as a plain `Uint8Array`.
const back = (value: unknown): unknown => (Buffer.isBuffer(value) ? new Uint8Array(value) : value)

// A row as it comes back, an object's or a list's: a new one when it holds
// a `Buffer`, else the driver's.
const row = (one: unknown): unknown => {
  if (Array.isArray(one)) return one.some((value) => Buffer.isBuffer(value)) ? one.map(back) : one
  if (typeof one !== "object" || one === null) return one
  const values = Object.values(one)
  if (!values.some((value) => Buffer.isBuffer(value))) return one
  return Object.fromEntries(Object.entries(one).map(([key, value]) => [key, back(value)]))
}
const rows = <A>(all: ReadonlyArray<A>): ReadonlyArray<A> => all.map(row) as ReadonlyArray<A>

type Transform = (<A extends object>(row: ReadonlyArray<A>) => ReadonlyArray<A>) | undefined

const shaped = <A>(all: ReadonlyArray<A>, transformRows: Transform): ReadonlyArray<A> =>
  transformRows === undefined ? rows(all) : (transformRows(rows(all) as ReadonlyArray<A & object>) as ReadonlyArray<A>)

// The state of one taking of a connection: the error that ended its
// transaction, if one did, and whether a statement of it was interrupted.
interface State {
  ended: SqlError.SqlError | undefined
  interrupted: boolean
}

// The error of a taking whose statement was interrupted before its answer
// came: the transaction may be gone.
const interrupted = () =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: new Error("a statement of this taking was interrupted before its answer came"),
      message: "A statement of this transaction was interrupted: the transaction may be gone, and no later statement of it is sent",
      operation: "execute"
    })
  })

// A statement of a taking: after the end, not sent, and failed with the
// error that ended the transaction; else sent, its error classed, and an
// error of `ENDS` or an interruption heard as the end.
const guarded = <A>(state: State, statement: Effect.Effect<A, SqlError.SqlError>) =>
  Effect.suspend(() => {
    if (state.ended !== undefined) return Effect.fail(state.ended)
    return statement.pipe(
      Effect.mapError(classed),
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (ends(error)) state.ended ??= error
        })
      ),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          state.interrupted = true
          state.ended ??= interrupted()
        })
      )
    )
  })

// The driver's connection, with each statement through the layer, for one
// taking of it.
interface Wrapped extends SqlConnection.Connection {
  readonly state: State
}

const wrap = (conn: SqlConnection.Connection): Wrapped => {
  const state: State = { ended: undefined, interrupted: false }
  return {
    state,
    execute: (sql, params, transformRows) => guarded(state, Effect.map(conn.execute(sql, outs(params), undefined), (all) => shaped(all, transformRows))),
    executeRaw: (sql, params) => guarded(state, Effect.map(conn.executeRaw(sql, outs(params)), (all) => (Array.isArray(all) ? rows(all) : all))),
    executeStream: () =>
      Stream.fail(
        new SqlError.SqlError({
          reason: new SqlError.UnknownError({ cause: new Error("no stream"), message: "The store's client runs no stream", operation: "executeStream" })
        })
      ),
    executeValues: (sql, params) => guarded(state, Effect.map(conn.executeValues(sql, outs(params)), rows)),
    executeValuesUnprepared: (sql, params) => guarded(state, Effect.map(conn.executeValuesUnprepared(sql, outs(params)), rows)),
    executeUnprepared: (sql, params, transformRows) =>
      guarded(state, Effect.map(conn.executeUnprepared(sql, outs(params), undefined), (all) => shaped(all, transformRows)))
  }
}

// Whether the server still holds the transaction of a taking
// (`SqlClient.make`'s `isTransaction`, asked before Effect's `ROLLBACK`):
// no once the taking ended; yes for a connection that is not the layer's.
const isTransaction = (conn: SqlConnection.Connection): boolean => !("state" in conn) || (conn as Wrapped).state.ended === undefined

// mysql2's connection under the driver's (its field `conn` in 4.1.2), which
// stays the same object while the pool keeps it: the key of a set session.
const keyOf = (conn: SqlConnection.Connection): object | undefined => {
  const under: unknown = "conn" in conn ? conn.conn : undefined
  return typeof under === "object" && under !== null ? under : undefined
}

// The server's id of mysql2's connection (its `threadId`), if any.
const threadOf = (key: object | undefined): number | undefined => {
  const id: unknown = key !== undefined && "threadId" in key ? key.threadId : undefined
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : undefined
}

// The server's ids of the layer's connections that are taken now (a
// statement outside a transaction, or a transaction, in flight): what a
// process that must end at once ends on the server (`KILL CONNECTION`), so
// that no statement of it waits on there with its locks after its end.
export class Taken extends Context.Service<Taken, {
  readonly threads: () => ReadonlyArray<number>
}>()("@everchat/mariadb/session/Taken") {}

// The acquirer of the layer's `SqlClient`: a connection of the driver's
// pool, wrapped (a new state for each taking), whose session is set, and
// whose server's id is in `taken` until the taking's end. The taking's end
// (the acquirer's scope, closed before the driver's release) sends a plain
// `ROLLBACK` when a statement of it was interrupted; its failure is left,
// and the pool drops the broken connection.
const acquirer = (driver: SqlClient.SqlClient, logins: Logins, set: WeakSet<object>, text: string, taken: Set<number>): SqlConnection.Acquirer =>
  Effect.flatMap(Effect.mapError(withLogins(logins, driver.reserve), classed), (conn) => {
    const wrapped = wrap(conn)
    const key = keyOf(conn)
    // A connection that the layer has not seen: the server took its login.
    if (key !== undefined && !set.has(key)) logins.accepted()
    const thread = threadOf(key)
    if (thread !== undefined) taken.add(thread)
    return Effect.addFinalizer(() => Effect.sync(() => thread !== undefined && taken.delete(thread))).pipe(
      Effect.andThen(Effect.addFinalizer(() => (wrapped.state.interrupted ? Effect.ignore(conn.executeUnprepared("ROLLBACK", [], undefined)) : Effect.void))),
      Effect.andThen(() => {
        if (key !== undefined && set.has(key)) return Effect.succeed(wrapped)
        return wrapped.executeUnprepared(text, [], undefined).pipe(
          Effect.map(() => {
            if (key !== undefined) set.add(key)
            return wrapped
          })
        )
      })
    )
  })

// The store's client over the driver's client in the context: `SqlClient`,
// over that one pool, and `Taken`, its connections taken now; `logins`, the
// ones that the driver's client was made with; with `bounds`, the session's
// (`sessionText`), none without.
export const sessionOver = (logins: Logins, bounds?: Bounds): Layer.Layer<SqlClient.SqlClient | Taken, never, MysqlClient.MysqlClient> => Layer.effectContext(
  Effect.gen(function*() {
    const driver = yield* MysqlClient.MysqlClient
    const taken = new Set<number>()
    const sql = yield* SqlClient.make({
      driver: "mysql2",
      acquirer: acquirer(driver, logins, new WeakSet(), sessionText(bounds), taken),
      compiler: MysqlClient.makeCompiler(),
      releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
      isTransaction,
      spanAttributes: [["db.system.name", "mysql"]]
    })
    return Context.make(SqlClient.SqlClient, sql).pipe(Context.add(Taken, Taken.of({ threads: () => [...taken] })))
  })
).pipe(Layer.provide(Reactivity.layer))

// The store's client over the server of `options`: `SqlClient` and
// `Taken`, with `bounds` as `sessionOver`'s. Its build fails as
// `client(options)`'s does.
export const session = (options: Options, bounds?: Bounds): Layer.Layer<SqlClient.SqlClient | Taken, SqlError.SqlError> =>
  sessionOver(loginsOf(options), bounds).pipe(Layer.provide(client(options)))
