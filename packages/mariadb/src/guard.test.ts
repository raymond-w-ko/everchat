// Tests of the guard (guard.ts) and of the product's layer of the store
// (`chatsLayer` of mariadb.ts), which runs the start's check, then takes
// the guard. On each server that `EVERCHAT_MARIADB` names, one server for
// the file, each case on a schema of its own, as the store's user:
//
// - the guard: a second take of one schema's lock fails with `GuardTaken`
//   while the first holds it, another schema's passes, and after the
//   first's end the lock is free; `held` is true, and false once the
//   guard's connection is killed (the server then frees the lock);
// - the layer: a schema that differs from its files fails the build with
//   `WrongSchema`, and takes no lock; a second layer on one schema fails
//   with `GuardTaken`;
// - the takeover: with the guard held, a launch that is not ended is closed
//   as a crash by the next store of its chat; with the guard lost, it is
//   refused as live (`LaunchLive`), and the chat keeps its launch.
//
// Two processes on one schema: packages/mariadb/tests/hosted.test.ts. With
// the variable not there (the unit tier, the scoped check), the cases
// skip, and their name says so; set with no path in it, one case fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Redacted, Scope } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type LaunchInput, type Pick } from "@everchat/core/store"
import { make, texts } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { client } from "./client.ts"
import { lockName, takeGuard } from "./guard.ts"
import { chatsLayer } from "./mariadb.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX

const PICK: Pick = { vendor: "vendor-a", model: "model-a", effort: "medium", speed: "slow" }
const LAUNCH: LaunchInput = { pid: process.pid, host: "host-a", cwd: "/work", version: "0.0.0-test", runTag: "tag" }

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// How an effect ended: "ok", the failure's tag, or a defect.
const ended = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return "ok"
  const reason = exit.cause.reasons[0]
  if (reason?._tag === "Fail") {
    const error = reason.error
    return typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : String(error)
  }
  return "defect " + String(exit.cause)
}

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/mariadb/src/guard.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)})`)
  })
}

for (const server of PATHS) {
  describe(`the guard on MariaDB ${versionOf(server)} (${server})`, () => {
    let started: Server | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
    }, SLOW)
    afterAll(async () => {
      await started?.stop()
    }, SLOW)

    const one = (): Server => {
      if (started === undefined) throw new Error("the file's server did not start")
      return started
    }
    const schema = async () => {
      const name = named()
      await make(one(), name)
      return name
    }
    const options = (name: string) => ({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: name })
    // The connection that holds a schema's lock, as root sees it: its id,
    // or "NULL".
    const holder = async (name: string) => (await one().query(`select is_used_lock('${lockName(name)}')`)).trim()

    test("a second take of a schema's lock fails with GuardTaken while the first holds it; another schema's passes; after the first's end the lock is free; held is true, and false once the guard's connection is killed", async () => {
      const a = await schema()
      const b = await schema()
      const layer = (name: string) => Layer.fresh(client(options(name)))
      // The guard of `name` over a client of its own, both in the scope.
      const take = (name: string) => Effect.flatMap(Layer.build(layer(name)), (context) => takeGuard(name).pipe(Effect.provide(context)))
      const got = await Effect.runPromise(Effect.gen(function*() {
        const first = yield* Scope.make()
        const guard = yield* take(a).pipe(Scope.provide(first))
        const second = ended(yield* Effect.exit(Effect.scoped(take(a))))
        const other = ended(yield* Effect.exit(Effect.scoped(take(b))))
        const heldBefore = yield* guard.held
        const holding = yield* Effect.promise(() => holder(a))
        yield* Effect.promise(() => one().query(`kill ${holding}`))
        const heldAfter = yield* guard.held
        const freed = yield* Effect.promise(() => holder(a))
        yield* Scope.close(first, Exit.void)
        const third = ended(yield* Effect.exit(Effect.scoped(take(a))))
        return { second, other, heldBefore, holding, heldAfter, freed, third }
      }))
      expect(got).toEqual({ second: "GuardTaken", other: "ok", heldBefore: true, holding: expect.stringMatching(/^\d+$/), heldAfter: false, freed: "NULL", third: "ok" })
      // The end of a guard frees its lock: no connection holds one.
      expect(await holder(a)).toBe("NULL")
      expect(await holder(b)).toBe("NULL")
    }, SLOW)

    test("the store's layer: a schema that differs from its files fails the build with WrongSchema and takes no lock; a second layer on one schema fails with GuardTaken; after the first's end a new one builds", async () => {
      const wrong = await schema()
      await one().query(`use ${wrong}; alter table everchat_msg add column extra int`)
      const differs = await Effect.runPromise(Effect.exit(Effect.scoped(Layer.build(chatsLayer(options(wrong), texts())))))
      expect(ended(differs)).toBe("WrongSchema")
      expect(await holder(wrong)).toBe("NULL")

      const name = await schema()
      const got = await Effect.runPromise(Effect.gen(function*() {
        const first = yield* Scope.make()
        yield* Layer.build(chatsLayer(options(name), texts())).pipe(Scope.provide(first))
        const held = yield* Effect.promise(() => holder(name))
        const second = ended(yield* Effect.exit(Effect.scoped(Layer.build(chatsLayer(options(name), texts())))))
        yield* Scope.close(first, Exit.void)
        const third = ended(yield* Effect.exit(Effect.scoped(Layer.build(chatsLayer(options(name), texts())))))
        return { held, second, third }
      }))
      expect(got).toEqual({ held: expect.stringMatching(/^\d+$/), second: "GuardTaken", third: "ok" })
      expect(await holder(name)).toBe("NULL")
    }, SLOW)

    test("the takeover: with the guard held, a launch that is not ended is closed as a crash by the next store of its chat; with the guard lost, it is refused as live and the chat keeps its open launch", async () => {
      const name = await schema()
      const tenant = crypto.randomUUID()
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const chats = yield* Chats
        const chat = yield* chats.make(tenant, PICK)
        // Each launch's scope is never closed: its launch stays open.
        const left = yield* Scope.make()
        yield* chats.store(tenant, chat, LAUNCH).pipe(Scope.provide(left))
        const taken = yield* chats.store(tenant, chat, { ...LAUNCH, pid: process.pid + 1 }).pipe(Scope.provide(left))
        yield* Effect.promise(async () => one().query(`kill ${await holder(name)}`))
        const refused = ended(yield* Effect.exit(Effect.scoped(chats.store(tenant, chat, { ...LAUNCH, pid: process.pid + 2 }))))
        const launches = (yield* (yield* chats.reads(tenant, chat)).launches(10)).map(({ id, ended, why }) => ({ id, open: ended === null, why }))
        return { taken: taken.launch.id, refused, launches }
      }).pipe(Effect.provide(chatsLayer(options(name), texts())))))
      expect(got).toEqual({
        taken: 2,
        refused: "LaunchLive",
        launches: [{ id: 2, open: true, why: null }, { id: 1, open: false, why: "crash" }]
      })
    }, SLOW)
  })
}

