// Rules
// =====
// The rules of the rows that change, as pure functions: a turn's end, a
// call's end, its process group and its wait for a person's answer, an
// approval's states, and the chat's switch of its wake-ups (the wake-ups'
// own are in `wake.ts`). Each is a transition: `(row, input, now) => row'`
// or a refusal (`Ruled`). It is synchronous, and reaches nothing outside its
// arguments: it cannot fork, stream, publish or read the clock. The store
// reads the row by its key under the chat's lock, calls the rule, and writes
// the columns of `row'` that changed, in its one transaction (the shared
// store's `transition`, `@everchat/sqlite/sql`); so a rule holds for every
// store, and its tests run in memory (`rules.test.ts`).
//
// The checks of an input (`...Fault`): why the store refuses an input before
// its transaction, or null. A store calls them first, and a refused input
// writes nothing. `numberFault` is the one check of a number that a store
// writes: every store refuses the same numbers (a whole number that is not
// safe, or past 32 bits for a column of 32 bits).

import {
  ANSWER_MAX,
  type Approval,
  type ApprovalAnswer,
  type ApprovalEnd,
  type Call,
  type CallEnd,
  type NewEvent,
  TOLD,
  type Turn,
  WAIT,
  WHO_MAX
} from "./store.ts"

// What a rule gives: the row as it is after the change, or a refusal with
// its reason. A store reads a refusal as its member says: a failure for
// some (`tellApproval`), "nothing changed" for others (`endTurn`).
export type Ruled<Row> =
  | { readonly _tag: "changed"; readonly row: Row }
  | { readonly _tag: "refused"; readonly why: string }

export const changed = <Row>(row: Row): Ruled<Row> => ({ _tag: "changed", row })
export const refused = (why: string): Ruled<never> => ({ _tag: "refused", why })

// Numbers
// -------

// The bounds of a number in a column of 32 bits (MariaDB's `int`).
export const INT32_MIN = -(2 ** 31)
export const INT32_MAX = 2 ** 31 - 1

// Why `value`, given as the field `name`, is not a number that every store
// keeps, or null: `whole`, a safe integer (a column of 64 bits; SQLite
// refuses a fraction, MariaDB rounds it, and a number past
// `Number.MAX_SAFE_INTEGER` does not come back as it went in); `int32`, a
// whole number from `INT32_MIN` to `INT32_MAX` (MariaDB refuses one
// outside, SQLite keeps it). Null and undefined pass: the field is not
// given.
export const numberFault = (name: string, value: number | null | undefined, kind: "whole" | "int32"): string | null =>
  value === null || value === undefined
    ? null
    : !Number.isSafeInteger(value)
    ? `${name} is a whole number, not ${value}`
    : kind === "int32" && (value < INT32_MIN || value > INT32_MAX)
    ? `${name} is a whole number from ${INT32_MIN} to ${INT32_MAX}, not ${value}`
    : null

// The first fault of a list, or null.
export const firstFault = (faults: ReadonlyArray<string | null>): string | null => faults.find((fault) => fault !== null) ?? null

// Turns
// -----

// A turn's row, as its end changes it.
export type TurnState = Pick<Turn, "id" | "status" | "ended" | "why">

// Why a turn's ceiling is refused: both or neither, each a whole number
// over 0 (`steps` of 32 bits), or null.
export const ceilingFault = (steps: number | null, tokens: number | null): string | null => {
  const whole = (value: number | null) => value !== null && Number.isSafeInteger(value) && value > 0
  return (steps === null) !== (tokens === null) || (steps !== null && !(whole(steps) && whole(tokens)))
    ? `a turn's ceiling is both steps and tokens, each a whole number over 0, or neither, not ${steps} steps and ${tokens} tokens`
    : numberFault("a turn's steps", steps, "int32")
}

// Whether a cut turn may go on at a restart (`resumeTurn`): only a turn
// that runs; an ended one may not, and the store fails with this text.
export const resumeFault = (turn: Pick<TurnState, "id" | "status">): string | null =>
  turn.status !== "running" ? `the turn ${turn.id} is ${turn.status}, and goes on only while it runs` : null

