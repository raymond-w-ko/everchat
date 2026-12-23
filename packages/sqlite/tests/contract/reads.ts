// The store's cases of the reads (packages/sqlite/AGENTS.md, "The
// contract's suites"): what the reads of a chat give with no launch, while
// a launch writes and after it, each member that the store has too
// answering the same on the store and on the reads. `readsCases(h)`
// registers its cases for the store of the harness `h`; SQLite's
// store.test.ts runs it after `storeCases2` with the same harness (the
// helpers of part 1 that these cases use, `withClock`, `launches`,
// `switchBySql` and `settleBySql`, read the harness that `storeCases1`
// set), and keeps the cases that need the reads' layer itself (no file,
// another version, a connection that cannot write). The reads come from
// the harness's `withReads`.

import { expect, test } from "bun:test"
import { Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { Reads, type Reading, Store, type Turn, type Wake, type WakeOf } from "@everchat/core/store"
import { change, type Harness, PICK } from "./harness.ts"
import {
  CEILING_WHY,
  calls,
  fire,
  fireSlot,
  functions,
  H,
  launches,
  made,
  REMINDER,
  ROUTINE,
  settleBySql,
  switchBySql,
  T0,
  unsettledOf,
  wakeOf,
  withClock
} from "./store1.ts"
import { keyedSay, story } from "./store2.ts"
import { addUsage, append, endTurn, putNodes, startTurn } from "./writes.ts"

export const readsCases = (h: Harness) => {
  // The reads, with no launch and beside one
  // -----------------------------------------

  test("the reads take no launch, also while a launch has the file, and they see what it wrote", async () => {
    const file = h.newFile()
    await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* append(store, [{ kind: "user", text: "one" }])
      const seen = yield* Effect.promise(() => h.withReads(file, Effect.gen(function*() {
        const reads = yield* Reads
        return { count: yield* reads.count, texts: (yield* reads.messages(0, 9)).map((message) => message.text), pick: (yield* reads.chat).pick, launches: yield* reads.launches(9) }
      })))
      expect(seen.count).toBe(1)
      expect(seen.texts).toEqual(["one"])
      expect(seen.pick).toEqual(PICK)
      // The one launch is the store's, and it still runs.
      expect(seen.launches.map((one) => [one.id, one.pid, one.ended, one.why])).toEqual([[1, process.pid, null, null]])
      // The launch writes on, with the reads' connection closed or open.
      yield* append(store, [{ kind: "user", text: "two" }])
    }))
    expect(await launches(file)).toEqual([{ id: 1, pid: process.pid, ended: 1, why: "exit" }])
    // With no launch at all, the reads still work, and they leave the launches as they are.
    expect(await h.withReads(file, Reads.use((reads) => reads.count))).toBe(2)
    expect(await launches(file)).toEqual([{ id: 1, pid: process.pid, ended: 1, why: "exit" }])
  })

  test("a snapshot is one state of the database: a message and its event that the launch commits between the snapshot's reads show in none of them (its seq, its count and its messages agree), and in the next snapshot", async () => {
    const file = h.newFile()
    const said = (text: string) => change({ messages: [{ kind: "user", text }], event: { _tag: "accepted", turn: null } })
    await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* store.commit(said("one"))
      const seen = yield* Effect.promise(() => h.withReads(file, Effect.gen(function*() {
        const reads = yield* Reads
        // The snapshot's reads, as the host's cut of a snapshot makes them,
        // with `between` after the first.
        const read = (between: Effect.Effect<unknown>) =>
          reads.snapshot(Effect.gen(function*() {
            const seq = (yield* reads.chat).seq
            yield* between
            const count = yield* reads.count
            const texts = (yield* reads.messages(0, 9)).map((message) => message.text)
            return { seq, count, texts }
          }))
        // The launch commits while the snapshot is open: the reader does not block it.
        const inside = yield* read(Effect.promise(() => Effect.runPromise(store.commit(said("two")))))
        return { inside, next: yield* read(Effect.void) }
      })))
      expect(seen).toEqual({ inside: { seq: 1, count: 1, texts: ["one"] }, next: { seq: 2, count: 2, texts: ["one", "two"] } })
    }))
  })

  test.skipIf(!h.has.version)("the version changes with a write of another connection, and only then", async () => {
    const file = h.newFile()
    await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* append(store, [{ kind: "user", text: "one" }])
      const seen = yield* Effect.promise(() => h.withReads(file, Effect.gen(function*() {
        const reads = yield* Reads
        const first = yield* reads.version
        const still = yield* reads.version
        yield* Effect.promise(() => Effect.runPromise(append(store, [{ kind: "user", text: "two" }])))
        return { first, still, later: yield* reads.version }
      })))
      expect(seen.still).toBe(seen.first)
      expect(seen.later).not.toBe(seen.first)
    }))
  })

  test("the tree by level, the turns, the calls, the usage and the launches are read as they were written", async () => {
    const file = h.newFile()
    await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* append(store, Array.from({ length: 5 }, (_, k) => ({ kind: "user" as const, text: "m" + k })))
      yield* putNodes(store, [{ l: 0, i: 0, text: "a" }, { l: 0, i: 1, text: "b" }, { l: 0, i: 3, text: "d" }, { l: 1, i: 0, text: "ab" }, { l: 2, i: 0, text: "abcd" }])
      const first = yield* startTurn(store, { head: "{}", firstMsg: 0 })
      expect([first.ended, first.why]).toEqual([null, null])
      const program = yield* store.startCall({ turn: first.id, vendorId: "call_1", fn: "run", input: "return 1" })
      const inner = yield* store.startCall({ turn: first.id, parent: program, fn: "shell", input: "[\"ls\"]" })
      yield* store.endCall(inner, { status: "done", output: "a\nb" })
      yield* store.endCall(program, { status: "done", output: "a long result", shown: 6 })
      yield* store.addTurnItem(first.id, "user", "{}")
      yield* endTurn(store, first.id, "failed", "it broke")
      // The second turn takes the chat's pick, which a pick of its own
      // replaced: no event writes a pick, so plain SQL does.
      yield* Effect.promise(() => h.write(file, "insert into everchat_pick (vendor, model, effort, speed, created) values (?, 'other', ?, ?, 0)", [PICK.vendor, PICK.effort, PICK.speed]))
      yield* Effect.promise(() => h.write(file, "update everchat_chat set pick = (select id from everchat_pick where model = 'other') where id = 1"))
      const second = yield* startTurn(store, { head: "{}", firstMsg: 3 })
      yield* addUsage(store, { served: "turn", turn: first.id, pick: PICK, request: "req_1", input: 10, cacheRead: 20, cacheWrite: 30, output: 4, expected: 25 })
      yield* addUsage(store, { served: "turn", turn: second.id, pick: PICK, input: 1, cacheRead: 2, cacheWrite: 3, output: 4 })
      yield* addUsage(store, { served: "compaction", node: [1, 0], pick: PICK, input: 100, cacheRead: 0, cacheWrite: 0, output: 9, micros: 7 })
      // Two more nodes that share a level or a number with that one.
      yield* addUsage(store, { served: "compaction", node: [1, 5], pick: PICK, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })
      yield* addUsage(store, { served: "compaction", node: [2, 0], pick: PICK, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })
    }))
    await h.withReads(file, Effect.gen(function*() {
      const reads = yield* Reads
      expect(yield* reads.levels).toEqual([{ l: 0, built: 3 }, { l: 1, built: 1 }, { l: 2, built: 1 }])
      expect((yield* reads.nodesIn(0, 0, 4)).map((node) => [node.i, node.text])).toEqual([[0, "a"], [1, "b"], [3, "d"]])
      expect((yield* reads.nodesIn(0, 1, 3)).map((node) => node.i)).toEqual([1])
      expect(yield* reads.nodesIn(3, 0, 9)).toEqual([])
      // Turns, newest first.
      const turns = yield* reads.turns(null, 10)
      expect(turns.map((turn) => [turn.id, turn.status, turn.why, turn.ended !== null, turn.pick.model, turn.firstMsg])).toEqual([[2, "running", null, false, "other", 3], [1, "failed", "it broke", true, PICK.model, 0]])
      expect((yield* reads.turns(2, 10)).map((turn) => turn.id)).toEqual([1])
      expect((yield* reads.turns(null, 1)).map((turn) => turn.id)).toEqual([2])
      expect(Option.getOrNull(yield* reads.turn(1))?.why).toBe("it broke")
      expect(Option.isNone(yield* reads.turn(3))).toBe(true)
      expect((yield* reads.turnItems(1)).map((one) => [one.n, one.kind, one.body, one.created > 0])).toEqual([[0, "user", "{}", true]])
      // A call has its sizes and its times.
      const calls = yield* reads.calls(1)
      expect(calls.map((call) => [call.fn, call.status, call.size, call.shown, call.created > 0, call.ended !== null])).toEqual([["run", "done", 13, 6, true, true], ["shell", "done", 3, 3, true, true]])
      // The usage, newest first, and by turn or node.
      const usage = (yield* reads.usage()).slice(2)
      expect(usage.map((one) => [one.id, one.served, one.turn, one.node, one.input, one.cacheRead, one.cacheWrite, one.output, one.expected, one.micros, one.request])).toEqual([
        [3, "compaction", null, [1, 0], 100, 0, 0, 9, null, 7, null],
        [2, "turn", 2, null, 1, 2, 3, 4, null, null, null],
        [1, "turn", 1, null, 10, 20, 30, 4, 25, null, "req_1"]
      ])
      expect(usage[0]!.pick).toEqual(PICK)
      expect((yield* reads.usage({ turn: 1 })).map((one) => one.id)).toEqual([1])
      expect((yield* reads.usage({ node: [1, 0] })).map((one) => one.id)).toEqual([3])
      expect((yield* reads.usage()).map((one) => one.id)).toEqual([5, 4, 3, 2, 1])
      expect((yield* reads.usage({ node: [0, 1] })).length).toBe(0)
      expect((yield* reads.usage({ before: 3, limit: 1 })).map((one) => one.id)).toEqual([2])
      // From a number on, oldest first: pages that go on from their last
      // number hold each row one time.
      const all = yield* reads.usageAfter(0, 1000)
      expect(all).toEqual((yield* reads.usage()).toReversed())
      expect(all.map((one) => one.id)).toEqual([1, 2, 3, 4, 5])
      const paged: Array<number> = []
      for (let page = yield* reads.usageAfter(0, 2); page.length > 0; page = yield* reads.usageAfter(paged.at(-1)!, 2)) paged.push(...page.map((one) => one.id))
      expect(paged).toEqual([1, 2, 3, 4, 5])
      expect(yield* reads.usageAfter(5, 1)).toEqual([])
      for (const [after, limit] of [[-1, 1], [0.5, 1], [0, 0], [0, 1001]] as const) {
        expect(Exit.hasDies(yield* Effect.exit(reads.usageAfter(after, limit)))).toBe(true)
      }
      expect(yield* reads.usageTotals).toEqual([
        { served: "compaction", requests: 3, input: 102, cacheRead: 0, cacheWrite: 0, output: 11 },
        { served: "turn", requests: 2, input: 11, cacheRead: 22, cacheWrite: 33, output: 8 }
      ])
      expect((yield* reads.launches(5)).map((one) => [one.id, one.host, one.cwd, one.version, one.why])).toEqual([[1, "test-host", "/work", "0.0.0-test", "exit"]])
    }))
  })

  // Approvals
  // ---------

  test("the approvals are read by id, by call, by state and by program, in the order of their ids, on the store and on the reads", async () => {
    const file = h.newFile()
    const ids = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const ids = yield* calls(store)
      yield* store.pendCall(ids.late, (n) => `waits ${n}`)
      yield* store.pendCall(ids.again, (n) => `waits ${n}`)
      yield* store.pendCall(ids.send, (n) => `waits ${n}`)
      return ids
    }))
    // The first approval is answered no, as the next bead's member will.
    await h.write(file, "update everchat_approval set status = 'no', who = 'the person', answered = 9, updated = 9 where chat = 1 and n = 1")
    const read = (reads: Reading) =>
      Effect.gen(function*() {
        const id = (rows: ReadonlyArray<{ readonly id: number }>) => rows.map((row) => row.id)
        return {
          one: Option.map(yield* reads.approval(1), (row) => [row.id, row.call, row.status, row.who, row.answered]),
          none: Option.isNone(yield* reads.approval(4)),
          byCall: yield* Effect.forEach([ids.send, ids.again, ids.late, ids.read, ids.program], (call) =>
            Effect.map(reads.approvalOf(call), (row) => Option.getOrNull(Option.map(row, (row) => row.id)))),
          all: id(yield* reads.approvals()),
          pending: id(yield* reads.approvals(["pending"])),
          no: id(yield* reads.approvals(["no"])),
          both: id(yield* reads.approvals(["no", "pending"])),
          nothing: id(yield* reads.approvals([])),
          done: id(yield* reads.approvals(["done"])),
          program: id(yield* reads.approvalsOf(ids.program)),
          other: id(yield* reads.approvalsOf(ids.other)),
          function: id(yield* reads.approvalsOf(ids.send))
        }
      })
    const fromStore = await h.withStore(file, Store.use(read))
    const fromReads = await h.withReads(file, Reads.use(read))
    expect(fromReads).toEqual(fromStore)
    expect(fromStore).toEqual({
      one: Option.some([1, ids.late, "no", "the person", 9]),
      none: true,
      byCall: [3, 2, 1, null, null],
      all: [1, 2, 3],
      pending: [2, 3],
      no: [1],
      both: [1, 2, 3],
      nothing: [],
      done: [],
      program: [2, 3],
      other: [1],
      function: []
    })
  })

  // Wake-ups
  // --------

  test("wakes: the rows in the order of their ids; active: true, those not stopped; active: false, those stopped; on the store and on the reads", async () => {
    const file = h.newFile()
    await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      for (const text of ["one", "two", "three", "four"]) yield* store.makeWake({ ...REMINDER, text }, 20)
    }))
    await h.write(file, "update everchat_wake set stopped = 9, why = 'person', due = null, updated = 9 where chat = 1 and n in (2, 3)")
    const read = (reads: Reading) =>
      Effect.gen(function*() {
        const of = (wakes: ReadonlyArray<Wake>) => wakes.map((wake) => [wake.id, wake.text, wake.stopped, wake.why])
        return {
          all: of(yield* reads.wakes()),
          none: of(yield* reads.wakes({})),
          active: of(yield* reads.wakes({ active: true })),
          stopped: of(yield* reads.wakes({ active: false }))
        }
      })
    const fromStore = await h.withStore(file, Store.use(read))
    const fromReads = await h.withReads(file, Reads.use(read))
    expect(fromReads).toEqual(fromStore)
    expect(fromStore).toEqual({
      all: [[1, "one", null, null], [2, "two", 9, "person"], [3, "three", 9, "person"], [4, "four", null, null]],
      none: [[1, "one", null, null], [2, "two", 9, "person"], [3, "three", 9, "person"], [4, "four", null, null]],
      active: [[1, "one", null, null], [4, "four", null, null]],
      stopped: [[2, "two", 9, "person"], [3, "three", 9, "person"]]
    })
  })

  // The fire's members (docs/wakeups.md, section 3)
  // ------------------------------------------------

  test("dueWakes: the active rows whose due is at or before now, in the order of due, then of n; a stopped row, a row with no due and a row due later are left out; none while the chat's wake-ups are off; the same on the reads", async () => {
    const file = h.newFile()
    await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      yield* store.makeWake({ ...ROUTINE, text: "1", first: T0 + 2 * H }, 20)
      yield* store.makeWake({ ...REMINDER, text: "2", at: T0 + H, first: T0 + H }, 20)
      yield* store.makeWake({ ...ROUTINE, text: "3", first: T0 + H }, 20)
      yield* store.makeWake({ ...REMINDER, text: "4", at: T0, first: T0 }, 20)
      yield* store.makeWake({ ...ROUTINE, text: "5", first: T0 + 3 * H }, 20)
      yield* store.makeWake({ ...ROUTINE, text: "6", first: T0 }, 20)
    }))
    await h.write(file, "update everchat_wake set stopped = 9, why = 'person', due = null, updated = 9 where chat = 1 and n = 4")
    await h.write(file, "update everchat_wake set due = null where chat = 1 and n = 6")
    const ask = (reads: Reading) =>
      Effect.gen(function*() {
        const ids = (wakes: ReadonlyArray<Wake>) => wakes.map((wake) => wake.id)
        return [
          ids(yield* reads.dueWakes(T0 + H - 1)),
          ids(yield* reads.dueWakes(T0 + H)),
          ids(yield* reads.dueWakes(T0 + 2 * H - 1)),
          ids(yield* reads.dueWakes(T0 + 2 * H)),
          ids(yield* reads.dueWakes(Number.MAX_SAFE_INTEGER))
        ]
      })
    const on = [[], [2, 3], [2, 3], [2, 3, 1], [2, 3, 1, 5]]
    expect(await h.withStore(file, Store.use(ask))).toEqual(on)
    expect(await h.withReads(file, Reads.use(ask))).toEqual(on)
    // The rows are whole.
    const due = await h.withStore(file, Store.use((store) => store.dueWakes(T0 + H)))
    const all = await h.withStore(file, Store.use((store) => store.wakes()))
    expect(due).toEqual([all[1]!, all[2]!])
    await switchBySql(file, false)
    expect(await h.withStore(file, Store.use(ask))).toEqual([[], [], [], [], []])
    expect(await h.withReads(file, Reads.use(ask))).toEqual([[], [], [], [], []])
    await switchBySql(file, true)
    expect(await h.withStore(file, Store.use(ask))).toEqual(on)
  })

  test("pendingWake: the least pending, then the least n, of the active rows whose last end is counted; a row with settled = 0 is left out until its end is counted (plain SQL); none while the chat's wake-ups are off, and none with no fire waiting; the same on the reads", async () => {
    const file = h.newFile()
    const ids = (reads: Reading) => Effect.map(reads.pendingWake(), Option.map((wake) => wake.id))
    const got = await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      const answers = []
      for (const text of ["1", "2", "3"]) yield* store.makeWake({ ...ROUTINE, text, first: T0 }, 20)
      answers.push(yield* ids(store))
      yield* store.pendWake(1, { pending: T0 + H, missed: 0, due: T0 + 2 * H })
      yield* store.pendWake(2, { pending: T0, missed: 0, due: T0 + H })
      yield* store.pendWake(3, { pending: T0, missed: 0, due: T0 + H })
      // The oldest fire: 2 and 3 wait at one slot, before 1's; 2 has the least n.
      answers.push(yield* ids(store))
      const whole = { given: yield* store.pendingWake(), row: yield* wakeOf(store, 2) }
      yield* fire(store, 2, { pending: T0, missed: 0 })
      answers.push(yield* ids(store))
      // 3 fires, and waits again at a slot before 1's, with its end not counted.
      yield* fire(store, 3, { pending: T0, missed: 0 })
      yield* store.pendWake(3, { pending: T0 + H / 2, missed: 0, due: T0 + H })
      answers.push(yield* ids(store))
      return { answers, whole }
    }))
    expect(got.answers).toEqual([Option.none(), Option.some(2), Option.some(3), Option.some(1)])
    // The whole row, with the pending and missed that a source hands on.
    expect(got.whole.given).toEqual(Option.some(got.whole.row!))
    expect(got.whole.row).toMatchObject({ pending: T0, missed: 0, settled: true })
    expect(await h.withReads(file, Reads.use(ids))).toEqual(Option.some(1))
    await settleBySql(file, 3, T0)
    expect(await h.withStore(file, Store.use(ids))).toEqual(Option.some(3))
    expect(await h.withReads(file, Reads.use(ids))).toEqual(Option.some(3))
    await switchBySql(file, false)
    expect(await h.withStore(file, Store.use(ids))).toEqual(Option.none())
    expect(await h.withReads(file, Reads.use(ids))).toEqual(Option.none())
  })

  test("fires: the wake messages created at or after since, each counted once at its last page; a page with more = 1 and a message of another kind are not counted; since exactly counts, 1 ms after it does not; the same on the reads", async () => {
    const file = h.newFile()
    await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      yield* TestClock.setTime(T0)
      yield* append(store, [{ kind: "wake", text: "page 1", more: true }, { kind: "wake", text: "page 2" }])
      yield* TestClock.setTime(T0 + 1)
      yield* append(store, [{ kind: "wake", text: "one page" }])
      yield* append(store, [{ kind: "note", text: "a note" }, { kind: "user", text: "a word" }])
      yield* TestClock.setTime(T0 + 2)
      yield* append(store, [{ kind: "late", text: "a late result" }])
    }))
    const ask = (reads: Reading) => Effect.all([reads.fires(0), reads.fires(T0 - 1), reads.fires(T0), reads.fires(T0 + 1), reads.fires(T0 + 2)])
    expect(await h.rows(file, "select k.name as kind, m.more, m.created from everchat_msg m join everchat_kind k on k.id = m.kind order by m.i")).toEqual([
      { kind: "wake", more: 1, created: T0 },
      { kind: "wake", more: 0, created: T0 },
      { kind: "wake", more: 0, created: T0 + 1 },
      { kind: "note", more: 0, created: T0 + 1 },
      { kind: "user", more: 0, created: T0 + 1 },
      { kind: "late", more: 0, created: T0 + 2 }
    ])
    expect(await h.withStore(file, Store.use(ask))).toEqual([2, 2, 2, 1, 0])
    expect(await h.withReads(file, Reads.use(ask))).toEqual([2, 2, 2, 1, 0])
  })

  // The settle, the stops, the switch, the rows of a program (docs/wakeups.md,
  // sections 3 and 7)
  // --------------------------------------------------------------------------

  test("unsettledWakes: the rows whose end is not counted, in the order of their ids, each with its last turn's status and why and its failed count; a settled row and a row that never fired are left out; the switch is not read; the same on the reads", async () => {
    const file = h.newFile()
    await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      yield* TestClock.setTime(T0)
      for (const text of ["one", "two", "three", "four", "five"]) made(yield* store.makeWake({ ...ROUTINE, text }, 20))
      // 1: fired, its turn runs. 2: fired once and failed, settled; fired
      // again, its turn failed. 3: never fired. 4: fired, settled. 5: fired,
      // its turn stopped by the ceiling.
      yield* fireSlot(store, 1, T0)
      yield* store.settleWake(2, yield* fireSlot(store, 2, T0), "failed")
      yield* endTurn(store, yield* fireSlot(store, 2, T0 + H), "failed", "the model failed")
      yield* store.settleWake(4, yield* fireSlot(store, 4, T0), "done")
      yield* endTurn(store, yield* fireSlot(store, 5, T0), "stopped", CEILING_WHY)
      yield* store.setWakeups(false)
    }))
    const read = (reads: Reading) => Effect.map(reads.unsettledWakes(), (rows) => ({ rows: unsettledOf(rows), wakes: rows.map((row) => row.wake) }))
    const fromStore = await h.withStore(file, Store.use((store) => Effect.all({ got: read(store), wakes: store.wakes() })))
    const fromReads = await h.withReads(file, Reads.use(read))
    expect(fromStore.got.rows).toEqual([
      [1, 1, "running", null, 0],
      [2, 3, "failed", "the model failed", 1],
      [5, 5, "stopped", CEILING_WHY, 0]
    ])
    // Each row whole, as `wakes` gives it.
    expect(fromStore.got.wakes).toEqual(fromStore.wakes.filter((wake) => [1, 2, 5].includes(wake.id)))
    expect(fromReads).toEqual(fromStore.got)
  })

  test("setWakeups: off and on, each gives true, sets the chat's wakeups and updated; the same value again gives false and changes nothing, updated too; read by chat on the store and on the reads", async () => {
    const file = h.newFile()
    const got = await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      const read = Effect.map(store.chat, (chat) => [chat.wakeups, chat.updated])
      const fresh = yield* read
      const seen = []
      for (const [at, on] of [[1000, false], [2000, false], [3000, true], [4000, true], [5000, false]] as const) {
        yield* TestClock.setTime(at)
        seen.push([on, yield* store.setWakeups(on), ...(yield* read)])
      }
      return { fresh, seen }
    }))
    expect(got.fresh[0]).toBe(true)
    expect(got.seen).toEqual([
      [false, true, false, 1000],
      [false, false, false, 1000],
      [true, true, true, 3000],
      [true, false, true, 3000],
      [false, true, false, 5000]
    ])
    expect(await h.rows(file, "select wakeups, updated from everchat_chat")).toEqual([{ wakeups: 0, updated: 5000 }])
    expect((await h.withReads(file, Reads.use((reads) => reads.chat))).wakeups).toBe(false)
  })

  test("wakesOf: the rows that a function call of the program made or stopped, in the order of those calls, each with which and the call; a row made and stopped by one program is given two times; a row made by the program's own call, by another program, or otherwise is not; a function or no call gives none; the same on the reads", async () => {
    const file = h.newFile()
    const want = await withClock(file, Effect.gen(function*() {
      const store = yield* Store
      // Program 1 with its functions 2, 3, 4 and 5; program 6 with its 7.
      const [f1, f2, f3, f4] = yield* functions(store, 4)
      const [g1] = yield* functions(store, 1)
      yield* TestClock.setTime(T0)
      made(yield* store.makeWake({ ...ROUTINE, text: "made by 4, stopped by 5", turn: 1, call: f3! }, 20))
      made(yield* store.makeWake({ ...REMINDER, text: "made by 2", turn: 1, call: f1! }, 20))
      made(yield* store.makeWake({ ...ROUTINE, text: "made otherwise, stopped by 3" }, 20))
      made(yield* store.makeWake({ ...ROUTINE, text: "made by 7", turn: 2, call: g1! }, 20))
      made(yield* store.makeWake({ ...ROUTINE, text: "made by program 1 itself", turn: 1, call: 1 }, 20))
      made(yield* store.makeWake({ ...ROUTINE, text: "stopped by the person" }, 20))
      yield* store.stopWake(3, "unwake", f2!)
      yield* store.stopWake(1, "unwake", f4!)
      yield* store.stopWake(6, "person")
      const all = yield* store.wakes()
      const of = (n: number) => all.find((wake) => wake.id === n)!
      const wants: Record<1 | 6, Array<WakeOf>> = {
        1: [{ wake: of(2), by: "made", call: 2 }, { wake: of(3), by: "stopped", call: 3 }, { wake: of(1), by: "made", call: 4 }, { wake: of(1), by: "stopped", call: 5 }],
        6: [{ wake: of(4), by: "made", call: 7 }]
      }
      return wants
    }))
    const read = (reads: Reading) => Effect.all([1, 6, 2, 5, 7, 99].map((program) => reads.wakesOf(program)))
    const fromStore = await h.withStore(file, Store.use(read))
    const fromReads = await h.withReads(file, Reads.use(read))
    expect(fromStore).toEqual([want[1], want[6], [], [], [], []])
    expect(fromReads).toEqual(fromStore)
  })

  // A turn's ceiling (docs/wakeups.md, sections 3 and 6)
  // ----------------------------------------------------

  test("startTurn with a ceiling: the turn is given with its steps and tokens by startTurn, turn, turns and runningTurns, on the store and on the reads, and after the store is opened again; a turn started with none has both null, and the ceiling stays when the turn ends", async () => {
    const file = h.newFile()
    const started = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      const wake = yield* startTurn(store, { head: "{}", firstMsg: 0, steps: 20, tokens: 2_000_000 })
      const person = yield* startTurn(store, { head: "{}", firstMsg: 0 })
      const given = yield* startTurn(store, { head: "{}", firstMsg: 0, steps: null, tokens: null })
      const ended = yield* startTurn(store, { head: "{}", firstMsg: 0, steps: 1, tokens: Number.MAX_SAFE_INTEGER })
      yield* endTurn(store, ended.id, "stopped", CEILING_WHY)
      return [wake, person, given, ended].map((turn) => [turn.id, turn.steps, turn.tokens])
    }))
    expect(started).toEqual([[1, 20, 2_000_000], [2, null, null], [3, null, null], [4, 1, Number.MAX_SAFE_INTEGER]])
    const want = [[1, 20, 2_000_000], [2, null, null], [3, null, null], [4, 1, Number.MAX_SAFE_INTEGER]]
    const read = (reads: Reading) =>
      Effect.gen(function*() {
        const ceiling = (turn: Turn) => [turn.id, turn.steps, turn.tokens]
        const one = []
        for (const n of [1, 2, 3, 4]) one.push(Option.map(yield* reads.turn(n), ceiling))
        return {
          turn: one,
          turns: (yield* reads.turns(null, 10)).map(ceiling),
          running: (yield* reads.runningTurns(null)).map(ceiling)
        }
      })
    const fromStore = await h.withStore(file, Store.use(read))
    const fromReads = await h.withReads(file, Reads.use(read))
    expect(fromStore).toEqual({
      turn: want.map((turn) => Option.some(turn)),
      turns: [...want].reverse(),
      running: want.slice(0, 3)
    })
    expect(fromReads).toEqual(fromStore)
    expect(await h.rows(file, "select n, steps, tokens from everchat_turn order by n")).toEqual(want.map(([n, steps, tokens]) => ({ n, steps, tokens })))
  })

  // The events, read again
  // ----------------------

  test("the chat's seq is 0 for a new chat, with no event to read, and then the count of its events, on the store and on the reads", async () => {
    const file = h.newFile()
    const fresh = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      return { seq: (yield* store.chat).seq, events: yield* store.eventsAfter(0, 1000) }
    }))
    expect(fresh).toEqual({ seq: 0, events: [] })
    const written = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* story(store, 2)
      return { seq: (yield* store.chat).seq, last: (yield* store.eventsAfter(0, 1000)).at(-1)!.n }
    }))
    const reads = await h.withReads(file, Effect.gen(function*() {
      const reads = yield* Reads
      return (yield* reads.chat).seq
    }))
    const [count] = await h.rows<{ n: number }>(file, "select count(*) as n from everchat_event")
    expect(count!.n).toBe(10)
    expect(written).toEqual({ seq: 10, last: 10 })
    expect(reads).toBe(10)
  })

  // The key of a message's sender
  // ------------------------------

  test("keyed: a message with no key has null, and the key of no message gives none, on the store and on the reads", async () => {
    const file = h.newFile()
    const got = await h.withStore(file, Effect.gen(function*() {
      const store = yield* Store
      yield* keyedSay(store, ["no key"], null)
      yield* keyedSay(store, ["a key"], "key-one")
      return { unknown: yield* store.keyed("key-none"), cased: yield* store.keyed("KEY-ONE"), one: yield* store.keyed("key-one") }
    }))
    expect(got.unknown).toEqual(Option.none())
    expect(got.cased).toEqual(Option.none())
    expect(Option.map(got.one, (one) => [one.messages.map((page) => page.text), one.accepted])).toEqual(Option.some([["a key"], 2]))
    expect(await h.rows(file, "select i, sender_key from everchat_msg order by i")).toEqual([{ i: 0, sender_key: null }, { i: 1, sender_key: "key-one" }])
    const reads = await h.withReads(file, Effect.gen(function*() {
      const reads = yield* Reads
      return { one: yield* reads.keyed("key-one"), unknown: yield* reads.keyed("key-none") }
    }))
    expect(reads.unknown).toEqual(Option.none())
    expect(Option.map(reads.one, (one) => one.accepted)).toEqual(Option.some(2))
  })
}
