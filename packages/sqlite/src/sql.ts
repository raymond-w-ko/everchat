// The shared store
// ================
// The SQL of `Store` and `Reads` (store.ts) over Effect's `SqlClient`, one
// form for SQLite and MariaDB: the rows and their decoders, the reads
// (`reading`), the store of a chat (`open`, `storeOf`), its writes
// (`writer`), the tag `Chats` (`chatsOf`), and the `Dialect`, the one
// place where the two databases differ. It imports `effect` and the core,
// and nothing of a database's driver: `sqlite.ts` gives SQLite's dialect
// and the layers over a file.
//
// The tenant boundary (docs/schema.html, section 1). The store is bound to
// one chat: the reads and the writes are built for it, once (`reading(sql,
// bound)`, `make`), and each statement on a table of a chat has that chat in
// its `where`, or in the row that it inserts; a join carries it on both
// sides. Each statement on `everchat_chat` names the tenant too. The shared
// lists (`everchat_pick`, `everchat_kind`) have no chat. No member of the
// store takes a chat. A chat is found only by its tenant and its UUID
// (`find`); a chat that is not the tenant's is `NoChat`, whatever the
// reason. The tag `Chats` makes the chats of many tenants in one file. The
// local file has one tenant and one chat: the first launch makes them
// (`bind`), and the local layers then take the same path as the tag
// (`open`, `reading`).
//
// The program makes each row's number, in the transaction of its write: one
// more than the chat's highest `n` in that table, from 1 (`next`). A table's
// own coordinates go on from 0, as before: a message's `i`, a turn's item's
// `n` in its turn, a message's image's `n` in its message. An event's `n`
// is the chat's counter `seq` plus 1 (`eventStep`). The database makes no
// number but the ids of a chat, a pick and a kind. The store gives a row's `n` as its `id` (`seq` for a
// diagnostic), and a chat's UUID, 16 bytes in the file, as text.
//
// One form of each statement for SQLite and MariaDB (docs/design.md, "The
// database"; lead, ec-dwjz, R2). Every statement, now and later, keeps
// these rules:
// - A write is plain: an insert, or an update or a delete by its key, with
//   bound values and no expression on a stored column. A rule of a row
//   that changes (a state, a count, a test of the row) is a pure function
//   of the core (`@everchat/core/rules`, `@everchat/core/wake`), which the
//   store calls between the read of the row by its key and the update of
//   the columns that changed (`transition`), under the chat's lock.
// - No `update ... returning` (MariaDB refuses it).
// - A list of pairs is `(a, b) in ((?, ?), ...)`, not `in (values ...)`.
// - A `sum` is cast to a whole number (`cast(... as signed)`): MariaDB's is
//   a decimal.
// - A number that the store writes passes the core's check first
//   (`numberFault`): every store refuses the same numbers, before the
//   transaction. Those that do not pass it (ec-10.4): the times that the
//   store reads from its clock and the sizes that it counts from a text;
//   a diagnostic's `created`, which the logger gives from its clock
//   (`addDiagnostics`); and a launch's `pid`, from the process
//   (`LaunchInput`). None comes from a model or a person.

import { Clock, Effect, Exit, Option, Schema } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import * as Inputs from "@everchat/core/inputs"
import {
  type Answered,
  type Approval,
  type ApprovalAnswer,
  type ApprovalEnd,
  ApprovalStatus,
  type CallEnd,
  type Change,
  Chats,
  ChatTaken,
  type Committed,
  type Event,
  Kind,
  KINDS,
  type Launch,
  type LaunchInput,
  LaunchLive,
  type Keyed,
  type MadeWake,
  type Message,
  type NewCall,
  type NewDiagnostic,
  type NewEvent,
  type NewMessage,
  type NewNode,
  type NewProgram,
  type NoteWrite,
  type OfferWrite,
  type NewUsage,
  type NewWake,
  NoChat,
  Node,
  Part,
  Pick,
  Reads,
  type Reading,
  type Running,
  SENDER_KEY,
  TOLD,
  Store,
  StoreError,
  type Turn,
  type TurnStart,
  type UsageFilter,
  type UsageRecord,
  type UnsettledWake,
  type View,
  ViewName,
  WAIT,
  type Wake,
  type WakeEnd,
  type WakeFilter,
  type WakeOf,
  type WakePend,
  type WakeRead,
  type WakeStop,
  WakeWhy
} from "@everchat/core/store"
import * as Rules from "@everchat/core/rules"
import { type CallRow as CallState, type ChatSwitch, firstFault, numberFault, refused, type Ruled, type TurnState } from "@everchat/core/rules"
import { changing, type TableName } from "@everchat/core/tables"
import * as Wakes from "@everchat/core/wake"

// Rows, as SQLite gives them
// --------------------------

const MessageRow = Schema.Struct({
  i: Schema.Int,
  kind: Kind,
  text: Schema.String,
  size: Schema.Int,
  more: Schema.Literals([0, 1]),
  line: Schema.NullOr(Schema.String),
  turn: Schema.NullOr(Schema.Int),
  call: Schema.NullOr(Schema.Int),
  launch: Schema.Int,
  created: Schema.Int
})

const ViewRow = Schema.Struct({
  name: ViewName,
  parts: Schema.fromJsonString(Schema.Array(Part)),
  batch: Schema.Literals([0, 1])
})

const ChatRow = Schema.Struct({
  uuid: Schema.Uint8Array,
  ...Pick.fields,
  goal: Schema.NullOr(Schema.String),
  draft: Schema.NullOr(Schema.String),
  taken: Schema.Int,
  seq: Schema.Int,
  wakeups: Schema.Literals([0, 1]),
  created: Schema.Int,
  updated: Schema.Int
})

const ImageRow = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  type: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  source: Schema.Literals(["person", "tool"]),
  created: Schema.Int,
  bytes: Schema.Uint8Array
})

const TurnRow = Schema.Struct({
  id: Schema.Int,
  agent: Schema.NullOr(Schema.Int),
  status: Schema.Literals(["running", "done", "stopped", "failed"]),
  ...Pick.fields,
  head: Schema.String,
  firstMsg: Schema.Int,
  launch: Schema.Int,
  created: Schema.Int,
  ended: Schema.NullOr(Schema.Int),
  why: Schema.NullOr(Schema.String),
  steps: Schema.NullOr(Schema.Int),
  tokens: Schema.NullOr(Schema.Int)
})

const TurnItemRow = Schema.Struct({
  n: Schema.Int,
  kind: Schema.Literals(["user", "turn", "back"]),
  body: Schema.String,
  created: Schema.Int
})

const CallRow = Schema.Struct({
  id: Schema.Int,
  turn: Schema.Int,
  parent: Schema.NullOr(Schema.Int),
  vendorId: Schema.NullOr(Schema.String),
  fn: Schema.String,
  input: Schema.String,
  output: Schema.NullOr(Schema.String),
  status: Schema.Literals(["running", "done", "failed", "denied", "cut", "pending"]),
  size: Schema.NullOr(Schema.Int),
  shown: Schema.NullOr(Schema.Int),
  created: Schema.Int,
  ended: Schema.NullOr(Schema.Int)
})

const ApprovalRow = Schema.Struct({
  id: Schema.Int,
  turn: Schema.Int,
  call: Schema.Int,
  fn: Schema.String,
  input: Schema.String,
  status: ApprovalStatus,
  who: Schema.NullOr(Schema.String),
  answer: Schema.NullOr(Schema.String),
  answered: Schema.NullOr(Schema.Int),
  output: Schema.NullOr(Schema.String),
  ended: Schema.NullOr(Schema.Int),
  msg: Schema.NullOr(Schema.Int),
  created: Schema.Int,
  updated: Schema.Int
})

// A wake-up's row, with `settled` as the flag of the file.
const WakeRow = Schema.Struct({
  id: Schema.Int,
  text: Schema.String,
  cron: Schema.NullOr(Schema.String),
  at: Schema.NullOr(Schema.Int),
  zone: Schema.String,
  first: Schema.Int,
  turn: Schema.NullOr(Schema.Int),
  call: Schema.NullOr(Schema.Int),
  due: Schema.NullOr(Schema.Int),
  slot: Schema.NullOr(Schema.Int),
  pending: Schema.NullOr(Schema.Int),
  missed: Schema.Int,
  fired: Schema.Int,
  lastTurn: Schema.NullOr(Schema.Int),
  settled: Schema.Literals([0, 1]),
  failed: Schema.Int,
  stopped: Schema.NullOr(Schema.Int),
  why: Schema.NullOr(WakeWhy),
  stopCall: Schema.NullOr(Schema.Int),
  created: Schema.Int,
  updated: Schema.Int
})

// A wake-up whose end is not counted, with its last turn's status and why.
const UnsettledRow = Schema.Struct({
  ...WakeRow.fields,
  turnStatus: Schema.Literals(["running", "done", "stopped", "failed"]),
  turnWhy: Schema.NullOr(Schema.String)
})

// A wake-up with the call of a program that made it or stopped it.
const WakeOfRow = Schema.Struct({
  ...WakeRow.fields,
  way: Schema.Literals(["made", "stopped"]),
  byCall: Schema.Int
})

const SERVED = Schema.Literals(["turn", "compaction", "goal"])

const UsageRow = Schema.Struct({
  id: Schema.Int,
  served: SERVED,
  turn: Schema.NullOr(Schema.Int),
  nodeL: Schema.NullOr(Schema.Int),
  nodeI: Schema.NullOr(Schema.Int),
  ...Pick.fields,
  request: Schema.NullOr(Schema.String),
  input: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
  output: Schema.Int,
  searches: Schema.Int,
  micros: Schema.NullOr(Schema.Int),
  expected: Schema.NullOr(Schema.Int),
  created: Schema.Int
})

const UsageTotalRow = Schema.Struct({
  served: SERVED,
  requests: Schema.Int,
  input: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
  output: Schema.Int
})

const LaunchRow = Schema.Struct({
  id: Schema.Int,
  pid: Schema.Int,
  host: Schema.String,
  cwd: Schema.String,
  version: Schema.String,
  created: Schema.Int,
  ended: Schema.NullOr(Schema.Int),
  why: Schema.NullOr(Schema.String)
})

const LevelRow = Schema.Struct({ l: Schema.Int, built: Schema.Int })

// An event's row, with the program of a `call` and the end of an `end`.
const EventRow = Schema.Struct({
  n: Schema.Int,
  type: Schema.Literals(["accepted", "start", "call", "message", "end"]),
  turn: Schema.NullOr(Schema.Int),
  call: Schema.NullOr(Schema.Int),
  msg: Schema.NullOr(Schema.Int),
  msgLast: Schema.NullOr(Schema.Int),
  program: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.Literals(["running", "done", "stopped", "failed"])),
  why: Schema.NullOr(Schema.String)
})

const DiagnosticRow = Schema.Struct({
  seq: Schema.Int,
  level: Schema.Literals(["debug", "info", "warn", "error"]),
  source: Schema.String,
  text: Schema.String,
  launch: Schema.Int,
  created: Schema.Int
})

const decodeDiagnostics = Schema.decodeUnknownEffect(Schema.Array(DiagnosticRow))
const decodeUsage = Schema.decodeUnknownEffect(Schema.Array(UsageRow))
const decodeUsageTotals = Schema.decodeUnknownEffect(Schema.Array(UsageTotalRow))
const decodeLaunches = Schema.decodeUnknownEffect(Schema.Array(LaunchRow))
const decodeLevels = Schema.decodeUnknownEffect(Schema.Array(LevelRow))
const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(EventRow))
const decodeTurns = Schema.decodeUnknownEffect(Schema.Array(TurnRow))
const decodeTurnItems = Schema.decodeUnknownEffect(Schema.Array(TurnItemRow))
const decodeCalls = Schema.decodeUnknownEffect(Schema.Array(CallRow))
const decodeApprovals = Schema.decodeUnknownEffect(Schema.Array(ApprovalRow))
const decodeWakes = Schema.decodeUnknownEffect(Schema.Array(WakeRow))
const decodeUnsettled = Schema.decodeUnknownEffect(Schema.Array(UnsettledRow))
const decodeWakesOf = Schema.decodeUnknownEffect(Schema.Array(WakeOfRow))
const decodeMessages = Schema.decodeUnknownEffect(Schema.Array(MessageRow))
const decodeNodes = Schema.decodeUnknownEffect(Schema.Array(Node))
const decodeViews = Schema.decodeUnknownEffect(Schema.Array(ViewRow))
const decodeChats = Schema.decodeUnknownEffect(Schema.Array(ChatRow))
const decodeImages = Schema.decodeUnknownEffect(Schema.Array(ImageRow))

const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).length

// SQLite takes at most 32,766 values in one statement.
const KEYS_PER_QUERY = 10_000

export const failed = (op: string) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.mapError(self, (cause) => new StoreError({ op, cause }))

