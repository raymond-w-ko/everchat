// The rules of the rows that change (rules.ts), in memory: no store, no
// SQL. A store calls these rules inside its transition
// (`@everchat/sqlite/sql`), so what holds here holds on every store; the
// contract's suites keep one case of each member on each database, for
// the wiring. Each rule has its fixed cases; and the property: from each
// row that the checks of mark 9 accepted (`product` over a small set of
// values of each column, kept by the old checks, written out below as
// they were), each rule gives a row that keeps the row's rules, or
// refuses. Not only the rows that today's callers make: a row of any
// other shape that the database once took must not become one that it
// refused (ec-11.2: a pending approval with a who, which expired with it).
// The database holds none of these rules (docs/schema.html, section 1):
// - a turn and a call: `running` exactly while `ended` is null; a call's
//   program has the vendor's id and its function's call none
//   (`newCallFault`); a turn's ceiling, both or neither (`ceilingFault`);
// - an approval: `pending` exactly while not answered, `ended` exactly for
//   `done`, `failed` and `cut`, no who for `expired`, the status in the
//   table's order, the answer and the message kept once set;
// - each row: a rule changes only the columns that change of the table's
//   description (`@everchat/core/tables`), so it keeps its chat, its key,
//   and what its insert wrote (the call of an approval, a turn's ceiling);
// - an event: its last page at its first or after (`eventFault`).

import * as assert from "node:assert/strict"
import { test } from "node:test"
import {
  answer,
  answerFault,
  type CallRow,
  ceilingFault,
  endApproval,
  endCall,
  endTurn,
  eventFault,
  expire,
  INT32_MAX,
  INT32_MIN,
  newApproval,
  newCallFault,
  numberFault,
  pendCall,
  resumeFault,
  type Ruled,
  type TurnState,
  setPgid,
  startApproval,
  switchWakeups,
  tellApproval,
  waitedOut,
  waitFault
} from "./rules.ts"
import { ANSWER_MAX, type Approval, ApprovalStatus, type NewEvent, WAIT, WHO_MAX } from "./store.ts"
import { table, type TableName } from "./tables.ts"

const T0 = 1_800_000_000_000

// The row of a rule's change; a refusal fails the case.
const changed = <Row>(ruled: Ruled<Row>): Row => {
  if (ruled._tag === "refused") assert.fail(`the rule refused: ${ruled.why}`)
  return ruled.row
}

// The fields of a row of `name` whose column changes on no update (the
// description's columns that do not change, but the chat, which a row of
// the store does not hold; the key `n` is the field `id`), and those of
// `before` and `after` among them that differ.
const kept = (name: TableName): ReadonlyArray<string> =>
  table(name).columns
    .filter((c) => !c.changes && c.name !== "chat")
    .map((c) => (c.name === "n" ? "id" : c.name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())))
const movedFields = (name: TableName, before: object, after: object): Array<string> => {
  const was = before as Record<string, unknown>
  const now = after as Record<string, unknown>
  return kept(name).filter((field) => field in was && !Object.is(was[field], now[field]))
}

// Every row of `base` with the fields' values: the product of the lists,
// in order.
const product = <R extends object>(base: R, domain: { readonly [K in keyof R]?: ReadonlyArray<R[K]> }): Array<R> =>
  Object.entries(domain).reduce<Array<R>>(
    (rows, [field, values]) => rows.flatMap((one) => (values as ReadonlyArray<unknown>).map((value) => ({ ...one, [field]: value }))),
    [base]
  )

// Numbers
// -------

