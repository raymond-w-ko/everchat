// The rules of a wake-up's row (wake.ts), in memory: no store, no SQL. A
// store calls these rules inside its transition (`@everchat/sqlite/sql`),
// so what holds here holds on every store; the contract's suites keep one
// case of each member on each database, for the wiring.
//
// Three parts:
// - Fixed cases of each rule and of each check of an input.
// - The property: each row that a rule gives keeps the table's checks
//   (`faults`, the CHECKs of docs/schema.html, everchat_wake, until mark
//   9), and keeps what the make wrote, when the row it was given kept
//   them: from every row that those checks accepted, over a small set of
//   values of each column (not only the rows that today's callers make;
//   ec-11.4).
// - The comparison: the page's states of a wake-up (docs/wakeups.md,
//   sections 2 and 7, with the lead's rulings 2 to 4a of ec-muncvc and 1 to
//   4 of ec-w8sgt0), written as a model of the rows of a chat, and the rules
//   of wake.ts, agree after each step of `SEEDS` seeded sequences of
//   `STEPS` steps; after each step every rule, with inputs of the step's
//   own, gives a valid row (the property again, on the rows that the
//   sequences reach). The model was the oracle of the store's members over
//   SQL (it was packages/sqlite/tests/contract/store2.ts's comparison);
//   the planted faults that it found there: a `pend` that keeps the old
//   `due` when a fire waits and the given `due` is null (ec-muncvc).

import * as assert from "node:assert/strict"
import { test } from "node:test"
import { seeded } from "@everchat/sqlite/contract/harness"
import type { Ruled } from "./rules.ts"
import { type NewWake, type Wake, WAKE_FAILURES, WAKE_MISSED_MAX, WAKE_TEXT_MAX, type WakeEnd } from "./store.ts"
import { table } from "./tables.ts"
import { fire, full, makeFault, newWake, pend, pendFault, readFault, settle, stop, stopFault } from "./wake.ts"

const T0 = 1_800_000_000_000
const H = 3_600_000

const ROUTINE: NewWake = { text: "stand up", cron: "0 9 * * 1-5", zone: "Europe/Berlin", first: T0 }
const REMINDER: NewWake = { text: "call back", at: T0 + 10 * 60_000, zone: "Europe/Berlin", first: T0 + 10 * 60_000 }

// A row of the routine or the reminder, made at T0, with `over` written
// over it.
const row = (over: Partial<Wake> = {}, made: NewWake = ROUTINE): Wake => ({ ...newWake(made, 1, T0), ...over })

// The row of a rule's change; a refusal fails the case.
const changed = (ruled: Ruled<Wake>): Wake => {
  if (ruled._tag === "refused") assert.fail(`the rule refused: ${ruled.why}`)
  return ruled.row
}

// The row's rules (docs/schema.html, everchat_wake), on a row: the names of
// those that it breaks. The database holds the checks of one column (the
// counts, the list of whys); the rest are the rules' alone.
const faults = (wake: Wake): Array<string> => {
  const broken: Array<string> = []
  if (wake.missed < 0 || wake.fired < 0 || wake.failed < 0) broken.push("counts 0 or more")
  if (wake.why !== null && !["fired", "unwake", "person", "failed"].includes(wake.why)) broken.push("a why of the list")
  if ((wake.cron === null) === (wake.at === null)) broken.push("cron or at")
  if (wake.at !== null && wake.first !== wake.at) broken.push("first = at")
  if ((wake.turn === null) !== (wake.call === null)) broken.push("turn and call")
  if ((wake.stopped === null) !== (wake.why === null)) broken.push("stopped and why")
  if (wake.stopCall !== null && wake.why !== "unwake") broken.push("a stop's call only with unwake")
  if (wake.stopped !== null && (wake.due !== null || wake.pending !== null)) broken.push("a stopped row has nothing to fire")
  if (wake.pending !== null && wake.slot !== null && !(wake.pending > wake.slot)) broken.push("pending > slot")
  if (wake.lastTurn === null && !wake.settled) broken.push("last_turn or settled")
  if (wake.missed > WAKE_MISSED_MAX) broken.push("missed at most WAKE_MISSED_MAX")
  return broken
}

// What the make wrote, which no rule changes, with the row's id and its
// time of making: the fields whose column changes on no update (the
// description, `@everchat/core/tables`), but the chat.
const MADE = table("everchat_wake").columns
  .filter((c) => !c.changes && c.name !== "chat")
  .map((c) => (c.name === "n" ? "id" : c.name)) as ReadonlyArray<keyof Wake>
const made = (wake: Wake) => MADE.map((field) => wake[field])

// Fixed cases
// -----------

test("full: a chat at its limit of active rows or past it is full, under it is not; a limit of 0 is always full", () => {
  assert.deepEqual([full(19, 20), full(20, 20), full(21, 20), full(0, 0), full(0, 1)], [false, true, true, true, false])
})

test("newWake: the row as the make gives it: due = first, nothing fired, its end counted, active, the time of the make", () => {
  assert.deepEqual(newWake({ ...REMINDER, turn: 3, call: 4 }, 2, T0), {
    id: 2,
    text: "call back",
    cron: null,
    at: T0 + 600_000,
    zone: "Europe/Berlin",
    first: T0 + 600_000,
    turn: 3,
    call: 4,
    due: T0 + 600_000,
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
    created: T0,
    updated: T0
  })
})