// Runs `statement`, an insert: true when it wrote, false when a row with its
// unique key was there. Both databases end only the statement then, not the
// transaction; on MariaDB (1062) an insert of the same key that another
// connection has not committed was waited for first.
export const inserted = <E, R>(statement: Effect.Effect<unknown, SqlError.SqlError | E, R>) =>
  statement.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error): error is SqlError.SqlError => SqlError.isSqlError(error) && error.reason._tag === "UniqueViolation",
      () => Effect.succeed(false)
    )
  )

// The one row of a query that must give one row. None, or more than one, is
// a defect: a read that lost its chat's `=` could still give the right row
// first, by the order of the file, and pass.
export const only = <A>(rows: ReadonlyArray<A>): Effect.Effect<A> => {
  const row = rows[0]
  return row === undefined
    ? Effect.die(new Error("the store expected one row and got none"))
    : rows.length > 1
    ? Effect.die(new Error(`the store expected one row and got ${rows.length}`))
    : Effect.succeed(row)
}

// The chat
// --------

// The chat that a store is bound to: its tenant, and its id in the file.
export interface Bound {
  readonly tenant: Uint8Array
  readonly chat: number
}

// A UUID as 16 bytes, and back as text (8-4-4-4-12, lower case).
export const uuidBytes = (uuid: string): Uint8Array => Uint8Array.from(uuid.replaceAll("-", "").match(/../g) ?? [], (hex) => parseInt(hex, 16))
export const uuidText = (bytes: Uint8Array): string => {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")
}

// A UUID that comes in as text, as 16 bytes; none for a text that is no
// UUID.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const parsed = (text: string): Option.Option<Uint8Array> => (UUID.test(text) ? Option.some(uuidBytes(text)) : Option.none())

// The chat of `tenant` whose UUID is `uuid`. A chat is found by its tenant
// and its UUID (here, and in `newChat` with its pick too), never by its UUID
// alone.
export const find = (sql: SqlClient.SqlClient, tenant: Uint8Array, uuid: Uint8Array) =>
  Effect.map(
    sql<{ id: number }>`select id from everchat_chat where tenant = ${tenant} and uuid = ${uuid}`,
    (rows) => Option.map(Option.fromUndefinedOr(rows[0]), (row): Bound => ({ tenant, chat: row.id }))
  )

// The chat of the tenant `tenant` and the UUID `chat`, both as text. One
// answer, `NoChat`, for a text that is no UUID, a UUID that no chat has,
// and a chat of another tenant.
const chatOf = (sql: SqlClient.SqlClient, tenant: string, chat: string) =>
  Effect.gen(function*() {
    const ids = Option.all([parsed(tenant), parsed(chat)])
    const found = Option.isSome(ids) ? yield* find(sql, ids.value[0], ids.value[1]) : Option.none<Bound>()
    return Option.isSome(found) ? found.value : yield* new NoChat()
  })

// The dialect
// -----------

// What a database of the store says in its own way (lead, ec-dwjz, R3): the
// only place where SQLite and MariaDB differ. A store reads one, at its
// build (`Dialect`, below), and uses it for all of its life.
//
// - `pickOf`: the id of a pick in the shared list, made when it is not
//   there.
// - `putView`: a view's row, made or changed by its key `(chat, name)`.
// - `version`: the number that changes when another connection writes
//   (`Reads.version`).
// - `ownerLive`: whether the owner of a launch that is not ended (`open`,
//   of the chat that a launch takes) still has the chat; then the launch
//   is refused (`LaunchLive`), else that launch is closed as a crash.
// - `snapshotBegin`: the text that begins the transaction of a snapshot
//   (`Reading.snapshot`), one state of the database for all its reads;
//   none: the driver's `BEGIN` (SQLite's, whose deferred transaction reads
//   one state). MariaDB's session reads at READ COMMITTED, where each
//   statement sees what committed before it, so its snapshot sets
//   REPEATABLE READ for that one transaction.
// - `beforeWrite`: run as the first statement of the transaction of each
//   write, given the store's tenant and chat (`writer`); none: a write runs
//   as it is, in its own transaction or in none. With no chat yet (lead,
//   ec-9qt2rc, W6), given null: the first statement of the launch's
//   transaction of `open`, before its chat is found, and of the
//   transaction of `Chats.make`; it then checks what needs no chat (on
//   MariaDB the lease's epoch), and a failure of it writes nothing and
//   fails the launch or the make.
export interface Dialect {
  readonly pickOf: (sql: SqlClient.SqlClient, pick: Pick) => Effect.Effect<number, SqlError.SqlError>
  readonly putView: (sql: SqlClient.SqlClient, row: ViewWrite) => Effect.Effect<void, SqlError.SqlError>
  readonly version: (sql: SqlClient.SqlClient) => Effect.Effect<number, SqlError.SqlError | StoreError>
  readonly ownerLive: (open: { readonly pid: number; readonly host: string }, input: LaunchInput) => Effect.Effect<boolean>
  readonly snapshotBegin?: string | undefined
  readonly beforeWrite?: ((sql: SqlClient.SqlClient, bound: Bound | null) => Effect.Effect<void, SqlError.SqlError | StoreError>) | undefined
}

// A view's row as the store writes it.
export interface ViewWrite {
  readonly chat: number
  readonly name: ViewName
  readonly parts: string // JSON
  readonly batch: 0 | 1
  readonly created: number
  readonly updated: number
}

