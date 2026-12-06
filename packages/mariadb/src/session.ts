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
// with the driver's compiler (`MysqlClient.makeCompiler`), over one
// acquirer: the driver's `reserve`, a connection of its pool for each
// statement outside a transaction and one for each transaction. Each
// connection that it gives out is the driver's wrapped, so that each of its
// statements, the transaction's `BEGIN`, `COMMIT`, `ROLLBACK` and savepoints
// too, goes through the three things below. Nothing of `./client` changes.
//
// - The session (R13). Before a connection runs its first statement for the
//   layer, it runs `SESSION`: `sql_mode` is `SQL_MODE`,
//   `sql_quote_show_create = 1`, `time_zone = '+00:00'`, `autocommit = 1`
//   (a server whose global is 0 would leave a plain read's transaction
//   open on the pooled connection, and its next reads would see an old
//   snapshot), and the isolation REPEATABLE READ, as one text of two
//   statements, one round trip. The
//   layer keeps the driver's connections that have run it (by mysql2's
//   connection of the pool, its `conn`, held weakly), and a connection that
//   the pool makes later, after one was lost, runs it at its first use. So a
//   statement costs one more round trip at a connection's first use, and
//   none more after it. A connection of the driver whose `conn` the layer
//   cannot read (another version of the driver) runs `SESSION` before each
//   statement: one more round trip each time, and the session still holds.
// - Bytes (R19). A parameter that is a `Uint8Array` goes to the driver as a
//   `Buffer` over the same memory, at any depth of a list. The driver sends
//   a `Buffer` as a blob, and another `Uint8Array` as a text of the
//   connection's character set (its bytes, typed as a text): a binary
//   column stores it the same, but alone in a statement the server compares
//   it under a collation and gives it back as a text. A `Buffer` in a row
//   comes back as a plain `Uint8Array`, a copy of its bytes.
// - The errors' classes (R23). The reason of the `SqlError` of errors 1451
//   and 1452 (a refused reference) and 4025 (a failed CHECK) is a
//   `ConstraintError`, with the driver's cause under it (its `errno` and its
//   text). Each other error keeps the driver's class, with its `errno`
//   readable in the same place: 1062 (a duplicate key) the driver's
//   `UniqueViolation`, the class that SQLite's driver gives a UNIQUE
//   refusal, so that the two stores fail alike; 1213 (`DeadlockError`),
//   1205 (`LockTimeoutError`) and 1020 (unknown) too.
//
// A transaction that fails is rolled back by `SqlClient.make`'s
// `withTransaction`, through the same connection (R18), a nested one to its
// savepoint. The clean-up (`ROLLBACK`, `ROLLBACK TO SAVEPOINT`, `RELEASE
// SAVEPOINT`) goes only where the server still holds the transaction: the
// layer gives `SqlClient.make` its `isTransaction`, and reads no statement's
// text to answer it. The state is of one taking of a connection (`Wrapped`,
// made new by each taking): a connection that Effect took for a
// transaction holds the server's transaction, and `isTransaction` gives
// yes, as Effect's own default does (the clean-up is sent, whatever text
// began the transaction), until an error with which the server ends the
// whole transaction and its savepoints (`ENDS`: 1213, and 1020 on 11.8)
// comes on that connection; from then it gives no, until the connection
// goes back to the pool. On 1205 the server (with its default
// `innodb_rollback_on_timeout` off) takes back the statement alone, and
// keeps the transaction and its savepoints, so the state stays and the
// clean-up is sent. So a deadlock in a nested transaction ends each level
// with its typed failure, and no `ROLLBACK TO SAVEPOINT` meets a savepoint
// that is gone (1305).
//
// Nothing after the end: after such an error, a statement on that
// connection in the same taking is not sent, and fails with the `SqlError`
// that ended the transaction (its class, its errno). Each taking has a
// permit of its own, one statement at a time, taken before the check of the
// end and held until the statement's error is heard: a statement that
// waited (another fiber's, on the same transaction) checks only after the
// one before it ended, so it is not sent after a deadlock either. The
// driver's own permit comes after the check, and alone would let such a
// statement through, in autocommit. A body that catches a
// deadlock and goes on writes nothing outside a transaction (the server
// would take each write as a transaction of its own), the `COMMIT` of its
// `withTransaction` is not sent, and the `withTransaction` fails with that
// error. Effect sends nothing else there: the clean-up asks
// `isTransaction` first, at each depth.
//
// An interrupted statement ends the taking too (fail safe). The driver
// drops the answer of a statement whose fiber is interrupted (a body's
// timeout, a race), and kills it: the server may have ended the
// transaction with 1213 meanwhile, or taken back the statement alone, or
// done it. The layer cannot tell which, so it takes the worst: from the
// interruption on, the taking is ended as after 1213, with an error of its
// own (`interrupted`: `UnknownError`, no errno). The interrupted fiber's
// interruption goes through as it is; a later statement of the taking (the
// body's own, after it caught the interruption, or another fiber's that
// waited on the permit) is not sent, and fails with that error; the
// clean-up of `withTransaction` is not sent either (`isTransaction` gives
// no), so a failure stays a failure, with no 1305 turned into a defect. As
// the transaction may still be open on the server, the taking's end (its
// scope's close, before the driver gives the connection back to the pool)
// sends a plain `ROLLBACK` on it, which the server takes as well when no
// transaction is open; if that fails, the connection is broken, and the
// driver's pool drops it. The other rule, a read of `@@in_transaction`
// before the next statement, would keep a transaction that is still open,
// at the cost of one more round trip and one more state; an interruption
// in a transaction ends it in the program anyway, so the simpler rule
// holds the contract.
//
// A stream of a taking reads all its rows first: its statement runs to its
// end as one statement of the taking (under the permit, its error heard,
// its interruption a cut, as `execute`), and only then does the stream
// give the rows that it got. So the taking's state has one path: the
// permit is never held while a consumer runs, a consumer may run a
// statement of the same transaction for each row, and no order of a
// stream's end, its error and an interruption can let a statement through
// after the end (three reviews found such an order in a stream that held
// the permit). A stream's error that is not an end (1054, say) fails the
// stream with that error, and the taking goes on. The store runs no
// stream; one that streams rows as they come would need a design of its
// own.
//
// A taking ends when its scope closes (fail safe). Effect gives the
// connection back to the pool when it closes the taking's scope, for any
// exit (a commit, a rollback, a failure, an interruption), but a fiber
// that the body forked (`forkDetach`, `forkIn` an outer scope) keeps the
// transaction's connection, and its statement would run on the pooled
// connection in autocommit. So the release of the taking (its finalizer,
// before the driver's release) marks the taking ended at once, with an
// error of its own (`closed`: `UnknownError`, no errno, "the transaction
// of this taking is over"): no later statement of the taking is sent, from
// any fiber, and each fails with that error. The mark comes first, and
// only then does the release take the permit, to wait for a statement that
// is already running (it is not cut mid-way, and its answer is heard as
// before): the permit's queue is fair, so a statement that queued behind
// the `COMMIT` or the `ROLLBACK` would get the permit before the release,
// and the mark under the permit would come after it. The same holds for a
// taking of `sql.reserve`.
//
// The one assumption of that order: between the end of the `COMMIT` or the
// `ROLLBACK` (which gives the permit back) and the mark, the transaction's
// fiber does not yield. With effect 4.1.2's own scheduler it does not: the
// permit's release does not wake a waiter at once (`Semaphore.ts`,
// `releaseUnsafe`, schedules the wake), and the fiber goes on in the same
// step to close the scope (`SqlClient.ts`), whose finalizers run in reverse
// order, so `release` sets the mark first. A caller that sets
// `Scheduler.MaxOpsBeforeYield` very low, or gives a scheduler whose
// `shouldYield` is true at once, can make the fiber yield there: a
// statement that queued behind the `COMMIT` would then be sent in
// autocommit. The store sets neither. Check this again at any upgrade of
// effect.
//
// A clean-up that finds the taking ended. Effect asks `isTransaction`, and
// only then takes the permit for its clean-up (`ROLLBACK`, `ROLLBACK TO
// SAVEPOINT`, `RELEASE SAVEPOINT`): when a body fails while another fiber's
// statement holds the permit, and that statement then ends the
// transaction (1213) or is interrupted, the clean-up waits with a yes, and
// would meet the end; refused, it would turn the failure into a defect
// (Effect's `orDie`). So a clean-up that finds the taking ended succeeds,
// and is not sent: the server ended the transaction already, or the
// taking's end rolls it back. The layer still reads no statement's text:
// Effect sends a clean-up (`SqlClient.ts`, `cleanup`) by asking
// `isTransaction` and, in the same step, `executeUnprepared` of the same
// connection, so a yes of `isTransaction` marks the taking's next call as
// a clean-up, and each call takes the mark off. Only `executeUnprepared`
// reads it; a clean-up that finds the taking open is sent as before.
//
// The rule holds for each taking, so for one of `sql.reserve` outside a
// transaction too (the start's check, `./check`, runs one): after one of
// its statements is interrupted, each later statement of the reservation
// fails with the layer's error, and so does the release of the check's
// `underSession`, whose Fail joins the interrupted exit. That is fail
// safe, and no caller runs the check through this layer yet.
//
// What it is not: no statement of the store, no dialect, and no limit of a
// lock's wait (the server's own holds); no TCP and no TLS (`./client`).

