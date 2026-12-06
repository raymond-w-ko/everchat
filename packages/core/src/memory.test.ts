// Tests of the memory: the tree's math, what needs a request and what does
// not, the views' rules, and what a restart finds. They follow the tests of
// the old code (ref/src/memory.test.ts), with the store in place of files
// and a compactor service in place of a fake HTTP reply.

import * as assert from "node:assert/strict"
import { test } from "node:test"
import { Deferred, Effect, Exit, Fiber, Layer, Schedule, Scheduler } from "effect"
import { TestClock } from "effect/testing"
import { compactor, newFile, options, rows, withMemory } from "@everchat/local/testing"
import {
  type Block,
  bytes,
  CompactionRetry,
  CompactorError,
  core,
  ctx,
  cut,
  HIGH,
  JOBS,
  Memory,
  NODE,
  over,
  type Part,
  partOf,
  ref,
  roots,
  SEEN,
  slot,
  span,
  task
} from "./memory.ts"
import { storeLayer } from "@everchat/sqlite/bun"
import { type Logged, Store, StoreError } from "./store.ts"

// The event of a message that the turn loop logs: each page with its own
// `message` event, and nothing more.
const LOGGED: Logged = { _tag: "logged", then: [] }

// A text that makes a message of exactly `n` bytes as the model reads it
// (`user: ` is 6 bytes).
const sized = (n: number) => "m".repeat(n - 6)

// A compactor that records each request and answers with `line`.
const recorder = (line: (blocks: ReadonlyArray<Block>, node: Part) => string = () => "a summary") => {
  const asked: Array<{ node: Part; blocks: ReadonlyArray<Block> }> = []
  return { asked, layer: compactor((blocks, node) => (asked.push({ node, blocks }), line(blocks, node))) }
}

const lines = (blocks: ReadonlyArray<Block>) =>
  blocks.map((block) => block.text).join("").split("\n").filter((text) => /^\d+\+\d+\|/.test(text))

// The tree's math
// ---------------

test("a node (l, i) covers the 2^l messages from i·2^l; the model names it id+n", () => {
  assert.deepStrictEqual(span({ l: 0, i: 5 }), [5, 5])
  assert.deepStrictEqual(span({ l: 3, i: 2 }), [16, 23])
  assert.equal(ref({ l: 3, i: 2 }), "16+8")
  assert.deepStrictEqual(partOf(100, 16, 8), { l: 3, i: 2 })
  assert.equal(partOf(100, 16, 6), null) // n is not a power of 2
  assert.equal(partOf(100, 12, 8), null) // id is not a multiple of n
  assert.equal(partOf(20, 16, 8), null) // past the chat's end
})

test("each node has its own slot", () => {
  const slots = new Set<number>()
  for (let l = 0; l < 8; l++) {
    for (let i = 0; i < 64; i++) slots.add(slot(l, i))
  }
  assert.equal(slots.size, 8 * 64)
})

test("the roots are one perfect tree per 1 bit of the count", () => {
  assert.deepStrictEqual(roots(0), [])
  assert.deepStrictEqual(roots(13), [{ l: 3, i: 0 }, { l: 2, i: 2 }, { l: 0, i: 12 }])
  assert.deepStrictEqual(roots(1024), [{ l: 10, i: 0 }])
})

test("a compaction's view ends at its node: a leaf's before its message, a merge's after its last", () => {
  assert.equal(ctx(0, 9), 9)
  assert.equal(ctx(2, 1), 8)
})

test("the task shows a 512-dash ruler, not a sample line", () => {
  const leaf = task(0, 7)
  assert.ok(leaf.startsWith("Compaction: compress message 7 into one line of at most 512 bytes"))
  assert.ok(leaf.includes("\n" + "-".repeat(512) + "\n<input>\n"))
  const merge = task(2, 3)
  assert.ok(merge.startsWith("Compaction: merge lines 12+2 and 14+2, adjacent, into one line"))
  assert.ok(merge.includes("{id}".replace("{id}", "12") + " to 15"))
})

test("a text is cut to 512 bytes where a character ends, and the note for a long line shows the cut", () => {
  const long = "é".repeat(300) // 600 bytes
  assert.equal(bytes(cut(long)), 512)
  assert.equal(bytes(cut("a" + long)), 511) // the 512th byte is half an é
  const note = over(long)
  assert.ok(note.startsWith("Too long: your last line for this <input> was 600 bytes,\nover the 512-byte limit."))
  assert.ok(note.endsWith(cut(long) + "| ← LIMIT"))
})

// The order of merges and of compactions
// --------------------------------------

// A state in RAM with the given nodes built (100 bytes each) and the given
// parts as the chat's view.
const state = (count: number, high: number, nodes: ReadonlyArray<readonly [number, number]>, parts: ReadonlyArray<readonly [number, number]>) => {
  const mem = core.fresh(count, high)
  for (const [l, i] of nodes) mem.nodes.set(slot(l, i), "x".repeat(100))
  mem.view.parts = parts.map(([l, i]) => ({ l, i }))
  mem.view.size = 100 * parts.length
  mem.seen.parts = mem.view.parts.slice()
  return mem
}

const names = (parts: ReadonlyArray<Part>) => parts.map(ref)

test("mistake 1: at T=10 with 0+4, 4+4, 8+1, 9+1 it merges 8-9, not 0-7", () => {
  const view = [[2, 0], [2, 1], [0, 8], [0, 9]] as const
  const mem = state(10, 700, [...view, [3, 0], [1, 4]], view) // 400 bytes; one merge takes it to 300, under half of 700
  assert.deepStrictEqual(names(core.merge(mem, mem.view).parts), ["0+4", "4+4", "8+2"])
})

test("of two pairs equally due, the oldest merges first", () => {
  const view = [[1, 0], [1, 1], [0, 4], [0, 5], [0, 6]] as const // T = 7: 0+2,2+2 and 4+1,5+1 are both due 4
  const mem = state(7, 900, [...view, [2, 0], [1, 2]], view) // 500 bytes; one merge takes it to 400, under half of 900
  assert.deepStrictEqual(names(core.merge(mem, mem.view).parts), ["0+4", "4+1", "5+1", "6+1"])
})