// The writer of a store whose tenant and chat are `bound` (lead, ec-dwjz,
// R4): every member that writes goes through it, a read never. A write is
// flat (store.ts, "One event, one transaction"): `"transaction"`, the
// member's statements in one transaction of their own; `"statement"`, one
// statement, in no transaction. The member's body is the store's own
// statements, one after another: it calls no other member, so it opens no
// savepoint. With the dialect's `beforeWrite` (lead, ec-9e7436, W1), each
// write is a transaction that runs it as its first statement, and writes
// nothing when it fails.
//
// An error of a statement fails the body, and the transaction rolls back
// whole; nothing in the store catches it and goes on. An interruption of
// the body rolls it back too (Effect's `withTransaction`).
export const writer = (sql: SqlClient.SqlClient, dialect: Dialect, bound: Bound) => {
  const before = dialect.beforeWrite
  return <A, E, R>(how: "transaction" | "statement", effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError.SqlError | StoreError, R> => {
    if (before === undefined) return how === "transaction" ? sql.withTransaction(effect) : effect
    return sql.withTransaction(Effect.andThen(before(sql, bound), effect))
  }
}

// The tables whose rows the program numbers with `n`, from 1 in each chat.
type Numbered =
  | "everchat_launch"
  | "everchat_head"
  | "everchat_turn"
  | "everchat_call"
  | "everchat_image"
  | "everchat_usage"
  | "everchat_log"
  | "everchat_approval"
  | "everchat_wake"

// The next numbers
// ----------------
// Each number that the store makes for a new row (an `n`, a message's
// `i`, an event's `n`) is the largest that the chat has, read as it is
// (`max(...)`, or the chat's `seq`) and decoded as a whole number, with 1
// added here, not in SQL: past 2^53 - 1 a sum of SQL is no longer exact,
// and MariaDB's driver gives it as a text. The first and the last number
// that a write takes (`count` of them) pass `numberFault`, so both stores
// refuse a write past 2^53 - 1 the same way, and write nothing (ec-11.6,
// ec-11.9). The first is checked alone: 2^53 + 1 - 1 is 2^53 - 1 in
// JavaScript, as 2^53 + 1 rounds to 2^53. A count of 0 takes none, and
// gives the next number unchecked (the count of the chat's messages). Only
// inside the transaction of the write that takes it.
const Largest = Schema.Struct({ last: Schema.NullOr(Schema.Int) })
const after = (what: string, start: number, count = 1) => (rows: ReadonlyArray<unknown>) =>
  Effect.gen(function*() {
    const { last } = yield* Schema.decodeUnknownEffect(Largest)(yield* only(rows))
    const first = last === null ? start : last + 1
    const fault = count === 0 ? null : numberFault(what, first, "whole") ?? numberFault(what, first + (count - 1), "whole")
    return fault === null ? first : yield* Effect.fail(new Error(fault))
  })

// The first of the next `count` numbers `n` of the chat in `table`, from 1.
const next = (sql: SqlClient.SqlClient, chat: number, table: Numbered, count = 1) =>
  Effect.flatMap(sql.unsafe(`select max(n) as last from ${table} where chat = ?`, [chat]), after(`the next n of ${table}`, 1, count))

// The first of the chat's next `count` messages' ids, from 0. With a count
// of 0, the count of the chat's messages.
const nextMessage = (sql: SqlClient.SqlClient, chat: number, count: number) =>
  Effect.flatMap(sql`select max(i) as last from everchat_msg where chat = ${chat}`, after("the next i of everchat_msg", 0, count))

// The usage of the rows that `rest` names (the text after `where`), each
// with its pick.
const usageRows = (sql: SqlClient.SqlClient, rest: string, params: ReadonlyArray<number>) =>
  Effect.gen(function*() {
    const rows = yield* sql.unsafe(
      `select u.n as id, u.served, u.turn, u.node_l as nodeL, u.node_i as nodeI, p.vendor, p.model, p.effort, p.speed,
              u.request, u.input, u.cache_read as cacheRead, u.cache_write as cacheWrite, u.output, u.searches,
              u.micros, u.expected, u.created
       from everchat_usage u join everchat_pick p on p.id = u.pick
       where ${rest}`,
      params
    )
    return (yield* decodeUsage(rows)).map(({ effort, model, nodeI, nodeL, speed, vendor, ...rest }): UsageRecord => ({
      ...rest,
      node: nodeL === null || nodeI === null ? null : [nodeL, nodeI],
      pick: { vendor, model, effort, speed }
    }))
  })

// A turn with its pick and its head. `rest` goes on with ` and ...` or
// ` order by ...`; the chat is the first parameter.
const TURN = `select t.n as id, t.agent, t.status, p.vendor, p.model, p.effort, p.speed, h.body as head,
                     t.first_msg as firstMsg, t.launch, t.created, t.ended, t.why, t.steps, t.tokens
              from everchat_turn t join everchat_pick p on p.id = t.pick
                   join everchat_head h on h.chat = t.chat and h.n = t.head
              where t.chat = ?`

const turnRows = (sql: SqlClient.SqlClient, chat: number, rest: string, params: ReadonlyArray<number>) =>
  Effect.gen(function*() {
    const rows = yield* sql.unsafe(TURN + rest, [chat, ...params])
    return (yield* decodeTurns(rows)).map(({ effort, model, speed, vendor, ...rest }): Turn => ({ ...rest, pick: { vendor, model, effort, speed } }))
  })

// A call. `rest` goes on as in TURN; the chat is the first parameter.
const CALL = "select n as id, turn, parent, vendor_id as vendorId, fn, input, output, status, size, shown, created, ended from everchat_call where chat = ?"

// An approval. `rest` goes on as in TURN; the chat is the first parameter.
const APPROVAL = `select a.n as id, a.turn, a.call, a.fn, a.input, a.status, a.who, a.answer, a.answered, a.output, a.ended, a.msg,
                         a.created, a.updated
                  from everchat_approval a
                  where a.chat = ?`

// The approvals of the chat `chat`; `rest` goes on as in TURN.
const approvalRows = (sql: SqlClient.SqlClient, chat: number, rest: string, params: ReadonlyArray<string | number>) =>
  Effect.map(Effect.flatMap(sql.unsafe(APPROVAL + rest, [chat, ...params]), decodeApprovals), (rows): Array<Approval> => [...rows])

// The columns of a wake-up's row (`w`), as `Wake` names them.
const WAKE_COLUMNS = `w.n as id, w.text, w.cron, w.at, w.zone, w.first, w.turn, w.call, w.due, w.slot, w.pending, w.missed, w.fired,
                      w.last_turn as lastTurn, w.settled, w.failed, w.stopped, w.why, w.stop_call as stopCall, w.created, w.updated`

// A wake-up. `rest` goes on as in TURN; the chat is the first parameter.
const WAKE = `select ${WAKE_COLUMNS}
              from everchat_wake w
              where w.chat = ?`

// A row of the file as a `Wake`.
const wakeOfRow = <A extends typeof WakeRow.Type>(row: A): Wake => ({
  id: row.id,
  text: row.text,
  cron: row.cron,
  at: row.at,
  zone: row.zone,
  first: row.first,
  turn: row.turn,
  call: row.call,
  due: row.due,
  slot: row.slot,
  pending: row.pending,
  missed: row.missed,
  fired: row.fired,
  lastTurn: row.lastTurn,
  settled: row.settled === 1,
  failed: row.failed,
  stopped: row.stopped,
  why: row.why,
  stopCall: row.stopCall,
  created: row.created,
  updated: row.updated
})

// The wake-ups of the chat `chat`; `rest` goes on as in TURN.
const wakeRows = (sql: SqlClient.SqlClient, chat: number, rest: string, params: ReadonlyArray<string | number>) =>
  Effect.map(Effect.flatMap(sql.unsafe(WAKE + rest, [chat, ...params]), decodeWakes), (rows): Array<Wake> => rows.map(wakeOfRow))

// The condition that the chat's wake-ups are on (`/wakeups`), for a
// statement on `everchat_wake`: its one parameter is the chat.
const ON = "exists (select 1 from everchat_chat where id = ? and wakeups = 1)"
// The reads
// ---------

// The reads of the chat `bound`.
export const reading = (sql: SqlClient.SqlClient, dialect: Dialect, { chat: id, tenant }: Bound): Reading => {
  const chat = Effect.gen(function*() {
    const rows = yield* sql`
      select c.uuid, p.vendor, p.model, p.effort, p.speed, c.goal, c.draft, c.taken, c.seq, c.wakeups, c.created, c.updated
      from everchat_chat c join everchat_pick p on p.id = c.pick
      where c.tenant = ${tenant} and c.id = ${id}`
    const row = yield* only(yield* decodeChats(rows))
    const { effort, model, speed, uuid, vendor, wakeups, ...rest } = row
    return { uuid: uuidText(uuid), ...rest, wakeups: wakeups === 1, pick: { vendor, model, effort, speed } }
  }).pipe(failed("chat"), Effect.withSpan("Store.chat"))

  const count = nextMessage(sql, id, 0).pipe(failed("count"), Effect.withSpan("Store.count"))

  // The events after `after`, then the messages that they name, in one
  // transaction: one state of the database, so that no event names a
  // message that the answer lacks. A `call` takes its program from its
  // call's row, an `end` its status and why from its turn's row (an ended
  // turn's row does not change). Each join names the chat on both sides.
  // A number given twice, or a row that lacks what its event reports, is a
  // defect: a read that lost its chat's `=` could still give the right rows
  // first, by the order of the file, and pass.
  const eventsAfter = Effect.fn("Store.eventsAfter")(function*(after: number, limit: number) {
    if (!Number.isSafeInteger(after) || after < 0) {
      return yield* Effect.die(new Error(`eventsAfter: after must be an integer from 0, and it is ${after}`))
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      return yield* Effect.die(new Error(`eventsAfter: limit must be an integer from 1 to 1000, and it is ${limit}`))
    }
    return yield* sql.withTransaction(Effect.gen(function*() {
      const rows = yield* decodeEvents(yield* sql`
        select e.n, e.type, e.turn, e.call, e.msg, e.msg_last as msgLast, c.input as program, t.status, t.why
        from everchat_event e
        left join everchat_call c on c.chat = e.chat and c.n = e.call and e.type = 'call'
        left join everchat_turn t on t.chat = e.chat and t.n = e.turn and e.type = 'end'
        where e.chat = ${id} and e.n > ${after}
        order by e.n
        limit ${limit}`)
      const named = rows.flatMap((row) => (row.msg === null || row.msgLast === null ? [] : [row.msg, row.msgLast]))
      const low = Math.min(...named)
      const high = Math.max(...named)
      const found = named.length === 0 ? [] : (yield* decodeMessages(yield* sql`
        select m.i, k.name as kind, m.text, m.size, m.more, m.line, m.turn, m.call, m.launch, m.created
        from everchat_msg m join everchat_kind k on k.id = m.kind
        where m.chat = ${id} and m.i >= ${low} and m.i <= ${high}
        order by m.i`)).map((row): Message => ({ ...row, more: row.more === 1 }))
      if (found.length !== (named.length === 0 ? 0 : high - low + 1) || found.some((message, k) => message.i !== low + k)) {
        return yield* Effect.die(new Error(`the store expected the messages ${low} to ${high} once each, and got ${found.length}`))
      }
      const events: Array<Event> = []
      for (const row of rows) {
        const { msg, msgLast, n, turn } = row
        const last = events.at(-1)?.n ?? after
        const event: Event | null = n <= last
          ? null
          : (row.type === "accepted" || row.type === "message") && msg !== null && msgLast !== null
          ? row.type === "accepted"
            ? { type: "accepted", n, messages: found.slice(msg - low, msgLast - low + 1) }
            : msg === msgLast
            ? { type: "message", n, message: found[msg - low]! }
            : null
          : row.type === "start" && turn !== null
          ? { type: "start", n, turn }
          : row.type === "call" && turn !== null && row.call !== null && row.program !== null
          ? { type: "call", n, turn, call: row.call, program: row.program }
          : row.type === "end" && turn !== null && row.status !== null && row.status !== "running"
          ? { type: "end", n, turn, status: row.status, why: row.why }
          : null
        if (event === null) {
          return yield* Effect.die(new Error(`the store could not read the event ${n} (${row.type}) after ${last}`))
        }
        events.push(event)
      }
      return events
    }))
  }, failed("eventsAfter"))

  const messages = Effect.fn("Store.messages")(function*(from: number, to: number) {
    const rows = yield* sql`
      select m.i, k.name as kind, m.text, m.size, m.more, m.line, m.turn, m.call, m.launch, m.created
      from everchat_msg m join everchat_kind k on k.id = m.kind
      where m.chat = ${id} and m.i >= ${from} and m.i < ${to}
      order by m.i`
    return (yield* decodeMessages(rows)).map((row): Message => ({ ...row, more: row.more === 1 }))
  }, failed("messages"))

  const messagesAfter = Effect.fn("Store.messagesAfter")(function*(after: number, kinds: ReadonlyArray<Kind>) {
    const rows = yield* sql`
      select m.i, k.name as kind, m.text, m.size, m.more, m.line, m.turn, m.call, m.launch, m.created
      from everchat_msg m join everchat_kind k on k.id = m.kind
      where m.chat = ${id} and m.i > ${after} and ${sql.in("m.kind", kinds.map((kind) => KINDS[kind]))}
      order by m.i`
    return (yield* decodeMessages(rows)).map((row): Message => ({ ...row, more: row.more === 1 }))
  }, failed("messagesAfter"))

  // The message of a key, on one state of the database: its first page by
  // its key (the index (chat, sender_key)), its pages from there up to the
  // first that does not continue (`more` 0), and its `accepted` event (the
  // index (chat, msg)). Each statement names the chat. A second row for the
  // key, a message with no last page, and no `accepted` event (or two) are
  // a defect: a statement that lost its chat's `=` could still give the
  // right row first, by the order of the file, and pass. A key of another
  // form than `append` takes (`SENDER_KEY`) is none, before any statement:
  // no message has it, and the database never compares it (MariaDB's
  // column pads a key with spaces and refuses one that is not ASCII).
  const keyed = Effect.fn("Store.keyed")(function*(key: string) {
    if (!SENDER_KEY.test(key)) return Option.none<Keyed>()
    return yield* sql.withTransaction(Effect.gen(function*() {
      const firsts = yield* sql<{ i: number }>`select i from everchat_msg where chat = ${id} and sender_key = ${key}`
      if (firsts.length === 0) return Option.none<Keyed>()
      const { i: first } = yield* only(firsts)
      const { last } = yield* only(
        yield* sql<{ last: number | null }>`select min(i) as last from everchat_msg where chat = ${id} and i >= ${first} and more = 0`
      )
      if (last === null) {
        return yield* Effect.die(new Error(`the store expected the last page of the message ${first}, and found none`))
      }
      const pages = (yield* decodeMessages(yield* sql`
        select m.i, k.name as kind, m.text, m.size, m.more, m.line, m.turn, m.call, m.launch, m.created
        from everchat_msg m join everchat_kind k on k.id = m.kind
        where m.chat = ${id} and m.i >= ${first} and m.i <= ${last}
        order by m.i`)).map((row): Message => ({ ...row, more: row.more === 1 }))
      const { n } = yield* only(
        yield* sql<{ n: number }>`select n from everchat_event where chat = ${id} and type = 'accepted' and msg = ${first}`
      )
      return Option.some<Keyed>({ messages: pages, accepted: n })
    }))
  }, failed("keyed"))

  const imagesOf = Effect.fn("Store.imagesOf")(function*(i: number) {
    const rows = yield* sql<{ image: number }>`select image from everchat_msg_image where chat = ${id} and msg = ${i} order by n`
    return rows.map((row) => row.image)
  }, failed("imagesOf"))

  const node = Effect.fn("Store.node")(function*(l: number, i: number) {
    const rows = yield* sql`select l, i, text, size, created from everchat_node where chat = ${id} and l = ${l} and i = ${i}`
    return Option.fromUndefinedOr((yield* decodeNodes(rows))[0])
  }, failed("node"))

  const nodes = Effect.fn("Store.nodes")(function*(parts: ReadonlyArray<Part>) {
    const found: Array<Node> = []
    for (let at = 0; at < parts.length; at += KEYS_PER_QUERY) {
      const some = parts.slice(at, at + KEYS_PER_QUERY)
      const rows = yield* sql.unsafe(
        `select l, i, text, size, created from everchat_node
         where chat = ? and (l, i) in (${some.map(() => "(?, ?)").join(", ")})`,
        [id, ...some.flat()]
      )
      found.push(...(yield* decodeNodes(rows)))
    }
    return found
  }, failed("nodes"))

  const view = Effect.fn("Store.view")(function*(name: ViewName) {
    const rows = yield* decodeViews(yield* sql`select name, parts, batch from everchat_view where chat = ${id} and name = ${name}`)
    return Option.map(Option.fromUndefinedOr(rows[0]), (row): View => ({ ...row, batch: row.batch === 1 }))
  }, failed("view"))

  const image = Effect.fn("Store.image")(function*(n: number) {
    const rows = yield* sql`
      select n as id, name, type, width, height, source, created, bytes from everchat_image where chat = ${id} and n = ${n}`
    return Option.fromUndefinedOr((yield* decodeImages(rows))[0])
  }, failed("image"))

  const head = Effect.fn("Store.head")(function*(n: number) {
    const rows = yield* sql<{ body: string }>`select body from everchat_head where chat = ${id} and n = ${n}`
    return Option.map(Option.fromUndefinedOr(rows[0]), (row) => row.body)
  }, failed("head"))

  const runningTurns = Effect.fn("Store.runningTurns")(function*(agent: number | null) {
    return yield* (agent === null
      ? turnRows(sql, id, " and t.status = 'running' and t.agent is null order by t.n", [])
      : turnRows(sql, id, " and t.status = 'running' and t.agent = ? order by t.n", [agent]))
  }, failed("runningTurns"))

  const turnItems = Effect.fn("Store.turnItems")(function*(turn: number) {
    return [...(yield* decodeTurnItems(yield* sql`select n, kind, body, created from everchat_turn_item where chat = ${id} and turn = ${turn} order by n`))]
  }, failed("turnItems"))

  const calls = Effect.fn("Store.calls")(function*(turn: number) {
    return [...(yield* decodeCalls(
      yield* sql.unsafe(CALL + " and turn = ? order by n", [id, turn])
    ))]
  }, failed("calls"))

  const call = Effect.fn("Store.call")(function*(n: number) {
    const rows = yield* decodeCalls(
      yield* sql.unsafe(CALL + " and n = ?", [id, n])
    )
    return Option.fromUndefinedOr(rows[0])
  }, failed("call"))

  const approval = Effect.fn("Store.approval")(function*(n: number) {
    return Option.fromUndefinedOr((yield* approvalRows(sql, id, " and a.n = ?", [n]))[0])
  }, failed("approval"))

  const approvalOf = Effect.fn("Store.approvalOf")(function*(call: number) {
    return Option.fromUndefinedOr((yield* approvalRows(sql, id, " and a.call = ?", [call]))[0])
  }, failed("approvalOf"))

  // No state given: all of them; an empty list: none.
  const approvals = Effect.fn("Store.approvals")(function*(statuses?: ReadonlyArray<ApprovalStatus>) {
    if (statuses === undefined) return yield* approvalRows(sql, id, " order by a.n", [])
    if (statuses.length === 0) return []
    return yield* approvalRows(sql, id, ` and a.status in (${statuses.map(() => "?").join(", ")}) order by a.n`, statuses)
  }, failed("approvals"))

  // The join names the chat on both sides.
  const approvalsOf = Effect.fn("Store.approvalsOf")(function*(program: number) {
    return yield* approvalRows(
      sql,
      id,
      " and exists (select 1 from everchat_call c where c.chat = a.chat and c.chat = ? and c.n = a.call and c.parent = ?) order by a.n",
      [id, program]
    )
  }, failed("approvalsOf"))

  const untoldApprovals = Effect.fn("Store.untoldApprovals")(function*() {
    return yield* approvalRows(sql, id, ` and a.msg is null and a.status in (${TOLD.map(() => "?").join(", ")}) order by a.n`, TOLD)
  }, failed("untoldApprovals"))

  // All the rows, or the active ones (`stopped` null), or the stopped ones.
  const wakes = Effect.fn("Store.wakes")(function*(filter?: WakeFilter) {
    const active = filter?.active
    const where = active === undefined ? "" : active ? " and stopped is null" : " and stopped is not null"
    return yield* wakeRows(sql, id, where + " order by n", [])
  }, failed("wakes"))

  // The chat's switch is read in the statement of the rows (`ON`), so that
  // the rows and the switch are one state of the file.
  const dueWakes = Effect.fn("Store.dueWakes")(function*(now: number) {
    return yield* wakeRows(sql, id, ` and stopped is null and due <= ? and ${ON} order by due, n`, [now, id])
  }, failed("dueWakes"))

  const pendingWake = Effect.fn("Store.pendingWake")(function*() {
    const rows = yield* wakeRows(sql, id, ` and stopped is null and settled = 1 and pending is not null and ${ON} order by pending, n limit 1`, [id])
    return Option.fromUndefinedOr(rows[0])
  }, failed("pendingWake"))

  // A message is counted at its last page (`more` 0), so a message of many
  // pages counts once.
  const fires = Effect.fn("Store.fires")(function*(since: number) {
    const [row] = yield* sql<{ n: number }>`
      select count(*) as n from everchat_msg where chat = ${id} and kind = ${KINDS.wake} and more = 0 and created >= ${since}`
    return row!.n
  }, failed("fires"))

  // Each join names the chat on both sides. The switch is not read: an
  // end is counted while the chat's wake-ups are off (lead, ec-hvsq7, M13).
  const unsettledWakes = Effect.fn("Store.unsettledWakes")(function*() {
    const rows = yield* sql.unsafe(
      `select ${WAKE_COLUMNS}, t.status as turnStatus, t.why as turnWhy
       from everchat_wake w join everchat_turn t on t.chat = w.chat and t.n = w.last_turn
       where w.chat = ? and t.chat = ? and w.settled = 0
       order by w.n`,
      [id, id]
    )
    return (yield* decodeUnsettled(rows)).map((row): UnsettledWake => ({ wake: wakeOfRow(row), status: row.turnStatus, why: row.turnWhy }))
  }, failed("unsettledWakes"))

  // The rows that a function of the program made (`call`) and those that one
  // stopped (`stop_call`), as `approvalsOf` finds an approval's call, in one
  // statement: one state of the file. Each join names the chat on both
  // sides.
  const wakesOf = Effect.fn("Store.wakesOf")(function*(program: number) {
    const by = (column: "call" | "stop_call", what: "made" | "stopped") =>
      `select ${WAKE_COLUMNS}, '${what}' as way, c.n as byCall
       from everchat_wake w join everchat_call c on c.chat = w.chat and c.n = w.${column}
       where w.chat = ? and c.chat = ? and c.parent = ?`
    const rows = yield* sql.unsafe(`${by("call", "made")} union all ${by("stop_call", "stopped")} order by byCall, id`, [id, id, program, id, id, program])
    return (yield* decodeWakesOf(rows)).map((row): WakeOf => ({ wake: wakeOfRow(row), by: row.way, call: row.byCall }))
  }, failed("wakesOf"))

  const endedRunTags = Effect.gen(function*() {
    const rows = yield* sql<{ tag: string }>`select distinct run_tag as tag from everchat_launch where chat = ${id} and ended is not null`
    return rows.map((row) => row.tag)
  }).pipe(failed("endedRunTags"), Effect.withSpan("Store.endedRunTags"))

  const diagnostics = Effect.fn("Store.diagnostics")(function*(after = 0, limit = 1000) {
    return [...(yield* decodeDiagnostics(
      yield* sql`select n as seq, level, source, text, launch, created from everchat_log where chat = ${id} and n > ${after} order by n limit ${limit}`
    ))]
  }, failed("diagnostics"))

  const lastDiagnostics = Effect.fn("Store.lastDiagnostics")(function*(limit: number) {
    return [...(yield* decodeDiagnostics(
      yield* sql`select n as seq, level, source, text, launch, created from everchat_log where chat = ${id} order by n desc limit ${limit}`
    ))].reverse()
  }, failed("lastDiagnostics"))

  const nodesIn = Effect.fn("Store.nodesIn")(function*(l: number, from: number, to: number) {
    return [...(yield* decodeNodes(
      yield* sql`select l, i, text, size, created from everchat_node where chat = ${id} and l = ${l} and i >= ${from} and i < ${to} order by i`
    ))]
  }, failed("nodesIn"))

  const levels = Effect.gen(function*() {
    return [...(yield* decodeLevels(yield* sql`select l, count(*) as built from everchat_node where chat = ${id} group by l order by l`))]
  }).pipe(failed("levels"), Effect.withSpan("Store.levels"))

  const turn = Effect.fn("Store.turn")(function*(n: number) {
    return Option.fromUndefinedOr((yield* turnRows(sql, id, " and t.n = ?", [n]))[0])
  }, failed("turn"))

  const turns = Effect.fn("Store.turns")(function*(before: number | null, limit: number) {
    return yield* (before === null
      ? turnRows(sql, id, " order by t.n desc limit ?", [limit])
      : turnRows(sql, id, " and t.n < ? order by t.n desc limit ?", [before, limit]))
  }, failed("turns"))

  const usage = Effect.fn("Store.usage")(function*(filter: UsageFilter = {}) {
    const where: Array<string> = ["u.chat = ?"]
    const params: Array<number> = [id]
    if (filter.turn !== undefined) {
      where.push("u.turn = ?")
      params.push(filter.turn)
    }
    if (filter.node !== undefined) {
      where.push("u.node_l = ? and u.node_i = ?")
      params.push(...filter.node)
    }
    if (filter.before !== undefined) {
      where.push("u.n < ?")
      params.push(filter.before)
    }
    return yield* usageRows(sql, `${where.join(" and ")} order by u.n desc limit ?`, [...params, filter.limit ?? 1000])
  }, failed("usage"))

  const usageAfter = Effect.fn("Store.usageAfter")(function*(after: number, limit: number) {
    if (!Number.isSafeInteger(after) || after < 0) {
      return yield* Effect.die(new Error(`usageAfter: after must be an integer from 0, and it is ${after}`))
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      return yield* Effect.die(new Error(`usageAfter: limit must be an integer from 1 to 1000, and it is ${limit}`))
    }
    return yield* usageRows(sql, "u.chat = ? and u.n > ? order by u.n limit ?", [id, after, limit])
  }, failed("usageAfter"))

  const usageTotals = Effect.gen(function*() {
    return [...(yield* decodeUsageTotals(
      yield* sql`
        select served, count(*) as requests, cast(sum(input) as signed) as input,
               cast(sum(cache_read) as signed) as cacheRead, cast(sum(cache_write) as signed) as cacheWrite,
               cast(sum(output) as signed) as output
        from everchat_usage where chat = ${id} group by served order by served`
    ))]
  }).pipe(failed("usageTotals"), Effect.withSpan("Store.usageTotals"))

  const launches = Effect.fn("Store.launches")(function*(limit: number) {
    return [...(yield* decodeLaunches(
      yield* sql`select n as id, pid, host, cwd, version, created, ended, why from everchat_launch where chat = ${id} order by n desc limit ${limit}`
    ))]
  }, failed("launches"))

  const version = dialect.version(sql).pipe(failed("version"), Effect.withSpan("Store.version"))

  // One transaction, begun by the dialect's `snapshotBegin` where it has
  // one: its reads see one state.
  const begin = dialect.snapshotBegin
  const snapshot = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | StoreError, R> =>
    Effect.mapError(
      begin === undefined ? sql.withTransaction(effect) : Effect.provideService(sql.withTransaction(effect), SqlClient.BeginTransaction, begin),
      (error): E | StoreError => (SqlError.isSqlError(error) ? new StoreError({ op: "snapshot", cause: error }) : error)
    )

  return {
    snapshot,
    version,
    chat,
    eventsAfter,
    count,
    messages,
    messagesAfter,
    imagesOf,
    keyed,
    node,
    nodes,
    nodesIn,
    levels,
    view,
    image,
    head,
    turn,
    turns,
    runningTurns,
    turnItems,
    calls,
    call,
    approval,
    approvalOf,
    approvals,
    approvalsOf,
    untoldApprovals,
    wakes,
    dueWakes,
    pendingWake,
    fires,
    unsettledWakes,
    wakesOf,
    usage,
    usageAfter,
    usageTotals,
    launches,
    endedRunTags,
    diagnostics,
    lastDiagnostics
  }
}

// The numbers that a write takes (`numberFault` of the core), checked
// before its transaction: every store refuses the same ones. A number that
// is only compared (a row's key in a `where`) needs none: no row has it.
const messageFault = (message: NewMessage) =>
  firstFault([
    numberFault("a message's turn", message.turn, "whole"),
    numberFault("a message's call", message.call, "whole"),
    ...(message.images ?? []).map((image) => numberFault("a message's image", image, "whole"))
  ])
const nodeFault = (node: NewNode) => firstFault([numberFault("a node's level", node.l, "int32"), numberFault("a node's i", node.i, "whole")])
const usageFault = (usage: NewUsage) =>
  firstFault([
    numberFault("a usage's turn", usage.turn, "whole"),
    numberFault("a usage's node", usage.node?.[0], "whole"),
    numberFault("a usage's node", usage.node?.[1], "whole"),
    numberFault("a usage's input", usage.input, "whole"),
    numberFault("a usage's cache read", usage.cacheRead, "whole"),
    numberFault("a usage's cache write", usage.cacheWrite, "whole"),
    numberFault("a usage's output", usage.output, "whole"),
    numberFault("a usage's searches", usage.searches, "whole"),
    numberFault("a usage's micros", usage.micros, "whole"),
    numberFault("a usage's expected", usage.expected, "whole")
  ])

// The transition
// --------------

// A table whose rows change by a rule of the core (`transition`): its
// read of one row by its key, as the rule takes it, and the fields that a
// rule may change, each with its column: the columns that change of the
// table's description (`@everchat/core/tables`, `fields`). A field that is
// not there is written once, by the row's insert: a rule that changes one
// is a defect. So no rule moves a row to another chat or changes its key.
interface Changing<Row> {
  readonly table: TableName
  // The key: `chat`, a row of the chat by its number (`chat`, `n`);
  // `tenant`, the chat's own row by its tenant and its id.
  readonly key: "chat" | "tenant"
  readonly read: (sql: SqlClient.SqlClient, bound: Bound, n: number) => Effect.Effect<Row | undefined, SqlError.SqlError | Schema.SchemaError>
  readonly columns: ReadonlyArray<readonly [string, string]>
}

// The columns of `table` that change, each with its field in a row of the
// store (`last_turn` is `lastTurn`).
const fields = (table: TableName): ReadonlyArray<readonly [string, string]> =>
  changing(table).map((name) => [name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), name] as const)

