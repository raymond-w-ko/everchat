// The guard
// =========
// One process at a time on a schema (G-lite, until the lease: the design's
// one active process for each deployment, Q22). At its start, the store's
// layer (`./store`, `chatsLayer`) takes a named lock of the server,
// `everchat-<schema>` (`lockName`), with `get_lock(name, 0)`: no wait. The
// lock is held by one connection of the driver's pool, which the guard keeps
// out of the pool for the layer's whole life. When another connection holds
// it (another process on the same schema, live), the build fails with
// `GuardTaken`, and the process does not start.
//
// What it gives:
//
// - `held`, whether the guard's connection still holds the lock
//   (`is_used_lock(name) = connection_id()`, on that connection). The
//   store's dialect asks it before it closes a launch that is not ended as
//   a crash (`ownerLive`): only a process that holds the guard is the one
//   process on the schema, so only then is such a launch a dead process's.
//   Without the guard (its connection lost, killed, or the server
//   restarted: the server then frees the lock) `held` is false, and the
//   launch is refused as live (`LaunchLive`), not taken. `held` is never
//   interrupted (an interrupted statement is killed by `KILL QUERY` on
//   another connection, and a kill that takes too long destroys the
//   connection, and the lock with it), and a failure of it is false. Once
//   the loss is seen, `held` is false with no statement.
// - `lost`, which fails with `GuardLost` once the loss is seen, and never
//   ends before. The watch, a fiber of the guard's scope, sees it in one of
//   three ways (`GuardLost.how`):
//     closed   the guard's connection ended or failed: the driver's
//              connection gave its event `end` or `error` (the server
//              closed it, a `KILL` of it, the network);
//     check    each `WATCH.every`, `held` on the connection: it answered
//              false, or failed;
//     slow     such a check did not answer within `WATCH.within` (a server
//              that stopped, a network that drops the packets with no
//              reset: the connection's events come late or never).
//   At the loss, the watch destroys the guard's connection: a statement
//   that waits on it ends, and the scope's end does not wait on it. A
//   host races its work against `lost`, and ends at the loss
//   (`@everchat/host`'s entry): a process that lost the guard is no longer
//   the one process on the schema.
import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Deferred, type Duration, Effect, Fiber, Layer, Option, Predicate, Schema, type Scope } from "effect"
import type { SqlError } from "effect/sql"

// The lock's name for a schema.
export const lockName = (schema: string): string => `everchat-${schema}`

// The `wait_timeout` of the guard's connection, in seconds: the server's
// most on Linux (365 days).
export const WAIT_TIMEOUT = 31_536_000

// Another connection holds the lock: another process on the schema.
export class GuardTaken extends Schema.TaggedError<GuardTaken>()("GuardTaken", {
  lock: Schema.String
}) {
  override get message() {
    return `another process holds the lock ${this.lock}: one process at a time serves a schema`
  }
}

// The lock is lost, and how the watch saw it: the guard's connection ended
// or failed (`closed`), a check answered that it is not held or failed
// (`check`), or a check did not answer in time (`slow`).
export class GuardLost extends Schema.TaggedError<GuardLost>()("GuardLost", {
  lock: Schema.String,
  how: Schema.Literals(["closed", "check", "slow"])
}) {
  override get message() {
    const seen = this.how === "closed" ? "its connection ended" : this.how === "check" ? "a check found it not held" : "a check did not answer in time"
    return `the lock ${this.lock} is lost (${seen}): this process is no longer the one process on the schema, and stops`
  }
}

export class Guard extends Context.Service<Guard, {
  // Whether this process still holds the lock.
  readonly held: Effect.Effect<boolean>
  // Fails with `GuardLost` once the loss is seen; never ends before.
  readonly lost: Effect.Effect<never, GuardLost>
}>()("@everchat/mariadb/guard/Guard") {}

// How often the watch checks the lock, and how long a check may take.
export interface Watch {
  readonly every: Duration.Input
  readonly within: Duration.Input
}

export const WATCH: Watch = { every: "1 second", within: "5 seconds" }

// The driver's own connection under a reserved one, as far as the guard
// uses it: its events, and its socket. `@effect/sql-mysql2`'s reserved
// connection keeps it as the field `conn`, which its type does not name;
// mysql2's connection keeps its socket as `stream`.
interface Raw {
  readonly on: (event: "end" | "error", listener: () => void) => unknown
  readonly off: (event: "end" | "error", listener: () => void) => unknown
  readonly stream: { readonly destroy: () => void }
}