test("a pair merges only if its parent is built, and only siblings merge", () => {
  const view = [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]] as const
  const mem = state(5, 100, [...view, [1, 1]], view) // 0+2 is not built; 1+1 and 2+1 are not siblings
  const merged = core.merge(mem, mem.view)
  assert.deepStrictEqual(names(merged.parts), ["0+1", "1+1", "2+2", "4+1"])
  assert.equal(merged.size, 400)
  assert.deepStrictEqual(names(merged.gone), ["2+1", "3+1"])
})

test("between messages only a whole batch is taken; at a message, a batch that a missing parent stopped goes on", () => {
  const view = [[0, 0], [0, 1], [0, 2], [0, 3]] as const
  const mem = state(4, 300, [...view, [1, 0]], view) // 400 bytes, over 300; only 0+2 can merge: 300, not half
  mem.seen.parts = [{ l: 2, i: 0 }] // the compactions' view holds none of these nodes
  core.fit(mem)
  assert.deepStrictEqual(names(mem.view.parts), ["0+1", "1+1", "2+1", "3+1"])
  assert.equal(mem.view.batch, true)
  assert.equal(mem.journal.views, true) // the batch flag changed
  core.fit(mem, true)
  assert.deepStrictEqual(names(mem.view.parts), ["0+2", "2+1", "3+1"])
  assert.equal(mem.view.size, 300)
  // The halves merged away are let go: no view holds them, nor a node under them.
  assert.equal(mem.nodes.has(slot(0, 0)), false)
  assert.equal(mem.nodes.has(slot(0, 2)), true)
})

test("compactions start in the order the messages came; at a tie, a merge first", () => {
  const mem = state(5, HIGH, [[0, 0], [0, 1], [0, 2], [0, 3]], [])
  for (const i of [0, 1, 2, 3]) mem.nodes.set(slot(0, i), "y".repeat(400))
  mem.leaves.set(4, "user: " + "z".repeat(600))
  core.ready(mem, { l: 0, i: 4 }, true) // its view ends before message 4
  core.ready(mem, { l: 1, i: 1 }, true) // 2+2: its view ends after message 3
  core.ready(mem, { l: 1, i: 0 }, true)
  assert.deepStrictEqual(core.starts(mem), [])
  assert.deepStrictEqual(mem.started.map((job) => ref(job)), ["0+2", "2+2", "4+1"])
  assert.equal(mem.busy.size, 3)
  // A node that is busy is not started again.
  assert.deepStrictEqual(core.starts(mem), [])
  assert.equal(mem.started.length, 3)
})

// What needs a request
// --------------------

test("a message that fits in 512 bytes (its kind too) is its own line, with no request; one byte more is a request", async () => {
  const file = newFile()
  const { asked, layer } = recorder()
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: sized(NODE) }])
    yield* memory.idle
    assert.equal(asked.length, 0)
    yield* memory.push([{ kind: "user", text: sized(NODE + 1) }])
    yield* memory.idle
  }))
  assert.deepStrictEqual(asked.map((ask) => ask.node), [{ l: 0, i: 1 }, { l: 1, i: 0 }])
  assert.deepStrictEqual(rows(file, "select l, i, size from everchat_node order by l, i"), [
    { l: 0, i: 0, size: 512 },
    { l: 0, i: 1, size: 9 },
    { l: 1, i: 0, size: 9 }
  ])
})

test("two short lines that fit together are joined by a newline, with no request", async () => {
  const file = newFile()
  const { asked, layer } = recorder()
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: "fix the build" }, { kind: "asst", text: "on it" }])
    yield* memory.idle
  }))
  assert.deepStrictEqual(asked, [])
  assert.deepStrictEqual(rows(file, "select l, i, text from everchat_node order by l, i"), [
    { l: 0, i: 0, text: "user: fix the build" },
    { l: 0, i: 1, text: "asst: on it" },
    { l: 1, i: 0, text: "user: fix the build\nasst: on it" }
  ])
})

test("a message logged with its own line has that line as its leaf", async () => {
  const file = newFile()
  const { asked, layer } = recorder()
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "tool", text: "x".repeat(5000), line: "tool: ran the tests" }])
    yield* memory.idle
  }))
  assert.deepStrictEqual(asked, [])
  assert.deepStrictEqual(rows(file, "select text from everchat_node"), [{ text: "tool: ran the tests" }])
  assert.deepStrictEqual(rows(file, "select line from everchat_msg"), [{ line: "tool: ran the tests" }])
})

test("a merge's source is its two halves, each on one line, after the compactions' view", async () => {
  const { asked, layer } = recorder((_, node) => (node.l === 0 ? "line " + node.i + "\nwith a break" : "merged"))
  await withMemory(newFile(), layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: sized(600) }, { kind: "user", text: sized(600) + "y".repeat(400) }])
    yield* memory.idle
  }))
  // The two leaves' lines are short, so their merge is free.
  assert.deepStrictEqual(asked.map((ask) => ask.node), [{ l: 0, i: 0 }, { l: 0, i: 1 }])
  const leaf = asked[1]!.blocks
  assert.deepStrictEqual(leaf[0], { text: "<chat>\n", mark: true })
  assert.equal(leaf[leaf.length - 1]!.text, task(0, 1) + "user: " + sized(600) + "y".repeat(400) + "\n</input>")
  assert.equal(leaf.every((block) => !block.text.includes("\n0+1|") || block.mark === false), true)
})

test("every node is asked for once (a retry aside), and only once its halves are built", async () => {
  const built = new Set<string>()
  const early: Array<Part> = []
  const { asked, layer } = recorder((_, node) => {
    const [a, b] = [`${node.l - 1}/${2 * node.i}`, `${node.l - 1}/${2 * node.i + 1}`]
    if (node.l > 0 && !(built.has(a) && built.has(b))) early.push(node)
    built.add(`${node.l}/${node.i}`)
    return "s".repeat(400)
  })
  await withMemory(newFile(), layer, Effect.gen(function*() {
    const memory = yield* Memory
    for (let n = 0; n < 64; n++) {
      yield* memory.push([{ kind: "user", text: sized(600) }])
    }
    yield* memory.idle
  }))
  const names = asked.map((ask) => `${ask.node.l}/${ask.node.i}`)
  assert.equal(new Set(names).size, names.length)
  assert.equal(names.length, 127) // the whole tree over 64 messages
  assert.deepStrictEqual(early, [])
})

