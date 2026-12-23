// The logins
// ==========
// The user and the password that each new connection of the store logs in
// with, and what happens when the server refuses them. A password can
// change while the host runs (a rotation): the open connections stay, and
// each new one needs the new password. The store's pool and the lease's own
// client share one `Logins`, made of `Credentials` (`./config`).
//
// How it works:
//
// - The driver asks `next` at each connection that it opens (`./client`,
//   `driverConfig`): a pool's, and the one-off ones that end a statement.
//   So the pool stays the same one, and no open connection is touched.
// - When the server refuses a login (error 1045), the taker of the
//   connection (`./session`, `./client`) calls `refused` with the version
//   of the login that it began with. One caller at a time goes on. When the
//   login changed since that version, the caller tries again at once: so
//   many connections refused at one time read the credentials once. Else
//   the credentials are read again; another login than the one that was
//   refused is the next version, and the caller tries again.
// - When the read gives the same login, or fails, the login stays refused:
//   `next` gives none for `PAUSE`, and a connection that would open then is
//   refused on this machine, with no request to the server. After it, `next`
//   gives the login to one connection for each `PAUSE`, and the credentials
//   are read at most once in each `PAUSE` too. So a password that stays
//   wrong makes one login and one read every `PAUSE`, whatever the count of
//   the chats (the first time, one login for each connection that opens at
//   that moment, at most the pool's size and the lease's one), and a new
//   password is found within about `PAUSE` of its coming. A login that the
//   server takes ends this (`accepted`).
// - A login that the server never took, at a start, is not read again in
//   that first `PAUSE`: the start fails, with its one line.
//
// The window of a rotation: a rotation may change the password on the
// server some seconds before the secret gives the new one. A connection
// that opens between the two is refused, as a database that is away: the
// host answers 503 and goes on, and the lease's renew is tried again until
// the lease's time ends.
//
// Its lines go to the loggers of the fiber that made it (a host's own
// diagnostics), not to the caller's: a chat's logger writes to the store,
// which waits for this. No line and no error holds the user or the password.

import { Clock, Effect, Equal, type Redacted, Result, Semaphore } from "effect"
import { type Credentials, CredentialsFailed, type Login } from "./config.ts"

// The least time between two reads of the credentials, and between two
// tries of a login that was refused, in ms.
export const PAUSE = 2_000

// The most time of one read of the credentials, in ms.
export const READ_MAX = 10_000

// What a connection logs in with; no password for a user that has none.
export interface Given {
  readonly user: string
  readonly password?: Redacted.Redacted | undefined
}

export interface Logins {
  // The login for a connection that opens now; none while the login is
  // refused and its next try has not come.
  readonly next: () => Given | undefined
  // The version of the login: one more at each new one.
  readonly version: () => number
  // The server refused a login of `version` or later: whether to try again
  // now, with the login that `next` gives.
  readonly refused: (version: number) => Effect.Effect<boolean>
  // The server took a login.
  readonly accepted: () => void
}

// A login that never changes, and is not read again.
export const fixedLogin = (given: Given): Logins => ({
  next: () => given,
  version: () => 0,
  refused: () => Effect.succeed(false),
  accepted: () => {}
})

const same = (one: Login, other: Login) => one.user === other.user && Equal.equals(one.password, other.password)

// The logins of `credentials`, read once here (its failure is the
// credentials' own), and again when the server refuses one.
export const makeLogins = Effect.fnUntraced(function*(
  credentials: typeof Credentials.Service
): Effect.fn.Return<Logins, CredentialsFailed> {
  const clock = yield* Clock.Clock
  const own = yield* Effect.context<never>()
  const read = credentials.get.pipe(
    Effect.timeoutOrElse({ duration: READ_MAX, orElse: () => Effect.fail(new CredentialsFailed({ reason: `no answer in ${READ_MAX / 1_000} s` })) })
  )
  let login = yield* read
  let version = 0
  // When the last read ended; none once the server took the login: the next
  // refusal is then a new one. The first read counts: a login refused at a
  // start was read a moment ago, and the start's own fault says it.
  let last: number | undefined = clock.currentTimeMillisUnsafe()
  // While the login is refused: when its next try may come.
  let closed: number | undefined
  const turn = yield* Semaphore.make(1)
  const say = (line: string) => Effect.logWarning(line).pipe(Effect.annotateLogs("source", "logins"), Effect.provideContext(own))
  return {
    next: () => {
      if (closed !== undefined) {
        const now = clock.currentTimeMillisUnsafe()
        if (now < closed) return undefined
        closed = now + PAUSE
      }
      return login
    },
    version: () => version,
    accepted: () => {
      closed = undefined
      last = undefined
    },
    refused: Effect.fnUntraced(function*(seen) {
      // At once, before the turn: the driver opens a connection for the next
      // caller in its queue as soon as this one is refused.
      if (version === seen) closed ??= clock.currentTimeMillisUnsafe() + PAUSE
      return yield* turn.withPermit(Effect.gen(function*() {
        if (version !== seen) return true
        if (last !== undefined && clock.currentTimeMillisUnsafe() < last + PAUSE) return false
        const got = yield* Effect.result(read)
        last = clock.currentTimeMillisUnsafe()
        if (Result.isSuccess(got) && !same(got.success, login)) {
          login = got.success
          version += 1
          closed = undefined
          yield* say("the server refused the login of the store: the credentials were read again, and gave another one")
          return true
        }
        closed = last + PAUSE
        const why = Result.isSuccess(got) ? "the credentials were read again, and gave the same one" : got.failure.message
        yield* say(`the server refused the login of the store: ${why}; it is tried again at most every ${PAUSE / 1_000} s`)
        return false
      }))
    })
  }
})