test("makeFault: a text of 0 or 2,001 characters is refused, 1 and 2,000 pass; a first, an at, a turn or a call that is not a whole number is refused", () => {
  assert.equal(makeFault(ROUTINE, ""), "a wake-up's text is a text of 1 to 2000 characters, not 0")
  assert.equal(makeFault(ROUTINE, "x".repeat(WAKE_TEXT_MAX + 1)), "a wake-up's text is a text of 1 to 2000 characters, not 2001")
  assert.equal(makeFault(ROUTINE, "x"), null)
  assert.equal(makeFault(ROUTINE, "x".repeat(WAKE_TEXT_MAX)), null)
  assert.equal(makeFault({ ...ROUTINE, first: 2 ** 53 }, "x"), "a wake-up's first is a whole number, not 9007199254740992")
  assert.equal(makeFault({ ...REMINDER, at: 0.5 }, "x"), "a wake-up's at is a whole number, not 0.5")
  assert.equal(makeFault({ ...ROUTINE, turn: 1.5, call: 1 }, "x"), "a wake-up's turn is a whole number, not 1.5")
  assert.equal(makeFault({ ...ROUTINE, turn: 1, call: Number.NaN }, "x"), "a wake-up's call is a whole number, not NaN")
  assert.equal(makeFault({ ...ROUTINE, first: Number.MAX_SAFE_INTEGER }, "x"), null)
})

test("makeFault: a routine and a reminder pass; both, neither, a reminder whose first slot is not its time, a turn with no call and a call with no turn are refused; each make that passes gives a row that keeps the row's rules", () => {
  assert.deepEqual(MADE, ["id", "text", "cron", "at", "zone", "first", "turn", "call", "created"])
  const passes: ReadonlyArray<NewWake> = [ROUTINE, REMINDER, { ...ROUTINE, turn: 3, call: 4 }, { ...REMINDER, turn: null, call: null }]
  for (const one of passes) {
    assert.equal(makeFault(one, one.text), null)
    assert.deepEqual(faults(newWake(one, 1, T0)), [])
  }
  assert.equal(makeFault({ ...ROUTINE, at: T0 }, "x"), "a wake-up is a routine (cron) or a reminder (at), not both and not neither")
  assert.equal(makeFault({ ...ROUTINE, cron: null }, "x"), "a wake-up is a routine (cron) or a reminder (at), not both and not neither")
  assert.equal(makeFault({ ...REMINDER, first: T0 }, "x"), `a reminder's first slot is its time ${T0 + 600_000}, not ${T0}`)
  assert.equal(makeFault({ ...ROUTINE, turn: 3 }, "x"), "a wake-up names the turn and the call that made it, or neither")
  assert.equal(makeFault({ ...ROUTINE, call: 4 }, "x"), "a wake-up names the turn and the call that made it, or neither")
})

test("pendFault and readFault: a slot that is null, a fraction or past 2^53, a count that is null, below 0 or a fraction, and a next slot past 2^53 are refused; a null next slot passes", () => {
  assert.equal(pendFault({ pending: T0, missed: 0, due: null }), null)
  assert.equal(pendFault({ pending: T0, missed: 1001, due: T0 + H }), null)
  assert.equal(pendFault({ pending: null as unknown as number, missed: 0, due: null }), "a slot is a whole number, not null")
  assert.equal(pendFault({ pending: T0 + 0.5, missed: 0, due: null }), "a slot is a whole number, not 1800000000000.5")
  assert.equal(pendFault({ pending: 2 ** 53, missed: 0, due: null }), "a slot is a whole number, not 9007199254740992")
  assert.equal(pendFault({ pending: T0, missed: null as unknown as number, due: null }), "a count of missed slots is a whole number, not null")
  assert.equal(pendFault({ pending: T0, missed: -1, due: null }), "a count of missed slots is a whole number from 0, not -1")
  assert.equal(pendFault({ pending: T0, missed: 0.5, due: null }), "a count of missed slots is a whole number, not 0.5")
  assert.equal(pendFault({ pending: T0, missed: 0, due: 2 ** 53 }), "the next slot is a whole number, not 9007199254740992")
  assert.equal(readFault({ pending: T0, missed: 0 }), null)
  assert.equal(readFault({ pending: T0, missed: null as unknown as number }), "a count of missed slots is a whole number, not null")
  assert.equal(readFault({ pending: Number.POSITIVE_INFINITY, missed: 0 }), "a slot is a whole number, not Infinity")
})

test("stopFault: the person's stop with a call is refused; unwake with a call or none, and the person with none, pass; a call that is not whole is refused", () => {
  assert.equal(stopFault("person", 3), "the person's stop of a wake-up has no call")
  assert.equal(stopFault("person", null), null)
  assert.equal(stopFault("unwake", 3), null)
  assert.equal(stopFault("unwake", null), null)
  assert.equal(stopFault("unwake", 0.5), "the call of unwake is a whole number, not 0.5")
})

test("pend with no fire waiting: pending, missed and due as given, updated now; missed 0, 1, 999 and 1,000 as given, 1,001 kept at 1,000; due may be null", () => {
  const at = T0 + 5
  for (const [given, kept] of [[0, 0], [1, 1], [999, 999], [1000, 1000], [1001, 1000]] as const) {
    assert.deepEqual(changed(pend(row(), true, { pending: T0, missed: given, due: T0 + H }, at)), row({ pending: T0, missed: kept, due: T0 + H, updated: at }))
  }
  assert.deepEqual(changed(pend(row({}, REMINDER), true, { pending: T0 + 600_000, missed: 0, due: null }, at)), row({ pending: T0 + 600_000, due: null, updated: at }, REMINDER))
})

