// Store
// =====
// The store's data, its errors and its two services. The SQL that serves
// them, and the layers that build them, are in `sqlite.ts`: this file reaches
// no runtime API, so that each host can give the store its own driver.
//
// The rules a store keeps (docs/schema.html, section 1):
//
// - One launch owns the file. To build the store is to take the file: it
//   closes the launch that a crash left open, and it adds a row for this
//   launch. When the store's scope closes, it ends that launch. If another
//   process of this host still runs with the file, the store does not start
//   (`LaunchLive`).
// - One event, one transaction. Each member that writes is one flat
//   transaction (no savepoint), owned by the store: its statements run in
//   order, on one connection, with no fork, no stream and no call out of
//   the store. A caller never passes an effect into a transaction: an event
//   that writes more than one member's rows names them as data (`commit`,
//   `beginTurn`, `startProgram`, `takeIn`), and the store writes them all
//   or none. An error that ends the transaction (a refused statement, a
//   deadlock, a lost connection) fails the whole member, and no write of it
//   stays; the store never catches such an error and goes on. An
//   interrupted member rolls back, and leaves no transaction open. What the
//   caller does outside the store (a publish, a message to another fiber)
//   goes after the member returns.
// - Text is well formed. SQLite writes a lone surrogate as U+FFFD, so the
//   store makes each text well formed before the write, and gives back what
//   it wrote. `size` is the length of that text in UTF-8 bytes.
// - Times come from Effect's clock, in milliseconds. Order comes from ids.
// - A store is bound to one chat. Each of its reads and writes is of that
//   chat, and no member takes a chat: a row's number (`id`, a message's `i`)
//   is a number in the chat. The local file has one chat, of one tenant,
//   made by its first launch. A file can hold the chats of many tenants:
//   `Chats` makes them, and finds a chat only by its tenant and its UUID. A
//   chat's UUID, and a tenant's, is text here, 16 bytes in the file.
//
// The store has two parts, and a tag above them. `Store` is all of it, for
// the launch that owns the file (or the chat). `Reads` is only its reads, for a process that does not own the file
// (the inspector): it takes no launch and it writes nothing, over a
// connection that cannot write. Such a process can read while a launch runs,
// because the database is in WAL mode: a reader does not block the writer.
// `Chats`, the tag of a deployment, makes chats and gives a `Store` or the
// reads of one chat.
//
// Not here yet: the agents. They come with the code that needs them.

import { Context, type Effect, type Option, Schema, type Scope } from "effect"
import { isSqlError } from "effect/sql/SqlError"

// Data
// ----

export const Kind = Schema.Literals(["user", "asst", "tool", "echo", "work", "note", "late", "wake"])
export type Kind = typeof Kind.Type

// The kinds of message. The model reads each message as `<kind>: <text>`.
// The ids are the ones in the table `kind`. Never change or reuse an id.
export const KINDS = {
  user: 1, // the person
  asst: 2, // EverChat
  tool: 3, // a program that the model ran
  echo: 4, // that program's result
  work: 5, // an agent's report
  note: 6, // the program itself
  late: 7, // the result of a call that ran after a person's yes
  wake: 8 // a wake-up by time that came due
} as const

// A model choice.
export const Pick = Schema.Struct({
  vendor: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  speed: Schema.String
})
export type Pick = typeof Pick.Type

// One message of the log (one page of a long text).
export interface Message {
  readonly i: number
  readonly kind: Kind
  readonly text: string
  readonly size: number
  readonly more: boolean // the text continues in the next message
  readonly line: string | null // its own summary line, when its writer gave one
  readonly turn: number | null
  readonly call: number | null
  readonly launch: number
  readonly created: number
}

export interface NewMessage {
  readonly kind: Kind
  readonly text: string
  readonly more?: boolean | undefined
  readonly line?: string | null | undefined
  readonly turn?: number | null | undefined
  readonly call?: number | null | undefined
  readonly images?: ReadonlyArray<number> | undefined // image ids, in order
}

// The key of a message's sender (the host's `Idempotency-Key`): 1 to 128
// bytes of visible ASCII (0x21 to 0x7E). Two keys that differ in letter
// case are two keys. A key is of its chat: the same key in another chat is
// another message. The store refuses a key of another form.
export const SENDER_KEY = /^[\x21-\x7e]{1,128}$/

// The message of a key: its pages (the first one has the key; the pages
// that follow it in the same message), and the number of its `accepted`
// event.
export interface Keyed {
  readonly messages: ReadonlyArray<Message>
  readonly accepted: number
}

// One node of the tree: a line that covers the 2^l messages from i·2^l on.
export const Node = Schema.Struct({
  l: Schema.Int,
  i: Schema.Int,
  text: Schema.String,
  size: Schema.Int,
  created: Schema.Int
})
export type Node = typeof Node.Type

export interface NewNode {
  readonly l: number
  readonly i: number
  readonly text: string
}

// One part of a view: the (l, i) of a node.
export const Part = Schema.Tuple([Schema.Int, Schema.Int])
export type Part = typeof Part.Type

export const ViewName = Schema.Literals(["chat", "seen"])
export type ViewName = typeof ViewName.Type

export interface View {
  readonly name: ViewName
  readonly parts: ReadonlyArray<Part> // oldest first
  readonly batch: boolean // a batch of merges is under way
}

export interface Chat {
  readonly uuid: string
  readonly pick: Pick
  readonly goal: string | null
  readonly draft: string | null
  readonly taken: number // the last message that a request has taken in
  readonly seq: number // the chat's last event number; 0 with no event
  readonly wakeups: boolean // its wake-ups by time fire (`/wakeups on`); a new chat's are on
  readonly created: number
  readonly updated: number
}

