// Tests of the store's tables on MariaDB (tables.ts), made from the one
// description (`@everchat/core/tables`). With no server: the directory
// holds one file for each name of `TABLES`, and each file is what
// `createTable` makes of its table, byte for byte (the files are a lock
// file: `just schema` writes them, and `just check` fails when they
// differ); the map of the description's types to each engine's; the
// seed's rows and the helper's text (`../tests/schema.ts`). On each server
// that `EVERCHAT_MARIADB` names (`just test-mariadb`), the proof of the
// form: the schema made from the files has exactly the 20 tables, and the
// server's `show create table` of each is its file, byte for byte; the
// seed gives `KINDS` and can run again; the references cascade; an id of
// another length than 16 bytes is refused.
// With the variable not there (the unit tier, the scoped check), the cases
// on a server skip, and their name says so; set with no path in it, one
// case fails.

import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { KINDS } from "@everchat/core/store"
import { type Table as Described, TABLES as DESCRIPTION, type Type } from "@everchat/core/tables"
import { schema, TYPES as SQLITE_TYPES } from "@everchat/sqlite/schema"
import { grants, make, SCHEMA_DIR, SEED, seed, texts } from "../tests/schema.ts"
import { type Server, serverPaths, start, VARIABLE, WAIT_MAX } from "../tests/server.ts"
import { client } from "./client.ts"
import { errnoOf, session } from "./session.ts"
import { createTable, files, OPTIONS, TABLES, TYPES } from "./tables.ts"

// The tables that SQLite's schema makes, read from the database made in
// memory: each row of `sqlite_schema` of the type `table`, in the order of
// their making, but SQLite's own.
const madeTables = (): Array<string> => {
  const db = new Database(":memory:")
  try {
    for (const statement of schema) db.run(statement)
    return db.query<{ name: string }, []>("select name from sqlite_schema where type = 'table' order by rowid").all()
      .map((table) => table.name)
      .filter((name) => !name.startsWith("sqlite_"))
  } finally {
    db.close()
  }
}

test("the directory holds .skeema and one file <name>.sql for each name of TABLES, and nothing else; skeema's tree holds only it and its .skeema; TABLES is the description's, and the tables of SQLite's schema made in memory are its tables but the lease, in their order", () => {
  expect(fs.readdirSync(SCHEMA_DIR).sort()).toEqual([".skeema", ...TABLES.map((table) => table + ".sql")].sort())
  // `schema/mariadb/` is skeema's tree: the server's `.skeema` and the
  // schema's directory. The seed and the grants are beside it
  // (`schema/mariadb-admin/`).
  expect(fs.readdirSync(path.dirname(SCHEMA_DIR)).sort()).toEqual([".skeema", "everchat"])
  expect<ReadonlyArray<string>>(TABLES).toEqual(DESCRIPTION.map((table) => table.name))
  // SQLite's schema has each table but the hosted schema's own (the lease).
  const all: ReadonlyArray<Described> = DESCRIPTION
  expect(all.filter((table) => table.hosted !== true).map((table) => table.name)).toEqual(madeTables())
  expect(all.filter((table) => table.hosted === true).map((table) => table.name)).toEqual(["everchat_lease"])
  expect(TABLES.length).toBe(20)
})

test("each file is what the description makes of its table, byte for byte: one CREATE TABLE of its name, the options, ; and one newline (just schema writes them)", () => {
  const given = texts()
  const made = files()
  for (const table of DESCRIPTION) {
    expect([table.name, given[table.name]]).toEqual([table.name, createTable(table)])
    expect([table.name, made[table.name]]).toEqual([table.name, createTable(table)])
    expect(createTable(table).startsWith("CREATE TABLE `" + table.name + "` (\n")).toBe(true)
    expect(createTable(table).endsWith("\n" + OPTIONS + ";\n")).toBe(true)
  }
})

