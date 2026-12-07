// The store's writes, pinned
// ==========================
// The rule that a row keeps its chat, its key and each column that its
// insert wrote is the code's, not a trigger's (docs/schema.html, section
// 1). The store's one write of a row by a rule (`transition`, of
// `@everchat/sqlite/sql`) holds it at run time (`changedColumns`); every
// other write is a statement of the store's source, and is pinned here, as
// its literal text, with its table and the columns that it writes beside
// it, for a reviewer to read. No SQL is parsed: a new write, a write gone,
// or a write changed fails the first case until its pin is written again,
// a change that is reviewed as code is.
//
// The sources: the shared store (`@everchat/sqlite/sql`), SQLite's dialect
// (`@everchat/sqlite/bun`), MariaDB's (`./mariadb.ts`) and the lease's (`./lease.ts`). A unit of a
// source is a line that is not a comment of JavaScript (`//` first), with
// the lines that follow it while a template literal that it opens is open
// (its backticks are odd). The finder removes the comments of SQL from a
// unit (`/* ... */`, and `-- ` with a space after it to the line's end;
// not MariaDB's `/*! ... */` and `/*M! ... */`, which the server runs),
// each for a space, and the unit is a write when it then holds a verb of
// one, in any case of letters, at the start of a word and with no letter,
// digit or `_` after it: insert, update, delete, replace, truncate, merge,
// upsert. The finder cannot tell a verb of SQL from one of JavaScript (a
// method, a variable, a text): it errs toward a write, and a unit that is
// none is pinned as `none`, with why.
//
// The second case reads each pin against its own text, the description
// of the tables (`@everchat/core/tables`) and the rights of the store's
// user on MariaDB (`schema/mariadb-admin/grants.sql`):
// - an update (and an upsert's update) sets exactly its pin's columns,
//   read from its text: each `<column> =` from its first `set` to its
//   `where`, with the values of the template (`${...}`) taken out; each
//   column changes (`changing`), and the user may update the table;
// - an insert (and an upsert's insert) writes exactly its pin's columns,
//   read from its text: the keys of the object of `sql.insert({ ... })`,
//   with no spread; each is a column of the table, every column that the
//   row needs (not null, with no default, not made by the database) is
//   among them, and the user may insert into the table;
// - a delete comes from a table whose rows are deleted, the one table with
//   the right `delete`;
// - a transition names no table: its columns are those of its table's
//   `changes`, which `changedColumns` holds;
// - `again` runs a statement pinned before it in its source, by its name;
// - `none` is no statement of the SQL client.

import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { changing, NAMES, table, type TableName } from "@everchat/core/tables"
import { grants } from "../tests/schema.ts"

// The four sources, by the names that the pins give them.
const SOURCES: Readonly<Record<string, string>> = {
  "sql.ts": Bun.resolveSync("@everchat/sqlite/sql", import.meta.dir),
  "sqlite.ts": Bun.resolveSync("@everchat/sqlite/bun", import.meta.dir),
  "mariadb.ts": path.join(import.meta.dir, "mariadb.ts"),
  "lease.ts": path.join(import.meta.dir, "lease.ts")
}

const VERB = /\b(insert|update|delete|replace|truncate|merge|upsert)(?!\w)/i

// A unit's text with its comments of SQL each made a space.
const uncommented = (text: string) => text.replace(/\/\*(?!M?!)[\s\S]*?\*\//g, " ").replace(/--\s[^\n]*/g, " ")

// The units of a source that are writes, each as its lines, trimmed.
const writesIn = (source: string): Array<Array<string>> => {
  const lines = source.split("\n")
  const out: Array<Array<string>> = []
  for (let k = 0; k < lines.length; k++) {
    if (lines[k]!.trim().startsWith("//")) continue
    const unit = [lines[k]!.trim()]
    let ticks = (lines[k]!.match(/`/g) ?? []).length
    while (ticks % 2 === 1 && k + 1 < lines.length) {
      k += 1
      unit.push(lines[k]!.trim())
      ticks += (lines[k]!.match(/`/g) ?? []).length
    }
    if (VERB.test(uncommented(unit.join("\n")))) out.push(unit)
  }
  return out
}

