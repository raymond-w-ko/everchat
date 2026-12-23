// Tables
// ======
// The one description of the store's tables (docs/schema.html), from which
// both schemas are made: SQLite's statements at run time
// (`@everchat/sqlite/schema`), and MariaDB's `skeema` files
// (`schema/mariadb/everchat/`) by the recipe `just schema`
// (`tools/schema.ts`, with the text of each file from
// `@everchat/mariadb/tables`). `just check` fails when a file differs from
// what the description makes, as with a lock file.
//
// It lives in the core because each of its readers may import the core:
// the store on SQLite, the store on MariaDB (whose files may reach only the
// core and `@everchat/sqlite/sql`, `tools/graph.ts`), the tools, and the
// core's own tests of its rules. It is data, and imports nothing.
//
// What a table holds here, and only this:
// - its columns, in order, each of a type of `Type` (one map to each
//   engine: `TYPES` of `@everchat/sqlite/schema` and of
//   `@everchat/mariadb/tables`), `not null` unless `null`, a default (a
//   whole number), a domain check of a simple form (`Check`), and whether an
//   update may write it (`changes`);
// - its primary key, its unique keys and its plain indexes, each by name;
// - its references, each with its columns, and whether a delete cascades;
// - whether a row is deleted (`deletes`).
//
// The rules that hold across columns, and those of the order of a row's
// changes, are not here, and the database does not hold them: they are the
// core's rules (`rules.ts`, `wake.ts`), and their tests prove that each row
// that a rule gives keeps them (`rules.test.ts`, `wake.test.ts`).
//
// Append only: a table with no column that `changes` refuses every update
// (SQLite's trigger `<table>_no_update`; on MariaDB, no `UPDATE` right). A
// column that does not change is written once, by the row's insert: the
// store's one write of a row that changes (`transition`,
// `@everchat/sqlite/sql`) writes only the columns that change, and an
// update of the store's SQL names no other (`database.test.ts`).

// The types of a column. Each maps to one type of each engine.
// - `uuid`: 16 bytes, an id from outside, with a check of its length
//   (SQLite's `blob`, MariaDB's `varbinary(16)`; MariaDB's `binary(16)`
//   would pad a short value with zero bytes, with no error).
// - `flag`: 0 or 1, with a check of it.
// - `int8`, `int32`, `int64`: a whole number of 8, 32 or 64 bits on MariaDB;
//   SQLite's `integer` is of 64 bits, so the core's `numberFault` refuses
//   a number past 32 bits for an `int32` column before a write.
// - `varchar`, `char`: a text of at most (or exactly) `length` characters
//   on MariaDB, `ascii` for a text of ASCII bytes compared by its bytes.
// - `text`, `mediumtext`, `longtext`: a text, of at most 64 KB, 16 MB or
//   4 GB on MariaDB.
// - `mediumblob`: bytes, at most 16 MB on MariaDB.
export type Type =
  | { readonly type: "uuid" }
  | { readonly type: "flag" }
  | { readonly type: "int8" }
  | { readonly type: "int32" }
  | { readonly type: "int64" }
  | { readonly type: "varchar"; readonly length: number; readonly ascii: boolean }
  | { readonly type: "char"; readonly length: number }
  | { readonly type: "text" }
  | { readonly type: "mediumtext" }
  | { readonly type: "longtext" }
  | { readonly type: "mediumblob" }

// A domain check of one column: one of a list of texts, a number of at
// least `min`, or one over `over`. A null passes each.
export type Check =
  | { readonly in: ReadonlyArray<string> }
  | { readonly min: number }
  | { readonly over: number }

export interface Column {
  readonly name: string
  readonly type: Type
  // Whether the column may be null; else `not null`.
  readonly null: boolean
  readonly default: number | null
  readonly check: Check | null
  // Whether an update may write it; else it is written once.
  readonly changes: boolean
  // The database makes it: the one column of the key, a number.
  readonly auto: boolean
  // A generated column: 1 while the column that it names is null, else
  // null (the one live launch of a chat, by a unique key).
  readonly live: string | null
}