test("a line too long is asked again: the same request plus a note; the shortest of 5 lines is kept", async () => {
  const file = newFile()
  const sizes = [900, 800, 700, 650, 720, 100]
  let k = 0
  const { asked, layer } = recorder(() => "z".repeat(sizes[k++]!))
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: sized(2000) }])
    yield* memory.idle
  }))
  assert.equal(asked.length, 5)
  const first = asked[0]!.blocks
  for (const [n, ask] of asked.entries()) {
    assert.deepStrictEqual(ask.blocks.slice(0, first.length), [...first])
    assert.equal(ask.blocks.length, n === 0 ? first.length : first.length + 1)
  }
  assert.deepStrictEqual(asked[3]!.blocks[first.length], { text: over("z".repeat(700)), mark: false })
  assert.deepStrictEqual(rows(file, "select size from everchat_node"), [{ size: 650 }])
})

test("a line that fits ends the tries, and an answer with no line makes the node its source, cut", async () => {
  const file = newFile()
  const answers = ["z".repeat(600), "  fits  ", "   ", "both"]
  let k = 0
  const { asked, layer } = recorder(() => answers[k++]!)
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: sized(2000) }])
    yield* memory.idle
    yield* memory.push([{ kind: "user", text: "a\nb " + "é".repeat(400) }])
    yield* memory.idle
  }))
  assert.deepStrictEqual(asked.map((ask) => ask.node), [{ l: 0, i: 0 }, { l: 0, i: 0 }, { l: 0, i: 1 }, { l: 1, i: 0 }])
  const nodes = rows<{ i: number; text: string }>(file, "select i, text from everchat_node where l = 0 order by i")
  assert.equal(nodes[0]!.text, "fits")
  assert.equal(nodes[1]!.text, cut("user: a b " + "é".repeat(400)))
  assert.ok(bytes(nodes[1]!.text) <= NODE)
})

test("a leaf starts only while fewer than JOBS leaves before it are not built", async () => {
  const gate = Deferred.makeUnsafe<void>()
  let asked = 0
  const held = compactor(() => (asked++, Effect.as(Deferred.await(gate), { text: "s" })))
  await withMemory(newFile(), held, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push(Array.from({ length: JOBS + 36 }, () => ({ kind: "user" as const, text: sized(600) })))
    yield* Effect.sleep("20 millis")
    assert.equal(asked, JOBS)
    assert.equal((yield* memory.state).busy, JOBS)
    yield* Deferred.succeed(gate, undefined)
    yield* memory.idle
    assert.equal((yield* memory.state).busy, 0)
  }))
  assert.equal(asked, JOBS + 36) // every leaf once; the merges of such short lines are free
})

test("busy is true while a compaction runs and false after; worked is the layer's start, then the clock's now while busy, then the end's time", async () => {
  const file = newFile()
  const started = Deferred.makeUnsafe<void>()
  const gate = Deferred.makeUnsafe<void>()
  const held = compactor(() => Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(gate), { text: "s" })))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      const now = Effect.all({ busy: memory.busy, worked: memory.worked })
      // The layer's start, with no work: the clock moves, worked does not.
      const start = yield* memory.worked
      yield* TestClock.adjust(60_000)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start })
      yield* memory.push([{ kind: "user", text: sized(600) }])
      yield* Deferred.await(started)
      assert.deepStrictEqual(yield* now, { busy: true, worked: start + 60_000 })
      yield* TestClock.adjust(5000)
      assert.deepStrictEqual(yield* now, { busy: true, worked: start + 65_000 })
      yield* Deferred.succeed(gate, undefined)
      yield* memory.idle
      // After the end: the end's time, also when the clock has moved by 7
      // minutes since.
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 65_000 })
      yield* TestClock.adjust(7 * 60_000)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 65_000 })
    }).pipe(
      Effect.provide(Memory.layer.pipe(Layer.provideMerge(storeLayer(file, options())), Layer.provide(held))),
      Effect.provide(TestClock.layer())
    )
  )
  assert.deepStrictEqual(rows(file, "select text from everchat_node"), [{ text: "s" }])
})

test("a compaction is busy until its write is done: while the store holds its nodes, busy stays true and worked follows the clock; after, worked is the end's time", async () => {
  const file = newFile()
  const writing = Deferred.makeUnsafe<void>()
  const release = Deferred.makeUnsafe<void>()
  // The compactor answers at once; the store then holds the write of its
  // node until the test lets it go.
  let answered = false
  const quick = compactor(() => {
    answered = true
    return { text: "summary" }
  })
  const holding = Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        // The commit of a change that writes nodes (store.ts, `Change`).
        commit: (change) =>
          answered && change.nodes.length > 0
            ? Effect.andThen(Deferred.succeed(writing, undefined), Effect.andThen(Deferred.await(release), store.commit(change)))
            : store.commit(change)
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      const now = Effect.all({ busy: memory.busy, worked: memory.worked })
      const start = yield* memory.worked
      yield* TestClock.adjust(60_000)
      yield* memory.push([{ kind: "user", text: sized(600) }])
      yield* Deferred.await(writing)
      assert.deepStrictEqual(yield* now, { busy: true, worked: start + 60_000 })
      yield* TestClock.adjust(7 * 60_000)
      assert.deepStrictEqual(yield* now, { busy: true, worked: start + 480_000 })
      yield* Deferred.succeed(release, undefined)
      yield* memory.idle
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 480_000 })
      yield* TestClock.adjust(7 * 60_000)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 480_000 })
    }).pipe(
      // A failed check lets the write go too, so the layer can close.
      Effect.ensuring(Deferred.succeed(release, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provide(holding), Layer.provide(quick))),
      Effect.provide(TestClock.layer())
    )
  )
  assert.deepStrictEqual(rows(file, "select text from everchat_node"), [{ text: "summary" }])
})

