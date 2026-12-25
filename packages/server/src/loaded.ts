// The loaded chat
// ===============
// The load of a chat, its listener, its timer and its unload (docs/host.md,
// section 2, "Load", "Work, and the 6 minutes", "Unload", "Load again", and
// the last paragraph of "The give"; lead, ec-jyjxm). It is the tenant
// boundary of the host's writes: the chat is found by `Chats.store` with the
// channel's tenant and UUID, both, and a chat that is not the tenant's is
// `NoChat`, with nothing of it read or written.
//
// `makeLoader(options)` gives one loader for a host, over the `Chats` in the
// context and a scope of its own, a child of the caller's: `load(channel)`,
// `unload(channel)`, the count of loaded chats, and `end`. The caller holds
// the channel's lock around `load` and `unload`; the timer takes it itself.
//
// Load (steps 1 to 3 of the page):
//
// - The bound first: a place of `loaded`, taken in the same step as its
//   check, or `LoadedFull` before any read or write (no launch row). Then a
//   hold of the channel (the loaded chat's, from its load to its unload).
// - The loaded chat's scope, a child of the loader's scope, never of the
//   fiber that loads: a request's end never closes it.
// - `Chats.store` with a new run tag (the launch row), in that scope; then
//   the stack over that store, built in that scope.
// - The listener: it subscribes to the turn loop, reads the chat's `seq`,
//   sets `last` (the channel's `listen`), reads the events after `last` in
//   pages and gives each. Then it runs in the loaded chat's scope: a live
//   numbered event at or below `last` is dropped; `last` plus one is given;
//   a higher one shows a loss of the hub, so the events after `last` up to
//   it are read from the store and given first. A piece goes by
//   `givePiece`, unless the fit drops it.
// - The publication, its last step: the listener's fiber (in the loaded
//   chat's scope) and the timer's (in the loader's) start, then one step
//   sets `channel.loaded` and puts the chat in the loader's list.
//
// A load that fails or is stopped at any step before its publication closes
// what it made, as an unload does, before it returns ("a deadline asks; the
// work's end frees"): after `NoChat` and `LaunchLive` no launch row of this
// host, no hold and no place are left. The errors of `Chats.store` pass
// typed; a failure of the stack is `StackFailed`.
//
// The publication is the load's point of no return (lead, ec-mhmpr, B). A
// load that published is a loaded chat, whole: its listener runs,
// `channel.loaded` is set, its timer runs, and its hold and its place are the
// loaded chat's. The publication is one step that no interruption splits. An
// interruption that comes in it or after it is given to the caller and does
// not undo the load: the next load of the channel gives the same loaded chat
// with no second launch row, and the timer unloads it `unload` ms after the
// last work. To undo a whole load at a late interruption would cost an
// unload's calls of the store under an interruption, and the state is safe
// and bounded (the bound of loaded chats, the timer).
//
// An event that cannot be given (`EntryTooLarge`, in any read or live): the
// channel's `cannotGive`, one line of Effect's log with the event's number,
// its type and its size in bytes (no text of it), and the read goes on after
// it. A store's fault in the listener's read after a loss is the same for the
// events that it could not read, but that a store which was not reached ends
// the clients as `busy` (`reasonOf`), here and in the read of an unload.
//
// The timer: a fiber of the loader's scope (not of the loaded chat's, which
// it closes). It sleeps until `unload` ms after the last work (the later of
// `Turns.worked` and `Memory.worked`), takes the channel's lock, and unloads
// when neither is busy and the last work is `unload` ms old or more; else it
// sleeps again. An unload by another path ends it.
//
// A loop that stopped (docs/host.md, section 2). A turn whose read or write
// of the store fails stops the chat's turn loop (`Turns.stopped`): its row
// stays running, and the loop takes no message more. The timer's fiber waits
// for that too: it takes the channel's lock, unloads the chat, and loads it
// again by itself, so the turn goes on with no new message. `recover` is the
// same for a caller that saw a fault of the store under the lock (a message
// in): the unload, then the load again.
//
// One fiber of the loader's scope for a channel (`follow`), with a hold of
// its own, sleeps, takes the lock and loads, for the limit `lock` at the
// most, until the chat is loaded. `NoChat` ends it, and so does a message
// that has the chat (`takeOver`); a message's load that failed does not.
//
// Rule A: what costs money is bounded, whatever the path. Three places hold
// it, and each path of a chat goes through them:
//
// - The send. Every request to a model, a turn's or a compaction's, passes
//   the ask service's `BeforeSend`, which `load` gives to the chat's stack.
//   It waits until the load is published, so a load that fails has sent
//   nothing. With a paid loss in the chat's count it waits for the count's
//   pause too, so that a load for a message pays no sooner than one of the
//   loader's own; the message, once it is in the log, ends that wait. At
//   the end of the tries only such a message ends it, however long it takes:
//   a load that has none when the lock is free is unloaded, so it keeps no
//   place. Then it notes in the load's tally that a request is out.
// - The write. `noted` is the store that the stack gets: a commit with the
//   result (a turn's step, a compaction's node) takes the note back, and one
//   with a turn's end begins the tally again. A commit that accepts a
//   message ends the chat's count: all of it begins again.
// - The end of a try. `release` ends every load, one that failed too, and
//   puts its tally into the chat's count (`settle`), which gives the pause
//   before the next try: `first` ms, twice as long after each try in a row
//   that wrote nothing, `most` ms at the most, with no end, whatever the
//   fault: such a try costs nothing. A try that sent a request and lost its
//   result is a paid loss: from the `losses`-th in a row on, the pause is
//   `long` ms, and a try that lost nothing never makes it shorter. And
//   `spent` tries of one turn that sent a request end it, also
//   when each wrote a step: one line of Effect's log, and the chat's next
//   message loads it. A message that was refused, in a load that did
//   nothing, changes no count.
//
// The store says what is accepted, not the answer to a write: a commit that
// was reported as failed may have passed. So a count has the number of the
// chat's newest message as it began (`mark`), and each load of a chat with a
// count first asks the store for a person's message after it. One that is
// there was accepted: the count ends, as above. After a message's write that
// failed (`unsure`), such a load comes soon (a `check`), with the pauses of
// `first` to `most` ms until the store answers, also in the long pause and at
// the end of the tries. When it finds no such message, it ends there, before
// the chat's stack is built: no request, no event, and its place is free. It
// takes the chat as any load does, and its launch's row waits for the lock of
// the chat's row, so it reads only after a write of the lost connection has
// ended.
//
// Rule B, the host's start (`resume`). A turn that the end of the last
// process cut (a deploy, a crash) still runs in the store. `resume` gives
// each chat with such a turn (`Chats.running`) a fiber as above, which first
// waits for one of the start's places (`placeOfStart`), those with the fewest
// crashes first. They always make progress, and never crowd out others:
//
// - The start's places are half of `loaded`, and only the start's chats
//   count against them. A chat keeps its place while its turn runs and while
//   it waits for another try, so a load that failed stays under the limit.
//   `AT_ONCE` of these loads run at one time.
// - A place is free again when the chat is unloaded, which comes `SOON` ms
//   after its last work, not `unload` ms; when a message has the chat (from
//   then on it is a chat as any other); and at the end of its tries.
// - A chat that failed `TURN` times in a row, or that has the long pause,
//   gives its place back and waits at the queue's end after its pause: so
//   chats that cannot load do not keep the others waiting.
//
// What bounds a turn that ends the process each time: a crash leaves the
// chat's launch open, which the next load closes as `crash`; a turn with
// `crashes` of them since it began is not loaded here, with one line of
// Effect's log, and goes on with the chat's next message.
//
// Unload (steps 1 to 3 of the page), one piece of work that no interruption
// splits: close the loaded chat's scope (the launch row ends, the listener
// stops); read the events after the lowest `given` of the clients that
// joined, in pages, and give them (none joined: no read); clear
// `channel.loaded`, let go of the hold, give the place back. On a channel
// with no loaded chat it does nothing.
//
// The loader's end (its scope closes, or `end`; lead, ec-mhmpr, A). The
// loader knows each load under way, from the step that takes its place to
// the step that publishes it or gives its place back. The end, in this
// order: it refuses new loads (the defect "the loader has ended"); it asks
// each load under way to stop, as a deadline does: the steps of a load that
// wait (`Chats.store`, the stack's build, the read of `seq`, the read after
// `last`) are interrupted, and the load fails with the same defect, closing
// what it made in its caller's fiber, under the lock that its caller holds;
// it waits until no load is under way (a part of a step that an interruption
// cannot stop keeps it waiting: the end has no deadline); then it reads the
// list of the loaded chats, unloads each under its channel's lock (a load
// that passed its last check of the end when the end began has published,
// and is among them), and closes its scope. The end takes no lock of a load
// under way, closes none of its scopes and ends none of its launch rows. It
// is one piece of work that an interruption does not split; it runs one
// time, and each call, also at one time, returns only when it is whole: no
// place is taken and the loader holds no channel.

