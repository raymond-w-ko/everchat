// The lease
// =========
// One active process for each deployment (docs/design.md, Q22;
// docs/research/mysql.md, "D. Ownership", D2): the one row of
// `everchat_lease` names the process that may write (`owner`, a random
// UUID of each start), the number of its holding (`epoch`, one more at each
// take) and until when it holds it (`until`, in ms of the database's clock,
// `now(3)`: no clock of a machine decides). The first statement of each
// write transaction of the store reads that row with a shared lock and
// checks it (the fence, `fence`), so a process that lost the lease writes
// nothing, also while it does not know yet that it lost it.
//
// The statements (`statements`), each on the lease's own connection but
// the fence, which runs in the write's own transaction:
//
//   take     update everchat_lease set owner = <owner>, epoch = epoch + 1,
//              until = NOW + <time>
//            where id = 1 and (until <= NOW or owner = <owner>)
//            then, in the same transaction, the epoch of the row whose
//            owner is this process. 0 rows: another process holds it (or,
//            with no row at all, `LeaseMissing`: the seed was not run).
//   renew    update everchat_lease set until = NOW + <time>
//            where id = 1 and owner = <owner> and epoch = <epoch>
//              and until > NOW
//            0 rows: the lease is lost (another took it, or it ended).
//   release  update everchat_lease set until = NOW
//            where id = 1 and owner = <owner>
//   fence    select owner, epoch, until > NOW as live from everchat_lease
//            where id = 1 lock in share mode
//            not this owner, not this epoch, or not live: the write rolls
//            back, and fails with `LeaseLost`.
//
// NOW is `cast(unix_timestamp(sysdate(3)) * 1000 as signed)`: the
// database's time in ms, the same on every connection of the store (its
// session sets `time_zone = '+00:00'`, `./session`, so no change of a
// zone's offset moves it), read when the statement reads it. Not `now(3)`,
// which MariaDB fixes at the statement's start: a take that waited for a
// write longer than its time would set an `until` already past, and a
// renew that waited past `until` would bring back an ended lease
// (docs/notes.md).
//
// Why a shared lock (`lock in share mode`) and not a plain select: a plain
// select reads the transaction's snapshot, and a writer whose snapshot is
// older than a take still sees its own epoch (run: it gave epoch 1 after B
// took 2, docs/research/mysql.md). The locking read sees the last committed
// row, and holds it to the write's commit: a take (an update, so an
// exclusive lock) waits for every write in flight to commit, and each
// write that begins after the take reads the new epoch. Shared locks do not
// wait for each other, so the writes of different chats run at the same
// time under one lease.
//
// The holding (`takeLease`): the take is tried every `wait` until it passes
// (`waiting` runs once, at the first that does not), also after a lock's
// wait past the server's bound, a deadlock, or a connection lost or not
// made; a process gives no request to a route before. Then a fiber of the caller's
// scope renews it every `renew`. The time of a holding is known on this
// machine too: the `deadline` is the time at which the last renew that
// passed was sent, and `time` after it (the database's `until` is later
// than that). A take that waited (for a write in flight) may come back
// past that first deadline, with a whole `time` from the database: the
// first renew then comes at once, and one try is made before the loss.
// That first renew is waited for `renew` at least, also when the take came
// back just before the deadline.
// A renew that fails (a connection's error) is tried again every `wait`,
// `renew` or half of the time left, whichever is the shortest, until the
// deadline; one that does not answer is waited for until the deadline: a
// hiccup of the database shorter than the lease's time does not stop the
// work. The
// renews end at the holding's end, a renew in flight stopped (the
// driver's `KILL QUERY`), so none runs after a loss. The loss
// (`LeaseLost.how`):
//
//   renew   a renew changed no row: another process took the lease, or it
//           ended while no renew passed;
//   late    no renew passed before the deadline;
//   fence   a write found the row not this holding's.
//
// From the loss on, `lost` fails, and the fence refuses each write with no
// statement. A host races its work against `lost`, and ends at the loss
// (`@everchat/host`'s entry). At the scope's end (a process's clean end,
// after its chats were unloaded), the lease is released: its `until` is
// the database's now, so the next process takes it at its next try, and
// the fence of this one refuses each write from then on (`released`, with
// no loss). The release is registered before the first take, so a take
// whose commit an interruption cut is released too, and it runs after a
// loss as well: it changes this owner's row only. `abandon` is the end of
// a process that cannot wait for its drain (the host's bound): the fence
// refuses at once, the store's statements in flight are ended on the
// server with their locks (`stop`, which the store gives), then the
// release.
//
// A long lock. A write that waits for a row (one of a chat that an
// administrator deletes) holds the fence's shared lock; the renew, an
// update, waits behind it, and each later fence, of every chat, behind the
// renew. So the store's sessions wait for a lock at most `lockOf(time)`, a
// tenth of the lease's time: that write then fails (1205) and gives its
// locks back, the renew passes, and the other chats go on. The lease's own
// connection has no such bound: a renew keeps its place behind the write.
//
// What the lease does not do: it cannot take back a request that a turn
// sent to a vendor before the loss. A holder that stopped inside a write
// keeps the fence's shared lock, and the take waits for it, until the
// server ends the holder's idle transaction: the store's sessions set
// `idle_transaction_timeout` to `idleOf(time)`, half of the lease's time
// (`./session`, `sessionText`).

