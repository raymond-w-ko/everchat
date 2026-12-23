// The test of two tenants on MariaDB (docs/schema.html, section 1, "The
// tenant boundary"): the contract's suite of two tenants (`tenantCases`,
// packages/sqlite/AGENTS.md, "The contract's suites"), from the same text as
// on SQLite, with the harness of `../tests/harness.ts`, on each server that
// `EVERCHAT_MARIADB` names (`just test-mariadb` gives 10.11 and 11.8). One
// server for each version, started under the file's temporary directory
// before its cases and stopped after them, the versions one after the
// other. A case that reads `Reads.version` skips (the store on MariaDB has
// none); every other case of the suite runs.
//
// MariaDB's own cases, on each server:
//
// - The shape: `information_schema` of a fresh schema gives the tables with
//   a column `chat`, and each table's columns that refer to `everchat_pick`,
//   as the suite's constants (`shape`), which SQLite's test file checks
//   against its pragmas.
// - The deletion (docs/schema.html, section 1, "Deletes cascade from tenant
//   to chat to rows"; the administrator's files
//   `schema/mariadb-admin/deletetenant.sql` and `deletechat.sql`, run by
//   the server's own client as root): on a copy of the suite's database of
//   two tenants, where each chat has rows in every table of a chat and a
//   function's call with its program, a deletion leaves no row of what it
//   names, and keeps every other row of every table as it was; a UUID that
//   is not there, a text that is no UUID and no variable change nothing,
//   and say so; a user that may only read and delete rows of `everchat_chat`
//   and `everchat_tenant` can run both, with the documented command; while a
//   deletion is not yet committed, only a write into
//   the chat whose rows are just before the deleted one's waits for it.
// - A long deletion under the product's store and its lease: each write into
//   the chat fails as busy after the session's bound on a wait for a lock
//   (`lockOf` of `./lease.ts`), so the renew passes, the lease is kept past
//   its time, and another tenant's writes go on.
// - A table that another session holds (`lock tables`, as a change of the
//   schema does) for longer than the lease's time: the same, for a write
//   into it, by the same bound (`lock_wait_timeout`); the lease is kept, and
//   the write passes once the table is free, and after an `alter table`
//   that the store's connections did not know of.
// - A place is made one time (the harness's head): eight calls of the
//   harness at once on a fresh place, none of which writes a row of the
//   store (the contract's `copy` is of a place that no store has open),
//   each pass, and the server has one schema of that name, with the seed's
//   rows as one call's making gives, and the copy has the place's rows.
//
// With the variable not there (the unit tier, the scoped check), the cases
// skip, and their name says so; set with no path in it, one case fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Cause, Context, Effect, Exit, Fiber, Layer, Redacted, Scope } from "effect"
import { SqlClient } from "effect/sql"
import { Chats, unreached } from "@everchat/core/store"
import { change, options } from "@everchat/sqlite/contract/harness"
import { both, chatId, shape, TENANT_A, TENANT_B, tenantCases } from "@everchat/sqlite/contract/tenant"
import { mariadbHarness } from "../tests/harness.ts"
import { Lease } from "./lease.ts"
import { checkedStore } from "./mariadb.ts"
import { session } from "./session.ts"
import { TABLES } from "./tables.ts"
import { STAGE, texts } from "../tests/schema.ts"
import { PASSWORD, type Server, serverPaths, start, USER, VARIABLE, WAIT_MAX } from "../tests/server.ts"

// The administrator's files.
const ADMIN = path.join(import.meta.dir, "../../../schema/mariadb-admin")

const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a start or a stop of a server: no measure of speed.
const SLOW = 4 * WAIT_MAX

// The version that a server's Nix output path names: `...-mariadb-server-10.11.18`.
const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

// A UUID's 16 bytes in a statement.
const bytesOf = (uuid: string) => `X'${uuid.replaceAll("-", "")}'`

