// The hosted entry, end to end (packages/host/src/main.ts): the host as a
// process, on a private MariaDB server, as the store's user with its real
// rights (`schema/mariadb-admin/grants.sql`), over HTTP, with a fake vendor
// on this machine. No request goes to a real model.
//
// - A keyed send, a restart, the replay: two tenants, each with a chat;
//   a message with a key into each, the turns' ends awaited; the host
//   stopped (SIGTERM) and started again; the same key again gives the same
//   numbers with `repeat`; the events of each chat, read from 0, are
//   numbered 1 to 4 with no hole, with exactly one `accepted`, each
//   event's text a literal of its own tenant (the message of `accepted`,
//   the reply of `message`); each chat's reply is the one to its own
//   message (the fake vendor answers each message by its text: a reply
//   sent to the other tenant's chat fails the case); a token of one tenant reads no chat of the other, also when it
//   names that chat; each launch ended.
// - Two processes on one schema: the second refuses to start (the guard,
//   `GuardTaken`, exit code 1) while the first serves; after the first is
//   killed (SIGKILL: its launch stays open, its lock goes with its
//   connection), a new one starts, and a message to the chat closes the
//   dead launch as a crash; the new turn's own end is awaited, by its
//   number, and the chat's events are 1 to 8 with two `accepted`.
// - The guard lost: root kills the first host's guard connection; the
//   first host prints that the lock is lost and exits with code 1; a send
//   after that line is refused (`503`, or no connection) and writes
//   nothing; then a second host starts and serves the chat.
// - The guard lost in the bind: the entry with its bind held
//   (`tests/held.ts`); root kills the guard's connection while it is held;
//   the loss line and the start of the bound on the end come before the
//   bind is let go, and then the host exits with code 1 and prints no
//   address.
// - A port that is taken: the host exits with code 1 and one line that
//   names the field `listen.host` and the platform's code, and no host.
//
// No case sleeps a fixed time: a host's start is awaited on its standard
// output (its first line, or the stream's end), its end on its process and
// its standard error (a line, or the stream's end), and a turn's end by
// R5's wait for the chat's next events, under a deadline.
//
// With `EVERCHAT_MARIADB` not there (the unit tier, the scoped check), the
// cases skip, and their name says so.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Layer, Redacted } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type Pick } from "@everchat/core/store"
import { Guard } from "@everchat/mariadb/guard"
import { session } from "@everchat/mariadb/session"
import { chatsLayerNoDatabase } from "@everchat/mariadb/store"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "@everchat/mariadb/testing"
import { make } from "@everchat/mariadb/testing/schema"
import { makeToken } from "@everchat/server/backend"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX

// The entry, by its path, and the entry with its bind held.
const ENTRY = path.join(import.meta.dir, "../src/main.ts")
const HELD_ENTRY = path.join(import.meta.dir, "held.ts")

const PICK: Pick = { vendor: "openai", model: "model-a", effort: "low", speed: "slow" }
const ORIGIN = "http://app.test"
const SECRET = crypto.getRandomValues(new Uint8Array(32))
const SECRET_HEX = Array.from(SECRET, (byte) => byte.toString(16).padStart(2, "0")).join("")

// A guard that is held, for the cases' own store, which makes the chats
// beside the host's.
const HELD = Layer.succeed(Guard, Guard.of({ held: Effect.succeed(true), lost: Effect.never }))

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// The fake vendor: each request gets a reply of text, in OpenAI's frames:
// the answer to the newest of the cases' messages (`MESSAGES`) in the
// request, so that each reply's text is known before the case runs.
const MESSAGES = ["hello from A", "hello from B", "the first message", "the second message", "the third message"]
const answerTo = (body: string): string => {
  const newest = MESSAGES.map((said) => ({ said, at: body.lastIndexOf(said) })).filter((one) => one.at >= 0).sort((x, y) => y.at - x.at)[0]
  return newest === undefined ? "no message of the cases" : `the answer to ${newest.said}`
}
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
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const said = answerTo(await request.text())
      return new Response(reply(said).map(frame).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
  })
  return { address: "http://127.0.0.1:" + server.port, stop: () => server.stop(true) }
}

const open: Array<() => unknown> = []
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close()
})

// `promise`, or "late" after `ms`: a bound, not a wait for a state.
const within = <A>(promise: Promise<A>, ms: number): Promise<A | "late"> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