test("numberFault: whole numbers pass up to the largest safe one; a fraction, NaN, Infinity and 2^53 are refused; int32 refuses past -2^31 and 2^31 - 1; null and undefined pass", () => {
  assert.equal(numberFault("n", Number.MAX_SAFE_INTEGER, "whole"), null)
  assert.equal(numberFault("n", -Number.MAX_SAFE_INTEGER, "whole"), null)
  assert.equal(numberFault("n", 0.5, "whole"), "n is a whole number, not 0.5")
  assert.equal(numberFault("n", Number.NaN, "whole"), "n is a whole number, not NaN")
  assert.equal(numberFault("n", Number.POSITIVE_INFINITY, "whole"), "n is a whole number, not Infinity")
  assert.equal(numberFault("n", 2 ** 53, "whole"), "n is a whole number, not 9007199254740992")
  assert.equal(numberFault("n", INT32_MAX, "int32"), null)
  assert.equal(numberFault("n", INT32_MIN, "int32"), null)
  assert.equal(numberFault("n", 2 ** 31, "int32"), "n is a whole number from -2147483648 to 2147483647, not 2147483648")
  assert.equal(numberFault("n", -(2 ** 31) - 1, "int32"), "n is a whole number from -2147483648 to 2147483647, not -2147483649")
  assert.equal(numberFault("n", 2 ** 40, "whole"), null)
  assert.equal(numberFault("n", null, "int32"), null)
  assert.equal(numberFault("n", undefined, "whole"), null)
})

// Turns
// -----

test("ceilingFault: both or neither, each a whole number over 0, steps of 32 bits; neither passes", () => {
  assert.equal(ceilingFault(null, null), null)
  assert.equal(ceilingFault(1, 1), null)
  assert.equal(ceilingFault(INT32_MAX, Number.MAX_SAFE_INTEGER), null)
  const refused = [[3, null], [null, 3], [0, 5], [5, 0], [-1, 5], [1.5, 5], [5, Number.NaN], [Number.POSITIVE_INFINITY, 5]] as const
  for (const [steps, tokens] of refused) {
    assert.equal(ceilingFault(steps, tokens), `a turn's ceiling is both steps and tokens, each a whole number over 0, or neither, not ${steps} steps and ${tokens} tokens`)
  }
  assert.equal(ceilingFault(2 ** 31, 5), "a turn's steps is a whole number from -2147483648 to 2147483647, not 2147483648")
})

test("resumeFault: a running turn goes on; a done, stopped or failed one is refused", () => {
  assert.deepEqual(
    (["running", "done", "stopped", "failed"] as const).map((status) => resumeFault({ id: 4, status })),
    [null, "the turn 4 is done, and goes on only while it runs", "the turn 4 is stopped, and goes on only while it runs", "the turn 4 is failed, and goes on only while it runs"]
  )
})

test("waitFault: a function's running call may wait; a program and a call that does not run may not", () => {
  assert.deepEqual(
    [
      waitFault({ id: 3, parent: 2, status: "running" }),
      waitFault({ id: 3, parent: null, status: "running" }),
      waitFault({ id: 3, parent: 2, status: "done" }),
      waitFault({ id: 3, parent: 2, status: "pending" })
    ],
    [null, "the call 3 is a program, and only a function's call waits for an answer", "the call 3 is done, not running", "the call 3 is pending, not running"]
  )
})

test("endTurn: a running turn ends with its status, now and its why; an ended turn is refused, whatever the end", () => {
  const turn = { id: 4, status: "running" as const, ended: null, why: null }
  assert.deepEqual(changed(endTurn(turn, "failed", "the model failed", T0)), { id: 4, status: "failed", ended: T0, why: "the model failed" })
  assert.deepEqual(changed(endTurn(turn, "done", null, T0)), { id: 4, status: "done", ended: T0, why: null })
  for (const status of ["done", "stopped", "failed"] as const) {
    assert.deepEqual(endTurn({ id: 4, status, ended: T0 - 1, why: null }, "done", null, T0), { _tag: "refused", why: `the turn 4 is ${status}, not running` })
  }
})

// The checks of a turn at mark 9, which the rules hold now:
//   check ((status = 'running') = (ended is null)),
//   check ((steps is null) = (tokens is null))
// and the triggers no_move and no_new_ceiling (`movedFields`).
const turnFaults = (turn: { readonly status: string; readonly ended: number | null; readonly steps: number | null; readonly tokens: number | null }): Array<string> => [
  ...((turn.status === "running") !== (turn.ended === null) ? ["running exactly while not ended"] : []),
  ...((turn.steps === null) !== (turn.tokens === null) ? ["a ceiling of both or neither"] : [])
]

