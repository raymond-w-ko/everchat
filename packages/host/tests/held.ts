// The hosted entry with its start held at two points, for the cases of
// hosted.test.ts on a signal or a loss of the lease during the start: the
// entry's own `run`, with two seams of its own.
//
// The server's: before the bind it says "held: the bind is held" on the
// standard error, then waits for a line of its standard input (or its end);
// then the entry's own server, whose `serve` for the host's routes (the
// second that it runs: the first is the health's, which stays) says "held:
// the start is held at <address>" and waits for the next line. No
// interruption stops either wait (as a lookup of a host's name). The first
// is before the lease, the second after it.
//
// The bound's: it says "held: the limit started", then starts the entry's
// own bound. The rest is the entry's.

import { Console, Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { run, SEAMS } from "../src/main.ts"

// The next line of the standard input, or its end.
const input = Bun.stdin.stream().getReader()
const released = Effect.uninterruptible(Effect.promise(() => input.read()))

run(process.argv, {
  ...SEAMS,
  server: (listen) =>
    Layer.unwrap(
      Console.error("held: the bind is held").pipe(
        Effect.andThen(released),
        Effect.as(Layer.effect(
          HttpServer.HttpServer,
          Effect.map(Layer.build(SEAMS.server(listen)), (built) => {
            const server = Context.get(built, HttpServer.HttpServer)
            const { port } = server.address as { readonly port: number }
            let served = 0
            const serve: Parameters<typeof HttpServer.make>[0]["serve"] = (app) =>
              Effect.suspend(() => {
                served += 1
                return served === 1
                  ? server.serve(app)
                  : Console.error(`held: the start is held at http://${listen.host}:${port}`).pipe(Effect.andThen(released), Effect.andThen(server.serve(app)))
              })
            return HttpServer.make({ address: server.address, serve })
          })
        ))
      )
    ),
  limit: (ms, last) => {
    console.error("held: the limit started")
    SEAMS.limit(ms, last)
  }
})