import { MysqlClient } from "@effect/sql-mysql2"
import { Effect, Layer, Semaphore, Stream } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection, SqlError } from "effect/sql"
import { client, type Options } from "./client.ts"

// The session's `sql_mode`.
export const SQL_MODE = "STRICT_ALL_TABLES,SIMULTANEOUS_ASSIGNMENT,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION"

// The text that sets a connection's session: two statements, sent at once
// (the driver's pool allows several statements in one text).
export const SESSION = `set session sql_mode = '${SQL_MODE}', sql_quote_show_create = 1, time_zone = '+00:00', autocommit = 1; ` +
  "set session transaction isolation level repeatable read"

// The server's errors whose reason is a `ConstraintError`.
export const CONSTRAINTS: ReadonlySet<number> = new Set([1451, 1452, 4025])

// The server's errors that end the whole transaction, its savepoints too:
// a deadlock (1213), and on 11.8 a read of a row that changed after the
// transaction's snapshot (1020).
export const ENDS: ReadonlySet<number> = new Set([1213, 1020])

// The error's number that the driver's cause holds, if any.
export const errnoOf = (error: SqlError.SqlError): number | undefined => {
  const cause: unknown = error.reason.cause
  if (typeof cause !== "object" || cause === null || !("errno" in cause)) return undefined
  return typeof cause.errno === "number" ? cause.errno : undefined
}