test("pend with a fire waiting: one fire still waits, pending the given slot, missed the old missed + 1 + the given count, at most 1,000, due as given (null too)", () => {
  const waits = row({ pending: T0, missed: 2, due: T0 + H })
  assert.deepEqual(changed(pend(waits, true, { pending: T0 + H, missed: 3, due: T0 + 2 * H }, T0 + H)), { ...waits, pending: T0 + H, missed: 6, due: T0 + 2 * H, updated: T0 + H })
  assert.deepEqual(changed(pend(waits, true, { pending: T0 + H, missed: 3, due: null }, T0 + H)).due, null)
  assert.equal(changed(pend({ ...waits, missed: 990 }, true, { pending: T0 + H, missed: 9, due: null }, T0 + H)).missed, 1000)
  assert.equal(changed(pend({ ...waits, missed: 990 }, true, { pending: T0 + H, missed: 10, due: null }, T0 + H)).missed, 1000)
  assert.equal(changed(pend({ ...waits, missed: 1000 }, true, { pending: T0 + H, missed: 0, due: null }, T0 + H)).missed, 1000)
})

test("pend refuses a slot at or before the waiting pending, at or before the row's slot, a stopped row, and a chat whose wake-ups are off", () => {
  const waits = row({ slot: T0 - H, pending: T0, missed: 0 })
  const refusals = [
    pend(waits, true, { pending: T0, missed: 0, due: null }, T0),
    pend(waits, true, { pending: T0 - 1, missed: 0, due: null }, T0),
    pend(row({ slot: T0 }), true, { pending: T0, missed: 0, due: null }, T0),
    pend(row({ slot: T0 }), true, { pending: T0 - H, missed: 0, due: null }, T0),
    pend(row({ stopped: T0, why: "person", due: null }), true, { pending: T0 + H, missed: 0, due: null }, T0),
    pend(row(), false, { pending: T0, missed: 0, due: null }, T0)
  ]
  assert.deepEqual(refusals.map((one) => one._tag), ["refused", "refused", "refused", "refused", "refused", "refused"])
  assert.equal(pend(waits, true, { pending: T0 + 1, missed: 0, due: null }, T0)._tag, "changed")
})

test("fire: the fire goes: slot the slot read, pending null, missed 0, fired + 1, lastTurn the turn, settled false, due kept, updated now", () => {
  const waits = row({ pending: T0, missed: 4, due: T0 + H, fired: 2 })
  assert.deepEqual(changed(fire(waits, 7, { pending: T0, missed: 4 }, T0 + 9)), {
    ...waits,
    slot: T0,
    pending: null,
    missed: 0,
    fired: 3,
    lastTurn: 7,
    settled: false,
    updated: T0 + 9
  })
})

test("fire with a newer slot written between the read and the fire: slot the slot read, the newer slot waits on, missed loses the read's missed + 1, not below 0; a count at 1,000 stays", () => {
  const newer = row({ pending: T0 + 2 * H, missed: 10, due: T0 + 3 * H })
  assert.deepEqual(changed(fire(newer, 1, { pending: T0, missed: 4 }, T0 + 2 * H)), {
    ...newer,
    slot: T0,
    missed: 5,
    fired: 1,
    lastTurn: 1,
    settled: false,
    updated: T0 + 2 * H
  })
  assert.equal(changed(fire({ ...newer, missed: 3 }, 1, { pending: T0, missed: 4 }, T0)).missed, 0)
  assert.equal(changed(fire({ ...newer, missed: 1000 }, 1, { pending: T0, missed: 4 }, T0)).missed, 1000)
})

test("fire of a reminder stops it, why fired, with nothing left to fire: also with a due that the firer gave, and with a newer pending (ruling 4a)", () => {
  const reminder = row({ pending: T0 + 600_000 }, REMINDER)
  const stopped = { slot: T0 + 600_000, pending: null, missed: 0, due: null, fired: 1, lastTurn: 1, settled: false, stopped: T0 + H, why: "fired" as const, updated: T0 + H }
  assert.deepEqual(changed(fire(reminder, 1, { pending: T0 + 600_000, missed: 0 }, T0 + H)), { ...reminder, ...stopped })
  assert.deepEqual(changed(fire({ ...reminder, due: T0 + 2 * H }, 1, { pending: T0 + 600_000, missed: 0 }, T0 + H)), { ...reminder, ...stopped })
  assert.deepEqual(changed(fire({ ...reminder, pending: T0 + 2 * H, missed: 3 }, 1, { pending: T0 + 600_000, missed: 0 }, T0 + H)), { ...reminder, ...stopped })
})

