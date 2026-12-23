// The suite of two tenants (docs/schema.html, section 1, "The tenant
// boundary"), a case of the store's contract (packages/sqlite/AGENTS.md,
// "The contract's suites"): on a store's own database, no member of the
// store reaches a row of another chat. `tenantCases(h)` registers its cases
// for the store of the harness `h`; SQLite's tenant.test.ts runs it, and
// keeps the cases that need SQLite itself. One database holds tenant A and tenant B, a chat of
// B, three chats of A (a second one made before the chat under test, the
// chat under test, and a third one made after it), a second chat of B made
// after the chat under test, and rows of each chat in every table of a
// chat, its events too, written through the store (the images and the goal,
// which no event writes, by plain SQL); B has more rows than A
// in each, so B has row numbers that A does not have, and so has A's third
// chat. A launch of B, one of A's second chat and one of A's third chat are
// live while every case runs, on the host of A's launch, with the number
// that A's launch takes.
//
// "Another chat" is B's chat and A's other chats alike: the test catches a
// statement that has no condition on its chat (B shows it), one that
// reaches every chat of its tenant (A's second chat shows it), one that
// takes the chats from A's on (`chat >=`: B's second chat and A's third
// show it), and one that takes the chats up to A's (`chat <=`: B's and A's
// second show it). A's third chat shows a statement on the chat's table
// that keeps its tenant and takes its tenant's chats from A's on (`id >=`
// in place of `id =`): it would give A's third chat A's `seq` and
// `updated`, or give A's read two rows, which `only` refuses.
//
// - Reads: each member of `Reading`, on A's store and on A's reads, gives
//   the same answer with B's rows there as on a file that has only A's.
// - A row number of another chat: each member that takes a row's number,
//   given on A's store a number that only B has, or that only A's second
//   chat has, finds nothing or fails, and the other chats' rows stay as
//   they were.
// - Writes: after each write member has run on A's store, every row that is
//   not of A's chat is as it was, and each call's answer and A's rows are
//   those of the same calls on a file of A alone.
// - Launches: A's store opens while the launches of B and of A's second
//   chat are live, and leaves them so; a launch of A that a crash left is
//   closed as a crash, and only it.
// - No member is left out: the members of the store, taken at run time,
//   each have a case here.
// - The database refuses: a row of A that names a row only B has, for each
//   reference inside a chat of the schema.
// - The tag: tenant A with the UUID of B's chat gets `NoChat`, as for a
//   UUID that no chat has; with the UUID of its second chat, it gets that
//   chat.
//
// The times come from a test clock, so that the two files give the same
// answers to the millisecond. Each case runs on its own copy (`h.copy`) of
// a database that is built once. A "file" is a database of the harness, by
// the name that `h.newFile` gives. The building never fails the file's `beforeAll`: each
// write's failure is kept, and a case of the file names it.

