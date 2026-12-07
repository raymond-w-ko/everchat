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
// (`@everchat/sqlite/bun`) and MariaDB's (`./mariadb.ts`). A unit of a
// source is a line outside a comment, with the lines that follow it while
// a template literal that it opens is open (its backticks are odd). A unit
// is a write when it holds a verb of one, in any case of letters, with a
// space or a line's end after it: insert, update, delete, replace,
// truncate, merge, upsert. A verb in a comment, or in a name (`inserted`,
// `.replace(`), is none.
//
// The second case reads each pin against the description of the tables
// (`@everchat/core/tables`) and the rights of the store's user on MariaDB
// (`schema/mariadb-admin/grants.sql`): an update names only columns that
// change, each written in its text as `<column> = `; an insert goes into a
// table that the user may insert into (a new row, whole); a delete comes
// from a table whose rows are deleted, the one table with the right
// `delete`. A transition names no table: its columns are those of its
// table's `changes`, which `changedColumns` holds.

import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { changing, NAMES, table, type TableName } from "@everchat/core/tables"
import { grants } from "../tests/schema.ts"

// The three sources, by the names that the pins give them.
const SOURCES: Readonly<Record<string, string>> = {
  "sql.ts": Bun.resolveSync("@everchat/sqlite/sql", import.meta.dir),
  "sqlite.ts": Bun.resolveSync("@everchat/sqlite/bun", import.meta.dir),
  "mariadb.ts": path.join(import.meta.dir, "mariadb.ts")
}

const VERB = /\b(insert|update|delete|replace|truncate|merge|upsert)(\s|$)/i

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
    if (unit.some((line) => VERB.test(line))) out.push(unit)
  }
  return out
}

interface Pin {
  readonly file: string
  readonly text: ReadonlyArray<string>
  // `again`: a statement pinned before it, by its name, run again.
  readonly write: "insert" | "update" | "upsert" | "delete" | "transition" | "again"
  readonly table: string
  // The columns that an update sets (an upsert: its update's); none for
  // an insert, which writes a new row whole, a delete and a transition.
  readonly columns: ReadonlyArray<string>
}

// Every write of the store's SQL, in the order of its sources.
const PINNED: ReadonlyArray<Pin> = [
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
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_chat ${sql.insert({ tenant, uuid, pick: yield* dialect.pickOf(sql, pick), created, updated: created })}`"
    ],
    write: "insert",
    table: "everchat_chat",
    columns: []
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
    columns: []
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
      "yield* sql`insert into everchat_msg ${sql.insert({ chat, ...row, sender_key: k === 0 ? key : null })}`"
    ],
    write: "insert",
    table: "everchat_msg",
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_msg_image ${sql.insert({ chat, msg: row.i, n, image })}`"
    ],
    write: "insert",
    table: "everchat_msg_image",
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_node ${sql.insert({ chat, ...row })}`"
    ],
    write: "insert",
    table: "everchat_node",
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_head ${sql.insert({ chat, n, hash, body, created: yield* now })}`"
    ],
    write: "insert",
    table: "everchat_head",
    columns: []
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
    columns: []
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
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_turn_item ${sql.insert({ chat, turn, n: row.n, kind, body: body.toWellFormed(), created: yield* now })}`"
    ],
    write: "insert",
    table: "everchat_turn_item",
    columns: []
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
    columns: []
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
    columns: []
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
    columns: []
  },
  {
    file: "sql.ts",
    text: [
      "yield* sql`insert into everchat_event ${sql.insert({ chat, n, type: event.type, ...reported(event), created })}`"
    ],
    write: "insert",
    table: "everchat_event",
    columns: []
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
    columns: []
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
    columns: []
  },
  {
    file: "sqlite.ts",
    text: [
      "Effect.asVoid(sql`",
      "insert into everchat_view ${sql.insert({ ...row })}",
      "on conflict (chat, name) do update",
      "set parts = excluded.parts, batch = excluded.batch, updated = excluded.updated`),"
    ],
    write: "upsert",
    table: "everchat_view",
    columns: ["parts", "batch", "updated"]
  },
  {
    file: "mariadb.ts",
    text: [
      "yield* inserted(sql`insert into everchat_pick ${sql.insert({ vendor, model, effort, speed, created })}`)"
    ],
    write: "insert",
    table: "everchat_pick",
    columns: []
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
      "if (yield* inserted(sql`insert into everchat_view ${sql.insert({ ...row })}`)) return"
    ],
    write: "insert",
    table: "everchat_view",
    columns: []
  },
  {
    // The update of the view above, again, when its insert met the key.
    file: "mariadb.ts",
    text: [
      "yield* update"
    ],
    write: "again",
    table: "everchat_view",
    columns: []
  }
]

