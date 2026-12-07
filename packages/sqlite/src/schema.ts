// Schema
// ======
// The tables of the local file, whole: one list of SQL statements, in order,
// made from the one description of the tables (`@everchat/core/tables`).
// `database.ts` runs them on an empty file, in one transaction, and then
// writes the mark VERSION (`pragma user_version`). There is no migration: a
// change of the schema is a new file, with a new mark, and a file of
// another mark is refused (docs/design.md, "The database"). They are code,
// so they are part of the executable.
//
// For each table of the description, in its order, but a table of the
// hosted schema only (`hosted`: the lease, which one process of a local
// file does not need): its `create table`
// (`strict`; `without rowid` for a table that has none), each column with
// its type (`TYPES`), `not null`, its default and its checks; its primary
// key, its references; then its unique keys and its indexes, each by its
// name; the rows of `everchat_kind` (`KINDS`); then its triggers, which
// make it append only:
// - `<table>_no_update`: a table with no column that changes refuses each
//   update;
// - `<table>_no_delete`: a table whose rows are never deleted refuses each
//   delete; one whose rows go only with their parent (`with parent`)
//   refuses a delete while the row of its first reference is there, so the
//   cascade of a deleted chat (or tenant) passes. With
//   `recursive_triggers = on` (`database.ts`), a REPLACE runs it too.
// Then the view for people, `everchat_msg_read`.
//
// No trigger holds a rule of a row's change (the order of a status, a
// column written once): those are the core's rules (`@everchat/core/rules`,
// `@everchat/core/wake`), and the store writes only the columns that
// change (`transition`, `./sql.ts`).
//
// docs/schema.html, section 8, holds these statements whole, and in their
// order: the recipe `just schema` writes that block, and `just check`
// fails when it differs (`tools/schema.ts`). The two pragmas at the head of
// that block are not statements of the schema: they hold for one
// connection, and `database.ts` sets them on the connection that writes.
//
// Every name that is unique in the database (a table, the view, an index, a
// trigger) has the prefix `everchat_`, written out in the description and
// the statements: a trigger's name is its table's and its suffix.

import { KINDS } from "@everchat/core/store"
import { appendOnly, type Check, type Column, type Table, TABLES, type Type } from "@everchat/core/tables"

// The mark of this schema, the file's `pragma user_version`. A file that
// Effect's migrator made has none (0).
export const VERSION = 10

// Each type of the description as SQLite's strict table takes it.
export const TYPES: Readonly<Record<Type["type"], "integer" | "text" | "blob">> = {
  uuid: "blob",
  flag: "integer",
  int8: "integer",
  int32: "integer",
  int64: "integer",
  varchar: "text",
  char: "text",
  text: "text",
  mediumtext: "text",
  longtext: "text",
  mediumblob: "blob"
}

const checkText = (name: string, check: Check): string => {
  if ("in" in check) return `${name} in (${check.in.map((one) => `'${one}'`).join(", ")})`
  if ("min" in check) return `${name} >= ${check.min}`
  return `${name} > ${check.over}`
}

// The checks of one column, in order: its type's, then its own.
const checksOf = (c: Column): ReadonlyArray<string> => [
  ...(c.type.type === "uuid" ? [`length(${c.name}) = 16`] : []),
  ...(c.type.type === "flag" ? [`${c.name} in (0, 1)`] : []),
  ...(c.check === null ? [] : [checkText(c.name, c.check)])
]

// A column's definition. The one column of a key that the database makes
// is the rowid's (`integer primary key`).
const columnText = (c: Column): string => {
  if (c.auto) return `${c.name} integer primary key`
  if (c.live !== null) return `${c.name} integer generated always as (case when ${c.live} is null then 1 end) virtual`
  const parts = [c.name, TYPES[c.type.type]]
  if (!c.null) parts.push("not null")
  if (c.default !== null) parts.push(`default ${c.default}`)
  for (const check of checksOf(c)) parts.push(`check (${check})`)
  return parts.join(" ")
}

const createTable = (one: Table): string => {
  const auto = one.columns.some((c) => c.auto)
  const lines = [
    ...one.columns.map(columnText),
    ...(auto ? [] : [`primary key (${one.primary.join(", ")})`]),
    ...one.references.map((ref) =>
      `foreign key (${ref.columns.join(", ")}) references ${ref.table} (${ref.to.join(", ")})${ref.cascade ? " on delete cascade" : ""}`
    )
  ]
  return `create table ${one.name} (\n  ${lines.join(",\n  ")}\n) strict${one.rowid ? "" : ", without rowid"}`
}

// The triggers that make a table append only.
const triggers = (one: Table): ReadonlyArray<string> => {
  const out: Array<string> = []
  if (appendOnly(one)) {
    out.push(`create trigger ${one.name}_no_update before update on ${one.name}\n  begin select raise(abort, '${one.name} is append only'); end`)
  }
  if (one.deletes === "no") {
    out.push(`create trigger ${one.name}_no_delete before delete on ${one.name}\n  begin select raise(abort, '${one.name} is never deleted'); end`)
  } else if (one.deletes === "with parent") {
    const parent = one.references[0]!
    out.push(
      `create trigger ${one.name}_no_delete before delete on ${one.name} when exists (select 1 from ${parent.table} where ${parent.to[0]} = old.${parent.columns[0]})\n` +
        `  begin select raise(abort, '${one.name} is deleted only with its ${parent.columns[0]}'); end`
    )
  }
  return out
}

// The rows of the shared list of kinds, the same as KINDS in the code.
const kinds = `insert into everchat_kind (id, name) values ${Object.entries(KINDS).map(([name, id]) => `(${id}, '${name}')`).join(", ")}`

export const schema: ReadonlyArray<string> = [
  ...TABLES.filter((one: Table) => one.hosted !== true).flatMap((one: Table) => [
    createTable(one),
    ...one.unique.map((key) => `create unique index ${key.name} on ${one.name} (${key.columns.join(", ")})`),
    ...one.indexes.map((key) => `create index ${key.name} on ${one.name} (${key.columns.join(", ")})`),
    ...(one.name === "everchat_kind" ? [kinds] : []),
    ...triggers(one)
  ]),
  // For people: the log with kinds as words and times as text. A reader names the chat.
  `create view everchat_msg_read as
  select m.chat, m.i, k.name as kind, datetime(m.created / 1000, 'unixepoch') as at,
         m.turn, m.call, m.size, m.text
  from everchat_msg m join everchat_kind k on k.id = m.kind`
]