import { Clock, Context, Deferred, Effect, Exit, Fiber, Option, Schema, type Scope } from "effect"
import { type SqlClient, SqlError } from "effect/sql"
import { errnoOf, lostConnection, matched } from "./session.ts"

// The key of the lease's one row.
export const ROW = 1

// The database's time in ms, when the statement reads it: `sysdate(3)`,
// not `now(3)`, which MariaDB fixes at the statement's start, so a take or
// a renew that waited for a lock would compare and set `until` with the
// time before its wait (docs/notes.md).
export const NOW = "cast(unix_timestamp(sysdate(3)) * 1000 as signed)"

// The times of a lease, in ms: how long a take or a renew holds it
// (`time`), how often it is renewed (`renew`), and how often a take or a
// failed renew is tried again (`wait`).
export interface Timing {
  readonly time: number
  readonly renew: number
  readonly wait: number
}

// The defaults: 30 s, renewed every 5 s, a take tried every 1 s, so a new
// process holds it within about 1 s of the old one's release.
export const TIMING: Timing = { time: 30_000, renew: 5_000, wait: 1_000 }

// The lease is lost: this process may no longer write (see the head).
export class LeaseLost extends Schema.TaggedError<LeaseLost>()("LeaseLost", {
  epoch: Schema.Number,
  how: Schema.Literals(["renew", "late", "fence", "released"])
}) {
  override get message() {
    const seen = this.how === "renew"
      ? "a renew found it taken or ended"
      : this.how === "late"
      ? "no renew passed before its end"
      : this.how === "fence"
      ? "a write found it taken or ended"
      : "this process gave it back"
    return `the lease of epoch ${this.epoch} is lost (${seen}): this process may no longer write, and stops`
  }
}

// The lease's row is not there: the administrator's seed was not run.
export class LeaseMissing extends Schema.TaggedError<LeaseMissing>()("LeaseMissing", {}) {
  override get message() {
    return "the lease's row is not there: run the seed (schema/mariadb-admin/seed.sql)"
  }
}

export class Lease extends Context.Service<Lease, {
  // This process's holding.
  readonly owner: string
  readonly epoch: number
  // The fence: the first statement of each write transaction, on that
  // transaction's connection. It fails with `LeaseLost` when the lease is
  // not this holding's, or was lost or released before.
  readonly fence: (sql: SqlClient.SqlClient) => Effect.Effect<void, LeaseLost | SqlError.SqlError>
  // Fails with `LeaseLost` once the loss is seen; never ends before.
  readonly lost: Effect.Effect<never, LeaseLost>
  // Ends the holding at once, for a process that must end before its
  // drain did: the fence refuses from then on, the store's statements in
  // flight are ended on the server (their locks, the fence's among them,
  // go with them), then the lease is released. It fails with nothing.
  readonly abandon: Effect.Effect<void>
}>()("@everchat/mariadb/lease/Lease") {}

// The bound on an idle transaction of the store's sessions, in whole
// seconds, for a lease of `time` ms: half of it, 1 s at least
// (`sessionText` of `./session`). A holder that stopped inside a write
// keeps the fence's shared lock, and so a take waits, at most that long
// after the server last heard it.
export const idleOf = (time: number): number => Math.max(1, Math.ceil(time / 2_000))

// The bound on a wait for a lock of the store's sessions, in whole seconds,
// for a lease of `time` ms: a tenth of it (3 s for 30 s), 1 s at least,
// which is the server's least with a wait. The head, "A long lock".
export const lockOf = (time: number): number => Math.max(1, Math.floor(time / 10_000))

// The lease's statements, but the fence's.
export interface Statements {
  // The epoch that this owner took, or none: another holds it.
  readonly take: (owner: string) => Effect.Effect<Option.Option<number>, SqlError.SqlError | LeaseMissing>
  // Whether the renew changed the row.
  readonly renew: (owner: string, epoch: number) => Effect.Effect<boolean, SqlError.SqlError>
  // Ends this owner's holding, if it has one. The owner is new at each
  // start, so it names one holding, also one whose take's answer did not
  // come back.
  readonly release: (owner: string) => Effect.Effect<void, SqlError.SqlError>
}