// A turn's row as its end changes it.
const TurnStateRow = Schema.Struct({
  id: Schema.Int,
  status: Schema.Literals(["running", "done", "stopped", "failed"]),
  ended: Schema.NullOr(Schema.Int),
  why: Schema.NullOr(Schema.String)
})
const decodeTurnStates = Schema.decodeUnknownEffect(Schema.Array(TurnStateRow))

const CallStateRow = Schema.Struct({ ...CallRow.fields, pgid: Schema.NullOr(Schema.Int) })
const decodeCallStates = Schema.decodeUnknownEffect(Schema.Array(CallStateRow))

const TURNS: Changing<TurnState> = {
  table: "everchat_turn",
  key: "chat",
  read: (sql, { chat }, n) =>
    Effect.map(Effect.flatMap(sql.unsafe("select n as id, status, ended, why from everchat_turn where chat = ? and n = ?", [chat, n]), decodeTurnStates), (rows) => rows[0]),
  columns: fields("everchat_turn")
}

const CALLS: Changing<CallState> = {
  table: "everchat_call",
  key: "chat",
  read: (sql, { chat }, n) =>
    Effect.map(
      Effect.flatMap(
        sql.unsafe(
          "select n as id, turn, parent, vendor_id as vendorId, fn, input, output, status, size, shown, created, ended, pgid from everchat_call where chat = ? and n = ?",
          [chat, n]
        ),
        decodeCallStates
      ),
      (rows) => rows[0]
    ),
  columns: fields("everchat_call")
}

const APPROVALS: Changing<Approval> = {
  table: "everchat_approval",
  key: "chat",
  read: (sql, { chat }, n) => Effect.map(approvalRows(sql, chat, " and a.n = ?", [n]), (rows) => rows[0]),
  columns: fields("everchat_approval")
}