test("the property: from each row that the checks of mark 9 accepted, each end of a turn gives a row that keeps them and changes no column written once, or refuses", () => {
  const base: TurnState & { readonly steps: number | null; readonly tokens: number | null } = { id: 4, status: "running", ended: null, why: null, steps: null, tokens: null }
  const starts = product(base, {
    status: ["running", "done", "stopped", "failed"],
    ended: [null, T0 - 1],
    why: [null, "w"],
    steps: [null, 2],
    tokens: [null, 3]
  }).filter((turn) => turnFaults(turn).length === 0)
  assert.equal(starts.length, 16)
  let moved = 0
  for (const before of starts) {
    for (const end of ["done", "stopped", "failed"] as const) {
      const ruled = endTurn(before, end, "why", T0)
      if (ruled._tag === "refused") continue
      moved += 1
      assert.deepEqual(turnFaults(ruled.row), [], JSON.stringify(ruled.row))
      assert.deepEqual(movedFields("everchat_turn", before, ruled.row), [])
    }
  }
  // Each end of each running row: 4 rows, 3 ends.
  assert.equal(moved, 12)
})

// Calls
// -----

const CALL: CallRow = {
  id: 5,
  turn: 2,
  parent: 3,
  vendorId: null,
  fn: "send",
  input: "[\"a\"]",
  output: null,
  status: "running",
  size: null,
  shown: null,
  created: T0 - 10,
  ended: null,
  pgid: 77
}

test("endCall: a running call ends with its status, output and size, shown (else the size), no process group, now; an ended call is refused", () => {
  assert.deepEqual(changed(endCall(CALL, { status: "done", output: "ok", shown: 1 }, 2, T0)), { ...CALL, status: "done", output: "ok", size: 2, shown: 1, pgid: null, ended: T0 })
  assert.deepEqual(changed(endCall(CALL, { status: "cut", output: "cut" }, 3, T0)), { ...CALL, status: "cut", output: "cut", size: 3, shown: 3, pgid: null, ended: T0 })
  for (const status of ["done", "failed", "denied", "cut", "pending"] as const) {
    assert.deepEqual(endCall({ ...CALL, status, ended: T0 - 1 }, { status: "done", output: "x" }, 1, T0), { _tag: "refused", why: `the call 5 is ${status}, not running` })
  }
})

test("setPgid: a running call takes the process group; an ended call is refused", () => {
  assert.deepEqual(changed(setPgid({ ...CALL, pgid: null }, 4242)), { ...CALL, pgid: 4242 })
  assert.deepEqual(setPgid({ ...CALL, status: "done", ended: T0 }, 4242), { _tag: "refused", why: "the call 5 is done, not running" })
})

test("pendCall: a function's running call ends pending, with the program's text and its size, no process group, now; a program and a call that does not run are refused; the approval takes the call's turn, function and input", () => {
  assert.deepEqual(changed(pendCall(CALL, "pending(1)", 10, T0)), { ...CALL, status: "pending", output: "pending(1)", size: 10, shown: 10, pgid: null, ended: T0 })
  assert.deepEqual(pendCall({ ...CALL, parent: null, vendorId: "v" }, "x", 1, T0), { _tag: "refused", why: "the call 5 is a program, and only a function's call waits for an answer" })
  assert.deepEqual(pendCall({ ...CALL, status: "pending", ended: T0 - 1 }, "x", 1, T0), { _tag: "refused", why: "the call 5 is pending, not running" })
  assert.deepEqual(newApproval(CALL, 9, T0), {
    id: 9,
    turn: 2,
    call: 5,
    fn: "send",
    input: "[\"a\"]",
    status: "pending",
    who: null,
    answer: null,
    answered: null,
    output: null,
    ended: null,
    msg: null,
    created: T0,
    updated: T0
  })
})

