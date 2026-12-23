// Inputs
// ======
// The inputs of the store's members that write (`Store`, `Chats` of
// `./store.ts`), as Schemas. A store decodes each input with them at its
// edge, before its transaction (`decodeInput`): an input that is not of its
// type fails with a typed `StoreError` of the member, and nothing is
// written. The types of TypeScript hold only for a caller that keeps them;
// a caller that casts past them (an `as`, an `any`, a value from JSON) gets
// the same refusal on every store.
//
// What a decoder refuses: a field missing, or of another type (a number
// where a text goes, null where none may be); a word outside its list (a
// status, a kind, an end); a number that its column cannot hold. Every
// number of every input is decoded by one rule (`whole`): a whole number
// (`Schema.Int`: no fraction, no NaN, no Infinity; -0 passes as 0) within
// the range of the type of the column that takes it, read from the one
// description of the tables (`./tables.ts`): an `int8` from -128 to 127,
// an `int32` from -2^31 to 2^31 - 1, an `int64` within the safe integers
// (2^53 - 1 each way, past which a number of JavaScript is no longer
// exact). The description has no column of a real number; one would need
// a rule of its own here, and `whole` refuses to make one. A number that
// no column takes (`makeWake`'s limit) is of the safe integers too
// (`WHOLE`). What a decoder leaves to the checks that run next, still
// before the transaction (`...Fault` of `./rules.ts` and `./wake.ts`,
// whose texts a caller reads): a column's domain (a level from 0, a
// ceiling over 0), and the rules across fields (a turn's ceiling, a call's
// shape, a wake-up's make, an answer's lengths).
//
// A decoded value is a new value of the Schema's type: a field that the
// Schema does not name is not in it.

import { Effect, Schema, SchemaIssue } from "effect"
import { Kind, Part, Pick, ViewName } from "./store.ts"
import { table, type TableName, type Type } from "./tables.ts"

// The whole numbers of each type of column that holds numbers.
const RANGES: Partial<Record<Type["type"], readonly [number, number]>> = {
  int8: [-128, 127],
  int32: [-(2 ** 31), 2 ** 31 - 1],
  int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
}

const between = ([minimum, maximum]: readonly [number, number]) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

// The decoder of a number that the column `column` of `name` takes. A
// column that is not there, or that holds no whole number, is a fault of
// this module, found when it loads.
export const whole = (name: TableName, column: string) => {
  const found = table(name).columns.find((one) => one.name === column)
  const range = found === undefined ? undefined : RANGES[found.type.type]
  if (range === undefined) throw new Error(`${name}.${column} is no column of whole numbers`)
  return between(range)
}

// A number that no column takes: one of the safe integers.
export const WHOLE = between(RANGES.int64!)

const maybe = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema))

// The id of a row, given alone, by its table: its key's number.
export const TurnId = whole("everchat_turn", "n")
export const CallId = whole("everchat_call", "n")
export const ApprovalId = whole("everchat_approval", "n")
export const WakeId = whole("everchat_wake", "n")

export const Text = Schema.String
export const Flag = Schema.Boolean

export const NewMessage = Schema.Struct({
  kind: Kind,
  text: Schema.String,
  more: Schema.optional(Schema.Boolean),
  line: maybe(Schema.String),
  turn: maybe(whole("everchat_msg", "turn")),
  call: maybe(whole("everchat_msg", "call")),
  images: Schema.optional(Schema.Array(whole("everchat_msg_image", "image")))
})

export const NewNode = Schema.Struct({ l: whole("everchat_node", "l"), i: whole("everchat_node", "i"), text: Schema.String })

export const View = Schema.Struct({ name: ViewName, parts: Schema.Array(Part), batch: Schema.Boolean })

export const NewUsage = Schema.Struct({
  served: Schema.Literals(["turn", "compaction", "goal"]),
  turn: maybe(whole("everchat_usage", "turn")),
  node: maybe(Schema.Tuple([whole("everchat_usage", "node_l"), whole("everchat_usage", "node_i")])),
  pick: Pick,
  request: maybe(Schema.String),
  input: whole("everchat_usage", "input"),
  cacheRead: whole("everchat_usage", "cache_read"),
  cacheWrite: whole("everchat_usage", "cache_write"),
  output: whole("everchat_usage", "output"),
  searches: Schema.optional(whole("everchat_usage", "searches")),
  micros: maybe(whole("everchat_usage", "micros")),
  expected: maybe(whole("everchat_usage", "expected"))
})

export const TurnStart = Schema.Struct({
  head: Schema.String,
  steps: maybe(whole("everchat_turn", "steps")),
  tokens: maybe(whole("everchat_turn", "tokens"))
})

// A turn's first message (`beginTurn`).
export const FirstMessage = whole("everchat_turn", "first_msg")

export const TurnEnd = Schema.Literals(["done", "stopped", "failed"])
export const ItemKind = Schema.Literals(["user", "turn", "back"])
// The turn of a turn's item (`addTurnItem`, `takeIn`).
export const ItemTurn = whole("everchat_turn_item", "turn")
// The last message that a turn took in (`takeIn`): the chat's `taken`.
export const Taken = whole("everchat_chat", "taken")

export const CallEnd = Schema.Struct({
  status: Schema.Literals(["done", "failed", "denied", "cut"]),
  output: Schema.String,
  shown: Schema.optional(whole("everchat_call", "shown"))
})

// A call's process group (`setCallPgid`).
export const Pgid = whole("everchat_call", "pgid")