const WAKES: Changing<Wake> = {
  table: "everchat_wake",
  key: "chat",
  read: (sql, { chat }, n) => Effect.map(wakeRows(sql, chat, " and n = ?", [n]), (rows) => rows[0]),
  columns: fields("everchat_wake")
}

const ChatSwitchRow = Schema.Struct({ wakeups: Schema.Literals([0, 1]), updated: Schema.Int })
const decodeSwitches = Schema.decodeUnknownEffect(Schema.Array(ChatSwitchRow))

// The chat's own row, by its tenant and its id: the number is the chat's.
const CHATS: Changing<ChatSwitch> = {
  table: "everchat_chat",
  key: "tenant",
  read: (sql, { tenant }, id) =>
    Effect.map(
      Effect.flatMap(sql`select wakeups, updated from everchat_chat where tenant = ${tenant} and id = ${id}`, decodeSwitches),
      (rows) => (rows[0] === undefined ? undefined : { wakeups: rows[0].wakeups === 1, updated: rows[0].updated })
    ),
  columns: fields("everchat_chat")
}

// What a transition did: no row of that key (`none`); the rule refused,
// with the row as it is and the reason (`refused`); or the row changed,
// from `before` to `row`, as written (`changed`).
type Moved<Row> =
  | { readonly _tag: "none" }
  | { readonly _tag: "refused"; readonly row: Row; readonly why: string }
  | { readonly _tag: "changed"; readonly before: Row; readonly row: Row }

// A value as a column takes it: a flag as 0 or 1.
const column = (value: unknown) => (value === true ? 1 : value === false ? 0 : value)

// The one write of a row that changes by a rule (lead, ec-10): only inside
// the transaction of a write (`writer`), whose first statement locked the
// chat (the dialect's `beforeWrite`; on SQLite the transaction holds the
// file). It reads the row by its key, with no lock of its own (the chat's
// holds it: every write of the chat takes it first), calls the rule, and
// updates by the key only the columns that changed, as bound values; a rule
// that changes no column writes nothing. The rule is pure and synchronous.
// Its time is the clock's after the read (ec-10.4): a read that took a
// while is judged at the time when its row was known, as an answer at
// WAIT whose read ends past it expires.
export const transition = <Row extends object>(
  sql: SqlClient.SqlClient,
  bound: Bound,
  table: Changing<Row>,
  n: number,
  rule: (row: Row, at: number) => Ruled<Row>
) =>
  Effect.gen(function*() {
    const row = yield* table.read(sql, bound, n)
    if (row === undefined) return { _tag: "none" } as Moved<Row>
    const at = yield* Clock.currentTimeMillis
    const ruled = rule(row, at)
    if (ruled._tag === "refused") return { _tag: "refused", row, why: ruled.why } as Moved<Row>
    const next = ruled.row
    const after = next as Record<string, unknown>
    const set = yield* changedColumns(table, row, next)
    if (set.length > 0) {
      const key = table.key === "tenant" ? "tenant = ? and id = ?" : "chat = ? and n = ?"
      yield* sql.unsafe(`update ${table.table} set ${set.map(([, name]) => `${name} = ?`).join(", ")} where ${key}`, [
        ...set.map(([field]) => column(after[field])),
        table.key === "tenant" ? bound.tenant : bound.chat,
        n
      ])
    }
    return { _tag: "changed", before: row, row: next } as Moved<Row>
  })

// The columns of `table` that a rule changed from `before` to `after`;
// a rule that changed a field that no column of `columns` names (one that
// is written once) is a defect.
const changedColumns = <Row extends object>(table: Changing<Row>, before: Row, after: Row) => {
  const was = before as Record<string, unknown>
  const now = after as Record<string, unknown>
  const fields = new Set<string>(table.columns.map(([field]) => field))
  const kept = Object.keys(now).find((field) => !fields.has(field) && !Object.is(now[field], was[field]))
  return kept !== undefined
    ? Effect.die(new Error(`a rule changed ${kept} of ${table.table}, which is written once`))
    : Effect.succeed(table.columns.filter(([field]) => !Object.is(now[field], was[field])))
}

// The most keys of one update of many rows (`transitionAll`): a bound on
// the statement's values, far under each database's own.
export const BATCH = 500

// The one write of many rows of a chat that change by one rule (ec-10.6):
// as `transition`, but over `rows`, which the caller read in the write's
// transaction with one select of its candidates. The clock is read once,
// after that read; the rule judges each row in memory; the rows whose
// changed columns and values are the same go in one update by their keys
// (`where chat = ? and n in (...)`, bound values), at most BATCH keys each.
// So a change of many rows is one select and a few updates, whatever its
// count. It gives the rows that changed, as written, in the order of
// `rows`; a refused row is left as it is.
export const transitionAll = <Row extends { readonly id: number }>(
  sql: SqlClient.SqlClient,
  bound: Bound,
  table: Changing<Row>,
  rows: ReadonlyArray<Row>,
  rule: (row: Row, at: number) => Ruled<Row>
) =>
  Effect.gen(function*() {
    if (table.key !== "chat") return yield* Effect.die(new Error(`${table.table} changes one row at a time`))
    const at = yield* Clock.currentTimeMillis
    const moved: Array<Row> = []
    const groups = new Map<string, { readonly set: ReadonlyArray<readonly [string, string]>; readonly values: ReadonlyArray<unknown>; readonly keys: Array<number> }>()
    for (const row of rows) {
      const ruled = rule(row, at)
      if (ruled._tag === "refused") continue
      const set = yield* changedColumns(table, row, ruled.row)
      moved.push(ruled.row)
      if (set.length === 0) continue
      const after = ruled.row as Record<string, unknown>
      const values = set.map(([field]) => column(after[field]))
      const key = JSON.stringify([set.map(([, name]) => name), values])
      const group = groups.get(key) ?? { set, values, keys: [] }
      group.keys.push(row.id)
      groups.set(key, group)
    }
    for (const { keys, set, values } of groups.values()) {
      for (let from = 0; from < keys.length; from += BATCH) {
        const batch = keys.slice(from, from + BATCH)
        yield* sql.unsafe(
          `update ${table.table} set ${set.map(([, name]) => `${name} = ?`).join(", ")} where chat = ? and n in (${batch.map(() => "?").join(", ")})`,
          [...values, bound.chat, ...batch]
        )
      }
    }
    return moved
  })

// The store
// ---------

// A new chat of `tenant` with the UUID `uuid` (16 bytes each) and its first
// pick: the tenant's row when it is not there (a select, then an insert;
// never a REPLACE), and the chat's row (its tenant, its UUID, its pick). The
// database makes the chat's id. Another make of the same tenant or chat may
// commit between two statements (MariaDB): its row is taken as it is. A UUID
// that is there is a repeat when the chat is this tenant's and has this
// pick, and gives that chat; else it fails with `ChatTaken`, for another
// tenant's chat and for another pick alike. Only inside a transaction, which
// a failure rolls back (the tenant's row and the pick's too).
export const newChat = (sql: SqlClient.SqlClient, dialect: Dialect, tenant: Uint8Array, uuid: Uint8Array, pick: Pick) =>
  Effect.gen(function*() {
    const created = yield* Clock.currentTimeMillis
    const have = yield* sql<{ id: Uint8Array }>`select id from everchat_tenant where id = ${tenant}`
    if (have.length === 0) yield* inserted(sql`insert into everchat_tenant ${sql.insert({ id: tenant, created })}`)
    const first = yield* dialect.pickOf(sql, pick)
    const wrote = yield* inserted(sql`insert into everchat_chat ${sql.insert({ tenant, uuid, pick: first, created, updated: created })}`)
    if (!wrote) {
      const same = yield* sql<{ id: number }>`select id from everchat_chat where tenant = ${tenant} and uuid = ${uuid} and pick = ${first}`
      return same[0] === undefined ? yield* new ChatTaken() : { tenant, chat: same[0].id }
    }
    const made = yield* find(sql, tenant, uuid)
    return Option.isSome(made) ? made.value : yield* Effect.die(new Error("the store made a chat and did not find it"))
  })

// Takes the chat `bound` for a launch: it closes the launch that a crash
// left open, refuses when its owner still has the chat (`LaunchLive`, by
// the dialect's `ownerLive`), and writes this launch's row. Only inside the
// transaction of the launch.
const takeChat = (sql: SqlClient.SqlClient, dialect: Dialect, { chat }: Bound, input: LaunchInput) =>
  Effect.gen(function*() {
    const created = yield* Clock.currentTimeMillis
    const open = yield* sql<{ n: number; pid: number; host: string; created: number }>`
      select n, pid, host, created from everchat_launch where chat = ${chat} and ended is null`
    const last = open[0]
    if (last !== undefined) {
      if (yield* dialect.ownerLive(last, input)) {
        return yield* new LaunchLive({ pid: last.pid, host: last.host, created: last.created })
      }
      yield* sql`update everchat_launch set ended = ${created}, why = 'crash' where chat = ${chat} and n = ${last.n}`
    }
    const pick = input.pick === undefined ? null : yield* dialect.pickOf(sql, input.pick)
    const n = yield* next(sql, chat, "everchat_launch").pipe(failed("launch"))
    yield* sql`insert into everchat_launch ${
      sql.insert({
        chat,
        n,
        pid: input.pid,
        host: input.host,
        cwd: input.cwd,
        version: input.version,
        run_tag: input.runTag,
        pick,
        created
      })
    }`
    const launch: Launch = { ...input, id: n, created }
    return launch
  })

// The end of the launch `n` of the chat `bound`, when the caller's scope
// closes: how the scope ended is the launch's `why`. A write (`writer`).
const endLaunch = (sql: SqlClient.SqlClient, dialect: Dialect, bound: Bound, n: number) => (exit: Exit.Exit<unknown, unknown>) =>
  Effect.gen(function*() {
    const ended = yield* Clock.currentTimeMillis
    const why = Exit.isSuccess(exit) ? "exit" : Exit.hasInterrupts(exit) ? "signal" : "error"
    yield* writer(sql, dialect, bound)(
      "statement",
      sql`update everchat_launch set ended = ${ended}, why = ${why} where chat = ${bound.chat} and n = ${n} and ended is null`
    )
  }).pipe(Effect.ignore)

// The store of a chat for one launch, in the caller's scope. `found` finds
// the chat (or makes it), in the launch's transaction; then the launch
// takes it. One path for the local file's chat and for `Chats`.
//
// The launch's commit and the registration of its end in the caller's
// scope are one region that no interruption splits: the end is registered
// with `sql.afterCommit`, which runs inside the transaction's own
// uninterruptible region, right after a COMMIT that succeeded. An
// interruption before the commit rolls the launch back, and registers
// nothing; once the commit is done, the end is already in the scope. The
// wait for the connection, before the first write, stays interruptible.
//
// With the dialect's `beforeWrite` (lead, ec-9qt2rc, W6), the launch's
// transaction runs `beforeWrite(sql, null)` as its first statement, before
// `found` and before any write: a failure of it writes nothing and fails
// the launch (`StoreError`, op `launch`). The transaction stays the
// launch's own: no write of `writer`, no mark. With none (SQLite) it runs
// as it is.
export const open = <E>(sql: SqlClient.SqlClient, dialect: Dialect, found: Effect.Effect<Bound, E | SqlError.SqlError>, given: LaunchInput) =>
  Effect.gen(function*() {
    const input = yield* Inputs.decodeInput(Inputs.LaunchInput, "launch")(given).pipe(failed("open"))
    const before = dialect.beforeWrite
    const { bound, launch } = yield* sql.withTransaction(
      Effect.gen(function*() {
        if (before !== undefined) yield* before(sql, null).pipe(failed("launch"))
        const bound = yield* found
        const launch = yield* takeChat(sql, dialect, bound, input)
        yield* sql.afterCommit(Effect.addFinalizer(endLaunch(sql, dialect, bound, launch.id)))
        return { bound, launch }
      })
    ).pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(new StoreError({ op: "launch", cause }))))
    return yield* storeOf(sql, dialect, bound, launch)
  })