test("a failed write of a long message starts no compaction and leaves no work: busy is false and worked stays; a compaction that runs when a write fails is busy until it ends", async () => {
  // The store, with a transaction that fails on demand.
  const faulty = (file: string, fail: { on: boolean }) =>
    Layer.effect(
      Store,
      Store.useSync((store) =>
        Store.of({
          ...store,
          commit: (change) =>
            Effect.suspend(() => fail.on ? Effect.fail(new StoreError({ op: "commit", cause: "disk full" })) : store.commit(change))
        }))
    ).pipe(Layer.provide(storeLayer(file, options())))

  // The long message's write fails: the leaf it prepared never starts.
  const fail = { on: false }
  let asked = 0
  const counted = compactor(() => {
    asked += 1
    return { text: "summary" }
  })
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      const now = Effect.all({ busy: memory.busy, worked: memory.worked })
      const start = yield* memory.worked
      yield* TestClock.adjust(60_000)
      fail.on = true
      const error = yield* Effect.flip(memory.push([{ kind: "user", text: sized(600) }]))
      assert.ok(error instanceof StoreError)
      assert.equal(asked, 0)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start })
      yield* TestClock.adjust(7 * 60_000)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start })
      assert.equal(asked, 0)
    }).pipe(
      Effect.provide(Memory.layer.pipe(Layer.provide(faulty(newFile(), fail)), Layer.provide(counted))),
      Effect.provide(TestClock.layer())
    )
  )

  // A compaction runs when another write fails: it is work until it ends.
  const again = { on: false }
  const started = Deferred.makeUnsafe<void>()
  const gate = Deferred.makeUnsafe<void>()
  const held = compactor(() => Effect.andThen(Deferred.succeed(started, undefined), Effect.as(Deferred.await(gate), { text: "s" })))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      const now = Effect.all({ busy: memory.busy, worked: memory.worked })
      const start = yield* memory.worked
      yield* memory.push([{ kind: "user", text: sized(600) }])
      yield* Deferred.await(started)
      again.on = true
      yield* Effect.flip(memory.push([{ kind: "user", text: "lost" }]))
      yield* TestClock.adjust(60_000)
      assert.deepStrictEqual(yield* now, { busy: true, worked: start + 60_000 })
      // The job's own write is refused now (the memory stopped), and it ends.
      yield* Deferred.succeed(gate, undefined)
      for (let n = 0; n < 1000 && (yield* memory.busy); n++) {
        yield* Effect.yieldNow
      }
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 60_000 })
      yield* TestClock.adjust(7 * 60_000)
      assert.deepStrictEqual(yield* now, { busy: false, worked: start + 60_000 })
    }).pipe(
      Effect.ensuring(Deferred.succeed(gate, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provide(faulty(newFile(), again)), Layer.provide(held))),
      Effect.provide(TestClock.layer())
    )
  )
})

// The views
// ---------

test("a view covers the chat from message 0 to its end, in order, and never passes its limit; between batches it only grows at its end", { timeout: 60_000 }, async () => {
  const file = newFile()
  const { layer } = recorder((_, node) => "n" + node.l + "/" + node.i + " " + "s".repeat(380))
  const batches = { view: 0, seen: 0 }
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    let last = yield* memory.state
    for (let n = 0; n < 700; n++) {
      yield* memory.push([{ kind: "user", text: sized(600) + n }])
      yield* memory.idle
      const state = yield* memory.state
      for (const name of ["view", "seen"] as const) {
        const [now, before] = [state[name], last[name]]
        const high = name === "view" ? HIGH : SEEN
        let at = 0
        const whole = now.parts.every(([l, i]) => {
          const ok = i * 2 ** l === at
          at += 2 ** l
          return ok
        })
        const grew = now.size >= before.size
        const kept = before.parts.every((part, k) => part[0] === now.parts[k]?.[0] && part[1] === now.parts[k]?.[1])
        if (!grew) batches[name] += 1
        // No gap and no overlap, to the chat's end; never past its limit;
        // a batch takes it to half at most; else its old parts stay.
        const ok = whole && at === state.count && now.size <= high && (grew ? kept : now.size <= high / 2)
        if (!ok) assert.equal(JSON.stringify({ n, name, whole, at, size: now.size, grew, kept }), "a valid view")
      }
      last = state
    }
  }))
  assert.ok(batches.view >= 1)
  assert.ok(batches.seen >= 8)
  // A view's size is the bytes of its lines, also after a restart.
  const sizes = new Map(rows<{ l: number; i: number; size: number }>(file, "select l, i, size from everchat_node").map((node) => [`${node.l}/${node.i}`, node.size]))
  const state = await withMemory(file, layer, Memory.use((memory) => memory.state))
  const sum = state.view.parts.reduce((n, [l, i]) => n + sizes.get(`${l}/${i}`)!, 0)
  assert.equal(state.view.size, sum)
})

test("a request's view holds built lines only, in blocks of 4, with one mark on the last whole block", async () => {
  const gate = Deferred.makeUnsafe<void>()
  const slow = compactor(() => Effect.as(Deferred.await(gate), { text: "late" }))
  await withMemory(newFile(), slow, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push(Array.from({ length: 10 }, (_, n) => ({ kind: "user" as const, text: "short " + n })))
    yield* memory.push([{ kind: "user", text: sized(600) }]) // its compaction waits at the gate
    const blocks = yield* memory.view()
    assert.deepStrictEqual(blocks.map((block) => block.mark), [false, false, true, false])
    assert.equal(blocks[0]!.text, "<chat>\n")
    assert.equal(blocks[1]!.text.split("\n").length - 1, 4)
    assert.ok(blocks[3]!.text.endsWith("</chat>\n"))
    // Message 10 is being summarized: the view leaves it out.
    assert.deepStrictEqual(lines(blocks).map((text) => text.split("|")[0]), ["0+1", "1+1", "2+1", "3+1", "4+1", "5+1", "6+1", "7+1", "8+1", "9+1"])
    assert.ok(!(blocks.map((block) => block.text).join("")).includes("not summarized yet"))
    // A view before message 3 has fewer than 4 lines: the mark is on the opening block.
    assert.deepStrictEqual((yield* memory.view(3)).map((block) => block.mark), [true, false])
    yield* Deferred.succeed(gate, undefined)
    yield* memory.idle
    assert.equal(lines(yield* memory.view()).length, 11)
  }))
})