// Rows as sorted lines of JSON, bytes as lists of numbers: a form to
// compare.
const lines = (rows: ReadonlyArray<Record<string, unknown>>) =>
  rows.map((row) => JSON.stringify(row, (_key, value) => (value instanceof Uint8Array ? Array.from(value) : value))).sort()

// An error as text with each cause under it (the driver's text of a
// `SqlError` is its reason's cause).
const causes = (error: unknown): string => {
  const texts: Array<string> = []
  for (let at = error; at !== undefined && at !== null && texts.length < 5; at = typeof at === "object" && "cause" in at ? at.cause : undefined) {
    texts.push(String(at))
  }
  return texts.join(" <- ")
}

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/tenant.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

// A launch of the product's store, by its run tag.
const launchOf = (runTag: string) => ({ ...options().launch, runTag })

// One harness for every server: the suite keeps the one that it gets.
const { close, harness, open } = mariadbHarness()

for (const server of PATHS) {
  describe(`the test of two tenants on MariaDB ${versionOf(server)} (${server})`, () => {
    let started: Server | undefined
    beforeAll(async () => {
      started = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
      await open(started)
    }, SLOW)
    afterAll(async () => {
      await close()
      await started?.stop()
    }, SLOW)

    tenantCases(harness)

    test("the shape: information_schema of a fresh schema gives the tables with a column chat, and each table's columns that refer to everchat_pick, as the suite's shape", async () => {
      const place = harness.newFile()
      const ofChat = (await harness.rows<{ name: string }>(
        place,
        "select table_name as name from information_schema.columns where table_schema = database() and column_name = 'chat'"
      )).map((row) => row.name).sort()
      expect(ofChat).toEqual([...shape.ofChat].sort())
      const refs = await harness.rows<{ name: string; column: string }>(
        place,
        "select table_name as name, column_name as `column` from information_schema.key_column_usage where table_schema = database() and referenced_table_name = 'everchat_pick'"
      )
      const picks: Readonly<Record<string, ReadonlyArray<string>>> = Object.fromEntries(
        [...ofChat, "everchat_chat"].map((table) => [table, refs.filter((ref) => ref.name === table).map((ref) => ref.column).sort()])
      )
      expect(picks).toEqual(shape.picks)
      // No other table refers to a pick.
      expect(refs.filter((ref) => !(ref.name in picks))).toEqual([])
    })

    // Runs a file of the administrator's (`schema/mariadb-admin/`) in the
    // place as root, with the server's own client, after `before`; what it
    // prints.
    const admin = async (place: string, file: string, before: string) =>
      (await started!.query(`use ${place}; ${before}\n${fs.readFileSync(path.join(ADMIN, file), "utf8")}`)).trim()

    // Each table's rows, but the rows of the chats `gone` (their rows of
    // `everchat_chat` too), and each tenant but `tenant`.
    const others = async (place: string, gone: ReadonlyArray<number>, tenant: string | null) => {
      const ids = gone.length === 0 ? "-1" : gone.join(", ")
      const where = (table: string) =>
        shape.ofChat.includes(table) ? ` where chat not in (${ids})`
          : table === "everchat_chat" ? ` where id not in (${ids})`
          : table === "everchat_tenant" && tenant !== null ? ` where id <> ${bytesOf(tenant)}`
          : ""
      const all: Record<string, ReadonlyArray<string>> = {}
      for (const table of TABLES) all[table] = lines(await harness.rows(place, `select * from ${table}${where(table)}`))
      return all
    }

    // The count of the rows of the chats `ids` in each table of a chat.
    const countOf = async (place: string, ids: ReadonlyArray<number>) => {
      const left: Array<[string, number]> = []
      for (const table of shape.ofChat) {
        const [row] = await harness.rows<{ n: number }>(place, `select count(*) as n from ${table} where chat in (${ids.join(", ")})`)
        left.push([table, row!.n])
      }
      return left
    }
    const NONE = shape.ofChat.map((table): [string, number] => [table, 0])

    test("deletetenant.sql: on the database of two tenants, it leaves no row of A's chats in any table of a chat, none of A in everchat_tenant and everchat_chat, and every other row as it was, B's and the shared lists; run again, it says that no tenant has the UUID", async () => {
      const place = await harness.copy(both.file)
      const ofA = [await chatId(place, both.a2), await chatId(place, both.a), await chatId(place, both.a3)]
      // Each chat has rows in every table of a chat, and each of A's a
      // function's call, whose reference to its program cascades too.
      for (const id of ofA) expect((await countOf(place, [id])).filter(([, n]) => n === 0)).toEqual([])
      const functions = await harness.rows<{ chat: number }>(place, "select distinct chat from everchat_call where parent is not null")
      expect(ofA.filter((chat) => !functions.some((row) => row.chat === chat))).toEqual([])
      const before = await others(place, ofA, TENANT_A)
      expect([before.everchat_chat!.length, before.everchat_tenant!.length]).toEqual([2, 1])
      // The session's check of references off: the file turns it on, or the
      // rows of the chats would stay.
      const set = `set foreign_key_checks = 0; set @everchat_tenant = '${TENANT_A}';`
      expect(await admin(place, "deletetenant.sql", set)).toBe(`deleted the tenant ${TENANT_A} and all its chats`)
      expect(await countOf(place, ofA)).toEqual(NONE)
      expect(await others(place, [], null)).toEqual(before)
      expect(await admin(place, "deletetenant.sql", set)).toBe(`nothing changed: no tenant has the UUID ${TENANT_A}`)
      expect(await others(place, [], null)).toEqual(before)
    })

    test("deletechat.sql: it leaves no row of the chat in any table, and every other row as it was, those of the tenant's other chats and the tenant's own among them; run again, it says that no chat has the UUID", async () => {
      const place = await harness.copy(both.file)
      const id = await chatId(place, both.a)
      expect((await countOf(place, [id])).filter(([, n]) => n === 0)).toEqual([])
      const before = await others(place, [id], null)
      expect([before.everchat_chat!.length, before.everchat_tenant!.length]).toEqual([4, 2])
      const set = `set foreign_key_checks = 0; set @everchat_chat = '${both.a}';`
      expect(await admin(place, "deletechat.sql", set)).toBe(`deleted the chat ${both.a}`)
      expect(await countOf(place, [id])).toEqual(NONE)
      expect(await others(place, [], null)).toEqual(before)
      expect(await admin(place, "deletechat.sql", set)).toBe(`nothing changed: no chat has the UUID ${both.a}`)
      expect(await others(place, [], null)).toEqual(before)
    })

    test("the two files with a UUID that is not there, another kind's UUID, a text that is no UUID, or no variable: each says so, and no row changes", async () => {
      const place = await harness.copy(both.file)
      const before = await others(place, [], null)
      const unknown = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f"
      const said: Array<string> = []
      for (const uuid of [unknown, both.a, TENANT_A.replaceAll("-", ""), TENANT_A.slice(0, -1), "%", ""]) {
        said.push(await admin(place, "deletetenant.sql", `set @everchat_tenant = '${uuid}';`))
        expect(said.at(-1)).toBe(`nothing changed: no tenant has the UUID ${uuid}`.trim())
      }
      for (const uuid of [unknown, TENANT_A, both.a.replaceAll("-", ""), both.a.slice(0, -1), "%", ""]) {
        said.push(await admin(place, "deletechat.sql", `set @everchat_chat = '${uuid}';`))
        expect(said.at(-1)).toBe(`nothing changed: no chat has the UUID ${uuid}`.trim())
      }
      expect(await admin(place, "deletetenant.sql", "")).toBe("nothing changed: no tenant has the UUID (@everchat_tenant is not set)")
      expect(await admin(place, "deletechat.sql", "")).toBe("nothing changed: no chat has the UUID (@everchat_chat is not set)")
      expect(await others(place, [], null)).toEqual(before)
    })

    test("the two files run by a user with the rights to read and delete rows of everchat_chat and everchat_tenant, and no other: the cascade needs none on the tables under them", async () => {
      const place = await harness.copy(both.file)
      const ids = [await chatId(place, both.a2), await chatId(place, both.a), await chatId(place, both.a3)]
      await started!.query(`create user remover identified by 'remover'; ${["everchat_chat", "everchat_tenant"].map((table) => `grant select, delete on ${place}.${table} to remover;`).join(" ")}`)
      const remover = async (file: string, before: string) => {
        const child = Bun.spawn([
          path.join(server, "bin", "mariadb"), "--no-defaults", "--user=remover", "--password=remover", `--socket=${started!.socket}`,
          "--batch", "--skip-column-names", `--init-command=${before}`, place
        ], { stdin: Bun.file(path.join(ADMIN, file)), stdout: "pipe", stderr: "pipe" })
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
        return { out: out.trim(), err, code }
      }
      expect(await remover("deletechat.sql", `set @everchat_chat = '${both.a}'`)).toEqual({ out: `deleted the chat ${both.a}`, err: "", code: 0 })
      expect(await countOf(place, [ids[1]!])).toEqual(NONE)
      expect(await remover("deletetenant.sql", `set @everchat_tenant = '${TENANT_A}'`)).toEqual({ out: `deleted the tenant ${TENANT_A} and all its chats`, err: "", code: 0 })
      expect(await countOf(place, ids)).toEqual(NONE)
    })

    test("deletechat.sql with its delete done and not yet committed: a write into the chat whose rows are just before the deleted one's waits, and passes after the commit; each other chat, the one just after too, takes a launch, a message, a turn and a diagnostic at once", async () => {
      const place = await harness.copy(both.file)
      const id = await chatId(place, both.a)
      expect([await chatId(place, both.a2), await chatId(place, both.a3)]).toEqual([id - 1, id + 1])
      const [start, end, ...more] = fs.readFileSync(path.join(ADMIN, "deletechat.sql"), "utf8").split("\ncommit;\n")
      expect([typeof end, more]).toEqual(["string", []])
      const write = (tenant: string, chat: string) =>
        harness.withChats(place, Effect.gen(function*() {
          const store = yield* (yield* Chats).store(tenant, chat, options().launch)
          const { messages } = yield* store.commit(change({ messages: [{ kind: "user", text: "beside" }], event: { _tag: "accepted", turn: null } }))
          yield* store.beginTurn({ head: "{\"beside\":true}" }, messages[0]!.i)
          yield* store.addDiagnostics([{ level: "info", source: "test", text: "beside", created: 1 }])
          return "written"
        }))
      const scope = await Effect.runPromise(Scope.make())
      try {
        const root = await Effect.runPromise(Effect.gen(function*() {
          const sql = Context.get(yield* Layer.build(session({ socket: started!.socket, user: "root", schema: place, pool: 1 })), SqlClient.SqlClient)
          const root = yield* sql.reserve
          yield* root.executeUnprepared(`set @everchat_chat = '${both.a}'`, [], undefined)
          yield* root.executeUnprepared(start!, [], undefined)
          return root
        }).pipe(Scope.provide(scope)))
        let done = false
        const waiting = write(TENANT_A, both.a2).finally(() => {
          done = true
        })
        // The server's own word that the write waits for a lock.
        for (const until = Date.now() + 10_000; Date.now() < until && !done;) {
          if ((await started!.query("select count(*) from information_schema.innodb_trx where trx_state = 'LOCK WAIT'")).trim() === "1") break
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        for (const [tenant, chat] of [[TENANT_A, both.a3], [TENANT_B, both.b], [TENANT_B, both.b2]] as const) {
          expect(await write(tenant, chat)).toBe("written")
        }
        expect(done).toBe(false)
        await Effect.runPromise(root.executeUnprepared("commit", [], undefined))
        expect(await waiting).toBe("written")
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void))
      }
      expect(await countOf(place, [id])).toEqual(NONE)
    })

    test("a deletion held open longer than the lease's time, with writes into its chat that wait, one after another, and a renew behind each: each of them fails as busy after the session's bound, the lease is kept, and every write of another tenant passes", async () => {
      const place = await harness.copy(both.file)
      const timing = { time: 3_000, renew: 300, wait: 100 }
      await started!.query(`use ${place}; update everchat_lease set until = 0, stage = '${STAGE}' where id = 1`)
      const [start] = fs.readFileSync(path.join(ADMIN, "deletechat.sql"), "utf8").split("\ncommit;\n")
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const options = { socket: started!.socket, user: USER, password: Redacted.make(PASSWORD), schema: place }
        const context = yield* (yield* checkedStore(options, texts(), STAGE, timing)).take()
        const lease = Context.get(context, Lease)
        const chats = Context.get(context, Chats)
        const gone = yield* chats.store(TENANT_A, both.a, launchOf("gone"))
        const kept = yield* chats.store(TENANT_B, both.b, launchOf("kept"))
        const lost = yield* Effect.forkChild(Effect.exit(lease.lost))
        const sql = Context.get(yield* Layer.build(session({ socket: started!.socket, user: "root", schema: place, pool: 1 })), SqlClient.SqlClient)
        const root = yield* sql.reserve
        yield* root.executeUnprepared(`set @everchat_chat = '${both.a}'`, [], undefined)
        yield* root.executeUnprepared(start!, [], undefined)
        const from = Date.now()
        const over = () => Date.now() - from > timing.time + 1_500
        const waits: Array<string> = []
        const waiter = yield* Effect.forkChild(Effect.gen(function*() {
          while (!over()) {
            const exit = yield* Effect.exit(gone.setDraft("into the deleted chat"))
            waits.push(Exit.isSuccess(exit) ? "written" : unreached(Cause.squash(exit.cause)) ? "busy" : causes(Cause.squash(exit.cause)))
          }
        }))
        let writes = 0
        while (!over()) {
          yield* kept.setDraft(`write ${++writes}`)
          yield* Effect.sleep(20)
        }
        yield* Fiber.join(waiter)
        yield* root.executeUnprepared("commit", [], undefined)
        const after = causes(yield* Effect.flip(gone.setDraft("after the deletion")))
        return { waits, writes, after, epoch: lease.epoch, lost: lost.pollUnsafe() !== undefined }
      })))
      expect(got.waits.length).toBeGreaterThan(1)
      expect(new Set(got.waits)).toEqual(new Set(["busy"]))
      expect(got.writes).toBeGreaterThan(5)
      expect(got.after).toContain("the chat is not there")
      expect(got.lost).toBe(false)
    }, SLOW)

    test("a table that another session holds with `lock tables` for longer than the lease's time: each write into it fails as busy after the session's bound, so does one into a table that refers to it, the lease is kept, and the write passes once the table is free, and after a change of the table", async () => {
      const place = await harness.copy(both.file)
      const timing = { time: 3_000, renew: 300, wait: 100 }
      await started!.query(`use ${place}; update everchat_lease set until = 0, stage = '${STAGE}' where id = 1`)
      const got = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const options = { socket: started!.socket, user: USER, password: Redacted.make(PASSWORD), schema: place }
        const context = yield* (yield* checkedStore(options, texts(), STAGE, timing)).take()
        const lease = Context.get(context, Lease)
        const store = yield* Context.get(context, Chats).store(TENANT_A, both.a, launchOf("one"))
        const sql = Context.get(yield* Layer.build(session({ socket: started!.socket, user: "root", schema: place, pool: 1 })), SqlClient.SqlClient)
        const root = yield* sql.reserve
        yield* root.executeUnprepared("lock tables everchat_chat write", [], undefined)
        const from = Date.now()
        const waits: Array<string> = []
        const took: Array<number> = []
        while (Date.now() - from < timing.time + 1_500) {
          const at = Date.now()
          const exit = yield* Effect.exit(Effect.timeout(store.setDraft("into the held table"), timing.time))
          took.push(Date.now() - at)
          waits.push(Exit.isSuccess(exit) ? "written" : unreached(Cause.squash(exit.cause)) ? "busy" : causes(Cause.squash(exit.cause)))
        }
        // A row whose reference is to the held table.
        const refers = unreached(yield* Effect.flip(store.addDiagnostics([{ level: "info", source: "test", text: "not written", created: 1 }])))
        yield* root.executeUnprepared("unlock tables", [], undefined)
        yield* store.setDraft("after it")
        // A change of the schema under the store that serves (an index and
        // a column more, as a release may bring): it goes on.
        yield* root.executeUnprepared("alter table everchat_chat add column later bigint null, add index later (later)", [], undefined)
        yield* store.setDraft("after the change")
        return { waits, refers, longest: Math.max(...took), draft: (yield* store.chat).draft, lost: yield* Effect.map(Effect.timeoutOption(lease.lost, 0), (one) => one._tag === "Some") }
      })))
      expect(got.waits.length).toBeGreaterThan(1)
      expect(new Set(got.waits)).toEqual(new Set(["busy"]))
      // The bound is 1 s (`lockOf`); with none, a write waits until the end.
      expect(got.longest).toBeLessThan(timing.time)
      expect({ refers: got.refers, draft: got.draft, lost: got.lost }).toEqual({ refers: true, draft: "after the change", lost: false })
    }, SLOW)

    test("a place is made one time: eight calls at once on a fresh place (rows, write, withChats and copy among them, none that writes a row of the store) each pass, and the server has one schema of that name, with the seed's rows one time, and the copy has the place's rows", async () => {
      const place = harness.newFile()
      const calls: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
        ["rows", () => harness.rows(place, "select count(*) as n from everchat_kind")],
        ["write", () => harness.write(place, `delete from everchat_tenant where id = ${bytesOf(TENANT_B)}`)],
        ["withChats", () => harness.withChats(place, Effect.gen(function*() { yield* Chats }))],
        ["rows", () => harness.rows(place, "select count(*) as n from everchat_chat")],
        ["withChats", () => harness.withChats(place, Effect.gen(function*() { yield* Chats }))],
        ["write", () => harness.write(place, "update everchat_kind set name = name where id = 0")],
        ["withChats", () => harness.withChats(place, Effect.gen(function*() { yield* Chats }))],
        ["copy", () => harness.copy(place)]
      ]
      const settled = await Promise.allSettled(calls.map(([, call]) => call()))
      expect(settled.map((one, i) => [calls[i]![0], one.status === "fulfilled" ? "passed" : causes(one.reason)])).toEqual(calls.map(([name]) => [name, "passed"]))
      expect(await harness.rows(place, "select count(*) as n from information_schema.schemata where schema_name = database()")).toEqual([{ n: 1 }])
      // The seed's rows: those of a place that one call made.
      const one = harness.newFile()
      const seeded = lines(await harness.rows(one, "select * from everchat_kind"))
      expect(seeded.length).toBe(8)
      expect(lines(await harness.rows(place, "select * from everchat_kind"))).toEqual(seeded)
      // The copy: each table's rows as the place's.
      const copied = settled[7]
      expect(copied?.status).toBe("fulfilled")
      if (copied?.status !== "fulfilled") return
      for (const table of TABLES) {
        expect([table, lines(await harness.rows(String(copied.value), `select * from ${table}`))]).toEqual([table, lines(await harness.rows(place, `select * from ${table}`))])
      }
    })
  })
}
