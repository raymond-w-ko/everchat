// The comparison of the two stores
// ================================
// Two pieces: SQLite's store (the oracle: the program runs on it) and the
// store on MariaDB (`./mariadb.ts`), both the shared store's statements
// (`@everchat/sqlite/sql`) over their own dialect. The relation: equal.
// For each seed, one random sequence of the store's writes runs on a chat
// of a SQLite file and on a chat of a fresh MariaDB schema, under one test
// clock, and each answer is equal; at the seed's end, so is every read of
// the chat. The contract's suites prove the cases that someone wrote; this
// test finds the sequences that no one wrote (a collation, an order of
// rows, a number's type, a `set` that reads its own row).
//
// - The set-up. For each version that `EVERCHAT_MARIADB` names, one private
//   server (`../tests/server.ts`) and one schema of the store
//   (`../tests/schema.ts`, `make`) for the file, and one SQLite file. For
//   each seed, a new tenant (its UUID made of the seed) and a new chat in
//   each (`Chats.make`, then `Chats.store` with the same launch's input),
//   so the two chats start empty and their rows' numbers are the
//   program's on both. The two stores run in one effect under one
//   `TestClock`: a step sets the clock, runs its call on SQLite's store,
//   then on MariaDB's.
// - The sequence. `seeded(seed)` of the contract's model of the wake-ups
//   (no `Math.random`), for the seeds of `SEEDS` (1 to the count of
//   `seedCount`: 20 at the depth `full`, 100 at `deep`), `STEPS` steps a
//   seed. A step is one call of a member that writes (`GENERATORS`, one
//   for each such member of `Store`; none is left out: `NOT_GENERATED` is
//   empty), with its arguments from the generator and from the chat that
//   the sequence made (a row's number that is there, one that is not, one
//   of another kind), read from SQLite's store before the step; and, one
//   time in ten, the step before it again. A `commit` writes the parts of
//   one event (`aChange`), and one time in five its last write fails (a
//   told approval that is not there). A `say` is a keyed message as the
//   program writes it: a `commit` of its pages and its `accepted` event.
//   Each seed has a focus by its number
//   (`FOCI`: the approvals, the wake-ups, the tree, the turns, the
//   messages), whose steps take the ways of its rows more often (`WAYS`,
//   `next`): a function's call to `pendCall`, an approval answered, started,
//   ended and told of its end less often; a wake-up made, its fire waiting
//   and fired; so that each list that the end reads has two rows and more
//   (`LISTS`). The ways steer on purpose by the chat's state (two running
//   turns of each agent, two answered yes, two stopped rows, a node and a
//   key that are new), so that a seed of a focus reaches each of its
//   lists most often, not by chance (the floor's rule, at `LISTED`). The
//   generator's times stay safe integers (`atMost`).
// - The tokens (`TEXTS` and the lists beside it). Texts that are empty,
//   that end with a space, that differ only in a letter's case or in an
//   accent (composed and not), with an emoji (4 bytes in UTF-8), a quote
//   and a backslash, a NUL character, a lone surrogate; texts at a
//   member's bound of length and one over it (`WHO_MAX`, `ANSWER_MAX`,
//   `WAKE_TEXT_MAX`, the sender's key), and at the length of the column on
//   MariaDB, in letters and in emoji; numbers 0, 1, -1, the bounds of a
//   32-bit integer and the largest safe integer (but for the five
//   arguments of `NAMED`, kept below 2^31); bytes with every value from 0
//   to 255; the same key, name or number two times in a row.
// - The comparison. After each call the two exits are equal: a success by
//   its value (`canon`: a `Uint8Array`, a `Buffer` too, by its bytes; an
//   `Option` by its tag and value), a failure by every reason of its
//   cause, in order: an error by its tag, and for a `StoreError` by its
//   `op` and, when its cause is the store's own plain `Error`, that text:
//   never by a text of the database or of its driver. A defect by its
//   plain `Error`'s text, else its class. At a seed's end,
//   after both launches ended, every member of `Reads` (through
//   `Chats.reads`), with the arguments that the sequence makes meaningful
//   (each row's number that it made, and one that it did not), gives
//   equal answers, but those of `NOT_COMPARED` (`version`, R5). `keyed`
//   reads the keys that the seed gave and their near forms, but those of
//   another form (`NOT_READ_KEYS`). The values that a database makes and
//   that the two cannot share are in `UNSHARED`, compared by their form
//   only.
// - A failure's message names the version, the seed, the step (with the
//   clock), the member with its arguments, the two answers, and the steps
//   of the seed up to it: a fixed case is the seed's sequence cut to the
//   steps that show it (`FIXED`). A seed's whole run is under one exit: a
//   failure of either store at any place (the making of the chat, the
//   oracle's reads before a step, the end's reads) is reported in the
//   same way, with its place and its own text, and the group's other seeds
//   still run and report. The one that it found, ruled by the
//   lead (O9) a named difference until a check of the shared store fixes
//   it: MariaDB's 32-bit columns (`NAMED`), which refuse a number from
//   2^31 on that SQLite keeps; its fixed cases assert the difference as it
//   is, so they fail on the day that the stores agree.
// - The variable, as in `client.test.ts`: not set, one skipped case with a
//   printed line (the unit tier, the scoped check); set with no path, a
//   failing case; else, for each version, one case for each `GROUP`
//   seeds, each with the hang limit `SLOW` and no assertion of time. A
//   case prints its count of calls by member. The case of the members also
//   counts, on SQLite's store alone, what the seeds reach, in a table that
//   it prints: for each list that the end reads (`LISTS`; those that cannot
//   give two rows are in `NOT_LISTED`, with their reason), the seeds whose
//   answer has two rows or more; for each read that leaves rows out by a
//   state (`STATES`), the seeds where it gave a row and left out one of the
//   chat for that state (`untoldApprovals`: a told approval); each at
//   least a share `LISTED` of the seeds. And the seeds whose
//   end reads a keyed message, at least a share `REACHED`. Both floors are
//   shares of the count, so they hold at 20 seeds as at 100.
//
// The generator stays in this file, with its seeds: a review runs it with
// other seeds (`SEEDS`), more steps (`STEPS`) and wider tokens.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Cause, Context, Effect, Exit, Layer, Option, Redacted } from "effect"
import { SqlError } from "effect/sql"
import { TestClock } from "effect/testing"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  ANSWER_MAX,
  type Approval,
  ApprovalStatus,
  type Call,
  type Change,
  Chats,
  Kind,
  type LaunchInput,
  type NewMessage,
  type Pick,
  type Reading,
  SENDER_KEY,
  type Store,
  StoreError,
  type Then,
  TOLD,
  type Turn,
  WAIT,
  WAKE_TEXT_MAX,
  type Wake,
  WHO_MAX
} from "@everchat/core/store"
import { chatsLayer as sqliteChatsLayer } from "@everchat/sqlite/bun"
import { SEEDS, seeded } from "@everchat/sqlite/contract/store2"
import { make, texts } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { chatsLayer as mariadbChatsLayer } from "./mariadb.ts"
import { errnoOf } from "./session.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The steps of a seed, and the seeds of one case. At 40 steps a seed of
// the approvals could not reach its five approvals in their states (two
// waiting or answered yes, two ends untold, one told) in about one seed in
// three (ec-7.1); at 60 it does in about 9 of 10.
const STEPS = 60
const GROUP = 10

// What the seeds reach: at least this share of them read a keyed message at
// the end, so that a change of the generator that loses them fails (and
// `LISTED` for the lists). Measured on the seeds 1 to 1,200 (ec-7.1): each
// window of 20 seeds in a row had 6 or more (the floor is 4).
const REACHED = 0.2

// The hang limit of a start or a stop of a server, and of a case: no
// measure of speed.
const SLOW = 4 * WAIT_MAX

// The clock at a seed's start, and an hour.
const T0 = 1_800_000_000_000
const H = 3_600_000
const MAX = Number.MAX_SAFE_INTEGER

const PICK: Pick = { vendor: "vendor-a", model: "model-a", effort: "medium", speed: "slow" }
const LAUNCH: LaunchInput = { pid: process.pid, host: "host-a", cwd: "/work", version: "0.0.0-test", runTag: "tag" }

// The tenant of a seed: a UUID made of the seed, new in each database.
const tenantOf = (seed: number) => `00000000-0000-4000-8000-${seed.toString(16).padStart(12, "0")}`

// The version that a server's Nix output path names: `...-mariadb-server-10.11.18`.
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

// A new schema's name for the file.
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

type StoreService = typeof Store.Service

// The members of `Store` that write: all of it but its reads and its launch.
type Member = Exclude<keyof StoreService, keyof Reading | "launch">

// The members that write and that the generator does not call, each with
// its reason: none.
const NOT_GENERATED: ReadonlyArray<{ readonly member: Member; readonly why: string }> = []

// The reads that the end of a seed does not compare, each with its reason.
const NOT_COMPARED: ReadonlyArray<{ readonly member: keyof Reading; readonly why: string }> = [
  { member: "version", why: "R5: SQLite's data_version has no counterpart on MariaDB, whose store fails this read by design" }
]

// The values that a database makes and that the two cannot share, each
// compared by its form only, with its reason. No answer holds an id of the
// shared list of picks: a pick is given by its four texts.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UNSHARED: ReadonlyArray<{ readonly value: string; readonly why: string }> = [
  { value: "Chat.uuid (the read `chat`, and `snapshot` of it)", why: "Chats.make draws a new UUIDv4 for each chat: compared as a UUIDv4's form" }
]

// The tokens
// ----------

const emoji = "\u{1F600}"
const repeat = (unit: string, n: number) => unit.repeat(n)

// Texts of any member that takes one.
const TEXTS: ReadonlyArray<string> = [
  "",
  " ",
  "a",
  "a ",
  "A",
  "é", // é, composed
  "é", // é, a letter and its accent
  "É",
  "ß",
  "SS",
  emoji,
  `a${emoji}b`,
  "it's a \"quote\" and a back\\slash",
  "a\u0000b",
  "lone \ud800 surrogate",
  "\t\n",
  repeat("x", 64),
  repeat(emoji, 64)
]

// A text at the column's length on MariaDB (in letters and in emoji, each
// one character there), and the tokens.
const upTo = (length: number): ReadonlyArray<string> => [...TEXTS, repeat("x", length), repeat(emoji, length)]

const WHO: ReadonlyArray<string> = ["", "a", "A", repeat("x", WHO_MAX), repeat("x", WHO_MAX + 1), repeat(emoji, WHO_MAX / 2), repeat(emoji, WHO_MAX / 2) + "x", "a ", "é"]
const ANSWERS: ReadonlyArray<string | null | undefined> = [undefined, null, ...TEXTS, repeat("x", ANSWER_MAX), repeat("x", ANSWER_MAX + 1), repeat(emoji, ANSWER_MAX / 2)]
const WAKE_TEXTS: ReadonlyArray<string> = [...TEXTS, repeat("x", WAKE_TEXT_MAX), repeat("x", WAKE_TEXT_MAX + 1), repeat(emoji, WAKE_TEXT_MAX / 2), "\ud800"]
// Sender's keys: of the form (visible ASCII, 1 to 128) and not.
const KEYS: ReadonlyArray<string> = ["k", "K", "k2", repeat("a", 128), repeat("a", 129), "", "k ", "q'\"\\`", "~!", "é", "k\u0000", "\u007f"]
const NUMBERS: ReadonlyArray<number> = [0, 1, 2, -1, 2 ** 31 - 1, 2 ** 31, MAX]