test("a turn waits until every message before it is summarized", async () => {
  const gate = Deferred.makeUnsafe<void>()
  const slow = compactor(() => Effect.as(Deferred.await(gate), { text: "late" }))
  await withMemory(newFile(), slow, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: sized(600) }, { kind: "user", text: "short" }])
    yield* memory.settle(0)
    let settled = false
    const waiting = yield* Effect.forkChild(Effect.andThen(memory.settle(2), Effect.sync(() => (settled = true))))
    yield* Effect.sleep("20 millis")
    assert.equal(settled, false)
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(waiting)
    assert.equal(settled, true)
  }))
})

test("a paste is logged as pages, none of them in a view whole, and a zoom reads it page by page", async () => {
  const file = newFile()
  const paste = Array.from({ length: 1400 }, (_, n) => "line " + n + " " + "p".repeat(40)).join("\n") // about 70,000 characters
  const { asked, layer } = recorder()
  await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    const written = yield* memory.push([{ kind: "user", text: paste }])
    assert.deepStrictEqual(written.map((message) => message.more), [true, true, false])
    assert.equal(written.map((message) => message.text).join(""), paste)
    assert.equal(written.every((message) => message.text.length <= 30000), true)
    yield* memory.idle
    for (const text of lines(yield* memory.view())) {
      assert.ok(bytes(text) < NODE + 20)
    }
    const whole = yield* memory.zoom(0, 1, 0)
    assert.ok(whole.startsWith("0+0|user: line 0 "))
    assert.ok(whole.length < 30100)
    assert.equal(yield* memory.zoom(2, 1, 0), "2+0|user: " + written[2]!.text)
    assert.equal(yield* memory.zoom(0, 2, 0), "0+1|a summary\n1+1|a summary")
    assert.equal(yield* memory.zoom(1, 2, 0), "No line 1+2: n is a power of 2, id a multiple of n. The tree's roots: 0+2, 2+1.")
  }))
  assert.equal(asked.length, 3)
})

test("a page ends after its last newline", async () => {
  await withMemory(newFile(), recorder().layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "echo", text: "q".repeat(29999) + "\n" + "r".repeat(10) }])
    assert.equal(yield* memory.zoom(0, 1, 0), "0+0|echo: " + "q".repeat(29999) + "\n")
    assert.equal(yield* memory.zoom(1, 1, 0), "1+0|echo: " + "r".repeat(10))
  }))
})

// One event, one transaction; and a restart
// -----------------------------------------

test("a message is written with its free nodes, and a compaction with its usage", async () => {
  const file = newFile()
  const pick = { vendor: "openai", model: "small", effort: "low", speed: "slow" }
  const paid = compactor(() => ({ text: "a summary", usage: { pick, input: 10, cacheRead: 900, cacheWrite: 5, output: 7, request: "req_1" } }))
  await withMemory(file, paid, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.push([{ kind: "user", text: "hi" }])
    assert.deepStrictEqual(rows(file, "select l, i, text from everchat_node"), [{ l: 0, i: 0, text: "user: hi" }])
    yield* memory.push([{ kind: "user", text: sized(600) }])
    yield* memory.idle
  }))
  assert.deepStrictEqual(rows(file, "select served, node_l, node_i, cache_read, request from everchat_usage order by n"), [
    { served: "compaction", node_l: 0, node_i: 1, cache_read: 900, request: "req_1" }
  ])
})

test("`pushWith` with a key writes it on the message's first page only; with none, no page has one", async () => {
  const file = newFile()
  const paste = Array.from({ length: 900 }, (_, n) => "line " + n + " " + "p".repeat(40)).join("\n") // two pages
  await withMemory(file, recorder().layer, Effect.gen(function*() {
    const memory = yield* Memory
    const written = yield* memory.pushWith([{ kind: "user", text: paste }], LOGGED, "key-1")
    assert.deepStrictEqual(written.messages.map((message) => message.i), [0, 1])
    yield* memory.pushWith([{ kind: "user", text: "no key" }], LOGGED)
    yield* memory.push([{ kind: "user", text: "nor here" }])
  }))
  assert.deepStrictEqual(rows(file, "select i, sender_key from everchat_msg order by i"), [
    { i: 0, sender_key: "key-1" },
    { i: 1, sender_key: null },
    { i: 2, sender_key: null },
    { i: 3, sender_key: null }
  ])
})

// A write with a key and no message is no empty write: it goes to the store,
// which refuses it, and the caller gets that failure (lead, ec-p8n7o, 3).
test("`pushWith` with a key and no message reaches the store, which refuses it, and the caller gets the store's error", async () => {
  const file = newFile()
  const error = await withMemory(file, recorder().layer, Effect.gen(function*() {
    const memory = yield* Memory
    return yield* Effect.flip(memory.pushWith([], LOGGED, "key-1"))
  }))
  assert.ok(error instanceof StoreError)
  assert.equal(error.op, "append")
  assert.equal(String(error.cause), "Error: the sender's key has no message")
  assert.deepStrictEqual(rows(file, "select count(*) as n from everchat_event"), [{ n: 0 }])
  assert.deepStrictEqual(rows(file, "select count(*) as n from everchat_msg"), [{ n: 0 }])
})

// The memory's lock (lead, ec-pqhgg, 1 and 2): its wait can be interrupted,
// and a change that has taken it, its write and `then` run whole.
// ----------------------------------------------------------------------

// Lets every fiber that can run take its next steps.
const ticks = Effect.gen(function*() {
  for (let n = 0; n < 100; n++) yield* Effect.yieldNow
})

