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
//            where id = 1 and owner = <owner> and epoch = <epoch>
//   fence    select owner, epoch, until > NOW as live from everchat_lease
//            where id = 1 lock in share mode
//            not this owner, not this epoch, or not live: the write rolls
//            back, and fails with `LeaseLost`.
//
// NOW is `cast(unix_timestamp(now(3)) * 1000 as signed)`: the database's
// time in ms, the same on every connection of the store (its session sets
// `time_zone = '+00:00'`, `./session`, so no change of a zone's offset
// moves it).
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
// (`waiting` runs once, at the first that does not); a process serves
// nothing before. Then a fiber of the caller's scope renews it every
// `renew`. The time of a holding is known on this machine too: the
// `deadline` is the time at which the last renew that passed was sent, and
// `time` after it (the database's `until` is later than that). A renew
// that fails (a connection's error, a server that does not answer) is
// tried again every `wait` until the deadline: a hiccup of the database
// shorter than the lease's time does not stop the work. The loss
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
// no loss).
//
// What the lease does not do: it cannot take back a request that a turn
// sent to a vendor before the loss; it does not end a write transaction
// that a stopped holder left open (the take waits for it, until the
// server ends the holder's connection).

import { Clock, Context, Deferred, Effect, Exit, Fiber, Option, Schema, type Scope } from "effect"
import { type SqlClient, SqlError } from "effect/sql"
import { errnoOf, matched } from "./session.ts"

// The key of the lease's one row.
export const ROW = 1

// The database's time in ms.
export const NOW = "cast(unix_timestamp(now(3)) * 1000 as signed)"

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
}>()("@everchat/mariadb/lease/Lease") {}

// The lease's statements, but the fence's.
export interface Statements {
  // The epoch that this owner took, or none: another holds it.
  readonly take: (owner: string) => Effect.Effect<Option.Option<number>, SqlError.SqlError | LeaseMissing>
  // Whether the renew changed the row.
  readonly renew: (owner: string, epoch: number) => Effect.Effect<boolean, SqlError.SqlError>
  readonly release: (owner: string, epoch: number) => Effect.Effect<void, SqlError.SqlError>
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
  release: (owner, epoch) =>
    Effect.asVoid(sql`
      update everchat_lease set until = ${sql.literal(NOW)}
      where id = ${ROW} and owner = ${owner} and epoch = ${epoch}`)
})

// A holding of `owner` and `epoch`, as this process knows it: the service,
// `lose` (the loss, seen by the renew or the fence), and `release` (the
// end of the holding: the fence refuses from then on, with no loss).
export const holding = (owner: string, epoch: number) =>
  Effect.gen(function*() {
    const loss = yield* Deferred.make<never, LeaseLost>()
    // The end of the holding, once it came: each later fence fails with it.
    let ended: LeaseLost | undefined
    const end = (how: LeaseLost["how"]) =>
      Effect.suspend(() => {
        if (ended !== undefined) return Effect.void
        ended = new LeaseLost({ epoch, how })
        return how === "released" ? Effect.void : Effect.asVoid(Deferred.fail(loss, ended))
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
      lease: Lease.of({ owner, epoch, fence, lost: Deferred.await(loss) }),
      lose: (how: "renew" | "late" | "fence") => end(how),
      release: end("released"),
      // Whether the holding ended (lost or released).
      over: Effect.sync(() => ended !== undefined)
    }
  })

// The errors of a take that mean "not now": a wait for a lock that ended
// (1205: a holder's write that does not commit) or a deadlock (1213).
const busy = (error: SqlError.SqlError) => {
  const errno = errnoOf(error)
  return errno === 1205 || errno === 1213
}

// Takes the lease with `statements`, waiting while another holds it
// (`waiting` runs once, at the first take that does not pass), then renews
// it in a fiber of the scope, and releases it at the scope's end (see the
// head). A take's other error fails it.
export const takeLease = (
  given: Statements,
  timing: Timing = TIMING,
  waiting: Effect.Effect<void> = Effect.void
): Effect.Effect<typeof Lease.Service, SqlError.SqlError | LeaseMissing, Scope.Scope> =>
  Effect.gen(function*() {
    const owner = crypto.randomUUID()
    let told = false
    let taken = Option.none<number>()
    let sent = 0
    while (Option.isNone(taken)) {
      sent = yield* Clock.currentTimeMillis
      taken = yield* given.take(owner).pipe(
        Effect.catchIf((error): error is SqlError.SqlError => SqlError.isSqlError(error) && busy(error), () => Effect.succeed(Option.none<number>()))
      )
      if (Option.isSome(taken)) break
      if (!told) {
        told = true
        yield* waiting
      }
      yield* Effect.sleep(timing.wait)
    }
    const epoch = taken.value
    const held = yield* holding(owner, epoch)
    // The release, registered before the renew's fiber, so that it runs
    // after that fiber's end. A release that fails is left: the lease then
    // ends at its `until`.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function*() {
        if (yield* held.over) return
        yield* held.release
        yield* Effect.ignore(given.release(owner, epoch))
      })
    )
    yield* Effect.forkScoped(renewing(given, timing, owner, epoch, sent + timing.time, held))
    return held.lease
  })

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
    while (true) {
      yield* Effect.sleep(timing.renew)
      // Tries until one passes, the row is not this holding's, or the
      // deadline.
      while (true) {
        if (yield* held.over) return
        const now = yield* Clock.currentTimeMillis
        const left = deadline - now
        if (left <= 0) return yield* held.lose("late")
        // Run detached, so that a renew that does not answer is not waited
        // for past the deadline.
        const fiber = yield* Effect.forkDetach(given.renew(owner, epoch))
        const answer = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(left))
        if (Option.isNone(answer)) return yield* held.lose("late")
        const exit = answer.value
        if (Exit.isSuccess(exit)) {
          if (!exit.value) return yield* held.lose("renew")
          deadline = now + timing.time
          break
        }
        yield* Effect.logWarning(`a renew of the lease of epoch ${epoch} failed: it is tried again until its end`).pipe(
          Effect.annotateLogs("source", "lease")
        )
        const after = deadline - (yield* Clock.currentTimeMillis)
        if (after <= 0) return yield* held.lose("late")
        yield* Effect.sleep(Math.min(timing.wait, after))
      }
    }
  })
