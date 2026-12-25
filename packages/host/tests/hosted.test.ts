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
//   The lease is then at epoch 2: the second took it after the first
//   released it.
// - A backend with nothing but HTTP and the secret: while the host serves,
//   it makes a chat for each of two tenants at once, each asked twice; an
//   access token for its chat sends a message; R12 gives the turn's token
//   use as the fake vendor told it, to the chat's tenant only; after a
//   restart the same request gives the same chat, and R12 the same entries.
// - Two processes on one schema: the second waits for the lease (its line
//   on the standard error) and serves nothing while the first serves;
//   after the first is killed (SIGKILL: its launch stays open, and its
//   lease runs until its `until`), the second takes it (epoch 2), serves,
//   and a message to the chat closes the dead launch as a crash; the new
//   turn's own end is awaited, by its number, and the chat's events are 1
//   to 8 with two `accepted`.
// - A paused past its lease, with a turn in flight (the fake vendor holds
//   its reply): A is stopped (SIGSTOP); B takes the lease (epoch 2) once
//   A's `until` has passed, and writes (a message into another chat); the
//   held reply is let go and A resumes (SIGCONT): A says that the lease is
//   lost and exits with code 1, and A writes nothing after B's take: no
//   reply of its turn, no end of its turn, no end of its launch (the
//   unload's write is refused too), no diagnostic. B's start loaded that
//   chat by itself: it closed A's launch as a crash, and gave the turn's
//   reply; the chat's rows are the same after A's resume.
// - A takeover waits for a write in flight: root holds a chat's row; A's
//   write of a message passes the fence and waits for the row; root's end
//   of A's lease (an update of the lease's row) waits behind A's write
//   (the server's list of its threads says so), and B, which waits for the
//   lease, does not take it; root lets the row go: A's message commits
//   (its answer `200`, with its turn's start, in one commit), then the
//   lease ends, then B takes it (epoch 2); A writes nothing more (no
//   reply, no end of its turn or of its launch), says that the lease is
//   lost, and exits with code 1; B gives the reply.
// - Different chats at the same time under one lease: root holds the row
//   of one chat; A's message into it waits, while A's message into another
//   chat commits (`200`); root lets the row go, and the first commits.
// - The hand-over at SIGTERM: B waits for the lease; A is stopped by
//   SIGTERM (code 130): its chats unloaded, its launch ended (`exit`), and
//   the lease released; B takes it within 2 s of the signal (epoch 2),
//   and serves:
//   the key again gives `repeat`, and a new message its turn.
// - A deploy and a crash with a turn in flight: A's turn waits for the
//   vendor's reply, B for the lease; A is ended by SIGTERM, or by SIGKILL;
//   B goes on with the turn at its start, with no send: one reply, one
//   `accepted`, and two requests to the vendor.
// - A drain at SIGTERM that waits on the store: root holds the rows of six
//   chats; A's unload of each (its launch's end) waits 1 s; at the bound (the
//   lease's time from the signal) A ends its connection on the server,
//   releases the lease and exits with code 1; B takes the lease while root
//   still holds the rows; A's launches stay open.
// - A holder stopped inside a write: A's message passes the fence and
//   waits for the chat's row; A is stopped (SIGSTOP) and root lets the row
//   go; the server ends A's idle transaction after the session's bound,
//   and B takes the lease while A is still stopped; A, resumed, exits with
//   code 1, and its message is not in the log.
// - The lease lost: root gives the lease to another owner; the first
//   host's next renew finds it, the host says that the lease is lost and
//   exits with code 1; a send after that line is refused (`503`, or no
//   connection) and writes nothing; its launch stays open (its end is
//   refused). Then root ends that lease, and a second host takes it
//   (epoch 3), closes the first launch as a crash, and serves the chat.
// - The lease lost in the start: the entry with its start held
//   (`tests/held.ts`), first in the bind, where no lease is taken yet, then
//   after the take; root gives the lease to another owner while it is held
//   there; the loss line, the start of the bound on the end and a health of
//   503 come before the start is let go, and then the host exits with code
//   1 and prints no address.
// - SIGTERM in the bind: the start of the bound comes at the signal, while
//   the bind is still held; the bind let go, the host ends with code 130,
//   and never takes the lease.
// - Health: a host that waits for the lease answers `GET /health` with 200
//   and `waiting`, and all else with 503 and `retry-after`; it serves once
//   the first host ended; another that waits ends at a SIGTERM with no take
//   of the lease. (The drain's case has the health of 503 at a SIGTERM.)
// - A wrong stage or schema with a port that is taken: the line is the
//   stage's or the schema's, so the host never came to its bind.
// - The instructions of the config in the head of a chat's requests, as the
//   fake vendor gets them; another text after a restart; none.
// - The database away (the host reaches it by a way that the case cuts):
//   each route 503 busy with `retry-after`, the health 200; back again, the
//   host goes on.
// - The password changes while the host serves (`tests/rotated.ts`: the
//   entry with a login from a secret, over the tests' client in the place of
//   AWS's SDK), with a turn in flight: root changes it and ends each
//   connection of the host; a send before the secret has the new password
//   gets 503 busy, and the same send passes after; the turn in flight ends;
//   each message is in its log once; the lease stays at epoch 1; and no
//   line of the host and no row of the schema holds either password.
// - TCP: the store's user made with `require ssl`; a host over TCP on
//   127.0.0.1, with TLS, whose config comes from `EVERCHAT_HOST_CONFIG`,
//   serves a turn, and each of its connections is of TCP; by the socket,
//   with no TLS, the server refuses the same user.
// - The server restarts under a host that serves, over TCP, with two turns
//   in flight: each send while it is down gets 503 busy, and passes with its
//   key once it is up. One turn's reply comes after the restart, and the
//   turn ends as if nothing was; the other's comes while the server is down,
//   so its write fails, and the host loads the chat again by itself: the
//   turn goes on and gives its one reply with no new message. Each message is
//   in its log once, each chat's events have no hole and one `accepted` for
//   each send, every turn ends, and the host keeps its lease (epoch 1).
// - The table of the token use held by root while a compaction's result is
//   written (`tests/quick.ts`: the entry with short pauses): the message that
//   waits for that compaction is accepted. A table that others can read:
//   each load again pays for one compaction, 5 in a row, and then comes the
//   long pause, as the fake vendor's count says. A table that they cannot:
//   the loads fail, and pay nothing. Once the table is free, the message gets
//   its one reply with no new send.
// - The inference gateway repeats the key in its errors, in the body and in
//   the code field, for a try that is sent again and for the last one: the
//   key is in no answer of a route, no line of the host and no row; the
//   turn's note and its end have the status and the host's own words.
// - A provider of the config (`tests/provider.ts`): the head of each request
//   has the functions that the config names and no other; the program of each
//   of two tenants' chats calls one, with its own tenant and chat, and gets
//   the reason of another's refusal; what is left out has one line on the
//   standard error for both chats; the key is the provider's alone.
// - A provider that is down (503), first for all, then for its calls alone:
//   the host starts and its health is good, one load serves two chats, and
//   each message gets its reply with two requests to the model, the fault
//   being an error in the program.
// - The example provider (`tools/providerexample.ts`) as a process: in the
//   chats of two tenants, a search, a read of what the search found, the
//   answer, and the example's own lines, each with its tenant and chat; with a
//   config that names the search alone, the read fails in the program and
//   never comes to the provider.
// - The example killed under a host that serves, and started again at its
//   port: meanwhile each message gets its one reply, the fault in the program's
//   result and in the rows that the guide's statement gives, also in a chat of
//   another tenant that loads then; after, the same
//   chats call it with no restart.
// - A provider with a certificate of a private authority: refused by a line
//   that says so, and called once `NODE_EXTRA_CA_CERTS` names the authority's
//   file; a certificate that names another host is refused by its own line.
// - A call of a provider in flight when its host ends, by SIGTERM and by
//   SIGKILL: the provider hears the end of the request; the next host goes on
//   with the turn and does not send the call again; the model reads that the
//   program was cut, and its next program's call is answered.
// - A store that a host cannot use at its start: seven faults, over TCP and
//   TLS (an authority that did not sign, a name that the certificate has
//   not, ...) and by a socket, each with its own line and with no user,
//   password or address in it.
// - The stage: a host whose config names another stage than the database,
//   or a database that names none, exits with code 1 and one line, and does
//   not take the lease; after the administrator's update of the name, the
//   host serves.
// - A chat, and a tenant, deleted by the administrator's files
//   (`schema/mariadb-admin/`) while the host has the chat loaded, with a
//   turn in flight and a socket open: a `say` on the socket gets `no_chat`,
//   each route `404`; no row of the deleted chats comes back, after the
//   held reply and the host's end too; the other chats go on, under the
//   same lease.
// - A port that is taken: the host exits with code 1 and one line that
//   names the field `listen.host` and the platform's code, and no host;
//   it never takes the lease.
//
// The file's server listens on its socket, and on a port of 127.0.0.1 with
// TLS; its certificate names `localhost` (`tests/certs.ts`).
//
// No case sleeps a fixed time: a host's start is awaited on its standard
// output (its first line, or the stream's end), its end on its process and
// its standard error (a line, or the stream's end), a turn's end by R5's
// wait for the chat's next events, a statement's wait for a lock on the
// server's list of its threads, and the end of a lease on the database's
// clock, each under a deadline. The hosts' lease (`LEASE`) runs 3 s,
// renewed every 0.5 s, a take tried every 0.1 s.
//
// With `EVERCHAT_MARIADB` not there (the unit tier, the scoped check), the
// cases skip, and their name says so.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Context, Effect, Exit, Layer, Redacted, Scope } from "effect"
import { SqlClient } from "effect/sql"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { Chats, type Pick } from "@everchat/core/store"
import { TABLES } from "@everchat/core/tables"
import { Lease, NOW } from "@everchat/mariadb/lease"
import { session } from "@everchat/mariadb/session"
import { chatsLayerNoDatabase } from "@everchat/mariadb/store"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "@everchat/mariadb/testing"
import { make, STAGE } from "@everchat/mariadb/testing/schema"
import { makeBackendToken, makeToken } from "@everchat/server/backend"
import { COMPACTOR } from "../src/main.ts"
import { authority } from "./certs.ts"
import { provide, tool } from "./provider.ts"

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)
const SLOW = 4 * WAIT_MAX

// The entry, by its path, and the entry with its start held.
const ENTRY = path.join(import.meta.dir, "../src/main.ts")
const HELD_ENTRY = path.join(import.meta.dir, "held.ts")
// The entry with the tests' client of AWS Secrets Manager.
const QUICK_ENTRY = path.join(import.meta.dir, "quick.ts")
// The repository's example of a provider.
const EXAMPLE = path.join(import.meta.dir, "../../../tools/providerexample.ts")
const GUIDE = path.join(import.meta.dir, "../../../docs/deploy.md")
const ROTATED_ENTRY = path.join(import.meta.dir, "rotated.ts")

// The administrator's files, and the tables whose rows are of a chat.
const ADMIN = path.join(import.meta.dir, "../../../schema/mariadb-admin")
const OF_CHAT = TABLES.filter((table) => table.columns.some((column) => column.name === "chat")).map((table) => table.name)

const PICK: Pick = { vendor: "openai", model: "model-a", effort: "low", speed: "slow" }
const ORIGIN = "http://app.test"
const SECRET = crypto.getRandomValues(new Uint8Array(32))
const SECRET_HEX = Array.from(SECRET, (byte) => byte.toString(16).padStart(2, "0")).join("")

// The lease of the cases' own store, which makes the chats before a host
// starts, as an administrator would: its fence runs no statement, and it
// does not take the lease.
const UNFENCED = Layer.succeed(Lease, Lease.of({ owner: "cases", epoch: 0, fence: () => Effect.void, lost: Effect.never, abandon: Effect.void }))

// The hosts' lease: 3 s, renewed every 0.5 s, a take tried every 0.1 s.
const LEASE = { time: 3_000, renew: 500, wait: 100 }

// The line of a host that waits for the lease.
const WAITING = "everchat host: another process holds the lease: this one waits for it, and answers only GET /health before\n"

