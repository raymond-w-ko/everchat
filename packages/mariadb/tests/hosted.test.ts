// The hosted entry, end to end (packages/local/src/hosting.ts): the host as
// a process, on a private MariaDB server, as the store's user with its real
// rights (`schema/mariadb-admin/grants.sql`), over HTTP, with a fake vendor
// on this machine. No request goes to a real model.
//
// - A keyed send, a restart, the replay: two tenants, each with a chat;
//   a message with a key into each, the turns' ends awaited; the host
//   stopped (SIGTERM) and started again; the same key again gives the same
//   numbers with `repeat`; the events of each chat, read from 0, are
//   numbered 1, 2, ... with no hole, with exactly one `accepted`; the two
//   chats' messages have the same numbers (0, 1) and each its own text;
//   a token of one tenant reads no chat of the other, also when it names
//   that chat; each launch ended.
// - Two processes on one schema: the second refuses to start (the guard,
//   `GuardTaken`, exit code 1) while the first serves; after the first is
//   killed (SIGKILL: its launch stays open, its lock goes with its
//   connection), a new one starts, and a message to the chat closes the
//   dead launch as a crash.
//
// With `EVERCHAT_MARIADB` not there (the unit tier, the scoped check), the
// cases skip, and their name says so.

import { afterEach, beforeAll, afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer, Redacted } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type Pick } from "@everchat/core/store"
import { makeToken } from "@everchat/server/backend"
import { chatsLayerNoDatabase } from "../src/mariadb.ts"
import { session } from "../src/session.ts"
import { HELD } from "./harness.ts"
import { make } from "./schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "./server.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX

// The entry, by its path: no import of the local build.
const HOSTING = path.join(import.meta.dir, "../../local/src/hosting.ts")

const PICK: Pick = { vendor: "openai", model: "model-a", effort: "low", speed: "slow" }
const ORIGIN = "http://app.test"
const SECRET = crypto.getRandomValues(new Uint8Array(32))
const SECRET_HEX = Array.from(SECRET, (byte) => byte.toString(16).padStart(2, "0")).join("")

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The fake vendor: each request gets a reply of text, in OpenAI's frames.
const frame = (event: Record<string, unknown>) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`
const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 105 }
const reply = (said: string) => [
  { type: "response.output_text.delta", delta: said },
  {
    type: "response.completed",
    response: {
      id: "resp_1",
      status: "completed",
      output: [{ id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: said, annotations: [] }] }],
      usage,
      service_tier: "default"
    }
  }
]
const vendor = () => {
  let count = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      await request.text()
      count += 1
      return new Response(reply(`answer ${count}`).map(frame).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
  })
  return { address: "http://127.0.0.1:" + server.port, stop: () => server.stop(true) }
}

const open: Array<() => unknown> = []
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close()
})

// All the bytes of a stream, as they come.
const collect = (stream: ReadableStream<Uint8Array>) => {
  const got = { text: "" }
  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) got.text += decoder.decode(chunk, { stream: true })
  })()
  return got
}

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/mariadb/tests/hosted.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)})`)
  })
}