// The named differences (lead, O9): the arguments that the store on
// MariaDB refuses and SQLite keeps, which the generator keeps below 2^31.
// Each is a column of 32 bits on MariaDB (`int(11)`): a number from 2^31 on
// fails there with the server's error 1264 (out of range, under the
// session's strict `sql_mode`), as a `StoreError` of the member, while
// SQLite stores it, and the member takes it. The fix is a check of the
// shared store, before the transaction, for both stores: a later bead's.
// Until then the fixed cases (`FIXED`) assert the difference as it is, and
// fail on the day that the stores agree.
const BITS_32 = 2 ** 31
const OUT_OF_RANGE = 1264
const NAMED: ReadonlyArray<{ readonly member: Member; readonly argument: string; readonly column: string }> = [
  { member: "putImage", argument: "width", column: "everchat_image.width" },
  { member: "putImage", argument: "height", column: "everchat_image.height" },
  { member: "putNodes", argument: "a node's l", column: "everchat_node.l" },
  { member: "startTurn", argument: "steps (of the ceiling)", column: "everchat_turn.steps" },
  { member: "setCallPgid", argument: "pgid", column: "everchat_call.pgid" }
]
const below32 = (list: ReadonlyArray<number>) => list.filter((n) => n < BITS_32)
const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, k) => k)
const KIND_NAMES: ReadonlyArray<Kind> = Kind.literals
const PICKS: ReadonlyArray<Pick> = [
  PICK,
  { vendor: "Vendor-A", model: "model-a", effort: "medium", speed: "slow" },
  { vendor: "vendor-a ", model: "model-a", effort: "medium", speed: "slow" },
  { vendor: "vé", model: "modél", effort: "", speed: emoji },
  { vendor: repeat("v", 64), model: repeat(emoji, 128), effort: repeat("e", 32), speed: repeat(emoji, 32) },
  { vendor: "a\u0000b", model: "it's \\", effort: "high", speed: "fast" }
]

// The generator
// -------------

// A step's name: a member that writes, or `say`, which is no member: a
// keyed message as the program writes it (`Turns.say`), in one
// `transaction` of the store, the `append` with its key and the `accepted`
// event on its first page. A keyed `append` with no event stays a step of
// its own, less often: `keyed` of its key dies, on both stores.
type Name = Member | "say"

// A call of a member that writes, as data: a fixed case is a list of them.
// `pendCall`'s text is a template, its `{n}` the approval's number; the
// store's `transaction` holds two calls; `say` holds the `append`'s two
// arguments.
interface Step {
  readonly at: number // the clock, from T0
  readonly member: Name
  readonly args: ReadonlyArray<unknown>
}

// The chat as SQLite's store has it before a step (the oracle's reads).
interface Seen {
  readonly count: number
  readonly lastMore: boolean
  readonly seq: number
  readonly turns: ReadonlyArray<Turn>
  readonly calls: ReadonlyArray<Call>
  readonly approvals: ReadonlyArray<Approval>
  readonly wakes: ReadonlyArray<Wake>
  readonly images: ReadonlyArray<{ readonly id: number; readonly name: string }>
  readonly heads: ReadonlyArray<{ readonly id: number; readonly body: string }>
  readonly nodes: ReadonlyArray<readonly [number, number]>
}

const look = (reads: Reading) =>
  Effect.gen(function*() {
    const count = yield* reads.count
    const last = count === 0 ? [] : yield* reads.messages(count - 1, count)
    const turns = yield* reads.turns(null, 1000)
    const calls = (yield* Effect.forEach(turns, (turn) => reads.calls(turn.id))).flat()
    const images: Array<{ id: number; name: string }> = []
    for (let n = 1;; n++) {
      const image = yield* reads.image(n)
      if (Option.isNone(image)) break
      images.push({ id: n, name: image.value.name })
    }
    const heads: Array<{ id: number; body: string }> = []
    for (let n = 1;; n++) {
      const head = yield* reads.head(n)
      if (Option.isNone(head)) break
      heads.push({ id: n, body: head.value })
    }
    const nodes = (yield* Effect.forEach(yield* reads.levels, ({ l }) => reads.nodesIn(l, 0, MAX))).flat().map((node) => [node.l, node.i] as const)
    const seen: Seen = {
      count,
      lastMore: last[0]?.more ?? false,
      seq: (yield* reads.chat).seq,
      turns,
      calls,
      approvals: yield* reads.approvals(),
      wakes: yield* reads.wakes(),
      images,
      heads,
      nodes
    }
    return seen
  })

type Random = ReturnType<typeof seeded>

const chance = (random: Random, p: number) => random.next() < p
const between = (random: Random, low: number, high: number) => low + Math.floor(random.next() * (high - low + 1))

// A row's number: one that is there (mostly), one that is not, or one of
// another kind.
const anId = (random: Random, have: ReadonlyArray<number>, other: ReadonlyArray<number> = []) =>
  have.length > 0 && chance(random, 0.7)
    ? random.pick(have)
    : random.pick([0, Math.max(0, ...have) + 1, MAX, -1, ...(other.length > 0 ? [random.pick(other)] : [])])

// A row's number of `rows` (the rows in the state that the member
// changes, as the program picks them), most often; else `anId`.
const prefer = (random: Random, rows: ReadonlyArray<number>, have: ReadonlyArray<number>, other: ReadonlyArray<number> = []) =>
  rows.length > 0 && chance(random, 0.8) ? random.pick(rows) : anId(random, have, other)

// The approvals whose end the chat has not been told of (`untoldApprovals`).
const untold = (c: Context_) => c.seen.approvals.filter((approval) => TOLD.includes(approval.status) && approval.msg === null).map((approval) => approval.id)
const inState = (c: Context_, status: ApprovalStatus) => c.seen.approvals.filter((approval) => approval.status === status).map((approval) => approval.id)

// A text with each letter in the other case.
const swapCase = (text: string) => [...text].map((one) => (one === one.toLowerCase() ? one.toUpperCase() : one.toLowerCase())).join("")

const maybe = <A>(random: Random, p: number, value: () => A): A | undefined => (chance(random, p) ? value() : undefined)

// A seed's focus: the part of the chat whose ways (`WAYS`) its steps take
// more often, one of five by the seed's number, so that each list that the
// end reads has seeds that bring it to two rows and more (`LISTS`).
const FOCI = ["approvals", "wakes", "tree", "turns", "messages"] as const
type Focus = typeof FOCI[number]

// What a generator reads: the chat, the clock, the keys given so far.
interface Context_ {
  readonly focus: Focus
  readonly random: Random
  readonly seen: Seen
  readonly now: number // absolute
  readonly keys: ReadonlyArray<string>
}

const turnIds = (c: Context_) => c.seen.turns.map((turn) => turn.id)
const callIds = (c: Context_) => c.seen.calls.map((call) => call.id)
const programIds = (c: Context_) => c.seen.calls.filter((call) => call.parent === null).map((call) => call.id)
const messageIds = (c: Context_) => Array.from({ length: c.seen.count }, (_, k) => k)
const approvalIds = (c: Context_) => c.seen.approvals.map((approval) => approval.id)
const wakeIds = (c: Context_) => c.seen.wakes.map((wake) => wake.id)

const newMessage = (c: Context_): NewMessage => {
  const { random } = c
  return {
    kind: random.pick(KIND_NAMES),
    text: random.pick(TEXTS),
    more: random.pick([undefined, false, false, true]),
    line: random.pick([undefined, null, random.pick(TEXTS)]),
    // In a seed of the messages, a turn and a call less often, so that the
    // message is kept (its images: `imagesOf`).
    turn: maybe(random, c.focus === "messages" ? 0.1 : 0.3, () => anId(random, turnIds(c), callIds(c))),
    call: maybe(random, c.focus === "messages" ? 0.05 : 0.2, () => anId(random, callIds(c), turnIds(c))),
    images: maybe(random, c.focus === "messages" ? 0.7 : 0.2, () => {
      const have = c.seen.images.map((image) => image.id)
      // Two images that are there, most often when there are two.
      if (have.length >= 2 && chance(random, c.focus === "messages" ? 0.8 : 0.6)) {
        const first = random.pick(have)
        return [first, random.pick(have.filter((id) => id !== first))]
      }
      return Array.from({ length: between(random, 0, 2) }, () => anId(random, have))
    })
  }
}

// A key that the seed gave, or a token; in a seed of the messages, most
// often a new key of the form, so that the keyed messages are kept
// (`keyed`, `eventsAfter`).
const aKey = (c: Context_) =>
  c.keys.length > 0 && chance(c.random, 0.3)
    ? c.random.pick(c.keys)
    : c.focus === "messages" && chance(c.random, 0.8)
    ? `m${c.keys.length}`
    : c.random.pick(KEYS)

// A node's (l, i): one that is there, or another; for `putNodes`, its `l`
// below 2^31 (`NAMED`).
const aPart = (c: Context_, below = false): readonly [number, number] =>
  c.seen.nodes.length > 0 && chance(c.random, 0.6)
    ? c.random.pick(c.seen.nodes)
    : [c.random.pick(below ? [0, 1, 2, BITS_32 - 1] : [0, 1, 2, MAX]), c.random.pick([0, 1, 3, MAX])]

// The agents whose running turns the end reads (`runningTurns`).
const AGENTS: ReadonlyArray<number | null> = [null, 1, MAX]

const aCeiling = (random: Random) =>
  random.pick<{ steps?: number | null; tokens?: number | null }>([
    {},
    {},
    { steps: null, tokens: null },
    { steps: 1, tokens: 1 },
    { steps: 20, tokens: 100_000 },
    { steps: 2 ** 31 - 1, tokens: 2 ** 31 },
    { steps: BITS_32 - 1, tokens: MAX },
    { steps: 0, tokens: 1 },
    { steps: 5 },
    { steps: 1.5, tokens: 2 }
  ])

// The generator's times (`pending`, `due`, `first`, `at`, a slot made of
// a row's slot) stay in the members' domain: a safe integer, at most MAX;
// where one adds to a value at MAX it stays at MAX. SQLite's store keeps a
// `pending` past MAX and cannot read it back; no caller of the program
// gives one (a slot is at or before now); and the check of such numbers in
// the shared store is a later change's.
const atMost = (n: number) => Math.min(n, MAX)

// The slots that a `pendWake` may give a row: before, at and after its
// slot, its waiting pending and its due, and now.
const slots = (row: Wake | undefined, now: number) =>
  [row?.slot, row?.pending, row?.due, now].filter((base): base is number => base !== null && base !== undefined).flatMap((base) => [base - H, base - 1, base, base + 1, base + H].map(atMost))

type Generator = (c: Context_) => ReadonlyArray<unknown>