// The end of a turn that runs: its status, `ended` now, its why. A turn that
// has ended stays as it is.
export const endTurn = <R extends TurnState>(turn: R, status: "done" | "stopped" | "failed", why: string | null, now: number): Ruled<R> =>
  turn.status !== "running" ? refused(`the turn ${turn.id} is ${turn.status}, not running`) : changed({ ...turn, status, ended: now, why })

// Calls
// -----

// A call's row, with its process group (`pgid`), which `Call` does not
// give.
export interface CallRow extends Call {
  readonly pgid: number | null
}

// Why a new call is refused before its transaction: a program (no parent)
// has the vendor's id of its call, and a function's call (a parent) has
// none; its turn and its parent are whole numbers. Or null. The rule of the
// call's row, which no check of the database holds (docs/schema.html,
// everchat_call).
export const newCallFault = (call: { readonly turn: number; readonly parent?: number | null | undefined; readonly vendorId?: string | null | undefined }): string | null =>
  ((call.parent ?? null) === null) === ((call.vendorId ?? null) === null)
    ? call.parent === null || call.parent === undefined
      ? "a program has the vendor's id of its call"
      : "a function's call has no vendor's id"
    : firstFault([numberFault("a call's turn", call.turn, "whole"), numberFault("a call's parent", call.parent, "whole")])

// The end of a call that runs: its status, its output with its size in
// bytes (`size`, from the store) and what its reader got (`shown`, else the
// size), no process group, `ended` now. A call that has ended stays as it
// is.
export const endCall = (call: CallRow, end: CallEnd, size: number, now: number): Ruled<CallRow> =>
  call.status !== "running"
    ? refused(`the call ${call.id} is ${call.status}, not running`)
    : changed({ ...call, status: end.status, output: end.output, size, shown: end.shown ?? size, pgid: null, ended: now })

// The process group of a shell command, on a call that runs; else nothing.
export const setPgid = (call: CallRow, pgid: number): Ruled<CallRow> =>
  call.status !== "running" ? refused(`the call ${call.id} is ${call.status}, not running`) : changed({ ...call, pgid })

// A function's call that waits for a person's answer: it ends `pending`,
// with `output` (its size `size`) as what the program got. Refused for a
// program (no parent) and for a call that does not run.
export const pendCall = (call: CallRow, output: string, size: number, now: number): Ruled<CallRow> => {
  const fault = waitFault(call)
  return fault !== null ? refused(fault) : changed({ ...call, status: "pending", output, size, shown: size, pgid: null, ended: now })
}

// Whether the call may wait for an answer, before its text is made: a
// program and a call that does not run may not. The store asks it before
// it calls the caller's `output` (ec-10.4).
export const waitFault = (call: Pick<CallRow, "id" | "parent" | "status">): string | null =>
  call.parent === null
    ? `the call ${call.id} is a program, and only a function's call waits for an answer`
    : call.status !== "running"
    ? `the call ${call.id} is ${call.status}, not running`
    : null

// The approval `n` of a call that `pendCall` changed: its turn, function and
// input are the call's own, as it was read under the lock.
export const newApproval = (call: Call, n: number, now: number): Approval => ({
  id: n,
  turn: call.turn,
  call: call.id,
  fn: call.fn,
  input: call.input,
  status: "pending",
  who: null,
  answer: null,
  answered: null,
  output: null,
  ended: null,
  msg: null,
  created: now,
  updated: now
})

// Approvals
// ---------
// An approval's states (docs/schema.html, everchat_approval, rule 2):
// `pending` to `yes`, `no` or `expired`; `yes` to `running`; `running` to
// `done`, `failed` or `cut`. Each rule changes a row only from the state
// that it names.

// Whether a `pending` row has waited more than `WAIT` at `now`.
export const waitedOut = (approval: Pick<Approval, "created">, now: number): boolean => now - approval.created > WAIT

// Why an answer is refused before the transaction: `who` of 1 to `WHO_MAX`
// characters, a text of at most `ANSWER_MAX`, both as the store keeps them
// (well formed), or null.
export const answerFault = (who: string, text: string | null): string | null =>
  who.length < 1 || who.length > WHO_MAX
    ? `who answers is a text of 1 to ${WHO_MAX} characters, not ${who.length}`
    : text !== null && text.length > ANSWER_MAX
    ? `an answer's text has at most ${ANSWER_MAX} characters, not ${text.length}`
    : null