interface Pin {
  readonly file: string
  readonly text: ReadonlyArray<string>
  readonly write: "insert" | "update" | "upsert" | "delete" | "transition" | "again" | "none"
  readonly table: string
  // The columns that it writes: an insert's, an update's (an upsert's
  // update's); none for a delete, a transition, `again` and `none`.
  readonly columns: ReadonlyArray<string>
  // An upsert's insert's columns.
  readonly inserts?: ReadonlyArray<string>
  // `again`: the name of the statement that it runs again.
  readonly name?: string
  // `none`: why it is no write.
  readonly why?: string
}

// The text of a template with each value (`${...}`) taken out.
const valueless = (text: string): string => {
  let out = ""
  let depth = 0
  for (let k = 0; k < text.length; k++) {
    if (depth === 0 && text.startsWith("${", k)) {
      depth = 1
      k += 1
      continue
    }
    if (depth > 0) {
      if (text[k] === "{") depth += 1
      if (text[k] === "}") depth -= 1
      continue
    }
    out += text[k]
  }
  return out
}

// The columns that an update's text sets: each `<column> =` from its first
// `set` to its `where`.
const setsOf = (text: string): Array<string> => {
  const plain = valueless(text)
  const set = plain.search(/\bset\b/i)
  if (set < 0) return []
  const rest = plain.slice(set + 3)
  const where = rest.search(/\bwhere\b/i)
  return [...(where < 0 ? rest : rest.slice(0, where)).matchAll(/(\w+)\s*=(?!=)/g)].map((m) => m[1]!)
}

// The keys of the object of `sql.insert({ ... })` in an insert's text, or
// a fault: no such object, or a key that is not plain (a spread).
const insertsOf = (text: string): Array<string> | string => {
  const at = text.indexOf("sql.insert({")
  if (at < 0) return "no sql.insert({ ... })"
  const keys: Array<string> = []
  let depth = 0
  let entry = ""
  for (const char of text.slice(at + "sql.insert(".length)) {
    if ("([{".includes(char)) depth += 1
    if (")]}".includes(char)) depth -= 1
    if (depth === 0 || (depth === 1 && char === ",")) {
      const key = /^\s*(\w+)\s*(:|$)/.exec(entry)
      if (entry.trim() !== "") {
        if (key === null) return `a key that is not plain: ${entry.trim()}`
        keys.push(key[1]!)
      }
      entry = ""
      if (depth === 0) break
      continue
    }
    if (depth >= 1 && !(depth === 1 && char === "{")) entry += char
  }
  return keys
}