export interface Index {
  readonly name: string
  readonly columns: ReadonlyArray<string>
}

// A reference: `columns` refer to `to` of `table`. Its name on MariaDB is
// `<table>_<its last column>_fk`.
export interface Reference {
  readonly columns: ReadonlyArray<string>
  readonly table: string
  readonly to: ReadonlyArray<string>
  readonly cascade: boolean
}

export interface Table {
  readonly name: string
  // What the table holds: one line.
  readonly purpose: string
  readonly columns: ReadonlyArray<Column>
  readonly primary: ReadonlyArray<string>
  readonly unique: ReadonlyArray<Index>
  readonly indexes: ReadonlyArray<Index>
  readonly references: ReadonlyArray<Reference>
  // Whether the database lets a row's delete pass: `yes`; `no`, never; or
  // `with parent`, only when the row of its first reference is gone (the
  // cascade of a chat's delete, or of its tenant's). It drives SQLite's
  // triggers alone (`@everchat/sqlite/schema`). It is not the right of
  // MariaDB's user, which is narrower: delete on the log only, the one
  // table that the store's SQL deletes from (a `yes` here lets a cascade
  // pass); `grants.test.ts` of `mariadb` ties that list to the store's
  // SQL and to this field.
  readonly deletes: "yes" | "no" | "with parent"
  // SQLite: a table with no rowid (its key is the row's place).
  readonly rowid: boolean
  // Whether only the hosted schema (MariaDB's) has the table: the local
  // file has no such table (`@everchat/sqlite/schema` leaves it out), and
  // its mark does not change with it. None: both have it.
  readonly hosted?: true
}

// The columns
// -----------

interface Options {
  readonly null?: boolean
  readonly default?: number
  readonly check?: Check
  readonly changes?: boolean
  readonly auto?: boolean
  readonly live?: string
}

const column = (name: string, type: Type, options: Options = {}): Column => ({
  name,
  type,
  null: options.null ?? false,
  default: options.default ?? null,
  check: options.check ?? null,
  changes: options.changes ?? false,
  auto: options.auto ?? false,
  live: options.live ?? null
})

const UUID: Type = { type: "uuid" }
const FLAG: Type = { type: "flag" }
const INT8: Type = { type: "int8" }
const INT32: Type = { type: "int32" }
const INT64: Type = { type: "int64" }
const TEXT: Type = { type: "text" }
const MEDIUMTEXT: Type = { type: "mediumtext" }
const LONGTEXT: Type = { type: "longtext" }
const MEDIUMBLOB: Type = { type: "mediumblob" }
const varchar = (length: number, ascii = false): Type => ({ type: "varchar", length, ascii })
const char = (length: number): Type => ({ type: "char", length })

// A null column, and one that changes.
const NULL = { null: true } as const
const CHANGES = { changes: true } as const
const BOTH = { null: true, changes: true } as const

// The column `chat` of each table of a chat, its key's first column, and
// its reference to the chat.
const CHAT = column("chat", INT64)
const TO_CHAT: Reference = { columns: ["chat"], table: "everchat_chat", to: ["id"], cascade: true }
// A reference `(chat, column)` to the row `(chat, n)` of `table`, which
// cascades.
const inChat = (name: string, table: string, key = "n"): Reference => ({ columns: ["chat", name], table, to: ["chat", key], cascade: true })
const TO_PICK = (name: string): Reference => ({ columns: [name], table: "everchat_pick", to: ["id"], cascade: false })
const CREATED = column("created", INT64)

// The tables
// ----------
// In the order in which each is made: each table's references are there
// before it.