// One generator for each member that writes: its arguments.
const GENERATORS: Record<Member, Generator> = {
  commit: (c) => [aChange(c)],
  beginTurn: (c) => [{ head: c.random.pick(["{}", ...TEXTS]), ...aCeiling(c.random) }, c.random.pick([0, c.seen.count, MAX, -1])],
  startProgram: (c) => [{ turn: anId(c.random, turnIds(c), callIds(c)), vendorId: `call_${c.seen.calls.length}`, fn: "run", input: c.random.pick(TEXTS) }],
  takeIn: (c) => [
    prefer(c.random, c.seen.turns.filter((turn) => turn.status === "running").map((turn) => turn.id), turnIds(c), callIds(c)),
    c.random.pick(TEXTS),
    c.random.pick([-1, 0, 1, c.seen.count - 1, c.seen.count, MAX])
  ],
  setPick: ({ random }) => [random.pick(PICKS)],
  setGoal: ({ random }) => [random.pick([null, ...TEXTS])],
  setDraft: ({ random }) => [random.pick([null, ...TEXTS])],
  setTaken: (c) => [c.random.pick([-1, 0, 1, c.seen.count - 1, c.seen.count, MAX])],
  setWakeups: ({ random }) => [random.pick([true, false])],
  append: (c) => {
    const messages = Array.from({ length: c.random.pick([0, 1, 1, 1, 2, 3]) }, () => newMessage(c))
    return chance(c.random, 0.5) ? [messages, c.random.pick([undefined, null, aKey(c)])] : [messages]
  },
  putNodes: (c) => {
    // In a seed of the tree, most often new nodes of the three lowest
    // levels, each at the first index that its level has free (none that
    // is there, which fails the write), so that each level holds two nodes
    // and more (`nodesIn`), level 0 its nodes 1 and 2 too.
    const tree = c.focus === "tree"
    const taken = new Set(c.seen.nodes.map(([l, i]) => `${l} ${i}`))
    const fresh = (l: number) => {
      let i = 0
      while (taken.has(`${l} ${i}`)) i++
      taken.add(`${l} ${i}`)
      return [l, i] as const
    }
    const newOnly = tree && chance(c.random, 0.85)
    return [
      Array.from({ length: newOnly ? between(c.random, 1, 3) : between(c.random, 0, 3) }, () => {
        const [l, i] = newOnly ? fresh(c.random.pick([0, 0, 1, 2])) : chance(c.random, tree ? 0.2 : 0.5) ? aPart(c, true) : [c.random.pick([0, 0, 1, 2]), between(c.random, 0, tree ? 2 : 3)]
        return { l, i, text: c.random.pick(TEXTS) }
      })
    ]
  },
  putView: (c) => [{
    name: c.random.pick(["chat", "seen"] as const),
    parts: Array.from({ length: between(c.random, 0, 3) }, () => aPart(c)),
    batch: c.random.pick([true, false])
  }],
  putImage: (c) => [{
    // A name that is there, another letter case of one, or a token.
    name: c.seen.images.length > 0 && chance(c.random, 0.5)
      ? c.random.pick([(name: string) => name, swapCase])(c.random.pick(c.seen.images).name)
      : c.random.pick(upTo(64)),
    type: c.random.pick(["image/png", "", "Image/PNG", repeat("t", 127), repeat(emoji, 127)]),
    width: c.random.pick(below32(NUMBERS)),
    height: c.random.pick(below32(NUMBERS)),
    source: c.random.pick(["person", "tool"] as const),
    bytes: c.random.pick([ALL_BYTES, new Uint8Array(0), Uint8Array.of(0), Uint8Array.of(255, 0, 255), Uint8Array.from({ length: 33 }, () => between(c.random, 0, 255))])
  }],
  putHead: (c) => [c.seen.heads.length > 0 && chance(c.random, 0.3) ? c.random.pick(c.seen.heads).body : c.random.pick(["{}", ...TEXTS])],
  addUsage: (c) => {
    // In a seed of the tree or of the turns, small counts, whose sums
    // `usageTotals` reads back; else the tokens, the largest too.
    const small = c.focus === "tree" || c.focus === "turns"
    const count = () => c.random.pick(small ? [0, 1, 2, 1000] : NUMBERS)
    return [{
    served: c.random.pick(["turn", "compaction", "goal"] as const),
    // Most often a turn that is there, as the turn loop gives it: in a seed
    // of the turns, its first turn half the time (two rows of usage of one
    // turn: `usage({ turn })`). In a seed of the tree, most often none (a
    // compaction's), so that the row is kept where the seed has no turn.
    turn: c.focus === "tree" && chance(c.random, 0.7)
      ? c.random.pick([undefined, null])
      : c.seen.turns.length > 0 && chance(c.random, c.focus === "turns" ? 0.8 : 0.6)
      ? (c.focus === "turns" && chance(c.random, 0.7) ? Math.min(...turnIds(c)) : c.random.pick(c.seen.turns).id)
      : c.random.pick([undefined, null, anId(c.random, turnIds(c), callIds(c))]),
    // In a seed of the tree, most often a node that is there, its first one
    // most often: two rows of usage of one node (`usage({ node })`).
    // In a seed of the turns, most often none, so that the row is kept.
    node: c.seen.nodes.length > 0 && chance(c.random, c.focus === "tree" ? 0.8 : 0.3)
      ? (c.focus === "tree" && chance(c.random, 0.6) ? c.seen.nodes[0]! : c.random.pick(c.seen.nodes))
      : c.focus === "turns" && chance(c.random, 0.8)
      ? c.random.pick([undefined, null])
      : c.random.pick([undefined, null, aPart(c)]),
    pick: c.random.pick(PICKS),
    request: c.random.pick([undefined, null, ...upTo(255)]),
    input: count(),
    cacheRead: count(),
    cacheWrite: count(),
    output: count(),
    searches: c.random.pick([undefined, ...(small ? [0, 1] : NUMBERS)]),
    micros: c.random.pick([undefined, null, ...(small ? [0, 1, 1000] : NUMBERS)]),
    expected: c.random.pick([undefined, null, ...(small ? [0, 1, 1000] : NUMBERS)])
  }]
  },
  startTurn: (c) => {
    const running = c.seen.turns.filter((turn) => turn.status === "running")
    // In a seed of the turns, most often the agent of `AGENTS` with the
    // fewest running turns, and a ceiling that the store takes: two
    // running turns of each (`runningTurns`). Else half the time the agent
    // of a turn that runs.
    const fewest = () => {
      const counts = AGENTS.map((agent) => running.filter((turn) => turn.agent === agent).length)
      return c.random.pick(AGENTS.filter((_, k) => counts[k] === Math.min(...counts)))
    }
    const steered = c.focus === "turns" && chance(c.random, 0.85)
    return [{
      agent: steered
        ? fewest()
        : running.length > 0 && chance(c.random, 0.5)
        ? c.random.pick(running).agent
        : c.random.pick(c.focus === "turns" ? [null, 1, MAX, MAX] : [undefined, null, 1, 2, MAX]),
      pick: c.random.pick(PICKS),
      head: c.seen.heads.length > 0 && chance(c.random, 0.3) ? c.random.pick(c.seen.heads).body : c.random.pick(["{}", ...TEXTS]),
      firstMsg: c.random.pick([0, c.seen.count, MAX, -1]),
      ...(steered ? c.random.pick([{}, { steps: 20, tokens: 100_000 }]) : aCeiling(c.random))
    }]
  },
  endTurn: (c) => {
    const running = c.seen.turns.filter((turn) => turn.status === "running").map((turn) => turn.id)
    return [anId(c.random, running.length > 0 && chance(c.random, 0.8) ? running : turnIds(c), callIds(c)), c.random.pick(["done", "stopped", "failed"] as const), ...(chance(c.random, 0.7) ? [c.random.pick([null, ...TEXTS])] : [])]
  },
  addTurnItem: (c) => [
    prefer(c.random, c.seen.turns.filter((turn) => turn.status === "running").map((turn) => turn.id), turnIds(c), callIds(c)),
    c.random.pick(["user", "turn", "back"] as const),
    c.random.pick(TEXTS)
  ],
  startCall: (c) => {
    // Most often, as the table wants it, a function's call under a program
    // that runs, else a program of a turn that is there: the way to
    // `pendCall`, so that the approvals' reads compare lists of two rows
    // and more.
    const programs = c.seen.calls.filter((call) => call.parent === null && call.status === "running")
    if (programs.length > 0 && chance(c.random, 0.6)) {
      const program = c.random.pick(programs)
      return [{ turn: program.turn, parent: program.id, fn: c.random.pick(["run", "ask", ...TEXTS]), input: c.random.pick(TEXTS) }]
    }
    if (c.seen.turns.length > 0 && chance(c.random, 0.5)) {
      const running = c.seen.turns.filter((turn) => turn.status === "running")
      const turn = c.random.pick(running.length > 0 ? running : c.seen.turns)
      return [{ turn: turn.id, vendorId: `call_${c.seen.calls.length}`, fn: "run", input: c.random.pick(TEXTS) }]
    }
    const program = chance(c.random, 0.5)
    const parent = program ? c.random.pick([undefined, null]) : anId(c.random, programIds(c), turnIds(c))
    // Mostly as the table wants it (a vendor's id exactly for a program).
    const right = chance(c.random, 0.9)
    const vendorId = program === right ? c.random.pick(upTo(255)) : c.random.pick([undefined, null])
    return [{
      turn: anId(c.random, turnIds(c), callIds(c)),
      parent,
      vendorId,
      fn: c.random.pick(["run", "ask", ...upTo(64)]),
      input: c.random.pick(TEXTS)
    }]
  },
  endCall: (c) => {
    const running = c.seen.calls.filter((call) => call.status === "running").map((call) => call.id)
    return [anId(c.random, running.length > 0 && chance(c.random, 0.8) ? running : callIds(c), turnIds(c)), {
      status: c.random.pick(["done", "failed", "denied", "cut"] as const),
      output: c.random.pick(TEXTS),
      ...(chance(c.random, 0.5) ? { shown: c.random.pick(NUMBERS) } : {})
    }]
  },
  setCallPgid: (c) => [anId(c.random, callIds(c), turnIds(c)), c.random.pick(below32(NUMBERS))],
  pendCall: (c) => {
    const functions = c.seen.calls.filter((call) => call.parent !== null && call.status === "running").map((call) => call.id)
    return [anId(c.random, functions.length > 0 && chance(c.random, 0.9) ? functions : callIds(c), turnIds(c)), c.random.pick(["approval {n}", "", `${emoji} {n} {n}`, "a\u0000{n}"])]
  },
  answerApproval: (c) => [prefer(c.random, inState(c, "pending"), approvalIds(c), callIds(c)), {
    // In a seed of the approvals, most often a yes, which stays (no
    // expiry): two rows of `approvals(pending, yes)`.
    yes: chance(c.random, c.focus === "approvals" ? 0.7 : 0.5),
    // Half the time a well-formed name, so that the answer is kept.
    who: chance(c.random, 0.5) ? "a" : c.random.pick(WHO),
    ...(chance(c.random, 0.8) ? { text: c.random.pick(ANSWERS) } : {})
  }],
  expireApprovals: () => [],
  startApproval: (c) => [prefer(c.random, inState(c, "yes"), approvalIds(c), callIds(c))],
  endApproval: (c) => [prefer(c.random, inState(c, "running"), approvalIds(c), callIds(c)), { status: c.random.pick(["done", "failed", "cut"] as const), output: c.random.pick(TEXTS) }],
  cutApprovals: (c) => [c.random.pick(TEXTS)],
  tellApproval: (c) => [prefer(c.random, untold(c), approvalIds(c), callIds(c)), anId(c.random, messageIds(c))],
  makeWake: (c) => {
    const { random } = c
    const routine = chance(random, 0.5)
    // Some rows as the program makes them (a text, a cron or a time, and a
    // zone that are well formed, a first slot near now, and room for them):
    // half, and more in a seed of the approvals or of the wake-ups, so that
    // the wake-ups' reads compare lists; the others of the tokens.
    const formed = chance(random, c.focus === "approvals" ? 0.8 : c.focus === "wakes" ? 0.7 : 0.5)
    const first = random.pick(formed ? [c.now - 2 * H, c.now - H, c.now, c.now + H] : [c.now - 2 * H, c.now - H, c.now, c.now + H, c.now + 3 * H, MAX])
    const right = formed || chance(random, 0.9)
    // A formed row names a turn and a call that are there, or neither (the
    // table's check: both or none), and its `at` is its first slot.
    const by = formed
      ? (c.seen.calls.length === 0 ? "none" : random.pick(["none", "both", "both", "both"] as const))
      : random.pick(["none", "none", "both", "one"] as const)
    // A function's call most often, the newest one half the time (so that
    // one program makes two rows): a row that `wakesOf` gives.
    const functions = c.seen.calls.filter((call) => call.parent !== null)
    const call = functions.length > 0 && chance(random, 0.7)
      ? (chance(random, c.focus === "wakes" ? 0.8 : 0.5) ? functions.at(-1)! : random.pick(functions))
      : c.seen.calls.length > 0 ? random.pick(c.seen.calls) : undefined
    return [{
      text: formed ? random.pick(["a", "A", "a ", "é", emoji]) : random.pick(WAKE_TEXTS),
      ...(routine === right ? { cron: formed ? random.pick(["0 * * * *", "0 9 * * 1-5"]) : random.pick(["0 * * * *", "0 9 * * 1-5", ...upTo(256)]) } : {}),
      ...(routine !== right || !right ? { at: formed ? first : random.pick([first, atMost(first + 1)]) } : {}),
      zone: formed ? random.pick(["Europe/Berlin", "UTC"]) : random.pick(["Europe/Berlin", "UTC", "europe/berlin", ...upTo(128)]),
      first,
      ...(by === "both" ? { turn: call?.turn ?? anId(random, turnIds(c)), call: call?.id ?? anId(random, callIds(c)) } : {}),
      ...(by === "one" ? { turn: formed ? random.pick(turnIds(c)) : anId(random, turnIds(c)) } : {})
    }, formed ? 20 : random.pick([0, 1, 3, 20])]
  },
  pendWake: (c) => {
    // An active row with no fire waiting, whose last fire is settled: one
    // that can fire next.
    const id = prefer(c.random, c.seen.wakes.filter((wake) => wake.stopped === null && wake.pending === null && wake.settled).map((wake) => wake.id), wakeIds(c))
    const row = c.seen.wakes.find((wake) => wake.id === id)
    // In a seed of the wake-ups, most often the firer's own write: the slot
    // now, none missed, and the next slot: none, in an hour, or due at once
    // (a slot that the clock passed, as after a sleep: `dueWakes`).
    if (c.focus === "wakes" && chance(c.random, 0.7)) return [id, { pending: c.now, missed: 0, due: c.random.pick([null, atMost(c.now + H), c.now]) }]
    return [id, {
      pending: c.random.pick([...slots(row, c.now), MAX]),
      missed: c.random.pick([0, 1, 999, 1000, 1001, MAX]),
      due: c.random.pick([null, atMost(c.now + H), atMost(c.now + 2 * H), c.now - H, MAX])
    }]
  },
  fireWake: (c) => {
    // A row whose fire waits and whose last fire is settled: one that fires.
    const waiting = c.seen.wakes.filter((wake) => wake.pending !== null && wake.settled)
    const row = waiting.length > 0 && chance(c.random, 0.8) ? c.random.pick(waiting) : undefined
    const id = row?.id ?? anId(c.random, wakeIds(c))
    const pending = row?.pending ?? c.now
    // In a seed of the wake-ups, most often the fire that the row waits for.
    const exact = c.focus === "wakes" && chance(c.random, 0.85)
    return [id, prefer(c.random, turnIds(c), turnIds(c), callIds(c)), {
      pending: exact ? pending : c.random.pick([pending, pending, pending - 1, atMost(pending + 1)]),
      missed: exact ? row?.missed ?? 0 : c.random.pick([row?.missed ?? 0, 0, 1, 1000])
    }]
  },
  settleWake: (c) => {
    const id = anId(c.random, wakeIds(c))
    const row = c.seen.wakes.find((wake) => wake.id === id)
    const turn = row?.lastTurn !== null && row?.lastTurn !== undefined && chance(c.random, 0.7) ? row.lastTurn : anId(c.random, turnIds(c))
    return [id, turn, c.random.pick(["done", "failed", "kept"] as const)]
  },
  stopWake: (c) => {
    const why = c.random.pick(c.focus === "wakes" || c.focus === "approvals" ? ["unwake", "unwake", "person"] as const : ["unwake", "person"] as const)
    // The model's stop with a function's call most often, half the time the
    // one that made the row (one program made and stopped it: `wakesOf`).
    const functions = c.seen.calls.filter((call) => call.parent !== null).map((call) => call.id)
    const id = prefer(c.random, c.seen.wakes.filter((wake) => wake.stopped === null).map((wake) => wake.id), wakeIds(c))
    const maker = c.seen.wakes.find((wake) => wake.id === id)?.call ?? null
    const call = maker !== null && functions.includes(maker) && chance(c.random, 0.5) ? maker : prefer(c.random, functions, callIds(c), turnIds(c))
    return [id, why, ...(chance(c.random, 0.7) ? [c.random.pick([null, call])] : [])]
  },
  addEvent: (c) => {
    const { random } = c
    const type = random.pick(["accepted", "message", "start", "end", "call"] as const)
    if (type === "accepted" || type === "message") {
      const msg = anId(random, messageIds(c))
      const msgLast = type === "message" ? random.pick([msg, msg, msg, msg + 1]) : random.pick([msg, msg + 1, c.seen.count - 1, msg - 1])
      return [{ type, msg, msgLast }]
    }
    if (type === "call") {
      const call = c.seen.calls.length > 0 && chance(random, 0.8) ? random.pick(c.seen.calls) : undefined
      return [{ type, turn: call?.turn ?? anId(random, turnIds(c)), call: call?.id ?? anId(random, callIds(c)) }]
    }
    const ended = c.seen.turns.filter((turn) => turn.status !== "running").map((turn) => turn.id)
    return [{ type, turn: anId(random, type === "end" && ended.length > 0 && chance(random, 0.8) ? ended : turnIds(c), callIds(c)) }]
  },
  // In a seed of the messages, one row and more (`diagnostics(1, 2)`).
  addDiagnostics: (c) => [
    Array.from({ length: between(c.random, c.focus === "messages" ? 1 : 0, 3) }, () => ({
      level: c.random.pick(["debug", "info", "warn", "error"] as const),
      source: c.random.pick(["turn", ...upTo(64)]),
      text: c.random.pick(TEXTS),
      created: c.random.pick([c.now, c.now - H, c.now - 2 * H, c.now + 0.5, MAX, 0])
    }))
  ],
  // In a seed of the messages, most often a time before its rows'.
  dropDiagnostics: (c) => [c.focus === "messages" && chance(c.random, 0.7) ? 0 : c.random.pick([c.now, c.now - H, c.now - H + 1, 0, MAX])]
}

