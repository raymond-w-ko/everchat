// The tables
// ==========
// The store's tables on MariaDB, made from the one description
// (`@everchat/core/tables`): `TABLES`, their names in the order in which a
// schema is made (each table's references are there before it), and
// `createTable`, the text of each table's file,
// `schema/mariadb/everchat/<name>.sql`, in `skeema`'s layout: the server's
// `show create table` text of the table in a fresh schema, then `;` and one
// newline. The recipe `just schema` (`tools/schema.ts`) writes the files
// with it, and `just check` fails when a file differs from it. A case on
// each server (`tables.test.ts`) makes each table from its file and reads
// `show create table` back: the same bytes, on 10.11 and on 11.8.
//
// The server's form, which `createTable` follows:
// - a column: its name in backticks, its type (`TYPES`, with the width
//   that the server shows of an integer), `NOT NULL`, `AUTO_INCREMENT`, and
//   a default, or `DEFAULT NULL` for a column that may be null; a generated
//   column has its expression and `VIRTUAL`, and no default;
// - the keys: the primary key, then the unique keys whose columns may not
//   be null, then those whose columns may, then the plain indexes, each in
//   the description's order (the server sorts them so), then the index
//   that InnoDB needs for each reference that no key above starts with,
//   named as the reference;
// - the references, each `<table>_<its last column>_fk`, in the order of
//   their names (InnoDB keeps them by name), then the checks,
//   `<table>_ck<n>`, n from 1 in the order of the columns;
// - the options, the same for each table: InnoDB, `utf8mb4`, and its
//   collation `utf8mb4_nopad_bin`, stated, so that the text is the same on
//   each version.
// No view, no trigger: on MariaDB, the user's rights make a table append
// only (`docs/schema.html`, section 1).
//
// What it is not: this module reads no file. The start's check (`./check`)
// takes the texts of the files from its caller.

import { type Check, type Column, NAMES, referenceName, type Table, TABLES as DESCRIPTION, type TableName, type Type } from "@everchat/core/tables"

// The names of the 20 tables, in the order in which a schema is made.
export const TABLES: ReadonlyArray<TableName> = NAMES

// The name of one table of the store on MariaDB.
export type { TableName as Table } from "@everchat/core/tables"

// The options of each table, its text's last line.
export const OPTIONS = ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin ROW_FORMAT=DYNAMIC"

// Each type of the description as the server shows it.
export const TYPES: Readonly<Record<Type["type"], (type: Type) => string>> = {
  uuid: () => "varbinary(16)",
  flag: () => "tinyint(4)",
  int8: () => "tinyint(4)",
  int32: () => "int(11)",
  int64: () => "bigint(20)",
  varchar: (type) => type.type === "varchar" ? `varchar(${type.length})${type.ascii ? " CHARACTER SET ascii COLLATE ascii_bin" : ""}` : "",
  char: (type) => type.type === "char" ? `char(${type.length})` : "",
  text: () => "text",
  mediumtext: () => "mediumtext",
  longtext: () => "longtext",
  mediumblob: () => "mediumblob"
}

const quote = (name: string) => "`" + name + "`"
const list = (names: ReadonlyArray<string>, by: string) => names.map(quote).join(by)

const columnLine = (c: Column): string => {
  const type = TYPES[c.type.type](c.type)
  if (c.live !== null) return `${quote(c.name)} ${type} GENERATED ALWAYS AS (if(${quote(c.live)} is null,1,NULL)) VIRTUAL`
  const parts = [quote(c.name), type]
  if (!c.null) parts.push("NOT NULL")
  if (c.auto) parts.push("AUTO_INCREMENT")
  if (c.default !== null) parts.push(`DEFAULT ${c.default}`)
  else if (c.null) parts.push("DEFAULT NULL")
  return parts.join(" ")
}

// A check's text as the server shows it.
const checkText = (name: string, check: Check): string => {
  if ("in" in check) return `${quote(name)} in (${check.in.map((one) => `'${one}'`).join(",")})`
  if ("min" in check) return `${quote(name)} >= ${check.min}`
  return `${quote(name)} > ${check.over}`
}

// The checks of one column, in order: its type's, then its own.
const checksOf = (c: Column): ReadonlyArray<string> => [
  ...(c.type.type === "uuid" ? [`octet_length(${quote(c.name)}) = 16`] : []),
  ...(c.type.type === "flag" ? [`${quote(c.name)} in (0,1)`] : []),
  ...(c.check === null ? [] : [checkText(c.name, c.check)])
]

// Whether a key's columns start with `columns`.
const startsWith = (key: ReadonlyArray<string>, columns: ReadonlyArray<string>) => columns.every((one, i) => key[i] === one)

// The text of one table's file, less its `;` and newline: what the server
// shows of it.
export const showCreate = (one: Table): string => {
  const nullable = new Set(one.columns.filter((c) => c.null).map((c) => c.name))
  const lines: Array<string> = one.columns.map(columnLine)
  lines.push(`PRIMARY KEY (${list(one.primary, ",")})`)
  const keys: Array<ReadonlyArray<string>> = [one.primary]
  const uniques = [
    ...one.unique.filter((key) => !key.columns.some((c) => nullable.has(c))),
    ...one.unique.filter((key) => key.columns.some((c) => nullable.has(c)))
  ]
  for (const key of uniques) {
    lines.push(`UNIQUE KEY ${quote(key.name)} (${list(key.columns, ",")})`)
    keys.push(key.columns)
  }
  for (const key of one.indexes) {
    lines.push(`KEY ${quote(key.name)} (${list(key.columns, ",")})`)
    keys.push(key.columns)
  }
  for (const ref of one.references) {
    if (keys.some((key) => startsWith(key, ref.columns))) continue
    lines.push(`KEY ${quote(referenceName(one, ref))} (${list(ref.columns, ",")})`)
    keys.push(ref.columns)
  }
  const references = one.references
    .map((ref) => ({ name: referenceName(one, ref), ref }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const { name, ref } of references) {
    lines.push(`CONSTRAINT ${quote(name)} FOREIGN KEY (${list(ref.columns, ", ")}) REFERENCES ${quote(ref.table)} (${list(ref.to, ", ")})${ref.cascade ? " ON DELETE CASCADE" : ""}`)
  }
  one.columns.flatMap(checksOf).forEach((text, i) => lines.push(`CONSTRAINT ${quote(`${one.name}_ck${i + 1}`)} CHECK (${text})`))
  return `CREATE TABLE ${quote(one.name)} (\n${lines.map((line) => "  " + line).join(",\n")}\n${OPTIONS}`
}

// The text of one table's file: the server's text, `;` and one newline.
export const createTable = (one: Table): string => showCreate(one) + ";\n"

// The text of each table's file, by its name, in the order of `TABLES`.
export const files = (): Readonly<Record<TableName, string>> =>
  Object.fromEntries(DESCRIPTION.map((one) => [one.name, createTable(one)])) as Record<TableName, string>