export const TABLES = [
  {
    name: "everchat_tenant",
    purpose: "Each tenant: its UUIDv4, from outside. The local file has one.",
    columns: [column("id", UUID), CREATED],
    primary: ["id"],
    unique: [],
    indexes: [],
    references: [],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_pick",
    purpose: "A model choice: a shared list. Other tables hold its number.",
    columns: [
      column("id", INT64, { auto: true }),
      column("vendor", varchar(64)),
      column("model", varchar(128)),
      column("effort", varchar(32)),
      column("speed", varchar(32)),
      CREATED
    ],
    primary: ["id"],
    unique: [{ name: "everchat_pick_choice", columns: ["vendor", "model", "effort", "speed"] }],
    indexes: [],
    references: [],
    deletes: "no",
    rowid: true
  },
  {
    name: "everchat_kind",
    purpose: "The kinds of message: a shared list, the same as KINDS in the code.",
    columns: [column("id", INT8), column("name", varchar(16))],
    primary: ["id"],
    unique: [{ name: "everchat_kind_name", columns: ["name"] }],
    indexes: [],
    references: [],
    deletes: "no",
    rowid: true
  },
  {
    name: "everchat_chat",
    purpose: "Each chat of a tenant. The database makes its id; the UUID is its id outside.",
    columns: [
      column("id", INT64, { auto: true }),
      column("tenant", UUID),
      column("uuid", UUID),
      column("pick", INT64, CHANGES),
      column("goal", MEDIUMTEXT, BOTH),
      column("draft", MEDIUMTEXT, BOTH),
      column("taken", INT64, { default: -1, changes: true }),
      column("seq", INT64, { default: 0, changes: true }),
      column("wakeups", FLAG, { default: 1, changes: true }),
      CREATED,
      column("updated", INT64, CHANGES)
    ],
    primary: ["id"],
    unique: [{ name: "everchat_chat_uuid", columns: ["uuid"] }],
    indexes: [{ name: "everchat_chat_tenant", columns: ["tenant"] }],
    references: [{ columns: ["tenant"], table: "everchat_tenant", to: ["id"], cascade: true }, TO_PICK("pick")],
    deletes: "with parent",
    rowid: true
  },
  {
    name: "everchat_launch",
    purpose: "Each load of a chat. At most one live launch for each chat.",
    columns: [
      CHAT,
      column("n", INT64),
      column("pid", INT32),
      column("host", varchar(255)),
      column("cwd", TEXT),
      column("version", varchar(64)),
      column("run_tag", varchar(64)),
      column("pick", INT64, NULL),
      CREATED,
      column("ended", INT64, BOTH),
      column("why", varchar(16), BOTH),
      column("live", INT8, { null: true, live: "ended" })
    ],
    primary: ["chat", "n"],
    unique: [{ name: "everchat_launch_live", columns: ["chat", "live"] }],
    indexes: [],
    references: [TO_CHAT, TO_PICK("pick")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_head",
    purpose: "Each system prompt and tool list sent, stored once for each chat.",
    columns: [CHAT, column("n", INT64), column("hash", char(64)), column("body", LONGTEXT), CREATED],
    primary: ["chat", "n"],
    unique: [{ name: "everchat_head_hash", columns: ["chat", "hash"] }],
    indexes: [],
    references: [TO_CHAT],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_turn",
    purpose: "Each turn of the chat.",
    columns: [
      CHAT,
      column("n", INT64),
      column("agent", INT64, NULL),
      column("status", varchar(16), { check: { in: ["running", "done", "stopped", "failed"] }, changes: true }),
      column("pick", INT64),
      column("head", INT64),
      column("first_msg", INT64),
      column("launch", INT64),
      CREATED,
      column("ended", INT64, BOTH),
      column("why", MEDIUMTEXT, BOTH),
      column("steps", INT32, { null: true, check: { over: 0 } }),
      column("tokens", INT64, { null: true, check: { over: 0 } })
    ],
    primary: ["chat", "n"],
    unique: [],
    indexes: [{ name: "everchat_turn_running", columns: ["status", "chat"] }],
    references: [TO_CHAT, TO_PICK("pick"), inChat("head", "everchat_head"), inChat("launch", "everchat_launch")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_turn_item",
    purpose: "A turn's request, step by step, as sent to the vendor.",
    columns: [
      CHAT,
      column("turn", INT64),
      column("n", INT64),
      column("kind", varchar(8), { check: { in: ["user", "turn", "back"] } }),
      column("body", LONGTEXT),
      CREATED
    ],
    primary: ["chat", "turn", "n"],
    unique: [],
    indexes: [],
    references: [TO_CHAT, inChat("turn", "everchat_turn")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_call",
    purpose: "Each program the model runs, and each function that program calls.",
    columns: [
      CHAT,
      column("n", INT64),
      column("turn", INT64),
      column("parent", INT64, NULL),
      column("vendor_id", varchar(255), NULL),
      column("fn", varchar(64)),
      column("input", LONGTEXT),
      column("output", LONGTEXT, BOTH),
      column("size", INT64, BOTH),
      column("shown", INT64, BOTH),
      column("status", varchar(16), { check: { in: ["running", "done", "failed", "denied", "cut", "pending"] }, changes: true }),
      column("pgid", INT32, BOTH),
      column("launch", INT64),
      CREATED,
      column("ended", INT64, BOTH)
    ],
    primary: ["chat", "n"],
    unique: [{ name: "everchat_call_vendor", columns: ["chat", "turn", "vendor_id"] }],
    indexes: [{ name: "everchat_call_parent", columns: ["chat", "parent"] }, { name: "everchat_call_running", columns: ["chat", "status"] }],
    references: [TO_CHAT, inChat("turn", "everchat_turn"), inChat("parent", "everchat_call"), inChat("launch", "everchat_launch")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_msg",
    purpose: "The log: every message of the chat, for ever.",
    columns: [
      CHAT,
      column("i", INT64),
      column("kind", INT8),
      column("text", MEDIUMTEXT),
      column("size", INT64),
      column("more", FLAG, { default: 0 }),
      column("line", TEXT, NULL),
      column("turn", INT64, NULL),
      column("call", INT64, NULL),
      // A key of its chat: the same key in another chat is another message.
      column("sender_key", varchar(128, true), NULL),
      column("launch", INT64),
      CREATED
    ],
    primary: ["chat", "i"],
    unique: [{ name: "everchat_msg_sender_key", columns: ["chat", "sender_key"] }],
    indexes: [],
    references: [
      TO_CHAT,
      { columns: ["kind"], table: "everchat_kind", to: ["id"], cascade: false },
      inChat("turn", "everchat_turn"),
      inChat("call", "everchat_call"),
      inChat("launch", "everchat_launch")
    ],
    deletes: "with parent",
    rowid: true
  },
  {
    name: "everchat_image",
    purpose: "Each image, as sent to the model.",
    columns: [
      CHAT,
      column("n", INT64),
      column("name", varchar(64)),
      column("type", varchar(127)),
      column("width", INT32),
      column("height", INT32),
      column("source", varchar(8), { check: { in: ["person", "tool"] } }),
      CREATED,
      column("bytes", MEDIUMBLOB)
    ],
    primary: ["chat", "n"],
    unique: [{ name: "everchat_image_name", columns: ["chat", "name"] }],
    indexes: [],
    references: [TO_CHAT],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_msg_image",
    purpose: "Which images a message carries, in order.",
    columns: [CHAT, column("msg", INT64), column("n", INT64), column("image", INT64)],
    primary: ["chat", "msg", "n"],
    unique: [],
    indexes: [],
    references: [TO_CHAT, inChat("msg", "everchat_msg", "i"), inChat("image", "everchat_image")],
    deletes: "with parent",
    rowid: false
  },
  {
    name: "everchat_node",
    purpose: "The tree of summaries. Node (l, i) covers the 2^l messages from i·2^l on.",
    columns: [
      CHAT,
      column("l", INT32, { check: { min: 0 } }),
      column("i", INT64, { check: { min: 0 } }),
      column("text", TEXT),
      column("size", INT32),
      CREATED
    ],
    primary: ["chat", "l", "i"],
    unique: [],
    indexes: [],
    references: [TO_CHAT],
    deletes: "with parent",
    rowid: false
  },
  {
    name: "everchat_view",
    purpose: "The two views of a chat, byte for byte.",
    columns: [
      CHAT,
      column("name", varchar(8), { check: { in: ["chat", "seen"] } }),
      column("parts", MEDIUMTEXT, CHANGES),
      column("batch", FLAG, { default: 0, changes: true }),
      CREATED,
      column("updated", INT64, CHANGES)
    ],
    primary: ["chat", "name"],
    unique: [],
    indexes: [],
    references: [TO_CHAT],
    deletes: "yes",
    rowid: false
  },
  {
    name: "everchat_usage",
    purpose: "What each request to a model used.",
    columns: [
      CHAT,
      column("n", INT64),
      column("served", varchar(16), { check: { in: ["turn", "compaction", "goal"] } }),
      column("turn", INT64, NULL),
      column("node_l", INT64, NULL),
      column("node_i", INT64, NULL),
      column("pick", INT64),
      column("request", varchar(255), NULL),
      column("input", INT64),
      column("cache_read", INT64),
      column("cache_write", INT64),
      column("output", INT64),
      column("searches", INT64, { default: 0 }),
      column("micros", INT64, NULL),
      CREATED,
      column("expected", INT64, NULL)
    ],
    primary: ["chat", "n"],
    unique: [],
    indexes: [],
    references: [TO_CHAT, TO_PICK("pick"), inChat("turn", "everchat_turn")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_log",
    purpose: "Diagnostics, instead of stderr. Old rows are deleted.",
    columns: [
      CHAT,
      column("n", INT64),
      column("level", varchar(8), { check: { in: ["debug", "info", "warn", "error"] } }),
      column("source", varchar(64)),
      column("text", MEDIUMTEXT),
      column("launch", INT64),
      CREATED
    ],
    primary: ["chat", "n"],
    unique: [],
    indexes: [],
    references: [TO_CHAT, inChat("launch", "everchat_launch")],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_event",
    purpose: "Each event but a piece, numbered in its chat: n is the chat's seq plus 1.",
    columns: [
      CHAT,
      column("n", INT64),
      column("type", varchar(16), { check: { in: ["accepted", "start", "call", "message", "end"] } }),
      column("turn", INT64, NULL),
      column("call", INT64, NULL),
      column("msg", INT64, NULL),
      column("msg_last", INT64, NULL),
      CREATED
    ],
    primary: ["chat", "n"],
    unique: [],
    // The events of a message, by its first page: the accepted of a key's message.
    indexes: [{ name: "everchat_event_msg", columns: ["chat", "msg"] }],
    references: [
      TO_CHAT,
      inChat("turn", "everchat_turn"),
      inChat("call", "everchat_call"),
      inChat("msg", "everchat_msg", "i"),
      inChat("msg_last", "everchat_msg", "i")
    ],
    deletes: "with parent",
    rowid: true
  },
  {
    name: "everchat_approval",
    purpose: "Each call that waits for a person's answer, and what became of it, for ever.",
    columns: [
      CHAT,
      column("n", INT64),
      column("turn", INT64),
      column("call", INT64),
      column("fn", varchar(64)),
      // The call's own: the exact call that a yes runs.
      column("input", LONGTEXT),
      column("status", varchar(16), { check: { in: ["pending", "yes", "no", "expired", "running", "done", "failed", "cut"] }, changes: true }),
      column("who", varchar(256), BOTH),
      column("answer", LONGTEXT, BOTH),
      column("answered", INT64, BOTH),
      column("output", LONGTEXT, BOTH),
      column("ended", INT64, BOTH),
      column("msg", INT64, BOTH),
      CREATED,
      column("updated", INT64, CHANGES)
    ],
    primary: ["chat", "n"],
    unique: [{ name: "everchat_approval_call", columns: ["chat", "call"] }],
    // By state and age: the rows in a state (`cutApprovals`), and the
    // expiry's range of the pending rows made before a cutoff
    // (`expireApprovals`), which seeks by `created`.
    indexes: [{ name: "everchat_approval_pending", columns: ["chat", "status", "created"] }],
    references: [TO_CHAT, inChat("turn", "everchat_turn"), inChat("call", "everchat_call"), inChat("msg", "everchat_msg", "i")],
    deletes: "with parent",
    rowid: true
  },
  {
    name: "everchat_wake",
    purpose: "Each wake-up by time of the chat: a reminder (at) or a routine (cron), in a zone, and its state.",
    columns: [
      CHAT,
      column("n", INT64),
      column("text", TEXT),
      column("cron", varchar(256), NULL),
      column("at", INT64, NULL),
      column("zone", varchar(128)),
      column("first", INT64),
      column("turn", INT64, NULL),
      column("call", INT64, NULL),
      column("due", INT64, BOTH),
      column("slot", INT64, BOTH),
      column("pending", INT64, BOTH),
      column("missed", INT32, { default: 0, check: { min: 0 }, changes: true }),
      column("fired", INT32, { default: 0, check: { min: 0 }, changes: true }),
      column("last_turn", INT64, BOTH),
      column("settled", FLAG, { default: 1, changes: true }),
      column("failed", INT32, { default: 0, check: { min: 0 }, changes: true }),
      column("stopped", INT64, BOTH),
      column("why", varchar(16), { null: true, check: { in: ["fired", "unwake", "person", "failed"] }, changes: true }),
      column("stop_call", INT64, BOTH),
      CREATED,
      column("updated", INT64, CHANGES)
    ],
    primary: ["chat", "n"],
    unique: [],
    indexes: [{ name: "everchat_wake_due", columns: ["chat", "due"] }],
    references: [
      TO_CHAT,
      inChat("turn", "everchat_turn"),
      inChat("call", "everchat_call"),
      inChat("last_turn", "everchat_turn"),
      inChat("stop_call", "everchat_call")
    ],
    deletes: "yes",
    rowid: true
  },
  {
    name: "everchat_lease",
    purpose: "The lease of the deployment, one row: the one process that may write, its epoch, until when (ms, the database's clock), and the stage's name.",
    // The one row, `id` 1, is the administrator's seed
    // (schema/mariadb-admin/seed.sql): the store's user has no insert. The
    // stage's name is the administrator's too: no statement of the store
    // writes it, and the user has no update of it.
    columns: [
      column("id", INT8),
      column("owner", varchar(64, true), CHANGES),
      column("epoch", INT64, { check: { min: 0 }, changes: true }),
      column("until", INT64, CHANGES),
      column("stage", varchar(64, true))
    ],
    primary: ["id"],
    unique: [],
    indexes: [],
    references: [],
    deletes: "no",
    rowid: true,
    hosted: true
  }
] as const satisfies ReadonlyArray<Table>

// The name of one table.
export type TableName = (typeof TABLES)[number]["name"]

// The names of the tables, in the order of `TABLES`.
export const NAMES: ReadonlyArray<TableName> = TABLES.map((table) => table.name)

// The table of a name.
export const table = (name: TableName): Table => TABLES.find((one) => one.name === name)!

// Whether a table's rows never change: no column changes.
export const appendOnly = (one: Table): boolean => !one.columns.some((c) => c.changes)

// The columns of a table that an update may write, in order.
export const changing = (name: TableName): ReadonlyArray<string> => table(name).columns.filter((c) => c.changes).map((c) => c.name)

// The name of a reference on MariaDB, and in a message.
export const referenceName = (one: Table, ref: Reference): string => `${one.name}_${ref.columns.at(-1)}_fk`