test("newCallFault: a program with the vendor's id and a function's call with none pass; a program with none and a function's call with one are refused; a turn or a parent that is not whole is refused", () => {
  assert.equal(newCallFault({ turn: 1, vendorId: "call_a" }), null)
  assert.equal(newCallFault({ turn: 1, parent: null, vendorId: "call_a" }), null)
  assert.equal(newCallFault({ turn: 1, parent: 2 }), null)
  assert.equal(newCallFault({ turn: 1, parent: 2, vendorId: null }), null)
  assert.equal(newCallFault({ turn: 1 }), "a program has the vendor's id of its call")
  assert.equal(newCallFault({ turn: 1, parent: null, vendorId: null }), "a program has the vendor's id of its call")
  assert.equal(newCallFault({ turn: 1, parent: 2, vendorId: "call_b" }), "a function's call has no vendor's id")
  assert.equal(newCallFault({ turn: 1.5, vendorId: "call_a" }), "a call's turn is a whole number, not 1.5")
  assert.equal(newCallFault({ turn: 1, parent: 2 ** 53 }), "a call's parent is a whole number, not 9007199254740992")
})

// The checks of a call at mark 9, which the rules hold now:
//   check ((parent is null) = (vendor_id is not null)),
//   check ((status = 'running') = (ended is null))
// and the trigger no_move (`movedFields`).
const callFaults = (call: CallRow): Array<string> => [
  ...((call.parent === null) !== (call.vendorId !== null) ? ["a program has the vendor's id, a function's call none"] : []),
  ...((call.status === "running") !== (call.ended === null) ? ["running exactly while not ended"] : [])
]

test("the property: from each row that the checks of mark 9 accepted, each rule of a call gives a row that keeps them and changes no column written once, or refuses", () => {
  const starts = product(CALL, {
    status: ["running", "done", "failed", "denied", "cut", "pending"],
    ended: [null, T0 - 1],
    parent: [null, 3],
    vendorId: [null, "call_a"],
    output: [null, "o"],
    pgid: [null, 77]
  }).filter((call) => callFaults(call).length === 0)
  assert.equal(starts.length, 48)
  let moved = 0
  for (const before of starts) {
    const tries = [
      endCall(before, { status: "done", output: "ok" }, 2, T0),
      endCall(before, { status: "cut", output: "cut", shown: 1 }, 3, T0),
      setPgid(before, 4242),
      pendCall(before, "pending(1)", 10, T0)
    ]
    for (const ruled of tries) {
      if (ruled._tag === "refused") continue
      moved += 1
      assert.deepEqual(callFaults(ruled.row), [], JSON.stringify(ruled.row))
      assert.deepEqual(movedFields("everchat_call", before, ruled.row), [])
    }
  }
  // The 8 running rows (a program's or a function's, with or without an
  // output and a process group): each end and each process group; the
  // wait of the 4 functions' alone.
  assert.equal(moved, 28)
})

// Events
// ------

// The checks of an event at mark 9, which `eventFault` holds now, on the
// row's `msg` and `msg_last` (SQL's null: a comparison with null passes):
//   check ((msg is null) = (msg_last is null)),
//   check (msg_last >= msg)
const eventChecks = (msg: number | null, last: number | null): boolean => (msg === null) === (last === null) && (msg === null || last === null || last >= msg)

test("eventFault: a message's last page at its first or after passes, one before it is refused; an event of a turn or a call passes", () => {
  assert.equal(eventFault({ type: "accepted", msg: 3, msgLast: 3 }), null)
  assert.equal(eventFault({ type: "accepted", msg: 3, msgLast: 5 }), null)
  assert.equal(eventFault({ type: "message", msg: 4, msgLast: 3 }), "an event's last message 3 is before its first 4")
  assert.equal(eventFault({ type: "start", turn: 1 }), null)
  assert.equal(eventFault({ type: "call", turn: 1, call: 2 }), null)
})