import { beforeAll, expect, test } from "bun:test"
import { Cause, Clock, Effect, Exit, Option, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { Chats, type Kind, type LaunchInput, NoChat, type Pick, type Reading, Store, WAIT } from "@everchat/core/store"
import { change, type Harness, options } from "./harness.ts"
import { addUsage, append, endTurn, putNodes, putView, startTurn, tellApproval } from "./writes.ts"

type StoreService = typeof Store.Service

// The harness of the store under test: `tenantCases` sets it, before it
// registers a case.
let h: Harness

export const TENANT_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"
export const TENANT_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b"

// What a side writes: its tag in every text, its pick, its launches, and
// `k`, the number of turns (each turn brings rows to every table).
interface Side {
  readonly tenant: string
  readonly tag: string
  readonly pick: Pick
  readonly launch: LaunchInput
  readonly k: number
  readonly launches: number
}

export const A: Side = {
  tenant: TENANT_A,
  tag: "a",
  pick: { vendor: "openai", model: "gpt-a", effort: "medium", speed: "slow" },
  launch: { ...options().launch, cwd: "/a", runTag: "tag-a" },
  k: 2,
  launches: 2
}

const B: Side = {
  tenant: TENANT_B,
  tag: "b",
  pick: { vendor: "anthropic", model: "model-b", effort: "high", speed: "fast" },
  launch: { ...options().launch, host: "host-b", cwd: "/b", runTag: "tag-b" },
  k: 3,
  launches: 3
}

// The second chat of tenant A: made after B's and before the chat under
// test, with its own tag, pick, launch and count of turns.
const A2: Side = {
  tenant: TENANT_A,
  tag: "c",
  pick: { vendor: "openai", model: "model-c", effort: "low", speed: "fast" },
  launch: { ...options().launch, host: "host-c", cwd: "/c", runTag: "tag-c" },
  k: 4,
  launches: 3
}

// The third chat of tenant A: made after the chat under test, with its own
// tag, pick, launch and count of turns, the most of any side, so that its
// rows go past A's in every table, and its `seq` is no other chat's.
const A3: Side = {
  tenant: TENANT_A,
  tag: "e",
  pick: { vendor: "openai", model: "model-e", effort: "high", speed: "slow" },
  launch: { ...options().launch, host: "host-e", cwd: "/e", runTag: "tag-e" },
  k: 5,
  launches: 3
}

// The second chat of tenant B: made after the chat under test, so that A's
// chat is not the last of the file.
const B2: Side = {
  tenant: TENANT_B,
  tag: "d",
  pick: { vendor: "anthropic", model: "model-d", effort: "low", speed: "slow" },
  launch: { ...options().launch, host: "host-d", cwd: "/d", runTag: "tag-d" },
  k: 2,
  launches: 1
}

// The processes of the live launches of B, of A's second chat and of A's
// third, which run (`ALIVE`), and the process of a launch of A that a crash
// left, which does not run.
const LIVE_PID = process.pid + 100_000
const DEAD_PID = process.pid + 100_001
const LIVE_PID_A2 = process.pid + 100_002
const LIVE_PID_A3 = process.pid + 100_003
const ALIVE = (pid: number) => pid === LIVE_PID || pid === LIVE_PID_A2 || pid === LIVE_PID_A3

const KINDS: ReadonlyArray<Kind> = ["user", "asst", "tool", "echo", "work", "note", "late", "wake"]

// Runs `effect` with `Chats` over `file`, its scope closed inside the test
// clock: the launch's end has the clock's time too. The processes of the
// live launches run; no other process but this one does.
export const run = <A, E>(file: string, effect: Effect.Effect<A, E, Chats | Scope.Scope>) =>
  h.withChats(file, Effect.scoped(effect).pipe(Effect.provide(TestClock.layer())), (pid) => pid === process.pid || ALIVE(pid))

// The 32 hexadecimal digits of a UUID: `X'<hex>'` is its 16 bytes in a
// statement, one form on every database.
const uuidHex = (uuid: string) => uuid.replaceAll("-", "")

// The schema's tables of a chat (those with a column `chat`), and, for
// each of them and for `everchat_chat`, the columns that name a pick (their
// ids depend on the database, on the picks that came first, and not on the
// chat). They are the schema's (`schema` of the entry `./schema`), the same on
// every store; SQLite's case "the database refuses: the schema has each
// reference inside a chat that the store writes" (tenant.test.ts) checks
// them against its pragmas.
export const shape: { readonly ofChat: ReadonlyArray<string>; readonly picks: Readonly<Record<string, ReadonlyArray<string>>> } = {
  ofChat: [
    "everchat_approval",
    "everchat_call",
    "everchat_event",
    "everchat_head",
    "everchat_image",
    "everchat_launch",
    "everchat_log",
    "everchat_msg",
    "everchat_msg_image",
    "everchat_node",
    "everchat_turn",
    "everchat_turn_item",
    "everchat_usage",
    "everchat_view",
    "everchat_wake"
  ],
  picks: {
    everchat_approval: [],
    everchat_call: [],
    everchat_event: [],
    everchat_head: [],
    everchat_image: [],
    everchat_launch: ["pick"],
    everchat_log: [],
    everchat_msg: [],
    everchat_msg_image: [],
    everchat_node: [],
    everchat_turn: ["pick"],
    everchat_turn_item: [],
    everchat_usage: ["pick"],
    everchat_view: [],
    everchat_wake: [],
    everchat_chat: ["pick"]
  }
}

// The id in a file of the chat with the UUID `uuid`.
export const chatId = async (file: string, uuid: string) => {
  const [row] = await h.rows<{ id: number }>(file, `select id from everchat_chat where uuid = X'${uuidHex(uuid)}'`)
  if (row === undefined) throw new Error(`no chat ${uuid}`)
  return row.id
}

// Every row of the file that is not of A's chat (the UUID `a`): the rows of
// B's chats and of A's second and third chats in each table of a chat,
// their rows of `everchat_chat` (their `seq` and `updated` too), and B's
// tenant.
export const notA = async (file: string, a: string) => {
  const id = await chatId(file, a)
  const all = async (query: string) => (await h.rows<Record<string, unknown>>(file, query)).map((row) => JSON.stringify(row, json)).sort()
  const ofChat: Array<[string, Array<string>]> = []
  for (const table of shape.ofChat) ofChat.push([table, await all(`select * from ${table} where chat <> ${id}`)])
  return {
    ...Object.fromEntries(ofChat),
    everchat_chat: await all(`select * from everchat_chat where id <> ${id}`),
    everchat_tenant: await all(`select * from everchat_tenant where id <> X'${uuidHex(TENANT_A)}'`)
  }
}

// The rows of A's chat (the UUID `a`), in a form that two files share: no
// column `chat` (the chat's id depends on the chats that came first), no
// id, tenant or UUID of its row of `everchat_chat`, and a pick as its four
// texts in place of its id (which depends on the picks that came first).
export const ofA = async (file: string, a: string) => {
  const id = await chatId(file, a)
  const picks = new Map(
    (await h.rows<{ id: number; vendor: string; model: string; effort: string; speed: string }>(file, "select * from everchat_pick"))
      .map((pick) => [pick.id, `${pick.vendor}/${pick.model}/${pick.effort}/${pick.speed}`])
  )
  const all = async (table: string, query: string) =>
    (await h.rows<Record<string, unknown>>(file, query)).map((row) => {
      const { chat: _chat, ...rest } = row
      for (const column of shape.picks[table] ?? []) {
        if (typeof rest[column] === "number") rest[column] = picks.get(rest[column] as number)
      }
      return JSON.stringify(rest, json)
    }).sort()
  const ofChat: Array<[string, Array<string>]> = []
  for (const table of shape.ofChat) ofChat.push([table, await all(table, `select * from ${table} where chat = ${id}`)])
  return {
    ...Object.fromEntries(ofChat),
    everchat_chat: await all("everchat_chat", `select pick, goal, draft, taken, seq, created, updated from everchat_chat where id = ${id}`)
  }
}

// An answer as JSON, success or failure (the failure's error, as JSON and
// as text), with A's UUID (another in each file) as a name. A failure whose
// error holds the database's error (a `SqlError`) as its cause is its class
// only: the error's `_tag` and `op`, and the `_tag` of the `SqlError`'s
// reason, with no text of the driver (another on each database, and in
// each file: MariaDB's text of a duplicate key holds the chat's row
// number). Every other failure is compared whole.
const answer = (exit: Exit.Exit<unknown, unknown>, a: string) => {
  if (Exit.isSuccess(exit)) return JSON.stringify({ ok: exit.value }, json).replaceAll(a, "<A's chat>")
  const error = Cause.squash(exit.cause)
  const classed = classOf(error)
  return JSON.stringify(
    classed === undefined
      ? { failed: JSON.stringify(error, json), text: String(error) }
      : { failed: JSON.stringify(classed), text: `${classed._tag} (${classed.op}): ${classed.reason}` },
    json
  ).replaceAll(a, "<A's chat>")
}

// The class of an error whose cause is a `SqlError`: its `_tag` and `op`,
// and the `_tag` of the `SqlError`'s reason; none for another error.
const classOf = (error: unknown): { readonly _tag: string; readonly op: unknown; readonly reason: string } | undefined => {
  if (typeof error !== "object" || error === null || !("_tag" in error) || !("cause" in error)) return undefined
  const cause: unknown = error.cause
  if (typeof cause !== "object" || cause === null || !("_tag" in cause) || cause._tag !== "SqlError" || !("reason" in cause)) return undefined
  const reason: unknown = cause.reason
  if (typeof reason !== "object" || reason === null || !("_tag" in reason) || typeof reason._tag !== "string") return undefined
  return { _tag: String(error._tag), op: "op" in error ? error.op : undefined, reason: reason._tag }
}

// JSON of an answer: bytes as a list of numbers.
const json = (_key: string, value: unknown) => (value instanceof Uint8Array ? Array.from(value) : value)

// What failed in the building of the files: each write of `fill` that
// failed, and each step of `build`. A case of the file checks that nothing
// did, so that a statement that breaks the building fails a named case.
export const failures: Array<string> = []

// `effect`'s value; on a failure, `otherwise`, and the failure is kept.
const tried = <A>(what: string, effect: Effect.Effect<A, unknown>, otherwise: A) =>
  Effect.map(Effect.exit(effect), (exit) => {
    if (Exit.isSuccess(exit)) return exit.value
    failures.push(`${what}: ${String(Cause.squash(exit.cause))}`)
    return otherwise
  })

// The rows of one side, each written as the program writes it, through the
// store (one event, one transaction), but for the rows that no event
// writes: the images, and the chat's goal, which plain SQL writes
// (`h.write`). Each turn: an image, a turn with two items (three
// for a side with more turns than A, so that a turn of A's number has more
// items in such a chat), a program and two functions it calls, the second
// of which waits for an answer (its approval, `pendCall`), a message of
// pages (the first with images, and the sender's key `key-<turn>`: the same
// keys in every chat, and keys from `key-3` on that A's chat has not) and
// two more messages, the approval's state by the turn's number (1
// pending, 2 no, 3 yes, 4 running, 5 done and told by a note of its own:
// so another chat has rows of A's numbers in A's states, and rows
// that A has not in the other states),
// two rows of usage and a diagnostic, a wake-up that the turn's program's
// first function made (a reminder in an odd turn, a routine in an even
// one), and three
// events, each in the transaction of what it reports: the turn's start
// (`beginTurn`), its program's call (`startProgram`), and its messages
// accepted (`commit`); a turn of 5 has a fourth, the `message` of its
// note. Then a wake-up made otherwise,
// and one that the last turn's second function made and the first turn's
// stopped (`unwake`), and one more turn, a wake turn with a ceiling of
// its own (20 steps, 2,000,000 + k tokens), which the fire of the wake-up
// made otherwise starts, as an offer writes it (pended, then fired with a
// `wake` message of two pages, their `message` events, the turn and its
// `start`), then a reply and its `message` event; a waiting
// fire of the routine of turn 2 (at an earlier slot in each other chat than
// in A's, so that a read of the oldest fire that reaches another chat gives
// that chat's) and, in each other chat, of the reminder of turn 1, and, in a chat with no more turns than A (A's and
// B's second), its end and its `end` event, so that A's chat has each type
// of event. Then the tree, the views and the chat's row. The other turns,
// and every call, stay running: so does each turn of B's chat and of A's
// other chats with the number of A's ended turn, and the highest turn of
// each, which A has not. Each write is tried: a failure gives the number
// that the write would have given.
const EVENTS_PER_TURN = 3
// The pages of each turn's keyed message: three in A's chat, two in each
// other chat. So another chat's last page (`more` 0) is a row number inside
// A's message: a statement of `keyed` that lost its chat's `=` ends A's
// message there.
const pagesOf = (side: Side) => (side === A ? 3 : 2)
// The messages of a turn: its keyed pages, two more, and in a turn of 5 or
// more the note that tells its approval.
const messagesOf = (side: Side, t: number) => pagesOf(side) + 2 + (t >= 5 ? 1 : 0)
const messagesBefore = (side: Side, t: number) => range(1, t - 1).reduce((sum, turn) => sum + messagesOf(side, turn), 0)
const ends = (side: Side) => side.k <= A.k
const told = (side: Side) => Math.max(0, side.k - 4)
// Each turn's three, the note's `message` of each told approval, the wake
// turn's two pages, its `start` and its reply, and its `end`.
const eventsOf = (side: Side) => EVENTS_PER_TURN * side.k + told(side) + 4 + (ends(side) ? 1 : 0)
// `file`: the database; `chat`: the side's chat's id in it.
const fill = (store: StoreService, side: Side, file: string, chat: number) =>
  Effect.gen(function*() {
    const { k, pick, tag } = side
    const at = (what: string, t: number) => `${tag} ${what} ${t}`
    for (let t = 1; t <= k; t++) {
      // The image `t`, at the clock's time: no event writes an image.
      const image = yield* tried(
        at("image", t),
        Effect.gen(function*() {
          const created = yield* Clock.currentTimeMillis
          const bytes = [tag.charCodeAt(0), t].map((byte) => byte.toString(16).padStart(2, "0")).join("")
          yield* Effect.promise(() =>
            h.write(
              file,
              `insert into everchat_image (chat, n, name, type, width, height, source, created, bytes) values (?, ?, ?, 'image/png', ?, ?, ?, ?, X'${bytes}')`,
              [chat, t, `${tag} image ${t}`, t, t, t % 2 === 1 ? "person" : "tool", created]
            )
          )
          return t
        }),
        t
      )
      const firstMsg = yield* tried(at("count", t), store.count, messagesBefore(side, t))
      const turn = yield* tried(at("startTurn", t), Effect.map(startTurn(store, { head: `{"${tag}":${t}}`, firstMsg }), (turn) => turn.id), t)
      yield* tried(at("addTurnItem", t), store.addTurnItem(turn, "user", `${tag} item ${t}.0`), 0)
      yield* tried(at("addTurnItem", t), store.addTurnItem(turn, "turn", `${tag} item ${t}.1`), 1)
      if (k > A.k) yield* tried(at("addTurnItem", t), store.addTurnItem(turn, "back", `${tag} item ${t}.2`), 2)
      const program = yield* tried(
        at("startProgram", t),
        Effect.map(store.startProgram({ turn, vendorId: `${tag} v${t}`, fn: "run", input: `${tag} program ${t}` }), (started) => started.id),
        3 * t - 2
      )
      const child = yield* tried(at("startCall", t), store.startCall({ turn, parent: program, fn: "read", input: `${tag} read ${t}` }), 3 * t - 1)
      const pended = yield* tried(at("startCall", t), store.startCall({ turn, parent: program, fn: "send", input: `${tag} send ${t}` }), 3 * t)
      const approval = yield* tried(at("pendCall", t), store.pendCall(pended, (n) => `${tag} waits as approval ${n}`), t)
      yield* tried(
        at("accepted", t),
        store.commit(change({
          messages: [
            ...Array.from({ length: pagesOf(side) }, (_, p) => ({
              kind: "user" as const,
              text: `${tag} says ${t}, page ${p + 1}`,
              more: p < pagesOf(side) - 1,
              turn,
              ...(p === 0 ? { images: t === 1 ? [image] : [image - 1, image] } : {})
            })),
            { kind: "tool", text: `${tag} runs ${t}`, turn, call: program, line: `${tag} line ${t}` },
            { kind: "echo", text: `${tag} reads ${t}`, turn, call: child }
          ],
          key: `key-${t}`,
          event: { _tag: "accepted", turn: null }
        })),
        undefined
      )
      if (t >= 2) {
        const yes = t !== 2
        yield* tried(at("answerApproval", t), store.answerApproval(approval, { yes, who: `${tag} person ${t}`, text: yes ? null : `${tag} no ${t}` }), { _tag: "none" })
      }
      if (t >= 4) yield* tried(at("startApproval", t), store.startApproval(approval), Option.none())
      if (t >= 5) {
        yield* tried(at("endApproval", t), store.endApproval(approval, { status: "done", output: `${tag} sent ${t}` }), Option.none())
        yield* tried(at("tellApproval", t), tellApproval(store, approval, `${tag} tells approval ${approval}`), undefined)
      }
      yield* tried(
        at("addUsage", t),
        addUsage(store, { served: "turn", turn, pick, request: `${tag} request ${t}`, input: 10 * t, cacheRead: t, cacheWrite: t, output: t }),
        undefined
      )
      yield* tried(
        at("addUsage", t),
        addUsage(store, { served: "compaction", node: [0, t - 1], pick, input: t, cacheRead: 0, cacheWrite: 0, output: t, expected: t }),
        undefined
      )
      yield* tried(at("addDiagnostics", t), store.addDiagnostics([{ level: "info", source: tag, text: `${tag} diagnostic ${t}`, created: t }]), undefined)
      const when = t % 2 === 1 ? { at: 60_000 * t } : { cron: `${t} 9 * * *` }
      yield* tried(at("makeWake", t), store.makeWake({ text: `${tag} wake ${t}`, ...when, zone: "UTC", first: 60_000 * t, turn, call: child }, 20), { _tag: "full" })
    }
    yield* tried(at("makeWake", 0), store.makeWake({ text: `${tag} wake made otherwise`, at: 7, zone: "Europe/Berlin", first: 7 }, 20), { _tag: "full" })
    // A routine that the second function of turn k's program made, and the
    // second function of turn 1's program stopped (`unwake`).
    yield* tried(at("makeWake", k + 2), store.makeWake({ text: `${tag} wake stopped`, cron: "0 7 * * *", zone: "UTC", first: 60_000 * (k + 2), turn: k, call: 3 * k }, 20), { _tag: "full" })
    yield* tried(at("stopWake", k + 2), store.stopWake(k + 2, "unwake", 3), false)
    const last = k + 1
    const otherwise = k + 1
    yield* tried(at("pendWake", otherwise), store.pendWake(otherwise, { pending: 7, missed: 0, due: null }), false)
    const turn = yield* tried(
      at("fireWake", otherwise),
      Effect.map(
        store.commit(change({
          messages: [{ kind: "wake", text: `${tag} fires 1`, more: true }, { kind: "wake", text: `${tag} fires 2` }],
          event: {
            _tag: "offered",
            turn: { head: `{"${tag}":${last}}`, steps: 20, tokens: 2_000_000 + k },
            write: { _tag: "fireWake", wake: otherwise, read: { pending: 7, missed: 0 } }
          }
        })),
        (committed) => committed.turn!.id
      ),
      last
    )
    yield* tried(
      at("message", last),
      store.commit(change({ messages: [{ kind: "asst", text: `${tag} answers ${last}`, turn }], event: { _tag: "logged", then: [] } })),
      undefined
    )
    yield* tried(at("pendWake", 2), store.pendWake(2, { pending: side === A ? 120_000 : 110_000, missed: side === A ? 2 : 3, due: 180_000 }), false)
    // In each other chat the reminder of turn 1 waits too, at its slot,
    // which A's reminder 1 has not reached: a fire of A's 1 that reaches
    // another chat's row finds one there.
    if (side !== A) yield* tried(at("pendWake", 1), store.pendWake(1, { pending: 60_000, missed: 0, due: null }), false)
    if (ends(side)) yield* tried(at("endTurn", last), endTurn(store, turn, "done", `${tag} why ${last}`), undefined)
    yield* tried(`${tag} putNodes`, putNodes(store, [
      ...Array.from({ length: 2 * k }, (_, i) => ({ l: 0, i, text: `${tag} node 0.${i}` })),
      ...Array.from({ length: k }, (_, i) => ({ l: 1, i, text: `${tag} node 1.${i}` }))
    ]), undefined)
    yield* tried(`${tag} putView`, putView(store, { name: "chat", parts: [[1, 0], [0, 2]], batch: false }), undefined)
    if (k > A.k) yield* tried(`${tag} putView`, putView(store, { name: "seen", parts: [[0, 0]], batch: true }), undefined)
    // The goal: no event writes it.
    yield* tried(
      `${tag} goal`,
      Effect.promise(() => h.write(file, "update everchat_chat set goal = ? where id = ?", [`${tag} goal`, chat])),
      undefined
    )
    yield* tried(`${tag} setDraft`, store.setDraft(`${tag} draft`), undefined)
    yield* tried(`${tag} takeIn`, store.takeIn(1, `${tag} taken`, 2), 0)
  })

// Makes the side's chat in `file`, fills it in its first launch, and takes
// its other launches. Gives the chat's UUID. A launch that fails is kept in
// `failures`.
const build = async (file: string, side: Side) => {
  const chat = await run(file, Chats.use((chats) => chats.make(side.tenant, crypto.randomUUID(), side.pick)))
  const id = await chatId(file, chat)
  for (let n = 1; n <= side.launches; n++) {
    const exit = await run(file, Effect.exit(Effect.gen(function*() {
      const store = yield* (yield* Chats).store(side.tenant, chat, side.launch)
      if (n === 1) yield* fill(store, side, file, id)
    })))
    if (Exit.isFailure(exit)) failures.push(`${side.tag} launch ${n}: ${String(Cause.squash(exit.cause))}`)
  }
  return chat
}

// The two files: `alone` has only A's rows; `both` has B's, made first (so
// B's chat, B's picks and B's rows come first in each key), then those of
// A's second chat, then A's, then those of A's third chat, and then those
// of B's second chat. Each registration's building sets them anew: until it
// has made one, it is `unbuilt`.
export let alone: { readonly file: string; readonly a: string }
export let both: { readonly file: string; readonly a: string; readonly a2: string; readonly a3: string; readonly b: string; readonly b2: string }

// A file that this registration's building has not made: each read of a
// member fails by a line that says so, and reads no other registration's
// file.
const unbuilt = <A extends object>(name: string): A =>
  new Proxy({} as A, {
    get: (_target, key) => {
      if (typeof key !== "string") return undefined
      throw new Error(`the file ${name} is not made: this registration's building failed before it (the case "the file: the building of both files wrote every row it was asked to" names the failure), so its ${key} is not read`)
    }
  })

// The launches of B, of A's second chat and of A's third that stay live:
// the last of each, open again, straight in the file, on the host of A's
// launch and in a process that runs (`ALIVE`). Their number is the one that
// A's launch takes in a case (A's launches and one).
export const B_LIVE = B.launches
export const A2_LIVE = A2.launches
export const A3_LIVE = A3.launches
const liven = async (file: string, chat: string, pid: number, n: number) =>
  h.write(file, "update everchat_launch set ended = null, why = null, pid = ?, host = ? where chat = ? and n = ?", [pid, A.launch.host, await chatId(file, chat), n])

// The three live launches of `file`, as they must stay.
export const LIVE = () => [
  { chat: both.b, n: B_LIVE, pid: LIVE_PID, host: A.launch.host, ended: null, why: null },
  { chat: both.a2, n: A2_LIVE, pid: LIVE_PID_A2, host: A.launch.host, ended: null, why: null },
  { chat: both.a3, n: A3_LIVE, pid: LIVE_PID_A3, host: A.launch.host, ended: null, why: null }
]
export const live = async (file: string) => {
  const got: Array<{ chat: string; n: number; pid: number; host: string; ended: number | null; why: string | null }> = []
  for (const [chat, n] of [[both.b, B_LIVE], [both.a2, A2_LIVE], [both.a3, A3_LIVE]] as const) {
    const found = await h.rows<{ n: number; pid: number; host: string; ended: number | null; why: string | null }>(
      file,
      `select n, pid, host, ended, why from everchat_launch where chat = ${await chatId(file, chat)} and n = ${n}`
    )
    got.push(...found.map((row) => ({ chat, ...row })))
  }
  return got
}

// The calls of each member, run on the store (or the reads) of a chat.
type Calls = ReadonlyArray<Effect.Effect<unknown, unknown>>

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k)