test("the map of the description's types: each type's MariaDB text and SQLite's", () => {
  const types: ReadonlyArray<Type> = [
    { type: "uuid" },
    { type: "flag" },
    { type: "int8" },
    { type: "int32" },
    { type: "int64" },
    { type: "varchar", length: 64, ascii: false },
    { type: "varchar", length: 128, ascii: true },
    { type: "char", length: 64 },
    { type: "text" },
    { type: "mediumtext" },
    { type: "longtext" },
    { type: "mediumblob" }
  ]
  expect(types.map((type) => [TYPES[type.type](type), SQLITE_TYPES[type.type]])).toEqual([
    ["varbinary(16)", "blob"],
    ["tinyint(4)", "integer"],
    ["tinyint(4)", "integer"],
    ["int(11)", "integer"],
    ["bigint(20)", "integer"],
    ["varchar(64)", "text"],
    ["varchar(128) CHARACTER SET ascii COLLATE ascii_bin", "text"],
    ["char(64)", "text"],
    ["text", "text"],
    ["mediumtext", "text"],
    ["longtext", "text"],
    ["mediumblob", "blob"]
  ])
  // Each type of the map is one of the description.
  expect(Object.keys(TYPES).sort()).toEqual([...new Set(types.map((type) => type.type))].sort())
  expect(Object.keys(SQLITE_TYPES).sort()).toEqual(Object.keys(TYPES).sort())
})

test("the form of one table, whole: its keys sorted as the server sorts them, the index of a reference that no key starts with, the references by name, the checks of an id's 16 bytes and of a flag", () => {
  expect(createTable(DESCRIPTION.find((table) => table.name === "everchat_chat")!)).toBe(
    [
      "CREATE TABLE `everchat_chat` (",
      "  `id` bigint(20) NOT NULL AUTO_INCREMENT,",
      "  `tenant` varbinary(16) NOT NULL,",
      "  `uuid` varbinary(16) NOT NULL,",
      "  `pick` bigint(20) NOT NULL,",
      "  `goal` mediumtext DEFAULT NULL,",
      "  `draft` mediumtext DEFAULT NULL,",
      "  `taken` bigint(20) NOT NULL DEFAULT -1,",
      "  `seq` bigint(20) NOT NULL DEFAULT 0,",
      "  `wakeups` tinyint(4) NOT NULL DEFAULT 1,",
      "  `created` bigint(20) NOT NULL,",
      "  `updated` bigint(20) NOT NULL,",
      "  PRIMARY KEY (`id`),",
      "  UNIQUE KEY `everchat_chat_uuid` (`uuid`),",
      "  KEY `everchat_chat_tenant` (`tenant`),",
      "  KEY `everchat_chat_pick_fk` (`pick`),",
      "  CONSTRAINT `everchat_chat_pick_fk` FOREIGN KEY (`pick`) REFERENCES `everchat_pick` (`id`),",
      "  CONSTRAINT `everchat_chat_tenant_fk` FOREIGN KEY (`tenant`) REFERENCES `everchat_tenant` (`id`) ON DELETE CASCADE,",
      "  CONSTRAINT `everchat_chat_ck1` CHECK (octet_length(`tenant`) = 16),",
      "  CONSTRAINT `everchat_chat_ck2` CHECK (octet_length(`uuid`) = 16),",
      "  CONSTRAINT `everchat_chat_ck3` CHECK (`wakeups` in (0,1))",
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin ROW_FORMAT=DYNAMIC;",
      ""
    ].join("\n")
  )
})

test("the seed names each id and name of KINDS, once", () => {
  const rows = [...seed().matchAll(/(?:select|union all select) (\d+)(?: as id)?, '(\w+)'/g)].map((m) => [Number(m[1]), m[2]])
  expect(rows).toEqual(Object.entries(KINDS).map(([name, id]) => [id, name]))
})

// A stand-in of a server whose client fails at the line `line` of the text
// that it is given (in the client's words), and keeps that text.
const failingAt = (line: number | null) => {
  const sent: Array<string> = []
  const server = {
    query: async (sql: string) => {
      sent.push(sql)
      throw new Error(`The statement failed on /stand-in: ERROR 1005 (HY000)${line === null ? "" : ` at line ${line}`}: Can't create table`)
    }
  } as unknown as Server
  return { server, sent }
}

