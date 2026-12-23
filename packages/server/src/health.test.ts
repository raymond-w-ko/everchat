// Tests of the health (health.ts), on a real Bun server at 127.0.0.1 and a
// port that the system picks: what a host answers before it serves, while it
// serves and after. A host that waits for its lease, end to end:
// packages/host/tests/hosted.test.ts.

import { expect, test } from "bun:test"
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { HttpMiddleware, HttpServer, HttpServerResponse } from "effect/http"
import { ERRORS } from "./http.ts"
import { type Health, withHealth } from "./index.ts"

const ORIGIN = "https://app.example"
const BUSY = JSON.stringify({ error: "busy", message: ERRORS.busy.message })

test("the health and the rest: before the routes serve, while they do and after them; R13 is `GET /health` alone, with any query, read at each request", async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    let health: Health = "waiting"
    const server = Context.get(yield* Layer.build(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })), HttpServer.HttpServer)
    const fronted = yield* withHealth(server, [ORIGIN], () => health)
    const { port } = fronted.address as { readonly port: number }
    const ask = (method: string, path: string, headers: Record<string, string> = {}) =>
      Effect.promise(async () => {
        const got = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers })
        return [got.status, await got.text(), got.headers.get("retry-after"), got.headers.get("access-control-allow-origin")]
      })
    const busy = [503, BUSY, "1", null]

    expect(yield* ask("GET", "/health")).toEqual([200, `{"status":"waiting"}`, null, null])
    expect(yield* ask("GET", "/health?from=balancer")).toEqual([200, `{"status":"waiting"}`, null, null])
    for (const [method, path] of [["POST", "/health"], ["GET", "/health/"], ["GET", "/"], ["POST", "/v1/chats"]] as const) {
      expect([path, yield* ask(method, path)]).toEqual([path, busy])
    }
    // The page's script reads the answer only with its origin's header.
    expect(yield* ask("GET", "/", { origin: ORIGIN })).toEqual([503, BUSY, "1", ORIGIN])
    expect(yield* ask("GET", "/", { origin: "https://other.example" })).toEqual(busy)

    // The routes, with a middleware of the caller's too, which is passed on.
    let seen = 0
    const counts = HttpMiddleware.make((app) => Effect.andThen(Effect.sync(() => void (seen += 1)), app))
    for (const middleware of [undefined, counts]) {
      const scope = yield* Scope.make()
      const app = Effect.succeed(HttpServerResponse.text("a route"))
      yield* (middleware === undefined ? fronted.serve(app) : fronted.serve(app, middleware)).pipe(Effect.provideService(Scope.Scope, scope))
      health = "serving"
      expect(yield* ask("GET", "/")).toEqual([200, "a route", null, null])
      expect(yield* ask("POST", "/health")).toEqual([200, "a route", null, null])
      expect(yield* ask("GET", "/health")).toEqual([200, `{"status":"serving"}`, null, null])
      health = "ending"
      expect(yield* ask("GET", "/health")).toEqual([503, `{"status":"ending"}`, null, null])
      expect(yield* ask("GET", "/")).toEqual([200, "a route", null, null])
      expect(seen).toBe(middleware === undefined ? 0 : 5)
      yield* Scope.close(scope, Exit.void)
      expect(yield* ask("GET", "/")).toEqual(busy)
      expect(yield* ask("GET", "/health")).toEqual([503, `{"status":"ending"}`, null, null])
    }
  })))
})
