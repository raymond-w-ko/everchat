// Schema
// ======
// The recipe `just schema`: it writes what the one description of the
// tables (`@everchat/core/tables`) makes, in two places of the repository:
//
// - `schema/mariadb/everchat/<table>.sql`, one file for each table, the
//   text of `@everchat/mariadb/tables` (`createTable`): the server's
//   `show create table` form, which an administrator applies with
//   `skeema`. A file of the prefix `everchat_` that names no table of the
//   description is removed. `skeema` reads every `.sql` file of the
//   directory, so any other file there but `.skeema` (`orders.sql`, a
//   directory) is a fault too: the recipe does not remove it, and refuses
//   to write until a person has.
// - the block `<pre id="ddl-sqlite">` of `docs/schema.html`, section 8:
//   SQLite's statements (`@everchat/sqlite/schema`), whole and in order,
//   after the two pragmas of a connection, each table's statements after a
//   line with its purpose.
//
// `bun tools/schema.ts --check`, a step of `just check`, writes nothing:
// it prints one line for each file that differs from what the description
// makes (`<path>: differs`, `<path>: missing`, `<path>: not a table of the
// description`, `<path>: not a file of the description`), and fails if
// there is one, as with a lock file. A change
// of the description then runs `just schema`, and commits its files.
//
// `bun tools/schema.ts [--check] [root]`: the root of the repository, by
// default this script's parent directory (a test gives a copy).

import { TABLES } from "@everchat/core/tables"
import { files } from "@everchat/mariadb/tables"
import { schema } from "@everchat/sqlite/schema"
import * as fs from "node:fs"
import * as path from "node:path"

// The directory of the MariaDB files, and the page, from the root.
export const SCHEMA_DIR = "schema/mariadb/everchat"
export const PAGE = "docs/schema.html"

// The page's block: its opening and its end.
const OPEN = '<pre id="ddl-sqlite"><code>'
const CLOSE = "</code></pre>"

const html = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

// The text inside the page's block: the two pragmas of a connection, then
// each statement with `;`, a table's first after a line of its purpose,
// and the view after its own.
export const block = (): string => {
  const purposes = new Map<string, string>(TABLES.map((one) => [one.name, one.purpose]))
  const out = ["pragma foreign_keys = on;", "pragma recursive_triggers = on;"]
  for (const statement of schema) {
    const table = /^create table (\w+)/.exec(statement)?.[1]
    if (table !== undefined) out.push("", `-- ${purposes.get(table)}`)
    if (statement.startsWith("create view")) out.push("", "-- For people: the log with kinds as words and times as text. A reader names the chat.")
    out.push(statement + ";")
  }
  return html(out.join("\n"))
}

// The page with its block made again; null when the page has no block.
export const pageWith = (page: string): string | null => {
  const from = page.indexOf(OPEN)
  const to = from === -1 ? -1 : page.indexOf(CLOSE, from)
  return to === -1 ? null : page.slice(0, from + OPEN.length) + block() + page.slice(to)
}

// The one file of the directory that the description does not make:
// `skeema`'s own options.
const KEPT = ".skeema"

// Each path from the root that the description makes, with its text; the
// MariaDB files of the prefix that it does not make (`stale`, which the
// recipe removes); and each other entry of the directory but `KEPT`
// (`strange`, which it does not). A page with no block is a fault of its
// own.
export const plan = (root: string) => {
  const want = new Map<string, string>()
  for (const [name, text] of Object.entries(files())) want.set(path.join(SCHEMA_DIR, name + ".sql"), text)
  const page = fs.readFileSync(path.join(root, PAGE), "utf8")
  const made = pageWith(page)
  const dir = path.join(root, SCHEMA_DIR)
  const others = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name !== KEPT)
    .map((name) => path.join(SCHEMA_DIR, name))
    .filter((file) => !want.has(file))
    .sort()
  const isStale = (file: string) => /^everchat_\w+\.sql$/.test(path.basename(file)) && fs.statSync(path.join(root, file)).isFile()
  const stale = others.filter(isStale)
  const strange = others.filter((file) => !isStale(file))
  if (made !== null) want.set(PAGE, made)
  return { want, stale, strange, noBlock: made === null }
}

// The lines of `--check`: each path that differs, is missing, or is not
// the description's. Empty: the files are the description's.
export const differences = (root: string): ReadonlyArray<string> => {
  const { noBlock, stale, strange, want } = plan(root)
  const out: Array<string> = []
  if (noBlock) out.push(`${PAGE}: no block ${OPEN}`)
  for (const [file, text] of want) {
    const full = path.join(root, file)
    if (!fs.existsSync(full)) out.push(`${file}: missing`)
    else if (fs.readFileSync(full, "utf8") !== text) out.push(`${file}: differs`)
  }
  for (const file of stale) out.push(`${file}: not a table of the description`)
  for (const file of strange) out.push(`${file}: not a file of the description`)
  return out
}

// Writes each path that differs, and removes the stale files. It writes
// nothing while the page has no block or the directory holds a file that
// is not of the description: a person removes that one.
export const write = (root: string): ReadonlyArray<string> => {
  const { noBlock, stale, strange, want } = plan(root)
  if (noBlock) throw new Error(`${PAGE} has no block ${OPEN}`)
  if (strange.length > 0) throw new Error(`${strange.join(", ")}: not a file of the description, which skeema would read: remove it by hand`)
  const done: Array<string> = []
  for (const [file, text] of want) {
    const full = path.join(root, file)
    if (fs.existsSync(full) && fs.readFileSync(full, "utf8") === text) continue
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
    done.push(`${file}: written`)
  }
  for (const file of stale) {
    fs.rmSync(path.join(root, file))
    done.push(`${file}: removed`)
  }
  return done
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const check = args[0] === "--check"
  const rest = check ? args.slice(1) : args
  const root = rest[0] ?? path.join(import.meta.dir, "..")
  if (check) {
    const found = differences(root)
    for (const line of found) console.log(line)
    if (found.length > 0) {
      console.log("the schema's files differ from the description: run just schema")
      process.exit(1)
    }
  } else {
    for (const line of write(root)) console.log(line)
  }
}