// The error with the class that the store's contract reads.
const classed = (error: SqlError.SqlError): SqlError.SqlError => {
  const errno = errnoOf(error)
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

// The state of one taking of a connection: the error with which the
// server ended the transaction on it, if one did (or `interrupted`'s),
// whether a statement of it was interrupted, and the taking's permit, one
// statement at a time.
interface State {
  ended: SqlError.SqlError | undefined
  interrupted: boolean
  // The next call of the taking is a clean-up of Effect's transaction
  // (set by a yes of `isTransaction`).
  cleanup: boolean
  readonly permit: Semaphore.Semaphore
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

// The error of a taking whose scope closed: its connection went back to
// the pool.
const closed = () =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: new Error("the scope of this taking closed"),
      message: "The transaction of this taking is over: its connection went back to the pool, and no later statement of it is sent",
      operation: "execute"
    })
  })

// The state after an interruption: ended, but by an error that came
// before it.
const cut = (state: State) =>
  Effect.sync(() => {
    state.interrupted = true
    state.ended ??= interrupted()
  })

// A wrapped connection: the driver's, and the state of this taking of it.
interface Wrapped extends SqlConnection.Connection {
  readonly state: State
}

// The state after an error: ended, when the server ended the transaction.
const heard = (state: State) => (error: SqlError.SqlError) =>
  Effect.sync(() => {
    const errno = errnoOf(error)
    if (errno !== undefined && ENDS.has(errno)) state.ended ??= error
  })

// Whether this call of the taking is a clean-up: the mark, taken off.
const takeCleanup = (state: State): boolean => {
  const cleanup = state.cleanup
  state.cleanup = false
  return cleanup
}

// A statement of a taking, under the taking's permit: the check of the end,
// the statement and the hearing of its error or of its interruption are one
// step. After the end it is not sent: it fails with the error that ended
// the transaction, or, a clean-up (`ended`), gives what that gives. Else it
// is sent, and its error or its interruption heard before the next
// statement of the taking checks.
const guarded = <A>(state: State, statement: () => Effect.Effect<A, SqlError.SqlError>, ended?: Effect.Effect<A>) =>
  state.permit.withPermit(Effect.suspend(() => {
    if (state.ended !== undefined) return ended ?? Effect.fail(state.ended)
    return statement().pipe(Effect.tapError(heard(state)), Effect.onInterrupt(() => cut(state)))
  }))