// `say`'s arguments: the pages of one message of the person, the last one
// with no `more`, and a key.
const say: Generator = (c) => {
  const pages = c.random.pick([1, 1, 1, 2, 3])
  const messages: Array<NewMessage> = Array.from({ length: pages }, (_, k) => ({ kind: "user", text: c.random.pick(TEXTS), more: k < pages - 1 }))
  return [messages, aKey(c)]
}

// How often the generator calls each member, and `say` (`SAY`), of a sum
// of about 60.
const WEIGHTS: Record<Member, number> = {
  commit: 1,
  beginTurn: 1,
  startProgram: 1,
  takeIn: 1,
  setPick: 1,
  setGoal: 1,
  setDraft: 1,
  setTaken: 1,
  setWakeups: 1,
  append: 4,
  putNodes: 2,
  putView: 1,
  putImage: 2,
  putHead: 1,
  addUsage: 2,
  startTurn: 3,
  endTurn: 2,
  addTurnItem: 2,
  startCall: 5,
  endCall: 2,
  setCallPgid: 1,
  pendCall: 4,
  answerApproval: 2,
  expireApprovals: 1,
  startApproval: 1,
  endApproval: 1,
  cutApprovals: 1,
  tellApproval: 1,
  makeWake: 2,
  pendWake: 2,
  fireWake: 2,
  settleWake: 1,
  stopWake: 1,
  addEvent: 2,
  addDiagnostics: 1,
  dropDiagnostics: 1
}

const SAY = 4

const MEMBERS = Object.keys(GENERATORS) as Array<Member>
const BAG: ReadonlyArray<Name> = [...MEMBERS.flatMap((member) => Array.from({ length: WEIGHTS[member] }, () => member)), ...Array.from({ length: SAY }, () => "say" as const)]

// A write of a commit's event, from the generator of its member alone; a
// told approval comes only as the commit's failing write, or as an offer's
// write, so that the seeds keep approvals not told (`LISTS`).
const aThen = (c: Context_): Then => {
  const kind = c.random.pick(["endTurn", "endCall", "addTurnItem", "addUsage", "settleWake", "stopWake", "setWakeups"] as const)
  const [a, b, d] = GENERATORS[kind](c) as [never, never, never]
  switch (kind) {
    case "endTurn":
      return { _tag: kind, turn: a, status: b, why: d ?? null }
    case "endCall":
      return { _tag: kind, call: a, end: b }
    case "addTurnItem":
      return { _tag: kind, turn: a, kind: b, body: d }
    case "addUsage":
      return { _tag: kind, usage: a }
    case "settleWake":
      return { _tag: kind, wake: a, turn: b, end: d }
    case "stopWake":
      return { _tag: kind, wake: a, why: b, call: d }
    case "setWakeups":
      return { _tag: kind, on: a }
  }
}

// A commit's parts: messages (one at least where its event needs its first
// page), at times a node, a view and a usage, and an event: none, logged
// with its writes, a person's accepted message that starts a turn or not,
// or an offer with its write. One time in five its last write fails: a told
// approval that is not there.
const aChange = (c: Context_): Change => {
  const { random } = c
  const event = random.pick(["none", "logged", "logged", "accepted", "offered"] as const)
  const messages = Array.from({ length: random.pick(event === "accepted" || event === "offered" ? [1, 1, 2] : [0, 1, 1, 2]) }, () => newMessage(c))
  const fails = chance(random, 0.2) && messages.length > 0
  const then = [...Array.from({ length: between(random, 0, 2) }, () => aThen(c)), ...(fails ? [{ _tag: "tellApproval" as const, approval: MAX }] : [])]
  const turn = () => ({ head: random.pick(["{}", ...TEXTS]), ...aCeiling(random) })
  const offerWrite = (): Change["event"] => {
    const [wake, , read] = GENERATORS.fireWake(c) as [number, number, { pending: number; missed: number }]
    return { _tag: "offered", turn: turn(), write: chance(random, 0.5) ? { _tag: "fireWake", wake, read } : { _tag: "tellApproval", approval: GENERATORS.tellApproval(c)[0] as number } }
  }
  return {
    messages,
    key: messages.length > 0 && chance(random, 0.3) ? aKey(c) : null,
    nodes: chance(random, 0.2) ? GENERATORS.putNodes(c)[0] as Change["nodes"] : [],
    views: [],
    usage: chance(random, 0.3) ? GENERATORS.addUsage(c) as Change["usage"] : [],
    event: event === "none"
      ? null
      : event === "logged"
      ? { _tag: "logged", then }
      : event === "accepted"
      ? { _tag: "accepted", turn: chance(random, 0.5) ? turn() : null }
      : offerWrite()
  }
}