// A `pending` row as it expires at `now`: answered now, and with no who
// and no answer's text, whatever the row held (an expired row has no who:
// the rule of the row, which a check of the database held until mark 9).
const expired = (approval: Approval, now: number): Approval => ({ ...approval, status: "expired", who: null, answer: null, answered: now, updated: now })

// A person's answer (`who` and `text` as the store keeps them). A row that
// is not `pending` is refused (closed). A row that has waited more than
// `WAIT` expires (the helper `expired`), and the answer is not kept; else
// `yes` or `no`, with who, the text and the time.
export const answer = (approval: Approval, given: Pick<ApprovalAnswer, "yes"> & { readonly who: string; readonly text: string | null }, now: number): Ruled<Approval> =>
  approval.status !== "pending"
    ? refused(`the approval ${approval.id} is ${approval.status}, not pending`)
    : waitedOut(approval, now)
    ? changed(expired(approval, now))
    : changed({ ...approval, status: given.yes ? "yes" : "no", who: given.who, answer: given.text, answered: now, updated: now })

// A `pending` row that has waited more than `WAIT` expires (the helper
// `expired`); else nothing.
export const expire = (approval: Approval, now: number): Ruled<Approval> =>
  approval.status !== "pending"
    ? refused(`the approval ${approval.id} is ${approval.status}, not pending`)
    : !waitedOut(approval, now)
    ? refused(`the approval ${approval.id} has not waited more than ${WAIT} ms`)
    : changed(expired(approval, now))

// A `yes` row starts to run.
export const startApproval = (approval: Approval, now: number): Ruled<Approval> =>
  approval.status !== "yes" ? refused(`the approval ${approval.id} is ${approval.status}, not yes`) : changed({ ...approval, status: "running", updated: now })

// A `running` row ends (`done`, `failed`, or `cut`), with its output.
export const endApproval = (approval: Approval, end: ApprovalEnd, now: number): Ruled<Approval> =>
  approval.status !== "running"
    ? refused(`the approval ${approval.id} is ${approval.status}, not running`)
    : changed({ ...approval, status: end.status, output: end.output, ended: now, updated: now })

// The chat is told of a row's end: `msg`, the first page of the message
// that told it, set one time, on a row in a state of `TOLD`.
export const tellApproval = (approval: Approval, msg: number, now: number): Ruled<Approval> =>
  !TOLD.includes(approval.status)
    ? refused(`the approval ${approval.id} is ${approval.status}, and has no end to tell`)
    : approval.msg !== null
    ? refused(`the approval ${approval.id} was told already, at message ${approval.msg}`)
    : changed({ ...approval, msg, updated: now })

// Events
// ------

// Why an event's row is refused: an event of a message (`accepted`,
// `message`) has its first page and its last, each a whole number, and
// the last at the first or after it; another event has neither. Or null.
// The values are read as they come, not as the type `NewEvent` says, so a
// null or a missing page is refused too (as the checks of the database
// did until mark 9). The store makes each event itself, so a refusal is
// the store's defect (`eventStep` of `@everchat/sqlite/sql`).
export const eventFault = (event: NewEvent): string | null => {
  const given = event as { readonly type: string; readonly msg?: unknown; readonly msgLast?: unknown }
  const msg = given.msg ?? null
  const last = given.msgLast ?? null
  const ofMessage = given.type === "accepted" || given.type === "message"
  if (!ofMessage) return msg === null && last === null ? null : `an event of the type ${given.type} has no message, not ${msg} to ${last}`
  if (typeof msg !== "number" || typeof last !== "number") return `an event of a message has its first page and its last, not ${msg} to ${last}`
  if (last < msg) return `an event's last message ${last} is before its first ${msg}`
  return firstFault([numberFault("an event's first message", msg, "whole"), numberFault("an event's last message", last, "whole")])
}

// The chat
// --------

// The chat's row, as its switch of its wake-ups changes it.
export interface ChatSwitch {
  readonly wakeups: boolean
  readonly updated: number
}

// The chat's switch of its wake-ups: a write of the value that it has
// changes nothing, `updated` too.
export const switchWakeups = <R extends ChatSwitch>(chat: R, on: boolean, now: number): Ruled<R> =>
  chat.wakeups === on ? refused(`the chat's wake-ups are ${on ? "on" : "off"} already`) : changed({ ...chat, wakeups: on, updated: now })