// What a launch knows about itself when it starts.
export interface LaunchInput {
  readonly pid: number
  readonly host: string
  readonly cwd: string
  readonly version: string
  readonly runTag: string
  readonly pick?: Pick | undefined // given on the command line
}

export interface Launch extends LaunchInput {
  readonly id: number
  readonly created: number
}

// An image as it was sent to the model. Its original, when that was not
// what was sent, is not kept (docs/schema.html, "Keep the original image?").
export interface Image {
  readonly id: number
  readonly name: string
  readonly type: string
  readonly width: number
  readonly height: number
  readonly source: "person" | "tool"
  readonly created: number
  readonly bytes: Uint8Array
}

// What one request to a model used.
export interface NewUsage {
  readonly served: "turn" | "compaction" | "goal"
  readonly turn?: number | null | undefined
  readonly node?: Part | null | undefined // a compaction's node
  readonly pick: Pick // as it ran
  readonly request?: string | null | undefined // the vendor's id of the request
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly output: number
  readonly searches?: number | undefined
  readonly micros?: number | null | undefined
  // Tokens that the request should have read from the cache (cache.ts).
  readonly expected?: number | null | undefined
}

// An event of the chat, as its row of `everchat_event` holds it: its type,
// and the rows of the chat that it reports (docs/schema.html, section 7),
// not its payload. A row references only what its event reports: a
// `message` row does not copy its message's turn and call. A piece is no
// event.
export type NewEvent =
  | { readonly type: "accepted" | "message"; readonly msg: number; readonly msgLast: number } // the first and the last message
  | { readonly type: "start" | "end"; readonly turn: number }
  | { readonly type: "call"; readonly turn: number; readonly call: number } // a program starts

// An event of the chat as a client reads it: its event number, and what it
// reports. The turn loop publishes the same events (turn.ts, `TurnEvent`,
// with the pieces), and `eventsAfter` reads them again from their rows.
export type Event =
  | { readonly type: "accepted"; readonly n: number; readonly messages: ReadonlyArray<Message> } // a message of the person is in the log
  | { readonly type: "start"; readonly n: number; readonly turn: number }
  | { readonly type: "call"; readonly n: number; readonly turn: number; readonly call: number; readonly program: string } // a program starts to run
  | { readonly type: "message"; readonly n: number; readonly message: Message } // a reply, a program, a result, or a note is in the log
  | { readonly type: "end"; readonly n: number; readonly turn: number; readonly status: "done" | "stopped" | "failed"; readonly why: string | null }

// One turn, with its pick and its head as text.
export interface Turn {
  readonly id: number
  readonly agent: number | null
  readonly status: "running" | "done" | "stopped" | "failed"
  readonly pick: Pick
  readonly head: string // JSON: the system prompt and the tool list, as sent
  readonly firstMsg: number
  readonly launch: number
  readonly created: number
  readonly ended: number | null // null: it runs
  readonly why: string | null
  // Its ceiling (a wake turn's): the most steps and tokens that it may use,
  // both or neither; null: none (a person's turn). Written at its start,
  // never changed.
  readonly steps: number | null
  readonly tokens: number | null
}

export interface TurnItem {
  readonly n: number
  readonly kind: "user" | "turn" | "back"
  readonly body: string
  readonly created: number
}

export interface NewCall {
  readonly turn: number
  readonly parent?: number | null | undefined
  readonly vendorId?: string | null | undefined // the vendor's id of the call: only for a program
  readonly fn: string
  readonly input: string
}

// How a call ended. `size`: the bytes of the whole result. `shown`: the
// bytes that its reader got. A call ends `pending` only by `pendCall`.
export interface CallEnd {
  readonly status: "done" | "failed" | "denied" | "cut"
  readonly output: string
  readonly shown?: number | undefined
}

export interface Call {
  readonly id: number
  readonly turn: number
  readonly parent: number | null
  readonly vendorId: string | null
  readonly fn: string
  readonly input: string
  readonly output: string | null
  // `pending`: it waits for a person's answer (an `Approval`); for the
  // program it has ended, and `output` is what the program got.
  readonly status: "running" | "done" | "failed" | "denied" | "cut" | "pending"
  readonly size: number | null // the bytes of the whole result
  readonly shown: number | null // the bytes that its reader got
  readonly created: number
  readonly ended: number | null
}

// The states of an approval. Its only changes: `pending` to `yes`, `no` or
// `expired`; `yes` to `running`; `running` to `done`, `failed` or `cut`.
export const ApprovalStatus = Schema.Literals(["pending", "yes", "no", "expired", "running", "done", "failed", "cut"])
export type ApprovalStatus = typeof ApprovalStatus.Type

// The most time that an approval waits for its answer, in ms: 7 days.
export const WAIT = 7 * 24 * 60 * 60 * 1000

// A call that waits for a person's answer, and what became of it; kept for
// ever. `id` is the number that the person answers. `turn`, `fn` and
// `input` are those of the call's row (`call`): the exact call that a yes
// runs. `answered` is null exactly while it is `pending` (for `expired`, it
// is the time of the expiry, and `who` is null); `who` names who answered.
// `output` and `ended` are the run's, after a yes; `ended` is set exactly
// for `done`, `failed` and `cut`. `msg` is the first page of the message
// that told the chat of the end: null until then.
export interface Approval {
  readonly id: number
  readonly turn: number
  readonly call: number
  readonly fn: string
  readonly input: string
  readonly status: ApprovalStatus
  readonly who: string | null
  readonly answer: string | null
  readonly answered: number | null
  readonly output: string | null
  readonly ended: number | null
  readonly msg: number | null
  readonly created: number
  readonly updated: number
}