test("eventFault: the first page with no last, as the old check refused (msg 0, msg_last null), and each pair of the old checks: an event of a message passes exactly when they held, with a whole first page; another event passes with neither", () => {
  // The review's pair (ec-11.2): the type says a number, the value is null.
  const pair = (type: string, msg: number | null, msgLast: number | null) => eventFault({ type, msg, msgLast } as unknown as NewEvent)
  assert.equal(pair("accepted", 0, null), "an event of a message has its first page and its last, not 0 to null")
  assert.equal(pair("message", null, 2), "an event of a message has its first page and its last, not null to 2")
  assert.equal(pair("start", 3, 3), "an event of the type start has no message, not 3 to 3")
  assert.equal(pair("accepted", 1.5, 2), "an event's first message is a whole number, not 1.5")
  const values = [null, 0, 2, 3]
  let passed = 0
  for (const type of ["accepted", "message"]) {
    for (const msg of values) {
      for (const msgLast of values) {
        const fault = pair(type, msg, msgLast)
        // Each pair of numbers that the old checks took passes; the
        // pairs with no pages, which they took too, have no message to
        // report, and are refused.
        assert.equal(fault === null, msg !== null && msgLast !== null && eventChecks(msg, msgLast), `${type} ${msg} to ${msgLast}: ${fault}`)
        if (fault === null) passed += 1
      }
    }
  }
  assert.equal(passed, 12)
  for (const event of [{ type: "start", turn: 1 }, { type: "end", turn: 1 }, { type: "call", turn: 1, call: 2 }] as const) {
    assert.equal(eventFault(event), null)
    assert.ok(eventChecks(null, null))
  }
})

// Approvals
// ---------

const PENDING: Approval = newApproval(CALL, 1, T0)

// An approval in the state `status`, as the rules leave it: answered for
// all but `pending`, ended for `done`, `failed` and `cut`.
const inState = (status: ApprovalStatus): Approval => ({
  ...PENDING,
  status,
  who: status === "pending" || status === "expired" ? null : "ann",
  answered: status === "pending" ? null : T0 + 1,
  ended: status === "done" || status === "failed" || status === "cut" ? T0 + 2 : null,
  output: status === "done" || status === "failed" || status === "cut" ? "out" : null
})

test("answerFault: who of 1 to 256 characters and a text of at most 4,096 pass; 0 and 257, and a text of 4,097, are refused", () => {
  assert.equal(answerFault("a", null), null)
  assert.equal(answerFault("a".repeat(WHO_MAX), "t".repeat(ANSWER_MAX)), null)
  assert.equal(answerFault("", null), "who answers is a text of 1 to 256 characters, not 0")
  assert.equal(answerFault("a".repeat(WHO_MAX + 1), null), "who answers is a text of 1 to 256 characters, not 257")
  assert.equal(answerFault("a", "t".repeat(ANSWER_MAX + 1)), "an answer's text has at most 4096 characters, not 4097")
})

test("answer: a yes and a no are kept as given (who, text, answered now); an answer at WAIT exactly is kept, one 1 ms later expires the row (answered now, no who, no text); a row that is not pending is refused", () => {
  assert.deepEqual(changed(answer(PENDING, { yes: true, who: "ann", text: "go" }, T0 + 5)), { ...PENDING, status: "yes", who: "ann", answer: "go", answered: T0 + 5, updated: T0 + 5 })
  assert.deepEqual(changed(answer(PENDING, { yes: false, who: "bo", text: null }, T0 + WAIT)), { ...PENDING, status: "no", who: "bo", answer: null, answered: T0 + WAIT, updated: T0 + WAIT })
  assert.deepEqual(changed(answer(PENDING, { yes: true, who: "ann", text: "go" }, T0 + WAIT + 1)), { ...PENDING, status: "expired", answered: T0 + WAIT + 1, updated: T0 + WAIT + 1 })
  for (const status of ApprovalStatus.literals.filter((one) => one !== "pending")) {
    assert.deepEqual(answer(inState(status), { yes: true, who: "ann", text: null }, T0), { _tag: "refused", why: `the approval 1 is ${status}, not pending` })
  }
  assert.equal(waitedOut(PENDING, T0 + WAIT), false)
  assert.equal(waitedOut(PENDING, T0 + WAIT + 1), true)
})