// The clock's moves between two steps, from the one before: none, a
// millisecond, a second, an hour, the wait of an approval and past it,
// and back an hour.
const MOVES: ReadonlyArray<number> = [0, 0, 1, 1000, H, WAIT, WAIT + 1, -H]

// The ways of a seed's focus: the steps that take its rows through their
// states as the program takes them, each with the count of the rows that
// it can take (none: the way is closed) and how often a step takes it. The
// approvals: a call that runs to `pendCall`; an approval answered, expired,
// started and ended, and told of its end at a message (one written first,
// if the chat has none) while another end stays untold, so that the chat
// keeps told and untold ends (`untoldApprovals`); a wake-up that a function makes
// or stops (`wakesOf`). The wake-ups: a turn and calls to fire them and to
// make them, rows made, their fires waiting and fired (settled only by the
// bag, so that some stay unsettled), and some stopped. The tree: nodes, and
// usage of a node. The turns: turns of one agent, their items and usage,
// and fires of wake-ups. The messages: images, a message with two of them,
// keyed messages and diagnostics.
const WAYS = (c: Context_): ReadonlyArray<readonly [Name, number, number]> => {
  const turnsRunning = c.seen.turns.filter((turn) => turn.status === "running").length
  const programsRunning = c.seen.calls.filter((call) => call.parent === null && call.status === "running").length
  const active = c.seen.wakes.filter((wake) => wake.stopped === null)
  switch (c.focus) {
    case "approvals":
      return [
        // An end told at a message (the tell's reference needs one), while
        // another stays untold: the chat keeps both (`untoldApprovals`).
        ["append", untold(c).length > 0 && c.seen.count === 0 ? 1 : 0, 0.5],
        // The first tell at two untold ends, the others at three: one told
        // and two untold stay.
        ["tellApproval", c.seen.count > 0 && untold(c).length >= (c.seen.approvals.some((approval) => approval.msg !== null) ? 3 : 2) ? untold(c).length : 0, 0.3],
        // Two answered yes first, which no expiry takes
        // (`approvals(pending, yes)`).
        ["answerApproval", inState(c, "yes").length < 2 ? inState(c, "pending").length : 0, 0.5],
        ["pendCall", c.seen.calls.filter((call) => call.parent !== null && call.status === "running").length, 0.7],
        ["startCall", programsRunning, 0.4],
        ["startTurn", turnsRunning === 0 ? 1 : 0, 0.3],
        ["startCall", turnsRunning > 0 && programsRunning === 0 ? 1 : 0, 0.4],
        // An expiry while two others wait or are answered yes, which stay.
        ["expireApprovals", inState(c, "pending").length + inState(c, "yes").length >= 3 ? c.seen.approvals.filter((approval) => approval.status === "pending" && c.now - approval.created > WAIT).length : 0, 0.3],
        ["answerApproval", inState(c, "pending").length, 0.3],
        // Two answered yes stay so (`approvals(pending, yes)`).
        ["startApproval", inState(c, "yes").length >= 3 ? inState(c, "yes").length : 0, 0.2],
        ["endApproval", inState(c, "running").length, 0.3],
        // A wake-up that a function's call makes or stops (`wakesOf`).
        ["makeWake", c.seen.calls.some((call) => call.parent !== null) ? 1 : 0, 0.15],
        ["stopWake", c.seen.calls.some((call) => call.parent !== null) ? active.length : 0, 0.08]
      ]
    case "wakes":
      return [
        ["startTurn", c.seen.turns.length === 0 ? 1 : 0, 0.3],
        // A program's function calls first, which make rows (`wakesOf`).
        ["startCall", turnsRunning > 0 && c.seen.calls.filter((call) => call.parent !== null).length < 3 ? 1 : 0, c.seen.calls.length < 2 ? 0.6 : 0.3],
        // Rows enough for two of each state on purpose: active, stopped,
        // fired and not settled (`unsettledWakes`), and due, which a row
        // is not while its fire waits or is not settled (`dueWakes`); so
        // fires less often once two rows are not settled, and stops less
        // often once two rows stopped.
        ["makeWake", active.length < 5 ? 1 : 0, 0.45],
        ["pendWake", active.filter((wake) => wake.pending === null && wake.settled).length, active.filter((wake) => !wake.settled).length < 2 ? 0.3 : 0.05],
        ["fireWake", active.filter((wake) => wake.pending !== null && wake.settled).length, 0.45],
        ["stopWake", active.length >= 2 ? active.length : 0, c.seen.wakes.length - active.length < 2 ? 0.15 : 0.03]
      ]
    case "tree":
      return [["putNodes", 1, 0.35], ["addUsage", c.seen.nodes.length, 0.3]]
    case "turns":
      return [
        // Two running turns of each of `AGENTS`, and then fewer new turns.
        ["startTurn", 1, turnsRunning < 2 * AGENTS.length ? 0.25 : 0.08],
        ["addTurnItem", turnsRunning, 0.25],
        ["addUsage", c.seen.turns.length, 0.25],
        // The fires of wake-ups, each of a turn that is there.
        ["makeWake", 1, 0.06],
        ["pendWake", active.filter((wake) => wake.pending === null && wake.settled).length, 0.1],
        ["fireWake", active.filter((wake) => wake.pending !== null && wake.settled).length, 0.2]
      ]
    case "messages":
      return [
        ["putImage", c.seen.images.length < 3 ? 1 : 0, 0.3],
        ["append", c.seen.images.length >= 2 ? 1 : 0, 0.25],
        ["say", 1, 0.2],
        ["addDiagnostics", 1, 0.15]
      ]
  }
}

// A step's member: the first way of the focus that the step takes, else a
// member of the bag.
const next = (c: Context_): Name => {
  for (const [member, rows, p] of WAYS(c)) if (rows > 0 && chance(c.random, p)) return member
  return c.random.pick(BAG)
}

const generate = (c: Context_, at: number): Step => {
  const member = next(c)
  if (member === "say") return { at, member, args: say(c) }
  return { at, member, args: GENERATORS[member](c) }
}

// Runs a step's call on a store.
const apply = (store: StoreService, step: Step): Effect.Effect<unknown, unknown> => {
  if (step.member === "pendCall") {
    const [id, template] = step.args as [number, string]
    return store.pendCall(id, (n) => template.replaceAll("{n}", String(n)))
  }
  if (step.member === "say") {
    const [messages, key] = step.args as [ReadonlyArray<NewMessage>, string]
    return store.commit({ messages, key, nodes: [], views: [], usage: [], event: { _tag: "accepted", turn: null } })
  }
  const member = store[step.member] as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>
  return member(...step.args)
}

// The comparison
// --------------

// A value as data to compare: bytes as their list, an `Option` by its tag.
const canon = (value: unknown): unknown => {
  if (value instanceof Uint8Array) return { bytes: Array.from(value) }
  if (Option.isOption(value)) return Option.isSome(value) ? { some: canon(value.value) } : { none: true }
  if (Array.isArray(value)) return value.map(canon)
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, canon(one)]))
  return value
}

// The text of a plain `Error` (the store's own words), else the class.
const ownText = (error: unknown): string =>
  error instanceof Error && Object.getPrototypeOf(error) === Error.prototype ? error.message : `(${(error as { constructor?: { name?: string } } | null)?.constructor?.name ?? typeof error})`

// A reason of a failure's cause, as data to compare.
const reasonOf = (reason: Cause.Reason<unknown>): unknown => {
  if (reason._tag === "Fail") {
    const error = reason.error
    if (error instanceof StoreError) return { fail: "StoreError", op: error.op, cause: ownText(error.cause) }
    const tag = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : ownText(error)
    return { fail: tag }
  }
  if (reason._tag === "Die") return { die: ownText(reason.defect) }
  return { interrupt: true }
}

// How a call ended, as data to compare: a success by its value, a failure
// by every reason of its cause, in order (a store's error and a defect
// after it are not that error alone).
const outcome = (exit: Exit.Exit<unknown, unknown>): unknown =>
  Exit.isSuccess(exit) ? { ok: canon(exit.value) } : { failed: exit.cause.reasons.map(reasonOf) }

// A value for a message: a long text by its head and its length, bytes by
// their count and head.
const show = (value: unknown): string =>
  JSON.stringify(value, (_key, one: unknown) => {
    if (typeof one === "string" && one.length > 48) return `${one.slice(0, 16)}… (${one.length} units)`
    if (one instanceof Uint8Array) return `bytes(${one.length}: ${Array.from(one.slice(0, 8)).join(",")}${one.length > 8 ? ",…" : ""})`
    if (typeof one === "object" && one !== null && "bytes" in one && Array.isArray(one.bytes) && one.bytes.length > 8) {
      return { bytes: `${one.bytes.length} bytes: ${one.bytes.slice(0, 8).join(",")},…` }
    }
    return one === undefined ? "(undefined)" : one
  })

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true)

// The keys that the end's `keyed` reads leave out, with the reason.
const NOT_READ_KEYS = {
  which: "a key of another form than SENDER_KEY",
  why: "a known difference, which a later change of the shared store fixes: on MariaDB the read of such a key fails (a letter with an accent, the server's error 1267) or finds the message of the key that it pads (a key with a space at its end), where SQLite's gives none"
}

// The keys of the end's `keyed` reads: those that the seed gave, and their
// near forms (another letter case, a key that is the start of one, a key
// that one is the start of), and one that it did not give; but those of
// `NOT_READ_KEYS`.
const keysToRead = (keys: ReadonlyArray<string>) => {
  const near = keys.flatMap((key) => [key, swapCase(key), key.slice(0, -1), key + "x"])
  return [...new Set([...near, "no-such-key"])].filter((key) => SENDER_KEY.test(key))
}