// The driver's connection, with each statement through the three things,
// for one taking of it.
const wrap = (conn: SqlConnection.Connection): Wrapped => {
  const state: State = { ended: undefined, interrupted: false, cleanup: false, permit: Semaphore.makeUnsafe(1) }
  return {
    state,
    execute: (sql, params, transformRows) => {
      takeCleanup(state)
      return guarded(state, () => conn.execute(sql, outs(params), undefined).pipe(Effect.map((all) => shaped(all, transformRows)), Effect.mapError(classed)))
    },
    executeRaw: (sql, params) => {
      takeCleanup(state)
      return guarded(state, () => conn.executeRaw(sql, outs(params)).pipe(Effect.map((all) => (Array.isArray(all) ? rows(all) : all)), Effect.mapError(classed)))
    },
    // All the rows first, as one statement of the taking; then the
    // stream of them (the module's head).
    executeStream: (sql, params, transformRows) => {
      takeCleanup(state)
      return Stream.unwrap(
        Effect.map(
          guarded(state, () => conn.executeUnprepared(sql, outs(params), undefined).pipe(Effect.map((all) => shaped(all, transformRows)), Effect.mapError(classed))),
          (all) => Stream.fromIterable(all)
        )
      )
    },
    executeValues: (sql, params) => {
      takeCleanup(state)
      return guarded(state, () => conn.executeValues(sql, outs(params)).pipe(Effect.map(rows), Effect.mapError(classed)))
    },
    executeValuesUnprepared: (sql, params) => {
      takeCleanup(state)
      return guarded(state, () => conn.executeValuesUnprepared(sql, outs(params)).pipe(Effect.map(rows), Effect.mapError(classed)))
    },
    // A clean-up of Effect's transaction that finds the taking ended gives
    // no rows, and is not sent.
    executeUnprepared: (sql, params, transformRows) =>
      guarded(
        state,
        () => conn.executeUnprepared(sql, outs(params), undefined).pipe(Effect.map((all) => shaped(all, transformRows)), Effect.mapError(classed)),
        takeCleanup(state) ? Effect.succeed([]) : undefined
      )
  }
}

// Whether the server still holds a transaction on `conn` (`SqlClient.make`'s
// `isTransaction`): for a connection of the layer, yes until the server
// ended it in this taking, and a yes marks the taking's next call as a
// clean-up (the module's head); yes for another, so that its clean-up is
// sent as with no such test.
const isTransaction = (conn: SqlConnection.Connection): boolean => {
  if (!("state" in conn)) return true
  const state = (conn as Wrapped).state
  if (state.ended !== undefined) return false
  state.cleanup = true
  return true
}

// mysql2's connection under the driver's (its field `conn` in 4.1.2), which
// stays the same object while the pool keeps it: the key of a set session.
const keyOf = (conn: SqlConnection.Connection): object | undefined => {
  const under: unknown = "conn" in conn ? conn.conn : undefined
  return typeof under === "object" && under !== null ? under : undefined
}

// The release of a taking (the module's head): the taking is ended at once
// (`closed`), and then, under the permit (after a statement that is
// already running), a taking whose statement was interrupted gets a plain
// `ROLLBACK` on the driver's connection, past the taking's end, so that
// the connection goes back to the pool with no transaction open. Its
// failure is left: the connection is then broken, and the driver's pool
// drops it.
const release = (conn: SqlConnection.Connection, state: State) =>
  Effect.suspend(() => {
    state.ended = closed()
    return state.permit.withPermit(Effect.suspend(() => (state.interrupted ? Effect.ignore(conn.executeUnprepared("ROLLBACK", [], undefined)) : Effect.void)))
  })

// The acquirer of the layer's `SqlClient`: a connection of the driver's
// pool, wrapped (a new state for each taking), whose session is set. The
// end of the taking (the acquirer's scope, closed before the driver's
// release) is `release`.
const acquirer = (driver: SqlClient.SqlClient, set: WeakSet<object>): SqlConnection.Acquirer =>
  Effect.flatMap(driver.reserve, (conn) => {
    const wrapped = wrap(conn)
    const key = keyOf(conn)
    return Effect.addFinalizer(() => release(conn, wrapped.state)).pipe(
      Effect.andThen(() => {
        if (key !== undefined && set.has(key)) return Effect.succeed(wrapped)
        return wrapped.executeUnprepared(SESSION, [], undefined).pipe(
          Effect.map(() => {
            if (key !== undefined) set.add(key)
            return wrapped
          })
        )
      })
    )
  })

// The store's client over the server's socket file: `SqlClient` alone. Its
// build fails as `client(options)`'s does.
export const session = (options: Options): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function*() {
      const driver = yield* MysqlClient.MysqlClient
      return yield* SqlClient.make({
        driver: "mysql2",
        acquirer: acquirer(driver, new WeakSet()),
        compiler: MysqlClient.makeCompiler(),
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
        isTransaction,
        spanAttributes: [["db.system.name", "mysql"]]
      })
    })
  ).pipe(Layer.provide([client(options), Reactivity.layer]))