// A person's answer to an approval: yes or no, who answered (a text of 1
// to `WHO_MAX` characters) and what they said with it (at most
// `ANSWER_MAX` characters; none: null). It is kept as given.
export interface ApprovalAnswer {
  readonly yes: boolean
  readonly who: string
  readonly text?: string | null | undefined
}

export const WHO_MAX = 256
export const ANSWER_MAX = 4096

// What became of an answer. `answered`: the row is now `yes` or `no`, with
// the answer. `none`: the chat has no such approval. `closed`: the row was
// not `pending`, and nothing changed. `expired`: the row had waited more
// than `WAIT`; it is `expired` now, and the answer is not kept.
export type Answered =
  | { readonly _tag: "answered"; readonly approval: Approval }
  | { readonly _tag: "none" }
  | { readonly _tag: "closed"; readonly approval: Approval }
  | { readonly _tag: "expired"; readonly approval: Approval }

// How the run of an approved call ended.
export interface ApprovalEnd {
  readonly status: "done" | "failed" | "cut"
  readonly output: string
}

// The states of an approval whose end the chat is told of (`msg`).
export const TOLD: ReadonlyArray<ApprovalStatus> = ["no", "expired", "done", "failed", "cut"]

// The text of a wake-up: 1 to `WAKE_TEXT_MAX` characters (UTF-16 units),
// once well formed.
export const WAKE_TEXT_MAX = 2000

// Why a wake-up stopped: its one fire (a reminder), `unwake`, the person,
// or two failed wake turns in a row.
export const WakeWhy = Schema.Literals(["fired", "unwake", "person", "failed"])
export type WakeWhy = typeof WakeWhy.Type

// A wake-up to make (docs/wakeups.md, sections 2 and 3): its text, a
// routine's `cron` or a reminder's `at` (one of them), its zone (an IANA
// name), and `first`, the first slot that the caller computed (a
// reminder's `at`; a routine's first slot after the make): the store
// computes no slot, and the row's `due` is `first`. `turn` and `call`: the
// turn and the function's call that made it, both or neither. The schema
// refuses a row that breaks these.
export interface NewWake {
  readonly text: string
  readonly cron?: string | null | undefined
  readonly at?: number | null | undefined
  readonly zone: string
  readonly first: number
  readonly turn?: number | null | undefined
  readonly call?: number | null | undefined
}

// A wake-up as it is kept: each column of its row (`everchat_wake`), with
// `id` its `n`. What the make wrote (`text` to `call`) never changes.
// `due`: the next slot (null: none to come); `slot`: the last slot fired;
// `pending`: the slot of a fire that waits; `missed`: the slots that the
// waiting fire stands for beside its own; `fired`: the count of fires;
// `lastTurn`: the turn that the last fire started; `settled`: false while
// that turn's end is not counted; `failed`: the failed wake turns in a
// row; `stopped`, `why` and `stopCall`: when and why it stopped (null:
// active), and the call that stopped it (`unwake`).
export interface Wake {
  readonly id: number
  readonly text: string
  readonly cron: string | null
  readonly at: number | null
  readonly zone: string
  readonly first: number
  readonly turn: number | null
  readonly call: number | null
  readonly due: number | null
  readonly slot: number | null
  readonly pending: number | null
  readonly missed: number
  readonly fired: number
  readonly lastTurn: number | null
  readonly settled: boolean
  readonly failed: number
  readonly stopped: number | null
  readonly why: WakeWhy | null
  readonly stopCall: number | null
  readonly created: number
  readonly updated: number
}

// What a make did: `made`, with the whole row; or `full`, when the chat had
// the limit of active rows, and nothing was written.
export type MadeWake =
  | { readonly _tag: "made"; readonly wake: Wake }
  | { readonly _tag: "full" }

// Which wake-ups to read: all; with `active: true` those that have not
// stopped; with `active: false` those that have.
export interface WakeFilter {
  readonly active?: boolean | undefined
}

// The bound of a wake-up's `missed`: a count at it reads "1000 or more"
// (docs/wakeups.md, section 4).
export const WAKE_MISSED_MAX = 1000

// The firer's write when a slot of a wake-up comes (`pendWake`): the newest
// slot at or before now (`pending`), the count of the slots before it, from
// `due` on, that it stands for (`missed`), and the next slot (`due`; null
// when none is to come).
export interface WakePend {
  readonly pending: number
  readonly missed: number
  readonly due: number | null
}

// What a source read of a waiting fire (`pendingWake`), and hands to
// `fireWake`: the row's `pending` and `missed` then.
export interface WakeRead {
  readonly pending: number
  readonly missed: number
}

// How the firer counts the end of a wake turn (`settleWake`;
// docs/wakeups.md, section 7): `done` sets the row's `failed` to 0,
// `failed` (a failed turn, or one that its ceiling stopped) adds 1, `kept`
// (a turn that the person stopped) keeps it.
export type WakeEnd = "done" | "failed" | "kept"

// The count of failed wake turns in a row at which a wake-up stops, why
// `failed`.
export const WAKE_FAILURES = 2

// A wake-up whose last fire's end is not counted yet (`settled` false),
// with the status and the why of that fire's turn (`wake.lastTurn`).
export interface UnsettledWake {
  readonly wake: Wake
  readonly status: Turn["status"]
  readonly why: string | null
}

// Who stops a wake-up by `stopWake`: the model (`unwake`, with the
// function's call) or the person (`/wakeups stop`).
export type WakeStop = "unwake" | "person"

