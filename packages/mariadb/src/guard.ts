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
// What it gives: `held`, whether the guard's connection still holds the
// lock (`is_used_lock(name) = connection_id()`, on that connection). The
// store's dialect asks it before it closes a launch that is not ended as a
// crash (`ownerLive`): only a process that holds the guard is the one
// process on the schema, so only then is such a launch a dead process's.
// Without the guard (its connection lost, killed, or the server restarted:
// the server then frees the lock) `held` is false, and the launch is
// refused as live (`LaunchLive`), not taken. `held` is never interrupted
// (an interrupted statement is killed by `KILL QUERY` on another
// connection, and a kill that takes too long destroys the connection, and
// the lock with it), and a failure of it is false.
//
// The guard's connection sets its own `wait_timeout` to the server's most
// (`WAIT_TIMEOUT`, about a year): the server would close a connection that
// stays idle longer than its `wait_timeout` (8 hours by default), and the
// lock with it. At the layer's end it frees the lock (`release_lock`), then
// gives the connection back, and the pool closes.
//
// What it is not: a lease. It does not fence a write: a process that lost
// its connection and the lock keeps writing, and a second process may then
// start. The lease of a deployment, with an epoch that each write checks,
// is task G's; this guard is its stand-in at the start.

import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Effect, Layer, Schema, type Scope } from "effect"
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

export class Guard extends Context.Service<Guard, {
  // Whether this process still holds the lock.
  readonly held: Effect.Effect<boolean>
}>()("@everchat/mariadb/guard/Guard") {}

// A first row's first value as a number; NaN with none.
const first = (rows: ReadonlyArray<unknown>): number => {
  const row = rows[0]
  if (typeof row !== "object" || row === null) return Number.NaN
  const value = Object.values(row)[0]
  return value === null ? Number.NaN : Number(value)
}

// Takes the lock of `schema` on a connection of the driver's pool, kept for
// the scope's life: the guard, or `GuardTaken`.
export const takeGuard = (schema: string): Effect.Effect<typeof Guard.Service, GuardTaken | SqlError.SqlError, MysqlClient.MysqlClient | Scope.Scope> =>
  Effect.gen(function*() {
    const driver = yield* MysqlClient.MysqlClient
    const conn = yield* driver.reserve
    const name = lockName(schema)
    const run = (text: string, params: ReadonlyArray<unknown> = []) => conn.executeUnprepared(text, params, undefined)
    yield* run(`set session wait_timeout = ${WAIT_TIMEOUT}`)
    // The release is registered before the take, so that an interruption
    // between the two leaves no lock on a pooled connection. A release of a
    // lock that the connection does not hold changes nothing.
    yield* Effect.addFinalizer(() => Effect.ignore(run("select release_lock(?)", [name])))
    const got = first(yield* run("select get_lock(?, 0)", [name]))
    if (got !== 1) return yield* new GuardTaken({ lock: name })
    const held = run("select is_used_lock(?) = connection_id()", [name]).pipe(
      Effect.map((rows) => first(rows) === 1),
      Effect.catch(() => Effect.succeed(false)),
      Effect.uninterruptible
    )
    return Guard.of({ held })
  })

// The guard as a layer, over the driver's client in the context.
export const guardLayer = (schema: string): Layer.Layer<Guard, GuardTaken | SqlError.SqlError, MysqlClient.MysqlClient> =>
  Layer.effect(Guard, takeGuard(schema))
