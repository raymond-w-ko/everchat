// The hosted entry with its bind held, for the case "the lease lost in the
// bind" of hosted.test.ts: the entry's own `run`, with two seams of its
// own. The server's: it says "held: the bind is held" on the standard
// error, then waits, and no interruption stops the wait (as a lookup of a
// host's name), until its standard input gives a line or ends; then the
// entry's own server. The bound's: it says "held: the limit started", then
// starts the entry's own bound. The rest is the entry's.

import { Console, Effect, Layer } from "effect"
import { run, SEAMS } from "../src/main.ts"

const released = Bun.stdin.stream().getReader().read()

run(process.argv, {
  server: (listen) =>
    Layer.unwrap(
      Console.error("held: the bind is held").pipe(
        Effect.andThen(Effect.uninterruptible(Effect.promise(() => released))),
        Effect.as(SEAMS.server(listen))
      )
    ),
  limit: (ms, last) => {
    console.error("held: the limit started")
    SEAMS.limit(ms, last)
  }
})