// A wake-up that a function call of a program made (`made`: the row's
// `call`) or stopped (`stopped`: its `stopCall`); `call` is that call.
export interface WakeOf {
  readonly wake: Wake
  readonly by: "made" | "stopped"
  readonly call: number
}

// What one request to a model used, as it is kept.
export interface UsageRecord {
  readonly id: number
  readonly served: "turn" | "compaction" | "goal"
  readonly turn: number | null
  readonly node: Part | null // a compaction's node
  readonly pick: Pick // as it ran
  readonly request: string | null // the vendor's id of the request
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly output: number
  readonly searches: number
  readonly micros: number | null
  readonly expected: number | null
  readonly created: number
}

// Which usage to read: of a turn, of a node's compactions, or all. `before`:
// only those with a lower id.
export interface UsageFilter {
  readonly turn?: number | undefined
  readonly node?: Part | undefined
  readonly before?: number | undefined
  readonly limit?: number | undefined
}

// The sums of the usage of one kind of request.
export interface UsageTotal {
  readonly served: "turn" | "compaction" | "goal"
  readonly requests: number
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly output: number
}

// A launch as it is kept. `ended` null: it runs, or it crashed and no launch
// came after it.
export interface LaunchRecord {
  readonly id: number
  readonly pid: number
  readonly host: string
  readonly cwd: string
  readonly version: string
  readonly created: number
  readonly ended: number | null
  readonly why: string | null
}

// One diagnostic: a line that the program writes about its own work.
export type Level = "debug" | "info" | "warn" | "error"

export interface NewDiagnostic {
  readonly level: Level
  readonly source: string // the module: memory, cache, turn, ...
  readonly text: string
  readonly created: number // when it happened, which is before it was written
}

export interface Diagnostic extends NewDiagnostic {
  readonly seq: number
  readonly launch: number
}

// Errors
// ------

// The database refused an operation, or gave back a row that the store does
// not understand.
export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  op: Schema.String,
  cause: Schema.Defect()
}) {}

// Whether `error` says that the database was not reached, or was busy: a
// `StoreError`, or an error that holds one as its cause (a stack that did
// not build), whose own cause is the driver's `ConnectionError`, its
// `LockTimeoutError` (a wait for a lock that another transaction held past
// the bound), or its `DeadlockError`. Such a failure says nothing of the data or of the request,
// and a later try may pass. Every other failure (a refused statement, a row
// not understood, a lost lease) is not one.
const PASSING: ReadonlySet<string> = new Set(["ConnectionError", "LockTimeoutError", "DeadlockError"])
export const unreached = (error: unknown): boolean => {
  let at = error
  while (typeof at === "object" && at !== null) {
    if (isSqlError(at)) return PASSING.has(at.reason._tag)
    at = "cause" in at ? at.cause : undefined
  }
  return false
}

// The database in `file` was made by another version of the program: its
// schema's mark is `have` (0: none), and this program's is `want`. There is
// no migration: the person moves the file aside to start a new chat.
export class DatabaseVersion extends Schema.TaggedError<DatabaseVersion>()("DatabaseVersion", {
  have: Schema.Int,
  want: Schema.Int,
  file: Schema.String
}) {}

// Another process of this host owns the database.
export class LaunchLive extends Schema.TaggedError<LaunchLive>()("LaunchLive", {
  pid: Schema.Int,
  host: Schema.String,
  created: Schema.Int
}) {}

// No chat of this tenant has this UUID. One answer, with no field, for a
// UUID that no chat has, for a chat of another tenant, and for a text that
// is no UUID: so a tenant cannot learn that another tenant's chat exists.
export class NoChat extends Schema.TaggedError<NoChat>()("NoChat", {}) {
  override get message() {
    return "This tenant has no chat with this UUID."
  }
}

// The UUID cannot name the chat that `Chats.make` was asked for: another
// tenant's chat has it, or a chat of this tenant with another pick. One
// answer, with no field, for both: so a tenant learns that it must choose
// another UUID, and not whose chat has this one.
export class ChatTaken extends Schema.TaggedError<ChatTaken>()("ChatTaken", {}) {
  override get message() {
    return "This UUID is taken: choose another."
  }
}

// The writes of one event
// -----------------------

// A new turn, as the turn loop starts it: its head (JSON, each one stored
// once in the chat) and its ceiling: `steps` and `tokens`, both or neither,
// each a whole number over 0 (`ceilingFault` of rules.ts); another fails
// before the transaction, and writes nothing. Its pick is the launch's, else
// the chat's, read in the transaction that writes the turn; its first
// message is given beside it (`beginTurn`), or is the first page of the
// commit that starts it. A turn has one pick and one head from its start to
// its end.
export interface TurnStart {
  readonly head: string
  readonly steps?: number | null | undefined
  readonly tokens?: number | null | undefined
}

// What a note from outside a turn writes on its own row (`Turns.note`),
// after its pages and their events, in the note's transaction: the
// approval told by the note's first page (`tellApproval`), a wake turn's
// end counted (`settleWake`), a wake-up stopped (`stopWake`), or the chat's
// switch of its wake-ups (`setWakeups`). The last three do what the member
// of their name does, as a step of that transaction; their answer is not
// given. `tellApproval` sets the approval's `msg` to that first page (the
// rule `tellApproval` of rules.ts): it fails the transaction for a row that
// is not there, not in a state of `TOLD`, or told already.
export type NoteWrite =
  | { readonly _tag: "tellApproval"; readonly approval: number }
  | { readonly _tag: "settleWake"; readonly wake: number; readonly turn: number; readonly end: WakeEnd }
  | { readonly _tag: "stopWake"; readonly wake: number; readonly why: WakeStop; readonly call?: number | null | undefined }
  | { readonly _tag: "setWakeups"; readonly on: boolean }