// The reads at a seed's end: each member of `Reads` but `NOT_COMPARED`,
// with the numbers that the sequence made and one that it did not.
const endReads = (seen: Seen, keys: ReadonlyArray<string>, now: number): Array<readonly [string, (reads: Reading) => Effect.Effect<unknown, unknown>]> => {
  const missing = (ids: ReadonlyArray<number>) => [...ids, Math.max(0, ...ids) + 1]
  const turns = seen.turns.map((turn) => turn.id)
  const calls = seen.calls.map((call) => call.id)
  const programs = seen.calls.filter((call) => call.parent === null).map((call) => call.id)
  const parts = [...seen.nodes, [MAX, 0] as const]
  const list: Array<readonly [string, (reads: Reading) => Effect.Effect<unknown, unknown>]> = [
    ["chat", (r) => r.chat],
    ["snapshot(count, chat)", (r) => r.snapshot(Effect.all([r.count, r.chat]))],
    ["count", (r) => r.count],
    ["eventsAfter(0, 1)", (r) => r.eventsAfter(0, 1)],
    ...Array.from({ length: seen.seq + 1 }, (_, after) => [`eventsAfter(${after}, 1000)`, (r: Reading) => r.eventsAfter(after, 1000)] as const),
    [`messages(0, ${seen.count + 1})`, (r) => r.messages(0, seen.count + 1)],
    ["messages(1, 2)", (r) => r.messages(1, 2)],
    [`messagesAfter(-1, all)`, (r) => r.messagesAfter(-1, KIND_NAMES)],
    [`messagesAfter(0, user, wake)`, (r) => r.messagesAfter(0, ["user", "wake"])],
    [`messagesAfter(-1, none)`, (r) => r.messagesAfter(-1, [])],
    ...Array.from({ length: seen.count + 1 }, (_, i) => [`imagesOf(${i})`, (r: Reading) => r.imagesOf(i)] as const),
    ...keysToRead(keys).map((key) => [`keyed(${show(key)})`, (r: Reading) => r.keyed(key)] as const),
    ...parts.map(([l, i]) => [`node(${l}, ${i})`, (r: Reading) => r.node(l, i)] as const),
    [`nodes(each, and one not there)`, (r) => r.nodes(parts)],
    ["nodes([])", (r) => r.nodes([])],
    ...[0, 1, 2].map((l) => [`nodesIn(${l}, 0, MAX)`, (r: Reading) => r.nodesIn(l, 0, MAX)] as const),
    ["nodesIn(0, 1, 3)", (r) => r.nodesIn(0, 1, 3)],
    ["levels", (r) => r.levels],
    ["view(chat)", (r) => r.view("chat")],
    ["view(seen)", (r) => r.view("seen")],
    ...missing(seen.images.map((image) => image.id)).map((n) => [`image(${n})`, (r: Reading) => r.image(n)] as const),
    ...missing(seen.heads.map((head) => head.id)).map((n) => [`head(${n})`, (r: Reading) => r.head(n)] as const),
    ...missing(turns).map((n) => [`turn(${n})`, (r: Reading) => r.turn(n)] as const),
    ["turns(null, 1000)", (r) => r.turns(null, 1000)],
    ["turns(null, 1)", (r) => r.turns(null, 1)],
    ["turns(3, 1)", (r) => r.turns(3, 1)],
    ["runningTurns(null)", (r) => r.runningTurns(null)],
    ["runningTurns(1)", (r) => r.runningTurns(1)],
    ["runningTurns(MAX)", (r) => r.runningTurns(MAX)],
    ...missing(turns).map((n) => [`turnItems(${n})`, (r: Reading) => r.turnItems(n)] as const),
    ...missing(turns).map((n) => [`calls(${n})`, (r: Reading) => r.calls(n)] as const),
    ...missing(calls).map((n) => [`call(${n})`, (r: Reading) => r.call(n)] as const),
    ...missing(seen.approvals.map((approval) => approval.id)).map((n) => [`approval(${n})`, (r: Reading) => r.approval(n)] as const),
    ...missing(calls).map((n) => [`approvalOf(${n})`, (r: Reading) => r.approvalOf(n)] as const),
    ["approvals()", (r) => r.approvals()],
    ["approvals([])", (r) => r.approvals([])],
    ["approvals(pending, yes)", (r) => r.approvals(["pending", "yes"])],
    ["approvals(each)", (r) => r.approvals(ApprovalStatus.literals)],
    ...missing(programs).map((n) => [`approvalsOf(${n})`, (r: Reading) => r.approvalsOf(n)] as const),
    ["untoldApprovals()", (r) => r.untoldApprovals()],
    ["wakes()", (r) => r.wakes()],
    ["wakes(active)", (r) => r.wakes({ active: true })],
    ["wakes(stopped)", (r) => r.wakes({ active: false })],
    ["dueWakes(now)", (r) => r.dueWakes(now)],
    ["dueWakes(0)", (r) => r.dueWakes(0)],
    ["dueWakes(MAX)", (r) => r.dueWakes(MAX)],
    ["pendingWake()", (r) => r.pendingWake()],
    ["fires(T0)", (r) => r.fires(T0)],
    ["fires(0)", (r) => r.fires(0)],
    ["fires(MAX)", (r) => r.fires(MAX)],
    ["unsettledWakes()", (r) => r.unsettledWakes()],
    ...missing(programs).map((n) => [`wakesOf(${n})`, (r: Reading) => r.wakesOf(n)] as const),
    ["usage()", (r) => r.usage()],
    ...missing(turns).map((n) => [`usage({ turn: ${n} })`, (r: Reading) => r.usage({ turn: n })] as const),
    ...parts.map((part) => [`usage({ node: ${show(part)} })`, (r: Reading) => r.usage({ node: [part[0], part[1]] })] as const),
    ["usage({ before: 3, limit: 1 })", (r) => r.usage({ before: 3, limit: 1 })],
    ["usage({ limit: 2 })", (r) => r.usage({ limit: 2 })],
    ["usageTotals", (r) => r.usageTotals],
    ["launches(10)", (r) => r.launches(10)],
    ["launches(1)", (r) => r.launches(1)],
    ["endedRunTags", (r) => r.endedRunTags],
    ["diagnostics()", (r) => r.diagnostics()],
    ["diagnostics(1, 2)", (r) => r.diagnostics(1, 2)],
    ["lastDiagnostics(2)", (r) => r.lastDiagnostics(2)],
    ["lastDiagnostics(1000)", (r) => r.lastDiagnostics(1000)]
  ]
  return list
}

// The names of the members of `Reads` that `endReads` calls: each one
// but `NOT_COMPARED`.
const READ_MEMBERS = (names: ReadonlyArray<string>) => [...new Set(names.map((name) => /^[a-zA-Z]+/.exec(name)![0]))].sort()

// A read's family: its name with the numbers that the sequence made (a
// row's, a key, a node's part) as a word, so that the reads of one shape
// count as one in the table of reach (`LISTS`).
const familyOf = (name: string): string =>
  name.startsWith("keyed(")
    ? "keyed(key)"
    : name.startsWith("node(")
    ? "node(l, i)"
    : name.startsWith("usage({ node: ")
    ? "usage({ node: part })"
    : name
      .replace(/^eventsAfter\(\d+, 1000\)$/, "eventsAfter(after, 1000)")
      .replace(/^messages\(0, \d+\)$/, "messages(0, count + 1)")
      .replace(/^usage\(\{ turn: \d+ \}\)$/, "usage({ turn: n })")
      .replace(/^(imagesOf|image|head|turn|turnItems|calls|call|approval|approvalOf|approvalsOf|wakesOf)\(\d+\)$/, "$1(n)")

// A row of a list's answer: its number (a wake-up's in a row that holds it).
const rowId = (row: unknown): unknown =>
  typeof row === "object" && row !== null && "id" in row ? row.id : typeof row === "object" && row !== null && "wake" in row ? rowId(row.wake) : row

// The reads that leave rows out by a state, each with the read of the
// chat's whole list of that kind, and the rows of that list whose leaving
// out counts (`out`; none: each row that the read left out): for
// `untoldApprovals` a told approval (its message there), not one that a
// state of no end leaves out.
const STATES: ReadonlyArray<{ readonly read: string; readonly whole: string; readonly out?: (row: unknown) => boolean }> = [
  { read: "untoldApprovals()", whole: "approvals()", out: (row) => typeof row === "object" && row !== null && "msg" in row && row.msg !== null },
  { read: "approvals(pending, yes)", whole: "approvals()" },
  { read: "dueWakes(now)", whole: "wakes()" },
  { read: "dueWakes(MAX)", whole: "wakes()" },
  { read: "unsettledWakes()", whole: "wakes()" },
  { read: "wakes(active)", whole: "wakes()" },
  { read: "wakes(stopped)", whole: "wakes()" },
  { read: "runningTurns(null)", whole: "turns(null, 1000)" }
]

// The reads of the end whose answer is a list, by their family: each gives
// two rows or more at the end of at least a share `LISTED` of the seeds, on
// SQLite's store, so that a change of the order or of the rows on MariaDB
// is compared; and each of `STATES` gives a row and leaves out a row of the
// chat in as many.
//
// The floor's rule (ec-7.1): the floor is a share of the count of seeds,
// one in 20 (1 of 20 seeds, 5 of 100), and the generator reaches each list
// in most seeds of its focus on purpose (`WAYS`), not by chance. A seed's
// focus is its number modulo 5, so any 20 seeds in a row hold 4 of each
// focus; a list that 9 seeds of 10 of its focus reach misses all 4 about
// once in 10,000 runs. Measured on SQLite's store, the seeds 1 to 1,200:
// each list and state reached in 83 % or more of the seeds of its focus;
// in each of the 1,181 windows of 20 seeds in a row, each at least once;
// in each window of 100, each at least 17 times. Before the rule (a floor
// of 1 in 10 and a generator that reached some lists by chance in about 2
// seeds of 5 of the focus), some lists met the floor at the seeds 1 to 100
// by one seed, and missed it at other ranges.
const LISTED = 0.05
const LISTS: ReadonlyArray<string> = [
  "approvals()",
  "approvals(each)",
  "approvals(pending, yes)",
  "approvalsOf(n)",
  "calls(n)",
  "diagnostics()",
  "diagnostics(1, 2)",
  "dueWakes(MAX)",
  "dueWakes(now)",
  "eventsAfter(after, 1000)",
  "imagesOf(n)",
  "lastDiagnostics(1000)",
  "lastDiagnostics(2)",
  "levels",
  "messages(0, count + 1)",
  "messagesAfter(-1, all)",
  "messagesAfter(0, user, wake)",
  "nodes(each, and one not there)",
  "nodesIn(0, 0, MAX)",
  "nodesIn(0, 1, 3)",
  "nodesIn(1, 0, MAX)",
  "nodesIn(2, 0, MAX)",
  "runningTurns(1)",
  "runningTurns(MAX)",
  "runningTurns(null)",
  "turnItems(n)",
  "turns(null, 1000)",
  "unsettledWakes()",
  "untoldApprovals()",
  "usage()",
  "usage({ limit: 2 })",
  "usage({ node: part })",
  "usage({ turn: n })",
  "usageTotals",
  "wakes()",
  "wakes(active)",
  "wakes(stopped)",
  "wakesOf(n)"
]

// The reads of the end whose answer is a list and that cannot give two
// rows, each with its reason.
const ONE_AT_MOST = "one row at most, by its arguments (a limit of 1, or the one message 1)"
const ONE_LAUNCH = "a seed's chat has one launch (its steps run in one), so one row"
const NOT_LISTED: ReadonlyArray<{ readonly read: string; readonly why: string }> = [
  { read: "approvals([])", why: "no status is asked: no row" },
  { read: "dueWakes(0)", why: "no row is due at 0: every time that the generator gives a row is from T0 less two hours on" },
  { read: "endedRunTags", why: ONE_LAUNCH },
  { read: "eventsAfter(0, 1)", why: ONE_AT_MOST },
  { read: "launches(1)", why: ONE_AT_MOST },
  { read: "launches(10)", why: ONE_LAUNCH },
  { read: "messages(1, 2)", why: ONE_AT_MOST },
  { read: "messagesAfter(-1, none)", why: "no kind is asked: no row" },
  { read: "nodes([])", why: "no node is asked: no row" },
  { read: "snapshot(count, chat)", why: "two reads in one state (a count and the chat), not a list of rows" },
  { read: "turns(3, 1)", why: ONE_AT_MOST },
  { read: "turns(null, 1)", why: ONE_AT_MOST },
  { read: "usage({ before: 3, limit: 1 })", why: ONE_AT_MOST }
]

