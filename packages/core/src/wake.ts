// Wake-ups
// ========
// The rules of a wake-up's row (docs/wakeups.md, sections 2 and 7; the
// lead's rulings 2 to 4a of ec-muncvc and 1 to 4 of ec-w8sgt0), as pure
// functions (`rules.ts` says what a rule is): its make, a slot that comes
// (`pend`), the fire that a source offers (`fire`), the count of a wake
// turn's end (`settle`), and a stop (`stop`). The store reads the row by its
// key under the chat's lock, calls the rule, and writes the columns that
// changed. A rule gives the whole row after the change, and each row that a
// rule gives keeps the table's checks when the row it was given kept them
// (`wake.test.ts`, the property).

import { changed, firstFault, numberFault, refused, type Ruled } from "./rules.ts"
import {
  type NewWake,
  type Wake,
  WAKE_FAILURES,
  WAKE_MISSED_MAX,
  WAKE_TEXT_MAX,
  type WakeEnd,
  type WakePend,
  type WakeRead,
  type WakeStop
} from "./store.ts"

// Why a make is refused before the transaction: a text of 1 to
// `WAKE_TEXT_MAX` characters (as the store keeps it, well formed); a
// routine (`cron`) or a reminder (`at`), not both and not neither; a
// reminder's first slot is its time; the turn and the call that made it,
// both or neither; and its times and ids whole numbers. Or null. The rules
// of the make's row, which no check of the database holds (docs/schema.html,
// everchat_wake).
export const makeFault = (wake: NewWake, text: string): string | null => {
  const cron = wake.cron ?? null
  const at = wake.at ?? null
  return text.length < 1 || text.length > WAKE_TEXT_MAX
    ? `a wake-up's text is a text of 1 to ${WAKE_TEXT_MAX} characters, not ${text.length}`
    : firstFault([
      numberFault("a wake-up's first", wake.first, "whole"),
      numberFault("a wake-up's at", wake.at, "whole"),
      numberFault("a wake-up's turn", wake.turn, "whole"),
      numberFault("a wake-up's call", wake.call, "whole")
    ]) ?? ((cron === null) === (at === null)
      ? "a wake-up is a routine (cron) or a reminder (at), not both and not neither"
      : at !== null && wake.first !== at
      ? `a reminder's first slot is its time ${at}, not ${wake.first}`
      : ((wake.turn ?? null) === null) !== ((wake.call ?? null) === null)
      ? "a wake-up names the turn and the call that made it, or neither"
      : null)
}

// Whether a chat with `active` active rows is full for a make of the limit
// `limit` (`makeWake`): at the limit or past it, so a limit of 0 is always
// full. The make then writes nothing.
export const full = (active: number, limit: number): boolean => active >= limit

// A new row `n`, made at `now`: what the make gives (its text, zone and
// cron as the store keeps them), `due` its first slot, nothing fired, its
// end counted (`settled`).
export const newWake = (wake: NewWake, n: number, now: number): Wake => ({
  id: n,
  text: wake.text,
  cron: wake.cron ?? null,
  at: wake.at ?? null,
  zone: wake.zone,
  first: wake.first,
  turn: wake.turn ?? null,
  call: wake.call ?? null,
  due: wake.first,
  slot: null,
  pending: null,
  missed: 0,
  fired: 0,
  lastTurn: null,
  settled: true,
  failed: 0,
  stopped: null,
  why: null,
  stopCall: null,
  created: now,
  updated: now
})

// Why a slot or a count of missed slots, given as the field `name`, is
// refused: a slot is a whole number, a count one from 0; neither may be
// left out (null).
const slotFault = (name: string, value: number) => (value === null || value === undefined ? `${name} is a whole number, not ${value}` : numberFault(name, value, "whole"))
const countFault = (name: string, value: number) =>
  slotFault(name, value) ?? (value < 0 ? `${name} is a whole number from 0, not ${value}` : null)

// Why a firer's write is refused before the transaction: its slots whole
// numbers (`due` may be null), its count one from 0; or null.
export const pendFault = (pend: WakePend): string | null =>
  firstFault([slotFault("a slot", pend.pending), countFault("a count of missed slots", pend.missed), numberFault("the next slot", pend.due, "whole")])

// Why a source's read is refused before the fire's transaction, as
// `pendFault`.
export const readFault = (read: WakeRead): string | null => firstFault([slotFault("a slot", read.pending), countFault("a count of missed slots", read.missed)])

// A slot came (the firer). Only an active row of a chat whose wake-ups are
// on (`on`) changes, and only for a slot after its `slot` and after its
// waiting `pending`: else it is refused, and the store gives false. With no
// fire waiting, the row takes `pending`, `missed` (at most
// `WAKE_MISSED_MAX`) and `due`. With a fire waiting, one fire still waits:
// `pending` moves to the given slot, `missed` becomes the old `missed` + 1 +
// the given count, at most `WAKE_MISSED_MAX`, and `due` is as given.
export const pend = (wake: Wake, on: boolean, given: WakePend, now: number): Ruled<Wake> =>
  !on
    ? refused(`the chat's wake-ups are off`)
    : wake.stopped !== null
    ? refused(`the wake-up ${wake.id} stopped`)
    : wake.slot !== null && given.pending <= wake.slot
    ? refused(`the slot ${given.pending} is not after the wake-up ${wake.id}'s slot ${wake.slot}`)
    : wake.pending !== null && given.pending <= wake.pending
    ? refused(`the slot ${given.pending} is not after the wake-up ${wake.id}'s waiting slot ${wake.pending}`)
    : changed({
      ...wake,
      missed: Math.min(wake.pending === null ? given.missed : wake.missed + 1 + given.missed, WAKE_MISSED_MAX),
      pending: given.pending,
      due: given.due,
      updated: now
    })