// What a source writes on its own row (turn.ts, `Offer`), in the offer's
// transaction, after the turn's row: the approval told by the offer's
// first page (`tellApproval`, as a note's), or the wake-up's fire, which
// started that turn (`fireWake`, the rule `fire` of wake.ts), of the slot
// that the source read (`read`, from `pendingWake`): `slot` becomes
// `read.pending`, `fired` grows by 1, `lastTurn` is the turn, and the row's
// end is not counted yet (`settled` false). When `pending` is still
// `read.pending`, the fire goes (`pending` null, `missed` 0); when the
// firer wrote a newer slot since, that one waits on, and `missed` loses
// `read.missed` + 1, not below 0 (a count at `WAKE_MISSED_MAX` stays). A
// reminder stops, why `fired`, with nothing left to fire (`due`, `pending`
// null, `missed` 0). It fails the transaction for a row that is not there,
// not active, not settled, with no fire waiting, or whose waiting fire is
// not `read`'s or newer, or a `read.pending` not after the row's `slot`
// (lead, ec-muncvc, ruling 4a for the reminder); a `read` that is not of
// whole numbers fails before it.
export type OfferWrite =
  | { readonly _tag: "tellApproval"; readonly approval: number }
  | { readonly _tag: "fireWake"; readonly wake: number; readonly read: WakeRead }

// A write of a logged event after its pages and their `message` events
// (`Logged`): the end of a turn with its `end` event (`endTurn`: the rule
// `endTurn` of rules.ts closes a turn that runs; a turn that has ended
// stays as it is, and the event is written), and, with `next`, the next
// turn when a message waits: when the chat has a message of the kind `user`
// or `work` after its `taken`, a new turn (`TurnStart`) whose first message
// is the first of them, with its `start` event, so that no message is left
// between two turns (`next` goes with the last of `then`), the end of a program's call
// (`endCall`), a turn's item (`addTurnItem`), the usage of a request
// (`addUsage`), or a note's own write (`NoteWrite`).
export type Then =
  | { readonly _tag: "endTurn"; readonly turn: number; readonly status: "done" | "stopped" | "failed"; readonly why: string | null; readonly next?: TurnStart | undefined }
  | { readonly _tag: "endCall"; readonly call: number; readonly end: CallEnd }
  | { readonly _tag: "addTurnItem"; readonly turn: number; readonly kind: "user" | "turn" | "back"; readonly body: string }
  | { readonly _tag: "addUsage"; readonly usage: NewUsage }
  | NoteWrite

// The event that a change of the memory is part of (`Change.event`), and
// what it writes after the change's pages:
// - `logged`: each page with its own `message` event, then each of `then`,
//   in its order (a turn's message, a program's end, a turn's end, a note).
// - `accepted`: the person's message: one `accepted` event for all its
//   pages; with `turn` (no turn runs), the draft cleared, the new turn
//   (`TurnStart`) and its `start` event.
// - `offered`: a source's message: each page with its `message` event, the
//   new turn, whose first message is the first page, and its `start`, then
//   the source's write (`OfferWrite`).
export type Logged =
  | { readonly _tag: "logged"; readonly then: ReadonlyArray<Then> }
  | { readonly _tag: "accepted"; readonly turn: TurnStart | null }
  | { readonly _tag: "offered"; readonly turn: TurnStart; readonly write: OfferWrite }

// One change of the memory (memory.ts), and its event: written by `commit`
// in one transaction, in this order: the pages (`append`, with `key` on the
// first), the nodes (`putNodes`), the views (`putView`, each), the usage
// (`addUsage`, each), then what the event writes (`Logged`). With no event,
// only the memory's rows: a compaction's node and its usage, or the views.
// `from`, when given: the id that the first page must take, as the memory
// counts the log; a page of another id is a defect, and nothing is written.
//
// The pages take the chat's next ids, with no gap, and come back as
// written. `key`: the key of the sender of the message that the first page
// starts (SENDER_KEY), written on its row only. A key of another form, a
// key with no page, a key that the chat has already, and a key where the
// chat's last message continues (`more`: the first page would not start a
// message) fail, and nothing is written. A keyed message goes with its own
// `accepted` event, whose `msg` is its first page (`keyed`). A node is
// written once: a second write of a node fails. A view's row is replaced.
// A number that a store would keep in one way and not in another (a
// fraction, past 2^53, or past 32 bits for a node's level) fails before
// the transaction (`numberFault` of rules.ts).
export interface Change {
  readonly from?: number | undefined
  readonly messages: ReadonlyArray<NewMessage>
  readonly key: string | null
  readonly nodes: ReadonlyArray<NewNode>
  readonly views: ReadonlyArray<View>
  readonly usage: ReadonlyArray<NewUsage>
  readonly event: Logged | null
}

// What a `commit` wrote: the pages as written, the numbers of the events
// that it wrote, in their order (`logged`: each page's `message`, then a
// turn's `end`, then the `start` of its `next`; `accepted`: the `accepted`, then the turn's `start`;
// `offered`: each page's `message`, then the turn's `start`), and the turn
// that it started, if any.
export interface Committed {
  readonly messages: Array<Message>
  readonly events: Array<number>
  readonly turn: Turn | null
}

// A turn as `beginTurn` started it, with the number of its `start` event.
export interface Begun {
  readonly turn: Turn
  readonly n: number
}