// The members of the store of the chat `bound`, for `launch` (whose end
// `open` has registered). Each member that writes goes through `write`
// (`writer`); a read never does.
export const storeOf = Effect.fnUntraced(function*(sql: SqlClient.SqlClient, dialect: Dialect, { chat, tenant }: Bound, launch: Launch) {
  const now = Clock.currentTimeMillis
  const pickId = (pick: Pick) => dialect.pickOf(sql, pick)
  const write = writer(sql, dialect, { tenant, chat })

  const read = reading(sql, dialect, { tenant, chat })

  // The chat's row
  // --------------

  // Each member that another event's transaction also writes has its
  // statements as a step (`...Step`): the member runs its step in a
  // transaction of its own (`write`), and `commit`, `beginTurn`,
  // `startProgram` and `takeIn` run the steps of their event one after
  // another in theirs. A step opens no transaction and calls no member.
  const draftStep = (draft: string | null) =>
    Effect.flatMap(now, (at) => sql`update everchat_chat set draft = ${draft === null ? null : draft.toWellFormed()}, updated = ${at} where tenant = ${tenant} and id = ${chat}`)

  const takenStep = (i: number) =>
    Effect.flatMap(now, (at) => sql`update everchat_chat set taken = ${i}, updated = ${at} where tenant = ${tenant} and id = ${chat}`)

  const setDraft = Effect.fn("Store.setDraft")(function*(given: string | null) {
    const draft = yield* decoded(Schema.NullOr(Inputs.Text), "draft")(given)
    yield* write("statement", draftStep(draft))
  }, failed("setDraft"))

  // A transition of a row of the chat (`transition`), at the clock's time
  // after its read.
  const move = <Row extends object>(table: Changing<Row>, n: number, rule: (row: Row, at: number) => Ruled<Row>) =>
    transition(sql, { tenant, chat }, table, n, rule)

  // A check of the core (`...Fault`) before a write: its fault fails it.
  const checked = (fault: string | null) => (fault === null ? Effect.void : Effect.fail(new Error(fault)))

  // The decoder of an input at the store's edge (`@everchat/core/inputs`):
  // the first step of each member that writes, before its transaction.
  const decoded = Inputs.decodeInput

  // The chat's switch (`switchWakeups`): a write of the value that the chat
  // has changes nothing, `updated` too.
  const wakeupsStep = (on: boolean) =>
    Effect.flatMap(move(CHATS, chat, (row, at) => Rules.switchWakeups(row, on, at)), (moved) =>
      moved._tag === "none" ? Effect.die(new Error("the store's chat has no row")) : Effect.succeed(moved._tag === "changed"))

  const setWakeups = Effect.fn("Store.setWakeups")(function*(given: boolean) {
    const on = yield* decoded(Inputs.Flag, "on")(given)
    return yield* write("transaction", wakeupsStep(on))
  }, failed("setWakeups"))

  // The log
  // -------

  // The sender's key goes on the row of the first message, in its insert
  // (the table refuses an update). Its form is checked here, before any
  // write: a check in the table would need a pattern, which SQLite and
  // MariaDB write in two ways (docs/schema.html, everchat_msg). A key that
  // the chat has already is refused by the index (chat, sender_key), and
  // the transaction takes back what it wrote. A key goes only on a row that
  // starts a message: when the chat's last row continues (`more` 1), a
  // keyed append fails before its first insert (one read by the table's
  // key); one with no key may continue that message.
  // The checks of a key that need no statement, before the transaction.
  const keyCheck = (messages: ReadonlyArray<NewMessage>, key: string | null) =>
    key !== null && !SENDER_KEY.test(key)
      ? Effect.fail(new Error("the sender's key is not 1 to 128 bytes of visible ASCII"))
      : key !== null && messages.length === 0
      ? Effect.fail(new Error("the sender's key has no message"))
      : Effect.void

  const appendStep = (messages: ReadonlyArray<NewMessage>, key: string | null) =>
    Effect.gen(function*() {
      const created = yield* now
      const first = yield* nextMessage(sql, chat, messages.length)
      if (key !== null && first > 0) {
        const { more } = yield* only(yield* sql<{ more: number }>`select more from everchat_msg where chat = ${chat} and i = ${first - 1}`)
        if (more === 1) return yield* Effect.fail(new Error("the sender's key is not at a message's start"))
      }
      const written: Array<Message> = []
      for (const [k, message] of messages.entries()) {
        const text = message.text.toWellFormed()
        const row = {
          i: first + k,
          kind: KINDS[message.kind],
          text,
          size: bytes(text),
          more: message.more === true ? 1 : 0,
          line: message.line === undefined || message.line === null ? null : message.line.toWellFormed(),
          turn: message.turn ?? null,
          call: message.call ?? null,
          launch: launch.id,
          created
        }
        yield* sql`insert into everchat_msg ${
          sql.insert({
            chat,
            i: row.i,
            kind: row.kind,
            text: row.text,
            size: row.size,
            more: row.more,
            line: row.line,
            turn: row.turn,
            call: row.call,
            launch: row.launch,
            created: row.created,
            sender_key: k === 0 ? key : null
          })
        }`
        // A message's images: its own coordinate `n`, from 0, in their order.
        for (const [n, image] of (message.images ?? []).entries()) {
          yield* sql`insert into everchat_msg_image ${sql.insert({ chat, msg: row.i, n, image })}`
        }
        written.push({ ...row, kind: message.kind, more: row.more === 1 })
      }
      return written
    })

  // The tree
  // --------

  const nodesStep = (nodes: ReadonlyArray<NewNode>) =>
    Effect.gen(function*() {
      const created = yield* now
      const written: Array<Node> = []
      for (const node of nodes) {
        const text = node.text.toWellFormed()
        const row = { l: node.l, i: node.i, text, size: bytes(text), created }
        yield* sql`insert into everchat_node ${sql.insert({ chat, l: row.l, i: row.i, text: row.text, size: row.size, created: row.created })}`
        written.push(row)
      }
      return written
    })

  // The views
  // ---------

  const viewStep = (view: View) =>
    Effect.flatMap(now, (at) => dialect.putView(sql, { chat, name: view.name, parts: JSON.stringify(view.parts), batch: view.batch ? 1 : 0, created: at, updated: at }))

  // The heads
  // ---------

  const headStep = (body: string) =>
    Effect.gen(function*() {
      const hash = new Bun.CryptoHasher("sha256").update(body).digest("hex")
      const have = yield* sql<{ n: number }>`select n from everchat_head where chat = ${chat} and hash = ${hash}`
      if (have[0] !== undefined) return have[0].n
      const n = yield* next(sql, chat, "everchat_head")
      yield* sql`insert into everchat_head ${sql.insert({ chat, n, hash, body, created: yield* now })}`
      return n
    })

  // The usage
  // ---------

  const usageStep = (usage: NewUsage) =>
    Effect.gen(function*() {
      const pick = yield* pickId(usage.pick)
      const n = yield* next(sql, chat, "everchat_usage")
      yield* sql`insert into everchat_usage ${
        sql.insert({
          chat,
          n,
          served: usage.served,
          turn: usage.turn ?? null,
          node_l: usage.node?.[0] ?? null,
          node_i: usage.node?.[1] ?? null,
          pick,
          request: usage.request ?? null,
          input: usage.input,
          cache_read: usage.cacheRead,
          cache_write: usage.cacheWrite,
          output: usage.output,
          searches: usage.searches ?? 0,
          micros: usage.micros ?? null,
          expected: usage.expected ?? null,
          created: yield* now
        })
      }`
    })

  // Turns
  // -----

  // The ceiling is checked before the transaction (`ceilingFault`), as
  // `answerApproval` checks its bounds.
  const ceilingCheck = (steps: number | null, tokens: number | null) => checked(Rules.ceilingFault(steps, tokens))

  // `pick` null: the launch's, else the chat's, read here.
  const turnStep = (turn: TurnStart, firstMsg: number) =>
    Effect.gen(function*() {
      const pick = launch.pick !== undefined
        ? yield* pickId(launch.pick)
        : (yield* only(yield* sql<{ pick: number }>`select pick from everchat_chat where tenant = ${tenant} and id = ${chat}`)).pick
      const head = yield* headStep(turn.head)
      const n = yield* next(sql, chat, "everchat_turn")
      yield* sql`insert into everchat_turn ${
        sql.insert({
          chat,
          n,
          status: "running",
          pick,
          head,
          first_msg: firstMsg,
          launch: launch.id,
          created: yield* now,
          steps: turn.steps ?? null,
          tokens: turn.tokens ?? null
        })
      }`
      return yield* only(yield* turnRows(sql, chat, " and t.n = ?", [n]))
    })

  // The first message that waits: of the kind `user` or `work`, after the
  // last one that a request took in; none when no message waits.
  const waitingStep = Effect.map(
    sql<{ i: number }>`
      select m.i from everchat_chat c join everchat_msg m on m.chat = c.id and m.i > c.taken
      where c.tenant = ${tenant} and c.id = ${chat} and ${sql.in("m.kind", [KINDS.user, KINDS.work])}
      order by m.i limit 1`,
    (rows) => rows[0]?.i
  )

  // The end of a turn that runs (`endTurn`); a turn that has ended, or is
  // not there, stays as it is.
  const endStep = (id: number, status: "done" | "stopped" | "failed", why: string | null) =>
    Effect.asVoid(move(TURNS, id, (row, at) => Rules.endTurn(row, status, why === null ? null : why.toWellFormed(), at)))

  // A turn's items: its own coordinate `n`, from 0 in each turn, as a
  // message's `i` (docs/schema.html, section 1: a key of a chat's own
  // coordinates).
  const itemStep = (turn: number, kind: "user" | "turn" | "back", body: string) =>
    Effect.gen(function*() {
      const n = yield* Effect.flatMap(
        sql`select max(n) as last from everchat_turn_item where chat = ${chat} and turn = ${turn}`,
        after("the next n of everchat_turn_item", 0)
      )
      yield* sql`insert into everchat_turn_item ${sql.insert({ chat, turn, n, kind, body: body.toWellFormed(), created: yield* now })}`
      return n
    })

  const addTurnItem = Effect.fn("Store.addTurnItem")(function*(givenTurn: number, givenKind: "user" | "turn" | "back", givenBody: string) {
    const turn = yield* decoded(Inputs.ItemTurn, "turn")(givenTurn)
    const kind = yield* decoded(Inputs.ItemKind, "kind")(givenKind)
    const body = yield* decoded(Inputs.Text, "body")(givenBody)
    yield* checked(numberFault("a turn", turn, "whole"))
    return yield* write("transaction", itemStep(turn, kind, body))
  }, failed("addTurnItem"))

  // Calls
  // -----

  const callStep = (call: NewCall) =>
    Effect.gen(function*() {
      const n = yield* next(sql, chat, "everchat_call")
      yield* sql`insert into everchat_call ${
        sql.insert({
          chat,
          n,
          turn: call.turn,
          parent: call.parent ?? null,
          vendor_id: call.vendorId ?? null,
          fn: call.fn,
          input: call.input.toWellFormed(),
          status: "running",
          launch: launch.id,
          created: yield* now
        })
      }`
      return n
    })

  const callFault = Rules.newCallFault

  const startCall = Effect.fn("Store.startCall")(function*(given: NewCall) {
    const call = yield* decoded(Inputs.NewCall, "call")(given)
    yield* checked(callFault(call))
    return yield* write("transaction", callStep(call))
  }, failed("startCall"))

  // The end of a call that runs (`endCall`); a call that has ended, or is
  // not there, stays as it is.
  const callEndStep = (id: number, end: CallEnd) => {
    const output = end.output.toWellFormed()
    return Effect.asVoid(move(CALLS, id, (row, at) => Rules.endCall(row, { ...end, output }, bytes(output), at)))
  }

  const endCall = Effect.fn("Store.endCall")(function*(givenId: number, givenEnd: CallEnd) {
    const id = yield* decoded(Inputs.CallId, "id")(givenId)
    const end = yield* decoded(Inputs.CallEnd, "end")(givenEnd)
    yield* checked(numberFault("a call's shown", end.shown, "whole"))
    yield* write("transaction", callEndStep(id, end))
  }, failed("endCall"))

  const setCallPgid = Effect.fn("Store.setCallPgid")(function*(givenId: number, givenPgid: number) {
    const id = yield* decoded(Inputs.CallId, "id")(givenId)
    const pgid = yield* decoded(Inputs.Pgid, "pgid")(givenPgid)
    yield* checked(numberFault("a process group", pgid, "int32"))
    yield* write("transaction", move(CALLS, id, (row) => Rules.setPgid(row, pgid)))
  }, failed("setCallPgid"))

  // The approval's `turn`, `fn` and `input` are the call's row's, read in
  // the transaction that closes it (`pendCall` of the core): the call that a
  // yes runs is the call that was recorded. The caller's `output` runs only
  // for a call that may wait (`waitFault` of the core), after the read: a
  // call that is not there, a program and a call that does not run fail
  // with their `StoreError`, and never call it.
  const pendCall = Effect.fn("Store.pendCall")(function*(givenId: number, output: (approval: number) => string) {
    const id = yield* decoded(Inputs.CallId, "id")(givenId)
    if (typeof output !== "function") return yield* Effect.fail(new Error("pendCall's output is a function of the approval's number"))
    return yield* write("transaction", Effect.gen(function*() {
      const n = yield* next(sql, chat, "everchat_approval")
      const moved = yield* move(CALLS, id, (row, at) => {
        const fault = Rules.waitFault(row)
        if (fault !== null) return refused(fault)
        const given: unknown = output(n)
        if (typeof given !== "string") return refused(`the output of the call ${id}'s wait is a text, not ${typeof given}`)
        const text = given.toWellFormed()
        return Rules.pendCall(row, text, bytes(text), at)
      })
      if (moved._tag === "none") return yield* Effect.fail(new Error(`the chat has no call ${id}`))
      if (moved._tag === "refused") return yield* Effect.fail(new Error(moved.why))
      const made = Rules.newApproval(moved.before, n, moved.row.ended!)
      yield* sql`insert into everchat_approval ${
        sql.insert({ chat, n, turn: made.turn, call: made.call, fn: made.fn, input: made.input, status: made.status, created: made.created, updated: made.updated })
      }`
      return n
    }))
  }, failed("pendCall"))

  // The approvals' changes (the rules of `@everchat/core/rules`), each a
  // transition of the row by its key. A change of many rows
  // (`expireApprovals`, `cutApprovals`) reads its candidates whole with one
  // select by the index (chat, status, created) (`where`, after the chat),
  // then changes them with `transitionAll`; the rule is the final check of
  // each row. The rows are read whole, not only the rule's columns: each
  // candidate is a row that changes, and the caller gets it whole (the
  // notes of `approval.ts`), so a narrower select would read the same rows
  // again. The order of their ids is made in memory, so that the plan
  // stays the index's range.
  const moveAll = (where: string, params: ReadonlyArray<number>, rule: (row: Approval, at: number) => Ruled<Approval>) =>
    Effect.gen(function*() {
      const rows = (yield* approvalRows(sql, chat, where, params)).sort((a, b) => a.id - b.id)
      return yield* transitionAll(sql, { tenant, chat }, APPROVALS, rows, rule)
    })

  // The bounds are checked before the transaction: a value out of them
  // writes nothing. An approval that has waited more than `WAIT` is expired
  // here, at its answer, with no timer.
  const answerApproval = Effect.fn("Store.answerApproval")(function*(givenN: number, givenAnswer: ApprovalAnswer) {
    const n = yield* decoded(Inputs.ApprovalId, "id")(givenN)
    const given = yield* decoded(Inputs.ApprovalAnswer, "answer")(givenAnswer)
    const who = given.who.toWellFormed()
    const text = given.text === undefined || given.text === null ? null : given.text.toWellFormed()
    yield* checked(Rules.answerFault(who, text))
    return yield* write("transaction", Effect.gen(function*() {
      const moved = yield* move(APPROVALS, n, (row, at) => Rules.answer(row, { yes: given.yes, who, text }, at))
      switch (moved._tag) {
        case "none":
          return { _tag: "none" } as Answered
        case "refused":
          return { _tag: "closed", approval: moved.row } as Answered
        case "changed":
          return { _tag: moved.row.status === "expired" ? "expired" : "answered", approval: moved.row } as Answered
      }
    }))
  }, failed("answerApproval"))

  // Only the pending rows made before the cutoff (`WAIT` before now, a
  // bound value) are read, by the index's range (ec-10.4, ec-10.6): a
  // fresh approval costs the expiry nothing, under the chat's lock. The
  // rule `expire` judges each at the clock's time after the read; all of
  // them go in one update (`transitionAll`).
  const expireApprovals = Effect.fn("Store.expireApprovals")(function*() {
    return yield* write("transaction", Effect.flatMap(now, (at) => moveAll(" and a.status = 'pending' and a.created < ?", [at - WAIT], Rules.expire)))
  }, failed("expireApprovals"))

  const startApproval = Effect.fn("Store.startApproval")(function*(given: number) {
    const n = yield* decoded(Inputs.ApprovalId, "id")(given)
    return yield* write("transaction", Effect.map(move(APPROVALS, n, Rules.startApproval), (moved) => (moved._tag === "changed" ? Option.some(moved.row) : Option.none<Approval>())))
  }, failed("startApproval"))

  const endApproval = Effect.fn("Store.endApproval")(function*(givenN: number, givenEnd: ApprovalEnd) {
    const n = yield* decoded(Inputs.ApprovalId, "id")(givenN)
    const end = yield* decoded(Inputs.ApprovalEnd, "end")(givenEnd)
    const output = end.output.toWellFormed()
    return yield* write(
      "transaction",
      Effect.map(move(APPROVALS, n, (row, at) => Rules.endApproval(row, { status: end.status, output }, at)), (moved) =>
        moved._tag === "changed" ? Option.some(moved.row) : Option.none<Approval>())
    )
  }, failed("endApproval"))

  const cutApprovals = Effect.fn("Store.cutApprovals")(function*(given: string) {
    const output = yield* decoded(Inputs.Text, "output")(given)
    const text = output.toWellFormed()
    return yield* write(
      "transaction",
      moveAll(" and a.status = 'running'", [], (row, at) => Rules.endApproval(row, { status: "cut", output: text }, at))
    )
  }, failed("cutApprovals"))

  // The message is the chat's own: the reference (chat, msg) refuses
  // another chat's.
  const tellStep = (n: number, msg: number) =>
    Effect.flatMap(move(APPROVALS, n, (row, at) => Rules.tellApproval(row, msg, at)), (moved) =>
      moved._tag === "none"
        ? Effect.fail(new Error(`the chat has no approval ${n}`))
        : moved._tag === "refused"
        ? Effect.fail(new Error(moved.why))
        : Effect.void)

  // Wake-ups
  // --------

  // The make (`newWake` of the core): its text and numbers are checked
  // before the transaction (`makeFault`), as `answerApproval` checks its
  // own: a value out of them writes nothing. The active rows are counted in
  // the transaction of the insert. The store computes no slot: `due` is the
  // `first` that the caller gives.
  const makeWake = Effect.fn("Store.makeWake")(function*(givenWake: NewWake, givenLimit: number) {
    const wake = yield* decoded(Inputs.NewWake, "wake")(givenWake)
    const limit = yield* decoded(Inputs.WHOLE, "limit")(givenLimit)
    const text = wake.text.toWellFormed()
    yield* checked(Wakes.makeFault(wake, text))
    return yield* write("transaction", Effect.gen(function*() {
      const [active] = yield* sql<{ n: number }>`select count(*) as n from everchat_wake where chat = ${chat} and stopped is null`
      if (Wakes.full(active!.n, limit)) return { _tag: "full" } as MadeWake
      const n = yield* next(sql, chat, "everchat_wake")
      const row = Wakes.newWake({ ...wake, text, cron: wake.cron === undefined || wake.cron === null ? null : wake.cron.toWellFormed(), zone: wake.zone.toWellFormed() }, n, yield* now)
      yield* sql`insert into everchat_wake ${
        sql.insert({
          chat,
          n,
          text: row.text,
          cron: row.cron,
          at: row.at,
          zone: row.zone,
          first: row.first,
          turn: row.turn,
          call: row.call,
          due: row.due,
          created: row.created,
          updated: row.updated
        })
      }`
      return { _tag: "made", wake: row } as MadeWake
    }))
  }, failed("makeWake"))

  // The firer's write (`pend` of the core), with the chat's switch read in
  // the same transaction, after the chat's lock; a row that the rule
  // refuses is left as it was, and the answer is false.
  const pendWake = Effect.fn("Store.pendWake")(function*(givenN: number, givenPend: WakePend) {
    const n = yield* decoded(Inputs.WakeId, "id")(givenN)
    const pend = yield* decoded(Inputs.WakePend, "pend")(givenPend)
    yield* checked(Wakes.pendFault(pend))
    return yield* write("transaction", Effect.gen(function*() {
      const on = yield* CHATS.read(sql, { tenant, chat }, chat)
      if (on === undefined) return yield* Effect.die(new Error("the store's chat has no row"))
      const moved = yield* move(WAKES, n, (row, at) => Wakes.pend(row, on.wakeups, pend, at))
      return moved._tag === "changed"
    }))
  }, failed("pendWake"))

  // An offer's write, in its transaction (`fire` of the core): a row that
  // the rule refuses, or that is not there, fails the offer's commit.
  const fireStep = (n: number, turn: number, read: WakeRead) =>
    Effect.flatMap(move(WAKES, n, (row, at) => Wakes.fire(row, turn, read, at)), (moved) =>
      moved._tag === "none"
        ? Effect.fail(new Error(`the chat has no wake-up ${n}`))
        : moved._tag === "refused"
        ? Effect.fail(new Error(moved.why))
        : Effect.void)

  // The firer's count of a wake turn's end (`settle` of the core): a
  // transaction of its own, or a step of a note's. A late or a second settle
  // changes nothing; the answer tells whether it counted the end.
  const settleStep = (n: number, turn: number, end: WakeEnd) =>
    Effect.map(move(WAKES, n, (row, at) => Wakes.settle(row, turn, end, at)), (moved) => moved._tag === "changed")

  const endCheck = (end: WakeEnd) =>
    end !== "done" && end !== "failed" && end !== "kept" ? Effect.die(new Error(`a wake turn's end is done, failed or kept, not ${String(end)}`)) : Effect.void

  const settleWake = Effect.fn("Store.settleWake")(function*(givenN: number, givenTurn: number, givenEnd: WakeEnd) {
    const n = yield* decoded(Inputs.WakeId, "id")(givenN)
    const turn = yield* decoded(Inputs.WakeTurn, "turn")(givenTurn)
    const end = yield* decoded(Inputs.WakeEnd, "end")(givenEnd)
    yield* endCheck(end)
    return yield* write("transaction", settleStep(n, turn, end))
  }, failed("settleWake"))

  // A stop by the model (`unwake`, with its call) or by the person (`stop`
  // of the core): a transaction of its own, or a step of a note's. A row
  // that is not active, or not there, is left as it was, and the answer is
  // false.
  const stopCheck = (why: WakeStop, call: number | null) =>
    why !== "unwake" && why !== "person"
      ? Effect.die(new Error(`a wake-up is stopped by unwake or the person, not ${String(why)}`))
      : checked(Wakes.stopFault(why, call))

  const stopStep = (n: number, why: WakeStop, call: number | null) =>
    Effect.map(move(WAKES, n, (row, at) => Wakes.stop(row, why, call, at)), (moved) => moved._tag === "changed")

  const stopWake = Effect.fn("Store.stopWake")(function*(givenN: number, givenWhy: WakeStop, givenCall: number | null = null) {
    const n = yield* decoded(Inputs.WakeId, "id")(givenN)
    const why = yield* decoded(Inputs.WakeStop, "why")(givenWhy)
    const call = yield* decoded(Schema.NullOr(Inputs.StopCall), "call")(givenCall)
    yield* stopCheck(why, call)
    return yield* write("transaction", stopStep(n, why, call))
  }, failed("stopWake"))

  // Events
  // ------

  // The rows of the chat that each type of event reports; null for the rest.
  const reported = (event: NewEvent) => {
    switch (event.type) {
      case "accepted":
      case "message":
        return { turn: null, call: null, msg: event.msg, msg_last: event.msgLast }
      case "start":
      case "end":
        return { turn: event.turn, call: null, msg: null, msg_last: null }
      case "call":
        return { turn: event.turn, call: event.call, msg: null, msg_last: null }
    }
  }

  // The chat's next event number is its `seq` plus 1; the row and the new
  // `seq` are written together, in the transaction of what the event
  // reports (docs/schema.html, sections 4 and 7).
  const eventStep = (event: NewEvent) =>
    Effect.gen(function*() {
      const fault = Rules.eventFault(event)
      if (fault !== null) return yield* Effect.die(new Error(fault))
      const n = yield* Effect.flatMap(sql`select seq as last from everchat_chat where tenant = ${tenant} and id = ${chat}`, after("the next n of everchat_event", 1))
      const created = yield* now
      const { call, msg, msg_last, turn } = reported(event)
      yield* sql`insert into everchat_event ${sql.insert({ chat, n, type: event.type, turn, call, msg, msg_last, created })}`
      yield* sql`update everchat_chat set seq = ${n}, updated = ${created} where tenant = ${tenant} and id = ${chat}`
      return n
    })

  // The writes of one event
  // -----------------------

  // The first page of a commit, for a write that needs it.
  const firstOf = (written: ReadonlyArray<Message>, what: string) =>
    written[0] === undefined ? Effect.die(new Error(`${what} needs the first page, and the commit logged none`)) : Effect.succeed(written[0].i)

  // A `NoteWrite` or an `OfferWrite`, as a step, after the pages `written`
  // of the note or the offer; `turn` is the offer's turn (null for a note).
  const ownStep = (own: NoteWrite | OfferWrite, written: ReadonlyArray<Message>, turn: number | null) =>
    Effect.gen(function*() {
      switch (own._tag) {
        case "tellApproval":
          return yield* tellStep(own.approval, yield* firstOf(written, "an approval's tell"))
        case "fireWake":
          if (turn === null) return yield* Effect.die(new Error("a wake-up's fire is the write of an offer, which starts a turn"))
          return yield* fireStep(own.wake, turn, own.read)
        case "settleWake":
          yield* endCheck(own.end)
          yield* settleStep(own.wake, own.turn, own.end)
          return
        case "stopWake":
          yield* stopCheck(own.why, own.call ?? null)
          yield* stopStep(own.wake, own.why, own.call ?? null)
          return
        case "setWakeups":
          yield* wakeupsStep(own.on)
          return
      }
    })

  // A turn and its `start` event, as steps.
  const beginStep = (start: TurnStart, firstMsg: number) =>
    Effect.gen(function*() {
      const turn = yield* turnStep(start, firstMsg)
      return { turn, n: yield* eventStep({ type: "start", turn: turn.id }) }
    })

  // A step of a commit, whose failure names the member of its name (`op`),
  // as that member's own does; `stepped` keeps those errors, so that the
  // commit gives them as they are, and names its own (`commit`) for the
  // rest (the dialect's `beforeWrite`, the begin, the commit).
  const stepped = new WeakSet<StoreError>()
  const as = (op: string) => <A, E, R>(step: Effect.Effect<A, E, R>) =>
    Effect.mapError(step, (cause) => {
      const error = new StoreError({ op, cause })
      stepped.add(error)
      return error
    })

  // The steps of a change, in the order of `Change` (store.ts). The checks
  // that need no statement come first, before the transaction. A step's
  // failure is a `StoreError` that names its member (`append`,
  // `tellApproval`, ...); one of the transaction itself (its begin, its
  // commit) names `commit`.
  const commit = Effect.fn("Store.commit")(function*(given: Change) {
    const change: Change = yield* decoded(Inputs.Change, "change")(given)
    const event = change.event
    yield* as("append")(keyCheck(change.messages, change.key))
    yield* as("append")(checked(firstFault(change.messages.map(messageFault))))
    yield* as("putNodes")(checked(firstFault(change.nodes.map(nodeFault))))
    yield* as("addUsage")(checked(firstFault(change.usage.map(usageFault))))
    if (event !== null && event._tag !== "logged" && event.turn !== null) yield* as("startTurn")(ceilingCheck(event.turn.steps ?? null, event.turn.tokens ?? null))
    if (event !== null && event._tag === "offered" && event.write._tag === "fireWake") yield* as("fireWake")(checked(Wakes.readFault(event.write.read)))
    for (const then of event !== null && event._tag === "logged" ? event.then : []) {
      if (then._tag === "addUsage") yield* as("addUsage")(checked(usageFault(then.usage)))
      if (then._tag === "addTurnItem") yield* as("addTurnItem")(checked(numberFault("a turn", then.turn, "whole")))
      if (then._tag === "endTurn" && then.next !== undefined) yield* as("startTurn")(ceilingCheck(then.next.steps ?? null, then.next.tokens ?? null))
      if (then._tag === "endCall") yield* as("endCall")(checked(numberFault("a call's shown", then.end.shown, "whole")))
    }
    return yield* write("transaction", Effect.gen(function*() {
      const written = change.messages.length === 0 && change.key === null ? [] : yield* as("append")(appendStep(change.messages, change.key))
      if (written[0] !== undefined && change.from !== undefined && written[0].i !== change.from) {
        return yield* Effect.die(new Error(`the log gave message ${written[0].i}, and the memory expected ${change.from}`))
      }
      if (change.nodes.length > 0) yield* as("putNodes")(nodesStep(change.nodes))
      for (const view of change.views) yield* as("putView")(viewStep(view))
      for (const usage of change.usage) yield* as("addUsage")(usageStep(usage))
      const events: Array<number> = []
      let turn: Turn | null = null
      if (event === null) return { messages: written, events, turn } satisfies Committed
      const event1 = (one: NewEvent) => as("addEvent")(eventStep(one))
      const pages = Effect.forEach(written, (message) => event1({ type: "message", msg: message.i, msgLast: message.i }))
      const begin = (start: TurnStart, first: number) =>
        Effect.gen(function*() {
          const begun = yield* as("startTurn")(turnStep(start, first))
          turn = begun
          events.push(yield* event1({ type: "start", turn: begun.id }))
          return begun.id
        })
      switch (event._tag) {
        case "logged":
          events.push(...(yield* pages))
          for (const then of event.then) {
            switch (then._tag) {
              case "endTurn":
                yield* as("endTurn")(endStep(then.turn, then.status, then.why))
                events.push(yield* event1({ type: "end", turn: then.turn }))
                if (then.next !== undefined) {
                  const first = yield* as("startTurn")(waitingStep)
                  if (first !== undefined) yield* begin(then.next, first)
                }
                break
              case "endCall":
                yield* as("endCall")(callEndStep(then.call, then.end))
                break
              case "addTurnItem":
                yield* as("addTurnItem")(itemStep(then.turn, then.kind, then.body))
                break
              case "addUsage":
                yield* as("addUsage")(usageStep(then.usage))
                break
              default:
                yield* as(then._tag)(ownStep(then, written, null))
            }
          }
          break
        case "accepted": {
          const first = yield* firstOf(written, "an accepted message")
          events.push(yield* event1({ type: "accepted", msg: first, msgLast: written[written.length - 1]!.i }))
          if (event.turn !== null) {
            yield* as("setDraft")(draftStep(null))
            yield* begin(event.turn, first)
          }
          break
        }
        case "offered": {
          const first = yield* firstOf(written, "an offer")
          events.push(...(yield* pages))
          const id = yield* begin(event.turn, first)
          yield* as(event.write._tag)(ownStep(event.write, written, id))
          break
        }
      }
      return { messages: written, events, turn } satisfies Committed
    }))
  }, Effect.mapError((cause) => (cause instanceof StoreError && stepped.has(cause) ? cause : new StoreError({ op: "commit", cause }))))

  const beginTurn = Effect.fn("Store.beginTurn")(function*(givenStart: TurnStart, givenFirst: number) {
    const start = yield* decoded(Inputs.TurnStart, "start")(givenStart)
    const firstMsg = yield* decoded(Inputs.FirstMessage, "firstMsg")(givenFirst)
    yield* ceilingCheck(start.steps ?? null, start.tokens ?? null)
    yield* checked(numberFault("a turn's first message", firstMsg, "whole"))
    return yield* write("transaction", beginStep(start, firstMsg))
  }, failed("beginTurn"))

  // The cut turn's `start` (`resumeTurn`), after a check of its row: a
  // turn that is not there, or does not run, fails, and nothing is written.
  const resumeTurn = Effect.fn("Store.resumeTurn")(function*(given: number) {
    const turn = yield* decoded(Inputs.TurnId, "turn")(given)
    return yield* write("transaction", Effect.gen(function*() {
      const row = yield* TURNS.read(sql, { tenant, chat }, turn)
      if (row === undefined) return yield* Effect.fail(new Error(`the chat has no turn ${turn}`))
      yield* checked(Rules.resumeFault(row))
      return yield* eventStep({ type: "start", turn })
    }))
  }, failed("resumeTurn"))

  const startProgram = Effect.fn("Store.startProgram")(function*(given: NewProgram) {
    const program = yield* decoded(Inputs.NewProgram, "program")(given)
    yield* checked(callFault(program))
    return yield* write("transaction", Effect.gen(function*() {
      const id = yield* callStep(program)
      return { id, n: yield* eventStep({ type: "call", turn: program.turn, call: id }) }
    }))
  }, failed("startProgram"))

  const takeIn = Effect.fn("Store.takeIn")(function*(givenTurn: number, givenBody: string, givenLast: number) {
    const turn = yield* decoded(Inputs.ItemTurn, "turn")(givenTurn)
    const body = yield* decoded(Inputs.Text, "body")(givenBody)
    const last = yield* decoded(Inputs.Taken, "last")(givenLast)
    yield* checked(firstFault([numberFault("a turn", turn, "whole"), numberFault("the last message taken", last, "whole")]))
    return yield* write("transaction", Effect.gen(function*() {
      const n = yield* itemStep(turn, "user", body)
      yield* takenStep(last)
      return n
    }))
  }, failed("takeIn"))

  // Diagnostics
  // -----------

  const addDiagnostics = Effect.fn("Store.addDiagnostics")(function*(given: ReadonlyArray<NewDiagnostic>) {
    const rows = yield* decoded(Inputs.Diagnostics, "rows")(given)
    if (rows.length === 0) {
      return
    }
    yield* write("transaction", Effect.gen(function*() {
      const first = yield* next(sql, chat, "everchat_log", rows.length)
      for (const [k, row] of rows.entries()) {
        yield* sql`insert into everchat_log ${
          sql.insert({
            chat,
            n: first + k,
            level: row.level,
            source: row.source,
            text: row.text.toWellFormed(),
            launch: launch.id,
            created: Math.trunc(row.created)
          })
        }`
      }
    }))
  }, failed("addDiagnostics"))

  const dropDiagnostics = Effect.fn("Store.dropDiagnostics")(function*(given: number) {
    const before = yield* decoded(Inputs.LogBefore, "before")(given)
    const rows = yield* write("statement", sql<{ n: number }>`delete from everchat_log where chat = ${chat} and created < ${before} returning n`)
    return rows.length
  }, failed("dropDiagnostics"))

  return Store.of({
    ...read,
    launch,
    commit,
    beginTurn,
    resumeTurn,
    startProgram,
    takeIn,
    setDraft,
    setWakeups,
    addTurnItem,
    startCall,
    endCall,
    setCallPgid,
    pendCall,
    answerApproval,
    expireApprovals,
    startApproval,
    endApproval,
    cutApprovals,
    makeWake,
    pendWake,
    settleWake,
    stopWake,
    addDiagnostics,
    dropDiagnostics
  })
})