// Reads
// -----

// The calls of each member of `Reading`, with numbers that A has and
// numbers that only B has.
const READS: { readonly [K in keyof Reading]: (reads: Reading) => Calls } = {
  snapshot: (r) => [r.snapshot(Effect.all([r.count, r.messages(0, 100), r.turns(null, 100), r.launches(100)]))],
  version: (r) => [r.version],
  chat: (r) => [r.chat],
  eventsAfter: (r) => [
    r.eventsAfter(0, 1000),
    r.eventsAfter(0, 1),
    r.eventsAfter(2, 3),
    r.eventsAfter(5, 1000),
    r.eventsAfter(eventsOf(A), 10),
    r.eventsAfter(1000, 1000),
    r.snapshot(Effect.all([r.chat, r.eventsAfter(0, 1000)]))
  ],
  count: (r) => [r.count],
  messages: (r) => [r.messages(0, 100), r.messages(2, 5), r.messages(5, 9), r.messages(9, 13)],
  messagesAfter: (r) => [r.messagesAfter(-1, KINDS), r.messagesAfter(2, ["user", "echo"]), r.messagesAfter(5, KINDS)],
  imagesOf: (r) => range(0, 12).map((i) => r.imagesOf(i)),
  keyed: (r) => ["key-1", "key-2", "key-3", "key-5", "KEY-1", "key-none"].map((key) => r.keyed(key)),
  node: (r) => [...range(0, 6).map((i) => r.node(0, i)), ...range(0, 3).map((i) => r.node(1, i))],
  nodes: (r) => [r.nodes([...range(0, 6).map((i): [number, number] => [0, i]), ...range(0, 3).map((i): [number, number] => [1, i])]), r.nodes([])],
  nodesIn: (r) => [r.nodesIn(0, 0, 100), r.nodesIn(1, 0, 100), r.nodesIn(0, 3, 6)],
  levels: (r) => [r.levels],
  view: (r) => [r.view("chat"), r.view("seen")],
  image: (r) => range(1, 4).map((n) => r.image(n)),
  head: (r) => range(1, 4).map((n) => r.head(n)),
  turn: (r) => range(1, 4).map((n) => r.turn(n)),
  turns: (r) => [r.turns(null, 100), r.turns(3, 100), r.turns(null, 1), r.turns(4, 1)],
  runningTurns: (r) => [r.runningTurns(null), r.runningTurns(7)],
  turnItems: (r) => range(1, 4).map((n) => r.turnItems(n)),
  calls: (r) => range(1, 4).map((n) => r.calls(n)),
  call: (r) => range(1, 7).map((n) => r.call(n)),
  approval: (r) => range(1, 4).map((n) => r.approval(n)),
  approvalOf: (r) => range(1, 10).map((n) => r.approvalOf(n)),
  approvals: (r) => [r.approvals(), r.approvals(["pending"]), r.approvals(["pending", "no"]), r.approvals(["done"]), r.approvals([])],
  approvalsOf: (r) => range(1, 8).map((n) => r.approvalsOf(n)),
  untoldApprovals: (r) => [r.untoldApprovals()],
  wakes: (r) => [r.wakes(), r.wakes({ active: true }), r.wakes({ active: false })],
  dueWakes: (r) => [r.dueWakes(0), r.dueWakes(60_000), r.dueWakes(200_000), r.dueWakes(Number.MAX_SAFE_INTEGER)],
  pendingWake: (r) => [r.pendingWake()],
  fires: (r) => [r.fires(-1), r.fires(0), r.fires(1)],
  unsettledWakes: (r) => [r.unsettledWakes()],
  wakesOf: (r) => range(1, 10).map((n) => r.wakesOf(n)),
  usage: (r) => [
    r.usage(),
    r.usage({ turn: 1 }),
    r.usage({ turn: 3 }),
    r.usage({ node: [0, 1] }),
    r.usage({ node: [0, 2] }),
    r.usage({ before: 4 }),
    r.usage({ limit: 1 })
  ],
  usageAfter: (r) => [r.usageAfter(0, 1000), r.usageAfter(1, 1000), r.usageAfter(0, 1), r.usageAfter(1000, 1000)],
  usageTotals: (r) => [r.usageTotals],
  launches: (r) => [r.launches(100), r.launches(1)],
  endedRunTags: (r) => [r.endedRunTags],
  diagnostics: (r) => [r.diagnostics(), r.diagnostics(1), r.diagnostics(0, 1), r.diagnostics(2)],
  lastDiagnostics: (r) => [r.lastDiagnostics(100), r.lastDiagnostics(1)]
}