// A chat's read with its UUID by its form (`UNSHARED`).
const formOfUuid = (name: string, value: unknown): unknown => {
  const chat = (one: unknown) =>
    typeof one === "object" && one !== null && "uuid" in one && typeof one.uuid === "string" ? { ...one, uuid: UUID.test(one.uuid) ? "(a UUIDv4)" : one.uuid } : one
  if (name === "chat") return chat(value)
  if (name.startsWith("snapshot") && Array.isArray(value)) return value.map(chat)
  return value
}

// One seed
// --------

// A failure's own text: each reason, an error by its tag or its class,
// its `op`, its message, and the same of its causes.
const errorText = (error: unknown, depth = 0): string => {
  if (typeof error !== "object" || error === null) return String(error)
  const one = error as { readonly _tag?: unknown; readonly op?: unknown; readonly message?: unknown; readonly cause?: unknown }
  const head = [
    typeof one._tag === "string" ? one._tag : error.constructor?.name ?? "an object",
    typeof one.op === "string" ? `op ${JSON.stringify(one.op)}` : "",
    typeof one.message === "string" && one.message !== "" ? JSON.stringify(one.message.slice(0, 400)) : ""
  ].filter((part) => part !== "").join(" ")
  return depth < 4 && one.cause !== undefined && one.cause !== null ? `${head}, its cause: ${errorText(one.cause, depth + 1)}` : head
}
const failureText = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? "(no failure)" : exit.cause.reasons.map((reason) =>
    reason._tag === "Fail" ? errorText(reason.error) : reason._tag === "Die" ? `a defect: ${errorText(reason.defect)}` : "an interrupt"
  ).join("; ")

// A disagreement or a failure: its head (the version, the seed, the place
// and the answers or the failure's own text), and the steps up to it.
// `bun test` cuts a long text of a failure in its middle: a case expects
// the heads, cut to `HEAD_MAX`, and prints each whole report before.
interface Report {
  readonly head: string
  readonly steps: string
}
const HEAD_MAX = 1000
const headOf = (report: Report) => (report.head.length > HEAD_MAX ? `${report.head.slice(0, HEAD_MAX)}… (${report.head.length} units)` : report.head)
const whole = (report: Report) => `${report.head}. ${report.steps}`

interface Ran {
  readonly disagreement: Report | null
  readonly calls: Partial<Record<Name, number>>
  // What the seed reached, on SQLite's store: the end's `keyed` reads that
  // gave a message; for each read of the end whose answer is a list (by its
  // `familyOf`), the most rows that it gave; and each read of `STATES` that
  // gave a row and left out a row of the chat (`leftOut`).
  readonly keyed: number
  readonly rows: Readonly<Record<string, number>>
  readonly leftOut: ReadonlyArray<string>
}

// The run of one seed on the two stores (`lite`, SQLite's; `maria`), under
// the test clock: the first disagreement, if any, and the count of calls.
// With no `maria`, the seed runs on SQLite's store alone, for what it
// reaches. A seed's whole run is under one exit: a failure at any place,
// on either store, is reported as a disagreement is, with the version, the
// seed, the place, the steps so far and the failure's own text; nothing
// else leaves it, so the seeds after it run.
const runSeed = (version: string, seed: number, lite: typeof Chats.Service, maria: typeof Chats.Service | undefined) =>
  Effect.suspend(() => {
    const random = seeded(seed)
    const tenant = tenantOf(seed)
    const calls: Partial<Record<Name, number>> = {}
    const steps: Array<Step> = []
    const keys: Array<string> = []
    const reached = { keyed: 0, rows: {} as Record<string, number>, leftOut: [] as Array<string> }
    // SQLite's answers at the end, by the read's name, for `STATES`.
    const answers = new Map<string, unknown>()
    const where = maria === undefined ? `SQLite alone, seed ${seed}` : `MariaDB ${version}, seed ${seed}`
    let place = "at the start, the making of the chat on SQLite"
    const told = (k: number, step: Step, a: unknown, b: unknown): Report => ({
      head: `${where}, step ${k} (the clock at T0 + ${step.at}): ${step.member}(${show(step.args).slice(1, -1)}) gave on SQLite ${show(a)} and on MariaDB ${show(b)}`,
      steps: `The steps up to it: ${show(steps)}`
    })
    const body = Effect.gen(function*() {
      yield* TestClock.setTime(T0)
      const chatA = yield* lite.make(tenant, PICK)
      place = "at the start, the making of the chat on MariaDB"
      const chatB = maria === undefined ? undefined : yield* maria.make(tenant, PICK)
      let at = 0
      let seen: Seen | undefined
      const run = yield* Effect.scoped(Effect.gen(function*() {
        place = "at the start, the launch on SQLite"
        const a = yield* lite.store(tenant, chatA, LAUNCH)
        place = "at the start, the launch on MariaDB"
        const b = maria === undefined || chatB === undefined ? undefined : yield* maria.store(tenant, chatB, LAUNCH)
        if (b !== undefined && !same(a.launch, b.launch)) {
          return { head: `${where}: the launches differ: SQLite ${show(a.launch)}, MariaDB ${show(b.launch)}`, steps: "No step ran." } satisfies Report
        }
        for (let k = 0; k < STEPS; k++) {
          place = `before step ${k} (the clock at T0 + ${at}), the oracle's reads of the chat on SQLite`
          seen = yield* look(a)
          at = Math.max(0, at + random.pick(MOVES))
          const c: Context_ = { focus: FOCI[seed % FOCI.length]!, random, seen, now: T0 + at, keys }
          const step = steps.length > 0 && chance(random, 0.1) ? { ...steps.at(-1)!, at } : generate(c, at)
          steps.push(step)
          calls[step.member] = (calls[step.member] ?? 0) + 1
          if ((step.member === "append" || step.member === "say") && typeof step.args[1] === "string") keys.push(step.args[1])
          yield* TestClock.setTime(T0 + step.at)
          place = `at step ${k} (the clock at T0 + ${step.at}), ${step.member} on SQLite`
          const one = outcome(yield* Effect.exit(apply(a, step)))
          place = `at step ${k} (the clock at T0 + ${step.at}), ${step.member} on MariaDB`
          const two = b === undefined ? one : outcome(yield* Effect.exit(apply(b, step)))
          if (!same(one, two)) return told(k, step, one, two)
        }
        place = `after step ${STEPS - 1} (the clock at T0 + ${at}), the oracle's reads of the chat on SQLite`
        seen = yield* look(a)
        place = "at the end, the end of the launches"
        return null
      }))
      if (run !== null) return run
      // Both launches ended: the reads of each chat, as another process
      // reads them.
      yield* TestClock.setTime(T0 + at + 1)
      place = "at the end, the reads of the chat on SQLite"
      const readsA = yield* lite.reads(tenant, chatA)
      place = "at the end, the reads of the chat on MariaDB"
      const readsB = maria === undefined || chatB === undefined ? undefined : yield* maria.reads(tenant, chatB)
      for (const [name, read] of endReads(seen!, [...new Set(keys)], T0 + at)) {
        place = `at the end (the clock at T0 + ${at + 1}), the read ${name} on SQLite`
        const exitA = yield* Effect.exit(read(readsA))
        place = `at the end (the clock at T0 + ${at + 1}), the read ${name} on MariaDB`
        const exitB = readsB === undefined ? exitA : yield* Effect.exit(read(readsB))
        if (name.startsWith("keyed(") && Exit.isSuccess(exitA) && Option.isOption(exitA.value) && Option.isSome(exitA.value)) reached.keyed++
        if (Exit.isSuccess(exitA) && Array.isArray(exitA.value)) {
          const family = familyOf(name)
          reached.rows[family] = Math.max(reached.rows[family] ?? 0, exitA.value.length)
          answers.set(name, exitA.value)
        }
        const valueA = Exit.isSuccess(exitA) ? Exit.succeed(formOfUuid(name, exitA.value)) : exitA
        const valueB = Exit.isSuccess(exitB) ? Exit.succeed(formOfUuid(name, exitB.value)) : exitB
        const left = outcome(valueA)
        const right = outcome(valueB)
        if (!same(left, right)) {
          return {
            head: `${where}, at the end (the clock at T0 + ${at + 1}): the read ${name} gave on SQLite ${show(left)} and on MariaDB ${show(right)}`,
            steps: `The steps: ${show(steps)}`
          } satisfies Report
        }
      }
      for (const { read, whole, out } of STATES) {
        const given = (answers.get(read) ?? []) as ReadonlyArray<unknown>
        const all = (answers.get(whole) ?? []) as ReadonlyArray<unknown>
        const ids = new Set(given.map(rowId))
        if (given.length > 0 && all.some((row) => !ids.has(rowId(row)) && (out === undefined || out(row)))) reached.leftOut.push(read)
      }
      return null
    })
    return Effect.exit(body).pipe(
      Effect.map((exit): Ran => ({
        disagreement: Exit.isSuccess(exit) ? exit.value : { head: `${where}, ${place}: failed with ${failureText(exit)}`, steps: `The steps so far (${steps.length}): ${show(steps)}` },
        calls,
        ...reached
      })),
      Effect.provide(TestClock.layer())
    )
  })

// The members of the stores, from a real store and its reads: the
// generator's and the end's lists hold each of them.
const members = (lite: typeof Chats.Service) =>
  Effect.gen(function*() {
    const tenant = tenantOf(0)
    const chat = yield* lite.make(tenant, PICK)
    const reads = Object.keys(yield* lite.reads(tenant, chat)).sort()
    const writes = Object.keys(yield* Effect.scoped(lite.store(tenant, chat, LAUNCH))).filter((key) => !reads.includes(key) && key !== "launch").sort()
    return { reads, writes }
  })

// The fixed cases: each disagreement that the test found, cut to the steps
// that show it, as the lead ruled it. The 32-bit columns (`NAMED`, O9): a
// named difference, asserted as it is on both versions: each step of
// `differ` gives SQLite's value, and on MariaDB a `StoreError` of its
// member whose cause is the server's error 1264; the steps of `before`
// give equal answers. The first seed and step of each, at the finding:
// width seed 5, step 4; height seed 3, step 32; `l` seed 90, step 0;
// `steps` seed 6, step 1; `pgid` seed 77, step 36.
interface Fixed {
  readonly name: string
  readonly before: ReadonlyArray<Step>
  readonly differ: ReadonlyArray<Step>
}
const image = (name: string, width: number, height: number) => ({ name, type: "image/png", width, height, source: "person", bytes: Uint8Array.of(0) })
const FIXED: ReadonlyArray<Fixed> = [
  {
    name: "putImage with a width or a height of 2^31 and over: SQLite keeps it, MariaDB refuses it (1264)",
    before: [{ at: 0, member: "putImage", args: [image("a", BITS_32 - 1, BITS_32 - 1)] }],
    differ: [
      { at: 0, member: "putImage", args: [image("b", BITS_32, 1)] },
      { at: 0, member: "putImage", args: [image("c", 1, MAX)] }
    ]
  },
  {
    name: "putNodes with a level of 2^31 and over: SQLite keeps it, MariaDB refuses it (1264)",
    before: [{ at: 0, member: "putNodes", args: [[{ l: BITS_32 - 1, i: 0, text: "a" }]] }],
    differ: [{ at: 0, member: "putNodes", args: [[{ l: BITS_32, i: 0, text: "a" }]] }, { at: 0, member: "putNodes", args: [[{ l: MAX, i: 1, text: "a" }]] }]
  },
  {
    name: "startTurn with a ceiling of 2^31 steps and over: SQLite keeps it, MariaDB refuses it (1264)",
    before: [{ at: 0, member: "startTurn", args: [{ pick: PICK, head: "{}", firstMsg: 0, steps: BITS_32 - 1, tokens: MAX }] }],
    differ: [
      { at: 0, member: "startTurn", args: [{ pick: PICK, head: "{}", firstMsg: 0, steps: BITS_32, tokens: 1 }] },
      { at: 0, member: "startTurn", args: [{ pick: PICK, head: "{}", firstMsg: 0, steps: MAX, tokens: MAX }] }
    ]
  },
  {
    name: "setCallPgid with a process group of 2^31 and over: SQLite keeps it, MariaDB refuses it (1264)",
    before: [
      { at: 0, member: "startTurn", args: [{ pick: PICK, head: "{}", firstMsg: 0 }] },
      { at: 0, member: "startCall", args: [{ turn: 1, vendorId: "call_1", fn: "run", input: "" }] },
      { at: 0, member: "setCallPgid", args: [1, BITS_32 - 1] }
    ],
    differ: [{ at: 0, member: "setCallPgid", args: [1, BITS_32] }, { at: 0, member: "setCallPgid", args: [1, MAX] }]
  }
]