for (const server of PATHS) {
  describe(`the hosted entry on MariaDB ${versionOf(server)} (${server})`, () => {
    let started: Server | undefined
    let fake: ReturnType<typeof vendor> | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      fake = vendor()
    }, SLOW)
    afterAll(async () => {
      fake?.stop()
      await started?.stop()
    }, SLOW)
    const one = (): Server => {
      if (started === undefined) throw new Error("the file's server did not start")
      return started
    }

    // A schema of its own, its config file, and a home with no gateway
    // file.
    const place = async () => {
      const name = named()
      await make(one(), name)
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"))
      const config = path.join(root, "config.json")
      fs.writeFileSync(config, JSON.stringify({
        store: { server: { socket: one().socket }, schema: name, pool: 4 },
        listen: { host: "127.0.0.1", port: 0 },
        origins: [ORIGIN]
      }))
      return { name, root, config }
    }
    type Place = Awaited<ReturnType<typeof place>>

    // `count` new chats of `tenant` in the place, by `Chats.make`.
    const chatsOf = (at: Place, tenant: string, count: number) =>
      Effect.runPromise(Effect.gen(function*() {
        const chats = yield* Chats
        return yield* Effect.forEach(Array.from({ length: count }), () => chats.make(tenant, PICK))
      }).pipe(Effect.provide(chatsLayerNoDatabase.pipe(Layer.provide(HELD), Layer.provide(session({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: at.name }))))))

    const token = (tenant: string, chats: ReadonlyArray<string>) =>
      Effect.runPromise(Effect.orDie(makeToken(Redacted.make(SECRET), { tenant, chats: [...chats], exp: Math.floor(Date.now() / 1000) + 600 })))

    // The host as a process on the place: its address once it prints it,
    // or its end (its code and what it printed) when it ends first.
    const host = async (at: Place) => {
      // The kernel kills the host when this process dies, by SIGKILL too,
      // as `./server.ts` does for a server (`setpriv`): no host outlives
      // its test.
      const proc = Bun.spawn(["setpriv", "--pdeathsig", "KILL", "--", process.execPath, HOSTING, at.config], {
        cwd: at.root,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          HOME: at.root,
          EVERCHAT_GATEWAY_URL: fake!.address,
          EVERCHAT_GATEWAY_KEY: "test-key",
          EVERCHAT_MARIADB_USER: USER,
          EVERCHAT_MARIADB_PASSWORD: PASSWORD,
          EVERCHAT_HOST_SECRET: SECRET_HEX
        }
      })
      open.push(async () => {
        proc.kill("SIGKILL")
        await proc.exited
      })
      const out = collect(proc.stdout)
      const err = collect(proc.stderr)
      const end = { code: null as number | null }
      void proc.exited.then((code) => {
        end.code = code
      })
      for (const until = Date.now() + 15_000; !out.text.includes("\n") && end.code === null && Date.now() < until;) await sleep(10)
      if (end.code !== null) await sleep(50)
      const address = /^http:\/\/127\.0\.0\.1:\d+\n$/.test(out.text) ? out.text.trim() : undefined
      return { proc, out, err, end, address, api: address + "/v1/chats/" }
    }
    type Host = Awaited<ReturnType<typeof host>>

    // A message with a key.
    const send = async (h: Host, chat: string, auth: string, text: string, key: string) => {
      const got = await fetch(h.api + chat + "/messages", {
        method: "POST",
        headers: { authorization: "Bearer " + auth, "content-type": "application/json", "idempotency-key": key, origin: ORIGIN },
        body: JSON.stringify({ text })
      })
      return { status: got.status, body: (await got.json()) as Record<string, unknown> }
    }

    // The chat's events after `after` (R5, no wait).
    const events = async (h: Host, chat: string, auth: string, after = 0) => {
      const got = await fetch(h.api + chat + `/events?after=${after}&limit=100`, { headers: { authorization: "Bearer " + auth } })
      return got.status === 200 ? ((await got.json()) as { events: Array<{ n: number; type: string }> }).events : got.status
    }

    // Waits until the chat's events hold an `end`; its events.
    const ended = async (h: Host, chat: string, auth: string) => {
      for (const until = Date.now() + 10_000; Date.now() < until; await sleep(20)) {
        const all = await events(h, chat, auth)
        if (Array.isArray(all) && all.some((event) => event.type === "end")) return all
      }
      throw new Error("the turn did not end")
    }

    // The messages of a chat (R3).
    const messages = async (h: Host, chat: string, auth: string) => {
      const got = await fetch(h.api + chat + "/messages?from=0&to=100", { headers: { authorization: "Bearer " + auth } })
      return got.status === 200 ? ((await got.json()) as { messages: Array<{ i: number; kind: string; text: string }> }).messages.map(({ i, kind, text }) => ({ i, kind, text })) : got.status
    }

    // The end of a process by `signal`, and its code.
    const stop = async (h: Host, signal: "SIGTERM" | "SIGKILL") => {
      h.proc.kill(signal)
      return await h.proc.exited
    }

    test("a keyed send into two tenants' chats, a restart, the replay: one acceptance for each key, the events numbered with no hole, the same message numbers in each chat, and no read across tenants", async () => {
      const at = await place()
      const tenantA = crypto.randomUUID()
      const tenantB = crypto.randomUUID()
      const [a] = await chatsOf(at, tenantA, 1)
      const [b] = await chatsOf(at, tenantB, 1)
      const authA = await token(tenantA, [a!])
      const authB = await token(tenantB, [b!])

      const first = await host(at)
      expect({ code: first.end.code, err: first.err.text, address: first.address !== undefined }).toEqual({ code: null, err: "", address: true })
      const sentA = await send(first, a!, authA, "hello from A", "key-1")
      const sentB = await send(first, b!, authB, "hello from B", "key-1")
      expect(sentA).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      expect(sentB).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, a!, authA)
      await ended(first, b!, authB)
      expect(await stop(first, "SIGTERM")).toBe(130)

      const second = await host(at)
      expect(second.address !== undefined).toBe(true)
      expect(await send(second, a!, authA, "hello from A", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      expect(await send(second, b!, authB, "hello from B", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      for (const [chat, auth] of [[a!, authA], [b!, authB]] as const) {
        const all = await events(second, chat, auth)
        if (!Array.isArray(all)) throw new Error(`no events: ${all}`)
        expect(all.map((event) => event.n)).toEqual(all.map((_, k) => k + 1))
        expect(all.filter((event) => event.type === "accepted").length).toBe(1)
        expect(all.map((event) => event.type)).toEqual(["accepted", "start", "message", "end"])
      }
      expect(await messages(second, a!, authA)).toEqual([{ i: 0, kind: "user", text: "hello from A" }, { i: 1, kind: "asst", text: expect.stringMatching(/^answer \d+$/) }])
      expect(await messages(second, b!, authB)).toEqual([{ i: 0, kind: "user", text: "hello from B" }, { i: 1, kind: "asst", text: expect.stringMatching(/^answer \d+$/) }])
      // A token of one tenant opens no chat of the other: the answer of a
      // chat that is not there.
      expect(await messages(second, a!, authB)).toBe(404)
      expect(await events(second, b!, authA)).toBe(404)
      // Nor does a token of one tenant that names the other's chat: the
      // store finds a chat by its tenant and its UUID.
      const forged = await token(tenantB, [a!])
      expect(await messages(second, a!, forged)).toBe(404)
      expect(await events(second, a!, forged)).toBe(404)
      expect((await send(second, a!, forged, "from B", "key-2")).status).toBe(404)
      expect(await stop(second, "SIGTERM")).toBe(130)

      // Each launch ended by its unload at the host's stop, and none as a
      // crash.
      const launches = (await one().query(`use ${at.name}; select concat(n, ' ', coalesce(why, 'open')) from everchat_launch order by chat, n`)).trim().split("\n")
      expect(launches).toEqual(["1 exit", "2 exit", "1 exit", "2 exit"])
    }, SLOW)

    test("two processes on one schema: the second refuses to start while the first serves; after the first is killed a new one starts, and closes the dead launch as a crash", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const first = await host(at)
      expect(first.address !== undefined).toBe(true)
      expect((await send(first, chat!, auth, "one", "key-1")).status).toBe(200)
      await ended(first, chat!, auth)

      const second = await host(at)
      expect({ code: second.end.code, out: second.out.text }).toEqual({ code: 1, out: "" })
      expect(second.err.text).toContain(`another process holds the lock everchat-${at.name}`)

      // The first is killed: its launch stays open, and its lock goes with
      // its connection.
      expect(await stop(first, "SIGKILL")).not.toBe(0)
      let third: Host | undefined
      for (const until = Date.now() + 10_000; Date.now() < until; await sleep(50)) {
        third = await host(at)
        if (third.address !== undefined) break
      }
      expect(third?.address !== undefined).toBe(true)
      expect(await send(third!, chat!, auth, "two", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      await ended(third!, chat!, auth)
      expect(await stop(third!, "SIGTERM")).toBe(130)
      const launches = (await one().query(`use ${at.name}; select concat(n, ' ', coalesce(why, 'open')) from everchat_launch order by n`)).trim().split("\n")
      expect(launches).toEqual(["1 crash", "2 exit"])
    }, SLOW)
  })
}