test(`the store's writes are the ${PINNED.length} pinned ones, in their order: their text, each in its source`, () => {
  const found = Object.entries(SOURCES).flatMap(([name, file]) => writesIn(fs.readFileSync(file, "utf8")).map((text) => ({ file: name, text })))
  expect(found).toEqual(PINNED.map((pin) => ({ file: pin.file, text: [...pin.text] })))
  expect(PINNED.length).toBe(29)
})

// Each table's rights in the grants' file: its words, and its update's
// columns.
const RIGHTS = new Map([...grants().matchAll(/^grant ([^\n]*) on (everchat_\w+) to everchat;$/gm)].map((m) => [m[2]!, m[1]!.replace(/\([^)]*\)/g, "").split(",").map((one) => one.trim())]))

test("each pinned write keeps the description and the grants: an update names only columns that change, each in its text; an insert goes where the user may insert; a delete only where rows are deleted, the one right of delete", () => {
  const faults: Array<string> = []
  for (const pin of PINNED) {
    const text = pin.text.join("\n")
    const at = `${pin.file}: ${pin.text[0]}`
    if (pin.write === "again") {
      if (!PINNED.some((other) => other.file === pin.file && other.text[0] === `const ${text.replace("yield* ", "")} = sql\``)) faults.push(`${at}: no statement of that name before it`)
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
      if (pin.columns.length === 0) faults.push(`${at}: an update with no column`)
      for (const column of pin.columns) {
        if (!changing(name).includes(column)) faults.push(`${at}: ${column} does not change`)
        if (!new RegExp(`\\b${column} = `).test(text)) faults.push(`${at}: ${column} is not in its text`)
      }
      if (!rights.includes("update")) faults.push(`${at}: the user may not update ${name}`)
    }
    if (pin.write === "upsert" && !rights.includes("insert")) faults.push(`${at}: the user may not insert into ${name}`)
    if (pin.write === "insert" && !rights.includes("insert")) faults.push(`${at}: the user may not insert into ${name}`)
    if (pin.write === "delete" && (table(name).deletes !== "yes" || !rights.includes("delete"))) faults.push(`${at}: ${name}'s rows are not deleted`)
  }
  expect(faults).toEqual([])
  // The one table with delete in the grants is the one that the store
  // deletes from.
  expect([...RIGHTS].filter(([, words]) => words.includes("delete")).map(([name]) => name)).toEqual(["everchat_log"])
  expect(PINNED.filter((pin) => pin.write === "delete").map((pin) => pin.table)).toEqual(["everchat_log"])
})

test("the finder: a write in each form that the pins do not hold is found, whatever its SQL (a name with its schema, a set of a row, a write of many tables, a plain string, a verb in capitals, a template opened on a line before); a verb in a comment or a name is not", () => {
  const source = [
    "// an update of everchat_turn, in a comment",
    "const hash = hasher.update(body)",
    "const text = name.replace(/_/g, \"\")",
    "yield* inserted(row)",
    "yield* sql`update main.everchat_launch set chat = 2, n = 9 where chat = 1`",
    "yield* sql`update everchat_launch set (chat, n) = (2, 9)`",
    "yield* sql.unsafe(\"DELETE FROM everchat_log, everchat_msg USING everchat_log JOIN everchat_msg\")",
    "Effect.asVoid(sql`",
    "  replace into everchat_msg (chat, i)",
    "  values (1, 2)`)",
    "const update = sql`",
    "  update everchat_approval a join everchat_event e on e.chat = a.chat set e.msg = 1`"
  ].join("\n")
  expect(writesIn(source)).toEqual([
    ["yield* sql`update main.everchat_launch set chat = 2, n = 9 where chat = 1`"],
    ["yield* sql`update everchat_launch set (chat, n) = (2, 9)`"],
    ["yield* sql.unsafe(\"DELETE FROM everchat_log, everchat_msg USING everchat_log JOIN everchat_msg\")"],
    ["Effect.asVoid(sql`", "replace into everchat_msg (chat, i)", "values (1, 2)`)"],
    ["const update = sql`", "update everchat_approval a join everchat_event e on e.chat = a.chat set e.msg = 1`"]
  ])
})
