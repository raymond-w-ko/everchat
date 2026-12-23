// The schema of a test
// ====================
// The one way in which a test of the package gets a schema of the store on
// MariaDB: from the repository's files (`schema/mariadb/`, the package's
// `AGENTS.md`, "The schema's files"), read by their path from the root, as
// the tests of `local` reach `tools/mcpexample.ts`. No module of the package
// reads them: `../src/tables.ts` makes their texts from the description,
// and `tables.test.ts` proves that the files are those texts.
//
// - `texts()`: the text of each table's file, by the table's name, in the
//   order of `TABLES`.
// - `seed(stage)`: the text of the administrator's statements that give
//   `everchat_kind` its rows and the lease its row, after the variable that
//   names the stage (`STAGE` when not given).
// - `make(server, name)`: makes the schema `name` on a server of `./server.ts`
//   (as its root, by its `query`), runs each table's file in the order of
//   `TABLES` with the server's check of references on
//   (`foreign_key_checks = 1`), then the seed: all in one run of the
//   client, which stops at the first statement that fails; the line that
//   the client names tells the table. Then the grants to the store's user
//   (`grants()`), so that a store's layer connects as that user. A schema's name in a test is
//   a stand-in (`acme_dev`, `acme_qa`) or a random name of the test.

import fs from "node:fs"
import path from "node:path"
import { type Table, TABLES } from "../src/tables.ts"
import type { Server } from "./server.ts"

// The directory of the schema's files, and the seed, from the root of the
// repository.
export const SCHEMA_DIR = path.join(import.meta.dir, "../../../schema/mariadb/everchat")
export const SEED = path.join(import.meta.dir, "../../../schema/mariadb-admin/seed.sql")
export const GRANTS = path.join(import.meta.dir, "../../../schema/mariadb-admin/grants.sql")

// The text of each table's file, by its name, in the order of `TABLES`.
export const texts = (): Readonly<Record<Table, string>> =>
  Object.fromEntries(TABLES.map((table) => [table, fs.readFileSync(path.join(SCHEMA_DIR, table + ".sql"), "utf8")])) as Record<Table, string>

// The stage of a test's schema, when the test names none.
export const STAGE = "acme_dev"

// The seed's text, with the administrator's variable set before it.
export const seed = (stage = STAGE): string => `set @everchat_stage = '${stage}';\n` + fs.readFileSync(SEED, "utf8")

// The text of the grants to the store's user (`USER` of `./server.ts`).
export const grants = (): string => fs.readFileSync(GRANTS, "utf8")

// A schema's name that a statement may hold with no quoting of its own.
const NAME = /^[a-z][a-z0-9_]{0,63}$/

// Makes the schema `name` on `server`, with each table of `TABLES` from its
// file, then the seed's rows. It fails with the server's error and the
// table's name; what it made before stays (a test's server is its own).
export const make = async (server: Server, name: string): Promise<void> => {
  if (!NAME.test(name)) throw new Error(`${JSON.stringify(name)} is no schema's name for a test: a lowercase letter, then lowercase letters, digits or _, 64 at most.`)
  const files = texts()
  // The text, and the first line of each table's file in it.
  const lines: Array<readonly [number, string]> = []
  let text = `create database \`${name}\` default character set utf8mb4 collate utf8mb4_nopad_bin;\nuse \`${name}\`;\nset foreign_key_checks = 1;\n`
  for (const table of TABLES) {
    lines.push([text.split("\n").length, table])
    text += files[table].trimEnd() + "\n"
  }
  lines.push([text.split("\n").length, "the seed"])
  text += seed()
  lines.push([text.split("\n").length, "the grants"])
  text += grants()
  try {
    await server.query(text)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    const line = Number(/ at line (\d+)/.exec(message)?.[1] ?? 0)
    const where = lines.findLast(([first]) => first <= line)?.[1]
    const what = where === undefined ? "The schema's making" : where === "the seed" ? "The seed" : where === "the grants" ? "The grants" : `The file of ${where}`
    throw new Error(`${what} failed in the schema ${name}: ${message}`)
  }
}