test("expire: only a pending row that has waited more than WAIT, answered now and no who; a pending row at WAIT and a row of each other state are refused", () => {
  assert.deepEqual(changed(expire(PENDING, T0 + WAIT + 1)), { ...PENDING, status: "expired", answered: T0 + WAIT + 1, updated: T0 + WAIT + 1 })
  assert.equal(expire(PENDING, T0 + WAIT)._tag, "refused")
  for (const status of ApprovalStatus.literals.filter((one) => one !== "pending")) assert.equal(expire(inState(status), T0 + 2 * WAIT)._tag, "refused")
})

test("the run: startApproval takes only a yes row to running; endApproval takes only a running row to done, failed or cut, with its output and ended now", () => {
  for (const status of ApprovalStatus.literals) {
    const started = startApproval(inState(status), T0 + 3)
    assert.deepEqual(started, status === "yes" ? { _tag: "changed", row: { ...inState("yes"), status: "running", updated: T0 + 3 } } : { _tag: "refused", why: `the approval 1 is ${status}, not yes` })
    for (const end of ["done", "failed", "cut"] as const) {
      const ended = endApproval(inState(status), { status: end, output: "it ran" }, T0 + 4)
      assert.deepEqual(
        ended,
        status === "running"
          ? { _tag: "changed", row: { ...inState("running"), status: end, output: "it ran", ended: T0 + 4, updated: T0 + 4 } }
          : { _tag: "refused", why: `the approval 1 is ${status}, not running` }
      )
    }
  }
})

test("tellApproval: msg is set one time, on a no, expired, done, failed or cut row; a pending, yes or running row and a row told already are refused", () => {
  const tellable: ReadonlyArray<ApprovalStatus> = ["no", "expired", "done", "failed", "cut"]
  assert.deepEqual(ApprovalStatus.literals.filter((status) => !tellable.includes(status)), ["pending", "yes", "running"])
  for (const status of ApprovalStatus.literals) {
    const told = tellApproval(inState(status), 12, T0 + 5)
    assert.deepEqual(
      told,
      tellable.includes(status) ? { _tag: "changed", row: { ...inState(status), msg: 12, updated: T0 + 5 } } : { _tag: "refused", why: `the approval 1 is ${status}, and has no end to tell` }
    )
  }
  assert.deepEqual(tellApproval({ ...inState("done"), msg: 7 }, 12, T0), { _tag: "refused", why: "the approval 1 was told already, at message 7" })
})

// The checks of an approval at mark 9 (docs/schema.html, everchat_approval),
// which the rules hold now, on a row:
//   check ((status = 'pending') = (answered is null)),
//   check ((status in ('done', 'failed', 'cut')) = (ended is not null)),
//   check (status <> 'expired' or who is null)
// and its triggers, on a row and the row before it (`approvalFaults`):
// status_order, no_new_answer, no_new_msg, no_new_call and no_move.
const approvalChecks = (row: Approval): Array<string> => [
  ...((row.status === "pending") !== (row.answered === null) ? ["pending exactly while not answered"] : []),
  ...(["done", "failed", "cut"].includes(row.status) !== (row.ended !== null) ? ["ended exactly for done, failed and cut"] : []),
  ...(row.status === "expired" && row.who !== null ? ["an expired row has no who"] : [])
]
const ORDER: Record<ApprovalStatus, ReadonlyArray<ApprovalStatus>> = {
  pending: ["yes", "no", "expired"],
  yes: ["running"],
  no: [],
  expired: [],
  running: ["done", "failed", "cut"],
  done: [],
  failed: [],
  cut: []
}
const approvalFaults = (before: Approval, after: Approval): Array<string> => {
  const broken = approvalChecks(after)
  if (after.status !== before.status && !ORDER[before.status].includes(after.status)) broken.push("the status in its order")
  if (before.answered !== null && (after.who !== before.who || after.answer !== before.answer || after.answered !== before.answered)) broken.push("an answer is kept")
  if (before.msg !== null && after.msg !== before.msg) broken.push("msg is kept")
  if (movedFields("everchat_approval", before, after).length > 0) broken.push("the call is kept, and each column written once")
  return broken
}