test("fire refuses a stopped row, a row whose end is not counted, a row with no fire waiting, a read of a slot newer than the waiting one, and a read at or before the row's slot", () => {
  const waits = row({ slot: T0 - H, pending: T0 })
  const refusals = [
    fire(row({ stopped: T0, why: "person" }), 1, { pending: T0, missed: 0 }, T0),
    fire({ ...waits, settled: false, lastTurn: 1 }, 2, { pending: T0, missed: 0 }, T0),
    fire(row(), 1, { pending: T0, missed: 0 }, T0),
    fire(waits, 1, { pending: T0 + 1, missed: 0 }, T0),
    fire(waits, 1, { pending: T0 - H, missed: 0 }, T0)
  ]
  assert.deepEqual(refusals, [
    { _tag: "refused", why: "the wake-up 1 stopped, and has no fire" },
    { _tag: "refused", why: "the wake-up 1's last fire is not settled" },
    { _tag: "refused", why: `the wake-up 1 has no fire of the slot ${T0} waiting` },
    { _tag: "refused", why: `the wake-up 1 has no fire of the slot ${T0 + 1} waiting` },
    { _tag: "refused", why: `the wake-up 1 has no fire of the slot ${T0 - H} waiting` }
  ])
})

test("settle: a done turn sets failed to 0, a failed one adds 1, a kept one keeps the count; each sets settled and updated", () => {
  const fired = row({ slot: T0, lastTurn: 4, settled: false, failed: 1, fired: 1 })
  const ends: Array<[WakeEnd, number]> = [["done", 0], ["failed", 2], ["kept", 1]]
  for (const [end, failed] of ends.filter(([end]) => end !== "failed")) {
    assert.deepEqual(changed(settle(fired, 4, end, T0 + 1)), { ...fired, failed, settled: true, updated: T0 + 1 })
  }
  assert.deepEqual(changed(settle({ ...fired, failed: 0 }, 4, "failed", T0 + 1)), { ...fired, failed: 1, settled: true, updated: T0 + 1 })
})

test(`settle: the failure that reaches WAKE_FAILURES (${WAKE_FAILURES}) stops an active row, why failed, now, with its waiting fire cleared; a row that stopped before keeps its first stopped and why`, () => {
  const fired = row({ slot: T0, pending: T0 + H, missed: 3, due: T0 + 2 * H, lastTurn: 4, settled: false, failed: WAKE_FAILURES - 1, fired: 1 })
  assert.deepEqual(changed(settle(fired, 4, "failed", T0 + H)), {
    ...fired,
    failed: WAKE_FAILURES,
    settled: true,
    due: null,
    pending: null,
    missed: 0,
    stopped: T0 + H,
    why: "failed",
    updated: T0 + H
  })
  const before = { ...fired, pending: null, due: null, missed: 0, stopped: T0 + 1, why: "person" as const }
  assert.deepEqual(changed(settle(before, 4, "failed", T0 + H)), { ...before, failed: WAKE_FAILURES, settled: true, updated: T0 + H })
  const reminder = row({ slot: T0 + 600_000, lastTurn: 4, settled: false, fired: 1, failed: 1, due: null, stopped: T0 + 600_000, why: "fired" }, REMINDER)
  assert.deepEqual(changed(settle(reminder, 4, "failed", T0 + H)), { ...reminder, failed: 2, settled: true, updated: T0 + H })
})

test("settle refuses another turn than the row's last, a second settle, and a row that never fired", () => {
  const fired = row({ slot: T0, lastTurn: 4, settled: false, fired: 1 })
  assert.deepEqual(
    [settle(fired, 3, "done", T0), settle({ ...fired, settled: true }, 4, "done", T0), settle(row(), 1, "done", T0)],
    [
      { _tag: "refused", why: "the wake-up 1's last turn is 4, not 3" },
      { _tag: "refused", why: "the wake-up 1's last turn is counted already" },
      { _tag: "refused", why: "the wake-up 1's last turn is null, not 1" }
    ]
  )
})

test("fire and settle refuse a count past 32 bits (the column is an int on MariaDB): the 2,147,483,647th fire and failure are kept, the next one is refused", () => {
  const waits = row({ slot: T0 - H, pending: T0 })
  assert.equal(changed(fire({ ...waits, fired: 2_147_483_646 }, 1, { pending: T0, missed: 0 }, T0)).fired, 2_147_483_647)
  assert.deepEqual(fire({ ...waits, fired: 2_147_483_647 }, 1, { pending: T0, missed: 0 }, T0), {
    _tag: "refused",
    why: "the wake-up 1's count of fires is a whole number from -2147483648 to 2147483647, not 2147483648"
  })
  const ended = row({ slot: T0, lastTurn: 4, settled: false, fired: 1, stopped: T0, why: "person" })
  assert.equal(changed(settle({ ...ended, failed: 2_147_483_646 }, 4, "failed", T0)).failed, 2_147_483_647)
  assert.deepEqual(settle({ ...ended, failed: 2_147_483_647 }, 4, "failed", T0), {
    _tag: "refused",
    why: "the wake-up 1's count of failures is a whole number from -2147483648 to 2147483647, not 2147483648"
  })
  assert.equal(changed(settle({ ...ended, failed: 2_147_483_647 }, 4, "kept", T0)).failed, 2_147_483_647)
})

test("stop: an active row stops now, why unwake with the call or person with none, with its waiting fire cleared; a stopped row is refused", () => {
  const waits = row({ slot: T0, pending: T0 + H, missed: 2, due: T0 + 2 * H })
  assert.deepEqual(changed(stop(waits, "unwake", 9, T0 + 3)), { ...waits, stopped: T0 + 3, why: "unwake", stopCall: 9, due: null, pending: null, missed: 0, updated: T0 + 3 })
  assert.deepEqual(changed(stop(waits, "person", null, T0 + 3)), { ...waits, stopped: T0 + 3, why: "person", stopCall: null, due: null, pending: null, missed: 0, updated: T0 + 3 })
  for (const why of ["fired", "unwake", "person", "failed"] as const) {
    assert.deepEqual(stop(row({ stopped: T0, why, due: null }), "person", null, T0 + 3), { _tag: "refused", why: "the wake-up 1 stopped already" })
  }
})