test("make sends the whole schema in one run of the client, and names what failed by the line that the client names: the file of the table there, the seed, the grants, or the schema's making", async () => {
  // The text of one run, and where each table's `CREATE TABLE` and the seed begin in it.
  const probe = failingAt(null)
  await expect(make(probe.server, "acme_dev")).rejects.toThrow("The schema's making failed in the schema acme_dev: ")
  expect(probe.sent.length).toBe(1)
  const lines = probe.sent[0]!.split("\n")
  expect(lines.slice(0, 3)).toEqual([
    "create database `acme_dev` default character set utf8mb4 collate utf8mb4_nopad_bin;",
    "use `acme_dev`;",
    "set foreign_key_checks = 1;"
  ])
  const creates = lines.flatMap((text, k) => {
    const m = /^CREATE TABLE `(\w+)`/.exec(text)
    return m === null ? [] : [[k + 1, m[1]!] as const]
  })
  expect(creates.map(([, name]) => name)).toEqual([...TABLES])
  const seedAt = lines.indexOf(seed().split("\n")[0]!, creates.at(-1)![0]) + 1
  expect(seedAt).toBeGreaterThan(creates.at(-1)![0])
  const said = async (line: number) => {
    const one = failingAt(line)
    return make(one.server, "acme_dev").then(() => "no error", (cause: Error) => cause.message.slice(0, cause.message.indexOf(": ")))
  }
  expect(await said(1)).toBe("The schema's making failed in the schema acme_dev")
  for (const [at, name] of creates) {
    // The first line of the table's file, and its second.
    expect([await said(at), await said(at + 1)]).toEqual([`The file of ${name} failed in the schema acme_dev`, `The file of ${name} failed in the schema acme_dev`])
  }
  const grantsAt = lines.indexOf(grants().split("\n")[0]!, seedAt) + 1
  expect(grantsAt).toBeGreaterThan(seedAt)
  expect(await said(seedAt)).toBe("The seed failed in the schema acme_dev")
  expect(await said(grantsAt - 1)).toBe("The seed failed in the schema acme_dev")
  expect(await said(grantsAt)).toBe("The grants failed in the schema acme_dev")
  expect(await said(lines.length)).toBe("The grants failed in the schema acme_dev")
})

// The cases on a server, in the form of `./client.test.ts`: the variable not
// there (they skip), there with no path in it (a case fails: nothing skips
// in silence), or the paths that it names (they run).
const GIVEN = process.env[VARIABLE]
const PATHS = serverPaths(process.env)

// The hang limit of a case that starts a server: a start makes a data
// directory. No measure of speed.
const SLOW = 4 * WAIT_MAX

const versionOf = (server: string) => /-mariadb-server-([0-9.]+)$/.exec(server)?.[1] ?? "(no version in the path)"

// A server of `server`, started under a new directory of the case's
// temporary root, for `body`; stopped in a `finally`.
const onServer = async (server: string, body: (one: Server) => Promise<void>) => {
  const one = await start(server, fs.mkdtempSync(path.join(os.tmpdir(), "db-")))
  try {
    await body(one)
  } finally {
    await one.stop()
  }
}

// What the client prints of `sql` in the schema `name`, as rows of fields.
const rows = async (one: Server, name: string, sql: string) =>
  (await one.query(`use \`${name}\`; ${sql}`)).split("\n").filter((line) => line !== "").map((line) => line.split("\t"))

if (GIVEN === undefined) {
  const why = `the cases on a server: skipped, ${VARIABLE} is not set (just test-mariadb sets it)`
  // `bun test` prints no skipped case's name: the output says it too.
  console.log("packages/mariadb/src/tables.test.ts: " + why)
  test.skip(why, () => {})
} else if (PATHS.length === 0) {
  test(`the cases on a server: ${VARIABLE} is set and names no server`, () => {
    throw new Error(`${VARIABLE} is set and names no server (${JSON.stringify(GIVEN)}): give the servers' paths, separated by spaces, or leave it unset to skip the cases on a server`)
  })
}