// The answers of one member on A's store and on A's reads, as JSON, with
// A's UUID (another in each file) as a name.
const answers = (file: string, a: string, member: keyof Reading) =>
  run(file, Effect.gen(function*() {
    const chats = yield* Chats
    const store = yield* chats.store(TENANT_A, a, A.launch)
    const reads = yield* chats.reads(TENANT_A, a)
    const got = { store: yield* Effect.all(READS[member](store)), reads: yield* Effect.all(READS[member](reads)) }
    return JSON.stringify(got, json).replaceAll(a, "<A's chat>")
  }))

// A row number of B
// -----------------

// The numbers that only the other chat `other` has: the highest n of its
// in each table that A has no row with, a message's i, a node's (l, i).
const onlyOf = async (file: string, other: string) => {
  const a = await chatId(file, both.a)
  const b = await chatId(file, other)
  const top = async (table: string, column: string, more = "") => {
    const got = (await h.rows<{ n: number | null }>(
      file,
      `select max(${column}) as n from ${table} where chat = ${b} ${more} and ${column} not in (select ${column} from ${table} where chat = ${a} ${more})`
    ))[0]?.n
    if (got === null || got === undefined) throw new Error(`the other chat has no ${table}.${column} that A has not`)
    return got
  }
  // The highest approval of the other chat in `status` whose number A has
  // not; else its highest approval whose number A has not.
  const approvalIn = async (status: string) =>
    (await h.rows<{ n: number | null }>(
      file,
      `select max(n) as n from everchat_approval where chat = ${b} and status = '${status}' and n not in (select n from everchat_approval where chat = ${a})`
    ))[0]?.n ?? await top("everchat_approval", "n")
  const unsettled = async () => {
    const [row] = await h.rows<{ n: number; turn: number }>(file, `select n, last_turn as turn from everchat_wake where chat = ${b} and settled = 0`)
    if (row === undefined) throw new Error("the other chat has no wake-up whose end is not counted")
    return { unsettledWake: row.n, unsettledTurn: row.turn }
  }
  return {
    turn: await top("everchat_turn", "n"),
    call: await top("everchat_call", "n"),
    program: await top("everchat_call", "n", "and parent is null"),
    running: await top("everchat_call", "n", "and parent is not null and status = 'running'"),
    approval: await top("everchat_approval", "n"),
    wake: await top("everchat_wake", "n"),
    // The other chat's active row whose number A has not, or has stopped.
    activeWake: await top("everchat_wake", "n", "and stopped is null"),
    // The other chat's row whose end is not counted, and its last turn.
    ...await unsettled(),
    yes: await approvalIn("yes"),
    runningApproval: await approvalIn("running"),
    msg: await top("everchat_msg", "i"),
    image: await top("everchat_image", "n"),
    head: await top("everchat_head", "n"),
    usage: await top("everchat_usage", "n"),
    log: await top("everchat_log", "n"),
    event: await top("everchat_event", "n"),
    node: await top("everchat_node", "i", "and l = 0"),
    node1: await top("everchat_node", "i", "and l = 1")
  }
}
type OnlyB = Awaited<ReturnType<typeof onlyOf>>

