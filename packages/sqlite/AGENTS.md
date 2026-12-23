`packages/sqlite/` (`@everchat/sqlite`): the store on SQLite, with Bun's driver.
The root `AGENTS.md` holds the rules for every file.

## Files and entries

- `packages/sqlite/` (`@everchat/sqlite`): the store on SQLite, with Bun's
  driver. Its entries: `./bun` (`packages/sqlite/src/sqlite.ts`, the
  store on SQLite), `./sql` (`packages/sqlite/src/sql.ts`, the store that
  SQLite and MariaDB share), `./database` (`packages/sqlite/src/database.ts`,
  it opens the file, makes the schema on an empty one, and refuses a file
  of another version), `./schema` (`packages/sqlite/src/schema.ts`, the
  schema whole: the tables in one list of statements, made at run time
  from the one description of the tables, `@everchat/core/tables`, and its
  mark, 11; no changes of the tables), `./testing` (`packages/sqlite/tests/help.ts`,
  what the tests that need a real store share, and `harness`, SQLite's
  harness of the contract's suites), `./contract/harness`
  (`packages/sqlite/tests/contract/harness.ts`, the type `Harness`, `PICK`,
  `options`, `change` and the seeded generator `seeded`),
  `./contract/writes` (`packages/sqlite/tests/contract/writes.ts`, the
  writes that a test uses to set a chat up, each through `commit` or
  `beginTurn`: `append`, `startTurn`, `endTurn`, `putNodes`, `putView`,
  `addUsage`, `tellApproval`; every package's tests may use it),
  `./contract/store1`
  (`packages/sqlite/tests/contract/store1.ts`, the store's cases, part 1:
  the launch to a turn's ceiling, `storeCases1`), `./contract/store2`
  (`packages/sqlite/tests/contract/store2.ts`, the store's cases, part 2:
  the tag of a deployment to the key of a message's sender, `storeCases2`,
  and the count of the seeds, `SEEDS`), `./contract/reads`
  (`packages/sqlite/tests/contract/reads.ts`, the reads' cases,
  `readsCases`) and `./contract/tenant`
  (`packages/sqlite/tests/contract/tenant.ts`, the suite of two tenants,
  `tenantCases`). It has no entry `.`.
- `packages/sqlite/tests/`: the tests of the store that need a second
  process. `packages/sqlite/tests/child.ts` is the program that such a
  test starts (`packages/sqlite/tests/crash.test.ts`).
- `packages/sqlite/tests/contract/`: the contract's suites ("The contract's
  suites").

## The contract's suites

- The store's contract is a set of cases that every store passes, from one
  text of them: a suite is a function of a harness, and a store runs it with
  its own. `tenantCases(h)` (`tests/contract/tenant.ts`) holds the cases of
  two tenants; `src/tenant.test.ts` runs it with SQLite's harness
  (`harness` of `tests/help.ts`) and keeps the cases that need SQLite itself.
  `storeCases1(h)` (`tests/contract/store1.ts`) holds the store's cases from
  the launch to a turn's ceiling; `src/store.test.ts` runs it so, and keeps
  the cases that need SQLite itself (the reads' layer itself, the probe of a
  live owner, a trigger's refusal, and SQLite's own text of a refusal that
  a case of the suite asserts only as a `StoreError` and its op).
  `storeCases2(h)` (`tests/contract/store2.ts`) holds the store's cases from
  the tag of a deployment to the key of a message's sender; `src/store.test.ts` runs it after `storeCases1`, with the
  same harness (the helpers of part 1 that it uses read the harness that
  `storeCases1` set), and keeps the cases that need SQLite itself (the local
  layers, a second connection, the reads' layer itself, a trigger's refusal,
  a change of the schema, SQLite's own text). The count of the seeds
  (`seedCount`, `SEEDS`) and `seeded` are exported, for the comparison of
  two stores. The comparison of a wake-up's states with a model of them
  ran here until ec-10; it runs on the core's rules now, in memory
  (`packages/core/src/wake.test.ts`).
  `readsCases(h)` (`tests/contract/reads.ts`) holds the cases of the reads:
  what the reads of a chat give with no launch and beside one, and each
  member that the store has too answering the same on the store and on the
  reads; `src/store.test.ts` runs it after `storeCases2`, with the same
  harness (the helpers of part 1 that it uses read the harness that
  `storeCases1` set), and keeps the cases that need the reads' layer itself
  (no file, another version, a connection that cannot write).
  A second store (MariaDB's, in its own package) runs a suite by giving its
  own `Harness`.
- The harness (`tests/contract/harness.ts`, the type `Harness`): `newFile()`,
  a new, empty database by a name that only the harness reads (on SQLite
  the file's path; on a server a schema's name; a case passes it on);
  `withStore(place, effect, opts?, alive?)` and `withChats(place, effect,
  alive?)`, promises, where `alive` answers the probe of a pid (a store
  with no probe does not read it); `withReads(place, effect)`, a promise,
  with the reads of the one chat of `place` and no launch, also while a
  store has `place` (on SQLite the reads' layer over the file; on a server
  the reads of the place's chat by the tag `Chats`); `rows(place, query)`
  and `write(place,
  statement, params?)`, plain SQL straight to the database with no store,
  each a promise on every store (a server has no synchronous client), a blob
  coming back as a `Uint8Array`; `copy(from)`, a new database with every row
  of another, ids too (a suite builds its databases once, and runs each
  case on a copy); and `has.version`, whether the store has `Reads.version`
  (a case that reads it is registered with `test.skipIf(!h.has.version)`,
  so its name is in the list on every store). `PICK` and `options` are of
  no database: they are the harness file's, and `tests/help.ts` gives them
  on. `tests/help.ts` keeps its synchronous `rows` and `write`, which other
  packages' tests import.
- A file of `tests/contract/` imports `bun:test`, `effect`, `effect/testing`,
  `@everchat/core/*` and the files beside it, and nothing of SQLite: not
  `bun:sqlite`, `tests/help.ts`, a file of `src/`, `node:fs` or a child
  process. What a case needs of the database comes from the harness. A
  suite's SQL is of both databases: a UUID in a statement is `X'<hex>'`,
  and a text's bytes are `octet_length(text)`. A database's own text of a
  refusal is not the suite's: a case of the suite asserts the `StoreError`
  and its op, and SQLite's test file the text. The schema's tables of a chat
  and their columns that name a pick are the suite's constants (`shape`);
  SQLite's case "the database refuses: the schema has each reference inside
  a chat that the store writes" checks them against its pragmas.
- A case is in a suite when its claim holds for every store: it uses the
  members of `Store`, `Reads` and `Chats`, the harness, and plain SQL
  through `h.rows` and `h.write`. A case stays in SQLite's test file, whole,
  when it needs one of: a pragma; a trigger's refusal of a raw statement; `rowid`;
  REPLACE; the mark (`DatabaseVersion`, `VERSION`); WAL; the limit `store`
  (`busy_timeout`); a `bun:sqlite` connection of its own; the reads' layer
  itself (`readsLayer`: no file, another version, a connection that cannot
  write), not a case that only reads through it (`h.withReads`); a layer
  with no database (`storeLayerNoDatabase`,
  `chatsLayerNoDatabase`); a child process; the
  refusal of a live owner by the probe of its pid and host (`LaunchLive`);
  the view `everchat_msg_read`; the schema's text (`schema.ts`); a
  `Dialect` of the test's own; a statement that changes the schema (`drop
  index`); the local layers' one tenant and one chat beside the tag. No case
  is cut in two.
- A move of a case into a suite keeps its name to the byte, and its text but
  for `h.` before the harness's names, `await` (and `async`), `h.copy` for
  a copy of a file, and the indent. A helper that only moved cases use moves
  with them; one that both kinds use is the suite's, and SQLite's file
  imports it. The proof of a move is the list of the names that `bun test`
  runs for the file (its JUnit report), equal before and after, with as
  many passes.

## The two files of the store

- `sql.ts` (`./sql`), the shared store: all that is written over Effect's
  `SqlClient` and the `Dialect`. The rows and their decoders; the helpers
  (`only`, `failed`, `uuidBytes`, `uuidText`, `parsed`, `find`); the reads
  of a chat (`reading`); the store of a chat for a launch (`open`, then
  `storeOf`); every write behind `writer` (the dialect's `beforeWrite`);
  the tag `Chats` (`chatsOf`); and the `Dialect`'s type. It imports
  `effect` and `@everchat/core` only: not `@effect/sql-sqlite-bun`, not
  `bun:sqlite`, not `./database.ts`. The package `@everchat/mariadb`
  imports it.
- `sqlite.ts` (`./bun`), SQLite's part: its dialect (`SQLITE`, with
  `ProcessAlive` for its `ownerLive`), the reference `Dialect` (SQLite's
  unless one is given), the local file's one chat (`theTenant`,
  `theChat`, `bind`), `readsOf`, and the layers over a file
  (`storeLayer`, `readsLayer`, `chatsLayer` and their `NoDatabase`
  forms). It gives the type `Dialect` and `ViewWrite` again, from
  `sql.ts`.

## The one form

Every statement of `sql.ts`, now and later, has one form for SQLite and
MariaDB (lead, ec-dwjz, R2; the full list is at the head of `sql.ts`):

- A write is plain: an insert, an update or a delete by its key, with
  bound values and no expression on a stored column (no `case`, no
  arithmetic on a column, no condition of a rule in a `where`). A rule of
  a row that changes is a pure function of the core
  (`packages/core/AGENTS.md`, "The rules of the rows that change"), which
  the one generic `transition` calls (below).
- No `update ... returning`: MariaDB refuses it.
- No `in (values ...)`, and a `sum` cast to a whole number.
- A number that the store writes is decoded at its edge, before the
  transaction, by the range of its column (`@everchat/core/inputs`), and
  passes the core's `numberFault`, so both stores refuse the same numbers
  (a fraction, past 2^53, past 32 bits for MariaDB's `int` columns) with
  the same `StoreError`. A number that the store makes for a new row (an
  `n`, a message's `i`, an event's `n`) is the chat's largest, read with
  `max(...)` (or `seq`) and decoded, with 1 added in the code, not in SQL,
  and passes `numberFault` too (`after`, ec-11.9).
- What the two databases say in their own ways is a member of the
  `Dialect`, and only there: `pickOf`, `putView`, `version`, `ownerLive`,
  `snapshotBegin` and `beforeWrite`.
- A snapshot (`Reading.snapshot`) is one transaction whose reads see one
  state. SQLite's begins with the driver's `BEGIN`; the dialect's
  `snapshotBegin`, where it has one, begins it instead (MariaDB's sets
  REPEATABLE READ for that transaction).
- Each write of the store is one flat transaction of its own (`writer`;
  "The flat writes", below). With a `beforeWrite`, every write runs it as
  the first statement of that transaction, and writes nothing when it
  fails (lead, ec-9e7436, W1).
- A write with no chat yet runs `beforeWrite` too, given null: it is the
  first statement of the launch's transaction of `open` (before the chat
  is found) and of the transaction of `Chats.make`, and a failure of it
  writes nothing and fails the launch or the make; these two transactions
  are not writes of `writer` (lead, ec-9qt2rc, W6).
- A chat's race, and its repeat. The caller of `Chats.make` chooses the
  chat's UUID. An insert of the tenant or of the chat that finds its key
  taken (`inserted`) ends no transaction: the tenant's row is taken as it
  is, and the chat is looked for by its tenant, its UUID and its pick.
  Found, it is the same make again, and the answer is the same; else the
  make fails with `ChatTaken`, one error for another tenant's chat and for
  another pick, and the transaction, with the tenant's row and the pick, is
  rolled back.
- A pick's race. Two connections that make one new pick at once: the
  dialect's `pickOf` gives both the same row's id, inside a transaction
  too (on MariaDB its session's READ COMMITTED reads the other's commit:
  `packages/mariadb/AGENTS.md`, "The store on MariaDB"). So each write
  runs once.

## The flat writes

The store owns each transaction (`packages/core/src/store.ts`, "One event,
one transaction"). A member that writes runs its steps in order on one
connection, in one transaction, with no savepoint: no member calls
another. A caller never passes an effect into a transaction. The writes of
one event are data (`Change`, `Logged`, `Then`, `NoteWrite`,
`OfferWrite`), which `commit` writes; `beginTurn`, `startProgram` and
`takeIn` are the other writes of more than one step.

- The steps (`sql.ts`, `storeOf`) have three shapes: rows appended (their
  numbers made under the chat's lock), columns of one row set by its key,
  and a transition. A member is a sequence of them (`appendStep`,
  `turnStep`, `settleStep` and the others); a member alone runs its step
  in a transaction of its own.
- The transition (`transition`, one generic function for every row that
  changes by a rule: a turn, a call, an approval, a wake-up, the chat's
  switch): inside the write's transaction, whose first statement locked
  the chat (the dialect's `beforeWrite`; on SQLite the transaction holds
  the file), it reads the row by its key with no lock of its own, reads
  the clock after that read (the rule's `now`), calls the core's rule,
  and updates by the key only the columns that changed,
  as bound values. A table's description (`Changing`: `TURNS`, `CALLS`,
  `APPROVALS`, `WAKES`, `CHATS`) names its read and the columns that a
  rule may change, the description's `changes` (`@everchat/core/tables`);
  a rule that changes another column is a defect, and the transition dies.
  So a key's column, a row's chat and a column written once (a turn's
  ceiling, an approval's call, a wake-up's make) never change: no trigger
  holds it since the mark 10, and on MariaDB the user's rights do too. A change of many rows of a
  chat (`transitionAll`: `expireApprovals`, `cutApprovals`) takes the rows
  that its one select read, reads the clock once after it, and writes the
  rows with the same changed columns and values in one update by their
  keys (`where chat = ? and n in (...)`), at most `BATCH` (500) keys each.
- An error of a step fails the whole member, and the transaction rolls
  back: nothing in the store catches it and goes on. A step's error is the
  `StoreError` of its step's name (`as` in `commit`: `append`,
  `putNodes`, `startTurn`, `endTurn`, `tellApproval`, `fireWake`, ...),
  so a caller sees which write failed.
- An interrupted member rolls back (Effect's `withTransaction`), and
  leaves no transaction open: the next write of the chat takes the lock.
- `store.test.ts`, "The writes of one event: all or none", proves it: for
  each event, it breaks each write of its commit in turn, and reads from a
  second connection that nothing changed and the lock is free; and it
  interrupts a commit between two writes.

## The chat's database

All state of a chat lives in its database (see "All state in the chat's
database" in the root `AGENTS.md`). This gives two things:

- Restart: when the process is interrupted, crashes, or restarts, it reads the
  database and continues from where it was. It loses at most the work that was
  in flight (for example, a request that had not finished), and it can see
  what that work was so that it can start it again.
- Backup and moving hosts: a local install is one to three files. These are
  one executable (`bun build --compile`), one SQLite database, and maybe one
  config file. On MariaDB, the product's backups of its schema include the
  chats [Q47].

The schema: `docs/schema.html`, and "All state in the chat's database" in
the root `AGENTS.md`. A change of the schema is a change of the one description
(`packages/core/src/tables.ts`), then `just schema`, which writes MariaDB's
files of `schema/mariadb/everchat/` and the block of the page's section 8
in the same commit; `just check` fails while one differs
(`packages/mariadb/AGENTS.md`, "The schema's files"). `src/schema.ts` makes
its statements: each table `strict`, with its columns' checks (an id's 16
bytes, a flag's 0 or 1, a list of words, a least value), its keys, its
references, its indexes, and append only as made triggers
(`<table>_no_update` for a table with no column that changes,
`<table>_no_delete` for one whose rows are never deleted, or go only with
their parent). A change of the statements is a new mark
(`database.test.ts` pins the counts and the names).