test("a `pushWith` that waits for the lock behind a held write and is interrupted ends before the holder; the store and the memory show nothing of it, and its key then writes one time", async () => {
  const file = newFile()
  const inside = Deferred.makeUnsafe<void>()
  const gate = Deferred.makeUnsafe<void>()
  // The store holds the commit of the message "held" until the test lets it go.
  const holding = Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        commit: (change) =>
          change.messages[0]?.text === "held"
            ? Effect.andThen(Deferred.succeed(inside, undefined), Effect.andThen(Deferred.await(gate), store.commit(change)))
            : store.commit(change)
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))
  let then = 0
  const got = await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      const holder = yield* Effect.forkChild(memory.push([{ kind: "user", text: "held" }]))
      yield* Deferred.await(inside)
      const waiter = yield* Effect.forkChild(
        memory.pushWith([{ kind: "user", text: "cut" }], LOGGED, "key-1", () => Effect.sync(() => (then += 1)))
      )
      yield* ticks
      assert.equal(waiter.pollUnsafe(), undefined)
      // The interruption is asked for, not awaited: the waiter has to end
      // while the holder still holds the lock.
      yield* Effect.forkChild(Fiber.interrupt(waiter))
      for (let n = 0; n < 1000 && waiter.pollUnsafe() === undefined; n++) yield* Effect.yieldNow
      const cut = waiter.pollUnsafe()
      assert.ok(cut !== undefined && Exit.hasInterrupts(cut))
      assert.equal(holder.pollUnsafe(), undefined)
      const state = yield* memory.state
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(holder)
      const again = yield* memory.pushWith([{ kind: "user", text: "again" }], LOGGED, "key-1")
      return { count: state.count, again: again.messages.map((message) => message.i), after: (yield* memory.state).count }
    }).pipe(
      // A failed check lets the write go too, so the layer can close.
      Effect.ensuring(Deferred.succeed(gate, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provideMerge(holding), Layer.provide(recorder().layer)))
    )
  )
  // The holder's message only: the cut change never ran.
  assert.equal(got.count, 1)
  assert.equal(then, 0)
  assert.deepStrictEqual(got.again, [1])
  assert.equal(got.after, 2)
  assert.deepStrictEqual(rows(file, "select i, text, sender_key from everchat_msg order by i"), [
    { i: 0, text: "held", sender_key: null },
    { i: 1, text: "again", sender_key: "key-1" }
  ])
})

// The store, with its commit held, before it writes, for each change whose
// first message is `text`: `inside` is done when one is held, and it goes
// on when `gate` is done; each commit is kept in `seen`, by its first text.
const holdingAt = (file: string, text: string, inside: Deferred.Deferred<void>, gate: Deferred.Deferred<void>, seen: Array<unknown> = []) =>
  Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        commit: (change) =>
          Effect.andThen(
            Effect.sync(() => seen.push("commit " + (change.messages[0]?.text ?? ""))),
            change.messages[0]?.text === text ? Effect.andThen(Deferred.succeed(inside, undefined), Effect.andThen(Deferred.await(gate), store.commit(change))) : store.commit(change)
          )
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))

test("an interruption that comes after the body of `pushWith` began does not cut it: the write commits and `then` runs before the interruption ends it", async () => {
  const file = newFile()
  const inside = Deferred.makeUnsafe<void>()
  const gate = Deferred.makeUnsafe<void>()
  const seen: Array<string> = []
  const exit = await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      // The store holds the commit, in the body of the memory's change.
      const writer = yield* Effect.forkChild(memory.pushWith(
        [{ kind: "user", text: "whole" }],
        LOGGED,
        null,
        () => Effect.sync(() => seen.push("then"))
      ))
      yield* Deferred.await(inside)
      const stopping = yield* Effect.forkChild(Effect.andThen(Fiber.interrupt(writer), Effect.sync(() => seen.push("interrupted"))))
      yield* ticks
      seen.push("let go")
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(stopping)
      return yield* Fiber.await(writer)
    }).pipe(
      Effect.ensuring(Deferred.succeed(gate, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provide(holdingAt(file, "whole", inside, gate)), Layer.provide(recorder().layer)))
    )
  )
  assert.ok(Exit.hasInterrupts(exit))
  assert.deepStrictEqual(seen, ["let go", "then", "interrupted"])
  assert.deepStrictEqual(rows(file, "select i, text from everchat_msg"), [{ i: 0, text: "whole" }])
})

test("`then` runs after the commit, gets what the store wrote (the pages, their events), and ends before the next change's body starts", async () => {
  const file = newFile()
  const inside = Deferred.makeUnsafe<void>()
  const gate = Deferred.makeUnsafe<void>()
  const never = Deferred.makeUnsafe<void>()
  const seen: Array<unknown> = []
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      seen.length = 0
      const first = yield* Effect.forkChild(memory.pushWith(
        [{ kind: "user", text: "first" }],
        LOGGED,
        null,
        (committed) =>
          Effect.gen(function*() {
            // Another connection reads the file: the rows are committed.
            seen.push({
              rows: rows(file, "select i, text from everchat_msg"),
              written: committed.messages.map((message) => [message.i, message.text]),
              events: committed.events
            })
            yield* Deferred.succeed(inside, undefined)
            yield* Deferred.await(gate)
            seen.push("then ends")
          })
      ))
      yield* Deferred.await(inside)
      const next = yield* Effect.forkChild(memory.pushWith([{ kind: "user", text: "next" }], LOGGED))
      yield* ticks
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      yield* Fiber.join(next)
    }).pipe(
      Effect.ensuring(Deferred.succeed(gate, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provide(holdingAt(file, "none", never, never, seen)), Layer.provide(recorder().layer)))
    )
  )
  assert.deepStrictEqual(seen, [
    "commit first",
    { rows: [{ i: 0, text: "first" }], written: [[0, "first"]], events: [1] },
    "then ends",
    "commit next"
  ])
})

