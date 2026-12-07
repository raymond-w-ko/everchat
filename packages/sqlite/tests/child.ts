// A small program for the tests that need a real second process, or a real
// executable. Usage: `bun tests/child.ts <mode> <database file>`.
//
// - `count`: appends one message, prints `count <n>`, and ends cleanly.
// - `idle`: appends one message, prints `ready`, and waits with no
//   transaction open.
// - `hang`: writes one whole event, starts a second event, prints `ready`
//   in the middle of it (before the insert of its node, after its message),
//   and waits there with the transaction open.

import { Effect } from "effect"
import { Statement } from "effect/sql"
import { storeLayer } from "../src/sqlite.ts"
import { type Change, type Options, Store } from "@everchat/core/store"
import { append } from "./contract/writes.ts"

const [mode, file] = process.argv.slice(2)
if (mode === undefined || file === undefined) throw new Error("usage: child.ts <mode> <database file>")

const options: Options = {
  launch: { pid: process.pid, host: "test-host", cwd: process.cwd(), version: "0.0.0-test", runTag: "child" },
  pick: { vendor: "openai", model: "gpt-test", effort: "medium", speed: "slow" }
}

const say = (text: string) => Effect.sync(() => console.log(text))

const program = Effect.gen(function*() {
  const store = yield* Store
  if (mode === "count") {
    yield* append(store, [{ kind: "user", text: "from the executable" }])
    yield* say(`count ${yield* store.count}`)
    return
  }
  const change = (text: string, kind: "user" | "asst", i: number): Change =>
    ({ messages: [{ kind, text }], key: null, nodes: [{ l: 0, i, text: `${kind}: ${text}` }], views: [], usage: [], event: null })
  yield* store.commit(change("whole", "user", 0))
  if (mode === "idle") {
    yield* say("ready")
    yield* Effect.sleep("1 hour")
    return
  }
  // The second commit stops at the statement of its node: its message is
  // written, in its open transaction.
  yield* store.commit(change("half", "asst", 1)).pipe(
    Effect.provideService(Statement.CurrentTransformer, (statement) =>
      statement.compile()[0].startsWith("insert into everchat_node")
        ? Effect.andThen(say("ready"), Effect.as(Effect.sleep("1 hour"), statement))
        : Effect.succeed(statement))
  )
})

await Effect.runPromise(program.pipe(Effect.provide(storeLayer(file, options))))