import { Cause, Clock, Context, Deferred, Effect, Exit, Fiber, Layer, Option, PubSub, Schema, Scope, Semaphore } from "effect"
import { BeforeSend } from "@everchat/core/ask"
import { Memory } from "@everchat/core/memory"
import { Chats, type Event, type LaunchLive, type NoChat, type Running, type Store, StoreError, unreached } from "@everchat/core/store"
import { Turns } from "@everchat/core/turn"
import type { Channel, Registry } from "./channel.ts"
import { type Entry, EntryTooLarge, fit, page, type PageLimits, type TurnEvent } from "./fit.ts"
import type { Limits } from "./limits.ts"

// What a message in needs of a loaded chat.
export interface LoadedChat {
  readonly runTag: string
  readonly store: typeof Store.Service
  readonly turns: typeof Turns.Service
  readonly memory: typeof Memory.Service
}

// What a load records in its launch row; the loader adds a new run tag.
export interface LaunchFields {
  readonly pid: number
  readonly host: string
  readonly cwd: string
  readonly version: string
}

// A chat's name: its tenant's UUID and its own, in lower case.
export interface ChatName {
  readonly tenant: string
  readonly chat: string
}

export interface LoaderOptions {
  // The stack of one loaded chat over its store.
  readonly stack: (store: typeof Store.Service, chat: ChatName) => Layer.Layer<Turns | Memory, unknown>
  readonly launch: LaunchFields
  readonly limits: Limits
  readonly registry: Registry<LoadedChat>
  // The pauses and the counts of a load again; `AGAIN` when not given.
  readonly again?: Partial<Again> | undefined
}