// The line of a host whose lease of epoch `epoch` is lost, by each way of
// seeing it.
const lostLine = (epoch: number, seen: "a renew found it taken or ended" | "a write found it taken or ended" | "no renew passed before its end") =>
  `everchat host: the lease of epoch ${epoch} is lost (${seen}): this process may no longer write, and stops\n`

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// The fake vendor: each request gets a reply of text, in OpenAI's frames:
// the answer to the newest of the cases' messages (`MESSAGES`) in the
// request, so that each reply's text is known before the case runs.
const MESSAGES = ["hello from A", "hello from B", "the first message", "the second message", "the third message", "the held message", "the deleted chat's message", "the deleted tenant's message", "the rotation's message", "the restart's message", "the outage's message", "the refused message", "the deploy's message", "the crash's message", "the long message", "the provider's message", "the help question", "the cut call's message"]
// The messages whose answer comes after programs that call the provider.
const PROVIDED = "the provider's message"
const HELP = "the help question"
const CUT_CALL = "the cut call's message"
const PROGRAM = `const found = await guide.search({ q: "x" })
return found + "; " + await guide.read({}).catch((error) => error.message)`
const SEARCH = `return await guide.search({ query: "password" })`
const READ = `return await guide.read({ id: "reset-password" })`
// The programs of a turn, by its message: the next one after those that the
// request has the results of, or none, and then the answer comes. As a model
// does, the second program of `HELP` reads what the first one found, and there
// is none when it found nothing.
const programOf = (said: string, body: string): string | undefined => {
  const results = (JSON.parse(body) as { input: Array<{ type?: string; output?: unknown }> }).input.filter((one) => one.type === "custom_tool_call_output").map((one) => JSON.stringify(one.output))
  if (said === `the answer to ${PROVIDED}`) return [PROGRAM][results.length]
  if (said === `the answer to ${CUT_CALL}`) return [SEARCH, SEARCH][results.length]
  if (said === `the answer to ${HELP}`) return results.length === 0 ? SEARCH : results.length === 1 && results[0]!.includes("reset-password") ? READ : undefined
  return undefined
}
const answerTo = (body: string): string => {
  const newest = MESSAGES.map((said) => ({ said, at: body.lastIndexOf(said) })).filter((one) => one.at >= 0).sort((x, y) => y.at - x.at)[0]
  return newest === undefined ? "no message of the cases" : `the answer to ${newest.said}` + (newest.said === LONG ? " and more of it".repeat(200) : "")
}
// A message whose reply is long, so that the memory compacts it. A chat's
// compactions wait for `summed(chat).release()`.
const LONG = "the long message"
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
// The first request whose newest message is one of `HELD` is held:
// `held(said).arrived` resolves when it comes, and its reply is sent at
// `held(said).release()`.
const REFUSED = "the refused message"
const GATEWAY_KEY = "test-key"
const PROVIDER_KEY = "the-key-of-the-provider-5d1c8e7f2a"
const HELD = ["the held message", "the deleted chat's message", "the deleted tenant's message", "the rotation's message", "the restart's message", "the outage's message", "the deploy's message", "the crash's message"]
const vendor = () => {
  const holds = new Map(HELD.map((said) => [`the answer to ${said}`, { arrived: Promise.withResolvers<void>(), released: Promise.withResolvers<void>(), came: false }]))
  // Each request's chat (`X-Session-ID`) and body, in their order.
  // `sums`: a compaction's; `at`: when it came.
  const asked: Array<{ chat: string | null; body: string; sums: boolean; at: number }> = []
  const sums = new Map<string | null, { arrived: PromiseWithResolvers<void>; released: PromiseWithResolvers<void> }>()
  const summed = (chat: string | null) => {
    const got = sums.get(chat) ?? { arrived: Promise.withResolvers<void>(), released: Promise.withResolvers<void>() }
    sums.set(chat, got)
    return got
  }
  let refusals = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (request) => {
      const body = await request.text()
      const chat = request.headers.get("x-session-id")
      const isSum = (JSON.parse(body) as { model?: string }).model === COMPACTOR.model
      asked.push({ chat, body, sums: isSum, at: Date.now() })
      if (isSum) {
        summed(chat).arrived.resolve()
        await summed(chat).released.promise
        return new Response(reply("a summary").map(frame).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      const said = answerTo(body)
      // A gateway that repeats the request's key: a try that may be sent
      // again, then a refusal.
      if (said === `the answer to ${REFUSED}`) {
        const key = request.headers.get("authorization")!.replace(/^Bearer /, "")
        refusals += 1
        return Response.json({ error: { type: key, code: key, message: `the key ${key} is refused` } }, { status: refusals === 1 ? 503 : 401 })
      }
      const input = programOf(said, body)
      if (input !== undefined) {
        const id = crypto.randomUUID()
        const output = [{ id: "ctc_" + id, type: "custom_tool_call", call_id: "call_" + id, name: "run", input }]
        const program = { type: "response.completed", response: { id: "resp_1", status: "completed", output, usage, service_tier: "default" } }
        return new Response(frame(program), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      const hold = holds.get(said)
      if (hold !== undefined && !hold.came) {
        hold.came = true
        hold.arrived.resolve()
        await hold.released.promise
      }
      return new Response(reply(said).map(frame).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
  })
  const held = (said: string) => {
    const hold = holds.get(`the answer to ${said}`)
    if (hold === undefined) throw new Error(`${said} is not held`)
    return { arrived: hold.arrived.promise, release: () => hold.released.resolve() }
  }
  return { address: "http://127.0.0.1:" + server.port, stop: () => server.stop(true), held, asked, summed: (chat: string) => ({ arrived: summed(chat).arrived.promise, release: () => summed(chat).released.resolve() }) }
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

// A way to the socket file `to`, at `at` (a port of this machine, or
// another socket file): `cut` closes it and each of its connections, as a
// server that is gone, and `mend` opens it again at the same place. So a
// server with no TCP port gets one, and a store is away while its server
// runs.
const bridge = async (to: string, at: { host: string; port: number } | { path: string }) => {
  const live = new Set<net.Socket>()
  const listen = () => {
    const server = net.createServer((near) => {
      const far = net.connect(to)
      for (const [one, other] of [[near, far], [far, near]] as const) {
        live.add(one)
        one.pipe(other)
        one.on("error", () => other.destroy())
        one.on("close", () => {
          live.delete(one)
          other.destroy()
        })
      }
    })
    return new Promise<net.Server>((resolve, reject) => {
      server.once("error", reject)
      server.listen(at, () => resolve(server))
    })
  }
  let server = await listen()
  const cut = async () => {
    const closed = new Promise((resolve) => server.close(resolve))
    for (const one of live) one.destroy()
    await closed
  }
  open.push(() => (server.listening ? cut() : undefined))
  return {
    port: (server.address() as net.AddressInfo).port,
    cut,
    mend: async () => {
      server = await listen()
    }
  }
}

// A port that a host's config can name before the host listens, so that a
// case asks a host that waits: on an address of this machine that nothing
// else of the tests uses.
const NAMED_HOST = "127.0.0.2"
const freePort = async () => {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, NAMED_HOST, resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

// A port of 127.0.0.1 for the file's server, which keeps it over a restart:
// one below the range that the kernel gives to a connection or to a port 0
// (Linux: from 32768), so nothing takes it while the server is down.
const serverPort = async (): Promise<number> => {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 12_000)
    const server = net.createServer()
    const free = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false))
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)))
    })
    if (free) return port
  }
}