// Each member that takes a row's number from its caller (the list O3.1 of
// the investigation, checked against the tree: the reads of a range, the
// filters of `usage`, the references of a commit's pages and usage, and of
// `startCall` and `startProgram`, are numbers too). `nothing`: it gives no row (none, an empty
// list, or no value for a write). `fails`: it fails.
const ROWS: Record<string, { readonly member: keyof StoreService; readonly want: "nothing" | "fails"; readonly run: (s: StoreService, b: OnlyB) => Effect.Effect<unknown, unknown> }> = {
  "node": { member: "node", want: "nothing", run: (s, b) => s.node(0, b.node) },
  "nodes": { member: "nodes", want: "nothing", run: (s, b) => s.nodes([[0, b.node], [1, b.node1]]) },
  "nodesIn": { member: "nodesIn", want: "nothing", run: (s, b) => s.nodesIn(0, b.node, b.node + 1) },
  "image": { member: "image", want: "nothing", run: (s, b) => s.image(b.image) },
  "head": { member: "head", want: "nothing", run: (s, b) => s.head(b.head) },
  "turn": { member: "turn", want: "nothing", run: (s, b) => s.turn(b.turn) },
  "call": { member: "call", want: "nothing", run: (s, b) => s.call(b.call) },
  "calls": { member: "calls", want: "nothing", run: (s, b) => s.calls(b.turn) },
  "turnItems": { member: "turnItems", want: "nothing", run: (s, b) => s.turnItems(b.turn) },
  "imagesOf": { member: "imagesOf", want: "nothing", run: (s, b) => s.imagesOf(b.msg) },
  "messages": { member: "messages", want: "nothing", run: (s, b) => s.messages(b.msg, b.msg + 1) },
  "messagesAfter": { member: "messagesAfter", want: "nothing", run: (s, b) => s.messagesAfter(b.msg - 1, KINDS) },
  "usage of a turn": { member: "usage", want: "nothing", run: (s, b) => s.usage({ turn: b.turn }) },
  "usage of a node": { member: "usage", want: "nothing", run: (s, b) => s.usage({ node: [0, b.node] }) },
  "diagnostics after": { member: "diagnostics", want: "nothing", run: (s, b) => s.diagnostics(b.log - 1) },
  "eventsAfter": { member: "eventsAfter", want: "nothing", run: (s, b) => s.eventsAfter(b.event - 1, 1000) },
  // A turn's end writes its `end` event, which names the turn: the
  // reference refuses another chat's.
  "commit of a turn's end": { member: "commit", want: "fails", run: (s, b) => endTurn(s, b.turn, "done", "by A") },
  "endCall": { member: "endCall", want: "nothing", run: (s, b) => s.endCall(b.call, { status: "done", output: "by A" }) },
  "setCallPgid": { member: "setCallPgid", want: "nothing", run: (s, b) => s.setCallPgid(b.call, 4242) },
  "approval": { member: "approval", want: "nothing", run: (s, b) => s.approval(b.approval) },
  "approvalOf": { member: "approvalOf", want: "nothing", run: (s, b) => s.approvalOf(b.call) },
  "approvalsOf": { member: "approvalsOf", want: "nothing", run: (s, b) => s.approvalsOf(b.program) },
  "pendCall": { member: "pendCall", want: "fails", run: (s, b) => s.pendCall(b.running, (n) => `by A ${n}`) },
  "answerApproval": { member: "answerApproval", want: "nothing", run: (s, b) => s.answerApproval(b.approval, { yes: true, who: "A" }) },
  "startApproval": { member: "startApproval", want: "nothing", run: (s, b) => s.startApproval(b.yes) },
  "endApproval": { member: "endApproval", want: "nothing", run: (s, b) => s.endApproval(b.runningApproval, { status: "done", output: "by A" }) },
  "commit of a note that tells an approval": { member: "commit", want: "fails", run: (s, b) => tellApproval(s, b.approval, "by A") },
  "addTurnItem": { member: "addTurnItem", want: "fails", run: (s, b) => s.addTurnItem(b.turn, "back", "by A") },
  "startCall with a turn": { member: "startCall", want: "fails", run: (s, b) => s.startCall({ turn: b.turn, vendorId: "by A", fn: "run", input: "by A" }) },
  "startCall with a parent": { member: "startCall", want: "fails", run: (s, b) => s.startCall({ turn: 1, parent: b.call, fn: "read", input: "by A" }) },
  "commit of a page with a turn": { member: "commit", want: "fails", run: (s, b) => append(s, [{ kind: "user", text: "by A", turn: b.turn }]) },
  "commit of a page with a call": { member: "commit", want: "fails", run: (s, b) => append(s, [{ kind: "echo", text: "by A", call: b.call }]) },
  "commit of a page with an image": { member: "commit", want: "fails", run: (s, b) => append(s, [{ kind: "user", text: "by A", images: [b.image] }]) },
  "resumeTurn": { member: "resumeTurn", want: "fails", run: (s, b) => s.resumeTurn(b.turn) },
  "startProgram with a turn": { member: "startProgram", want: "fails", run: (s, b) => s.startProgram({ turn: b.turn, vendorId: "by A", fn: "run", input: "by A" }) },
  "makeWake with a turn": {
    member: "makeWake",
    want: "fails",
    run: (s, b) => s.makeWake({ text: "by A", at: 1, zone: "UTC", first: 1, turn: b.turn, call: 1 }, 20)
  },
  "makeWake with a call": {
    member: "makeWake",
    want: "fails",
    run: (s, b) => s.makeWake({ text: "by A", at: 1, zone: "UTC", first: 1, turn: 1, call: b.call }, 20)
  },
  "pendWake": {
    member: "pendWake",
    want: "nothing",
    run: (s, b) => s.pendWake(b.wake, { pending: Number.MAX_SAFE_INTEGER, missed: 0, due: null })
  },
  "commit of an offer that fires a wake-up": {
    member: "commit",
    want: "fails",
    run: (s, b) =>
      s.commit(change({
        messages: [{ kind: "wake", text: "by A" }],
        event: { _tag: "offered", turn: { head: "{}" }, write: { _tag: "fireWake", wake: b.wake, read: { pending: 1, missed: 0 } } }
      }))
  },
  // The other chat's row whose end is not counted, with its last turn,
  // which A has not.
  "settleWake": {
    member: "settleWake",
    want: "nothing",
    run: (s, b) => s.settleWake(b.unsettledWake, b.unsettledTurn, "failed")
  },
  // The other chat's active row, which A has not, or has stopped.
  "stopWake": {
    member: "stopWake",
    want: "nothing",
    run: (s, b) => s.stopWake(b.activeWake, "person")
  },
  "stopWake with a call": {
    member: "stopWake",
    want: "fails",
    run: (s, b) => s.stopWake(1, "unwake", b.call)
  },
  "wakesOf": { member: "wakesOf", want: "nothing", run: (s, b) => s.wakesOf(b.program) },
  "commit of usage with a turn": {
    member: "commit",
    want: "fails",
    run: (s, b) => addUsage(s, { served: "turn", turn: b.turn, pick: A.pick, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })
  }
}

const nothing = (value: unknown) =>
  value === undefined || value === false || (Array.isArray(value) && value.length === 0) || (Option.isOption(value) && Option.isNone(value)) ||
  (typeof value === "object" && value !== null && ["{\"_tag\":\"none\"}", "{\"settled\":false,\"stopped\":false}"].includes(JSON.stringify(value)))

// The other chats: B's (of another tenant), and A's second and third (of
// A's tenant, made before A's chat and after it).
const OTHERS = { "B": () => both.b, "A's second chat": () => both.a2, "A's third chat": () => both.a3 } as const

// Writes
// ------

type Write = Exclude<keyof StoreService, keyof Reading>