for (const server of PATHS) {
  describe(`the schema's files on MariaDB ${versionOf(server)} (${server})`, () => {
    test("make gives a schema of exactly the 20 tables and no view, and show create table of each is its file less ; and the newline", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_dev")
        expect(await rows(one, "acme_dev", "select table_name, table_type from information_schema.tables where table_schema = 'acme_dev' order by table_name")).toEqual(
          [...TABLES].sort().map((table) => [table, "BASE TABLE"])
        )
        const shown = await Effect.runPromise(
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            const out: Record<string, string> = {}
            for (const table of TABLES) {
              const got = yield* sql.unsafe<Record<string, string>>("show create table `" + table + "`")
              out[table] = got[0]!["Create Table"]!
            }
            return out
          }).pipe(Effect.provide(client({ socket: one.socket, user: "root", schema: "acme_dev" })))
        )
        // The helper's texts, which `make` ran: each file less its ";\n".
        const given = texts()
        expect(shown).toEqual(Object.fromEntries(TABLES.map((table) => [table, given[table].slice(0, -2)])))
      })
    }, SLOW)

    test("make of a schema's name that is there fails as the schema's making, and names the schema and the server's error", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_dev")
        await expect(make(one, "acme_dev")).rejects.toThrow(/^The schema's making failed in the schema acme_dev: .*ERROR 1007 .* at line 1: .*acme_dev/s)
      })
    }, SLOW)

    test("the seed gives the rows of KINDS; run again it gives no error and the same rows; it changes no row that is there", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_qa")
        const kinds = Object.entries(KINDS).map(([name, id]) => [String(id), name])
        const kindRows = () => rows(one, "acme_qa", "select id, name from everchat_kind order by id")
        expect(await kindRows()).toEqual(kinds)
        await one.query(`use acme_qa; ${seed()}`)
        expect(await kindRows()).toEqual(kinds)
        await one.query("use acme_qa; update everchat_kind set name = 'tool_old' where id = 3")
        await one.query(`use acme_qa; ${seed()}`)
        expect(await kindRows()).toEqual(kinds.map(([id, name]) => [id!, id === "3" ? "tool_old" : name!]))
      })
    }, SLOW)

    test("the seed's stage has no default: with the variable not set, or empty, the lease's row is refused (1048) and not there; with it, the row names the stage; run again with another name it changes nothing; the administrator's update changes the name", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_dev")
        const lease = () => rows(one, "acme_dev", "select id, owner, epoch, until, stage from everchat_lease")
        expect(await lease()).toEqual([["1", "", "0", "0", "acme_dev"]])
        await one.query("use acme_dev; delete from everchat_lease")
        // The file alone, as an administrator who forgot the variable runs it.
        for (const text of [fs.readFileSync(SEED, "utf8"), seed("")]) {
          await expect(one.query(`use acme_dev; ${text}`)).rejects.toThrow(/ERROR 1048 .*'stage' cannot be null/)
          expect(await lease()).toEqual([])
        }
        await one.query(`use acme_dev; ${seed("acme_qa")}`)
        await one.query(`use acme_dev; ${seed("acme_dev")}`)
        await one.query(`use acme_dev; ${fs.readFileSync(SEED, "utf8")}`)
        expect(await lease()).toEqual([["1", "", "0", "0", "acme_qa"]])
        await one.query("use acme_dev; update everchat_lease set stage = 'acme_dev' where id = 1")
        expect(await lease()).toEqual([["1", "", "0", "0", "acme_dev"]])
      })
    }, SLOW)

    test("the references are real: a delete of a tenant with a chat, a launch and a message leaves no row of the three, and keeps the shared lists", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_dev")
        await one.query(
          [
            "use acme_dev",
            "insert into everchat_tenant (id, created) values (unhex('00112233445566778899aabbccddeeff'), 1)",
            "insert into everchat_pick (vendor, model, effort, speed, created) values ('v', 'm', 'e', 's', 1)",
            "insert into everchat_chat (tenant, uuid, pick, created, updated) values (unhex('00112233445566778899aabbccddeeff'), unhex('ffeeddccbbaa99887766554433221100'), 1, 1, 1)",
            "insert into everchat_launch (chat, n, pid, host, cwd, version, run_tag, created) values (1, 1, 1, 'a host', '/', '0.1.0', 'a run', 1)",
            "insert into everchat_msg (chat, i, kind, text, size, launch, created) values (1, 0, 1, 'a message', 9, 1, 1)"
          ].join("; ")
        )
        const counts = () =>
          rows(one, "acme_dev", "select (select count(*) from everchat_chat), (select count(*) from everchat_launch), (select count(*) from everchat_msg), (select count(*) from everchat_pick), (select count(*) from everchat_kind)")
        expect(await counts()).toEqual([["1", "1", "1", "1", "8"]])
        await one.query("use acme_dev; delete from everchat_tenant")
        expect(await counts()).toEqual([["0", "0", "0", "1", "8"]])
      })
    }, SLOW)

    // The ids (`uuid` of the description, `varbinary(16)` with a check of
    // its 16 bytes): a short one is refused by the check (4025), not padded
    // with zero bytes as `binary(16)` would; a long one by its type in
    // strict mode (1406). As root's text of a statement, and through the
    // store's client (`session`, which sends a `Uint8Array` as bytes).
    test("an id of 0, 1 or 15 bytes is refused by its check (4025) and one of 17 by its type (1406): a tenant's id, a chat's tenant and a chat's uuid, as SQL's text and through the store's client; 16 bytes pass", async () => {
      await onServer(server, async (one) => {
        await make(one, "acme_dev")
        const tenant = "00112233445566778899aabbccddeeff"
        await one.query(`use acme_dev; insert into everchat_tenant (id, created) values (x'${tenant}', 1); insert into everchat_pick (vendor, model, effort, speed, created) values ('v', 'm', 'e', 's', 1)`)
        const bad = ["", "01", "ab".repeat(15), "cd".repeat(17)]
        const code = (hex: string) => (hex.length === 34 ? 1406 : 4025)
        const statements = (hex: string) => [
          `insert into everchat_tenant (id, created) values (x'${hex}', 1)`,
          `insert into everchat_chat (tenant, uuid, pick, created, updated) values (x'${hex}', x'${"ee".repeat(16)}', 1, 1, 1)`,
          `insert into everchat_chat (tenant, uuid, pick, created, updated) values (x'${tenant}', x'${hex}', 1, 1, 1)`
        ]
        const said: Array<string> = []
        for (const hex of bad) {
          for (const statement of statements(hex)) {
            said.push(await one.query(`use acme_dev; ${statement}`).then(() => "ok", (cause: Error) => /\bERROR (\d+) /.exec(cause.message)?.[1] ?? cause.message))
          }
        }
        expect(said).toEqual(bad.flatMap((hex) => [String(code(hex)), String(code(hex)), String(code(hex))]))
        const through = await Effect.runPromise(
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            const errno = (statement: Effect.Effect<unknown, SqlError.SqlError>) =>
              Effect.match(statement, { onFailure: (error) => errnoOf(error) ?? "no errno", onSuccess: () => "ok" })
            const out: Array<number | string> = []
            const known = Uint8Array.from(Buffer.from(tenant, "hex"))
            for (const hex of bad) {
              const id = Uint8Array.from(Buffer.from(hex, "hex"))
              out.push(yield* errno(sql`insert into everchat_tenant (id, created) values (${id}, 1)`))
              out.push(yield* errno(sql`insert into everchat_chat (tenant, uuid, pick, created, updated) values (${id}, ${new Uint8Array(16).fill(0xee)}, 1, 1, 1)`))
              out.push(yield* errno(sql`insert into everchat_chat (tenant, uuid, pick, created, updated) values (${known}, ${id}, 1, 1, 1)`))
            }
            out.push(yield* errno(sql`insert into everchat_chat (tenant, uuid, pick, created, updated) values (${known}, ${new Uint8Array(16).fill(0xee)}, 1, 1, 1)`))
            return out
          }).pipe(Effect.provide(session({ socket: one.socket, user: "root", schema: "acme_dev" })))
        )
        expect(through).toEqual([...bad.flatMap((hex) => [code(hex), code(hex), code(hex)]), "ok"])
        expect(await rows(one, "acme_dev", "select hex(id), length(id) from everchat_tenant")).toEqual([[tenant.toUpperCase(), "16"]])
        expect(await rows(one, "acme_dev", "select hex(uuid), length(uuid) from everchat_chat")).toEqual([["EE".repeat(16), "16"]])
      })
    }, SLOW)
  })
}