// What a host answers to `GET /health`, with no token.
const healthOf = async (address: string) => {
  const got = await fetch(address + "/health")
  return [got.status, await got.json()]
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
    // The authority's file of the server's certificate, and its port.
    let ca = ""
    let port = 0
    let fake: ReturnType<typeof vendor> | undefined
    beforeAll(async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "db-"))
      const own = authority("an authority")
      const pair = own.server("localhost")
      ca = path.join(dir, "ca.pem")
      for (const [name, text] of [["ca.pem", own.ca], ["cert.pem", pair.cert], ["key.pem", pair.key]] as const) fs.writeFileSync(path.join(dir, name), text)
      port = await serverPort()
      started = await start(server, dir, [
        `--ssl-cert=${path.join(dir, "cert.pem")}`,
        `--ssl-key=${path.join(dir, "key.pem")}`,
        "--skip-networking=0",
        "--bind-address=127.0.0.1",
        `--port=${port}`
      ])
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

    // The file's server over TCP, as a config names it.
    const tcp = (change: Record<string, unknown> = {}) => ({ host: "localhost", port, tls: { ca }, ...change })

    // A schema of its own, its config file (the lease's times `lease`),
    // and a home with no gateway file.
    const place = async (lease = LEASE) => {
      const name = named()
      await make(one(), name)
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"))
      const config = path.join(root, "config.json")
      fs.writeFileSync(config, JSON.stringify({
        store: { server: { socket: one().socket }, schema: name, stage: STAGE, pool: 4, lease },
        listen: { host: "127.0.0.1", port: 0 },
        origins: [ORIGIN]
      }))
      return { name, root, config }
    }

    // Another config file of the place, `name`: the place's own with
    // `change` made in it.
    const changed = (at: Place, name: string, change: (config: Record<string, any>) => void) => {
      const config = JSON.parse(fs.readFileSync(at.config, "utf8"))
      change(config)
      const file = path.join(at.root, name + ".json")
      fs.writeFileSync(file, JSON.stringify(config))
      return file
    }
    type Place = Awaited<ReturnType<typeof place>>

    // `count` new chats of `tenant` in the place, by `Chats.make`.
    const chatsOf = (at: Place, tenant: string, count: number) =>
      Effect.runPromise(Effect.gen(function*() {
        const chats = yield* Chats
        return yield* Effect.forEach(Array.from({ length: count }), () => chats.make(tenant, crypto.randomUUID(), PICK))
      }).pipe(Effect.provide(chatsLayerNoDatabase.pipe(Layer.provide(UNFENCED), Layer.provide(session({ socket: one().socket, user: USER, password: Redacted.make(PASSWORD), schema: at.name }))))))

    const token = (tenant: string, chats: ReadonlyArray<string>) =>
      Effect.runPromise(Effect.orDie(makeToken(Redacted.make(SECRET), { tenant, chats: [...chats], exp: Math.floor(Date.now() / 1000) + 600 })))

    // The entry `entry` as a process on the place, with `config`, a file's
    // path or the text of its variable, and the variables `env` more: its standard output and its standard error as they come (`reading`).
    const launch = (at: Place, config: string | { readonly json: string }, entry: string, env: Record<string, string> = {}) => {
      // The kernel kills the host when this process dies, by SIGKILL too,
      // as `@everchat/mariadb/testing` does for a server (`setpriv`): no
      // host outlives its test.
      const proc = Bun.spawn(["setpriv", "--pdeathsig", "KILL", "--", process.execPath, entry, ...(typeof config === "string" ? [config] : [])], {
        cwd: at.root,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          HOME: at.root,
          EVERCHAT_GATEWAY_URL: fake!.address,
          EVERCHAT_GATEWAY_KEY: GATEWAY_KEY,
          EVERCHAT_PROVIDER_KEY: PROVIDER_KEY,
          EVERCHAT_MARIADB_USER: USER,
          EVERCHAT_MARIADB_PASSWORD: PASSWORD,
          EVERCHAT_HOST_SECRET: SECRET_HEX,
          ...env,
          ...(typeof config === "string" ? {} : { EVERCHAT_HOST_CONFIG: config.json })
        }
      })
      open.push(async () => {
        proc.kill("SIGKILL")
        await proc.exited
      })
      return { proc, out: reading(proc.stdout), err: reading(proc.stderr) }
    }

    // The host as a process on the place, with `config` (the place's when
    // not given), as it starts: `ready`, the host once it prints its first
    // line (its address), or, when its standard output ends first, with
    // none; `told(line)`, its standard error once it holds `line`. In the
    // host, `err` is all of its standard error, at the stream's end, and
    // `exited` its code.
    const begin = (at: Place, config: string | { readonly json: string } = at.config, entry = ENTRY, env: Record<string, string> = {}) => {
      const { proc, out, err } = launch(at, config, entry, env)
      // The first line of the standard output, or all of it at its end:
      // the entry prints one line there, or none.
      const ready = out.seen("\n").then((first) => {
        const address = /^http:\/\/127\.0\.0\.[12]:\d+\n$/.test(first) ? first.trim() : undefined
        return { proc, out: first, err: err.all, told: err.seen, exited: proc.exited, address, api: address + "/v1/chats/" }
      })
      return { proc, told: err.seen, ready }
    }
    const host = (at: Place, config: string | { readonly json: string } = at.config, entry = ENTRY, env: Record<string, string> = {}) => begin(at, config, entry, env).ready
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

    // The lease's row: its epoch, and whether its `until` has passed by the
    // database's clock ("<epoch> ended" or "<epoch> live").
    const leaseOf = async (at: Place) =>
      (await one().query(`use ${at.name}; select concat(epoch, ' ', if(until <= ${NOW}, 'ended', 'live')) from everchat_lease`)).trim()

    // `check` again until it is true: a poll of the database, under a bound
    // that only a fault reaches.
    const until = async (what: string, check: () => Promise<boolean>) => {
      for (const end = Date.now() + 20_000; Date.now() < end;) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(`${what} never came`)
    }

    // Whether `user` runs a statement whose text starts with `start` (the
    // server's list of its threads: a statement that waits for a lock stays
    // there until it gets it).
    const running = async (user: string, start: string) =>
      (await one().query(
        `select count(*) from information_schema.processlist where user = '${user}' and command in ('Query', 'Execute') and info like '${start}%'`
      )).trim() === "1"

    // The lock of a chat's row, as the store sends it.
    const CHAT_LOCK = "select id from everchat_chat where id = ? and tenant = ? for update"

    // Root holds the row of `chat` in a transaction of a connection of its
    // own, until `commit`.
    const holdRow = async (at: Place, chat: string) => {
      const scope = await Effect.runPromise(Scope.make())
      open.push(() => Effect.runPromise(Scope.close(scope, Exit.void)))
      const conn = await Effect.runPromise(Effect.gen(function*() {
        const sql = Context.get(yield* Layer.build(session({ socket: one().socket, user: "root", schema: at.name, pool: 1 })), SqlClient.SqlClient)
        const conn = yield* sql.reserve
        yield* conn.executeUnprepared("start transaction", [], undefined)
        yield* conn.executeUnprepared(`select id from everchat_chat where uuid = unhex('${chat.replaceAll("-", "")}') for update`, [], undefined)
        return conn
      }).pipe(Scope.provide(scope)))
      return { commit: () => Effect.runPromise(conn.executeUnprepared("commit", [], undefined)) }
    }

    // Root holds the table `table` until `unlock`: with a lock of `kind`
    // `read`, others read it and do not write it; with `write`, neither.
    const holdTable = async (at: Place, table: string, kind: "read" | "write") => {
      const scope = await Effect.runPromise(Scope.make())
      open.push(() => Effect.runPromise(Scope.close(scope, Exit.void)))
      const conn = await Effect.runPromise(Effect.gen(function*() {
        const sql = Context.get(yield* Layer.build(session({ socket: one().socket, user: "root", schema: at.name, pool: 1 })), SqlClient.SqlClient)
        const conn = yield* sql.reserve
        yield* conn.executeUnprepared(`lock tables ${table} ${kind}`, [], undefined)
        return conn
      }).pipe(Scope.provide(scope)))
      return { unlock: () => Effect.runPromise(conn.executeUnprepared("unlock tables", [], undefined)) }
    }

    // The rows of a chat that a launch writes, as lines: each message (its
    // number, its launch, its text), each turn (its number, its launch, its
    // status), the count of its diagnostics by launch, and its launches.
    const rowsOf = async (at: Place, chat: string) => {
      const id = `(select id from everchat_chat where uuid = unhex('${chat.replaceAll("-", "")}'))`
      return (await one().query(`use ${at.name};
        select concat('msg ', i, ' ', launch, ' ', text) from everchat_msg where chat = ${id} order by i;
        select concat('turn ', n, ' ', launch, ' ', status) from everchat_turn where chat = ${id} order by n;
        select concat('log ', launch, ' ', count(*)) from everchat_log where chat = ${id} group by launch order by launch;
        select concat('launch ', n, ' ', coalesce(why, 'open')) from everchat_launch where chat = ${id} order by n`)).trim().split("\n")
    }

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
      // crash; the second took the lease after the first released it.
      expect((await launchesOf(at)).sort()).toEqual(["1 exit", "1 exit", "2 exit", "2 exit"])
      expect(await leaseOf(at)).toBe("2 ended")
    }, SLOW)

    test("a provider: the chats of two tenants call the functions that the config names, each with its own tenant and chat; a refusal reaches the program with its reason; a function that the config does not name is not shown; what is left out has one line; the key goes to the provider alone", async () => {
      const provider = provide({
        tools: [tool("search"), tool("read"), tool("send", { description: "Sends a letter." })],
        call: ({ name, _meta }) =>
          name === "read"
            ? { isError: true, content: [{ type: "text", text: "you may not read this" }] }
            : { content: [{ type: "text", text: `found for ${String(_meta["io.everchat/chat"])}` }] }
      })
      open.push(provider.stop)
      const at = await place()
      const config = changed(at, "provider", (config) => {
        config.provider = { name: "guide", url: provider.url, functions: ["search", "read", "list"] }
      })
      const [tenantA, tenantB] = [crypto.randomUUID(), crypto.randomUUID()]
      const chats = [[tenantA, (await chatsOf(at, tenantA, 1))[0]!], [tenantB, (await chatsOf(at, tenantB, 1))[0]!]] as const
      const h = await host(at, config)
      for (const [tenant, chat] of chats) {
        const auth = await token(tenant, [chat])
        expect((await send(h, chat, auth, PROVIDED, "key-1")).status).toBe(200)
        await ended(h, chat, auth, 1)
        const log = await messages(h, chat, auth)
        if (!Array.isArray(log)) throw new Error(`no messages: ${log}`)
        expect(log.map((one) => [one.kind, one.text])).toEqual([
          ["user", PROVIDED],
          ["tool", PROGRAM],
          ["echo", `found for ${chat}; guide.read: the server gave an error: you may not read this`],
          ["asst", `the answer to ${PROVIDED}`]
        ])
        const bodies = fake!.asked.filter((one) => one.chat === chat).map((one) => one.body)
        expect(bodies.length).toBe(2)
        for (const body of bodies) expect([body.includes("Does search."), body.includes("Does read."), body.includes("Sends a letter.")]).toEqual([true, true, false])
      }
      expect(provider.calls.map((one) => [one.name, one._meta["io.everchat/tenant"], one._meta["io.everchat/chat"]])).toEqual(
        chats.flatMap(([tenant, chat]) => [["search", tenant, chat], ["read", tenant, chat]])
      )
      expect([...provider.keys]).toEqual(["Bearer " + PROVIDER_KEY])
      expect(await stop(h, "SIGTERM")).toBe(130)
      const told = await h.err
      expect(told.split("\n").filter((line) => line.includes("provider"))).toEqual([
        expect.stringContaining(`the function \\"list\\" of the provider \\"guide\\" is left out: The provider does not have it.`)
      ])
      expect(told + JSON.stringify(fake!.asked)).not.toContain(PROVIDER_KEY)
    }, SLOW)

    test("a provider that is down, at the host's start and then at the calls alone: the host starts, its health is good, and each message gets its one reply, with the fault as an error in the program and no request more to the model; one load of the list for two chats, and one line", async () => {
      let down: "all" | "calls" = "all"
      const provider = provide({
        tools: [tool("search"), tool("read")],
        front: async (request) => (down === "all" || ((await request.clone().json()) as { method: string }).method === "tools/call" ? new Response(null, { status: 503 }) : undefined)
      })
      open.push(provider.stop)
      const at = await place()
      const config = changed(at, "provider-down", (config) => {
        config.provider = { name: "guide", url: provider.url, functions: ["search", "read"] }
      })
      const tenant = crypto.randomUUID()
      const [a, b, c] = (await chatsOf(at, tenant, 3)) as [string, string, string]
      const auth = await token(tenant, [a, b, c])
      const results = async (h: Host, chat: string) => {
        expect((await send(h, chat, auth, PROVIDED, "key-1")).status).toBe(200)
        await ended(h, chat, auth, 1)
        const log = await messages(h, chat, auth)
        if (!Array.isArray(log)) throw new Error(`no messages: ${log}`)
        expect(log.map((one) => one.kind)).toEqual(["user", "tool", "echo", "asst"])
        expect(fake!.asked.filter((one) => one.chat === chat).length).toBe(2)
        return log[2]!.text
      }
      const first = await host(at, config)
      expect(await healthOf(first.address!)).toEqual([200, { status: "serving" }])
      expect(provider.asked).toEqual([])
      for (const chat of [a, b]) expect(await results(first, chat)).toContain("guide.search")
      expect(provider.asked.length).toBe(1)
      expect(await stop(first, "SIGTERM")).toBe(130)
      expect((await first.err).split("\n").filter((line) => line.includes("provider"))).toEqual([
        expect.stringContaining(`the provider \\"guide\\" gave no function: It did not connect: the server answered with the HTTP status 503.`)
      ])
      down = "calls"
      const second = await host(at, config)
      expect(await results(second, c)).toContain("guide.search: the call failed (the server answered with the HTTP status 503).")
      expect(await stop(second, "SIGTERM")).toBe(130)
    }, SLOW)

    // The example provider as a process, on `port` of 127.0.0.1: its address,
    // its lines once they hold `count` calls, and its end, as of a machine
    // that is gone.
    const example = async (port: number) => {
      const proc = Bun.spawn(["setpriv", "--pdeathsig", "KILL", "--", process.execPath, EXAMPLE, "--port", String(port)], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
        env: { PATH: process.env.PATH, EVERCHAT_PROVIDER_KEY: PROVIDER_KEY }
      })
      const kill = async () => {
        proc.kill("SIGKILL")
        await proc.exited
      }
      open.push(kill)
      const out = reading(proc.stdout)
      return { url: (await out.seen("\n")).split("\n")[0]!, kill, all: out.all }
    }

    // The log of a chat after a message `text` and its turn, from message
    // `from` on: the kind and the text of each.
    const answered = async (h: Host, chat: string, auth: string, text: string, key: string, from = 0) => {
      const got = await send(h, chat, auth, text, key)
      expect(got.status).toBe(200)
      await ended(h, chat, auth, got.body.n as number)
      const log = await messages(h, chat, auth)
      if (!Array.isArray(log)) throw new Error(`no messages: ${log}`)
      return log.slice(from).map((one) => [one.kind, one.text])
    }
    const FOUND = JSON.stringify({ found: [{ id: "reset-password", title: "Reset your password" }] }, null, 2)
    const HELPED: Array<Array<string>> = [["user", HELP], ["tool", SEARCH], ["echo", FOUND], ["tool", READ], ["echo", expect.stringMatching(/^Reset your password\n\nOpen Settings/)], ["asst", `the answer to ${HELP}`]]

    test("the example provider, two tenants: a search, a read of what it found, the answer; the provider hears each call with its own tenant and chat; a host whose config names the search alone refuses the read, which the provider never gets", async () => {
      const provider = await example(await serverPort())
      const at = await place()
      const config = (functions: ReadonlyArray<string>) => changed(at, "example-" + functions.length, (config) => {
        config.provider = { name: "guide", url: provider.url, functions }
      })
      const tenants = await Promise.all([crypto.randomUUID(), crypto.randomUUID()].map(async (tenant) => {
        const [chat, other] = (await chatsOf(at, tenant, 2)) as [string, string]
        return { tenant, chat, other, auth: await token(tenant, [chat, other]) }
      }))
      const first = await host(at, config(["search", "read"]))
      for (const { auth, chat } of tenants) expect(await answered(first, chat, auth, HELP, "key-1")).toEqual(HELPED)
      expect(await stop(first, "SIGTERM")).toBe(130)
      expect(await first.err).toBe("")

      const second = await host(at, config(["search"]))
      const { auth, other, tenant } = tenants[0]!
      const log = await answered(second, other, auth, HELP, "key-1")
      expect(log).toEqual([...HELPED.slice(0, 4), ["echo", expect.stringContaining("guide.read does not exist. Available: search.")], HELPED[5]!])
      expect(log[4]![1]).not.toContain("Open Settings")
      const bodies = fake!.asked.filter((one) => one.chat === other).map((one) => one.body)
      expect(bodies.map((body) => [body.includes("Searches the help texts."), body.includes("Reads one help text whole.")])).toEqual([[true, false], [true, false], [true, false]])
      expect(await stop(second, "SIGTERM")).toBe(130)
      expect(await second.err).toBe("")

      await provider.kill()
      expect((await provider.all).trimEnd().split("\n").slice(1)).toEqual([
        ...tenants.flatMap(({ chat, tenant }) => ["search", "read"].map((name) => `function=${name} tenant=${tenant} chat=${chat}`)),
        `function=search tenant=${tenant} chat=${other}`
      ])
    }, SLOW)

    test("the example provider goes down under a host that serves, and comes back: each message gets its one reply meanwhile, with the fault in the program's result, also in a chat of another tenant that loads while it is down; then the same chats call it again", async () => {
      const port = await serverPort()
      const provider = await example(port)
      const at = await place()
      const config = changed(at, "example", (config) => {
        config.provider = { name: "guide", url: provider.url, functions: ["search", "read"] }
      })
      const [tenantA, tenantB] = [crypto.randomUUID(), crypto.randomUUID()]
      const [a] = (await chatsOf(at, tenantA, 1)) as [string]
      const [b] = (await chatsOf(at, tenantB, 1)) as [string]
      const chats = [[a, await token(tenantA, [a])], [b, await token(tenantB, [b])]] as const
      const h = await host(at, config)
      expect(await answered(h, a, chats[0][1], HELP, "key-1")).toEqual(HELPED)

      await provider.kill()
      const failed = [["user", HELP], ["tool", SEARCH], ["echo", expect.stringContaining("guide.search: the call failed (the request got no answer).")], ["asst", `the answer to ${HELP}`]]
      expect(await answered(h, a, chats[0][1], HELP, "key-2", 6)).toEqual(failed)
      expect(await answered(h, b, chats[1][1], HELP, "key-1")).toEqual(failed)
      expect(await healthOf(h.address!)).toEqual([200, { status: "serving" }])
      // The guide's statement of the calls that failed, as it is written.
      const statement = /```sh\nmariadb -t acme_dev <<'SQL'\n(select [^`]*everchat_call[^`]*)\nSQL\n```/.exec(fs.readFileSync(GUIDE, "utf8"))![1]!
      const rows = (await one().query(`use ${at.name}; ${statement}`)).trim().split("\n").map((row) => row.split("\t").slice(1))
      // The name is compared as it is: `_` stands for no other character.
      expect(statement).toContain("'guide'")
      expect(await one().query(`use ${at.name}; ${statement.replace("'guide'", "'guid_'")}`)).toBe("")
      const hexOf = (chat: string) => chat.replaceAll("-", "").toUpperCase()
      expect(rows).toEqual([b, a].map((chat) => [hexOf(chat), "guide.search", "guide.search: the call failed (the request got no answer)."]))
      expect([a, b].map((chat) => fake!.asked.filter((one) => one.chat === chat).length)).toEqual([5, 2])

      const back = await example(port)
      expect(await answered(h, a, chats[0][1], HELP, "key-3", 10)).toEqual(HELPED)
      expect(await answered(h, b, chats[1][1], HELP, "key-2", 4)).toEqual(HELPED)
      expect(await stop(h, "SIGTERM")).toBe(130)
      expect(await h.err).toBe("")
      await back.kill()
      expect((await back.all).trimEnd().split("\n").slice(1)).toEqual(
        ([[tenantA, a], [tenantB, b]] as const).flatMap(([tenant, chat]) => ["search", "read"].map((name) => `function=${name} tenant=${tenant} chat=${chat}`))
      )
    }, SLOW)

    test("a provider over TLS with a certificate of a private authority: the host's line says that it is not trusted; with the authority's file in NODE_EXTRA_CA_CERTS the chat calls it; a certificate for another host is refused by its own line", async () => {
      const own = authority("the authority of the provider")
      const at = await place()
      const file = path.join(at.root, "tools-ca.pem")
      fs.writeFileSync(file, own.ca)
      const env = { NODE_EXTRA_CA_CERTS: file }
      const tenant = crypto.randomUUID()
      const chats = await chatsOf(at, tenant, 3)
      const auth = await token(tenant, chats)
      const asked = async (tls: { cert: string; key: string }, chat: string, env: Record<string, string>) => {
        const provider = provide({ tools: [tool("search"), tool("read")], tls })
        open.push(provider.stop)
        const config = changed(at, "provider-tls", (config) => {
          config.provider = { name: "guide", url: provider.url, functions: ["search", "read"] }
        })
        const h = await host(at, config, ENTRY, env)
        const log = await answered(h, chat, auth, PROVIDED, "key-1")
        expect(await stop(h, "SIGTERM")).toBe(130)
        return { calls: provider.calls.length, echo: log[2]![1], err: await h.err }
      }
      const good = own.server("localhost")
      const none = `the provider \\"guide\\" gave no function: It did not connect: the server's certificate `
      const untrusted = await asked(good, chats[0]!, {})
      expect([untrusted.calls, untrusted.err]).toEqual([0, expect.stringContaining(none + "is of no authority that this process trusts.")])
      expect(await asked(good, chats[1]!, env)).toEqual({ calls: 2, echo: "done; done", err: "" })
      const other = await asked(own.server("elsewhere.test"), chats[2]!, env)
      expect([other.calls, other.err]).toEqual([0, expect.stringContaining(none + "names another host.")])
    }, SLOW)

    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      test(`a call of the provider in flight when its host ends by ${signal}: the provider hears the end of the call; the next host goes on with the turn at its start, sends that call no second time by itself, and tells the model that it was cut; the model's next program calls again, and the message gets its one reply`, async () => {
        const arrived = Promise.withResolvers<void>()
        const gone = Promise.withResolvers<void>()
        const provider = provide({
          tools: [tool("search")],
          call: () => (provider.calls.length > 1 ? { content: [{ type: "text", text: "found" }] } : new Promise(() => {})),
          front: async (request) => {
            if (provider.calls.length === 0 && ((await request.clone().json()) as { method: string }).method === "tools/call") {
              request.signal.addEventListener("abort", () => gone.resolve())
              arrived.resolve()
            }
            return undefined
          }
        })
        open.push(provider.stop)
        const at = await place()
        const config = changed(at, "provider-cut", (config) => {
          config.provider = { name: "guide", url: provider.url, functions: ["search"] }
        })
        const tenant = crypto.randomUUID()
        const [chat] = (await chatsOf(at, tenant, 1)) as [string]
        const auth = await token(tenant, [chat])
        const a = await host(at, config)
        expect((await send(a, chat, auth, CUT_CALL, "key-1")).status).toBe(200)
        expect(await within(arrived.promise, 15_000)).toBe(undefined)
        const b = begin(at, config)
        expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)
        await stop(a, signal)
        expect(await within(gone.promise, 15_000)).toBe(undefined)
        const served = await within(b.ready, 15_000)
        if (served === "late") throw new Error("B did not take the lease")
        // No send: these only read.
        const all = await ended(served, chat, auth, 1)
        expect(all.filter((event) => event.type === "end").map((event) => event.status)).toEqual(["done"])
        const log = await messages(served, chat, auth)
        if (!Array.isArray(log)) throw new Error(`no messages: ${log}`)
        expect(log.map((one) => [one.kind, one.text])).toEqual([
          ["user", CUT_CALL],
          ["tool", SEARCH],
          ["echo", expect.stringMatching(/^The program was cut when EverChat stopped\. It may or may not have finished\.[^]*guide\.search/)],
          ["tool", SEARCH],
          ["echo", "found"],
          ["asst", `the answer to ${CUT_CALL}`]
        ])
        expect(provider.calls.map((one) => [one.name, one._meta["io.everchat/tenant"], one._meta["io.everchat/chat"]])).toEqual([["search", tenant, chat], ["search", tenant, chat]])
        expect(fake!.asked.filter((one) => one.chat === chat).length).toBe(3)
        expect(await stop(served, "SIGTERM")).toBe(130)
        expect(await served.err).toBe(WAITING)
      }, SLOW)
    }

    test("a backend over HTTP: it makes the chats of two new tenants while the host serves, a repeat makes no second one, a tenant cannot take the other's UUID; the token use of a turn is read by its tenant alone, and is the same after a restart", async () => {
      const at = await place()
      const [tenantA, tenantB, a, b] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      const own = async (tenant: string) => ({
        authorization: "Bearer " + await Effect.runPromise(Effect.orDie(makeBackendToken(Redacted.make(SECRET), { tenant, exp: Math.floor(Date.now() / 1000) + 300 }))),
        "content-type": "application/json"
      })
      const [ownA, ownB] = [await own(tenantA), await own(tenantB)]
      const makeChat = async (h: Host, headers: Record<string, string>, chat: string) => {
        const got = await fetch(h.address + "/v1/chats", { method: "POST", headers, body: JSON.stringify({ chat, pick: PICK }) })
        return [got.status, await got.json()]
      }
      const usageOf = async (h: Host, headers: Record<string, string>, chat: string) => {
        const got = await fetch(h.api + chat + "/usage?after=0", { headers })
        return got.status === 200 ? ((await got.json()) as { usage: Array<Record<string, unknown>> }).usage : got.status
      }
      const first = await host(at)
      expect(await Promise.all([makeChat(first, ownA, a), makeChat(first, ownA, a), makeChat(first, ownB, b), makeChat(first, ownB, b)])).toEqual([
        [200, { chat: a }],
        [200, { chat: a }],
        [200, { chat: b }],
        [200, { chat: b }]
      ])
      expect((await makeChat(first, ownB, a))[0]).toBe(409)
      expect((await one().query(`use ${at.name}; select count(*) from everchat_chat`)).trim()).toBe("2")
      const authA = await token(tenantA, [a])
      expect((await send(first, a, authA, "hello from A", "key-1")).status).toBe(200)
      await ended(first, a, authA, 1)
      const told = await usageOf(first, ownA, a)
      expect(told).toEqual([{
        n: 1,
        served: "turn",
        turn: 1,
        pick: PICK,
        request: null, // the fake vendor gives no id of a request
        input: 100,
        cacheRead: 0,
        cacheWrite: 0,
        output: 5,
        searches: 0,
        created: expect.any(Number)
      }])
      expect([await usageOf(first, ownB, b), await usageOf(first, ownB, a), await usageOf(first, { authorization: "Bearer " + authA }, a)]).toEqual([[], 404, 401])
      expect(await stop(first, "SIGTERM")).toBe(130)

      const second = await host(at)
      expect(await makeChat(second, ownA, a)).toEqual([200, { chat: a }])
      expect(await usageOf(second, ownA, a)).toEqual(told)
      expect(await stop(second, "SIGTERM")).toBe(130)
    }, SLOW)

    test("two processes on one schema: the second waits for the lease and serves nothing while the first serves; after the first is killed the second takes it at its end (epoch 2), closes the dead launch as a crash, and its turn's own end comes after the first's", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const first = await host(at)
      expect(first.address !== undefined).toBe(true)
      expect(await send(first, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, chat!, auth, 1)

      // The second waits: its line, and no address.
      const waiting = begin(at)
      expect(await within(waiting.told(WAITING), 15_000)).toBe(WAITING)
      expect(await leaseOf(at)).toBe("1 live")

      // The first is killed: its launch stays open, and its lease runs
      // until its `until`; then the second takes it.
      expect(await stop(first, "SIGKILL")).not.toBe(0)
      const second = await within(waiting.ready, 15_000)
      if (second === "late") throw new Error("the second host did not take the lease")
      expect(second.address !== undefined).toBe(true)
      expect(await leaseOf(at)).toBe("2 live")
      expect(await send(second, chat!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      // The new turn's own end: after its `accepted`, the event 5.
      const all = await ended(second, chat!, auth, 5)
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
      expect(await messages(second, chat!, auth)).toEqual([
        { i: 0, kind: "user", text: "the first message" },
        { i: 1, kind: "asst", text: "the answer to the first message" },
        { i: 2, kind: "user", text: "the second message" },
        { i: 3, kind: "asst", text: "the answer to the second message" }
      ])
      expect(await stop(second, "SIGTERM")).toBe(130)
      expect(await second.err).toBe(WAITING)
      expect(await launchesOf(at)).toEqual(["1 crash", "2 exit"])
    }, SLOW)

    test("A paused past its lease with a turn in flight: B takes it (epoch 2) and writes; A resumes, says that the lease is lost, exits with code 1, and writes nothing after B's take: no reply, no end of its turn or its launch; B gives the turn's one reply at its start, with no send, and closes A's launch as a crash", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat, other] = await chatsOf(at, tenant, 2)
      const auth = await token(tenant, [chat!, other!])

      const a = await host(at)
      expect(a.address !== undefined).toBe(true)
      // A's turn asks the vendor, which holds its reply.
      expect(await send(a, chat!, auth, "the held message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      expect(await within(fake!.held("the held message").arrived, 15_000)).toBe(undefined)
      const b = begin(at)
      expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)

      // A is paused; its `until` passes, and B takes the lease.
      a.proc.kill("SIGSTOP")
      const served = await within(b.ready, 15_000)
      if (served === "late") throw new Error("B did not take the lease")
      expect(await leaseOf(at)).toBe("2 live")
      // B writes: a message into the other chat, and its turn.
      expect(await send(served, other!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(served, other!, auth, 1)
      // B's start went on with the turn that A left, with no send: its
      // reply is B's, and A's launch is closed as a crash by the holder.
      await ended(served, chat!, auth, 1)
      // B's own line of its work comes when it comes: it is left out.
      const rows = async () => (await rowsOf(at, chat!)).filter((line) => !line.startsWith("log 2 "))
      const atTake = await rows()
      expect(atTake).toEqual(["msg 0 1 the held message", "msg 1 2 the answer to the held message", "turn 1 1 done", "launch 1 crash", "launch 2 open"])

      // The held reply goes, and A resumes: its turn's writes, its
      // unload's and its diagnostics' are refused.
      fake!.held("the held message").release()
      a.proc.kill("SIGCONT")
      expect(await within(a.exited, 15_000)).toBe(1)
      expect([lostLine(1, "no renew passed before its end"), lostLine(1, "a renew found it taken or ended"), lostLine(1, "a write found it taken or ended")]).toContain(await a.err)
      expect(await rows()).toEqual(atTake)
      expect(await leaseOf(at)).toBe("2 live")

      expect((await send(served, chat!, auth, "the second message", "key-2")).status).toBe(200)
      expect(await stop(served, "SIGTERM")).toBe(130)
      expect((await rowsOf(at, chat!)).filter((line) => line.startsWith("launch"))).toEqual(["launch 1 crash", "launch 2 exit"])
    }, SLOW)

    test("a takeover waits for a write in flight: A's message waits for its chat's row with the fence's lock held; the lease's end waits behind it; A's message commits first, then B takes the lease (epoch 2), and A writes nothing more", async () => {
      // A long lease, so that only root's update ends it.
      const at = await place({ time: 60_000, renew: 500, wait: 100 })
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const a = await host(at)
      expect(a.address !== undefined).toBe(true)
      // The chat loaded, and its first turn ended.
      expect(await send(a, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(a, chat!, auth, 1)
      const b = begin(at)
      expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)

      // Root holds the chat's row; A's message waits for it.
      const row = await holdRow(at, chat!)
      const sending = send(a, chat!, auth, "the second message", "key-2")
      await until("A's wait for the chat's row", () => running(USER, CHAT_LOCK))
      // Root ends the lease: the update waits for A's write, which holds
      // the lease's row by the fence's shared lock.
      const ending = one().query(`use ${at.name}; update everchat_lease set until = 0 where id = 1`)
      await until("the lease's end's wait", () => running("root", "update everchat_lease set until = 0"))
      expect(await leaseOf(at)).toBe("1 live")
      // Root lets the row go: A's message commits, then the lease ends.
      await row.commit()
      expect(await sending).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      await ending
      const served = await within(b.ready, 15_000)
      if (served === "late") throw new Error("B did not take the lease")
      expect(await leaseOf(at)).toBe("2 live")
      expect(await within(a.exited, 15_000)).toBe(1)
      expect([lostLine(1, "a renew found it taken or ended"), lostLine(1, "a write found it taken or ended")]).toContain(await a.err)
      // A's message is in the log, with its turn, which the same commit
      // started; nothing of A after it: the turn's reply and its end are
      // B's (launch 2), whose start went on with it, and A's launch has no
      // end of its own.
      await ended(served, chat!, auth, 5)
      expect((await rowsOf(at, chat!)).filter((line) => !line.startsWith("log 2 "))).toEqual([
        "msg 0 1 the first message",
        "msg 1 1 the answer to the first message",
        "msg 2 1 the second message",
        "msg 3 2 the answer to the second message",
        "turn 1 1 done",
        "turn 2 1 done",
        "launch 1 crash",
        "launch 2 open"
      ])
      expect(await stop(served, "SIGTERM")).toBe(130)
    }, SLOW)

    test("different chats at the same time under one lease: A's message into one chat waits for its row, while A's message into another chat commits", async () => {
      // A long lease, and so a long bound on a wait for a lock (6 s).
      const at = await place({ time: 60_000, renew: 500, wait: 100 })
      const tenant = crypto.randomUUID()
      const [first, second] = await chatsOf(at, tenant, 2)
      const auth = await token(tenant, [first!, second!])

      const a = await host(at)
      expect(a.address !== undefined).toBe(true)
      // Both chats loaded, each with its first turn ended.
      for (const chat of [first!, second!]) {
        expect(await send(a, chat, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
        await ended(a, chat, auth, 1)
      }
      const row = await holdRow(at, first!)
      let done = false
      const waiting = send(a, first!, auth, "the second message", "key-2").then((got) => {
        done = true
        return got
      })
      await until("A's wait for the first chat's row", () => running(USER, CHAT_LOCK))
      expect(await send(a, second!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      expect({ done, waits: await running(USER, CHAT_LOCK) }).toEqual({ done: false, waits: true })
      await row.commit()
      expect(await waiting).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      await ended(a, first!, auth, 5)
      await ended(a, second!, auth, 5)
      expect(await stop(a, "SIGTERM")).toBe(130)
      expect(await a.err).toBe("")
    }, SLOW)

    test("the hand-over at SIGTERM: B waits; A stops (130), its launch ended and its lease released; B takes it within a bound (epoch 2) and serves", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const a = await host(at)
      expect(await send(a, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(a, chat!, auth, 1)
      const b = begin(at)
      expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)
      // The bound starts at the signal, so A's drain counts in it. The
      // lease's `until` (3 s) is far: B's take within 2 s of the signal is
      // the release's, not the lease's end.
      const stopped = stop(a, "SIGTERM")
      const serving = within(b.ready, 2_000)
      expect(await stopped).toBe(130)
      expect(await a.err).toBe("")
      expect(await launchesOf(at)).toEqual(["1 exit"])
      const served = await serving
      if (served === "late") throw new Error("B did not take the lease within 2 s of A's SIGTERM")
      expect(await leaseOf(at)).toBe("2 live")
      expect(await send(served, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      expect(await send(served, chat!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      await ended(served, chat!, auth, 5)
      expect(await stop(served, "SIGTERM")).toBe(130)
      expect(await served.err).toBe(WAITING)
      expect(await launchesOf(at)).toEqual(["1 exit", "2 exit"])
      expect(await leaseOf(at)).toBe("2 ended")
    }, SLOW)

    for (const [signal, text, code, why] of [["SIGTERM", "the deploy's message", 130, "exit"], ["SIGKILL", "the crash's message", null, "crash"]] as const) {
      test(`a turn in flight when its host ends by ${signal}: the host that waits for the lease goes on with it at its start, and gives its one reply with no new send`, async () => {
        const at = await place()
        const tenant = crypto.randomUUID()
        const [chat] = await chatsOf(at, tenant, 1)
        const auth = await token(tenant, [chat!])
        const a = await host(at)
        expect(await send(a, chat!, auth, text, "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
        expect(await within(fake!.held(text).arrived, 15_000)).toBe(undefined)
        const b = begin(at)
        expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)
        const left = await stop(a, signal)
        if (code !== null) expect(left).toBe(code)
        const served = await within(b.ready, 15_000)
        if (served === "late") throw new Error("B did not take the lease")
        // No send, and no request that loads the chat: these only read.
        const all = await ended(served, chat!, auth, 1)
        expect(all.map(said)).toEqual([
          [1, "accepted", text],
          [2, "start", 1],
          [3, "start", 1],
          [4, "message", `the answer to ${text}`],
          [5, "end", "done"]
        ])
        expect((await rowsOf(at, chat!)).filter((line) => !line.startsWith("log 2 "))).toEqual([`msg 0 1 ${text}`, `msg 1 2 the answer to ${text}`, "turn 1 1 done", `launch 1 ${why}`, "launch 2 open"])
        expect(fake!.asked.filter((one) => one.chat === chat!).length).toBe(2)
        fake!.held(text).release()
        expect(await stop(served, "SIGTERM")).toBe(130)
        expect(await served.err).toBe(WAITING)
      }, SLOW)
    }

    test("a drain at SIGTERM that waits on the store is bounded by the lease's time: the end of each chat's launch waits for the chat's row, which root holds, and fails after the session's bound; there are more chats than the time has room for, and at the bound A ends its statement on the server, releases the lease and exits with code 1, and B takes the lease while root still holds the rows", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const chats = await chatsOf(at, tenant, 6)
      const auth = await token(tenant, chats)

      const a = await host(at)
      await Promise.all(chats.map(async (chat) => {
        expect(await send(a, chat, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
        await ended(a, chat, auth, 1)
      }))
      const b = begin(at)
      expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)
      const held = []
      for (const chat of chats) held.push(await holdRow(at, chat))
      // Each chat's unload waits 1 s for its row (`lockOf` of the lease's
      // time), one chat after another; the bound (the lease's 3 s from the
      // signal, then at most `LAST_MAX`, 2 s) ends A before the sixth.
      a.proc.kill("SIGTERM")
      const exiting = within(a.exited, 6_000)
      await until("A's drain's wait for the chat's row", () => running(USER, CHAT_LOCK))
      // From the signal on A's health is not good, while it still renews.
      expect(await healthOf(a.address!)).toEqual([503, { status: "ending" }])
      expect(await exiting).toBe(1)
      // A ended its statement on the server (its connection, with the
      // fence's shared lock) and released the lease: B takes it while root
      // still holds the row, within 2 s of A's end (the lease's `until`,
      // which A renewed in its drain, is later: the take is the release's).
      const served = await within(b.ready, 2_000)
      if (served === "late") throw new Error("B did not take the lease while root held the chats' rows")
      expect({ lease: await leaseOf(at), waits: await running(USER, CHAT_LOCK) }).toEqual({ lease: "2 live", waits: false })
      for (const row of held) await row.commit()
      expect(await launchesOf(at)).toEqual(chats.map(() => "1 open"))
      expect(await stop(served, "SIGTERM")).toBe(130)
    }, SLOW)

    test("a holder stopped inside a write: A's message passes the fence, A is stopped (SIGSTOP), and the server ends A's idle transaction after the session's bound; B then takes the lease (epoch 2), and A, resumed, writes nothing and exits with code 1", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const a = await host(at)
      expect(await send(a, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(a, chat!, auth, 1)
      const b = begin(at)
      expect(await within(b.told(WAITING), 15_000)).toBe(WAITING)

      // A's message passes the fence and waits for the chat's row; A
      // stops; root lets the row go, so A's transaction holds the fence's
      // shared lock with no statement.
      const row = await holdRow(at, chat!)
      const sending = send(a, chat!, auth, "the second message", "key-2").catch(() => "no answer")
      await until("A's wait for the chat's row", () => running(USER, CHAT_LOCK))
      a.proc.kill("SIGSTOP")
      await row.commit()
      // A renews no more, its lease ends, and B's take waits for A's
      // shared lock until the server ends A's idle transaction (2 s).
      const served = await within(b.ready, 15_000)
      if (served === "late") throw new Error("B did not take the lease while A was stopped")
      expect(await leaseOf(at)).toBe("2 live")
      a.proc.kill("SIGCONT")
      expect(await within(a.exited, 15_000)).toBe(1)
      await sending
      // A's message rolled back with its connection: the chat's rows are
      // those before it.
      expect(await rowsOf(at, chat!)).toEqual([
        "msg 0 1 the first message",
        "msg 1 1 the answer to the first message",
        "turn 1 1 done",
        "launch 1 open"
      ])
      expect(await stop(served, "SIGTERM")).toBe(130)
    }, SLOW)

    test("the lease lost: root gives it to another owner; the first host says so and exits with code 1, writing nothing more, its launch left open; then a second host takes it, closes that launch as a crash, and serves the chat", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])

      const first = await host(at)
      expect(first.address !== undefined).toBe(true)
      expect(await send(first, chat!, auth, "the first message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: false } })
      await ended(first, chat!, auth, 1)

      // The lease, given to another owner by root.
      await one().query(`use ${at.name}; update everchat_lease set owner = 'another', epoch = epoch + 1, until = ${NOW} + 60000 where id = 1`)
      const loss = lostLine(1, "a renew found it taken or ended")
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
      // Its unload's end of its launch was refused: the launch is open.
      expect(await launchesOf(at)).toEqual(["1 open"])

      // Root ends that lease; a second host takes it.
      await one().query(`use ${at.name}; update everchat_lease set until = 0 where id = 1`)
      const second = await host(at)
      expect(second.address !== undefined).toBe(true)
      expect(await leaseOf(at)).toBe("3 live")
      // The refused send wrote nothing: the chat holds the first turn alone.
      const before = await events(second, chat!, auth)
      if (!Array.isArray(before)) throw new Error(`no events: ${before}`)
      expect(before.map(said)).toEqual([[1, "accepted", "the first message"], [2, "start", 1], [3, "message", "the answer to the first message"], [4, "end", "done"]])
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
      expect(await launchesOf(at)).toEqual(["1 crash", "2 exit"])
    }, SLOW)

    test("the lease lost in the start: it is taken after the bind; the loss line, the bound on the end and a bad health come at once, while the start is held; then code 1, and no address", async () => {
      const at = await place()
      const held = launch(at, at.config, HELD_ENTRY)
      expect(await within(held.err.seen("held: the bind is held\n"), 15_000)).toBe("held: the bind is held\n")
      // The bind comes before the take, so no lease is held here.
      expect(await leaseOf(at)).toBe("0 ended")
      held.proc.stdin.write("\n")
      await held.proc.stdin.flush()
      const text = await within(held.err.seen("held: the start is held at http://127.0.0.1:"), 15_000)
      const start = /^held: the bind is held\nheld: the start is held at (http:\/\/127\.0\.0\.1:\d+)\n$/.exec(text)
      if (start === null) throw new Error(`the start is not held: ${text}`)
      expect(await leaseOf(at)).toBe("1 live")
      expect(await healthOf(start[1]!)).toEqual([200, { status: "waiting" }])
      await one().query(`use ${at.name}; update everchat_lease set owner = 'another', epoch = epoch + 1, until = ${NOW} + 60000 where id = 1`)
      // The loss line and the bound's start, while the start is still held.
      const told = text + lostLine(1, "a renew found it taken or ended") + "held: the limit started\n"
      expect(await within(held.err.seen("held: the limit started\n"), 15_000)).toBe(told)
      expect(await healthOf(start[1]!)).toEqual([503, { status: "ending" }])
      // The start let go: it ends there, with no address.
      held.proc.stdin.end()
      expect(await within(held.proc.exited, 15_000)).toBe(1)
      expect(await held.out.all).toBe("")
      expect(await held.err.all).toBe(told)
      expect(await launchesOf(at)).toEqual([""])
    }, SLOW)

    test("SIGTERM in the bind: the bound starts at the signal, while the bind is held; the bind let go, the host ends (130) and never takes the lease", async () => {
      const at = await place()
      const held = launch(at, at.config, HELD_ENTRY)
      expect(await within(held.err.seen("held: the bind is held\n"), 15_000)).toBe("held: the bind is held\n")
      held.proc.kill("SIGTERM")
      const told = "held: the bind is held\nheld: the limit started\n"
      expect(await within(held.err.seen("held: the limit started\n"), 5_000)).toBe(told)
      held.proc.stdin.end()
      expect(await within(held.proc.exited, 15_000)).toBe(130)
      expect(await held.out.all).toBe("")
      expect(await held.err.all).toBe(told)
      expect(await leaseOf(at)).toBe("0 ended")
    }, SLOW)

    test("health: a host that waits for the lease answers GET /health with 200 and `waiting`, with no token, and every other request 503 with retry-after; it serves once it holds the lease; a SIGTERM while it waits ends it, and it never takes the lease", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])
      const a = await host(at)
      expect(await healthOf(a.address!)).toEqual([200, { status: "serving" }])

      const waiter = async (name: string) => {
        const port = await freePort()
        const config = changed(at, name, (config) => {
          config.listen = { host: NAMED_HOST, port }
        })
        const waits = begin(at, config)
        expect(await within(waits.told(WAITING), 15_000)).toBe(WAITING)
        return { ...waits, address: `http://${NAMED_HOST}:${port}` }
      }
      const b = await waiter("b")
      expect(await healthOf(b.address)).toEqual([200, { status: "waiting" }])
      for (const [method, route] of [["POST", `/v1/chats/${chat}/messages`], ["GET", `/v1/chats/${chat}/events?after=0`], ["POST", "/v1/chats"], ["POST", "/health"], ["GET", "/"]] as const) {
        const got = await fetch(b.address + route, { method, headers: { authorization: "Bearer " + auth, origin: ORIGIN } })
        expect([route, got.status, got.headers.get("retry-after"), ((await got.json()) as { error: string }).error]).toEqual([route, 503, "1", "busy"])
      }

      // Another that waits, stopped: the lease stays A's.
      const c = await waiter("c")
      c.proc.kill("SIGTERM")
      expect(await within(c.proc.exited, 15_000)).toBe(130)
      expect((await c.ready).address).toBe(undefined)
      expect(await leaseOf(at)).toBe("1 live")

      expect(await stop(a, "SIGTERM")).toBe(130)
      const served = await within(b.ready, 15_000)
      if (served === "late") throw new Error("B did not take the lease")
      expect(served.address).toBe(b.address)
      expect(await healthOf(b.address)).toEqual([200, { status: "serving" }])
      expect((await send(served, chat!, auth, "the first message", "key-1")).status).toBe(200)
      await ended(served, chat!, auth, 1)
      expect(await stop(served, "SIGTERM")).toBe(130)
      expect(await leaseOf(at)).toBe("2 ended")
    }, SLOW)

    test("a host with a wrong schema or a wrong stage never opens its port: it ends with that line also where its port is taken", async () => {
      const at = await place()
      const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") })
      open.push(() => taken.stop(true))
      const wrong = changed(at, "wrong", (config) => {
        config.listen.port = taken.port
        config.store.stage = "acme_qa"
      })
      expect((await refused(await host(at, wrong))).err).toStartWith("everchat host: the database is of the stage acme_dev, ")
      const right = changed(at, "right", (config) => {
        config.listen.port = taken.port
      })
      await one().query(`use ${at.name}; alter table everchat_view add column extra int`)
      const got = await refused(await host(at, right))
      expect({ code: got.code, out: got.out }).toEqual({ code: 1, out: "" })
      expect(got.err).toContain("everchat_view")
      expect(got.err).not.toContain("EADDRINUSE")
      expect(await leaseOf(at)).toBe("0 ended")
    }, SLOW)

    test("the instructions of the config go into the head of each chat's requests; a changed text holds after a restart, from the chat's next load; with none there is no such section", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])
      const TITLE = "# The user's instructions"
      const written = (text: string) => JSON.stringify(text).slice(1, -1)
      // A run of the host with `instructions`, one turn, and the last
      // request of the chat.
      const turn = async (name: string, instructions: string | undefined, text: string, key: string, after: number) => {
        const h = await host(at, changed(at, name, (config) => {
          if (instructions !== undefined) config.instructions = instructions
        }))
        expect((await send(h, chat!, auth, text, key)).status).toBe(200)
        await ended(h, chat!, auth, after)
        expect(await stop(h, "SIGTERM")).toBe(130)
        const bodies = fake!.asked.filter((one) => one.chat === chat).map((one) => one.body)
        return bodies.at(-1)!
      }
      const first = await turn("one", "Answer in French.\nBe \"brief\".", "hello from A", "key-1", 1)
      expect(first).toContain(written(`\n${TITLE}\n\nAnswer in French.\nBe "brief".\n`))
      const second = await turn("two", "Answer in Dutch.", "hello from B", "key-2", 5)
      expect(second).toContain(written(`\n${TITLE}\n\nAnswer in Dutch.\n`))
      expect(second).not.toContain("Answer in French")
      const third = await turn("three", undefined, "the first message", "key-3", 9)
      expect(third).not.toContain(TITLE)
    }, SLOW)

    test("the database away while the host serves: each route answers 503 busy with retry-after, the health stays 200, and the host goes on once the database is back", async () => {
      // A long lease: this one outlives the time that the database is away.
      const at = await place({ time: 60_000, renew: 500, wait: 100 })
      const tenant = crypto.randomUUID()
      const [chat, unread] = await chatsOf(at, tenant, 2)
      const auth = await token(tenant, [chat!, unread!])
      const own = "Bearer " + await Effect.runPromise(Effect.orDie(makeBackendToken(Redacted.make(SECRET), { tenant, exp: Math.floor(Date.now() / 1000) + 300 })))
      const way = path.join(at.root, "way")
      const database = await bridge(one().socket, { path: way })
      const h = await host(at, changed(at, "way", (config) => {
        config.store.server.socket = way
      }))
      expect((await send(h, chat!, auth, "the first message", "key-1")).status).toBe(200)
      await ended(h, chat!, auth, 1)

      await database.cut()
      const answers = async (route: string, init: RequestInit) => {
        const got = await fetch(h.address + route, init)
        return [route, got.status, got.headers.get("retry-after"), ((await got.json()) as { error: string }).error]
      }
      const read = { headers: { authorization: "Bearer " + auth } }
      const post = (text: unknown, authorization: string, more = {}) => ({
        method: "POST",
        headers: { authorization, "content-type": "application/json", ...more },
        body: JSON.stringify(text)
      })
      for (
        const [route, init] of [
          [`/v1/chats/${chat}/messages`, post({ text: "the second message" }, "Bearer " + auth, { "idempotency-key": "key-2" })],
          [`/v1/chats/${unread}/messages`, post({ text: "the second message" }, "Bearer " + auth, { "idempotency-key": "key-2" })],
          [`/v1/chats/${unread}/messages?from=0&to=100`, read],
          [`/v1/chats/${unread}/events?after=0&limit=100&wait=0`, read],
          ["/v1/chats", post({ chat: crypto.randomUUID(), pick: PICK }, own)],
          [`/v1/chats/${chat}/usage?after=0`, { headers: { authorization: own } }]
        ] as const
      ) {
        expect(await answers(route, init)).toEqual([route, 503, "1", "busy"])
      }
      expect(await healthOf(h.address!)).toEqual([200, { status: "serving" }])

      await database.mend()
      expect(await send(h, chat!, auth, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      await ended(h, chat!, auth, 5)
      expect(await stop(h, "SIGTERM")).toBe(130)
    }, SLOW)

    test("the password of the store's user changes while the host serves, its connections ended, a turn in flight: a send before the secret gives the new one gets 503 busy, then all goes on under the same lease, with each message once, and neither password in a line or a row", async () => {
      // A long lease: this one outlives the time before the secret's change.
      const at = await place({ time: 60_000, renew: 500, wait: 100 })
      const tenant = crypto.randomUUID()
      const [busy, chat] = await chatsOf(at, tenant, 2)
      const auth = await token(tenant, [busy!, chat!])
      const change = async () => {
        const password = "pw-" + crypto.randomUUID()
        await one().query(`set password for '${USER}'@'%' = password('${password}')`)
        return password
      }
      open.push(() => one().query(`set password for '${USER}'@'%' = password('${PASSWORD}')`))
      const secret = path.join(at.root, "secret.json")
      const write = (password: string) => fs.writeFileSync(secret, JSON.stringify({ engine: "mariadb", username: USER, password }))
      const first = await change()
      write(first)
      const h = await host(at, changed(at, "rotated", (config) => {
        config.login = { aws: { secret } }
      }), ROTATED_ENTRY)
      expect(h.address !== undefined).toBe(true)
      expect((await send(h, chat!, auth, "the first message", "key-1")).status).toBe(200)
      await ended(h, chat!, auth, 1)
      expect((await send(h, busy!, auth, "the rotation's message", "key-1")).status).toBe(200)
      expect(await within(fake!.held("the rotation's message").arrived, 15_000)).toBe(undefined)

      const second = await change()
      const ids = (await one().query(`select id from information_schema.processlist where user = '${USER}'`)).trim().split("\n")
      expect(ids.length).toBeGreaterThan(1)
      await one().query(ids.map((id) => `kill connection ${id}`).join("; "))
      expect(await send(h, chat!, auth, "the second message", "key-2")).toMatchObject({ status: 503, body: { error: "busy" } })
      expect(await healthOf(h.address!)).toEqual([200, { status: "serving" }])
      write(second)
      const passed: Array<unknown> = []
      await until("the send with the new password", async () => {
        const got = await send(h, chat!, auth, "the second message", "key-2")
        if (got.status !== 503) passed.push(got)
        return got.status !== 503
      })
      expect(passed).toEqual([{ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } }])
      fake!.held("the rotation's message").release()
      await ended(h, busy!, auth, 1)
      await ended(h, chat!, auth, 5)
      expect(await messages(h, busy!, auth)).toEqual([
        { i: 0, kind: "user", text: "the rotation's message" },
        { i: 1, kind: "asst", text: "the answer to the rotation's message" }
      ])
      expect(await messages(h, chat!, auth)).toEqual([
        { i: 0, kind: "user", text: "the first message" },
        { i: 1, kind: "asst", text: "the answer to the first message" },
        { i: 2, kind: "user", text: "the second message" },
        { i: 3, kind: "asst", text: "the answer to the second message" }
      ])
      expect(await leaseOf(at)).toBe("1 live")
      expect(await stop(h, "SIGTERM")).toBe(130)
      expect(await leaseOf(at)).toBe("1 ended")

      const err = await h.err
      expect(err).toContain("gave another one")
      const rows = await one().query(`use ${at.name}; ${TABLES.map((table) => `select * from ${table.name};`).join("\n")}`)
      // The rows are there to look at: a message's text is among them.
      expect(rows).toContain("the answer to the rotation's message")
      for (const hidden of [first, second]) {
        expect(h.out + err).not.toContain(hidden)
        expect(rows).not.toContain(hidden)
      }
      // One read at the start, then at most one in 2 s: no storm.
      expect(fs.readFileSync(secret + ".reads", "utf8").trim().split("\n").length).toBeLessThanOrEqual(5)
    }, SLOW)

    test("over TCP with verified TLS, the config from the environment and the store's user made with `require ssl`: a turn passes, each connection is of TCP; by the socket, with no TLS, the server refuses that user", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])
      open.push(() => one().query(`alter user '${USER}'@'%' require none`))
      await one().query(`alter user '${USER}'@'%' require ssl`)
      expect((await refused(await host(at))).err).toBe("everchat host: the store on MariaDB: the server refused the user or the password (ER_ACCESS_DENIED_ERROR)\n")

      const json = fs.readFileSync(changed(at, "tcp", (config) => {
        config.store.server = tcp()
      }), "utf8")
      const h = await host(at, { json })
      expect((await send(h, chat!, auth, "hello from A", "key-1")).status).toBe(200)
      await ended(h, chat!, auth, 1)
      const from = (await one().query(`select host from information_schema.processlist where user = '${USER}'`)).trim().split("\n")
      expect(from.length).toBeGreaterThan(1)
      for (const place of from) expect(place).toMatch(/:\d+$/)
      expect(await stop(h, "SIGTERM")).toBe(130)
      expect(await h.err).toBe("")
    }, SLOW)

    test("the server restarts under a host that serves, two turns in flight: each send gets 503 busy while the server is down, and passes with the same key after; all goes on under the same lease, with each message and each event once, whether a turn's reply comes after the restart or while the server is down", async () => {
      // A long lease: this one outlives the restart.
      const at = await place({ time: 60_000, renew: 500, wait: 100 })
      const tenant = crypto.randomUUID()
      const [chat, busy, cut] = await chatsOf(at, tenant, 3)
      const auth = await token(tenant, [chat!, busy!, cut!])
      const h = await host(at, changed(at, "tcp", (config) => {
        config.store.server = tcp()
      }))
      expect((await send(h, chat!, auth, "the first message", "key-1")).status).toBe(200)
      await ended(h, chat!, auth, 1)
      for (const [one, text] of [[busy!, "the restart's message"], [cut!, "the outage's message"]] as const) {
        expect((await send(h, one, auth, text, "key-1")).status).toBe(200)
        expect(await within(fake!.held(text).arrived, 15_000)).toBe(undefined)
      }

      await one().down()
      fake!.held("the outage's message").release()
      for (const [one, text, key] of [[chat!, "the second message", "key-2"], [busy!, "the restart's message", "key-1"]] as const) {
        expect(await send(h, one, auth, text, key)).toMatchObject({ status: 503, body: { error: "busy" } })
      }
      expect(await healthOf(h.address!)).toEqual([200, { status: "serving" }])
      await one().up()

      // The same sends, each until it passes.
      const passes = async (chat: string, text: string, key: string) => {
        let got = await send(h, chat, auth, text, key)
        await until("a send after the restart", async () => {
          if (got.status === 503) got = await send(h, chat, auth, text, key)
          return got.status !== 503
        })
        return got
      }
      expect(await passes(chat!, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
      expect(await passes(busy!, "the restart's message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      fake!.held("the restart's message").release()
      expect((await ended(h, chat!, auth, 5)).map(said)).toEqual([
        [1, "accepted", "the first message"],
        [2, "start", 1],
        [3, "message", "the answer to the first message"],
        [4, "end", "done"],
        [5, "accepted", "the second message"],
        [6, "start", 2],
        [7, "message", "the answer to the second message"],
        [8, "end", "done"]
      ])
      expect((await ended(h, busy!, auth, 1)).map(said)).toEqual([[1, "accepted", "the restart's message"], [2, "start", 1], [3, "message", "the answer to the restart's message"], [4, "end", "done"]])

      // The turn whose reply came while the server was down could not write
      // it, and stopped its chat's turn loop: the host loads the chat again
      // by itself, so the turn goes on, with no new message, and gives its
      // one reply. A send again with its key changes nothing.
      const all = await ended(h, cut!, auth, 1)
      expect(all.map((event) => event.n)).toEqual(all.map((_, i) => i + 1))
      expect(all.filter((event) => event.type === "start").length).toBeGreaterThan(1)
      expect(all.filter((event) => event.type !== "start").map((event) => said(event).slice(1))).toEqual([
        ["accepted", "the outage's message"],
        ["message", "the answer to the outage's message"],
        ["end", "done"]
      ])
      expect(await passes(cut!, "the outage's message", "key-1")).toEqual({ status: 200, body: { n: 1, first: 0, last: 0, repeat: true } })
      expect(await passes(cut!, "the third message", "key-2")).toMatchObject({ status: 200, body: { repeat: false } })
      await ended(h, cut!, auth, all.length + 1)
      expect(((await messages(h, cut!, auth)) as Array<{ text: string }>).map((one) => one.text)).toEqual([
        "the outage's message",
        "the answer to the outage's message",
        "the third message",
        "the answer to the third message"
      ])
      expect((await one().query(`use ${at.name}; select count(*) from everchat_turn where status <> 'done'`)).trim()).toBe("0")

      expect(await leaseOf(at)).toBe("1 live")
      expect(await stop(h, "SIGTERM")).toBe(130)
      expect(await leaseOf(at)).toBe("1 ended")
    }, SLOW)

    for (const kind of ["read", "write"] as const) {
      test(`the table of the token use is held with a ${kind} lock while a compaction's result is written: ${kind === "read" ? "5 paid compactions in a row, then the long pause" : "the loads that fail pay nothing"}; once the table is free, the message that waits for it gets its one reply with no new send`, async () => {
        const at = await place()
        const tenant = crypto.randomUUID()
        const [chat] = await chatsOf(at, tenant, 1)
        const auth = await token(tenant, [chat!])
        const h = await host(at, at.config, QUICK_ENTRY)
        const { arrived, release } = fake!.summed(chat!)
        expect((await send(h, chat!, auth, LONG, "key-1")).status).toBe(200)
        expect(await within(arrived, 15_000)).toBe(undefined)
        await ended(h, chat!, auth, 1)
        expect((await send(h, chat!, auth, "the second message", "key-2")).status).toBe(200)
        const table = await holdTable(at, "everchat_usage", kind)
        release()
        // Each write waits for the table until its bound (1 s).
        if (kind === "read") expect(await within(h.told("a chat lost the results of 5 requests"), 20_000)).not.toBe("late")
        else await until("the fourth launch", async () => Number((await one().query(`use ${at.name}; select count(*) from everchat_launch`)).trim()) >= 4)
        const of = (sums: boolean) => fake!.asked.filter((one) => one.chat === chat && one.sums === sums)
        const paid = of(true).length
        // The first compaction was sent before the first turn's end was
        // written, so that end may set the count back once.
        expect(paid).toBeGreaterThanOrEqual(kind === "read" ? 5 : 1)
        expect(paid).toBeLessThanOrEqual(kind === "read" ? 6 : 1)
        // The second turn waits for the compaction. While its write waits for
        // the table, the memory has it already, so a turn that looks just
        // then sends its request too, in the same try: one more at the most
        // for each compaction.
        const turns = of(false).length
        expect(turns).toBeGreaterThanOrEqual(1)
        expect(turns).toBeLessThanOrEqual(1 + paid)
        await table.unlock()
        const all = await ended(h, chat!, auth, 5)
        expect(all.filter((event) => event.type === "message").map((event) => said(event)[2]).at(-1)).toBe("the answer to the second message")
        expect({ sums: of(true).length, turns: of(false).length }).toEqual({ sums: paid + 1, turns: turns + 1 })
        const times = of(true).map((one) => one.at)
        if (kind === "read") expect(times[paid]! - times[paid - 1]!).toBeGreaterThanOrEqual(3_000)
        expect((await one().query(`use ${at.name}; select concat(n, ' ', status) from everchat_turn order by n`)).trim()).toBe("1 done\n2 done")
        expect(await stop(h, "SIGTERM")).toBe(130)
      }, SLOW)
    }

    test("a gateway that repeats the key in its errors, in the body and in the code field, for a try that is sent again and for the last one: the key is in no event, message, line or row", async () => {
      const at = await place()
      const tenant = crypto.randomUUID()
      const [chat] = await chatsOf(at, tenant, 1)
      const auth = await token(tenant, [chat!])
      const h = await host(at)
      expect((await send(h, chat!, auth, REFUSED, "key-1")).status).toBe(200)
      const all = await ended(h, chat!, auth, 1)
      const why = "OpenAI answered 401: it refused the key"
      expect(all.map((event) => said(event).slice(1))).toEqual([
        ["accepted", REFUSED],
        ["start", 1],
        ["message", `No reply: ${why}. Send a message to try again.`],
        ["end", "failed"]
      ])
      expect(await stop(h, "SIGTERM")).toBe(130)
      const rows = await one().query(`use ${at.name}; ${TABLES.map((table) => `select * from ${table.name};`).join("\n")}`)
      // The rows are there to look at: the end's reason, and the diagnostic
      // of the try that was sent again.
      expect(rows).toContain(why)
      expect(rows).toContain("OpenAI answered 503: it could not serve the request now")
      for (const text of [JSON.stringify(all), rows, h.out, await h.err]) expect(text).not.toContain(GATEWAY_KEY)
    }, SLOW)

    test("a store that a host cannot use at its start: each fault has its own line, by the error's code, and none names the user, the password or the address", async () => {
      const at = await place()
      const other = path.join(at.root, "other.pem")
      fs.writeFileSync(other, authority("another authority").ca)
      // A server with no TLS (`--skip-ssl`: 11.8 makes a certificate of its
      // own else), at a port of the bridge.
      const plain = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "plain-")), ["--skip-ssl"])
      open.push(() => plain.stop())
      const noTls = (await bridge(plain.socket, { host: "127.0.0.1", port: 0 })).port
      const gone = await bridge(one().socket, { host: "127.0.0.1", port: 0 })
      await gone.cut()

      // The user and the password are of the environment, so a wrong one
      // is made on the server.
      const line = async (name: string, server: unknown, schema = at.name) => {
        const got = await refused(await host(at, changed(at, name, (config) => {
          config.store.server = server
          config.store.schema = schema
        })))
        for (const hidden of [USER + "'", PASSWORD, "localhost", "127.0.0.1", String(port), at.root]) expect(got.err).not.toContain(hidden)
        expect({ code: got.code, out: got.out }).toEqual({ code: 1, out: "" })
        return got.err
      }
      const told = (what: string) => `everchat host: the store on MariaDB: ${what}\n`
      expect(await line("ca", tcp({ tls: { ca: other } }))).toBe(
        told("the server's certificate could not be verified: no authority of server.tls.ca (or of the system's list) signed it, or its time is over (HANDSHAKE_SSL_ERROR)")
      )
      expect(await line("name", tcp({ host: "127.0.0.1" }))).toBe(told("the server's certificate does not name server.host (HANDSHAKE_SSL_ERROR)"))
      expect(await line("notls", tcp({ port: noTls }))).toBe(told("the server offers no TLS (HANDSHAKE_NO_SSL_SUPPORT)"))
      expect(await line("closed", tcp({ port: gone.port }))).toBe(told("nothing listens at the server's address (ECONNREFUSED)"))
      expect(await line("socket", { socket: path.join(at.root, "none") })).toBe(told("the file of server.socket is not there (ENOENT)"))
      expect(await line("schema", tcp(), "acme_none")).toBe(told("the user has no right on the schema that the config names, or the schema is not there (ER_DBACCESS_DENIED_ERROR)"))
      open.push(() => one().query(`set password for '${USER}'@'%' = password('${PASSWORD}')`))
      await one().query(`set password for '${USER}'@'%' = password('another-password')`)
      expect(await line("password", tcp())).toBe(told("the server refused the user or the password (ER_ACCESS_DENIED_ERROR)"))
      await one().query(`set password for '${USER}'@'%' = password('${PASSWORD}')`)
      // A server that takes the connection and says nothing, as a frozen one.
      const silent = net.createServer(() => {})
      open.push(() => silent.close())
      await new Promise<void>((listening) => silent.listen(0, "127.0.0.1", listening))
      expect(await line("silent", tcp({ port: (silent.address() as net.AddressInfo).port }))).toBe(told("the server does not answer (no answer in time)"))
      open.push(() => one().query("set global read_only = 0"))
      await one().query("set global read_only = 1")
      expect(await line("replica", tcp())).toBe(
        told("the server is read-only, as a replica is: the config must name the server that takes the writes (ER_OPTION_PREVENTS_STATEMENT)")
      )
    }, SLOW)

    test("the stage: a host whose config names another stage than the database, or a database that names none, exits with code 1 and one line, with no address, before it takes the lease; once the administrator has changed the name it serves", async () => {
      const at = await place()
      const config = path.join(at.root, "qa.json")
      const text = JSON.parse(fs.readFileSync(at.config, "utf8"))
      fs.writeFileSync(config, JSON.stringify({ ...text, store: { ...text.store, stage: "acme_qa" } }))
      const line = (has: string) => `everchat host: the database ${has}, and the config's stage is acme_qa: this host does not work on it until an administrator changes the name in everchat_lease.stage\n`
      expect(await refused(await host(at, config))).toEqual({ code: 1, out: "", err: line("is of the stage acme_dev") })
      await one().query(`use ${at.name}; update everchat_lease set stage = '' where id = 1`)
      expect(await refused(await host(at, config))).toEqual({ code: 1, out: "", err: line("names no stage") })
      expect(await leaseOf(at)).toBe("0 ended")
      await one().query(`use ${at.name}; update everchat_lease set stage = 'acme_qa' where id = 1`)
      const served = await host(at, config)
      expect(served.address !== undefined).toBe(true)
      expect(await leaseOf(at)).toBe("1 live")
      expect(await stop(served, "SIGTERM")).toBe(130)
    }, SLOW)

    // The deletion by an administrator while the host serves: `file`, with
    // `variable` set to the UUID of what goes. In both cases `gone` is
    // loaded, with a turn in flight (the vendor holds its reply) and a
    // socket open; `kept` are the chats that stay. `first`: what the host
    // sees first after the deletion, a message into `gone` or the reply of
    // its turn.
    const deletion = async (o: { file: string; variable: string; said: string; whole: boolean; first: "a message" | "the reply"; prints: (uuid: string) => string }) => {
      const at = await place()
      const [tenant, other] = [crypto.randomUUID(), crypto.randomUUID()]
      const [gone, sibling] = await chatsOf(at, tenant, 2)
      const [far] = await chatsOf(at, other, 1)
      const auth = await token(tenant, [gone!, sibling!])
      const authFar = await token(other, [far!])
      // The chats that stay: the tenant's other chat too, unless the whole
      // tenant goes.
      const kept: ReadonlyArray<readonly [string, string]> = o.whole ? [[far!, authFar]] : [[sibling!, auth], [far!, authFar]]
      const removed = o.whole ? [gone!, sibling!] : [gone!]
      const a = await host(at)
      expect(a.address !== undefined).toBe(true)
      for (const [chat, own] of [[sibling!, auth], [far!, authFar]] as const) {
        expect((await send(a, chat, own, "the first message", "key-1")).status).toBe(200)
        await ended(a, chat, own, 1)
      }
      expect((await send(a, gone!, auth, o.said, "key-1")).status).toBe(200)
      expect(await within(fake!.held(o.said).arrived, 15_000)).toBe(undefined)
      const ids = (await one().query(`use ${at.name}; select id from everchat_chat where uuid in (${removed.map((chat) => `x'${chat.replaceAll("-", "")}'`).join(", ")})`)).trim().split("\n")
      expect(ids.length).toBe(removed.length)

      // The socket, open before the deletion.
      const ws = new WebSocket(a.api.replace("http:", "ws:") + gone + "/socket")
      open.push(() => ws.close())
      const frames: Array<Record<string, unknown>> = []
      const wake: Array<() => void> = []
      ws.onmessage = (event) => {
        frames.push(JSON.parse(String(event.data)))
        for (const one of wake.splice(0)) one()
      }
      const frame = async (type: string) => {
        for (;;) {
          const found = frames.find((one) => one["type"] === type)
          if (found !== undefined) return found
          await new Promise<void>((resolve) => wake.push(resolve))
        }
      }
      await new Promise((resolve) => (ws.onopen = resolve))
      ws.send(JSON.stringify({ type: "auth", token: auth, after: 0 }))
      expect(await within(frame("ready"), 5_000)).toEqual({ type: "ready" })

      const uuid = o.whole ? tenant : gone!
      const printed = await one().query(`use ${at.name}; set ${o.variable} = '${uuid}';\n${fs.readFileSync(path.join(ADMIN, o.file), "utf8")}`)
      expect(printed.trim()).toBe(o.prints(uuid))

      // The deleted chat is answered as a chat that is not there: on the
      // open socket, whose chat is loaded, and on every route.
      const answers = async () => {
        ws.send(JSON.stringify({ type: "say", id: "say-1", text: "the third message" }))
        expect(await within(frame("error"), 15_000)).toEqual({ type: "error", id: "say-1", error: "no_chat", message: "This tenant has no chat with this UUID." })
        const both = await token(tenant, removed)
        for (const chat of removed) {
          expect([(await send(a, chat, both, "the third message", "key-3")).status, await messages(a, chat, both), await events(a, chat, both)]).toEqual([404, 404, 404])
        }
      }
      // The held reply comes, and the host goes on with the other chats.
      const goesOn = async () => {
        fake!.held(o.said).release()
        for (const [chat, own] of kept) {
          expect(await send(a, chat, own, "the second message", "key-2")).toEqual({ status: 200, body: { n: 5, first: 2, last: 2, repeat: false } })
          await ended(a, chat, own, 5)
          expect(await messages(a, chat, own)).toEqual([
            { i: 0, kind: "user", text: "the first message" },
            { i: 1, kind: "asst", text: "the answer to the first message" },
            { i: 2, kind: "user", text: "the second message" },
            { i: 3, kind: "asst", text: "the answer to the second message" }
          ])
        }
      }
      if (o.first === "the reply") {
        // The turn gets its reply while its chat is still loaded: its own
        // write is the first to find the chat gone.
        await goesOn()
        await answers()
      } else {
        await answers()
        await goesOn()
      }
      expect(await leaseOf(at)).toBe("1 live")
      expect(await stop(a, "SIGTERM")).toBe(130)
      // Of the deleted chats no row is left or came back, after the host's
      // end too; each chat that stays ended its launch.
      const counts = (await one().query(`use ${at.name}; ${OF_CHAT.map((table) => `select concat('${table} ', count(*)) from ${table} where chat in (${ids.join(", ")});`).join("\n")}`)).trim().split("\n")
      expect(counts).toEqual(OF_CHAT.map((table) => `${table} 0`))
      expect((await one().query(`use ${at.name}; select count(*) from everchat_chat`)).trim()).toBe(String(kept.length))
      expect((await one().query(`use ${at.name}; select count(*) from everchat_tenant`)).trim()).toBe(o.whole ? "1" : "2")
      expect(await launchesOf(at)).toEqual(kept.map(() => "1 exit"))
    }

    test("a chat deleted by the administrator while the host serves it, its turn in flight: the open socket and each route answer as for a chat that is not there, nothing of it is written again, and the host goes on with the other chats", async () => {
      await deletion({ file: "deletechat.sql", variable: "@everchat_chat", said: "the deleted chat's message", whole: false, first: "a message", prints: (uuid) => `deleted the chat ${uuid}` })
    }, SLOW)

    test("a tenant deleted by the administrator while the host serves two of its chats, one with its turn in flight: the same, for both chats, and the host goes on with the other tenant's chat", async () => {
      await deletion({ file: "deletetenant.sql", variable: "@everchat_tenant", said: "the deleted tenant's message", whole: true, first: "the reply", prints: (uuid) => `deleted the tenant ${uuid} and all its chats` })
    }, SLOW)

    test("a port that is taken: the host exits with code 1 and one line that names listen.host and the platform's code, and not the host; it never takes the lease", async () => {
      const at = await place()
      const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") })
      open.push(() => taken.stop(true))
      const config = path.join(at.root, "taken.json")
      fs.writeFileSync(config, JSON.stringify({
        store: { server: { socket: one().socket }, schema: at.name, stage: STAGE, pool: 4 },
        listen: { host: "127.0.0.1", port: taken.port },
        origins: [ORIGIN]
      }))
      const got = await refused(await host(at, config))
      expect(got).toEqual({ code: 1, out: "", err: `everchat host: the server could not listen at listen.host, port ${taken.port} (EADDRINUSE)\n` })
      expect(await leaseOf(at)).toBe("0 ended")
    }, SLOW)
  })
}
