// Health
// ======
// R13: the health of a host, `GET /health`, for the check of a load
// balancer (docs/host.md, section 3, "R13: the health"), and what a host
// that listens answers while it does not serve yet.
//
// `withHealth(server, origins, health)` takes the HTTP server of a caller
// that listens before it can serve (packages/host: it waits for the lease of
// the deployment), and gives the server that `serve` (serve.ts) then runs
// on:
//
// - From the call on, the server answers: R13 by `health()`, read at each
//   request, and every other request, of any path and method, with `503
//   busy` and `retry-after: 1` (`busyAnswer`: with the headers for its
//   origin), with no work.
// - Once `serve` serves over the server given, every request is that
//   layer's, but R13, which is answered here, before the gate: it takes no
//   token, no place and no line of the log, so a check that comes every few
//   seconds gets its answer at any load. After that layer's end the server
//   answers as before it, until the scope of this effect closes.
//
// R13's answer: `{"status": <health>}`, `200` for `waiting` and `serving`,
// `503` for `ending`. `waiting` is healthy on purpose: a deploy that waits
// for the new process to be healthy before it stops the old one, which holds
// the lease, would else never end. It says nothing of the database, which
// may be away for a moment: no check of a load balancer should stop a host
// for that. Another method on its path is not R13.

import { Effect, type Scope } from "effect"
import { HttpServer, HttpServerRequest, type HttpServerResponse } from "effect/http"
import { busyAnswer, jsonAnswer, pathOf } from "./http.ts"

// R13's path.
export const HEALTH = "/health"

// The health of a host: it waits and does not serve yet, it serves, or it
// ends and will not serve again.
export type Health = "waiting" | "serving" | "ending"

export const withHealth = Effect.fnUntraced(function*(
  server: HttpServer.HttpServer["Service"],
  origins: ReadonlyArray<string>,
  health: () => Health
): Effect.fn.Return<HttpServer.HttpServer["Service"], never, Scope.Scope> {
  const over = <E, R>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> => {
      if (request.method !== "GET" || pathOf(request.url) !== HEALTH) return app
      const status = health()
      return Effect.succeed(jsonAnswer({ status }, status === "ending" ? 503 : 200))
    })
  yield* server.serve(over(Effect.map(HttpServerRequest.HttpServerRequest, (request) => busyAnswer(request, origins))))
  return HttpServer.make({
    address: server.address,
    serve: (app, middleware) => middleware === undefined ? server.serve(over(app)) : server.serve(over(app), middleware)
  })
})