// The property from every row of mark 9
// --------------------------------------

// The checks of a wake-up at mark 9, which the rules hold now: `faults`
// but the bound of `missed` (`WAKE_MISSED_MAX`), which no check held:
//   check (missed >= 0), check (fired >= 0), check (failed >= 0),
//   check (why in ('fired', 'unwake', 'person', 'failed')),
//   check ((cron is null) <> (at is null)),
//   check (at is null or first = at),
//   check ((turn is null) = (call is null)),
//   check ((stopped is null) = (why is null)),
//   check (stop_call is null or (why is not null and why = 'unwake')),
//   check (stopped is null or (due is null and pending is null)),
//   check (pending is null or slot is null or pending > slot),
//   check (last_turn is not null or settled = 1)
// and the triggers no_move and no_new_make (`made`).
const oldFaults = (wake: Wake): Array<string> => faults(wake).filter((one) => one !== "missed at most WAKE_MISSED_MAX")

// Every row of the fields' values: the product of the lists, in order.
const product = (domain: { readonly [K in keyof Wake]?: ReadonlyArray<Wake[K]> }, base: Wake): Array<Wake> =>
  Object.entries(domain).reduce<Array<Wake>>(
    (rows, [field, values]) => rows.flatMap((one) => (values as ReadonlyArray<unknown>).map((value) => ({ ...one, [field]: value }))),
    [base]
  )

test("the property: from each row that the checks of mark 9 accepted (a routine or a reminder, made by a call or not, in each state), each rule gives a row that keeps them and what the make wrote, or refuses", () => {
  const starts = [ROUTINE, REMINDER, { ...ROUTINE, turn: 1, call: 2 }, { ...REMINDER, turn: 1, call: 2 }].flatMap((made) =>
    product({
      due: [null, T0 + H],
      slot: [null, T0 + 10],
      pending: [null, T0 + 5, T0 + 10, T0 + 20],
      missed: [0, WAKE_MISSED_MAX + 1],
      lastTurn: [null, 3],
      settled: [false, true],
      failed: [0, WAKE_FAILURES - 1],
      stopped: [null, T0 + 1],
      why: [null, "fired", "unwake", "person", "failed"],
      stopCall: [null, 4]
    }, newWake(made, 1, T0))
  ).filter((wake) => oldFaults(wake).length === 0)
  // For each of the 4 makes: 144 active rows (due 2, slot and pending 6,
  // missed 2, last turn and settled 3, failed 2) and 120 stopped ones (a
  // why and its stop's call 5, slot 2, missed 2, last turn and settled 3,
  // failed 2).
  assert.equal(starts.length, 1056)
  let moved = 0
  for (const before of starts) {
    const tries = [
      pend(before, true, { pending: T0 + 30, missed: 2, due: T0 + 2 * H }, T0 + 50),
      pend(before, true, { pending: T0 + 15, missed: 0, due: null }, T0 + 50),
      pend(before, false, { pending: T0 + 30, missed: 0, due: null }, T0 + 50),
      fire(before, 9, { pending: before.pending ?? T0 + 20, missed: 0 }, T0 + 50),
      fire(before, 9, { pending: T0 + 5, missed: 1 }, T0 + 50),
      settle(before, before.lastTurn ?? 3, "done", T0 + 50),
      settle(before, before.lastTurn ?? 3, "failed", T0 + 50),
      settle(before, before.lastTurn ?? 3, "kept", T0 + 50),
      stop(before, "unwake", 4, T0 + 50),
      stop(before, "person", null, T0 + 50)
    ]
    for (const ruled of tries) {
      if (ruled._tag === "refused") continue
      moved += 1
      assert.deepEqual(oldFaults(ruled.row), [], `${JSON.stringify(before)} gave ${JSON.stringify(ruled.row)}`)
      assert.deepEqual(made(ruled.row), made(before))
    }
  }
  assert.equal(moved, 3616)
})

// The model and the comparison
// ----------------------------

// The count of seeded sequences and their steps. In memory a sequence of
// 100 steps takes well under a millisecond, so the comparison runs many
// more seeds than a store could: enough that every kind of step of the
// list of reach comes in each run, with no seed chosen by hand.
const SEEDS = 2000
const STEPS = 100

type Row = { -readonly [K in keyof Wake]: Wake[K] }

// The model of one chat: its switch, the count of its turns, and the rows
// whose count of failures reached `WAKE_FAILURES` after they had stopped.
interface Modeled {
  on: boolean
  turns: number
  readonly stoppedFirst: Set<number>
  readonly rows: Array<Row>
}

const modelMake = (chat: Modeled, wake: { readonly text: string; readonly cron: string | null; readonly at: number | null; readonly first: number }, now: number): Wake => {
  const one: Row = {
    id: chat.rows.length + 1,
    text: wake.text,
    cron: wake.cron,
    at: wake.at,
    zone: "Europe/Berlin",
    first: wake.first,
    turn: null,
    call: null,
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
  }
  chat.rows.push(one)
  return { ...one }
}