// The fire of the slot that a source read (`read`, from `pendingWake`),
// which started the turn `turn`: `slot` becomes `read.pending`, `fired`
// grows by 1, `lastTurn` is `turn`, and its end is not counted (`settled`
// false). When `pending` is still `read.pending`, the fire goes (`pending`
// null, `missed` 0); when the firer wrote a newer slot since, that one
// waits on, and `missed` loses `read.missed` + 1, not below 0 (a count at
// `WAKE_MISSED_MAX` stays). A reminder stops, why `fired`, with nothing
// left to fire (lead, ec-muncvc, ruling 4a). Refused for a row that is not
// active, not settled, with no fire waiting, whose waiting fire is not
// `read`'s or newer, or a `read.pending` not after its `slot`, and for a
// count of fires past 32 bits (the column is an `int` on MariaDB:
// `numberFault`). The chat's switch is not read: a fire that the source
// read before the switch went off still comes.
export const fire = (wake: Wake, turn: number, read: WakeRead, now: number): Ruled<Wake> => {
  if (wake.stopped !== null) return refused(`the wake-up ${wake.id} stopped, and has no fire`)
  if (!wake.settled) return refused(`the wake-up ${wake.id}'s last fire is not settled`)
  if (wake.pending === null || wake.pending < read.pending || (wake.slot !== null && read.pending <= wake.slot)) {
    return refused(`the wake-up ${wake.id} has no fire of the slot ${read.pending} waiting`)
  }
  const count = numberFault(`the wake-up ${wake.id}'s count of fires`, wake.fired + 1, "int32")
  if (count !== null) return refused(count)
  const fired = { ...wake, slot: read.pending, fired: wake.fired + 1, lastTurn: turn, settled: false, updated: now }
  return changed(
    wake.cron === null
      ? { ...fired, pending: null, missed: 0, due: null, stopped: now, why: "fired" as const }
      : wake.pending === read.pending
      ? { ...fired, pending: null, missed: 0 }
      : wake.missed >= WAKE_MISSED_MAX
      ? fired
      : { ...fired, missed: Math.max(wake.missed - read.missed - 1, 0) }
  )
}

// The count of the end of the turn `turn`, the row's last fire (`WakeEnd`;
// docs/wakeups.md, section 7): only a row whose `lastTurn` is `turn` and
// whose end is not counted, else refused (a late or a second settle).
// `failed` as `end` says (`done` 0, `failed` + 1, `kept` as it was), and
// `settled` true. When `failed` reaches `WAKE_FAILURES` with `end` failed,
// an active row stops, why `failed`, with nothing left to fire; a row that
// stopped already keeps its first `stopped` and `why`. A count of failures
// past 32 bits is refused (`numberFault`, as `fire`'s). The chat's switch
// is not read: off stops fires, not the count (lead, ec-hvsq7, M13).
export const settle = (wake: Wake, turn: number, end: WakeEnd, now: number): Ruled<Wake> => {
  if (wake.lastTurn !== turn) return refused(`the wake-up ${wake.id}'s last turn is ${wake.lastTurn}, not ${turn}`)
  if (wake.settled) return refused(`the wake-up ${wake.id}'s last turn is counted already`)
  const failed = end === "done" ? 0 : end === "failed" ? wake.failed + 1 : wake.failed
  const count = numberFault(`the wake-up ${wake.id}'s count of failures`, failed, "int32")
  if (count !== null) return refused(count)
  const counted = { ...wake, failed, settled: true, updated: now }
  return changed(
    wake.stopped === null && end === "failed" && failed >= WAKE_FAILURES
      ? { ...counted, due: null, pending: null, missed: 0, why: "failed" as const, stopped: now }
      : counted
  )
}

// Why a stop is refused before the transaction: only `unwake` has a call;
// or null. A stop that is neither `unwake` nor the person's is a defect of
// the caller, which the store makes a defect.
export const stopFault = (why: WakeStop, call: number | null): string | null =>
  why === "person" && call !== null ? "the person's stop of a wake-up has no call" : numberFault("the call of unwake", call, "whole")

// The stop of an active row by the model (`unwake`, with its call) or the
// person: `stopped` now, `why`, `stopCall` the call, and nothing left to
// fire. A row that is not active is refused, and the store gives false.
export const stop = (wake: Wake, why: WakeStop, call: number | null, now: number): Ruled<Wake> =>
  wake.stopped !== null
    ? refused(`the wake-up ${wake.id} stopped already`)
    : changed({ ...wake, stopped: now, why, stopCall: call, due: null, pending: null, missed: 0, updated: now })