// The server's error number under a failure's causes.
const errnoUnder = (exit: Exit.Exit<unknown, unknown>): number | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  const reason = exit.cause.reasons[0]
  let error: unknown = reason?._tag === "Fail" ? reason.error : undefined
  for (let depth = 0; depth < 4 && error !== undefined; depth++) {
    if (SqlError.isSqlError(error)) return errnoOf(error)
    error = typeof error === "object" && error !== null && "cause" in error ? error.cause : undefined
  }
  return undefined
}

// The run of a fixed case on a new chat of each store, under the test
// clock: for each step, the two answers (`outcome`), MariaDB's with the
// server's error number, if any.
const runFixed = (seed: number, lite: typeof Chats.Service, maria: typeof Chats.Service, steps: ReadonlyArray<Step>) =>
  Effect.gen(function*() {
    const tenant = tenantOf(seed)
    yield* TestClock.setTime(T0)
    const chats = [yield* lite.make(tenant, PICK), yield* maria.make(tenant, PICK)] as const
    return yield* Effect.scoped(Effect.gen(function*() {
      const a = yield* lite.store(tenant, chats[0], LAUNCH)
      const b = yield* maria.store(tenant, chats[1], LAUNCH)
      const answers: Array<{ readonly step: string; readonly sqlite: unknown; readonly mariadb: unknown; readonly errno: number | null }> = []
      for (const step of steps) {
        yield* TestClock.setTime(T0 + step.at)
        const one = outcome(yield* Effect.exit(apply(a, step)))
        const two = yield* Effect.exit(apply(b, step))
        answers.push({ step: `${step.member}(${show(step.args).slice(1, -1)})`, sqlite: one, mariadb: outcome(two), errno: errnoUnder(two) ?? null })
      }
      return answers
    }))
  }).pipe(Effect.provide(TestClock.layer()))

// What the seeds reach: each seed's sequence on SQLite's store alone (the
// oracle's, so the comparison's), on a file of its own; run once for the
// file, by the first version's case.
const reach = () =>
  Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const lite = Context.get(yield* Layer.build(sqliteChatsLayer(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "everchat-reach-")), "everchat.db"))), Chats)
    return yield* Effect.forEach(SEEDS, (seed) => runSeed("", seed, lite, undefined))
  })))
let reaching: Promise<ReadonlyArray<Ran>> | undefined

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/compare.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

// The comparison itself, with no server (O4): a failure by every reason of
// its cause, so that a store that fails with the other's error and then a
// defect (a clean-up that died) does not compare equal to it.
test("the comparison tells a failure by every reason of its cause, in order: a StoreError and then a defect is not that StoreError alone, nor the two in the other order", () => {
  const error = () => new StoreError({ op: "tellApproval", cause: new Error("the chat has no approval 1") })
  const defect = () => new Error("the rollback's defect")
  const alone = outcome(Exit.failCause(Cause.fail(error())))
  const both = outcome(Exit.failCause(Cause.fromReasons([Cause.makeFailReason(error()), Cause.makeDieReason(defect())])))
  const again = outcome(Exit.failCause(Cause.fromReasons([Cause.makeFailReason(error()), Cause.makeDieReason(defect())])))
  const swapped = outcome(Exit.failCause(Cause.fromReasons([Cause.makeDieReason(defect()), Cause.makeFailReason(error())])))
  expect(both).toEqual({ failed: [{ fail: "StoreError", op: "tellApproval", cause: "the chat has no approval 1" }, { die: "the rollback's defect" }] })
  expect({ alone: same(both, alone), swapped: same(both, swapped), again: same(both, again) }).toEqual({ alone: false, swapped: false, again: true })
})

for (const server of PATHS) {
  const version = versionOf(server)
  describe(`the comparison of the two stores on MariaDB ${version} (${server})`, () => {
    let started: Server | undefined
    let schema: string | undefined
    let file: string | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      schema = named()
      await make(started, schema)
      file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "everchat-compare-")), "everchat.db")
    }, SLOW)
    afterAll(async () => {
      await started?.stop()
    }, SLOW)

    // Runs `body` with the two `Chats`, each over its own layer, built for
    // this run (outside the test clock) and closed after it.
    const withBoth = <A>(body: (lite: typeof Chats.Service, maria: typeof Chats.Service) => Effect.Effect<A, unknown>) => {
      if (started === undefined || schema === undefined || file === undefined) throw new Error("the file's server did not start")
      const options = { socket: started.socket, user: USER, password: Redacted.make(PASSWORD), schema }
      const sqlite = sqliteChatsLayer(file)
      return Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const lite = Context.get(yield* Layer.build(sqlite), Chats)
        const maria = Context.get(yield* Layer.build(mariadbChatsLayer(options, texts())), Chats)
        return yield* body(lite, maria)
      })))
    }

    test("the generator calls each member of Store that writes, and the end reads each member of Reads but version; the seeds reach two rows of each list that the end reads, the rows that each read by a state leaves out, and keyed messages", async () => {
      const { reads, writes } = await withBoth((lite) => members(lite))
      expect(writes).toEqual([...MEMBERS.filter((member) => !NOT_GENERATED.some((one) => one.member === member)), ...NOT_GENERATED.map((one) => one.member)].sort())
      const seen: Seen = { count: 1, lastMore: false, seq: 1, turns: [], calls: [], approvals: [], wakes: [], images: [], heads: [], nodes: [] }
      expect([...READ_MEMBERS(endReads(seen, ["k"], T0).map(([name]) => name)), ...NOT_COMPARED.map((one) => one.member)].sort()).toEqual(reads)
      expect(UNSHARED.length).toBe(1)
      reaching ??= reach()
      const reached = await reaching
      for (const one of reached) if (one.disagreement !== null) console.log(`compare.test.ts: ${whole(one.disagreement)}`)
      expect(reached.flatMap((one) => (one.disagreement === null ? [] : [headOf(one.disagreement)]))).toEqual([])
      // The table of reach (J9): for each read of the end that gives a list,
      // the seeds whose answer on SQLite has two rows or more; for each read
      // of `STATES`, the seeds where it gave a row and left out a row of the
      // chat. Each list of the end is in `LISTS` or in `NOT_LISTED`.
      const lists = [...new Set(reached.flatMap((one) => Object.keys(one.rows)))].sort()
      expect([...LISTS, ...NOT_LISTED.map((one) => one.read)].sort()).toEqual(lists)
      const least = Math.ceil(LISTED * SEEDS.length)
      const table = [
        ...LISTS.map((read) => ({ read, what: "two rows or more", seeds: reached.filter((one) => (one.rows[read] ?? 0) >= 2).length })),
        ...STATES.map(({ read }) => ({ read, what: "a row, and one of the chat left out", seeds: reached.filter((one) => one.leftOut.includes(read)).length }))
      ]
      for (const { read, seeds, what } of table) console.log(`compare.test.ts: reach: ${read}: ${what} in ${seeds} of ${SEEDS.length} seeds (at least ${least})`)
      expect(table.filter(({ seeds }) => seeds < least).map(({ read, seeds, what }) => `${read}: ${what} in ${seeds} of ${SEEDS.length} seeds, under ${least}`)).toEqual([])
      const counts = {
        "seeds whose end reads a keyed message": reached.filter((one) => one.keyed >= 1).length
      }
      console.log(`compare.test.ts: of ${SEEDS.length} seeds, ${JSON.stringify(counts)}; keyed messages read at the end: ${reached.reduce((sum, one) => sum + one.keyed, 0)}`)
      const keyedLeast = Math.ceil(REACHED * SEEDS.length)
      expect(Object.entries(counts).filter(([, n]) => n < keyedLeast).map(([what, n]) => `${what}: ${n} of ${SEEDS.length}, under ${keyedLeast}`)).toEqual([])
    }, SLOW)

    for (let first = 0; first < SEEDS.length; first += GROUP) {
      const seeds = SEEDS.slice(first, first + GROUP)
      test(`seeds ${seeds[0]} to ${seeds.at(-1)}: ${STEPS} steps each, on SQLite and on MariaDB ${version}, give equal answers, and equal reads at the end`, async () => {
        const ran = await withBoth((lite, maria) => Effect.forEach(seeds, (seed) => runSeed(version, seed, lite, maria)))
        const calls: Partial<Record<Name, number>> = {}
        for (const one of ran) for (const [member, n] of Object.entries(one.calls)) calls[member as Name] = (calls[member as Name] ?? 0) + n
        console.log(`compare.test.ts: MariaDB ${version}, seeds ${seeds[0]} to ${seeds.at(-1)}: calls by member ${JSON.stringify(calls)}`)
        for (const one of ran) if (one.disagreement !== null) console.log(`compare.test.ts: ${whole(one.disagreement)}`)
        expect(ran.flatMap((one) => (one.disagreement === null ? [] : [headOf(one.disagreement)]))).toEqual([])
      }, SLOW)
    }

    for (const [k, { before, differ, name }] of FIXED.entries()) {
      test(`fixed: ${name}`, async () => {
        const answers = await withBoth((lite, maria) => runFixed(1000 + k, lite, maria, [...before, ...differ]))
        const kept = answers.slice(0, before.length)
        const refused = answers.slice(before.length)
        // The steps before: equal answers, and SQLite's are successes.
        expect(kept.map(({ mariadb, sqlite, step }) => ({ step, sqlite, mariadb }))).toEqual(kept.map(({ sqlite, step }) => ({ step, sqlite, mariadb: sqlite })))
        expect(kept.every(({ sqlite }) => typeof sqlite === "object" && sqlite !== null && "ok" in sqlite)).toBe(true)
        // The steps of the difference: SQLite's value, MariaDB's refusal.
        expect(refused.map(({ errno, mariadb, sqlite, step }) => ({ step, sqlite: typeof sqlite === "object" && sqlite !== null && "ok" in sqlite, mariadb, errno }))).toEqual(
          differ.map((step, j) => ({
            step: refused[j]!.step,
            sqlite: true,
            mariadb: { failed: [{ fail: "StoreError", op: step.member, cause: "(SqlError)" }] },
            errno: OUT_OF_RANGE
          }))
        )
      }, SLOW)
    }
  })
}