// A load past `loaded`: the route answers `503 busy` with `retry-after: 5`.
export class LoadedFull extends Schema.TaggedError<LoadedFull>()("LoadedFull", {
  loaded: Schema.Number
}) {}

// The stack of a chat failed to build.
export class StackFailed extends Schema.TaggedError<StackFailed>()("StackFailed", {
  cause: Schema.Defect()
}) {}

export type LoadError = LoadedFull | NoChat | LaunchLive | StoreError | StackFailed

export interface Loader {
  // Loads the chat of `channel` for a message, under its lock (the
  // caller's); a loaded chat is given as it is. From then on the chat is the
  // message's: no more the start's, and no fiber loads it again.
  readonly load: (channel: Channel<LoadedChat>) => Effect.Effect<LoadedChat, LoadError>
  // Unloads it, under its lock (the caller's); nothing when it is not loaded.
  readonly unload: (channel: Channel<LoadedChat>) => Effect.Effect<void>
  // Unloads it after a message was refused for a fault of the store, under
  // its lock (the caller's),
  // and loads it again by itself (the head comment); nothing when it is not
  // loaded.
  readonly recover: (channel: Channel<LoadedChat>) => Effect.Effect<void>
  // Loads the chats whose turn the last process left (the head comment); it
  // ends when each is in the start's queue.
  readonly resume: Effect.Effect<void>
  // The places of `loaded` taken: the loaded chats and the loads under way.
  readonly loaded: () => number
  // Unloads each loaded chat, each under its channel's lock, and ends the
  // loader: a load after it is a defect.
  readonly end: Effect.Effect<void>
}

// The load again by itself (the head comment), in ms: the first pause, the
// longest one, and the one after `losses` paid losses in a row; how many
// tries of one turn may send a request; and the crashes that a turn may
// have for the host's start to load its chat.
export const AGAIN = { first: 1_000, most: 30_000, long: 600_000, losses: 5, spent: 20, crashes: 5 }
export type Again = typeof AGAIN

// The host's start: how many of its loads run at one time, after how many
// tries in a row a chat goes to the end of the start's queue, and how long
// after its last work a chat that the start loaded is unloaded, in ms.
const AT_ONCE = 4
const TURN = 5
const SOON = 2_000

// What one load of a chat did: whether it wrote a message in (`accepted`),
// whether it sent a request to a model since the last end of a turn, whether
// it lost what it sent (nothing was written since), whether it wrote a
// result, and whether a turn ended.
interface Tally {
  accepted: boolean
  sent: boolean
  lost: boolean
  wrote: boolean
  ended: boolean
}
const tally = (): Tally => ({ accepted: false, sent: false, lost: false, wrote: false, ended: false })

// What is behind a chat over its loads: the tries in a row with nothing
// written, the paid losses in a row, the tries that sent a request since a
// turn's end or an accepted message, and the pause before the next try, with
// the time of its end; the number of the chat's newest message as the count
// began (null: no load has read it yet), and whether a message's write failed
// since, which the store has not answered for (the head comment).
interface Count {
  readonly tries: number
  readonly lost: number
  readonly spent: number
  readonly pause: number
  readonly until: number
  readonly mark: number | null
  readonly unsure: boolean
}
const NONE: Count = { tries: 0, lost: 0, spent: 0, pause: 0, until: 0, mark: null, unsure: false }

// What a load is for: a message, another try, or only the store's answer to
// a write that failed.
type Purpose = "message" | "again" | "check"

// A `check` found no message that was accepted.
class NothingNew extends Schema.TaggedError<NothingNew>()("NothingNew", {}) {}

type Read = (after: number, limit: number) => Effect.Effect<ReadonlyArray<Event>, StoreError>

// The one line of the log for an event that cannot be given: its number,
// its type and its size, and no text of it.
const tooLarge = (channel: Channel<LoadedChat>, fault: EntryTooLarge, limits: PageLimits) =>
  Effect.andThen(
    Effect.logWarning(`event ${fault.n} (${fault.type}) is ${fault.bytes} bytes, over the limit entry of ${limits.entry}: it is not given`),
    channel.cannotGive(fault.n)
  )

// Why a client ends for events that the store did not give: `busy` when the
// store was not reached, so that the client soon connects again, else
// `internal`.
const reasonOf = (fault: StoreError) => (unreached(fault) ? "busy" : "internal")

// Reads the events after `after` with `read`, a page at a time, up to the
// number `upTo` (or to the store's end), and gives each. An event that
// cannot be given: the events before it are given, then `tooLarge`, and the
// read goes on after it.
const readOn = (channel: Channel<LoadedChat>, read: Read, after: number, upTo: number | null, limits: PageLimits) =>
  Effect.gen(function*() {
    let at = after
    let large: EntryTooLarge | null = null
    while (upTo === null || at < upTo) {
      if (large !== null && large.n === at + 1) {
        yield* tooLarge(channel, large, limits)
        at = large.n
        large = null
        continue
      }
      const bound = large !== null ? large.n - 1 : upTo
      const capped: Read = bound === null
        ? read
        : (from, limit) => (bound - from < 1 ? Effect.succeed([]) : read(from, Math.min(limit, bound - from)))
      const got = yield* page(capped, at, limits).pipe(Effect.catchTag("EntryTooLarge", (fault) => Effect.succeed(fault)))
      if (got instanceof EntryTooLarge) {
        large = got
        continue
      }
      for (const entry of got.entries) yield* channel.give(entry)
      if (large !== null) {
        // The store gave nothing before the event that is too large: no
        // event is between, so it is next.
        if (got.last === at) {
          yield* tooLarge(channel, large, limits)
          at = large.n
          large = null
        } else {
          at = got.last
        }
        continue
      }
      at = got.last
      if (got.end) return
    }
  })