// The calls of each write member, with A's numbers, which the other chats
// have too, and with the names and the texts of the rows of the other
// chats: of those made before A's (B's, A's second) and after it (A's
// third, B's second). A write of one event that `commit` writes has a case
// of its own beside the member's (`commit of ...`), by the path's name.
const WRITES: { readonly [K in Write]: (s: StoreService) => Calls } & { readonly [path: string]: (s: StoreService) => Calls } = {
  launch: (s) => [Effect.sync(() => s.launch)],
  commit: (s) => [
    s.commit(change({
      messages: [{ kind: "note", text: "a commit", turn: 1 }],
      nodes: [{ l: 0, i: 4, text: "a committed 0.4" }],
      views: [{ name: "chat", parts: [[2, 0]], batch: true }],
      usage: [{ served: "turn", turn: 1, pick: A.pick, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }],
      event: {
        _tag: "logged",
        then: [
          { _tag: "endTurn", turn: 2, status: "done", why: "a committed end" },
          { _tag: "endCall", call: 1, end: { status: "done", output: "a committed end" } },
          { _tag: "addTurnItem", turn: 1, kind: "back", body: "a committed item" },
          { _tag: "settleWake", wake: 3, turn: 3, end: "failed" },
          { _tag: "stopWake", wake: 1, why: "person" },
          { _tag: "setWakeups", on: false }
        ]
      }
    })),
    s.commit(change({ messages: [{ kind: "user", text: "a keyed commit", turn: 2 }], key: "key-4", event: { _tag: "accepted", turn: { head: "{}" } } })),
    s.commit(change({ messages: [{ kind: "user", text: "a key A has" }], key: "key-1", event: { _tag: "accepted", turn: null } })),
    s.commit(change({ messages: [{ kind: "note", text: "a told approval" }], event: { _tag: "logged", then: [{ _tag: "tellApproval", approval: 2 }] } })),
    s.commit(change({
      messages: [{ kind: "wake", text: "an offer" }],
      event: { _tag: "offered", turn: { head: "{}", steps: 20, tokens: 2_000_000 }, write: { _tag: "fireWake", wake: 2, read: { pending: 120_000, missed: 2 } } }
    })),
    Effect.flip(s.commit(change({ messages: [{ kind: "note", text: "taken back" }], event: { _tag: "logged", then: [{ _tag: "tellApproval", approval: 99 }] } })))
  ],
  beginTurn: (s) => [s.beginTurn({ head: "{\"a\":\"begun\"}" }, 1), s.beginTurn({ head: "{}", steps: 20, tokens: 2_000_000 }, 2)],
  startProgram: (s) => [s.startProgram({ turn: 1, vendorId: "a new program", fn: "run", input: "a new program" })],
  takeIn: (s) => [s.takeIn(1, "a taken item", 5), s.takeIn(2, "another taken item", 3)],
  resumeTurn: (s) => [s.resumeTurn(1), s.resumeTurn(2), s.resumeTurn(3), s.resumeTurn(5)],
  setDraft: (s) => [s.setDraft("a new draft"), s.setDraft(null)],
  "commit of pages": (s) => [
    append(s, [
      { kind: "user", text: "a new message", turn: 1, images: [1, 2] },
      { kind: "echo", text: "a new echo", turn: 2, call: 2 }
    ]),
    // A key that only the other chats have is A's own; one that A has is
    // refused.
    append(s, [{ kind: "user", text: "a keyed message", turn: 1 }, { kind: "user", text: "its second page", turn: 1 }], "key-3"),
    append(s, [{ kind: "user", text: "a key A has", turn: 1 }], "key-1"),
    Effect.andThen(
      s.commit(change({ messages: [{ kind: "user", text: "another key", turn: 2 }], key: "key-4", event: { _tag: "accepted", turn: null } })),
      s.keyed("key-4")
    )
  ],
  "commit of nodes": (s) => [putNodes(s, [{ l: 0, i: 4, text: "a new 0.4" }, { l: 0, i: 5, text: "a new 0.5" }, { l: 1, i: 2, text: "a new 1.2" }, { l: 2, i: 0, text: "a new 2.0" }])],
  "commit of views": (s) => [putView(s, { name: "chat", parts: [[2, 0]], batch: true }), putView(s, { name: "seen", parts: [[1, 1]], batch: false })],
  "commit of usage": (s) => [
    addUsage(s, { served: "turn", turn: 1, pick: A.pick, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }),
    addUsage(s, { served: "compaction", node: [0, 2], pick: B.pick, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })
  ],
  // The heads of the other chats' turns, each A's own when A has it not;
  // a ceiling of steps alone fails.
  "beginTurn with the other chats' heads": (s) => [
    s.beginTurn({ head: "{\"b\":3}" }, 6),
    s.beginTurn({ head: "{\"b\":1}" }, 6),
    s.beginTurn({ head: "{\"c\":4}" }, 6),
    s.beginTurn({ head: "{\"c\":1}" }, 6),
    s.beginTurn({ head: "{\"e\":5}" }, 6),
    s.beginTurn({ head: "{\"d\":2}" }, 6),
    s.beginTurn({ head: "{\"a\":9}", steps: 3, tokens: 2_000_003 }, 6),
    s.beginTurn({ head: "{\"a\":10}", steps: 3 }, 6)
  ],
  "commit of a turn's end": (s) => [endTurn(s, 1, "done"), endTurn(s, 2, "failed", "by A")],
  // The next turn of the first message that waits in A: with every message
  // taken in, none, although the other chats' wait; then A's own.
  "commit of a turn's end with its next turn": (s) => [
    s.takeIn(1, "every message of A", 1_000),
    s.commit(change({ event: { _tag: "logged", then: [{ _tag: "endTurn", turn: 1, status: "done", why: null, next: { head: "{\"a\":\"next\"}" } }] } })),
    s.takeIn(2, "the first two messages of A", 1),
    s.commit(change({ event: { _tag: "logged", then: [{ _tag: "endTurn", turn: 2, status: "done", why: null, next: { head: "{\"a\":\"next\"}" } }] } }))
  ],
  addTurnItem: (s) => [s.addTurnItem(1, "back", "a new item"), s.addTurnItem(2, "user", "a new item")],
  startCall: (s) => [
    s.startCall({ turn: 1, vendorId: "b v1", fn: "run", input: "a new program" }),
    s.startCall({ turn: 2, parent: 1, fn: "read", input: "a new function" })
  ],
  endCall: (s) => [s.endCall(1, { status: "done", output: "by A" }), s.endCall(2, { status: "cut", output: "by A", shown: 1 })],
  setCallPgid: (s) => [s.setCallPgid(4, 4242), s.setCallPgid(5, 4343)],
  // A's running functions (2, 5); a program (1); a call that waits (3); a
  // number that only the other chats have (8).
  pendCall: (s) => [
    s.pendCall(2, (n) => `A waits as approval ${n}`),
    s.pendCall(5, (n) => `A waits as approval ${n}`),
    s.pendCall(1, (n) => `a program ${n}`),
    s.pendCall(3, (n) => `again ${n}`),
    s.pendCall(8, (n) => `not A's ${n}`)
  ],
  // A's approvals: 1 pending, 2 no and not told; the other chats have rows
  // of these numbers in these states, and rows that A has not (3 yes, 4
  // running, 5 done).
  answerApproval: (s) => [
    s.answerApproval(1, { yes: true, who: "A's person", text: "yes by A" }),
    s.answerApproval(1, { yes: false, who: "A's person" }),
    s.answerApproval(2, { yes: true, who: "A's person" }),
    s.answerApproval(3, { yes: true, who: "A's person" })
  ],
  expireApprovals: (s) => [
    s.expireApprovals(),
    Effect.andThen(TestClock.setTime(WAIT), s.expireApprovals()),
    Effect.andThen(TestClock.setTime(WAIT + 1), s.expireApprovals()),
    s.expireApprovals()
  ],
  startApproval: (s) => [
    s.startApproval(1),
    s.startApproval(2),
    Effect.andThen(s.answerApproval(1, { yes: true, who: "A's person" }), s.startApproval(1)),
    s.startApproval(1),
    s.startApproval(3)
  ],
  endApproval: (s) => [
    s.endApproval(1, { status: "done", output: "by A" }),
    Effect.gen(function*() {
      yield* s.answerApproval(1, { yes: true, who: "A's person" })
      yield* s.startApproval(1)
      return yield* s.endApproval(1, { status: "failed", output: "by A" })
    }),
    s.endApproval(1, { status: "done", output: "again" }),
    s.endApproval(4, { status: "done", output: "by A" })
  ],
  cutApprovals: (s) => [
    s.cutApprovals("by A"),
    Effect.gen(function*() {
      yield* s.answerApproval(1, { yes: true, who: "A's person" })
      yield* s.startApproval(1)
      return yield* s.cutApprovals("by A")
    })
  ],
  // A has 3 active wake-ups, each other chat 3 to 6: after the two makes, a
  // limit of 6 makes A's sixth row only if no other chat's rows are
  // counted, and the next make is full.
  makeWake: (s) => [
    s.makeWake({ text: "a new reminder", at: 5, zone: "UTC", first: 5 }, 20),
    s.makeWake({ text: "a new routine", cron: "0 8 * * *", zone: "Asia/Tokyo", first: 9, turn: 2, call: 4 }, 20),
    s.makeWake({ text: "the sixth", at: 6, zone: "UTC", first: 6 }, 6),
    s.makeWake({ text: "a seventh", at: 6, zone: "UTC", first: 6 }, 6),
    s.makeWake({ text: "", at: 6, zone: "UTC", first: 6 }, 20),
    s.makeWake({ text: "a call of A's turn 1 in turn 2", at: 6, zone: "UTC", first: 6, turn: 2, call: 1 }, 20)
  ],
  // A's wake-ups: 1, a reminder due at 60,000; 2, a routine whose fire of
  // 120,000 waits (missed 2); 3, a reminder that fired and stopped. The
  // other chats have rows of these numbers, and more, in other states.
  pendWake: (s) => [
    s.pendWake(1, { pending: 60_000, missed: 0, due: null }),
    s.pendWake(1, { pending: 60_000, missed: 0, due: null }),
    s.pendWake(2, { pending: 180_000, missed: 1001, due: 240_000 }),
    s.pendWake(3, { pending: 600_000, missed: 0, due: null }),
    s.pendWake(9, { pending: 600_000, missed: 0, due: null })
  ],
  // A's 2 waits at 120,000 (missed 2); 1 waits for none; 3 fired and
  // stopped; A has no 9.
  "commit of an offer that fires a wake-up": (s) => [
    offer(s, 2, { pending: 120_000, missed: 2 }),
    offer(s, 2, { pending: 120_000, missed: 2 }),
    offer(s, 1, { pending: 60_000, missed: 0 }),
    Effect.andThen(s.pendWake(1, { pending: 60_000, missed: 0, due: null }), offer(s, 1, { pending: 60_000, missed: 0 })),
    offer(s, 3, { pending: 7, missed: 0 }),
    offer(s, 9, { pending: 7, missed: 0 })
  ],
  // A's 3 fired in turn 3, its end not counted; 1 never fired; A's routine
  // 2 fires twice, each turn failed, and stops at the second; the other
  // chats have rows of these numbers in other states (B's second, of A's
  // numbers, in the same).
  settleWake: (s) => [
    s.settleWake(3, 2, "failed"),
    s.settleWake(3, 3, "failed"),
    s.settleWake(3, 3, "done"),
    s.settleWake(1, 1, "done"),
    s.settleWake(9, 3, "failed"),
    Effect.gen(function*() {
      const fires = []
      for (const [slot, missed] of [[120_000, 2], [180_000, 0]] as const) {
        if (slot !== 120_000) yield* s.pendWake(2, { pending: slot, missed, due: slot + 60_000 })
        const turn = (yield* s.commit(change({
          messages: [{ kind: "wake", text: `a fire of ${slot}` }],
          event: { _tag: "offered", turn: { head: "{}", steps: 20, tokens: 2_000_000 }, write: { _tag: "fireWake", wake: 2, read: { pending: slot, missed } } }
        }))).turn!.id
        yield* endTurn(s, turn, "failed", "a failed wake turn")
        fires.push(yield* s.settleWake(2, turn, "failed"))
      }
      return fires
    })
  ],
  // A's 1 and 2 are active, 3 fired, 4 was stopped by `unwake`.
  stopWake: (s) => [
    s.stopWake(1, "person", 2),
    s.stopWake(1, "person"),
    s.stopWake(1, "person"),
    s.stopWake(2, "unwake", 2),
    s.stopWake(3, "person"),
    s.stopWake(4, "unwake", 3),
    s.stopWake(9, "person"),
    s.stopWake(2, "unwake", 99)
  ],
  setWakeups: (s) => [s.setWakeups(false), s.setWakeups(false), s.setWakeups(true), s.setWakeups(true), s.setWakeups(false)],
  // A's approvals: 1 pending, 2 no and not told; the other chats have rows
  // of A's numbers, and 3 and 5, in other states.
  "commit of a note that tells an approval": (s) => [
    tellApproval(s, 2),
    tellApproval(s, 2),
    tellApproval(s, 1),
    tellApproval(s, 3),
    tellApproval(s, 5)
  ],
  addDiagnostics: (s) => [s.addDiagnostics([{ level: "warn", source: "a", text: "a new line", created: 1 }, { level: "error", source: "a", text: "another", created: 2 }])],
  dropDiagnostics: (s) => [s.dropDiagnostics(Number.MAX_SAFE_INTEGER)]
}