// Every write of the store's SQL, in the order of its sources, and each
// unit that the finder takes for one and is none.
const PINNED: ReadonlyArray<Pin> = [
  {
    file: "sql.ts",
    text: [
      "changing(table).map((name) => [name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), name] as const)"
    ],
    write: "none",
    table: "none",
    columns: [],
    why: "the method replace of a text: a column's name made a field's"
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql.unsafe(`update ${table.table} set ${set.map(([, name]) => `${name} = ?`).join(\", \")} where ${key}`, ["
    ],
    write: "transition",
    table: "a table of the description",
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "`update ${table.table} set ${set.map(([, name]) => `${name} = ?`).join(\", \")} where chat = ? and n in (${batch.map(() => \"?\").join(\", \")})`,"
    ],
    write: "transition",
    table: "a table of the description",
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "if (have.length === 0) yield* sql`insert into everchat_tenant ${sql.insert({ id: tenant, created })}`"
    ],
    write: "insert",
    table: "everchat_tenant",
    columns: ["id", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_chat ${sql.insert({ tenant, uuid, pick: yield* dialect.pickOf(sql, pick), created, updated: created })}`"
    ],
    write: "insert",
    table: "everchat_chat",
    columns: ["tenant", "uuid", "pick", "created", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`update everchat_launch set ended = ${created}, why = 'crash' where chat = ${chat} and n = ${last.n}`"
    ],
    write: "update",
    table: "everchat_launch",
    columns: ["ended", "why"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_launch ${",
      "sql.insert({",
      "chat,",
      "n,",
      "pid: input.pid,",
      "host: input.host,",
      "cwd: input.cwd,",
      "version: input.version,",
      "run_tag: input.runTag,",
      "pick,",
      "created",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_launch",
    columns: ["chat", "n", "pid", "host", "cwd", "version", "run_tag", "pick", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "sql`update everchat_launch set ended = ${ended}, why = ${why} where chat = ${bound.chat} and n = ${n} and ended is null`"
    ],
    write: "update",
    table: "everchat_launch",
    columns: ["ended", "why"]
  },
  {
    file: "sql.ts",
    text: [
      "Effect.flatMap(now, (at) => sql`update everchat_chat set draft = ${draft === null ? null : draft.toWellFormed()}, updated = ${at} where tenant = ${tenant} and id = ${chat}`)"
    ],
    write: "update",
    table: "everchat_chat",
    columns: ["draft", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "Effect.flatMap(now, (at) => sql`update everchat_chat set taken = ${i}, updated = ${at} where tenant = ${tenant} and id = ${chat}`)"
    ],
    write: "update",
    table: "everchat_chat",
    columns: ["taken", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_msg ${",
      "sql.insert({",
      "chat,",
      "i: row.i,",
      "kind: row.kind,",
      "text: row.text,",
      "size: row.size,",
      "more: row.more,",
      "line: row.line,",
      "turn: row.turn,",
      "call: row.call,",
      "launch: row.launch,",
      "created: row.created,",
      "sender_key: k === 0 ? key : null",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_msg",
    columns: ["chat", "i", "kind", "text", "size", "more", "line", "turn", "call", "launch", "created", "sender_key"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_msg_image ${sql.insert({ chat, msg: row.i, n, image })}`"
    ],
    write: "insert",
    table: "everchat_msg_image",
    columns: ["chat", "msg", "n", "image"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_node ${sql.insert({ chat, l: row.l, i: row.i, text: row.text, size: row.size, created: row.created })}`"
    ],
    write: "insert",
    table: "everchat_node",
    columns: ["chat", "l", "i", "text", "size", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "const hash = new Bun.CryptoHasher(\"sha256\").update(body).digest(\"hex\")"
    ],
    write: "none",
    table: "none",
    columns: [],
    why: "the method update of a hash: a head's hash"
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_head ${sql.insert({ chat, n, hash, body, created: yield* now })}`"
    ],
    write: "insert",
    table: "everchat_head",
    columns: ["chat", "n", "hash", "body", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_usage ${",
      "sql.insert({",
      "chat,",
      "n,",
      "served: usage.served,",
      "turn: usage.turn ?? null,",
      "node_l: usage.node?.[0] ?? null,",
      "node_i: usage.node?.[1] ?? null,",
      "pick,",
      "request: usage.request ?? null,",
      "input: usage.input,",
      "cache_read: usage.cacheRead,",
      "cache_write: usage.cacheWrite,",
      "output: usage.output,",
      "searches: usage.searches ?? 0,",
      "micros: usage.micros ?? null,",
      "expected: usage.expected ?? null,",
      "created: yield* now",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_usage",
    columns: ["chat", "n", "served", "turn", "node_l", "node_i", "pick", "request", "input", "cache_read", "cache_write", "output", "searches", "micros", "expected", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_turn ${",
      "sql.insert({",
      "chat,",
      "n,",
      "status: \"running\",",
      "pick,",
      "head,",
      "first_msg: firstMsg,",
      "launch: launch.id,",
      "created: yield* now,",
      "steps: turn.steps ?? null,",
      "tokens: turn.tokens ?? null",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_turn",
    columns: ["chat", "n", "status", "pick", "head", "first_msg", "launch", "created", "steps", "tokens"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_turn_item ${sql.insert({ chat, turn, n, kind, body: body.toWellFormed(), created: yield* now })}`"
    ],
    write: "insert",
    table: "everchat_turn_item",
    columns: ["chat", "turn", "n", "kind", "body", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_call ${",
      "sql.insert({",
      "chat,",
      "n,",
      "turn: call.turn,",
      "parent: call.parent ?? null,",
      "vendor_id: call.vendorId ?? null,",
      "fn: call.fn,",
      "input: call.input.toWellFormed(),",
      "status: \"running\",",
      "launch: launch.id,",
      "created: yield* now",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_call",
    columns: ["chat", "n", "turn", "parent", "vendor_id", "fn", "input", "status", "launch", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_approval ${",
      "sql.insert({ chat, n, turn: made.turn, call: made.call, fn: made.fn, input: made.input, status: made.status, created: made.created, updated: made.updated })",
      "}`"
    ],
    write: "insert",
    table: "everchat_approval",
    columns: ["chat", "n", "turn", "call", "fn", "input", "status", "created", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_wake ${",
      "sql.insert({",
      "chat,",
      "n,",
      "text: row.text,",
      "cron: row.cron,",
      "at: row.at,",
      "zone: row.zone,",
      "first: row.first,",
      "turn: row.turn,",
      "call: row.call,",
      "due: row.due,",
      "created: row.created,",
      "updated: row.updated",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_wake",
    columns: ["chat", "n", "text", "cron", "at", "zone", "first", "turn", "call", "due", "created", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_event ${sql.insert({ chat, n, type: event.type, turn, call, msg, msg_last, created })}`"
    ],
    write: "insert",
    table: "everchat_event",
    columns: ["chat", "n", "type", "turn", "call", "msg", "msg_last", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`update everchat_chat set seq = ${n}, updated = ${created} where tenant = ${tenant} and id = ${chat}`"
    ],
    write: "update",
    table: "everchat_chat",
    columns: ["seq", "updated"]
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_log ${",
      "sql.insert({",
      "chat,",
      "n: first + k,",
      "level: row.level,",
      "source: row.source,",
      "text: row.text.toWellFormed(),",
      "launch: launch.id,",
      "created: Math.trunc(row.created)",
      "})",
      "}`"
    ],
    write: "insert",
    table: "everchat_log",
    columns: ["chat", "n", "level", "source", "text", "launch", "created"]
  },
  {
    file: "sql.ts",
    text: [
      "const rows = yield* write(\"statement\", sql<{ n: number }>`delete from everchat_log where chat = ${chat} and created < ${before} returning n`)"
    ],
    write: "delete",
    table: "everchat_log",
    columns: []
  },
  {
    file: "sqlite.ts",
    text: [
      "yield* sql`insert into everchat_pick ${sql.insert({ vendor, model, effort, speed, created })} on conflict do nothing`"
    ],
    write: "insert",
    table: "everchat_pick",
    columns: ["vendor", "model", "effort", "speed", "created"]
  },
  {
    file: "sqlite.ts",
    text: [
      "Effect.asVoid(sql`",
      "insert into everchat_view ${sql.insert({ chat: row.chat, name: row.name, parts: row.parts, batch: row.batch, created: row.created, updated: row.updated })}",
      "on conflict (chat, name) do update",
      "set parts = excluded.parts, batch = excluded.batch, updated = excluded.updated`),"
    ],
    write: "upsert",
    table: "everchat_view",
    columns: ["parts", "batch", "updated"],
    inserts: ["chat", "name", "parts", "batch", "created", "updated"]
  },
  {
    file: "mariadb.ts",
    text: [
      "const FOR_UPDATE = \" for update\""
    ],
    write: "none",
    table: "none",
    columns: [],
    why: "the text of a read that locks the chat's row: select ... for update"
  },
  {
    file: "mariadb.ts",
    text: [
      "yield* inserted(sql`insert into everchat_pick ${sql.insert({ vendor, model, effort, speed, created })}`)"
    ],
    write: "insert",
    table: "everchat_pick",
    columns: ["vendor", "model", "effort", "speed", "created"]
  },
  {
    file: "mariadb.ts",
    text: [
      "const update = sql`",
      "update everchat_view set parts = ${row.parts}, batch = ${row.batch}, updated = ${row.updated}",
      "where chat = ${row.chat} and name = ${row.name}`.raw"
    ],
    write: "update",
    table: "everchat_view",
    columns: ["parts", "batch", "updated"]
  },
  {
    file: "mariadb.ts",
    text: [
      "if ((yield* Effect.flatMap(update, matched)) > 0) return"
    ],
    write: "again",
    table: "everchat_view",
    columns: [],
    name: "update"
  },
  {
    file: "mariadb.ts",
    text: [
      "if (yield* inserted(sql`insert into everchat_view ${sql.insert({ chat: row.chat, name: row.name, parts: row.parts, batch: row.batch, created: row.created, updated: row.updated })}`)) return"
    ],
    write: "insert",
    table: "everchat_view",
    columns: ["chat", "name", "parts", "batch", "created", "updated"]
  },
  {
    file: "mariadb.ts",
    text: [
      "yield* update"
    ],
    write: "again",
    table: "everchat_view",
    columns: [],
    name: "update"
  },
  {
    file: "lease.ts",
    text: [
      "const header = yield* sql`",
      "update everchat_lease set owner = ${owner}, epoch = epoch + 1, until = ${sql.literal(NOW)} + ${time}",
      "where id = ${ROW} and (until <= ${sql.literal(NOW)} or owner = ${owner})`.raw"
    ],
    write: "update",
    table: "everchat_lease",
    columns: ["owner", "epoch", "until"]
  },
  {
    file: "lease.ts",
    text: [
      "const header = yield* sql`",
      "update everchat_lease set until = ${sql.literal(NOW)} + ${time}",
      "where id = ${ROW} and owner = ${owner} and epoch = ${epoch} and until > ${sql.literal(NOW)}`.raw"
    ],
    write: "update",
    table: "everchat_lease",
    columns: ["until"]
  },
  {
    file: "lease.ts",
    text: [
      "Effect.asVoid(sql`",
      "update everchat_lease set until = ${sql.literal(NOW)}",
      "where id = ${ROW} and owner = ${owner} and epoch = ${epoch}`)"
    ],
    write: "update",
    table: "everchat_lease",
    columns: ["until"]
  }
]

test(`the store's writes are the ${PINNED.length} pinned ones, in their order: their text, each in its source`, () => {
  const found = Object.entries(SOURCES).flatMap(([name, file]) => writesIn(fs.readFileSync(file, "utf8")).map((text) => ({ file: name, text })))
  expect(found).toEqual(PINNED.map((pin) => ({ file: pin.file, text: [...pin.text] })))
  expect(PINNED.length).toBe(36)
})

// Each table's rights in the grants' file: its words, and its update's
// columns.
const RIGHTS = new Map([...grants().matchAll(/^grant ([^\n]*) on (everchat_\w+) to everchat;$/gm)].map((m) => [m[2]!, m[1]!.replace(/\([^)]*\)/g, "").split(",").map((one) => one.trim())]))

// The faults of a list of pins against their texts, the description and
// the grants.
const faultsOf = (pins: ReadonlyArray<Pin>): Array<string> => {
  const faults: Array<string> = []
  const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => a.length === b.length && a.every((one, k) => one === b[k])
  for (const [k, pin] of pins.entries()) {
    const text = pin.text.join("\n")
    const at = `${pin.file}: ${pin.text[0]}`
    if (pin.write === "none") {
      if ((pin.why ?? "") === "" || /\bsql\b|\bunsafe\b/.test(text) || pin.columns.length > 0) faults.push(`${at}: none is no statement, and says why`)
      continue
    }
    if (pin.write === "again") {
      const name = pin.name ?? ""
      const first = pins.slice(0, k).find((other) => other.file === pin.file && other.text[0] === `const ${name} = sql\``)
      if (first === undefined || !new RegExp(`\\b${name}\\b`).test(text) || first.table !== pin.table) faults.push(`${at}: no statement ${name} of ${pin.table} before it`)
      continue
    }
    if (pin.write === "transition") {
      if (!text.includes("${table.table}") || pin.columns.length > 0) faults.push(`${at}: a transition names its table by its description`)
      continue
    }
    if (!(NAMES as ReadonlyArray<string>).includes(pin.table) || !new RegExp(`\\b${pin.table}\\b`).test(text)) {
      faults.push(`${at}: ${pin.table} is not its table`)
      continue
    }
    const name = pin.table as TableName
    const rights = RIGHTS.get(name) ?? []
    if (pin.write === "update" || pin.write === "upsert") {
      const sets = setsOf(text)
      if (pin.columns.length === 0 || !same(pin.columns, sets)) faults.push(`${at}: sets ${sets.join(", ")}, and its pin says ${pin.columns.join(", ")}`)
      for (const column of pin.columns) if (!changing(name).includes(column)) faults.push(`${at}: ${column} does not change`)
      if (!rights.includes("update")) faults.push(`${at}: the user may not update ${name}`)
    }
    if (pin.write === "insert" || pin.write === "upsert") {
      const listed = pin.write === "insert" ? pin.columns : pin.inserts ?? []
      const inserts = insertsOf(text)
      if (typeof inserts === "string") faults.push(`${at}: ${inserts}`)
      else if (!same(listed, inserts)) faults.push(`${at}: inserts ${inserts.join(", ")}, and its pin says ${listed.join(", ")}`)
      const columns = table(name).columns
      for (const column of listed) if (!columns.some((one) => one.name === column)) faults.push(`${at}: ${column} is no column of ${name}`)
      for (const column of columns) {
        if (!column.null && column.default === null && !column.auto && column.live === null && !listed.includes(column.name)) faults.push(`${at}: ${column.name} is needed`)
      }
      if (!rights.includes("insert")) faults.push(`${at}: the user may not insert into ${name}`)
    }
    if (pin.write === "delete" && (table(name).deletes !== "yes" || !rights.includes("delete") || pin.columns.length > 0)) faults.push(`${at}: ${name}'s rows are not deleted`)
  }
  return faults
}

test("each pinned write keeps its text, the description and the grants: an update sets exactly its pin's columns, each one that changes; an insert writes exactly its pin's columns, each row whole; a delete only where rows are deleted, the one right of delete", () => {
  expect(faultsOf(PINNED)).toEqual([])
  // The one table with delete in the grants is the one that the store
  // deletes from.
  expect([...RIGHTS].filter(([, words]) => words.includes("delete")).map(([name]) => name)).toEqual(["everchat_log"])
  expect(PINNED.filter((pin) => pin.write === "delete").map((pin) => pin.table)).toEqual(["everchat_log"])
})

test("a pin that differs from its text fails: an update's pin without a column that it sets (the draft's updated) or with one more, an insert's pin without a column or with a spread in its text, a none that is a statement (ec-11.9)", () => {
  const draft = PINNED.findIndex((pin) => pin.text[0]!.includes("set draft = "))
  const launch = PINNED.findIndex((pin) => pin.write === "insert" && pin.table === "everchat_launch")
  const none = PINNED.findIndex((pin) => pin.write === "none")
  const changed = (k: number, pin: Partial<Pin>) => faultsOf([{ ...PINNED[k]!, ...pin }])
  expect(changed(draft, { columns: ["draft"] })).toEqual([`sql.ts: ${PINNED[draft]!.text[0]}: sets draft, updated, and its pin says draft`])
  expect(changed(draft, { columns: ["draft", "updated", "pick"] }).length).toBe(1)
  expect(changed(launch, { columns: PINNED[launch]!.columns.filter((one) => one !== "pid") })).toEqual([
    `sql.ts: ${PINNED[launch]!.text[0]}: inserts ${PINNED[launch]!.columns.join(", ")}, and its pin says ${PINNED[launch]!.columns.filter((one) => one !== "pid").join(", ")}`,
    `sql.ts: ${PINNED[launch]!.text[0]}: pid is needed`
  ])
  expect(faultsOf([{ ...PINNED[launch]!, text: ["sql`insert into everchat_launch ${sql.insert({ ...row })}`"] }])).toEqual([
    "sql.ts: sql`insert into everchat_launch ${sql.insert({ ...row })}`: a key that is not plain: ...row"
  ])
  expect(changed(none, { text: ["yield* sql`update everchat_chat set seq = 1`"] }).length).toBe(1)
})

test("the finder: a write in each form that the pins do not hold is found, whatever its SQL (a name with its schema, a set of a row, a write of many tables, a plain string, a verb in capitals, a template opened on a line before, a comment of SQL in its middle, a verb before a sign); a verb in a comment of JavaScript or of SQL, or in a longer name, is not; a verb in a text or a method of JavaScript is, as the finder cannot tell", () => {
  const source = [
    "// an update of everchat_turn, in a comment",
    "yield* inserted(row)",
    "const updated = upserts + deletes",
    "yield* sql`select n from everchat_turn /* update everchat_turn */ where chat = 1 -- then delete it`",
    "yield* sql`update main.everchat_launch set chat = 2, n = 9 where chat = 1`",
    "yield* sql`update everchat_launch set (chat, n) = (2, 9)`",
    "yield* sql.unsafe(\"DELETE FROM everchat_log, everchat_msg USING everchat_log JOIN everchat_msg\")",
    "Effect.asVoid(sql`",
    "  replace into everchat_msg (chat, i)",
    "  values (1, 2)`)",
    "const update = sql`",
    "  update everchat_approval a join everchat_event e on e.chat = a.chat set e.msg = 1`",
    "yield* sql`delete/**/from everchat_msg`",
    "yield* sql`delete-- x",
    "from everchat_msg`",
    "yield* sql`select 1 /*! delete from everchat_msg */`",
    "yield* sql`insert(1)`",
    "const hash = hasher.update(body)",
    "const said = \"no update of a row\""
  ].join("\n")
  expect(writesIn(source)).toEqual([
    ["yield* sql`update main.everchat_launch set chat = 2, n = 9 where chat = 1`"],
    ["yield* sql`update everchat_launch set (chat, n) = (2, 9)`"],
    ["yield* sql.unsafe(\"DELETE FROM everchat_log, everchat_msg USING everchat_log JOIN everchat_msg\")"],
    ["Effect.asVoid(sql`", "replace into everchat_msg (chat, i)", "values (1, 2)`)"],
    ["const update = sql`", "update everchat_approval a join everchat_event e on e.chat = a.chat set e.msg = 1`"],
    ["yield* sql`delete/**/from everchat_msg`"],
    ["yield* sql`delete-- x", "from everchat_msg`"],
    ["yield* sql`select 1 /*! delete from everchat_msg */`"],
    ["yield* sql`insert(1)`"],
    ["const hash = hasher.update(body)"],
    ["const said = \"no update of a row\""]
  ])
})
