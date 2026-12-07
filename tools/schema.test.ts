// Tests of the recipe `just schema` and of its check (tools/schema.ts), on
// a copy of the repository's schema's files and page in a temporary
// directory: the files as committed pass; a file changed, missing, or of a
// table that the description has not, any other file of the directory
// but `.skeema`, and a page whose block changed or is gone, each give
// their line and fail; the recipe writes them back and removes the stale
// file, and refuses while another file is there. And the page's block, run on an empty SQLite
// database, makes what SQLite's schema makes.

import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { schema } from "@everchat/sqlite/schema"
import { block, differences, PAGE, SCHEMA_DIR, write } from "./schema.ts"

const ROOT = path.join(import.meta.dir, "..")

// A copy of the schema's files and the page, under a new directory.
const copy = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "schema-"))
  fs.cpSync(path.join(ROOT, SCHEMA_DIR), path.join(root, SCHEMA_DIR), { recursive: true })
  fs.mkdirSync(path.join(root, "docs"))
  fs.copyFileSync(path.join(ROOT, PAGE), path.join(root, PAGE))
  return root
}

test("the files as committed are the description's: no difference", () => {
  expect(differences(ROOT)).toEqual([])
  expect(differences(copy())).toEqual([])
})

test("a file changed, a file missing, a file of no table, and the page's block changed: one line each, in that order; the recipe writes them back and removes the stale file, and then there is none", () => {
  const root = copy()
  const file = (name: string) => path.join(root, SCHEMA_DIR, name)
  fs.appendFileSync(file("everchat_turn.sql"), "\n")
  fs.rmSync(file("everchat_wake.sql"))
  fs.writeFileSync(file("everchat_old.sql"), "CREATE TABLE `everchat_old` (\n);\n")
  fs.writeFileSync(file(".skeema"), "kept")
  const page = path.join(root, PAGE)
  fs.writeFileSync(page, fs.readFileSync(page, "utf8").replace("create table everchat_msg (", "create table everchat_message ("))
  expect(differences(root)).toEqual([
    "schema/mariadb/everchat/everchat_turn.sql: differs",
    "schema/mariadb/everchat/everchat_wake.sql: missing",
    "docs/schema.html: differs",
    "schema/mariadb/everchat/everchat_old.sql: not a table of the description"
  ])
  expect(write(root)).toEqual([
    "schema/mariadb/everchat/everchat_turn.sql: written",
    "schema/mariadb/everchat/everchat_wake.sql: written",
    "docs/schema.html: written",
    "schema/mariadb/everchat/everchat_old.sql: removed"
  ])
  expect(differences(root)).toEqual([])
  expect(fs.readFileSync(page, "utf8")).toBe(fs.readFileSync(path.join(ROOT, PAGE), "utf8"))
  // The recipe leaves each file that is not a table's file alone.
  expect(fs.readFileSync(file(".skeema"), "utf8")).toBe("kept")
})

test("a file that is not of the description (orders.sql, a directory, a file of the prefix that is no .sql) is one line each, which --check fails on; the recipe refuses and writes nothing, and removes none of them", () => {
  const root = copy()
  const file = (name: string) => path.join(root, SCHEMA_DIR, name)
  fs.writeFileSync(file("orders.sql"), "CREATE TABLE `orders` (\n);\n")
  fs.mkdirSync(file("more"))
  fs.writeFileSync(file("everchat_turn.sql.bak"), "old")
  fs.appendFileSync(file("everchat_turn.sql"), "\n")
  expect(differences(root)).toEqual([
    "schema/mariadb/everchat/everchat_turn.sql: differs",
    "schema/mariadb/everchat/everchat_turn.sql.bak: not a file of the description",
    "schema/mariadb/everchat/more: not a file of the description",
    "schema/mariadb/everchat/orders.sql: not a file of the description"
  ])
  expect(() => write(root)).toThrow(
    "schema/mariadb/everchat/everchat_turn.sql.bak, schema/mariadb/everchat/more, schema/mariadb/everchat/orders.sql: not a file of the description, which skeema would read: remove it by hand"
  )
  expect(fs.readFileSync(file("everchat_turn.sql"), "utf8").endsWith(";\n\n")).toBe(true)
  expect(fs.existsSync(file("orders.sql"))).toBe(true)
  // Once a person removed them, the recipe writes the rest.
  fs.rmSync(file("orders.sql"))
  fs.rmSync(file("more"), { recursive: true })
  fs.rmSync(file("everchat_turn.sql.bak"))
  expect(write(root)).toEqual(["schema/mariadb/everchat/everchat_turn.sql: written"])
  expect(differences(root)).toEqual([])
})

test("a page with no block is one line, and the recipe refuses it and writes nothing", () => {
  const root = copy()
  const page = path.join(root, PAGE)
  fs.writeFileSync(page, fs.readFileSync(page, "utf8").replace('<pre id="ddl-sqlite">', "<pre>"))
  fs.rmSync(path.join(root, SCHEMA_DIR, "everchat_wake.sql"))
  expect(differences(root)).toEqual(['docs/schema.html: no block <pre id="ddl-sqlite"><code>', "schema/mariadb/everchat/everchat_wake.sql: missing"])
  expect(() => write(root)).toThrow('docs/schema.html has no block <pre id="ddl-sqlite"><code>')
  expect(fs.existsSync(path.join(root, SCHEMA_DIR, "everchat_wake.sql"))).toBe(false)
})

test("the page's block, run on an empty database, makes what SQLite's schema makes: the same names, types and texts", () => {
  const text = block().replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
  const made = (run: (db: Database) => void) => {
    const db = new Database(":memory:")
    try {
      run(db)
      return db.query("select type, name, sql from sqlite_schema order by rowid").all()
    } finally {
      db.close()
    }
  }
  const fromPage = made((db) => db.exec(text))
  expect(fromPage).toEqual(made((db) => schema.forEach((statement) => db.run(statement))))
  expect(fromPage.length).toBeGreaterThan(50)
})