export const NewCall = Schema.Struct({
  turn: whole("everchat_call", "turn"),
  parent: maybe(whole("everchat_call", "parent")),
  vendorId: maybe(Schema.String),
  fn: Schema.String,
  input: Schema.String
})

export const NewProgram = Schema.Struct({ turn: whole("everchat_call", "turn"), vendorId: Schema.String, fn: Schema.String, input: Schema.String })

export const ApprovalAnswer = Schema.Struct({ yes: Schema.Boolean, who: Schema.String, text: maybe(Schema.String) })

export const ApprovalEnd = Schema.Struct({ status: Schema.Literals(["done", "failed", "cut"]), output: Schema.String })

export const NewWake = Schema.Struct({
  text: Schema.String,
  cron: maybe(Schema.String),
  at: maybe(whole("everchat_wake", "at")),
  zone: Schema.String,
  first: whole("everchat_wake", "first"),
  turn: maybe(whole("everchat_wake", "turn")),
  call: maybe(whole("everchat_wake", "call"))
})

export const WakePend = Schema.Struct({
  pending: whole("everchat_wake", "pending"),
  missed: whole("everchat_wake", "missed"),
  due: Schema.NullOr(whole("everchat_wake", "due"))
})
export const WakeRead = Schema.Struct({ pending: whole("everchat_wake", "pending"), missed: whole("everchat_wake", "missed") })
export const WakeEnd = Schema.Literals(["done", "failed", "kept"])
export const WakeStop = Schema.Literals(["unwake", "person"])
// The turn that settles a wake-up (`settleWake`), and the call that stops
// one (`stopWake`).
export const WakeTurn = whole("everchat_wake", "last_turn")
export const StopCall = whole("everchat_wake", "stop_call")

export const NoteWrite = Schema.Union([
  Schema.TaggedStruct("tellApproval", { approval: ApprovalId }),
  Schema.TaggedStruct("settleWake", { wake: WakeId, turn: WakeTurn, end: WakeEnd }),
  Schema.TaggedStruct("stopWake", { wake: WakeId, why: WakeStop, call: maybe(StopCall) }),
  Schema.TaggedStruct("setWakeups", { on: Schema.Boolean })
])

export const OfferWrite = Schema.Union([
  Schema.TaggedStruct("tellApproval", { approval: ApprovalId }),
  Schema.TaggedStruct("fireWake", { wake: WakeId, read: WakeRead })
])

export const Then = Schema.Union([
  Schema.TaggedStruct("endTurn", { turn: TurnId, status: TurnEnd, why: Schema.NullOr(Schema.String), next: Schema.optional(TurnStart) }),
  Schema.TaggedStruct("endCall", { call: CallId, end: CallEnd }),
  Schema.TaggedStruct("addTurnItem", { turn: ItemTurn, kind: ItemKind, body: Schema.String }),
  Schema.TaggedStruct("addUsage", { usage: NewUsage }),
  NoteWrite
])

export const Logged = Schema.Union([
  Schema.TaggedStruct("logged", { then: Schema.Array(Then) }),
  Schema.TaggedStruct("accepted", { turn: Schema.NullOr(TurnStart) }),
  Schema.TaggedStruct("offered", { turn: TurnStart, write: OfferWrite })
])

export const Change = Schema.Struct({
  from: Schema.optional(whole("everchat_msg", "i")),
  messages: Schema.Array(NewMessage),
  key: Schema.NullOr(Schema.String),
  nodes: Schema.Array(NewNode),
  views: Schema.Array(View),
  usage: Schema.Array(NewUsage),
  event: Schema.NullOr(Logged)
})

export const NewDiagnostic = Schema.Struct({
  level: Schema.Literals(["debug", "info", "warn", "error"]),
  source: Schema.String,
  text: Schema.String,
  created: whole("everchat_log", "created")
})
export const Diagnostics = Schema.Array(NewDiagnostic)
// The time before which diagnostics go (`dropDiagnostics`).
export const LogBefore = whole("everchat_log", "created")

export const LaunchInput = Schema.Struct({
  pid: whole("everchat_launch", "pid"),
  host: Schema.String,
  cwd: Schema.String,
  version: Schema.String,
  runTag: Schema.String,
  pick: Schema.optional(Pick)
})

// A chat's tenant and its UUID, as text (`Chats`).
export const ChatName = Schema.Struct({ tenant: Schema.String, chat: Schema.String })

// The text of a decoder's refusal: its first issue. A check's own text (a
// sentence that names its field) as it is; one of the Schema's own (`Expected
// ...`, a key missing or more) with the path of the field, so that a reader
// knows which one.
const formatter = SchemaIssue.makeFormatterStandardSchemaV1()
const refusal = (issue: SchemaIssue.Issue, what: string): string => {
  const first = formatter(issue).issues[0]
  if (first === undefined) return `${what}: the input is not of its type`
  const path = (first.path ?? []).map((part) => (typeof part === "object" && part !== null && "key" in part ? String(part.key) : String(part)))
  return /^(Expected|Missing|Unexpected|Invalid)/.test(first.message) ? `${[what, ...path].join(".")}: ${first.message}` : first.message
}

// Decodes `value` with `schema` (no service), `what` naming it in a
// refusal (the argument's name: `end`, `call`). It fails with an `Error`,
// which the member's `StoreError` wraps.
export const decodeInput = <S extends Schema.Decoder<unknown, never>>(schema: S, what: string) => (value: unknown): Effect.Effect<S["Type"], Error> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError((error) => new Error(refusal(error.issue, what))))