// One loaded chat, as the loader holds it.
interface Held {
  readonly channel: Channel<LoadedChat>
  readonly scope: Scope.Closeable
  store: typeof Store.Service | undefined
  chat: LoadedChat | undefined
  timer: Fiber.Fiber<void> | undefined
  // A load under way: from its place to its publication or its release.
  underWay: boolean
  readonly tally: Tally
  // The number of the chat's newest message, as this load found it, or the
  // last one that it accepted; null until its memory is there.
  mark: number | null
  // Whether a message's write failed in it.
  unsure: boolean
  // Done once this load wrote a message in.
  readonly accepted: Deferred.Deferred<void>
}

// Why a load ends.
type Why = "done" | "fault" | "refused"

// A fiber that loads a chat again, and the scope of its hold.
interface Work {
  readonly scope: Scope.Closeable
  fiber: Fiber.Fiber<void> | undefined
}

export const makeLoader = (options: LoaderOptions): Effect.Effect<Loader, never, Chats | Scope.Scope> =>
  Effect.gen(function*() {
    const chats = yield* Chats
    const { limits, registry } = options
    const again: Again = { ...AGAIN, ...options.again }
    const own = yield* Scope.fork(yield* Effect.scope, "sequential")
    const loads = new Map<Channel<LoadedChat>, Held>()
    // The channels that a fiber loads again. It changes only under the
    // channel's lock.
    const working = new Map<Channel<LoadedChat>, Work>()
    // What is behind each chat, by its name: a chat at the end of its tries
    // keeps its count when nobody holds its channel, until its next message.
    const counts = new Map<string, Count>()
    const nameOf = (channel: Channel<LoadedChat>) => JSON.stringify([channel.tenant, channel.uuid])
    const forget = (channel: Channel<LoadedChat>) => counts.delete(nameOf(channel))
    // The end of a chat's tries: only an accepted message lets it go on.
    const atEnd = (channel: Channel<LoadedChat>) => (counts.get(nameOf(channel)) ?? NONE).spent >= again.spent
    // The start's chats that have one of its places, and those that wait for
    // one, in their order.
    const room = Math.max(1, Math.floor(limits.loaded / 2))
    const starts = new Set<Channel<LoadedChat>>()
    let queue: Array<{ readonly channel: Channel<LoadedChat>; readonly go: Deferred.Deferred<void> }> = []
    let places = 0
    let ended = false
    // The loads under way, and the waits of the end for none.
    let underWay = 0
    let drainers: Array<Deferred.Deferred<void>> = []
    const finished = () => {
      underWay -= 1
      if (underWay > 0) return
      const waiting = drainers
      drainers = []
      for (const drainer of waiting) Deferred.doneUnsafe(drainer, Exit.void)
    }
    // Until no load is under way.
    const drained: Effect.Effect<void> = Effect.suspend(() => {
      if (underWay === 0) return Effect.void
      const drainer = Deferred.makeUnsafe<void>()
      drainers.push(drainer)
      return Effect.andThen(Deferred.await(drainer), drained)
    })
    // The end's ask: done when the end begins.
    const ending = Deferred.makeUnsafe<void>()
    const endedError = () => new Error("the loader has ended")

    // A step of a load that waits, which the end can stop: it runs in a
    // child fiber, and when the end asks (or the caller is interrupted), the
    // step is interrupted and waited for; at the end's ask the load then
    // fails with the defect "the loader has ended". A part of the step that
    // an interruption cannot stop keeps the end waiting.
    const stoppable = <A, E>(restore: <X, Y, Z>(effect: Effect.Effect<X, Y, Z>) => Effect.Effect<X, Y, Z>, step: Effect.Effect<A, E>) =>
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(Effect.interruptible(step))
        const first = yield* Effect.exit(restore(Effect.raceFirst(
          Effect.interruptible(Fiber.await(fiber)),
          Effect.interruptible(Effect.as(Deferred.await(ending), null))
        )))
        const done = Exit.isSuccess(first) && first.value !== null
        if (!done) yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber)
        if (Exit.isFailure(first)) return yield* Effect.failCause(first.cause)
        if (!done) return yield* Effect.die(endedError())
        return yield* exit
      })

    // The unload's read (Unload, step 2), and a stopped load's.
    const readAtUnload = (channel: Channel<LoadedChat>, store: typeof Store.Service) =>
      Effect.gen(function*() {
        const lowest = yield* channel.lowestGiven
        if (lowest === null) return
        yield* readOn(channel, (after, limit) => store.eventsAfter(after, limit), lowest, null, limits).pipe(
          Effect.catchTag("StoreError", (fault) =>
            Effect.gen(function*() {
              // The clients that joined may miss events: each ends.
              yield* Effect.logWarning(`the read of an unload failed in the store's ${fault.op}: the clients that joined end`)
              for (const client of channel.clients) {
                if (client.joined) yield* channel.removeClient(client, reasonOf(fault))
              }
            }))
        )
      })

    // Rule A: every try of a chat, also a load that failed, ends here, and
    // its tally goes into the chat's count (the head comment).
    const settle = (channel: Channel<LoadedChat>, did: Tally, mark: number | null) =>
      Effect.gen(function*() {
        const past = counts.get(nameOf(channel)) ?? NONE
        const moved = did.wrote || did.ended
        const tries = (moved ? 0 : past.tries) + 1
        const lost = (moved ? 0 : past.lost) + (did.lost ? 1 : 0)
        const spent = (did.ended ? 0 : past.spent) + (did.sent ? 1 : 0)
        const pause = did.lost && lost >= again.losses ? again.long : Math.min(again.first * 2 ** (tries - 1), again.most)
        const until = (yield* Clock.currentTimeMillis) + pause
        // The rest of a long pause stays.
        const kept = lost >= again.losses && past.until > until ? { pause: past.pause, until: past.until } : { pause, until }
        counts.set(nameOf(channel), { tries, lost, spent, ...kept, mark: past.mark ?? mark, unsure: past.unsure })
        if (did.sent && spent === again.spent) {
          yield* Effect.logError(`a chat sent requests to the model in ${spent} tries that its store then cut: it is not loaded again before its next message`)
        } else if (did.lost && lost === again.losses) {
          yield* Effect.logWarning(`a chat lost the results of ${lost} requests to the model in a row, as its store failed: from now on it is tried again only every ${Math.round(again.long / 1_000)} s, or at its next message`)
        }
      })

    // Rule B: the start's places go to its chats in the order of its queue.
    const admit = () => {
      while (starts.size < room && queue.length > 0) {
        const next = queue.shift()!
        starts.add(next.channel)
        Deferred.doneUnsafe(next.go, Exit.void)
      }
    }
    // The chat is no more the start's: its place is free.
    const leaveStart = (channel: Channel<LoadedChat>) => {
      starts.delete(channel)
      queue = queue.filter((one) => one.channel !== channel)
      admit()
    }
    // Waits for a place of the start, at the end of its queue.
    const placeOfStart = (channel: Channel<LoadedChat>) =>
      Effect.suspend(() => {
        const go = Deferred.makeUnsafe<void>()
        queue.push({ channel, go })
        admit()
        return Deferred.await(go)
      })

    // Closes what a load made, as an unload does: the scope (the launch row
    // ends), the read, `channel.loaded`, the hold, the place. Not
    // interruptible: its caller runs it so. `why`: no fault (`done`), a fault,
    // or a message that was refused (a `check` that did nothing is as that).
    const release = (held: Held, exit: Exit.Exit<unknown, unknown>, why: Why) =>
      Effect.gen(function*() {
        if (held.timer !== undefined) yield* Fiber.interrupt(held.timer)
        yield* Scope.close(held.scope, exit)
        if (held.store !== undefined) yield* readAtUnload(held.channel, held.store)
        if (held.chat !== undefined && held.channel.loaded === held.chat) held.channel.loaded = undefined
        const did = held.tally
        const idle = !did.accepted && !did.sent && !did.wrote && !did.ended
        if (!ended && (why === "fault" || (why === "refused" && !idle))) yield* settle(held.channel, did, held.mark)
        const count = counts.get(nameOf(held.channel))
        if (held.unsure && count !== undefined) counts.set(nameOf(held.channel), { ...count, unsure: true })
        yield* registry.letGo(held.channel)
        places -= 1
        if (held.underWay) {
          held.underWay = false
          finished()
        }
      })

    // The unload of `held`, one piece of work. `timer`: the timer of `held`
    // runs it, so it is not interrupted.
    const unloadHeld = (held: Held, timer: boolean, why: Why) =>
      Effect.uninterruptible(Effect.suspend(() => {
        if (loads.get(held.channel) !== held) return Effect.void
        loads.delete(held.channel)
        if (timer) held.timer = undefined
        return release(held, Exit.void, why)
      }))

    // An unload with no fault behind it: nothing of the chat is left to go
    // on with.
    const finish = (held: Held, timer: boolean) =>
      Effect.andThen(unloadHeld(held, timer, "done"), Effect.sync(() => {
        forget(held.channel)
        leaveStart(held.channel)
      }))

    // How long a loaded chat may rest: a chat that the start loaded, and that
    // no message took over, gives its place back soon.
    const rest = (channel: Channel<LoadedChat>) => (starts.has(channel) ? SOON : limits.unload)

    // The last work of a loaded chat: the later of the two.
    const worked = (chat: LoadedChat) =>
      Effect.zipWith(chat.turns.worked, chat.memory.worked, (a, b) => Math.max(a, b))
    const busy = (chat: LoadedChat) =>
      Effect.zipWith(chat.turns.busy, chat.memory.busy, (a, b) => a || b)

    // Whether the turn loop has stopped for a fault, with no wait: a race
    // starts its first effect first, and a stop that came is there at once.
    const halted = (chat: LoadedChat) => Effect.raceFirst(Effect.as(chat.turns.stopped, true), Effect.succeed(false))

    // The timer of `held` (above).
    const timer = (held: Held, chat: LoadedChat): Effect.Effect<void> =>
      Effect.gen(function*() {
        while (true) {
          const at = (yield* worked(chat)) + rest(held.channel)
          const now = yield* Clock.currentTimeMillis
          if (now < at && !(yield* Effect.raceFirst(Effect.as(chat.turns.stopped, true), Effect.as(Effect.sleep(at - now), false)))) continue
          const done = yield* Semaphore.withPermit(
            held.channel.lock,
            Effect.gen(function*() {
              if (loads.get(held.channel) !== held) return true
              // The stop first: a loop that stopped, also before this timer
              // began, is at rest, but its turn is not finished.
              if (yield* halted(chat)) {
                yield* recoverHeld(held, true, "fault")
                return true
              }
              if (yield* busy(chat)) return false
              if ((yield* Clock.currentTimeMillis) - (yield* worked(chat)) < rest(held.channel)) return false
              yield* finish(held, true)
              return true
            })
          )
          if (done) return
        }
      })

    // The unload after a fault, and the fiber that loads the chat again.
    const recoverHeld = (held: Held, timer: boolean, why: Why) =>
      Effect.uninterruptible(Effect.suspend(() => {
        if (loads.get(held.channel) !== held) return Effect.void
        return ended ? unloadHeld(held, timer, why) : follow(held.channel, unloadHeld(held, timer, why), false)
      }))

    // Forks the fiber that loads the chat of `channel` again, after `first`;
    // `start`: it waits for a place of the start before its first try. Its
    // hold comes before, so that the channel stays the registry's. It is of a
    // scope, not of the fiber: the fiber can be cut before its first step.
    const follow = (channel: Channel<LoadedChat>, first: Effect.Effect<void>, start: boolean) =>
      Effect.uninterruptible(Effect.gen(function*() {
        const work: Work = { scope: yield* Scope.fork(own, "sequential"), fiber: undefined }
        yield* Scope.provide(work.scope)(registry.held(channel.tenant, channel.uuid))
        yield* first
        working.set(channel, work)
        work.fiber = yield* Effect.forkIn(Effect.andThen(loadAgain(channel, start), Scope.close(work.scope, Exit.void)), own)
      }))

    // A message has the chat now: it is not the start's, and the fiber that
    // would load it again (which sleeps, or waits for a place or for the lock
    // that the caller holds) ends.
    const takeOver = (channel: Channel<LoadedChat>) =>
      Effect.gen(function*() {
        leaveStart(channel)
        const work = working.get(channel)
        if (work === undefined) return
        working.delete(channel)
        if (work.fiber !== undefined) yield* Fiber.interrupt(work.fiber)
        yield* Scope.close(work.scope, Exit.void)
      })

    // One try of a load again, under the channel's lock: whether it was the
    // last. Then the fiber is no more at work for the channel, and a chat
    // that is not loaded is left to its next message.
    const tryAgain = (channel: Channel<LoadedChat>, purpose: "again" | "check"): Effect.Effect<boolean> =>
      Effect.gen(function*() {
        if (ended || channel.loaded !== undefined) return true
        // The end of its tries, which `settle` said.
        if (purpose === "again" && atEnd(channel)) return true
        const exit = yield* Effect.exit(Effect.timeoutOption(load(channel, purpose), limits.lock))
        if (ended || channel.loaded !== undefined) return true
        const error = Exit.isSuccess(exit) ? null : Option.getOrNull(Cause.findErrorOption(exit.cause))
        // A full host refused the load before it began: no release counted it.
        if (error !== null && error._tag === "LoadedFull" && purpose === "again") yield* settle(channel, tally(), null)
        if (error === null || error._tag !== "NoChat") return false
        forget(channel)
        return true
      }).pipe(Effect.tap((last) =>
        Effect.sync(() => {
          if (!last) return
          working.delete(channel)
          if (channel.loaded === undefined) leaveStart(channel)
        })
      ))

    // Loads the chat of `channel` again until it is loaded (the head comment).
    const atOnce = yield* Semaphore.make(AT_ONCE)
    const loadAgain = (channel: Channel<LoadedChat>, start: boolean): Effect.Effect<void> =>
      Effect.gen(function*() {
        let queues = start
        let checks = 0
        while (true) {
          // With no count, a message was refused before any try: the first
          // pause; the start's first try comes at once.
          const count = counts.get(nameOf(channel)) ?? { ...NONE, until: (yield* Clock.currentTimeMillis) + (start ? 0 : again.first) }
          const end = count.spent >= again.spent
          if (count.unsure) {
            // A check, if the next try does not come before it.
            const wait = Math.min(again.first * 2 ** checks, again.most)
            if (end || (yield* Clock.currentTimeMillis) + wait < count.until) {
              checks += 1
              yield* Effect.sleep(wait)
              if (yield* Semaphore.withPermit(channel.lock, tryAgain(channel, "check"))) return
              continue
            }
          }
          if (!end) {
            if (starts.has(channel) && (count.pause >= again.long || (count.tries > 0 && count.tries % TURN === 0))) {
              leaveStart(channel)
              queues = true
            }
            yield* Effect.sleep(Math.max(0, count.until - (yield* Clock.currentTimeMillis)))
          }
          if (queues) yield* placeOfStart(channel)
          queues = false
          const one = Semaphore.withPermit(channel.lock, tryAgain(channel, "again"))
          if (yield* starts.has(channel) ? Semaphore.withPermit(atOnce, one) : one) return
        }
      })

    // The host's start (the head comment).
    const resume = Effect.gen(function*() {
      let rows: ReadonlyArray<Running> | null = null
      for (let tries = 1; rows === null; tries++) {
        const read = yield* Effect.result(chats.running())
        if (read._tag === "Success") rows = read.success
        else if (unreached(read.failure)) yield* Effect.sleep(Math.min(again.first * 2 ** (tries - 1), again.most))
        else {
          return yield* Effect.logError(`the turns that the last process left could not be read (the store's ${read.failure.op}): each goes on with its chat's next message`)
        }
      }
      const [left, often] = [rows.filter((row) => row.crashes < again.crashes), rows.filter((row) => row.crashes >= again.crashes)]
      if (often.length > 0) {
        yield* Effect.logError(`${often.length} of the chats ${often.length === 1 ? "has" : "have"} a turn that ran in ${again.crashes} crashes or more: not loaded before ${often.length === 1 ? "its" : "their"} next message`)
      }
      yield* Effect.forEach(left.sort((a, b) => a.crashes - b.crashes), (row) =>
        Effect.scoped(Effect.flatMap(registry.held(row.tenant, row.chat), (channel) =>
          Semaphore.withPermit(channel.lock, Effect.suspend(() =>
            // A message loaded it, or its loop stopped since.
            ended || channel.loaded !== undefined || working.has(channel) ? Effect.void : follow(channel, Effect.void, true)
          )))), { concurrency: "unbounded", discard: true })
    })

    // The listener's live part: each event of the subscription (above).
    const listen = (held: Held, events: PubSub.Subscription<TurnEvent>, read: Read): Effect.Effect<never> =>
      Effect.forever(Effect.gen(function*() {
        const { channel } = held
        const event = yield* PubSub.take(events)
        if (!("n" in event)) {
          const fitted = fit(event, limits.entry)
          if (fitted._tag === "Entry") yield* channel.givePiece(fitted)
          return
        }
        const last = channel.last ?? 0
        if (event.n <= last) return
        if (event.n > last + 1) {
          // A loss of the hub: the events between come from the store.
          yield* readOn(channel, read, last, event.n - 1, limits).pipe(
            Effect.catchTag("StoreError", (fault) =>
              Effect.andThen(
                Effect.logWarning(`the read after a loss, up to event ${event.n - 1}, failed in the store's ${fault.op}`),
                channel.cannotGive(event.n - 1, reasonOf(fault))
              ))
          )
        }
        const fitted = fit(event, limits.entry)
        if (fitted._tag === "EntryTooLarge") yield* tooLarge(channel, fitted, limits)
        else yield* channel.give(fitted as Entry)
      }))

    // The store of a loaded chat, whose `commit` notes in the tally that a
    // request's result was written (a turn's step; a compaction's node, whose
    // change has no event), that a turn ended, or that a message is in the
    // log, which ends the count.
    const noted = (store: typeof Store.Service, held: Held): typeof Store.Service => {
      const accept = (last: number) => {
        held.mark = last
        held.tally.accepted = true
        forget(held.channel)
        Deferred.doneUnsafe(held.accepted, Exit.void)
      }
      return {
        ...store,
        commit: (change) =>
          Effect.tap(Effect.tapCause(store.commit(change), () =>
            Effect.sync(() => {
              if (change.event !== null && change.event._tag === "accepted") held.unsure = true
            })), (committed) =>
            Effect.sync(() => {
              const did = held.tally
              if (change.event !== null && change.event._tag === "accepted") accept(committed.messages.at(-1)!.i)
              const then = change.event !== null && change.event._tag === "logged" ? change.event.then : []
              const result = change.event === null ? change.nodes.length > 0 : then.some((one) => one._tag === "addTurnItem" && one.kind === "turn")
              if (did.lost && result) {
                did.wrote = true
                did.lost = false
              }
              if (then.some((one) => one._tag === "endTurn")) Object.assign(did, { ...tally(), ended: true })
            }))
      }
    }

    // The load's question to the store, for a chat with a count: a person's
    // message after its mark was accepted, whatever its write's answer was,
    // and ends the count. A `check` ends here when there is none.
    const ask = (channel: Channel<LoadedChat>, store: typeof Store.Service, purpose: Purpose) =>
      Effect.gen(function*() {
        const count = counts.get(nameOf(channel))
        if (count === undefined) return
        const newer = count.mark === null ? [] : yield* store.messagesAfter(count.mark, ["user"])
        if (newer.length > 0) {
          forget(channel)
          return
        }
        counts.set(nameOf(channel), { ...count, unsure: false })
        if (purpose === "check") yield* new NothingNew()
      })

    // A load, for its `purpose`.
    const load = (channel: Channel<LoadedChat>, purpose: Purpose): Effect.Effect<LoadedChat, LoadError | NothingNew> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function*() {
          if (ended) return yield* Effect.die(endedError())
          const found = loads.get(channel)
          if (found !== undefined && found.chat !== undefined) {
            if (purpose === "message") yield* takeOver(channel)
            return found.chat
          }
          // The bound: the check and the place in one step.
          if (places >= limits.loaded) return yield* new LoadedFull({ loaded: limits.loaded })
          places += 1
          underWay += 1
          const holding = yield* registry.hold(channel.tenant, channel.uuid)
          if (holding !== channel) {
            yield* registry.letGo(holding)
            places -= 1
            finished()
            return yield* Effect.die(new Error("the channel to load is not the registry's channel of its chat"))
          }
          const held: Held = { channel, scope: yield* Scope.fork(own, "sequential"), store: undefined, chat: undefined, timer: undefined, underWay: true, tally: tally(), mark: null, unsure: false, accepted: Deferred.makeUnsafe<void>() }
          // Each request of the chat to a model passes here, just before the
          // wire: it waits until the load is published, and, with a paid loss
          // in the count, until the count's pause has passed or a message is
          // in the log (at the end of the tries, only the latter); then it is
          // noted.
          const published = Deferred.makeUnsafe<void>()
          const beforeSend = Effect.gen(function*() {
            yield* Deferred.await(published)
            if (atEnd(channel)) {
              // The unload waits for the lock, so for the message that this
              // load came for. It ends this wait, if no message did.
              yield* Effect.forkIn(Semaphore.withPermit(channel.lock, Effect.suspend(() => (atEnd(channel) ? recoverHeld(held, false, "refused") : Effect.void))), own)
              yield* Deferred.await(held.accepted)
            } else {
              const { lost, until } = counts.get(nameOf(channel)) ?? NONE
              const left = until - (yield* Clock.currentTimeMillis)
              if (left > 0 && lost > 0) yield* Effect.raceFirst(Deferred.await(held.accepted), Effect.sleep(left))
            }
            held.tally.sent = true
            held.tally.lost = true
          })
          const steps = Effect.gen(function*() {
            const runTag = crypto.randomUUID()
            held.store = yield* stoppable(restore, Scope.provide(held.scope)(chats.store(channel.tenant, channel.uuid, { ...options.launch, runTag })))
            const store = held.store
            yield* stoppable(restore, ask(channel, store, purpose))
            const context = yield* stoppable(restore, Effect.provideService(Layer.buildWithScope(options.stack(noted(store, held), { tenant: channel.tenant, chat: channel.uuid }), held.scope), BeforeSend, beforeSend)).pipe(
              Effect.mapError((cause) => new StackFailed({ cause }))
            )
            const chat: LoadedChat = { runTag, store, turns: Context.get(context, Turns), memory: Context.get(context, Memory) }
            held.mark = (yield* chat.memory.state).count - 1
            const count = counts.get(nameOf(channel))
            if (count !== undefined && count.mark === null) counts.set(nameOf(channel), { ...count, mark: held.mark })
            // The listener: subscribe first, then `seq`, then `last`.
            const events = yield* Scope.provide(held.scope)(chat.turns.subscribe)
            const seq = (yield* stoppable(restore, store.chat)).seq
            const last = yield* channel.listen(seq)
            const read: Read = (after, limit) => store.eventsAfter(after, limit)
            yield* stoppable(restore, readOn(channel, read, last, null, limits))
            // The last check of the end. Past it the load publishes.
            if (ended) return yield* Effect.die(endedError())
            // The publication (the head comment): the listener and the timer
            // first, in scopes that are not the caller's, then one step that
            // makes the load a loaded chat. No end and no interruption can
            // come between its parts.
            yield* Effect.forkIn(listen(held, events, read), held.scope)
            held.timer = yield* Effect.forkIn(timer(held, chat), own)
            yield* Effect.sync(() => {
              held.chat = chat
              channel.loaded = chat
              loads.set(channel, held)
              held.underWay = false
              finished()
              Deferred.doneUnsafe(published, Exit.void)
            })
            if (purpose === "message") yield* takeOver(channel)
            return chat
          })
          return yield* steps.pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : release(held, exit, purpose === "again" ? "fault" : "refused"))))
        })
      )

    const unload = (channel: Channel<LoadedChat>) =>
      Effect.suspend(() => {
        const held = loads.get(channel)
        return held === undefined ? Effect.void : finish(held, false)
      })

    const recover = (channel: Channel<LoadedChat>) =>
      Effect.suspend(() => {
        const held = loads.get(channel)
        return held === undefined ? Effect.void : recoverHeld(held, false, "refused")
      })

    // The end (the head comment): once, and each call waits until it is whole.
    let whole: Deferred.Deferred<void> | undefined
    const end = Effect.uninterruptible(Effect.suspend(() => {
      if (whole !== undefined) return Deferred.await(whole)
      const done = Deferred.makeUnsafe<void>()
      whole = done
      return Effect.gen(function*() {
        ended = true
        Deferred.doneUnsafe(ending, Exit.void)
        yield* drained
        for (const held of [...loads.values()]) {
          yield* Semaphore.withPermit(held.channel.lock, finish(held, false))
        }
        yield* Scope.close(own, Exit.void)
      }).pipe(Effect.ensuring(Deferred.done(done, Exit.void)))
    }))
    yield* Effect.addFinalizer(() => end)

    return { load: (channel) => Effect.catchTag(load(channel, "message"), "NothingNew", Effect.die), unload, recover, resume, loaded: () => places, end }
  })