// An offer's commit of a fire of the wake-up `wake`, of the slot `read`:
// its page, a new turn and its `start`, and the fire.
const offer = (s: StoreService, wake: number, read: { readonly pending: number; readonly missed: number }) =>
  s.commit(change({
    messages: [{ kind: "wake", text: `a fire of ${wake}` }],
    event: { _tag: "offered", turn: { head: "{}" }, write: { _tag: "fireWake", wake, read } }
  }))

// Runs the calls of `member` on A's store in `file`, each to its end: its
// answers, and A's rows after the scope has closed.
const written = async (file: string, a: string, member: string) => {
  const answers = await run(file, Effect.gen(function*() {
    const store = yield* (yield* Chats).store(TENANT_A, a, A.launch)
    return (yield* Effect.forEach(WRITES[member]!(store), Effect.exit)).map((exit) => answer(exit, a))
  }))
  return { answers, rows: await ofA(file, a) }
}

// Leaves A's last launch open in `file`, as a crash does: its process
// (`DEAD_PID`, on A's host) no longer runs.
const abandon = async (file: string, a: string) =>
  h.write(file, "update everchat_launch set ended = null, why = null, pid = ? where chat = ? and n = ?", [DEAD_PID, await chatId(file, a), A.launches])

// A's store opened on `file` after `abandon`: its launch and launches, and
// A's rows after.
const recovered = async (file: string, a: string) => {
  await abandon(file, a)
  const answers = await run(file, Effect.gen(function*() {
    const store = yield* (yield* Chats).store(TENANT_A, a, A.launch)
    return answer(Exit.succeed({ launch: store.launch, launches: yield* store.launches(10) }), a)
  }))
  return { answers, rows: await ofA(file, a) }
}

// The cases
// ---------