const Epoch = Schema.Struct({ epoch: Schema.Int })
const Fenced = Schema.Struct({ owner: Schema.String, epoch: Schema.Int, live: Schema.Int })

// The statements over `sql` (the lease's own client), each holding the
// lease for `time` ms.
export const statements = (sql: SqlClient.SqlClient, time: number): Statements => ({
  take: (owner) =>
    sql.withTransaction(Effect.gen(function*() {
      const header = yield* sql`
        update everchat_lease set owner = ${owner}, epoch = epoch + 1, until = ${sql.literal(NOW)} + ${time}
        where id = ${ROW} and (until <= ${sql.literal(NOW)} or owner = ${owner})`.raw
      if ((yield* matched(header)) === 0) {
        const there = yield* sql`select id from everchat_lease where id = ${ROW}`
        return there.length === 0 ? yield* new LeaseMissing() : Option.none<number>()
      }
      const rows = yield* sql`select epoch from everchat_lease where id = ${ROW} and owner = ${owner}`
      return Option.some((yield* Effect.orDie(Schema.decodeUnknownEffect(Epoch)(rows[0]))).epoch)
    })),
  renew: (owner, epoch) =>
    Effect.gen(function*() {
      const header = yield* sql`
        update everchat_lease set until = ${sql.literal(NOW)} + ${time}
        where id = ${ROW} and owner = ${owner} and epoch = ${epoch} and until > ${sql.literal(NOW)}`.raw
      return (yield* matched(header)) === 1
    }),
  release: (owner) =>
    Effect.asVoid(sql`
      update everchat_lease set until = ${sql.literal(NOW)}
      where id = ${ROW} and owner = ${owner}`)
})

// A holding of `owner` and `epoch`, as this process knows it: the service,
// `lose` (the loss, seen by the renew or the fence), and `release` (the
// end of the holding: the fence refuses from then on, with no loss).
export const holding = (owner: string, epoch: number) =>
  Effect.gen(function*() {
    const loss = yield* Deferred.make<never, LeaseLost>()
    // Done at the end of the holding (a loss or the release).
    const done = yield* Deferred.make<void>()
    // The end of the holding, once it came: each later fence fails with it.
    let ended: LeaseLost | undefined
    const end = (how: LeaseLost["how"]) =>
      Effect.suspend(() => {
        if (ended !== undefined) return Effect.void
        ended = new LeaseLost({ epoch, how })
        // The loss first, then the end, which stops the renews (maybe the
        // fiber that runs this): no interruption comes between the two.
        return (how === "released" ? Effect.void : Effect.asVoid(Deferred.fail(loss, ended))).pipe(
          Effect.andThen(Deferred.succeed(done, undefined)),
          Effect.asVoid,
          Effect.uninterruptible
        )
      })
    const fence = (sql: SqlClient.SqlClient): Effect.Effect<void, LeaseLost | SqlError.SqlError> =>
      Effect.suspend(() => {
        if (ended !== undefined) return Effect.fail(ended)
        return Effect.gen(function*() {
          const rows = yield* sql`
            select owner, epoch, until > ${sql.literal(NOW)} as live from everchat_lease where id = ${ROW} lock in share mode`
          const row = rows.length === 1 ? yield* Effect.orDie(Schema.decodeUnknownEffect(Fenced)(rows[0])) : undefined
          if (row !== undefined && row.owner === owner && row.epoch === epoch && row.live === 1 && ended === undefined) return
          yield* end("fence")
          return yield* Effect.fail(ended!)
        })
      })
    return {
      lease: Lease.of({ owner, epoch, fence, lost: Deferred.await(loss), abandon: end("released") }),
      lose: (how: "renew" | "late" | "fence") => end(how),
      release: end("released"),
      // Whether the holding ended (lost or released).
      over: Effect.sync(() => ended !== undefined),
      // Ends when the holding ends.
      done: Deferred.await(done)
    }
  })

// The errors of a take that mean "not now": a wait for a lock that ended
// (1205: a holder's write that does not commit), a deadlock (1213), or a
// connection that was lost or could not be made (`lostConnection`: a
// hiccup of the database, or a server that restarts).
const busy = (error: SqlError.SqlError) => {
  const errno = errnoOf(error)
  return errno === 1205 || errno === 1213 || lostConnection(error)
}

