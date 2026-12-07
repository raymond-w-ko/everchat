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
// status, a kind, an end); a number that is not finite (NaN, Infinity, -0
// passes as 0). What it leaves to the checks that run next, still before
// the transaction (`...Fault` of `./rules.ts` and `./wake.ts`, whose texts
// a caller reads): a number's bounds (a whole number, up to 2^53, of 32
// bits), and the rules across fields (a turn's ceiling, a call's shape, a
// wake-up's make, an answer's lengths). A bare id of a row is decoded as a
// whole number here (`Id`): no check after it names one.
//
// A decoded value is a new value of the Schema's type: a field that the
// Schema does not name is not in it.

import { Effect, Schema, SchemaIssue } from "effect"
import { numberFault } from "./rules.ts"
import { Kind, Part, Pick, ViewName } from "./store.ts"

// A finite number (no NaN, no Infinity), maybe null, maybe not given.
const Finite = Schema.Finite
const FiniteOrNull = Schema.NullOr(Schema.Finite)
const maybe = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema))

// The id of a row of the chat, given alone (a call's, an approval's, a
// wake-up's): a whole number up to 2^53.
export const Id = Schema.Number.check(Schema.makeFilter((n: number) => numberFault("an id", n, "whole") ?? undefined))

export const Text = Schema.String
export const Flag = Schema.Boolean

export const NewMessage = Schema.Struct({
  kind: Kind,
  text: Schema.String,
  more: Schema.optional(Schema.Boolean),
  line: maybe(Schema.String),
  turn: maybe(Finite),
  call: maybe(Finite),
  images: Schema.optional(Schema.Array(Finite))
})

export const NewNode = Schema.Struct({ l: Finite, i: Finite, text: Schema.String })

export const View = Schema.Struct({ name: ViewName, parts: Schema.Array(Part), batch: Schema.Boolean })

export const NewUsage = Schema.Struct({
  served: Schema.Literals(["turn", "compaction", "goal"]),
  turn: maybe(Finite),
  node: maybe(Schema.Tuple([Finite, Finite])),
  pick: Pick,
  request: maybe(Schema.String),
  input: Finite,
  cacheRead: Finite,
  cacheWrite: Finite,
  output: Finite,
  searches: Schema.optional(Finite),
  micros: maybe(Finite),
  expected: maybe(Finite)
})

export const TurnStart = Schema.Struct({ head: Schema.String, steps: maybe(Finite), tokens: maybe(Finite) })

export const TurnEnd = Schema.Literals(["done", "stopped", "failed"])
export const ItemKind = Schema.Literals(["user", "turn", "back"])

export const CallEnd = Schema.Struct({
  status: Schema.Literals(["done", "failed", "denied", "cut"]),
  output: Schema.String,
  shown: Schema.optional(Finite)
})

export const NewCall = Schema.Struct({
  turn: Finite,
  parent: maybe(Finite),
  vendorId: maybe(Schema.String),
  fn: Schema.String,
  input: Schema.String
})

export const NewProgram = Schema.Struct({ turn: Finite, vendorId: Schema.String, fn: Schema.String, input: Schema.String })

export const ApprovalAnswer = Schema.Struct({ yes: Schema.Boolean, who: Schema.String, text: maybe(Schema.String) })

export const ApprovalEnd = Schema.Struct({ status: Schema.Literals(["done", "failed", "cut"]), output: Schema.String })

export const NewWake = Schema.Struct({
  text: Schema.String,
  cron: maybe(Schema.String),
  at: maybe(Finite),
  zone: Schema.String,
  first: Finite,
  turn: maybe(Finite),
  call: maybe(Finite)
})

export const WakePend = Schema.Struct({ pending: Finite, missed: Finite, due: FiniteOrNull })
export const WakeRead = Schema.Struct({ pending: Finite, missed: Finite })
export const WakeEnd = Schema.Literals(["done", "failed", "kept"])
export const WakeStop = Schema.Literals(["unwake", "person"])

export const NoteWrite = Schema.Union([
  Schema.TaggedStruct("tellApproval", { approval: Finite }),
  Schema.TaggedStruct("settleWake", { wake: Finite, turn: Finite, end: WakeEnd }),
  Schema.TaggedStruct("stopWake", { wake: Finite, why: WakeStop, call: maybe(Finite) }),
  Schema.TaggedStruct("setWakeups", { on: Schema.Boolean })
])

export const OfferWrite = Schema.Union([
  Schema.TaggedStruct("tellApproval", { approval: Finite }),
  Schema.TaggedStruct("fireWake", { wake: Finite, read: WakeRead })
])

export const Then = Schema.Union([
  Schema.TaggedStruct("endTurn", { turn: Finite, status: TurnEnd, why: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("endCall", { call: Finite, end: CallEnd }),
  Schema.TaggedStruct("addTurnItem", { turn: Finite, kind: ItemKind, body: Schema.String }),
  Schema.TaggedStruct("addUsage", { usage: NewUsage }),
  NoteWrite
])

export const Logged = Schema.Union([
  Schema.TaggedStruct("logged", { then: Schema.Array(Then) }),
  Schema.TaggedStruct("accepted", { turn: Schema.NullOr(TurnStart) }),
  Schema.TaggedStruct("offered", { turn: TurnStart, write: OfferWrite })
])

export const Change = Schema.Struct({
  from: Schema.optional(Finite),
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
  created: Finite
})
export const Diagnostics = Schema.Array(NewDiagnostic)

export const LaunchInput = Schema.Struct({
  pid: Finite,
  host: Schema.String,
  cwd: Schema.String,
  version: Schema.String,
  runTag: Schema.String,
  pick: Schema.optional(Pick)
})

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