// The chats of a deployment
// -------------------------

// The tag `Chats` over the `SqlClient` in the context: a chat is made and
// found by its tenant and its UUID, which the caller of `make` gives, and
// its store and its reads are the ones that the local layers give for the
// file's chat. With the dialect's
// `beforeWrite`, the make's transaction runs `beforeWrite(sql, null)` as
// its first statement (lead, ec-9qt2rc, W6): a failure of it writes
// nothing and fails the make.
export const chatsOf = (sql: SqlClient.SqlClient, dialect: Dialect) =>
  Chats.of({
    make: Effect.fn("Chats.make")(function*(givenTenant: string, givenChat: string, givenPick: Pick) {
      const { tenant, chat } = yield* Inputs.decodeInput(Inputs.ChatName, "chat")({ tenant: givenTenant, chat: givenChat }).pipe(failed("make"))
      const pick = yield* Inputs.decodeInput(Pick, "pick")(givenPick).pipe(failed("make"))
      const id = parsed(tenant)
      if (Option.isNone(id)) return yield* new StoreError({ op: "make", cause: new Error("the tenant is no UUID") })
      const uuid = parsed(chat)
      if (Option.isNone(uuid)) return yield* new StoreError({ op: "make", cause: new Error("the chat is no UUID") })
      const before = dialect.beforeWrite
      const make = newChat(sql, dialect, id.value, uuid.value, pick)
      yield* sql.withTransaction(before === undefined ? make : Effect.andThen(before(sql, null), make)).pipe(
        Effect.mapError((cause) => (cause instanceof ChatTaken ? cause : new StoreError({ op: "make", cause })))
      )
      return uuidText(uuid.value)
    }),
    store: (givenTenant: string, givenChat: string, launch: LaunchInput) =>
      Effect.flatMap(
        Inputs.decodeInput(Inputs.ChatName, "chat")({ tenant: givenTenant, chat: givenChat }).pipe(failed("open")),
        ({ tenant, chat }) => open(sql, dialect, chatOf(sql, tenant, chat), launch)
      ),
    reads: Effect.fn("Chats.reads")(function*(givenTenant: string, givenChat: string) {
      const { tenant, chat } = yield* Inputs.decodeInput(Inputs.ChatName, "chat")({ tenant: givenTenant, chat: givenChat }).pipe(failed("open"))
      const found = yield* chatOf(sql, tenant, chat).pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(new StoreError({ op: "open", cause }))))
      return Reads.of(reading(sql, dialect, found))
    }),
    running: Effect.fn("Chats.running")(function*() {
      const rows = yield* sql<{ tenant: Uint8Array; uuid: Uint8Array; crashes: number }>`
        select c.tenant, c.uuid, (
          select count(*) from everchat_launch l
          where l.chat = r.chat and l.n >= r.launch and (l.ended is null or l.why = 'crash')
        ) as crashes
        from (
          select chat, min(launch) as launch from everchat_turn
          where status = 'running' and agent is null group by chat
        ) r join everchat_chat c on c.id = r.chat
        order by r.chat`
      return rows.map((row): Running => ({ tenant: uuidText(row.tenant), chat: uuidText(row.uuid), crashes: row.crashes }))
    }, failed("running"))
  })