// A stream's text as it comes: `seen(want)` gives the text once it holds
// `want`, or at the stream's end; `all`, the whole text at its end.
const reading = (stream: ReadableStream<Uint8Array>) => {
  let text = ""
  let done = false
  const wake: Array<() => void> = []
  const all = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true })
      for (const one of wake.splice(0)) one()
    }
    text += decoder.decode()
    done = true
    for (const one of wake.splice(0)) one()
    return text
  })()
  const seen = async (want: string) => {
    while (!text.includes(want) && !done) await new Promise<void>((resolve) => wake.push(resolve))
    return text
  }
  return { all, seen }
}

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  console.log("packages/host/tests/hosted.test.ts: " + why)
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

    // The entry `entry` as a process on the place, with `config`: its
    // standard output and its standard error as they come (`reading`).
    const launch = (at: Place, config: string, entry: string) => {
      // The kernel kills the host when this process dies, by SIGKILL too,
      // as `@everchat/mariadb/testing` does for a server (`setpriv`): no
      // host outlives its test.
      const proc = Bun.spawn(["setpriv", "--pdeathsig", "KILL", "--", process.execPath, entry, config], {
        cwd: at.root,
        stdin: "pipe",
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
      return { proc, out: reading(proc.stdout), err: reading(proc.stderr) }
    }

    // The host as a process on the place, with `config` (the place's when
    // not given): its address once it prints its first line, or, when its
    // standard output ends first, none. `err` is all of its standard
    // error, at the stream's end, and `told(line)` its text once it holds
    // `line`; `exited` its code.
    const host = async (at: Place, config = at.config) => {
      const { proc, out, err } = launch(at, config, ENTRY)
      // The first line of the standard output, or all of it at its end:
      // the entry prints one line there, or none.
      const first = await out.seen("\n")
      const address = /^http:\/\/127\.0\.0\.1:\d+\n$/.test(first) ? first.trim() : undefined
      return { proc, out: first, err: err.all, told: err.seen, exited: proc.exited, address, api: address + "/v1/chats/" }
    }
    type Host = Awaited<ReturnType<typeof host>>

    // The end of a host that did not start: its code and what it printed.
    const refused = async (h: Host) => ({ code: await h.exited, out: h.out, err: await h.err })

    // A message with a key.
    const send = async (h: Host, chat: string, auth: string, text: string, key: string) => {
      const got = await fetch(h.api + chat + "/messages", {
        method: "POST",
        headers: { authorization: "Bearer " + auth, "content-type": "application/json", "idempotency-key": key, origin: ORIGIN },
        body: JSON.stringify({ text })
      })
      return { status: got.status, body: (await got.json()) as Record<string, unknown> }
    }

    // An event as R5 gives it: its number, its type, and what it says.
    type Told = {
      n: number
      type: string
      messages?: Array<{ text: string }>
      message?: { text: string }
      turn?: number
      status?: string
    }

    // The chat's events after `after` (R5), with no wait, or with a wait of
    // `wait` seconds for the first one.
    const events = async (h: Host, chat: string, auth: string, after = 0, wait = 0) => {
      const got = await fetch(h.api + chat + `/events?after=${after}&limit=100&wait=${wait}`, { headers: { authorization: "Bearer " + auth } })
      return got.status === 200 ? ((await got.json()) as { events: Array<Told> }).events : got.status
    }

    // An event as a literal: its number, its type and its text (the
    // person's messages of `accepted`, the text of `message`, the turn of
    // `start`, the status of `end`).
    const said = (event: Told) => [
      event.n,
      event.type,
      event.messages?.map((one) => one.text).join(" | ") ?? event.message?.text ?? event.status ?? event.turn ?? null
    ]

    // The chat's events once they hold an `end` after the event `after`
    // (the turn's `accepted`): each read waits (R5's `wait`) for the
    // events after the last one seen, so no read is a fixed sleep; under a
    // deadline.
    const ended = async (h: Host, chat: string, auth: string, after: number) => {
      const all: Array<Told> = []
      for (const until = Date.now() + 10_000; Date.now() < until;) {
        const more = await within(events(h, chat, auth, all.at(-1)?.n ?? 0, 5), until - Date.now())
        if (more === "late") break
        if (!Array.isArray(more)) throw new Error(`no events: ${more}`)
        all.push(...more)
        if (all.some((event) => event.type === "end" && event.n > after)) return all
      }
      throw new Error(`the turn of the event ${after} did not end`)
    }

    // The messages of a chat (R3).
    const messages = async (h: Host, chat: string, auth: string) => {
      const got = await fetch(h.api + chat + "/messages?from=0&to=100", { headers: { authorization: "Bearer " + auth } })
      return got.status === 200 ? ((await got.json()) as { messages: Array<{ i: number; kind: string; text: string }> }).messages.map(({ i, kind, text }) => ({ i, kind, text })) : got.status
    }

    // The end of a process by `signal`, and its code.
    const stop = async (h: Host, signal: "SIGTERM" | "SIGKILL") => {
      h.proc.kill(signal)
      return await h.exited
    }

    // The launches of the place's chats, by chat and number: "<n> <why>".
    const launchesOf = async (at: Place) =>
      (await one().query(`use ${at.name}; select concat(n, ' ', coalesce(why, 'open')) from everchat_launch order by chat, n`)).trim().split("\n")

    test("a keyed send into two tenants' chats, a restart, the replay: one acceptance for each key, the events numbered with no hole, each chat's reply its own, and no read across tenants", async () => {
      const at = await place()
      const tenantA = crypto.randomUUID()
      const tenantB = crypto.randomUUID()
      const [a] = await chatsOf(at, tenantA, 1)
      const [b] = await chatsOf(at, tenantB, 1)
      const authA = await token(tenantA, [a!])
      const authB = await token(tenantB, [b!])

      const first = await host(at)
      expect({ out: first.out, address: first.address !== undefined }).toEqual({ out: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\n$/), address: true })
      expect(await send(first, a!, authA, "hello from A", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      expect(await send(first, b!, authB, "hello from B", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, a!, authA, 1)
      await ended(first, b!, authB, 1)
      expect(await stop(first, "SIGTERM")).toBe(130)
      expect(await first.err).toBe("")

      const second = await host(at)
      expect(second.address !== undefined).toBe(true)
      expect(await send(second, a!, authA, "hello from A", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      expect(await send(second, b!, authB, "hello from B", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      // Each chat's events, numbered with no hole, each with its own
      // tenant's text.
      for (const [chat, auth, own] of [[a!, authA, "A"], [b!, authB, "B"]] as const) {
        const all = await events(second, chat, auth)
        if (!Array.isArray(all)) throw new Error(`no events: ${all}`)
        expect(all.map(said)).toEqual([[1, "accepted", `hello from ${own}`], [2, "start", 1], [3, "message", `the answer to hello from ${own}`], [4, "end", "done"]])
      }
      expect(await messages(second, a!, authA)).toEqual([{ i: 0, kind: "user", text: "hello from A" }, { i: 1, kind: "asst", text: "the answer to hello from A" }])
      expect(await messages(second, b!, authB)).toEqual([{ i: 0, kind: "user", text: "hello from B" }, { i: 1, kind: "asst", text: "the answer to hello from B" }])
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
      // Its diagnostics: the gate's answer to each of the five reads and
      // sends across tenants, and nothing else.
      const told = (await second.err).trimEnd().split("\n").map((line) => / message="([^"]*)" route=(\S+) status=(\d+) error=(\S+)$/.exec(line)?.slice(1).join(" ") ?? line)
      expect(told).toEqual(["R3", "R5", "R3", "R5", "R1"].map((route) => `the gate's answer ${route} 404 no_chat`))

      // Each launch ended by its unload at the host's stop, and none as a
      // crash.
      expect((await launchesOf(at)).sort()).toEqual(["1 exit", "1 exit", "2 exit", "2 exit"])
    }, SLOW)

    test("two processes on one schema: the second refuses to start while the first serves; after the first is killed a new one starts, closes the dead launch as a crash, and its turn's own end comes after the first's", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const first = await host(at)
      expect(first.address !== undefined).toBe(true)
      expect(await send(first, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, chat!, auth, 1)

      const second = await refused(await host(at))
      expect(second).toEqual({ code: 1, out: "", err: `everchat host: another process holds the lock everchat-${at.name}: one process at a time serves a schema\n` })

      // The first is killed: its launch stays open, and its lock goes with
      // its connection, once the server sees the end of it.
      expect(await stop(first, "SIGKILL")).not.toBe(0)
      let third: Host | undefined
      for (let k = 0; k < 20; k++) {
        third = await host(at)
        if (third.address !== undefined) break
        expect(await refused(third)).toEqual({ code: 1, out: "", err: `everchat host: another process holds the lock everchat-${at.name}: one process at a time serves a schema\n` })
      }
      expect(third?.address !== undefined).toBe(true)
      expect(await send(third!, chat!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      // The new turn's own end: after its `accepted`, the event 5.
      const all = await ended(third!, chat!, auth, 5)
      expect(all.map((event) => [event.n, event.type])).toEqual([
        [1, "accepted"],
        [2, "start"],
        [3, "message"],
        [4, "end"],
        [5, "accepted"],
        [6, "start"],
        [7, "message"],
        [8, "end"]
      ])
      expect(await messages(third!, chat!, auth)).toEqual([
        { i: 0, kind: "user", text: "the first message" },
        { i: 1, kind: "asst", text: "the answer to the first message" },
        { i: 2, kind: "user", text: "the second message" },
        { i: 3, kind: "asst", text: "the answer to the second message" }
      ])
      expect(await stop(third!, "SIGTERM")).toBe(130)
      expect(await launchesOf(at)).toEqual(["1 crash", "2 exit"])
    }, SLOW)

    test("the guard lost: root kills the first host's guard connection; the first host says that the lock is lost and exits with code 1, its launch ended; then a second host starts and serves the chat", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])
      const lock = `everchat-${at.name}`

      const first = await host(at)
      expect(first.address !== undefined).toBe(true)
      expect(await send(first, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, chat!, auth, 1)

      // The guard's connection, as root sees it, killed.
      const holder = (await one().query(`select is_used_lock('${lock}')`)).trim()
      expect(holder).toMatch(/^\d+$/)
      await one().query(`kill ${holder}`)
      const loss = `everchat host: the lock ${lock} is lost (its connection ended): this process is no longer the one process on the schema, and stops\n`
      expect(await within(first.told(loss), 15_000)).toBe(loss)
      // After the line, a send is refused: `503 busy` while the host ends,
      // or no connection once it has ended.
      const late = await fetch(first.api + chat + "/messages", {
        method: "POST",
        headers: { authorization: "Bearer " + auth, "content-type": "application/json", "idempotency-key": "key-late", origin: ORIGIN },
        body: JSON.stringify({ text: "the third message" })
      }).then((got) => got.status, () => "no connection")
      expect([503, "no connection"]).toContain(late)
      // The first ends by itself, by the watch: the bound only fails a
      // host that does not.
      expect(await within(first.exited, 15_000)).toBe(1)
      expect(await first.err).toBe(loss)
      // Its chat was unloaded at its end: its launch ended, not left open.
      expect(await launchesOf(at)).toEqual(["1 exit"])

      const second = await host(at)
      expect(second.address !== undefined).toBe(true)
      // The refused send wrote nothing: the chat holds the first turn alone.
      const before = await events(second, chat!, auth)
      if (!Array.isArray(before)) throw new Error(`no events: ${before}`)
      expect(before.map(said)).toEqual([[1, "accepted", "the first message"], [2, "start", 1], [3, "message", "the answer to the first message"], [4, "end", "done"]])
      expect(await messages(second, chat!, auth)).toEqual([
        { i: 0, kind: "user", text: "the first message" },
        { i: 1, kind: "asst", text: "the answer to the first message" }
      ])
      expect(await send(second, chat!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      const all = await ended(second, chat!, auth, 5)
      expect(all.map(said)).toEqual([
        [1, "accepted", "the first message"],
        [2, "start", 1],
        [3, "message", "the answer to the first message"],
        [4, "end", "done"],
        [5, "accepted", "the second message"],
        [6, "start", 2],
        [7, "message", "the answer to the second message"],
        [8, "end", "done"]
      ])
      expect(await stop(second, "SIGTERM")).toBe(130)
      expect(await launchesOf(at)).toEqual(["1 exit", "2 exit"])
    }, SLOW)

    test("the guard lost in the bind: the loss line and the bound on the end come at once, while the bind is held; then code 1, and no address", async () => {
      const at = await place()
      const lock = `everchat-${at.name}`
      const held = launch(at, at.config, HELD_ENTRY)
      // The guard is taken before the bind, so it is held here.
      expect(await within(held.err.seen("held: the bind is held\n"), 15_000)).toBe("held: the bind is held\n")
      const holder = (await one().query(`select is_used_lock('${lock}')`)).trim()
      expect(holder).toMatch(/^\d+$/)
      await one().query(`kill ${holder}`)
      // The loss line and the bound's start, while the bind is still held.
      const told = [
        "held: the bind is held",
        `everchat host: the lock ${lock} is lost (its connection ended): this process is no longer the one process on the schema, and stops`,
        "held: the limit started"
      ].map((line) => line + "\n").join("")
      expect(await within(held.err.seen("held: the limit started\n"), 15_000)).toBe(told)
      // The bind let go: the start ends there, with no address.
      held.proc.stdin.end()
      expect(await within(held.proc.exited, 15_000)).toBe(1)
      expect(await held.out.all).toBe("")
      expect(await held.err.all).toBe(told)
      expect(await launchesOf(at)).toEqual([""])
    }, SLOW)

    test("a port that is taken: the host exits with code 1 and one line that names listen.host and the platform's code, and not the host; its guard is freed", async () => {
      const at = await place()
      const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") })
      open.push(() => taken.stop(true))
      const config = path.join(at.root, "taken.json")
      fs.writeFileSync(config, JSON.stringify({
        store: { server: { socket: one().socket }, schema: at.name, pool: 4 },
        listen: { host: "127.0.0.1", port: taken.port },
        origins: [ORIGIN]
      }))
      const got = await refused(await host(at, config))
      expect(got).toEqual({ code: 1, out: "", err: `everchat host: the server could not listen at listen.host, port ${taken.port} (EADDRINUSE)\n` })
      expect((await one().query(`select is_used_lock('everchat-${at.name}')`)).trim()).toBe("NULL")
    }, SLOW)
  })
}