// The table's row "its slot comes" and "another slot comes before it
// fires" (rulings 2): only an active row of a chat that is on, only a slot
// after `slot` and after the waiting `pending`.
const modelPend = (chat: Modeled, n: number, given: { readonly pending: number; readonly missed: number; readonly due: number | null }, now: number): boolean => {
  const one = chat.rows.find((wake) => wake.id === n)
  if (one === undefined || !chat.on || one.stopped !== null) return false
  if (one.slot !== null && given.pending <= one.slot) return false
  if (one.pending !== null && given.pending <= one.pending) return false
  one.missed = one.pending === null ? Math.min(given.missed, WAKE_MISSED_MAX) : Math.min(one.missed + 1 + given.missed, WAKE_MISSED_MAX)
  one.pending = given.pending
  one.due = given.due
  one.updated = now
  return true
}

// Ruling 3: the oldest waiting fire of the active rows whose end is
// counted, while the chat is on.
const modelPending = (chat: Modeled): Row | undefined =>
  chat.on
    ? chat.rows.filter((wake) => wake.stopped === null && wake.settled && wake.pending !== null).sort((x, y) => x.pending! - y.pending! || x.id - y.id)[0]
    : undefined

// The table's row "the source offers it" (rulings 4 and 4a).
const modelFire = (chat: Modeled, n: number, turn: number, read: { readonly pending: number; readonly missed: number }, now: number) => {
  const one = chat.rows.find((wake) => wake.id === n)!
  one.slot = read.pending
  one.fired += 1
  one.lastTurn = turn
  one.settled = false
  one.updated = now
  if (one.cron === null) {
    one.stopped = now
    one.why = "fired"
    one.due = null
    one.pending = null
    one.missed = 0
  } else if (one.pending === read.pending) {
    one.pending = null
    one.missed = 0
  } else if (one.missed < WAKE_MISSED_MAX) {
    one.missed = Math.max(one.missed - read.missed - 1, 0)
  }
}

// The table's rows of the end of `last_turn` (ruling 1 of ec-w8sgt0): only
// the row's last turn, not counted yet; the count by the end; at
// `WAKE_FAILURES`, an active row stops, with nothing left to fire. The
// switch is not read.
const modelSettle = (chat: Modeled, n: number, turn: number, end: WakeEnd, now: number) => {
  const one = chat.rows.find((wake) => wake.id === n)
  if (one === undefined || one.lastTurn !== turn || one.settled) return { settled: false, stopped: false }
  one.failed = end === "done" ? 0 : end === "failed" ? one.failed + 1 : one.failed
  one.settled = true
  one.updated = now
  if (one.failed >= WAKE_FAILURES && end === "failed") {
    if (one.stopped !== null) {
      chat.stoppedFirst.add(one.id)
      return { settled: true, stopped: false }
    }
    one.stopped = now
    one.why = "failed"
    one.due = null
    one.pending = null
    one.missed = 0
    return { settled: true, stopped: true }
  }
  return { settled: true, stopped: false }
}

// The table's row "active: unwake, or /wakeups stop" (ruling 3).
const modelStop = (chat: Modeled, n: number, why: "unwake" | "person", call: number | null, now: number): boolean => {
  const one = chat.rows.find((wake) => wake.id === n)
  if (one === undefined || one.stopped !== null) return false
  one.stopped = now
  one.why = why
  one.stopCall = call
  one.due = null
  one.pending = null
  one.missed = 0
  one.updated = now
  return true
}

// The rules' side of the comparison: the rows as a store keeps them, each
// changed only by a rule of wake.ts, as the store's members read a rule's
// answer (a refusal of `pend`, `settle` and `stop` is "nothing changed",
// one of `fire` fails the offer).
interface Kept {
  readonly rows: Array<Wake>
}
const apply = (chat: Kept, n: number, rule: (wake: Wake) => Ruled<Wake>): { readonly before: Wake; readonly ruled: Ruled<Wake> } | undefined => {
  const at = chat.rows.findIndex((wake) => wake.id === n)
  if (at < 0) return undefined
  const before = chat.rows[at]!
  const ruled = rule(before)
  if (ruled._tag === "changed") chat.rows[at] = ruled.row
  return { before, ruled }
}