test("the property: from each row that the checks of mark 9 accepted, each rule of an approval gives a row that keeps them and its triggers, or refuses", () => {
  const starts = product(PENDING, {
    status: ApprovalStatus.literals,
    who: [null, "ann"],
    answer: [null, "go"],
    answered: [null, T0 + 1],
    output: [null, "out"],
    ended: [null, T0 + 2],
    msg: [null, 3]
  }).filter((row) => approvalChecks(row).length === 0)
  // 7 states of 16 rows (who, answer, output, msg), and expired of 8.
  assert.equal(starts.length, 120)
  let moved = 0
  for (const before of starts) {
    const tries = [
      answer(before, { yes: true, who: "bo", text: "yes" }, T0 + 9),
      answer(before, { yes: false, who: "bo", text: null }, T0 + 9),
      answer(before, { yes: true, who: "bo", text: null }, T0 + WAIT + 9),
      expire(before, T0 + WAIT + 9),
      expire(before, T0 + 9),
      startApproval(before, T0 + 9),
      endApproval(before, { status: "done", output: "o" }, T0 + 9),
      endApproval(before, { status: "failed", output: "o" }, T0 + 9),
      endApproval(before, { status: "cut", output: "o" }, T0 + 9),
      tellApproval(before, 4, T0 + 9)
    ]
    for (const ruled of tries) {
      if (ruled._tag === "refused") continue
      moved += 1
      assert.deepEqual(approvalFaults(before, ruled.row), [], `${JSON.stringify(before)} gave ${JSON.stringify(ruled.row)}`)
    }
  }
  // 16 pending rows: two answers, a late one and the expiry (64); 16 yes
  // rows start (16); 16 running rows end three ways (48); the untold no
  // (8), expired (4), done, failed and cut (24) rows are told (36).
  assert.equal(moved, 164)
})

test("a pending row with a who and a text, which the checks of mark 9 accepted: a late answer and the expiry make it expired with no who and no text (ec-11.2)", () => {
  const odd: Approval = { ...PENDING, who: "ann", answer: "go" }
  const gone = { ...PENDING, status: "expired" as const, who: null, answer: null, answered: T0 + WAIT + 9, updated: T0 + WAIT + 9 }
  assert.deepEqual(changed(answer(odd, { yes: true, who: "bo", text: "yes" }, T0 + WAIT + 9)), gone)
  assert.deepEqual(changed(expire(odd, T0 + WAIT + 9)), gone)
})

// The chat
// --------

test("the columns written once, which no rule changes, by the description: a turn's ceiling, a call's program and its input, an approval's call", () => {
  assert.deepEqual(kept("everchat_turn"), ["id", "agent", "pick", "head", "firstMsg", "launch", "created", "steps", "tokens"])
  assert.deepEqual(kept("everchat_call"), ["id", "turn", "parent", "vendorId", "fn", "input", "launch", "created"])
  assert.deepEqual(kept("everchat_approval"), ["id", "turn", "call", "fn", "input", "created"])
  assert.deepEqual(kept("everchat_chat"), ["id", "tenant", "uuid", "created"])
})

test("switchWakeups: a change of the switch sets it and updated; the value that it has is refused, and updated stays", () => {
  const chat = { wakeups: true, updated: T0 }
  assert.deepEqual(changed(switchWakeups(chat, false, T0 + 1)), { wakeups: false, updated: T0 + 1 })
  assert.deepEqual(switchWakeups(chat, true, T0 + 1), { _tag: "refused", why: "the chat's wake-ups are on already" })
  assert.deepEqual(switchWakeups({ wakeups: false, updated: T0 }, false, T0 + 1), { _tag: "refused", why: "the chat's wake-ups are off already" })
})

test("the property: from each chat's row, the switch keeps its id, its tenant, its uuid and its time of making (the triggers no_move and no_rowid of mark 9)", () => {
  let moved = 0
  for (const wakeups of [true, false]) {
    const before = { id: 1, tenant: "t", uuid: "u", created: T0, wakeups, updated: T0 }
    for (const on of [true, false]) {
      const ruled = switchWakeups(before, on, T0 + 1)
      if (ruled._tag === "refused") continue
      moved += 1
      assert.deepEqual(movedFields("everchat_chat", before, ruled.row), [])
    }
  }
  assert.equal(moved, 2)
})
