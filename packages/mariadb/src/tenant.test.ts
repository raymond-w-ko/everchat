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
// - The cascade (docs/schema.html, section 1, "Deletes cascade from tenant
//   to chat to rows"): on a copy of the suite's database of two tenants,
//   where each chat has rows in every table of a chat and a function's call
//   with its program, the root's delete of tenant A leaves no row of A's
//   chats, and none of A in `everchat_tenant` and `everchat_chat`, keeps
//   every row of B as it was, and keeps the shared lists.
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
import { Effect } from "effect"
import { Chats } from "@everchat/core/store"
import { both, chatId, shape, TENANT_A, TENANT_B, tenantCases } from "@everchat/sqlite/contract/tenant"
import { mariadbHarness } from "../tests/harness.ts"
import { TABLES } from "./tables.ts"
import { type Server, serverPaths, start, VARIABLE, WAIT_MAX } from "../tests/server.ts"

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

    test("the cascade: on the database of two tenants, the root's delete of tenant A leaves no row of A's chats in any table of a chat, none of A in everchat_tenant and everchat_chat, every row of B as it was, and the shared lists", async () => {
      const place = await harness.copy(both.file)
      const ofA = [await chatId(place, both.a2), await chatId(place, both.a), await chatId(place, both.a3)]
      const ofB = [await chatId(place, both.b), await chatId(place, both.b2)]
      // Each chat has rows in every table of a chat, and each of A's a
      // function's call, whose reference to its program cascades too.
      for (const table of shape.ofChat) {
        const counts = await harness.rows<{ chat: number; n: number }>(place, `select chat, count(*) as n from ${table} group by chat`)
        expect([table, [...ofA, ...ofB].filter((chat) => !counts.some((row) => row.chat === chat && row.n > 0))]).toEqual([table, []])
      }
      const functions = await harness.rows<{ chat: number }>(place, "select distinct chat from everchat_call where parent is not null")
      expect(ofA.filter((chat) => !functions.some((row) => row.chat === chat))).toEqual([])
      const kept = async () => ({
        ...Object.fromEntries(
          await Promise.all(shape.ofChat.map(async (table) => [table, lines(await harness.rows(place, `select * from ${table} where chat in (${ofB.join(", ")})`))]))
        ),
        everchat_chat: lines(await harness.rows(place, `select * from everchat_chat where tenant = ${bytesOf(TENANT_B)}`)),
        everchat_tenant: lines(await harness.rows(place, `select * from everchat_tenant where id = ${bytesOf(TENANT_B)}`)),
        everchat_kind: lines(await harness.rows(place, "select * from everchat_kind")),
        everchat_pick: lines(await harness.rows(place, "select * from everchat_pick"))
      })
      const before = await kept()
      expect(before.everchat_chat.length).toBe(2)
      await harness.write(place, `delete from everchat_tenant where id = ${bytesOf(TENANT_A)}`)
      const left: Array<[string, number]> = []
      for (const table of shape.ofChat) {
        const [row] = await harness.rows<{ n: number }>(place, `select count(*) as n from ${table} where chat in (${ofA.join(", ")})`)
        left.push([table, row!.n])
      }
      expect(left).toEqual(shape.ofChat.map((table) => [table, 0]))
      expect(await harness.rows(place, `select count(*) as n from everchat_chat where tenant = ${bytesOf(TENANT_A)} or id in (${ofA.join(", ")})`)).toEqual([{ n: 0 }])
      expect(await harness.rows(place, `select count(*) as n from everchat_tenant where id = ${bytesOf(TENANT_A)}`)).toEqual([{ n: 0 }])
      expect(await kept()).toEqual(before)
    })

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