const rawOf = (conn: unknown): Raw | undefined => {
  const raw = Predicate.hasProperty(conn, "conn") ? conn.conn : undefined
  return Predicate.hasProperty(raw, "on") && Predicate.hasProperty(raw, "off") && Predicate.hasProperty(raw, "stream") &&
      Predicate.hasProperty(raw.stream, "destroy")
    ? raw as unknown as Raw
    : undefined
}

// A first row's first value as a number; NaN with none.
const first = (rows: ReadonlyArray<unknown>): number => {
  const row = rows[0]
  if (typeof row !== "object" || row === null) return Number.NaN
  const value = Object.values(row)[0]
  return value === null ? Number.NaN : Number(value)
}

// Takes the lock of `schema` on a connection of the driver's pool, kept for
// the scope's life, and watches it (`watch`): the guard, or `GuardTaken`.
export const takeGuard = (schema: string, watch: Watch = WATCH): Effect.Effect<typeof Guard.Service, GuardTaken | SqlError.SqlError, MysqlClient.MysqlClient | Scope.Scope> =>
  Effect.gen(function*() {
    const driver = yield* MysqlClient.MysqlClient
    const conn = yield* driver.reserve
    const raw = rawOf(conn)
    if (raw === undefined) return yield* Effect.die(new Error("the driver's connection is not there: the guard cannot watch it"))
    const name = lockName(schema)
    const run = (text: string, params: ReadonlyArray<unknown> = []) => conn.executeUnprepared(text, params, undefined)
    yield* run(`set session wait_timeout = ${WAIT_TIMEOUT}`)
    // Whether the loss was seen: the connection is then destroyed, and
    // there is no lock to free.
    let lostSeen = false
    // The release is registered before the take, so that an interruption
    // between the two leaves no lock on a pooled connection. A release of a
    // lock that the connection does not hold changes nothing.
    yield* Effect.addFinalizer(() => (lostSeen ? Effect.void : Effect.ignore(run("select release_lock(?)", [name]))))
    const got = first(yield* run("select get_lock(?, 0)", [name]))
    if (got !== 1) return yield* new GuardTaken({ lock: name })

    const loss = yield* Deferred.make<never, GuardLost>()
    // Whether the watch is over: the loss seen, or the scope's end.
    let gone = false
    // The first loss seen wins. The socket is destroyed at once: the driver
    // then fails each statement that waits on it, and takes the connection
    // out of its pool.
    const lose = (how: GuardLost["how"]) => {
      if (gone) return
      gone = true
      lostSeen = true
      Deferred.doneUnsafe(loss, Effect.fail(new GuardLost({ lock: name, how })))
      raw.stream.destroy()
    }
    const closed = () => lose("closed")
    raw.on("end", closed)
    raw.on("error", closed)
    // Registered after the release, so it runs before it: the scope's own
    // end of the connection is no loss.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        gone = true
        raw.off("end", closed)
        raw.off("error", closed)
      })
    )

    const asked = run("select is_used_lock(?) = connection_id()", [name]).pipe(
      Effect.map((rows) => first(rows) === 1),
      Effect.catch(() => Effect.succeed(false)),
      Effect.uninterruptible
    )
    const held = Effect.suspend(() => (gone ? Effect.succeed(false) : asked))

    // One check: run detached, so that one that does not answer is not
    // waited for; the loss then destroys the connection, and it ends.
    const check = Effect.gen(function*() {
      const fiber = yield* Effect.forkDetach(asked)
      const answer = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(watch.within))
      if (Option.isNone(answer)) return lose("slow")
      if (answer.value._tag !== "Success" || !answer.value.value) lose("check")
    })
    yield* Effect.forkScoped(Effect.gen(function*() {
      while (!gone) {
        yield* Effect.sleep(watch.every)
        if (!gone) yield* check
      }
    }))
    return Guard.of({ held, lost: Deferred.await(loss) })
  })

// The guard as a layer, over the driver's client in the context.
export const guardLayer = (schema: string, watch: Watch = WATCH): Layer.Layer<Guard, GuardTaken | SqlError.SqlError, MysqlClient.MysqlClient> =>
  Layer.effect(Guard, takeGuard(schema, watch))