// A program of the model, as `startProgram` writes its call: its turn, the
// vendor's id of the call, the tool's name, and the program.
export interface NewProgram {
  readonly turn: number
  readonly vendorId: string
  readonly fn: string
  readonly input: string
}

// The services
// ------------

// What a process may read. All of it holds for a process that does not own
// the file.
export interface Reading {
  // Runs `effect` on one state of the database: no write of another
  // connection shows between its reads.
  snapshot<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | StoreError, R>

  // A number that changes when another connection writes to the database.
  // It says nothing about this connection's own writes.
  readonly version: Effect.Effect<number, StoreError>

  // The chat's row.
  readonly chat: Effect.Effect<Chat, StoreError>

  // The events, read again: those with an event number above `after`, in
  // the order of their numbers, at most `limit`, each with what it reports
  // as the turn loop published it. They and their messages are read on one
  // state of the database. `after` is an integer from 0, and `limit` one
  // from 1 to 1000; another value is a defect (the caller checks what comes
  // from outside).
  eventsAfter(after: number, limit: number): Effect.Effect<Array<Event>, StoreError>

  // The log. `messages` returns the ids from `from` up to, and not with,
  // `to`. `messagesAfter`: the messages of the given kinds after message
  // `after`, in order.
  readonly count: Effect.Effect<number, StoreError>
  messages(from: number, to: number): Effect.Effect<Array<Message>, StoreError>
  messagesAfter(after: number, kinds: ReadonlyArray<Kind>): Effect.Effect<Array<Message>, StoreError>
  imagesOf(i: number): Effect.Effect<Array<number>, StoreError>

  // The message of the key `key` in this chat (`append`), on one state of
  // the database; none when the chat has no message with this key. A key of
  // another form is none too: no message has it. A keyed message is written
  // with its own `accepted` event, whose `msg` is its first page, in one
  // transaction (as `Turns.say` does); on a chat that breaks this (no such
  // event, or a keyed message with no last page), `keyed` dies: a defect of
  // its writer, not a `StoreError`, since no input from outside reaches it.
  keyed(key: string): Effect.Effect<Option.Option<Keyed>, StoreError>

  // The tree. `nodesIn`: the nodes of level `l` from node `from` up to, and
  // not with, node `to`, in order. `levels`: the count of the nodes built at
  // each level that has one, lowest first.
  node(l: number, i: number): Effect.Effect<Option.Option<Node>, StoreError>
  nodes(parts: ReadonlyArray<Part>): Effect.Effect<Array<Node>, StoreError>
  nodesIn(l: number, from: number, to: number): Effect.Effect<Array<Node>, StoreError>
  readonly levels: Effect.Effect<Array<{ readonly l: number; readonly built: number }>, StoreError>

  // The views.
  view(name: ViewName): Effect.Effect<Option.Option<View>, StoreError>

  image(id: number): Effect.Effect<Option.Option<Image>, StoreError>

  // A head: one system prompt and tool list, as sent.
  head(id: number): Effect.Effect<Option.Option<string>, StoreError>

  // Turns. `turns`: the newest `limit` turns with an id below `before`
  // (none: all), newest first.
  turn(id: number): Effect.Effect<Option.Option<Turn>, StoreError>
  turns(before: number | null, limit: number): Effect.Effect<Array<Turn>, StoreError>
  runningTurns(agent: number | null): Effect.Effect<Array<Turn>, StoreError>

  // A turn's request, item by item, as JSON.
  turnItems(turn: number): Effect.Effect<Array<TurnItem>, StoreError>

  // Calls: a program that the model ran (no parent), or a function that a
  // program called.
  calls(turn: number): Effect.Effect<Array<Call>, StoreError>
  call(id: number): Effect.Effect<Option.Option<Call>, StoreError>

  // Approvals. `approvalOf`: the approval of the call `call`.
  // `approvals`: all, or those in one of `statuses`, in the order of their
  // ids. `approvalsOf`: those whose call is a function of the program
  // `program`, in the order of their ids.
  approval(id: number): Effect.Effect<Option.Option<Approval>, StoreError>
  approvalOf(call: number): Effect.Effect<Option.Option<Approval>, StoreError>
  approvals(statuses?: ReadonlyArray<ApprovalStatus>): Effect.Effect<Array<Approval>, StoreError>
  approvalsOf(program: number): Effect.Effect<Array<Approval>, StoreError>
  // The approvals whose end the chat has not been told of: `msg` null, in
  // one of the states `TOLD`; in the order of their ids.
  untoldApprovals(): Effect.Effect<Array<Approval>, StoreError>

  // The wake-ups by time, in the order of their ids (`WakeFilter`).
  wakes(filter?: WakeFilter): Effect.Effect<Array<Wake>, StoreError>
  // `dueWakes`: the active rows whose `due` is at or before `now`, in the
  // order of `due`, then of their ids; none while the chat's wake-ups are
  // off (`wakeups = 0`). `pendingWake`: the oldest waiting fire, the least
  // `pending`, then the least id, of the active rows whose last fire's end
  // is counted (`settled`); none while the chat's wake-ups are off. Its
  // `pending` and `missed` are what a source hands to `fireWake`.
  // `fires`: the count of the `wake` messages written at or after `since`
  // (a message counts once, at its last page).
  dueWakes(now: number): Effect.Effect<Array<Wake>, StoreError>
  pendingWake(): Effect.Effect<Option.Option<Wake>, StoreError>
  fires(since: number): Effect.Effect<number, StoreError>
  // `unsettledWakes`: the rows whose last fire's end is not counted
  // (`settled` false), in the order of their ids, each with its last
  // turn's status and why; the chat's switch is not read. `wakesOf`: the
  // rows that a function call of the program `program` made or stopped,
  // in the order of those calls (then of their ids); a row that one
  // program made and stopped is given two times, once for each call.
  unsettledWakes(): Effect.Effect<Array<UnsettledWake>, StoreError>
  wakesOf(program: number): Effect.Effect<Array<WakeOf>, StoreError>