test("a `pushWith` whose write fails does not run `then`", async () => {
  const file = newFile()
  // The store, with a transaction that fails on demand.
  let fail = false
  const faulty = Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        commit: (change) =>
          Effect.suspend(() => fail ? Effect.fail(new StoreError({ op: "commit", cause: "disk full" })) : store.commit(change))
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))
  let then = 0
  const error = await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      fail = true
      return yield* Effect.flip(memory.pushWith([{ kind: "user", text: "lost" }], LOGGED, null, () => Effect.sync(() => (then += 1))))
    }).pipe(Effect.provide(Memory.layer.pipe(Layer.provide(faulty), Layer.provide(recorder().layer))))
  )
  assert.ok(error instanceof StoreError)
  assert.equal(then, 0)
  assert.deepStrictEqual(rows(file, "select count(*) as n from everchat_msg"), [{ n: 0 }])
})

// Alone 3,272 to 14,496 ms (median 8,016, 10 runs, load 30 to 40 on 30 cores).
test("a restart loads the views as they were, never rebuilt, and asks again for a compaction that a stop cut", { timeout: 60_000 }, async () => {
  const file = newFile()
  const never = compactor(() => Effect.never)
  const { layer } = recorder((_, node) => "n" + node.l + "/" + node.i + " " + "s".repeat(380))
  const before = await withMemory(file, layer, Effect.gen(function*() {
    const memory = yield* Memory
    for (let n = 0; n < 300; n++) {
      yield* memory.push([{ kind: "user", text: sized(600) + n }])
    }
    yield* memory.idle
    return yield* memory.state
  }))
  assert.ok(before.seen.parts.length < 150) // the compactions' view has merged
  // A launch whose compactor never answers: the message is logged, its leaf is not built.
  const cut = await withMemory(file, never, Effect.gen(function*() {
    const memory = yield* Memory
    assert.deepStrictEqual(yield* memory.state, before)
    yield* memory.push([{ kind: "user", text: sized(600) }])
    return yield* memory.state
  }))
  assert.equal(cut.busy, 1)
  assert.deepStrictEqual(rows(file, "select count(*) as n from everchat_node where l = 0 and i = 300"), [{ n: 0 }])
  const again = recorder(() => "asked again")
  const after = await withMemory(file, again.layer, Effect.gen(function*() {
    const memory = yield* Memory
    yield* memory.idle
    return yield* memory.state
  }))
  assert.deepStrictEqual(again.asked[0]!.node, { l: 0, i: 300 })
  assert.deepStrictEqual(after.view.parts, cut.view.parts)
  assert.deepStrictEqual(after.seen.parts.slice(0, cut.seen.parts.length), [...cut.seen.parts])
  assert.deepStrictEqual(rows(file, "select text from everchat_node where l = 0 and i = 300"), [{ text: "asked again" }])
})

test("a compaction that fails is asked again until it answers", async () => {
  const file = newFile()
  let tries = 0
  const flaky = compactor(() => (++tries < 3 ? Effect.fail(new CompactorError({ cause: "the inference gateway is down" })) : { text: "third time" }))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      yield* memory.push([{ kind: "user", text: sized(600) }])
      yield* memory.idle
    }).pipe(
      Effect.provide(Memory.layer.pipe(Layer.provideMerge(storeLayer(file, options())), Layer.provide(flaky))),
      Effect.provideService(CompactionRetry, Schedule.spaced("1 millis"))
    )
  )
  assert.equal(tries, 3)
  assert.deepStrictEqual(rows(file, "select text from everchat_node"), [{ text: "third time" }])
})

test("a write that fails stops the memory for good, and the database keeps the last whole event", async () => {
  const file = newFile()
  let fail = false
  // The store, with a transaction that fails on demand.
  const faulty = Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        commit: (change) =>
          Effect.suspend(() => fail ? Effect.fail(new StoreError({ op: "commit", cause: "disk full" })) : store.commit(change))
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      yield* memory.push([{ kind: "user", text: "kept" }])
      fail = true
      const error = yield* Effect.flip(memory.push([{ kind: "user", text: "lost" }]))
      assert.ok(error instanceof StoreError)
      fail = false
      // The state in RAM is ahead of the database now, so the memory refuses to go on.
      assert.equal(yield* Effect.flip(memory.push([{ kind: "user", text: "after" }])), error)
      assert.equal(yield* Effect.flip(memory.settle(5)), error)
    }).pipe(Effect.provide(Memory.layer.pipe(Layer.provide(faulty), Layer.provide(recorder().layer))))
  )
  assert.deepStrictEqual(rows(file, "select i, text from everchat_msg"), [{ i: 0, text: "kept" }])
  // A new launch reads the true state and goes on.
  const next = await withMemory(file, recorder().layer, Memory.use((memory) => memory.push([{ kind: "user", text: "after" }])))
  assert.equal(next[0]!.i, 1)
})

// The close's cut (`Memory.cut`)
// ------------------------------