// One sequence: its steps as text, the first disagreement or broken row,
// if any, and what it reached.
const compareSeed = (seed: number) => {
  const random = seeded(seed)
  const steps: Array<string> = []
  const seen = new Set<string>()
  const model: Modeled = { on: true, turns: 0, stoppedFirst: new Set(), rows: [] }
  const rules: Kept = { rows: [] }
  let now = T0
  // The slots a pend may give a row: before, at and after its slot, its
  // waiting pending and its due, and now.
  const slots = (one: Row | undefined) => {
    const bases = [one?.slot, one?.pending, one?.due, now].filter((base): base is number => base !== null && base !== undefined)
    return bases.flatMap((base) => [base - H, base - 1, base, base + 1, base + H])
  }
  const pendOf = (one: Row | undefined) => ({
    pending: random.pick(slots(one)),
    missed: random.pick([0, 1, 999, 1000, 1001]),
    due: random.pick([null, now + H, now + 2 * H, now - H])
  })
  const run = (): string | null => {
    for (let k = 0; k < STEPS; k++) {
      const kind = random.pick(["make", "pend", "pend", "pend", "fire", "fire", "fire", "settle", "settle", "stop", "switch", "clock"] as const)
      if (kind === "make" && model.rows.length < 4) {
        const routine = random.next() < 0.5
        const first = now + random.pick([-2 * H, -H, 0, H, 3 * H])
        const wake = { text: `${model.rows.length + 1}`, cron: routine ? "0 * * * *" : null, at: routine ? null : first, first }
        steps.push(`make(${JSON.stringify(wake)}) at ${now - T0}`)
        seen.add(routine ? "a routine made" : "a reminder made")
        const want = modelMake(model, wake, now)
        const got = newWake({ ...wake, zone: "Europe/Berlin" }, rules.rows.length + 1, now)
        rules.rows.push(got)
        if (JSON.stringify(got) !== JSON.stringify(want)) return `newWake gave ${JSON.stringify(got)}, the model ${JSON.stringify(want)}`
      } else if (kind === "pend" || kind === "make") {
        const n = 1 + Math.floor(random.next() * (model.rows.length + 1))
        const one = model.rows.find((wake) => wake.id === n)
        const given = pendOf(one)
        steps.push(`pend(${n}, ${JSON.stringify({ ...given, pending: given.pending - T0 })} from T0) at ${now - T0}`)
        const waited = one?.pending !== null && one?.pending !== undefined
        const got = apply(rules, n, (wake) => pend(wake, model.on, given, now))?.ruled._tag === "changed"
        const want = modelPend(model, n, given, now)
        if (got !== want) return `pend changed ${got}, the model ${want}`
        seen.add(want ? (waited ? "a slot taken while a fire waits" : "a slot taken") : "a slot refused")
        if (!model.on && one !== undefined && one.stopped === null) seen.add("a slot refused while off")
        if (want && one!.missed === WAKE_MISSED_MAX) seen.add("missed at the bound")
      } else if (kind === "fire") {
        // While off, the source reads none; a fire that it read before the
        // switch still comes (the rule does not read the switch).
        const read = modelPending(model)
        const late = model.rows.filter((wake) => wake.stopped === null && wake.settled && wake.pending !== null)
        if (read === undefined && (model.on || late.length === 0 || random.next() < 0.5)) {
          if (!model.on && late.length > 0) seen.add("a fire waits while off")
          continue
        }
        const given = read ?? random.pick(late)
        const handed = { pending: given.pending!, missed: given.missed }
        if (read === undefined) seen.add("a fire while off")
        steps.push(`the source read ${given.id} ${JSON.stringify({ ...handed, pending: handed.pending - T0 })} from T0`)
        if (random.next() < 0.5) {
          const between = pendOf(given)
          steps.push(`between the read and the fire, pend(${given.id}, ${JSON.stringify({ ...between, pending: between.pending - T0 })} from T0)`)
          const got = apply(rules, given.id, (wake) => pend(wake, model.on, between, now))?.ruled._tag === "changed"
          const want = modelPend(model, given.id, between, now)
          if (got !== want) return `pend changed ${got}, the model ${want}`
          if (want) seen.add("a newer slot between the read and the fire")
        }
        model.turns += 1
        steps.push(`fire(${given.id}, turn ${model.turns}) at ${now - T0}`)
        const got = apply(rules, given.id, (wake) => fire(wake, model.turns, handed, now))
        if (got?.ruled._tag !== "changed") return `fire refused: ${got?.ruled._tag === "refused" ? got.ruled.why : "no row"}`
        seen.add(given.cron === null ? "a reminder fired" : given.pending === handed.pending ? "a fire went" : "a fire went, a newer one waits")
        modelFire(model, given.id, model.turns, handed, now)
      } else if (kind === "settle") {
        // Mostly a row that fired, with its last turn; else another turn,
        // or a row that is not there. A row settled already is a second
        // settle.
        const fired = model.rows.filter((wake) => wake.lastTurn !== null)
        const one = fired.length === 0 || random.next() < 0.1 ? undefined : random.pick(fired)
        const n = one?.id ?? 1 + Math.floor(random.next() * (model.rows.length + 1))
        const turn = one !== undefined && random.next() < 0.8 ? one.lastTurn! : 1 + Math.floor(random.next() * (model.turns + 1))
        const end = random.pick(["done", "failed", "failed", "failed", "kept"] as const)
        const was = model.rows.find((wake) => wake.id === n)
        const before = was === undefined ? undefined : { ...was }
        steps.push(`settle(${n}, ${turn}, ${end}) at ${now - T0}`)
        const moved = apply(rules, n, (wake) => settle(wake, turn, end, now))
        // The store's answer is whether the rule changed the row; whether
        // it stopped the row is the model's own, for the kinds reached, and
        // the rows' comparison after the step holds the stop.
        const got = moved?.ruled._tag === "changed"
        const want = modelSettle(model, n, turn, end, now)
        if (got !== want.settled) return `settle counted ${got}, the model ${want.settled}`
        if (!want.settled) {
          seen.add(before !== undefined && before.lastTurn === turn && before.settled ? "a second settle refused" : "a settle refused")
        } else {
          seen.add(`an end counted: ${end}`)
          if (want.stopped) seen.add(before!.pending !== null ? "a stop at two failures, a fire waiting" : "a stop at two failures")
          if (before!.stopped !== null) seen.add(model.stoppedFirst.has(n) ? "two failures of a stopped row, its why kept" : "an end of a stopped row counted")
          if (!model.on) seen.add("an end counted while off")
        }
      } else if (kind === "stop") {
        // Half the time a row whose end is not counted (a stop between a
        // fire and its settle), else any number.
        const open = model.rows.filter((wake) => !wake.settled && wake.stopped === null)
        const n = open.length > 0 && random.next() < 0.5 ? random.pick(open).id : 1 + Math.floor(random.next() * (model.rows.length + 1))
        const why = random.pick(["unwake", "person"] as const)
        const call = why === "unwake" && random.next() < 0.7 ? 1 + Math.floor(random.next() * 9) : null
        const was = model.rows.find((wake) => wake.id === n)
        const waited = was !== undefined && was.pending !== null
        steps.push(`stop(${n}, ${why}, ${call}) at ${now - T0}`)
        const got = apply(rules, n, (wake) => stop(wake, why, call, now))?.ruled._tag === "changed"
        const want = modelStop(model, n, why, call, now)
        if (got !== want) return `stop changed ${got}, the model ${want}`
        seen.add(want ? `a stop by ${why}${call === null ? "" : " with its call"}${waited ? ", a fire waiting" : ""}` : "a stop refused")
      } else if (kind === "switch") {
        const on = random.pick([true, false])
        steps.push(`switch(${on})`)
        seen.add(model.on === on ? "a switch to the value it had" : on ? "on" : "off")
        model.on = on
      } else {
        const by = random.pick([-2 * H, -1, 1, H, 3 * H])
        now += by
        seen.add(by < 0 ? "the clock back" : "the clock on")
        steps.push(`the clock moves to ${now - T0} from T0`)
      }
      // The rows agree, and each keeps the table's checks.
      for (const [k, one] of rules.rows.entries()) {
        const want = model.rows[k]
        if (JSON.stringify(one) !== JSON.stringify(want)) return `row ${one.id}: the rules gave ${JSON.stringify(one)}, the model ${JSON.stringify(want)}`
        const broken = faults(one)
        if (broken.length > 0) return `row ${one.id} breaks: ${broken.join(", ")}`
        if (one.failed >= WAKE_FAILURES && (one.stopped === null || (one.why !== "failed" && !model.stoppedFirst.has(one.id)))) {
          return `row ${one.id} has ${one.failed} failures, stopped ${one.stopped}, why ${one.why}`
        }
        if (one.failed >= WAKE_FAILURES) seen.add(one.why === "failed" ? "a row stopped by two failures" : "a row at two failures that stopped before")
      }
      // The property, on each row that the sequence reached: every rule,
      // with inputs of this step, gives a row that keeps the checks and
      // what the make wrote.
      for (const one of rules.rows) {
        const given = pendOf(one)
        const tries = [
          pend(one, true, given, now),
          one.pending === null ? undefined : fire(one, model.turns + 1, { pending: one.pending, missed: random.pick([0, one.missed, 1000]) }, now),
          settle(one, one.lastTurn ?? 0, random.pick(["done", "failed", "kept"] as const), now),
          stop(one, "unwake", 3, now),
          stop(one, "person", null, now)
        ]
        for (const ruled of tries) {
          if (ruled === undefined || ruled._tag === "refused") continue
          const broken = faults(ruled.row)
          if (broken.length > 0) return `a rule on row ${one.id} gave ${JSON.stringify(ruled.row)}, which breaks: ${broken.join(", ")}`
          if (JSON.stringify(made(ruled.row)) !== JSON.stringify(made(one))) return `a rule on row ${one.id} changed what the make wrote`
        }
      }
    }
    return null
  }
  return { steps, disagreement: run(), seen }
}