  // The usage, newest first, and its sums for each kind of request.
  // `usageAfter`: the rows with an id above `after`, in the order of their
  // ids, at most `limit` (1 to 1000). A chat's ids run from 1 with no gap,
  // in the order of the commits: so a reader that goes on from its last id
  // gets each row one time. An `after` below 0 or a `limit` out of its range
  // is a defect.
  usage(filter?: UsageFilter): Effect.Effect<Array<UsageRecord>, StoreError>
  usageAfter(after: number, limit: number): Effect.Effect<Array<UsageRecord>, StoreError>
  readonly usageTotals: Effect.Effect<Array<UsageTotal>, StoreError>

  // The newest `limit` launches, newest first.
  launches(limit: number): Effect.Effect<Array<LaunchRecord>, StoreError>

  // The run tags of the launches that ended. No process may still carry one.
  readonly endedRunTags: Effect.Effect<Array<string>, StoreError>

  // Diagnostics (table `log`). `diagnostics` gives those after `after` (a
  // `seq`), oldest first. `lastDiagnostics` gives the newest `limit`, oldest
  // first.
  diagnostics(after?: number, limit?: number): Effect.Effect<Array<Diagnostic>, StoreError>
  lastDiagnostics(limit: number): Effect.Effect<Array<Diagnostic>, StoreError>
}

// The store's reads, for a process that does not own the file. It takes no
// launch, and its connection cannot write.
export class Reads extends Context.Service<Reads, Reading>()("everchat/store/Reads") {}

export class Store extends Context.Service<Store, Reading & {
  // This launch.
  readonly launch: Launch

  // The writes of one event (the head comment, "One event, one
  // transaction"). Each is one transaction: when a step fails, nothing of
  // it stays.
  //
  // `commit`: a change of the memory and its event (`Change`, `Logged`).
  // The steps are those of the members of their names, with their checks:
  // a key of another form, a second key, a ceiling out of its bounds, an
  // approval that `tellApproval` refuses, a fire that `fireWake` refuses,
  // each fails the whole commit. A `then` or an offer's write that needs
  // the first page, with no page, is a defect.
  commit(change: Change): Effect.Effect<Committed, StoreError>
  // `beginTurn`: a new turn (`TurnStart`), whose first message is
  // `firstMsg`, and its `start` event.
  beginTurn(start: TurnStart, firstMsg: number): Effect.Effect<Begun, StoreError>
  // `startProgram`: a program's call, as it starts (`running`, no parent),
  // and its `call` event; it gives the call's id and the event's number.
  startProgram(program: NewProgram): Effect.Effect<{ readonly id: number; readonly n: number }, StoreError>
  // `takeIn`: the turn takes in the messages up to message `last`: its item
  // of the kind `user` (`body`), and the chat's `taken` set to `last`; it
  // gives the item's number.
  takeIn(turn: number, body: string, last: number): Effect.Effect<number, StoreError>

  // `resumeTurn`: the `start` event of the turn `turn`, which a restart
  // goes on with (a cut turn), in a transaction of its own; it gives the
  // event's number. It fails, and writes nothing, for a turn that is not
  // there or does not run.
  resumeTurn(turn: number): Effect.Effect<number, StoreError>

  setDraft(draft: string | null): Effect.Effect<void, StoreError>
  // The chat's switch of its wake-ups (`Chat.wakeups`); it gives whether
  // the value changed. It may be the `write` of a note (`Turns.note`), in
  // the note's transaction.
  setWakeups(on: boolean): Effect.Effect<boolean, StoreError>

  // `addTurnItem` gives the next number of the turn.
  addTurnItem(turn: number, kind: "user" | "turn" | "back", body: string): Effect.Effect<number, StoreError>

  // A call is written when it starts.
  startCall(call: NewCall): Effect.Effect<number, StoreError>
  endCall(id: number, end: CallEnd): Effect.Effect<void, StoreError>
  // The process group of a shell command, while it runs.
  setCallPgid(id: number, pgid: number): Effect.Effect<void, StoreError>
  // A function's call that waits for a person's answer: in one
  // transaction, the approval's row, made from the call's own row (its
  // turn, its function and its input), and the call's end as `pending`,
  // with `output(n)` as what the program got; it gives the approval's id
  // `n`. It fails, and writes nothing, for a call that is not `running`
  // and for a program (a call with no parent).
  pendCall(id: number, output: (approval: number) => string): Effect.Effect<number, StoreError>

  // The approvals' changes. Each is one transaction, takes its time from
  // the clock, and changes a row only from the state that it names.
  // `answerApproval`: a person's answer to the approval `id` (`Answered`);
  // a `who` or a `text` out of its bounds fails, and writes nothing.
  // `expireApprovals`: each `pending` row that has waited more than `WAIT`
  // becomes `expired` (`answered` is now, `who` null); it gives them.
  // `startApproval`: a `yes` row becomes `running`, and is given; none
  // when the row is not `yes`, so a run starts one time.
  // `endApproval`: a `running` row ends, and is given; none when the row is
  // not `running`.
  // `cutApprovals`: each `running` row becomes `cut` with `output`; it gives
  // them. For a load: a run that an earlier launch left. An approval has no
  // launch column, so it cuts every `running` row of the chat, a live run
  // of another launch too: a caller calls it only where no other live
  // launch holds the chat. The take of a chat refuses a second launch only
  // when the open one is of this host and its process runs (`LaunchLive`;
  // the host's `409 chat_elsewhere`); an open launch of another host is
  // closed as a crash, so on a database that two hosts share, two launches
  // of one chat can be live, until a deployment's lease.
  answerApproval(id: number, answer: ApprovalAnswer): Effect.Effect<Answered, StoreError>
  expireApprovals(): Effect.Effect<Array<Approval>, StoreError>
  startApproval(id: number): Effect.Effect<Option.Option<Approval>, StoreError>
  endApproval(id: number, end: ApprovalEnd): Effect.Effect<Option.Option<Approval>, StoreError>
  cutApprovals(output: string): Effect.Effect<Array<Approval>, StoreError>

