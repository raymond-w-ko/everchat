// A rate by key
// =============
// `makeRate(most, span)` gives the count of one rate of the host
// (docs/host.md, section 3, "Admission", 8), as a function of a key: the
// messages in for a chat (host.ts) and the new chats of a tenant (R11,
// newchat.ts).
//
// Each key has a fixed window of `span` ms that starts at its first count;
// past `most` in a window, `TooMany` with the whole seconds to the window's
// end, rounded up, and at least 1. The asked key's window is new, its count 1
// from now, when it has ended or when the clock is before its start (the
// clock stepped back; lead, ec-y11ev, 1). A window that has ended, or whose
// start is after now, leaves the map, so the map holds the keys of one `span`
// at most.

import { Clock, Effect, Schema } from "effect"

// A count past the rate of its key: the routes answer `429 too_many` with
// `retry-after: <seconds>`.
export class TooMany extends Schema.TaggedError<TooMany>()("TooMany", {
  seconds: Schema.Number
}) {}

// One window: its start, and what is counted in it.
interface Window {
  readonly start: number
  count: number
}

export const makeRate = (most: number, span: number): ((key: string) => Effect.Effect<void, TooMany>) => {
  // The windows by their keys, in the order of their start while the clock
  // does not step back; `latest` is the time of the last count.
  const windows = new Map<string, Window>()
  let latest = Number.NEGATIVE_INFINITY
  // Drops each window that has ended and each whose start is after `now`.
  // In the order of their start, a window that has neither means that no
  // later one has: the sweep stops there. After the clock stepped back, the
  // order may not hold, so it goes through all; what stays then starts at
  // or before `now`, in order, and the order holds again.
  const sweep = (now: number) => {
    const stepped = now < latest
    latest = now
    for (const [key, window] of windows) {
      const live = window.start <= now && now < window.start + span
      if (live && !stepped) break
      if (!live) windows.delete(key)
    }
  }
  return (key) =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const window = windows.get(key)
      let refused: TooMany | undefined
      if (window === undefined || now < window.start || now >= window.start + span) {
        // A new window, from now, at the map's end.
        windows.delete(key)
        windows.set(key, { start: now, count: 1 })
      } else if (window.count >= most) {
        refused = new TooMany({ seconds: Math.max(1, Math.ceil((window.start + span - now) / 1000)) })
      } else {
        window.count += 1
      }
      sweep(now)
      if (refused !== undefined) return yield* refused
    })
}
