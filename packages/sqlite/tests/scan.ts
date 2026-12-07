// The scan of a store's writes
// ============================
// The rule that a row keeps its chat, its key and each column that its
// insert wrote is the code's, not a trigger's (docs/schema.html, section
// 1): a store's statement writes only the columns that change of the
// table's description (`changing`, `@everchat/core/tables`), and deletes
// only from a table whose rows are deleted. The store's one write of a row
// by a rule (`transition`) holds it by its columns; its other writes are
// texts of its source, which `writes` reads and `writeFaults` judges. The
// tests of the shared store and SQLite's dialect
// (`packages/sqlite/src/database.test.ts`) and of MariaDB's
// (`packages/mariadb/src/grants.test.ts`) run them on their files.
//
// `writes(text)` finds each write of the SQL texts in a source, in every
// form that SQLite or MariaDB takes, in any case of letters:
// - `insert`, with SQLite's `or <conflict>` (`abort`, `fail`, `ignore`,
//   `replace`, `rollback`) and MariaDB's `low_priority`, `delayed`,
//   `high_priority` and `ignore`; with its upsert, SQLite's `on conflict
//   ... do update set` and MariaDB's `on duplicate key update`;
// - `replace` (`replace into`, and MariaDB's `replace <table> set`);
// - `update`, with `or <conflict>`, `low_priority` and `ignore`, of one
//   table or of many (MariaDB's `update a join b`, `update a, b`: the
//   first is named);
// - `delete`, with `low_priority`, `quick` and `ignore` (MariaDB's
//   `delete a from a join b` names `a`);
// - `truncate`.
// A table may be quoted (`"`, `` ` ``) or interpolated (`${...}`), which is
// named by its text: the scan cannot know it.
//
// `writeFaults` gives one line for each write that breaks the rule: a form
// that deletes or skips a row in secret (a REPLACE, `or replace`, `or
// ignore`, `ignore`, `truncate`), an update or an upsert of a column that
// does not change, a delete from a table whose rows are not deleted, a
// table that the description has not. An interpolated table is not
// judged: the caller lists those writes (the transitions).

import { changing, NAMES, table, type TableName } from "@everchat/core/tables"

// One write: its verb and modifiers (`update or replace`), its table,
// and the columns that it sets (an update, an upsert's update; else none).
export interface Write {
  readonly form: string
  readonly table: string
  readonly columns: ReadonlyArray<string>
}

const MODIFIER = String.raw`(?:or\s+(?:abort|fail|ignore|replace|rollback)|low_priority|delayed|high_priority|ignore|quick)`
const TABLE = String.raw`["\x60]?(everchat_\w+|\$\{[^}]*\})["\x60]?`
const START = new RegExp(String.raw`\b(insert|replace|update|delete|truncate)\b((?:\s+${MODIFIER})*)\s+(?:(?:into|from|table)\s+)?${TABLE}`, "gi")

// The columns of a `set` list: `a = ?, b = ?`, a column perhaps quoted or
// named with its table, a value interpolated (`${...}`) or not.
const columnsOf = (set: string): Array<string> =>
  [...set.replace(/\$\{[^}]*\}/g, "?").matchAll(/(?:^|,)\s*(?:\w+\.)?["`]?(\w+)["`]?\s*=/g)].map((m) => m[1]!.toLowerCase())

export const writes = (text: string): ReadonlyArray<Write> =>
  [...text.matchAll(START)].map((m) => {
    const start = m.index
    const end = text.indexOf("`", start + m[0].length)
    const statement = text.slice(start, end === -1 ? undefined : end)
    const verb = m[1]!.toLowerCase()
    const modifiers = m[2]!.trim().toLowerCase().replace(/\s+/g, " ")
    const form = modifiers === "" ? verb : `${verb} ${modifiers}`
    const name = m[3]!
    const conflict = /\bon\s+conflict\b[\s\S]*?\bdo\s+update\s+set\s+([\s\S]*?)(?:\swhere\s|$)/i.exec(statement)
    const duplicate = /\bon\s+duplicate\s+key\s+update\s+([\s\S]*)$/i.exec(statement)
    const set = /\bset\s+([\s\S]*?)(?:\swhere\s|$)/i.exec(statement)
    if (verb === "insert" && conflict !== null) return { form: `${form} on conflict do update`, table: name, columns: columnsOf(conflict[1]!) }
    if (verb === "insert" && duplicate !== null) return { form: `${form} on duplicate key update`, table: name, columns: columnsOf(duplicate[1]!) }
    if ((verb === "update" || verb === "replace") && set !== null) return { form, table: name, columns: columnsOf(set[1]!) }
    return { form, table: name, columns: [] }
  })

// The forms that never delete or skip a row in secret.
const PLAIN = new Set(["insert", "insert on conflict do update", "insert on duplicate key update", "update", "delete"])

export const writeFaults = (found: ReadonlyArray<Write>): ReadonlyArray<string> =>
  found.flatMap((write): ReadonlyArray<string> => {
    if (write.table.startsWith("${")) return []
    if (!(NAMES as ReadonlyArray<string>).includes(write.table)) return [`${write.form} ${write.table}: not a table of the description`]
    const name = write.table as TableName
    const out: Array<string> = []
    if (!PLAIN.has(write.form)) out.push(`${write.form} ${name}: a form that deletes or skips a row in secret`)
    const may = changing(name)
    for (const column of write.columns) if (!may.includes(column)) out.push(`${write.form} ${name}: ${column} does not change`)
    if ((/^(delete|replace|truncate)\b/.test(write.form) || write.form.includes("or replace")) && table(name).deletes !== "yes") {
      out.push(`${write.form} ${name}: its rows are not deleted`)
    }
    return out
  })