test("cut: with one compaction's write holding the lock and others waiting for it, cut ends when the holder's write has ended; the others write nothing, and no compaction starts after it", async () => {
  const file = newFile()
  // Leaf 0's write holds the lock until `release`; leaves 1 and 2 answer at
  // once, and their writes wait for the lock; leaf 3 waits at its answer,
  // and `cutting` is done when the cut reaches it, after one yield: the cut
  // runs a fiber's interruption at once, in its own call, so the yield lets
  // the cut's fiber go on first (a cut that did not wait for the holder
  // would return before the holder's write ends).
  const writing = Deferred.makeUnsafe<void>()
  const release = Deferred.makeUnsafe<void>()
  const answered = Deferred.makeUnsafe<void>()
  const cutting = Deferred.makeUnsafe<void>()
  let answers = 0
  const asked: Array<number> = []
  const answering = compactor((_blocks, node) =>
    Effect.suspend(() => {
      asked.push(node.i)
      if (node.l === 0 && node.i === 3) return Effect.onInterrupt(Effect.never, () => Effect.andThen(Effect.yieldNow, Deferred.succeed(cutting, undefined)))
      if (++answers === 3) Deferred.doneUnsafe(answered, Exit.void)
      return Effect.succeed({ text: "line " + node.i })
    }))
  let held = false
  const holding = Layer.effect(
    Store,
    Store.useSync((store) =>
      Store.of({
        ...store,
        // The commit of a change that writes nodes (store.ts, `Change`).
        commit: (change) => {
          if (held || answers === 0 || change.nodes.length === 0) return store.commit(change)
          held = true
          return Effect.andThen(Deferred.succeed(writing, undefined), Effect.andThen(Deferred.await(release), store.commit(change)))
        }
      }))
  ).pipe(Layer.provide(storeLayer(file, options())))
  const got = await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      yield* memory.push(Array.from({ length: 4 }, () => ({ kind: "user" as const, text: sized(600) })))
      yield* Deferred.await(answered)
      yield* Deferred.await(writing)
      // The node rows as `cut` returns, read in its own fiber.
      let returned: unknown = null
      const cut = yield* Effect.forkChild(Effect.andThen(memory.cut, Effect.sync(() => {
        returned = rows(file, "select count(*) as n from everchat_node")[0]
      })))
      yield* Deferred.await(cutting)
      // The cut has begun, and the holder's write still holds the lock: the
      // cut has not ended.
      const before = { ended: cut.pollUnsafe() !== undefined, nodes: rows(file, "select count(*) as n from everchat_node")[0] }
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(cut)
      const after = rows<{ l: number; i: number; text: string }>(file, "select l, i, text from everchat_node order by l, i")
      // After the cut: a message still logs, and starts no compaction (a
      // compaction that starts is busy at once).
      const k = asked.length
      yield* memory.push([{ kind: "user", text: sized(600) }, { kind: "user", text: sized(600) }])
      const busy = yield* memory.busy
      return { before, returned, after, k, busy, later: asked.length, count: rows(file, "select count(*) as n from everchat_msg")[0] }
    }).pipe(
      Effect.ensuring(Deferred.succeed(release, undefined)),
      Effect.provide(Memory.layer.pipe(Layer.provide(holding), Layer.provide(answering)))
    )
  )
  assert.deepStrictEqual(got.before, { ended: false, nodes: { n: 0 } })
  // `cut` returned when the holder's write had ended.
  assert.deepStrictEqual(got.returned, { n: 1 })
  // The holder's leaf alone: the two that waited for the lock wrote nothing.
  assert.equal(got.after.length, 1)
  assert.deepStrictEqual([got.after[0]!.l, got.after[0]!.text], [0, "line " + got.after[0]!.i])
  assert.deepStrictEqual(got.count, { n: 6 })
  assert.equal(got.busy, false)
  assert.equal(got.later, got.k)
  assert.deepStrictEqual([...asked].sort(), [0, 1, 2, 3])
})

test("cut: after it, idle returns and busy is false, with compactions cut and never started; a second cut is no fault", async () => {
  const file = newFile()
  let asked = 0
  const waiting = compactor(() => (asked++, Effect.never))
  await Effect.runPromise(
    Effect.gen(function*() {
      const memory = yield* Memory
      yield* memory.push(Array.from({ length: JOBS + 4 }, () => ({ kind: "user" as const, text: sized(600) })))
      assert.equal(yield* memory.busy, true)
      assert.equal((yield* memory.state).busy, JOBS)
      yield* memory.cut
      yield* memory.idle
      assert.equal(yield* memory.busy, false)
      yield* memory.cut
      yield* memory.idle
      assert.equal(yield* memory.busy, false)
    }).pipe(Effect.provide(Memory.layer.pipe(Layer.provideMerge(storeLayer(file, options())), Layer.provide(waiting))))
  )
  assert.ok(asked <= JOBS)
  assert.deepStrictEqual(rows(file, "select count(*) as n from everchat_node where l = 0"), [{ n: 0 }])
})

// The scheduler's budget sets where the push's fiber yields while it forks
// its compactions, and the gate (the push's append) with `delay` yields sets
// where the cut comes: at some of them, between a fork and the fiber's place
// in the memory's jobs. The cut's own steps take no yield of the budget
// (PreventSchedulerYield), so an ask counted after `cutting` came after the
// cut began.
for (const budget of [16, 32, 256, undefined]) {
  test(`cut: at one time with a push that forks compactions, at Effect's MaxOpsBeforeYield ${budget ?? "default"}, busy is false at cut's return and stays false, and no compactor is asked after cut began`, async () => {
    for (let delay = 0; delay <= 24; delay++) {
      const file = newFile()
      const ready = Deferred.makeUnsafe<void>()
      let armed = false
      let cutting = false
      let asked = 0
      let late = 0
      const gated = Layer.effect(
        Store,
        Store.useSync((store) =>
          Store.of({
            ...store,
            commit: (change) =>
              Effect.tap(store.commit(change), () => Effect.sync(() => {
                if (armed && change.messages.length > 0) Deferred.doneUnsafe(ready, Exit.void)
              }))
          }))
      ).pipe(Layer.provide(storeLayer(file, options())))
      const waiting = compactor(() =>
        Effect.suspend(() => {
          asked += 1
          if (cutting) late += 1
          return Effect.never
        }))
      const run = Effect.gen(function*() {
        const memory = yield* Memory
        const cutter = yield* Effect.forkChild(Effect.gen(function*() {
          yield* Deferred.await(ready)
          for (let i = 0; i < delay; i++) yield* Effect.yieldNow
          return yield* Effect.provideService(
            Effect.suspend(() => {
              cutting = true
              return Effect.andThen(memory.cut, memory.busy)
            }),
            Scheduler.PreventSchedulerYield,
            true
          )
        }))
        armed = true
        yield* memory.push(Array.from({ length: 64 }, () => ({ kind: "user" as const, text: sized(600) })))
        const atReturn = yield* Fiber.join(cutter)
        const k = asked
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        return { atReturn, late, busy: yield* memory.busy, more: asked - k }
      }).pipe(Effect.provide(Memory.layer.pipe(Layer.provide(gated), Layer.provide(waiting))))
      const got = await Effect.runPromise(budget === undefined ? run : Effect.provideService(run, Scheduler.MaxOpsBeforeYield, budget))
      assert.deepStrictEqual(got, { atReturn: false, late: 0, busy: false, more: 0 }, `delay ${delay}`)
    }
  })
}