test(`the comparison: the page's states of a wake-up (a model) and the rules of wake.ts agree after each step of ${SEEDS} seeded sequences of ${STEPS} steps: the rows, and the answers of pend, fire, settle and stop; each row keeps the table's checks, two failures are a stop, and every rule on every row reached gives a valid row`, () => {
  const reached = new Set<string>()
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { disagreement, seen, steps } = compareSeed(seed)
    for (const one of seen) reached.add(one)
    assert.equal(disagreement, null, `seed ${seed}, its ${steps.length} steps:\n${steps.join("\n")}`)
  }
  // The sequences reach each kind of step and each branch of the table.
  assert.deepEqual([...reached].sort(), [
    "a fire waits while off",
    "a fire went",
    "a fire went, a newer one waits",
    "a fire while off",
    "a newer slot between the read and the fire",
    "a reminder fired",
    "a reminder made",
    "a routine made",
    "a row at two failures that stopped before",
    "a row stopped by two failures",
    "a second settle refused",
    "a settle refused",
    "a slot refused",
    "a slot refused while off",
    "a slot taken",
    "a slot taken while a fire waits",
    "a stop at two failures",
    "a stop at two failures, a fire waiting",
    "a stop by person",
    "a stop by person, a fire waiting",
    "a stop by unwake",
    "a stop by unwake with its call",
    "a stop by unwake with its call, a fire waiting",
    "a stop by unwake, a fire waiting",
    "a stop refused",
    "a switch to the value it had",
    "an end counted while off",
    "an end counted: done",
    "an end counted: failed",
    "an end counted: kept",
    "an end of a stopped row counted",
    "missed at the bound",
    "off",
    "on",
    "the clock back",
    "the clock on",
    "two failures of a stopped row, its why kept"
  ])
})