  // A wake-up's row, in one transaction: `full` when the chat has `limit`
  // active rows (`stopped` null) or more, counted in it; else the row,
  // with the chat's next id, `due` = `first`, and the clock's time. A text
  // out of its bounds (`WAKE_TEXT_MAX`) fails before the transaction, and
  // writes nothing; so does a row that the schema refuses.
  makeWake(wake: NewWake, limit: number): Effect.Effect<MadeWake, StoreError>

  // A slot of the wake-up `id` came (the firer), in one transaction; it
  // gives whether it changed the row. Only an active row of a chat whose
  // wake-ups are on changes, and only for a slot after the row's `slot` and
  // after its waiting `pending`: else nothing changes, with no error (a
  // clock that moved back, a round done twice). With no fire waiting, the
  // row takes `pending`, `missed` (at most `WAKE_MISSED_MAX`) and `due` as
  // given. With a fire waiting, one fire still waits: `pending` moves to
  // the given slot, `missed` becomes the old `missed` + 1 + the given
  // count, at most `WAKE_MISSED_MAX`, and `due` is as given.
  pendWake(id: number, pend: WakePend): Effect.Effect<boolean, StoreError>

  // The count of the end of the turn `turn`, the last fire of the wake-up
  // `id` (`WakeEnd`), in one transaction (a note's write `settleWake` is
  // the same step, in the note's `commit`). It changes only a row whose `lastTurn` is `turn` and whose
  // end is not counted, else nothing (a late or a second settle): `failed`
  // as `end` says, and `settled` true. When `failed` reaches
  // `WAKE_FAILURES`, the same statement stops an active row, why `failed`,
  // with nothing left to fire (`due`, `pending` null, `missed` 0); a row
  // that stopped already keeps its first `stopped` and `why`. The chat's
  // switch is not read: off stops fires, not the count. It gives whether it
  // counted the end.
  settleWake(id: number, turn: number, end: WakeEnd): Effect.Effect<boolean, StoreError>

  // The stop of the active wake-up `id` (`WakeStop`), in one transaction
  // (a note's write `stopWake` is the same step, in the note's `commit`):
  // `stopped` the clock's time, `why`,
  // `stopCall` the call of `unwake` (none for the person), and nothing
  // left to fire (`due`, `pending` null, `missed` 0). It gives whether it
  // stopped the row: a row that is not active, or not there, changes
  // nothing. A call with the person's stop fails, and writes nothing.
  stopWake(id: number, why: WakeStop, call?: number | null): Effect.Effect<boolean, StoreError>

  // `addDiagnostics` writes them in one transaction, in the order given.
  // `dropDiagnostics` deletes those from before `before` (a time), and
  // gives their number.
  addDiagnostics(rows: ReadonlyArray<NewDiagnostic>): Effect.Effect<void, StoreError>
  dropDiagnostics(before: number): Effect.Effect<number, StoreError>
}>()("everchat/store/Store") {}

// The chats of a deployment, in one database. A tenant and a chat are their
// UUIDs, as text (8-4-4-4-12); a chat is found only by its tenant and its
// UUID. `running` gives the chats that a new process has to go on with:
// each with a turn of its own that still runs (`running`), with the count
// of the launches that a crash ended since that turn began, one that is
// still open counted too (`Running`). It reads the running turns by their
// index, and no other turn. `make` makes the chat `chat` of `tenant`, with its first pick, and
// gives the chat's UUID as the store writes it (lower case); it makes the
// tenant's row when it is not there. The caller chooses the UUID, so it can
// ask again when an answer was lost: the same tenant, UUID and pick give the
// same answer and make no second chat, also when two such calls run at one
// time. A UUID that another chat has fails with `ChatTaken`, and nothing is
// written. `store` gives
// the store of the chat for one launch, in a scope: it takes the chat (a
// row of `launch`, as `storeLayer` does for the local file's chat), and
// ends that launch when the scope closes. `reads` gives the chat's reads.
// `store` and `reads` fail with `NoChat` for any chat that is not the
// tenant's.
export class Chats extends Context.Service<Chats, {
  make(tenant: string, chat: string, pick: Pick): Effect.Effect<string, ChatTaken | StoreError>
  store(tenant: string, chat: string, launch: LaunchInput): Effect.Effect<typeof Store.Service, NoChat | LaunchLive | StoreError, Scope.Scope>
  reads(tenant: string, chat: string): Effect.Effect<Reading, NoChat | StoreError>
  running(): Effect.Effect<Array<Running>, StoreError>
}>()("everchat/store/Chats") {}

// A chat with a turn that still runs (`Chats.running`).
export interface Running {
  readonly tenant: string
  readonly chat: string
  readonly crashes: number
}

export interface Options {
  readonly launch: LaunchInput
  // The pick of a new chat. It is used once, when the chat's row is made.
  readonly pick: Pick
}