// Takes the lease with `statements`, waiting while another holds it
// (`waiting` runs once, at the first take that does not pass), then renews
// it in a fiber of the scope, and releases it at the scope's end (see the
// head). A take's other error fails it. `stop` ends the store's statements
// in flight on the server, for `abandon`.
export const takeLease = (
  given: Statements,
  timing: Timing = TIMING,
  waiting: Effect.Effect<void> = Effect.void,
  stop: Effect.Effect<void> = Effect.void
): Effect.Effect<typeof Lease.Service, SqlError.SqlError | LeaseMissing, Scope.Scope> =>
  Effect.gen(function*() {
    const owner = crypto.randomUUID()
    // The holding, once the take's answer came.
    let held: Effect.Success<ReturnType<typeof holding>> | undefined
    // The release, registered before the first take: an interruption (a
    // SIGTERM) while a take commits, whose answer then never comes, still
    // releases the lease that it took. It runs after the renew's fiber's
    // end (registered after it), and after a loss too: it changes only this
    // owner's row, so a lease that another took stays theirs, and one that
    // this process lost by its own deadline ends at once. A release that
    // fails is left: the lease then ends at its `until`.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function*() {
        if (held !== undefined) yield* held.release
        yield* Effect.ignore(given.release(owner))
      })
    )
    let told = false
    let taken = Option.none<number>()
    let sent = 0
    while (Option.isNone(taken)) {
      sent = yield* Clock.currentTimeMillis
      taken = yield* given.take(owner).pipe(
        Effect.catchIf((error): error is SqlError.SqlError => SqlError.isSqlError(error) && busy(error), (error) =>
          (lostConnection(error)
            ? Effect.logWarning("a take of the lease lost its connection: it is tried again").pipe(Effect.annotateLogs("source", "lease"))
            : Effect.void).pipe(Effect.as(Option.none<number>())))
      )
      if (Option.isSome(taken)) break
      if (!told) {
        told = true
        yield* waiting
      }
      yield* Effect.sleep(timing.wait)
    }
    const epoch = taken.value
    held = yield* holding(owner, epoch)
    // The renews end at the holding's end: a renew in flight at a loss is
    // stopped (the driver's `KILL QUERY`), so none runs after the loss.
    yield* Effect.forkScoped(Effect.raceFirst(renewing(given, timing, owner, epoch, sent + timing.time, held), held.done))
    return Lease.of({
      ...held.lease,
      abandon: held.release.pipe(Effect.andThen(stop), Effect.andThen(Effect.ignore(given.release(owner))))
    })
  })

// The least pause between two tries of a renew that failed, in ms.
const RETRY_MIN = 50

// The renews of a holding, from its first deadline, until the loss.
const renewing = (
  given: Statements,
  timing: Timing,
  owner: string,
  epoch: number,
  first: number,
  held: Effect.Success<ReturnType<typeof holding>>
) =>
  Effect.gen(function*() {
    let deadline = first
    // Whether a renew was tried since the take. The first deadline is the
    // take's sending and `time` after it, which a take that waited (for a
    // write in flight) may have passed when its answer came, though the
    // database gave it a whole `time`: then a renew is tried before the
    // loss, and the database decides.
    let tried = false
    // The first renew comes at `renew`, or halfway to the deadline when
    // that is sooner (at once when it has passed).
    let pause = Math.min(timing.renew, Math.max(0, (deadline - (yield* Clock.currentTimeMillis)) / 2))
    while (true) {
      yield* Effect.sleep(pause)
      pause = timing.renew
      // Tries until one passes, the row is not this holding's, or the
      // deadline.
      while (true) {
        if (yield* held.over) return
        const now = yield* Clock.currentTimeMillis
        const left = deadline - now
        if (left <= 0 && tried) return yield* held.lose("late")
        // The first try after the take is waited for `renew` at least, also
        // when the deadline is near or has passed (a take that waited): the
        // database decides. The tries after it, until the deadline only.
        const bound = tried ? left : Math.max(left, timing.renew)
        tried = true
        // Run in a child fiber, so that a renew that does not answer is not
        // waited for past its bound; at the loss it is stopped (the
        // driver's `KILL QUERY`), and so is it when this fiber ends.
        const fiber = yield* Effect.forkChild(given.renew(owner, epoch))
        const answer = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(bound))
        if (Option.isNone(answer)) {
          yield* held.lose("late")
          return yield* Fiber.interrupt(fiber)
        }
        const exit = answer.value
        if (Exit.isSuccess(exit)) {
          if (!exit.value) return yield* held.lose("renew")
          deadline = now + timing.time
          break
        }
        yield* Effect.logWarning(`a renew of the lease of epoch ${epoch} failed: it is tried again until its end`).pipe(
          Effect.annotateLogs("source", "lease")
        )
        // Tried again at the retry's interval, `wait`, or `renew`, or half
        // of the time left, whichever is the shortest (`RETRY_MIN` at
        // least, and the deadline at most): so a renew that failed gets
        // more tries before the deadline whenever there is time for one.
        const after = deadline - (yield* Clock.currentTimeMillis)
        if (after <= 0) return yield* held.lose("late")
        yield* Effect.sleep(Math.min(timing.wait, timing.renew, Math.max(after / 2, Math.min(after, RETRY_MIN))))
      }
    }
  })