// Registers the cases of the suite, with their building, for the store
// of the harness `harness`.
export const tenantCases = (harness: Harness) => {
  h = harness

  // It does not throw: what fails is kept in `failures`, for a named case.
  // What it builds is this registration's own: it starts with no failure
  // and no file of a registration before it.
  beforeAll(async () => {
    failures.length = 0
    alone = unbuilt("alone")
    both = unbuilt("both")
    try {
      const one = h.newFile()
      alone = { file: one, a: await build(one, A) }
      const two = h.newFile()
      const b = await build(two, B)
      const a2 = await build(two, A2)
      const a = await build(two, A)
      const a3 = await build(two, A3)
      both = { file: two, b, a2, a, a3, b2: await build(two, B2) }
      await liven(two, b, LIVE_PID, B_LIVE)
      await liven(two, a2, LIVE_PID_A2, A2_LIVE)
      await liven(two, a3, LIVE_PID_A3, A3_LIVE)
    } catch (error) {
      failures.push(`the building: ${String(error)}`)
    }
  })

  // Reads
  // -----

  for (const member of Object.keys(READS) as Array<keyof Reading>) {
    test.skipIf(member === "version" && !h.has.version)(`reads: ${member} on A's store gives the same answer with B's rows there as on a file of A alone`, async () => {
      const one = await answers(await h.copy(alone.file), alone.a, member)
      const two = await answers(await h.copy(both.file), both.a, member)
      expect(two).toEqual(one)
      // None of the text of the other chats, nor their UUIDs, is in it.
      expect(two).not.toContain(both.b)
      expect(two).not.toContain(both.a2)
      expect(two).not.toContain(both.a3)
      expect(two).not.toContain(both.b2)
      expect(two).not.toMatch(/"[bcde] [a-z]|\{\\"[bcde]\\"|model-[bcde]|host-[bcde]|tag-[bcde]|"\/[bcde]"|[bcde] goal|[bcde] draft/)
    })
  }

  // A row number of B
  // -----------------

  for (const [other, uuid] of Object.entries(OTHERS)) {
    for (const [name, { run: call, want }] of Object.entries(ROWS)) {
      test(`a row number of ${other}: ${name} on A's store ${want === "fails" ? "fails and writes nothing" : "finds nothing"}, and the other chats' rows stay as they were`, async () => {
        const file = await h.copy(both.file)
        const b = await onlyOf(file, uuid())
        const before = await notA(file, both.a)
        // A's rows but its launches, which the opening of its store changes.
        const mine = async () => ({ ...await ofA(file, both.a), everchat_launch: null })
        const own = await mine()
        const exit = await run(file, Effect.gen(function*() {
          const store = yield* (yield* Chats).store(TENANT_A, both.a, A.launch)
          return yield* Effect.exit(call(store, b))
        }))
        if (want === "fails") {
          expect(Exit.isFailure(exit)).toBe(true)
          expect(await mine()).toEqual(own)
        } else expect(Exit.isSuccess(exit) && nothing(exit.value)).toBe(true)
        expect(await notA(file, both.a)).toEqual(before)
      })
    }
  }

  // Writes
  // ------

  for (const member of Object.keys(WRITES)) {
    test(`writes: ${member} on A's store gives the answers and A's rows of a file of A alone, and leaves every row that is not A's as it was`, async () => {
      const file = await h.copy(both.file)
      const before = await notA(file, both.a)
      const two = await written(file, both.a, member)
      expect(await notA(file, both.a)).toEqual(before)
      // The live launches of B and of A's other chats are still live.
      expect(await live(file)).toEqual(LIVE())
      const one = await written(await h.copy(alone.file), alone.a, member)
      expect(two).toEqual(one)
    })
  }

  // The expiry at an answer, which the sweep above does not reach: its calls
  // run before `WAIT`. A's approval 1 and B's approval 1 both wait (the fill
  // made them at the clock's start); past `WAIT`, an answer to A's expires
  // A's row only.
  test("writes: answerApproval past WAIT expires A's approval and leaves B's approval of the same number waiting, and every row that is not A's as it was", async () => {
    const file = await h.copy(both.file)
    const status = async (chat: string) => await h.rows<{ status: string }>(file, `select status from everchat_approval where chat = ${await chatId(file, chat)} and n = 1`)
    expect([await status(both.a), await status(both.b)]).toEqual([[{ status: "pending" }], [{ status: "pending" }]])
    const before = await notA(file, both.a)
    const answered = await run(file, Effect.gen(function*() {
      const store = yield* (yield* Chats).store(TENANT_A, both.a, A.launch)
      yield* TestClock.setTime(WAIT + 1)
      return (yield* store.answerApproval(1, { yes: true, who: "A's person" }))._tag
    }))
    expect(answered).toBe("expired")
    expect([await status(both.a), await status(both.b)]).toEqual([[{ status: "expired" }], [{ status: "pending" }]])
    expect(await notA(file, both.a)).toEqual(before)
    expect(await live(file)).toEqual(LIVE())
  })

  // Launches
  // --------

  test("launches: A's store opens while a launch of B, one of A's second chat and one of its third, with the same number, are live on A's host, and leaves them live", async () => {
    const file = await h.copy(both.file)
    const before = await notA(file, both.a)
    expect(await live(file)).toEqual(LIVE())
    const launch = await run(file, Effect.gen(function*() {
      const store = yield* (yield* Chats).store(TENANT_A, both.a, A.launch)
      return store.launch.id
    }))
    // The same number as the live launches.
    expect([launch, launch, launch]).toEqual([B_LIVE, A2_LIVE, A3_LIVE])
    expect(await live(file)).toEqual(LIVE())
    expect(await notA(file, both.a)).toEqual(before)
    // A's launch ended with its scope.
    expect(await h.rows(file, `select why from everchat_launch where chat = ${await chatId(file, both.a)} and n = ${launch}`)).toEqual([{ why: "exit" }])
  })

  test("launches: a launch of A that a crash left is closed as a crash, and only it; the launches of B and of A's other chats with its number stay as they were", async () => {
    const file = await h.copy(both.file)
    // B and A's second and third chats each have a launch with the number of
    // A's abandoned one.
    for (const other of [both.b, both.a2, both.a3]) {
      expect(await h.rows(file, `select n from everchat_launch where chat = ${await chatId(file, other)} and n = ${A.launches}`)).toHaveLength(1)
    }
    await abandon(file, both.a)
    const before = await notA(file, both.a)
    const two = await recovered(file, both.a)
    expect(await notA(file, both.a)).toEqual(before)
    expect(await h.rows(file, `select n, why from everchat_launch where chat = ${await chatId(file, both.a)} order by n`)).toEqual([
      { n: 1, why: "exit" },
      { n: 2, why: "crash" },
      { n: 3, why: "exit" }
    ])
    expect(await live(file)).toEqual(LIVE())
    const one = await recovered(await h.copy(alone.file), alone.a)
    expect(two).toEqual(one)
  })

  // No member is left out
  // ---------------------

  test("no member is left out: each member of the store and of the reads, taken at run time, has a case here", async () => {
    const file = await h.copy(both.file)
    const members = await run(file, Effect.gen(function*() {
      const chats = yield* Chats
      const store = yield* chats.store(TENANT_A, both.a, A.launch)
      const reads = yield* chats.reads(TENANT_A, both.a)
      return { store: Object.keys(store).sort(), reads: Object.keys(reads).sort(), chats: Object.keys(chats).sort() }
    }))
    const cased = new Set([...Object.keys(READS), ...Object.keys(WRITES)])
    expect(members.store.filter((member) => !cased.has(member))).toEqual([])
    expect(members.reads.filter((member) => !(member in READS))).toEqual([])
    // Each member of the reads is a member of the store.
    expect(members.reads.filter((member) => !members.store.includes(member))).toEqual([])
    // The members that take a row's number: each case names a member.
    expect(Object.values(ROWS).map((row) => row.member).filter((member) => !members.store.includes(member))).toEqual([])
    // The tag's members: `make` builds the file, `store` and `reads` have
    // the test of the tag (below), and each case above. `running` reads
    // every tenant by its meaning (the host's start), and its answer names
    // each chat's tenant: its cases are the store's (store2.ts).
    expect(members.chats).toEqual(["make", "reads", "running", "store"])
  })

  // The file
  // --------

  test("the file: the building of both files wrote every row it was asked to", () => {
    expect(failures).toEqual([])
  })

  test("the file: each chat's events, written through the store, run from 1 to their count with no gap, and its seq is that count", async () => {
    const sides: ReadonlyArray<readonly [string, string, Side]> = [
      [alone.file, alone.a, A],
      [both.file, both.b, B],
      [both.file, both.a2, A2],
      [both.file, both.a, A],
      [both.file, both.a3, A3],
      [both.file, both.b2, B2]
    ]
    for (const [file, chat, side] of sides) {
      const id = await chatId(file, chat)
      const count = eventsOf(side)
      const events = (await h.rows<{ n: number }>(file, `select n from everchat_event where chat = ${id} order by n`)).map((row) => row.n)
      const [seq] = await h.rows<{ seq: number }>(file, `select seq from everchat_chat where id = ${id}`)
      expect({ chat: side.tag, events, seq: seq?.seq }).toEqual({ chat: side.tag, events: range(1, count), seq: count })
    }
  })

  test("the file: B and A's third chat have more rows than A in every table of a chat; A's second chat and B's second have rows in each; each chat's seq is its own; the launches of B and of A's other chats are live", async () => {
    const a = await chatId(both.file, both.a)
    const b = await chatId(both.file, both.b)
    const a2 = await chatId(both.file, both.a2)
    const a3 = await chatId(both.file, both.a3)
    const b2 = await chatId(both.file, both.b2)
    // Five chats: A's second made after B's and before A's, A's third after
    // A's, B's second after A's third.
    expect(await h.rows(both.file, "select id, lower(hex(tenant)) as tenant from everchat_chat order by id")).toEqual([
      { id: b, tenant: TENANT_B.replaceAll("-", "") },
      { id: a2, tenant: TENANT_A.replaceAll("-", "") },
      { id: a, tenant: TENANT_A.replaceAll("-", "") },
      { id: a3, tenant: TENANT_A.replaceAll("-", "") },
      { id: b2, tenant: TENANT_B.replaceAll("-", "") }
    ])
    expect(b < a2 && a2 < a && a < a3 && a3 < b2).toBe(true)
    // A's third chat's seq is no other chat's: a write of A's seq to it shows.
    const seqs = await h.rows<{ id: number; seq: number }>(both.file, "select id, seq from everchat_chat")
    expect(seqs.filter((row) => row.id !== a3 && row.seq === seqs.find((other) => other.id === a3)!.seq)).toEqual([])
    for (const table of shape.ofChat) {
      for (const [tag, id] of [["c", a2], ["e", a3], ["d", b2]] as const) {
        expect({ table, tag, some: (await h.rows<{ n: number }>(both.file, `select count(*) as n from ${table} where chat = ${id}`))[0]!.n > 0 }).toEqual({ table, tag, some: true })
      }
    }
    expect(await h.rows(both.file, `select n, pid, host, ended from everchat_launch where chat = ${b} and ended is null`)).toEqual([
      { n: B_LIVE, pid: LIVE_PID, host: A.launch.host, ended: null }
    ])
    expect(await h.rows(both.file, `select n, pid, host, ended from everchat_launch where chat = ${a2} and ended is null`)).toEqual([
      { n: A2_LIVE, pid: LIVE_PID_A2, host: A.launch.host, ended: null }
    ])
    expect(await h.rows(both.file, `select n, pid, host, ended from everchat_launch where chat = ${a3} and ended is null`)).toEqual([
      { n: A3_LIVE, pid: LIVE_PID_A3, host: A.launch.host, ended: null }
    ])
    expect(await live(both.file)).toEqual(LIVE())
    expect(shape.ofChat.length).toBeGreaterThan(10)
    for (const table of shape.ofChat) {
      const [counts] = await h.rows<{ a: number; b: number; a3: number }>(
        both.file,
        `select sum(chat = ${a}) as a, sum(chat = ${b}) as b, sum(chat = ${a3}) as a3 from ${table}`
      )
      expect({ table, more: counts!.b > counts!.a, past: counts!.a3 > counts!.a, some: counts!.a > 0 }).toEqual({ table, more: true, past: true, some: true })
    }
    // The file of A alone has A's rows and no other chat.
    expect(await h.rows(alone.file, "select count(*) as n from everchat_chat")).toEqual([{ n: 1 }])
  })

  // The tag
  // -------

  test("the tag: tenant A with the UUID of B's chat gets NoChat, as for a UUID that no chat has, and B's rows stay as they were", async () => {
    const file = await h.copy(both.file)
    const before = await notA(file, both.a)
    const launches = await h.rows(file, "select chat, n, ended, why from everchat_launch order by chat, n")
    const failures = await run(file, Effect.gen(function*() {
      const chats = yield* Chats
      const none = crypto.randomUUID()
      return {
        theirs: [yield* Effect.flip(chats.store(TENANT_A, both.b, A.launch)), yield* Effect.flip(chats.reads(TENANT_A, both.b))],
        none: [yield* Effect.flip(chats.store(TENANT_A, none, A.launch)), yield* Effect.flip(chats.reads(TENANT_A, none))]
      }
    }))
    const seen = (error: unknown) => ({
      isNoChat: error instanceof NoChat,
      keys: Object.keys(error as object),
      json: JSON.stringify(error),
      text: String(error)
    })
    for (const error of [...failures.theirs, ...failures.none]) {
      expect(seen(error)).toEqual({
        isNoChat: true,
        keys: ["_tag"],
        json: "{\"_tag\":\"NoChat\"}",
        text: "NoChat: This tenant has no chat with this UUID."
      })
    }
    expect(failures.theirs.map(seen)).toEqual(failures.none.map(seen))
    expect(await notA(file, both.a)).toEqual(before)
    // No launch was taken, of either chat.
    expect(await h.rows(file, "select chat, n, ended, why from everchat_launch order by chat, n")).toEqual(launches)
  })

  test("the tag: tenant A with the UUID of its second chat gets that chat and not the first, by the store and by the reads", async () => {
    const file = await h.copy(both.file)
    const got = await run(file, Effect.gen(function*() {
      const chats = yield* Chats
      const store = yield* chats.store(TENANT_A, both.a2, A2.launch)
      const reads = yield* chats.reads(TENANT_A, both.a2)
      const one = yield* chats.reads(TENANT_A, both.a)
      return {
        store: { chat: yield* store.chat, messages: (yield* store.messages(0, 100)).map((message) => message.text), launch: store.launch.id },
        reads: { chat: yield* reads.chat, messages: (yield* reads.messages(0, 100)).map((message) => message.text) },
        first: (yield* one.chat).uuid
      }
    }))
    for (const side of [got.store, got.reads]) {
      expect(side.chat).toMatchObject({ uuid: both.a2, goal: "c goal", draft: "c draft", pick: A2.pick })
      // Its turns' messages, its last turn's reply, and the two pages of its
      // wake-up's fire.
      expect(side.messages).toHaveLength(messagesBefore(A2, A2.k + 1) + 3)
      expect(side.messages.every((text) => text.startsWith("c "))).toBe(true)
    }
    expect(got.store.launch).toBe(A2.launches + 1)
    expect(got.first).toBe(both.a)
    expect(got.first).not.toBe(both.a2)
  })
}
